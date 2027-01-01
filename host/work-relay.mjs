import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {binding, decision, digest, ensure, event, issue, query, result, sha256} from './work-contract.mjs'
import {createCopy, directory, expireCopy, readRegular} from './work-copy.mjs'
import {registration, openRegistration, workFolder} from './work-register.mjs'
import {applyBinding} from './work-bindings.mjs'
import {address, answer, cancelled, completeCopy, monitor, same, idle, readState} from './work-state.mjs'
import {advanceCheck} from './work-verification.mjs'

export function transport({hostId,origin,token,fetch,signal}) {
  let retryAt = 0
  return async (path,fields) => {
    signal.throwIfAborted()
    ensure(performance.now() >= retryAt)
    const body = JSON.stringify({hostId,...fields})
    ensure(Buffer.byteLength(body) <= 65536)
    const response = await fetch(new URL('/device/v1/'+path,origin),{
      method:'POST', redirect:'error', headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body, signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
    })
    if ([429,503].includes(response.status)) {
      const delay = response.headers.get('Retry-After')
      retryAt = performance.now() + (/^\d+$/.test(delay) ? Number(delay)*1000 : Math.max(1000,Date.parse(delay)-Date.now() || 15000))
      throw Error('unavailable')
    }
    const data = await response.json()
    if (path === 'work-events') return {httpStatus:response.status,response:data}
    ensure(response.ok && data?.ok === true)
    return data
  }
}

async function relay(ctx,stream) {
  if (stream.conflict || stream.drained) return
  const {events,streams,hasMore} = await ctx.call('events',{...address(stream),afterSeq:stream.afterSeq})
  const state = streams.find(s => same(s,stream))
  ensure(state && !state.missing && !state.conflict && state.lastSeq >= stream.afterSeq)
  for (const row of events) {
    const e = event.parse(row.event)
    ensure(same(e,stream) && e.seq === stream.afterSeq+1 && digest(e) === digest(row.event))
    const {httpStatus,response} = await ctx.post('work-events',{event:row.event})
    const {seq,eventId} = e
    if (httpStatus === 409 && response.ok === false) {
      if (response.status === 'seq_gap') {
        ensure(Number.isSafeInteger(response.expectedSeq) && response.expectedSeq > 0 && response.expectedSeq <= seq)
        stream.afterSeq = response.expectedSeq-1
      } else if (response.status === 'event_conflict') stream.conflict = true
      else throw Error('unavailable')
      ctx.save()
      // Ilson records these errors without acknowledging the envelope.
      await ctx.call('ack',{...address(e),seq,eventId,httpStatus,response})
      return
    }
    ensure(response.ok === true && response.seq === seq && response.eventId === eventId &&
      (httpStatus === 201 && response.status === 'accepted' ||
       httpStatus === 200 && ['duplicate','stale_attempt'].includes(response.status)))
    const ack = await ctx.call('ack',{...address(e),seq,eventId,httpStatus,response})
    ensure(ack.status === 'acked' && ack.seq === seq && ack.eventId === eventId && ack.ackedThrough >= seq)
    stream.afterSeq = seq
    ctx.save()
  }
  if (ctx.run.closed && !hasMore && stream.afterSeq === state.lastSeq) {
    stream.drained = true
    ctx.save()
  }
}

async function submit(ctx,run,input) {
  ensure(same(run,input) && !run.closed && !run.lock && ctx.source && run.deadlineAt > Date.now())
  const stamp = digest(input)
  let copy = run.copies.find(c => c.stamp === stamp)
  if (copy?.registered) return
  ensure(input.expectedSubmissionId === run.current && (!run.pending || run.pending === stamp))
  if (run.current) ensure(run.copies.find(c => c.submissionId === run.current)?.resultId === input.resultId)
  if (!copy) {
    copy = {...input,stamp,submissionId:issue('ws'),jobs:[]}
    run.copies.push(copy)
    run.pending = stamp
    ctx.save()
  }
  if (!copy.body) {
    try { createCopy(ctx.base,ctx.source,copy,ctx.save) }
    catch (e) {
      // The copy waits until the owner has put the file right, so the status says why.
      copy.problem = e.code === 'ENOENT' ? 'source_file_missing' : e.code ?? e.message
      ctx.save()
      if (e.message === 'submission_copy_limit_exceeded' && run.grantRef) {
        copy.decisionId ??= issue('scope')
        ctx.save()
        await ctx.call('decision',{...address(run),requestId:copy.decisionId,reasonCode:'verification_scope_unsupported'})
      }
      throw e
    }
    const {resultId,submissionId,expectedSubmissionId,snapshotHash} = copy
    copy.body = {...address(run),resultId,submissionId,expectedSubmissionId,snapshotHash}
    delete copy.problem
    ctx.save()
  }
  const response = await ctx.post('submissions',copy.body)
  ensure(response.status === 'registered' && response.submissionId === copy.submissionId && response.resultId === copy.resultId)
  run.current = copy.submissionId
  copy.registered = true
  delete run.pending
  ctx.save()
}

function parseList(schema,items) {
  if (!Array.isArray(items)) return []
  return items.map(v => schema.safeParse(v)).filter(v => v.success).map(v => v.data)
}

function cleanup(ctx,run) {
  if (run.lock || !run.settled || run.settled + ctx.config.retentionDays * 86400000 > Date.now() ||
      run.streams.some(s => !s.drained) || run.copies.some(c => !c.registered || c.jobs.some(j => !j.sent))) return
  for (const copy of run.copies) {
    if (copy.expired) continue
    expireCopy(ctx.base,copy)
    copy.expired = true
    ctx.save()
  }
}

export function createRelay({namespace,config,call,post,signal,log = () => {},current = () => true}) {
  const base = workFolder(namespace,config)
  mkdirSync(base,{recursive:true,mode:0o700})
  directory(base)
  const db = new DatabaseSync(join(base,'journal.sqlite'))
  db.exec('CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,data TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,stamp TEXT NOT NULL)')
  const load = db.prepare('SELECT data FROM runs WHERE id=?')
  const read = id => JSON.parse(load.get(id)?.data ?? 'null')
  const store = db.prepare('INSERT OR REPLACE INTO runs VALUES(?,?)')
  const safe = () => { signal.throwIfAborted(); ensure(current()) }
  const local = async (action,input) => {
    safe()
    const response = await call(action,input)
    ensure(response?.ok === true)
    return response
  }
  const send = (path,input) => { safe(); return post(path,input) }
  async function attempt(fn) {
    try { await fn() }
    catch { if (!signal.aborted) log('managed-work-pending') }
  }
  function context(run) {
    const save = () => store.run(run.runId,JSON.stringify(run))
    const claim = b => {
      const stamp = digest(b)
      db.prepare('INSERT OR IGNORE INTO requests VALUES(?,?)').run(b.requestId,stamp)
      ensure(db.prepare('SELECT stamp FROM requests WHERE id=?').get(b.requestId).stamp === stamp)
      let c = run.commands.find(c => c.requestId === b.requestId)
      if (!c) {
        c = {requestId:b.requestId}
        run.commands.push(c)
        save()
      }
      return c
    }
    return {run,base,read,save,claim,config,post:send,call:local}
  }
  async function tick(data) {
    safe()
    const decisions = parseList(decision,data.workDecisions)
    const bindings = parseList(binding,data.workBindings)
    const results = parseList(result,data.workResults)
    const queries = parseList(query,data.workStateRequests)
    const ids = new Set([...decisions,...bindings,...queries,...results,...config.copies].map(v => v.runId))
    for (const {id} of db.prepare('SELECT id FROM runs').all()) ids.add(id)
    for (const runId of ids) {
      safe()
      const run = read(runId) ?? {runId,commands:[],streams:[],queries:[],copies:[],current:null}
      const ctx = context(run)
      if (run.unsettled) {
        for (const stream of run.streams) await attempt(() => relay(ctx,stream))
        continue
      }
      const own = decisions.filter(d => d.runId === runId)
      // A final ACK can be lost after the server stops advertising the command.
      if (run.settlement && !own.length && !bindings.some(b => b.runId === runId)) await attempt(async () => {
        const {path,body} = run.settlement
        const reply = await send(path,body)
        ensure(path === 'work-state' ? reply.queryId === body.queryId && reply.status === 'accepted' &&
          reply.acceptanceId === run.acceptanceId : same(reply,body) && reply.requestId === body.requestId &&
          reply.status === body.status)
        run.settled = Date.now()
        delete run.settlement
        ctx.save()
      })
      for (const d of own.filter(d => d.action === 'cancelled'))
        await attempt(() => cancelled(ctx,run,d))
      const ops = bindings.filter(b => b.runId === runId)
      const closing = ops.filter(b => ['revoke','accepted'].includes(b.op))
      for (const b of (closing.length ? closing : ops))
        await attempt(() => applyBinding(ctx,run,b,own))
      const standalone = config.copies.find(c => c.runId === runId && (!run.attemptId || same(c,run)))
      if (!run.attemptId && standalone && !ops.length && !run.commands.length) {
        Object.assign(run,address(standalone),{deadlineAt:standalone.deadlineAt,sourceDigest:digest(standalone.source)})
        ctx.save()
      }
      if (!run.attemptId) continue
      const g = config.grants.find(g => g.grantRef === run.grantRef)
      if (run.grantRef && !g) {
        // Losing execution authority does not extend retention of host-owned copies.
        if (run.closed) await attempt(() => cleanup(ctx,run))
        continue
      }
      ctx.source = g?.source ?? (!run.grantRef && standalone && run.sourceDigest === digest(standalone.source) ? standalone.source : null)
      if (!g) for (const d of own.filter(d => d.action === 'accepted' && same(run,d)))
        await attempt(() => completeCopy(ctx,run,d))
      if (!closing.some(b => b.op === 'accepted')) await attempt(() => monitor(ctx,run,g))
      for (const stream of run.streams) await attempt(() => relay(ctx,stream))
      if (run.closed || closing.length || ops.some(b => b.op === 'rebind' && !same(b,run))) {
        await attempt(() => cleanup(ctx,run))
        continue
      }
      const requests = results.filter(r => same(r,run))
      const previous = run.copies.find(c => c.submissionId === run.current)
      if (g && requests.some(r => r.expectedSubmissionId === run.current) && previous?.jobs.some(j => !j.sent)) {
        // Complete a reserved operation before changing the current pointer.
        await attempt(() => advanceCheck(ctx,run,g,previous))
        continue
      }
      // The server may have committed the POST already and stopped offering
      // the result. Re-send the durable body to obtain the original receipt.
      const pending = run.copies.find(c => c.stamp === run.pending)
      if (pending?.body && !requests.some(r => digest(r) === pending.stamp))
        requests.unshift({v:1,...address(run),resultId:pending.resultId,expectedSubmissionId:pending.expectedSubmissionId})
      for (const input of requests) await attempt(() => submit(ctx,run,input))
      const copy = run.copies.find(c => c.submissionId === run.current)
      if (g && copy && !run.pending) await attempt(() => advanceCheck(ctx,run,g,copy))
      for (const input of queries.filter(q => same(q,run))) await attempt(() => answer(ctx,run,g,input))
    }
  }
  async function cancelOutstanding() {
    for (const {id} of db.prepare('SELECT id FROM runs').all()) {
      const run = read(id)
      if (run.lock && !run.lock.settlementPending)
        await attempt(() => monitor(context(run),run,config.grants.find(g => g.grantRef === run.grantRef)))
    }
  }
  // Only a grant selected locally as pi_bridge may replace the ordinary
  // provider. The server supplies identifiers, never paths or a command.
  async function runTask(ctx) {
    const blocked = {state:'BLOCKED',body:'Managed task does not match an available local grant or model.'}
    const uncertain = {uncertain:true}
    let launched = false
    try {
      const {work,profile,signal:turn} = ctx
      const run = read(work.runId)
      // Unbound work can use the ordinary provider. A bound run with a
      // missing grant must never silently fall back.
      if (!work.grantRef && !run?.grantRef) return null
      safe()
      const g = config.grants.find(x => x.grantRef === work.grantRef)
      ensure(g && run && same(run,work) && !run.closed && !run.lock && !run.unsettled &&
        run.grantRef === g.grantRef && run.grantGenerationDigest === g.grantGenerationDigest &&
        run.commands.some(c => c.response?.status === 'binding_ready' && same(c.response,work)))
      if (g.mode === 'mcp') return null
      const b = g.bridge, source = g.source
      ensure(g.mode === 'pi_bridge' && b && source && b.providerId === profile.id &&
        b.modelId === profile.model && b.effort === profile.effort && source.root === profile.cwd &&
        directory(source.root) === source.identity && !ctx.forkFrom && !ctx.executionMode &&
        work.attemptNo === run.streams.length && ctx.resume === (work.attemptNo > 1) &&
        (!ctx.resume || ctx.sessionId === work.runId))
      const exchange = b.exchanges[work.attemptNo-1]
      ensure(exchange && directory(exchange.root) === exchange.identity)
      const state = await readState(context(run),run,g)
      ensure(idle(state) && state.status === 'bound')
      const deadline = Math.min(state.workState.deadlineAt, Date.now()+ctx.timeoutMs, ctx.work.expiresAt)
      ensure(Number.isSafeInteger(deadline) && deadline > Date.now())
      const privateDir = join(base,'pi-'+run.runId)
      mkdirSync(privateDir,{recursive:true,mode:0o700})
      directory(privateDir)
      const live = () => {
        safe()
        turn.throwIfAborted()
        const latest = read(work.runId)
        ensure(latest && same(latest,work) && !latest.closed && !latest.lock && Date.now()<deadline)
      }
      live()
      const {connection,agent,root,generation} = exchange
      const cancel = new AbortController()
      const timer = setInterval(() => { try { live() } catch { cancel.abort() } },500)
      try {
        ensure(typeof call.pi === 'function')
        ctx.onSession(work.runId)
        launched = true
        const reply = await call.pi({...address(run),connection:g.connection,agent:g.workerAgent,
          generation:g.generation,grantDigest:g.grantGenerationDigest,privateDir,cwd:source.root,
          box:{connection,agent,root,generation},modelId:b.modelId,effort:b.effort,deadline,
          followUps:run.limits.followUps,prompt:ctx.prompt,proposals:work.mode === 'develop'},
          {signal:AbortSignal.any([turn,signal,cancel.signal]),report:note => {
            live()
            ctx.onProgress(note,{kind:'report'})
          }})
        live()
        ensure(same(reply,work) && reply.acceptedModel === b.modelId && reply.acceptedProfile === b.effort &&
          reply.ok && ['DONE','BLOCKED','QUESTION'].includes(reply.result?.state) && reply.result.body?.trim())
        return {...reply.result,sessionId:work.runId}
      } finally { clearInterval(timer) }
    } catch {
      log(launched ? 'managed-pi-uncertain' : 'managed-task-unavailable')
      return launched ? uncertain : blocked
    }
  }
  return {tick,runTask,cancelOutstanding,close:() => db.close()}
}

export function openRelay(options) {
  const {file,signal,host,log} = options
  const stamp = () => sha256(readRegular(file,4*1024*1024))
  const pinned = stamp()
  const settings = openRegistration(file,host,signal)
  if (!settings) return
  const current = () => pinned === stamp()
  const relay = createRelay({...options,...settings,current,
    post:transport({...options,...host})})
  let running
  return {
    registration() {
      try {
        ensure(current())
        settings.call?.verify()
        return registration(settings.config)
      } catch {
        log('managed-work-unavailable')
        // If the installation changed, fail closed even on outstanding proofs.
        // No unverified local command may run to release the lock.
        if (!running && !signal.aborted)
          running = relay.cancelOutstanding().catch(() => log('managed-work-pending')).finally(() => {running = null})
      }
    },
    sync(data) {
      if (!running) running = relay.tick(data).catch(() => log('managed-work-pending')).finally(() => {running = null})
    },
    runTask:relay.runTask,
    async close() { await running; relay.close() },
  }
}
