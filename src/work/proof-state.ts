import { workClosed } from '../storage/work-schema';
import { z } from 'zod';
import { bad, canonical, conflict, forbidden, type Row } from '../mail/core';
import { rollback } from './store';
import { actorKind, controllerLive, count, deviceResponse, digest, hash, host, limitsSchema, liveHost, newRef, ref, remainingCeiling, runAttempt, target } from './interop-common';
import { approvalsPending, grantEnded } from './events';
import {one} from '../storage/rows';

const proof = z.strictObject({ resultId: ref, submissionId: ref.nullable(), snapshotHash: hash.nullable(),
  specHash: hash.nullable(), matched: z.boolean(), checks: z.array(z.strictObject({
    checkId: ref, checkNo: count.positive(), receiptId: ref,
  })).refine(a => new Set(a.map(c => c.checkId)).size === a.length) });
export type Proof = z.infer<typeof proof>;
const queryTarget = { hostId: host, queryId: ref, ...target };
const summary = z.strictObject({ ...queryTarget, grantGenerationDigest: hash.nullable(), grantLive: z.boolean().nullable(),
  activeTaskCount: count, pendingApprovalCount: count, pendingCheckCount: count, exchangePending: z.boolean(),
  remaining: limitsSchema.nullable(), deadlineAt: count, lastSeq: count, acceptanceProof: proof.nullable() });
export const stateSchema = z.union([summary, z.strictObject({ ...queryTarget, status: z.enum(['cancelled','completed']) })]);
type Summary = z.infer<typeof summary>;
type Purpose = 'accept' | 'resume';
const queryTTL = 120_000;

export function decision(sql: SqlStorage, q: Row, action: 'cancelled' | 'accepted' | 'resume', now: number,
  decisionRef = newRef(), evidence: Proof | null = null) {
  const actor = String(one(sql,'SELECT actor_id FROM work_query_actors WHERE query_id=?',q.query_id)!.actor_id);
  sql.exec(`INSERT INTO work_decisions(decision_ref,run_id,attempt_id,host_id,action,actor_kind,actor_id,query_id,
    proof_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,decisionRef,q.run_id,q.attempt_id,q.host_id,action,actorKind(actor),
  actor,q.query_id,evidence && canonical(evidence),now);
  return decisionRef;
}

function cancel(sql: SqlStorage, q: Row, now: number, source: 'host' | 'server' | 'owner') {
  if (sql.exec(`UPDATE work_state_queries SET status='cancelled',cancel_source=?,decided_at=?
    WHERE query_id=? AND status IN ('pending','answered')`,source,now,q.query_id).rowsWritten)
    decision(sql,q,'cancelled',now);
}

export function cancelWorkQueries(sql: SqlStorage, runId: SqlStorageValue, now: number) {
  for (const q of sql.exec("SELECT * FROM work_state_queries WHERE run_id=? AND status IN ('pending','answered')",runId).toArray())
    cancel(sql,q,now,'owner');
}

export function expireQueries(sql: SqlStorage, hostId: SqlStorageValue, now: number) {
  const pending = sql.exec(`SELECT r.*,q.query_id,q.attempt_id,q.expires_at,q.status,q.response_json
    FROM work_state_queries q JOIN work_runs r USING(run_id)
    WHERE q.host_id=? AND q.status IN ('pending','answered')`,hostId).toArray();
  for (const q of pending) {
    if (Number(q.expires_at) <= now || q.attempt_id !== q.current_attempt_id || q.history_incomplete ||
        q.event_conflict || q.room_deleted || workClosed(q.state) ||
        !liveHost(sql,q) || (q.status === 'answered' && (q.event_gap ||
          JSON.parse(String(q.response_json)).lastSeq !== sequence(sql,q)))) cancel(sql,q,now,'server');
  }
}

function sequence(sql: SqlStorage, r: Row) {
  return Number(one(sql,'SELECT acked_seq FROM work_event_streams WHERE run_id=? AND attempt_id=? AND host_id=?',
    r.run_id,r.attempt_id,r.host_id)?.acked_seq ?? 0);
}
function validState(sql: SqlStorage, r: Row, s: Summary, now: number) {
  if (r.current_attempt_id !== s.attemptId || r.history_incomplete || r.event_conflict || r.event_gap || r.room_deleted ||
      !liveHost(sql,r) || s.deadlineAt > Number(r.deadline_at) || s.deadlineAt <= now || s.activeTaskCount ||
      s.pendingApprovalCount || s.pendingCheckCount || s.exchangePending || s.lastSeq !== sequence(sql,r) ||
      approvalsPending(sql,r)) return false;
  if (!r.grant_ref) return s.grantGenerationDigest === null && s.grantLive === null && s.remaining === null;
  const limit = remainingCeiling(sql,r);
  if (!s.grantLive || !s.grantGenerationDigest || s.grantGenerationDigest !== r.grant_generation_digest ||
      !s.remaining || limit.expired || s.remaining.followUps > limit.followUps || s.remaining.checks > limit.checks ||
      s.remaining.reviews > limit.reviews) return false;
  return !grantEnded(sql,r.run_id) && !!one(sql, `SELECT 1 FROM work_bindings b WHERE b.run_id=? AND b.attempt_id=?
    AND b.status='binding_ready' AND b.grant_generation_digest=?
    AND NOT EXISTS(SELECT 1 FROM work_bindings x WHERE x.run_id=b.run_id AND x.op='revoke')`,
  r.run_id,r.attempt_id,s.grantGenerationDigest);
}

// All state transitions, including host-initiated cancellation and acceptance,
// run in the same Durable Object's synchronous transaction queue.
export function receiveWorkState(sql: SqlStorage, r: Row, s: z.infer<typeof stateSchema>, now: number) {
  const q = one(sql,`SELECT * FROM work_state_queries WHERE query_id=? AND host_id=? AND run_id=? AND attempt_id=?`,
    s.queryId,s.hostId,s.runId,s.attemptId);
  if (!q) return deviceResponse('unknown_query',404);
  const id = { queryId: s.queryId };
  if (q.status === 'accepted') {
    if ('status' in s) {
      if (s.status === 'completed' && r.grant_ref) return deviceResponse('invalid_state',400);
      if (s.status === 'completed') settle(sql,q.acceptance_id,now);
      else if (!one(sql,'SELECT 1 FROM work_decisions WHERE decision_ref=? AND acknowledged_at IS NOT NULL',q.acceptance_id)) {
        sql.exec('UPDATE work_state_queries SET local_settlement_pending=1 WHERE query_id=?',s.queryId);
        sql.exec('UPDATE work_acceptances SET local_settlement_pending=1 WHERE acceptance_id=?',q.acceptance_id);
      }
    }
    return deviceResponse('accepted',200,{ ...id, acceptanceId: q.acceptance_id });
  }
  if ('status' in s && s.status === 'completed') return deviceResponse('not_accepted',409);
  if (q.status === 'completed') return deviceResponse('query_consumed',409);
  if ('status' in s || q.status === 'cancelled' || Number(q.expires_at) <= now) {
    cancel(sql,q,now,'status' in s ? 'host' : 'server');
    if ('status' in s) sql.exec(`UPDATE work_decisions SET acknowledged_at=COALESCE(acknowledged_at,?)
      WHERE query_id=? AND action='cancelled'`,now,s.queryId);
    return deviceResponse('cancelled',200,id);
  }
  if (q.status === 'answered') {
    if (q.response_digest === digest(s)) return deviceResponse('answered',200,id);
    cancel(sql,q,now,'server');
    return deviceResponse('state_conflict',409);
  }
  const p = s.acceptanceProof;
  if ((q.purpose === 'accept') !== !!p || (r.grant_ref ? !s.grantGenerationDigest || s.grantLive === null || !s.remaining :
    s.grantGenerationDigest !== null || s.grantLive !== null || s.remaining !== null)) return deviceResponse('invalid_state',400);
  // A state report can reveal a missing tail even if no later event ever
  // arrives. Keep the high-water mark until that entire tail is replayed.
  if (r.current_attempt_id === s.attemptId && r.grant_ref && s.grantGenerationDigest === r.grant_generation_digest &&
      s.lastSeq > sequence(sql,r)) {
    sql.exec(`INSERT INTO work_event_streams(host_id,run_id,attempt_id,max_observed_seq,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(host_id,run_id,attempt_id) DO UPDATE SET
      max_observed_seq=MAX(max_observed_seq,excluded.max_observed_seq),updated_at=excluded.updated_at`,
    s.hostId,s.runId,s.attemptId,s.lastSeq,now);
    sql.exec('UPDATE work_runs SET event_gap=1,updated_at=? WHERE run_id=?',now,s.runId);
  }
  const matched = validState(sql,r,s,now) && (!p || (p.matched && p.resultId === q.result_id &&
    p.resultId === r.result_id && p.submissionId === q.submission_id && p.submissionId === r.result_submission_id &&
    p.specHash === q.spec_hash && r.state === 'pending_review'));
  sql.exec(`UPDATE work_state_queries SET status='answered',response_json=?,response_digest=?,matched=?,answered_at=?
    WHERE query_id=?`,canonical(s),digest(s),+matched,now,s.queryId);
  if (!matched) {
    cancel(sql,q,now,'server');
    return deviceResponse('cancelled',200,id);
  }
  return deviceResponse('answered',200,id);
}

export function settle(sql: SqlStorage, acceptanceId: SqlStorageValue, now: number) {
  sql.exec('UPDATE work_decisions SET acknowledged_at=COALESCE(acknowledged_at,?) WHERE decision_ref=?',now,acceptanceId);
  sql.exec('UPDATE work_state_queries SET local_settlement_pending=0 WHERE acceptance_id=?',acceptanceId);
  sql.exec('UPDATE work_acceptances SET local_settlement_pending=0 WHERE acceptance_id=?',acceptanceId);
}

export function authorizeWork(sql: SqlStorage, r: Row, controller: string, now: number) {
  if (!controllerLive(sql,r,controller,now)) return rollback(forbidden('accept_forbidden'));
  if (r.room_deleted || !one(sql,"SELECT 1 FROM rooms WHERE job=? AND state='open'",r.job))
    return rollback(conflict('room_unavailable'));
  if (r.history_incomplete) return rollback(conflict('incomplete_history'));
  if (r.grant_ref && grantEnded(sql,r.run_id)) return rollback(conflict('grant_not_live'));
  if (r.event_gap || r.event_conflict || approvalsPending(sql,r)) return rollback(conflict('event_reconciliation_required'));
}

// The first controller request commits only a challenge. A new request ID,
// the same intent and that queryId are required to consume the answer.
export function confirmWork(sql: SqlStorage, r: Row, purpose: Purpose, input: Record<string, unknown>, controller: string,
  now: number, evidence: Proof | null) {
  if (!liveHost(sql,r)) return rollback(forbidden('host_not_registered'));
  if (now >= Number(r.deadline_at)) return rollback(conflict('deadline_passed'));
  const { request, queryId, ...intent } = input;
  const intentDigest = digest({ intent, evidence });
  if (queryId == null) {
    expireQueries(sql,r.host_id,now);
    const live = one(sql,`SELECT q.*,a.actor_id,a.intent_digest FROM work_state_queries q JOIN work_query_actors a USING(query_id)
      WHERE q.run_id=? AND q.status IN ('pending','answered')`,r.run_id);
    if (live && (live.actor_id !== controller || live.intent_digest !== intentDigest || live.purpose !== purpose))
      return rollback(conflict('confirmation_in_progress'));
    const id = String(live?.query_id ?? newRef()), expiresAt = Number(live?.expires_at ?? Math.min(now + queryTTL,Number(r.deadline_at)));
    if (!live) {
      sql.exec(`INSERT INTO work_state_queries(query_id,purpose,run_id,attempt_id,host_id,result_id,submission_id,spec_hash,
        expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,id,purpose,r.run_id,r.attempt_id,r.host_id,
      evidence?.resultId ?? null,evidence?.submissionId ?? null,evidence?.specHash ?? null,expiresAt,now);
      sql.exec('INSERT INTO work_query_actors(query_id,actor_id,intent_digest) VALUES(?,?,?)',id,controller,intentDigest);
    }
    return { state: 'confirmation_pending' as const, queryId: id, expiresAt, runId: r.run_id, attemptId: r.attempt_id };
  }
  if (typeof queryId !== 'string') return rollback(bad('invalid_query'));
  const q = one(sql,`SELECT q.* FROM work_state_queries q JOIN work_query_actors a USING(query_id)
    WHERE q.query_id=? AND q.host_id=? AND q.run_id=? AND q.attempt_id=? AND q.purpose=? AND a.actor_id=?
      AND a.intent_digest=?`,queryId,r.host_id,r.run_id,r.attempt_id,purpose,controller,intentDigest);
  if (!q || q.status !== 'answered' || !q.matched || Number(q.expires_at) <= now)
    return rollback(conflict('confirmation_required'));
  const state = JSON.parse(String(q.response_json)) as Summary;
  if (!validState(sql,r,state,now)) return rollback(conflict('stale_confirmation'));
  // Ilson may shorten its deadline. Never ask it to extend it on rebind.
  if (purpose === 'resume' && state.deadlineAt < Number(r.deadline_at))
    sql.exec('UPDATE work_runs SET deadline_at=? WHERE run_id=?',state.deadlineAt,r.run_id);
  state.acceptanceProof?.checks.sort((a,b) => a.checkId < b.checkId ? -1 : a.checkId > b.checkId ? 1 : 0);
  if (canonical(state.acceptanceProof) !== canonical(evidence)) return rollback(conflict('verification_mismatch'));
  return { query: q };
}

export function prepareWorkResume(sql: SqlStorage, input: Record<string, unknown>, controllerId: string, now: number) {
  const r = runAttempt(sql,String(input.runId),String(input.expectedPrevAttemptId));
  if (!r || r.job !== input.job || r.current_attempt_id !== r.attempt_id ||
    !['awaiting_answer','uncertain','pending_review'].includes(String(r.state))) return rollback(conflict('generation_conflict'));
  authorizeWork(sql,r,controllerId,now);
  if (!r.grant_ref) {
    cancelWorkQueries(sql,r.run_id,now);
    return { decisionRef: null };
  }
  if (!r.grant_generation_digest || (input.mode === 'explicit' && (!r.read_only || input.acknowledgeDuplicateRisk !== true)))
    return rollback(conflict('prior_privilege_active'));
  const result = confirmWork(sql,r,'resume',input,controllerId,now,null);
  if (!result.query) return result;
  sql.exec("UPDATE work_state_queries SET status='completed',decided_at=? WHERE query_id=?",now,result.query.query_id);
  return { decisionRef: decision(sql,result.query,'resume',now) };
}
