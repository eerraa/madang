import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Dispatcher, REPORT_HOLD_MS} from '../device/dispatcher.mjs'
import {codexExecMessages} from '../device/models.mjs'
import {REPORT_LIMIT, publicReport} from '../device/task.mjs'

const job = 'console/test'

test('isolated Codex exec sends only completed public commentary and keeps the final answer separate', () => {
  const reports = []
  const capture = codexExecMessages((text, meta) => reports.push([text, meta]))
  const item = (id,phase,text,type='agent_message') => capture({type:'item.completed',item:{type,id,phase,text}})
  item('r','commentary','private','reasoning')
  item('1','commentary','public')
  item('1','commentary','duplicate')
  assert.equal(item('2','final_answer','answer'),'answer')
  item('3','commentary','late')
  assert.equal(item('4',undefined,'legacy'),'legacy')
  assert.deepEqual(reports,[['public',{kind:'report'}]])
  // From when on a failure of the program takes nothing from the result.
  for (const [event,over] of [[{type:'item.completed',item:{type:'agent_message',text:'unmarked'}},false],[{type:'turn.failed'},false],
    [{type:'turn.completed'},true],[{type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'answer'}},true]]) {
    const one = codexExecMessages()
    one(event)
    assert.equal(one.over,over,JSON.stringify(event))
  }
})

// A device with a fake Worker. Each request is logged at start and end;
// a progress body listed in `gates` waits until the test releases it.
function setup(t, {status = () => 200} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'console-progress-'))
  let clock = 1_000_000, elapsed = 0
  t.mock.method(performance, 'now', () => elapsed)
  const log = [], gates = new Map(), events = []
  const fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    if (!body.state) return Response.json({tasks: []})
    const name = body.state === 'progress' ? 'progress:' + body.body : body.state
    events.push(body)
    log.push('send ' + name)
    if (gates.has(body.body)) await gates.get(body.body).promise
    log.push('done ' + name)
    const code = status(body)
    return Response.json(code < 300 ? {ok: true} : {error: 'no'}, {status: code})
  }
  const config = {origin: 'http://127.0.0.1:9', token: 'device-token-0123456789', job, state: join(dir, 'state'),
    profiles: {pc1: {id: 'instance', host: 'codex', cwd: dir}}, userProviders: false, timeoutMinutes: 60}
  const gate = body => {
    let release
    const promise = new Promise(r => { release = r })
    gates.set(body, {promise, release})
    return () => release()
  }
  const run = async runModel => {
    const d = new Dispatcher({config, fetch, runModel, now: () => clock, log: () => {}, retryMs: 10})
    d.open()
    t.after(() => { d.close(); rmSync(dir, {recursive: true, force: true, maxRetries: 5}) })
    d.accept({id: 'm1', job, target: 'pc1', kind: 'INSTRUCTION', instruction: 'm1', body: 'Read the file.', expiresAt: clock + 600_000})
    await d.settle()
    return d
  }
  return {run, log, events, gate, tick: (ms, wall = ms) => { elapsed += ms; clock += wall }, progress: () => events.filter(e => e.state === 'progress').map(e => e.body)}
}

const until = async test => { for (let i = 0; i < 200 && !test(); i++) await new Promise(r => setTimeout(r, 5)) }

test('reports skip the status throttle, keep the latest, hold off statuses and finish before the result', async t => {
  const f = setup(t)
  let late
  await f.run(async ctx => {
    const releaseFirst = f.gate('에이전트 시작 중')
    ctx.onProgress('에이전트 시작 중')
    await until(() => f.log.includes('send progress:에이전트 시작 중'))
    f.tick(500)
    ctx.onProgress('Pi 작업 중')                                // throttled status
    ctx.onProgress('먼저 구조를 봅니다.', {kind: 'report'})
    ctx.onProgress('설정 파일을 확인합니다.', {kind: 'report'})
    ctx.onProgress('Pi 작업 중')                                // never replaces a pending report
    releaseFirst()
    await until(() => f.log.includes('done progress:설정 파일을 확인합니다.'))
    f.tick(5000)
    ctx.onProgress('Pi 작업 중')                                // held behind the report
    f.tick(REPORT_HOLD_MS)
    ctx.onProgress('Pi 작업 중')
    await until(() => f.log.includes('done progress:Pi 작업 중'))
    f.tick(100)
    const releaseLast = f.gate('테스트를 실행합니다.')
    ctx.onProgress('테스트를 실행합니다.', {kind: 'report'})
    await until(() => f.log.includes('send progress:테스트를 실행합니다.'))
    setTimeout(releaseLast, 30)
    late = ctx.onProgress
    return {state: 'DONE', body: 'finished'}
  })
  late('늦은 보고', {kind: 'report'})
  late('늦은 상태')
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(f.progress(), ['에이전트 시작 중', '먼저 구조를 봅니다.', '설정 파일을 확인합니다.', 'Pi 작업 중', '테스트를 실행합니다.'])
  assert.deepEqual(f.events.map(e => e.state), ['started', 'progress', 'progress', 'progress', 'progress', 'progress', 'DONE'])
  // The last report's response arrived before the result was sent.
  assert.ok(f.log.indexOf('done progress:테스트를 실행합니다.') < f.log.indexOf('send DONE'))
  assert.deepEqual(f.events.map(e => e.reportNo ?? null), [null,null,1,2,null,3,null])
})

test('statuses go on 20 seconds after a report, also when the PC clock was set back meanwhile', async t => {
  const f = setup(t)
  await f.run(async ctx => {
    ctx.onProgress('설정 파일을 확인합니다.', {kind: 'report'})
    await until(() => f.log.includes('done progress:설정 파일을 확인합니다.'))
    f.tick(REPORT_HOLD_MS, -7_200_000)
    ctx.onProgress('Pi 작업 중')
    return {state: 'DONE', body: 'finished'}
  })
  assert.deepEqual(f.progress(), ['설정 파일을 확인합니다.', 'Pi 작업 중'])
})

test('a fast final answer drains pending notes before DONE even behind a slow request', async t => {
  const f = setup(t)
  await f.run(async ctx => {
    const release = f.gate('first')
    ctx.onProgress('first', {kind:'report'})
    await until(() => f.log.includes('send progress:first'))
    ctx.onProgress('second', {kind:'report'})
    ctx.onProgress('third', {kind:'report'})
    setTimeout(release, 20)
    return {state:'DONE', body:'ok'}
  })
  assert.deepEqual(f.progress(), ['first','second','third'])
  assert.ok(f.log.indexOf('done progress:third') < f.log.indexOf('send DONE'))
})

test('a lost report is retried once and a repeated body is not sent again', async t => {
  let failures = 1
  const f = setup(t, {status: body => body.state === 'progress' && body.body === '보고' && failures-- > 0 ? 503 : 200})
  await f.run(async ctx => {
    ctx.onProgress('보고', {kind: 'report'})
    await until(() => f.log.filter(x => x === 'done progress:보고').length === 2)
    f.tick(REPORT_HOLD_MS + 1)
    ctx.onProgress('보고', {kind: 'report'})
    await new Promise(r => setTimeout(r, 20))
    return {state: 'DONE', body: 'ok'}
  })
  assert.deepEqual(f.progress(), ['보고', '보고'])
  assert.deepEqual(f.events.filter(e => e.reportNo).map(e => e.reportNo), [1,1])
})

test('public reports are trimmed, bounded and never carry JSON or control characters', () => {
  assert.equal(publicReport('  파일을\r\n\r\n\r\n확인\u202e합니다.\u0007  '), '파일을\n\n확인합니다.')
  assert.equal(publicReport('{"state":"DONE","body":"x"}'), '')
  assert.equal(publicReport('[1,2]'), '')
  assert.equal(publicReport('{ 계획: 먼저 읽기 }'), '{ 계획: 먼저 읽기 }')
  assert.equal(publicReport(' \n\t'), '')
  assert.equal(publicReport(42), '')
  const long = publicReport('가'.repeat(498) + '😀'.repeat(10))
  assert.ok(long.length <= REPORT_LIMIT)
  assert.ok(long.endsWith('…'))
  assert.equal(/[\ud800-\udbff]…$/.test(long), false)
  assert.equal(publicReport('나'.repeat(REPORT_LIMIT)), '나'.repeat(REPORT_LIMIT))
})
