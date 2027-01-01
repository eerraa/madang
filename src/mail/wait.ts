import { Principal, Outcome, WAIT_DEFAULT_S, WAIT_MAX_S, IDLE_DEFAULT_MIN, IDLE_MAX_MIN, forbidden, Waiter } from './core';
import { HISTORY_EXCLUDED } from './evidence';
import { DOT_AGENT_ID } from '../dot/workers.mts';
import { publicJob,callerKey } from './policy';
import type { MailService } from '../mailbox';
import { heartbeat } from '../console-api/state.mts';
import {roomOf} from '../rooms/rooms';
import {keyLoss} from '../access/keys';
import {readPage} from './read';
import { maybeCleanup } from '../cleanup';
import { cloudRevoked } from '../dot/roles';
import { agentRows, releasing, toldToFinish } from '../rooms/presence';

/**
 * Long-poll read (the wait_for_message pattern of agent messaging MCP servers): returns at once when
 * mail is waiting, otherwise parks until mail arrives or timeoutSeconds pass. release=true tells the
 * agent it may finish: the PC sent RELEASE and has not instructed the label since, the room closed, its
 * key was revoked or taken out of the room, or neither the PC nor the agent wrote for maxIdleMinutes.
 */
export async function waitMail(s: MailService, principal: Principal, input: Record<string, unknown>, keyId?: string, dot = 'dot'): Promise<Outcome<Record<string, unknown>>> {
  const ck = callerKey(s, principal, keyId);
  if ('error' in ck) return ck;
  const key = ck.key;
  if (key?.kind === 'agent') input = { ...input, for: input.for ?? key.label };
  const timeoutS = Math.min(WAIT_MAX_S, Math.max(0, Math.floor(Number(input.timeoutSeconds ?? WAIT_DEFAULT_S))));
  const idleMin = Math.min(IDLE_MAX_MIN, Math.max(1, Math.floor(Number(input.maxIdleMinutes ?? IDLE_DEFAULT_MIN)) || IDLE_DEFAULT_MIN));
  // A wait always watches the inbox: room posts (to=room) never end it.
  input = { ...input, view: 'inbox' };
  maybeCleanup(s, Date.now());
  const waitJob = input.job == null ? null : String(input.job);
  const roomEnded = (): boolean => {
    const state = waitJob === null ? null : roomOf(s, waitJob)?.state;
    return state === 'closed' || state === 'archived';
  };
  const startedAt = Date.now();
  let r = readPage(s, principal, input, dot, keyId, 'wait', startedAt);
  if ('error' in r) return r;
  // Per-label wait counter (count|first|last ms) for stay-alive tests; see mail_admin counters.
  const wkey = `wait:${String(input.for)}`;
  const wprev = (s.get(wkey) ?? `0|${Date.now()}|0`).split('|');
  s.note(wkey, `${Number(wprev[0]) + 1}|${wprev[1]}|${Date.now()}`);
  // A label the PC released and has not instructed since has nothing to wait for. Its RELEASE may have been
  // read by a read at a step boundary, so a wait that starts after it ends at once instead of holding a turn.
  const released = (): boolean => {
    if (DOT_AGENT_ID.test(String(input.for)) || waitJob === null || principal === 'pc' || !roomOf(s, waitJob)) return false;
    const row = agentRows(s, waitJob, String(input.for))[0];
    return Number(row.released) > Number(row.instruction);
  };
  const empty = (r.ok.messages as unknown[]).length === 0 && !roomEnded() && !released();
  let timedOut = empty && timeoutS === 0;
  if (empty && timeoutS > 0) {
    const forLabel = String(input.for);
    const startSeq = r.ok.nextSeq;
    const deadline = Date.now() + timeoutS * 1000;
    input = { ...input, afterSeq: startSeq };
    const before = s.versions.get(dot);
    const addressedOnly=forLabel==='pc' || DOT_AGENT_ID.test(forLabel) || waitJob && !publicJob(waitJob);
    const waiter: Waiter = { targets: addressedOnly ? [forLabel] : [forLabel, 'all'], job: waitJob, keyId: key ? key.id : null, principal, dot: principal === 'cloud' ? dot : undefined, wake: () => {} };
    s.waiters.add(waiter);
    try {
      for (;;) {
        timedOut = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(true), Math.max(0, deadline - Date.now()));
          waiter.wake = () => {
            clearTimeout(timer);
            resolve(false);
          };
        });
        waiter.wake = () => {};
        if (waiter.dot && (cloudRevoked(s) || before !== s.versions.get(dot))) return forbidden('cloud access revoked by owner');
        // A key change ends the wait with release=true and no mail.
        const loss = key ? keyLoss(s, key.id, key.kind, waitJob) : null;
        if (loss) {
          // Only while this key is still the label's last caller: a replacement may have taken the label over.
          if (principal !== 'pc' && waitJob !== null && key)
            heartbeat(s.sql, () => s.sql.exec('UPDATE presence SET idle_at=? WHERE job=? AND label=? AND key_id=?', Date.now(), waitJob, forLabel, key.id));
          return { ok: { messages: [], nextSeq: startSeq, more: false, gap: false, timedOut: false, release: true, releaseReason: loss } };
        }
        r = readPage(s, principal, input, dot, keyId, 'recheck', Date.now());
        if ('error' in r) return r;
        // A key change that left this wait's access in place parks it again for the rest of its time.
        if (timedOut || (r.ok.messages as unknown[]).length > 0 || roomEnded()) break;
      }
    } finally {
      s.waiters.delete(waiter);
    }
  }
  const messages = r.ok.messages as Record<string, unknown>[];
  // A RELEASE ends the run it was sent to. Once the PC has instructed the label again in that job, that
  // RELEASE is past: an agent that was called back and reads it again (it never confirmed it) is not
  // released, wherever the page ends. For a Dot only a RELEASE to its own label counts, as in the roster.
  const waitLabel = String(input.for);
  const releases = releasing(s, messages, waitLabel, waitJob !== null);
  let releaseReason: string | null = releases.length ? 'released_by_pc' : null;
  if (!releaseReason && messages.length === 0 && roomEnded()) releaseReason = 'room_closed';
  if (!releaseReason && messages.length === 0 && released()) releaseReason = 'released_by_pc';
  // Idle ends an agent's wait so that it stops holding a turn. The PC's own waits are not idle: a lead waits
  // for a reply as long as its timeout says.
  if (!releaseReason && messages.length === 0 && principal !== 'pc') {
    const forLabel = String(input.for), everyone = !DOT_AGENT_ID.test(forLabel);
    // In a room only the newest mail of each kind counts, however much the others have written since.
    const told = (to: string) => `COALESCE((SELECT m.created_at FROM messages m INDEXED BY msg_to WHERE m.to_=${to} AND m.job=?1 AND m.principal='pc'
      AND NOT ${HISTORY_EXCLUDED} ORDER BY m.seq DESC LIMIT 1),0)`;
    const last = waitJob !== null && roomOf(s, waitJob)
      ? s.sql.exec(`SELECT MAX(COALESCE((SELECT last_sent_at FROM presence WHERE job=?1 AND label=?2),0),${told('?2')},${everyone ? told("'all'") : 0}) AS t`, waitJob, forLabel).one()
      : s.sql.exec(
        `SELECT MAX(created_at) AS t FROM messages m WHERE NOT ${HISTORY_EXCLUDED} AND ((m.principal='pc' AND (m.to_=? OR (m.to_='all' ${everyone ? '' : 'AND 0'} ${waitJob !== null ? '' : 'AND NOT EXISTS(SELECT 1 FROM rooms r WHERE r.job=m.job)'}))) OR m.from_label=?) ${waitJob !== null ? 'AND m.job=?' : ''}`,
        ...(waitJob !== null ? [forLabel, forLabel, waitJob] : [forLabel, forLabel]),
      ).one();
    const lastAt = Number(last.t ?? 0);
    if (lastAt && Date.now() - lastAt > idleMin * 60_000) releaseReason = 'idle';
  }
  // An idle release does not stop a busy wait's command (madang run), so it does not mark that agent.
  if (releaseReason === 'idle' && !input.busy && principal !== 'pc' && waitJob !== null)
    heartbeat(s.sql, () => s.sql.exec('UPDATE presence SET idle_at=? WHERE job=? AND label=? AND last_wait_at=? AND busy=0', Date.now(), waitJob, String(input.for), startedAt));
  // A wait without a job was released by the RELEASE of each job in `releases`: it is told to finish there.
  else if (releaseReason !== null && releaseReason !== 'idle' && principal !== 'pc')
    for (const job of waitJob !== null ? [waitJob] : releases) toldToFinish(s, job, waitLabel, Date.now());
  return { ok: { ...r.ok, timedOut, release: releaseReason !== null, releaseReason } };
}
