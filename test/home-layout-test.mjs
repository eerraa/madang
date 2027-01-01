// Portable data layout under a disposable user home. Never reads or writes the
// real ~/.madang: every child gets its own HOME, USERPROFILE and LOCALAPPDATA.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..');
const server = join(repo, 'server.mjs');
const windows = process.platform === 'win32';
const link = (target, path) => symlinkSync(target, path, windows ? 'junction' : 'dir');
const read = path => readFileSync(path, 'utf8').trim();

function world(t) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'madang-layout-')));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const user = join(base, 'user'), local = join(base, 'local'), outside = join(base, 'outside');
  for (const dir of [user, local, outside]) mkdirSync(dir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(MADANG_|CLOUDFLARE_|T3CODE_|PASEO_|CODEX_THREAD_ID$|ILSON_AGENT$|XDG_)/i.test(key)));
  Object.assign(env, { HOME: user, USERPROFILE: user, LOCALAPPDATA: local });
  const root = join(user, '.madang');
  const node = (args, extra = {}) => spawnSync(process.execPath, args, {
    env: { ...env, ...extra }, encoding: 'utf8', timeout: 20000, windowsHide: true });
  const run = (args, extra) => node([server, ...args], extra);
  return { base, user, local, outside, root, env, run, node };
}

const tree = dir => existsSync(dir) ? readdirSync(dir, { recursive: true }).sort() : null;

function refused(w, args, pattern, extra) {
  const before = [tree(w.user), tree(w.local), tree(w.outside)];
  const result = w.run(args, extra);
  assert.equal(result.status, 1, args.join(' ') + ': ' + result.stdout);
  assert.match(result.stderr, pattern);
  assert.deepEqual([tree(w.user), tree(w.local), tree(w.outside)], before, 'nothing created for ' + args.join(' '));
}

test('default server home is ~/.madang/server and init writes nowhere else', t => {
  const w = world(t);
  const first = w.run(['init', '--port', '18787']);
  assert.equal(first.status, 0, first.stderr);
  const home = join(w.root, 'server');
  assert.deepEqual(readdirSync(home).sort(), ['secrets.json', 'settings.json', 'storage']);
  assert.deepEqual(readdirSync(w.local), []);
  assert.match(w.run(['init']).stderr, /Need a new directory/);
  const status = w.run(['status']);
  assert.equal(status.status, 1);
  assert.match(status.stdout, /^stopped http:\/\/127\.0\.0\.1:18787/);
  assert.equal(status.stderr, '');
});

test('server homes inside ~/.madang are limited to the server and Managed Host folders', t => {
  const w = world(t);
  const pattern = /Choose a server folder outside/;
  for (const dir of [w.root, join(w.root, 'other'), join(w.root, 'client'), join(w.root, 'host'),
    join(w.root, 'server', 'nested'), join(w.root, 'host', 'local', 'nested'), join(w.root, 'host', 'other'), w.user])
    refused(w, ['init', '--home', dir], pattern);
  refused(w, ['init'], pattern, { MADANG_SERVER_HOME: join(w.root, 'keys') });
  refused(w, ['status', '--home', w.root], pattern);
  const host = join(w.root, 'host', 'local');
  const managed = w.run(['init', '--home', host, '--port', '18788', '--public-origin', 'http://localhost:18788']);
  assert.equal(managed.status, 0, managed.stderr);
  assert(existsSync(join(host, 'settings.json')) && !existsSync(join(w.root, 'server')));
  const custom = join(w.outside, 'custom-server');
  const separate = w.run(['init', '--home', custom], { MADANG_SERVER_HOME: join(w.outside, 'ignored') });
  assert.equal(separate.status, 0, separate.stderr);
  assert(existsSync(join(custom, 'settings.json')) && !existsSync(join(w.outside, 'ignored')));
  const env = join(w.outside, 'env-server');
  assert.equal(w.run(['init'], { MADANG_SERVER_HOME: env }).status, 0);
  assert(existsSync(join(env, 'secrets.json')));
});

test('links and aliases cannot reach into or out of ~/.madang', t => {
  const w = world(t);
  mkdirSync(w.root);
  const pattern = /Choose a server folder outside/;
  const alias = join(w.outside, 'alias');
  link(w.root, alias);
  refused(w, ['init', '--home', join(alias, 'server')], pattern);
  refused(w, ['init', '--home', join(alias, 'other')], pattern);
  refused(w, ['init', '--home', join(w.outside, 'x'), '--client-home', join(alias, 'client')], /Choose a client folder outside/);
  const elsewhere = join(w.outside, 'elsewhere');
  mkdirSync(elsewhere);
  link(elsewhere, join(w.root, 'server'));
  refused(w, ['status'], pattern);
  refused(w, ['init', '--home', join(w.root, 'server')], pattern);
  rmSync(join(w.root, 'server'));
  rmSync(w.root, { recursive: true });
  const moved = join(w.outside, 'moved');
  mkdirSync(moved);
  link(moved, w.root);
  refused(w, ['init', '--home', join(w.root, 'server')], pattern);
  assert.deepEqual(readdirSync(moved), []);
});

test('init writes a client only to ~/.madang/client or a separate folder', t => {
  const w = world(t);
  const pattern = /Choose a client folder outside/;
  const srv = join(w.outside, 'server');
  for (const dir of [w.root, join(w.root, 'keys'), join(w.root, 'server'), join(w.root, 'client', 'nested'), w.user])
    refused(w, ['init', '--home', srv, '--client-home', dir], pattern);
  refused(w, ['init', '--home', srv, '--client-home', join(srv, 'client')], /separate/);
  refused(w, ['init', '--home', join(w.outside, 'c', 'server'), '--client-home', join(w.outside, 'c')], /separate/);
  refused(w, ['init', '--home', join(w.outside, 'mine', 'server')], /separate/, { MADANG_HOME: join(w.outside, 'mine') });
  const client = join(w.root, 'client');
  const done = w.run(['init', '--home', srv, '--port', '18789', '--client-home', client]);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(read(join(client, 'url')), 'http://127.0.0.1:18789/mcp');
  assert.equal(read(join(client, 'pc-key')), JSON.parse(read(join(srv, 'secrets.json'))).PC_KEY);
  const own = w.run(['init', '--home', join(w.outside, 'own-server'), '--client-home', join(w.outside, 'own-client')]);
  assert.equal(own.status, 0, own.stderr);
});

async function capture(t) {
  const seen = [];
  const listener = createServer((req, res) => {
    seen.push({ path: req.url, auth: req.headers.authorization });
    req.resume();
    res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"fixture"}');
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => listener.close());
  return { url: 'http://127.0.0.1:' + listener.address().port + '/mcp', seen };
}

function spawnNode(args, env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });
    child.stdout.resume();
    child.on('close', code => resolve({ code, stderr }));
  });
}

test('the CLI and console admin read the shared client home', async t => {
  const w = world(t);
  const { url, seen } = await capture(t);
  const client = join(w.root, 'client');
  const write = (dir, key) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'url'), url + '\n');
    writeFileSync(join(dir, 'pc-key'), key + '\n');
  };
  const used = async (extra = {}) => {
    seen.length = 0;
    const env = { ...w.env, ...extra };
    await spawnNode([join(repo, 'madang.mjs'), 'status', '--root'], env);
    await spawnNode([join(repo, 'console-admin.mjs'), 'revoke'], env);
    assert.deepEqual(seen.map(r => r.path), ['/mcp', '/console/admin']);
    return [...new Set(seen.map(r => r.auth))];
  };
  write(client, 'client-key');
  assert.deepEqual(await used(), ['Bearer client-key']);
  const chosen = join(w.outside, 'chosen');
  write(chosen, 'chosen-key');
  assert.deepEqual(await used({ MADANG_HOME: chosen }), ['Bearer chosen-key']);
  rmSync(w.root, { recursive: true });
  write(client, 'only-client');
  assert.deepEqual(await used(), ['Bearer only-client']);
  assert.deepEqual(readdirSync(w.root), ['client']);
});
