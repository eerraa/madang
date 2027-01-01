import assert from 'node:assert/strict'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import fsp from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join, parse} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {lock} from '../device/journal.mjs'
import {folderBrowser, folderGuard} from '../host/folders.mjs'
import {localDrives} from '../host/platform.mjs'
import {startHost} from '../host/runtime.mjs'
import {fixture as worker} from './server-fixture.mjs'

const job = 'console/p123'
const task = (id, more = {}) => ({
  job, id, target: 'pc1', instruction: id, kind: 'INSTRUCTION', expiresAt: Date.now() + 60000,
  mode: 'read', model: 'manual/model', effort: 'high', body: 'Check the project.', ...more,
})
const done = {state: 'DONE', body: 'Done', sessionId: 'session-123'}
// Where the PC keeps what belongs to this server, and in it one room.
const hash = s => createHash('sha256').update(s).digest('hex')
const serverState = f => join(f.state, hash(f.config.origin + ' ' + f.config.hostId).slice(0, 24))
const roomState = (f, id) => join(serverState(f), hash(id).slice(0, 32))
async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await delay(10)
  }
  assert.fail('Expected host activity did not occur')
}

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'madang-host-'))
  const root = join(temp, 'root'), state = join(temp, 'state')
  for (const leaf of ['a/.git', 'b/.git', 'group/nested/.git', 'obj', 'bin', '.hidden', 'node_modules', 'one/same/.git', 'two/same/.git'])
    mkdirSync(join(root, leaf), {recursive: true})
  const provider = {
    id: 'codex', name: 'Codex', host: 'codex', home: join(temp, 'private-home'), executable: join(temp, 'tool.exe'),
    args: ['private-arg'], models: ['manual/model'], model: 'model1', effort: 'medium', enabled: true,
  }
  const config = {
    origin: 'https://example.org', token: 'A'.repeat(43), hostId: 'host', name: 'Work',
    roots: [root], providers: [provider], permission: 'full', pcWorkspace: false, discoverGit: true, userProviders: false,
  }
  const f = {
    config, root, temp, state, provider, syncs: [], events: [], claims: [], runs: [], logs: [],
    rooms: [], queue: [], cancelled: [], need: false, options: {},
    bind(name, id = job) {
      const projectId = f.catalog.projects.find(p => p.name === name)?.id
      assert.ok(projectId)
      f.rooms.push({job: id, projectId, bindings: [{id: 'pc1', providerId: provider.id}]})
    },
    async fetch(url, init) {
      assert.equal(init.redirect, 'error')
      assert.equal(init.headers.authorization, 'Bearer ' + config.token)
      const b = JSON.parse(init.body)
      if (url.pathname === '/device/v1/sync') {
        f.syncs.push(b)
        if (f.offline) throw f.offline === true ? new Error(config.token) : f.offline
        if (f.revoked) return Response.json({error: 'Device unavailable'}, {status: 403})
        if (f.page) { f.page = false; return new Response('<html>Access denied by the proxy</html>', {status: 403}) }
        if (b.catalog) { f.catalog = b.catalog; f.need = false }
        if (b.folderReply) { f.reply = b.folderReply; f.query = undefined }
        if (b.createdFolder) {
          if (f.lostReceipt) return Response.json({}, {status:503})
          f.created = b.createdFolder
          f.create = undefined
        }
        return Response.json({ok: true, rooms: f.rooms, pending: f.queue.map(r => r.job), cancelled: f.cancelled, needCatalog: f.need,
          folderRequest: f.query, createFolder: f.create, folderProjects: f.folderProjects, settingsRequests: f.requests})
      }
      if (url.pathname === '/device/v1/claim') {
        f.claims.push(b)
        const tasks = f.queue.filter(r => r.job === b.job)
        f.queue = f.queue.filter(r => r.job !== b.job)
        return Response.json({ok: true, tasks})
      }
      if (f.grant && ['/device/v1/propose','/device/v1/decision'].includes(url.pathname))
        return Response.json(f.grant(url.pathname,b))
      assert.equal(url.pathname, '/device/v1/events')
      f.events.push(b)
      if (b.state === 'started') await f.started?.(b)
      return Response.json({ok: true})
    },
    api: {
      validateProvider: p => p,
      providerAvailable: () => true,
      providerEfforts: () => ['low','medium','high'],
      listModels: async () => ({models: ['from-cli', '--flag'], efforts: ['low','medium','high']}),
      runProvider: async ctx => { f.runs.push(ctx); return f.model ? f.model(ctx) : done },
    },
    start: async () => {
      f.host = await startHost(config, f.state, (...args) => f.logs.push(args), {providers: f.api, fetch: f.fetch, ...f.options})
      return f.host
    },
  }
  t.after(async () => {
    await f.host?.stop()
    rmSync(temp, {force: true, recursive: true, maxRetries: 5})
  })
  return f
}

test('the permission of this PC cannot be raised by a task or by resuming an old session', async t => {
  for (const [permission,mode,host,allowed] of [
    ['read','read','codex',true],['read','develop','codex',false],['read','agent','claude',false],['read','access','codex',false],
    ['ask-read','develop','codex',true],['ask-write','agent','pi',false],
    ['full','access','claude',false],['full','agent','agy',false],['agent','access','codex',false],['agent','access','pi',false],
    ['agent','agent','pi',true],['agent','agent','agy',true],['agent','agent','codex',true],
    ['access','access','pi',true],['access','access','agy',true],['access','agent','claude',true],['access','access','claude',true],
  ]) {
    const f=fixture(t)
    f.config.permission=permission
    f.provider.host=host
    const h=await f.start()
    f.bind('a')
    f.queue.push(task('m21',{mode,permission:'access'}))
    await h.refresh()
    await until(()=>f.events.some(e=>e.state===(allowed?'DONE':'BLOCKED')))
    assert.equal(f.runs.length,allowed?1:0)
    assert.equal(f.catalog.permission,permission)
    if (!allowed) assert.match(f.events.at(-1).body,/^이 PC 권한을 넘는 일이라 .* 이 PC 설정 → 권한에서/)
    else if (['agent','access'].includes(mode)) {
      assert.equal(f.runs[0].executionMode,mode)
      assert.equal(typeof f.runs[0].approveTool,mode==='agent'?'function':'undefined')
      assert.ok(!f.runs[0].prompt.includes('read-only worker'))
      f.queue.push(task('m22',{mode:'read',kind:'ANSWER',resume:true,instruction:'m21'}))
      await h.refresh()
      await until(()=>f.events.some(e=>e.id==='m22' && e.state==='BLOCKED'))
      assert.equal(f.runs.length,1)
    }
  }
})

test('two runner requests on one turn use separate digests and consume only their matching approvals',async t=>{
  const f=fixture(t)
  f.config.permission='agent'
  const asks=[],consumed=[]
  f.grant=(path,body)=>{
    assert.equal(body.id,'m42')
    if (path.endsWith('/propose')) {
      assert.equal(body.kind,'tool')
      assert.equal(body.summary,'Provider\nrequest')
      asks.push(body.digest)
    } else {
      assert.equal(body.digest,asks.at(-1))
      consumed.push(body.digest)
    }
    return {ok:true,state:'approved',expiresAt:Date.now()+60000}
  }
  const decisions=[]
  f.model=async ctx=>{
    decisions.push(...await Promise.all(['Provider\nrequest','Provider\nrequest','x'.repeat(4001)].map(ctx.approveTool)))
    return done
  }
  await f.start()
  f.bind('a')
  f.queue.push(task('m42',{mode:'agent'}))
  await f.host.refresh()
  await until(()=>f.events.some(e=>e.state==='DONE'))
  assert.deepEqual(decisions,[true,true,false])
  assert.deepEqual(consumed,asks)
  assert.equal(new Set(asks).size,2)
})

test('only a public, bounded catalog crosses the wire; heartbeat omits unchanged data', async t => {
  const f = fixture(t)
  symlinkSync(f.temp, join(f.root, 'external'), 'junction')
  const h = await f.start()
  await until(() => f.catalog?.providers[0].models.includes('from-cli'))
  assert.deepEqual(h.status(), {online: true, projects: f.catalog.projects.length, active: 0})
  const names = f.catalog.projects.map(p => p.name)
  assert.ok(names.includes('root') && names.includes('a') && names.includes('nested'))
  assert.equal(new Set(names).size, names.length)
  assert.equal(names.filter(s => s.startsWith('same')).length, 2)
  for (const name of ['external','bin','obj','.hidden','node_modules','.git']) assert.ok(!names.includes(name))
  assert.ok(f.catalog.projects.every(p => /^p[0-9a-f]{24}$/.test(p.id)))
  const wire = JSON.stringify(f.syncs)
  for (const secret of ['private-arg','private-home','tool.exe',f.config.token,'--flag']) assert.ok(!wire.includes(secret))
  assert.deepEqual(f.catalog.providers[0].models, ['model1','manual/model','from-cli'])
  assert.ok(!wire.includes(JSON.stringify(f.temp).slice(1,-1)))
  f.bind('a')
  await h.refresh()
  assert.deepEqual(f.syncs.at(-1), {hostId: 'host', projectPaths: [{id: f.rooms[0].projectId, folder: join(f.root, 'a')}]})
  await h.refresh()
  assert.deepEqual(f.syncs.at(-1), {hostId: 'host'})
  assert.equal(f.claims.length, 0)
  f.rooms = []
  await h.refresh()
  assert.deepEqual(f.syncs.at(-1), {hostId: 'host', projectPaths: []})
  f.rooms = [{job, projectId: 'p'+'0'.repeat(24), bindings: []}]
  await h.refresh()
  assert.deepEqual(f.syncs.at(-1), {hostId: 'host', projectPaths: []}, 'the open folder is no longer accessible')
  f.need = true
  await h.refresh()
  assert.deepEqual(f.syncs.at(-1).catalog, f.catalog)
  mkdirSync(join(f.root, 'new', '.git'), {recursive: true})
  await h.refresh()
  assert.ok(f.catalog.projects.some(p => p.name === 'new'))
  await assert.rejects(f.start(), /Another dispatcher/)
})

test('a new project is found after a minute, also when the PC clock was set back meanwhile', async t => {
  const f = fixture(t), elapsed = performance.now, now = Date.now
  let tell, later = false
  f.api.listModels = () => new Promise(resolve => { tell = () => resolve({models: ['from-cli'], efforts: ['low']}) })
  t.mock.method(performance, 'now', () => elapsed.call(performance) + (later && 61_000))
  t.mock.method(Date, 'now', () => now() - (later && 7_200_000))
  await f.start()
  mkdirSync(join(f.root, 'new', '.git'), {recursive: true})
  later = true
  tell()                                                        // one more sync, not a refresh that always looks
  await until(() => f.catalog.projects.some(p => p.name === 'new'))
})

test('configured effort stays separate from the ordered choices before and after discovery', async t => {
  const f = fixture(t)
  f.provider.effort = 'high'
  f.api.providerEfforts = () => ['low', 'medium', 'high', 'xhigh']
  f.api.listModels = async () => ({
    models: ['discovered'],
    efforts: ['high', 'max', 'none', 'medium', 'ultra', 'minimal', 'low', 'high', 'xhigh', 'unknown'],
  })
  await f.start()
  await until(() => f.catalog.providers[0].models.includes('discovered'))
  assert.deepEqual(f.syncs[0].catalog.providers[0].efforts, ['low', 'medium', 'high', 'xhigh'])
  assert.equal(f.catalog.providers[0].effort, 'high')
  assert.deepEqual(f.catalog.providers[0].efforts,
    ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
})

test('PC folder lookup is bounded, private and driven only by opaque project ids', async t => {
  const f = fixture(t)
  for (let i = 0; i < 202; i++) mkdirSync(join(f.root, 'a', 'child-' + i))
  f.config.providers.push({...f.provider, id: 'second', host: 'claude'})
  f.requests = [{id:'pending', section:'tools'}]
  const h = await f.start()
  assert.deepEqual(h.requests(), f.requests)
  assert.deepEqual(f.catalog.providers.map(p => p.fork), [false, true])
  f.requests = undefined
  const query = parentId => askFolders(f, parentId), root = await query()
  assert.deepEqual(h.requests(), [])
  assert.equal(root.folders.length, 1)
  assert.equal(root.folders[0].name, 'root')
  const dirs = await query(f.catalog.projects.find(p => p.name === 'a').id)
  assert.equal(dirs.truncated, true)
  assert.equal(dirs.folders.length, 200)
  assert.ok(dirs.folders.every(p => Object.keys(p).sort().join(',') === 'id,name'))
  assert.equal((await query('../outside')).unavailable, true)
  assert.equal((await query('p' + '0'.repeat(24))).unavailable, true)
  assert.ok(!JSON.stringify(f.syncs).includes(JSON.stringify(f.temp).slice(1,-1)))
  await h.stop()
  f.config.userProviders = true
  await f.start()
  assert.equal(f.catalog.providers[0].fork, true)
})

async function askFolders(f, parentId) {
  f.reply = undefined
  f.query = {requestId: randomUUID(), parentId}
  await f.host.refresh()
  await until(() => f.reply)
  return f.reply
}
const creation = (parentId, name) => ({requestId:randomUUID(), parentId, name, expiresAt:Date.now()+60000})
async function askCreate(f, command) {
  f.created = undefined
  f.create = command
  await f.host.refresh()
  assert.equal(f.created?.requestId, command.requestId)
  return f.created
}

test('the folder of a lead is named without letting anyone work there', async t => {
  const f = fixture(t)
  const h = await f.start()
  const inside = h.place(join(f.root, 'a'))
  assert.deepEqual(inside, {projectId: f.catalog.projects.find(p => p.name === 'a').id, name: 'a', runs: true})
  mkdirSync(join(f.root, 'a', 'src'))
  assert.deepEqual(h.place(join(f.root, 'a', 'src')), inside, 'a folder of a known project is that project')
  const outside = join(f.temp, 'elsewhere')
  assert.equal(h.place(outside), undefined)
  mkdirSync(outside)
  const there = h.place(outside)
  assert.deepEqual([there.name, there.runs], ['elsewhere', false])
  assert.match(there.projectId, /^p[a-f0-9]{24}$/)
  for (const no of [f.state, f.temp, parse(f.temp).root, 'relative', undefined, 7]) assert.equal(h.place(no), undefined)
  symlinkSync(outside, join(f.temp, 'link'), 'junction')
  assert.deepEqual(h.place(join(f.temp, 'link')), there)
  // It lasts over a restart, and works once the owner allows the folder.
  await h.stop()
  f.folderProjects = [{id: there.projectId, available: false}]
  await f.start()
  await f.host.refresh()
  assert(!f.syncs.some(s => s.folderAvailability?.length))
  await f.host.stop()
  f.config.roots = [f.root, outside]
  await f.start()
  await until(() => f.catalog.projects.some(p => p.id === there.projectId))
})

test('a created folder under Git survives a lost reply, restart and room launch', async t => {
  const f = fixture(t)
  const h = await f.start()
  const parentId = f.catalog.projects.find(p => p.name === 'a').id
  const request = creation(parentId, '한글 project')
  const path = join(f.root, 'a', request.name)
  f.create = request
  f.lostReceipt = true
  await h.refresh()
  assert.equal(h.status().online, false)
  assert.deepEqual(readdirSync(path), [])
  const receipt = f.syncs.at(-1).createdFolder
  assert.match(receipt.folder.id, /^p[a-f0-9]{24}$/)
  assert.deepEqual(receipt, {requestId:request.requestId, folder:{id:receipt.folder.id, name:request.name}})
  await h.stop()
  f.lostReceipt = false
  await f.start()
  assert.deepEqual(f.created, receipt)
  assert.deepEqual(await askCreate(f, request), receipt)
  assert.ok(!f.catalog.projects.some(p => p.id === receipt.folder.id))
  assert.equal((await askCreate(f, {...request, name:'different'})).error, 'invalid')
  assert.equal(existsSync(join(f.root,'a','different')), false)
  assert.equal((await askCreate(f, creation(parentId, request.name))).error, 'exists')
  const child = await askCreate(f, creation(receipt.folder.id, 'child'))
  assert.ok(child.folder.id)
  f.folderProjects = [{id:receipt.folder.id, available:true}]
  f.rooms = [{job, projectId:receipt.folder.id, bindings:[{id:'pc1',providerId:f.provider.id}]}]
  await f.host.stop()
  f.queue.push(task('m1'))
  await f.start()
  await until(() => f.runs.length === 1 && !f.host.status().active)
  assert.equal(f.runs[0].profile.cwd, path)
  await f.host.refresh()
  assert.deepEqual(f.syncs.flatMap(s => s.projectPaths ?? []), [{id: receipt.folder.id, folder: path}])
  assert.ok(!JSON.stringify(f.syncs.map(({projectPaths, ...rest}) => rest)).includes(JSON.stringify(f.temp).slice(1,-1)))
  renameSync(path, join(f.root, 'a', 'old'))
  assert.equal((await askCreate(f, request)).error, 'unavailable')
  assert.equal(existsSync(path), false)
  mkdirSync(path)
  assert.equal((await askCreate(f, request)).error, 'unavailable')
})

test('folder creation rejects unsafe names, unknown parents, expired work and existing children', async t => {
  const f = fixture(t)
  await f.start()
  const parentId = f.catalog.projects.find(p => p.name === 'a').id
  const parent = join(f.root, 'a')
  const invalid = ['', ' ', ' test', 'test ', 'test.', '.hidden', '.git', '..', '../out', 'child/grandchild',
    'child\\other', 'X:folder', 'x|y', 'x?', 'x*', 'x<y', 'y>z', 'a"b', 'name\nx', 'x\u0000y', 'a\u202eb',
    '\ud800', 'x'.repeat(81), 'NUL', 'prn.txt', 'Con..txt', 'com1', 'com².txt', 'LPT9', 'lpt³', 'AUx .txt',
    'CONIN$', 'CONOUT$.txt', 'node_modules', 'build', 'windows', 'AppData', 123, null]
  for (const name of invalid) {
    const cmd = creation(parentId,name)
    assert.deepEqual(await askCreate(f, cmd), {requestId:cmd.requestId,error:'invalid'})
  }
  assert.equal((await askCreate(f,creation('../unknown','x'))).error,'invalid')
  assert.equal((await askCreate(f,creation('p'+'f'.repeat(24),'x'))).error,'unavailable')
  assert.equal((await askCreate(f,{...creation(parentId,'x'),expiresAt:Date.now()-1})).error,'unavailable')
  assert.deepEqual(readdirSync(parent), ['.git'])
  const cmd = creation(parentId, 'existing')
  mkdirSync(join(parent,cmd.name))
  assert.equal((await askCreate(f,cmd)).error,'exists')
  renameSync(join(parent,cmd.name),join(parent,'moved'))
  assert.equal((await askCreate(f,cmd)).error,'exists')
  assert.equal(existsSync(join(parent,cmd.name)),false)
  assert.equal((await askCreate(f,creation(parentId,'a'.repeat(80)))).folder.name.length,80)
})

test('where agents only read the owner can still make a folder, but none in a private path, behind a junction or in a removed root', async t => {
  const f = fixture(t)
  f.config.permission = 'read'
  await f.start()
  const root = f.catalog.projects.find(p => p.name === 'root').id
  const path = join(f.root,'a')
  assert.ok((await askCreate(f,creation(root,'mine'))).folder.id)
  await f.host.stop()
  f.config.roots = [f.temp, f.root]
  await f.start()
  const temp = f.catalog.projects.find(p => p.name.startsWith('madang-host-')).id
  assert.equal((await askCreate(f,creation(temp,'state'))).error,'unavailable')
  const project = (await askFolders(f,root)).folders.find(p => p.name === 'a')
  const original = join(f.temp,'moved')
  renameSync(path,original)
  symlinkSync(original,path,'junction')
  assert.equal((await askCreate(f,creation(project.id,'new'))).error,'unavailable')
  assert.ok(!existsSync(join(original,'new')))
  await f.host.stop()
  f.config.roots = []
  await f.start()
  assert.equal((await askCreate(f,creation(root,'new'))).error,'unavailable')
  assert.ok(!existsSync(join(f.root,'new')))
})

test('claim only assigned projects; retain provider, model and effort when continuing after restart', async t => {
  const f = fixture(t)
  const h = await f.start()
  f.bind('a')
  f.rooms.push({job: 'console/p999', projectId: '../escape', bindings: f.rooms[0].bindings})
  f.queue.push(task('m1'), task('m99', {job: 'console/p999'}))
  await h.refresh()
  await until(() => f.events.some(e => e.state === 'DONE'))
  assert.deepEqual(f.claims, [{job, labels: ['pc1']}])
  assert.deepEqual(f.events.map(e => e.state), ['started','progress','DONE'])
  assert.equal(f.runs[0].profile.cwd, join(f.root, 'a'))
  assert.equal(f.runs[0].config.token, undefined)
  await h.stop()
  f.queue.push(task('m1'), task('m2', {kind: 'ANSWER', instruction: 'm1', model: 'new', effort: 'low', resume: true}))
  await f.start()
  await until(() => f.events.some(e => e.id === 'm2' && e.state === 'DONE'))
  assert.equal(f.runs.length, 2)
  assert.equal(f.runs[1].sessionId, done.sessionId)
  assert.equal(f.runs[1].resume, true)
  assert.equal(f.runs[1].profile.model, 'manual/model')
  assert.equal(f.runs[1].profile.effort, 'high')
  await f.host.stop()
  f.provider.home = join(f.temp, 'other')
  f.queue.push(task('m3', {kind: 'ANSWER', instruction: 'm1', resume: true}))
  await f.start()
  await until(() => f.events.some(e => e.id === 'm3' && e.state === 'BLOCKED'))
  assert.equal(f.runs.length, 2)
})

test('one locked room cannot starve another; the held room resumes after the lock is released', async t => {
  const f = fixture(t), h = await f.start(), held = 'console/held'
  f.bind('a', held)
  f.bind('b', job)
  const dir = roomState(f, held)
  mkdirSync(dir, {recursive:true})
  const unlock = lock(dir)
  try {
    f.queue.push(task('m1', {job:held}), task('m2'))
    await h.refresh()
    assert.deepEqual(f.claims.map(c => c.job), [job], 'the healthy room claims immediately')
    assert.equal(h.status().online, true, 'the server answered; only the first journal is unavailable')
    assert.match(h.status().error, /다른 프로그램을 닫고/)
    await until(() => f.events.some(e => e.id === 'm2' && e.state === 'DONE'))
  } finally { unlock() }
  await h.refresh()
  await until(() => f.events.some(e => e.id === 'm1' && e.state === 'DONE'))
  assert.equal(h.status().error, undefined)
  assert.deepEqual(f.claims.map(c => c.job), [job, held])
  assert.equal(f.runs.length, 2)
})

test('a damaged list of folders is made anew, and a damaged record stops only its room and is named', async t => {
  const f = fixture(t), journal = join(roomState(f, job), 'journal.sqlite'), folders = join(serverState(f), 'folders.sqlite')
  mkdirSync(roomState(f, job), {recursive: true})
  for (const file of [journal, folders]) writeFileSync(file, Buffer.alloc(4096))
  const h = await f.start()
  assert.equal(h.status().online, true)
  assert.ok(existsSync(folders + '.damaged'))
  f.bind('a')
  f.queue.push(task('m1'))
  await h.refresh()
  await until(() => f.catalog.unreadable)
  assert.deepEqual(f.catalog.unreadable, [job])
  for (const text of [h.status().error, h.status().errorEn]) assert.ok(text.includes(journal), text)
  renameSync(journal, journal + '.damaged')
  await h.refresh()
  await until(() => f.events.some(e => e.id === 'm1' && e.state === 'DONE') && !f.catalog.unreadable)
  assert.equal(h.status().error, undefined)
})

test('a full disk is named instead of the connection, in the room too, and what waited goes on once there is space', async t => {
  const f = fixture(t), journal = join(roomState(f, job), 'journal.sqlite'), exec = DatabaseSync.prototype.exec, later = setTimeout
  let full = true, record
  // SQLite refuses to write, as on a full disk. What waits five seconds for its next try waits less here.
  const disk = is => { full = is; exec.call(record, 'PRAGMA query_only=' + +is) }
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (sql === 'BEGIN IMMEDIATE') { record = this; disk(full) }
    exec.call(this, sql)
  })
  t.mock.method(globalThis, 'setTimeout', (go, ms, ...rest) => later(go, ms === 5000 ? 20 : ms, ...rest))
  let afterReport = () => {}
  f.options.fetch = async (url, init) => {
    const r = await f.fetch(url, init)
    if (f.events.at(-1)?.state === 'DONE') afterReport()
    return r
  }
  const h = await f.start()
  const named = () => [h.status().error, h.status().errorEn].every(text => text?.includes(journal)) && /저장 공간/.test(h.status().error)
  const over = id => f.events.some(e => e.id === id && e.state === 'DONE') && !f.catalog.unreadable && !h.status().error
  f.bind('a')
  f.queue.push(task('m1'))
  await h.refresh()
  await until(() => f.catalog.unreadable)
  // The server offers what was not confirmed once more.
  f.queue.push(task('m1'))
  for (let i = 0; i < 3; i++) {
    await h.refresh()
    assert.deepEqual([h.status().online, named(), f.catalog.unreadable], [true, true, [job]], h.status().error)
  }
  full = false
  await until(() => over('m1'))
  // What an agent came to is not lost either.
  f.model = () => { full = true; return done }
  f.queue.push(task('m2'))
  await h.refresh()
  await until(named)
  await h.refresh()
  assert.deepEqual(f.catalog.unreadable, [job])
  full = false
  await until(() => over('m2'))
  // The server has the result, and this PC cannot note that.
  f.model = undefined
  afterReport = () => { afterReport = () => {}; disk(true) }
  f.queue.push(task('m3'))
  await h.refresh()
  await until(named)
  disk(false)
  await h.refresh()
  await until(() => over('m3'))
  assert.equal(f.runs.length, 3)
})

test('cancel one running project without interrupting another; revocation stops the host', async t => {
  const f = fixture(t)
  const h = await f.start()
  f.bind('a')
  f.bind('b', 'console/p456')
  f.model = ctx => new Promise(resolve => ctx.signal.addEventListener('abort', () => resolve(done), {once: true}))
  f.queue.push(task('m1'), task('m2', {job: 'console/p456'}))
  await h.refresh()
  await until(() => f.runs.length === 2)
  assert.equal(h.status().active, 2)
  f.cancelled.push('m1')
  await h.refresh()
  await until(() => h.status().active === 1)
  assert.equal(f.runs.find(r => r.profile.cwd === join(f.root, 'a')).signal.aborted, true)
  assert.equal(f.runs.find(r => r.profile.cwd === join(f.root, 'b')).signal.aborted, false)
  f.revoked = true
  await h.refresh()
  assert.equal(h.status().online, false)
  assert.equal(h.status().active, 0)
  assert.ok(f.runs.every(r => r.signal.aborted))
  assert.ok(!f.events.some(e => e.state === 'DONE'))
})

test('a refusal that is not from the server stops no agent', async t => {
  const f = fixture(t)
  let finish
  f.model = ({signal}) => new Promise(resolve => {
    finish = () => resolve(done)
    signal.addEventListener('abort', () => resolve({interrupted: true}))
  })
  const h = await f.start()
  f.bind('a')
  f.queue.push(task('m31'))
  await h.refresh()
  await until(() => finish)
  f.page = true
  await h.refresh()
  assert.deepEqual([h.status().online, h.status().active], [false, 1])
  await h.refresh()
  assert.deepEqual([h.status().online, h.status().active], [true, 1])
  finish()
  await until(() => f.events.some(e => e.state === 'DONE'))
})

test('reject invalid selections and recheck project identity immediately before launch', async t => {
  const f = fixture(t)
  const h = await f.start()
  f.bind('a')
  f.started = () => {
    renameSync(join(f.root, 'a'), join(f.root, 'old'))
    symlinkSync(f.temp, join(f.root, 'a'), 'junction')
  }
  f.queue.push(task('m1', {model: '--flag'}), task('m2', {effort: 'invalid'}), task('m3'))
  await h.refresh()
  await until(() => f.events.filter(e => e.state === 'BLOCKED').length === 3)
  assert.equal(f.runs.length, 0)
  assert.deepEqual(f.events.filter(e => e.state === 'started').map(e => e.id), ['m3'])
})

test('offline startup and unavailable model lists recover without exposing private configuration', async t => {
  const f = fixture(t)
  f.offline = true
  f.api.listModels = async () => { throw Error(f.config.token) }
  const h = await f.start()
  assert.equal(h.status().online, false)
  assert.match(h.status().error, /마당 서버에 연결할 수 없습니다/)
  // What the network has put in between is said, when it can be told.
  f.offline = Object.assign(new TypeError('fetch failed'), {cause: {code: 'SELF_SIGNED_CERT_IN_CHAIN'}})
  await h.refresh()
  assert.match(h.status().errorEn, /certificate of the server is not trusted/)
  await h.refresh()
  assert.ok(!JSON.stringify([h.status(), f.logs]).includes(f.config.token))
  f.offline = false
  await h.refresh()
  assert.equal(h.status().online, true)
  await h.refresh()
  assert.deepEqual(f.logs.map(([event]) => event), ['host-sync-failed', 'host-online'], 'said when it changes, not at every sync')
  assert.deepEqual(f.catalog.providers[0].models, ['model1', 'manual/model'])
  const probe = {...f.provider, model:'', models:[], modelEfforts:{}}
  const result = {models:['astra'], efforts:['high','persistent'], modelEfforts:{astra:['persistent']}, discovered:true}
  h.discovered({...probe,home:f.temp},false,result)
  h.discovered(probe,true,result)
  h.discovered({...probe,models:['unsaved']},false,result)
  await h.refresh()
  assert.deepEqual(f.catalog.providers[0].models, ['model1', 'manual/model'])
  h.discovered(probe,false,result)
  await until(() => f.catalog.providers[0].models.includes('astra'))
  h.discovered(probe,false,{discovered:false})
  await h.refresh()
  assert.deepEqual(f.catalog.providers[0].modelEfforts, {astra:['persistent']})
  await h.stop()
  f.config.origin = 'http://example.org'
  await assert.rejects(f.start(), /Invalid host/)
  f.config.origin = 'http://127.0.0.1:8787'
  f.config.providers = []
  f.config.roots = []
  await f.start()
  assert.deepEqual(f.catalog.projects, [])
  assert.deepEqual(f.catalog.providers, [])
})

test('slow CLI discovery never blocks manual choices, heartbeat or shutdown', async t => {
  const f = fixture(t)
  let lookup
  f.api.listModels = (_, {signal}) => new Promise(resolve => {
    lookup = signal
    signal.addEventListener('abort', () => resolve({models: ['late']}), {once: true})
  })
  const h = await f.start()
  assert.ok(lookup)
  assert.deepEqual(f.catalog.providers[0].models, ['model1', 'manual/model'])
  assert.ok(f.catalog.providers[0].efforts.includes('high'))
  f.bind('a')
  f.queue.push(task('m1'))
  await Promise.all([h.refresh(), h.refresh(), h.refresh()])
  await until(() => f.runs.length === 1 && !h.status().active)
  assert.equal(f.claims.length, 1)
  const before = f.syncs.length
  await Promise.all([h.stop(), h.stop()])
  assert.ok(lookup.aborted)
  await h.refresh()
  assert.equal(f.syncs.length, before)
})

test('nested Git discovery lists the roots and repositories, and no folderless workspace unless asked', async t => {
  const f = fixture(t)
  const h = await f.start()
  await until(() => f.catalog?.providers[0].models.includes('from-cli'))
  const names = f.catalog.projects.map(p => p.name)
  assert.ok(names.includes('root') && names.includes('a') && names.includes('nested'))  // roots and repos
  assert.ok(!names.includes('group'))  // plain child, no repo
  assert.ok(!f.catalog.projects.some(p => p.id === 'pc-workspace'))
  assert.equal(h.status().projects, f.catalog.projects.length)
  // A room pointed at the absent workspace never binds, claims or runs.
  f.rooms.push({job, projectId: 'pc-workspace', bindings: [{id: 'pc1', providerId: f.provider.id}]})
  f.queue.push(task('m1'))
  await h.refresh()
  await h.refresh()
  assert.equal(f.runs.length, 0)
  assert.equal(f.claims.length, 0)
})

test('a chosen folder is a project whatever its name, and a chosen repository is searched too', async t => {
  const f = fixture(t), [dotfiles, build] = ['.dotfiles', 'build'].map(name => join(f.temp, 'chosen', name))
  for (const repo of [dotfiles, build, join(dotfiles, 'tools', 'child'), join(dotfiles, 'vendor', 'other')])
    mkdirSync(join(repo, '.git'), {recursive: true})
  f.config.roots = [dotfiles, build]
  const h = await f.start()
  assert.deepEqual(f.catalog.projects.map(p => p.name).sort(), ['.dotfiles', 'build', 'child'])
  assert.deepEqual((await askFolders(f)).folders.map(p => p.name), ['.dotfiles', 'build'])
  assert.equal(h.place(build).runs, true)
  f.bind('build')
  f.queue.push(task('m1'))
  await h.refresh()
  await until(() => f.events.some(e => e.state === 'DONE'))
  assert.equal(f.runs[0].profile.cwd, build)
})

test('every folder has a name that the server takes, and names that look the same are told apart', async t => {
  const f = fixture(t), long = '긴'.repeat(101)
  for (const leaf of [long, '👩‍💻 앱', '가', '가'.normalize('NFD')]) mkdirSync(join(f.root, 'names', leaf, '.git'), {recursive: true})
  // The folders above two of them differ only at the end, or only in what a long name leaves out.
  const above = ['p'.repeat(40) + '-alpha', 'p'.repeat(40) + '-beta'], middle = ['q', 'r'].map(c => 'm'.repeat(24) + c + 'm'.repeat(24))
  for (const [i, at] of [...above, ...middle].entries()) mkdirSync(join(f.root, 'names', at, i < 2 ? 'backend' : 'front', '.git'), {recursive: true})
  // A folder beyond the first 800 of a search.
  for (let i = 0; i < 820; i++) mkdirSync(join(f.root, 'many', 'n' + i), {recursive: true})
  mkdirSync(join(f.root, 'many', 'zz', 'last', '.git'), {recursive: true})
  const h = await f.start()
  const names = f.catalog.projects.map(p => p.name)
  for (const name of ['긴'.repeat(99) + '…', '👩💻 앱', 'same · one', 'same · two', 'last', `backend · ${'p'.repeat(19)}…${'p'.repeat(14)}-alpha`, `backend · ${'p'.repeat(19)}…${'p'.repeat(15)}-beta`])
    assert.ok(names.includes(name), name)
  assert.equal(names.filter(n => /^front · [0-9a-f]{6}$/.test(n)).length, 2)
  assert.equal(names.filter(n => /^(?:가|\u1100\u1161) · [0-9a-f]{6}$/.test(n)).length, 2)
  assert.equal(new Set(names.map(n => n.normalize())).size, names.length)
  assert.ok(names.every(n => n.length <= 100 && !/[\p{Cc}\p{Cf}\\/]/u.test(n)))
  assert.deepEqual([h.status().missing, h.status().partial], [undefined, undefined])
})

test('a folder opened beside one of the same name is told apart from it', async t => {
  const f = fixture(t)
  f.config.discoverGit = false
  for (const leaf of ['alpha', 'beta']) mkdirSync(join(f.root, leaf, 'backend'), {recursive: true})
  const h = await f.start()
  const open = async (parentId, name) => (await askFolders(f, parentId)).folders.find(p => p.name === name)
  const root = (await open(undefined, 'root')).id
  const first = await open((await open(root, 'alpha')).id, 'backend'), second = await open((await open(root, 'beta')).id, 'backend')
  f.folderProjects = [{...first, available: true}]
  await h.refresh()
  assert.ok(await open((await open(root, 'beta')).id, 'backend · beta'))
  // Chosen from lists that were made before either was: this PC, which alone knows their paths, says what to call them.
  f.folderProjects = [first, second].map(folder => ({...folder, available: true}))
  await h.refresh()
  await h.refresh()
  const told = [{...first, name: 'backend · alpha', available: true}, {...second, name: 'backend · beta', available: true}]
  assert.deepEqual(f.syncs.at(-1).folderAvailability, told)
  f.folderProjects = told
  await h.refresh()
  await h.refresh()
  assert.equal(f.syncs.at(-1).folderAvailability, undefined, 'and once is enough')
})

test('a network folder that is away holds up nothing else, and is named on this PC', async t => {
  const f = fixture(t), away = '\\\\198.51.100.9\\share\\project'
  f.config.roots = [f.root, away, join(f.temp, 'gone')]
  f.options.look = () => new Promise(() => {})
  const began = performance.now(), h = await f.start()
  f.bind('a')
  f.queue.push(task('m1'))
  await h.refresh()
  await until(() => f.events.some(e => e.state === 'DONE'))
  assert.ok(performance.now() - began < 10_000)
  assert.deepEqual([h.status().online, h.status().missing], [true, [away, join(f.temp, 'gone')]])
  assert.ok(!JSON.stringify(f.syncs).includes('198.51.100.9'))
})

test('the server of a network folder, or a drive where nothing was chosen, is asked once at a time and tells when it is back', async () => {
  const root = '\\\\198.51.100.9\\share\\project', opened = 'Q:\\opened'
  const asked = [], answers = []
  let back = 0
  const guard = folderGuard([root, 'C:\\project'], () => back++, path => { asked.push(path); return new Promise(resolve => answers.push(resolve)) })
  for (const path of [opened, 'C:\\opened']) guard.watch(path)
  await guard.ask()
  await guard.ask()
  assert.deepEqual([asked, back], [[root, 'Q:\\'], 0])
  for (const path of [root, opened]) assert.deepEqual([guard.folder(path), guard.ready(path)], [false, false])
  for (const answer of answers) answer()
  await Promise.all([root, opened].map(guard.answer))
  assert.equal(back, 2)
})

const onWindows = {skip: process.platform !== 'win32'}
test('with full access every folder on a drive is open but the private ones and those of Windows, otherwise only what was chosen', onWindows, async t => {
  const f = fixture(t), share = '\\\\server\\share\\plans'
  const guard = {watch() {}, folder: () => true, ready: () => true, answer() {}}
  const open = ['C:\\', 'D:\\', 'D:\\any\\node_modules', 'C:\\Recovery tools', 'C:\\Users\\me', 'C:\\work\\app', share + '\\2027']
  const shut = ['C:\\Users\\me\\.madang', 'C:\\Users\\me\\.madang\\host\\rooms', 'C:\\$Recycle.Bin', 'D:\\System Volume Information\\x',
    'D:\\Recovery', 'c:\\config.msi', '\\\\server\\other', 'relative']
  for (const [full, drives, top, allowed] of [
    [true, ['C:\\', 'D:\\'], ['C:', 'D:', 'plans', 'work'], open],
    [false, [], ['plans', 'work · C:', 'work · E:'], open.slice(-2)],
  ]) {
    const browser = folderBrowser(f.temp, ['C:\\work', 'E:\\work', share], ['C:\\Users\\me\\.madang'], full, guard)
    try {
      const {folders} = await browser.browse({requestId: randomUUID()}, new Map(), drives, new AbortController().signal)
      assert.deepEqual(folders.map(p => p.name), top)
      assert.deepEqual([...open, ...shut].filter(browser.allowed), allowed)
    } finally { browser.close() }
  }
})

test('a folder outside the chosen ones is listed, made and worked in while this PC has full access', async t => {
  const f = fixture(t), deep = join(f.temp, 'elsewhere', 'deep')
  mkdirSync(deep, {recursive: true})
  Object.assign(f.config, {permission: 'access', discoverGit: false})
  f.options.drives = async () => [f.temp]                        // in place of a drive
  await f.start()
  const list = parentId => askFolders(f, parentId)
  const named = ({folders}, name) => folders.find(p => p.name === name).id
  const {folders: [drive, ...more]} = await list()
  assert.deepEqual(more, [], 'the chosen folder lies on it')
  const inside = await list(drive.id)
  assert.deepEqual(inside.folders.map(p => p.name), ['elsewhere', 'root'], 'what belongs to Madang is not named')
  const elsewhere = named(inside, 'elsewhere'), id = named(await list(elsewhere), 'deep')
  assert.ok((await askCreate(f, creation(drive.id, 'made'))).folder.id)
  assert.ok(existsSync(join(f.temp, 'made')))
  assert.deepEqual(f.catalog.projects.map(p => p.name), ['root'], 'only a chosen folder is a project by itself')
  f.folderProjects = [{id, name: 'deep', available: true}]
  f.rooms = [{job, projectId: id, bindings: [{id: 'pc1', providerId: f.provider.id}]}]
  f.queue.push(task('m1', {mode: 'access'}))
  await f.host.refresh()
  await until(() => f.events.some(e => e.state === 'DONE'))
  assert.equal(f.runs[0].profile.cwd, deep)
  // Without it the folder is out of reach at once.
  await f.host.stop()
  f.config.permission = 'agent'
  f.queue.push(task('m2', {mode: 'agent'}))
  await f.start()
  await f.host.refresh()
  assert.deepEqual(f.syncs.at(-1).folderAvailability, [{id, available: false, name: 'deep'}])
  assert.deepEqual([f.runs.length, f.claims.length], [1, 1])
  assert.deepEqual((await list()).folders.map(p => p.name), ['root'])
  assert.equal((await list(elsewhere)).unavailable, true)
})

test('what belongs to Madang and Ilson is shut wherever it lies, also a folder behind a link that is made only later', async t => {
  const f = fixture(t), usual = process.env.ILSON_HOME, real = join(f.temp, 'real')
  t.after(() => usual === undefined ? delete process.env.ILSON_HOME : process.env.ILSON_HOME = usual)
  mkdirSync(join(real, 'open'), {recursive: true})
  symlinkSync(real, join(f.temp, 'link'), 'junction')
  process.env.ILSON_HOME = join(f.temp, 'link', 'later', 'ilson')
  f.state = join(f.temp, 'data', 'rooms')
  Object.assign(f.config, {permission: 'access', discoverGit: false})
  f.options.drives = async () => [f.temp]
  await f.start()
  mkdirSync(join(real, 'later', 'ilson'), {recursive: true})
  const seen = []
  for (let parents = [undefined]; parents.length; parents = parents.slice(1)) {
    const {folders} = await askFolders(f, parents[0])
    for (const {id, name} of folders) if (name !== 'root') { seen.push(name); parents.push(id) }
  }
  assert.deepEqual(seen.slice(1), ['real', 'later', 'open'])
})

test('a folder that does not answer holds up nothing, and what comes of it once its time is over is kept nowhere', async t => {
  const f = fixture(t), {opendir} = fsp, {timeout} = AbortSignal
  let over, end, hold
  // The time for it, and the end of its list.
  t.mock.method(AbortSignal, 'timeout', ms => ms === 10_000 ? (over = new AbortController()).signal : timeout.call(AbortSignal, ms))
  const opened = t.mock.method(fsp, 'opendir', async path => (async function* () {
    yield* await opendir(path)
    await new Promise(resolve => { end = resolve })
  })())
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  f.options.fetch = async (...args) => { const reply = await f.fetch(...args); await hold; return reply }
  f.config.discoverGit = false
  const h = await f.start(), parentId = f.catalog.projects[0].id
  const sync = async () => { const n = f.syncs.length; void h.refresh(); await until(() => f.syncs.length > n) }
  const ask = async () => {
    f.reply = end = undefined
    f.query = {requestId: randomUUID(), parentId}
    await sync()
    await until(() => end)
  }
  const late = async () => {
    end()
    await delay(20)
    const db = new DatabaseSync(join(serverState(f), 'folders.sqlite'), {readOnly: true})
    try { return db.prepare('SELECT * FROM folders').all() } finally { db.close() }
  }
  f.bind('root')
  f.queue.push(task('m1'))
  await ask()
  await until(() => f.events.some(e => e.state === 'DONE'))
  await sync()
  assert.deepEqual([f.reply, h.status().online], [undefined, true])
  over.abort()
  await until(() => f.reply)
  assert.deepEqual([f.reply.unavailable, opened.mock.callCount(), await late()], [true, 1, []])
  // One that ends while the PC talks to the server goes with the next sync.
  await ask()
  let go
  hold = new Promise(resolve => { go = resolve })
  await sync()
  const kept = await late()
  go()
  await until(() => f.reply)
  assert.deepEqual([f.reply.folders.map(p => p.name), kept.length], [['a', 'b', 'group', 'one', 'two'], 5])
  // And when the PC stops meanwhile.
  await ask()
  assert.equal(await Promise.race([h.stop().then(() => 'stopped'), delay(5000)]), 'stopped')
  assert.deepEqual(await late(), kept)
})

test('drives that do not answer hold up nothing, and the list comes when they do', onWindows, async t => {
  const f = fixture(t), drive = parse(f.temp).root
  let found
  f.config.permission = 'access'
  f.options.drives = () => new Promise(resolve => { found = resolve })
  const h = await f.start()
  f.bind('a')
  f.query = {requestId: randomUUID()}
  f.queue.push(task('m1'))
  await h.refresh()
  await until(() => f.events.some(e => e.state === 'DONE'))
  assert.deepEqual([f.reply, h.status().online], [undefined, true])
  found([drive])
  await until(() => f.reply)
  assert.deepEqual(f.reply.folders.map(p => p.name), [drive.slice(0, 2).toUpperCase()])
})

test('this PC names its drives, and the question can be stopped', onWindows, async () => {
  assert.ok((await localDrives()).includes(parse(tmpdir()).root))
  assert.deepEqual(await localDrives(AbortSignal.abort()), [])
})

test('without Git discovery the catalog lists only selected roots plus the neutral folderless workspace', async t => {
  const f = fixture(t)
  const work = join(f.temp, 'work')
  Object.assign(f.config, {pcWorkspace: true, discoverGit: false})
  f.options.workspaceDir = work
  const h = await f.start()
  await until(() => f.catalog?.projects.length)
  const names = f.catalog.projects.map(p => p.name)
  assert.ok(names.includes('root'))                                     // the selected root itself
  for (const n of ['a', 'b', 'nested', 'same', 'one', 'two'])           // but no children or repos
    assert.ok(!names.includes(n))
  const ws = f.catalog.projects.find(p => p.id === 'pc-workspace')
  assert.deepEqual(ws, {id: 'pc-workspace', name: '프로젝트 없음'})
  assert.equal(f.catalog.projects.length, 2)
  assert.equal(h.status().projects, 2)
  // The directory exists on disk, but neither it nor the temporary tree's path
  // is ever published to the relay.
  assert.ok(existsSync(work))
  const wire = JSON.stringify(f.syncs)
  assert.ok(!wire.includes(JSON.stringify(work).slice(1, -1)))
  assert.ok(!wire.includes(JSON.stringify(f.temp).slice(1, -1)))
})

test('a room dispatched to the folderless workspace runs in the neutral directory with the permission of this PC', async t => {
  const f = fixture(t)
  const work = join(f.temp, 'work')
  Object.assign(f.config, {pcWorkspace: true, discoverGit: false, permission: 'agent'})
  f.options.workspaceDir = work
  const h = await f.start()
  f.rooms.push({job, projectId: 'pc-workspace', bindings: [{id: 'pc1', providerId: f.provider.id}]})
  f.queue.push(task('m1', {mode: 'agent'}))
  await h.refresh()
  await until(() => f.runs.length === 1 && !h.status().active)
  assert.equal(f.runs[0].profile.cwd, work)
  assert.deepEqual(f.syncs.flatMap(s => s.projectPaths ?? []), [])
  assert.equal(f.runs[0].executionMode, 'agent')
  // No task raises it: 'access' is refused on an 'agent' PC.
  f.queue.push(task('m2', {mode: 'access', permission: 'access'}))
  await h.refresh()
  await until(() => f.events.some(e => e.id === 'm2' && e.state === 'BLOCKED'))
  assert.equal(f.runs.length, 1)
  // A junction swapped in for the workspace makes it unavailable: it is neither
  // listed nor runnable, so a room pointed at it never binds or executes.
  await h.stop()
  rmSync(work, {recursive: true, force: true})
  symlinkSync(f.temp, work, 'junction')
  await f.start()
  assert.ok(!f.catalog.projects.some(p => p.id === 'pc-workspace'))
  f.queue.push(task('m3', {mode: 'agent'}))
  await f.host.refresh()
  await f.host.refresh()
  assert.equal(f.runs.length, 1)
})

test('a linked general workspace parent never receives a new directory', async t => {
  const f = fixture(t)
  const link = join(f.temp,'linked-parent')
  symlinkSync(f.root,link,'junction')
  Object.assign(f.config,{pcWorkspace:true,discoverGit:false})
  f.options.workspaceDir = join(link,'unintended')
  await f.start()
  assert.equal(existsSync(join(f.root,'unintended')),false)
  assert.ok(!f.catalog.projects.some(p=>p.id==='pc-workspace'))
})

test('discovery caps regular projects at 200 and still exposes the special workspace', async t => {
  const f = fixture(t)
  const work = join(f.temp, 'work')
  const roots = join(f.temp, 'roots')
  for (let i = 0; i < 205; i++) mkdirSync(join(roots, 'r' + i), {recursive: true})
  f.config.roots = Array.from({length: 205}, (_, i) => join(roots, 'r' + i))
  Object.assign(f.config, {pcWorkspace: true, discoverGit: false})
  f.options.workspaceDir = work
  const h = await f.start()
  await until(() => f.catalog?.projects.length >= 201)
  assert.equal(h.status().partial, true)
  assert.equal(f.catalog.projects.filter(p => p.id === 'pc-workspace').length, 1)
  assert.equal(f.catalog.projects.filter(p => p.id !== 'pc-workspace').length, 200)
  assert.equal(f.catalog.projects.length, 201)
  assert.equal(h.status().projects, 201)
})

test('a chosen drive has only its letter for a name', onWindows, async t => {
  const f = fixture(t)
  const drive = parse(f.temp).root  // The drive of the temp tree, e.g. 'C:\\'.
  f.config.roots = [f.root, drive]
  Object.assign(f.config, {discoverGit: false})  // Never scan the whole drive.
  const h = await f.start()
  await until(() => f.catalog?.projects.length >= 2)
  assert.deepEqual(f.catalog.projects.map(p => p.name), ['root', drive.slice(0, 2).toUpperCase()])
  assert.equal(h.status().projects, 2)
  assert.ok(!JSON.stringify(f.syncs).includes(JSON.stringify(drive).slice(1, -1)))
})

// This checks runtime/server compatibility using a real disposable Worker,
// including its owner session, project creation and message state machine.
test('real Worker and host exchange a task and continue its completed session', async t => {
  const server = await worker()
  const f = fixture(t)
  const digest = value => createHash('sha256').update(value).digest('hex')
  const fresh = () => randomBytes(32).toString('base64url')
  try {
    server.initDisposable()
    await server.start({test: true})
    const origin = server.base
    const {PC_KEY} = JSON.parse(readFileSync(join(server.home, 'secrets.json'), 'utf8'))
    const call = async (path, body, headers) => {
      const res = await fetch(origin + path, {
        method: body ? 'POST' : 'GET', headers: {'Content-Type': 'application/json', ...headers},
        body: body ? JSON.stringify(body) : undefined,
      })
      assert.equal(res.status, 200, path + ': ' + res.status)
      return {data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0]}
    }
    const admin = body => call('/console/admin', body, {Authorization: 'Bearer ' + PC_KEY})
    const {hostId, name} = f.config
    const token = fresh(), setup = fresh(), password = fresh()
    await admin({op: 'host', hostId, name, hash: digest(token)})
    await admin({op: 'setup', hash: digest(setup)})
    const {data, cookie} = await call('/console/api/auth/master/setup', {
      mode: 'manual', password, confirmation: password, token: setup, saved: false,
    }, {Origin: origin})
    const web = async (path, body) => (await call('/console/api/' + path, body, {
      Origin: origin, Cookie: cookie, 'X-CSRF-Token': data.csrf,
    })).data
    f.config.userProviders = true
    const usage = {input:1100, output:4, cached:200, context:1104, window:32000}
    f.model = ctx => ({...done,sessionId:ctx.forkFrom ? 'fork-2233' : ctx.sessionId || done.sessionId,
      usage:{...usage,privateData:'omit'}})
    const launch = () => startHost({...f.config, token, origin}, f.state, () => {}, {providers: f.api})
    let host = f.host = await launch()
    assert.ok(host.status().online)
    const projectId = (await web('hosts')).hosts[0].projects.find(p => p.name === 'a').id
    const {job} = await web('project', {hostId, projectId})
    const room = () => web('room?job=' + job)
    const target = (await room()).targets.find(v => v.providerId === f.provider.id).id
    async function send(op, relatedId) {
      const {revision, permission} = await room()
      const first = op === 'send'
      return (await web('actions', {
        job, requestId: randomUUID(), op, relatedId, body: 'Read project.', targetIds: first ? [target] : [],
        expectedRevision: revision, permission,
        selections: first ? [{target, model: 'manual/model', effort: 'high'}] : undefined,
      })).receipt.sent[0]
    }
    await web('settings-request',{hostId, section:'roots'})
    await host.refresh()
    const [req] = host.requests()
    assert.equal(req.section,'roots')
    await call('/device/v1/dismiss',{hostId,id:req.id},{Authorization:'Bearer '+token})
    await host.refresh()
    assert.deepEqual(host.requests(),[])
    const id = await send('send')
    await host.refresh()
    await until(() => f.runs.length === 1 && !host.status().active)
    await host.refresh()
    assert.ok((await room()).messages.find(m => m.id === id).actions.includes('resume'))
    await send('resume', id)
    await host.refresh()
    await until(() => f.runs.length === 2 && !host.status().active)
    await host.refresh()
    assert.equal(f.runs[1].sessionId, done.sessionId)
    assert.equal(f.runs[1].profile.effort, 'high')
    assert.equal((await room()).messages.filter(m => m.kind === 'DONE').length, 2)

    const history = (await room()).messages
    assert.deepEqual(history.at(-1).usage,usage)
    assert.ok(history.find(m=>m.id===id).actions.includes('fork'))
    const branch = await send('fork',id)
    await host.refresh()
    await until(() => f.runs.length===3 && !host.status().active)
    await host.refresh()
    assert.equal(f.runs[2].forkFrom,done.sessionId)
    assert.equal(f.runs[2].resume,false)
    assert.equal((await room()).messages.find(m=>m.id===branch).forkOf,id)
    await send('resume',branch)
    await host.refresh()
    await until(() => f.runs.length===4 && !host.status().active)
    await host.refresh()
    assert.equal(f.runs[3].sessionId,'fork-2233')
    assert.deepEqual((await room()).threads.map(t => [t.id,t.turns]),[[branch,2],[id,2]])
    await host.stop()
    host = f.host = await launch()
    await send('resume',id)
    await host.refresh()
    await until(() => f.runs.length===5 && !host.status().active)
    await host.refresh()
    assert.equal(f.runs[4].sessionId,done.sessionId)
    assert.deepEqual((await room()).threads.map(t => [t.id,t.turns]),[[id,3],[branch,2]])
    assert.deepEqual((await room()).threads[0].usage,usage)
    assert.ok(!JSON.stringify(await room()).includes('fork-2233'))

    // A folder below a repository is not part of automatic discovery.
    const deep = join(f.root, 'a', 'one', 'two')
    mkdirSync(deep, {recursive:true})
    symlinkSync(f.temp, join(f.root, 'a', 'escape'), 'junction')
    const browse = async parentId => {
      const input = {hostId, parentId}
      let result
      for (let n = 0; n < 200 && !result?.folders; n++) {
        result = await web('folders', input)
        if (result.pending) await host.refresh()
      }
      assert(Array.isArray(result.folders))
      return result.folders
    }
    const [root] = await browse()
    assert.equal(root.name, 'root')
    assert((await browse(root.id)).some(p => p.id === projectId))
    const children = await browse(projectId)
    assert.deepEqual(children.map(p => p.name), ['one'])
    const [selected] = await browse(children[0].id)
    assert.equal(selected.name, 'two')
    assert(!(await web('hosts')).hosts[0].projects.some(p => p.id === selected.id))
    const open = {hostId, projectId:selected.id}
    const a = await web('project', open)
    const b = await web('project', {...open, roomName:'Second', requestId:randomUUID()})
    await host.refresh()
    await host.stop()
    const restarted = f.host = await startHost({...f.config, token, origin}, f.state, () => {}, {providers:f.api})
    const deepSend = async ({job}) => {
      const r = await web('room?job=' + job)
      await web('actions', { job, requestId:randomUUID(), op:'send', body:'Check selected folder.',
        targetIds:[r.targets.find(p => p.providerId === f.provider.id).id],
        expectedRevision:r.revision, permission:r.permission })
    }
    await Promise.all([deepSend(a), deepSend(b)])
    await restarted.refresh()
    await until(() => f.runs.length === 7 && !restarted.status().active)
    assert.deepEqual(f.runs.slice(-2).map(r => r.profile.cwd), [deep, deep])
    await restarted.stop()
    renameSync(join(f.root, 'a', 'one'), join(f.root, 'a', 'old'))
    symlinkSync(join(f.root, 'a', 'old'), join(f.root, 'a', 'one'), 'junction')
    const replaced = f.host = await startHost({...f.config, token, origin}, f.state, () => {}, {providers:f.api})
    await replaced.refresh()
    assert(!(await web('rooms')).rooms.some(r => [a.job, b.job].includes(r.job)))
    assert(!(await web('hosts')).hosts[0].projects.some(r => r.id === selected.id))
    assert.equal(f.runs.length, 7)
    await replaced.stop()

    // Drop the body AFTER the real Worker stored the event, not before the POST.
    // An ordinary start is a one-shot grant: the live server refuses its replay.
    const trace = [], beforeRuns = f.runs.length
    let lostId, phase = 'started', cut = false
    const flaky = async (url, init) => {
      const event = url.pathname === '/device/v1/events' && JSON.parse(init.body)
      const response = await fetch(url, init)
      if (event && event.id === lostId && event.state !== 'progress') {
        trace.push([event.state, response.status])
        if (!cut && event.state === phase && response.ok) {
          cut = true
          await response.arrayBuffer()
          return new Response('{"ok":', {status:200})
        }
      }
      return response
    }
    const boot = () => startHost({...f.config, token, origin}, f.state, () => {}, {providers:f.api, fetch:flaky})
    let recovering = f.host = await boot()
    lostId = await send('send')
    await recovering.refresh()
    await until(() => cut && !recovering.status().active)
    await recovering.stop()
    recovering = f.host = await boot()
    await until(() => trace.length >= 2 && !recovering.status().active)
    await recovering.stop()
    assert.equal(f.runs.length, beforeRuns)
    assert.deepEqual(trace,[['started',200],['started',409],['BLOCKED',200]])
    const beforeDone = (await room()).messages.filter(m => m.kind === 'DONE').length
    trace.length = 0; phase = 'DONE'; cut = false
    recovering = f.host = await boot()
    lostId = await send('send')
    await recovering.refresh()
    await until(() => cut && !recovering.status().active)
    await recovering.stop()
    recovering = f.host = await boot()
    await until(() => trace.filter(([state]) => state === 'DONE').length >= 2)
    assert.equal(f.runs.length, beforeRuns+1)
    const afterDone = (await room()).messages.filter(m => m.kind === 'DONE').length
    assert.equal(afterDone, beforeDone+1, 'the Worker stored just one final despite the replay')

    // A bad result still has to terminate the actual server's one-at-a-time
    // target. A locally dropped 400 would leave the next instruction queued.
    f.model = () => ({...done, body:' \t\n'})
    const empty = await send('send')
    await recovering.refresh()
    await until(() => f.runs.length === beforeRuns+2 && !recovering.status().active)
    await recovering.refresh()
    assert.ok((await room()).messages.some(m => m.kind === 'BLOCKED' && m.replyTo === empty))
    f.model = () => done
    const next = await send('send')
    await recovering.refresh()
    await until(() => f.runs.length === beforeRuns+3 && !recovering.status().active)
    await recovering.refresh()
    assert.ok((await room()).messages.some(m => m.kind === 'DONE' && m.replyTo === next))
  } finally {
    await f.host?.stop()
    await server.cleanup()
  }
})

test('a managed claim without the registered host cannot fall back to local Pi', async t => {
  const f = fixture(t)
  f.provider.host = 'pi'
  const runtime = await f.start()
  f.bind('a')
  const work = {runId:'wr_'+'1'.repeat(24),attemptId:'wa_'+'2'.repeat(24),attemptNo:1}
  f.queue.push(task('m201',{...work,grantRef:'g_example'}),task('m202',{...work,attemptNo:0,grantRef:'g_example'}))
  await runtime.refresh()
  await until(()=>f.events.filter(e=>e.state==='BLOCKED').length===2)
  assert.equal(f.runs.length,0)
  f.queue.push(task('m203',work))
  await runtime.refresh()
  await until(()=>f.events.some(e=>e.id==='m203' && e.state==='DONE'))
  assert.equal(f.runs.length,1)
})
