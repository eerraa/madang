import {z} from 'zod'
import {digest, ensure, hex, issue, publicSpec, ref, target} from './work-contract.mjs'
import {manifestPath, validateCopy} from './work-copy.mjs'

const receipt = z.strictObject({
  ...target, submissionId:ref, snapshotHash:hex, receiptId:hex, verifierRef:ref, specHash:hex,
  checkId:ref, checkNo:z.int().positive(), revision:hex.nullable(),
  verdict:z.enum(['passed','failed','incomplete']),
  reasonCode:z.enum(['missing','blocked','interrupted','awaiting_decision']).nullable(),
  coverage:z.strictObject({requiredCovered:z.boolean(), outOfScopeCount:z.int().nonnegative()}),
}).refine(v => (v.verdict === 'incomplete') === !!v.reasonCode)

function targetOf(copy, g) {
  const {runId,attemptId,submissionId,resultId,snapshotHash} = copy
  return {runId,attemptId,submissionId,resultId,snapshotHash,specHash:g.specHash}
}
function sameTarget(actual, expected) {
  ensure(Object.entries(expected).every(([key,value]) => actual[key] === value))
}
function planned(g) {
  return g.runOptional ? [...g.requiredCheckIds,...g.checks.map(c => c.checkId).filter(id => !g.requiredCheckIds.includes(id))]
    : g.requiredCheckIds
}

// Each tick either advances one reservation or polls the original job. An
// unanswered pc_exec is queried first. Only the same reservation can be
// delivered again, and only if its original journal has no operation yet.
export async function advanceCheck({base, call, post, save}, run, g, copy) {
  if (!g.spec || run.lock || run.closed) return
  const checkId = planned(g).find(id => !copy.jobs.some(j => j.checkId === id && j.sent))
  if (!checkId) return
  const target = targetOf(copy,g)
  let job = copy.jobs.find(j => j.checkId === checkId)
  if (!job) {
    const prepare = {...target, requestId:issue('prepare'), submissionManifestPath:manifestPath(base,copy),
      checkId, checks:g.checks}
    job = {checkId,prepare}
    copy.jobs.push(job)
    save()
  }
  if (!job.verification && !job.finalize) {
    ensure(Date.now() < run.deadlineAt && digest(publicSpec(g.spec.specRef,g.verifierRef,g.checks,g.requiredCheckIds)) === target.specHash)
    const {verifierConnection,verifierAgent,verifierGeneration} = g
    if (!job.executionCheckId) {
      validateCopy(base,g.source,copy)
      const prepared = await call('prepare',job.prepare)
      sameTarget(prepared,{...target,checkId,verifierConnection,verifierAgent,verifierGeneration})
      ensure((prepared.status === 'prepared' && prepared.executionAllowed === true) ||
        (prepared.status === 'duplicate_receipt' && prepared.replayed === true && prepared.executionAllowed === false))
      const {executionCheckId,checkNo,buildOp,checkOp} = prepared
      ref.parse(executionCheckId)
      ensure(Number.isSafeInteger(checkNo) && checkNo > 0 && checkOp === 'verify-'+executionCheckId &&
        buildOp === (g.checks.find(c => c.checkId === checkId).build ? 'build-'+executionCheckId : null))
      Object.assign(job,{executionCheckId,checkNo,stage:buildOp ? 'build' : 'check',probe:prepared.replayed === true})
      save()
    }
    const {executionCheckId,stage} = job
    const request = {runId:run.runId,attemptId:run.attemptId,executionCheckId,stage,verifierConnection,verifierAgent}
    let result
    if (job.probe) {
      try { result = await call('job',request) }
      catch (e) {
        if (e.code !== 'verifier_journal_op_missing' || job[stage+'Job']) throw e
      }
    }
    if (!result) {
      validateCopy(base,g.source,copy)
      job.probe = true
      save()
      result = await call('exec',request)
    }
    const key = stage+'Job'
    ensure(!job[key] || job[key] === result.job)
    job[key] = z.uuid().parse(result.job)
    save()
    if (result.status === 'running') return
    if (stage === 'build' && result.status === 'exited' && result.code === 0) {
      Object.assign(job,{stage:'check',probe:false})
      save()
      return
    }
    job.finalize = {...target, requestId:issue('finalize'), submissionManifestPath:job.prepare.submissionManifestPath,
      ...(result.status === 'unknown' && {verifierUnavailable:true}),
      checkId, executionCheckId, ...(job.checkJob && {checkJob:job.checkJob}), ...(job.buildJob && {buildJob:job.buildJob})}
    save()
  }
  if (!job.verification) {
    const final = await call('finalize',job.finalize)
    sameTarget(final,{...target,checkId,executionCheckId:job.executionCheckId,checkNo:job.checkNo,verifierRef:g.verifierRef})
    const v = receipt.parse(final.verification)
    if (job.finalize.verifierUnavailable) ensure(v.verdict === 'incomplete')
    const {coverage,verdict,reasonCode,...fields} = v
    sameTarget(final,{...fields,verdict:reasonCode ?? verdict})
    sameTarget(final.coverage,coverage)
    job.verification = v
    save()
  }
  const response = await post('verifications',job.verification)
  ensure(response.status === 'registered' && response.receiptId === job.verification.receiptId)
  job.sent = true
  save()
}

// A prepared check without a receipt invalidates an older pass. Also require
// the complete public receipt we sent, not merely the id of a local command.
export function checkEvidence(g, copy, state) {
  const checks = []
  const required = new Set(g.requiredCheckIds)
  const latest = state.local.checks.filter(c => c.submissionId === copy?.submissionId)
  ensure(latest.length === (copy?.jobs.length ?? 0))
  for (const item of latest) {
    const {checkId,checkNo,receiptId} = item
    const job = copy.jobs.find(j => j.checkId === checkId)
    const v = job?.verification
    ensure(job?.sent && v.verdict !== 'incomplete' && v.receiptId === receiptId && v.checkNo === checkNo && job.executionCheckId === item.executionCheckId &&
      item.verdict === (v.reasonCode ?? v.verdict) && v.specHash === g.specHash && v.snapshotHash === copy.snapshotHash &&
      v.verifierRef === g.verifierRef && !checks.some(c => c.checkId === checkId))
    if (required.delete(checkId)) ensure(v.verdict === 'passed' && v.coverage.requiredCovered)
    checks.push({checkId,checkNo,receiptId})
  }
  ensure(!required.size)
  return checks.sort((a,b) => a.checkId < b.checkId ? -1 : a.checkId > b.checkId ? 1 : 0)
}
