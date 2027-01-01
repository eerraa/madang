// P5 public surface. syncWork runs in the host sync transaction. The remaining
// controller mutations share the caller's workRequest transaction.
import type { MailService } from '../mailbox';
import { bytesOf, type Row } from '../mail/core';
import { WorkRollback } from './store';
import { deviceResponse, host, hostRegistration, registered, registerHost, runAttempt } from './interop-common';
import { bindingSchema, receiveBinding, type Deliver } from './device-bindings';
import { eventSchema, ingestWorkEvent } from './events';
import { expireQueries, receiveWorkState, stateSchema } from './proof-state';
import { receiveSubmission, receiveVerification, submissionSchema, verificationSchema } from './proof';
import {one} from '../storage/rows';

export { validateWorkRegistration, workRegistration } from './interop-common';
export { queueWorkBinding, revokeWork } from './device-bindings';
export { workBodyHash } from './proof-hash';
export { cancelWorkQueries, prepareWorkResume } from './proof-state';
export { acceptWork, requestWorkResult } from './proof';

export function syncWork(sql: SqlStorage, hostId: string, registration: unknown, now: number): Record<string, unknown> {
  registerHost(sql,hostId,registration,now);
  expireQueries(sql,hostId,now);
  const cached = new Map<string,boolean>();
  function visible(r: Row, cleanup = false) {
    const key = String(r.run_id) + '/' + cleanup;
    if (!cached.has(key)) {
      const reg = hostRegistration(sql,hostId,r.job,r.run_id,cleanup);
      cached.set(key,!!reg && (cleanup || (registered(r,reg) && !r.room_deleted && !r.history_incomplete)));
    }
    return cached.get(key);
  }
  const workBindings = sql.exec(`SELECT r.*,b.request_json,b.op FROM work_bindings b JOIN work_runs r USING(run_id)
    WHERE b.host_id=? AND r.host_id=b.host_id AND b.status='pending' AND b.attempt_id=r.current_attempt_id
      AND (b.op IN ('accepted','revoke') OR (r.state='binding_pending' AND b.delivery_blocked=0 AND r.deadline_at>?))
    ORDER BY b.created_at,b.request_id`,hostId,now).toArray()
    .filter(r => visible(r,r.op === 'revoke' || r.op === 'accepted')).map(r => JSON.parse(String(r.request_json)));
  const workResults = sql.exec(`SELECT r.*,q.attempt_id,q.result_id,q.expected_submission_id FROM work_result_requests q
    JOIN work_runs r USING(run_id) JOIN work_attempts a ON a.attempt_id=q.attempt_id
    WHERE q.host_id=? AND r.host_id=q.host_id AND q.state='open' AND r.state='pending_review'
      AND r.current_attempt_id=q.attempt_id AND a.result_id=q.result_id AND a.result_submission_id IS q.expected_submission_id
    ORDER BY q.id`,hostId).toArray().filter(r => visible(r)).map(r => ({ v: 1, runId: r.run_id,
      attemptId: r.attempt_id, resultId: r.result_id, expectedSubmissionId: r.expected_submission_id }));
  const workStateRequests = sql.exec(`SELECT r.*,q.query_id,q.purpose,q.attempt_id,q.result_id,q.submission_id,
    q.spec_hash AS query_spec,q.expires_at FROM work_state_queries q JOIN work_runs r USING(run_id)
    WHERE q.host_id=? AND r.host_id=q.host_id AND q.status='pending' AND q.attempt_id=r.current_attempt_id
    ORDER BY q.created_at,q.query_id`,hostId).toArray().filter(r => visible(r)).map(r => ({
      queryId: r.query_id, purpose: r.purpose, runId: r.run_id, attemptId: r.attempt_id, resultId: r.result_id,
      submissionId: r.submission_id, specHash: r.query_spec, expiresAt: r.expires_at }));
  const workDecisions = sql.exec(`SELECT r.*,d.decision_ref,d.attempt_id,d.action,d.actor_kind,d.query_id,d.proof_json
    FROM work_decisions d JOIN work_runs r USING(run_id) WHERE d.host_id=? AND r.host_id=d.host_id
      AND d.acknowledged_at IS NULL ORDER BY d.created_at,d.decision_ref`,hostId).toArray()
    .filter(r => visible(r,r.action !== 'resume')).map(r => ({ decisionRef: r.decision_ref, runId: r.run_id,
      attemptId: r.attempt_id, action: r.action, actorKind: r.actor_kind, queryId: r.query_id,
      acceptanceProof: JSON.parse(String(r.proof_json)) }));
  return { workBindings, workResults, workStateRequests, workDecisions };
}

export const WORK_DEVICE_LIMIT = 600; // one minute, per authenticated host, independent of mail quotas
// Runs in the transaction of the request, so one that is rolled back counts for nothing.
function admit(sql: SqlStorage, hostId: string, now: number) {
  const row = one(sql,'SELECT * FROM work_host_limits WHERE host_id=?',hostId);
  const fresh = !row || Number(row.until) <= now, n = fresh ? 0 : Number(row.n);
  if (n >= WORK_DEVICE_LIMIT) return false;
  sql.exec(`INSERT INTO work_host_limits(host_id,until,n) VALUES(?,?,?) ON CONFLICT(host_id)
    DO UPDATE SET until=excluded.until,n=excluded.n`,hostId,fresh ? now + 60_000 : Number(row.until),n+1);
  return true;
}

export async function workDevice(service: MailService, path: string, body: unknown, tokenHash: string,
  deliver: Deliver): Promise<Response> {
  const { sql } = service;
  const parsedHost = host.safeParse((body as { hostId?: unknown } | null)?.hostId);
  if (!parsedHost.success) return deviceResponse(path.endsWith('/work-events') ? 'invalid_event' : 'invalid_request',400);
  const hostId = parsedHost.data;
  if (bytesOf(JSON.stringify(body)) > 65536) return deviceResponse('too_large',413);
  try {
    return service.ctx.storage.transactionSync(() => {
      const now = Date.now();
      if (!tokenHash || !one(sql,'SELECT 1 FROM console_hosts WHERE host_id=? AND hash=?',hostId,tokenHash))
        return deviceResponse('forbidden_relay',403);
      if (!admit(sql,hostId,now)) return deviceResponse('rate_limited',429);
      function withRun(t: { runId: string; attemptId: string }, handle: (r: Row) => Response, cleanup = false) {
        const r = runAttempt(sql,t.runId,t.attemptId);
        if (!r) return deviceResponse('unknown_run',404);
        if (r.host_id !== hostId || !hostRegistration(sql,hostId,r.job,r.run_id,cleanup))
          return deviceResponse('forbidden_relay',403);
        return handle(r);
      }
      switch (path) {
        case '/device/v1/work-bindings': {
          const parsed = bindingSchema.safeParse(body);
          if (!parsed.success) return deviceResponse('invalid_binding',400);
          const b = parsed.data;
          return withRun(b,r => receiveBinding(sql,r,b,now,deliver),b.status === 'revoked' || b.status === 'completed');
        }
        case '/device/v1/work-events': {
          const parsed = eventSchema.safeParse(body);
          if (!parsed.success) return deviceResponse('invalid_event',400);
          const e = parsed.data.event;
          return withRun(e,r => !r.grant_ref ? deviceResponse('forbidden_relay',403) : ingestWorkEvent(sql,r,e,now));
        }
        case '/device/v1/work-state': {
          const parsed = stateSchema.safeParse(body);
          if (!parsed.success) return deviceResponse('invalid_state',400);
          const s = parsed.data;
          return withRun(s,r => receiveWorkState(sql,r,s,now),'status' in s);
        }
        case '/device/v1/submissions': {
          const parsed = submissionSchema.safeParse(body);
          if (!parsed.success) return deviceResponse('invalid_submission',400);
          return withRun(parsed.data,r => receiveSubmission(sql,r,parsed.data,now));
        }
        case '/device/v1/verifications': {
          const parsed = verificationSchema.safeParse(body);
          if (!parsed.success) return deviceResponse('invalid_verification',400);
          return withRun(parsed.data,r => receiveVerification(sql,r,parsed.data,now));
        }
        default: return deviceResponse('unknown_endpoint',404);
      }
    });
  } catch (err) {
    if (err instanceof WorkRollback) return deviceResponse(err.outcome.error.message,409);
    return deviceResponse('unavailable',503);
  }
}
