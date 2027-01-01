// Files that the owner attached to an instruction. They are saved in the project folder, because that is where every agent of
// the project may read, in a folder of their own that Git leaves out.
import {closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync} from 'node:fs'
import {join, relative} from 'node:path'
import {portableName} from '../src/portable-name.mts'
import {serverReply} from '../device/dispatcher.mjs'

export const FILES = '.madang-files'
/** An ID the server gives to something it asks of this PC. */
export const requestUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
/** A name that every Windows folder takes as it is. */
export const usableName = (name, max) => typeof name === 'string' && name.length <= max && portableName(name)
/** A real folder, never a link that leads elsewhere. */
export const realFolder = path => { try { return lstatSync(path).isDirectory() && relative(path, realpathSync.native(path)) === '' } catch { return false } }
function folder(path) {
  try { mkdirSync(path) } catch (e) { if (e.code !== 'EEXIST') throw e }
  if (!realFolder(path)) throw new Error('Not a folder')
}

// Which file goes where, until the server knows: a Host that was cut off names a finished file again and drops half of one.
export function attachmentStore(db) {
  db.exec('CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY, part TEXT NOT NULL, path TEXT)')
  const get = id => db.prepare('SELECT * FROM attachments WHERE id=?').get(id)
  const forget = id => db.prepare('DELETE FROM attachments WHERE id=?').run(id)
  // Its folder moves to its final name in one step, so a path without the first folder is a whole file.
  const finished = row => row?.path && !existsSync(row.part) && existsSync(row.path) ? row.path : undefined
  function drop(row) {
    rmSync(row.part, {recursive: true, force: true})
    forget(row.id)
  }

  // next() gives the following parts of the file, or none at its end.
  async function save(cwd, {id, name, size}, next, now = new Date()) {
    if (!usableName(name, 120) || !realFolder(cwd)) throw new Error('Invalid file')
    const own = join(cwd, FILES), earlier = get(id), saved = finished(earlier)
    if (saved) return saved
    folder(own)
    try { writeFileSync(join(own, '.gitignore'), '*\n', {flag: 'wx'}) } catch (e) { if (e.code !== 'EEXIST') throw e }
    if (earlier) drop(earlier)
    const part = join(own, '.partial-' + id)
    db.prepare('INSERT INTO attachments(id,part) VALUES(?,?)').run(id, part)
    let file
    try {
      mkdirSync(part)
      file = openSync(join(part, name), 'wx')
      let written = 0
      for (let parts; (parts = await next()).length;) for (const bytes of parts) {
        written += bytes.length
        if (written > size) throw new Error('Longer than announced')
        for (let from = 0; from < bytes.length;) from += writeSync(file, bytes, from)
      }
      if (written !== size) throw new Error('Incomplete')
      fsyncSync(file)
      closeSync(file)
      file = undefined
      const two = n => String(n).padStart(2, '0')
      const day = now.getFullYear() + two(now.getMonth() + 1) + two(now.getDate()) + '-' + two(now.getHours()) + two(now.getMinutes())
      // A folder for each file keeps its name as it was.
      const at = join(own, day + '-' + id.slice(0, 4))
      let free = at
      for (let i = 1; existsSync(free); i++) free = at + '-' + i
      const path = join(free, name)
      db.prepare('UPDATE attachments SET path=? WHERE id=?').run(path, id)
      renameSync(part, free)
      return path
    } catch (e) {
      if (file !== undefined) try { closeSync(file) } catch { /* Closed already. */ }
      drop({id, part})
      throw e
    }
  }
  // At the start of the Host. A finished file stays noted until the server has its path.
  function tidy() {
    for (const row of db.prepare('SELECT * FROM attachments').all()) if (!finished(row)) try { drop(row) } catch { /* The next start tries again. */ }
  }
  return {save, forget, tidy}
}

class RetryFile extends Error {}

/** Fetches the files the server offers and tells it where each one is. again() asks for the offers once more. */
export function fileReceiver({store, origin, token, hostId, fetch, signal, projectCwd, log, again}) {
  // A transport failure leaves the offer on the server. Only invalid data, a local write
  // failure or a missing folder is terminal. A lost completion receipt is safe to resend.
  const transfers = new Map()
  function retryFile() {
    if (!signal.aborted) setTimeout(again,3000).unref()
  }
  function take(file) {
    const id = file?.id
    if (typeof id !== 'string' || !requestUuid.test(id) || transfers.has(id) || signal.aborted) return
    const pending = receiveFile(file).finally(() => transfers.delete(id))
    transfers.set(id,pending)
  }
  async function receiveFile({id,projectId,name,size}) {
    const ask = async body => {
      let reply
      try {
        reply = await serverReply(await fetch(new URL('/device/v1/file',origin),{
          method:'POST',redirect:'error',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
          body:JSON.stringify({hostId,id,...body}),signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
        }))
      } catch { throw new RetryFile() }
      if (reply.kind === 'refused') throw Error('File request rejected')
      if (reply.kind !== 'ok') throw new RetryFile()
      return reply.json
    }
    const cwd = projectCwd(projectId)
    let result, from = 0
    if (!cwd) result = {error:'file_no_folder'}
    else try {
      result = {path:await store.save(cwd,{id,name,size},async () => {
        const {parts} = await ask({from})
        if (!Array.isArray(parts)) throw Error('Invalid file answer')
        from += parts.length
        return parts.map(part => Buffer.from(part, 'base64'))
      })}
    } catch (e) {
      if (signal.aborted) return
      if (e instanceof RetryFile) { retryFile(); return }
      result = {error:'file_failed'}
      log('file-failed')
    }
    if (!signal.aborted) try { await ask(result); store.forget(id) } catch { retryFile() }
  }
  return {take, settled: () => Promise.allSettled([...transfers.values()])}
}
