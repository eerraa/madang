import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFileSync, spawn} from 'node:child_process'
import {mkdtempSync, rmSync, writeFileSync, existsSync, linkSync, mkdirSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Dispatcher} from '../device/dispatcher.mjs'
import {openJournal} from '../device/journal.mjs'
import {claudeArgs, codexArgs, codexResult} from '../device/models.mjs'
import {childEnv, runProcess, findExecutable} from '../device/process.mjs'
import {BODY_LIMIT, buildPrompt, parseResult, truncateBody, DEVELOPMENT_SCHEMA} from '../device/task.mjs'
import {performOperation, validateDeploy} from '../console-operations.mjs'
import {jsonLines} from '../host/provider-rpc.mjs'

const TOKEN = 'device-token-0123456789'

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'console-device-'))
  t.closers = []
  t.after(() => {
    for (const close of t.closers.reverse()) close()
    rmSync(dir, {recursive: true, force: true, maxRetries: 5})
  })
  return dir
}

// Fake console Worker: queued tasks go out on the next claim; every request is recorded.
// between: the status that something else on the way answers with, before this server sees the call.
async function fakeServer(t, {started = () => 200, result = () => 200, claim, shortReply, between} = {}) {
  const s = {requests: [], queue: [], order: []}
  const server = createServer((req, res) => {
    let data = ''
    req.on('data', c => { data += c })
    req.on('end', () => {
      const body = JSON.parse(data || '{}')
      s.requests.push({path: req.url, auth: req.headers.authorization, body})
      let status = between?.(body.state ?? req.url)
      if (status) return res.writeHead(status, {'content-type': 'text/html'}).end('<html>Please sign in to this network</html>')
      status = 200
      let out = {ok: true}
      if (req.url === '/device/v1/claim') {
        status = claim?.(body) ?? 200
        out = status < 300 ? {tasks: s.queue.splice(0)} : {error: 'no'}
      } else if (req.url === '/device/v1/events') {
        s.order.push(`${body.state}:${body.id}`)
        status = body.state === 'started' ? started(body) : result(body)
        out = status < 300 ? {ok: true} : {error: 'no'}
      } else status = 404
      if (req.url === '/device/v1/events' && shortReply?.(body)) {
        // Send a real 200 header and disconnect before the JSON receipt is complete.
        res.writeHead(200, {'content-type': 'application/json', 'content-length': 11, connection: 'close'})
        return res.end('{"ok":')
      }
      res.writeHead(status, {'content-type': 'application/json'})
      res.end(JSON.stringify(out))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const stop = () => { server.closeAllConnections(); server.close() }
  if (t.closers) t.closers.push(stop); else t.after(stop)
  s.origin = `http://127.0.0.1:${server.address().port}`
  s.events = () => s.requests.filter(r => r.path === '/device/v1/events').map(r => r.body)
  return s
}

function makeConfig(dir, origin, profiles) {
  return {origin, token: TOKEN, job: 'console/test', state: join(dir, 'state'), timeoutMinutes: 60,
    profiles: profiles ?? {cx: {host: 'codex', cwd: dir}, cl: {host: 'claude', cwd: dir, model: 'sonnet'}}}
}

const task = (id, target, extra = {}) => ({id, job: 'console/test', target, body: 'Read README.md and report its title.',
  kind: 'INSTRUCTION', instruction: id, expiresAt: Date.now() + 60_000, ...extra})

function device(t, config, opts = {}) {
  const logs = []
  const d = new Dispatcher({config, log: (event, fields) => logs.push({event, ...fields}), retryMs: 10, ...opts})
  d.open()
  t.closers.push(() => d.close())
  d.logs = logs
  return d
}

async function cycle(d) {
  await d.claimOnce()
  await d.settle()
}

// What the Host does after a start: what the journal still holds, and what the server has.
async function resume(d) {
  for (const {id} of d.db.prepare("SELECT id FROM tasks WHERE state IN ('claimed','starting','started')").all()) d.schedule(id)
  await cycle(d)
}

async function cyclesUntilReported(d, ...ids) {
  for (let i = 0; i < 100 && ids.some(id => d.row(id)?.state !== 'reported'); i++) {
    await cycle(d)
    await new Promise(r => setTimeout(r, 20))
  }
  assert.deepEqual(ids.map(id => d.row(id)?.state), ids.map(() => 'reported'))
}

test('model processes are read-only, take the prompt on stdin and resume only by id', () => {
  const start = codexArgs({cwd: 'D:\\w', model: 'gpt-x', schemaPath: 's.json', outPath: 'o.txt'})
  assert.deepEqual(start.slice(0, 4), ['exec', '--json', '--sandbox', 'read-only'])
  for (const f of ['--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', 'sandbox_mode="read-only"', 'approval_policy="never"', '--output-schema'])
    assert.ok(start.includes(f), f)
  assert.equal(start.at(-1), '-')
  assert.ok(!start.some(a => /danger|bypass|full-access/.test(a)))
  const resume = codexArgs({cwd: 'D:\\w', schemaPath: 's.json', outPath: 'o.txt', resumeId: '0199aaaa-bbbb-cccc'})
  assert.deepEqual(resume.slice(0, 3), ['exec', 'resume', '--json'])
  assert.deepEqual(resume.slice(-3), ['--', '0199aaaa-bbbb-cccc', '-'])
  assert.ok(resume.includes('sandbox_mode="read-only"'))
  assert.throws(() => codexArgs({resumeId: '--last', schemaPath: 's', outPath: 'o'}))

  const sid = '11111111-1111-4111-8111-111111111111'
  const cl = claudeArgs({sessionId: sid, model: 'sonnet'})
  for (const f of ['-p', '--restricted', '--strict-mcp-config', '--disable-slash-commands', 'dontAsk', '--json-schema'])
    assert.ok(cl.includes(f), f)
  assert.equal(cl[cl.indexOf('--tools') + 1], 'Read,Grep,Glob')
  assert.deepEqual(cl.slice(-2), ['--session-id', sid])
  assert.deepEqual(claudeArgs({sessionId: sid, resume: true}).slice(-2), ['--resume', sid])
  assert.ok(!cl.some(a => /skip-permissions|bypassPermissions/.test(a)))
})

test('child environment drops session bindings and keeps the dotnet guard', () => {
  const env = childEnv({Path: 'C:\\x', SystemRoot: 'C:\\Windows', T3CODE_THREAD_ID: 't', MADANG_AGENT: 'a', CODEX_THREAD_ID: 'c',
    CLAUDECODE: '1', ILSON_AGENT: 'i', NODE_OPTIONS: '--require x', DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'true'})
  assert.deepEqual(env, {Path: 'C:\\x', SystemRoot: 'C:\\Windows', DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false'})
})

test('results and bodies are bounded and parsed strictly', () => {
  assert.deepEqual(parseResult('{"state":"DONE","body":"ok"}'), {state: 'DONE', body: 'ok'})
  assert.deepEqual(parseResult('```json\n{"state":"QUESTION","body":"which?"}\n```'), {state: 'QUESTION', body: 'which?'})
  assert.equal(parseResult('{"state":"uncertain","body":"x"}'), null)
  assert.equal(parseResult('done'), null)
  const big = truncateBody('가'.repeat(10_000))
  assert.ok(Buffer.byteLength(big) <= BODY_LIMIT)
  assert.ok(!big.includes('\uFFFD'))
  assert.match(big, /truncated by the device\]$/)
  assert.equal(truncateBody('short'), 'short')
  assert.match(buildPrompt({kind: 'ANSWER', instruction: 'm7', body: 'Use v2'}, 'j'), /m7[\s\S]*Use v2/)
  assert.match(buildPrompt(task('m1', 'cx'), 'j'), /read-only[\s\S]*Read README\.md/)
})

test('runProcess runs without a shell, feeds stdin and stops on timeout', async t => {
  const dir = folder(t)
  const echo = join(dir, 'echo.mjs')
  writeFileSync(echo, "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({s,a:process.argv.slice(2),d:process.env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH}))})")
  const r = await runProcess({file: process.execPath, args: [echo, 'a b', '&& echo pwned'], cwd: dir, env: childEnv(), input: 'hello "x"', timeoutMs: 10_000})
  assert.equal(r.code, 0)
  assert.deepEqual(JSON.parse(r.stdout), {s: 'hello "x"', a: ['a b', '&& echo pwned'], d: 'false'})
  const hang = join(dir, 'hang.mjs')
  writeFileSync(hang, 'setInterval(()=>{},1000)')
  const h = await runProcess({file: process.execPath, args: [hang], cwd: dir, env: childEnv(), input: '', timeoutMs: 300})
  assert.equal(h.killed, 'timeout')
})

for (const mode of ['exec', 'rpc-result', 'rpc-exit']) {
  test('an exited fake provider does not wait for inherited pipes: '+mode, async t => {
    const cwd = folder(t)
    // A helper inherits the CLI's output handle and deliberately stays alive until released.
    // Its independent deadline also cleans it up if the test process is stopped.
    writeFileSync(join(cwd,'helper.cjs'), `
      const fs=require('node:fs'), end=Date.now()+15000
      fs.writeFileSync('helper-ready','')
      const t=setInterval(()=>{ if(fs.existsSync('release') || Date.now()>end) {
        clearInterval(t); const marker=require('node:path').resolve('helper-done')
        process.chdir('..'); fs.writeFileSync(marker,'')
      } },20)
    `)
    const runner = join(cwd,'runner.cjs')
    writeFileSync(runner, `
      const {spawn}=require('node:child_process'), fs=require('node:fs')
      spawn(process.execPath,['helper.cjs'],{stdio:['ignore',1,'ignore'],detached:true,windowsHide:true}).unref()
      const t=setInterval(()=>{ if(fs.existsSync('helper-ready')) {
        clearInterval(t); process.stdout.write('{"ok":true}\\n',()=>{ fs.writeFileSync('runner-exit',''); process.exit(process.argv[2]==='rpc-exit'?7:0) })
      } },10)
    `)
    const cmd = {file:process.execPath, args:[runner,mode], cwd, env:childEnv(), timeoutMs:12000}
    const pending = mode === 'exec' ? runProcess(cmd) :
      jsonLines(cmd,()=>{},(event,_send,finish)=>{ if(mode==='rpc-result') finish(event.ok) }).catch(err=>err.message)
    const waitFor = async file => {
      for (let i=0;i<300 && !existsSync(join(cwd,file));i++) await new Promise(r=>setTimeout(r,20))
      assert.ok(existsSync(join(cwd,file)),file)
    }
    let forced = false, guard
    try {
      await waitFor('runner-exit')
      guard = setTimeout(()=>{forced=true;writeFileSync(join(cwd,'release'),'')},3000)
      const value = await pending
      assert.equal(forced,false,'CLI exit should settle the turn before its helper is released')
      if (mode==='exec') { assert.equal(value.code,0); assert.equal(value.stdout.trim(),'{"ok":true}'); assert.equal(value.killed,null) }
      else assert.equal(value,mode==='rpc-result'?true:'closed')
    } finally {
      clearTimeout(guard)
      writeFileSync(join(cwd,'release'),'')
      await pending
      await waitFor('helper-done')
    }
  })
}

test('a message is read after a bare value and without a last line end, but not when it is cut', async t => {
  const cwd = folder(t)
  const read = text => jsonLines({file: process.execPath, args: ['-e', `process.stdout.write(${JSON.stringify(text)})`], cwd, env: childEnv(), timeoutMs: 12000},
    () => {}, (m, _send, finish) => { if (m.type === 'end') finish(m.text) })
  assert.equal(await read('an update is available\nnull\n7\n{"type":"end","text":"ok"}'), 'ok')
  await assert.rejects(read('{"type":"end","te'), /closed/)
})

test('one clear result counts, whatever stands around it', t => {
  const file = join(folder(t), 'last-message.txt'), said = '{"state":"DONE","body":"said"}', saved = '{"state":"DONE","body":"saved"}'
  assert.equal(codexResult(file, said), said, 'no file')
  writeFileSync(file, '')
  assert.equal(codexResult(file, said), said, 'an empty file')
  writeFileSync(file, saved)
  assert.equal(codexResult(file, said), saved)
})

test('whitespace-only provider output produces a reportable failure instead of a dropped final', async t => {
  const dir=folder(t), s=await fakeServer(t,{result:e=>e.body?.trim()?200:400})
  let runs=0
  const d=device(t,makeConfig(dir,s.origin),{runModel:async()=>({state:'DONE',body:++runs===1?' \t\n':'next'})})
  s.queue.push(task('m1','cx'))
  await cycle(d)
  assert.deepEqual([d.row('m1').state,d.row('m1').result_state],['reported','BLOCKED'])
  assert.ok(s.events().at(-1).body.trim())
  s.queue.push(task('m2','cx'),task('m1','cx'))
  await cycle(d)
  assert.deepEqual([runs,d.row('m2').state,s.order],[2,'reported',['started:m1','BLOCKED:m1','started:m2','DONE:m2']])
  assert.equal(parseResult('{"state":"DONE","body":"  "}'),null)
})

test('an instruction runs only after started is accepted, then reports its result', async t => {
  const dir = folder(t)
  const s = await fakeServer(t)
  const calls = []
  const d = device(t, makeConfig(dir, s.origin), {runModel: async ctx => {
    calls.push({...ctx, seen: [...s.order]})
    return {state: 'DONE', body: 'title is madang'}
  }})
  s.queue.push(task('m1', 'cx'))
  await cycle(d)
  const claim = s.requests[0]
  assert.equal(claim.auth, `Bearer ${TOKEN}`)
  assert.deepEqual(claim.body, {job: 'console/test', labels: ['cx', 'cl']})
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].seen, ['started:m1'])
  assert.equal(calls[0].host, 'codex')
  assert.equal(calls[0].resume, false)
  assert.deepEqual(s.order, ['started:m1', 'DONE:m1'])
  assert.deepEqual(s.events()[1], {job: 'console/test', id: 'm1', state: 'DONE', body: 'title is madang'})
  assert.equal(d.row('m1').state, 'reported')
  assert.equal(d.row('m1').body, '')
  s.queue.push(task('m1', 'cx'))
  await cycle(d)
  assert.equal(calls.length, 1, 'a redelivered task does not run twice')
})

test('a refused started event means no model call', async t => {
  const dir = folder(t)
  const s = await fakeServer(t, {started: () => 409})
  let called = 0
  const d = device(t, makeConfig(dir, s.origin), {runModel: async () => { called++; return {state: 'DONE', body: 'x'} }})
  s.queue.push(task('m2', 'cl'))
  await cycle(d)
  assert.equal(called, 0)
  assert.equal(d.row('m2').state, 'refused')
  assert.deepEqual(s.order, ['started:m2'])
})

test('a start refused for the token stops the device and keeps the task for a new one', async t => {
  const dir = folder(t)
  const s = await fakeServer(t, {started: () => 403})
  let called = 0
  const d = device(t, makeConfig(dir, s.origin), {runModel: async () => { called++; return {state: 'DONE', body: 'x'} }})
  s.queue.push(task('m2', 'cl'))
  await cycle(d)
  assert.deepEqual([called, d.fatal, d.row('m2').state], [0, 'auth', 'starting'])
})

test('a started event that fails transiently is retried before any model call', async t => {
  const dir = folder(t)
  let fails = 2
  const s = await fakeServer(t, {started: () => (fails-- > 0 ? 503 : 200)})
  let called = 0
  const d = device(t, makeConfig(dir, s.origin), {runModel: async () => { called++; return {state: 'DONE', body: 'x'} }})
  s.queue.push(task('m3', 'cx'))
  await d.claimOnce()
  for (let i = 0; i < 50 && d.row('m3').state !== 'reported'; i++) { await d.settle(); await new Promise(r => setTimeout(r, 20)) }
  assert.equal(called, 1)
  assert.deepEqual(s.order, ['started:m3', 'started:m3', 'started:m3', 'DONE:m3'])
})

for (const status of [200, 401, 403, 404]) test('an answer ' + status + ' of something between the PC and the server refuses nothing', async t => {
  const dir = folder(t), met = new Set()
  const s = await fakeServer(t, {between: call => { if (!met.has(call)) { met.add(call); return status } }})
  let runs = 0
  const d = device(t, makeConfig(dir, s.origin), {runModel: async () => { runs++; return {state: 'DONE', body: 'result'} }})
  s.queue.push(task('m1', 'cx'))
  await cyclesUntilReported(d, 'm1')
  assert.deepEqual([d.fatal, runs, met.size, s.order], [null, 1, 3, ['started:m1', 'DONE:m1']])
})

test('a result that the server refuses ends as blocked with its text, and the next instruction runs', async t => {
  const dir = folder(t)
  const s = await fakeServer(t, {result: e => e.id === 'm1' && e.state === 'DONE' ? 409 : 200})
  const d = device(t, makeConfig(dir, s.origin), {runModel: async () => ({state: 'DONE', body: 'the whole result'})})
  s.queue.push(task('m1', 'cx'), task('m2', 'cx'))
  await cyclesUntilReported(d, 'm1', 'm2')
  const [, refused, told] = s.events().filter(e => e.id === 'm1')
  assert.deepEqual([refused.state, told.state, d.row('m2').result_state], ['DONE', 'BLOCKED', 'DONE'])
  assert.match(told.body, /refused[\s\S]*DONE[\s\S]*no[\s\S]*the whole result/)
})

for (const moment of ['started', 'run', 'DONE']) test('a journal that cannot be written for a moment costs no result and no turn: ' + moment, async t => {
  const dir = folder(t)
  let next = moment, runs = 0
  const pass = now => {
    if (now === next) {
      next = null
      d.db.exec('PRAGMA query_only=ON')
      setTimeout(() => d.db.exec('PRAGMA query_only=OFF'), 100)
    }
    return 200
  }
  const s = await fakeServer(t, {started: () => pass('started'), result: e => pass(e.state)})
  const d = device(t, makeConfig(dir, s.origin), {runModel: async () => { runs++; pass('run'); return {state: 'DONE', body: 'result'} }})
  s.queue.push(task('m1', 'cx'), task('m2', 'cx'))
  await cyclesUntilReported(d, 'm1', 'm2')
  assert.deepEqual([runs, d.row('m1').result_state, d.row('m2').result_state], [2, 'DONE', 'DONE'])
})

for (const phase of ['started', 'DONE']) {
  test('a truncated ' + phase + ' receipt survives restart without losing or repeating work', async t => {
    const dir = folder(t)
    let offline = true, runs = 0
    const s = await fakeServer(t, {shortReply: e => offline && e.state === phase})
    const config = makeConfig(dir, s.origin)
    const id = 'm1', item = task(id, 'cx')
    async function boot() {
      const d = new Dispatcher({config, log() {}, runModel: async () => { runs++; return {state:'DONE', body:'one result'} }})
      d.open()
      try { await resume(d); return d.row(id).state }
      finally { d.stop(); d.close() }
    }
    s.queue.push(item)
    assert.equal(await boot(), phase === 'started' ? 'starting' : 'final')
    assert.equal(runs, phase === 'started' ? 0 : 1)
    offline = false
    s.queue.push(item) // Redelivery of the same work must not run the model again.
    assert.equal(await boot(), 'reported')
    assert.equal(runs, 1)
    const repeated = s.events().filter(e => e.state === phase)
    assert.ok(repeated.length >= 2)
    for (const e of repeated) assert.deepEqual(e, repeated[0])
  })
}

test('the real server task is closed after a lost one-shot start receipt', async t => {
  const {fixture} = await import('./server-fixture.mjs')
  const {historySession} = await import('./history-fixture.mjs')
  const {addPc} = await import('./dot-fixture.mjs')
  const f = await fixture()
  t.after(() => f.cleanup())
  f.initDisposable()
  await f.start({test:true})
  const {call:web, root} = await historySession(f)
  const dir = folder(t), {job,token} = await addPc(f, root, web, 'desktop', {id:'demo',name:'Demo'})
  const room = () => web('room?job='+job)
  const {revision,permission,targets} = await room(), target = targets.find(x => x.kind === 'pc').id
  assert.equal(permission,'read')
  const config = {...makeConfig(dir, f.base, {[target]:{host:'codex',cwd:dir}}),token,job}
  const {receipt} = await web('actions',{op:'send',job,requestId:crypto.randomUUID(),expectedRevision:revision,permission,
    targetIds:[target],body:'Test one-shot start receipt.'})
  const [id] = receipt.sent, trace = []
  let runs = 0
  const transport = async (url,init) => {
    const res = await fetch(url,init)
    if (url.pathname === '/device/v1/events') {
      const {state} = JSON.parse(init.body)
      trace.push([state,res.status])
      if (trace.length === 1 && state === 'started' && res.ok) {
        await res.arrayBuffer()
        return new Response('{"ok":',{status:200})
      }
    }
    return res
  }
  const boot = async () => {
    const d = new Dispatcher({config,fetch:transport,log(){},runModel:async()=>{runs++;return {state:'DONE',body:'Unexpected run'}}})
    d.open()
    try {await resume(d);return d.row(id).state} finally {d.stop();d.close()}
  }
  assert.equal(await boot(),'starting')
  const after = await boot()
  assert.equal(runs,0)
  assert.deepEqual(trace,[['started',200],['started',409],['BLOCKED',200]])
  assert.equal(after,'reported')
  assert((await room()).messages.some(m=>m.replyTo===id && m.kind==='BLOCKED'))
})

test('a question keeps the session and the answer resumes that same session', async t => {
  const dir = folder(t)
  const s = await fakeServer(t)
  const calls = []
  const d = device(t, makeConfig(dir, s.origin), {runModel: async ctx => {
    calls.push(ctx)
    if (!ctx.resume) return {state: 'QUESTION', body: 'Which version?'}
    return {state: 'DONE', body: 'checked v2'}
  }})
  s.queue.push(task('m21', 'cl'))
  await cycle(d)
  assert.equal(s.events().at(-1).state, 'QUESTION')
  const sid = calls[0].sessionId
  assert.match(sid, /^[0-9a-f-]{36}$/)
  s.queue.push(task('m22', 'cl', {kind: 'ANSWER', instruction: 'm21', body: 'v2'}))
  await cycle(d)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].resume, true)
  assert.equal(calls[1].sessionId, sid)
  assert.match(calls[1].prompt, /m21[\s\S]*v2/)
  assert.deepEqual(s.order, ['started:m21', 'QUESTION:m21', 'started:m22', 'DONE:m22'])
  // A second answer finds no waiting session: no started event, no model call.
  s.queue.push(task('m23', 'cl', {kind: 'ANSWER', instruction: 'm21', body: 'again'}))
  await cycle(d)
  assert.equal(calls.length, 2)
  assert.equal(s.order.at(-1), 'BLOCKED:m23')
  assert.ok(!s.order.includes('started:m23'))
})

test('codex sessions are recorded as soon as the thread id is known', async t => {
  const dir = folder(t)
  const s = await fakeServer(t)
  const calls = []
  const d = device(t, makeConfig(dir, s.origin), {runModel: async ctx => {
    calls.push(ctx)
    if (!ctx.resume) { ctx.onSession('0199aaaa-bbbb-cccc-dddd'); return {state: 'QUESTION', body: 'Proceed?'} }
    return {state: 'DONE', body: 'done'}
  }})
  s.queue.push(task('m31', 'cx'))
  await cycle(d)
  assert.equal(calls[0].sessionId, null)
  s.queue.push(task('m32', 'cx', {kind: 'ANSWER', instruction: 'm31', body: 'yes'}))
  await cycle(d)
  assert.equal(calls[1].sessionId, '0199aaaa-bbbb-cccc-dddd')
  assert.equal(s.order.at(-1), 'DONE:m32')
})

test('a conversation that its program no longer has goes on in a new one, once and only before anything was done', async t => {
  const s = await fakeServer(t, {}), dir = folder(t), calls = []
  let kept = true, answer = {state: 'DONE', body: 'first result'}
  const d = device(t, makeConfig(dir, s.origin), {runModel: async ctx => {
    calls.push(ctx)
    if (ctx.resume && !kept) return {state: 'BLOCKED', body: 'no such conversation'}
    ctx.onSession(ctx.sessionId)
    return answer
  }})
  const send = async (id, extra) => {
    calls.length = 0
    s.queue.push(task(id, 'cl', extra))
    await cycle(d)
    return s.events().at(-1)
  }
  const more = {kind: 'ANSWER', instruction: 'm1', resume: true, body: 'Now the tests.'}
  await send('m1')
  const old = calls[0].sessionId
  kept = false
  answer = {state: 'DONE', body: 'tests written'}
  const event = await send('m2', more)
  assert.deepEqual([event.state, calls.map(c => c.resume), calls[0].sessionId], ['DONE', [true, false], old])
  assert.match(event.body, /new conversation[\s\S]*\ntests written$/)
  assert.match(calls[1].prompt, /Now the tests\.[\s\S]*first result/)
  assert.doesNotMatch(calls[0].prompt, /first result/)
  const next = calls[1].sessionId
  assert.notEqual(next, old)
  kept = true
  answer = {state: 'BLOCKED', body: 'it stopped at work'}
  assert.equal((await send('m3', more)).body, 'it stopped at work')
  assert.deepEqual(calls.map(c => [c.resume, c.sessionId]), [[true, next]])
})

test('a notice closes a waiting question without a model turn', async t => {
  const dir = folder(t)
  const s = await fakeServer(t)
  let called = 0
  const d = device(t, makeConfig(dir, s.origin), {runModel: async () => { called++; return {state: 'QUESTION', body: '?'} }})
  s.queue.push(task('m41', 'cl'))
  await cycle(d)
  s.queue.push(task('m43', 'cl', {kind: 'NOTICE', instruction: 'm41', body: 'withdrawn'}))
  s.queue.push(task('m42', 'cl', {kind: 'ANSWER', instruction: 'm41', body: 'late'}))
  await cycle(d)
  assert.equal(called, 1)
  assert.deepEqual(s.order.slice(2), ['DONE:m43', 'BLOCKED:m42'])
})

test('profiles run concurrently while one profile runs one turn at a time', async t => {
  const dir = folder(t)
  const s = await fakeServer(t)
  let live = 0, peak = 0
  const perProfile = {}
  const d = device(t, makeConfig(dir, s.origin), {runModel: async ctx => {
    live++; peak = Math.max(peak, live)
    perProfile[ctx.host] = (perProfile[ctx.host] ?? 0) + 1
    assert.equal(perProfile[ctx.host], 1, 'one turn per profile')
    await new Promise(r => setTimeout(r, 80))
    perProfile[ctx.host]--; live--
    return {state: 'DONE', body: ctx.host}
  }})
  s.queue.push(task('m51', 'cx'), task('m52', 'cl'), task('m53', 'cx'))
  await cycle(d)
  assert.equal(peak, 2)
  assert.equal(s.order.filter(x => x.startsWith('DONE')).length, 3)
})

test('expired, oversized and unknown-target tasks never reach a model', async t => {
  const dir = folder(t)
  const s = await fakeServer(t)
  let called = 0
  const config = makeConfig(dir, s.origin, {cx: {host: 'codex', cwd: dir}})
  const d = device(t, config, {runModel: async () => { called++; return {state: 'DONE', body: 'x'} }})
  s.queue.push(
    task('m61', 'cx', {expiresAt: Date.now() - 1}),
    task('m62', 'cx', {body: 'x'.repeat(BODY_LIMIT + 1)}),
    task('m63', 'nobody'),
    task('m65', 'cx', {job: 'other/room'}),
  )
  await cycle(d)
  assert.equal(called, 0)
  assert.deepEqual(s.order.sort(), ['BLOCKED:m61', 'BLOCKED:m62', 'BLOCKED:m63'])
  assert.equal(d.row('m65'), undefined)
})

test('the end of its time also interrupts a task whose model is already running', async t => {
  const s = await fakeServer(t)
  let interrupted = false
  const d = device(t, makeConfig(folder(t), s.origin), {runModel: async ({signal}) => {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000)
      signal.addEventListener('abort', () => { interrupted = true; clearTimeout(timer); resolve() }, {once:true})
    })
    return {state:'DONE', body:'late'}
  }})
  s.queue.push(task('m71', 'cx', {expiresAt: Date.now()+500}))
  await cycle(d)
  assert.equal(interrupted,true)
  assert.equal(s.order.at(-1),'BLOCKED:m71')
})

test('retrying finals gives independent targets a turn without flooding an offline server', async t => {
  const dir = folder(t)
  let down = true, allHealthy = false
  const s = await fakeServer(t,{result: e => down || (!allHealthy && e.id !== 'm3') ? 503 : 200})
  const d = device(t,makeConfig(dir,s.origin))
  const add = d.db.prepare(`INSERT INTO tasks(id,job,target,kind,instruction,body,expires_at,state,result_state,result_body,claimed_at,updated_at)
    VALUES(?,'console/test',?,'INSTRUCTION',?,'',1,'final','DONE','saved',1,?)`)
  for (const [i,target] of ['cx','cl','other','cx'].entries()) add.run('m'+(i+1),target,'m'+(i+1),i)
  for (let i=0;i<3;i++) await d.flushReports()
  assert.equal(s.order.length,3,'one failed POST per pass during an outage')
  down=false
  for (let i=0;i<3;i++) await d.flushReports()
  assert.deepEqual(['m1','m2','m3','m4'].map(id=>d.row(id).state),['final','final','reported','final'])
  assert.ok(!s.order.includes('DONE:m4'),'never overtake an earlier final for the same target')
  allHealthy=true
  await d.flushReports()
  assert.deepEqual(['m1','m2','m3','m4'].map(id=>d.row(id).state),Array(4).fill('reported'))
})

test('report waiters and shutdown all wait for a queued retry before closing the journal', {timeout:5000}, async t => {
  const dir = folder(t), gate = [Promise.withResolvers(), Promise.withResolvers()]
  const arrived = [Promise.withResolvers(), Promise.withResolvers()]
  let requests = 0
  const d = device(t, makeConfig(dir, 'http://127.0.0.1:1'), {fetch:async () => {
    const i = requests++
    arrived[i].resolve()
    return gate[i].promise
  }})
  d.db.prepare(`INSERT INTO tasks(id,job,target,kind,instruction,body,expires_at,state,result_state,result_body,claimed_at,updated_at)
    VALUES('m1','console/test','cx','INSTRUCTION','m1','',1,'final','DONE','saved',1,1)`).run()
  const first = d.flushReports()
  await arrived[0].promise
  let joined = false, settled = false
  const other = d.flushReports().then(() => { joined = true })
  const stopping = d.settle().then(() => { settled = true })
  gate[0].resolve(Response.json({}, {status:503}))
  await arrived[1].promise
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual([joined, settled], [false, false], 'even the second caller must join the active retry')
  } finally {
    gate[1].resolve(Response.json({ok:true}))
    await Promise.all([first, other, stopping])
  }
  assert.equal(d.row('m1').state, 'reported')
  assert.equal(requests, 2)
})

test('a large result is cut to 16 KiB and a failed report is retried', async t => {
  const dir = folder(t)
  let fail = 1
  const s = await fakeServer(t, {result: () => (fail-- > 0 ? 500 : 200)})
  const d = device(t, makeConfig(dir, s.origin), {runModel: async () => ({state: 'DONE', body: 'y'.repeat(40_000)})})
  s.queue.push(task('m72', 'cx'))
  await cycle(d)
  assert.equal(d.row('m72').state, 'final')
  await d.flushReports()
  assert.equal(d.row('m72').state, 'reported')
  const last = s.events().at(-1)
  assert.ok(Buffer.byteLength(last.body) <= BODY_LIMIT)
})

test('a task that was running when the device stopped is reported uncertain, never rerun', async t => {
  const dir = folder(t)
  const s = await fakeServer(t)
  const config = makeConfig(dir, s.origin)
  const before = new Dispatcher({config, log() {}})
  before.open()
  before.schedule = () => {}
  for (const [id, target, state] of [['m81', 'cx', 'running'], ['m82', 'cl', 'started']]) {
    before.accept(task(id, target))
    before.setState(id, state)
  }
  before.close()
  const calls = []
  const d = device(t, config, {runModel: async ctx => { calls.push(ctx.prompt); return {state: 'DONE', body: 'ok'} }})
  await resume(d)
  assert.equal(calls.length, 1, 'only the task that had not spawned runs')
  assert.match(calls[0], /m82/)
  assert.deepEqual(s.order.sort(), ['DONE:m82', 'started:m82', 'uncertain:m81'])
})

test('killing the host mid-turn releases its lock; restart reports uncertain without a second model run', async t => {
  const dir = folder(t), s = await fakeServer(t)
  const config = makeConfig(dir, s.origin)
  const file = join(dir, 'host-fixture.mjs'), cfg = join(dir, 'config.json')
  writeFileSync(cfg, JSON.stringify(config))
  writeFileSync(file, `
    import {readFileSync} from 'node:fs'
    import {pathToFileURL} from 'node:url'
    const {Dispatcher} = await import(pathToFileURL(process.argv[2]))
    const d = new Dispatcher({config:JSON.parse(readFileSync(process.argv[3], 'utf8')), log(){},
      runModel:async () => { process.send('running'); return new Promise(() => {}) }})
    d.open()
    try { await d.claimOnce(); await d.settle() } finally { d.close() }
  `)
  const item = task('m1', 'cx')
  s.queue.push(item)
  const child = spawn(process.execPath, [file, fileURLToPath(new URL('../device/dispatcher.mjs', import.meta.url)), cfg], {cwd:dir, windowsHide:true,
    stdio:['ignore','ignore','ignore','ipc']})
  const exited = once(child, 'close')
  const guard = setTimeout(() => child.kill(), 10000)
  try {
    const [stage] = await Promise.race([once(child, 'message'), exited.then(() => { throw Error('Fixture exited before its turn') })])
    assert.equal(stage, 'running')
    assert.ok(child.kill())
    await exited
  } finally { clearTimeout(guard); if (child.exitCode === null && child.signalCode === null) child.kill(); await exited }
  let reruns = 0
  const restarted = device(t, config, {runModel:async () => { reruns++; return {state:'DONE', body:'unexpected'} }})
  s.queue.push(item)
  await cycle(restarted)
  assert.equal(reruns, 0)
  assert.equal(restarted.row('m1').state, 'reported')
  assert.deepEqual(s.order, ['started:m1', 'uncertain:m1'])
})

test('retrying a damaged journal releases each failed SQLite handle', async t => {
  const {DatabaseSync} = await import('node:sqlite')
  const dir = folder(t), file = join(dir,'journal.sqlite')
  writeFileSync(file,'not a SQLite file')
  const exec = DatabaseSync.prototype.exec, handles = new Set()
  t.mock.method(DatabaseSync.prototype,'exec',function(...args) {
    handles.add(this)
    return exec.apply(this,args)
  })
  try {
    for (let i=0;i<3;i++) assert.throws(()=>openJournal(dir),/not a database/i)
    assert.equal(handles.size,3)
    assert.equal([...handles].filter(db=>db.isOpen).length,0)
    // In particular, Windows must let the owner move a damaged file for recovery.
    const {renameSync} = await import('node:fs')
    renameSync(file,file+'.old')
  } finally { for (const db of handles) if (db.isOpen) db.close() }
})

test('a second dispatcher on the same state is refused', async t => {
  const dir = folder(t)
  const s = await fakeServer(t)
  const config = makeConfig(dir, s.origin)
  device(t, config)
  assert.throws(() => new Dispatcher({config, log() {}}).open(), /Another dispatcher/)
})

// All Git fixtures are disposable and use a private local object database.
function repo(t) {
  const dir = folder(t)
  const root = join(dir, 'project')
  mkdirSync(root)
  const config = makeConfig(dir, 'https://example.com', {cx: {host: 'codex', cwd: root}})
  const gitFile = findExecutable('git')
  const git = (...args) => execFileSync(gitFile, ['-c','core.hooksPath=' + join(dir, 'no-hooks'),
    '-c','core.autocrlf=false', '-c','user.name=Test', '-c','user.email=test@example.org', ...args],
  {cwd: root, env: childEnv(), windowsHide: true, encoding: 'utf8'}).trim()
  git('init', '-q', '-b', 'test')
  for (const name of ['a.md','b.md','config.ts']) writeFileSync(join(root, name), 'Old title\nDetails\n')
  git('add','--','a.md','b.md','config.ts')
  git('commit','--no-gpg-sign','-qm','fixture')
  return {config, root, git, gitFile}
}

const op = (kind, paths = [], before = '', after = '') => ({kind, paths, before, after})
const edit = op('edit', ['a.md'], 'Old title', 'New title')
const approve = () => ({ok:true, state:'approved', expiresAt:Date.now()+60_000})

function operationDevice(t, config, operation, decide, mode = 'develop') {
  const claim = task('m101','cx',{mode})
  const requests = []
  const d = device(t, {permission: 'develop', ...config}, {
    runModel: async ctx => {
      assert.equal(ctx.schema === DEVELOPMENT_SCHEMA, mode === 'develop')
      return {state:'DONE', body:'proposal', operation}
    },
    fetch: async (url, req) => {
      const path = url.pathname.split('/').at(-1)
      const data = JSON.parse(req.body)
      requests.push({path, data})
      if (path === 'claim') return Response.json({tasks:[claim]})
      if (path === 'events') return Response.json({ok:true})
      return Response.json(decide(path, data, d))
    },
  })
  return {d, requests}
}

test('a developing task journals exact edits before proposing, waits for consumption and edits only the named file', async t => {
  const {config, root} = repo(t)
  writeFileSync(join(root,'b.md'),'existing PC edit')
  const {d, requests} = operationDevice(t, config, edit, (path, data, d) => {
    const record = d.db.prepare('SELECT * FROM operation_plans WHERE id=?').get(data.id)
    assert.equal(record.digest, data.digest)
    assert.deepEqual(JSON.parse(record.serialized).op, edit)
    assert.match(readFileSync(join(root,'a.md'),'utf8'),/^Old/)
    return approve()
  })
  await cycle(d)
  assert.deepEqual(requests.map(r => r.path), ['claim','events','propose','decision','events'])
  assert.match(requests[2].data.summary, /a\.md[\s\S]+Before "Old title"[\s\S]+After "New title"/)
  assert.match(requests[2].data.digest, /^[0-9a-f]{64}$/)
  assert.equal(requests.at(-1).data.state,'DONE')
  assert.equal(d.db.prepare('SELECT count(*) n FROM operation_plans').get().n,0)
  assert.equal(readFileSync(join(root,'a.md'),'utf8'),'New title\nDetails\n')
  assert.equal(readFileSync(join(root,'b.md'),'utf8'),'existing PC edit')
  await cycle(d)
  assert.equal(requests.filter(r => r.path === 'decision').length,1)
})

test('a model that proposes an edit changes nothing in a task for reading, and none runs beyond the permission of its PC', async t => {
  const {config, root} = repo(t)
  for (const [mode, permission, paths] of [['read', 'develop', ['claim','events','events']], ['develop', 'read', ['claim','events']]]) {
    const {d, requests} = operationDevice(t, {...config, state:join(config.state, mode), permission}, edit, approve, mode)
    await cycle(d)
    assert.deepEqual(requests.map(r=>r.path), paths)
    assert.equal(requests.at(-1).data.state,'BLOCKED')
    if (permission === 'read') assert.match(requests.at(-1).data.body,/^이 PC 권한을 넘는 일이라/)
    assert.match(readFileSync(join(root,'a.md'),'utf8'), /^Old/)
  }
})

test('deletion is held for a one-shot approval, and an edit after proposal blocks execution', async t => {
  const {config, root} = repo(t)
  for (const decision of ['denied','expired','cancelled','changed','approved']) {
    let polls = 0
    const {d, requests} = operationDevice(t, {...config, state:join(config.state, decision)}, op('delete',['a.md','b.md']), (path) => {
      if (path === 'propose' || ++polls === 1) return {...approve(), state:'pending'}
      if (decision === 'changed') writeFileSync(join(root, 'b.md'),'new contents')
      return {...approve(), state: decision === 'changed' ? 'approved' : decision}
    })
    await cycle(d)
    assert.equal(polls,2)
    assert.equal(requests.at(-1).data.state, decision === 'approved' ? 'DONE':'BLOCKED')
    for (const name of ['a.md','b.md']) assert.equal(existsSync(join(root,name)),decision !== 'approved')
    if (decision === 'changed') writeFileSync(join(root,'b.md'),'Old title\nDetails\n')
  }
})

test('local policy rejects ambiguous edits, paths outside the project, links and sensitive files', async t => {
  const {config, root, gitFile} = repo(t)
  linkSync(join(root,'b.md'),join(root,'alias.md'))
  for (const operation of [
    op('delete',['../a.md']), op('delete',['b.md']), op('delete',['config.ts']),
    op('edit',['a.md'],'t','replacement'), op('edit',['a.md'],'Old title',' '), op('delete',['a.md','a.md']),
    op('edit',['a.md'],'Old title','password="example"'), op('deploy'),
  ]) {
    let proposed = false
    const result = await performOperation({config, task:task('m1','cx',{mode:'develop'}), gitFile, env:childEnv(),
      authorize: () => { proposed = true; return approve() }}, operation)
    assert.equal(result.state,'BLOCKED')
    assert.equal(proposed,false)
  }
})

test('an edit of a file with both line endings needs one place, and keeps the ending there', async t => {
  const {config, root, git, gitFile} = repo(t)
  for (const [text, before, after, want] of [
    ['start\r\none\r\ntwo\r\nmid\none\ntwo\nend\n', 'one\ntwo', 'ONE\nTWO', null],
    ['head\r\none\ntwo\nlast\r\n', 'one\ntwo', 'ONE\nTWO', 'head\r\nONE\nTWO\nlast\r\n'],
    ['head\none\r\ntwo\r\nlast\n', 'one\ntwo\n', 'ONE\nTWO\n', 'head\nONE\r\nTWO\r\nlast\n'],
    ['head\none\r\ntwo', 'two', 'TWO\nthree', 'head\none\r\nTWO\r\nthree'],
  ]) {
    writeFileSync(join(root,'a.md'), text)
    git('add','--','a.md')
    git('commit','--no-gpg-sign','-qm','both')
    const {state} = await performOperation({config, task:task('m1','cx',{mode:'develop'}), gitFile, env:childEnv(), authorize: approve,
      signal: new AbortController().signal, now: Date.now}, op('edit',['a.md'],before,after))
    assert.deepEqual([state, readFileSync(join(root,'a.md'),'utf8')], want ? ['DONE', want] : ['BLOCKED', text])
  }
})

test('push uses the exact branch, approved commit and reviewed origin, and rejects a changed origin', async t => {
  const {config, gitFile, git} = repo(t)
  git('remote','add','origin','https://example.com/org/test.git')
  const head = git('rev-parse','HEAD')
  const calls = []
  const ctx = {config, task:task('m1','cx',{mode:'develop'}), gitFile, env:childEnv(), now:Date.now,
    signal:new AbortController().signal, runProcess: async data => {calls.push(data); return {code:0}},
    authorize: approve}
  const result = await performOperation(ctx,op('push'))
  assert.equal(result.state,'DONE',result.body)
  assert.deepEqual(calls[0].args.slice(-3),['--','https://example.com/org/test.git',head + ':refs/heads/test'])
  assert.ok(!calls[0].args.some(a => /force|no-verify/.test(a)))
  ctx.authorize = () => {git('remote','set-url','origin','https://example.com/org/other.git'); return approve()}
  assert.equal((await performOperation(ctx,op('push'))).state,'BLOCKED')
  git('config','core.hooksPath','local-hooks')
  mkdirSync(join(config.profiles.cx.cwd,'local-hooks'))
  writeFileSync(join(config.profiles.cx.cwd,'local-hooks','pre-push'),'not executed')
  ctx.authorize = approve
  assert.match((await performOperation(ctx,op('push'))).body,/pre-push hook/)
  assert.equal(calls.length,1)
})

test('deployment is PC-bound to an external program, clean commit and fixed target', async t => {
  const {config, root, git, gitFile} = repo(t)
  const executable = join(root, '..', 'publisher.exe')
  writeFileSync(executable, 'simulated deployment program')
  const deploy = {target:'staging', executable}
  const projects = [{cwd:root}]
  assert.equal(validateDeploy({...deploy,args:['from model']}, projects), false)
  assert.equal(validateDeploy(deploy, projects), true)
  const calls = []
  const ctx = {config: {...config, deploy}, task:task('m1','cx',{mode:'develop'}), gitFile, env:childEnv(), now:Date.now,
    signal:new AbortController().signal, runProcess:async data => {calls.push(data); return {code:0}},
    authorize:approve}
  const result = await performOperation(ctx,op('deploy'))
  assert.equal(result.state,'DONE',result.body)
  assert.match(result.body,/Deploy staging/)
  assert.deepEqual(calls[0].args,[git('rev-parse','HEAD')])
  assert.equal(calls[0].file,executable)
  ctx.authorize = () => {writeFileSync(executable,'changed'); return approve()}
  assert.equal((await performOperation(ctx,op('deploy'))).state,'BLOCKED')
  writeFileSync(join(root,'b.md'),'unsaved work')
  assert.match((await performOperation(ctx,op('deploy'))).body,/clean repository/)
  assert.equal(calls.length,1)
})
