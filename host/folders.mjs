// The project folders of this PC: which ones there are, which an agent may use, and the small ones the Console opens or makes.
// The relay and the browser see only opaque IDs and names; every path stays here and is checked again at each use.
import {existsSync, lstatSync, mkdirSync, realpathSync, renameSync} from 'node:fs'
import {lstat, opendir} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import {homedir} from 'node:os'
import {basename, dirname, isAbsolute, join, parse, relative, resolve, sep} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {ignoredProjectFolder} from '../src/portable-name.mts'
import {attachmentStore, realFolder, usableName} from './files.mjs'
import {told} from './platform.mjs'
import {inside} from './work-copy.mjs'
import {sha256} from './work-contract.mjs'

// The most regular (discovered or selected) projects published at once. A
// pcWorkspace configuration adds one dedicated entry on top of this.
const projectCap = 200
const projectId = cwd => 'p' + sha256(process.platform === 'win32' ? cwd.toLowerCase() : cwd).slice(0, 24)
/** The folder name under which this PC keeps what belongs to one server. */
export const serverFolder = (origin, hostId) => sha256(origin + ' ' + hostId).slice(0, 24)
const childName = name => usableName(name, 80) && !ignoredProjectFolder.test(name)

// The name of a folder as the server takes it: one line without anything invisible in it. A drive has only its letter: D:.
const cut = (text, max) => text.length <= max ? text : text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '') + '…'
const shown = text => text.toWellFormed().replace(/[\p{Cc}\p{Cf}\\/]/gu, '').trim()
const nameOf = cwd => cut(shown(basename(cwd) || cwd.toUpperCase()) || '폴더 ' + projectId(cwd).slice(1, 7), 100)
// Both ends of a long name: what tells two of them apart is often at the end.
const short = text => text.length <= 40 ? text : text.slice(0, 19).replace(/[\ud800-\udbff]$/, '') + '…' + text.slice(-20).replace(/^[\udc00-\udfff]/, '')
// Folders whose names look the same get the name of the nearest folder above them that looks different, or else a part of their ID.
function tellApart(folders) {
  for (const same of Map.groupBy(folders, f => f.name.normalize()).values()) {
    if (same.length < 2) continue
    const above = same.map(f => dirname(f.cwd).split(/[\\/]+/).map(shown).filter(Boolean).map(short).reverse())
    let n = 0
    while (above.some(parts => n < parts.length) && new Set(above.map(parts => parts[n]?.normalize())).size < same.length) n++
    same.forEach((f, i) => {
      const mark = above[i][n] ?? f.id.slice(1, 7)
      f.name = cut(f.name, 97 - mark.length) + ' · ' + mark
    })
  }
}

// Windows says only after some 20 seconds that the server of a network folder is away, a drive can take as long, and a synchronous look
// holds up everything here for that time. So they are asked in the background, and a folder there is looked at only right after an
// answer. A drive needs that only where the owner chose nothing on it, which with full access can be any of them: watch() adds it.
// back: one that was away, or late, answers.
const ANSWER_MS = 2000, REFUSAL_MS = 500, ASK_AGAIN_MS = 60_000
const placeOf = path => /^(?:\\\\[^\\]+|[a-z]:)/i.exec(path)?.[0].toLowerCase()
export function folderGuard(roots, back, look = lstat) {
  const chosen = new Set(roots.map(placeOf)), places = new Map(), seen = new Map()
  for (const root of roots) if (root.startsWith('\\\\')) places.set(placeOf(root), {root})
  const of = path => places.get(placeOf(path))
  const all = test => [...places.values()].filter(test)
  function question(s) {
    const began = performance.now()
    // A refusal that comes at once is an answer too: only that folder is gone.
    s.question = look(s.root).then(() => true, () => performance.now() - began < REFUSAL_MS).then(answers => {
      const late = answers && s.missed
      Object.assign(s, {question: null, asked: performance.now(), answers, missed: !answers})
      if (late) back()
    })
  }
  return {
    // ready: the drive has just been found to answer.
    watch(path, ready) {
      const drive = placeOf(path)
      if (!drive?.endsWith(':') || chosen.has(drive)) return
      if (!places.has(drive)) places.set(drive, {root: parse(path).root})
      if (ready) places.get(drive).answers = true
    },
    // Before a round of looks. Waits a moment at most.
    async ask() {
      const asked = all(s => !s.question && s.answers !== false)
      asked.forEach(question)
      // One that was away is asked again a minute later, and one at a time: each such question holds one of the few threads
      // that also look up addresses for the connection.
      const away = all(s => s.answers === false)
      if (!away.some(s => s.question)) away.filter(s => performance.now() - s.asked > ASK_AGAIN_MS).slice(0, 1).forEach(question)
      if (!asked.length) return
      await Promise.race([Promise.all(asked.map(s => s.question)), delay(ANSWER_MS, undefined, {ref: false})])
      for (const s of asked) if (s.question) s.missed = true
    },
    // Whether one with a chosen folder that answered before has not answered yet.
    asking: () => roots.some(root => of(root)?.answers && of(root).question),
    // Settles once a question that is still open is answered.
    answer: path => of(path)?.question,
    // Whether a look at it holds up nothing now.
    ready(path) {
      const s = of(path)
      return !s || !!s.answers && !s.question
    },
    // realFolder(), or what it was when it could last be asked.
    folder(path) {
      const s = of(path)
      if (!s) return realFolder(path)
      if (!s.answers) return false
      if (!s.question) seen.set(path, realFolder(path))
      return seen.get(path) ?? false
    },
  }
}

// A selected folder may be a project itself or a collection of workspaces.
// Bound scans even for a large root. Never follow a directory link. Only the
// selected roots are projects, and with discoverGit each Git repository nested in them.
// missing: the selected folders that cannot be used now. partial: there is more than a scan takes.
export async function discover(roots, privateDirs, {discoverGit, folder = realFolder}) {
  const projects = new Map(), missing = [], queue = [], seen = new Set()
  let scanned = 0, partial = false
  const full = () => partial ||= projects.size >= projectCap || seen.size >= 4096 || scanned > 16384
  function visit(cwd, depth) {
    if (seen.has(cwd) || privateDirs.some(p => inside(p, cwd)) || full()) return
    if (!folder(cwd)) { if (depth === 0) missing.push(cwd); return }
    seen.add(cwd)
    const repo = discoverGit && existsSync(join(cwd, '.git'))
    if (depth === 0 || repo) {
      const id = projectId(cwd)
      projects.set(id, {id, name: nameOf(cwd), cwd})
    }
    // A repository belongs to one project with all that is in it, except the folder that the owner chose.
    if (discoverGit && (depth === 0 || !repo) && depth < 4) queue.push({cwd, depth})
  }
  for (const root of roots) visit(root, 0)
  for (const {cwd, depth} of queue) {
    if (full()) break
    try {
      for await (const entry of await opendir(cwd)) {
        scanned++
        if (full()) break
        if (entry.isDirectory() && !ignoredProjectFolder.test(entry.name)) visit(join(cwd, entry.name), depth + 1)
      }
    } catch { /* The directory may have been removed or become unavailable. */ }
  }
  tellApart([...projects.values()])
  return {projects, missing, partial}
}

// What it holds can be found again by looking into the folders again, so a damaged one is put aside and made anew.
function folderStore(file) {
  let db
  try {
    db = new DatabaseSync(file)
    const {quick_check: state} = db.prepare('PRAGMA quick_check(1)').get()
    if (state !== 'ok') throw Object.assign(new Error(state), {errcode: 11})
    db.exec(`CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY,cwd TEXT NOT NULL,pinned INTEGER NOT NULL DEFAULT 0)`)
    db.exec(`CREATE TABLE IF NOT EXISTS folder_creations(
      request_id TEXT PRIMARY KEY COLLATE NOCASE, fingerprint TEXT NOT NULL, expires INTEGER NOT NULL,
      error TEXT, identity TEXT)`)
    return db
  } catch (e) {
    db?.close()
    // Damaged, or no database at all.
    if (![11, 26].includes(e.errcode & 255)) throw told(e, file) ?? e
    for (const more of ['', '-journal', '-wal', '-shm']) if (existsSync(file + more)) renameSync(file + more, file + '.damaged' + more)
    return folderStore(file)
  }
}

// Of Windows itself, at the top of a drive.
const systemFolder = /^[a-z]:\\(?:\$|(?:System Volume Information|Recovery|Config\.Msi)(?:\\|$))/i
// A browser sees only opaque project IDs and display names. A PC restart can
// recover an opened folder without expanding or crawling any configured root.
// full: every folder on a drive of this PC may be opened, not only the chosen ones with what is in them.
export function folderBrowser(namespace, roots, privateDirs, full, guard) {
  const db = folderStore(join(namespace, 'folders.sqlite'))
  const lookup = db.prepare('SELECT cwd FROM folders WHERE id=?')
  const save = db.prepare('INSERT OR REPLACE INTO folders(id,cwd,pinned) VALUES(?,?,COALESCE((SELECT pinned FROM folders WHERE id=?),0))')
  const selected = new Map()
  let pinned = ''
  if (full) for (const {cwd} of db.prepare('SELECT cwd FROM folders').all()) guard.watch(cwd)

  const shut = cwd => privateDirs.some(p => inside(p, cwd)) || systemFolder.test(cwd)
  // By its path alone.
  const permitted = cwd => !!cwd && isAbsolute(cwd) && !shut(cwd) &&
    (full && !cwd.startsWith('\\\\') || roots.some(root => inside(root, cwd) &&
      (full || relative(root, cwd).split(sep).every(part => !ignoredProjectFolder.test(part)))))
  const allowed = cwd => permitted(cwd) && guard.folder(cwd)
  // What to call a folder beside these, those that were chosen and the projects that were found: id => name.
  function names(folders, projects) {
    const all = new Map([...selected].map(([id, cwd]) => [id, {id, cwd, name: nameOf(cwd)}]))
    for (const f of [...folders, ...projects.values()]) all.set(f.id, {...f})
    tellApart([...all.values()])
    return id => (projects.get(id) ?? all.get(id)).name
  }
  function pathOf(id, projects) {
    if (typeof id !== 'string' || !/^p[0-9a-f]{24}$/.test(id)) return
    const cwd = projects.get(id)?.cwd ?? lookup.get(id)?.cwd
    return cwd && projectId(cwd) === id ? cwd : undefined
  }
  function resolveId(id, projects) {
    const cwd = pathOf(id, projects)
    return allowed(cwd) ? cwd : undefined
  }
  function identity(cwd) {
    const stat = lstatSync(cwd, {bigint:true, throwIfNoEntry:false})
    if (!stat?.isDirectory() || stat.isSymbolicLink() || !allowed(cwd)) return
    return [stat.dev, stat.ino, stat.birthtimeNs].join(':')
  }
  function create({requestId, parentId, name, expiresAt}, projects) {
    const fail = error => ({requestId, error})
    if (!Number.isSafeInteger(expiresAt) || !childName(name) ||
        typeof parentId !== 'string' || !/^p[0-9a-f]{24}$/.test(parentId)) return fail('invalid')
    const fingerprint = sha256(JSON.stringify([parentId, name, expiresAt]))
    const previous = db.prepare('SELECT * FROM folder_creations WHERE request_id=?').get(requestId)
    if (previous && previous.fingerprint !== fingerprint) return fail('invalid')
    if (expiresAt <= Date.now()) return fail('unavailable')
    if (previous?.error) return fail(previous.error)

    // Reserve before touching the filesystem. A crash before the success
    // commit leaves a failed receipt, never permission to adopt an existing
    // directory or to run mkdir again. Retain receipts beyond expiry.
    if (!previous) {
      db.prepare('DELETE FROM folder_creations WHERE expires<?').run(Date.now()-86400000)
      db.prepare("INSERT INTO folder_creations VALUES(?,?,?,'failed',NULL)").run(requestId,fingerprint,expiresAt)
    }
    function refuse(error) {
      if (!previous) db.prepare('UPDATE folder_creations SET error=? WHERE request_id=?').run(error,requestId)
      return fail(error)
    }
    const parent = resolveId(parentId, projects)
    if (!parent || !guard.ready(parent)) return refuse('unavailable')
    const cwd = join(parent, name)
    if (dirname(cwd) !== parent || shut(cwd)) return refuse('unavailable')
    try {
      if (!previous) mkdirSync(cwd, {recursive:false, mode:0o700})
      const stamp = identity(cwd)
      if (!stamp || (previous && previous.identity !== stamp)) return refuse('unavailable')
      const id = projectId(cwd)
      db.exec('BEGIN')
      try {
        save.run(id,cwd,id)
        if (!previous)
          db.prepare('UPDATE folder_creations SET error=NULL,identity=? WHERE request_id=?').run(stamp,requestId)
        db.exec('COMMIT')
      } catch (e) { db.exec('ROLLBACK'); throw e }
      return {requestId, folder:{id,name}}
    } catch (e) {
      return refuse(e.code === 'EEXIST' ? 'exists' : 'failed')
    }
  }
  function reconcile(items, projects) {
    const ids = new Set(items.map(item => item.id))
    const json = JSON.stringify([...ids])
    if (pinned !== json) {
      db.prepare('UPDATE folders SET pinned=id IN (SELECT value FROM json_each(?))').run(json)
      pinned = json
    }
    selected.clear()
    for (const {id} of items) {
      const cwd = resolveId(id, projects)
      if (cwd) selected.set(id, cwd)
    }
    // What the server has otherwise. It cannot tell two of the same name apart: only this PC knows where they are.
    // While a drive or server is late, nothing is said of its folders: the server would end what waits there.
    const called = names([], projects)
    return items.map(({id, name}) => selected.has(id) ? {id, available: true, name: called(id)} : {id, available: false, name})
      .filter((item, i) => item.available !== items[i].available && (item.available || !guard.answer(pathOf(item.id, projects))) ||
        item.name !== items[i].name)
  }
  // drives: what is at the top with full access, before the chosen folders that lie on none of them.
  async function browse({requestId, parentId}, projects, drives, signal) {
    const result = {requestId, folders: [], truncated: false}
    const unavailable = {...result, unavailable: true}
    const entries = new Map()
    function add(cwd) {
      if (!allowed(cwd)) return
      if (entries.size >= 200) { result.truncated = true; return }
      const id = projectId(cwd)
      entries.set(id, {id, name: projects.get(id)?.name ?? nameOf(cwd), cwd})
    }
    if (parentId === undefined) for (const top of [...drives, ...roots.filter(root => !drives.some(d => inside(d, root)))]) add(top)
    else {
      const parent = pathOf(parentId, projects)
      if (!permitted(parent) || !guard.ready(parent)) return unavailable
      try {
        // In the background first: one that hangs is not looked at below.
        await lstat(parent)
        if (!allowed(parent)) return unavailable
        let scanned = 0
        for await (const child of await opendir(parent)) {
          if (signal.aborted) return unavailable
          if (++scanned > 8192) { result.truncated = true; break }
          if (child.isDirectory() && !child.isSymbolicLink()) add(join(parent, child.name))
          if (result.truncated) break
        }
      } catch { return unavailable }
      if (!allowed(parent)) return unavailable
    }
    if (signal.aborted) return unavailable
    const called = names([...entries.values()], projects)
    db.exec('BEGIN')
    try {
      for (const {id, cwd} of entries.values()) {
        save.run(id, cwd, id)
        result.folders.push({id, name: called(id)})
      }
      db.exec(`DELETE FROM folders WHERE rowid IN
        (SELECT rowid FROM folders WHERE pinned=0 ORDER BY rowid DESC LIMIT -1 OFFSET 4096)`)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    const drive = f => /^[A-Z]:$/.test(f.name)
    result.folders.sort((a,b) => drive(b) - drive(a) || a.name.localeCompare(b.name))
    return result
  }
  // The folder a local lead works in, for the project its room goes into. It widens nothing: whether agents of this PC may work
  // there stays what the owner's folders say. A folder below a known project that is no repository of its own belongs to that project.
  function place(folder, projects) {
    if (typeof folder !== 'string' || !isAbsolute(folder)) return
    let cwd
    try { cwd = realpathSync.native(folder) } catch { return }
    if (!existsSync(join(cwd, '.git')))
      cwd = [...projects.values()].map(p => p.cwd).filter(p => inside(p, cwd)).sort((a, b) => b.length - a.length)[0] ?? cwd
    const id = projectId(cwd), known = projects.get(id)
    if (!known && (dirname(cwd) === cwd || cwd === resolve(homedir()) || ignoredProjectFolder.test(basename(cwd)) ||
        privateDirs.some(p => inside(p, cwd) || inside(cwd, p)))) return
    if (!realFolder(cwd)) return
    save.run(id, cwd, id)
    if (full) guard.watch(cwd, true)
    return {projectId: id, name: names([{id, cwd, name: nameOf(cwd)}], projects)(id), runs: allowed(cwd)}
  }
  return {allowed, selected, browse, create, place, reconcile, attachments:attachmentStore(db), close: () => db.close()}
}

// A dedicated, per-PC scratch workspace, created by Madang itself in its own
// subdirectory keyed to this server and PC, never an existing user folder.
// It is kept clear of the home, the state root, the drive root and any
// directory that holds secrets, and revalidated against links at every use.
// Only its fixed id and name ever reach a server; the path does not.
export function ownWorkspace(base, privateDirs) {
  if (typeof base !== 'string' || !isAbsolute(base)) return
  const cwd = resolve(base)
  if (!isAbsolute(cwd) || dirname(cwd) === cwd || cwd === resolve(homedir()) ||
      privateDirs.some(p => inside(p, cwd) || inside(cwd, p))) return
  // Validate the parent before creating a child, even when the parent
  // already exists. Recursive mkdir alone would follow a directory link.
  const parent = dirname(cwd)
  if (!existsSync(parent) && realFolder(dirname(parent))) {
    try { mkdirSync(parent, {mode: 0o700}) } catch { /* validated below */ }
  }
  if (!realFolder(parent)) return
  if (!existsSync(cwd)) {
    try { mkdirSync(cwd, {mode: 0o700}) } catch { /* validated below */ }
  }
  return realFolder(cwd) ? {id: 'pc-workspace', cwd} : undefined
}
