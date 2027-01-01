import { z } from 'zod';
import { canonical, conflict, type Outcome, type Row } from '../mail/core';
import { HISTORY_EXCLUDED, SUPERSEDED } from '../mail/evidence';
import { rollback } from './store';
import { controllerLive, deviceResponse, digest, hash, host, liveHost, newRef, ref, runAttempt, target } from './interop-common';
import { cancelWorkQueries, settle } from './proof-state';
import { approvalsPending, grantEnded } from './events';
import {one} from '../storage/rows';

export type Deliver = (runId: string, attemptId: string, now: number) => Outcome<Record<string,unknown>>;
const reasons = z.enum(['permission_denied','grant_revoked','verifier_unavailable','policy_refused','approval_expired',
  'generation_mismatch','prior_budget_unverified','prior_grant_not_drained','run_locked','session_locked',
  'private_dir_mismatch','exchange_not_drained','ledger_corrupt','missing_check_spec','deadline_reached',
  'unknown_grant','unknown_run','invalid_transition','receipt_mismatch','stale_submission','binding_conflict',
  'unsupported_relation','budget_exhausted','stale_attempt','grant_stopped','spec_mismatch','transport_error']);
export const bindingSchema = z.strictObject({ hostId: host, requestId: ref, ...target,
  status: z.enum(['binding_ready','binding_failed','revoked','completed']),
  grantGenerationDigest: hash.nullable(), reasonCode: reasons.optional(),
}).refine(s => (s.status === 'binding_failed') === !!s.reasonCode && (s.status !== 'binding_ready' || !!s.grantGenerationDigest));

export function issueBinding(sql: SqlStorage, r: Row, op: 'bind'|'rebind'|'revoke'|'accepted', now: number,
  acceptanceId: string | null = null) {
  if (!r.grant_ref) return;
  const old = one(sql,'SELECT request_id FROM work_bindings WHERE run_id=? AND attempt_id=? AND op=?',r.run_id,r.attempt_id,op);
  if (old) return String(old.request_id);
  const expected = op === 'rebind' ? r.prev_attempt_id : null;
  const requestId = newRef();
  const request = { v: 1, requestId, op, runId: r.run_id, attemptId: r.attempt_id, expectedAttemptId: expected,
    parentRunId: r.parent_run_id, relationKind: r.relation_kind, grantRef: r.grant_ref, verifyMode: r.verify_mode,
    specRef: r.spec_ref, specHash: r.spec_hash, deadlineAt: r.deadline_at, acceptanceId,
    limits: { followUps: r.limit_follow_ups, checks: r.limit_checks, reviews: r.limit_reviews },
    resume: expected ? { reason: r.resume_reason, explicitAck: !!r.explicit_ack, decisionRef: r.decision_ref } : null };
  sql.exec(`INSERT INTO work_bindings(request_id,op,run_id,attempt_id,expected_attempt_id,host_id,
    request_json,request_digest,acceptance_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  requestId,op,r.run_id,r.attempt_id,expected,r.host_id,canonical(request),digest(request),acceptanceId,now,now);
  return requestId;
}

function supersede(sql: SqlStorage, runId: string, now: number) {
  sql.exec(`UPDATE work_result_requests SET state='superseded',updated_at=? WHERE run_id=? AND state='open'`,now,runId);
  sql.exec(`UPDATE work_submissions SET state='invalidated',replaced_at=? WHERE run_id=? AND state='current'`,now,runId);
  cancelWorkQueries(sql,runId,now);
}

export function queueWorkBinding(sql: SqlStorage, runId: string, attemptId: string, now: number) {
  const r = runAttempt(sql,runId,attemptId);
  if (!r || r.current_attempt_id !== attemptId) return rollback(conflict('generation_conflict'));
  if (r.prev_attempt_id) supersede(sql,runId,now);
  if (!r.grant_ref) return;
  if (r.state !== 'binding_pending' || r.outcome !== 'binding_pending' || !liveHost(sql,r) ||
      !['root','replacement'].includes(String(r.relation_kind))) return rollback(conflict('binding_unavailable'));
  if (r.prev_attempt_id && (!r.resume_reason || !one(sql,`SELECT 1 FROM work_decisions d JOIN work_state_queries q USING(query_id)
    WHERE d.decision_ref=? AND d.action='resume' AND d.host_id=? AND d.run_id=? AND d.attempt_id=?
      AND q.status='completed' AND q.expires_at>? AND d.acknowledged_at IS NULL`,r.decision_ref,r.host_id,runId,r.prev_attempt_id,now)))
    return rollback(conflict('resume_evidence_missing'));
  return issueBinding(sql,r,r.prev_attempt_id ? 'rebind' : 'bind',now);
}

export function revokeWork(sql: SqlStorage, runId: string, attemptId: string, now: number) {
  const r = runAttempt(sql,runId,attemptId);
  if (!r || r.current_attempt_id !== attemptId || r.state === 'accepted') return rollback(conflict('generation_conflict'));
  supersede(sql,runId,now);
  sql.exec(`UPDATE work_bindings SET status='superseded',delivery_blocked=1,updated_at=?
    WHERE run_id=? AND op IN ('bind','rebind') AND status='pending'`,now,runId);
  sql.exec("UPDATE work_decisions SET acknowledged_at=? WHERE run_id=? AND action='resume' AND acknowledged_at IS NULL",now,runId);
  return issueBinding(sql,r,'revoke',now);
}

export function liveMessage(sql: SqlStorage, job: SqlStorageValue, id: SqlStorageValue, kind: string) {
  return one(sql,`SELECT m.body FROM messages m WHERE m.job=? AND m.id=? AND m.kind=?
    AND NOT ${SUPERSEDED} AND NOT ${HISTORY_EXCLUDED}`,job,id,kind);
}

export function receiveBinding(sql: SqlStorage, r: Row, b: z.infer<typeof bindingSchema>, now: number, deliver: Deliver) {
  const row = one(sql,`SELECT * FROM work_bindings WHERE request_id=? AND run_id=? AND attempt_id=? AND host_id=?`,
    b.requestId,b.runId,b.attemptId,b.hostId);
  if (!row) return deviceResponse('unknown_binding',404);
  const stamp = digest(b);
  if (row.response_digest) return row.response_digest === stamp ?
    deviceResponse(b.status,200,JSON.parse(String(row.receipt_json))) : deviceResponse('binding_conflict',409);
  if (row.status !== 'pending' || r.current_attempt_id !== b.attemptId) return deviceResponse('stale_attempt',409);
  const expected = row.op === 'revoke' ? 'revoked' : row.op === 'accepted' ? 'completed' : 'binding_ready';
  if (b.status !== expected && b.status !== 'binding_failed') return deviceResponse('binding_conflict',409);
  if (r.grant_generation_digest && r.grant_generation_digest !== b.grantGenerationDigest &&
      (b.status !== 'binding_failed' || b.grantGenerationDigest)) return deviceResponse('generation_mismatch',409);
  let deliveryId: SqlStorageValue = null;
  if (b.status === 'binding_ready') {
    if (row.delivery_blocked || r.state !== 'binding_pending' || r.outcome !== 'binding_pending' || r.history_incomplete ||
        r.event_conflict || r.event_gap || Number(r.deadline_at) <= now || !liveHost(sql,r) ||
        !controllerLive(sql,r,String(r.attempt_controller),now) || grantEnded(sql,r.run_id) || approvalsPending(sql,r) ||
        !liveMessage(sql,r.job,r.root_instruction_id,'INSTRUCTION') || (r.answer_id && !liveMessage(sql,r.job,r.answer_id,'ANSWER')))
      return deviceResponse('binding_unavailable',409);
    sql.exec('UPDATE work_runs SET grant_generation_digest=? WHERE run_id=?',b.grantGenerationDigest,b.runId);
    const result = deliver(b.runId,b.attemptId,now);
    if ('error' in result) return rollback(result);
    const a = one(sql,'SELECT * FROM work_attempts WHERE attempt_id=?',b.attemptId)!;
    deliveryId = String(result.ok.deliveryOpId ?? a.dot_op_id ?? a.console_task_id ?? a.dispatch_message_id ??
      a.control_id ?? result.ok.opId ?? result.ok.controlId ?? b.attemptId);
    sql.exec(`UPDATE work_runs SET state='assigned',updated_at=? WHERE run_id=? AND state='binding_pending'`,now,b.runId);
    sql.exec(`UPDATE work_attempts SET outcome='queued',updated_at=? WHERE attempt_id=? AND outcome='binding_pending'`,now,b.attemptId);
  } else if (b.status === 'binding_failed' && expected === 'binding_ready') {
    sql.exec(`UPDATE work_attempts SET outcome='failed',updated_at=? WHERE attempt_id=? AND outcome='binding_pending'`,now,b.attemptId);
    sql.exec(`UPDATE work_runs SET state='failed',latest_attention='blocked',closed_at=?,updated_at=?
      WHERE run_id=? AND state='binding_pending'`,now,now,b.runId);
    // The host may still own the preceding attempt. A failed rebind
    // does not prove that the local binding was released.
    if(row.op==='rebind')issueBinding(sql,r,'revoke',now);
  } else if (b.status === 'completed') settle(sql,row.acceptance_id,now);
  if (row.op === 'rebind') sql.exec('UPDATE work_decisions SET acknowledged_at=? WHERE decision_ref=?',now,r.decision_ref);
  const receipt = { requestId: b.requestId, runId: b.runId, attemptId: b.attemptId };
  sql.exec(`UPDATE work_bindings SET status=?,reason_code=?,grant_generation_digest=?,response_digest=?,receipt_json=?,
    delivery_op_id=?,responded_at=?,updated_at=? WHERE request_id=?`,b.status,b.reasonCode ?? null,b.grantGenerationDigest,
  stamp,canonical(receipt),deliveryId,now,now,b.requestId);
  return deviceResponse(b.status,200,receipt);
}
