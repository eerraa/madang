// P2 managed-work store: request claim -> record -> receipt, idempotent replay, conflict and rollback,
// the first record of every write (a new attempt), and history-loss marking for the retention paths.
import { Outcome, RpcError, bad, conflict, canonical, WORK_WRITE_ACTIONS } from '../mail/core';
import { WORK_OPEN_STATES, workClosed } from '../storage/work-schema';

export const WORK_RUN_ID = /^wr_[0-9a-f]{24}$/;
export const WORK_ATTEMPT_ID = /^wa_[0-9a-f]{24}$/;
export const WORK_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/;
export { WORK_WRITE_ACTIONS };
export type WorkWriteAction = (typeof WORK_WRITE_ACTIONS)[number];

/** The prepared retention conditions over messages columns that markWorkLoss accepts. */
export const WORK_LOSS_ARCHIVE = "job NOT LIKE '~%' AND seq<=?"; // archive-confirm: PUBLIC_JOB AND seq<=?
export const WORK_LOSS_PRUNE = 'seq<=?'; // emergencyPrune
export const WORK_LOSS_ROOM = 'job=?'; // room-archive-confirm, deleteConsoleRoom
const LOSS_CONDITIONS: readonly string[] = [WORK_LOSS_ARCHIVE, WORK_LOSS_PRUNE, WORK_LOSS_ROOM];

type Storage = { transactionSync<T>(closure: () => T): T };

/** Thrown inside a work request to roll back everything, the pending claim included, and return outcome. */
export class WorkRollback extends Error {
  constructor(readonly outcome: { error: RpcError }) {
    super(outcome.error.message);
  }
}
/** -32009 with data; core's conflict() carries a message only. */
export const refuse = (message: string, data?: unknown): { error: RpcError } => ({ error: { code: -32009, message, data } });
export const rollback = (outcome: { error: RpcError }): never => {
  throw new WorkRollback(outcome);
};

export function newWorkId(prefix: 'wr_' | 'wa_' | 'wv_' | 'wac_'): string {
  return prefix + Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');
}

/** canonical(input) SHA-256 in lowercase hex. Computed before the synchronous transaction. */
export async function workInputHash(input: unknown): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(input))));
  return Array.from(d, (n) => n.toString(16).padStart(2, '0')).join('');
}

export type WorkRequest = { controllerId: string; requestId: string; action: WorkWriteAction; inputHash: string };
export type WorkReceipt = Record<string, unknown>;

/**
 * Run one managed write as a single transaction:
 *   1. same controller and request with the same action and input hash -> the stored receipt, replayed:true, no write;
 *      a different action or hash -> -32009 request_conflict, no write;
 *   2. claim: INSERT work_requests(status='pending') is the first write, so a work_attempts row can reference it;
 *   3. work(now) records the change; an error outcome, a WorkRollback or a constraint failure rolls everything back;
 *   4. receipt: UPDATE work_requests to committed with the receipt is the last write.
 * The committed store never keeps a pending row.
 */
export function workRequest<T extends WorkReceipt>(storage: Storage, sql: SqlStorage, req: WorkRequest,
  work: (now: number) => Outcome<T>, now = Date.now()): Outcome<T & { replayed: boolean }> {
  if (typeof req.controllerId !== 'string' || !req.controllerId || req.controllerId.length > 128) return bad('invalid controller');
  if (typeof req.requestId !== 'string' || !WORK_REQUEST_ID.test(req.requestId)) return bad('request must be 8-128 safe characters');
  if (!(WORK_WRITE_ACTIONS as readonly string[]).includes(req.action)) return bad('unknown work action');
  if (typeof req.inputHash !== 'string' || !/^[0-9a-f]{64}$/.test(req.inputHash)) return bad('invalid input hash');
  try {
    return storage.transactionSync((): Outcome<T & { replayed: boolean }> => {
      const prev = sql.exec('SELECT action,input_hash,status,receipt_json FROM work_requests WHERE controller_id=? AND request_id=?',
        req.controllerId, req.requestId).toArray()[0];
      if (prev) {
        if (prev.action !== req.action || prev.input_hash !== req.inputHash) return conflict('request_conflict');
        // A pending row cannot survive a committed transaction; treat one as damage, never as a receipt.
        if (prev.status !== 'committed') return conflict('request_incomplete');
        return { ok: { ...(JSON.parse(String(prev.receipt_json)) as T), replayed: true } };
      }
      sql.exec(`INSERT INTO work_requests(controller_id,request_id,action,input_hash,status,receipt_json,created_at)
        VALUES(?,?,?,?,'pending',NULL,?)`, req.controllerId, req.requestId, req.action, req.inputHash, now);
      const result = work(now);
      if ('error' in result) throw new WorkRollback(result);
      const { replayed: _ignored, ...receipt } = result.ok as T & { replayed?: unknown };
      const done = sql.exec(`UPDATE work_requests SET status='committed',receipt_json=?,committed_at=?
        WHERE controller_id=? AND request_id=? AND status='pending'`, JSON.stringify(receipt), now, req.controllerId, req.requestId);
      if (done.rowsWritten !== 1) throw new WorkRollback(conflict('request_incomplete'));
      return { ok: { ...(receipt as T), replayed: false } };
    });
  } catch (e) {
    if (e instanceof WorkRollback) return e.outcome;
    // transactionSync has already rolled back. A constraint is a domain refusal, not a server fault.
    if (e instanceof Error && /constraint/i.test(e.message)) return refuse('work_constraint', { detail: e.message.slice(0, 200) });
    throw e;
  }
}

export type AttemptCause = 'initial' | 'confirmed_resume' | 'explicit_resume';
export type ResumeReason = 'interruption_cleared' | 'decision_resolved' | 'follow_up_approved' | 'explicit_uncertain_resume';
export type NewAttempt = {
  runId: string;
  controllerId: string;
  requestId: string;
  /** The caller's view of work_runs.current_attempt_id: null for the first attempt. */
  expectedPrevAttemptId: string | null;
  cause: AttemptCause;
  resume?: { reason: ResumeReason; explicitAck: boolean; decisionRef?: string | null; riskAck?: unknown };
  answerId?: string | null;
  attemptId?: string;
};
export type AttemptRecord = { runId: string; attemptId: string; attemptNo: number; prevAttemptId: string | null;
  outcome: string; remainingRuns: number };

const OPEN_ATTEMPT = "('binding_pending','queued','claimed','running','awaiting_answer','uncertain','submitted')";

/**
 * Inside workRequest only (it needs the claimed work_requests row): compare-and-set the run's current attempt,
 * supersede the previous one and insert the next generation. Refusals throw WorkRollback so the claim goes too.
 * A run bound to a host (grant_ref) starts in binding_pending: nothing wakes a model before the first ready.
 */
export function beginAttempt(sql: SqlStorage, now: number, a: NewAttempt): AttemptRecord {
  const run = sql.exec('SELECT * FROM work_runs WHERE run_id=?', a.runId).toArray()[0];
  if (!run) return rollback(bad('unknown runId'));
  if (workClosed(run.state)) return rollback(conflict('run_closed'));
  const prev = run.current_attempt_id === null ? null : String(run.current_attempt_id);
  if (prev !== a.expectedPrevAttemptId) return rollback(refuse('generation_conflict', { currentAttemptId: prev }));
  if ((prev === null) !== (a.cause === 'initial')) return rollback(bad('cause does not match the attempt'));
  if (now >= Number(run.deadline_at)) return rollback(conflict('deadline_passed'));
  if (prev !== null) {
    if (Number(run.event_gap) || Number(run.event_conflict)) return rollback(conflict('event_reconciliation_required'));
    if (Number(run.history_incomplete)) return rollback(conflict('incomplete_history'));
  }
  const remaining = remainingRuns(sql, a.runId);
  if (remaining < 1) return rollback(conflict('budget_exhausted'));
  const attemptId = a.attemptId ?? newWorkId('wa_');
  if (!WORK_ATTEMPT_ID.test(attemptId)) return rollback(bad('invalid attemptId'));
  const bound = run.grant_ref !== null;
  const outcome = bound ? 'binding_pending' : 'queued';
  if (prev !== null)
    sql.exec(`UPDATE work_attempts SET outcome='superseded',updated_at=? WHERE attempt_id=? AND outcome IN ${OPEN_ATTEMPT}`, now, prev);
  const generation = Number(run.current_generation) + 1;
  const resume = a.resume;
  sql.exec(`INSERT INTO work_attempts(attempt_id,run_id,generation,prev_attempt_id,controller_id,request_id,cause,
      resume_reason,explicit_ack,decision_ref,risk_ack_json,answer_id,outcome,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    attemptId, a.runId, generation, prev, a.controllerId, a.requestId, a.cause,
    resume?.reason ?? null, resume ? (resume.explicitAck ? 1 : 0) : null, resume?.decisionRef ?? null,
    resume?.riskAck === undefined ? null : JSON.stringify(resume.riskAck), a.answerId ?? null, outcome, now, now);
  sql.exec(`UPDATE work_runs SET current_attempt_id=?,current_generation=?,used_external_runs=used_external_runs+1,
      state=?,pending_answer_id=CASE WHEN ? IS NOT NULL AND pending_answer_id=? THEN NULL ELSE pending_answer_id END,
      latest_attention=NULL,latest_attention_message_id=NULL,updated_at=? WHERE run_id=?`,
    attemptId, generation, bound ? 'binding_pending' : 'assigned', a.answerId ?? null, a.answerId ?? null, now, a.runId);
  return { runId: a.runId, attemptId, attemptNo: generation, prevAttemptId: prev, outcome,
    remainingRuns: remaining - 1 };
}

/**
 * External runs left for a run: the root instruction's budget (the root run's maximum, shared by every
 * replacement, child and fork of that instruction) less what all of them used, capped by the run's own maximum.
 */
export function remainingRuns(sql: SqlStorage, runId: string): number {
  const r = sql.exec(`SELECT r.max_external_runs-r.used_external_runs AS own,
      COALESCE((SELECT x.max_external_runs FROM work_runs x WHERE x.root_instruction_id=r.root_instruction_id
        AND x.relation_kind='root' ORDER BY x.created_at,x.run_id LIMIT 1),r.max_external_runs)
      -(SELECT SUM(y.used_external_runs) FROM work_runs y WHERE y.root_instruction_id=r.root_instruction_id) AS root
    FROM work_runs r WHERE r.run_id=?`, runId).toArray()[0];
  return r ? Math.max(0, Math.min(Number(r.own), Number(r.root))) : 0;
}

// What a retention delete can take from a run, and whether losing it leaves an open execution unprovable.
const REFERENCES: [table: string, column: string, role: string, attempt: string | null][] = [
  // Attempt rows first: INSERT OR IGNORE keeps the first role per message, and the attempt decides essentiality.
  ['work_attempts', 'control_id', 'control', 'attempt_id'],
  ['work_attempts', 'answer_id', 'answer', 'attempt_id'],
  ['work_attempts', 'dispatch_message_id', 'dispatch', 'attempt_id'],
  ['work_attempts', 'result_id', 'result', 'attempt_id'],
  ['work_runs', 'root_instruction_id', 'instruction', null],
  ['work_runs', 'pending_answer_id', 'answer', null],
  ['work_runs', 'latest_report_id', 'report', null],
  ['work_runs', 'latest_attention_message_id', 'attention', null],
  ['work_materials', 'message_id', 'material', null],
];
const OPEN = `(${WORK_OPEN_STATES.map((s) => `'${s}'`).join(',')})`;
const ESSENTIAL = `EXISTS(SELECT 1 FROM work_message_losses l WHERE l.run_id=r.run_id AND (l.role='instruction'
  OR (l.role='answer' AND l.message_id=r.pending_answer_id)
  OR (l.attempt_id=r.current_attempt_id AND l.role IN ('control','answer','dispatch'))))`;
const UNPROVABLE = `SELECT r.run_id FROM work_runs r WHERE r.state IN ${OPEN} AND ${ESSENTIAL}`;

/**
 * Retention hook. Call inside the deleting transaction, before the DELETE, with that DELETE's own condition
 * over messages columns: WORK_LOSS_ARCHIVE, WORK_LOSS_PRUNE or WORK_LOSS_ROOM and their parameters.
 * Every work reference the condition selects is recorded in work_message_losses and its run gets
 * history_incomplete=1. An open run that loses its root instruction, its pending answer or its current
 * attempt's control, answer or dispatch becomes uncertain: the attempt goes to uncertain with an unknown
 * external stop, and pending host bindings are blocked so a late ready launches nothing.
 * Acceptances and their check rows are never touched. If the delete rolls back, so does all of this.
 */
export function markWorkLoss(sql: SqlStorage, where: string, ...params: SqlStorageValue[]): void {
  if (!LOSS_CONDITIONS.includes(where)) throw new Error('markWorkLoss takes a prepared retention condition only');
  if (!sql.exec('PRAGMA table_info(work_message_losses)').toArray().length) return;
  const now = Date.now();
  const lost = `(SELECT id FROM messages WHERE ${where})`;
  for (const [table, column, role, attempt] of REFERENCES)
    sql.exec(`INSERT OR IGNORE INTO work_message_losses(run_id,message_id,role,attempt_id,lost_at)
      SELECT run_id,${column},'${role}',${attempt ?? 'NULL'},? FROM ${table} WHERE ${column} IN ${lost}`, now, ...params);
  sql.exec(`UPDATE work_bindings SET delivery_blocked=1,updated_at=?
    WHERE status='pending' AND delivery_blocked=0 AND run_id IN (${UNPROVABLE})`, now);
  sql.exec(`UPDATE work_attempts SET outcome='uncertain',updated_at=?,
      external_stop_state=CASE external_stop_state WHEN 'confirmed_stopped' THEN 'confirmed_stopped' ELSE 'unknown' END
    WHERE outcome IN ('binding_pending','queued','claimed','running','awaiting_answer')
      AND attempt_id IN (SELECT r.current_attempt_id FROM work_runs r WHERE r.state IN ${OPEN} AND ${ESSENTIAL})`, now);
  sql.exec(`UPDATE work_runs SET state='uncertain',latest_attention='uncertain',latest_attention_message_id=NULL,updated_at=?
    WHERE run_id IN (${UNPROVABLE})`, now);
  sql.exec(`UPDATE work_runs SET history_incomplete=1,updated_at=?
    WHERE history_incomplete=0 AND run_id IN (SELECT run_id FROM work_message_losses)`, now);
}

// Whether a message or a control belongs to managed work.
export function managedReference(sql:SqlStorage,id:SqlStorageValue):boolean {
  if(!id)return false;
  return sql.exec(`SELECT 1 FROM work_runs WHERE root_instruction_id=?
    UNION ALL SELECT 1 FROM work_materials WHERE message_id=? AND role IN ('instruction','answer')
    UNION ALL SELECT 1 FROM work_attempts WHERE answer_id=? OR result_id=? OR control_id=?
    UNION ALL SELECT 1 FROM messages m JOIN work_runs r ON r.root_instruction_id=m.reply_to WHERE m.id=? LIMIT 1`,
    id,id,id,id,id,id).toArray().length>0;
}
