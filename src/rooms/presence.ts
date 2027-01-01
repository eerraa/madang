import type {MailService} from '../mailbox';
import {heartbeat} from '../console-api/state.mts';
import {Principal,Row,RECENT_WAIT,QUIET_AFTER,iso,singleAgent,Room} from '../mail/core';
import {SUPERSEDED,HISTORY_EXCLUDED} from '../mail/evidence';
import {openMail} from './open-work';

/**
 * One row per label and room. delivered: the highest message number this call returned to the inbox.
 * confirmed: the position the caller passed, which tells the server it has everything up to there;
 * it never passes what was delivered. idle_at is the time the server last told the label it may finish
 * (toldToFinish): a read or a wait clears it, and keepFinishMark sets it again while the RELEASE the label
 * was given still releases it; a send leaves it.
 */
export function noteContact(s: MailService, job: string, label: string, principal: Principal, keyId: string | null, now: number, action: 'send' | 'read' | 'wait', delivered = 0, confirmed = 0, busy = false): void {
  heartbeat(s.sql, () => s.sql.exec(
    `INSERT INTO presence(job,label,principal,key_id,first_contact_at,last_contact_at,last_wait_at,last_sent_at,delivered_seq,confirmed_seq,reads,sends,busy)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(job,label) DO UPDATE SET principal=excluded.principal,key_id=excluded.key_id,
       last_contact_at=excluded.last_contact_at,last_wait_at=excluded.last_wait_at,busy=excluded.busy,
       idle_at=CASE WHEN excluded.last_sent_at IS NULL THEN NULL ELSE idle_at END,
       last_sent_at=COALESCE(excluded.last_sent_at,last_sent_at),delivered_seq=MAX(delivered_seq,excluded.delivered_seq),
       confirmed_seq=MAX(confirmed_seq,MIN(?,MAX(delivered_seq,excluded.delivered_seq))),
       reads=reads+excluded.reads,sends=sends+excluded.sends`,
    job, label, principal, keyId, now, now, action === 'wait' ? now : null, action === 'send' ? now : null,
    delivered, Math.min(confirmed, delivered), action === 'send' ? 0 : 1, action === 'send' ? 1 : 0, busy ? 1 : 0, confirmed,
  ));
}

// What the PC told a label in room ?1 last: the newest instruction to it or the newest RELEASE that stands, one step in msg_signal.
// A waiting agent and every look at the room ask this, however much mail has come in since.
const told = (kind: 'INSTRUCTION' | 'RELEASE', to: string, range = '') => `(SELECT m.seq FROM messages m INDEXED BY msg_signal
  WHERE m.job=?1 AND m.to_=${to} AND m.kind='${kind}' AND m.principal='pc' ${range} AND NOT ${HISTORY_EXCLUDED}
    ${kind === 'RELEASE' ? `AND NOT ${SUPERSEDED}` : ''} ORDER BY m.seq DESC LIMIT 1)`;

/** The agents of a room, or only the recipient: everyone who was in contact here or has an instruction (`assigned`). */
export function agentRows(s: MailService, job: string, recipient?: string): Row[] {
  const last = (kind: 'INSTRUCTION' | 'RELEASE') => `MAX(COALESCE(${told(kind, 'who.label')},0),
    CASE WHEN who.label IN ${s.dotIn} THEN 0 ELSE COALESCE(${told(kind, "'all'")},0) END)`;
  const next = (after: string) => `(SELECT MIN(m.to_) FROM messages m INDEXED BY msg_signal
    WHERE m.job=?1 AND m.principal='pc' AND (m.kind='INSTRUCTION' OR m.kind='RELEASE')${after})`;
  const who = recipient ? 'SELECT ?2 AS label' : `SELECT label FROM presence WHERE job=?1 UNION SELECT label FROM named WHERE label NOT IN ('pc','all','room')`;
  return s.sql.exec(`WITH RECURSIVE named(label) AS (SELECT ${next('')} UNION ALL SELECT ${next(' AND m.to_>named.label')} FROM named WHERE label IS NOT NULL)
    SELECT * FROM (SELECT who.label,p.principal,p.first_contact_at,p.last_contact_at,p.last_wait_at,p.last_sent_at,p.delivered_seq,p.confirmed_seq,
        p.reads,p.sends,p.idle_at,p.busy,${told('INSTRUCTION', 'who.label')} IS NOT NULL AS assigned,${last('INSTRUCTION')} AS instruction,${last('RELEASE')} AS released
      FROM (${who}) who LEFT JOIN presence p ON p.job=?1 AND p.label=who.label)
    ${recipient ? '' : 'WHERE principal IS NOT NULL OR assigned'} ORDER BY label`, ...(recipient ? [job, recipient] : [job])).toArray();
}

/**
 * The jobs in which a page of inbox mail holds a RELEASE that releases this label: not superseded, and no
 * later PC instruction in its job. The page is in seq order, so the last RELEASE of a job is its newest, and
 * an instruction after that one is after the others too. For a Dot only a RELEASE to its own label counts.
 */
export function releasing(s: MailService, messages: Record<string, unknown>[], label: string, jobNamed: boolean): string[] {
  const newest = new Map<string, number>();
  for (const m of messages) if (m.kind === 'RELEASE' && !m.superseded && (!s.dots.includes(label) || m.to === label)) newest.set(String(m.job), Number(m.seq));
  return [...newest].filter(([job, seq]) => !instructedAfter(s, job, label, seq, jobNamed)).map(([job]) => job);
}

/**
 * The server told this label it may finish: a wait answered with a release, or a read delivered a RELEASE
 * that released it. Until the label reads or waits again the roster shows it asleep, whatever it still
 * sends (a last REPORT) and whatever happens to that RELEASE afterwards (withdrawn, or a new instruction).
 */
export function toldToFinish(s: MailService, job: string, label: string, now: number): void {
  heartbeat(s.sql, () => s.sql.exec('UPDATE presence SET idle_at=? WHERE job=? AND label=?', now, job, label));
}

/**
 * After an inbox read or wait by the label in a room: it has been told to finish while a RELEASE that
 * releases it is among the mail delivered to it, on this page or an earlier one (an agent reads its mail
 * to the end before it finishes on a RELEASE, and those later pages hold no RELEASE). Once that RELEASE is
 * withdrawn or a new instruction follows it, a read or wait by the label means it is back.
 */
export function keepFinishMark(s: MailService, job: string, label: string, now: number): void {
  // Mail to "all" counts as in the roster, however this call read the room.
  const delivered = (to: string) => told('RELEASE', to, 'AND m.seq<=p.delivered_seq');
  const seq = Number(s.sql.exec(`SELECT MAX(COALESCE(${delivered('p.label')},0),CASE WHEN p.label IN ${s.dotIn} THEN 0 ELSE COALESCE(${delivered("'all'")},0) END) AS seq
    FROM presence p WHERE p.job=?1 AND p.label=?2`, job, label).toArray()[0]?.seq ?? 0);
  if (seq && !instructedAfter(s, job, label, seq, true)) toldToFinish(s, job, label, now);
}

/**
 * Whether the PC has instructed this label again after seq, in that job: an instruction to the label or,
 * where the label's inbox shows them (readPage), to "all". Superseded instructions count as well: each one
 * began a new run. Only mail to a Dot's own label counts for that Dot.
 */
export function instructedAfter(s: MailService, job: string, label: string, seq: number, jobNamed: boolean): boolean {
  const everyone = label === 'pc' || s.dots.includes(label) ? '0' : jobNamed ? '1' : 'NOT EXISTS(SELECT 1 FROM rooms r WHERE r.job=?1)';
  const row = s.sql.exec(`SELECT ${told('INSTRUCTION', '?2', 'AND m.seq>?3')} IS NOT NULL OR (${everyone} AND ${told('INSTRUCTION', "'all'", 'AND m.seq>?3')} IS NOT NULL) AS yes`,
    job, label, seq).one();
  return !!row.yes;
}

export function agentState(s: MailService, row: Row, waiting: boolean, now: number) {
  const age = now - Number(row.last_contact_at);
  let state = 'working';
  if (row.principal === null) state = 'never';
  else if (Number(row.released) > Number(row.instruction)) state = 'released';
  else if (waiting) state = 'waiting';
  // Told it may finish, and no read or wait since: it is not about to read by itself.
  else if (row.idle_at != null) state = 'asleep';
  else if (row.last_wait_at !== null && age < RECENT_WAIT) state = 'waiting';
  else if (age > QUIET_AFTER) state = 'quiet';
  if (state === 'waiting' && row.busy) state = 'running';
  return { state, waiting: waiting && !row.busy, lastContactAt: iso(row.last_contact_at) };
}

export function parked(s: MailService, job: string): Set<string> {
  return new Set([...s.waiters].filter((waiter) => waiter.principal !== 'pc' && waiter.job === job).map((waiter) => waiter.targets[0]));
}

export function recipientFields(s: MailService, room: Room | null, to: string) {
  if (!room || !singleAgent(to) || s.dots.includes(to)) return {};
  return { recipient: agentState(s, agentRows(s, room.job, to)[0], parked(s, room.job).has(to), Date.now()) };
}

export function roster(s: MailService, job: string, rows = agentRows(s, job)) {
  const pending = new Map<string, { open: string[]; undelivered: string[] }>();
  for (const row of openMail(s, job, 'instructions')) {
    const label = String(row.to_);
    if (!singleAgent(label)) continue;
    const work = pending.get(label) ?? { open: [], undelivered: [] };
    work.open.push(String(row.id));
    if (row.delivered_at === null) work.undelivered.push(String(row.id));
    pending.set(label, work);
  }
  const waiting = parked(s, job);
  const now = Date.now();
  return rows.map((row) => ({
    label: row.label, principal: row.principal,
    ...agentState(s, row, waiting.has(String(row.label)), now),
    firstContactAt: iso(row.first_contact_at), lastSentAt: iso(row.last_sent_at),
    deliveredSeq: Number(row.delivered_seq), confirmedSeq: Number(row.confirmed_seq), reads: Number(row.reads), sends: Number(row.sends),
    ...(pending.get(String(row.label)) ?? { open: [], undelivered: [] }),
  }));
}
