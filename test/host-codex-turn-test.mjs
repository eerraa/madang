import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {childEnv} from '../device/process.mjs'
import {codexTurn} from '../host/codex-turn.mjs'
import {PATIENCE} from './patience.mjs'

const source = '019403e1-3b82-7675-9f34-ff621e502000'
const fresh = '019403e1-3b82-7675-9f34-ff621e502001'
const fake = String.raw`
import {createInterface} from 'node:readline'
import {appendFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const args = process.argv.slice(2)
const {TEST_MODE:mode,TEST_SOURCE:source,TEST_FRESH:fresh} = process.env
const expanded = mode === 'agent' || mode === 'access'
const sandbox = mode==='agent'?'workspace-write':mode==='access'?'danger-full-access':'read-only'
const approval = mode==='agent'?'on-request':'never'
const policy = mode==='agent'?{type:'workspaceWrite',networkAccess:false,writableRoots:[]}:
  mode==='access'?{type:'dangerFullAccess'}:{type:'readOnly',networkAccess:mode==='unsafeNetwork'}
const record = value => appendFileSync('actions',value+'\n')
const send = m => console.log(JSON.stringify(m))
assert.equal(process.env.CODEX_HOME,process.cwd())
assert.equal(process.env.NO_COLOR,'1')
const disabled = args.filter((x,i) => args[i-1] === '--disable')
assert.ok(disabled.includes('multi_agent'))
for (const name of ['hooks','plugins','apps']) assert.equal(disabled.includes(name),!expanded)
assert.equal(args.includes('mcp_servers.local.enabled=true'),expanded)
if (args.includes('mcp')) {
  assert.ok(!expanded)
  assert.deepEqual(args.slice(-3),['mcp','list','--json'])
  send([{name:mode === 'badName' ? 'bad name' : 'integration-1'}])
  process.exit(0)
}
assert.equal(args.includes('mcp_servers.integration-1.enabled=false'),!expanded)
assert.equal(args.includes('web_search="disabled"'),!expanded)
assert.ok(args.includes('sandbox_mode="'+sandbox+'"'))
assert.ok(args.includes('approval_policy="'+approval+'"'))
if (process.platform === 'win32') assert.ok(args.includes('windows.sandbox="unelevated"'))
assert.deepEqual(args.slice(-2),['app-server','--stdio'])
let threadId, turnId = 'turn-123'
const tokenUsage = (input,previous,second = false) => ({
  total:{inputTokens:previous+input+(second?20:0),outputTokens:previous+(second?20:10),
    cachedInputTokens:previous+(second?10:5),cacheWriteInputTokens:previous+(second?4:2)},
  last:{inputTokens:input,outputTokens:10,cachedInputTokens:5,cacheWriteInputTokens:2,totalTokens:input+10},
  modelContextWindow:100000,
})
const event = (method,p) => send({method,params:{threadId,turnId,...p}})
const commentary = (id,text,p = {}) => event('item/completed',{...p,item:{id,type:'agentMessage',phase:'commentary',text}})
const finish = () => {
  commentary('m0','stale turn',{turnId:'old'})
  send({method:'item/completed',params:{threadId:'other-thread',turnId,item:{id:'m1',type:'agentMessage',phase:'commentary',text:'other thread'}}})
  event('item/completed',{item:{id:'r1',type:'reasoning',summary:['private reasoning'],content:['private reasoning']}})
  event('item/started',{item:{id:'m2',type:'agentMessage'}})
  commentary('m2','  설정 파일을 확인합니다.  ')
  commentary('m2','설정 파일을 확인합니다.')
  event('item/completed',{item:{id:'c1',type:'commandExecution',command:'cat',aggregatedOutput:'tool output'}})
  event('item/completed',{turnId:'old', item:{type:'agentMessage',text:'wrong'}})
  event('item/completed',{item:{id:'m3',type:'agentMessage',phase:'final_answer',text:'answer'}})
  commentary('m4','after final')
  event('turn/completed',{turn:{id:turnId,status:mode==='failed'?'failed':'completed',
    items:[{id:'m5',type:'agentMessage',phase:'commentary',text:'replayed'}]}})
}
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params,result,error} = JSON.parse(line)
  if (method) record(method)
  if (method === 'initialize') send({id,result:{}})
  else if (method === 'initialized') continue
  else if (method === 'config/read') {
    assert.equal(params.cwd,process.cwd())
    send({id,result:{config:{
      sandbox_mode:sandbox,approval_policy:approval,web_search:expanded?'cached':'disabled',windows:{sandbox:'unelevated'},
      features:{plugins:expanded,hooks:expanded,apps:expanded},
      mcp_servers:{'integration-1':{enabled:expanded || mode==='unsafeMcp'}},
    }}})
  } else if (method?.startsWith('thread/')) {
    assert.equal(params.cwd,process.cwd())
    assert.equal(params.sandbox,sandbox)
    assert.equal(params.approvalPolicy,approval)
    if (mode==='agent') assert.equal(params.approvalsReviewer,'user')
    assert.equal(params.model,'test-model')
    if (method !== 'thread/start') {
      assert.equal(params.threadId,source)
      assert.equal(params.excludeTurns,true)
    }
    if (method === 'thread/resume')
      event('thread/tokenUsage/updated',{threadId:source,turnId:'old',tokenUsage:{total:{
        inputTokens:100,outputTokens:100,cachedInputTokens:100,cacheWriteInputTokens:100}}})
    threadId = method === 'thread/resume' || mode === 'reuse' ? source : fresh
    send({id,result:{thread:{id:threadId},cwd:process.cwd(),approvalPolicy:approval,
      approvalsReviewer:'user',sandbox:policy}})
  } else if (method === 'turn/start') {
    assert.equal(params.threadId,threadId)
    assert.deepEqual(params.sandboxPolicy,policy)
    assert.equal(params.approvalPolicy,approval)
    assert.equal(params.effort,'high')
    assert.equal(params.model,'test-model')
    assert.deepEqual(params.input,[{type:'text',text:'sample'}])
    assert.deepEqual(params.outputSchema,{type:'object'})
    if (mode === 'disconnect') process.exit(2)
    event('turn/started',{turn:{id:turnId}})
    if (mode === 'new') commentary('m-early','작업을 시작합니다.')
    const prev = mode==='fork' || mode==='resume' ? 100 : 0
    if (mode !== 'noUsage') event('thread/tokenUsage/updated',{tokenUsage:tokenUsage(20,prev)})
    send({id,result:{turn:{id:turnId,status:'inProgress'}}})
    event('item/started',{item:{type:'commandExecution',command:'private'}})
    if (mode === 'cancel') continue
    if (mode !== 'noUsage') {
      event('thread/tokenUsage/updated',{tokenUsage:tokenUsage(30,prev,true)})
      event('thread/tokenUsage/updated',{tokenUsage:tokenUsage(30,prev,true)})
      event('thread/tokenUsage/updated',{threadId:'other',tokenUsage:tokenUsage(999,0)})
    }
    if (expanded) {
      send({id:7,method:'item/commandExecution/requestApproval',params:{threadId,turnId,itemId:'op1',command:'example'}})
    } else if (mode === 'deny') {
      send({id:1,method:'item/commandExecution/requestApproval',params:{}})
      send({id:2,method:'item/fileChange/requestApproval',params:{}})
      send({id:3,method:'item/permissions/requestApproval',params:{}})
      send({id:4,method:'item/tool/call',params:{}})
    } else finish()
  } else if (method === 'turn/interrupt') {
    assert.deepEqual(params,{turnId,threadId})
    record('cancelled')
  } else if (!method) {
    if (id===7) {record(result.decision);finish();continue}
    if (id === 1 || id === 2) assert.equal(result.decision,'decline')
    if (id === 3) assert.deepEqual(result.permissions,{})
    if (id === 4) {
      assert.equal(error.code,-32601)
      finish()
    }
  } else throw Error('unexpected method')
}
`

async function fixture(t,mode) {
  const cwd = await mkdtemp(join(tmpdir(),'madang-codex-test-'))
  t.after(() => rm(cwd,{recursive:true,force:true,maxRetries:3}))
  const exe = join(cwd,'mock.mjs')
  await writeFile(exe,fake)
  const control = new AbortController(), sessions = [], progress = []
  const env = {...childEnv(),CODEX_HOME:cwd,TEST_MODE:mode,TEST_SOURCE:source,TEST_FRESH:fresh}
  const cmd = {file:process.execPath,args:[exe],env,cwd,timeoutMs:5000 * PATIENCE,signal:control.signal}
  const provider = {model:'test-model',effort:'high',args:['--color','never','--disable','multi_agent','--config','mcp_servers.local.enabled=true']}
  const ctx = {
    config:{userProviders:true},prompt:'sample',schema:{type:'object'},
    onSession:id => sessions.push(id),onProgress:(text,options) => { progress.push([text,options?.kind ?? 'status']); if (mode==='cancel') control.abort() },
  }
  const run = options => codexTurn(provider,cmd,{...ctx,...options})
  const actions = async () => (await readFile(join(cwd,'actions'),'utf8').catch(() => '')).trim().split('\n')
  return {run,sessions,progress,actions}
}

test('Codex keeps each native policy at config, thread and turn and forwards only agent requests', async t => {
  for (const executionMode of ['agent','access']) {
    const {run,actions}=await fixture(t,executionMode)
    const asks=[]
    const result=await run({executionMode,config:{userProviders:false},approveTool:async text=>{asks.push(text);return true}})
    assert.equal(result.text,'answer')
    assert.equal((await actions()).at(-1),executionMode==='agent'?'accept':'decline')
    assert.equal(asks.length,executionMode==='agent'?1:0)
    if (asks.length) assert.match(asks[0],/example/)
  }
})

test('one native thread and one structured turn, public commentary reports, sanitized progress and cumulative usage',async t => {
  const {run,sessions,progress,actions} = await fixture(t,'new')
  assert.deepEqual(await run(),{sessionId:fresh,text:'answer',
    usage:{input:50,output:20,cached:10,cacheWrite:4,context:40,window:100000}})
  assert.deepEqual(sessions,[fresh])
  // Only this turn's completed commentary, once, before the final answer.
  // Reasoning, tool output, other threads, the final answer and replays stay local.
  assert.deepEqual(progress,[['작업을 시작합니다.','report'],['Codex 작업 중','status'],
    ['Codex 작업 중','status'],['설정 파일을 확인합니다.','report']])
  assert.deepEqual(await actions(),['initialize','initialized','config/read','thread/start','turn/start'])
})

test('a PC clock that is set ahead while the turn is prepared takes nothing from its time limit',async t => {
  const {run} = await fixture(t,'new'), now = Date.now
  let hours = 0
  t.mock.method(Date,'now',() => now()+hours++*3600000)
  assert.equal((await run()).text,'answer')
})

test('resume keeps the journal id and subtracts pre-turn usage',async t => {
  const {run,sessions,actions} = await fixture(t,'resume')
  const result = await run({resume:true,sessionId:source})
  assert.equal(result.sessionId,source)
  assert.deepEqual(sessions,[source],'the conversation is open')
  assert.equal(result.usage.input,50)
  assert.ok((await actions()).includes('thread/resume'))
})

test('fork records only the new id and excludes inherited usage',async t => {
  const {run,sessions,actions} = await fixture(t,'fork')
  const result = await run({forkFrom:source})
  assert.equal(result.sessionId,fresh)
  assert.deepEqual(sessions,[fresh])
  assert.equal(result.usage.input,50)
  assert.ok((await actions()).includes('thread/fork'))
})

test('no prompt on invalid id, ambiguous mode, reused fork id or untrusted settings',async t => {
  const {run,actions} = await fixture(t,'reuse')
  for (const patch of [{resume:true,sessionId:source,forkFrom:source},{forkFrom:'../x'},{config:{userProviders:false}},{forkFrom:source}])
    await assert.rejects(run(patch))
  assert.ok(!(await actions()).includes('turn/start'))
})

test('unsafe integrations and server sandbox mismatches stop before dispatch',async t => {
  for (const mode of ['badName','unsafeMcp','unsafeNetwork']) {
    const {run,actions} = await fixture(t,mode)
    await assert.rejects(run())
    assert.ok(!(await actions()).includes('turn/start'))
  }
})

test('server-initiated approvals are refused, including colliding numeric ids',async t => {
  const {run} = await fixture(t,'deny')
  assert.equal((await run()).text,'answer')
})

test('missing usage is unknown, never synthesized',async t => {
  const {run} = await fixture(t,'noUsage')
  assert.deepEqual(await run(),{text:'answer',sessionId:fresh})
})

test('a failed turn or dropped connection cannot retry or deliver stale output',async t => {
  for (const mode of ['failed','disconnect']) {
    const {run,actions} = await fixture(t,mode)
    await assert.rejects(run())
    assert.equal((await actions()).filter(x => x === 'turn/start').length,1)
  }
})

test('withdrawal interrupts the exact turn and shuts down the server',async t => {
  const {run,actions} = await fixture(t,'cancel')
  await assert.rejects(run(),/aborted/)
  assert.deepEqual((await actions()).slice(-2),['turn/interrupt','cancelled'])
})
