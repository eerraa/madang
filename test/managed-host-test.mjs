import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {startHost} from '../host/runtime.mjs'
import {createRegistration, enroll, registration} from '../host/work-register.mjs'
import {createRelay,transport} from '../host/work-relay.mjs'
import {digest, event, publicSpec, sha256} from '../host/work-contract.mjs'
import {logicalPath, snapshotHash} from '../host/work-copy.mjs'
import {inspectInstallation, localRunner, LocalFailure} from '../host/ilson-managed.mjs'

const target = {runId:'wr_'+'1'.repeat(24),attemptId:'wa_'+'2'.repeat(24)}
const deadlineAt = Date.now()+3600000
const result = {v:1,...target,resultId:'m100',expectedSubmissionId:null}
const connection = randomUUID(), verifierConnection = randomUUID()
const plan = {cwd:'.',program:'node',args:['--check','a.txt'],track:['a.txt'],produces:[],timeoutSeconds:30}
const host = {origin:'https://example.org',token:'A'.repeat(43),hostId:'pc1',name:'My PC',
  roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,userProviders:false}
const settings = {enabled:true,origin:host.origin,hostId:host.hostId}
const source = root => ({root,files:['a.txt','cafe\u0301.txt']})
const input = (submissionId,specHash = null) => ({queryId:randomUUID(),purpose:'accept',...target,
  resultId:result.resultId,submissionId,specHash,expiresAt:deadlineAt})
const decision = (q,action,acceptanceProof = null) => ({decisionRef:randomUUID(),...target,
  actorKind:'owner',queryId:q.queryId,action,acceptanceProof})

function folder(t,close = () => {}) {
  const dir = mkdtempSync(join(tmpdir(),'madang-managed-'))
  t.after(() => { close(); rmSync(dir,{recursive:true,force:true,maxRetries:3}) })
  const root = join(dir,'workspace'),namespace = join(dir,'journal')
  mkdirSync(root)
  writeFileSync(join(root,'a.txt'),'A\r\n')
  writeFileSync(join(root,'cafe\u0301.txt'),'abc')
  return {dir,root,namespace}
}

function fixture(t,ids = ['lint']) {
  const {dir,root,namespace} = folder(t,() => f.relay.close())
  const entries = {workers:[{connection,agent:'worker',generation:'grant:2',supported:true,live:true}],
    verifiers:[{connection:verifierConnection,agent:'review',generation:'grant:5',supported:true,live:true}]}
  const config = createRegistration({...settings,grants:[{connection,workerAgent:'worker',mode:'mcp',
    label:'My worker',verifyMode:ids.length?'required':'none',source:source(root),
    ...(ids.length && {verifierConnection,verifierAgent:'review'}),requiredCheckIds:ids,
    checks:ids.map(checkId => ({checkId,check:plan}))}]},entries,undefined,[namespace])
  const g = config.grants[0]
  const limits = {followUps:1,reviews:1,checks:ids.length}
  const bind = {v:1,...target,requestId:randomUUID(),op:'bind',parentRunId:null,relationKind:'root',
    expectedAttemptId:null,grantRef:g.grantRef,verifyMode:g.verifyMode,specRef:g.spec?.specRef ?? null,
    specHash:g.specHash ?? null,limits,deadlineAt,resume:null,acceptanceId:null}
  const state = {ok:true,...target,status:'bound',mode:g.mode,verifyMode:g.verifyMode,holdReasons:[],
    workState:{...target,grantGenerationDigest:g.grantGenerationDigest,grantLive:true,activeTaskCount:0,
      pendingApprovalCount:0,pendingCheckCount:0,exchangePending:false,remaining:limits,deadlineAt,lastSeq:0},
    local:{generation:g.generation,generationMatches:true,routerLive:true,verifierLive:true,
      verifierDetached:false,checks:[],acceptance:[]}}
  const out = [], calls = [], logs = [], prepared = new Map(), events = []
  const f = {dir,root,namespace,state,config,g,bind,out,calls,logs,events,prepared,
    posts:path => out.filter(([p]) => p === path).map(([,b]) => b),
    commands:action => calls.filter(([a]) => a === action).map(([,b]) => b),
    tick:data => f.relay.tick(data ?? {}),
    restart() {
      f.relay?.close()
      f.relay = createRelay({namespace,config,signal:new AbortController().signal,
        call:async (action,b) => {
          calls.push([action,structuredClone(b)])
          const response = await f.call(action,b)
          return {ok:true,...structuredClone(response)}
        },
        post:async (path,body) => {
          out.push([path,structuredClone(body)])
          return f.post(path,body)
        },log:e => logs.push(e)})
    },
    post(path,b) {
      if (path === 'work-bindings') return b
      if (path === 'work-state') return {queryId:b.queryId,status:b.status ?? 'answered'}
      if (path === 'submissions' || path === 'verifications') return {status:'registered',...b}
      if (path === 'work-events') return {httpStatus:201,response:{ok:true,status:'accepted',eventId:b.event.eventId,seq:b.event.seq}}
      throw Error()
    },
    call(action,b) {
      if (action === 'bind') return {...target,status:'bound',grantGenerationDigest:g.grantGenerationDigest,effectiveDeadline:deadlineAt}
      if (action === 'events') return {events:events.filter(e => e.seq>b.afterSeq).map(event => ({event})),
        streams:[{...b,lastSeq:events.length}],hasMore:false}
      if (action === 'ack') return {...b,status:'acked',ackedThrough:b.seq}
      if (action === 'state') return state
      if (action === 'inspect') return {activated:true,workerLive:true,generation:g.generation,verifierGeneration:g.verifierGeneration}
      if (action === 'prepare') {
        if (prepared.has(b.requestId)) return {...prepared.get(b.requestId),status:'duplicate_receipt',replayed:true,executionAllowed:false}
        const executionCheckId = randomUUID()
        const prep = {...b,executionCheckId,checkNo:1,checkOp:'verify-'+executionCheckId,buildOp:null,
          verifierConnection,verifierAgent:g.verifierAgent,verifierGeneration:g.verifierGeneration,status:'prepared',executionAllowed:true}
        prepared.set(b.requestId,prep)
        return prep
      }
      if (action === 'exec') return {job:randomUUID(),status:'exited',code:0}
      if (action === 'finalize') {
        const {submissionId,snapshotHash,specHash,checkId,executionCheckId} = b
        const coverage = {requiredCovered:true,outOfScopeCount:1}
        const verification = {...target,submissionId,snapshotHash,specHash,checkId,checkNo:1,
          receiptId:digest(executionCheckId),verifierRef:g.verifierRef,revision:digest(checkId),verdict:'passed',reasonCode:null,coverage}
        if (!state.local.checks.some(c => c.executionCheckId === executionCheckId))
          state.local.checks.push({...verification,executionCheckId})
        return {...b,...verification,coverage:{...coverage,secret:'private receipt'},verification}
      }
      if (action === 'lock') {
        const {queryId,runId,attemptId,...proof} = b
        state.local.acceptance.push({queryId,...target,status:'pending'})
        const checks = state.local.checks.filter(c => c.submissionId === b.submissionId)
          .map(({checkId,checkNo,receiptId}) => ({checkId,checkNo,receiptId}))
        return {...target,queryId,status:'locked',acceptanceProof:{...proof,matched:true,checks}}
      }
      if (action === 'cancel' || action === 'unbind') return {...b,status:b.status ?? 'cancelled'}
      throw Error('unexpected action')
    }}
  f.restart()
  return f
}

test('removing a grant expires only settled, fully delivered copies after retention', async t => {
  const ready = fixture(t,[]), pending = fixture(t,[])
  const cases = [ready,pending]
  const paths = []
  for (const f of cases) {
    await f.tick({workBindings:[f.bind],workResults:[result]})
    const [{submissionId}] = f.posts('submissions')
    paths.push(join(f.namespace,'work',submissionId))
    assert.ok(existsSync(paths.at(-1)))
    if (f !== pending) {
      const q = input(submissionId)
      await f.tick({workStateRequests:[q]})
      const d = decision(q,'accepted',f.posts('work-state')[0].acceptanceProof)
      await f.tick({workDecisions:[d],workBindings:[{...f.bind,op:'accepted',requestId:randomUUID(),acceptanceId:d.decisionRef}]})
      assert.equal(f.posts('work-bindings').at(-1).status,'completed')
      await f.tick()
    }
    f.config.grants = []
    f.restart()
  }
  const start = Date.now()
  let now = start + 6*86400000
  t.mock.method(Date,'now',() => now)
  for (const f of cases) await f.tick()
  assert.deepEqual(paths.map(p => existsSync(p)),[true,true])
  now = start + 8*86400000
  const counts = cases.map(f => [f.calls.length,f.out.length])
  for (const f of cases) await f.tick()
  assert.deepEqual(paths.map(p => existsSync(p)),[false,true])
  assert.deepEqual(cases.map(f => [f.calls.length,f.out.length]),counts,'cleanup must not execute on a revoked grant')
})

test('phase 3 hash vectors, byte-preserving snapshot and rejected path aliases', async t => {
  const f = fixture(t)
  const spec = publicSpec('s1','v1',[{checkId:'lint',check:plan,build:null}],['lint'])
  assert.equal(spec.localSpecDigest,'d5d935e412e742d8a01c119390d09875e2671d5d00ffa1af4dc47c94d35772e6')
  assert.equal(digest(spec),'be3df54dedceab73a34ddeff539fff37411a0dda0a3b17de604f2c236ec13c3e')
  for (const name of ['','a/','a//b','a/../b','./c','C:/d','a:ads','/x','COM1.txt','foo.']) assert.throws(() => logicalPath(name))
  assert.throws(() => snapshotHash(['café','cafe\u0301'].map(path => ({path,sha256:digest('x'),size:1,kind:'file'}))))
  await f.tick({workBindings:[f.bind]})
  assert.equal(f.posts('submissions').length,0)
  await f.tick({workResults:[result]})
  const [body] = f.posts('submissions')
  assert.equal(body.snapshotHash,'eb9440d07e026f58eb2e55737d5fdc6e3f3e3150ab3e1c4366ad4ccd50b112eb')
  const copy = join(f.namespace,'work',body.submissionId)
  assert.equal(readFileSync(join(copy,'0.bin'),'hex'),'410d0a')
  assert.equal(JSON.parse(readFileSync(join(copy,'manifest.json'))).files[1].path,'café.txt')
  assert.equal(f.posts('verifications').length,1)
  const wire = JSON.stringify([registration(f.config),f.out,f.logs])
  for (const secret of ['a.txt','private receipt','grant:','--check',connection,verifierConnection,'workspace']) assert(!wire.includes(secret))
})

test('replacement preserves the required spec only for the same source, verifier generation and checks', t => {
  const {root,namespace}=folder(t)
  const next=randomUUID()
  const entries={workers:[connection,next].map(connection=>({connection,agent:'worker',generation:'grant:1',supported:true,live:true})),
    verifiers:[{connection:verifierConnection,agent:'review',generation:'grant:5',supported:true,live:true}]}
  const grant={connection,workerAgent:'worker',mode:'mcp',label:'worker',verifyMode:'required',source:source(root),
    verifierConnection,verifierAgent:'review',requiredCheckIds:['lint'],checks:[{checkId:'lint',check:plan}]}
  const register=(grants,prev)=>createRegistration({...settings,grants},entries,prev,[namespace])
  const original=register([grant])
  const replacement={...grant,connection:next}
  const before=original.grants[0]
  const after=register([replacement],original).grants[0]
  assert.notEqual(after.grantRef,before.grantRef)
  assert.equal(after.specHash,before.specHash)
  assert.equal(registration(register([grant,replacement])).specs.length,1)
  assert.notEqual(register([{...replacement,source:{root,files:['a.txt']}}],original).grants[0].specHash,before.specHash)
  assert.notEqual(register([{...replacement,checks:[{checkId:'lint',check:{...plan,timeoutSeconds:15}}]}],original).grants[0].specHash,before.specHash)
  entries.verifiers[0].generation='grant:6'
  assert.notEqual(register([replacement],original).grants[0].specHash,before.specHash)
})

test('unregistered, stale, unsafe and conflicting requests cannot authorize a command or a copy', async t => {
  const f = fixture(t)
  await f.tick({workBindings:[{...f.bind,grantRef:'unknown'}],workResults:[result]})
  assert.equal(f.posts('work-bindings')[0].status,'binding_failed')
  await f.tick({workBindings:[f.bind,{...f.bind,requestId:randomUUID(),relationKind:'fork'}]})
  assert.equal(f.calls.length,0)
  await f.tick({workBindings:[{...f.bind,requestId:randomUUID()}]})
  assert.equal(f.commands('bind').length,1)
  linkSync(join(f.root,'a.txt'),join(f.root,'other'))
  await f.tick({workResults:[{...result,resultId:null}, {...result,expectedSubmissionId:'foreign'},result]})
  assert.equal(f.posts('submissions').length,0)
  assert.equal(f.commands('prepare').length,0)
})

test('lost registration and verifier replies recover a single copy, reservation, job and receipt after restart', async t => {
  const f = fixture(t)
  const {post,call} = f
  let job
  f.post = (path,b) => {
    if (['submissions','work-bindings','verifications'].includes(path) && f.posts(path).length === 1) throw Error('lost')
    return post(path,b)
  }
  f.call = (action,b) => {
    if (action === 'exec') { job = randomUUID(); throw Error('lost') }
    if (action === 'job') {
      if (!job) throw new LocalFailure('verifier_journal_op_missing')
      return {job,status:f.commands('job').length === 2 ? 'running':'exited',code:0}
    }
    const res = call(action,b)
    if (['prepare','finalize'].includes(action) && f.commands(action).length === 1) throw Error('lost')
    return res
  }
  await f.tick({workBindings:[f.bind]})
  f.restart()
  await f.tick({workBindings:[f.bind],workResults:[result]})
  assert.equal(f.commands('bind').length,1)
  for (let i=0;i<8;i++) { f.restart(); await f.tick({workResults:i===1?[result]:[]}) }
  for (const path of ['work-bindings','submissions','verifications']) {
    assert.equal(f.posts(path).length,2)
    assert.deepEqual(...f.posts(path))
  }
  assert.equal(f.prepared.size,1)
  assert.equal(f.commands('exec').length,1)
  assert.equal(f.commands('job').length,3)
  for (const action of ['prepare','finalize']) assert.deepEqual(...f.commands(action))
  assert.equal(f.commands('finalize')[0].checkJob,job)
  assert.equal(readdirSync(join(f.namespace,'work')).filter(n => n.startsWith('ws_')).length,1)
})

test('two required checks, latest number, verifier disconnect and server-first acceptance', async t => {
  const f = fixture(t,['a','b'])
  await f.tick({workBindings:[f.bind],workResults:[result]})
  const first = f.posts('submissions')[0]
  const query = () => input(first.submissionId,f.g.specHash)
  const original = f.call
  f.call = (action,b) => {
    if (action === 'prepare' && b.checkId === 'b') throw Error('busy')
    return original(action,b)
  }
  await f.tick({workStateRequests:[query()]})
  assert.equal(f.posts('work-state').at(-1).acceptanceProof.matched,false)
  f.call = original
  await f.tick()
  const a = f.state.local.checks[0]
  Object.assign(a,{checkNo:2,verdict:'failed'})
  await f.tick({workStateRequests:[query()]})
  assert.equal(f.posts('work-state').at(-1).acceptanceProof.matched,false)
  Object.assign(a,{checkNo:1,verdict:'passed'})
  const q = query()
  await f.tick({workStateRequests:[q]})
  const proof = f.posts('work-state').at(-1).acceptanceProof
  assert.equal(proof.matched,true)
  assert.equal(proof.checks.length,2)
  f.restart()
  await f.tick({workResults:[{...result,expectedSubmissionId:first.submissionId}]})
  assert.equal(f.posts('submissions').length,1)
  f.state.local.verifierDetached = true
  const d = decision(q,'accepted',proof)
  const post = f.post
  f.post = (path,b) => b.status === 'cancelled' ? {status:'accepted',queryId:q.queryId,acceptanceId:d.decisionRef}:post(path,b)
  await f.tick()
  assert.equal(f.posts('work-state').at(-1).status,'cancelled')
  f.call = (action,b) => {
    if (action === 'unbind') throw new LocalFailure('verifier_detached')
    return original(action,b)
  }
  const accepted = {...f.bind,op:'accepted',requestId:randomUUID(),acceptanceId:d.decisionRef}
  await f.tick({workBindings:[accepted],workDecisions:[d]})
  assert.equal(f.commands('cancel').length,0)
  assert.equal(f.posts('work-bindings').length,1)
  assert.deepEqual(f.commands('unbind')[0].acceptanceProof,proof)
})

test('a local change cancels before replacement, stale proof cannot settle, identical bytes use a new ID', async t => {
  const f = fixture(t,[])
  await f.tick({workBindings:[f.bind],workResults:[result]})
  const first = f.posts('submissions')[0], q = input(first.submissionId)
  await f.tick({workStateRequests:[q]})
  const proof = f.posts('work-state')[0].acceptanceProof
  assert(proof.matched)
  writeFileSync(join(f.root,'a.txt'),'changed')
  f.restart()
  await f.tick()
  assert.equal(f.commands('cancel').length,1)
  writeFileSync(join(f.root,'a.txt'),'A\r\n')
  await f.tick({workResults:[{...result,expectedSubmissionId:first.submissionId}]})
  const second = f.posts('submissions')[1]
  assert.equal(second.snapshotHash,first.snapshotHash)
  assert.notEqual(second.submissionId,first.submissionId)
  const d = decision(q,'accepted',proof)
  const settle = d => f.tick({workDecisions:[d],workBindings:[{...f.bind,requestId:randomUUID(),op:'accepted',acceptanceId:d.decisionRef}]})
  await settle(d)
  assert.equal(f.commands('unbind').length,0)
  const q2 = input(second.submissionId)
  await f.tick({workStateRequests:[q2]})
  await settle(decision(q2,'accepted',f.posts('work-state').at(-1).acceptanceProof))
  assert.equal(f.posts('work-bindings').at(-1).status,'completed')
})

test('only the eight exact public event shapes pass. Mismatched ACK, gap, duplicate and conflict stay per stream', async t => {
  const f = fixture(t,[])
  const approvalRef = '0000000000000001'
  const payloads = {
    approval_requested:{approvalRef,toolClass:'command',reason:'command',expiresAt:deadlineAt},
    approval_resolved:{approvalRef,outcome:'denied'},
    blocked:{reasonCode:'policy_refused',retryable:false},
    budget_exhausted:{dimension:'checks',remaining:0,effectiveDeadline:deadlineAt},
    decision_needed:{reasonCode:'policy_conflict'},
    follow_up_recommended:{reasonCode:'verification_failed',remainingFollowUps:1},
    execution_interrupted:{reasonCode:'worker_lost',uncertain:true},
    review_candidate:{submissionId:'ws_1',receiptId:'receipt',specHash:digest(1),snapshotHash:digest(2)},
  }
  for (const [kind,payload] of Object.entries(payloads)) {
    const e = {...target,v:1,kind,seq:f.events.length+1,eventId:'evt_'+randomUUID(),payload}
    assert(event.safeParse(e).success)
    assert(!event.safeParse({...e,payload:{...payload,path:'private'}}).success)
    assert(!event.safeParse({...e,kind:'command'}).success)
    f.events.push(e)
  }
  const post = f.post
  let round = 0
  f.post = (path,b) => {
    if (path !== 'work-events') return post(path,b)
    if (round++ === 0) return {httpStatus:200,response:{ok:true,status:'duplicate',eventId:'evt_bad',seq:1}}
    if (round === 4) return {httpStatus:409,response:{ok:false,status:'seq_gap',expectedSeq:2}}
    if (round === 5) return {httpStatus:200,response:{ok:true,status:'duplicate',eventId:b.event.eventId,seq:2}}
    if (b.event.seq === 8) return {httpStatus:409,response:{ok:false,status:'event_conflict'}}
    return post(path,b)
  }
  await f.tick({workBindings:[f.bind]})
  assert.equal(f.commands('ack').length,0)
  await f.tick()
  f.restart()
  await f.tick()
  await f.tick()
  assert.deepEqual(f.posts('work-events').map(b => b.event.seq),[1,1,2,3,2,3,4,5,6,7,8])
  assert.deepEqual(f.commands('ack').filter(b => b.response.ok).map(b => b.seq),[1,2,2,3,4,5,6,7])
  assert.equal(f.commands('resume').length,0)
  for (const b of f.posts('work-events')) assert.deepEqual(b.event,f.events[b.event.seq-1])
})

test('resume requires matching decision, fresh idle state, explicit local prior, and conditional revoke', async t => {
  const f = fixture(t,[])
  const q = {...input(null),purpose:'resume',resultId:null}
  await f.tick({workBindings:[f.bind],workStateRequests:[q]})
  assert.equal(f.posts('work-state')[0].acceptanceProof,null)
  const d = decision(q,'resume')
  const attemptId = 'wa_'+'3'.repeat(24)
  const b = {...f.bind,op:'rebind',requestId:randomUUID(),expectedAttemptId:target.attemptId,attemptId,
    resume:{decisionRef:d.decisionRef,explicitAck:false,reason:'decision_resolved'}}
  const send = () => f.tick({workBindings:[b],workDecisions:[d]})
  await send()
  assert.equal(f.commands('resume').length,0)
  f.config.approvals.push({runId:b.runId,attemptId,previousAttemptId:target.attemptId,
    decisionRef:d.decisionRef,externalEffectsResolved:true,authorityIsolated:true,terminationConfirmed:true})
  f.restart()
  f.state.workState.pendingApprovalCount = 1
  await send()
  assert.equal(f.commands('resume').length,0)
  f.state.workState.pendingApprovalCount = 0
  const call = f.call
  f.call = (action,b) => {
    if (action !== 'resume') return call(action,b)
    f.state.attemptId = f.state.workState.attemptId = attemptId
    if (f.commands(action).length === 1) throw Error('lost')
    return {...target,attemptId,status:'resumed',effectiveDeadline:deadlineAt,grantGenerationDigest:f.g.grantGenerationDigest}
  }
  await send()
  f.restart()
  await send()
  assert.equal(f.commands('resume').length,2)
  assert.deepEqual(...f.commands('resume'))
  assert.equal(f.posts('work-bindings').at(-1).attemptId,attemptId)
  await f.tick({workBindings:[{...f.bind,op:'revoke',requestId:randomUUID()}]})
  assert.equal(f.commands('unbind').length,0)
  await f.tick({workBindings:[{...f.bind,attemptId,op:'revoke',requestId:randomUUID()}]})
  assert.equal(f.commands('unbind').length,1)
  assert.equal(f.posts('work-bindings').at(-1).status,'revoked')
})

test('owner-enrolled copy-only flow sends no private settings and uses no grant', async t => {
  const {root,dir} = folder(t)
  const local = join(dir,'host'), state = join(local,'rooms')
  mkdirSync(local)
  writeFileSync(join(local,'host.json'),JSON.stringify(host))
  const wire = []
  let data = {workResults:[result]}
  const options = {providers:{},fetch:async (url,init) => {
    assert.equal(init.headers.authorization,'Bearer '+host.token)
    assert.equal(init.redirect,'error')
    const b = JSON.parse(init.body)
    wire.push(b)
    if (url.pathname.endsWith('/sync')) return Response.json({ok:true,rooms:[],pending:[],cancelled:[],...data})
    if (url.pathname.endsWith('/submissions')) return Response.json({ok:true,status:'registered',...b})
    return Response.json({ok:true,status:b.status === 'completed' ? 'accepted':'answered',queryId:b.queryId,
      acceptanceId:data.workDecisions?.[0].decisionRef})
  }}
  const start = () => startHost(host,state,undefined,options)
  let runtime = await start()
  await runtime.stop()
  assert.equal(wire.length,1)
  assert(!('workRegistration' in wire[0]))
  await enroll(local,{...settings,grants:[],copies:[{...target,deadlineAt,source:source(root)}]})
  const file = join(root,'a.txt')
  const pending = () => JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,'../host/work-register.mjs'),local,'status']))
  for (const [spoil,problem] of [[() => rmSync(file),'source_file_missing'],
    [() => truncateSync(file,16*1024*1024+1),'submission_copy_limit_exceeded'],[() => {},undefined]]) {
    spoil()
    runtime = await start()
    await runtime.stop()
    assert.equal(pending()[0].copyProblem,problem)
    assert.equal('submissionId' in wire.at(-1),!problem)
    writeFileSync(file,'A\r\n')
  }
  assert.deepEqual(wire[1].workRegistration,{v:1,grants:[],specs:[]})
  const q = input(wire.at(-1).submissionId)
  data = {workStateRequests:[q]}
  runtime = await start()
  await runtime.stop()
  const answer = wire.at(-1)
  assert.equal(answer.grantLive,null)
  assert.equal(answer.grantGenerationDigest,null)
  assert.equal(answer.remaining,null)
  assert(answer.acceptanceProof.matched)
  data = {workDecisions:[decision(q,'accepted',answer.acceptanceProof)]}
  runtime = await start()
  await runtime.stop()
  assert.equal(wire.at(-1).status,'completed')
  assert(!JSON.stringify(wire).includes('workspace'))
  assert(!JSON.stringify(wire).includes('a.txt'))
  await enroll(local,{enabled:false})
  runtime = await start()
  await runtime.stop()
  assert(!('workRegistration' in wire.at(-1)))
})

test('pinned child uses JSON stdin, a minimal environment, structured stderr, and rejects changed source and dynamic dependency', async t => {
  const {dir} = folder(t)
  for (const sub of ['bin','src','node_modules/demo']) mkdirSync(join(dir,sub),{recursive:true})
  writeFileSync(join(dir,'bin','launcher.exe'),'fixture')
  writeFileSync(join(dir,'package.json'),'{"name":"ilson","type":"module"}')
  const dep = join(dir,'node_modules/demo/index.js')
  writeFileSync(dep,'export default 42')
  const cli = join(dir,'src','cli.ts')
  writeFileSync(cli,[
    'let s = ""; for await (const chunk of process.stdin) s += chunk',
    'if (JSON.parse(s).queryId) {console.error(JSON.stringify({ok:false,code:"verifier_detached",settlement:"incomplete",queryId:JSON.parse(s).queryId}));process.exit(1)}',
    'if (process.argv[2] === "managed-unbind") {console.error(JSON.stringify({ok:false,code:"busy"}));process.exit(1)}',
    'const {default:value} = await import("../node_modules/demo/index.js")',
    'console.log(JSON.stringify({ok:true,value,argv:process.argv.slice(2),input:JSON.parse(s),',
    '  flag:process.env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH,secret:process.env.MADANG_TEST_SECRET}))',
  ].join('\n'))
  const child = join(dir,'src','host-child.ts')
  writeFileSync(child,[
    'let s = ""; for await (const chunk of process.stdin) s += chunk',
    'if (process.argv[2] === "redrain") throw Error("not ended")',
    'console.log(JSON.stringify({ok:true,argv:process.argv.slice(2),input:JSON.parse(s)}))',
  ].join('\n'))
  const pins = JSON.stringify(inspectInstallation(dir))
  const file = join(dir,'pins.json')
  writeFileSync(file,pins)
  const call = localRunner(file,sha256(pins))
  const input = {private:'secret-value'}
  process.env.MADANG_TEST_SECRET = 'private'
  try {
    assert.deepEqual(await call('bind',input),{ok:true,value:42,argv:['managed-bind','--json'],input,flag:'false'})
  } finally { delete process.env.MADANG_TEST_SECRET }
  // The verifier and redrain run in Ilson's own entry file, with the input on stdin only.
  for (const [action,tool] of [['exec','pc_exec'],['job','pc_job']])
    assert.deepEqual(await call(action,input),{ok:true,argv:['verifier'],input:{...input,tool}})
  await assert.rejects(call('redrain',input),{code:'unavailable'})
  await assert.rejects(call('unbind',input),{code:'busy'})
  const queryId = randomUUID()
  await assert.rejects(call('unbind',{queryId}),{code:'verifier_detached',settlement:'incomplete',queryId})
  writeFileSync(dep,'export default 43')
  await assert.rejects(call('bind',input),{code:'unavailable'})
  writeFileSync(cli,'console.log("{}")')
  await assert.rejects(call('bind',input),/installation_changed/)
  assert(existsSync(file))
})

test('an Ilson without the shared entry file is refused by name before anything starts', async t => {
  const {dir} = folder(t)
  for (const sub of ['bin','src','node_modules']) mkdirSync(join(dir,sub),{recursive:true})
  writeFileSync(join(dir,'bin','launcher.exe'),'fixture')
  writeFileSync(join(dir,'package.json'),'{"name":"ilson","type":"module"}')
  writeFileSync(join(dir,'src','cli.ts'),'import {writeFileSync} from "node:fs"; writeFileSync("ran","")')
  const said = []
  const log = t.mock.method(console,'error',line => said.push(line))
  assert.throws(() => inspectInstallation(dir),{message:'ilson_update_required'})
  // The same for one that an earlier Madang had already enrolled: commands and sessions alike.
  const child = join(dir,'src','host-child.ts')
  writeFileSync(child,'')
  const {files,...rest} = inspectInstallation(dir)
  rmSync(child)
  delete files['src/host-child.ts']
  const pins = JSON.stringify({...rest,core:digest(files),files})
  const file = join(dir,'pins.json')
  writeFileSync(file,pins)
  const call = localRunner(file,sha256(pins))
  for (const action of ['state','bind','exec','redrain'])
    await assert.rejects(call(action,{runId:'r'}),{message:'ilson_update_required'})
  assert.throws(() => call.pi({deadline:Date.now()+1000},{signal:new AbortController().signal,report() {}}),{message:'ilson_update_required'})
  assert(!existsSync(join(dir,'ran')))
  log.mock.restore()
  assert.equal(said.length,1)
  assert.match(said[0],/too old for this Madang.*src\/host-child\.ts.*Install the current Ilson/)
})

test('revoke recovers a locally committed bind with a lost reply; a replacement rechecks the ended grant', async t => {
  const f = fixture(t,[])
  const {call,post} = f
  f.call = (action,b) => {
    if (action === 'bind' && b.runId === target.runId) throw Error('lost')
    if (action === 'bind') return {...call(action,b),runId:b.runId,attemptId:b.attemptId,grantGenerationDigest:f.config.grants[1].grantGenerationDigest}
    if (action === 'state' && b.runId !== target.runId) return {...f.state,runId,attemptId,status:'bound',
      workState:{...f.state.workState,runId,attemptId,grantGenerationDigest:f.config.grants[1].grantGenerationDigest}}
    if (action === 'redrain') return {ended:true,drained:true}
    return call(action,b)
  }
  f.post = (path,b) => {
    if (path === 'work-bindings' && f.posts(path).length === 1) throw Error('lost')
    return post(path,b)
  }
  await f.tick({workBindings:[f.bind]})
  f.restart()
  await f.tick({workBindings:[{...f.bind,op:'revoke',requestId:randomUUID()}]})
  assert.equal(f.commands('unbind')[0].status,'revoked')
  f.restart()
  await f.tick()
  assert.deepEqual(...f.posts('work-bindings'))
  const grantRef = 'newGrant'
  f.config.grants.push({...f.g,grantRef,connection:randomUUID(),workerAgent:'worker',grantGenerationDigest:digest({grantRef,grantGeneration:'grant:2'})})
  const requestId = randomUUID(), runId = 'wr_'+'4'.repeat(24), attemptId = 'wa_'+'5'.repeat(24)
  const next = {...f.bind,runId,attemptId,requestId,grantRef,parentRunId:target.runId,relationKind:'replacement'}
  f.state.status = 'revoked'
  Object.assign(f.state.local,{budgetClosed:true,grantStop:{connection,agent:'worker',ended:true,drained:false}})
  await f.tick({workBindings:[next]})
  assert.equal(f.commands('bind').length,1)
  f.config.approvals.push({runId,attemptId,decisionRef:requestId,previousAttemptId:target.attemptId,
    terminationConfirmed:true,authorityIsolated:true,externalEffectsResolved:true})
  await f.tick({workBindings:[next]})
  assert.deepEqual(f.commands('redrain'),[{connection,agent:'worker'}])
  assert.equal(f.commands('bind').at(-1).prior.decisionRef,requestId)
  assert.equal(f.posts('work-bindings').at(-1).status,'binding_ready')
})

test('disconnected verifier cancels first, lost cancellation holds the lock until confirmed; no stale acceptance', async t => {
  const f = fixture(t)
  await f.tick({workBindings:[f.bind],workResults:[result]})
  const q = input(f.posts('submissions')[0].submissionId,f.g.specHash)
  await f.tick({workStateRequests:[q]})
  const proof = f.posts('work-state')[0].acceptanceProof
  assert(proof.matched)
  f.state.local.verifierDetached = true
  const post = f.post
  f.post = (path,b) => {
    if (b.status === 'cancelled' && f.posts('work-state').length === 2) throw Error('lost')
    return post(path,b)
  }
  await f.tick()
  assert.equal(f.commands('cancel').length,0)
  f.restart()
  await f.tick()
  assert.deepEqual(f.posts('work-state')[2],f.posts('work-state')[1])
  assert.equal(f.commands('cancel').length,1)
  await f.tick({workDecisions:[decision(q,'cancelled')],workStateRequests:[q]})
  assert.equal(f.commands('cancel').length,1)
  const q2 = {...q,queryId:randomUUID()}
  await f.tick({workStateRequests:[q2]})
  assert.equal(f.posts('work-state').at(-1).acceptanceProof.matched,false)
  assert.equal(f.commands('lock').length,1)
})

test('per-host 429 Retry-After pauses all device submissions and caps payloads', async t => {
  const sent = []
  const post = transport({...host,signal:new AbortController().signal,fetch:async (url,init) => {
    sent.push(url.pathname)
    return Response.json({ok:false,status:'rate_limited'},{status:429,headers:{'Retry-After':'60'}})
  }})
  await assert.rejects(post('submissions',{oversize:'x'.repeat(65536)}))
  await assert.rejects(post('work-events',{}))
  await assert.rejects(post('work-state',{}))
  assert.deepEqual(sent,['/device/v1/work-events'])
  // The time that has passed counts, not the clock of this PC, which may be set anew meanwhile.
  const now = Date.now(), began = performance.now()
  let moved = 3600000
  t.mock.method(Date,'now',() => now+moved)
  await assert.rejects(post('work-state',{}))
  assert.equal(sent.length,1)
  moved = -3600000
  t.mock.method(performance,'now',() => began+60000)
  await assert.rejects(post('work-state',{}))
  assert.equal(sent.length,2)
})

test('permanent binding refusals use v1 reasons and replay while busy retries', async t => {
  const f = fixture(t,[])
  for (const [code,reasonCode] of [
    ['invalid_transition','invalid_transition'],['explicit_resume_required','invalid_transition'],
    ['prior_state_uncertain','prior_grant_not_drained'],['pending_work_exists','run_locked'],
    ['event_reconciliation_required','run_locked'],['replacement_already_claimed','binding_conflict'],
  ]) {
    const b = {...f.bind,requestId:randomUUID()}
    f.call = () => { throw new LocalFailure(code) }
    const before = f.commands('bind').length
    await f.tick({workBindings:[b]})
    f.restart()
    await f.tick({workBindings:[b]})
    const [initial,replay] = f.posts('work-bindings').slice(-2)
    assert.deepEqual(initial,replay)
    assert.equal(initial.requestId,b.requestId)
    assert.equal(initial.status,'binding_failed')
    assert.equal(initial.reasonCode,reasonCode)
    assert.equal(f.commands('bind').length,before+1)
  }
  f.call = () => { throw new LocalFailure('busy') }
  const n = f.posts('work-bindings').length
  await f.tick({workBindings:[f.bind]})
  await f.tick({workBindings:[f.bind]})
  assert.equal(f.posts('work-bindings').length,n)
  assert.deepEqual(...f.commands('bind').slice(-2))
})

for (const failed of [false,true]) test('revoke after '+(failed?'refused':'undelivered')+' rebind closes the journaled local attempt once', async t => {
  const f = fixture(t,[])
  const attemptId = 'wa_'+'3'.repeat(24)
  const q = {...input(null),purpose:'resume',resultId:null}
  await f.tick({workBindings:[f.bind],workStateRequests:[q]})
  const d = decision(q,'resume')
  const call = f.call
  if (failed) {
    f.config.approvals.push({runId:target.runId,attemptId,previousAttemptId:target.attemptId,
      decisionRef:d.decisionRef,externalEffectsResolved:true,authorityIsolated:true,terminationConfirmed:true})
    f.restart()
    const b = {...f.bind,op:'rebind',requestId:randomUUID(),expectedAttemptId:target.attemptId,attemptId,
      resume:{decisionRef:d.decisionRef,explicitAck:false,reason:'decision_resolved'}}
    f.call = (action,b) => {
      if (action === 'resume') throw new LocalFailure('invalid_transition')
      return call(action,b)
    }
    await f.tick({workBindings:[b],workDecisions:[d]})
    assert.equal(f.posts('work-bindings').at(-1).reasonCode,'invalid_transition')
  }
  const requestId = randomUUID()
  const revoke = {workBindings:[{...f.bind,attemptId,op:'revoke',requestId}]}
  f.state.workState.grantGenerationDigest = digest('another grant')
  await f.tick(revoke)
  assert.equal(f.commands('unbind').length,0)
  f.state.workState.grantGenerationDigest = f.g.grantGenerationDigest
  await f.tick(revoke)
  f.restart()
  await f.tick(revoke)
  assert.deepEqual(f.commands('unbind'),[{...target,status:'revoked',requestId}])
  const replies = f.posts('work-bindings').slice(-2)
  assert.deepEqual(...replies)
  assert.deepEqual(replies[0],{...target,attemptId,status:'revoked',requestId,grantGenerationDigest:f.g.grantGenerationDigest})
})

test('withdrawn before bind needs explicit absence, preserves tombstone and refuses unjournaled local runs', async t => {
  const f = fixture(t,[])
  const revoke = {workBindings:[{...f.bind,op:'revoke',requestId:randomUUID()}]}
  await f.tick(revoke)
  assert.equal(f.commands('unbind').length,0)
  f.call = () => { throw new LocalFailure('busy') }
  await f.tick(revoke)
  assert.equal(f.posts('work-bindings').length,0)
  f.call = () => { throw new LocalFailure('unknown_run') }
  await f.tick(revoke)
  f.restart()
  await f.tick(revoke)
  await f.tick({workBindings:[f.bind]})
  assert.deepEqual(f.posts('work-bindings').map(b => b.status),['revoked','revoked'])
  assert.equal(f.commands('bind').length,0)
  assert.equal(f.commands('unbind').length,0)
})

test('unknown pc_job finalizes the original check as incomplete across restart', async t => {
  const f = fixture(t)
  const {call} = f
  const job = randomUUID()
  f.call = (action,b) => {
    if (action === 'exec') return {job,status:'running'}
    if (action === 'job') return {job,status:'unknown'}
    if (action !== 'finalize') return call(action,b)
    if (f.commands('finalize').length === 1) throw Error('lost')
    const reply = call(action,b)
    const coverage = {requiredCovered:false,outOfScopeCount:0}
    return {...reply,coverage,verdict:'blocked',verification:{...reply.verification,coverage,verdict:'incomplete',reasonCode:'blocked'}}
  }
  await f.tick({workBindings:[f.bind],workResults:[result]})
  await f.tick()
  f.restart()
  await f.tick()
  await f.tick()
  assert.equal(f.commands('exec').length,1)
  assert.equal(f.commands('prepare').length,1)
  assert.equal(f.commands('job').length,1)
  assert.equal(f.commands('finalize').length,2)
  assert.deepEqual(...f.commands('finalize'))
  const [finalize] = f.commands('finalize')
  assert.equal(finalize.verifierUnavailable,true)
  assert.equal(finalize.executionCheckId,f.commands('job')[0].executionCheckId)
  assert.equal(finalize.checkJob,job)
  assert.deepEqual(f.posts('verifications').map(v => v.verdict),['incomplete'])
})

test('an accepted but unsettled run keeps its local lock without ACK, retry or cancellation', async t => {
  const f = fixture(t)
  await f.tick({workBindings:[f.bind],workResults:[result]})
  const q = input(f.posts('submissions')[0].submissionId,f.g.specHash)
  await f.tick({workStateRequests:[q]})
  const d = decision(q,'accepted',f.posts('work-state')[0].acceptanceProof)
  const accepted = {...f.bind,op:'accepted',requestId:randomUUID(),acceptanceId:d.decisionRef}
  const {call} = f
  f.call = (action,b) => {
    if (action === 'unbind') throw new LocalFailure('verifier_detached',{settlement:'incomplete',queryId:b.queryId})
    return call(action,b)
  }
  for (let i=0;i<3;i++) {
    await f.tick({workBindings:[accepted],workDecisions:[d]})
    f.restart()
    await f.tick()
  }
  await f.tick({workDecisions:[decision(q,'cancelled')]})
  assert.equal(f.commands('unbind').length,1)
  assert.equal(f.commands('cancel').length,0)
  assert.equal(f.posts('work-state').length,1)
  assert.deepEqual(f.posts('work-bindings').map(b => b.status),['binding_ready'])
})

test('Pi exchange requires a distinct pinned root and dedicated grant per attempt', t => {
  const {dir,root,namespace} = folder(t)
  const box = join(dir,'exchange')
  mkdirSync(box)
  mkdirSync(namespace)
  const peer = {connection:randomUUID(),agent:'peer',root:box}
  const bridge = {providerId:'runner',modelId:'openai/gpt-6.2-astra',effort:'high',exchanges:[peer]}
  const grant = {connection,workerAgent:'worker',mode:'pi_bridge',label:'review',source:source(root),
    verifyMode:'none',bridge}
  const workers = [{connection,agent:'worker'},peer].map(x => ({...x,generation:'grant:2',supported:true,live:true}))
  const register = (g,prev) => createRegistration({...settings,grants:[g]},{workers,verifiers:[]},prev,[namespace])
  const config = register(grant)
  assert.deepEqual(registration(config).grants,[{label:'review',grantRef:config.grants[0].grantRef}])
  assert.throws(()=>register({...grant,mode:'mcp'}))
  for (const exchanges of [[peer,peer],[{...peer,root}],[{...peer,root:namespace}],
    [{connection,agent:'worker',root:box}]])
    assert.throws(()=>register({...grant,bridge:{...bridge,exchanges}}))
  workers.pop()
  assert.throws(()=>register(grant))
  assert.deepEqual(register(grant,config),config)
})
