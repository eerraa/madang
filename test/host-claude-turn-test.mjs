import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {childEnv} from '../device/process.mjs'
import {DEVELOPMENT_SCHEMA, RESULT_SCHEMA} from '../device/task.mjs'
import {claudeTurn} from '../host/claude-turn.mjs'
import {turnErrors} from '../host/providers.mjs'
import {PATIENCE} from './patience.mjs'

// A real child with a bidirectional stdin/stdout protocol. No Claude
// installation, account or network is required.
const mock = String.raw`
import {createInterface} from 'node:readline'
import {writeFileSync} from 'node:fs'
const args = process.argv.slice(2)
const flag = key => args.includes(key) ? args[args.indexOf(key) + 1] : null
const id = flag('--session-id') || flag('--resume')
const mode = process.env.SCENARIO
const send = message => console.log(JSON.stringify(message))
const trace = {args, cwd:process.cwd(), home:process.env.CLAUDE_CONFIG_DIR, input:[]}
for await (const line of createInterface({input:process.stdin})) {
  const m = JSON.parse(line)
  trace.input.push(m)
  writeFileSync('trace.json', JSON.stringify(trace))
  if (m.type === 'control_request') {
    if (mode === 'hang' || m.request.subtype === 'interrupt') continue
    const response = {subtype:mode === 'init_error' ? 'error' : 'success',request_id:m.request_id,response:{}}
    send({type:'control_response',response})
    continue
  }
  if (m.type === 'user') {
    send({type:'system',subtype:'init',session_id:id,model:'main',cwd:'secret',permissionMode:flag('--permission-mode')})
    if (mode === 'hold') continue
    send({type:'stream_event',event:{type:'content_block_start',content_block:{type:'thinking',thinking:'secret'}}})
    send({type:'assistant',message:{model:'main',content:[{type:'text',text:'secret'}],
      usage:{input_tokens:30,output_tokens:2,cache_read_input_tokens:3,cache_creation_input_tokens:5}}})
    send({type:'assistant',parent_tool_use_id:'sub',message:{model:'side',usage:{input_tokens:1000,output_tokens:100}}})
    send({type:'control_request',request_id:'tool',request:{subtype:'can_use_tool',tool_name:'Edit',input:{file_path:'secret'}}})
    continue
  }
  if (m.type === 'control_response' && m.response.request_id === 'tool') {
    send({type:'control_request',request_id:'other',request:{subtype:'unknown'}})
    continue
  }
  if (m.type === 'control_response' && m.response.request_id === 'other') {
    if (mode === 'closed') process.exit(1)
    const out = {type:'result',subtype:'success',is_error:false,session_id:id,
      usage:{input_tokens:80,output_tokens:10,cache_read_input_tokens:4,cache_creation_input_tokens:6},
      modelUsage:{side:{contextWindow:1000},main:{contextWindow:200000}},
      result:'ignored',structured_output:{state:'DONE',body:'완료'}}
    if (mode === 'wrong_id') out.session_id = flag('--resume') || 'unexpected'
    if (mode === 'error') out.is_error = true
    if (mode === 'budget') out.subtype = 'error_max_budget_usd'
    if (mode?.startsWith('api:')) {
      for (const error of mode.slice(4).split(',')) send({type:'assistant',...(error && {error}),message:{content:[{type:'text',text:'secret'}]}})
      out.is_error = true
    }
    if (mode === 'plain') {
      out.result = JSON.stringify(out.structured_output)
      delete out.structured_output
      out.usage = {input_tokens:-3,output_tokens:'5',cache_read_input_tokens:1e22}
      delete out.modelUsage
    }
    send(out)
  }
}
`

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'madang-claude-test-'))
  t.after(() => rm(root,{recursive:true,force:true,maxRetries:5}))
  const cwd = join(root,'workspace'), home = join(root,'도구 home'), script = join(root,'fake cli.mjs')
  await Promise.all([mkdir(cwd),mkdir(home),writeFile(script,mock)])
  await writeFile(join(home,'settings.json'),'{}')
  const sessions = [], progress = []
  const profile = {args:['--max-budget-usd','0.25'],model:'opus',effort:'high'}
  const cmd = {file:process.execPath,args:[script],cwd,env:{...childEnv(),CLAUDE_CONFIG_DIR:home},timeoutMs:5000 * PATIENCE}
  const ctx = {prompt:'secret\n한 줄 더\n{"type":"control_request"}', onSession:id => sessions.push(id), onProgress:s => progress.push(s)}
  return {sessions, progress, profile, cmd, ctx, home, cwd,
    run:() => claudeTurn(profile,cmd,ctx), trace:async () => JSON.parse(await readFile(join(cwd,'trace.json'),'utf8'))}
}
const flag = (args,name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined

test('Claude native modes select auto or full access and approve only the exact tool input', async t => {
  for (const executionMode of ['agent','access']) {
    const f=await fixture(t), requests=[]
    Object.assign(f.ctx,{executionMode,approveTool:async text=>{requests.push(text);return true}})
    await f.run()
    const {args,input}=await f.trace()
    assert.equal(flag(args,'--permission-mode'),executionMode==='agent'?'auto':'bypassPermissions')
    assert.ok(!args.includes('--restricted') && !args.includes('--allowedTools'))
    assert.equal(flag(args,'--setting-sources'),'user')
    assert.ok(!args.includes('--strict-mcp-config') && !args.includes('--no-chrome'))
    const tool=input.find(x=>x.response?.request_id==='tool').response.response
    if (executionMode==='agent') {
      assert.equal(requests.length,1)
      assert.deepEqual(tool,{behavior:'allow',updatedInput:{file_path:'secret'}})
    } else {
      assert.equal(requests.length,0)
      assert.equal(tool.behavior,'deny')
    }
  }
})

test('stream-json exchanges one user input, enforces read-only restrictions and reports token usage', async t => {
  const f = await fixture(t)
  const out = await f.run()
  const {args,cwd,home,input} = await f.trace()
  assert.equal(cwd,f.cwd)
  assert.equal(home,f.home)
  assert.deepEqual(f.sessions,[out.sessionId])
  assert.equal(flag(args,'--session-id'),out.sessionId)
  assert.ok(!args.includes('--resume') && !args.includes('--settings') && !args.includes('--bare'))
  for (const option of ['-p','--verbose','--restricted','--strict-mcp-config','--no-chrome','--disable-slash-commands'])
    assert.ok(args.includes(option), option)
  for (const [name,value] of Object.entries({
    '--output-format':'stream-json','--input-format':'stream-json','--tools':'Read,Grep,Glob',
    '--allowedTools':'Read,Grep,Glob','--permission-mode':'dontAsk','--permission-prompts':'none',
    '--model':'opus','--effort':'high','--max-budget-usd':'0.25',
  })) assert.equal(flag(args,name),value)
  assert.deepEqual(JSON.parse(flag(args,'--json-schema')),RESULT_SCHEMA)
  assert.ok(!JSON.stringify(args).includes('secret'))
  assert.deepEqual(input.map(m => m.type), ['control_request','user','control_response','control_response'])
  assert.equal(input[0].request.subtype,'initialize')
  assert.deepEqual(input[1], {type:'user',session_id:out.sessionId,parent_tool_use_id:null,message:{role:'user',content:f.ctx.prompt}})
  assert.equal(input[2].response.response.behavior,'deny')
  assert.equal(input[3].response.subtype,'error')
  assert.ok(f.progress.length >= 2)
  assert.ok(!JSON.stringify(f.progress).includes('secret'))
  assert.deepEqual(JSON.parse(out.text),{state:'DONE',body:'완료'})
  assert.deepEqual(out.usage,{input:90, output:10, cached:4, cacheWrite:6, context:40, window:200000})
})

test('resume retains the original session, schema, local home and optional settings', async t => {
  const f = await fixture(t)
  const sessionId = randomUUID()
  Object.assign(f.ctx,{sessionId,resume:true,config:{userProviders:true},schema:DEVELOPMENT_SCHEMA})
  f.cmd.env.SCENARIO = 'plain'
  const out = await f.run()
  const {args} = await f.trace()
  assert.equal(out.sessionId,sessionId)
  assert.deepEqual(f.sessions,[sessionId],'the conversation is open')
  assert.equal(flag(args,'--resume'),sessionId)
  assert.ok(!args.includes('--session-id') && !args.includes('--fork-session'))
  assert.ok(args.includes('--bare'))
  assert.equal(flag(args,'--settings'),join(f.home,'settings.json'))
  assert.deepEqual(JSON.parse(flag(args,'--json-schema')),DEVELOPMENT_SCHEMA)
  assert.deepEqual(JSON.parse(out.text),{state:'DONE',body:'완료'})
  assert.deepEqual(out.usage,{context:40})
})

test('a fork uses a distinct session and never accepts a result for the parent', async t => {
  const f = await fixture(t)
  f.ctx.forkFrom = randomUUID()
  f.ctx.sessionId = randomUUID()
  const out = await f.run()
  const {args} = await f.trace()
  assert.ok(args.includes('--fork-session'))
  assert.equal(flag(args,'--resume'),f.ctx.forkFrom)
  assert.equal(flag(args,'--session-id'),f.ctx.sessionId)
  assert.equal(out.sessionId,f.ctx.sessionId)
  f.cmd.env.SCENARIO = 'wrong_id'
  await assert.rejects(f.run(), /protocol/)
  f.ctx.sessionId = f.ctx.forkFrom
  await assert.rejects(f.run(), /session/)
  f.ctx.forkFrom = '--invalid'
  await assert.rejects(f.run(), /session/)
  delete f.ctx.forkFrom
  delete f.ctx.sessionId
  f.ctx.resume = true
  await assert.rejects(f.run(), /session/)
})

test('errors and partial assistant content never become completed model turns', async t => {
  const f = await fixture(t)
  for (const mode of ['init_error','wrong_id','error','budget','closed']) {
    f.cmd.env.SCENARIO = mode
    await assert.rejects(f.run(),{message:['budget','closed'].includes(mode) ? mode : 'protocol'})
    if (mode === 'init_error') assert.equal((await f.trace()).input.length,1)
  }
  // Claude Code names what the API refused it for in its last message. One that it got over is not the reason.
  for (const [errors,message] of [['rate_limit','rate_limit'],['rate_limit,','protocol']]) {
    f.cmd.env.SCENARIO = 'api:' + errors
    await assert.rejects(f.run(),{message},errors)
  }
  // Where the owner has to do something else, they are told so.
  for (const name of ['budget','authentication_failed','rate_limit','billing_error','account_on_hold','model_not_found','server_error'])
    assert.match(turnErrors[name] ?? '',/^.*[가-힣].*\n[^가-힣\n]+$/,name)
})

test('the same transport obeys timeout and cancellation', async t => {
  const f = await fixture(t)
  f.cmd.env.SCENARIO = 'hang'
  f.cmd.timeoutMs = 120
  await assert.rejects(f.run(), /timeout/)
  f.cmd.timeoutMs = 4000 * PATIENCE
  const controller = new AbortController()
  f.cmd.signal = controller.signal
  f.cmd.env.SCENARIO = 'hold'
  f.ctx.onProgress = () => controller.abort()
  const running = f.run()
  await assert.rejects(running, /aborted/)
  assert.equal((await f.trace()).input.at(-1).request.subtype,'interrupt')
  await assert.rejects(f.run(), /aborted/)
})
