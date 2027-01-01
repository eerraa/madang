import { z } from 'zod';
import { bad, canonical, conflict, forbidden, type Row } from '../mail/core';
import { WORK_ATTEMPT_ID, WORK_RUN_ID, rollback } from './store';
import { workBodyHash } from './proof-hash';
import { check } from '../console-api/policy';
import { publicId, publicName } from '../console-api/public-format.mts';
import {one} from '../storage/rows';

export const ref = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const count = z.int().nonnegative();
export const host = publicId;
export const target = { runId: z.string().regex(WORK_RUN_ID), attemptId: z.string().regex(WORK_ATTEMPT_ID) };
export const limitsSchema = z.strictObject({ followUps: count, checks: count, reviews: count.max(1) });
const sorted = (a: string[]) => a.every((s,i) => !i || a[i-1] < s);
const publicSpec = z.strictObject({ v: z.literal(1), specRef: ref, localSpecDigest: hash,
  requiredCheckIds: z.array(ref).refine(sorted), trustedVerifierRefs: z.array(ref).min(1).refine(sorted) });
export const workRegistration = z.strictObject({
  v: z.literal(1),
  grants: z.array(z.strictObject({ grantRef: ref, label: publicName })),
  specs: z.array(publicSpec),
}).refine(r => new Set(r.grants.map(g => g.grantRef)).size === r.grants.length &&
  new Set(r.specs.map(s => s.specRef)).size === r.specs.length);
type Registration = z.infer<typeof workRegistration>;
export type Spec = z.infer<typeof publicSpec>;
export const digest = (value: unknown) => workBodyHash(canonical(value));
export const newRef = () => crypto.randomUUID();

export function deviceResponse(status: string, code = 200, fields: Record<string, unknown> = {}) {
  return Response.json({ ok: code < 400, status, ...fields }, { status: code,
    headers: { 'Cache-Control': 'no-store', ...(code === 429 && { 'Retry-After': '60' }) } });
}
export const actorKind = (controller: string) => controller === 'owner' ? 'owner' : 'local_lead';

export function registerHost(sql: SqlStorage, hostId: string, value: unknown, now: number) {
  const h = one(sql, 'SELECT hash FROM console_hosts WHERE host_id=?', hostId);
  check(h?.hash, 'forbidden_relay', 403);
  if (value === undefined) return;
  const parsed = workRegistration.safeParse(value);
  check(parsed.success, 'invalid_work_registration', 400);
  sql.exec(`INSERT INTO work_host_registrations(host_id,credential,registration_json,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(host_id) DO UPDATE SET credential=excluded.credential,registration_json=excluded.registration_json,
    updated_at=excluded.updated_at WHERE credential<>excluded.credential OR registration_json<>excluded.registration_json`,
    hostId, workBodyHash(String(h.hash)), canonical(parsed.data), now);
}

// The room mapping and the host credential are checked independently. A host
// re-enrolled under an old name cannot inherit its predecessor's commands.
export function hostRegistration(sql: SqlStorage, hostId: SqlStorageValue, job: SqlStorageValue,
  runId: SqlStorageValue = null, cleanup = false): Registration | null {
  if(!one(sql,'PRAGMA table_info(console_room_projects)'))return null;
  // Room deletion removes the project mapping too. Only settlement commands
  // and their acknowledgements can use the immutable run/credential pin alone.
  const auth = `SELECT h.hash,g.credential,g.registration_json FROM console_hosts h
    JOIN work_host_registrations g USING(host_id)`;
  const row = cleanup ? one(sql,`${auth}
    JOIN work_runs w ON w.host_id=h.host_id JOIN work_host_runs b ON b.run_id=w.run_id
    WHERE h.host_id=? AND h.hash IS NOT NULL AND w.run_id=? AND w.job=? AND b.credential=g.credential`,
  hostId,runId,job) : one(sql,`${auth}
    JOIN console_room_projects p USING(host_id) JOIN rooms r ON r.job=p.job JOIN console_rooms c ON c.job=p.job
    WHERE h.host_id=? AND p.job=? AND h.hash IS NOT NULL
      AND p.active=1 AND r.state='open'
      AND (? IS NULL OR EXISTS(SELECT 1 FROM work_host_runs b JOIN work_runs w USING(run_id)
        WHERE b.run_id=? AND b.credential=g.credential AND w.host_id=h.host_id AND w.job=p.job AND w.room_deleted=0))`,
  hostId,job,runId,runId);
  return row && row.credential === workBodyHash(String(row.hash)) ? JSON.parse(String(row.registration_json)) : null;
}

export function registered(r: Row, reg: Registration): boolean {
  if (r.grant_ref !== null && !reg.grants.some(g => g.grantRef === r.grant_ref)) return false;
  if (r.verify_mode === 'none') return r.spec_ref === null;
  return r.grant_ref !== null && reg.specs.some(s => s.specRef === r.spec_ref &&
    canonical(s) === r.spec_json && digest(s) === r.spec_hash);
}

export function liveHost(sql: SqlStorage, r: Row) {
  const reg = hostRegistration(sql, r.host_id, r.job, r.run_id);
  return !!reg && registered(r, reg);
}

export function runAttempt(sql: SqlStorage, runId: string, attemptId: string) {
  return one(sql, `SELECT r.*,a.attempt_id,a.controller_id AS attempt_controller,a.outcome,a.attribution,a.result_id,a.result_body_hash,a.result_submission_id,
    a.prev_attempt_id,a.resume_reason,a.explicit_ack,a.decision_ref,a.answer_id,a.external_stop_state
    FROM work_runs r JOIN work_attempts a USING(run_id) WHERE r.run_id=? AND a.attempt_id=?`, runId, attemptId);
}

export function controllerLive(sql: SqlStorage, r: Row, controller: string, now: number): boolean {
  if (controller === 'owner') return true;
  if (r.controller_kind === 'lead' && r.controller_id !== controller) return false;
  return !!one(sql,`SELECT 1 FROM lead_leases l JOIN agent_keys k ON k.id=l.key_id WHERE l.job=? AND
    (l.subject=? OR l.key_id=?) AND l.ended_at IS NULL AND l.expires_at>? AND k.kind='lead' AND k.revoked_at IS NULL
    AND k.expires_at>? AND NOT EXISTS(SELECT 1 FROM lead_blocks b WHERE b.subject=l.subject)`,
  r.job,controller,controller,now,now);
}

// Internal budgets belong to Ilson. Known receipts, prior live summaries and
// explicit exhaustion events are upper bounds, never grants of extra budget.
export function remainingCeiling(sql: SqlStorage, r: Row) {
  const reports = one(sql,`SELECT MIN(json_extract(response_json,'$.remaining.followUps')) AS f,
      MIN(json_extract(response_json,'$.remaining.checks')) AS c,
      MIN(json_extract(response_json,'$.remaining.reviews')) AS v
    FROM work_state_queries WHERE run_id=? AND matched=1`,r.run_id)!;
  const spent = one(sql,`SELECT COALESCE(SUM(n),0) AS n FROM (SELECT MAX(check_no) AS n FROM work_verifications
    WHERE run_id=? GROUP BY attempt_id,submission_id,check_id)`,r.run_id)!;
  const exhausted = new Set(sql.exec(`SELECT DISTINCT json_extract(payload_json,'$.dimension') AS d FROM work_events
    WHERE run_id=? AND kind='budget_exhausted' AND stale_attempt=0`,r.run_id).toArray().map(x => x.d));
  return {
    followUps: exhausted.has('follow_ups') ? 0 : Math.min(Number(r.limit_follow_ups),Number(reports.f ?? r.limit_follow_ups)),
    reviews: exhausted.has('review') ? 0 : Math.min(Number(r.limit_reviews),Number(reports.v ?? r.limit_reviews)),
    checks: exhausted.has('checks') ? 0 : Math.min(Number(r.limit_checks)-Number(spent.n),Number(reports.c ?? r.limit_checks)),
    expired: exhausted.has('deadline'),
  };
}

const assignment = z.object({
  job: z.string().min(1), hostId: host.nullish(), grantRef: ref.nullish(), specRef: ref.nullish(),
  specHash: hash.nullish(), verifyMode: z.enum(['required','optional','none']).default('none'),
  resultFormat: z.enum(['text','files']).default('text'), limits: limitsSchema.nullish(),
  relationKind: z.enum(['root','replacement','child','fork']).default('root'), parentRunId: target.runId.nullish(),
  deadlineAt: count.optional(),
});

// Call before INSERT work_runs. Use only the returned canonical public spec.
export function validateWorkRegistration(sql: SqlStorage, input: Record<string, unknown>, now: number) {
  const parsed = assignment.safeParse(input);
  if (!parsed.success) return rollback(bad('invalid_work_registration'));
  const { job, hostId = null, grantRef = null, specRef = null, specHash, verifyMode, resultFormat, limits = null,
    relationKind, parentRunId, deadlineAt } = parsed.data;
  if (!!grantRef !== !!limits || (verifyMode === 'none' ? !!specRef || !!specHash :
    !grantRef || !specRef || resultFormat !== 'files')) return rollback(bad('invalid_verification_spec'));
  if (grantRef && (relationKind === 'child' || relationKind === 'fork')) return rollback(conflict('unsupported_relation'));
  let spec: Spec | undefined;
  if (grantRef || resultFormat === 'files') {
    if (!hostId) return rollback(bad('host_required'));
    const reg = hostRegistration(sql, hostId, job);
    if (!reg || (grantRef && !reg.grants.some(g => g.grantRef === grantRef))) return rollback(forbidden('host_not_registered'));
    if (specRef) {
      spec = reg.specs.find(s => s.specRef === specRef);
      if (!spec || (specHash && specHash !== digest(spec)) || (verifyMode === 'required') !== !!spec.requiredCheckIds.length ||
          spec.requiredCheckIds.length > limits!.checks) return rollback(bad('invalid_verification_spec'));
    }
  }
  if (grantRef && relationKind === 'replacement') {
    const parent = parentRunId && one(sql, `SELECT r.* FROM work_runs r WHERE r.run_id=? AND r.job=? AND r.host_id=?
      AND r.state IN ('withdrawn','failed') AND r.grant_ref IS NOT NULL AND r.grant_ref<>?
      AND r.event_gap=0 AND r.event_conflict=0 AND r.history_incomplete=0
      AND EXISTS(SELECT 1 FROM work_bindings b WHERE b.attempt_id=r.current_attempt_id AND b.status='revoked')
      AND NOT EXISTS(SELECT 1 FROM work_runs x WHERE x.parent_run_id=r.run_id AND x.relation_kind='replacement')`,
    parentRunId, job, hostId, grantRef);
    if (!parent || !deadlineAt || deadlineAt > Number(parent.deadline_at) ||
        !hostRegistration(sql,hostId,job,parent.run_id)) return rollback(conflict('prior_budget_unverified'));
    const ceiling = remainingCeiling(sql,parent);
    if (ceiling.expired || limits!.checks > ceiling.checks ||
        limits!.reviews > ceiling.reviews || limits!.followUps > ceiling.followUps)
      return rollback(conflict('prior_budget_unverified'));
    // v1 binds the local closed ledger by parentRunId. The host must drain the
    // old grant and reconcile actual remaining amounts before sending ready.
  }
  return { hostId, grantRef, specRef, specHash: spec ? digest(spec) : null, specJson: spec ? canonical(spec) : null,
    verifyMode, resultFormat, limits };
}
