import { z } from 'zod';
import { bad, canonical, conflict, forbidden, type Outcome, type Row } from '../mail/core';
import { newWorkId, rollback } from './store';
import { actorKind, count, deviceResponse, digest, hash, host, liveHost, ref, runAttempt, type Spec, target } from './interop-common';
import { authorizeWork, cancelWorkQueries, confirmWork, decision, type Proof } from './proof-state';
import { issueBinding, liveMessage } from './device-bindings';
import { workBodyHash } from './proof-hash';
import {one} from '../storage/rows';

const snapshot = { hostId: host, ...target, submissionId: ref, snapshotHash: hash };
export const submissionSchema = z.strictObject({ ...snapshot, resultId: ref, expectedSubmissionId: ref.nullable() });
export const verificationSchema = z.strictObject({ ...snapshot, receiptId: ref, verifierRef: ref, specHash: hash,
  checkId: ref, checkNo: count.positive(), revision: ref.nullable(), verdict: z.enum(['passed','failed','incomplete']),
  reasonCode: z.enum(['missing','blocked','interrupted','awaiting_decision']).nullable(),
  coverage: z.strictObject({ requiredCovered: z.boolean(), outOfScopeCount: count }),
}).refine(v => (v.verdict === 'incomplete') === (v.reasonCode !== null));

function currentResult(r: Row) {
  return r.current_attempt_id === r.attempt_id && r.state === 'pending_review' && r.outcome === 'submitted' &&
    !!r.result_id && !r.history_incomplete && !r.room_deleted;
}

export function requestWorkResult(sql: SqlStorage, runId: string, attemptId: string, now: number,
  expectedSubmissionId: string | null = null) {
  const r = runAttempt(sql,runId,attemptId);
  if (!r || !currentResult(r)) return rollback(conflict('stale_result'));
  if (r.result_format === 'text') return;
  if (r.result_submission_id !== expectedSubmissionId) return rollback(conflict('stale_submission'));
  if (one(sql,`SELECT 1 FROM work_result_requests WHERE run_id=? AND attempt_id=? AND result_id=?
    AND expected_submission_id IS ?`,runId,attemptId,r.result_id,expectedSubmissionId)) return;
  cancelWorkQueries(sql,runId,now);
  sql.exec(`UPDATE work_result_requests SET state='superseded',updated_at=? WHERE run_id=? AND state='open'`,now,runId);
  sql.exec(`INSERT INTO work_result_requests(run_id,attempt_id,result_id,host_id,expected_submission_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`,runId,attemptId,r.result_id,r.host_id,expectedSubmissionId,now,now);
}

export function receiveSubmission(sql: SqlStorage, r: Row, s: z.infer<typeof submissionSchema>, now: number) {
  const stamp = digest(s), receipt = { submissionId: s.submissionId, resultId: s.resultId };
  const old = one(sql,'SELECT request_digest FROM work_submissions WHERE submission_id=?',s.submissionId);
  if (old) return old.request_digest === stamp ? deviceResponse('registered',200,receipt) : deviceResponse('submission_conflict',409);
  if (!currentResult(r) || r.result_format !== 'files' || r.result_id !== s.resultId || !liveHost(sql,r) ||
      r.result_submission_id !== s.expectedSubmissionId || !liveMessage(sql,r.job,r.result_id,'DONE'))
    return deviceResponse('stale_result',409);
  const request = one(sql,`SELECT id FROM work_result_requests WHERE run_id=? AND attempt_id=? AND result_id=?
    AND host_id=? AND expected_submission_id IS ? AND state='open'`,s.runId,s.attemptId,s.resultId,s.hostId,s.expectedSubmissionId);
  if (!request) return deviceResponse('submission_not_requested',409);
  if (one(sql,`SELECT 1 FROM work_verifications WHERE host_id=? AND submission_id=?
    AND (run_id<>? OR attempt_id<>? OR snapshot_hash<>?)`,s.hostId,s.submissionId,s.runId,s.attemptId,s.snapshotHash))
    return deviceResponse('submission_conflict',409);
  cancelWorkQueries(sql,s.runId,now);
  if (s.expectedSubmissionId) sql.exec("UPDATE work_submissions SET state='replaced',replaced_at=? WHERE submission_id=?",
    now,s.expectedSubmissionId);
  sql.exec(`INSERT INTO work_submissions(submission_id,run_id,attempt_id,result_id,host_id,expected_submission_id,
    snapshot_hash,request_digest,recorded_at) VALUES(?,?,?,?,?,?,?,?,?)`,
  s.submissionId,s.runId,s.attemptId,s.resultId,s.hostId,s.expectedSubmissionId,s.snapshotHash,stamp,now);
  sql.exec("UPDATE work_result_requests SET state='registered',submission_id=?,updated_at=? WHERE id=?",s.submissionId,now,request.id);
  sql.exec('UPDATE work_attempts SET result_submission_id=?,updated_at=? WHERE attempt_id=?',s.submissionId,now,s.attemptId);
  return deviceResponse('registered',201,receipt);
}

export function receiveVerification(sql: SqlStorage, r: Row, v: z.infer<typeof verificationSchema>, now: number) {
  const stamp = digest(v);
  const old = one(sql,`SELECT verification_id,request_digest FROM work_verifications WHERE host_id=? AND
    (receipt_id=? OR (run_id=? AND attempt_id=? AND submission_id=? AND spec_hash=? AND check_id=? AND check_no=?))`,
  v.hostId,v.receiptId,v.runId,v.attemptId,v.submissionId,v.specHash,v.checkId,v.checkNo);
  if (old) return old.request_digest === stamp ?
    deviceResponse('registered',200,{ verificationId: old.verification_id, receiptId: v.receiptId }) :
    deviceResponse('verification_conflict',409);
  if (!currentResult(r) || r.result_format !== 'files' || !liveMessage(sql,r.job,r.result_id,'DONE'))
    return deviceResponse('stale_result',409);
  if (r.spec_hash !== v.specHash) return deviceResponse('spec_hash_mismatch',409);
  const spec = JSON.parse(String(r.spec_json)) as Spec;
  if (!liveHost(sql,r) || !spec.trustedVerifierRefs.includes(v.verifierRef))
    return deviceResponse('verifier_not_designated',403);
  const sub = one(sql,'SELECT * FROM work_submissions WHERE submission_id=?',v.submissionId);
  if (sub ? sub.submission_id !== r.result_submission_id || sub.snapshot_hash !== v.snapshotHash || sub.state !== 'current' :
    !one(sql,`SELECT 1 FROM work_result_requests WHERE run_id=? AND attempt_id=? AND result_id=? AND state='open'`,
      v.runId,v.attemptId,r.result_id)) return deviceResponse('stale_submission',409);
  const budget = one(sql,`SELECT COALESCE(SUM(n),0) AS used,MAX(CASE WHEN submission_id=? AND check_id=? THEN n END) AS current_no
    FROM (SELECT submission_id,check_id,MAX(check_no) AS n FROM work_verifications WHERE run_id=? GROUP BY attempt_id,submission_id,check_id)`,
  v.submissionId,v.checkId,v.runId)!;
  const prior = Number(budget.current_no ?? 0);
  if (Number(budget.used) + Math.max(0,v.checkNo - prior) > Number(r.limit_checks)) return deviceResponse('budget_exhausted',409);
  const verificationId = newWorkId('wv_');
  sql.exec(`INSERT INTO work_verifications(verification_id,host_id,verifier_ref,receipt_id,run_id,attempt_id,
    submission_id,snapshot_hash,spec_hash,check_id,check_no,revision,verdict,reason_code,required_covered,
    out_of_scope_count,request_digest,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  verificationId,v.hostId,v.verifierRef,v.receiptId,v.runId,v.attemptId,v.submissionId,v.snapshotHash,v.specHash,
  v.checkId,v.checkNo,v.revision,v.verdict,v.reasonCode,+v.coverage.requiredCovered,v.coverage.outOfScopeCount,stamp,now);
  if (v.checkNo > prior) cancelWorkQueries(sql,v.runId,now);
  return deviceResponse('registered',201,{ verificationId, receiptId: v.receiptId });
}

function evidence(sql: SqlStorage, r: Row, input: Record<string, unknown>, now: number) {
  const p: Proof = { resultId: String(r.result_id), submissionId: null, snapshotHash: null,
    specHash: r.spec_hash as string | null, matched: true, checks: [] };
  const disclosures: Record<string,unknown>[] = [];
  let checks: Row[] = [];
  if (r.result_format === 'files') {
    const s = one(sql,`SELECT * FROM work_submissions WHERE submission_id=? AND run_id=? AND attempt_id=?
      AND result_id=? AND host_id=? AND state='current'`,r.result_submission_id,r.run_id,r.attempt_id,r.result_id,r.host_id);
    if (!s || one(sql,"SELECT 1 FROM work_result_requests WHERE run_id=? AND state='open'",r.run_id))
      return rollback(conflict('submission_snapshot_missing'));
    p.submissionId = String(s.submission_id);
    p.snapshotHash = String(s.snapshot_hash);
  }
  if ((input.submissionId != null && input.submissionId !== p.submissionId) ||
      (input.snapshotHash != null && input.snapshotHash !== p.snapshotHash) ||
      (input.specHash != null && input.specHash !== p.specHash)) return rollback(conflict('stale_submission'));
  if (r.verify_mode !== 'none') {
    if (!liveHost(sql,r)) return rollback(forbidden('verifier_not_designated'));
    const spec = JSON.parse(String(r.spec_json)) as Spec;
    checks = sql.exec(`SELECT * FROM work_verifications v WHERE run_id=? AND attempt_id=? AND submission_id=?
      AND spec_hash=? AND host_id=? AND NOT EXISTS(SELECT 1 FROM work_verifications w
        WHERE w.run_id=v.run_id AND w.attempt_id=v.attempt_id AND w.submission_id=v.submission_id
          AND w.spec_hash=v.spec_hash AND w.host_id=v.host_id AND w.check_id=v.check_id AND w.check_no>v.check_no)
      ORDER BY check_id`,r.run_id,r.attempt_id,p.submissionId,r.spec_hash,r.host_id).toArray();
    if (!spec.requiredCheckIds.every(id => checks.some(c => c.check_id === id))) return rollback(conflict('verification_missing'));
    for (const c of checks) {
      if (!spec.trustedVerifierRefs.includes(String(c.verifier_ref))) return rollback(forbidden('verifier_not_designated'));
      const required = spec.requiredCheckIds.includes(String(c.check_id));
      if (c.snapshot_hash !== p.snapshotHash || c.verdict === 'incomplete' || (required && c.verdict !== 'passed'))
        return rollback(conflict('verification_mismatch'));
      if (required && !c.required_covered) return rollback(conflict('required_scope_missing'));
      p.checks.push({ checkId: String(c.check_id), checkNo: Number(c.check_no), receiptId: String(c.receipt_id) });
      if (c.out_of_scope_count || !required) disclosures.push({ checkId: c.check_id, verdict: c.verdict,
        required, requiredCovered: !!c.required_covered, outOfScopeCount: c.out_of_scope_count });
    }
  }
  if (input.verificationId != null && !checks.some(c => c.verification_id === input.verificationId))
    return rollback(conflict('verification_mismatch'));
  return { p, checks, disclosures };
}

// Must run inside workRequest. The initial challenge never writes an acceptance.
export function acceptWork(sql: SqlStorage, input: Record<string, unknown>, controllerId: string, now: number):
  Outcome<Record<string,unknown>> {
  const r = runAttempt(sql,String(input.runId),String(input.attemptId));
  if (!r || r.job !== input.job || typeof input.request !== 'string') return bad('invalid_work_target');
  authorizeWork(sql,r,controllerId,now);
  if (!currentResult(r) || r.result_id !== input.resultId) return conflict('stale_result');
  const message = liveMessage(sql,r.job,r.result_id,'DONE');
  if (!message || !liveMessage(sql,r.job,r.root_instruction_id,'INSTRUCTION') ||
      (r.answer_id && !liveMessage(sql,r.job,r.answer_id,'ANSWER'))) return conflict('incomplete_history');
  const bodyHash = workBodyHash(String(message.body));
  if (r.result_body_hash && r.result_body_hash !== bodyHash) return conflict('stale_result');
  const unknown = r.attribution === 'unknown' || r.attribution === 'unverified';
  if (unknown && input.confirmIndependentEvidence !== true) return conflict('attribution_confirmation_required');
  const { p, checks, disclosures } = evidence(sql,r,input,now);
  let q: Row | null = null;
  if (r.grant_ref || p.submissionId) {
    const confirmation = confirmWork(sql,r,'accept',input,controllerId,now,p);
    if (!confirmation.query) return { ok: confirmation };
    q = confirmation.query;
  } else if (input.queryId != null) return conflict('unexpected_query');
  const id = newWorkId('wac_');
  const skipped = r.verify_mode === 'optional' && !checks.length;
  sql.exec(`INSERT INTO work_acceptances(acceptance_id,run_id,attempt_id,result_id,result_body_hash,submission_id,
    snapshot_hash,spec_hash,query_id,controller_id,request_id,actor_kind,actor_id,attribution_confirmed,
    optional_checks_skipped,disclosures_json,local_settlement_pending,accepted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  id,r.run_id,r.attempt_id,r.result_id,bodyHash,p.submissionId,p.snapshotHash,p.specHash,q?.query_id ?? null,
  controllerId,input.request,actorKind(controllerId) === 'owner' ? 'owner' : 'lead',controllerId,+unknown,+skipped,
  canonical(disclosures),+!!q,now);
  for (const c of checks) sql.exec(`INSERT INTO work_acceptance_checks(acceptance_id,check_id,verification_id,check_no,
    receipt_id,verifier_ref) VALUES(?,?,?,?,?,?)`,id,c.check_id,c.verification_id,c.check_no,c.receipt_id,c.verifier_ref);
  if (q) {
    sql.exec(`UPDATE work_state_queries SET status='accepted',acceptance_id=?,local_settlement_pending=1,decided_at=?
      WHERE query_id=?`,id,now,q.query_id);
    decision(sql,q,'accepted',now,id,p);
    issueBinding(sql,r,'accepted',now,id);
  }
  sql.exec("UPDATE work_runs SET state='accepted',closed_at=?,updated_at=? WHERE run_id=?",now,now,r.run_id);
  sql.exec("DELETE FROM work_quota_reservations WHERE run_id=? AND slot_kind IN ('worker_attention','worker_done')",r.run_id);
  return { ok: { acceptanceId: id, runId: r.run_id, attemptId: r.attempt_id, resultId: r.result_id, resultBodyHash: bodyHash,
    submissionId: p.submissionId, snapshotHash: p.snapshotHash, checks: p.checks, optionalChecksSkipped: skipped,
    disclosures, state: 'accepted', localSettlementPending: !!q } };
}
