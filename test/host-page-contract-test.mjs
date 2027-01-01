// This PC settings is served by the Host it talks to (host/main.mjs reads host/ui beside itself), so the page never
// meets an older or newer Host and carries no fallback for one. What it relies on instead is checked here: every status
// field is always there, and every operation it calls exists.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OPERATIONS} from '../host/control.mjs';
import {listen} from '../host/main.mjs';
import {pageModules} from './page-modules.mjs';

const root = join(import.meta.dirname, '..');
const read = path => readFileSync(join(root, path), 'utf8');

test('status always carries what the page reads without asking whether it is there', async t => {
  for (const configured of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'madang-page-'));
    // Port 1 answers nobody; the Host stays offline and nothing leaves this PC.
    if (configured) writeFileSync(join(dir, 'host.json'), JSON.stringify({origin: 'https://127.0.0.1:1', hostId: 'offline', name: 'Fixture', providers: [], roots: [],
      permission: 'read', userProviders: false, pcWorkspace: false, discoverGit: false}));
    const host = await listen(dir, () => {});
    t.after(async () => { await host.stop(); rmSync(dir, {recursive: true, force: true, maxRetries: 4}); });
    const link = new URL(host.link()), headers = {Origin: link.origin};
    const {session} = await (await fetch(link.origin + '/local/exchange', {method: 'POST', body: '{}',
      headers: {...headers, 'Content-Type': 'application/json', Authorization: 'Bearer ' + link.hash.slice('#local='.length)}})).json();
    const status = await (await fetch(link.origin + '/local/status', {headers: {...headers, Authorization: 'Bearer ' + session}})).json();
    assert.equal(status.configured, configured);
    assert.equal(status.permission, 'read');
    for (const key of ['pcWorkspace', 'discoverGit', 'autoStart', 'dotWorkersAvailable', 'dotStatusAvailable', 'localOperationsAvailable'])
      assert.equal(typeof status[key], 'boolean', key);
    for (const tool of ['codex', 'claude', 'agy', 'pi']) {
      assert.ok(status.providerLevels[tool].length > 1, tool);
      assert.equal(typeof status.defaultHomes[tool], 'string', tool);
    }
    assert.equal(status.cloudLoginWindow, true);
    assert.equal(status.hostControl.stop, true);
    assert.equal(typeof status.hostControl.restart, 'boolean');
    assert.ok(status.programDir && status.hostDataDir);
    for (const key of ['port', 'active', 'attempted']) assert.ok(Number.isInteger(status.settingsPort[key]), key);
  }
});

test('one table names every operation with its rules', () => {
  const control = read('host/control.mjs');
  const handled = [...control.slice(control.indexOf('async function action(op')).matchAll(/case '([a-z-]+)'/g)].map(m => m[1]);
  assert.deepEqual(Object.keys(OPERATIONS).sort(), handled.sort());
  // Deliberate lists: what may run beside a change, and what ends with the page. Everything else runs alone, to its end.
  const having = rule => Object.keys(OPERATIONS).filter(op => OPERATIONS[op][rule]).sort();
  assert.deepEqual(having('beside'), ['archive-status', 'detect', 'dot-look', 'dot-status', 'dot-workers', 'draft', 'folder', 'instructions', 'keys-list', 'lead-policy', 'models', 'owner-status', 'security', 'skills', 'status']);
  assert.deepEqual(having('cancel'), ['archive-status', 'browse', 'cloud-login', 'cloud-workers', 'dot-status', 'dot-workers', 'keys-list', 'status']);
  // The key list opens while a change runs: only a change needs a revision.
  assert.equal(OPERATIONS['lead-policy'].beside({origin: 'x'}), true);
  assert.equal(OPERATIONS['lead-policy'].beside({origin: 'x', revision: 'r1', enabled: true}), false);
  assert.equal(OPERATIONS.security.beside({}), true);
  assert.equal(OPERATIONS.security.beside({action: 'lock'}), false);
  // Reading who looks at a Dot's results may run beside a change; choosing it may not.
  assert.equal(OPERATIONS['dot-look'].beside({origin: 'x', dot: 'dot1'}), true);
  assert.equal(OPERATIONS['dot-look'].beside({origin: 'x', dot: 'dot1', look: 'off'}), false);
});

test('nothing under /local/ answers a request that came through a proxy', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'madang-page-'));
  const host = await listen(dir, () => {});
  t.after(async () => { await host.stop(); rmSync(dir, {recursive: true, force: true, maxRetries: 4}); });
  const link = new URL(host.link()), ticket = link.hash.slice('#local='.length);
  const call = (op, token, headers = {}) => fetch(link.origin + '/local/' + op, {method: op === 'status' ? 'GET' : 'POST', body: op === 'status' ? undefined : '{}',
    headers: {Origin: link.origin, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...headers}});
  const proxied = {'X-Forwarded-For': '127.0.0.1'};
  // The one-use ticket is not spent by a refused exchange.
  assert.equal((await call('exchange', ticket, proxied)).status, 403);
  const {session} = await (await call('exchange', ticket)).json();
  assert.equal((await call('status', session)).status, 200);
  for (const op of [...Object.keys(OPERATIONS), 'host', 'language', 'settings-port', 'ilson-connect'])
    assert.equal((await call(op, session, proxied)).status, 403, op);
  for (const header of ['Forwarded', 'X-Forwarded-Host', 'CF-Connecting-IP'])
    assert.equal((await call('key-revoke', session, {[header]: 'x'})).status, 403, header);
  // The session itself is still good.
  assert.equal((await call('status', session)).status, 200);
});

test('an address that leads here from outside gets nothing, not even the page', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'madang-page-'));
  const host = await listen(dir, () => {});
  t.after(async () => { await host.stop(); rmSync(dir, {recursive: true, force: true, maxRetries: 4}); });
  const {port} = new URL(host.link());
  const status = (path, Host) => new Promise((resolve, reject) => {
    request({host: '127.0.0.1', port, path, headers: {Host}}, r => { r.resume(); resolve(r.statusCode); }).on('error', reject).end();
  });
  assert.equal(await status('/', '127.0.0.1:' + port), 200);
  for (const name of ['pc.example.ts.net', 'pc.example.ts.net:' + port, 'madang.example.com', 'localhost:' + port])
    for (const path of ['/', '/local/status', '/command/status']) assert.equal(await status(path, name), 403, name + path);
});

const known = new Set([...Object.keys(OPERATIONS), ...[...read('host/main.mjs').matchAll(/op==='([a-z-]+)'/g)].map(m => m[1])]);
const scripts = readdirSync(join(root, 'host/ui'), {recursive: true}).filter(f => f.endsWith('.js')).map(f => 'host/ui/' + f.replaceAll('\\', '/'));

test('the Host knows every operation the page calls', () => {
  const called = new Set();
  for (const file of scripts)
    for (const [, op] of read(file).matchAll(/\b(?:api|\w*[cC]hange\w*)\((?:\w+, )?'([a-z-]+)'/g)) called.add(op);
  assert.ok(called.size > 25, [...called].join());
  assert.deepEqual([...called].filter(op => !known.has(op)), []);
});

// Every change goes through change() (host/ui/core/api.js), which sends only what the owner was shown and says so when it is not known
// whether it was done. A tab that asked the Host by another way would have none of that.
test('nothing reaches the Host past core/api.js', () => {
  const asks = /\bmadangLocal\b|\bfetch\(|XMLHttpRequest|sendBeacon/;
  // The boot only looks whether there is a way to ask at all.
  const line = l => l.replace(/^\s*\/\/.*/, '').replace("typeof window.madangLocal !== 'function'", '');
  for (const file of [...scripts, 'src/console/language.js.txt'])
    if (!['host/ui/core/api.js', 'host/ui/local.js'].includes(file))
      assert.deepEqual(read(file).split('\n').map(line).filter(l => asks.test(l)), [], file);
});

test('api() only reads: a change asked for by it is not sent, and neither is what nobody has said to be a read', async t => {
  const sent = [], page = pageModules(t, async (op, body) => { sent.push([op, body]); return {}; }), {api} = await page('core/api.js');
  const origin = 'https://owner.example';
  const reads = {status: {}, 'dot-status': {}, 'dot-workers': {origin}, 'keys-list': {origin}, 'archive-status': {origin}, 'owner-status': {origin}, 'cloud-workers': {accountId: 'a'},
    skills: {}, models: {provider: {}}, detect: {}, instructions: {}, folder: {path: 'D:/one'}, browse: {kind: 'folder'}, check: {},
    security: {action: 'accept-status'}, 'dot-look': {origin, dot: 'dot'}, 'lead-policy': {origin}, browsers: {}, 'ilson-connect': {}};
  for (const [op, body] of [...Object.entries(reads), ['security', {}]]) {
    await api(op, body);
    assert.deepEqual(sent.splice(0), [[op, body]]);
  }
  // What is asked for by the same name to change something.
  const changes = {security: {action: 'approve', id: 'q1'}, 'dot-look': {origin, dot: 'dot', look: 'off'}, 'lead-policy': {origin, revision: 'r1', enabled: true},
    browsers: {forget: true}, 'ilson-connect': {open: true}};
  for (const op of [...known, 'something-new'].filter(op => !reads[op])) changes[op] = {};
  assert.ok(Object.keys(changes).length > 25);
  for (const [op, body] of Object.entries(changes)) await assert.rejects(api(op, body), /goes through change/, op);
  assert.deepEqual(sent, []);
});
