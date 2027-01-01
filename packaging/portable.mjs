// node packaging/portable.mjs <Madang-Windows-x64.zip> [<Madang-Setup.exe>]
// release.ps1 runs this before it writes anything to the output folder. It fails
// when the prebuilt portable ZIP, or the legacy Setup when one is given, carries
// other files than this checkout would build: another version, older sources, UI,
// CLI, manuals, skill, prompts, plugin or templates, a different node.exe, or
// Setup with another payload. Read only. Neither file is executed or extracted.
import { readFileSync } from 'node:fs'
import { crc32, inflateRawSync } from 'node:zlib'
import { checkInstructions, render } from './instructions.mjs'

const REBUILD = 'Rebuild with packaging/build.ps1 from this checkout.'
const SAFE = /^(?:[A-Za-z0-9_.+@-]+\/)*[A-Za-z0-9_.+@-]+$/
const RELEASE = /^\d+\.\d+\.\d+$/

function fail(message) {
  throw new Error(message)
}

// Central directory reader for the archives .NET ZipArchive writes, ZIP64 included.
// Returns name -> function returning the verified uncompressed bytes.
export function readZip(buf, label = 'ZIP') {
  const bad = why => fail(label + ' is not a valid archive: ' + why + '. ' + REBUILD)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) { eocd = i; break }
  }
  if (eocd < 0) bad('no end of central directory')
  let count = buf.readUInt16LE(eocd + 10)
  let size = buf.readUInt32LE(eocd + 12)
  let start = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
    const locator = eocd - 20
    if (locator < 0 || buf.readUInt32LE(locator) !== 0x07064b50) bad('missing ZIP64 locator')
    const z = Number(buf.readBigUInt64LE(locator + 8))
    if (z < 0 || z + 56 > locator || buf.readUInt32LE(z) !== 0x06064b50) bad('invalid ZIP64 record')
    count = Number(buf.readBigUInt64LE(z + 32))
    size = Number(buf.readBigUInt64LE(z + 40))
    start = Number(buf.readBigUInt64LE(z + 48))
  }
  if (start + size > eocd) bad('central directory out of range')
  const entries = new Map()
  let p = start
  for (let n = 0; n < count; n++) {
    if (p + 46 > start + size || buf.readUInt32LE(p) !== 0x02014b50) bad('broken central directory')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    let packed = buf.readUInt32LE(p + 20)
    let length = buf.readUInt32LE(p + 24)
    const nameLength = buf.readUInt16LE(p + 28)
    const extraLength = buf.readUInt16LE(p + 30)
    const commentLength = buf.readUInt16LE(p + 32)
    let local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLength)
    // ZIP64 sizes and offset follow in this order, only for the fields set to 0xffffffff.
    for (let e = p + 46 + nameLength; e + 4 <= p + 46 + nameLength + extraLength;) {
      const id = buf.readUInt16LE(e), len = buf.readUInt16LE(e + 2)
      if (id === 1) {
        let q = e + 4
        if (length === 0xffffffff) { length = Number(buf.readBigUInt64LE(q)); q += 8 }
        if (packed === 0xffffffff) { packed = Number(buf.readBigUInt64LE(q)); q += 8 }
        if (local === 0xffffffff) { local = Number(buf.readBigUInt64LE(q)); q += 8 }
      }
      e += 4 + len
    }
    p += 46 + nameLength + extraLength + commentLength
    if (!SAFE.test(name) || name.split('/').some(part => part === '.' || part === '..'))
      bad('unexpected entry ' + JSON.stringify(name))
    if (entries.has(name)) bad('duplicate entry ' + name)
    if (flags & 1) bad('encrypted entry ' + name)
    if (method !== 0 && method !== 8) bad('unsupported compression for ' + name)
    if (local + 30 > start || buf.readUInt32LE(local) !== 0x04034b50 ||
        buf.toString('utf8', local + 30, local + 30 + buf.readUInt16LE(local + 26)) !== name) bad('broken entry ' + name)
    const data = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    if (data + packed > start) bad('entry out of range ' + name)
    entries.set(name, () => {
      const raw = buf.subarray(data, data + packed)
      const out = method === 0 ? raw : inflateRawSync(raw)
      if (out.length !== length || crc32(out) !== crc) bad('corrupt entry ' + name)
      return out
    })
  }
  if (p !== start + size) bad('central directory size')
  return entries
}

// The single managed resource csc embeds with /resource:payload.zip, read from
// the CLI header without loading or running the assembly.
export function setupPayload(buf) {
  const bad = why => fail('Madang-Setup.exe: ' + why + '. ' + REBUILD)
  if (buf.length < 64 || buf.toString('latin1', 0, 2) !== 'MZ') bad('not a Windows program')
  const pe = buf.readUInt32LE(0x3c)
  if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x4550) bad('not a PE file')
  const sections = buf.readUInt16LE(pe + 6)
  const optional = pe + 24
  const optionalSize = buf.readUInt16LE(pe + 20)
  const magic = buf.readUInt16LE(optional)
  if (magic !== 0x10b && magic !== 0x20b) bad('unknown PE format')
  const dirs = optional + (magic === 0x10b ? 96 : 112)
  if (buf.readUInt32LE(dirs - 4) < 15) bad('no CLI header')
  const table = optional + optionalSize
  const offset = (rva, length) => {
    for (let i = 0; i < sections; i++) {
      const s = table + i * 40
      const va = buf.readUInt32LE(s + 12), raw = buf.readUInt32LE(s + 16), ptr = buf.readUInt32LE(s + 20)
      if (rva >= va && rva + length <= va + raw && ptr + rva - va + length <= buf.length) return ptr + rva - va
    }
    bad('address outside the file')
  }
  const cli = offset(buf.readUInt32LE(dirs + 14 * 8), 72)
  const rva = buf.readUInt32LE(cli + 24), size = buf.readUInt32LE(cli + 28)
  if (!rva || size < 4) bad('no embedded payload')
  const at = offset(rva, size)
  const length = buf.readUInt32LE(at)
  // Each managed resource is a length and its bytes, padded to 8. One resource only.
  if (4 + length > size || size - 4 - length >= 8 || buf.subarray(at + 4 + length, at + size).some(b => b))
    bad('expected exactly one embedded resource')
  if (!buf.includes(Buffer.from('payload.zip\0', 'latin1'))) bad('missing payload.zip resource')
  return buf.subarray(at + 4, at + 4 + length)
}

// Values of the ProductVersion entry in the Win32 version resource.
export function productVersions(buf) {
  const key = Buffer.from('ProductVersion\0', 'utf16le')
  const found = []
  for (let i = buf.indexOf(key); i >= 0; i = buf.indexOf(key, i + 2)) {
    let p = i + key.length
    while (p + 1 < buf.length && buf.readUInt16LE(p) === 0) p += 2
    let end = p
    while (end + 1 < buf.length && buf.readUInt16LE(end) !== 0 && end - p < 64) end += 2
    const value = buf.toString('utf16le', p, end)
    if (RELEASE.test(value)) found.push(value)
  }
  return found
}

function checkProgram(label, bytes, version) {
  const found = productVersions(bytes)
  if (!found.length || found.some(v => v !== version))
    fail(label + ' reports version ' + (found.join(', ') || 'none') + ', the checkout is ' + version + '. ' + REBUILD)
}

// zip and setup are file contents; setup is null for a ZIP-only release. root is
// the checkout, files its payload list, node the node.exe the build would ship.
// Returns the version and the number of files compared.
export function checkPortable({ zip, setup, root, files, node }) {
  // A ZIP-only release passes null on purpose; a forgotten Setup is an error.
  if (setup === undefined) fail('Pass the Setup contents, or null for a ZIP-only release')
  const read = path => readFileSync(new URL(path, root))
  const version = JSON.parse(read('package.json')).version
  if (!RELEASE.test(version)) fail('Check release version')
  const entries = readZip(zip, 'Madang-Windows-x64.zip')
  const get = name => entries.has(name) ? entries.get(name)() : null
  const zipped = get('package.json')
  let zipVersion = null
  try { zipVersion = JSON.parse(zipped).version } catch {}
  if (zipVersion !== version)
    fail('Madang-Windows-x64.zip is version ' + zipVersion + ', the checkout is ' + version + '. ' + REBUILD)

  // The prompts must be the canonical bytes of packaging/instructions.mjs.
  const prompts = get('host/instructions.json')
  if (!prompts) fail('Madang-Windows-x64.zip has no host/instructions.json. ' + REBUILD)
  try {
    const text = prompts.toString('utf8')
    checkInstructions(JSON.parse(text))
    if (text !== render()) fail('not canonical')
  } catch (error) {
    fail('Madang-Windows-x64.zip has other built-in instructions than packaging/instructions.mjs (' + error.message + '). ' + REBUILD)
  }

  const expected = new Set(['Madang.exe', 'node.exe', ...files])
  const missing = files.filter(name => !entries.has(name))
  const extra = [...entries.keys()].filter(name => !expected.has(name))
  const changed = files.filter(name => entries.has(name) && !read(name).equals(get(name)))
  for (const name of ['Madang.exe', 'node.exe']) if (!entries.has(name)) missing.push(name)
  if (entries.has('node.exe') && !get('node.exe').equals(readFileSync(node))) changed.push('node.exe')
  const list = items => items.slice(0, 20).join(', ') + (items.length > 20 ? ' and ' + (items.length - 20) + ' more' : '')
  const problems = [
    changed.length && 'differs from the checkout: ' + list(changed),
    missing.length && 'missing: ' + list(missing),
    extra.length && 'not in this build: ' + list(extra),
  ].filter(Boolean)
  if (problems.length) fail('Madang-Windows-x64.zip ' + problems.join('; ') + '. ' + REBUILD)
  checkProgram('Madang.exe in Madang-Windows-x64.zip', get('Madang.exe'), version)

  if (setup === null) return { version, files: entries.size }
  // build.ps1 embeds the same payload.zip it copies to the portable ZIP.
  if (!setupPayload(setup).equals(zip))
    fail('Madang-Setup.exe contains another payload than Madang-Windows-x64.zip. ' + REBUILD)
  checkProgram('Madang-Setup.exe', setup, version)
  return { version, files: entries.size }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length < 1 || args.length > 2) {
    console.error('Use node packaging/portable.mjs <Madang-Windows-x64.zip> [<Madang-Setup.exe>]')
    process.exit(2)
  }
  try {
    // Importing payload.mjs validates the checkout and computes the list without writing.
    const { payload } = await import('./payload.mjs')
    const result = checkPortable({
      zip: readFileSync(args[0]), setup: args.length === 2 ? readFileSync(args[1]) : null,
      root: new URL('../', import.meta.url), files: payload, node: process.execPath,
    })
    console.log((args.length === 2 ? 'Madang-Windows-x64.zip and Madang-Setup.exe match' : 'Madang-Windows-x64.zip matches') +
      ' this checkout: ' + result.version + ', ' + result.files + ' files')
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
