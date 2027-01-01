import { workClosed } from '../storage/work-schema';
import { z } from 'zod';
import { canonical, bytesOf, type Row } from '../mail/core';
import { count, deviceResponse, digest, hash, host, ref, target } from './interop-common';
import {one} from '../storage/rows';

const approvalRef = z.string().regex(/^[a-f0-9]{16}$/);
const envelope = { v: z.literal(1), ...target, eventId: ref, seq: count.positive() };
const event = <K extends string, P extends z.ZodRawShape>(kind: K, payload: P) =>
  z.strictObject({ ...envelope, kind: z.literal(kind), payload: z.strictObject(payload) });
export const eventSchema = z.strictObject({ hostId: host, event: z.discriminatedUnion('kind', [
  event('approval_requested', { approvalRef, toolClass: z.enum(['file_write','file_read','command','job_cancel']),
    reason: z.enum(['command','outside','readonly','always']), expiresAt: count }),
  event('approval_resolved', { approvalRef, outcome: z.enum(['approved','denied','expired','cancelled']) }),
  event('decision_needed', { reasonCode: z.enum(['verification_scope_unsupported','ambiguous_scope','external_prerequisite',
    'missing_check_spec','policy_conflict']) }),
  event('review_candidate', { submissionId: ref, receiptId: ref, specHash: hash, snapshotHash: hash }),
  event('follow_up_recommended', { reasonCode: z.enum(['verification_failed','evidence_missing','review_regressed',
    'submission_mismatch']), remainingFollowUps: count }),
  event('blocked', { reasonCode: z.enum(['permission_denied','grant_revoked','verifier_unavailable','policy_refused',
    'approval_expired','generation_mismatch','prior_budget_unverified','prior_grant_not_drained','run_locked',
    'session_locked','private_dir_mismatch','exchange_not_drained','ledger_corrupt']), retryable: z.boolean() }),
  event('budget_exhausted', { dimension: z.enum(['follow_ups','review','checks','deadline']), remaining: z.literal(0),
    effectiveDeadline: count }),
  event('execution_interrupted', { reasonCode: z.enum(['aborted','deadline_reached','worker_lost','transport_error',
    'crash_recovered','grant_stopped']), uncertain: z.boolean() }),
]) });
type WireEvent = z.infer<typeof eventSchema>['event'];

export function grantEnded(sql: SqlStorage, runId: SqlStorageValue) {
  return !!one(sql,`SELECT 1 FROM work_events WHERE run_id=? AND stale_attempt=0 AND (
    (kind='blocked' AND json_extract(payload_json,'$.reasonCode') IN ('grant_revoked','generation_mismatch'))
    OR (kind='execution_interrupted' AND json_extract(payload_json,'$.reasonCode')='grant_stopped')
    OR (kind='budget_exhausted' AND json_extract(payload_json,'$.dimension')='deadline')) LIMIT 1`,runId);
}

export function approvalsPending(sql: SqlStorage, r: Row) {
  return !!one(sql, `SELECT 1 FROM work_events e WHERE e.run_id=? AND e.attempt_id=? AND e.kind='approval_requested'
    AND NOT EXISTS(SELECT 1 FROM work_events a WHERE a.attempt_id=e.attempt_id AND a.kind='approval_resolved'
      AND json_extract(a.payload_json,'$.approvalRef')=json_extract(e.payload_json,'$.approvalRef')) LIMIT 1`,
  r.run_id, r.attempt_id);
}

function attention(sql: SqlStorage, r: Row, e: WireEvent) {
  switch (e.kind) {
    case 'approval_requested': return 'approval_pending';
    case 'approval_resolved': return e.payload.outcome !== 'approved' ? 'blocked' :
      approvalsPending(sql,r) ? 'approval_pending' : r.latest_attention === 'approval_pending' ? null : r.latest_attention;
    case 'execution_interrupted': return e.payload.uncertain ? 'uncertain' : 'blocked';
    case 'review_candidate': return r.latest_attention;
    default: return e.kind;
  }
}

// Conflict/gap responses must commit the audit row, even though HTTP returns 409.
export function ingestWorkEvent(sql: SqlStorage, r: Row, e: WireEvent, now: number) {
  const { runId, attemptId, eventId, seq, kind } = e;
  const payload = canonical(e.payload);
  if (bytesOf(payload) > 4096) return deviceResponse('invalid_event',400);
  const stamp = digest(e), key = [r.host_id,runId,attemptId];
  const ack = { eventId, seq };
  const stale = r.current_attempt_id !== attemptId || workClosed(r.state);
  const stream = one(sql, 'SELECT * FROM work_event_streams WHERE host_id=? AND run_id=? AND attempt_id=?', ...key);
  const expected = Number(stream?.acked_seq ?? 0) + 1;
  const highest = Math.max(seq,Number(stream?.max_observed_seq ?? 0));
  const existing = one(sql, `SELECT event_id,seq,envelope_digest FROM work_events
    WHERE host_id=? AND run_id=? AND attempt_id=? AND (event_id=? OR seq=?)`, ...key,eventId,seq);
  if (existing?.envelope_digest === stamp) return deviceResponse('duplicate',200,ack);
  // A gap stores no payload, but its ID and digest still bind the later replay.
  const observed = existing ?? one(sql, `SELECT event_id,seq,received_digest AS envelope_digest FROM work_event_conflicts
    WHERE host_id=? AND run_id=? AND attempt_id=? AND conflict_kind='seq_gap' AND (event_id=? OR seq=?) LIMIT 1`,
  ...key,eventId,seq);
  const collision = observed && observed.envelope_digest !== stamp;
  const gap = !stale && !collision && seq !== expected;
  if (!stale && !collision && !gap && (kind === 'approval_requested' || kind === 'approval_resolved')) {
    const previous = one(sql, `SELECT kind FROM work_events WHERE attempt_id=?
      AND json_extract(payload_json,'$.approvalRef')=? ORDER BY seq DESC LIMIT 1`, attemptId,e.payload.approvalRef);
    if (kind === 'approval_requested' ? !!previous : previous?.kind !== 'approval_requested')
      return deviceResponse('invalid_event',400);
  }
  sql.exec(`INSERT INTO work_event_streams(host_id,run_id,attempt_id,max_observed_seq,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(host_id,run_id,attempt_id) DO UPDATE SET max_observed_seq=excluded.max_observed_seq,
    updated_at=excluded.updated_at`, ...key,highest,now);
  if (collision || gap) {
    const type = gap ? 'seq_gap' : observed!.event_id !== eventId ? 'seq_collision' :
      observed!.seq !== seq ? 'event_id_seq_mismatch' : 'envelope_mismatch';
    sql.exec(`INSERT INTO work_event_conflicts(host_id,run_id,attempt_id,conflict_kind,event_id,existing_event_id,
      seq,expected_seq,expected_digest,received_digest,stale_attempt,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ...key,type,eventId,observed?.event_id ?? null,seq,gap ? expected : null,observed?.envelope_digest ?? null,stamp,+stale,now);
    if (!stale) sql.exec(`UPDATE work_runs SET ${gap ? 'event_gap' : 'event_conflict'}=1,updated_at=? WHERE run_id=?`,now,runId);
    return gap ? deviceResponse('seq_gap',409,{ expectedSeq: expected }) : deviceResponse('event_conflict',409);
  }
  sql.exec(`INSERT INTO work_events(v,host_id,run_id,attempt_id,event_id,seq,kind,payload_json,envelope_digest,
    stale_attempt,received_at) VALUES(1,?,?,?,?,?,?,?,?,?,?)`, ...key,eventId,seq,kind,payload,stamp,+stale,now);
  if (stale) return deviceResponse('stale_attempt',200,ack);
  sql.exec('UPDATE work_event_streams SET acked_seq=? WHERE host_id=? AND run_id=? AND attempt_id=?',seq,...key);
  sql.exec('UPDATE work_runs SET event_gap=?,latest_attention=?,updated_at=? WHERE run_id=?',
    +(highest > seq),attention(sql,r,e),now,runId);
  if (kind === 'execution_interrupted' && e.payload.uncertain) {
    sql.exec("UPDATE work_attempts SET external_stop_state='unknown',updated_at=? WHERE attempt_id=?",now,attemptId);
  }
  return deviceResponse('accepted',201,ack);
}
