import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {childEnv} from '../device/process.mjs'
import {parseResult} from '../device/task.mjs'
import {claudeTurn} from '../host/claude-turn.mjs'
import {codexTurn} from '../host/codex-turn.mjs'
import * as providers from '../host/providers.mjs'
import {startHost} from '../host/runtime.mjs'
import {PATIENCE} from './patience.mjs'

// End-to-end local session continuity: Host runtime -> room journal -> provider
// turn code -> a real child CLI process. Each mock CLI keeps its sessions in its
// own disposable home, so a resumed session proves that the CLI process saw the
// same session id after a full Host restart. No account, model or network is used.

// Synthetic, deterministic token model shared by the mock CLIs: every earlier
// turn of a session is a 100-token cached prefix, each turn adds 70 new input
// tokens and 20 output tokens. Fresh sessions therefore read nothing from cache.
const store = String.raw`
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
export function open(home) {
  const file = join(home,'sessions.json')
  let data = {}
  try { data = JSON.parse(readFileSync(file,'utf8')) } catch {}
  return {data, save: () => writeFileSync(file, JSON.stringify(data))}
}
export function turn(s, id, prompt) {
  const tag = /TAG:([a-z0-9]+)/.exec(prompt)?.[1] ?? '?'
  const prior = s.data[id].history.length
  s.data[id].history.push(tag)
  s.data[id].pids.push(process.pid)
  s.data[id].cwds.push(process.cwd())
  s.data[id].prompt = prompt
  s.save()
  const body = JSON.stringify({session:id, history:s.data[id].history, parent:s.data[id].parent ?? null})
  return {prior, text:JSON.stringify({state:'DONE', body})}
}
export const create = (s, id, parent) => {
  if (s.data[id]) throw Error('duplicate session')
  s.data[id] = {history:parent ? [...s.data[parent].history] : [], parent:parent ?? null, pids:[], cwds:[]}
}
`

const claudeCli = String.raw`
import {createInterface} from 'node:readline'
import {open, turn, create} from './store.mjs'
const args = process.argv.slice(2)
const flag = k => args.includes(k) ? args[args.indexOf(k)+1] : null
const s = open(process.env.CLAUDE_CONFIG_DIR)
let id
if (args.includes('--fork-session')) { id = flag('--session-id'); create(s, id, flag('--resume')) }
else if (flag('--resume')) { id = flag('--resume'); if (!s.data[id]) process.exit(3) }
else { id = flag('--session-id'); create(s, id) }
const send = m => console.log(JSON.stringify(m))
for await (const line of createInterface({input:process.stdin})) {
  const m = JSON.parse(line)
  if (m.type === 'control_request') {
    send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}})
  } else if (m.type === 'user') {
    const {prior, text} = turn(s, id, m.message.content)
    const usage = {input_tokens:10, cache_read_input_tokens:100*prior, cache_creation_input_tokens:60, output_tokens:20}
    send({type:'system',subtype:'init',session_id:id,model:'mock-model'})
    send({type:'assistant',message:{model:'mock-model',content:[{type:'text',text}],usage}})
    send({type:'result',subtype:'success',is_error:false,session_id:id,usage,
      modelUsage:{'mock-model':{contextWindow:200000}},structured_output:JSON.parse(text)})
  }
}
`

const codexCli = String.raw`
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
import {open, turn, create} from './store.mjs'
const args = process.argv.slice(2)
const send = m => console.log(JSON.stringify(m))
if (args.includes('mcp')) { send([]); process.exit(0) }
const s = open(process.env.CODEX_HOME)
let threadId, n = 0
for await (const line of createInterface({input:process.stdin})) {
  const {id, method, params} = JSON.parse(line)
  if (method === 'initialize') send({id,result:{}})
  else if (method === 'config/read') send({id,result:{config:{sandbox_mode:'read-only',approval_policy:'never',
    web_search:'disabled',windows:{sandbox:'unelevated'},mcp_servers:{}}}})
  else if (method?.startsWith('thread/')) {
    let forkedFromId
    if (method === 'thread/start') create(s, threadId = randomUUID())
    else if (method === 'thread/fork') { create(s, threadId = randomUUID(), params.threadId); forkedFromId = params.threadId }
    else if (!s.data[threadId = params.threadId]) { send({id,error:{code:1,message:'no thread'}}); continue }
    if (method !== 'thread/resume') s.data[threadId].total ??= {...(s.data[forkedFromId]?.total ?? {})}
    send({id,result:{thread:{id:threadId,...(forkedFromId && {forkedFromId})},approvalPolicy:'never',
      sandbox:{type:'readOnly',networkAccess:false},cwd:params.cwd}})
  } else if (method === 'turn/start') {
    const turnId = 'turn-' + (++n)
    send({id,result:{turn:{id:turnId}}})
    const {prior, text} = turn(s, threadId, params.input[0].text)
    const last = {inputTokens:70+100*prior, cachedInputTokens:100*prior, outputTokens:20, totalTokens:90+100*prior}
    const t = s.data[threadId].total ??= {}
    for (const k of ['inputTokens','cachedInputTokens','outputTokens']) t[k] = (t[k] ?? 0) + last[k]
    s.save()
    const event = (method, p) => send({method,params:{threadId,turnId,...p}})
    event('thread/tokenUsage/updated',{tokenUsage:{total:t,last,modelContextWindow:400000}})
    event('item/completed',{item:{type:'agentMessage',phase:'final_answer',text}})
    event('turn/completed',{turn:{id:turnId,status:'completed',items:[]}})
  }
}
`

const piCli = String.raw`
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
import {open, turn, create} from './store.mjs'
const args = process.argv.slice(2)
const send = m => console.log(JSON.stringify(m))
const s = open(process.env.PI_CODING_AGENT_DIR)
let sid = args.includes('--session') ? args[args.indexOf('--session')+1] : null
let text
for await (const line of createInterface({input:process.stdin})) {
  const {type, id, message} = JSON.parse(line)
  const reply = data => send({type:'response',success:true,id,data})
  if (type === 'get_state') {
    if (sid && !s.data[sid]) { send({type:'response',success:false,id}); continue }
    if (!sid) create(s, sid = randomUUID())
    reply({sessionId:sid,model:{provider:'mock',id:'local'},thinkingLevel:'off'})
  } else if (type === 'prompt') {
    reply({disposition:'started'})
    text = turn(s, sid, message).text
    send({type:'agent_end',messages:[{role:'assistant',stopReason:'stop'}]})
  } else if (type === 'get_last_assistant_text') reply({text})
}
`

const homeKeys = {claude:'CLAUDE_CONFIG_DIR', codex:'CODEX_HOME'}

async function until(predicate, what) {
  for (let i = 0; i < 500 * PATIENCE; i++) {
    if (predicate()) return
    await delay(10)
  }
  assert.fail('Timed out waiting for ' + what)
}

function fixture(t, providerList, {mockRun = false} = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'madang-local-session-'))
  t.after(async () => {
    await f.host?.stop()
    rmSync(temp, {force:true, recursive:true, maxRetries:5})
  })
  const root = join(temp, 'root'), state = join(temp, 'state'), bin = join(temp, 'bin')
  for (const dir of [join(root, 'a', '.git'), bin]) mkdirSync(dir, {recursive:true})
  writeFileSync(join(bin, 'store.mjs'), store)
  const scripts = {claude:join(bin, 'claude.mjs'), codex:join(bin, 'codex.mjs'), pi:join(bin, 'pi.mjs')}
  writeFileSync(scripts.claude, claudeCli)
  writeFileSync(scripts.codex, codexCli)
  writeFileSync(scripts.pi, piCli)
  const list = providerList.map(host => {
    const home = join(temp, host + '-home')
    mkdirSync(home)
    return {id:host, name:host, host, home, enabled:true, manualOnly:true, args:[],
      // runProvider resolves a Windows .exe for Claude Code and Codex. Pi accepts
      // a JS entry point, so it runs the unmodified runProvider end to end.
      executable:host === 'pi' ? scripts.pi : process.execPath}
  })
  const config = {origin:'https://example.org', token:'A'.repeat(43), hostId:'host', name:'Local',
    roots:[root], providers:list, permission:'read',pcWorkspace:false,discoverGit:true, userProviders:true}
  const f = {temp, root, state, list, config, events:[], queue:[], rooms:[], runs:[],
    store: host => JSON.parse(readFileSync(join(temp, host + '-home', 'sessions.json'), 'utf8')),
    async fetch(url, init) {
      const b = JSON.parse(init.body)
      if (url.pathname === '/device/v1/sync') {
        if (b.catalog) f.catalog = b.catalog
        return Response.json({ok:true, rooms:f.rooms, pending:f.queue.map(r => r.job), cancelled:[], needCatalog:false})
      }
      if (url.pathname === '/device/v1/claim') {
        const tasks = f.queue.filter(r => r.job === b.job)
        f.queue = f.queue.filter(r => r.job !== b.job)
        return Response.json({ok:true, tasks})
      }
      f.events.push(b)
      return Response.json({ok:true})
    },
    api: {...providers},
    start: async () => {
      f.host = await startHost(config, state, () => {}, {providers:f.api, fetch:f.fetch})
      await until(() => f.catalog, 'catalog')
      return f.host
    },
    room(job) {
      const projectId = f.catalog.projects.find(p => p.name === 'a').id
      f.rooms.push({job, projectId, bindings:list.map(p => ({id:'t-' + p.id, providerId:p.id}))})
    },
    // Send one task and return its final event.
    async send(job, id, host, tag, more = {}) {
      f.queue.push({job, id, target:'t-' + host, instruction:id, kind:'INSTRUCTION', mode:'read',
        expiresAt:Date.now() + 60000, body:'Synthetic check TAG:' + tag, ...more})
      await f.host.refresh()
      const mine = e => e.job === job && e.id === id && ['DONE','BLOCKED','QUESTION'].includes(e.state)
      await until(() => f.events.some(mine), job + ' ' + id)
      const final = f.events.find(mine)
      return {...final, result:final.state === 'DONE' ? JSON.parse(final.body.slice(final.body.indexOf('{'))) : null}
    },
    // The program did not keep its conversations, or they were deleted: what follows is a new one that knows the last result.
    async lost(job, host, last) {
      writeFileSync(join(temp, host + '-home', 'sessions.json'), '{}')
      const next = await f.send(job, 'm8', host, 'anew', {kind:'ANSWER', instruction:'m1', resume:true})
      assert.deepEqual([next.state, next.result.history, next.result.parent], ['DONE', ['anew'], null])
      assert.match(next.body, /new conversation/)
      assert.ok(f.store(host)[next.result.session].prompt.includes(last.body))
      const after = await f.send(job, 'm9', host, 'on', {kind:'ANSWER', instruction:'m1', resume:true})
      assert.deepEqual([after.result.session, after.result.history], [next.result.session, ['anew', 'on']])
    },
  }
  if (mockRun) {
    // Same as runProvider, except that the child is node + mock script rather
    // than a resolved CLI .exe. The provider turn code and its protocol are real.
    f.api.runProvider = async ctx => {
      const p = providers.validateProvider(ctx.profile)
      const env = childEnv()
      for (const k of Object.keys(env)) if (k.toUpperCase() === homeKeys[p.host]) delete env[k]
      env[homeKeys[p.host]] = p.home
      const cmd = {file:process.execPath, args:[scripts[p.host]], env, cwd:ctx.profile.cwd, timeoutMs:15000 * PATIENCE, signal:ctx.signal}
      mkdirSync(ctx.runDir, {recursive:true})
      f.runs.push({host:p.host, sessionId:ctx.sessionId, resume:ctx.resume, forkFrom:ctx.forkFrom})
      const turn = await (p.host === 'claude' ? claudeTurn : codexTurn)(p, cmd, ctx)
      return {...parseResult(turn.text), sessionId:turn.sessionId, ...(turn.usage && {usage:turn.usage})}
    }
  }
  return f
}

const usage = (prior, window) => ({input:70 + 100*prior, cached:100*prior, output:20, window})

for (const host of ['claude', 'codex']) {
  test(`${host}: continue, Host restart, fork and a new room keep separate native sessions and cache accounting`, async t => {
    const f = fixture(t, [host], {mockRun:true})
    const job = 'console/p100', other = 'console/p200'
    const window = host === 'claude' ? 200000 : 400000
    await f.start()
    f.room(job)

    const first = await f.send(job, 'm1', host, 'alpha')
    assert.equal(first.state, 'DONE')
    assert.deepEqual(first.result.history, ['alpha'])
    assert.equal(first.usage.cached, 0)
    assert.deepEqual(first.usage, {...usage(0, window), ...(host === 'claude' && {cacheWrite:60}), context:first.usage.context})
    const sid = first.result.session

    const second = await f.send(job, 'm2', host, 'beta', {kind:'ANSWER', instruction:'m1', resume:true})
    assert.equal(second.result.session, sid)
    assert.deepEqual(second.result.history, ['alpha', 'beta'])
    assert.equal(second.usage.cached, 100)
    assert.equal(second.usage.input, 170)

    await f.host.stop()
    await f.start()
    const third = await f.send(job, 'm3', host, 'gamma', {kind:'ANSWER', instruction:'m1', resume:true})
    assert.equal(third.result.session, sid)
    assert.deepEqual(third.result.history, ['alpha', 'beta', 'gamma'])
    assert.equal(third.usage.cached, 200)

    const fork = await f.send(job, 'm4', host, 'branch', {forkOf:'m1'})
    assert.equal(fork.state, 'DONE')
    assert.notEqual(fork.result.session, sid)
    assert.equal(fork.result.parent, sid)
    assert.deepEqual(fork.result.history, ['alpha', 'beta', 'gamma', 'branch'])
    assert.equal(fork.usage.cached, 300)

    const forkAgain = await f.send(job, 'm5', host, 'leaf', {kind:'ANSWER', instruction:'m4', resume:true})
    assert.equal(forkAgain.result.session, fork.result.session)
    assert.deepEqual(forkAgain.result.history, ['alpha', 'beta', 'gamma', 'branch', 'leaf'])

    const back = await f.send(job, 'm6', host, 'delta', {kind:'ANSWER', instruction:'m1', resume:true})
    assert.deepEqual(back.result.history, ['alpha', 'beta', 'gamma', 'delta'], 'the fork must not leak into its source')

    f.room(other)
    const fresh = await f.send(other, 'm1', host, 'other')
    assert.notEqual(fresh.result.session, sid)
    assert.notEqual(fresh.result.session, fork.result.session)
    assert.deepEqual(fresh.result.history, ['other'])
    assert.equal(fresh.usage.cached, 0)

    // The recorded native session id was handed to a new CLI process each time.
    const sessions = f.store(host)
    assert.equal(Object.keys(sessions).length, 3)
    assert.equal(new Set(sessions[sid].pids).size, 4)
    assert.ok(sessions[sid].cwds.every(cwd => cwd === join(f.root, 'a')))
    assert.deepEqual(f.runs.map(r => [r.resume, !!r.forkFrom]),
      [[false,false],[true,false],[true,false],[false,true],[true,false],[true,false],[false,false]])
    assert.ok(f.events.every(e => e.state !== 'BLOCKED'))
    assert.ok(!JSON.stringify(f.events.map(e => e.usage)).includes(f.temp))
    await f.lost(job, host, back)
  })
}

test('pi: unmodified runProvider resumes across a Host restart; fork is refused and no usage is reported', async t => {
  const f = fixture(t, ['pi'])
  const job = 'console/p300'
  await f.start()
  f.room(job)
  const first = await f.send(job, 'm1', 'pi', 'alpha')
  assert.equal(first.state, 'DONE')
  const sid = first.result.session
  await f.host.stop()
  await f.start()
  const second = await f.send(job, 'm2', 'pi', 'beta', {kind:'ANSWER', instruction:'m1', resume:true})
  assert.equal(second.result.session, sid)
  assert.deepEqual(second.result.history, ['alpha', 'beta'])
  assert.equal(second.usage, undefined)
  const fork = await f.send(job, 'm3', 'pi', 'branch', {forkOf:'m1'})
  assert.equal(fork.state, 'BLOCKED')
  assert.deepEqual(f.store('pi')[sid].history, ['alpha', 'beta'])
  assert.equal(Object.keys(f.store('pi')).length, 1)
  await f.lost(job, 'pi', second)
})
