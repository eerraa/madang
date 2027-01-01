import {chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync,
  realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs'
import {dirname, isAbsolute, join, parse, relative, resolve, sep} from 'node:path'
import {canonical, digest, ensure, issue, sha256} from './work-contract.mjs'

const single = 16 * 1024 * 1024
const tooLarge = 'submission_copy_limit_exceeded'
const reserved = /^(?:(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)|\.ilson-tmp-)/i

export function logicalPath(name) {
  ensure(typeof name === 'string' && name.isWellFormed() && name.split(/[\\/]/).every(p =>
    p && !/[<>:"|?*\x00-\x1f]|[. ]$/.test(p) && !reserved.test(p)))
  return name.replaceAll('\\','/').normalize('NFC')
}

export function snapshotHash(files) {
  ensure(files.length > 0 && files.length <= 256, tooLarge)
  const entries = files.map(({path, sha256, size, kind}) => ({path:logicalPath(path),sha256,size,kind}))
  ensure(new Set(entries.map(e => e.path.toUpperCase())).size === files.length)
  return digest(entries.sort((a,b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))))
}

export function inside(root, path) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

export function directory(path) {
  ensure(isAbsolute(path) && resolve(path) === path && dirname(path) !== path &&
    (process.platform !== 'win32' || /^[a-z]:\\/i.test(path)))
  logicalPath(path.slice(parse(path).root.length))
  for (let p = path; dirname(p) !== p; p = dirname(p)) ensure(lstatSync(p).isDirectory())
  ensure(relative(realpathSync.native(path), path) === '')
  const {dev, ino} = lstatSync(path, {bigint:true})
  return dev + ':' + ino
}

export function readRegular(path, limit, immutable = false) {
  const stat = lstatSync(path, {bigint:true})
  ensure(stat.isFile() && stat.nlink === 1n && (!immutable || !(stat.mode & 0o222n)))
  ensure(stat.size <= limit, tooLarge)
  const fd = openSync(path, 'r')
  try {
    const check = () => {
      const now = fstatSync(fd, {bigint:true})
      ensure(['dev','ino','nlink','ctimeNs','mtimeNs','size'].every(k => now[k] === stat[k]))
    }
    check()
    const bytes = Buffer.alloc(Number(stat.size))
    for (let pos = 0; pos < bytes.length;) {
      const n = readSync(fd, bytes, pos, bytes.length - pos, pos)
      ensure(n > 0)
      pos += n
    }
    check()
    return bytes
  } finally { closeSync(fd) }
}

function scan(source, visit) {
  ensure(directory(source.root) === source.identity)
  let total = 0
  return source.files.map((name, index) => {
    const path = logicalPath(name)
    const file = join(source.root, ...name.split(/[\\/]/))
    directory(dirname(file))
    const bytes = readRegular(file, Math.min(single, single * 4 - total))
    total += bytes.length
    const entry = {path, sha256:sha256(bytes), size:bytes.length, kind:'file', copyRelPath:index + '.bin'}
    visit?.(entry, bytes)
    return entry
  })
}

function freeze(path, bytes) {
  writeFileSync(path, bytes, {flag:'wx', mode:0o600, flush:true})
  chmodSync(path, 0o400)
}

function removeFiles(folder, names) {
  directory(folder)
  for (const name of names) {
    const path = join(folder,name)
    const stat = lstatSync(path, {throwIfNoEntry:false})
    if (!stat) continue
    ensure(stat.isFile() && stat.nlink === 1)
    chmodSync(path, 0o600)
    unlinkSync(path)
  }
  rmdirSync(folder)
}

export function manifestPath(base, copy) {
  ensure(/^ws_[a-f0-9]{24}$/.test(copy.submissionId))
  return join(base, copy.submissionId, 'manifest.json')
}

export function validateCopy(base, source, copy) {
  const path = manifestPath(base, copy)
  directory(dirname(path))
  const bytes = readRegular(path, 524288, true)
  ensure(sha256(bytes) === copy.manifestDigest)
  const manifest = JSON.parse(bytes)
  const files = scan(source, e => {
    const bytes = readRegular(join(dirname(path), e.copyRelPath), single, true)
    ensure(bytes.length === e.size && sha256(bytes) === e.sha256)
  })
  ensure(canonical(files) === canonical(manifest.files) && snapshotHash(files) === copy.snapshotHash &&
    manifest.rootDigest === copy.snapshotHash)
}

// The ID is already in the journal. Commit the manifest digest before publishing the
// directory so a restart never substitutes different bytes for an existing copy.
export function createCopy(base, source, copy, save) {
  const path = manifestPath(base, copy)
  directory(base)
  ensure(!inside(source.root, base) && !inside(base, source.root))
  if (!copy.manifestDigest) {
    const temp = join(base, issue('partial'))
    mkdirSync(temp, {mode:0o700})
    const names = []
    try {
      const files = scan(source, (e, bytes) => {
        names.push(e.copyRelPath)
        freeze(join(temp, e.copyRelPath), bytes)
      })
      const {runId, attemptId, resultId, submissionId} = copy
      const rootDigest = snapshotHash(files)
      const bytes = Buffer.from(canonical({v:1, runId, attemptId, resultId, submissionId, rootDigest, createdAt:Date.now(), files}))
      ensure(bytes.length <= 524288, tooLarge)
      names.push('manifest.json')
      freeze(join(temp,'manifest.json'), bytes)
      Object.assign(copy, {snapshotHash:rootDigest, manifestDigest:sha256(bytes), temp})
      save()
    } catch (e) {
      removeFiles(temp, names)
      throw e
    }
  }
  if (copy.temp) {
    if (!lstatSync(dirname(path), {throwIfNoEntry:false})) {
      ensure(dirname(copy.temp) === base)
      directory(copy.temp)
      renameSync(copy.temp, dirname(path))
    }
    delete copy.temp
    save()
  }
  validateCopy(base, source, copy)
}

export function expireCopy(base, copy) {
  const folder = dirname(manifestPath(base, copy))
  if (lstatSync(folder, {throwIfNoEntry:false}))
    removeFiles(folder, [...Array.from({length:256}, (_,i) => i+'.bin'), 'manifest.json'])
}
