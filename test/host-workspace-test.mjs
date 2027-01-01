// The catalog of a PC, its permission and its folderless workspace. Disposable
// state and a disposable Worker only. No model or external service is used.
import assert from 'node:assert/strict'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {startHost} from '../host/runtime.mjs'
import {fixture as worker} from './server-fixture.mjs'

const workspaceName = '프로젝트 없음'
const workspaceOf = c => c?.projects.find(p => p.id === 'pc-workspace')
async function until(predicate) {
  for (let i = 0; i < 300; i++) {
    if (await predicate()) return
    await delay(10)
  }
  assert.fail('Expected host activity did not occur')
}

function setup(t) {
  const temp = mkdtempSync(join(tmpdir(), 'madang-workspace-'))
  const root = join(temp, 'root')
  mkdirSync(join(root, 'a'), {recursive: true})
  const provider = {id: 'codex', name: 'Codex', host: 'codex', home: join(temp, 'home'), executable: join(temp, 'tool.exe'),
    args: [], models: ['manual/model'], model: '', effort: '', enabled: true}
  const config = {origin: 'https://example.org', token: 'A'.repeat(43), hostId: 'host', name: 'Work', roots: [root],
    providers: [provider], permission: 'agent', userProviders: false, pcWorkspace: true, discoverGit: false}
  const api = {
    validateProvider: p => p, providerAvailable: () => true, providerEfforts: () => [],
    listModels: async () => ({models: [], efforts: []}), runProvider: async () => ({state: 'DONE', body: 'Done'}),
  }
  const s = {temp, root, config, state: join(temp, 'state'), api, workspaceDir: join(temp, 'work'), host: undefined}
  t.after(async () => {
    await s.host?.stop()
    rmSync(temp, {force: true, recursive: true, maxRetries: 5})
  })
  return s
}

test('the first catalog carries the permission and the workspace, and an unchanged one is not sent again', async t => {
  const s = setup(t), syncs = []
  const fetch = async (url, init) => {
    assert.equal(url.pathname, '/device/v1/sync')
    syncs.push(JSON.parse(init.body))
    return Response.json({ok: true, rooms: [], pending: [], cancelled: [], needCatalog: false})
  }
  s.host = await startHost(s.config, s.state, () => {}, {providers: s.api, fetch, workspaceDir: s.workspaceDir})
  await s.host.refresh()
  assert.equal(syncs[0].catalog.permission, 'agent')
  assert.deepEqual(workspaceOf(syncs[0].catalog), {id: 'pc-workspace', name: workspaceName})
  assert.ok(!JSON.stringify(syncs).includes(JSON.stringify(s.temp).slice(1, -1)))
  const before = syncs.length
  await s.host.refresh()
  assert.equal(syncs.length, before + 1)
  assert.equal(syncs.at(-1).catalog, undefined)
})

test('the real Worker shows the permission of each PC and its folderless workspace without creating a room', async t => {
  const server = await worker()
  const s = setup(t)
  const sha = value => createHash('sha256').update(value).digest('hex')
  const fresh = () => randomBytes(32).toString('base64url')
  try {
    server.initDisposable()
    await server.start({test: true})
    const origin = server.base
    const {PC_KEY} = JSON.parse(readFileSync(join(server.home, 'secrets.json'), 'utf8'))
    const call = async (path, body, headers, status = 200) => {
      const res = await fetch(origin + path, {
        method: body ? 'POST' : 'GET', headers: {'Content-Type': 'application/json', ...headers},
        body: body ? JSON.stringify(body) : undefined,
      })
      assert.equal(res.status, status, path + ': ' + res.status)
      return {data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0]}
    }
    const admin = body => call('/console/admin', body, {Authorization: 'Bearer ' + PC_KEY})
    const token = fresh(), otherToken = fresh(), setupToken = fresh(), password = fresh()
    await admin({op: 'host', hostId: 'host', name: 'Work', hash: sha(token)})
    await admin({op: 'host', hostId: 'other', name: 'Other', hash: sha(otherToken)})
    await admin({op: 'setup', hash: sha(setupToken)})
    const {data, cookie} = await call('/console/api/auth/master/setup',
      {mode: 'manual', password, confirmation: password, token: setupToken, saved: false}, {Origin: origin})
    const headers = {Origin: origin, Cookie: cookie, 'X-CSRF-Token': data.csrf}
    const web = async (path, body, status) => (await call('/console/api/' + path, body, headers, status)).data
    const hosts = async () => Object.fromEntries((await web('hosts')).hosts.map(h => [h.hostId, h]))
    await call('/console/api/hosts', undefined, {}, 401)

    assert.equal((await hosts()).other.permission, 'read', 'it has reported nothing yet')
    const otherCatalog = {hostId: 'other', name: 'Other', permission: 'ask-write', providers: [], projects: [{id: 'pc-workspace', name: workspaceName}, {id: 'drive', name: 'D:'}]}
    await call('/device/v1/sync', {hostId: 'other', catalog: otherCatalog}, {Authorization: 'Bearer ' + otherToken})
    s.host = await startHost({...s.config, token, origin}, s.state, () => {}, {providers: s.api, workspaceDir: s.workspaceDir})
    await until(async () => (await hosts()).host.permission === 'agent')
    const {host: pc, other} = await hosts()
    assert.equal(other.permission, 'ask-write')
    assert.equal(pc.projects.find(p => p.id === 'pc-workspace').name, workspaceName)
    // Reading the summary never opens a room.
    const roomsBefore = (await call('/device/v1/sync', {hostId: 'host'}, {Authorization: 'Bearer ' + token})).data.rooms
    assert.deepEqual(roomsBefore, [])

    const {job} = await web('project', {hostId: 'host', projectId: 'pc-workspace'})
    const {job: sibling} = await web('project',
      {hostId: 'host', projectId: 'pc-workspace', roomName: '검토', requestId: randomUUID()})
    assert.notEqual(job, sibling)
    for (const id of [job, sibling]) assert.equal((await web('room?job=' + id)).permission, 'agent')
    // The full history names a console room by project, room and PC, and finds it by those words.
    const found = async q => (await web('history?q=' + encodeURIComponent(q))).rooms
    assert.deepEqual((await found('검토')).map(r => [r.job, r.name]), [[sibling, {project: workspaceName, workspace: true, room: '검토', pc: pc.name}]])
    for (const q of ['프로젝트 없음', 'No project', 'NO PROJECT'])
      assert.deepEqual((await found(q)).map(r => r.job).sort(), [job, sibling].sort())
    // And by the words the page shows for them.
    const {job: drive} = await web('project', {hostId: 'other', projectId: 'drive'})
    for (const q of ['D 드라이브 · 기본 방', 'drive d', 'PC Other']) assert.deepEqual((await found(q)).map(r => r.job), [drive], q)
    assert.deepEqual((await found('기본 방')).map(r => r.job).sort(), [job, drive].sort())
    assert.deepEqual(await found('no such project'), [])
    assert.equal((await web('history-room?job=' + job)).room.name.room, null)
    // No job or path is exposed.
    const text = JSON.stringify(await web('hosts'))
    assert.ok(!text.includes(job) && !text.includes(sibling))
    assert.ok(!text.includes(JSON.stringify(s.temp).slice(1, -1)))
  } finally {
    await s.host?.stop()
    s.host = undefined
    await server.cleanup()
  }
})
