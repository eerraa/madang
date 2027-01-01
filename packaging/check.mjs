// node packaging/check.mjs <path to Madang-Setup.exe>
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const setup = resolve(process.argv[2])
const temp = resolve(tmpdir())
const home = mkdtempSync(join(temp, 'madang-check-'))
const app = join(home, '마당 test')
const launcher = join(app, 'Madang.exe')
const node = join(app, 'node.exe')
const state = join(home, 'state')
const env = {
  ...process.env, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false', DOTNET_CLI_HOME: home,
  TMP: home, TEMP: home, USERPROFILE: home, HOME: home, APPDATA: join(home, 'Roaming'),
  LOCALAPPDATA: join(home, 'Local'), MADANG_HOST_HOME: state, WRANGLER_SEND_METRICS: 'false',
}
delete env.NODE_PATH
delete env.NODE_OPTIONS
delete env.CODEX_HOME
delete env.CLAUDE_CONFIG_DIR
delete env.MADANG_HOME
const options = { cwd: home, env, windowsHide: true, encoding: 'utf8' }
function run(exe, args, expected = 0) {
  const result = spawnSync(exe, args, { ...options, timeout: 90000 })
  if (result.error) throw result.error
  assert.equal(result.status, expected, result.stderr || 'Unexpected exit for ' + args[0])
  return result.stdout.trim()
}

try {
  run(setup, ['--test-install', app])
  assert(!existsSync(state))
  assert.match(readFileSync(join(app, 'LICENSE'), 'utf8'), /Apache License\s+Version 2\.0/)
  assert.match(readFileSync(join(app, 'licenses', 'node-' + process.version + '.txt'), 'utf8'), /Copyright Node.js contributors/)
  assert(!existsSync(join(app, 'node_modules', 'sharp')))
  assert(!existsSync(join(app, 'node_modules', '@img', 'sharp-win32-x64')))
  assert.deepEqual(readFileSync(join(app, 'host/instructions.json')),
    readFileSync(new URL('../host/instructions.json', import.meta.url)))
  // Prove a running host receives the exact section, and the Start menu entry
  // its open command, even with no node.exe beside the launcher.
  const relayHome = mkdtempSync(join(home, 'relay-'))
  const relayLauncher = join(relayHome, 'Madang.exe')
  copyFileSync(launcher, relayLauncher)
  const control = randomBytes(32).toString('base64url')
  const received = []
  let reply = () => [200, {}]
  const relay = createServer((req, res) => {
    received.push([req.method, req.url, req.headers.authorization === 'Bearer ' + control])
    const [code, body] = reply(req.url)
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  relay.listen(0,'127.0.0.1')
  await once(relay, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + relay.address().port
    writeFileSync(join(relayHome, 'control.json'), JSON.stringify({ origin, control }))
    const relayed = async args => {
      const child = spawn(relayLauncher, args, {
        ...options, cwd:relayHome, env:{...env,MADANG_HOST_HOME:relayHome}, timeout:10000, stdio:'ignore'
      })
      assert.equal((await once(child,'exit'))[0],0)
      return received.splice(0)
    }
    for (const section of ['home','permissions','policy'])
      assert.deepEqual(await relayed(['--settings','madang://settings/'+section]),[['POST','/command/open/'+section,true]])
    for (const [args, path] of [[['--connect'],''], [['--connect','dot2'],'/dot2'], [['--connect','a b'],'']])
      assert.deepEqual(await relayed(args),[['POST','/command/connect'+path,true]])
    for (const args of [[], ['--open']]) assert.deepEqual(await relayed(args),[['POST','/command/open',true]])
    // --quit-idle through the installed node.exe against a host that refuses and one that stops.
    const quitIdle = async expected => {
      // The mock host above must keep servicing HTTP while the launcher waits.
      const child = spawn(launcher, ['--quit-idle'], { ...options, env:{...env,MADANG_HOST_HOME:relayHome}, timeout:30000 })
      let stdout='', stderr=''
      child.stdout.on('data', chunk => { stdout+=chunk })
      child.stderr.on('data', chunk => { stderr+=chunk })
      assert.equal((await once(child,'close'))[0], expected, stderr)
      return { out: JSON.parse(stdout.trim()), calls: received.splice(0).map(([, url]) => url) }
    }
    reply = url => url === '/command/quit-idle' ? [409, { running:true, active:2, refused:'active' }] : [404, {}]
    let { out, calls } = await quitIdle(3)
    assert.equal(out.refused, 'active')
    assert.equal(out.active, 2)
    assert.deepEqual(calls, ['/command/quit-idle'])
    reply = () => [200, { running:true, active:0, stopping:true }]
    ;({ out, calls } = await quitIdle(0))
    assert.equal(out.stopped, true)
    assert.deepEqual(calls, ['/command/quit-idle'])
  } finally { relay.close() }
  assert(!existsSync(env.APPDATA))
  run(setup, ['--test-install', app], 1)
  run(setup, ['--test-install', 'relative'], 2)
  run(setup, ['--test-update', 'relative'], 2)
  run(setup, ['--test-update', join(home, 'absent')], 1)
  run(setup, ['--test-update', relayHome], 1)
  for (const action of ['--test-repair', '--test-remove']) {
    run(setup, [action, 'relative'], 2)
    run(setup, [action, relayHome], 1)
    run(setup, [action, join(home,'absent')], 1)
  }
  const linked=join(home,'linked')
  symlinkSync(app,linked,'junction')
  run(setup,['--test-remove',linked],1)
  rmSync(linked)
  assert.deepEqual(readFileSync(relayLauncher), readFileSync(launcher))
  const manifest = join(app, 'package.json')
  const original = readFileSync(manifest)
  const newer = JSON.stringify({ name: 'madang', version: '9999.0.0' })
  writeFileSync(manifest, newer)
  run(setup, ['--test-update', app], 1)
  run(setup, ['--test-repair', app], 1)
  assert.equal(readFileSync(manifest, 'utf8'), newer)
  writeFileSync(manifest, JSON.stringify({other:{name:'madang',version:'0.0.1'}, name:'unrelated'}))
  run(setup,['--test-remove',app],1)
  writeFileSync(manifest, JSON.stringify({name:'madang',version:'0.0.1'}))
  run(setup,['--test-repair',app],1)
  writeFileSync(manifest, original)
  env.MADANG_HOST_HOME=join(app,'settings')
  try {
    for(const action of ['--test-repair','--test-remove','--test-update']) run(setup,[action,app],1)
  } finally {env.MADANG_HOST_HOME=state}
  options.cwd = app
  const version = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version
  assert.equal(run(node, ['madang.mjs', '--version']), version)
  // An unknown command stops locally with exit 2, before any network call.
  run(node, ['madang.mjs','unknown'], 2)
  for (const file of ['cli/dot-intents.mjs','cli/dot-worker.mjs','cli/lead-auto.mjs'])
    run(node, ['--check',file])
  for (const path of ['host/claude-turn.mjs','host/codex-turn.mjs','host/pi-approval.mjs','host/ilson.mjs',
    'console-admin.mjs','console-review.mjs','src/console-api/agent.ts','src/console/navigation.js.txt',
    'src/console/navigation.css.txt','src/console/sessions.css.txt']) assert(existsSync(join(app,path)), path)
  assert(!existsSync(join(app,'prompts')))
  for (const file of ['START-HERE.ko.md','INSTALL-AGENT.md','docs/lead-cli.md'])
    assert(existsSync(join(app,file)),file)
  const target = join(home,'skill test')
  const skill = ['install-skill.mjs','--client',app,'--target',target]
  run(node,[...skill,'--dry-run'])
  assert(!existsSync(target))
  run(node,skill)
  assert(existsSync(join(target,'madang','SKILL.md')))
  assert(readFileSync(join(target,'madang','references','lead.md'),'utf8').includes(app))
  assert(!existsSync(join(home,'.agents','skills','madang')))
  assert(!existsSync(join(home,'.claude','skills','madang')))
  // Madang.exe rejects unknown links before it reads state or starts a host.
  for (const args of [['--settings'], ['--settings', 'madang://settings/invalid'], ['--settings', 'madang://settings/Home'],
    ['--settings', 'madang://settings/%68ome'], ['--settings', 'madang://settings/home/'],
    ['--settings', 'madang://settings/permissions?project=other'],
    ['--settings', 'madang://settings/home', '--quit'], ['--open', 'madang://settings/home'], ['--quit-idle', '--quit'],
    ['--restart'], ['--connect', 'dot', '--quit']]) run(launcher, args, 2)
  assert(!existsSync(state))
  for (const path of readdirSync(app, { recursive: true })) {
    assert(!/(^|[\\/])(?:\.[^\\/]+|pc-harness|test|packaging|manager|typescript|package-lock\.json|[^\\/]*\.local\.json)([\\/]|$)/i.test(path), path)
  }
  // Run the packaged server's own esbuild and Miniflare paths, including the text asset imports.
  run(node, ['--input-type=module', '-e', `
    import { localServer } from './host/platform.mjs'
    const worker = localServer(process.env.MADANG_HOST_HOME)
    try {
      const { origin } = await worker.start()
      const response = await fetch(origin + '/console', { redirect: 'error', signal: AbortSignal.timeout(10000) })
      if (!response.ok) throw new Error('Worker console returned ' + response.status)
      await response.text()
    } finally { await worker.stop() }
  `])
  run(node, ['node_modules/wrangler/wrangler-dist/cli.js', '--version'])
  assert.equal(JSON.parse(run(launcher, ['--status'], 1)).running, false)
  // The Madang.exe that starts the host stays as its invisible supervisor until the host stops.
  const startHost = () => {
    const proc = spawn(launcher, ['--background'], { ...options, stdio: 'ignore' })
    return { proc, exit: once(proc, 'exit') }
  }
  const awaitControl = async proc => {
    const control = join(state, 'control.json')
    for (let i = 0; i < 150 && !existsSync(control) && proc.exitCode === null; i++) await delay(100)
    assert(existsSync(control), 'Host did not start')
  }
  let { proc, exit } = startHost()
  try {
    await awaitControl(proc)
    const { origin } = JSON.parse(readFileSync(join(state, 'control.json'), 'utf8'))
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    run(launcher, ['--background'])
    const status = JSON.parse(run(launcher, ['--status']))
    assert.equal(status.running, true)
    assert.equal(status.active, 0)
    run(setup, ['--test-update', app], 1)
    run(setup, ['--test-repair', app], 1)
    run(setup, ['--test-remove', app], 1)
    assert.equal(JSON.parse(run(launcher, ['--status'])).running, true)
    for (const path of ['/', '/setup.css', '/start.js', '/language.js', '/errors.js', '/local.js', '/shell.js', '/wizard.js', '/core/dom.js', '/tabs/dots.js']) {
      const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(5000) })
      assert.equal(response.status, 200, path)
      assert((await response.text()).length > 0, path)
    }
    // An idle host stops at once, and its supervisor exits with it.
    assert.equal(JSON.parse(run(launcher, ['--quit-idle'])).stopped, true)
    assert.equal((await exit)[0], 0)
    assert.equal(JSON.parse(run(launcher, ['--status'], 1)).running, false)
    assert.deepEqual(JSON.parse(run(launcher, ['--quit-idle'])), { running:false })
    ;({ proc, exit } = startHost())
    await awaitControl(proc)
  } finally {
    if (proc.exitCode === null) run(launcher, ['--quit'])
    assert.equal((await exit)[0], 0)
  }
  assert.equal(JSON.parse(run(launcher, ['--status'], 1)).running, false)
  // Exercise the real launcher, loopback session and restart code. Replace only
  // the OS browser call in this disposable copy so no user browser is opened.
  const platform = join(app, 'host/platform.mjs')
  const originalPlatform = readFileSync(platform, 'utf8')
  const start = originalPlatform.indexOf('export function openBrowser(url) {')
  const end = originalPlatform.indexOf('\n}', start)
  assert(start >= 0 && end > start)
  const opened = join(state, 'opened.json')
  const nextTab = async () => {
    for (let i=0; i<200 && !existsSync(opened) && proc.exitCode===null; i++) await delay(100)
    assert(existsSync(opened), 'Expected the launcher to open local settings')
    const link = new URL(JSON.parse(readFileSync(opened,'utf8')))
    rmSync(opened)
    assert.equal(link.origin, JSON.parse(readFileSync(join(state,'control.json'),'utf8')).origin)
    const params = new URLSearchParams(link.hash.slice(1))
    const post = async (op, token, body) => {
      const response = await fetch(link.origin+'/local/'+op, {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
        headers:{ Origin:link.origin, Authorization:'Bearer '+token, 'Content-Type':'application/json' },
        body:JSON.stringify(body)
      })
      assert.equal(response.status,200,op)
      return response.json()
    }
    const { session } = await post('exchange',params.get('local'),{})
    const status=await fetch(link.origin+'/local/status',{headers:{Authorization:'Bearer '+session},
      redirect:'error',signal:AbortSignal.timeout(10000)})
    assert.equal(status.status,200)
    assert.equal((await status.json()).autoStart,false,'No sign-in shortcut in this installation')
    return { section:params.get('section'), action:action=>post('host',session,{action}) }
  }
  try {
    writeFileSync(platform, originalPlatform.slice(0,start) +
      'export function openBrowser(url) { saveJSON(join(process.env.MADANG_HOST_HOME,"opened.json"),url); }' +
      originalPlatform.slice(end+2))
    ;({proc,exit}=startHost())
    await awaitControl(proc)
    run(launcher,['--settings','madang://settings/home'])
    const first=await nextTab()
    assert.equal(first.section,'home')
    assert.equal((await first.action('restart')).restarting,true)
    const second=await nextTab()
    assert.equal(second.section,'server')
    assert.equal(proc.exitCode,null)
    assert.equal((await second.action('stop')).stopping,true)
    assert.equal((await exit)[0],0)
    assert(!existsSync(join(state,'control.json')))
  } finally {
    if (proc.exitCode===null) run(launcher,['--quit'])
    writeFileSync(platform,originalPlatform)
  }
  console.log('Verified a supervised restart and shutdown through authenticated local settings.')
  // Run from outside the installation so the working directory doesn't lock it.
  options.cwd = home
  // Wrangler and the bundled runtime can create an application-data tree.
  // None of the isolated maintenance commands may change it.
  const roamingFiles = () => existsSync(env.APPDATA) ? readdirSync(env.APPDATA,{recursive:true}).sort() : []
  const roamingBefore = roamingFiles()
  assert(!roamingBefore.some(file=>file.endsWith('.lnk')))
  const userFile = join(state, 'saved-settings.txt')
  writeFileSync(userFile, 'preserve settings')
  writeFileSync(join(app, 'prior-version.txt'), 'recoverable old copy')
  const before = new Set(readdirSync(home))
  const backup = run(setup, ['--test-update', app])
  assert.equal(readFileSync(userFile, 'utf8'), 'preserve settings')
  assert(!existsSync(join(app, 'prior-version.txt')))
  const extras = readdirSync(home).filter(name => !before.has(name))
  assert.equal(extras.length, 1, 'keep the recovery copy only')
  assert.equal(backup, join(home, extras[0]))
  assert.equal(readFileSync(join(home, extras[0], 'prior-version.txt'), 'utf8'), 'recoverable old copy')
  assert.deepEqual(readFileSync(join(home, extras[0], 'Madang.exe')), readFileSync(launcher))
  assert.equal(run(node, [join(app, 'madang.mjs'), '--version']), version)
  assert(!existsSync(join(state, 'control.json')))
  // A missing launcher can be repaired without running the old program.
  // Preserve unexpected files from both repair and removal in their own backups.
  const originalLauncher = readFileSync(launcher)
  rmSync(launcher)
  writeFileSync(join(app,'local-only.txt'),'before repair')
  const repaired = run(setup,['--test-repair',app])
  assert.equal(dirname(repaired),home)
  assert.equal(readFileSync(join(repaired,'local-only.txt'),'utf8'),'before repair')
  assert(!existsSync(join(repaired,'Madang.exe')))
  assert.deepEqual(readFileSync(launcher),originalLauncher)
  assert.equal(readFileSync(userFile,'utf8'),'preserve settings')
  for (const component of ['package.json','host/main.mjs','node.exe']) {
    const file=join(app,component)
    const bytes=readFileSync(file)
    rmSync(file)
    const previous=run(setup,['--test-repair',app])
    assert.equal(dirname(previous),home)
    assert(!existsSync(join(previous,component)))
    assert.deepEqual(readFileSync(file),bytes)
  }
  writeFileSync(join(app,'local-only.txt'),'before removal')
  const removed = run(setup,['--test-remove',app])
  assert(!existsSync(app))
  assert.equal(dirname(removed),home)
  assert.notEqual(repaired,removed)
  assert.equal(readFileSync(join(removed,'local-only.txt'),'utf8'),'before removal')
  assert.equal(readFileSync(userFile,'utf8'),'preserve settings')
  assert.deepEqual(roamingFiles(),roamingBefore)
  run(setup,['--test-remove',app],1)
  run(setup,['--test-install',app])
  assert.deepEqual(readFileSync(launcher),originalLauncher)
  assert.equal(readFileSync(userFile,'utf8'),'preserve settings')
  console.log('Verified repair, removal, separate backups, settings retention and reinstall.')
  console.log('Verified update, backup, user data, running-host refusal and unrelated-folder refusal.')
  console.log('Verified extraction, Worker bundle, Wrangler, host UI, background launcher startup, status, idle stop and shutdown.')
} finally {
  if (dirname(home) === temp && home.startsWith(join(temp, 'madang-check-')))
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
}
