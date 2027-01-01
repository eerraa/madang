// The PC owns provider configuration, project paths and per-room journals.
// Paths of open projects travel separately from the public catalog.
import {once} from 'node:events'
import {existsSync, mkdirSync, realpathSync} from 'node:fs'
import {homedir} from 'node:os'
import {basename, dirname, isAbsolute, join, resolve} from 'node:path'
import {Dispatcher, serverReply} from '../device/dispatcher.mjs'
import {lock} from '../device/journal.mjs'
import {modes} from '../device/task.mjs'
import {validateDeploy} from '../console-operations.mjs'
import {clientHome, dataRoot, hostHome, serverHome} from '../data-home.mjs'
import {agentCatalog} from './agent-catalog.mjs'
import {fileReceiver, realFolder, requestUuid} from './files.mjs'
import {discover, folderBrowser, folderGuard, ownWorkspace, serverFolder} from './folders.mjs'
import {ilsonActivity} from './ilson-activity.mjs'
import {PlaceError, localDrives, shownError, shownName, told} from './platform.mjs'
import {nextSync, watchWake} from './wake.mjs'
import {inside} from './work-copy.mjs'
import {sha256} from './work-contract.mjs'

const idPattern = /^[a-z][a-z0-9_-]{0,31}$/
const DRIVES_MS = 60_000, BROWSE_MS = 10_000

function validate(config, stateDir, api) {
  const {origin, hostId, token, name, roots, providers, deploy} = config
  const url = new URL(origin)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.origin !== origin || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
      typeof hostId !== 'string' || !idPattern.test(hostId) || !shownName(name) ||
      typeof token !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(token) ||
      !isAbsolute(stateDir) || !Array.isArray(roots) || !roots.every(isAbsolute) ||
      [config.userProviders, config.pcWorkspace, config.discoverGit].some(v => typeof v !== 'boolean') ||
      !modes.includes(config.permission) ||
      !Array.isArray(providers) || providers.length > 16)
    throw new Error('Invalid host configuration')
  const instances = new Map()
  for (const raw of providers) {
    const p = api.validateProvider(raw)
    if (instances.has(p.id) || !idPattern.test(p.id) || !shownName(p.name)) throw new Error('Invalid provider ID or name')
    instances.set(p.id, p)
  }
  if (deploy !== undefined && !validateDeploy(deploy, roots.map(cwd => ({cwd})))) throw new Error('Invalid deployment program')
  return instances
}

// Where a folder really is. One that is not there yet goes by the nearest one above it that is.
function real(path) {
  try { return realpathSync.native(path) }
  catch { return dirname(path) === path ? path : join(real(dirname(path)), basename(path)) }
}

// Nobody works in these, whatever this PC's permission: the folders of Madang and Ilson. The Host's own, in which its rooms lie, need
// not be the usual one. A home folder can lie behind a link, so each counts under its real path as well.
function privateFolders(stateDir) {
  const own = basename(stateDir) === 'rooms' ? dirname(stateDir) : stateDir
  const ilson = process.env.ILSON_HOME || join(homedir(), '.ilson')
  return [own, dataRoot(), hostHome(), serverHome(), clientHome(), ilson].map(p => resolve(p)).flatMap(p => [p, real(p)])
}

async function closeRoom(d) {
  d.stop()
  try { await d.settle() } finally { d.close() }
}

export async function startHost(config, stateDir, log = () => {}, options = {}) {
  const api = options.providers ?? await import('./providers.mjs')
  const instances = validate(config, stateDir, api)
  const {hostId, name, origin, token, permission, userProviders, pcWorkspace, discoverGit, deploy} = config
  const roots = [...new Set(config.roots.map(r => resolve(r)))], full = permission === 'access'
  const privateDirs = privateFolders(stateDir)
  const workspace = pcWorkspace
    ? ownWorkspace(options.workspaceDir ?? join(homedir(), 'Madang', serverFolder(origin, hostId)), privateDirs) : undefined
  const fetch = options.fetch ?? globalThis.fetch
  const namespace = join(stateDir, serverFolder(origin, hostId))
  mkdirSync(namespace, {recursive: true})
  const unlock = lock(namespace)
  const guard = folderGuard(roots, () => void request(true), options.look)
  let browser
  try { browser = folderBrowser(namespace, roots, privateDirs, full, guard) }
  catch (e) { unlock(); throw e }
  const controller = new AbortController()
  const rooms = new Map()
  let projects = new Map(), missing = [], partial = false, lastScan = -Infinity, published
  // The rooms whose journal cannot be opened: where it lies, and why.
  let closed = new Map()
  // Together with those that cannot write theirs, as on a full disk.
  function stopped() {
    const all = new Map(closed)
    for (const [job, d] of rooms) for (const e of d.unsaved.values()) all.set(job, {state: d.config.state, e})
    return all
  }
  const stoppedRooms = () => [...stopped().keys()].sort().slice(0, 200)
  let openProjects = [], pathsSent
  let folderAsked, folderReply, createdFolder, folderAvailability = [], settingsRequests = []
  let online = false, error, timer, watching, stopping, pending, requested = false, rescan = false, answered
  let drives = [], drivesUntil = -Infinity, looking

  const agents = agentCatalog(instances, api, {userProviders, signal: controller.signal, changed: () => void request(false)})

  const status = () => ({
    online, projects: projects.size + (workspaceReady() ? 1 : 0),
    active: [...rooms.values()].reduce((n, d) => n + d.active.size, 0),
    // For the page of this PC only.
    ...(missing.length && {missing}), ...(partial && {partial}),
    ...shownError(error ?? recordError()),
  })

  // A full disk or a program that holds the file ends by itself. A damaged record does not.
  function recordError() {
    const all = [...stopped().values()].map(({state, e}) => ({path: join(state, 'journal.sqlite'), held: told(e, state)}))
    const held = all.filter(r => r.held), paths = (held.length ? held : all).slice(0, 5).map(r => r.path).join('\n')
    if (held.length) return new PlaceError(
      `일부 방의 작업 기록에 쓸 수 없어 그 방의 일이 멈춰 있습니다.\n${paths}\n이 파일을 쓰는 다른 프로그램을 닫고, 쓰기 권한과 남은 저장 공간을 확인하세요. 다시 쓸 수 있게 되면 저절로 이어집니다.`,
      `The record of some rooms cannot be written, so work in them has stopped.\n${paths}\nClose any other program that uses this file, and check the write permission and the free disk space. Work goes on by itself once the file can be written.`)
    if (all.length) return new PlaceError(
      `일부 방의 작업 기록을 열 수 없어 그 방의 일이 멈춰 있습니다. 다른 방은 계속됩니다.\n${paths}\n백업한 파일이 있으면 되돌리세요. 없으면 이 파일의 이름을 바꾸세요. 그 방의 일은 새 대화로 이어집니다.`,
      `The record of some rooms cannot be opened, so work in them has stopped. Other rooms go on.\n${paths}\nPut a backup back. Without one, rename the file. Work in that room then goes on in a new conversation.`)
  }

  // The workspace directory is revalidated at every use: a cached entry is
  // never permission to follow a junction swapped in after startup.
  function workspaceReady() {
    return !!workspace && realFolder(workspace.cwd) && !privateDirs.some(p => inside(p, workspace.cwd))
  }
  function allowedCwd(cwd) {
    return browser.allowed(cwd) || (!!workspace && cwd === workspace.cwd && workspaceReady())
  }
  browser.attachments.tidy()
  function projectCwd(id) {
    if (workspace && id === workspace.id) return workspaceReady() ? workspace.cwd : undefined
    const cwd = projects.get(id)?.cwd ?? browser.selected.get(id)
    return allowedCwd(cwd) ? cwd : undefined
  }

  // How the server answers this PC is logged when it changes, not at every sync.
  function answer(event, fields) {
    if (answered !== event) log(answered = event, fields)
  }

  // Whether the drives are known for the top of the list. If not, they are looked for, and the next sync knows them.
  function drivesKnown() {
    if (full && !looking && performance.now() > drivesUntil)
      looking = (options.drives ?? localDrives)(controller.signal).catch(() => []).then(found => {
        for (const drive of found) guard.watch(drive, true)
        // Every PC has one. None found means that the look failed, and then whoever asks again soon gets another.
        if (found.length) drives = found
        drivesUntil = performance.now() + (found.length ? DRIVES_MS : 5000)
        looking = null
        void request(false)
      })
    return !looking
  }

  // A folder is looked at for the Console in the background, and a later sync tells what is in it. One that does not answer in time
  // counts as one that cannot be opened.
  function browse(query) {
    folderAsked = query.requestId
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(BROWSE_MS)])
    const unavailable = {requestId: query.requestId, folders: [], truncated: false, unavailable: true}
    void Promise.race([browser.browse(query, projects, drives, signal), once(signal, 'abort').then(() => unavailable)])
      .catch(() => unavailable).then(reply => {
        folderReply = reply
        void request(false)
      })
  }

  const files = fileReceiver({store: browser.attachments, origin, token, hostId, fetch, signal: controller.signal,
    projectCwd, log, again: () => request(false)})

  // Local enrollment is scoped to this device and server. The display-only
  // Ilson preference and inventory are never consulted by the work relay.
  const managedFile = join(stateDir,'managed-host.json')
  const workAccess = new AbortController()
  let work, workRefusedAt = -Infinity
  if (existsSync(managedFile)) {
    try {
      const {openRelay} = await import('./work-relay.mjs')
      work = openRelay({file:managedFile, host:{origin,hostId,token}, namespace, fetch,
        signal:AbortSignal.any([controller.signal,workAccess.signal]), log})
    } catch { log('managed-work-unavailable') }
  }

  // Up to 16 bindings per room.
  function profilesFor(room, available) {
    const cwd = projectCwd(room.projectId)
    if (!cwd || !Array.isArray(room.bindings) || room.bindings.length > 16) return
    const profiles = Object.create(null), ids = new Set()
    for (const b of room.bindings) {
      if (!b || typeof b.id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(b.id) || ids.has(b.id)) return
      ids.add(b.id)
      const p = instances.get(b.providerId)
      // Catalog entries are not execution options. A one-off model must not
      // count as a 65th saved model when the owner's manual list is full.
      if (p?.enabled && available.has(p.id)) {
        const {models, modelEfforts, manualOnly, ...profile} = p
        profiles[b.id] = {...profile, cwd}
      }
    }
    if (Object.keys(profiles).length) return profiles
  }

  async function runModel(ctx) {
    await guard.answer(ctx.profile.cwd)
    if (ctx.signal.aborted || !allowedCwd(ctx.profile.cwd) || !api.providerAvailable(ctx.profile))
      return {state: 'BLOCKED', body: 'The local project or provider is no longer available.'}
    if (ctx.work) {
      if (!work && ctx.work.grantRef) return {state:'BLOCKED', body:'Managed host unavailable.'}
      const result = await work?.runTask(ctx)
      if (result) return result
    }
    ctx.onProgress('에이전트 시작 중')
    return api.runProvider({...ctx, config: {userProviders, permission}})
  }

  function openRoom(job, projectId, profiles, state, cancelled) {
    const d = new Dispatcher({
      config: {origin, token, job, projectId, profiles, state, permission, userProviders, deploy, timeoutMinutes: 60},
      fetch, runModel, log, saved: () => void request(false),
    })
    d.open()
    try {
      // Never move a journal or its sessions to a different local project.
      d.db.exec('CREATE TABLE IF NOT EXISTS host_room (singleton INTEGER PRIMARY KEY, project_id TEXT NOT NULL)')
      d.db.prepare('INSERT OR IGNORE INTO host_room VALUES(1,?)').run(projectId)
      if (d.db.prepare('SELECT project_id FROM host_room WHERE singleton=1').get().project_id !== projectId)
        throw new Error('Room changed projects')
      rooms.set(job, d)
      for (const row of d.db.prepare("SELECT id FROM tasks WHERE state IN ('claimed','starting','started') ORDER BY claimed_at").all()) {
        if (cancelled.has(row.id)) d.cancel(row.id)
        else d.schedule(row.id)
      }
      return d
    } catch (e) { d.close(); rooms.delete(job); throw e }
  }

  async function reconcile(data, summaries) {
    const waiting = new Set(data.pending), cancelled = new Set(data.cancelled)
    const available = new Set(summaries.filter(p => p.available).map(p => p.id))
    const bound = new Map()
    for (const room of data.rooms) {
      if (!room || typeof room.job !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/.test(room.job)) continue
      const profiles = profilesFor(room, available)
      if (profiles) bound.set(room.job, {projectId: room.projectId, profiles})
    }
    for (const [job, d] of rooms) {
      const next = bound.get(job)
      if (!next || next.projectId !== d.config.projectId || d.fatal) {
        rooms.delete(job)
        await closeRoom(d)
      } else {
        for (const id of d.active) {
          const target = d.row(id).target
          if (cancelled.has(id) || d.config.profiles[target]?.id !== next.profiles[target]?.id) d.cancel(id)
        }
        d.config.profiles = next.profiles
      }
    }
    const claims = [], failed = new Map()
    // A busy or unreadable journal bars work in its own room only. Keep
    // reconciling other rooms and try the unavailable journal again next sync.
    function tryOpen(job, projectId, profiles, state, cancelled) {
      try { return openRoom(job, projectId, profiles, state, cancelled) }
      catch (e) { failed.set(job, {state, e}) }
    }
    for (const [job, {projectId, profiles}] of bound) {
      if (controller.signal.aborted) break
      // A lead's room can be connected to another project later, and a journal never changes its project.
      const state = join(namespace, sha256(job.startsWith('console/') ? job : job + ' ' + projectId).slice(0, 32))
      let d = rooms.get(job)
      if (!d && !waiting.has(job) && !existsSync(join(state, 'journal.sqlite'))) continue
      d ??= tryOpen(job, projectId, profiles, state, cancelled)
      if (!d) continue
      if (waiting.has(job)) claims.push(d.claimOnce())
      if (!d.reporting) claims.push(d.flushReports())
    }
    await Promise.all(claims)
    return failed
  }

  async function sync(force) {
    await guard.ask()
    // While a server is late, the folders on it stay in the list.
    if ((force || performance.now() - lastScan > 60_000) && !guard.asking()) {
      ({projects, missing, partial} = await discover(roots, privateDirs, {discoverGit, folder: guard.folder}))
      lastScan = performance.now()
    }
    const summaries = agents.summaries()
    if (controller.signal.aborted) return
    const projectList = [...projects.values()].map(({id, name}) => ({id, name}))
    const catalog = {hostId, name, permission, providers: summaries,
      projects: workspaceReady() ? [{id: workspace.id, name: '프로젝트 없음'}, ...projectList] : projectList,
      ...(stopped().size && {unreadable: stoppedRooms()})}
    const revision = sha256(JSON.stringify(catalog))
    const sending = revision !== published
    const workAllowed = !workAccess.signal.aborted && performance.now()-workRefusedAt > 3600000
    const workRegistration = workAllowed ? work?.registration() : undefined
    const sent = folderReply
    const projectPaths = openProjects.flatMap(id => {
      const folder = projectCwd(id)
      return folder && folder.length <= 4096 && !/["\p{Cc}\p{Cf}]/u.test(folder) ? [{id, folder}] : []
    })
    // Even an empty snapshot clears the old paths if this PC can no longer reach the open folders.
    const paths = JSON.stringify([openProjects, projectPaths])
    const body = JSON.stringify({hostId, projectPaths: paths !== pathsSent && (openProjects.length || pathsSent) ? projectPaths : undefined, catalog: sending ? catalog : undefined, workRegistration,
      folderReply, createdFolder, folderAvailability: folderAvailability.length ? folderAvailability : undefined})
    const reply = await serverReply(await fetch(new URL('/device/v1/sync', origin), {
      method: 'POST', redirect: 'error', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
      body, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }))
    if (reply.kind === 'auth') {
      workAccess.abort()
      watching?.stop(); watching = null
      await Promise.all([...rooms.values()].map(closeRoom))
      rooms.clear()
      settingsRequests = []
      folderReply = undefined
      createdFolder = undefined
      folderAvailability = []
      openProjects = []
      pathsSent = undefined
      answer('host-refused')
      error = {message: '서버가 이 PC의 연결을 받지 않습니다. ‘연결과 시작 → 서버 옮기기’에서 서버에 다시 참여하세요.'}
      online = false
      published = undefined
      return
    }
    if (reply.kind !== 'ok') {
      if (reply.kind === 'refused' && reply.status === 400 && workRegistration) {
        workRefusedAt = performance.now()
        requested = true
        log('managed-work-unavailable')
        return
      }
      throw Object.assign(new Error('Sync failed'), {status: reply.status})
    }
    const data = reply.json
    if (!data.ok || !Array.isArray(data.rooms) || !Array.isArray(data.pending) || !Array.isArray(data.cancelled))
      throw new Error('Invalid host response')
    if (controller.signal.aborted) return
    if (workRegistration) work.sync(data)
    settingsRequests = Array.isArray(data.settingsRequests) ? data.settingsRequests : []
    // One that came meanwhile goes with the next sync.
    if (folderReply === sent) folderReply = undefined
    const folders = Array.isArray(data.folderProjects) ? data.folderProjects.slice(0, 200).filter(
      p => p && typeof p.id === 'string' && /^p[0-9a-f]{24}$/.test(p.id) && typeof p.available === 'boolean') : []
    const changes = browser.reconcile(folders, projects)
    // A relay that does not acknowledge the update must not cause a tight loop.
    if (changes.length && JSON.stringify(changes) !== JSON.stringify(folderAvailability)) requested = true
    folderAvailability = changes
    pathsSent = paths
    const next = [...new Set(data.rooms.filter(r => r && typeof r.job === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/.test(r.job))
      .map(r => r.projectId).filter(id => typeof id === 'string' && id !== 'pc-workspace'))].sort()
    // Let claims already in flight report first. An otherwise idle PC can send the new folder at once.
    if (!data.pending.length && JSON.stringify(next) !== JSON.stringify(openProjects)) requested = true
    openProjects = next
    published = data.needCatalog ? undefined : revision
    if (data.needCatalog && !sending) requested = true
    if (!watching && !options.fetch && !options.disableWake && origin.startsWith('https:'))
      watching = watchWake(config, () => request(false), reportActivity)
    const create = data.createFolder
    const previousCreation = createdFolder?.requestId
    createdFolder = undefined
    if (create && typeof create.requestId === 'string' && requestUuid.test(create.requestId)) {
      createdFolder = browser.create(create, projects)
      if (previousCreation !== create.requestId) requested = true
    }
    const before = stoppedRooms().join()
    closed = await reconcile(data, summaries)
    // The rooms say so as well.
    if (stoppedRooms().join() !== before) requested = true
    const query = data.folderRequest
    if (query && !controller.signal.aborted && typeof query.requestId === 'string' &&
        /^[a-f0-9-]{36}$/.test(query.requestId) && query.requestId !== folderAsked &&
        (query.parentId !== undefined || drivesKnown())) browse(query)
    for (const file of Array.isArray(data.files) ? data.files.slice(0, 4) : []) files.take(file)
    online = true
    answer('host-online')
    if (stopped().size && !before) log('room-journal-unavailable')
    error = undefined
    void agents.loadMissing(summaries)
  }

  // An answer that gets lost is asked for again a few seconds later, while a Console page still shows the worker.
  async function reportActivity(marks) {
    const workers = ilsonActivity(marks)
    if (!workers.length || controller.signal.aborted) return
    const response = await fetch(new URL('/device/v1/activity', origin), {
      method: 'POST', redirect: 'error', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
      body: JSON.stringify({hostId, workers}), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    })
    await response.body?.cancel()
  }

  // Serialize refreshes, folding concurrent wakeups into one additional sync.
  function request(force) {
    if (controller.signal.aborted) return Promise.resolve()
    clearTimeout(timer)
    requested = true
    rescan ||= force
    if (!pending) pending = (async () => {
      while (requested && !controller.signal.aborted) {
        requested = false
        const scan = rescan
        rescan = false
        try { await sync(scan) }
        catch (e) {
          online = false
          // Not every failure in there is the connection's: this PC keeps files for the server too.
          error = told(e, e.path ?? namespace) ??
            {message: '마당 서버에 연결할 수 없습니다. 인터넷 연결과 서버가 켜져 있는지 확인하세요. 저절로 다시 시도합니다.'}
          answer('host-sync-failed', {reason: e.cause?.code ?? e.name, status: e.status})
        }
      }
      pending = null
      if (!controller.signal.aborted) {
        timer = setTimeout(() => request(false),
          nextSync({local: origin.startsWith('http:'), online, active: status().active, hints: watching?.live()}))
        timer.unref()
      }
    })()
    return pending
  }

  async function shutdown() {
    controller.abort()
    clearTimeout(timer)
    watching?.stop()
    for (const d of rooms.values()) d.stop()
    try {
      await pending
      await files.settled()
      await Promise.all([...rooms.values()].map(closeRoom))
    } finally {
      rooms.clear()
      online = false
      try { await work?.close() }
      finally { try { browser.close() } finally { unlock() } }
    }
  }

  await request(true)
  return {status, discovered: agents.discovered, place: folder => browser.place(folder, projects), requests: () => settingsRequests, refresh: () => request(true), stop: () => stopping ??= shutdown()}
}
