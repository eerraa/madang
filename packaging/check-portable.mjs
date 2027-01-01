// node packaging/check-portable.mjs <path to Madang-Windows-x64.zip>
// Launch the portable build for real in a disposable user profile: extract it,
// start the supervised Host without MADANG_HOST_HOME, move the folder, start it
// again and check that both copies share <profile>\.madang\host. Nothing may
// register a link, Start menu entry, sign-in shortcut or skill. Only --background
// is used, so no browser opens. The real profile, registry and PATH are only read.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readZip } from './portable.mjs'

if (process.argv.length !== 3 || process.platform !== 'win32') {
  console.error('Use node packaging/check-portable.mjs <Madang-Windows-x64.zip> on Windows')
  process.exit(2)
}
const archive = resolve(process.argv[2])
const temp = resolve(tmpdir())
const root = mkdtempSync(join(temp, 'madang-portable-check-'))
const profile = join(root, 'profile')
const appData = join(profile, 'AppData', 'Roaming')
const localAppData = join(profile, 'AppData', 'Local')
const data = join(profile, '.madang')
const hostHome = join(data, 'host')
const env = {
  ...process.env, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false', DOTNET_CLI_HOME: join(root, 'dotnet'),
  TMP: join(root, 'tmp'), TEMP: join(root, 'tmp'), USERPROFILE: profile, HOME: profile,
  APPDATA: appData, LOCALAPPDATA: localAppData, WRANGLER_SEND_METRICS: 'false',
}
for (const name of ['MADANG_HOST_HOME', 'MADANG_HOME', 'MADANG_SERVER_HOME', 'MADANG_HOST_STARTUP_DIR',
  'MADANG_HOST_SUPERVISOR', 'NODE_OPTIONS', 'NODE_PATH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'])
  delete env[name]
for (const dir of [env.TMP, env.DOTNET_CLI_HOME, appData, localAppData]) mkdirSync(dir, { recursive: true })
const options = { cwd: root, env, windowsHide: true, encoding: 'utf8' }

function run(exe, args, expected = 0) {
  const result = spawnSync(exe, args, { ...options, timeout: 90000 })
  if (result.error) throw result.error
  assert.equal(result.status, expected, (result.stderr || '') + 'Unexpected exit for ' + exe + ' ' + args.join(' '))
  return result.stdout.trim()
}
// Read only. The HKEY_CURRENT_USER madang key and the protocol choice must not change.
const registry = () => ['HKCU\\Software\\Classes\\madang',
  'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\madang']
  .map(key => spawnSync('reg.exe', ['query', key, '/s'], { windowsHide: true, encoding: 'utf8' }))
  .map(r => r.status + '\n' + r.stdout)
const userPath = () => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  "[Environment]::GetEnvironmentVariable('Path','User')"], { windowsHide: true, encoding: 'utf8',
  env: { ...process.env, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false' } }).stdout.trim()
const tree = dir => existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : []

function extract(target) {
  const entries = readZip(readFileSync(archive), 'Madang-Windows-x64.zip')
  for (const name of ['Madang.exe', 'node.exe', 'host/main.mjs', 'data-home.mjs', 'package.json'])
    assert(entries.has(name), 'Missing ' + name)
  for (const [name, read] of entries) {
    const file = join(target, ...name.split('/'))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, read())
  }
}

let supervisor = null
async function startHost(app) {
  const proc = spawn(join(app, 'Madang.exe'), ['--background'], { ...options, stdio: 'ignore' })
  const exit = once(proc, 'exit')
  const control = join(hostHome, 'control.json')
  for (let i = 0; i < 200 && !existsSync(control) && proc.exitCode === null; i++) await delay(100)
  assert(existsSync(control), 'Host did not start from ' + app)
  supervisor = { app, proc, exit }
  return supervisor
}
async function stopHost() {
  if (!supervisor) return
  const { app, proc, exit } = supervisor
  supervisor = null
  if (proc.exitCode === null) {
    assert.equal(JSON.parse(run(join(app, 'Madang.exe'), ['--quit-idle'])).stopped, true)
  }
  assert.equal((await exit)[0], 0)
  assert(!existsSync(join(hostHome, 'control.json')))
}

const registryBefore = registry()
const pathBefore = userPath()
try {
  const first = join(root, 'first', '마당 portable')
  extract(first)
  const version = JSON.parse(readFileSync(join(first, 'package.json'), 'utf8')).version
  // Reading status initializes nothing.
  assert.equal(JSON.parse(run(join(first, 'Madang.exe'), ['--status'], 1)).running, false)
  assert(!existsSync(data), 'status created the data folder')

  await startHost(first)
  const status = JSON.parse(run(join(first, 'Madang.exe'), ['--status']))
  assert.equal(status.running, true)
  assert.equal(run(join(first, 'node.exe'), [join(first, 'madang.mjs'), '--version']), version)
  await stopHost()

  // Move the extracted folder as a user would and start the moved copy with the same data.
  writeFileSync(join(hostHome, 'language.json'), '"en"')
  const moved = join(root, 'second', 'Moved Madang')
  mkdirSync(dirname(moved), { recursive: true })
  renameSync(first, moved)
  await startHost(moved)
  assert.equal(JSON.parse(run(join(moved, 'Madang.exe'), ['--status'])).running, true)
  assert.equal(readFileSync(join(hostHome, 'language.json'), 'utf8'), '"en"')
  // A second extracted copy finds the running Host through the same data folder
  // and hands over instead of starting another one.
  const other = join(root, 'third', 'Madang')
  extract(other)
  run(join(other, 'Madang.exe'), ['--background'])
  assert.equal(JSON.parse(run(join(other, 'Madang.exe'), ['--status'])).running, true)
  assert.equal(supervisor.proc.exitCode, null)
  await stopHost()
  assert.equal(JSON.parse(run(join(other, 'Madang.exe'), ['--status'], 1)).running, false)

  // A copy extracted inside the data folder is refused before anything starts. The launcher would show the reason in a message
  // box and wait for the owner, so the Host is asked without it.
  const inside = join(data, 'Madang')
  renameSync(other, inside)
  const why = spawnSync(join(inside, 'node.exe'), ['host/main.mjs', '--background'],
    { ...options, cwd: inside, timeout: 90000 })
  assert.equal(why.status, 1)
  assert.match(why.stderr, /data folder/i)
  assert(!existsSync(join(hostHome, 'control.json')))
  rmSync(inside, { recursive: true, force: true })

  // No OS integration: no shortcuts, links or skills.
  assert(!tree(appData).some(file => /\.lnk$/i.test(file)), 'a shortcut was created')
  for (const dir of ['.agents', '.claude', '.gemini', join('AppData', 'Local', 'Programs')])
    assert(!existsSync(join(profile, dir)), dir + ' was created')
  assert.deepEqual(registry(), registryBefore, 'the madang: link registration changed')
  console.log('Verified portable launch, move, hand-over to a running Host,')
  console.log('refusal inside the data folder, and no shortcut, link or skill registration.')
} finally {
  try { await stopHost() } catch (error) { console.error(error.message) }
  const pathAfter = userPath()
  if (pathAfter !== pathBefore) {
    const before = new Set(pathBefore.split(';'))
    const added = pathAfter.split(';').filter(p => p && !before.has(p))
    console.error('The Windows user PATH changed during the check. New entries: ' +
      (added.map(p => p.startsWith(root) ? '<check folder>' + p.slice(root.length) : '<outside the check>').join(', ') || 'none'))
    process.exitCode = 1
  }
  if (dirname(root) === temp && root.startsWith(join(temp, 'madang-portable-check-')))
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
