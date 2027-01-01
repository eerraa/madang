// Optional, cross-checkout integration. Only the test engine's private temporary
// ILSON_HOME and a disposable Madang Worker on loopback are used.
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {enroll,openRegistration} from '../host/work-register.mjs'
import {createRelay,transport} from '../host/work-relay.mjs'
import {sha256} from '../host/work-contract.mjs'
import {fixture} from './server-fixture.mjs'
import {api} from './server-client.mjs'
import {historySession} from './history-fixture.mjs'

import {Dispatcher} from '../device/dispatcher.mjs'
import {startHost} from '../host/runtime.mjs'

async function server(t, model='default', effort='medium', projectId='p') {
  const f = await fixture()
  t.after(() => f.cleanup())
  f.initDisposable()
  await f.start({test:true})
  const {root,call} = await historySession(f)
  const hostId = 'desk', token = randomBytes(32).toString('base64url')
  const host = {hostId,token,origin:f.base}
  async function post(path,body,key = token) {
    const reply = await fetch(f.base+path,{method:'POST',body:JSON.stringify(body),
      headers:{authorization:'Bearer '+key,'content-type':'application/json'}})
    assert(reply.ok,path+' '+reply.status)
    return reply.json()
  }
  await post('/console/admin',{op:'host',hostId,name:'Test',hash:sha256(token)},root)
  const sync = workRegistration => post('/device/v1/sync',{hostId,workRegistration})
  await post('/device/v1/sync',{hostId,catalog:{hostId,name:'Test',permission:'read',projects:[{id:projectId,name:'Test'}],
    providers:[{id:'runner',name:'Runner',host:'codex',available:true,model,effort,models:[model],efforts:[effort]}]}})
  const {job} = await call('project',{hostId,projectId})
  const assigneeId = (await sync()).rooms.find(r => r.job === job).bindings[0].id
  const rpc = api(f)
  const admin = async (action,fields) => {
    const r = await rpc.requestRpc(root,'tools/call',{name:'mail_admin',arguments:{job,action,...fields}})
    const {result,error} = r.json()
    if (error || result.isError) throw Error(error?.message ?? result.content[0].text)
    return result.structuredContent
  }
  async function done() {
    const [task] = (await post('/device/v1/claim',{job,labels:[assigneeId]})).tasks
    for (const state of ['started','DONE']) await post('/device/v1/events',{job,id:task.id,state,body:'Checked.'})
  }
  return {host,sync,admin,assigneeId,done,job,room:()=>call('room?job='+job)}
}

const root = process.env.MADANG_TEST_ILSON_ROOT
test('pinned Ilson CLI and owner pipe, one 9s job, a lost execute response, restart and full receipt settlement',
  {skip:!root || process.platform !== 'win32',timeout:180000}, async t => {
    const installation = resolve(root)
    const load = path => import(pathToFileURL(join(installation,path)).href)
    const {engine} = await load('test/engine/fixture.ts')
    const {openDatabase} = await load('src/state.ts')
    const {initHostVerifier} = await load('src/verifier.ts')
    const f = await engine(t,{}, {},false,Date.now)
    assert.equal(process.env.ILSON_HOME,f.home)
    const c = await f.connect()
    await c.add('author')
    const db = openDatabase()
    let verifier
    try {
      verifier = initHostVerifier(db,{label:'host-test',folders:[f.project],commands:'all',verifierAgent:'review'})
    } finally { db.close() }
    const dir = join(f.root,'madang')
    mkdirSync(dir)
    const {host,sync,admin,assigneeId,done} = await server(t)
    writeFileSync(join(dir,'host.json'),JSON.stringify(host))
    const settings = {enabled:true,origin:host.origin,hostId:host.hostId,installation,
      grants:[{connection:c.connection,workerAgent:'author',mode:'mcp',label:'integration',verifyMode:'required',
        verifierConnection:verifier.verifierConnection,verifierAgent:'review',source:{root:f.project,files:['test.txt']},
        requiredCheckIds:['lint'],checks:[{checkId:'lint',check:{program:process.execPath,
          args:['-e','require("fs").appendFileSync("count","1");setTimeout(()=>{},9000)'],track:['test.txt'],timeoutSeconds:30}}]}]}
    const registration = await enroll(dir,settings)
    const signal = new AbortController().signal
    const file = join(dir,'rooms','managed-host.json')
    const first = openRegistration(file,host,signal)
    const approvals = [{runId:'wr_'+'a'.repeat(24),attemptId:'wa_'+'b'.repeat(24),previousAttemptId:'wa_'+'c'.repeat(24),
      decisionRef:randomUUID(),terminationConfirmed:true,authorityIsolated:true,externalEffectsResolved:true}]
    assert.deepEqual(await enroll(dir,{...settings,approvals}),registration)
    assert.deepEqual(first.config.approvals,[])
    const {config,call} = openRegistration(file,host,signal)
    assert.deepEqual(config.approvals,approvals)
    await assert.rejects(call('inspect',{connection:c.connection,workerAgent:'author',
      verifierConnection:verifier.verifierConnection,verifierAgent:'review',copyRoot:f.project}),
      {code:'submission_copy_corrupted'})
    await sync(registration)
    const {runId,attemptId} = await admin('work-assign',{request:randomUUID(),assigneeKind:'console_pc',assigneeId,
      readOnly:true,body:'Review test.txt',hostId:host.hostId,maxExternalRuns:2,resultFormat:'files',
      grantRef:registration.grants[0].grantRef,verifyMode:'required',specRef:registration.specs[0].specRef,
      deadlineAt:Date.now()+3600000,limits:{followUps:1,reviews:0,checks:1}})
    const send = transport({...host,signal,fetch})
    const out = [], commands = [], errors = []
    let lost = false
    const start = () => createRelay({namespace:dir,config,signal,call:async (action,b) => {
      commands.push(action)
      let reply
      try { reply = await call(action,b) } catch (e) { errors.push([action,e.code]); throw e }
      if (action === 'exec' && !lost) { lost = true; throw Error('lost') }
      return reply
    },post:async (path,b) => {
      out.push([path,b])
      return send(path,b)
    }})
    const last = name => out.findLast(([p]) => p === name)?.[1]
    const stats = () => JSON.stringify({commands,errors,posts:out.map(([p,b]) => [p,b.status])})
    let relay = start()
    try {
      await relay.tick(await sync())
      assert.equal(last('work-bindings')?.status,'binding_ready',stats())
      await done()
      await relay.tick(await sync())
      assert(lost,stats())
      relay.close()
      relay = start()
      for (let i=0;i<15 && !last('verifications');i++) { await delay(650); await relay.tick(await sync()) }
      assert.equal(last('verifications')?.verdict,'passed',stats())
      assert.equal(readFileSync(join(f.project,'count'),'utf8'),'1')
      assert.equal(commands.filter(c => c === 'exec').length,1)
      await relay.tick(await sync())
      const accept = queryId => admin('work-accept',{runId,attemptId,resultId:last('submissions').resultId,request:randomUUID(),queryId})
      const {queryId} = await accept()
      await relay.tick(await sync())
      assert.equal(last('work-state')?.acceptanceProof?.matched,true,stats())
      assert.equal((await accept(queryId)).state,'accepted')
      await relay.tick(await sync())
      assert.equal(last('work-bindings').status,'completed',stats())
      assert.equal(last('work-state').remaining.checks,0)
      assert.equal((await admin('work-summary')).runs[0].localSettlementPending,false)
    } finally { relay.close() }
  })

async function bridgeFixture(t) {
    const installation = resolve(root)
    const load = path => import(pathToFileURL(join(installation,path)).href)
    const {engine} = await load('test/engine/fixture.ts')
    const f = await engine(t,{}, {},false,Date.now)
    const c = await f.connect([])
    await c.add('reader',[])
    const dir = join(f.root,'madang'), box = join(f.root,'box')
    mkdirSync(dir)
    mkdirSync(box)
    await f.issue('--folder',box,'--write')
    const {id:exchange,label} = (await f.list('connections')).at(-1)
    await f.run('grant','add',label,'peer','--folder',box,'--write')
    const model = 'openai/gpt-6.2-astra', effort = 'high'
    const {host,sync,admin,assigneeId,job,room} = await server(t,model,effort,'p'+sha256(f.project.toLowerCase()).slice(0,24))
    writeFileSync(join(dir,'host.json'),JSON.stringify(host))
    const settings = {enabled:true,origin:host.origin,hostId:host.hostId,installation,
      grants:[{connection:c.connection,workerAgent:'reader',mode:'pi_bridge',label:'reader',verifyMode:'none',
        source:{root:f.project,files:['test.txt']},bridge:{providerId:'runner',modelId:model,effort,
          exchanges:[{connection:exchange,agent:'peer',root:box}]}}]}
    const registration = await enroll(dir,settings)
    for (const value of [exchange,box,model,c.connection,f.project]) assert(!JSON.stringify(registration).includes(value))
    const signal = new AbortController().signal
    const {config,call} = openRegistration(join(dir,'rooms','managed-host.json'),host,signal)
    await sync(registration)
    const ids = await admin('work-assign',{request:randomUUID(),assigneeKind:'console_pc',assigneeId,
      readOnly:true,body:'Review test.txt',hostId:host.hostId,maxExternalRuns:1,resultFormat:'files',
      grantRef:registration.grants[0].grantRef,verifyMode:'none',
      deadlineAt:Date.now()+180000,limits:{followUps:1,reviews:0,checks:0}})
    return {f,box,dir,host,sync,admin,assigneeId,job,room,signal,config,call,ids,model,effort,settings,registration}
}

test('managed Pi PC assignment opens a pinned SDK session and submits through the dispatcher',
  {skip:!root || process.platform !== 'win32',timeout:120000}, async t => {
    const {f,box,dir,host,sync,admin,assigneeId,job,room,signal,config,call,ids,model,effort,settings,registration} =
      await bridgeFixture(t)
    const send = transport({...host,signal,fetch})
    const logs = [], submissions = []
    const log = e => logs.push(e)
    const relay = createRelay({namespace:dir,config,signal,call,log,post:async (path,b) => {
      if (path==='submissions') submissions.push(b)
      return send(path,b)
    }})
    const profile = {id:'runner',host:'codex',model,effort,cwd:f.project}
    let attempts = 0
    const device = new Dispatcher({config:{...host,job,state:join(dir,'state'),readOnly:true,timeoutMinutes:1,
      profiles:{[assigneeId]:profile}},log, runModel:async ctx => {
        attempts++
        assert.equal(ctx.work.runId,ids.runId)
        assert.equal(ctx.work.attemptId,ids.attemptId)
        const wrong = await relay.runTask({...ctx,profile:{...ctx.profile,effort:'low'}})
        assert.equal(wrong.state,'BLOCKED')
        assert(!existsSync(join(box,'turn-0.json')))
        return relay.runTask(ctx)
      }})
    device.open()
    const packet = async n => {
      const path = join(box,'turn-'+n+'.json')
      for (let i=0;i<300 && !existsSync(path) && device.chains.size;i++) await delay(50)
      assert(existsSync(path),'turn '+n+' missing, '+logs.join(','))
      return JSON.parse(readFileSync(path,'utf8'))
    }
    const reply = (turn,reply,progress) => writeFileSync(join(box,'reply-'+turn.step+'.json'),
      JSON.stringify({id:turn.id,acceptedModel:model,acceptedProfile:effort,reply,progress}),{flag:'wx'})
    try {
      await relay.tick(await sync())
      await device.claimOnce()
      const first = await packet(0)
      assert.equal(first.requestedModel,model)
      assert.equal(first.requestedProfile,effort)
      const guidance = first.instructions.filter(s => s.includes('## Intermediate commentary'))
      assert.equal(guidance.length,1)
      assert(guidance[0].startsWith('# Ilson task priorities'))
      assert(guidance[0].includes('required checks'))
      assert.deepEqual(first.tools.map(t => t.name).sort(),['pc_glob','pc_grep','pc_read'])
      const note = 'I am checking test.txt.'
      reply(first,[{type:'toolCall',id:'read',name:'pc_read',arguments:{path:'test.txt'}}],note)
      const second = await packet(1)
      assert.equal(second.base,first.id)
      assert.equal(Object.hasOwn(second,'instructions'),false)
      assert.equal(Object.hasOwn(second,'tools'),false)
      assert.match(JSON.stringify(second.messages.at(-1)),/original/)
      reply(second,'malformed')
      const third = await packet(2)
      assert.match(JSON.stringify(third.messages),/invalid_final_json/)
      const body = 'Read and reviewed.'
      reply(third,JSON.stringify({state:'DONE',body}))
      await device.settle()
      const messages = (await room()).messages
      assert.deepEqual(messages.filter(m => ['REPORT','DONE'].includes(m.kind)).map(m => [m.kind,m.body]),
        [['REPORT',note],['DONE',body]],logs.join(','))
      assert.equal(JSON.parse(readFileSync(join(box,'turn-3.json'))).status,'candidate')
      const state = await call('state',{runId:ids.runId})
      assert.equal(state.workState.remaining.followUps,0)
      assert.equal(state.workState.exchangePending,false)
      await relay.tick(await sync())
      await relay.tick(await sync())
      assert.equal(submissions.length,1,logs.join(','))
      assert.equal(submissions[0].attemptId,ids.attemptId)
      assert.equal((await admin('work-summary')).runs[0].state,'pending_review')
      assert.equal(attempts,1)
      assert.deepEqual(await enroll(dir,settings),registration)
    } finally {
      device.stop()
      await device.settle()
      device.close()
      relay.close()
    }
  })

test('PC host sync launches only the managed bridge and never falls back after a mismatched peer response',
  {skip:!root || process.platform !== 'win32',timeout:90000}, async t => {
    const {f,box,dir,host,room,admin,model,effort,ids,call} = await bridgeFixture(t)
    const logs = []
    let localCalls = 0
    const runtime = await startHost({...host,name:'Test',roots:[f.project],userProviders:false,permission:'read',pcWorkspace:false,discoverGit:false,providers:[{id:'runner',host:'codex',enabled:true,name:'Runner',
        model,effort,models:[model],args:[]}]},join(dir,'rooms'), e => logs.push(e), {fetch,providers:{
          validateProvider:p => p, providerAvailable:() => true, providerEfforts:() => [effort],
          listModels:async () => ({models:[model],efforts:[effort]}),
          runProvider:async () => { localCalls++; return {state:'DONE',body:'unexpected'} },
        }})
    try {
      const path = join(box,'turn-0.json')
      for (let i=0;i<60 && !existsSync(path);i++) { await delay(250); await runtime.refresh() }
      assert(existsSync(path),logs.join(','))
      const first = JSON.parse(readFileSync(path,'utf8'))
      assert.equal(first.requestedModel,model)
      writeFileSync(join(box,'reply-0.json'), JSON.stringify({id:first.id,acceptedModel:'another-model',
        acceptedProfile:effort,reply:JSON.stringify({state:'DONE',body:'wrong model'})}), {flag:'wx'})
      for (let i=0;i<60 && !logs.includes('managed-pi-uncertain');i++) await delay(250)
      assert(logs.includes('managed-pi-uncertain'),logs.join(','))
      await runtime.refresh()
      const state = await call('state',{runId:ids.runId})
      assert.equal(state.status,'uncertain')
      assert.equal(state.workState.exchangePending,false)
      assert.equal((await admin('work-summary')).runs[0].state,'uncertain')
      assert.equal((await room()).messages.filter(m => ['REPORT','DONE'].includes(m.kind)).length,0)
      assert.equal(localCalls,0)
      assert.equal(logs.filter(e=>e==='model-start').length,1)
    } finally { await runtime.stop() }
  })
