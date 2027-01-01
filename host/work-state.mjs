import {z} from 'zod'
import {digest, ensure, hex, limits, target} from './work-contract.mjs'
import {validateCopy} from './work-copy.mjs'
import {checkEvidence} from './work-verification.mjs'

const count = z.int().nonnegative()
const summary = z.strictObject({...target, grantGenerationDigest:hex,grantLive:z.boolean(),
  activeTaskCount:count,pendingApprovalCount:count,pendingCheckCount:count,exchangePending:z.boolean(),
  remaining:limits,deadlineAt:count,lastSeq:count})
export const same = (a,b) => a.runId === b.runId && a.attemptId === b.attemptId
export const address = ({runId,attemptId}) => ({runId,attemptId})
const queryKey = q => ({...address(q),queryId:q.queryId})

export async function readState(ctx,run,g) {
  if (!g) {
    ensure(!run.grantRef)
    return {workState:{...address(run),grantGenerationDigest:null,grantLive:null,remaining:null,deadlineAt:run.deadlineAt,
      activeTaskCount:0,pendingApprovalCount:0,pendingCheckCount:0,exchangePending:false,lastSeq:0}}
  }
  const state = await ctx.call('state',{runId:run.runId})
  const s = summary.parse(state.workState)
  ensure(same(state,run) && same(s,run) && s.grantGenerationDigest === g.grantGenerationDigest &&
    state.local.generation === g.generation && state.verifyMode === g.verifyMode && state.mode === g.mode &&
    s.deadlineAt <= run.deadlineAt && Object.keys(s.remaining).every(k => s.remaining[k] <= run.limits[k]))
  if (g.spec && state.local.verifierLive) {
    const {connection,workerAgent,verifierConnection,verifierAgent} = g
    try {
      const inspection = await ctx.call('inspect',{connection,workerAgent,verifierConnection,verifierAgent,copyRoot:ctx.base})
      state.local.verifierLive = inspection.activated === true && inspection.workerLive === true &&
        inspection.generation === g.generation && inspection.verifierGeneration === g.verifierGeneration
    } catch { state.local.verifierLive = false }
  }
  return {...state,workState:s}
}

export function idle(state,allowed = []) {
  const s = state.workState
  return s.deadlineAt > Date.now() && !s.activeTaskCount && !s.pendingApprovalCount && !s.exchangePending &&
    !s.pendingCheckCount && (s.grantGenerationDigest === null ||
      (s.grantLive && state.local.generationMatches && state.local.routerLive && !state.local.verifierDetached &&
       state.local.verifierLive && state.holdReasons.every(reason => allowed.includes(reason))))
}

function proof(ctx,run,g,q,state) {
  const {resultId,submissionId,specHash} = q
  const copy = run.copies.find(c => c.submissionId === submissionId)
  ensure(submissionId === run.current && specHash === (g?.specHash ?? null) && !run.pending &&
    idle(state,['acceptance_locked']) && !run.closed)
  if (submissionId) {
    ensure(copy?.registered && same(copy,q) && copy.resultId === resultId)
    validateCopy(ctx.base,ctx.source,copy)
  } else ensure(g && g.verifyMode === 'none' && !run.copies.some(c => same(c,q)))
  const checks = g ? checkEvidence(g,copy,state) : []
  return {resultId,submissionId,snapshotHash:copy?.snapshotHash ?? null,specHash,checks,matched:true}
}

async function release(ctx,run,q) {
  if (run.lock?.queryId === q.queryId && run.grantRef) {
    try {
      const reply = await ctx.call('cancel',queryKey(q))
      ensure(same(reply,q) && reply.queryId === q.queryId && reply.status === 'cancelled')
    } catch (e) {
      if (e.code !== 'unknown_query' || run.lock.proof) throw e
    }
  }
  if (run.lock?.queryId === q.queryId) delete run.lock
  q.cancelled = true
  ctx.save()
}

export async function cancelled(ctx,run,d) {
  const q = run.queries.find(q => q.queryId === d.queryId)
  if (q) {
    ensure(same(q,d) && !q.completed)
    if (!q.cancelled) await release(ctx,run,q)
  }
  const reply = await ctx.post('work-state',{...queryKey(d),status:'cancelled'})
  ensure(reply.queryId === d.queryId && reply.status === 'cancelled')
}

// Persist cancellation intent before the POST. A confirmed server acceptance
// wins the race and leaves the local lock for settlement, even after restart.
export async function requestCancellation(ctx,run) {
  const lock = run.lock
  const q = run.queries.find(q => q.queryId === lock.queryId)
  lock.cancelling = true
  ctx.save()
  const reply = await ctx.post('work-state',{...queryKey(q),status:'cancelled'})
  ensure(reply.queryId === q.queryId)
  if (reply.status === 'cancelled') await release(ctx,run,q)
  else {
    ensure(reply.status === 'accepted')
    lock.settlementPending = true
    ctx.save()
  }
}

export async function monitor(ctx,run,g) {
  if (!run.lock || run.lock.settlementPending) return
  const q = run.queries.find(q => q.queryId === run.lock.queryId)
  let valid = false
  if (!run.lock.cancelling && !run.closed && q.expiresAt > Date.now()) {
    try {
      const state = await readState(ctx,run,g)
      const evidence = proof(ctx,run,g,q,state)
      const record = state.local?.acceptance.find(a => a.queryId === q.queryId && a.attemptId === q.attemptId)
      valid = !run.lock.proof || (digest(evidence) === digest(run.lock.proof) &&
        (!g || record?.status === 'pending') && digest(state.workState) === digest(q.summary))
    } catch { /* An unavailable verifier cannot support an outstanding confirmation. */ }
  }
  if (!valid) await requestCancellation(ctx,run)
}

export async function answer(ctx,run,g,input) {
  ensure(same(input,run) && !run.closed && input.expiresAt > Date.now())
  let q = run.queries.find(q => q.queryId === input.queryId)
  if (!q) {
    q = {...input, stamp:digest(input)}
    run.queries.push(q)
    ctx.save()
  }
  ensure(!q.cancelled && !q.completed && q.stamp === digest(input) &&
    (!run.lock || (run.lock.queryId === q.queryId && !run.lock.cancelling)))
  const state = await readState(ctx,run,g)
  let acceptanceProof = null
  if (q.purpose === 'accept') {
    const {resultId,submissionId,specHash} = q
    const copy = run.copies.find(c => c.submissionId === submissionId)
    try { acceptanceProof = proof(ctx,run,g,q,state) }
    catch {
      if (run.lock) return requestCancellation(ctx,run)
      acceptanceProof = {resultId,submissionId,specHash,snapshotHash:copy?.snapshotHash ?? null, checks:[], matched:false}
    }
    if (acceptanceProof.matched) {
      run.lock ??= {queryId:q.queryId}
      ctx.save()
      if (g) {
        const response = await ctx.call('lock',{...queryKey(q),resultId,submissionId,specHash,snapshotHash:acceptanceProof.snapshotHash})
        if (response.status !== 'locked' || !same(response,q) || response.queryId !== q.queryId ||
            digest(response.acceptanceProof) !== digest(acceptanceProof)) return requestCancellation(ctx,run)
        const fresh = await readState(ctx,run,g)
        if (digest(fresh.workState) !== digest(state.workState) ||
          digest(proof(ctx,run,g,q,fresh)) !== digest(acceptanceProof)) return requestCancellation(ctx,run)
      }
      run.lock.proof = acceptanceProof
    }
  } else ensure(g && idle(state,['execution_uncertain','exchange_uncertain']))
  if (q.summary) ensure(digest(q.summary) === digest(state.workState))
  q.summary = state.workState
  ctx.save()
  ensure(Date.now() < q.expiresAt)
  const reply = await ctx.post('work-state',{...q.summary,queryId:q.queryId,acceptanceProof})
  ensure(reply.queryId === q.queryId)
  if (reply.status === 'cancelled') await release(ctx,run,q)
  else ensure(['answered','accepted'].includes(reply.status))
}

export function accepted(run,d) {
  const q = run.queries.find(q => q.queryId === d.queryId)
  ensure(q && !q.cancelled && same(run,d) && same(q,d) && d.action === 'accepted' &&
    run.lock?.queryId === q.queryId && run.lock.proof?.matched &&
    digest(d.acceptanceProof) === digest(run.lock.proof))
  return q
}

export async function completeCopy(ctx,run,d) {
  if (run.acceptanceId !== d.decisionRef) {
    const q = accepted(run,d)
    run.acceptanceId = d.decisionRef
    run.closed = Date.now()
    q.completed = true
    delete run.lock
    run.settlement = {path:'work-state',body:{...queryKey(d),status:'completed'}}
    ctx.save()
  }
  ensure(run.queries.some(q => q.queryId === d.queryId && q.completed && same(q,d)))
  const reply = await ctx.post('work-state',{...queryKey(d),status:'completed'})
  ensure(reply.status === 'accepted' && reply.queryId === d.queryId && reply.acceptanceId === d.decisionRef)
  run.settled = Date.now()
  delete run.settlement
  ctx.save()
}
