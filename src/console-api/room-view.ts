import { FILES_AT_ONCE, FILE_BYTES } from './files';
import { isCliRoom } from './host';
import { check } from './policy';
import { contactPairs, pollRows, usedDots } from './state.mts';
import type { AtWork } from '../dot/activity.mts';
import { checkersOf, checks } from '../dot/chain';
import { helpersOf, otherSeats } from '../dot/helpers';
import { unusedUntil } from '../dot/agents';
import { DOT_WORKER_EFFORTS, DOT_WORKER_MODELS } from '../dot/workers.mts';
import { covers, iso } from '../mail/core';
import { AGENT_CONTROL, CURRENT_OPERATION } from '../mail/evidence';
import { pendingResults } from './inbox';
import { firstOf, history, namesOf, notStarted, taskMail, underWay } from './messages';
import type { RoomPage } from './room-context';
import { type Json, ok } from './schemas';

// How many messages the page asks for.
const PAGES = [20, 50, 100];
const sizeOf = ({ url }: RoomPage) => { const asked = Number(url.searchParams.get('limit')); return PAGES.includes(asked) ? asked : 200; };

/** Older messages of the room, a page at a time. The page asks once and keeps them: they are not part of what it polls.
 * ids: a few that it kept and whose state can have changed since. previous: the message before a page, so that one can tell what is missing. */
export function olderMessages(r: RoomPage) {
  const { url, one, job } = r;
  const size = sizeOf(r), ids = url.searchParams.get('ids')?.split(',');
  if (ids) {
    check(ids.length <= 100 && ids.every(id => /^m\d{1,15}$/.test(id)), 'invalid_request', 400);
    return ok({ messages: history(r, ids).reverse() });
  }
  const before = one('SELECT seq FROM messages WHERE id=? AND job=?', url.searchParams.get('before') ?? '', job)?.seq;
  check(before !== undefined, 'not_found', 404);
  const found = history(r, undefined, size + 1, Number(before)), messages = found.slice(0, size).reverse();
  return ok({ messages, more: found.length > size, previous: found[size]?.id, names: namesOf(r, messages) });
}

type Contact = { seq: number; at: number; last: number };
function contactsOf(r: RoomPage) {
  const { sql, job } = r;
  // Every label that took part in this room's own mail, across its whole history.
  // Dot control bells, and the Dot's ACK/DONE replies to them, are delivery plumbing, not participation.
  // One pass over this room also gives last contact by sequence (Dot workers)
  // and by creation time (local agents), including control replies for contact.
  const engaged = new Set<string>();
  const contacts = new Map<string, Contact>();
  for (const pair of contactPairs(sql,`SELECT pairs.*,last.created_at FROM (
      SELECT m.from_label,m.to_,COUNT(*) AS mails,MAX(m.seq) AS seq,MAX(m.created_at) AS latest,
        MAX(NOT (${AGENT_CONTROL} OR EXISTS (SELECT 1 FROM dot_operations o WHERE o.control_id=m.reply_to))) AS participated
      FROM messages m WHERE m.job=? AND m.seq>? GROUP BY m.from_label,m.to_
    ) pairs JOIN messages last ON last.seq=pairs.seq`, job)) {
    const from = String(pair.from_label), previous = contacts.get(from);
    if (pair.participated) { engaged.add(from); engaged.add(String(pair.to_)); }
    const newer = !previous || Number(pair.seq)>previous.seq;
    contacts.set(from,{seq:newer?Number(pair.seq):previous.seq,at:newer?Number(pair.created_at):previous.at,
      last:Math.max(Number(pair.latest),previous?.last??-Infinity)});
  }
  for (const id of ['pc','all','room']) engaged.delete(id);
  const engagedIds = [...engaged].sort();
  return { engagedIds, contacts };
}

// The agents of the owner's PC that this room is open to.
function pcTargets(r: RoomPage) {
  const { rows, job, online, catalog, blocked, pageProfile } = r;
  const targets: Json[] = [], unreadable = !!catalog?.unreadable?.includes(job);
  for (const p of rows(`SELECT p.*,b.provider_id FROM console_profiles p
    CROSS JOIN console_bindings b USING(job,label) WHERE p.job=?`, job)) {
    const id = String(p.label);
    const provider = catalog?.providers.find(v => v.id === p.provider_id);
    if (!provider) continue;
    targets.push({
      id,
      kind: 'pc',
      providerId: p.provider_id,
      host: String(p.host),
      online: online && provider.available,
      disabled: blocked(id) || !pageProfile(id) || !provider.available || unreadable,
      ...(!provider.available && { notReady: true }), ...(unreadable && { unreadable }),
    });
  }
  return targets;
}

function threadsOf(r: RoomPage, messages: ReturnType<typeof history>) {
  const { historyRows, job, catalog } = r;
  // An active conversation can be older than the visible page.
  // Rank by the owner's latest turn (not by asynchronous completion time).
  // Keep native session IDs on the PC and reuse the normal action checks.
  const recent = catalog ? historyRows(`
    WITH grouped AS (
      SELECT t.target,t.instruction,MAX(t.rowid) AS last_row,COUNT(*) AS turns
      FROM console_bindings b CROSS JOIN console_tasks t ON b.job=t.job AND b.label=t.target
      WHERE b.job=? AND b.enabled=1 GROUP BY t.target,t.instruction
    ), ranked AS (
      SELECT *,ROW_NUMBER() OVER (PARTITION BY target ORDER BY last_row DESC) AS n FROM grouped
    )
    SELECT r.instruction,r.turns,m.created_at AS lastAt,u.counts
    FROM ranked r JOIN console_tasks t ON t.rowid=r.last_row
    JOIN messages m ON m.id=t.id LEFT JOIN console_usage u ON u.id=t.id
    WHERE r.n<=12 ORDER BY r.last_row DESC`, job) : [];
  const roots = new Map(messages.filter(m => m.kind === 'INSTRUCTION').map(m => [m.id,m]));
  const missing = recent.map(r => String(r.instruction)).filter(id => !roots.has(id));
  if (missing.length) for (const m of history(r, missing)) roots.set(m.id,m);
  const threads = recent.flatMap(r => {
    const root = roots.get(r.instruction);
    if (!root || root.kind !== 'INSTRUCTION') return [];
    return [{ ...root, body: Array.from(String(root.body)).slice(0,140).join(''), turns:r.turns, lastAt:r.lastAt,
      ...(r.counts && {usage:JSON.parse(String(r.counts))}) }];
  });
  return threads;
}

// atWork gets those whose work on the PC can be told apart.
function workersOf(r: RoomPage, dotWork: Map<string, { reason: string | null }>, contacts: Map<string, Contact>, atWork: AtWork) {
  const { hooks, active, viewOnly, approver, approverOnly, historyRows, job, blocked, open } = r;
  const live = historyRows(`SELECT a.agent_id,a.job,a.alias,a.checks,a.thread,r.dot,r.agent_list,a.controller,a.path,a.requested_model,
    a.requested_effort,a.state,a.attention,a.attention_message_id,a.active_task_id,a.last_seen_at,a.created_at,
    o.op_id,o.control_id AS op_control,o.updated_at,o.kind AS op_kind,o.outcome AS op_outcome,o.task_id AS op_task,o.claim_id AS op_claim,o.result_id AS op_result
    FROM dot_agents a INDEXED BY da_path_active JOIN dot_roots r USING(root_id)
    LEFT JOIN dot_operations o ON o.rowid=(SELECT o.rowid FROM dot_operations o WHERE o.agent_id=a.agent_id
      AND ${CURRENT_OPERATION} ORDER BY o.rowid DESC LIMIT 1)
    WHERE a.job=? AND a.kind='worker' AND a.retired_at IS NULL ORDER BY a.rowid`, job), checkers = checkersOf(live);
  return live.map(w => {
      const dot = String(w.dot), id = String(w.agent_id), sendable = dotWork.get(dot)?.reason === null;
      const checker = w.state === 'idle' ? checkers.get(w.agent_id) : undefined;
      const heard = w.state === 'busy' ? hooks.dotTaskHeardAt(w, w.op_claim) : null, stopped = heard === null ? null : hooks.dotStoppedAt(w, heard);
      if (w.state === 'busy' && w.thread) atWork.push([id, String(w.thread)]);
      const question = (w.attention === 'question' || w.attention === 'blocked') ? String(w.attention_message_id) : '';
      const answerable = w.state === 'busy' && !!question && open.has(question) && !blocked(dot) && !approverOnly.has(id) &&
        !viewOnly && active(dot) && hooks.dotRole(dot) === 'workers';
      const noAddition = w.state === 'idle' ? undefined : !approver ? 'device'
        : hooks.dotNoAddition(w, { kind: w.op_kind, outcome: w.op_outcome, task_id: w.op_task, result_id: w.op_result }, stopped !== null);
      return {
        id:w.agent_id,alias:w.alias,dot:w.dot,path:w.path,
        model:{requested:w.requested_model??null},
        effort:{requested:w.requested_effort??null},
        state:w.state,attention:w.attention,attentionMessageId:w.attention_message_id,lastContactAt:iso(contacts.get(id)?.at??w.last_seen_at),
        controlledBy:w.controller === 'owner' ? 'owner' : 'lead', opId:w.op_id ?? null,
        checks: checks(r.sql, w), checkedBy: checker, helpers: helpersOf(w),
        ...(checker ? { idle:false } : w.state === 'idle' && { endsAt:unusedUntil(w.created_at, w.updated_at) }),
        ...(heard !== null && { taskHeardAt:iso(heard) }), ...(stopped !== null && { stoppedAt:iso(stopped), ...hooks.dotEndOf(w, heard) }),
        ...(w.op_outcome === 'queued' && hooks.dotWaits(id)),
        ...(hooks.dotAccessReused(w.op_control) && { accessReused:true }),
        canCheck:sendable,
        canRetire:!viewOnly,
        activeOp:['queued','claimed','sent','uncertain'].includes(String(w.op_outcome)) ? {kind:w.op_kind,outcome:w.op_outcome} : null,
        canSend:w.state === 'idle' && !checker && sendable,
        // Something more for what it is at, and why not, by the rules that the request itself meets.
        ...(noAddition !== undefined && { canAdd:sendable && noAddition === null, ...(noAddition !== null && { noAddition }) }),
        answerId:answerable ? question : null,
      };
    });
}

/** The room as the page shows it. The page asks every few seconds. */
export function roomView(r: RoomPage) {
  const { storage, sql, dots, hooks, url, files, revision, unreachable, policy, session, viewOnly, led, grants, mark, historyRows, job, c, online, catalog, permission, blocked, open } = r;
  const size = sizeOf(r), asked = url.searchParams.get('task') ?? '', watched = /^m\d{1,15}$/.test(asked) ? firstOf(r, asked) : undefined;
  storage.transactionSync(() => policy.refresh(job, Date.now()));
  const approvals = policy.recent(job, historyRows);
  const { engagedIds, contacts } = contactsOf(r);
  // An OAuth-connected Dot stays visible with zero or several subscriptions. Sending still needs exactly one.
  // Dot workers: availability from the live grants, independent of whether the Dot is online right now.
  const openWorkers = hooks.dotOpen(), notes = new Map(hooks.dotNotes().map(({ dot, state, since, waiting }) => [dot, { state, since, waiting }]));
  const slots = usedDots(sql, dots, pollRows).map(id => ({ id, role: hooks.dotRole(id), down: unreachable(id) })).filter(({ id, down }) => !down || hooks.dotConnected(id));
  const waiting = new Map(historyRows(`SELECT DISTINCT q.dot,r.root_id,r.agent_list FROM dot_seats q
    JOIN dot_operations o ON o.op_id=q.op_id JOIN dot_roots r ON r.root_id=o.root_id
    WHERE q.reason IS NOT NULL AND q.again IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM dot_silent z WHERE z.dot=q.dot AND z.back IS NULL)`).map(r => [String(r.dot),r]));
  const dotWork = new Map(slots.map(({ id, role, down }) => {
    const reason = role !== 'workers' ? 'role_off'
      : !hooks.dotSingle(id, grants) ? 'not_single'
      : down ?? (viewOnly ? 'read_access' : null);
    const seat = waiting.get(id);
    return [id, { available: reason === null, reason, ...openWorkers.get(id) ?? { open: 0, busy: 0 }, ...(seat && (openWorkers.get(id)?.busy ?? 0) < 6 && { others:otherSeats(sql,seat.root_id,seat.agent_list,a=>a.job===job) }), ...(notes.has(id) && { note: notes.get(id) }) }];
  }));
  const targets: Json[] = slots.map(({ id, role, down }) => {
    const disabled = role !== 'workers' || blocked(id) || !!down;
    // dotConnected reports only the live grants, never subscriptions, past activity or the PC being online.
    return { id, kind:'dot', role, dotLook: hooks.dotLook(id), providerId:null, host:'Dot', online:online && !down, disabled,
      dotConnected: hooks.dotLive(id, grants), dotWork: dotWork.get(id) };
  });
  targets.push(...pcTargets(r));
  // One more than asked for tells whether older ones follow.
  const latest = history(r, undefined, size + 1), messages = latest.slice(0, size), page = messages.length;
  // Where the page ends: what was added to it from further back does not count.
  const more = latest.length > size, oldest = messages[page - 1]?.id ?? null, previous = latest[size]?.id;
  for (const id of open.keys()) if (!messages.some((m) => m.id === id)) messages.push(...history(r, String(id)));
  // Every result the Inbox counts as awaiting acceptance stays actionable here, with its instruction,
  // even when both are older than the visible page.
  const shown = new Set(messages.map(m => String(m.id)));
  const older = pendingResults(r, job)
    .flatMap(r => [r.id, r.turn, r.instruction].filter(id => id != null).map(String))
    .filter(id => !shown.has(id) && !!shown.add(id));
  const task = watched ? taskMail(r, watched, asked) : [];
  // So does the work under way, with the last word on it, and the whole of the one task the page is looking at.
  older.push(...[...underWay(r), ...notStarted(r), ...task].filter(id => !shown.has(id) && !!shown.add(id)));
  if (older.length) messages.push(...history(r, older));
  // An id is its number in the order of arrival.
  if (messages.length > page) messages.sort((x, y) => Number(String(y.id).slice(1)) - Number(String(x.id).slice(1)));
  const threads = threadsOf(r, messages);
  const atWork: AtWork = [];
  const dotWorkers = workersOf(r, dotWork, contacts, atWork);
  // PC profiles are already targets. Activity is this room's own mail only, never the key's use elsewhere.
  const agents = historyRows(`SELECT k.id,k.label,k.rooms,k.expires_at
    FROM agent_keys k INDEXED BY key_external WHERE k.kind='agent' AND k.revoked_at IS NULL AND k.hash<>'device-only'
      AND NOT EXISTS (SELECT 1 FROM console_profiles p WHERE p.job=? AND p.label=k.label) ORDER BY k.rowid`,job)
    .filter(k => Number(k.expires_at)>Date.now() && covers(JSON.parse(String(k.rooms)),job))
    .map(k => ({id:k.id,label:k.label,lastUsedAt:iso(contacts.get(String(k.label))?.last??null)}));
  const dotWorkerOptions = { models: [...DOT_WORKER_MODELS], defaultModel: DOT_WORKER_MODELS[0],
    efforts: [...DOT_WORKER_EFFORTS], defaultEffort: 'max' };
  return ok({ mark, job, ...(!viewOnly && c.folder && { folder:c.folder }), hostId: c.host_id, projectId: c.project_id, ...(c.room_name && {roomName:c.room_name}), ...(isCliRoom(c) && {cli:true}), ...(led(job).size && {led:true}), revision: revision(job), targets,
    attach: { refused: files.refusal(c.host_id, !!c.active, session.access), bytes: FILE_BYTES, count: FILES_AT_ONCE }, dotWorkerOptions,
    participants:{dotWorkers,agents,engagedIds}, ...hooks.dotActivity(job, atWork), dotRequests: hooks.dotRequests(job), dotTeams: hooks.dotTeams(job), messages: messages.reverse(), more, oldest, previous,
    ...(watched && { task: { id: watched, ids: task } }), names: namesOf(r, messages), ...(catalog && {threads}), permission, approvals });
}
