import {digest, ensure} from './work-contract.mjs'
import {accepted, address, idle, readState, requestCancellation, same} from './work-state.mjs'
import {LocalFailure} from './ilson-managed.mjs'

const reasons = new Map([
  ['grant_not_live','grant_revoked'],['policy_mode_unsupported','policy_refused'],['verifier_detached','verifier_unavailable'],
  ['verifier_grant_inactive','verifier_unavailable'],['spec_hash_mismatch','spec_mismatch'],['exceeds_parent_budget','prior_budget_unverified'],
  ['unsupported_relation','unsupported_relation'],['generation_mismatch','generation_mismatch'],['budget_exhausted','budget_exhausted'],
  ['active_worker_already_bound','run_locked'],['prior_budget_unverified','prior_budget_unverified'],
  ['unknown_grant','unknown_grant'],['deadline_reached','deadline_reached'],['request_conflict','binding_conflict'],
  ['invalid_transition','invalid_transition'],['invalid_decision','invalid_transition'],['invalid_input','invalid_transition'],
  ['explicit_resume_required','invalid_transition'],['prior_state_uncertain','prior_grant_not_drained'],
  ['prior_grant_not_drained','prior_grant_not_drained'],['pending_work_exists','run_locked'],
  ['acceptance_locked','run_locked'],['event_reconciliation_required','run_locked'],['exchange_not_drained','exchange_not_drained'],
  ['replacement_already_claimed','binding_conflict'],['run_conflict','binding_conflict'],['attempt_conflict','binding_conflict'],
  ['attempt_cas_mismatch','stale_attempt'],['stale_attempt','stale_attempt'],['unknown_run','unknown_run'],
  ['run_permanently_stopped','grant_stopped'],['run_permanently_closed','invalid_transition'],['ledger_corrupt','ledger_corrupt'],
  ['empty_check_spec','missing_check_spec'],['same_worker_verifier_connection','policy_refused'],
  ['verifier_connection_not_host_only','policy_refused'],['verifier_credential_unavailable','verifier_unavailable'],
])

function prior(ctx,b,attemptId,decisionRef) {
  ctx.run.priorNeeded = {...address(b),previousAttemptId:attemptId,decisionRef:decisionRef ?? b.requestId}
  ctx.save()
  const record = ctx.config.approvals.find(x => same(x,b) && x.previousAttemptId === attemptId &&
    ctx.run.priorNeeded.decisionRef === x.decisionRef)
  ensure(record?.authorityIsolated && record.externalEffectsResolved &&
    (record.terminationConfirmed || b.resume?.explicitAck))
  delete ctx.run.priorNeeded
  return {attemptId, decisionRef:record.decisionRef, terminationConfirmed:record.terminationConfirmed,
    authorityIsolated:true, externalEffectsResolved:true}
}

async function bindInput(ctx,b,g) {
  const {requestId,runId,attemptId,grantRef,verifyMode,specHash,parentRunId,relationKind,limits} = b
  if (!['root','replacement'].includes(relationKind)) throw new LocalFailure('unsupported_relation')
  ensure(!b.expectedAttemptId && (relationKind === 'root') === !parentRunId && parentRunId !== runId)
  const {connection,workerAgent,generation,mode,verifierConnection,verifierAgent,verifierGeneration,verifierRef,spec} = g
  if (g.verifyMode !== verifyMode || b.specRef !== (spec?.specRef ?? null) || specHash !== (g.specHash ?? null) ||
      g.requiredCheckIds.length > limits.checks) throw new LocalFailure('spec_hash_mismatch')
  const body = {requestId,runId,attemptId,grantRef,connection,workerAgent,generation,mode,verifyMode,
    parentRunId,parentRelation:relationKind,deadline:b.deadlineAt,initialFollowUps:limits.followUps,
    initialReviewCap:limits.reviews,initialCheckCap:limits.checks}
  if (parentRunId) {
    const parent = ctx.read(parentRunId)
    ensure(parent?.revoked && parent.settled && parent.grantRef && parent.grantRef !== grantRef)
    body.prior = prior(ctx,b,parent.attemptId)
    const previous = await ctx.call('state',{runId:parentRunId})
    const stop = previous.local.grantStop
    ensure(same(previous,parent) && previous.status === 'revoked' && previous.local.budgetClosed &&
      previous.local.routerLive && stop?.ended && (stop.connection !== connection || stop.agent !== workerAgent) &&
      previous.workState.grantGenerationDigest === parent.grantGenerationDigest)
    if (!stop.drained) {
      const confirmed = await ctx.call('redrain',{connection:stop.connection,agent:stop.agent})
      ensure(confirmed.ended && confirmed.drained)
    }
  }
  if (spec) {
    const {specRef,localSpecDigest,requiredCheckIds,trustedVerifierRefs} = spec
    Object.assign(body,{verifierConnection,verifierAgent,verifierGeneration,verifierRef,specRef,specHash,
      localSpecDigest,requiredCheckIds,trustedVerifierRefs})
  }
  return body
}

async function resumeInput(ctx,run,g,b,decisions,stored) {
  const {requestId,runId,attemptId:newAttemptId,expectedAttemptId,resume} = b
  ensure(!run.closed && !run.lock && run.attemptId === expectedAttemptId && newAttemptId !== expectedAttemptId &&
    !run.streams.some(s => s.attemptId === newAttemptId))
  const d = decisions.find(d => d.action === 'resume' && same(d,run) && d.decisionRef === resume.decisionRef &&
    d.acceptanceProof === null)
  const q = d && run.queries.find(q => q.queryId === d.queryId && same(q,run) && q.purpose === 'resume' && !q.cancelled)
  ensure(q?.summary)
  // A lost resume response may leave Ilson one attempt ahead of this journal.
  // Replay only the already durable command, never mint a new decision.
  if (stored && same(await ctx.call('state',{runId}),b)) return stored
  const fresh = await readState(ctx,run,g)
  ensure(idle(fresh,resume.explicitAck ? ['execution_uncertain','exchange_uncertain'] : []) &&
    digest(fresh.workState) === digest(q.summary) && b.deadlineAt <= fresh.workState.deadlineAt)
  return {requestId,runId,expectedAttemptId,newAttemptId,...resume,deadline:b.deadlineAt,
    prior:prior(ctx,b,expectedAttemptId,resume.decisionRef)}
}

// The server can supersede a rebind before this PC receives it. Its revoke
// names the new attempt, but Ilson's CAS must name the actual local attempt.
// Never infer a local target from the server's attempt number or a grant alone.
async function revoke(ctx,run,b,g,cmd) {
  ensure(!run.closed && !b.expectedAttemptId && b.verifyMode === g.verifyMode &&
    b.specHash === (g.specHash ?? null) && b.specRef === (g.spec?.specRef ?? null))
  if (run.attemptId) ensure(run.grantRef === b.grantRef && run.grantGenerationDigest === g.grantGenerationDigest &&
    (same(run,b) || !run.streams.some(s => same(s,b))))
  let state
  try { state = await ctx.call('state',{runId:b.runId}) }
  catch (e) {
    // A withdrawal can be the very first command. Only an explicit negative
    // lookup and no prior ready receipt prove there is nothing to retire.
    if (!(e instanceof LocalFailure) || e.code !== 'unknown_run' || run.attemptId ||
        run.commands.some(c => c.response?.status === 'binding_ready')) throw e
    Object.assign(run,address(b),{neverBound:true})
    return
  }
  ensure(state.runId === b.runId && same(state,state.workState) && state.status !== 'completed' &&
    state.workState.grantGenerationDigest === g.grantGenerationDigest && state.local.generation === g.generation &&
    state.verifyMode === g.verifyMode && state.mode === g.mode)
  const issued = run.commands.find(c => {
    const i = c.input
    if (i?.runId !== b.runId || c.response?.status === 'binding_failed') return false
    if (i.newAttemptId) return i.newAttemptId === state.attemptId && run.grantRef === g.grantRef &&
      (same(run,state) || i.expectedAttemptId === run.attemptId)
    return i.attemptId === state.attemptId && i.grantRef === g.grantRef && i.generation === g.generation &&
      i.connection === g.connection && i.workerAgent === g.workerAgent
  })
  ensure(issued && (same(state,run) || same(state,b)) &&
    (same(state,b) || issued.response?.status === 'binding_ready'))
  const input = {...address(state),requestId:b.requestId,status:'revoked'}
  if (cmd.input) ensure(digest(cmd.input) === digest(input))
  cmd.input = input
  ctx.save()
  const local = await ctx.call('unbind',input)
  ensure(same(local,input) && local.status === 'revoked')
  Object.assign(run,address(state),{grantRef:g.grantRef,grantGenerationDigest:g.grantGenerationDigest,
    specHash:b.specHash,verifyMode:b.verifyMode})
  if (!run.streams.some(s => same(s,state))) run.streams.push({...address(state),afterSeq:0})
}

export async function applyBinding(ctx,run,b,decisions) {
  const {requestId,grantRef,op} = b
  const g = ctx.config.grants.find(g => g.grantRef === grantRef)
  const key = {...address(b),requestId}
  if (run.unsettled) return
  const cmd = ctx.claim(b)
  async function send() {
    if (cmd.response.status === 'binding_ready') {
      ensure(g && same(run,b) && !run.closed && Date.now() < run.deadlineAt)
      ensure(idle(await readState(ctx,run,g)))
    }
    const reply = await ctx.post('work-bindings',cmd.response)
    ensure(reply.status === cmd.response.status && reply.requestId === requestId && same(reply,b))
    if (reply.status === 'completed' || reply.status === 'revoked') {
      run.settled ??= Date.now()
      delete run.settlement
    }
    ctx.save()
  }
  if (cmd.response) return send()
  const grantGenerationDigest = g?.grantGenerationDigest ?? null
  let status
  try {
    if (!g) throw new LocalFailure('unknown_grant')
    if (op === 'rebind' || op === 'accepted') ensure(run.grantRef === grantRef && run.specHash === b.specHash &&
      run.verifyMode === b.verifyMode && (g.spec?.specRef ?? null) === b.specRef)
    if (op === 'revoke') {
      await revoke(ctx,run,b,g,cmd)
      status = 'revoked'
      run.closed = Date.now()
      run.revoked = true
      delete run.priorNeeded
    } else if (op === 'bind' || op === 'rebind') {
      if (Date.now() >= b.deadlineAt) throw new LocalFailure('deadline_reached')
      ensure(op === 'bind' ? !run.attemptId :
        digest(run.limits) === digest(b.limits) && b.deadlineAt <= run.deadlineAt)
      const input = op === 'bind' ? await bindInput(ctx,b,g) : await resumeInput(ctx,run,g,b,decisions,cmd.input)
      if (cmd.input) ensure(digest(input) === digest(cmd.input))
      cmd.input = input
      ctx.save()
      const local = await ctx.call(op === 'bind' ? 'bind' : 'resume',input)
      ensure(same(local,b) && local.grantGenerationDigest === grantGenerationDigest &&
        local.status === (op === 'bind' ? 'bound' : 'resumed') && local.effectiveDeadline <= b.deadlineAt)
      Object.assign(run,{...address(b),grantRef,grantGenerationDigest,specHash:b.specHash,verifyMode:b.verifyMode,
        deadlineAt:b.deadlineAt,limits:b.limits,current:null,pending:null})
      run.streams.push({...address(b),afterSeq:0})
      status = 'binding_ready'
    } else {
      ensure(same(run,b) && !b.expectedAttemptId)
      status = 'completed'
      const d = decisions.find(d => d.action === 'accepted' && d.decisionRef === b.acceptanceId && same(d,b))
      ensure(d)
      const q = accepted(run,d)
      const input = {...key,status,queryId:d.queryId,acceptanceId:b.acceptanceId,acceptanceProof:run.lock.proof}
      cmd.input = input
      ctx.save()
      const local = await ctx.call('unbind',input)
      ensure(same(local,b) && local.status === status)
      run.closed = Date.now()
      run.acceptanceId = b.acceptanceId
      q.completed = true
      delete run.lock
    }
    cmd.response = {...key,status,grantGenerationDigest}
    if (run.closed) run.settlement = {path:'work-bindings',body:cmd.response}
  } catch (e) {
    if (op === 'accepted' && cmd.input && run.lock) {
      if (e instanceof LocalFailure && e.settlement === 'incomplete' && e.queryId === cmd.input.queryId) {
        // Ilson durably recorded accepted_unsettled. The server already holds
        // the acceptance with settlement pending. Neither ACK nor cancel it.
        run.unsettled = {requestId,acceptanceId:b.acceptanceId,queryId:e.queryId}
        run.lock.settlementPending = true
        run.closed = Date.now()
        ctx.save()
        return
      }
      if (!run.lock.settlementPending && e instanceof LocalFailure && !['unavailable','busy','internal_error'].includes(e.code))
        await requestCancellation(ctx,run)
      throw e
    }
    if (op === 'revoke' || op === 'accepted' || !(e instanceof LocalFailure) || !reasons.has(e.code)) throw e
    cmd.response = {...key,status:'binding_failed',reasonCode:reasons.get(e.code),grantGenerationDigest}
  }
  ctx.save()
  return send()
}
