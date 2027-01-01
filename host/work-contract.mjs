import {createHash, randomBytes} from 'node:crypto'
import {z} from 'zod'

export function ensure(condition, code = 'invalid_input') {
  if (!condition) throw new Error(code)
}

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(k => canonical(k) + ':' + canonical(value[k])).join(',') + '}'
  ensure(value === null || typeof value === 'boolean' || Number.isFinite(value) ||
    (typeof value === 'string' && value.isWellFormed()))
  return JSON.stringify(value)
}

export const sha256 = data => createHash('sha256').update(data).digest('hex')
export const digest = value => sha256(canonical(value))
export const issue = prefix => prefix + '_' + randomBytes(12).toString('hex')
export const ref = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
export const hex = z.string().regex(/^[0-9a-f]{64}$/)
const count = z.int().nonnegative(), flag = z.boolean()
export const target = {runId:z.string().regex(/^wr_[a-f0-9]{24}$/), attemptId:z.string().regex(/^wa_[a-f0-9]{24}$/)}
export const limits = z.strictObject({followUps:count, checks:count, reviews:count.max(1)})
export const verifyMode = z.enum(['none','optional','required'])
const resume = z.strictObject({decisionRef:ref, explicitAck:flag,
  reason:z.enum(['interruption_cleared','explicit_uncertain_resume','decision_resolved','follow_up_approved'])})
  .refine(r => r.explicitAck === (r.reason === 'explicit_uncertain_resume'))
export const binding = z.strictObject({
  v:z.literal(1), ...target, requestId:z.string().regex(/^[\w:.-]{1,160}$/),
  op:z.enum(['bind','rebind','revoke','accepted']), expectedAttemptId:target.attemptId.nullable(),
  parentRunId:target.runId.nullable(), relationKind:z.enum(['root','replacement','child','fork']),
  grantRef:ref, verifyMode, specRef:ref.nullable(), specHash:hex.nullable(), deadlineAt:count,
  limits, resume:resume.nullable(), acceptanceId:ref.nullable(),
}).refine(b => (b.op === 'rebind') === !!b.resume && (b.op === 'accepted') === !!b.acceptanceId)
export const result = z.strictObject({v:z.literal(1), ...target, resultId:ref, expectedSubmissionId:ref.nullable()})
export const query = z.strictObject({queryId:ref, purpose:z.enum(['accept','resume']), ...target,
  resultId:ref.nullable(), submissionId:ref.nullable(), specHash:hex.nullable(), expiresAt:count})
  .refine(q => q.purpose === 'resume' ? !q.resultId && !q.submissionId && !q.specHash : !!q.resultId)
export const decision = z.strictObject({decisionRef:ref, ...target, action:z.enum(['resume','accepted','cancelled']),
  actorKind:z.enum(['owner','local_lead']), queryId:ref.nullable(), acceptanceProof:z.unknown()})

const approvalRef = z.string().regex(/^[0-9a-f]{16}$/)
const payloads = {
  approval_requested: {approvalRef, toolClass:z.enum(['file_write','file_read','command','job_cancel']),
    reason:z.enum(['command','outside','readonly','always']), expiresAt:count},
  approval_resolved: {approvalRef, outcome:z.enum(['approved','denied','expired','cancelled'])},
  decision_needed: {reasonCode:z.enum(['verification_scope_unsupported','ambiguous_scope','external_prerequisite',
    'missing_check_spec','policy_conflict'])},
  review_candidate: {submissionId:ref, receiptId:ref, specHash:hex, snapshotHash:hex},
  follow_up_recommended: {reasonCode:z.enum(['verification_failed','evidence_missing','review_regressed','submission_mismatch']),
    remainingFollowUps:count},
  blocked: {reasonCode:z.enum(['permission_denied','grant_revoked','verifier_unavailable','policy_refused','approval_expired',
    'generation_mismatch','prior_budget_unverified','prior_grant_not_drained','run_locked','session_locked','private_dir_mismatch',
    'exchange_not_drained','ledger_corrupt']), retryable:flag},
  budget_exhausted: {dimension:z.enum(['follow_ups','review','checks','deadline']), remaining:z.literal(0), effectiveDeadline:count},
  execution_interrupted: {reasonCode:z.enum(['aborted','deadline_reached','worker_lost','transport_error','crash_recovered',
    'grant_stopped']), uncertain:flag},
}
export const event = z.discriminatedUnion('kind', Object.entries(payloads).map(([kind, fields]) =>
  z.strictObject({v:z.literal(1), ...target, eventId:z.string().regex(/^evt_[A-Za-z0-9_-]{1,124}$/), seq:z.int().positive(), kind:z.literal(kind),
    payload:z.strictObject(fields)}))).refine(e => Buffer.byteLength(JSON.stringify(e.payload)) <= 4096)

export function publicSpec(specRef, verifierRef, checks, requiredCheckIds) {
  const ordered = [...checks].sort((a,b) => a.checkId < b.checkId ? -1 : a.checkId > b.checkId ? 1 : 0)
  const ids = new Set(ordered.map(c => ref.parse(c.checkId)))
  ensure(ids.size === ordered.length && requiredCheckIds.every(id => ids.has(id)) &&
    new Set(requiredCheckIds).size === requiredCheckIds.length)
  return {v:1, specRef, localSpecDigest:digest(ordered), requiredCheckIds:[...requiredCheckIds].sort(),
    trustedVerifierRefs:[verifierRef]}
}
