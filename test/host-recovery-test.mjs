import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {lock} from '../device/journal.mjs'
import {ownerKey} from '../host/owner-key.mjs'
import {startHost} from '../host/runtime.mjs'

const repo = new URL('../', import.meta.url)
const moduleURL = name => new URL(name, repo).href
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'madang-recovery-'))
  t.after(() => rmSync(dir, {recursive:true,force:true,maxRetries:5}))
  return dir
}
function child(code, ...args) {
  return spawnSync(process.execPath, ['--input-type=module','-e',code,...args],
    {encoding:'utf8',windowsHide:true,timeout:15000})
}
const script = source => 'data:text/javascript,' + encodeURIComponent(source)

test('a reused PID is not a dispatcher; a real lock lasts only for the process', t => {
  const dir = folder(t)
  writeFileSync(join(dir,'device.lock'), String(process.pid))
  const done = child(`import {lock} from ${JSON.stringify(moduleURL('device/journal.mjs'))};
    lock(process.argv[1]); process.exit(91)`, dir)
  assert.equal(done.status,91,done.stderr)
  const unlock = lock(dir)
  try {
    assert.throws(() => lock(dir), /Another dispatcher/)
    const other = child(`import {lock} from ${JSON.stringify(moduleURL('device/journal.mjs'))};
      try { lock(process.argv[1]); } catch (e) { if (/Another dispatcher/.test(e.message)) process.exit(92); throw e; }`,dir)
    assert.equal(other.status,92,other.stderr)
  } finally { unlock() }
})

test('crashing immediately after publishing the owner key leaves one usable key', t => {
  const dir = folder(t)
  const done = child(`import fs from 'node:fs'; import {dirname} from 'node:path';
    import {syncBuiltinESMExports} from 'node:module';
    for (const op of ['linkSync','renameSync']) {
      const orig = fs[op]; fs[op] = (a,b,...rest) => {
        const value = orig(a,b,...rest); if (dirname(b) === process.argv[1]) process.exit(91);
        return value;
      };
    }
    syncBuiltinESMExports();
    const {ownerKey} = await import(${JSON.stringify(moduleURL('host/owner-key.mjs'))}); ownerKey(process.argv[1]);`, dir)
  assert.equal(done.status,91,done.stderr)
  const key = ownerKey(dir)
  assert.equal(ownerKey(dir),key)
  linkSync(join(dir,'owner.pk8'),join(dir,'extra-link'))
  assert.throws(() => ownerKey(dir),/권한/,'a second link is still rejected')
})

test('a competing first owner key wins intact rather than being replaced', t => {
  const dir = folder(t)
  const done = child(`import fs from 'node:fs'; import {dirname} from 'node:path'; import assert from 'node:assert/strict';
    import {syncBuiltinESMExports} from 'node:module';
    let nested = false, winner;
    for (const op of ['linkSync','renameSync']) {
      const move = fs[op]; fs[op] = (a,b,...args) => {
        if (!nested && dirname(b) === process.argv[1]) {
          nested = true; winner = ownerKey(process.argv[1]);
        }
        return move(a,b,...args);
      };
    }
    syncBuiltinESMExports();
    const {ownerKey} = await import(${JSON.stringify(moduleURL('host/owner-key.mjs'))});
    assert.equal(ownerKey(process.argv[1]),winner); assert.ok(nested);`, dir)
  assert.equal(done.status,0,done.stderr)
})

for (const before of ['settings.json','secrets.json']) test('local init recovers a process exit before '+before,t => {
  const dir = folder(t), home = join(dir,'local')
  const hook = script(`import fs from 'node:fs'; import {basename} from 'node:path'; import {syncBuiltinESMExports} from 'node:module';
    const open = fs.openSync; fs.openSync = (p,...args) => {
      if (args[0] === 'wx' && basename(p) === ${JSON.stringify(before)}) process.exit(91); return open(p,...args);
    }; syncBuiltinESMExports();`)
  const run = injected => spawnSync(process.execPath, [...(injected ? ['--import',hook] : []),
    'server.mjs','init','--home',home], {cwd:repo,encoding:'utf8',windowsHide:true,timeout:10000})
  assert.equal(run(true).status,91)
  const retry = run(false)
  assert.equal(retry.status,0,retry.stderr)
  assert.ok(JSON.parse(readFileSync(join(home,'settings.json'))).port)
  assert.ok(JSON.parse(readFileSync(join(home,'secrets.json'))).PC_KEY)
  assert.ok(existsSync(join(home,'storage')))
  assert.equal(run(false).status,1,'a complete home is not overwritten')
})


// Exercise the host's actual /sync and /file entry points without a provider or a network.
async function attachmentHost(root,state,file,serve) {
  const config = {origin:'https://test.invalid',token:'A'.repeat(43),hostId:'pc',name:'PC',
    roots:[root],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,userProviders:false}
  let projectId
  return startHost(config,state,undefined,{providers:{},fetch:async (url,init) => {
    const body = JSON.parse(init.body)
    if (url.pathname === '/device/v1/file') return serve(body)
    if (url.pathname !== '/device/v1/sync') throw Error('unexpected request')
    if (body.catalog) projectId = body.catalog.projects.find(p => p.name === 'workspace').id
    return Response.json({ok:true,rooms:[],pending:[],cancelled:[],files:file ? [{...file,projectId}] : []})
  }})
}
async function until(fn) {
  for (let i = 0; i < 800; i++) { if (fn()) return; await delay(10) }
  assert.fail('attachment did not finish')
}
function attachment(t) {
  const dir = folder(t), root = join(dir,'workspace'), state = join(dir,'state')
  mkdirSync(root)
  const file = {id:randomUUID(),name:'notes.txt',size:6}
  return {root,state,file}
}
const parts = (...text) => Response.json({parts:text.map(s => Buffer.from(s).toString('base64'))})

for (const failure of ['timeout','503','404 of a proxy']) test('a chunk '+failure+' keeps the same attachment pending',async t => {
  const {root,state,file} = attachment(t), results = []
  let round = 0, interrupted = false
  const h = await attachmentHost(root,state,file,b => {
    if (!('from' in b)) { results.push(b); return Response.json({}) }
    if (b.from === 0) { round++; return parts('abc') }
    if (!interrupted) {
      interrupted = true
      if (failure === 'timeout') throw new DOMException('timeout','TimeoutError')
      return failure === '503' ? new Response(null,{status:503}) : new Response('<html>not found</html>',{status:404})
    }
    return b.from === 1 ? parts('def') : parts()
  })
  try {
    await until(() => interrupted)
    if (failure === 'timeout') await h.refresh() // A 503 tests the host's own retry timer.
    await until(() => results.some(b => b.path || b.error))
    assert.deepEqual(results.map(b => b.error).filter(Boolean),[])
    assert.equal(readFileSync(results[0].path,'utf8'),'abcdef')
    assert.equal(round,2)
  } finally { await h.stop() }
})


test('a Windows path spelling change is still the same project and receipt',{skip:process.platform!=='win32'},async t => {
  const {root,state,file} = attachment(t), results = []
  const spelled = (root[0] === root[0].toUpperCase() ? root[0].toLowerCase() : root[0].toUpperCase()) + root.slice(1)
  let chunks = 0
  const serve = b => {
    if ('from' in b) { chunks++; return b.from ? parts() : parts('abcdef') }
    results.push(b); return new Response(null,{status:503})
  }
  for (const [i,cwd] of [root,spelled].entries()) {
    const h = await attachmentHost(cwd,state,file,serve)
    try { await until(() => results.length > i) } finally { await h.stop() }
  }
  assert.ok(results[0].path)
  assert.equal(results[1].path,results[0].path)
  assert.equal(chunks,2,'no second download')
})

test('after a lost path receipt a restarted host resends only the verified path',async t => {
  const {root,state,file} = attachment(t), reported = []
  let gets = 0
  const serve = b => {
    if ('from' in b) { gets++; return b.from ? parts() : parts('abcdef') }
    reported.push(b)
    return new Response(null,{status:503})
  }
  let h = await attachmentHost(root,state,file,serve)
  try { await until(() => reported.length) } finally { await h.stop() }
  const count = gets
  h = await attachmentHost(root,state,file,serve)
  try { await until(() => reported.length === 2) } finally { await h.stop() }
  assert.equal(reported[1].path,reported[0].path)
  assert.equal(gets,count,'no chunks fetched again')
  assert.equal(readFileSync(reported[1].path,'utf8'),'abcdef')
  assert.equal(readdirSync(join(root,'.madang-files'),{recursive:true}).filter(p => p.endsWith('notes.txt')).length,1)

  // A file that the owner has edited since is still that file.
  writeFileSync(reported[0].path,'edited')
  h = await attachmentHost(root,state,file,serve)
  try { await until(() => reported.length === 3) } finally { await h.stop() }
  assert.equal(reported[2].path,reported[0].path)
  assert.equal(readFileSync(reported[0].path,'utf8'),'edited')
})


for (const phase of ['before','after']) test('restart '+phase+' the attachment rename leaves one whole file',async t => {
  const {root,state,file} = attachment(t)
  const done = child(`import fs from 'node:fs'; import {basename} from 'node:path'; import {syncBuiltinESMExports} from 'node:module';
    const move=fs.renameSync; fs.renameSync=(a,b,...args)=>{
      if (!basename(a).startsWith('.partial-')) return move(a,b,...args);
      if (${JSON.stringify(phase)}==='after') move(a,b,...args); process.exit(91);
    }; syncBuiltinESMExports();
    const {startHost}=await import(${JSON.stringify(moduleURL('host/runtime.mjs'))});
    const boot=${attachmentHost.toString()};
    await boot(process.argv[1],process.argv[2],JSON.parse(process.argv[3]),b=>Response.json({parts:b.from ? [] : ['YWJjZGVm']}));`,
    root,state,JSON.stringify(file))
  assert.equal(done.status,91,done.stderr)
  const idle = await attachmentHost(root,state,null,() => assert.fail('no offer')); await idle.stop()
  let reported, requests = 0
  const h = await attachmentHost(root,state,file,b => {
    if ('from' in b) { requests++; return b.from ? parts() : parts('abcdef') }
    reported = b; return Response.json({})
  })
  try { await until(() => reported) } finally { await h.stop() }
  assert.equal(requests > 0,phase === 'before','only an unfinished file is fetched again'); assert.equal(readFileSync(reported.path,'utf8'),'abcdef')
  assert.equal(readdirSync(join(root,'.madang-files')).length,2)
})

test('a hard stop between chunks leaves no duplicate or partial project file after retry',async t => {
  const {root,state,file} = attachment(t)
  const done = child(`import {startHost} from ${JSON.stringify(moduleURL('host/runtime.mjs'))};
    const boot = ${attachmentHost.toString()};
    await boot(process.argv[1],process.argv[2],JSON.parse(process.argv[3]), b => {
      if (b.from === 0) return Response.json({parts:[Buffer.from('abc').toString('base64')]});
      if (b.from === 1) process.exit(91); throw Error('unexpected');
    });`,root,state,JSON.stringify(file))
  assert.equal(done.status,91,done.stderr)
  const sentinel = join(root,'.madang-files','keep')
  writeFileSync(sentinel,'keep')
  const own = join(root,'.madang-files')
  assert.ok(readdirSync(own).some(n => n.startsWith('.partial-')))
  const idle = await attachmentHost(root,state,null,() => assert.fail('no offer'))
  await idle.stop()
  assert.deepEqual(readdirSync(own).sort(),['.gitignore','keep'],'remove the interrupted staging file, even if the offer expired')
  let receipt
  const h = await attachmentHost(root,state,file,b => {
    if ('from' in b) return b.from ? parts() : parts('abcdef')
    receipt = b; return Response.json({})
  })
  try { await until(() => receipt) } finally { await h.stop() }
  assert.equal(readFileSync(receipt.path,'utf8'),'abcdef')
  const leaves = readdirSync(join(root,'.madang-files'),{recursive:true})
  assert.equal(leaves.filter(p => p.endsWith('notes.txt')).length,1)
  assert.equal(readFileSync(sentinel,'utf8'),'keep')
})
