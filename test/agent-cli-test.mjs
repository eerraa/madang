// madang agent add|list|remove|brief (a thin wrapper over the key commands for one room) and the verbs and options
// Madang 0.3.0 retired. A small HTTP server stands in for the Worker; every child gets a temporary MADANG_HOME.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dirname, '..', 'madang.mjs');
const ROOT = 'ROOTKEY-FAKE-' + 'z'.repeat(40);
const root = mkdtempSync(join(tmpdir(), 'madang-agent-cli-'));
const home = join(root, 'client');
const keyFile = join(root, 'pc-key');
writeFileSync(keyFile, ROOT);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const future = () => new Date(Date.now() + 3600e3).toISOString();

const requests = [];
let handlers = {};
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const msg = JSON.parse(body);
    const { name, arguments: args } = msg.params;
    requests.push({ auth: req.headers.authorization, name, args });
    const key = name === 'mail_admin' ? `admin:${args.action}` : name;
    const data = handlers[key] ? handlers[key](args) : { error: 'unexpected ' + key };
    const text = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(text);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const URL_ = `http://127.0.0.1:${server.address().port}/mcp`;
test.after(() => { server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

// No session ids from the developer's shell: the CLI must not pick up a real binding.
const env = () => {
  const e = { ...process.env, MADANG_HOME: home, MADANG_URL: URL_, MADANG_KEY_FILE: keyFile, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false' };
  for (const k of ['T3CODE_THREAD_ID', 'PASEO_AGENT_ID', 'CODEX_THREAD_ID', 'ILSON_AGENT', 'MADANG_AGENT', 'MADANG_REMOTE_WORKER']) delete e[k];
  return e;
};
async function run(args, expected) {
  requests.length = 0;
  const r = await promisify(execFile)(process.execPath, [CLI, ...args], { env: env(), windowsHide: true, timeout: 30000 }).catch((e) => e);
  const code = typeof r.code === 'number' ? r.code : 0;
  assert.equal(code, expected, `${args.join(' ')} -> ${r.stdout} ${r.stderr}`);
  assert.doesNotMatch(r.stdout + r.stderr, /mdg_[a-z0-9]{8,32}_/, 'never prints a token');
  return { stdout: r.stdout, stderr: r.stderr, reqs: [...requests] };
}
const keyOnDisk = (keyId) => JSON.parse(readFileSync(join(home, 'keys', `${keyId}.json`), 'utf8'));
const issued = (a) => ({ keyId: a.keyId, label: a.label, rooms: a.rooms, expiresAt: future() });

test('agent add issues a new single-room agent key, bound on first use by default, and never prints the token', async () => {
  handlers = { 'admin:key-issue-unused': issued };
  const r = await run(['agent', 'add', 'w1', '--job', 'p/x', '--ttl', '12', '--note', 'parser', '--root'], 0);
  assert.equal(r.reqs.length, 1);
  const [{ auth, args }] = r.reqs;
  assert.equal(auth, `Bearer ${ROOT}`);
  assert.deepEqual({ ...args, keyId: undefined, tokenHash: undefined },
    { action: 'key-issue-unused', keyId: undefined, tokenHash: undefined, firstUse: true, label: 'w1', rooms: ['p/x'], kind: 'agent', ttlHours: 12, note: 'parser' });
  const receipt = JSON.parse(r.stdout);
  assert.equal(receipt.keyId, args.keyId);
  assert.deepEqual([receipt.kind, receipt.label, receipt.rooms, receipt.firstUse, receipt.bound], ['agent', 'w1', ['p/x'], true, null]);
  const k = keyOnDisk(args.keyId);
  assert.equal(sha(k.token), args.tokenHash, 'only the hash left the PC');
  assert.deepEqual([k.firstUse, k.sessions, k.rooms], [true, [], ['p/x']]);
  assert.ok(!r.stdout.includes(k.token));
});

test('agent add --bind binds the exact host id instead', async () => {
  handlers = { 'admin:key-issue-unused': issued };
  const r = await run(['agent', 'add', 'w2', '--job', 'p/x', '--bind', 't3:thread-7', '--root'], 0);
  const { args } = r.reqs[0];
  assert.equal(args.firstUse, undefined);
  const receipt = JSON.parse(r.stdout);
  assert.equal(receipt.bound, 't3:thread-7');
  assert.deepEqual(keyOnDisk(args.keyId).sessions, [sha('t3:thread-7')]);
  const binding = JSON.parse(readFileSync(join(home, 'bindings', `${sha('t3:thread-7')}.json`), 'utf8'));
  assert.deepEqual(binding, { host: 't3', id: 'thread-7', keyId: args.keyId });
});

test('agent add refuses a bad shape before any request', async () => {
  for (const argv of [['agent', 'add', 'w3', '--root'], ['agent', 'add', '--job', 'p/x', '--root'], ['agent', 'add', 'w3', '--job', 'p/*', '--root'],
    ['agent', 'add', 'w3', '--job', '../x', '--root'], ['agent', 'add', 'pc', '--job', 'p/x', '--root'], ['agent', 'add', 'w3', 'w4', '--job', 'p/x', '--root'],
    ['agent', 'add', 'w3', '--job', 'p/x', '--dot', 'dot', '--root'], ['agent', 'add', 'w3', '--job', 'p/x', '--rooms', 'q/y', '--root'],
    ['agent', 'add', 'w3', '--job', 'p/x', '--ttl', '--root'], ['agent', 'nope', '--job', 'p/x'], ['agent']]) {
    const r = await run(argv, 2);
    assert.equal(r.reqs.length, 0, argv.join(' '));
    assert.match(r.stderr, /usage: madang agent|Try madang help agent/);
  }
  const bad = await run(['agent', 'add', 'w3', '--job', 'p/x', '--bind', 'nowhere:1', '--root'], 1);
  assert.equal(bad.reqs.length, 0);
});

const KEYS = [
  { id: 'aaaa0001', kind: 'agent', label: 'w1', rooms: ['p/x'], state: 'active', expiresAt: future(), firstUse: true, bound: false },
  { id: 'aaaa0002', kind: 'agent', label: 'w9', rooms: ['p/*'], state: 'active', expiresAt: future(), note: 'wide' },
  { id: 'aaaa0003', kind: 'agent', label: 'old', rooms: ['p/x'], state: 'revoked', expiresAt: future() },
  { id: 'aaaa0004', kind: 'lead', label: 'lead1', rooms: ['p/x'], state: 'active', expiresAt: future() },
  { id: 'aaaa0005', kind: 'agent', label: 'other', rooms: ['q/y'], state: 'active', expiresAt: future() },
  { id: 'aaaa0006', kind: 'agent', label: 'pair', rooms: ['p/x'], state: 'active', expiresAt: future() },
  { id: 'aaaa0007', kind: 'agent', label: 'pair', rooms: ['p/x'], state: 'active', expiresAt: future() },
  { id: 'aaaa0008', kind: 'agent', label: 'multi', rooms: ['p/x', 'q/y'], state: 'active', expiresAt: future() },
];
// key-list pages two keys at a time and filters by label, as the server does.
function keyList(a) {
  const visible = KEYS.filter((k) => a.label === undefined || k.label === a.label);
  const start = a.afterKey ? visible.findIndex((k) => k.id === a.afterKey) + 1 : 0;
  const keys = visible.slice(start, start + 2);
  const hasMore = visible.length > start + 2;
  return { keys, hasMore, ...(hasMore ? { nextKey: keys.at(-1).id } : {}) };
}

test('agent list follows every page and shows only active agent keys covering the room', async () => {
  handlers = { 'admin:key-list': keyList };
  const r = await run(['agent', 'list', '--job', 'p/x', '--root'], 0);
  assert.equal(r.reqs.length, 4);
  assert.deepEqual(r.reqs.map((q) => q.args.afterKey ?? null), [null, 'aaaa0002', 'aaaa0004', 'aaaa0006']);
  const out = JSON.parse(r.stdout);
  assert.equal(out.job, 'p/x');
  assert.deepEqual(out.agents.map((a) => a.keyId), ['aaaa0001', 'aaaa0002', 'aaaa0006', 'aaaa0007', 'aaaa0008']);
  assert.deepEqual(out.agents[0], { keyId: 'aaaa0001', label: 'w1', rooms: ['p/x'], expiresAt: KEYS[0].expiresAt, lastUsedAt: null, firstUse: true, bound: false });
  assert.equal((await run(['agent', 'list', '--root'], 2)).reqs.length, 0);
  assert.equal((await run(['agent', 'list', 'w1', '--job', 'p/x', '--root'], 2)).reqs.length, 0);
});

test('agent remove revokes exactly one active single-room agent key and removes its local file', async () => {
  writeFileSync(join(home, 'keys', 'aaaa0001.json'), JSON.stringify({ keyId: 'aaaa0001', kind: 'agent', label: 'w1', rooms: ['p/x'], expiresAt: future() }));
  handlers = { 'admin:key-list': keyList, 'admin:key-revoke': (a) => ({ revoked: [a.keyId] }) };
  const r = await run(['agent', 'remove', 'w1', '--job', 'p/x', '--root'], 0);
  assert.deepEqual(r.reqs.map((q) => q.args), [{ action: 'key-list', label: 'w1' }, { action: 'key-revoke', keyId: 'aaaa0001' }]);
  assert.deepEqual(JSON.parse(r.stdout), { job: 'p/x', keyId: 'aaaa0001', label: 'w1', revoked: true, removedKeys: ['aaaa0001'] });
  assert.equal(existsSync(join(home, 'keys', 'aaaa0001.json')), false);
  const byKey = await run(['agent', 'remove', '--key', 'aaaa0006', '--job', 'p/x', '--root'], 0);
  assert.deepEqual(byKey.reqs.at(-1).args, { action: 'key-revoke', keyId: 'aaaa0006' });
  // A revoke the server does not confirm is an error, and keeps the local file.
  handlers['admin:key-revoke'] = () => ({ revoked: [] });
  const unconfirmed = await run(['agent', 'remove', '--key', 'aaaa0006', '--job', 'p/x', '--root'], 1);
  assert.equal(JSON.parse(unconfirmed.stdout).revoked, false);
});

test('agent remove refuses an ambiguous, wide, foreign or non-agent key and revokes nothing', async () => {
  handlers = { 'admin:key-list': keyList, 'admin:key-revoke': () => assert.fail('must not revoke') };
  for (const [argv, message] of [
    [['agent', 'remove', 'pair', '--job', 'p/x'], /names 2 active keys; remove one with --key/],
    [['agent', 'remove', 'multi', '--job', 'p/x'], /not scoped to exactly p\/x/],
    [['agent', 'remove', 'w9', '--job', 'p/x'], /not scoped to exactly p\/x/],
    [['agent', 'remove', 'other', '--job', 'p/x'], /not scoped to exactly p\/x/],
    [['agent', 'remove', '--key', 'aaaa0004', '--job', 'p/x'], /not an agent key/],
    [['agent', 'remove', '--key', 'aaaa0003', '--job', 'p/x'], /no active key aaaa0003/],
    [['agent', 'remove', 'nobody', '--job', 'p/x'], /no active key for nobody/],
  ]) {
    const r = await run([...argv, '--root'], 1);
    assert.match(r.stderr, message, argv.join(' '));
    assert.ok(r.reqs.every((q) => q.args.action === 'key-list'));
  }
  for (const argv of [['agent', 'remove', '--job', 'p/x'], ['agent', 'remove', 'w1', '--key', 'aaaa0001', '--job', 'p/x'],
    ['agent', 'remove', '--key', 'BAD', '--job', 'p/x'], ['agent', 'remove', 'w1']])
    assert.equal((await run([...argv, '--root'], 2)).reqs.length, 0, argv.join(' '));
});

test('agent brief prints a paste-ready worker brief without any token, for the CLI and for Ilson', async () => {
  handlers = { 'admin:key-issue-unused': issued };
  const added = JSON.parse((await run(['agent', 'add', 'scribe', '--job', 'docs/a', '--root'], 0)).stdout);
  const token = keyOnDisk(added.keyId).token;
  const cli = await run(['agent', 'brief', 'scribe', '--job', 'docs/a'], 0);
  assert.equal(cli.reqs.length, 0, 'a brief needs no network');
  assert.ok(!cli.stdout.includes(token) && !cli.stdout.includes(sha(token)));
  for (const part of ['"scribe"', 'room docs/a', 'madang read --as scribe --job docs/a', 'madang send --as scribe --job docs/a --to pc', added.keyId,
    'first session that uses it', 'owner_instruction', '--strict-done']) assert.ok(cli.stdout.includes(part), part);
  assert.ok(!cli.stdout.includes('madang mcp ('), 'first-use brief must not recommend madang mcp');
  const bound = JSON.parse((await run(['agent', 'add', 'boundw', '--job', 'docs/a', '--bind', 't3:thread-9', '--root'], 0)).stdout);
  const boundBrief = await run(['agent', 'brief', 'boundw', '--job', 'docs/a'], 0);
  assert.ok(boundBrief.stdout.includes('madang read --job docs/a') && !boundBrief.stdout.includes('--as boundw'));
  assert.ok(boundBrief.stdout.includes('madang mcp (mail_read') && boundBrief.stdout.includes(bound.keyId));
  const ilson = await run(['agent', 'brief', 'scribe', '--job', 'docs/a', '--via', 'ilson'], 0);
  for (const part of ['running under Ilson', 'program named madang', 'fixed argument is mail', '\n  read --job docs/a', '\n  send --job docs/a --to pc',
    '\n  status --job docs/a --instruction mN']) assert.ok(ilson.stdout.includes(part), part);
  assert.doesNotMatch(ilson.stdout, /madang mail |pass --as scribe/);
  assert.ok(!ilson.stdout.includes(token));
  const none = await run(['agent', 'brief', 'ghost', '--job', 'docs/a'], 0);
  assert.match(none.stdout, /No live key for ghost is on this PC yet/);
  for (const argv of [['agent', 'brief', 'scribe'], ['agent', 'brief', '--job', 'docs/a'], ['agent', 'brief', 'scribe', '--job', 'docs/a', '--via', 'cloud'],
    ['agent', 'brief', 'scribe', '--job', 'docs/a', '--root']])
    assert.equal((await run(argv, 2)).reqs.length, 0, argv.join(' '));
  assert.ok(readdirSync(join(home, 'keys')).length > 0);
});

test('unknown verbs and options stop locally before any request', async () => {
  for (const [code, ...argv] of [[2, 'team', 'prepare', '--job', 'p/x'], [1, 'room', 'finish', 'p/x'], [1, 'key', 'issue', '--label', 'w5', '--rooms', 'p/x', '--dot', 'dot', '--root'],
    [1, 'send', '--to', 'w1', '--kind', 'INSTRUCTION', '--job', 'p/x', '--body', 'b', '--wake', '--root'], [2, 'dot', 'role', 'dot', 'ilson', '--root']]) {
    const r = await run(argv, code);
    assert.equal(r.reqs.length, 0, argv.join(' '));
    assert.ok(r.stderr, argv.join(' '));
  }
});
