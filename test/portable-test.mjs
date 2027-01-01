// packaging/portable.mjs refuses a prebuilt Windows ZIP or Setup that differs
// from the checkout. Fixtures live in a temporary folder with a fake checkout,
// so the real checkout is only read. Nothing built here is ever run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import { checkPortable, productVersions, readZip, setupPayload } from '../packaging/portable.mjs'

const REPO = resolve(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'madang-portable-'))
test.after(() => rmSync(tmp, { recursive: true, force: true }))
const VERSION = '7.8.9'
const PROMPTS = readFileSync(join(REPO, 'host', 'instructions.json'))

// A fake checkout with one file of each kind the release must catch.
const root = join(tmp, 'checkout')
const source = {
  'package.json': Buffer.from(JSON.stringify({ name: 'madang', version: VERSION }) + '\n'),
  'host/instructions.json': PROMPTS,
  'host/ui/setup.js': Buffer.from('export const ui = 1\n'),
  'madang.mjs': Buffer.from('console.log("cli")\n'),
  'docs/setup.md': Buffer.from('# Setup\n'),
  'skills/madang/SKILL.md': Buffer.from('# Skill\n'),
  'cli/dot-worker.mjs': Buffer.from('export const cli = 1\n'),
  'cli/dot-intents.mjs': Buffer.from('export const intents = 1\n'),
  'host/ui/core/dom.js': Buffer.from('export const dom = 1\n'),
  'node_modules/dep/index.js': Buffer.from('module.exports = 1\n'),
}
for (const [name, bytes] of Object.entries(source)) {
  mkdirSync(dirname(join(root, name)), { recursive: true })
  writeFileSync(join(root, name), bytes)
}
const files = Object.keys(source).sort()
const node = join(tmp, 'node.exe')
writeFileSync(node, 'node runtime')
const rootUrl = pathToFileURL(root + '/')

// A version resource fragment as in VS_VERSIONINFO: key, padding, value.
const program = (version, body = 'launcher') => Buffer.concat([Buffer.from(body),
  Buffer.from('ProductVersion\0', 'utf16le'), Buffer.alloc(2), Buffer.from(version + '\0', 'utf16le')])

function zip(entries) {
  const locals = [], central = []
  let offset = 0
  for (const [name, bytes, method = 8] of entries) {
    const data = method === 8 ? deflateRawSync(bytes) : bytes
    const n = Buffer.from(name)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6)
    head.writeUInt16LE(method, 8); head.writeUInt32LE(crc32(bytes), 14)
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(bytes.length, 22); head.writeUInt16LE(n.length, 26)
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x800, 8)
    dir.writeUInt16LE(method, 10); dir.writeUInt32LE(crc32(bytes), 16)
    dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(bytes.length, 24); dir.writeUInt16LE(n.length, 28)
    dir.writeUInt32LE(offset, 42)
    locals.push(head, n, data)
    central.push(dir, n)
    offset += head.length + n.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

// A minimal PE32 image with a CLI header and the given managed resource blobs.
function setup(resources, version = VERSION) {
  const blob = Buffer.concat(resources.map(r => {
    const b = Buffer.alloc(Math.ceil((4 + r.length) / 8) * 8)
    b.writeUInt32LE(r.length, 0); r.copy(b, 4)
    return b
  }))
  const tail = Buffer.concat([Buffer.from('payload.zip\0', 'latin1'), program(version, '')])
  const section = Buffer.concat([Buffer.alloc(72), blob, tail])
  const pe = 0x80, optional = pe + 24, optionalSize = 224, table = optional + optionalSize, raw = 0x200
  const image = Buffer.alloc(raw + section.length)
  image.write('MZ', 0, 'latin1'); image.writeUInt32LE(pe, 0x3c); image.writeUInt32LE(0x4550, pe)
  image.writeUInt16LE(0x14c, pe + 4); image.writeUInt16LE(1, pe + 6); image.writeUInt16LE(optionalSize, pe + 20)
  image.writeUInt16LE(0x10b, optional); image.writeUInt32LE(16, optional + 92)
  image.writeUInt32LE(0x2000, optional + 96 + 14 * 8); image.writeUInt32LE(72, optional + 96 + 14 * 8 + 4)
  image.writeUInt32LE(section.length, table + 8); image.writeUInt32LE(0x2000, table + 12)
  image.writeUInt32LE(section.length, table + 16); image.writeUInt32LE(raw, table + 20)
  section.writeUInt32LE(72, 0); section.writeUInt32LE(0x2000 + 72, 24); section.writeUInt32LE(blob.length, 28)
  section.copy(image, raw)
  return image
}

const base = () => [['Madang.exe', program(VERSION)], ['node.exe', readFileSync(node)],
  ...files.map(name => [name, source[name], name.endsWith('.zip') ? 0 : 8])]
const check = (entries, embedded) => {
  const portable = zip(entries)
  return checkPortable({ zip: portable, setup: setup([embedded ?? portable]), root: rootUrl, files, node })
}
const replace = (name, bytes) => base().map(e => e[0] === name ? [name, bytes, e[2]] : e)

test('a fresh build of the checkout passes', () => {
  assert.deepEqual(check(base()), { version: VERSION, files: files.length + 2 })
})

test('an older version is named before anything else', () => {
  assert.throws(() => check(replace('package.json', Buffer.from('{"name":"madang","version":"7.8.8"}\n'))),
    /Madang-Windows-x64\.zip is version 7\.8\.8, the checkout is 7\.8\.9\. Rebuild/)
})

test('changed sources, console, CLI, manuals and skill are each named', () => {
  for (const name of ['host/ui/setup.js', 'host/ui/core/dom.js', 'madang.mjs', 'cli/dot-intents.mjs', 'cli/dot-worker.mjs', 'docs/setup.md',
    'skills/madang/SKILL.md', 'node_modules/dep/index.js']) {
    assert.throws(() => check(replace(name, Buffer.from('old'))),
      new RegExp('differs from the checkout: ' + name.replace(/[.]/g, '\\.') + '\\. Rebuild'), name)
  }
})

test('prompts must be the canonical bytes of packaging/instructions.mjs', () => {
  const texts = JSON.parse(PROMPTS)
  const older = { ...texts, 'dot/SUBSCRIBE.md': texts['dot/SUBSCRIBE.md'] + ' Older.' }
  assert.throws(() => check(replace('host/instructions.json', Buffer.from(JSON.stringify(older, null, 2) + '\n'))),
    /other built-in instructions than packaging\/instructions\.mjs/)
  // Same texts, other bytes.
  assert.throws(() => check(replace('host/instructions.json', Buffer.from(JSON.stringify(texts)))),
    /other built-in instructions .*not canonical/)
  const six = { 'dot/OTHER.md': 'Some other text.', ...texts }
  assert.throws(() => check(replace('host/instructions.json', Buffer.from(JSON.stringify(six, null, 2) + '\n'))),
    /other built-in instructions than packaging\/instructions\.mjs \(unexpected instruction set/)
  const { ['dot/START.md']: _, ...noDot } = texts
  assert.throws(() => check(replace('host/instructions.json', Buffer.from(JSON.stringify(noDot, null, 2) + '\n'))),
    /unexpected instruction set/)
})

test('missing, stale extra and node runtime files are refused', () => {
  assert.throws(() => check(base().filter(e => e[0] !== 'docs/setup.md')), /missing: docs\/setup\.md\./)
  assert.throws(() => check([...base(), ['docs/removed.md', Buffer.from('# Old\n')]]), /not in this build: docs\/removed\.md\./)
  assert.throws(() => check(base().filter(e => e[0] !== 'Madang.exe')), /missing: Madang\.exe/)
  assert.throws(() => check(replace('node.exe', Buffer.from('other node'))), /differs from the checkout: node\.exe/)
})

test('the launcher and Setup must report the checkout version', () => {
  assert.throws(() => check(replace('Madang.exe', program('7.8.8'))), /Madang\.exe .* reports version 7\.8\.8/)
  const portable = zip(base())
  assert.throws(() => checkPortable({ zip: portable, setup: setup([portable], '7.8.8'), root: rootUrl, files, node }),
    /Madang-Setup\.exe reports version 7\.8\.8/)
})

test('Setup must embed the same payload as the portable ZIP', () => {
  const older = zip(replace('docs/setup.md', Buffer.from('# Old\n')))
  assert.throws(() => check(base(), older), /Madang-Setup\.exe contains another payload/)
  const portable = zip(base())
  assert.throws(() => checkPortable({ zip: portable, setup: setup([portable, Buffer.from('x')]), root: rootUrl, files, node }),
    /exactly one embedded resource/)
  assert.throws(() => setupPayload(Buffer.from('MZ not a program'.padEnd(80))), /not a PE file/)
})

test('unsafe or corrupt archives are refused', () => {
  assert.throws(() => readZip(zip([['../x', Buffer.from('x')]])), /unexpected entry/)
  assert.throws(() => readZip(zip([['a', Buffer.from('x')], ['a', Buffer.from('y')]])), /duplicate entry a/)
  const broken = zip([['a.txt', Buffer.from('hello'), 0]])
  broken[30 + 5] ^= 1
  assert.throws(() => readZip(broken).get('a.txt')(), /corrupt entry a\.txt/)
  assert.throws(() => readZip(Buffer.alloc(40)), /no end of central directory/)
})

test('version resource values are read as UTF-16', () => {
  assert.deepEqual(productVersions(program('1.2.3')), ['1.2.3'])
  assert.deepEqual(productVersions(Buffer.from('ProductVersion 1.2.3')), [])
})

const pwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true }).status === 0
const csc = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
// .NET children get their own CLI home and never add tools to PATH (AGENTS.md).
const dotnetEnv = () => {
  const home = mkdtempSync(join(tmp, 'dotnet-'))
  return { ...process.env, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false', DOTNET_CLI_HOME: home }
}

test('reads a ZIP written by .NET ZipFile like build.ps1', { skip: !pwsh && 'pwsh not found' }, () => {
  const dir = mkdtempSync(join(tmp, 'dotnet-zip-'))
  writeFileSync(join(dir, 'a.txt'), 'hello '.repeat(1000))
  writeFileSync(join(dir, 'b.bin'), Buffer.from([0, 1, 2, 3]))
  const out = join(dir, 'out.zip')
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem
$z=[IO.Compression.ZipFile]::Open($args[0],'Create')
try{foreach($n in 'a.txt','b.bin'){[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,(Join-Path $args[1] $n),"x/$n",[IO.Compression.CompressionLevel]::Fastest)}}finally{$z.Dispose()}`
  const file = join(mkdtempSync(join(tmp, 'script-')), 'zip.ps1')
  writeFileSync(file, script)
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', file, out, dir],
    { env: dotnetEnv(), windowsHide: true, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const entries = readZip(readFileSync(out))
  assert.deepEqual([...entries.keys()].sort(), ['x/a.txt', 'x/b.bin'])
  assert.equal(entries.get('x/a.txt')().toString(), 'hello '.repeat(1000))
  assert.deepEqual([...entries.get('x/b.bin')()], [0, 1, 2, 3])
})

// Compiled with the same compiler and resource switch as build.ps1. Never run.
test('reads the payload csc embeds', { skip: !existsSync(csc) && 'csc not found' }, () => {
  const dir = mkdtempSync(join(tmp, 'csc-'))
  const payload = zip(base())
  writeFileSync(join(dir, 'payload.zip'), payload)
  writeFileSync(join(dir, 'Stub.cs'), `[assembly: System.Reflection.AssemblyVersion("7.8.9.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("${VERSION}")]
static class Stub { static void Main() {} }
`)
  const exe = join(dir, 'Stub.exe')
  const r = spawnSync(csc, ['/nologo', '/target:winexe', `/resource:${join(dir, 'payload.zip')},payload.zip`,
    `/out:${exe}`, join(dir, 'Stub.cs')], { env: dotnetEnv(), windowsHide: true, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const bytes = readFileSync(exe)
  assert(setupPayload(bytes).equals(payload))
  assert.deepEqual(productVersions(bytes), [VERSION])
  assert.deepEqual(checkPortable({ zip: payload, setup: bytes, root: rootUrl, files, node }),
    { version: VERSION, files: files.length + 2 })
})

test('release.ps1 checks the Windows assets before writing and no longer runs the Duet plugin check', () => {
  const text = readFileSync(join(REPO, 'packaging', 'release.ps1'), 'utf8')
  assert(!text.includes('duet') && !text.includes('profiles/'))
  assert(!readFileSync(join(REPO, 'packaging', 'build.ps1'), 'utf8').includes('duet'))
  assert(!existsSync(join(REPO, 'packaging', 'duet.ps1')))
  const checks = [text.indexOf('Get-ChildItem -LiteralPath $out'), text.indexOf('packaging/portable.mjs')]
  const firstWrite = Math.min(...['install.mjs', 'New-MadangReleaseArchive ', 'Copy-Item'].map(s => text.indexOf(s)))
  for (const at of checks) assert(at > 0 && at < firstWrite)
  // ZIP first, Setup only with -IncludeSetup, both passed to the same check.
  assert.match(text, /\$prebuilt=@\('Madang-Windows-x64\.zip'\)\r?\nif\(\$IncludeSetup\)\{\$prebuilt\+='Madang-Setup\.exe'\}/)
  assert.match(text, /\$windows=@\(\$prebuilt\|ForEach-Object \{"\$out\/\$_"\}\)\r?\nnode "\$repo\/packaging\/portable\.mjs" @windows\r?\nif\(\$LASTEXITCODE\)\{throw/)
  // Checksums cover the published assets, which include Setup only when it was checked.
  assert.match(text, /\$assets=\$prebuilt\+@\(/)
  assert.match(text, /\$assets\+\$docs \| Sort-Object/)
})

test('the Lead ZIP takes every installed file and can install itself', () => {
  const text = readFileSync(join(REPO, 'packaging', 'release.ps1'), 'utf8')
  const allowed = new RegExp(/\$n -notmatch '([^']+)'/.exec(text)[1])
  const extra = /'Lead' \(\$files\+@\(([^)]+)\)\)/.exec(text)[1].split(',').map(n => n.slice(1, -1))
  const install = (from, name) => {
    const target = join(tmp, name)
    const r = spawnSync(process.execPath, [join(from, 'install.mjs'), '--target', target], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    return JSON.parse(readFileSync(join(target, 'INSTALLED.json'), 'utf8')).files
  }
  const files = install(REPO, 'lead-manifest')
  const names = [...files.map(f => f.path), ...extra]
  assert.deepEqual(names.filter(n => !allowed.test(n)), [])
  const lead = join(tmp, 'lead-zip')
  for (const n of names) {
    mkdirSync(dirname(join(lead, n)), { recursive: true })
    writeFileSync(join(lead, n), readFileSync(join(REPO, n)))
  }
  // The skill names the folder it was installed for, so its text differs.
  const same = list => list.map(f => f.path.startsWith('skills/') ? f.path : f)
  assert.deepEqual(same(install(lead, 'lead-installed')), same(files))
})

test('the command takes the ZIP and optionally Setup', () => {
  for (const args of [[], ['a', 'b', 'c']]) {
    const r = spawnSync(process.execPath, [join(REPO, 'packaging', 'portable.mjs'), ...args], { encoding: 'utf8' })
    assert.equal(r.status, 2)
    assert.match(r.stderr, /Use node packaging\/portable\.mjs <Madang-Windows-x64\.zip> \[<Madang-Setup\.exe>\]/)
  }
})

test('a ZIP-only release checks the ZIP as strictly and needs no Setup', () => {
  const only = entries => checkPortable({ zip: zip(entries), setup: null, root: rootUrl, files, node })
  assert.deepEqual(only(base()), { version: VERSION, files: files.length + 2 })
  assert.throws(() => only(replace('madang.mjs', Buffer.from('old'))), /differs from the checkout: madang\.mjs/)
  assert.throws(() => only(replace('Madang.exe', program('7.8.8'))), /reports version 7\.8\.8/)
  assert.throws(() => only(base().filter(e => e[0] !== 'node.exe')), /missing: node\.exe/)
  // Leaving Setup out by accident is not a ZIP-only release.
  assert.throws(() => checkPortable({ zip: zip(base()), root: rootUrl, files, node }), /null for a ZIP-only release/)
})

test('build.ps1 builds the portable ZIP without compiling Setup', () => {
  const text = readFileSync(join(REPO, 'packaging', 'build.ps1'), 'utf8')
  assert.match(text, /GetFileName\(\$Output\) -cne 'Madang-Windows-x64\.zip'/)
  const zipOnly = text.indexOf('if ($zipOnly) {')
  const setup = text.indexOf("'Setup.cs'")
  const launcher = text.indexOf("'Tray.cs'")
  assert(launcher > 0 && zipOnly > launcher && setup > zipOnly, 'the ZIP branch must return before Setup is compiled')
  assert.match(text.slice(zipOnly, setup), /\[IO\.File\]::Copy\(\$payload, \$Output, \$false\)[\s\S]*return/)
})

test('the portable payload carries data-home.mjs and every module the host imports', async () => {
  const { payload } = await import('../packaging/payload.mjs')
  // A new Windows lacks the Visual C++ runtime that workerd.exe loads.
  for (const dll of ['msvcp140', 'vcruntime140', 'vcruntime140_1'])
    assert.ok(payload.includes('node_modules/@cloudflare/workerd-windows-64/bin/' + dll + '.dll'), dll)
  for (const name of ['data-home.mjs', 'mcp-call.mjs', 'network.mjs', 'host/main.mjs', 'server.mjs', 'madang.mjs']) assert(payload.includes(name), name)
  for (const name of ['host/work-register.mjs', 'src/dot/agents.ts', 'src/storage/open.ts']) assert(payload.includes(name), name)
})

test('the payload follows every import, and refuses one that leads nowhere or out of the product', async () => {
  const { modules } = await import('../packaging/modules.mjs')
  const root = mkdtempSync(join(tmp, 'modules-'))
  const put = (name, text) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text) }
  put('src/index.ts', "import { a } from './a';\nimport page from './page/app.js.txt';\nexport type { B } from './b.mts';\nimport { z } from 'zod'")
  put('src/a.ts', "export const a = () => import('../cli/late.mjs')")
  put('src/b.mts', "import '../src/a'")
  put('src/page/app.js.txt', "import './not-a-module.js'")
  put('cli/late.mjs', '')
  assert.deepEqual([...modules(root, ['src/index.ts'])].sort(),
    ['cli/late.mjs', 'src/a.ts', 'src/b.mts', 'src/index.ts', 'src/page/app.js.txt'])
  put('src/a.ts', "import './gone'")
  assert.throws(() => modules(root, ['src/index.ts']), /Unresolved import: \.\/gone \(imported by src\/a\.ts\)/)
  put('src/a.ts', "import '../test/fixture.mjs'")
  put('test/fixture.mjs', '')
  assert.throws(() => modules(root, ['src/index.ts']), /Import outside the product: test\/fixture\.mjs/)
})

// Tray.cs and Setup.cs find the Host data the way data-home.mjs and Node's
// os.homedir() do, and look nowhere else.
test('the launcher and Setup default to <profile>\\.madang\\host', () => {
  const tray = readFileSync(join(REPO, 'packaging', 'Tray.cs'), 'utf8')
  const setupText = readFileSync(join(REPO, 'packaging', 'Setup.cs'), 'utf8')
  for (const text of [tray, setupText]) {
    assert.match(text, /GetEnvironmentVariable\("MADANG_HOST_HOME"\)[\s\S]{0,200}GetEnvironmentVariable\("USERPROFILE"\)[\s\S]{0,200}SpecialFolder\.UserProfile\)[\s\S]{0,80}Path\.Combine\(profile, "\.madang", "host"\)/)
  }
  for (const text of [tray, setupText]) assert.doesNotMatch(text, /"Madang", "Host"/)
  assert.doesNotMatch(tray, /GetEnvironmentVariable\("LOCALAPPDATA"\)/)
})

// Only fixed data-home.mjs messages that host/main.mjs marks reach the dialog.
test('the launcher shows only MADANG_DATA lines from a host that cannot start', () => {
  const tray = readFileSync(join(REPO, 'packaging', 'Tray.cs'), 'utf8')
  assert.match(tray, /private const string DataMessagePrefix = "MADANG_DATA: ";/)
  assert.match(tray, /if \(e\.Data == null \|\| !e\.Data\.StartsWith\(DataMessagePrefix, StringComparison\.Ordinal\)\) return;/)
  // Portable copies have no Start menu entries to point at.
  assert.doesNotMatch(tray, /Start menu|시작 메뉴에서/)
})

// Compile the real launcher and let it relay to a stand-in host. Only the
// control file under the disposable <profile>\.madang\host may be used.
test('Madang.exe finds a running Host under USERPROFILE', { skip: !existsSync(csc) && 'csc not found' }, async () => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const dir = mkdtempSync(join(tmp, 'tray-'))
  const exe = join(dir, 'app', 'Madang.exe')
  mkdirSync(dirname(exe))
  const r = spawnSync(csc, ['/nologo', '/target:winexe', '/codepage:65001', '/warnaserror+',
    '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', `/out:${exe}`,
    join(REPO, 'packaging', 'Tray.cs')], { env: dotnetEnv(), windowsHide: true, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const profile = join(dir, 'profile'), home = join(profile, '.madang', 'host')
  const calls = []
  const token = 'a'.repeat(43)
  const server = createServer((req, res) => {
    calls.push([req.method, req.url, req.headers.authorization === 'Bearer ' + token])
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'control.json'), JSON.stringify({ origin: 'http://127.0.0.1:' + server.address().port, control: token }))
  try {
    const env = { ...process.env, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false', USERPROFILE: profile, LOCALAPPDATA: join(profile, 'AppData', 'Local') }
    delete env.MADANG_HOST_HOME
    const child = spawn(exe, ['--settings', 'madang://settings/home'], { env, windowsHide: true, stdio: 'ignore' })
    assert.equal((await once(child, 'exit'))[0], 0)
    assert.deepEqual(calls, [['POST', '/command/open/home', true]])
  } finally { server.close() }
})
