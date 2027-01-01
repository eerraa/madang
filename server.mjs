// Foreground local host for the same Worker that wr.sh deploys.
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns';
import { once } from 'node:events';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { clientHome, dataRoot, PATH_LIMIT, serverHome } from './data-home.mjs';
import { plain } from './jsonc.mjs';
import { trustSystem } from './network.mjs';
import { dotLabels } from './src/dot/labels.mts';

class ServerError extends Error {}
function check(condition, message) {
  if (!condition) throw new ServerError(message);
}

const repo = import.meta.dirname;
const read = file => readFileSync(file, 'utf8');
const loopback = ['127.0.0.1', '[::1]', 'localhost'];
const address = ({ bind, port }) => 'http://' + (bind === '::1' ? '[::1]' : bind) + ':' + port;

// https://fetch.spec.whatwg.org/#block-bad-port (both status and the PC client use Fetch).
const blockedPorts = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104,
  109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526,
  530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659,
  4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

function settings(s) {
  check(s && ['127.0.0.1', '::1'].includes(s.bind), 'bind must be 127.0.0.1 or ::1');
  check(Number.isInteger(s.port) && s.port > 0 && s.port <= 65535, 'port must be 1 to 65535');
  check(!blockedPorts.has(s.port), 'Port blocked by Fetch. Choose another port.');
  const url = URL.parse(s.PUBLIC_ORIGIN);
  check(url && (url.protocol === 'https:' || (url.protocol === 'http:' && loopback.includes(url.hostname))) &&
    [url.origin, url.origin + '/'].includes(s.PUBLIC_ORIGIN),
    'PUBLIC_ORIGIN must be an HTTPS origin (HTTP allowed on loopback only)');
  check(!blockedPorts.has(Number(url.port)), 'PUBLIC_ORIGIN port blocked by Fetch. Choose another port.');
  check(typeof s.ALLOWED_CLIENT_DOMAINS === 'string' && typeof s.CALLBACK_HOSTS === 'string' &&
    ['0', '1'].includes(s.DCR_ENABLED), 'Invalid client domains, callback hosts or DCR_ENABLED');
  try { dotLabels(s.DOT_LABELS); }
  catch (error) { throw new ServerError(error.message); }
  check(s.CONSOLE_ENABLED === undefined || ['0', '1'].includes(s.CONSOLE_ENABLED),
    'CONSOLE_ENABLED must be the text "1" (console on) or "0" (off), with the quotes. Correct it in settings.json.');
  const { bind, port, PUBLIC_ORIGIN, ALLOWED_CLIENT_DOMAINS, CALLBACK_HOSTS, DOT_LABELS, DCR_ENABLED, CONSOLE_ENABLED, ...unknown } = s;
  for (const name in unknown) console.error('settings.json has an unknown setting, which does nothing. Check its spelling: ' + name);
  return { ...s, PUBLIC_ORIGIN: url.origin };
}

function readJson(path) {
  try { return JSON.parse(read(path).replace(/^\uFEFF/, '')); } // Windows PowerShell 5.1 saves UTF-8 with a mark in front.
  catch { throw new ServerError('Cannot read valid JSON from ' + path); }
}

function inside(parent, dir) {
  const rel = relative(parent, dir);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

// Inside ~/.madang only these fixed folders hold server data, and only this one
// a client written by init. Never the root itself, another subfolder, a parent
// of it, a nested folder or a link or alias that resolves into or out of it.
const serverFolders = ['server', join('host', 'local')];
const clientFolders = ['client'];
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const near = (a, b) => inside(a, b) || inside(b, a);

// Never inspect the client directory. Resolve the closest existing parent
// to catch junctions, even when init needs to create intermediate folders.
function real(dir) {
  let parent = dir;
  while (!lstatSync(parent, { throwIfNoEntry: false }) && parent !== dirname(parent)) parent = dirname(parent);
  try { return join(realpathSync.native(parent), relative(parent, dir)); }
  catch { throw new ServerError('Check the folder and its links: ' + parent); }
}

// Returns true for an allowed folder in the protected tree, false outside it.
function checkPath(dir, allowed, message) {
  const root = dataRoot();
  const canonical = join(realpathSync.native(homedir()), '.madang');
  const target = real(dir);
  if (!near(root, dir) && !near(canonical, target) && !near(real(root), target)) return false;
  check(allowed.some(folder => same(dir, join(root, folder)) && same(target, join(canonical, folder))), message);
  return true;
}

function checkServer(dir) {
  const root = dataRoot();
  checkPath(dir, serverFolders, 'Choose a server folder outside ' + root + ', or exactly ' +
    serverFolders.map(folder => join(root, folder)).join(' or '));
  // A client home chosen with MADANG_HOME is as private as the default one.
  const client = clientHome();
  if (!near(root, client)) separate(dir, client);
}

function separate(a, b) {
  check(!near(a, b) && !near(real(a), real(b)), 'Use separate server and client folders');
}

function checkClient(dir, home) {
  const root = dataRoot();
  checkPath(dir, clientFolders, 'Choose a client folder outside ' + root + ', or exactly ' + join(root, 'client'));
  separate(home, dir);
}

function init(home, options, config) {
  const port = Number(options.port ?? 8787);
  const bind = '127.0.0.1';
  const { ALLOWED_CLIENT_DOMAINS, CALLBACK_HOSTS, DOT_LABELS, DCR_ENABLED } = config.vars;
  const s = settings({ bind, port, PUBLIC_ORIGIN: options['public-origin'] ?? address({ bind, port }),
    ALLOWED_CLIENT_DOMAINS, CALLBACK_HOSTS, DOT_LABELS, DCR_ENABLED });
  const client = options['client-home'] === undefined ? undefined : resolve(options['client-home']);
  if (client) checkClient(client, home);
  // The home gets its name only once it is complete, so a run that is cut off never leaves half a server behind.
  const stage = home + '.init-' + randomBytes(6).toString('hex');
  const created = [];
  const paths = [];
  const needNew = dir => check(!lstatSync(dir, { throwIfNoEntry: false }), 'Need a new directory, cannot create ' + dir);
  function newDirectory(dir, parent = false) {
    try { mkdirSync(dir, { mode: 0o700 }); }
    catch (error) {
      if (parent && error.code === 'EEXIST') return;
      if (error.code === 'EEXIST') throw new ServerError('Need a new directory, cannot create ' + dir);
      if (error.code !== 'ENOENT' || dirname(dir) === dir) throw error;
      newDirectory(dirname(dir), true);
      mkdirSync(dir, { mode: 0o700 });
    }
    created.push([dir, rmdirSync]);
  }
  function save(path, value) {
    const fd = openSync(path, 'wx', 0o600);
    created.push([path, unlinkSync]); // Also remove a partial write.
    try { writeFileSync(fd, value + '\n'); }
    finally { closeSync(fd); }
    paths.push(path);
  }
  try {
    needNew(home);
    newDirectory(stage);
    if (client) newDirectory(client);
    const secret = () => randomBytes(32).toString('base64url');
    const keys = { PC_KEY: secret(), OWNER_PASSPHRASE: secret() };
    save(join(stage, 'settings.json'), JSON.stringify(s, null, 2));
    save(join(stage, 'secrets.json'), JSON.stringify(keys, null, 2));
    const storage = join(stage, 'storage');
    newDirectory(storage);
    paths.push(storage);
    if (client) {
      save(join(client, 'url'), address(s) + '/mcp');
      save(join(client, 'pc-key'), keys.PC_KEY);
    }
    needNew(home);
    renameSync(stage, home);
  } catch (error) {
    const remaining = [];
    for (const [path, remove] of created.reverse()) {
      try { remove(path); }
      catch (e) { if (e.code !== 'ENOENT') remaining.push(path); }
    }
    check(!remaining.length, 'Init incomplete. Keep these paths private and inspect them before retrying with new folders:\n' +
      remaining.join('\n'));
    if (error instanceof ServerError) throw error;
    throw new ServerError('Init failed. Check disk space and permissions, then retry.');
  }
  for (const path of paths) console.log(path.replace(stage, () => home));
}

// Miniflare's default internet service allows private networks. Resolve at
// connect time, including for client metadata, and never follow redirects.
const reserved = new BlockList();
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
]) reserved.addSubnet(ip, prefix);
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
reserved.addSubnet('2001::', 23, 'ipv6');
reserved.addSubnet('2001:db8::', 32, 'ipv6');
reserved.addSubnet('2002::', 16, 'ipv6');
function publicLookup(host, options, done) {
  lookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error);
    const safe = addresses.filter(({ address, family }) => family === 4 ? !reserved.check(address) :
      globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6'));
    if (!safe.length) return done(new Error('No public address'));
    if (options.all) done(null, safe);
    else done(null, safe[0].address, safe[0].family);
  });
}

function outbound(origin, test, Response) {
  trustSystem();
  return async request => {
    const url = new URL(request.url);
    const webhook = request.method === 'POST' && request.headers.has('webhook-signature');
    const fixture = test && webhook && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (!fixture && (test || url.protocol !== 'https:' || isIP(url.hostname) || url.hostname.startsWith('[')))
      return new Response(null, { status: 403 });
    const headers = {};
    for (const [name, value] of request.headers) {
      if (/^(accept|cache-control|user-agent|content-type|webhook-.+|x-mcp-subscription-id)$/.test(name)) headers[name] = value;
    }
    if (webhook) headers.origin = origin;
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    return new Promise((resolve, reject) => {
      const send = fixture ? httpRequest : httpsRequest;
      const req = send(url, { method: request.method, headers, lookup: fixture ? undefined : publicLookup,
        signal: AbortSignal.timeout(5000) }, res => {
        const empty = [204, 205, 304].includes(res.statusCode);
        if (empty) res.resume();
        resolve(new Response(empty ? null : Readable.toWeb(res), { status: res.statusCode, headers: res.headers }));
      });
      req.on('error', reject);
      req.end(body);
    });
  };
}

async function runtime(home, s, test, config, signal) {
  const { PC_KEY, OWNER_PASSPHRASE, OWNER_KEY } = readJson(join(home, 'secrets.json'));
  check(typeof PC_KEY === 'string' && PC_KEY.length >= 32 && typeof OWNER_PASSPHRASE === 'string' &&
    OWNER_PASSPHRASE.length > 0, 'Invalid secrets.json');
  const { build, stop: stopBuild } = await import('esbuild');
  const { Miniflare, convertV4MiniflareOptions, Log, LogLevel, Response } = await import('miniflare');
  signal.throwIfAborted();
  // A build cannot be cancelled, and its service child keeps the process alive.
  // Stop the service on cancellation and once the bundle is in memory.
  const halt = () => { stopBuild(); };
  signal.addEventListener('abort', halt, { once: true });
  let bundle;
  try {
    bundle = await build({ entryPoints: [join(repo, config.main)], bundle: true, write: false,
      loader: { '.txt': 'text' }, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker'], external: ['cloudflare:*'], logLevel: 'silent' });
  } finally {
    signal.removeEventListener('abort', halt);
    halt();
  }
  signal.throwIfAborted(); // Never construct a worker after cancellation during the build.
  const sqlite = config.migrations.flatMap(m => m.new_sqlite_classes ?? []);
  const { PUBLIC_ORIGIN, ALLOWED_CLIENT_DOMAINS, CALLBACK_HOSTS, DOT_LABELS = '', DCR_ENABLED } = s;
  const opts = convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    durableObjects: Object.fromEntries(config.durable_objects.bindings.map(({ name, class_name }) =>
      [name, { className: class_name, useSQLite: sqlite.includes(class_name) }])),
    kvNamespaces: config.kv_namespaces.map(k => k.binding),
    bindings: { PUBLIC_ORIGIN, ALLOWED_CLIENT_DOMAINS, CALLBACK_HOSTS, DOT_LABELS, PC_KEY, OWNER_PASSPHRASE,
      ...(OWNER_KEY !== undefined && { OWNER_KEY }), // This PC's settings program put it there: see src/access/trust.ts.
      CONSOLE_ENABLED: test || s.CONSOLE_ENABLED === '1' ? '1' : '0', DCR_ENABLED: test ? '1' : DCR_ENABLED, DEV_MODE: test ? '1' : '0' },
    resourcePersistencePath: join(home, 'storage'),
    outboundService: outbound(PUBLIC_ORIGIN, test, Response),
    cf: false, log: new Log(LogLevel.NONE), logRequests: false, handleStructuredLogs() {},
  });
  // Miniflare's exit-hook calls process.exit(130/143) synchronously. Leave
  // its exit hook intact but let our signal handlers await dispose() first.
  const previous = ['SIGINT', 'SIGTERM'].map(signal => [signal, process.listeners(signal)]);
  const worker = new Miniflare({ ...opts, enableDevRegistry: false, telemetry: { enabled: false } });
  for (const [signal, before] of previous) {
    for (const listener of process.listeners(signal)) if (!before.includes(listener)) process.off(signal, listener);
  }
  return worker;
}

// cloudflared preserves Host by default. Accept the configured host and the
// local socket only. Never use forwarded headers to construct the Worker URL.
async function serve(worker, s, req, res) {
  const host = req.headers.host?.toLowerCase();
  const localHost = new URL(address(s)).host;
  const publicHost = new URL(s.PUBLIC_ORIGIN).host;
  if (req.headersDistinct.host?.length !== 1 || (host !== localHost && host !== publicHost))
    return res.writeHead(421).end();
  if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return res.writeHead(400).end();
  const url = new URL(s.PUBLIC_ORIGIN + req.url);
  if (url.origin !== s.PUBLIC_ORIGIN || url.pathname.startsWith('/cdn-cgi/')) return res.writeHead(404).end();
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (/^(accept|accept-language|authorization|content-type|cookie|origin|user-agent|madang-session|x-csrf-token|x-madang-(?:key|time|nonce|signature)|mcp-.+|last-event-id|access-control-request-.+)$/.test(name))
      headers[name] = value;
  }
  const ip = req.headers['cf-connecting-ip'];
  headers['cf-connecting-ip'] = host === publicHost && host !== localHost && isIP(ip) ? ip : req.socket.remoteAddress;
  const response = await worker.dispatchFetch(url.href, {
    method: req.method, headers, redirect: 'manual',
    ...(!['GET', 'HEAD'].includes(req.method) && { body: Readable.toWeb(req), duplex: 'half' }),
  });
  if (res.destroyed) return response.body?.cancel();
  res.statusCode = response.status;
  for (const [name, value] of response.headers) {
    if (!/^(mf-.*|connection|keep-alive|content-length|transfer-encoding|set-cookie)$/.test(name)) res.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader('set-cookie', cookies);
  if (response.body) await pipeline(response.body, res);
  else res.end();
}

// Allow one fresh interval after an overdue timer (e.g. on wake). Cross a
// poll phase before the final recheck so queued restart I/O gets a turn.
async function ready(probe, signal) {
  const timer = new AbortController();
  const cancel = () => timer.abort();
  signal.addEventListener('abort', cancel, { once: true });
  async function deadline() {
    await sleep(10000, null, { signal: timer.signal });
    await sleep(10000, null, { signal: timer.signal });
    await nextTurn();
    await nextTurn();
    timer.signal.throwIfAborted();
    return Promise.race([probe().then(() => true), nextTurn(false)]);
  }
  try { return await Promise.race([probe().then(() => true), deadline()]); }
  catch { return false; }
  finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

// Rejected readiness is terminal, unlike a single interrupted dispatch.
function monitor(worker, fail, signal) {
  let probing = false;
  async function probe() {
    if (signal.aborted || probing) return;
    probing = true;
    if (!await ready(async () => worker.ready, signal) && !signal.aborted) fail();
    probing = false;
  }
  const interval = setInterval(probe, 5000);
  signal.addEventListener('abort', () => clearInterval(interval), { once: true });
  return { probe };
}

async function drain(server, active) {
  const closed = once(server, 'close');
  server.close();
  const timer = new AbortController();
  try {
    // A connection busy at close() can become idle after its response.
    const finished = Promise.all(active).then(() => {
      server.closeIdleConnections();
      return closed;
    }).then(() => true);
    if (!await Promise.race([finished, sleep(2000, false, { signal: timer.signal })])) {
      console.error('Request shutdown timed out. In-flight work may be incomplete.');
      process.exitCode = 1;
      server.closeAllConnections();
    }
  } finally { timer.abort(); }
}

async function run(home, verb, test, config) {
  const readSettings = () => settings(readJson(join(home, 'settings.json')));
  const ordinary = test ? undefined : readSettings();
  // An OS-backed lock is released even after a crash.
  const lockPath = join(home, 'server.lock');
  // SQLite opens a file that it may only read all the same, and then its exclusive lock keeps nobody out.
  if (verb === 'start') try { closeSync(openSync(lockPath, 'a')); }
  catch { throw new ServerError('Cannot write to ' + lockPath + '\nCheck the permissions of its folder and the free disk space, then start again.'); }
  const { DatabaseSync } = await import('node:sqlite');
  const lock = new DatabaseSync(lockPath);
  const lifetime = new AbortController();
  const active = new Set();
  let worker, server, health, creating;
  try {
    let busy = false;
    try {
      // Even an ordinary launch outside the fixture process permanently
      // disqualifies this directory. The lock can only veto, never authorize.
      if (verb === 'start' && !test && lock.prepare('PRAGMA user_version').get().user_version === 0)
        lock.exec('PRAGMA user_version = 1');
      lock.exec('BEGIN EXCLUSIVE');
    }
    catch (e) {
      check(![11, 26].includes(e.errcode & 255), 'This file is damaged and cannot be read: ' + lockPath +
        '\nIt holds nothing but the lock. Make sure that no server runs with this home, delete the file and run the command again.');
      if (e.errcode !== 5) throw e;
      busy = true;
    }
    if (test) check(!busy && lock.prepare('PRAGMA user_version').get().user_version === 0,
      'Test mode requires a live disposable fixture.');
    const s = ordinary ?? readSettings();
    if (verb === 'status') {
      const up = busy && await fetch(address(s), { redirect: 'error', signal: AbortSignal.timeout(3000) })
        .then(async r => r.ok && await r.text() === 'madang\n').catch(() => false);
      console.log((up ? 'running ' : busy ? 'locked but not responding ' : 'stopped ') + address(s) + '  ' + s.PUBLIC_ORIGIN);
      if (!up) process.exitCode = 1;
      return;
    }
    check(!busy, 'Server already running for this home');
    check(existsSync(join(home, 'storage')), 'Missing storage folder');
    let stop;
    const stopped = new Promise(resolve => { stop = resolve; });
    process.on('SIGINT', () => stop('signal'));
    process.on('SIGTERM', () => stop('signal'));
    if (test) {
      process.once('disconnect', () => stop('signal'));
      if (!process.connected) return;
    }
    server = createServer((req, res) => {
      if (!health || lifetime.signal.aborted) {
        // Whoever opens the console in the first seconds sees why, and the page comes by itself.
        const page = req.method === 'GET' && /text\/html/.test(req.headers.accept ?? '') && !lifetime.signal.aborted;
        return res.writeHead(503, { 'Retry-After': '2', 'Cache-Control': 'no-store', ...(page && { 'Content-Type': 'text/html; charset=utf-8', Refresh: '2' }) })
          .end(page ? '<!doctype html><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>Madang</title><p style="font:16px system-ui;margin:3em 1.5em">마당을 시작하고 있습니다. 곧 열립니다.<br>Madang is starting. This page opens by itself.' : undefined);
      }
      const work = serve(worker, s, req, res).catch(() => {
        health.probe();
        if (res.destroyed) return;
        if (!res.headersSent) res.writeHead(502);
        res.end();
      }).finally(() => active.delete(work));
      active.add(work);
    });
    // Tailscale and cloudflared keep an idle connection for 90 seconds and cannot repeat a call that was cut off.
    // Node closes it after five, and now and then a call is lost that way.
    server.keepAliveTimeout = 120_000;
    try {
      server.listen(s.port, s.bind);
      await once(server, 'listening');
    } catch (error) {
      if (error.code === 'EACCES') throw new ServerError('Windows does not let programs use this port: ' + address(s) +
        '. Set another "port" in settings.json, and in PUBLIC_ORIGIN when it names the port.');
      if (error.code !== 'EADDRINUSE') throw error;
      throw new ServerError('Port already in use: ' + address(s) +
        '. Retry start with the same server home when the port is free. For a separate demo, init new folders with --port <free-port>.');
    }
    // The runtime makes a folder there at each start and gives no reason when it cannot.
    try {
      mkdirSync(tmpdir(), { recursive: true });
      rmdirSync(mkdtempSync(join(tmpdir(), 'madang-')));
    } catch { throw new ServerError('Cannot write to the temporary folder: ' + tmpdir() + '\nCheck its permissions, the free disk space and the TEMP and TMP variables, then start again.'); }
    creating = runtime(home, s, test, config, lifetime.signal).then(w => worker = w);
    let refusedStore;
    const started = ready(async () => {
      const runtime = await creating;
      await runtime.ready;
      // Apply label removals even if this run receives no client requests.
      const response = await runtime.dispatchFetch(s.PUBLIC_ORIGIN + '/');
      // Miniflare includes a stack on constructor failure. Recognize only our
      // fixed texts (src/storage/open.ts) and never print the response or any of its data.
      if (response.status === 500)
        refusedStore = /^Error: (Unsupported Madang store\. [^\r\n]{1,200})\r?\n/.exec(await response.text())?.[1];
      if (!response.ok || await response.text() !== 'madang\n') throw new ServerError('Mailbox unavailable');
    }, lifetime.signal);
    const result = await Promise.race([started, stopped]);
    if (result === true) {
      health = monitor(worker, () => stop('failed'), lifetime.signal);
      console.log('Listening on ' + address(s) + '  ' + s.PUBLIC_ORIGIN);
    } else if (result === false) stop('failed');
    if (await stopped === 'failed') {
      console.error(refusedStore ?? 'Worker runtime unavailable. Stopping server.');
      process.exitCode = 1;
    }
  } finally {
    lifetime.abort();
    try {
      if (server?.listening) await drain(server, active);
    } finally {
      // Disposal itself can wait for a hung restart, and a cancelled start can
      // still be building. In either case keep the lock until process exit,
      // which also runs Miniflare's exit hook.
      const deadline = setTimeout(() => {
        console.error('Worker shutdown timed out.');
        process.exit(1);
      }, 8000);
      try {
        await creating?.catch(() => {});
        await worker?.dispose();
      }
      finally {
        clearTimeout(deadline);
        lock.close();
      }
    }
  }
}

// Only the fixture launcher calls this entry point. Require a fresh reply
// from its parent for this exact directory before reading any server files.
export async function startFixture() {
  let home;
  try {
    if (!process.connected || process.argv.length !== 3) throw new Error();
    home = realpathSync.native(process.argv[2]);
    process.channel.ref();
    const reply = once(process, 'message', { signal: AbortSignal.timeout(5000) });
    process.send({ fixture: home });
    const [answer] = await reply;
    if (!process.connected || answer?.authorized !== home) throw new Error();
  } catch {
    console.error('Test mode requires a live disposable fixture.');
    process.exitCode = 1;
    return;
  } finally { process.channel?.unref(); }
  await launch(['start', '--home', home], true);
}

const usage = `Usage:
  node server.mjs init [--home dir] [--port port] [--public-origin origin] [--client-home dir]
  node server.mjs start [--home dir]
  node server.mjs status [--home dir]
  node server.mjs --help | -h`;

async function launch(args, test = false) {
  if (!args.length || (args.length === 1 && ['--help', '-h'].includes(args[0]))) {
    console.log(usage);
    return;
  }
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, options: {
      home: { type: 'string' }, 'client-home': { type: 'string' }, port: { type: 'string' },
      'public-origin': { type: 'string' },
    }, args });
  } catch {
    // Parser errors may quote arbitrary arguments.
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  try {
    const { values, positionals: [verb, ...extra] } = parsed;
    check(['init', 'start', 'status'].includes(verb) && !extra.length &&
      Object.keys(values).every(k => k === 'home' || verb === 'init'), usage);
    const home = values.home === undefined ? serverHome() : resolve(values.home);
    checkServer(home);
    // The runtime itself gives no reason when it fails at such a path, or fails only at the first sign-in.
    const fits = (folder, path, max, shorter) => check(path.length <= max, `The path of the ${folder} folder is too long for ` +
      `Windows (${path.length} characters, at most ${max}): ${path}\nUse a shorter one, such as ${join(homedir(), shorter)}`);
    fits('server', home, PATH_LIMIT.server, 'madang-server');
    if (verb === 'start') fits('Madang', repo, PATH_LIMIT.program, 'Madang');
    // Never merge the deployment overrides into local settings.
    const config = JSON.parse(plain(read(join(repo, 'wrangler.jsonc'))));
    if (verb === 'init') init(home, values, config);
    else await run(home, verb, test, config);
  } catch (error) {
    // Parser and runtime diagnostics can contain source text or bindings.
    console.error(error instanceof ServerError ? error.message :
      error.code === 'EADDRINUSE' ? 'Port already in use' : 'Unable to run server. Check dependencies, settings and folder permissions.');
    process.exitCode = 1;
  }
}

// import.meta.main needs Node.js 24.2. Without it this file would do nothing and exit 0.
if (import.meta.main === undefined) {
  console.error('Node.js 24.2 or later is required.');
  process.exitCode = 1;
} else if (import.meta.main) await launch(process.argv.slice(2));
