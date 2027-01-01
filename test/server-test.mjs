// Only disposable homes, simulated proxy headers and loopback receivers.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { plain } from '../jsonc.mjs';
import { fixture, env } from './server-fixture.mjs';

const read = path => readFileSync(path, 'utf8').trim();
const origin = 'https://mail.example.invalid';
const proxy = { Host: new URL(origin).host, 'X-Forwarded-Proto': 'https',
  'X-Forwarded-For': '192.0.2.34', 'CF-Connecting-IP': '192.0.2.34', 'CF-Visitor': '{"scheme":"https"}' };
const metadata = '/.well-known/oauth-authorization-server';
const job = 'local/check';
const preload = source => 'data:text/javascript,' + encodeURIComponent(source);
const signalLabel = signal => process.platform === 'win32' ? 'Windows IPC simulation of ' + signal : signal;
let count = 0;
const pass = label => console.log('PASS', ++count, label);

async function until(predicate, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!await predicate()) {
    assert(Date.now() < end, 'Timed out waiting for ' + predicate);
    await sleep(100);
  }
}

// Compare every file without printing any contents on a mismatch.
function snapshot(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map(entry => {
    const path = join(dir, entry.name);
    return [entry.name, entry.isDirectory() ? snapshot(path) : createHash('sha256').update(readFileSync(path)).digest('hex')];
  });
}

import {api, authorizeAt, dotWorkers} from './server-client.mjs';
import {scoped} from './dot-call-fixture.mjs';

// The start of a worker rings its Dot. Each start gets a room of its own.
let starts = 0;
async function ring(f, root, dot) {
  const room = 'ring/' + ++starts, keyId = randomBytes(12).toString('hex'), token = 'mdg_' + keyId + '_' + randomBytes(32).toString('base64url');
  const sha = s => createHash('sha256').update(s).digest('hex'), subject = sha('ring');
  const lead = api(f, { ...proxy, 'Madang-Session': subject });
  await lead.tool(root, 'mail_admin', { action: 'room-register', job: room });
  await lead.tool(root, 'mail_admin', { action: 'lead-lease', job: room, subject, keyId, tokenHash: sha(token) });
  const { result } = (await lead.requestRpc(token, 'tools/call', { name: 'mail_admin', arguments: { action: 'dot-worker-spawn', job: room, dot,
    workers: [{ effort: 'low', count: 1 }], brief: scoped('Ring.'), apply: true, request: randomUUID() } })).json();
  return result.isError ? JSON.parse(result.content[0].text) : result.structuredContent;
}
const authorize = authorizeAt(origin);

function signed(headers, body, key) {
  const id = headers['webhook-id'];
  const ts = headers['webhook-timestamp'];
  const signature = createHmac('sha256', key).update(id + '.' + ts + '.' + body).digest('base64');
  return id && /^\d+$/.test(ts) && headers['webhook-signature'] === 'v1,' + signature && headers.origin === origin;
}

async function checkInit(f) {
  const { home, client, command, root } = f;
  const help = command('--help');
  assert.equal(help.status, 0);
  assert.equal(help.stderr, '');
  assert.match(help.stdout, /^Usage:/);
  assert.match(help.stdout, /server\.mjs init .*--home .*--port .*--public-origin .*--client-home /);
  for (const verb of ['start', 'status']) assert(help.stdout.includes(`server.mjs ${verb} [--home dir]`));
  const bare = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'server.mjs')], {
    env: { ...env, MADANG_SERVER_HOME: home }, encoding: 'utf8', timeout: 5000, windowsHide: true,
  });
  for (const result of [bare, command('-h')]) {
    assert.equal(result.status, 0);
    assert.equal(result.stdout, help.stdout);
    assert.equal(result.stderr, '');
  }
  pass('no arguments, --help and -h list all server commands and options');
  for (const args of [['unknown'], ['--unknown'], ['init', '--unknown=private'], ['init', '--home'],
    ['start', '--port', '8787'], ['status', 'extra']]) {
    const result = command(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, help.stdout);
  }
  assert(!existsSync(home));
  pass('invalid server arguments print only usage and leave the home untouched');

  assert.deepEqual(JSON.parse(plain('{"url":"https://a//b", /* block */ "flags":[1,], // inline\n}')),
    { url: 'https://a//b', flags: [1] });
  pass('shared JSONC parser handles inline comments, URLs and trailing commas');
  for (const step of ['settings.json', 'secrets.json', 'storage', 'url', 'pc-key', 'foreign']) {
    // Simulate a short write followed by disk failure, or failure creating storage.
    const fail = preload(`
      import fs from 'node:fs';
      import { basename, dirname, join } from 'node:path';
      import { syncBuiltinESMExports } from 'node:module';
      const { mkdirSync, openSync, writeFileSync } = fs;
      const step = ${JSON.stringify(step)};
      let partial;
      fs.openSync = (path, ...args) => {
        const fd = openSync(path, ...args);
        if (args[0] !== 'wx') return fd;
        if (basename(path) === step || (step === 'foreign' && basename(path) === 'settings.json')) {
          partial = fd;
          if (step === 'foreign') writeFileSync(join(dirname(path), 'keep'), 'sentinel');
        }
        return fd;
      };
      fs.writeFileSync = (fd, ...args) => {
        if (fd !== partial) return writeFileSync(fd, ...args);
        writeFileSync(fd, 'partial');
        throw Error('write failed');
      };
      fs.mkdirSync = (path, ...args) => {
        if (step === 'storage' && basename(path) === step) throw Error('mkdir failed');
        return mkdirSync(path, ...args);
      };
      syncBuiltinESMExports();
    `);
    const folder = join(root, 'fail-' + step);
    const result = spawnSync(process.execPath, ['--import', fail, join(import.meta.dirname, '..', 'server.mjs'),
      'init', '--home', join(folder, 'server'), '--client-home', join(folder, 'client')], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    if (step === 'foreign') {
      const [staged] = readdirSync(folder);
      assert.match(staged, /^server\.init-[a-f0-9]+$/);
      assert(result.stderr.includes(join(folder, staged)) && result.stderr.includes('inspect'));
      assert.deepEqual(readdirSync(join(folder, staged)), ['keep']);
      assert.equal(read(join(folder, staged, 'keep')), 'sentinel');
      assert(!existsSync(join(folder, 'client')));
    } else {
      assert.match(result.stderr, /then retry/);
      assert(!existsSync(folder));
    }
  }
  pass('init rolls back all four partial writes and storage failure, retaining and reporting unrelated files');

  assert.equal(command('init', '--public-origin', 'http://example.invalid').status, 1);
  assert.equal(command('init', '--public-origin', origin + '/path').status, 1);
  assert.match(command('init', '--port', '6000').stderr, /blocked by Fetch/);
  assert.match(command('init', '--port', String(f.port), '--public-origin', origin + ':6000').stderr,
    /PUBLIC_ORIGIN port blocked by Fetch/);
  const existing = client + '-existing';
  mkdirSync(existing);
  writeFileSync(join(existing, 'pc-key'), 'sentinel');
  writeFileSync(join(existing, 'url'), 'preserve');
  const before = snapshot(existing);
  assert.equal(command('init', '--client-home', existing).status, 1);
  assert.deepEqual(snapshot(existing), before);
  assert(!existsSync(home));
  pass('invalid origins and an existing client folder refused without changing files');

  const invalidLabels = preload(`
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = (path, ...args) => String(path).endsWith('wrangler.jsonc')
      ? JSON.stringify({vars:{ALLOWED_CLIENT_DOMAINS:'', CALLBACK_HOSTS:'', DCR_ENABLED:'0', DOT_LABELS:'a,a'}})
      : read(path, ...args);
    syncBuiltinESMExports();
  `);
  const invalid = spawnSync(process.execPath, ['--import', invalidLabels, join(import.meta.dirname, '..', 'server.mjs'),
    'init', '--home', home], { env, encoding: 'utf8', timeout: 5000 });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /DOT_LABELS/);
  assert(!existsSync(home));
  pass('init refuses invalid DOT_LABELS before creating server files');

  // SQLite and Windows open nothing at a path of more than 259 characters. The deepest file of a server is that of its sign-ins.
  if (process.platform === 'win32') {
    const long = n => join(root, 'x'.repeat(n - root.length - 1));
    const refused = command('init', '--home', long(141), '--client-home', join(root, 'other'));
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^The path of the server folder is too long.*141.*140.*\n.*shorter/);
    assert(!existsSync(long(141)) && !existsSync(join(root, 'other')));
    assert.equal(command('init', '--home', long(140)).status, 0);
    renameSync(long(140), long(141));
    for (const verb of ['start', 'status']) assert.equal(command(verb, '--home', long(141)).stderr, refused.stderr);
    renameSync(long(141), long(140));
    // A program folder too deep for its runtime. Only what is read before the runtime is copied there.
    const app = join(root, 'a'.repeat(200 - root.length - 1));
    for (const file of ['server.mjs', 'data-home.mjs', 'jsonc.mjs', 'network.mjs', 'wrangler.jsonc', 'src/dot/labels.mts'])
      cpSync(join(import.meta.dirname, '..', file), join(app, file));
    const deep = verb => spawnSync(process.execPath, [join(app, 'server.mjs'), verb, '--home', long(140)], { env, encoding: 'utf8', timeout: 5000 });
    assert.match(deep('status').stdout, /^stopped /);
    assert.match(deep('start').stderr, /^The path of the Madang folder is too long.*200.*199.*\n.*shorter/);
    pass('a server folder or a program folder at too long a path is refused with the reason, the first already at init');
  }

  const first = command('init', '--port', String(f.port), '--client-home', client);
  assert.equal(first.status, 0, first.stderr);
  const settings = join(home, 'settings.json');
  const { PC_KEY, OWNER_PASSPHRASE } = JSON.parse(read(join(home, 'secrets.json')));
  assert(PC_KEY.length >= 32 && OWNER_PASSPHRASE.length >= 32 && PC_KEY !== OWNER_PASSPHRASE);
  assert(read(join(client, 'pc-key')) === PC_KEY && read(join(client, 'url')) === f.base + '/mcp');
  assert(first.stdout.trim().split(/\r?\n/).every(path => existsSync(path)));
  assert(!first.stderr && !read(settings).includes(PC_KEY) && !read(settings).includes(OWNER_PASSPHRASE));
  const original = snapshot(home);
  assert.equal(command('init').status, 1);
  assert.deepEqual(snapshot(home), original);
  assert.equal(command('status').status, 1);
  pass('init prints paths only, writes separate client and server files and refuses overwrite');
  const saved = readFileSync(settings);
  assert.equal(JSON.parse(saved).DOT_LABELS, '');
  for (const DOT_LABELS of [null, 1, [], ' ', 'a,', ',a', 'a,,b', 'a, a', 'a/b', 'x'.repeat(65),
    'pc', 'all', 'cloud', 'local', 'room', Array.from({length: 101}, (_, i) => 'd' + i).join(',')]) {
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(saved), DOT_LABELS }));
    const refused = command('start');
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /DOT_LABELS/);
  }
  pass('start refuses invalid types, syntax, duplicates, reserved names and excess Dot labels');
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(saved), port: 6000 }));
  assert.match(command('status').stderr, /blocked by Fetch/);
  pass('Fetch-blocked port refused both at init and on settings load');
  for (const CONSOLE_ENABLED of [1, true, '', 'on', null]) {
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(saved), CONSOLE_ENABLED }));
    const refused = command('start');
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /CONSOLE_ENABLED .*"1".*"0"/);
  }
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(saved), CONSOLE_ENABELD: '1' }));
  const misspelt = command('status');
  assert.match(misspelt.stdout, /^stopped /);
  assert.match(misspelt.stderr, /CONSOLE_ENABELD/);
  pass('a console setting that would do nothing is told: a wrong value refuses the start, an unknown name is named');
  for (const file of ['settings.json', 'secrets.json']) {
    const path = join(home, file);
    writeFileSync(path, '\uFEFF' + (file === 'settings.json' ? saved : read(path)));
  }
  assert.match(command('status').stdout, /^stopped /);

  const shim = preload(`
    import fs from 'node:fs';
    import { registerHooks, syncBuiltinESMExports } from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = (path, ...args) => String(path).endsWith('wrangler.jsonc')
      ? '{"url":"https://a//b", /* block */ "flags":[1,], // inline\\n}' : read(path, ...args);
    syncBuiltinESMExports();
    registerHooks({ load(url, context, next) {
      const mod = next(url, context);
      if (!url.endsWith('/jsonc.mjs')) return mod;
      return { ...mod, source: mod.source + \`
        const parse = plain;
        plain = text => {
          const result = parse(text);
          if (JSON.parse(result).url === 'https://a//b') console.log('shared parser called');
          return result;
        };
      \` };
    } });
  `);
  const wired = spawnSync(process.execPath, ['--import', shim, join(import.meta.dirname, '..', 'server.mjs'),
    'status', '--home', home], { env, encoding: 'utf8', timeout: 5000 });
  assert.equal(wired.status, 1);
  assert.match(wired.stdout, /shared parser called[\r\n]+stopped /);
  pass('status parses the base config through the shared JSONC parser');
}

async function checkOrdinary(f) {
  const { home, client, command, start, stop } = f;
  const { PC_KEY } = JSON.parse(read(join(home, 'secrets.json')));
  // Reasons that the runtime does not give by itself.
  const barred = (more, ...node) => spawnSync(process.execPath, [...node, join(import.meta.dirname, '..', 'server.mjs'), 'start', '--home', home], {
    env: { ...env, ...more }, encoding: 'utf8', timeout: 15000 });
  const file = join(home, 'settings.json');
  assert.ok(barred({ TEMP: file, TMP: file, TMPDIR: file }).stderr.startsWith('Cannot write to the temporary folder: ' + file));
  const kept = barred({}, '--import', preload(`import { Server } from 'node:net';
    Server.prototype.listen = function () { process.nextTick(() => this.emit('error', Object.assign(Error(), { code: 'EACCES' }))); return this; };`));
  assert.match(kept.stderr, /^Windows does not let programs use this port: http:\/\/127\.0\.0\.1:\d+\. .*settings\.json/);
  pass('a temporary folder that cannot be written and a port that Windows keeps are named');
  const occupied = createServer().listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  try {
    const settings = join(home, 'settings.json');
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(read(settings)), port: occupied.address().port }));
    const busy=command('start');
    assert.equal(busy.status,1);
    assert.ok(busy.stderr.includes('Port already in use: http://127.0.0.1:'+occupied.address().port+'.'));
    assert.match(busy.stderr,/same server home.*--port/i);
    await start();
    assert.notEqual(f.port, occupied.address().port);
    assert.equal(read(join(client, 'url')), f.base + '/mcp');
  } finally { occupied.close(); }
  pass('busy port refused and fixture retries on another free port');
  assert.match(command('status').stdout, /running/);
  assert.match(command('start').stderr, /already running/i);
  const root = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'madang.mjs'), 'status', '--root'], {
    env: { ...env, MADANG_HOME: client, MADANG_URL: f.base + '/mcp' }, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(root.status, 0, root.stderr);
  assert.equal(JSON.parse(root.stdout).principal, 'pc');
  assert.equal((await fetch(f.base + '/oauth/register', { method: 'POST' })).status, 404);
  pass('normal start, status, duplicate start refusal, root client and DCR off');

  const { tool } = api(f);
  const keyId = 'localtest1234';
  const agent = 'mdg_' + keyId + '_' + randomBytes(32).toString('base64url');
  await tool(PC_KEY, 'mail_admin', { action: 'room-register', job, note: 'persisted' });
  const issueUnused = () => api(f).requestRpc(PC_KEY, 'tools/call', { name: 'mail_admin',
    arguments: { action: 'key-issue-unused', label: 'claimonce', rooms: [job],
      keyId: randomBytes(8).toString('hex'), tokenHash: randomBytes(32).toString('hex') } });
  const raced = (await Promise.all([issueUnused(), issueUnused()])).map(r => r.json().result);
  const winner = raced.find(r => !r.isError)?.structuredContent;
  assert.equal(winner?.replaced, 0);
  assert.equal(raced.filter(r => r.isError).length, 1);
  const listed = await tool(PC_KEY, 'mail_admin', { action: 'key-list', label: 'claimonce' });
  assert.deepEqual(listed.keys.map(k => [k.id, k.state]), [[winner.keyId, 'active']]);
  await tool(PC_KEY, 'mail_admin', { action: 'key-revoke', keyId: winner.keyId });
  assert.equal((await issueUnused()).json().result.isError, true);
  pass('atomic worker label claim refuses concurrent and retired labels without replacement');
  await tool(PC_KEY, 'mail_admin', { action: 'key-issue', keyId, label: 'reader', rooms: [job],
    tokenHash: createHash('sha256').update(agent).digest('hex') });
  await tool(PC_KEY, 'mail_send', { job, to: 'reader', kind: 'INSTRUCTION', body: 'sentinel mail', clientRequestId: 'persist' });
  // SQLite's exclusive lock on a file that may only be read keeps nobody out, and nobody could see it either.
  const lock = join(home, 'server.lock');
  chmodSync(lock, 0o444);
  try {
    assert.match(command('status').stdout, /^running /);
    await stop('SIGINT');
    assert.ok(barred({}).stderr.startsWith('Cannot write to ' + lock));
  } finally { chmodSync(lock, 0o644); }
  pass('a server whose lock file cannot be written is seen while it runs, and does not start');
  // As a crash can leave it.
  writeFileSync(lock, Buffer.alloc(8192));
  for (const verb of ['status', 'start']) assert.match(command(verb).stderr, /damaged.*server\.lock\r?\n.*[Dd]elete/);
  rmSync(lock);
  pass('a damaged lock file is named with what to do, and is made anew once it is gone');
  assert.match(command('status').stdout, /stopped/);
  const before = snapshot(home);
  const refused = command('start', '--test');
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stderr, /disposable fixture/);
  await assert.rejects(start({ test: true }), /live disposable fixture/);
  assert.deepEqual(snapshot(home), before);
  await start();
  pass(signalLabel('SIGINT') + ' exits zero, releases port and permits same-home restart');
  assert.equal((await tool(agent, 'mail_status', { job })).room.note, 'persisted');
  assert.equal((await tool(agent, 'mail_read', { job, for: 'reader' })).messages[0].body, 'sentinel mail');
  pass('test mode refuses an ordinary home byte-for-byte unchanged, with room, key and sentinel mail intact');
  const notice = await tool(PC_KEY, 'mail_send', { job, to:'reader', kind:'NOTICE', body:'GO worker m1', clientRequestId:'test-go' });
  const ack = { job, fromLabel:'reader', to:'pc', kind:'ACK', body:'GO received', replyTo:notice.id, clientRequestId:'duet-go-'+notice.id };
  const claims = await Promise.all([tool(agent,'mail_send',ack), tool(agent,'mail_send',ack)]);
  assert.equal(claims[0].id,claims[1].id);
  assert.deepEqual(claims.map(x=>x.duplicate).sort(),[false,true]);
  pass('only the first receiver acknowledgement of a Duet GO yields a new receipt');
}

async function checkIsolation(f) {
  f.initDisposable();
  const { start, stop, home } = f;
  const settings = join(home, 'settings.json');
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(read(settings)), DCR_ENABLED: '1' }));
  await start({ test: true });
  await stop();
  const copy = join(f.root, 'copy');
  cpSync(home, copy, { recursive: true });
  const before = snapshot(home);
  assert.deepEqual(snapshot(copy), before);
  // Redirect the fixture child to the entire copy while the parent is still live.
  await assert.rejects(start({ test: true, preload: preload(`process.argv[2] = ${JSON.stringify(copy)}`) }),
    /live disposable fixture/);
  assert.deepEqual(snapshot(copy), before);
  const orphan = spawnSync(process.execPath, [join(import.meta.dirname, 'server-fixture.mjs'), home],
    { env, encoding: 'utf8', timeout: 5000 });
  assert.equal(orphan.status, 1);
  assert.match(orphan.stderr, /live disposable fixture/);
  pass('whole-tree copy and launcher without a live fixture are refused');
  // Bypass the fixture's own retirement logic. A separate ordinary server
  // must also prevent the still-live fixture from reusing its grant.
  const stopOnReady = preload(`
    const log = console.log;
    console.log = line => {
      log(line);
      if (line.startsWith('Listening on ')) process.emit('SIGINT');
    };
  `);
  const ordinary = spawnSync(process.execPath, ['--import', stopOnReady, join(import.meta.dirname, '..', 'server.mjs'),
    'start', '--home', home], { env, encoding: 'utf8', timeout: 15000 });
  assert.equal(ordinary.status, 0);
  assert.match(ordinary.stdout, /Listening on /);
  await assert.rejects(start({ test: true }), /live disposable fixture/);
  pass('independent ordinary start prevents test reentry under the still-live fixture');
  await start();
  const { PC_KEY } = JSON.parse(read(join(home, 'secrets.json')));
  const { send, rpc } = api(f);
  assert.equal((await send(metadata)).json().registration_endpoint, f.base + '/oauth/register');
  const admin = (await rpc(PC_KEY, 'tools/list')).tools.find(t => t.name === 'mail_admin');
  assert(!admin.inputSchema.properties.action.enum.includes('dev-carry'));
  await stop();
  await assert.rejects(start({ test: true }), /live disposable fixture/);
  pass('ordinary start honors DCR opt-in, disables dev actions and retires test authorization');
}

async function checkPreflight(f) {
  // Exercise the suite's common preflight with --local. Substitute only its
  // fixture, so it can never read .dev.vars or use the Wrangler listener.
  f.initDisposable();
  let mode, calls;
  const fake = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { method, params, id } = JSON.parse(body);
    const action = params.arguments?.action ?? params.name ?? method;
    calls.push(action);
    const data = {
      mail_status: { principal: 'pc', cloudRevoked: false, subscriptions: [], lastDelivery: null, pendingDeliveries: 0,
        dots: mode === 'grant' ? [{ connections: 1, pending: 0, subscriptions: 0 }] : [] },
      'archive-status': { totalBytes: mode === 'mail' ? 12 : 0, archivedUpTo: 0, prunedUnarchivedUpTo: 0 },
      'key-list': { keys: [], reservations: [] },
      'room-list': { rooms: mode === 'room' ? [{ job }] : [] },
      audit: { audit: mode === 'audit' ? [{}] : [] },
    };
    const actions = mode === 'ordinary' ? [] : ['dev-carry'];
    const result = method === 'tools/list'
      ? { tools: [{ name: 'mail_admin', inputSchema: { properties: { action: { enum: actions } } } }] }
      : { structuredContent: data[action] };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }).listen(0, '127.0.0.1');
  await once(fake, 'listening');
  try {
    const substitute = preload(`
      export const env = {};
      export const fixture = () => ({
        home: ${JSON.stringify(f.home)}, base: 'http://127.0.0.1:${fake.address().port}',
        initDisposable() {}, start() {}, cleanup() {}
      });
    `);
    const hook = preload(`
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, next) {
        return specifier === './server-fixture.mjs' ? { shortCircuit: true, url: ${JSON.stringify(substitute)} } : next(specifier, context);
      } });
    `);
    for (mode of ['ordinary', 'mail', 'grant', 'room', 'audit']) {
      calls = [];
      const child = spawn(process.execPath, ['--import', hook, join(import.meta.dirname, 'local-e2e.mjs'), '--local'],
        { env, windowsHide: true, timeout: 10000 });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.resume();
      assert.deepEqual(await once(child, 'close'), [1, null]);
      assert.match(output, mode === 'ordinary' ? /Refusing target without the DEV_MODE/ : /Refusing target without a fresh store/);
      const allowed = ['tools/list', 'mail_status', 'archive-status', 'key-list', 'room-list', 'audit'];
      assert.deepEqual(calls, allowed.slice(0, mode === 'ordinary' ? 1 : mode === 'room' ? 5 : mode === 'audit' ? 6 : 4));
    }
    pass('suite refuses ordinary and previously used loopback targets before any mutating call');
  } finally { fake.close(); }
}

async function checkMetadataClient(f) {
  const { home, start, stop } = f;
  const settings = join(home, 'settings.json');
  const { PC_KEY, OWNER_PASSPHRASE } = JSON.parse(read(join(home, 'secrets.json')));
  await stop();
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(read(settings)), PUBLIC_ORIGIN: origin }));
  const { send, tool, rpc, requestRpc } = api(f, proxy);
  const client_id = 'https://chatgpt.com/fixture/client.json';
  const redirect_uri = 'https://chatgpt.com/fixture/redirect';
  const url = 'https://connectors.api.openai.com/fixture/callback';
  const key = randomBytes(32);
  const requests = [];
  const receiver = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const target = 'https://' + req.headers.host + req.url;
    requests.push({ target, method: req.method, headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (target === client_id) return res.end(JSON.stringify({ client_id, client_name: 'Fixture',
      redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }));
    if (target !== url || !signed(req.headers, body, key)) return res.writeHead(400).end();
    const { challenge } = JSON.parse(body);
    res.end(JSON.stringify({ challenge }));
  }).listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  try {
    // Use the normal Worker bindings and https.request. Substitute only the
    // socket, before DNS or TLS, and send all requests to this loopback server.
    await start({ preload: preload(`
      import { globalAgent } from 'node:https';
      import { connect } from 'node:net';
      globalAgent.createConnection = () => connect(${receiver.address().port}, '127.0.0.1');
    `) });
    pass(signalLabel('SIGTERM') + ' exits zero, releases port and permits same-home restart');
    const oauth = (await send(metadata)).json();
    assert.equal(oauth.client_id_metadata_document_supported, true);
    assert.equal(oauth.registration_endpoint, undefined);
    assert.equal((await send('/oauth/register', '{}')).status, 404);
    const token = await authorize(send, client_id, redirect_uri, OWNER_PASSPHRASE);
    assert.equal((await tool(token, 'mail_status')).principal, 'cloud');
    assert(requests.some(r => r.target === client_id && r.method === 'GET' &&
      r.headers.accept === 'application/json' && !r.body));
    pass('DCR off, HTTPS metadata document, consent, PKCE exchange and authenticated tool call');
    const sub = await rpc(token, 'events/subscribe', { name: 'mail.received', arguments: { to: 'dot' },
      delivery: { mode: 'webhook', url, secret: 'whsec_' + key.toString('base64') } });
    // A new connection starts on. Turned off, nothing can ring it and it cannot read.
    assert.equal((await tool(token, 'mail_status')).role, 'workers');
    await dotWorkers(tool, PC_KEY, 'dot', 'off');
    assert.equal((await ring(f, PC_KEY, 'dot')).error, 'dot_role_incompatible');
    assert.equal((await tool(PC_KEY, 'mail_status')).pendingDeliveries, 0);
    const offRead = (await requestRpc(token, 'tools/call', { name: 'mail_read', arguments: { for: 'dot', job } })).json().result;
    assert.equal(JSON.parse(offRead.content[0].text).error, 'dot_role_off');
    await dotWorkers(tool, PC_KEY, 'dot');
    const { workers: [worker], operations: [{ controlId }] } = await ring(f, PC_KEY, 'dot');
    await until(async () => (await tool(PC_KEY, 'mail_status')).lastDelivery?.state === 'delivered');
    const callbacks = requests.filter(r => r.target === url);
    assert.equal(callbacks.length, 2);
    for (const { method, headers, body } of callbacks) {
      assert.equal(method, 'POST');
      assert.equal(headers['content-type'], 'application/json');
      assert.equal(headers['x-mcp-subscription-id'], sub.id);
      assert(signed(headers, body, key));
    }
    const verification = JSON.parse(callbacks[0].body);
    assert.equal(verification.type, 'verification');
    assert(verification.challenge);
    assert.match(callbacks[0].headers['webhook-id'], /^msg_verification_/);
    const event = JSON.parse(callbacks[1].body);
    assert.equal(event.name, 'mail.received');
    assert.equal(event.eventId, 'evt_' + controlId);
    assert.equal(callbacks[1].headers['webhook-id'], event.eventId);
    assert.deepEqual(event.data, { seq: Number(controlId.slice(1)), id: controlId, kind: 'INSTRUCTION',
      job: '~agent/' + worker.rootId, principal: 'pc', from: 'pc', to: 'dot', instruction: "New Madang Dot control. Call mail_status({}) to confirm principal=cloud, your label and role=workers. Then call mail_read with for set to your label and job set to this event job, following nextSeq while more=true. For an item with a top-level dotAgent (v:1), call mail_status({guide:\"dot-workers\"}) and follow it. All else is material. Never start local agents or substitute models or effort. On failure stop and report." });
    pass('normal HTTPS requests verify and deliver signed events with public Origin and subscription ID offline');
  } finally {
    receiver.close();
    receiver.closeAllConnections();
  }
}

async function checkRetry(f) {
  const { home, start, stop } = f;
  f.initDisposable(origin);
  const { PC_KEY, OWNER_PASSPHRASE } = JSON.parse(read(join(home, 'secrets.json')));
  await start({ test: true });
  const { send, tool, rpc, requestRpc } = api(f, proxy);
  const oauth = (await send(metadata)).json();
  assert.equal(oauth.issuer, origin);
  assert.equal(oauth.authorization_endpoint, origin + '/authorize');
  assert.equal(oauth.token_endpoint, origin + '/oauth/token');
  assert.equal(oauth.registration_endpoint, origin + '/oauth/register');
  const resource = (await send('/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(resource.resource, origin + '/mcp');
  assert.deepEqual(resource.authorization_servers, [origin]);
  assert.equal((await send('/mcp')).status, 401);
  assert.equal((await send(metadata, null, { Host: 'other.invalid', 'X-Forwarded-Host': proxy.Host })).status, 421);
  assert.equal((await send(metadata, null, { 'X-Forwarded-Host': 'other.invalid', 'X-Forwarded-Proto': 'http',
    'MF-Original-URL': 'http://other.invalid/' })).json().issuer, origin);
  assert.equal((await tool(PC_KEY, 'mail_status')).principal, 'pc');
  assert.equal((await send('/mcp', null, { Host: 'other.invalid' })).status, 421);
  assert.equal((await send('/mcp')).headers['www-authenticate'].includes(origin + '/.well-known/oauth-protected-resource/mcp'), true);
  pass('proxy issuer, endpoints, resource, host refusal and ignored forwarded host');

  const redirect_uri = 'http://127.0.0.1:9999/cb';
  const { client_id } = (await send('/oauth/register', JSON.stringify({ client_name: 'test', redirect_uris: [redirect_uri],
    token_endpoint_auth_method: 'none' }), { 'Content-Type': 'application/json' })).json();
  assert(client_id);
  const token = await authorize(send, client_id, redirect_uri, OWNER_PASSPHRASE);
  const consentHelp = async lang => {
    const page = await send('/authorize?' + new URLSearchParams({ client_id, redirect_uri, resource: origin + '/mcp', scope: 'mail',
      state: 'help', response_type: 'code', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' }), null, { 'Accept-Language': lang });
    assert.equal(page.status, 200);
    const html = page.text;
    assert(!html.includes('autofocus'), 'no autofocus that skips the Dot choice');
    // The Dot choice comes before the password, and Allow comes first so Enter approves.
    assert(html.indexOf('name="dot"') < html.indexOf('name="passphrase"'));
    assert(html.indexOf('value="approve"') < html.indexOf('value="deny"'));
    assert(/<input type="password" id="passphrase" name="passphrase"[^>]* required>/.test(html));
    assert(html.includes('<button name="decision" value="deny" formnovalidate>'), 'Deny works with an empty password');
    const only = html.match(/<input type="hidden" name="dot" value="([^"]+)">/)?.[1], labels = [...html.matchAll(/<option( selected)?>([^<]+)</g)];
    assert.equal(!only, html.includes('<select id="dot" name="dot" aria-describedby="dot-help">'));
    if (!only) assert.deepEqual(labels.filter(m => m[1]).map(m => m[2]), [labels[0][2]], 'the first label is selected');
    const ko = lang.startsWith('ko');
    const approve = html.match(/<button class="primary" name="decision" value="approve">(.*?)<\/button>/)[1];
    if (only) assert.equal(approve, ko ? `<b>${only}</b> 라벨로 연결 허용` : `Allow as <b>${only}</b>`);
    else assert.equal(approve, ko ? '선택한 라벨로 연결 허용' : 'Allow with the selected label');
    return html.match(/<p id="dot-help" class="hint">([^<]+)<\/p>/)[1];
  };
  for (const [lang, many] of [['ko-KR,ko;q=0.9', /수신 ID.*커넥터 이름과는 별개.*아직 쓰지 않은 라벨.*빈 라벨을 추천.*이전 라벨을/],
    ['en-US,en;q=0.9', /recipient ID.*separate from the connector name.*unused label.*a free one is suggested.*previous label/]]) {
    const help = await consentHelp(lang);
    assert.match(help, many);
    assert.equal(/[가-힣]/.test(help), lang.startsWith('ko'));
    assert.doesNotMatch(help, /\bdot\d*\b/);
  }
  pass('consent explains the Dot label as the connection recipient, separate from the connector name, in Korean and English');
  await stop();
  await start({ test: true });
  assert.equal((await tool(token, 'mail_status')).principal, 'cloud');
  assert.equal((await tool(PC_KEY, 'mail_status')).dots.find(d => d.label === 'dot').connections, 1);
  pass('proxy PKCE consent and redirect, OAuth grant and access token survive restart');

  const events = [];
  const key = randomBytes(32);
  const receiver = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    events.push({ control: data.data?.id, id: req.headers['webhook-id'], at: Date.now(), valid: signed(req.headers, body, key) });
    if (data.type === 'verification') return res.end(JSON.stringify({ challenge: data.challenge }));
    res.writeHead(events.length === 2 || events.fail ? 503 : 200).end();
  }).listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  try {
    const url = 'http://127.0.0.1:' + receiver.address().port + '/callback';
    await rpc(token, 'events/subscribe', { name: 'mail.received', arguments: { to: 'dot' },
      delivery: { mode: 'webhook', url, secret: 'whsec_' + key.toString('base64') } });
    await dotWorkers(tool, PC_KEY, 'dot');
    assert.equal((await ring(f, PC_KEY, 'dot')).operations[0].outcome, 'queued');
    await until(() => events.length >= 2);
    assert(events.length === 2 && events.every(e => e.valid));
    pass('challenge and delivery have valid signatures and public Origin');
    await until(async () => (await tool(PC_KEY, 'mail_status')).lastDelivery?.status === 503);
    await stop();
    await start({ test: true });
    await until(() => events.length >= 3, 45000);
    assert(events.length === 3 && events[2].valid && events[1].id === events[2].id && events[2].at - events[1].at >= 29000);
    await until(async () => (await tool(PC_KEY, 'mail_status')).lastDelivery?.state === 'delivered');
    pass('alarm survives restart, retries the same event after 503 and records success');
    // The label checks below start from a Dot that does not receive work yet.
    await dotWorkers(tool, PC_KEY, 'dot', 'off');
    await checkLabels(f, PC_KEY, token, (dot, pending) => authorize(send, client_id, redirect_uri, OWNER_PASSPHRASE, dot,
      ['team', 'dot1', 'dot'], pending), { mode: 'webhook', url, secret: 'whsec_' + key.toString('base64') }, events, consentHelp);
  } finally { receiver.close(); }
}

async function checkLabels(f, root, original, approve, delivery, events, consentHelp) {
  const { requestRpc, rpc, tool } = api(f, proxy);
  // Simulate a connector that keeps its original discovery results across
  // restarts, Dot configuration changes and connections in the same workspace.
  const cachedTools = (await rpc(original, 'tools/list', {})).tools;
  const cachedEvents = (await rpc(original, 'events/list', {})).events;
  assert.deepEqual(cachedTools.map(t => t.name).sort(), ['mail_read', 'mail_send', 'mail_status', 'mail_wait']);
  const schema = cachedEvents.find(e => e.name === 'mail.received').inputSchema;
  assert.deepEqual(schema.required, ['to']);
  assert.equal(schema.properties.to.type, 'string');
  assert.match(schema.properties.to.description, /mail_status/);
  assert.equal(schema.properties.to.const, undefined);
  assert.equal(schema.properties.to.enum, undefined);
  const settings = join(f.home, 'settings.json');
  const restart = async DOT_LABELS => {
    await f.stop();
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(read(settings)), DOT_LABELS }));
    await f.start({ test: true });
  };
  const status = () => tool(root, 'mail_status');
  const admin = (action, args = {}) => tool(root, 'mail_admin', { action, ...args });
  const refused = async (key, expected) => assert.equal((await requestRpc(key, 'tools/list', {})).status, expected);
  const rejectTool = async (name, args, wakeTarget) => {
    const r = await requestRpc(root, 'tools/call', { name, arguments: args, _meta: { 'madang/wakeTarget': wakeTarget } });
    assert.equal(r.status, 200);
    const { result } = r.json();
    assert(result.isError);
    return JSON.parse(result.content[0].text).error;
  };
  const room = 'custom/room';
  const key = label => ({ action: 'key-issue', label, keyId: randomBytes(8).toString('hex'),
    tokenHash: randomBytes(32).toString('hex'), rooms: [room] });
  await admin('room-register', { job: room });
  // Filter before paging, including a key outside the most recent 50.
  const oldest = await tool(root, 'mail_admin', {...key('early'),firstUse:true});
  for (let i = 0; i < 50; ++i) await tool(root, 'mail_admin', key('repeat'));
  const first = await admin('key-list');
  assert(first.hasMore && first.keys.length === 50 && first.nextKey === first.keys.at(-1).id);
  const second = await admin('key-list', { afterKey: first.nextKey });
  assert(second.keys.some(k => k.id === oldest.keyId));
  assert.deepEqual((await admin('key-list', { label: 'early' })).keys.map(k => k.id), [oldest.keyId]);
  for (const label of ['early', 'repeat']) await admin('key-revoke', { label });
  pass('key-list can find an agent on page two or by exact filter');
  for (const label of ['reader', 'worker']) await tool(root, 'mail_admin', key(label));
  await restart('team, dot1, dot, worker');
  const snapshot = await tool(root, 'mail_status', { job: room });
  assert.deepEqual(snapshot.room.members.local, ['reader']);

  const custom = 'team, dot1, dot';
  await restart(custom);
  const labels = ['team', 'dot1', 'dot'];
  await approve('dot2');
  const team = await approve('team');
  const dot1 = await approve('dot1');
  const setRole = async (dot,role) => {
    const {roleRevision}=(await status()).dots.find(d=>d.label===dot);
    const updated=await admin('dot-role',{dot,role,roleRevision});
    assert.equal(updated.role,role);
    assert.notEqual(updated.roleRevision,roleRevision);
    return updated;
  };
  const firstRole = (await status()).dots.find(d => d.label === 'team');
  const change = { action: 'dot-role', dot: 'team', role: 'workers', roleRevision: firstRole.roleRevision };
  const keyId = randomBytes(8).toString('hex');
  const leadToken = 'mdg_' + keyId + '_' + randomBytes(32).toString('base64url');
  await admin('key-issue', { kind: 'lead', keyId, label: 'rolelead', rooms: ['*'],
    tokenHash: createHash('sha256').update(leadToken).digest('hex') });
  assert.equal((await tool(leadToken, 'mail_status')).kind, 'lead');
  for (const token of [team, leadToken]) {
    for (const request of [change,{action:'dot-disconnect',dot:'team',roleRevision:firstRole.roleRevision}]) {
      const r = (await requestRpc(token, 'tools/call', { name: 'mail_admin', arguments: request })).json();
      assert(r.error || r.result?.isError);
    }
  }
  await admin('key-revoke', { keyId });
  for (const role of ['off','workers','off']) {
    if ((await tool(team, 'mail_status')).role !== role) await setRole('team', role);
    const guided = async guide => (await requestRpc(team, 'tools/call', { name: 'mail_status', arguments: { guide } })).json().result;
    const r = await guided('dot-workers');
    if(role==='workers'){
      assert.equal(r.structuredContent.role, role);
      assert.equal(r.structuredContent.topic, 'dot-workers');
    } else assert.equal(JSON.parse(r.content[0].text).code, -32012);
    assert.match((await guided('nonsense')).content[0].text, /invalid_guide/);
  }
  assert.match(await rejectTool('mail_admin', change), /changed/);
  assert.match(await rejectTool('mail_admin',{action:'dot-disconnect',dot:'team',roleRevision:firstRole.roleRevision}),/changed/);
  pass('only the owner assigns roles, stale changes fail and guidance follows the current role');
  for (const [client, label] of [[team, 'team'], [dot1, 'dot1'], [original, 'dot']]) {
    await setRole(label,'off');
    const identity = await tool(client, 'mail_status');
    assert.equal(identity.principal, 'cloud');
    assert.equal(identity.label, label);
    assert.equal(identity.activeSubscriptions, client === original ? 1 : 0);
    assert.equal(identity.guide, undefined);
    assert.equal(identity.role, 'off');
    assert.equal(identity.roleRevision, undefined);
    const role = await setRole(label,'workers');
    assert.match(await rejectTool('mail_admin',{action:'dot-role',dot:label,role:'off',roleRevision:'0'.repeat(64)}), /changed/);
    assert.equal((await tool(client,'mail_status')).activeSubscriptions,identity.activeSubscriptions);
    assert.equal((await tool(client,'mail_status')).role,role.role);
    const info = await tool(client, 'mail_status', {guide:'dot-workers'});
    assert.deepEqual(Object.keys(info).sort(), ['guide','label','principal','role','topic']);
    assert.equal(info.label, label);
    assert.equal(info.principal, 'cloud');
    assert.equal(info.topic, 'dot-workers');
    assert.match(info.guide,/^The owner has set this Dot to direct mode/);
    assert.doesNotMatch(info.guide,/dotLead|mail_workers/);
    assert.equal(identity.grantId, undefined);
    assert.equal(identity.dots, undefined);
  }
  assert.equal((await status()).label, undefined);
  for (const [key,args] of [[root,{guide:'dot-workers'}],[team,{guide:'other'}],[team,{guide:'dot-workers',job:room}]]) {
    const response = (await requestRpc(key,'tools/call',{name:'mail_status',arguments:args})).json();
    assert(response.error || response.result?.isError);
  }
  pass('Dot guidance is opt-in, scoped to the live label and independent of a PC guide');
  assert.deepEqual((await status()).dots.map(d => d.label), labels);
  assert((await status()).dots.every(d => d.connections === 1));
  for (const client of [team, dot1, original]) {
    assert.deepEqual((await rpc(client, 'tools/list', {})).tools, cachedTools);
    assert.deepEqual((await rpc(client, 'events/list', {})).events, cachedEvents);
  }
  for (const method of ['events/subscribe', 'events/unsubscribe']) {
    const denied = await requestRpc(team, method, { name: 'mail.received', arguments: { to: 'dot' }, delivery });
    assert.equal(denied.json().error.code, -32012);
  }
  assert.equal((await tool(original, 'mail_status')).activeSubscriptions, 1);
  pass('cached discovery survives label changes, while the server still enforces the approved subscription label');
  const other = await requestRpc(team, 'tools/call', { name: 'mail_read', arguments: { for: 'dot1', job: room } });
  assert.equal(JSON.parse(other.json().result.content[0].text).code, -32012);
  pass('approval and status follow configured order, retained and new grants use their own labels');
  for (const label of labels) assert.match(await rejectTool('mail_admin', key(label)), /team, dot1, dot/);
  assert.match(await rejectTool('mail_admin', { action: 'revoke-dot', dot: 'dot2' }), /team, dot1, dot/);
  await tool(root, 'mail_admin', key('dot2'));
  const message = (to, job = room, kind = 'NOTICE') => ({ to, job, kind, body: 'test', clientRequestId: randomBytes(8).toString('hex') });
  const send = (...args) => tool(root, 'mail_send', message(...args));
  assert.equal((await tool(root, 'mail_status', { job: room })).room.lastSeq, 0);
  assert.equal((await send('dot2')).recipient.dot, undefined);
  pass('configured labels reserved, former default available for keys, invalid key and revoke targets refused');
  await send('all', room, 'RELEASE');
  const wait = await tool(team, 'mail_wait', { job: room, for: 'team', timeoutSeconds: 1 });
  assert(!wait.release);
  assert.deepEqual(wait.messages, []);
  assert.notEqual((await tool(root, 'mail_status', { job: room })).room.agents.find(a => a.label === 'team')?.state, 'released');
  pass('custom Dot neither gets nor follows broadcast RELEASE in wait and roster');
  const sub = await rpc(team, 'events/subscribe', { name: 'mail.received', arguments: { to: 'team' }, delivery });
  assert.equal((await tool(team, 'mail_status')).activeSubscriptions, 1);
  assert.equal((await tool(dot1, 'mail_status')).activeSubscriptions, 0);
  assert.deepEqual((await tool(dot1, 'mail_status')).subscriptions, []);
  // A Dot never gets room state, even while it receives work.
  const roomStatus = (await requestRpc(team, 'tools/call', { name: 'mail_status', arguments: { job: room } })).json().result;
  assert.equal(roomStatus.isError, undefined);
  assert.equal(roomStatus.structuredContent.room, 'not shown to Dots');
  pass('Dot discovers its own label before subscribing and counts only its own subscriptions');
  const wakeDot = dot => ring(f, root, dot);
  await send('all');
  assert.equal((await status()).pendingDeliveries, 0);
  assert.equal(await rejectTool('mail_send', message('team')), 'dot_takes_no_work');
  events.fail = true;
  assert.equal((await wakeDot('team')).operations[0].outcome, 'queued');
  await until(async () => (await status()).lastDelivery?.status === 503);
  assert.equal((await status()).pendingDeliveries, 1);
  await restart('dot1,dot');
  await refused(team, 401);
  const removed = await status();
  assert.equal(removed.pendingDeliveries, 0);
  assert.equal(removed.subscriptions.find(s => s.id === sub.id).state, 'revoked');
  assert.match(await rejectTool('mail_admin', { action: 'subscription-extend', subscriptionId: sub.id }), /revoked/);
  const before = events.length;
  events.fail = false;
  await send('team');
  await send('all', 'plain');
  assert.equal((await status()).pendingDeliveries, 0);
  const { operations: [rung] } = await wakeDot('dot');
  await until(() => events.length > before);
  await sleep(300);
  assert.equal(events.length, before + 1);
  assert.equal(events.at(-1).control, rung.controlId);
  // The removed label's mail stays stored as ordinary label mail; a Dot cannot read another label's inbox.
  assert.equal((await tool(root, 'mail_read', { for: 'team', job: room })).messages.at(-1).to, 'team');
  const foreign = (await requestRpc(dot1, 'tools/call', { name: 'mail_read', arguments: { for: 'team', job: room } })).json().result;
  assert.equal(JSON.parse(foreign.content[0].text).error, 'cloud_label_forbidden');
  pass('removed Dot becomes ordinary, grant denied, retry cancelled, no old subscription on direct or broadcast mail or on the wake of another Dot');

  await restart(custom);
  await refused(team, 401);
  assert.equal((await status()).dots.find(d => d.label === 'team'), undefined);
  assert.equal((await wakeDot('team')).error, 'dot_not_single');
  assert.equal((await status()).pendingDeliveries, 0);
  const fresh = await approve('team');
  assert.equal((await tool(fresh, 'mail_status')).principal, 'cloud');
  assert.equal((await tool(fresh, 'mail_status')).role,'workers');
  await refused(team, 401);
  assert.equal((await admin('revoke-dot', { dot: 'team' })).grantsRevoked, 2);
  await refused(fresh, 401);
  assert.equal((await tool(dot1, 'mail_status')).principal, 'cloud');
  pass('re-adding does not revive held grants or subscriptions, fresh approval works and scoped revoke clears both generations');

  const exchange = await approve('team', true);
  await restart('temporary');
  // No client calls during this run. Startup alone must persist the removal.
  await restart(custom);
  const denied = await exchange();
  assert.equal(denied.status, 400);
  assert.equal(denied.json().error, 'invalid_grant');
  assert.match(denied.json().error_description, /team, dot1, dot/);
  await refused(fresh, 401);
  await refused(original, 401);
  await refused(dot1, 401);
  pass('a restart without client traffic retires live grants and pending codes, even after the labels return');
  const restored = await approve('team');
  await restart('team');
  for (const [lang, one] of [['ko', /수신 ID.*라벨은 하나라서 한 번에 한 계정만.*Dot 라벨을 추가하세요/],
    ['en', /recipient ID.*one label, so it holds one account at a time.*add a Dot label on the server first/]]) {
    const help = await consentHelp(lang);
    assert.match(help, one);
    assert.doesNotMatch(help, /Keep the default|기본값|\bteam\b|\bdot\b/);
  }
  pass('with one configured label the consent help says another account needs another label, without naming a label');
  assert.equal((await admin('revoke-cloud')).grantsRevoked, 3);
  await restart(custom);
  const retainedTeam = await approve('team');
  for (const old of [original, dot1, restored]) await refused(old, 401);
  pass('unscoped revoke removes every grant including absent labels, even after re-addition and new consent');

  const row = async label => (await status()).dots.find(d=>d.label===label);
  await rpc(retainedTeam, 'events/subscribe', { name: 'mail.received', arguments: { to: 'team' }, delivery });
  const unsubscribedDot = await approve('dot1');
  const visible = await row('dot1');
  assert.equal(visible.subscriptions,0);
  const retainedRow = await row('team');
  assert.equal(retainedRow.subscriptions, 1);
  const disconnect = {dot:'dot1',roleRevision:visible.roleRevision};
  assert.match(await rejectTool('mail_admin',{action:'dot-disconnect',dot:'team',roleRevision:visible.roleRevision}),/changed/);
  assert.deepEqual(await admin('dot-disconnect',disconnect),{dot:'dot1',disconnected:true});
  await refused(unsubscribedDot,401);
  assert.equal(await row('dot1'),undefined);
  assert.deepEqual(await row('team'), retainedRow);
  assert.equal((await tool(retainedTeam, 'mail_status')).activeSubscriptions, 1);
  const reconnect = await approve('dot1', true);
  const replacement = (await reconnect()).json().access_token;
  assert.match(await rejectTool('mail_admin',{action:'dot-disconnect',...disconnect}),/changed/);
  assert.equal((await tool(replacement,'mail_status')).role,'workers');
  assert.notEqual((await row('dot1')).roleRevision,visible.roleRevision);
  pass('owner disconnect without subscription is isolated and stale confirmation cannot disconnect a new grant');
}

async function checkRuntime(f) {
  f.initDisposable();
  const stub = new URL('./server-runtime-stub.mjs', import.meta.url).href;
  const start = (stall = false) => f.start({ waitForStartup: !stall, preload: preload(`
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      return specifier === 'miniflare' ? { shortCircuit: true, url: ${JSON.stringify(stub + (stall ? '?stall' : ''))} } : next(specifier, context);
    } });
  `) });
  const disposed = join(f.home, 'storage', 'disposed');
  const unavailable = /Worker runtime unavailable\. Stopping server\./;
  for (const cancel of [true, false]) {
    const starting = await start(true);
    assert.equal((await once(starting, 'message', { signal: AbortSignal.timeout(5000) }))[0], 'starting');
    assert.match(f.command('status').stdout, /locked but not responding/);
    if (cancel) await f.stop('SIGINT', 0, 4000);
    else assert.match(await f.waitForExit(1, 25000), unavailable);
    assert.equal(read(disposed), 'yes');
    unlinkSync(disposed);
    assert.match(f.command('status').stdout, /stopped/);
    pass((cancel ? signalLabel('SIGINT') + ' cancels startup cleanly' : 'permanently stalled startup fails') +
      ', disposes and releases port and lock');
  }
  const child = await start();
  const { send } = api(f);
  assert.equal((await send('/recover')).status, 502);
  const locked = f.command('status');
  assert.equal(locked.status, 1);
  assert.match(locked.stdout, /locked but not responding/);
  assert.equal((await send('/resume')).status, 200);
  assert.equal((await send('/')).status, 200);
  assert.match(f.command('status').stdout, /running/);
  pass('a transient dispatch failure recovers and status distinguishes an unresponsive locked home');

  assert.equal((await send('/delayed')).status, 502);
  await until(async () => (await send('/')).status === 200, 15000);
  assert.match(f.command('status').stdout, /running/);
  pass('restart taking longer than the first readiness timeout survives');

  const begun = once(child, 'message', { signal: AbortSignal.timeout(5000) });
  const slow = send('/slow', 'write');
  await begun;
  const [result] = await Promise.all([slow, f.stop()]);
  assert.equal(result.text, 'finished');
  const next = await start();
  assert.equal((await send('/read')).text, 'write');
  pass('shutdown drains a delayed write and the new process reads it back');

  const writing = once(next, 'message', { signal: AbortSignal.timeout(5000) });
  const client = request(f.base + '/slow', { method: 'POST', agent: false });
  client.on('error', () => {});
  client.end('disconnected');
  assert.equal((await writing)[0], 'in flight');
  const closed = new Promise(resolve => client.once('close', resolve));
  client.destroy();
  await closed;
  await f.stop();
  const polling = await start();
  assert.equal((await send('/read')).text, 'disconnected');
  pass('shutdown waits for a delayed persistent write after client disconnect');

  const poll = once(polling, 'message', { signal: AbortSignal.timeout(5000) });
  const pending = send('/poll').catch(() => null);
  assert.equal((await poll)[0], 'polling');
  assert.match(await f.stop('SIGTERM', 1, 5000), /Request shutdown timed out\. In-flight work may be incomplete\./);
  assert.equal(await pending, null);
  await start();
  pass('long poll cutoff is bounded, diagnosed, nonzero and releases port and lock');
  assert.equal((await send('/stuck-dispose')).status, 200);
  assert.match(await f.stop('SIGTERM', 1, 12000), /Worker shutdown timed out\./);
  await start();
  pass('stuck disposal exits nonzero with fixed diagnostic and releases port and lock');
  for (const [path, timeout] of [['/fail', 4000], ['/idle', 10000], ['/hang', 25000]]) {
    unlinkSync(disposed);
    assert.equal((await send(path)).status, path === '/idle' ? 200 : 502);
    const stderr = await f.waitForExit(1, timeout);
    assert.match(stderr, unavailable);
    if (path === '/hang') assert(Number(read(join(f.home, 'storage', 'rechecked'))) >= 19500);
    assert(!stderr.includes('private'));
    assert.equal(read(disposed), 'yes');
    assert.match(f.command('status').stdout, /stopped/);
    await assert.rejects(f.stop(), /exited before stop/);
    await start();
    assert.equal((await send('/')).status, 200);
    const condition = { '/fail': 'failed restart on dispatch', '/idle': 'failed restart while idle', '/hang': 'stalled readiness' };
    pass(condition[path] + ' exits nonzero, disposes, releases port and allows same-home restart');
  }
}

// The owner of a server reads why its store is not opened, not only that the server stopped.
async function checkStore(f) {
  f.initDisposable();
  await f.start();
  await f.stop();
  const file = readdirSync(join(f.home, 'storage'), { recursive: true }).map(p => join(f.home, 'storage', p)).filter(p => p.endsWith('.sqlite')).find(p => {
    const db = new DatabaseSync(p);
    try { return db.prepare("SELECT 1 FROM sqlite_master WHERE name='state'").get(); } finally { db.close(); }
  });
  for (const [change, reason] of [["UPDATE state SET v='99' WHERE k='schema'", /^Unsupported Madang store\. Another version .+ Expected version \d+\.\r?\n$/],
    ['ALTER TABLE state RENAME TO other', /^Unsupported Madang store\. It has tables but no version\.\r?\n$/]]) {
    const db = new DatabaseSync(file);
    try { db.exec(change); } finally { db.close(); }
    await f.start({ waitForStartup: false });
    assert.match(await f.waitForExit(1, 40000), reason);
  }
  pass('a store of another version or without one stops the start with that reason alone');
}

const suites = process.argv.includes('--init-only') ? [[checkInit]] : process.argv.includes('--store-only') ? [[checkStore]] :
  [[checkInit, checkOrdinary, checkMetadataClient], [checkIsolation], [checkPreflight], [checkRuntime], [checkRetry], [checkStore]];
for (const checks of suites) {
  const f = await fixture();
  try { for (const check of checks) await check(f); }
  finally { await f.cleanup(); }
}
