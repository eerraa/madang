import { checkersOf, checks } from '../dot/chain';
import { helpersOf } from '../dot/helpers';
import { type Ends, unusedUntil } from '../dot/agents';
import { forbidden, iso } from '../mail/core';
import { CURRENT_OPERATION } from '../mail/evidence';
import type { Page } from './context';
import { type Json, dotWorkerInput, ok, outcomeStatus, parse } from './schemas';

// One active worker in this exact room, with its Dot.
export const workerDot = ({ one }: Page, job: string, worker: string) => one(`SELECT r.dot FROM dot_agents a JOIN dot_roots r USING(root_id)
  WHERE a.agent_id=? AND a.job=? AND a.kind='worker' AND a.retired_at IS NULL`, worker, job)?.dot as string | undefined;

/** The owner starts, tells, checks or ends a worker, or adds to what it is at. */
export async function dotWorkerRequest(p: Page, body: unknown) {
  const { hooks, starts, session, actor, viewOnly, approver, usable, grants } = p;
  const input = parse(dotWorkerInput, body);
  const { job, request, op } = input;
  // Both run inside the worker transaction, so no change between these checks and the write is missed.
  // authGuard runs first: the room is this Console's and the device may start work.
  const authGuard = () => {
    if (!session.current()) return forbidden('device_access');
    if (!usable(job)) return forbidden('room_unavailable');
    if (viewOnly) return forbidden('device_access');
    return null;
  };
  // guard runs only for new work. A committed request replays its receipt even after these changed.
  const guard = () => {
    if (!usable(job)) return forbidden('room_unavailable');
    // Ending a worker only takes access away, so it needs no budget or reachable Dot.
    if (op === 'retire') return null;
    // What it is at may do more than this device hands out. So only one that may approve adds to it.
    if (op === 'add' && !approver) return forbidden('device_access', { reason: 'device' });
    const refused = starts.refusal(job, 'dot' in input ? input.dot : workerDot(p, job, input.worker));
    return refused === null ? null : forbidden(refused);
  };
  // Only a device that may approve hands out more than read-only work.
  const via = { console: true as const, authGuard, guard, deadline: starts.deadline, readOnly: session.access !== 'approve' || !session.hash };
  const result = op === 'spawn'
    ? await hooks.dotWorker('dot-worker-spawn', { job, dot: input.dot, request, apply: true, grants,
        workers: [{ model: input.model, effort: input.effort, count: 1 }], brief: input.brief, ...(input.recheck === false && { recheck: false }),
        ...(input.lead && { lead: input.lead }) }, via)
    : op === 'send'
      ? await hooks.dotWorker('dot-worker-send', { job, worker: input.worker, body: input.body, ...(input.recheck === false && { recheck: false }), request, grants }, via)
    : op === 'add'
      ? await hooks.dotWorker('dot-worker-send', { job, worker: input.worker, body: input.body, addition: true, expectedOpId: input.expectedOpId, request, grants }, via)
    : op === 'retire'
      ? await hooks.dotWorker('dot-worker-retire', { job, worker: input.worker, request, expectedOpId: input.expectedOpId, expectedEnds: input.expectedEnds, force: input.force }, via)
      : await hooks.dotWorker('dot-worker-check', { job, worker: input.worker, request, grants }, via);
  if ('error' in result) {
    // ends: others would end with it by now (dot/service.ts), and the page asks again, with those. reason: why it takes no addition (dot/look.ts).
    const { ends, reason } = (result.error.data ?? {}) as { ends?: Ends; reason?: string };
    return Response.json({ error: result.error.message, ...(ends && { ends }), ...(reason && { reason }) }, { status: outcomeStatus(result.error.code) });
  }
  // An addition starts nothing, so it is no operation.
  const worker = (result.ok.workers as Json[]).at(-1)!, operation = (result.ok.operations as Json[] | undefined)?.at(-1);
  const replayed = result.ok.replayed === true;
  // The browser sees outcomes only, never control or claim IDs.
  const opView = (o: Json) => ({ opId: o.opId, kind: o.kind, outcome: o.outcome, taskId: o.taskId });
  if (!replayed) hooks.audit('console-dot-' + op, { job, dot: worker.dot, worker: worker.id, request, actor });
  return ok({ op, request, replayed, worker, ...(operation ? { operation: opView(operation), taskId: operation.taskId } : { taskId: result.ok.taskId, addedId: result.ok.addedId }),
    ...(result.ok.describing === true && { describing: true }), ...(op === 'retire' && { ended: result.ok.ended }), next: result.ok.next });
}

// The workers open in every room, by Dot: what ChatGPT counts. Asked for when the owner opens the list, never polled.
export function openDotWorkers(p: Page) {
  const { hooks, rows, viewOnly, usable, historyRows } = p;
  const rooms = rows("SELECT c.job,r.state FROM console_rooms c JOIN rooms r USING(job)").filter(r => usable(String(r.job)));
  const visible = new Set(rooms.map(r=>String(r.job)));
  const shown = new Set(rooms.filter(r => r.state === 'open').map(r => String(r.job)));
  const ended = historyRows(`SELECT a.agent_id,a.alias,a.job,a.checks,r.dot,a.created_at,a.retired_at,a.retire_reason
    FROM dot_agents a INDEXED BY da_retired JOIN dot_roots r USING(root_id)
    WHERE a.kind='worker' AND a.retired_at IS NOT NULL AND a.job IN (SELECT value FROM json_each(?))
    ORDER BY a.retired_at DESC,a.rowid DESC LIMIT 20`, JSON.stringify(rooms.map(r => r.job))).map(w => ({
      id:w.agent_id, alias:w.alias, dot:w.dot, job:w.job, createdAt:iso(w.created_at), endedAt:iso(w.retired_at),
      reason:w.retire_reason, checks:checks(p.sql, w),
    }));
  const live = historyRows(`SELECT a.agent_id,a.path,a.job,a.alias,a.checks,a.requested_effort,r.dot,r.agent_list,a.kind,a.state,a.attention,a.active_task_id,a.last_seen_at,a.created_at,o.op_id,o.kind AS op_kind,o.task_id AS op_task,o.outcome,o.claim_id,o.updated_at,
      EXISTS(SELECT 1 FROM dot_parts p JOIN dot_teams t USING(task_id) JOIN dot_agents l ON l.agent_id=t.lead_id
        WHERE p.agent_id=a.agent_id AND l.retired_at IS NULL AND l.active_task_id=t.task_id) AS part,
      EXISTS(SELECT 1 FROM dot_teams t WHERE t.task_id=a.active_task_id) AS leads
    FROM dot_agents a INDEXED BY da_path_active JOIN dot_roots r USING(root_id)
    LEFT JOIN dot_operations o ON o.rowid=(SELECT o.rowid FROM dot_operations o WHERE o.agent_id=a.agent_id
      AND ${CURRENT_OPERATION} ORDER BY o.rowid DESC LIMIT 1)
    WHERE a.kind='worker' AND a.retired_at IS NULL ORDER BY r.dot,a.job,a.rowid`), checkers = checkersOf(live);
  return ok({ ended, workers: live.map(w => {
      const job = String(w.job), here = shown.has(job), heard = w.state === 'busy' ? hooks.dotTaskHeardAt(w, w.claim_id) : null;
      const checker = w.state === 'idle' ? checkers.get(w.agent_id) : undefined;
      return { id: w.agent_id, alias: w.alias, dot: w.dot, job, state: w.state, attention: w.attention, lastContactAt: iso(w.last_seen_at),
        checks: checks(p.sql, w), checkedBy: checker, helpers: visible.has(job) ? helpersOf(w) : undefined, effort:{requested:w.requested_effort},
        activeOp:['queued','claimed','sent','uncertain'].includes(String(w.outcome)) ? {kind:w.op_kind,outcome:w.outcome} : null,
        ...(checker ? { canSend:false } : w.state === 'idle' && { endsAt: unusedUntil(w.created_at, w.updated_at) }),
        ...(w.part && { part: true }), ...(w.leads && { ends: hooks.dotEnds(w.active_task_id) }), ...(w.outcome === 'queued' && hooks.dotWaits(String(w.agent_id))), ...(w.state === 'busy' && hooks.dotStoppedAt(w, heard) !== null && { stopped: true, ...(hooks.dotEndOf(w, heard).neverStarted === true && { neverStarted: true }) }), ...(!here && { closed: true }),
        // Idle, asked nothing and in no lead's work, so ending it loses nothing.
        idle: !checker && !w.part && w.state === 'idle' && !w.attention && !['queued', 'claimed', 'sent', 'uncertain'].includes(String(w.outcome)),
        ...(here && w.op_id && !viewOnly && { opId: w.op_id }) };
    }), dots: hooks.dotNotes() });
}
