import {test} from 'node:test'
import assert from 'node:assert/strict'
import {link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join} from 'node:path'
import {childEnv} from '../device/process.mjs'
import {agySession} from '../host/provider-sessions.mjs'
import registerPiGate from '../host/pi-approval.mjs'
import {InputError} from '../host/platform.mjs'
import {agyModels, claudeModels, codexModels, defaultHomes, detectProviders, listModels, loginProvider,
  mergeModels, providerAvailable, providerEfforts, runProvider, validateProvider} from '../host/providers.mjs'
import {PATIENCE} from './patience.mjs'

const base = {id:'instance', name:'도구 1', host:'pi'}
const sid = 'abc12345-1234-1234-1234-123456789abc'
const fixtures = async t => {
  const root = await mkdtemp(join(tmpdir(),'madang-provider-test-'))
  t.after(() => rm(root, {recursive:true, force:true, maxRetries:3}))
  const cwd = join(root,'workspace')
  await mkdir(cwd)
  const home = join(root,'도구 home')
  await mkdir(home)
  const executable = join(root,'test agent.mjs')
  const profile = {...base, cwd, executable, home, model:'test/one',effort:'high',args:['--offline','--provider','test']}
  return {profile, runDir:join(root,'out'), host:'pi', prompt:'check', timeoutMs:5000 * PATIENCE}
}

test('detection includes each CLI even if it is missing and returns normalised instances', async () => {
  const list = await detectProviders()
  assert.deepEqual(list.map(x => x.host), ['codex','claude','agy','pi'])
  for (const item of list) {
    assert.ok(isAbsolute(defaultHomes()[item.host]))
    assert.deepEqual(validateProvider(item),item)
    assert.equal(providerAvailable(item),item.enabled)
    assert.ok(providerEfforts(item.host).includes('high'))
  }
  assert.deepEqual(providerEfforts('__proto__'),[])
})

test('only safe CLI switches and neutral model identifiers are accepted', () => {
  for (const [host,args] of [
    ['codex',['--color','never','--disable','hooks']],['claude',['--max-budget-usd','0.25']],
    ['codex',['--config','mcp_servers.dev-work.enabled=false']],['claude',['--strict-mcp-config','--no-chrome']],
    ['agy',['--disable-telemetry']],['pi',['--offline','--provider','example-provider']],
  ]) assert.deepEqual(validateProvider({...base,host,args}).args,args)
  for (const bad of [
    {host:'codex',args:['--config','sandbox_mode="danger-full-access"']},
    {host:'codex',args:['--config','mcp_servers.dev.enabled=true\napproval_policy="never"']},
    {id:'UPPER'}, {host:'constructor'}, {home:'~/.pi'}, {name:'bad\nname'}, {name:'x/y'},
    {executable:join(tmpdir(),'pi.cmd')}, {args:['--provider']}, {args:['--provider','--other']},
    {args:['--tools','bash']}, {args:['--approve']}, {args:['--offline','; echo']},
    {host:'codex',args:['--sandbox','workspace-write']}, {host:'claude',args:['--settings','test']},
    {host:'agy',args:['--add-dir','elsewhere']}, {host:'codex',effort:'off'}, {host:'pi',effort:'ultra'},
    {model:'--not-a-model'}, {models:['one two']}, {models:Array(65).fill('x')},
    {model:'a'.repeat(121)}, {model:123}, {enabled:'true'},
    {manualOnly:'true'}, {modelEfforts:null}, {modelEfforts:[]}, {modelEfforts:{x:'high'}},
    {modelEfforts:{x:['persistent']}}, {modelEfforts:{x:['max','bogus']}},
    {modelEfforts:{constructor:[]}}, {modelEfforts:JSON.parse('{"__proto__":["low"]}')},
    {modelEfforts:Object.fromEntries(Array.from({length:65},(_,i) => ['model'+i,[]]))},
    {models:Array.from({length:63},(_,i) => 'id'+i),model:'extra',modelEfforts:{another:[]}},
  ]) assert.throws(() => validateProvider({...base,...bad}))
  const good = validateProvider({...base,models:['vendor/model:1.0+tag','vendor/model:1.0+tag'], token:'private'})
  assert.deepEqual(good.models,['vendor/model:1.0+tag'])
  assert.equal('token' in good,false)
})

test('offline discovery keeps manual models and default without leaking local fields', async t => {
  const {profile} = await fixtures(t)
  const provider = {...profile, models:['manual','manual','test/one']}
  assert.equal(providerAvailable(provider),false)
  assert.deepEqual(await listModels(provider),{models:['test/one','manual'],efforts:providerEfforts('pi'),modelEfforts:{},discovered:false})
  assert.deepEqual(await listModels({...profile,modelEfforts:{custom:[]}}),
    {models:['test/one','custom'],efforts:providerEfforts('pi'),modelEfforts:{custom:[]},discovered:false})
  await assert.rejects(loginProvider(provider),err => !err.message.includes(provider.home))
})

test('a sign-in program that fails at once is not said to wait in the browser', async t => {
  const {profile} = await fixtures(t)
  const login = async (name,code) => {
    const executable = join(profile.home,name)
    await writeFile(executable,code)
    return loginProvider({...profile,executable})
  }
  await Promise.all([
    assert.rejects(login('fails.mjs','process.exit(1)'),InputError),
    login('done.mjs','').then(r => assert.equal(r.ok,true)),
    login('waits.mjs','setTimeout(() => {},5000)').then(r => assert.equal(r.ok,true)),
  ])
})

test('Codex uses per-model metadata and the configured account default when present', () => {
  const p = validateProvider({...base,host:'codex'})
  const models = [
    {model:'astra',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'persistent'},{reasoningEffort:'high'}]},
    {model:'sol',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'invalid'}]},
  ]
  const data = mergeModels(p,codexModels(models,'sol'))
  assert.deepEqual(data.modelEfforts,{astra:['high','persistent'],sol:['low']})
  assert.equal(data.defaultModel,'sol')
  assert.equal(mergeModels(p,codexModels(models)).defaultModel,'astra')
  assert.ok(data.efforts.includes('persistent'))
  assert.ok(!providerEfforts('claude').includes('persistent'))
})

test('Claude aliases and a manually added resolved model use the reported levels', () => {
  const p = validateProvider({...base,host:'claude',models:['custom','version-1'],modelEfforts:{custom:['high','low','high']}})
  const data = mergeModels(p,claudeModels([
    {value:'default',resolvedModel:'version-1',supportedEffortLevels:['max','high']},
    {value:'other',supportsEffort:false},
  ]))
  assert.equal(data.defaultModel,'default')
  assert.deepEqual(data.modelEfforts, {custom:['low','high'],'version-1':['high','max'],default:['high','max'],other:[]})
})

test('AgY variants stay grouped under their canonical id, with no extra Carbon levels', () => {
  const p = validateProvider({...base,host:'agy'})
  const data = mergeModels(p,agyModels([
    'gemini-4-carbon-medium\tCarbon (Medium)','gemini-4-carbon-high\tCarbon (High)',
    'gemini-4-carbon-low\tCarbon (Low)','gemini-4-neon-xhigh\tNeon (XHigh)',
    'gemini-pro-orchestrator\tOrchestrator (Carbon)','ignored notice',
  ].join('\n')))
  assert.deepEqual(data.modelEfforts,{'gemini-4-carbon':['low','medium','high'],'gemini-4-neon':['xhigh'],'gemini-pro-orchestrator':[]})
})

const mockPi = String.raw`
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {basename} from 'node:path'
const send = value => console.log(JSON.stringify(value))
const args = process.argv.slice(2)
const value = key => args[args.indexOf(key)+1]
const agent = args.includes('--extension')
const scenario = 'read'
if (scenario === 'read') assert.equal(value('--tools'),'read,grep,find,ls')
for (const flag of ['--no-mcp','--no-extensions','--no-skills','--tools']) assert.equal(args.includes(flag),scenario === 'read')
for (const flag of ['--no-approve','--offline']) assert.ok(args.includes(flag))
assert.equal(basename(process.env.PI_CODING_AGENT_DIR),'도구 home')
assert.equal(process.env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH,'false')
assert.equal(process.env.MADANG_TEST_PRIVATE,undefined)
assert.equal(value('--provider'),'test')
const sid = 'abc12345-1234-1234-1234-123456789abc'
for await (const line of createInterface({input:process.stdin})) {
  const {type,id,message,confirmed} = JSON.parse(line)
  function reply(data) { send({type:'response',success:true,id,data}) }
  if (type === 'get_available_models') {
    assert.ok(args.includes('--no-session'))
    reply({models:[{provider:'test',id:'in valid'},...Array.from({length:80},(_,i) =>
      ({provider:'test',id:String(i),reasoning:i>0,thinkingLevelMap:{off:null,xhigh:'xhigh'}}))]})
  } else if (type === 'get_state') {
    if (args.includes('--no-session')) { reply({model:{provider:'test',id:'79'}}); continue }
    assert.equal(value('--thinking'),'high')
    if (args.includes('--session')) assert.equal(value('--session'),sid)
    reply({sessionId:sid,model:{provider:'test',id:'one'},thinkingLevel:'high'})
  } else if (type === 'get_commands') {
    assert.ok(agent)
    reply({commands:scenario === 'missing' ? [] : [{name:'madang-approval-v1',source:'extension'}]})
  } else if (type === 'extension_ui_response') {
    assert.equal(id,'tool')
    assert.equal(confirmed,scenario === 'allow')
    send({type:'agent_end',messages:[{role:'assistant',stopReason:'stop'}]})
  } else if (type === 'prompt') {
    assert.ok(message.includes('JSON'))
    reply({disposition:'started'})
    if (agent) {
      send({type:'extension_ui_request',method:'confirm',title:'Madang Pi',id:'tool',message:'example'})
      continue
    }
    if (message.startsWith('wait')) continue
    const stopReason = message.startsWith('fail') ? 'error' : 'stop'
    send({type:'agent_end', messages:[{role:'assistant',stopReason}]})
  } else if (type === 'get_last_assistant_text') {
    reply({text:JSON.stringify({state:'DONE',body:args.includes('--session') ? 'second' : 'first',operation:{kind:'none'}})})
  }
}
`

test('Pi agent verifies the extension before prompting and forwards one call, full access uses built-in tools directly', async t => {
  const ctx = await fixtures(t)
  for (const scenario of ['allow','deny','missing','access']) {
    await writeFile(ctx.profile.executable,mockPi.replace("const scenario = 'read'", "const scenario = '"+scenario+"'"))
    const requests = []
    const result = await runProvider({...ctx,executionMode:scenario === 'access' ? 'access' : 'agent',
      config:{permission:'access'},approveTool:async text=>{requests.push(text);return scenario === 'allow'}})
    assert.equal(result.state,['allow','access'].includes(scenario) ? 'DONE' : 'BLOCKED')
    assert.deepEqual(requests,['allow','deny'].includes(scenario) ? ['Pi\nexample'] : [])
  }
})

test('Pi auto-accepts only verified built-in file writes and edits under the launch project',async t=>{
  const {profile} = await fixtures(t)
  const root = await realpath(profile.cwd)
  t.mock.method(process,'cwd',()=>root)
  let gate, asks=0
  const tools = ['write','edit'].map(name=>({name,sourceInfo:{source:'builtin',path:'builtin:'+name}}))
  registerPiGate({on:(_,f)=>{gate=f},registerCommand:()=>{},getAllTools:()=>tools})
  const call = (toolName,path,cwd=root)=>gate({toolName,input:{path}},
    {cwd,hasUI:true,ui:{confirm:async()=>{asks++;return false}}})
  await mkdir(join(root,'src'))
  await writeFile(join(root,'src','main.js'),'hello')
  for(const path of ['src/main.js','@src/main.js',join(root,'src','main.js')]){
    for(const tool of ['edit','write']) assert.equal(await call(tool,path),undefined)
  }
  for(const path of ['new.md','src/new.js','new/sub/new.js']) assert.equal(await call('write',path),undefined)
  assert.equal(asks,0)
  const external = join(root,'..','workspace-other')
  await mkdir(external)
  await writeFile(join(external,'original'),'keep')
  await link(join(external,'original'),join(root,'alias'))
  await symlink(external,join(root,'outside'),'junction')
  await symlink(join(root,'src'),join(root,'inside'),'junction')
  await symlink(join(root,'missing'),join(root,'dangling'),'junction')
  const paths = ['../other',join(external,'new'),'.','src','alias','outside/original','outside/new/sub',
    'inside/main.js','dangling/file','@../other','~/new','file:///tmp/file','a\u00a0b','',null]
  if(process.platform==='win32') paths.push('/c/users/test','C:other','\\\\host\\share','NUL.txt','dir.\\file','file:stream')
  for(const path of paths) assert.equal((await call('write',path)).block,true,String(path))
  assert.equal((await call('edit','new.md')).block,true)
  assert.equal((await call('write','new.md',external)).block,true)
  assert.equal((await call('bash','src/main.js')).block,true)
  tools[0].sourceInfo.source='extension'
  assert.equal((await call('write','new.md')).block,true)
  assert.equal(asks,paths.length+4)
})

test('Pi extension asks for unverified mutations and blocks unknown tools or a missing UI',async()=>{
  let gate
  registerPiGate({on:(name,f)=>{assert.equal(name,'tool_call');gate=f},registerCommand:()=>{}})
  let count=0
  const ctx={hasUI:true,ui:{confirm:async()=>++count===1}}
  for(const toolName of ['read','grep','find','ls'])assert.equal(await gate({toolName},ctx),undefined)
  assert.equal(await gate({toolName:'edit'},ctx),undefined)
  for(const toolName of ['bash','write','unknown'])assert.equal((await gate({toolName},ctx)).block,true)
  assert.equal((await gate({toolName:'write'},{hasUI:false})).block,true)
  assert.equal(count,3)
})

test('Pi discovery deduplicates, filters and limits automatic results, preserving manual choices', async t => {
  const {profile} = await fixtures(t)
  await writeFile(profile.executable,mockPi)
  const data = await listModels({...profile,models:['manual','test/0']})
  assert.equal(data.models.length,64)
  assert.deepEqual(data.models.slice(0,4),['test/one','manual','test/0','test/1'])
  assert.equal(data.defaultModel,'test/79')
  assert.ok(data.models.includes('test/79'))
  assert.equal(data.discovered,true)
  assert.deepEqual(data.modelEfforts['test/0'],['off'])
  assert.deepEqual(data.modelEfforts['test/1'],['minimal','low','medium','high','xhigh'])
  assert.equal(Object.hasOwn(data.modelEfforts,'manual'),false)
})

test('manual overrides beat discovery, explicit [] is preserved and manual-only skips the CLI', async t => {
  const {profile} = await fixtures(t)
  await writeFile(profile.executable,mockPi)
  const p = {...profile,models:['test/0','test/1'],modelEfforts:{'test/0':['high'],'test/1':[]}}
  const data = await listModels(p)
  assert.equal(data.discovered,true)
  assert.deepEqual(data.modelEfforts['test/0'],['high'])
  assert.deepEqual(data.modelEfforts['test/1'],[])
  const manual = await listModels({...p,manualOnly:true})
  assert.deepEqual(manual,{models:['test/one','test/0','test/1'],efforts:providerEfforts('pi'),modelEfforts:p.modelEfforts,discovered:false})
})

test('stopping the host cancels in-flight discovery and retains locally entered models', async t => {
  const {profile} = await fixtures(t)
  await writeFile(profile.executable, 'process.stdin.resume()')
  const controller = new AbortController()
  const result = listModels({...profile,models:['manual']},{signal:controller.signal})
  controller.abort()
  assert.deepEqual((await result).models,['test/one','manual'])
})

test('Pi uses local home, reduced environment and read-only tools, then resumes the recorded session', async t => {
  const ctx = await fixtures(t)
  await writeFile(ctx.profile.executable,mockPi)
  const old = process.env.MADANG_TEST_PRIVATE
  process.env.MADANG_TEST_PRIVATE = 'local-only'
  try {
    const sessions = []
    const first = await runProvider({...ctx,onSession:id => sessions.push(id)})
    assert.deepEqual(first,{state:'DONE',body:'first',sessionId:sid,operation:{kind:'none'}})
    assert.deepEqual(sessions,[sid])
    const second = await runProvider({...ctx,sessionId:sid,resume:true})
    assert.equal(second.body,'second')
  } finally {
    if (old === undefined) delete process.env.MADANG_TEST_PRIVATE
    else process.env.MADANG_TEST_PRIVATE = old
  }
})

// Records each launch's arguments. The model and level come from the launch
// options, else from the defaults below, as Pi reports them in get_state.
const reportingPi = (defaultModel, defaultLevel) => String.raw`
import {createInterface} from 'node:readline'
import {appendFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
const send = value => console.log(JSON.stringify(value))
const args = process.argv.slice(2)
const value = key => args.includes(key) ? args[args.indexOf(key)+1] : undefined
appendFileSync(join(dirname(fileURLToPath(import.meta.url)),'launches.jsonl'),JSON.stringify(args)+'\n')
const [provider,...rest] = (value('--model') ?? '${defaultModel}').split('/')
const sid = 'abc12345-1234-1234-1234-123456789abc'
const assistant = (stopReason,content) => send({type:'message_end',message:{role:'assistant',stopReason,content}})
const call = {type:'toolCall',id:'call-1',name:'read',arguments:{path:'README.md'}}
for await (const line of createInterface({input:process.stdin})) {
  const {type,id,message} = JSON.parse(line)
  const reply = data => send({type:'response',success:true,id,data})
  if (type === 'get_available_models') reply({models:[{provider:'test',id:'one'}]})
  else if (type === 'get_state') {
    if (args.includes('--no-session')) { reply({model:{provider:'test',id:'one'}}); continue }
    reply({sessionId:sid,model:{provider,id:rest.join('/')},thinkingLevel:value('--thinking') ?? '${defaultLevel}'})
  } else if (type === 'prompt') {
    if (!message.includes('Return only one JSON object matching this schema:') || message.includes('# Pi host rules')) process.exit(3)
    reply({disposition:'started'})
    send({type:'message_end',message:{role:'user',content:[{type:'text',text:'user text'}]}})
    assistant('toolUse',[{type:'thinking',thinking:'private thought'},{type:'text',text:' 설정 파일을 확인합니다. '},call])
    send({type:'tool_execution_start',toolCallId:'call-1',toolName:'read',args:{}})
    send({type:'message_end',message:{role:'toolResult',toolCallId:'call-1',content:[{type:'text',text:'tool output'}]}})
    assistant('toolUse',[{type:'text',text:'설정 파일을 확인합니다.'},call])
    assistant('toolUse',[call])
    assistant('toolUse',[{type:'text',text:'no tool call'}])
    assistant('stop',[{type:'text',text:'{"state":"DONE","body":"final"}'}])
    send({type:'agent_end',messages:[{role:'assistant',stopReason:'stop'}]})
    assistant('toolUse',[{type:'text',text:'late'},call])
  } else if (type === 'get_last_assistant_text') reply({text:JSON.stringify({state:'DONE',body:'final'})})
}
`

const launches = async profile =>
  (await readFile(join(profile.executable,'..','launches.jsonl'),'utf8')).trim().split('\n').map(x => JSON.parse(x))
const option = (args, key) => args.includes(key) ? args[args.indexOf(key)+1] : undefined

test('Pi forwards only tool-call text from its own run as public reports, never thinking, tool output or the result', async t => {
  const ctx = await fixtures(t)
  await writeFile(ctx.profile.executable,reportingPi('test/one','high'))
  const progress = []
  const result = await runProvider({...ctx,onProgress:(text,options) => progress.push([text,options?.kind ?? 'status'])})
  assert.equal(result.body,'final')
  assert.deepEqual(progress,[['설정 파일을 확인합니다.','report'],['Pi 파일 확인 중','status']])
})

test('local Pi keeps its own prompt and starts once even for a matching Ilson model', async t => {
  for (const model of ['openai/gpt-6.2-astra','openai/gpt-6.3-astra','']) {
    const ctx = await fixtures(t)
    await writeFile(ctx.profile.executable,reportingPi('openai/gpt-6.3-astra','high'))
    const result = await runProvider({...ctx,profile:{...ctx.profile,model,effort:''}})
    assert.equal(result.state,'DONE')
    const runs = await launches(ctx.profile)
    assert.equal(runs.length,1)
    const [args] = runs
    for (const flag of ['--system-prompt','--append-system-prompt','--thinking']) assert.ok(!args.includes(flag))
    assert.equal(args.includes('--model'),Boolean(model))
    assert.equal(option(args,'--tools'),'read,grep,find,ls')
  }
})

test('mismatched model, disabled tool, invalid resume and failed turns never return a previous result', async t => {
  const ctx = await fixtures(t)
  await writeFile(ctx.profile.executable,mockPi)
  const logs = []
  for (const patch of [{profile:{...ctx.profile,model:'test/other'}},{profile:{...ctx.profile,enabled:false}},
    {resume:true,sessionId:'--unsafe'},{prompt:'fail'}]) {
    const r = await runProvider({...ctx,...patch,log:(...args) => logs.push(args)})
    assert.equal(r.state,'BLOCKED')
    assert.equal(r.body.includes(ctx.profile.home),false)
  }
  // The owner reads one sentence for all of these. The log of the PC tells them apart.
  assert.deepEqual(logs,['protocol','profile','profile','protocol'].map(reason => ['agent-failed',{host:'pi',reason}]))
})

test('timeouts and cancellations settle without a successful result', async t => {
  const ctx = await fixtures(t)
  await writeFile(ctx.profile.executable,mockPi)
  assert.equal((await runProvider({...ctx,prompt:'wait',timeoutMs:150})).state,'BLOCKED')
  const control = new AbortController()
  const running = runProvider({...ctx,prompt:'wait',signal:control.signal,onSession:() => control.abort()})
  assert.deepEqual(await running,{interrupted:true})
  assert.deepEqual(await runProvider({...ctx,signal:control.signal}),{interrupted:true})
})

const mockAgy = String.raw`
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {readdirSync,writeFileSync} from 'node:fs'
const send = data => console.log(JSON.stringify({jsonrpc:'2.0',...data}))
const sid = 'abc12345-1234-1234-1234-123456789abc'
const args = process.argv.slice(2)
const scenario = process.env.AG_TEST || 'read'
assert.equal(args.includes('--sandbox'),scenario !== 'access')
assert.equal(args.includes('--dangerously-skip-permissions'),scenario === 'access')
assert.equal(args.includes('--include-default-customizations=false'),scenario === 'read')
assert.ok(args.includes('--disable-telemetry'))
assert.ok(args.includes('--app-data-dir'))
let config = {}, turn
for await (const line of createInterface({input:process.stdin})) {
  const {method,params,id,result,error} = JSON.parse(line)
  if (method === 'initialize') send({id,result:{protocolVersion:1}})
  else if (method === 'session/new' || method === 'session/load') {
    assert.deepEqual(params.mcpServers,[])
    assert.equal(params.cwd,process.cwd())
    if (scenario === 'read') {
      assert.deepEqual(readdirSync('.'),['readme.md'])
      writeFileSync('readme.md','temporary')
    } else assert.equal(params.cwd,process.env.AG_ROOT)
    if (method === 'session/load') assert.equal(params.sessionId,sid)
    send({id,result:{sessionId:sid}})
  } else if (method === 'session/set_config_option') {
    config[params.configId] = params.value
    send({id,result:{configOptions:[{id:params.configId,currentValue:params.value}]}})
  } else if (method === 'session/prompt') {
    assert.deepEqual(config,{mode:scenario==='read'?'plan':'auto',model:'test-model',thought_level:'high'})
    turn = id
    const options=[{kind:'allow_always',optionId:'always'}]
    if(scenario!=='always') options.push({kind:'allow_once',optionId:'once'})
    send({id:88,method:'session/request_permission',params:{sessionId:sid,options,
      toolCall:{toolCallId:'call',title:'Example',rawInput:{command:'example'}}}})
  } else if (id === 88) {
    if (scenario==='allow') assert.deepEqual(result.outcome,{outcome:'selected',optionId:'once'})
    else assert.equal(result.outcome.outcome,'cancelled')
    send({id:89,method:'fs/write_text_file',params:{}})
  } else if (id === 89) {
    assert.equal(error.code,-32601)
    const update = data => send({method:'session/update',params:{sessionId:sid,update:data}})
    const say = text => update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}})
    say('I will read the file first.')
    update({sessionUpdate:'tool_call',toolCallId:'call-2',title:'Read'})
    say('{"state":"DONE",')
    say('"body":"ok"}')
    if (scenario==='access') update({sessionUpdate:'tool_call',toolCallId:'call-3',title:'Clean up'})
    send({id:turn,result:{stopReason:'end_turn'}})
  }
}
`

test('custom Antigravity discovery asks each model for its own levels without starting a turn', async t => {
  const {profile} = await fixtures(t)
  await writeFile(profile.executable, String.raw`
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
const ids = ['neon','carbon','orchestrator']
assert.ok(process.argv.includes('--app-data-dir'))
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line)
  assert.ok(['initialize','session/new','session/set_config_option'].includes(method))
  const result = {sessionId:'test-session',configOptions:[]}
  if (method !== 'initialize') {
    const model = params.value || ids[0]
    const levels = model === 'neon' ? ['xhigh','high'] : ['low','medium','high']
    result.configOptions.push({id:'model',currentValue:model,options:ids.map(value => ({value}))})
    if (model !== 'orchestrator') result.configOptions.push({id:'thought_level',options:levels.map(value => ({value}))})
  }
  console.log(JSON.stringify({id,result}))
}
`)
  const cmd = {file:process.execPath,args:[profile.executable],homeArgs:['--gemini-dir','.','--app-data-dir','.'],
    cwd:profile.cwd,env:childEnv(),timeoutMs:5000 * PATIENCE}
  const p = validateProvider({...base,host:'agy',home:profile.home})
  const data = mergeModels(p,await agySession(p,cmd))
  assert.equal(data.defaultModel,'neon')
  assert.deepEqual(data.modelEfforts,{neon:['high','xhigh'],carbon:['low','medium','high'],orchestrator:[]})
})

test('Antigravity uses the project for auto, grants only allow_once, and keeps the project on exit', async t => {
  const ctx=await fixtures(t)
  const {cwd,home,executable}=ctx.profile
  await writeFile(executable,mockAgy)
  await writeFile(join(cwd,'keep'),'original')
  const p={host:'agy',model:'test-model',effort:'high',args:['--disable-telemetry'],home}
  for(const scenario of ['allow','deny','always','access']){
    const cmd={file:process.execPath,args:[executable],homeArgs:['--app-data-dir','.'],cwd,
      env:{...childEnv(),AG_TEST:scenario,AG_ROOT:cwd},timeoutMs:5000 * PATIENCE}
    const requests=[]
    const result=await agySession(p,cmd,{...ctx,executionMode:scenario==='access'?'access':'agent',
      approveTool:async text=>{requests.push(text);return scenario==='allow'}})
    assert.equal(requests.length,['allow','deny'].includes(scenario)?1:0)
    assert.equal(!!result.denied,scenario!=='allow')
    assert.equal(result.text,'{"state":"DONE","body":"ok"}')
    assert.equal(await readFile(join(cwd,'keep'),'utf8'),'original')
  }
})

test('Antigravity uses an isolated source copy, plan mode, selected model, denied requests and a resumable ID', async t => {
  const ctx = await fixtures(t)
  const {cwd,home,executable} = ctx.profile
  await writeFile(executable,mockAgy)
  await writeFile(join(cwd,'readme.md'),'original')
  for (const name of ['.env','credentials.txt','password.md','settings.json','.hidden.txt']) await writeFile(join(cwd,name),'skip')
  await mkdir(join(cwd,'node_modules'))
  await writeFile(join(cwd,'node_modules','skip.js'),'skip')
  const provider = {host:'agy',model:'test-model',effort:'high',args:['--disable-telemetry'],home}
  const cmd = {file:process.execPath,args:[executable],homeArgs:['--gemini-dir','.','--app-data-dir','.'],cwd,env:childEnv(),timeoutMs:5000 * PATIENCE}
  const result = await agySession(provider,cmd,ctx)
  assert.deepEqual(result,{sessionId:sid,text:'{"state":"DONE","body":"ok"}'})
  assert.deepEqual(await agySession(provider,cmd,{...ctx,sessionId:sid,resume:true}),result)
  assert.equal(await readFile(join(cwd,'readme.md'),'utf8'),'original')
})
