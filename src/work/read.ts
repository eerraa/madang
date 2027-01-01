// P2 read-only managed-work queries for the owner and leads: work-summary and work-read.
import { Outcome, RpcError, READ_BUDGET, bad, forbidden, inScope, provenance, bytesOf, iso, Row } from '../mail/core';
import { SUPERSEDED, WORKER_HELD } from '../mail/evidence';
import { publicJob,callerKey } from '../mail/policy';
import { remainingRuns, WORK_REQUEST_ID } from './store';
import type { MailService } from '../mailbox';

export const WORK_READ_ACTIONS = ['work-summary', 'work-read','work-request'] as const;
const SUMMARY_LIMIT = 100;
const READ_DEFAULT_BYTES = 32 * 1024;

type Viewer = { root: true } | { root: false; controllers: string[]; subject?: string };

/**
 * Who may see which runs. Admin calls are principal pc: the root key sees every run; a lead key needs the
 * job in its scope and sees runs the owner controls or that it controls itself (manual key id, or the
 * session subject of an automatic lease, so a renewed lease keeps its runs).
 */
function viewer(service: MailService, job: string, keyId: string | undefined): Viewer | { error: RpcError } {
  const ck = callerKey(service, 'pc', keyId);
  if ('error' in ck) return ck;
  const key = ck.key;
  if (!key) return { root: true };
  if (key.kind !== 'lead') return forbidden('outside_scope');
  if (!inScope(key, job)) return forbidden('outside_scope');
  const lease = service.sql.exec(`SELECT subject FROM lead_leases WHERE key_id=? AND job=? AND ended_at IS NULL
    AND expires_at>? AND NOT EXISTS(SELECT 1 FROM lead_blocks b WHERE b.subject=lead_leases.subject)`,
    key.id,job,Date.now()).toArray()[0];
  return { root: false, controllers: lease ? [key.id, String(lease.subject)] : [key.id],
    ...(lease && {subject:String(lease.subject)}) };
}
const visible = (v: Viewer, run: Row) =>
  v.root || run.controller_kind === 'owner' || (run.controller_kind === 'lead' && v.controllers.includes(String(run.controller_id)));

export function readWork(service: MailService, action: string, input: Record<string, unknown>, keyId?: string): Outcome<Record<string, unknown>> {
  if (!(WORK_READ_ACTIONS as readonly string[]).includes(action)) return bad('unknown admin action');
  if (typeof input.job !== 'string' || !publicJob(input.job)) return bad('job is required');
  const job = input.job;
  const v = viewer(service, job, keyId);
  if ('error' in v) return v;
  if (action==='work-request') {
    const controller = v.root ? 'owner' : v.subject;
    if (!controller) return forbidden('worker_lease_required');
    const request=input.request;
    if (typeof request!=='string' || !WORK_REQUEST_ID.test(request)) return bad('invalid request');
    // The original actor, not general visibility of the run, authorizes receipt lookup.
    const q=service.sql.exec(`SELECT w.action,w.input_hash,w.receipt_json,r.state FROM work_requests w
      JOIN work_runs r ON r.run_id=json_extract(w.receipt_json,'$.runId') AND r.job=?
      WHERE w.controller_id=? AND w.request_id=? AND w.status='committed'`,job,controller,request).toArray()[0];
    return {ok:q?{job,request,status:'committed',action:q.action,inputHash:q.input_hash,
      receipt:JSON.parse(String(q.receipt_json)),state:q.state}:{job,request,status:'absent'}};
  }
  return action === 'work-summary' ? summary(service, job, v, input) : history(service, job, v, input);
}

function summary(service: MailService, job: string, v: Viewer, input: Record<string, unknown>): Outcome<Record<string, unknown>> {
  const limit = Math.min(SUMMARY_LIMIT, Math.max(1, Math.floor(Number(input.limit ?? 50)) || 50));
  const cursor = Math.max(0, Math.floor(Number(input.cursor ?? 0)) || 0);
  let where = 'r.job=? AND r.rowid>?';
  const params: SqlStorageValue[] = [job, cursor];
  if (input.parentRunId != null) { where += ' AND r.parent_run_id=?'; params.push(String(input.parentRunId)); }
  if (input.state != null) { where += ' AND r.state=?'; params.push(String(input.state)); }
  if (!v.root) {
    where += ` AND (r.controller_kind='owner' OR (r.controller_kind='lead' AND r.controller_id IN (${v.controllers.map(() => '?').join(',')})))`;
    params.push(...v.controllers);
  }
  const rows = service.sql.exec(`SELECT r.rowid AS cursor,r.*,a.outcome,a.attribution,a.external_stop_state,a.result_id,a.result_submission_id,
      EXISTS(SELECT 1 FROM work_result_requests q WHERE q.run_id=r.run_id AND q.attempt_id=a.attempt_id
        AND q.state='open') AS submission_pending,
      c.acceptance_id,c.local_settlement_pending AS acceptance_settlement_pending
    FROM work_runs r LEFT JOIN work_attempts a ON a.attempt_id=r.current_attempt_id
    LEFT JOIN work_acceptances c ON c.run_id=r.run_id
    WHERE ${where} ORDER BY r.rowid LIMIT ?`, ...params, limit + 1).toArray();
  const runs = rows.slice(0, limit).map((r) => ({
    runId: r.run_id,
    rootInstructionId: r.root_instruction_id,
    parentRunId: r.parent_run_id,
    relationKind: r.relation_kind,
    controllerKind: r.controller_kind,
    assigneeKind: r.assignee_kind,
    assigneeId: r.assignee_id,
    state: r.state,
    attemptId: r.current_attempt_id,
    resultId: r.result_id,
    submissionId: r.result_submission_id,
    submissionPending: !!r.submission_pending,
    pendingAnswerId: r.pending_answer_id,
    attentionMessageId: r.latest_attention_message_id,
    attemptNo: Number(r.current_generation),
    attemptOutcome: r.outcome ?? null,
    attribution: r.attribution ?? null,
    externalStopState: r.external_stop_state ?? null,
    usedRuns: Number(r.used_external_runs),
    maxRuns: Number(r.max_external_runs),
    remainingRuns: remainingRuns(service.sql, String(r.run_id)),
    deadlineAt: Number(r.deadline_at),
    resultFormat: r.result_format,
    hostId: r.host_id,
    verifyMode: r.verify_mode,
    specHash: r.spec_hash,
    ...verification(service.sql, r),
    acceptanceState: r.acceptance_id !== null ? 'accepted' : r.state === 'pending_review' ? 'pending_review' : 'none',
    acceptanceId: r.acceptance_id,
    ...(r.acceptance_id !== null ? { localSettlementPending: Number(r.acceptance_settlement_pending) === 1 } : {}),
    attention: r.latest_attention,
    latestReportPreview: r.latest_report_preview,
    historyIncomplete: Number(r.history_incomplete) === 1,
    roomDeleted: Number(r.room_deleted) === 1,
    eventGap: Number(r.event_gap) === 1,
    eventConflict: Number(r.event_conflict) === 1,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  }));
  const more = rows.length > limit;
  return { ok: { job, runs, more, nextCursor: runs.length ? Number(rows[runs.length - 1].cursor) : cursor } };
}

/**
 * Latest receipt per logical check for the current submission of the current attempt, from the run's
 * designated host and trusted verifiers only. A newer check number always wins, so a later failure is never
 * hidden behind an older pass. Receipt order is all the server knows: the host's prepared number is confirmed
 * only by work-state before acceptance.
 */
function verification(sql: SqlStorage, r: Row): Record<string, unknown> {
  if (r.submission_pending) return { verificationState: 'awaiting_submission', checks: [] };
  if (r.verify_mode === 'none') return { verificationState: 'not_required', checks: [] };
  let spec: { requiredCheckIds?: unknown; trustedVerifierRefs?: unknown } = {};
  try { spec = JSON.parse(String(r.spec_json)); } catch { return { verificationState: 'spec_invalid', checks: [] }; }
  const required = Array.isArray(spec.requiredCheckIds) ? spec.requiredCheckIds.map(String) : [];
  const trusted = new Set(Array.isArray(spec.trustedVerifierRefs) ? spec.trustedVerifierRefs.map(String) : []);
  const sub = r.current_attempt_id === null ? null : sql.exec(`SELECT submission_id FROM work_submissions
    WHERE run_id=? AND attempt_id=? AND state='current'`, r.run_id, r.current_attempt_id).toArray()[0];
  if (!sub) return { verificationState: 'awaiting_submission', checks: [] };
  // Untrusted receipts are dropped before the newest number per check is chosen.
  const newest = new Map<string, Row>();
  for (const c of sql.exec(`SELECT check_id,check_no,verdict,reason_code,required_covered,out_of_scope_count,receipt_id,verifier_ref,revision
      FROM work_verifications WHERE run_id=? AND attempt_id=? AND submission_id=? AND spec_hash=? AND host_id=?
      ORDER BY check_id,check_no`, r.run_id, r.current_attempt_id, sub.submission_id, r.spec_hash, r.host_id))
    if (trusted.has(String(c.verifier_ref))) newest.set(String(c.check_id), c);
  const checks = [...newest.values()].map((c) => ({ checkId: c.check_id, checkNo: Number(c.check_no), verdict: c.verdict,
    reasonCode: c.reason_code, requiredCovered: Number(c.required_covered) === 1, outOfScopeCount: Number(c.out_of_scope_count),
    receiptId: c.receipt_id, verifierRef: c.verifier_ref, revision: c.revision, required: required.includes(String(c.check_id)) }));
  const byId = new Map(checks.map((c) => [String(c.checkId), c]));
  let state: string;
  if (checks.some((c) => c.verdict === 'failed' && (c.required || r.verify_mode === 'optional'))) state = 'failed';
  else if (r.verify_mode === 'required')
    state = required.every((id) => byId.get(id)?.verdict === 'passed' && byId.get(id)?.requiredCovered) ? 'passed' : 'pending';
  else state = !checks.length ? 'skipped' : checks.every((c) => c.verdict === 'passed') ? 'passed' : 'pending';
  return { verificationState: state, submissionId: sub.submission_id, checks };
}

function history(service: MailService, job: string, v: Viewer, input: Record<string, unknown>): Outcome<Record<string, unknown>> {
  const sql = service.sql;
  if (typeof input.runId !== 'string') return bad('runId is required');
  const run = sql.exec('SELECT * FROM work_runs WHERE run_id=? AND job=?', input.runId, job).toArray()[0];
  if (!run) return bad('unknown runId');
  if (!visible(v, run)) return forbidden('work_run_forbidden');
  const runId = String(run.run_id);
  const after = Math.max(0, Math.floor(Number(input.afterSeq ?? 0)) || 0);
  const limit = Math.min(50, Math.max(1, Math.floor(Number(input.limit ?? 20)) || 20));
  const maxBytes = Math.min(READ_BUDGET, Math.max(1024, Math.floor(Number(input.maxBytes ?? READ_DEFAULT_BYTES)) || READ_DEFAULT_BYTES));
  // Roles of referenced messages, so a reader can tell the instruction, materials, answers and results apart.
  const roles = new Map<string, { role: string; attemptNo?: number }>();
  const note = (id: SqlStorageValue, role: string, attemptNo?: SqlStorageValue) => {
    if (id !== null && !roles.has(String(id))) roles.set(String(id), { role, ...(attemptNo != null ? { attemptNo: Number(attemptNo) } : {}) });
  };
  note(run.root_instruction_id, 'instruction');
  for (const a of sql.exec('SELECT generation,answer_id,dispatch_message_id,result_id FROM work_attempts WHERE run_id=? ORDER BY generation', runId)) {
    note(a.result_id, 'result', a.generation);
    note(a.answer_id, 'answer', a.generation);
    note(a.dispatch_message_id, 'dispatch', a.generation);
  }
  note(run.pending_answer_id, 'answer');
  for (const m of sql.exec('SELECT message_id,role FROM work_materials WHERE run_id=?', runId)) note(m.message_id, String(m.role));
  note(run.latest_report_id, 'report');
  note(run.latest_attention_message_id, 'attention');
  // Reuse the authorized references above. Eight UNION arms exceed the
  // Durable Object compound SELECT limit even though desktop SQLite accepts them.
  const ids = JSON.stringify([...roles.keys()]);
  const rows = sql.exec(`SELECT m.seq,m.id,m.job,m.principal,m.from_label,m.to_,m.kind,m.body,m.supersedes,m.reply_to,m.created_at,
      ${SUPERSEDED} AS superseded,EXISTS(SELECT 1 FROM mail_set_aside h WHERE h.message_id=m.id) AS aside
    FROM messages m WHERE m.job=? AND m.job NOT LIKE '~%' AND m.seq>? AND NOT ${WORKER_HELD}
      AND m.id IN (SELECT value FROM json_each(?))
    ORDER BY m.seq LIMIT ?`,
  job, after, ids, limit + 1).toArray();
  const messages: Record<string, unknown>[] = [];
  let used = 0;
  let more = rows.length > limit;
  for (const r of rows.slice(0, limit)) {
    const cost = bytesOf(String(r.body)) + 400;
    if (messages.length > 0 && used + cost > maxBytes) { more = true; break; }
    used += cost;
    messages.push({
      seq: Number(r.seq), id: r.id, job: r.job, principal: r.principal, from: r.from_label, to: r.to_, kind: r.kind,
      provenance: provenance(r.principal, r.kind), ...(roles.get(String(r.id)) ?? { role: 'reply' }),
      ...(r.aside ? { disposition: 'historical' } : {}),
      body: r.body, supersedes: r.supersedes, replyTo: r.reply_to, superseded: Number(r.superseded) === 1,
      at: iso(r.created_at),
    });
  }
  // A reference whose message is gone (archive, emergency prune, room deletion) is reported, never an error.
  const present = new Set(sql.exec('SELECT id FROM messages WHERE id IN (SELECT value FROM json_each(?))', ids).toArray().map((r) => String(r.id)));
  const missing = new Set([...roles.keys()].filter((id) => !present.has(id)));
  for (const l of sql.exec('SELECT message_id FROM work_message_losses WHERE run_id=?', runId)) missing.add(String(l.message_id));
  const missingMessageIds = [...missing].sort();
  return { ok: {
    runId, job, state: run.state, attemptNo: Number(run.current_generation), messages,
    nextSeq: messages.length ? Number(messages[messages.length - 1].seq) : after, more, bytesUsed: used,
    incomplete: Number(run.history_incomplete) === 1 || missingMessageIds.length > 0, missingMessageIds,
  } };
}
