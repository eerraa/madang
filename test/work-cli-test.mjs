// madang work: the CLI side of mail_admin work-* and dot-worker-maintenance. One local HTTP server stands in for
// both the owner Host (/command/lead-lease) and the Worker (/mcp); it records every request.
// Run: node test/work-cli-test.mjs   (127.0.0.1/localhost only; temporary homes are removed at the end)

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../madang.mjs', import.meta.url));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const ROOT = `ROOTKEY-FAKE-${'r'.repeat(40)}`;
const OWNER = 'a'.repeat(64);
const THREAD = 'work-cli-lead';
const JOB = 'proj/work';
const SESSION = sha256(`t3:${THREAD}`);
const SUBJECT = sha256(JSON.stringify(['madang-auto-lead-v1', OWNER, SESSION]));
const KEY_ID = 'b'.repeat(24);
const LEAD = `mdg_${KEY_ID}_${'c'.repeat(64)}`;
const CONTROL = 'C'.repeat(43);
const ISO = (ms) => new Date(ms).toISOString();

const requests = [];
const canned = {};
// What mail_status reports: protocols (omitted when undefined) and, for statusHttp, a bare HTTP failure.
const status = { protocols: undefined, http: undefined };
let base, origin, dir;

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const json = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    let msg;
    try { msg = JSON.parse(body); } catch { return json(400, {}); }
    if (req.url === '/command/lead-lease') {
      requests.push({ path: req.url, auth: req.headers.authorization, body: msg });
      return json(200, { subject: SUBJECT, origin, kind: 'lead', rooms: [msg.job], keyId: KEY_ID, label: `auto_${KEY_ID}`,
        token: LEAD, expiresAt: ISO(Date.now() + 3600e3) });
    }
    const name = msg.params?.name, args = msg.params?.arguments ?? {};
    requests.push({ path: req.url, auth: req.headers.authorization, session: req.headers['madang-session'], name, args });
    if (name === 'mail_status') {
      if (status.http) return res.writeHead(status.http).end();
      const keyId = /^Bearer mdg_([a-z0-9]+)_/.exec(req.headers.authorization ?? '')?.[1];
      const data = { now: ISO(Date.now()), keyId, label: keyId === KEY_ID ? `auto_${KEY_ID}` : 'manual-lead', expiresAt: ISO(Date.now() + 3600e3),
        diagnosis: { job: args.job, covered: true, state: 'open', incomplete: false, outstanding: { instructions: 0, questions: 0, waiters: 0, workers: 0 } },
        ...(status.protocols && { protocols: status.protocols }) };
      return json(200, { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } });
    }
    const c = canned[args.action];
    if (c?.http) return res.writeHead(c.http).end();
    if (c?.error) return json(200, { jsonrpc: '2.0', id: msg.id,
      result: { content: [{ type: 'text', text: JSON.stringify({ error: c.error, code: c.code ?? -32012 }) }], isError: true } });
    const data = c ?? { ok: true, action: args.action };
    json(200, { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } });
  });
});

const CLEAR = ['T3CODE_THREAD_ID', 'PASEO_AGENT_ID', 'CODEX_THREAD_ID', 'MADANG_AGENT', 'ILSON_AGENT', 'MADANG_REMOTE_WORKER',
  'MADANG_URL', 'MADANG_KEY_FILE', 'MADANG_HOME', 'MADANG_HOST_HOME'];
function run(argv, { stdin, env = {}, lead = true, verb = 'work' } = {}) {
  const e = { ...process.env };
  for (const k of CLEAR) delete e[k];
  Object.assign(e, { MADANG_HOME: join(dir, lead ? 'client' : 'manual'), MADANG_HOST_HOME: join(dir, lead ? 'host' : 'nohost'),
    MADANG_URL: `${origin}/mcp`, MADANG_KEY_FILE: join(dir, 'pc-key'), T3CODE_THREAD_ID: THREAD }, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, verb, ...argv], { env: e, windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      let json = null;
      try { json = JSON.parse(out); } catch { /* checked by the caller */ }
      resolve({ code, json, out, err });
    });
    if (stdin !== undefined) child.stdin.end(stdin);
    else child.stdin.end();
  });
}
const admins = () => requests.filter((r) => r.name === 'mail_admin');
const leases = () => requests.filter((r) => r.path === '/command/lead-lease');

before(async () => {
  await new Promise((r) => server.listen(0, r));
  const { port } = server.address();
  base = `http://127.0.0.1:${port}`;
  origin = `http://localhost:${port}`;
  dir = mkdtempSync(join(tmpdir(), 'madang-work-cli-'));
  mkdirSync(join(dir, 'host'), { recursive: true });
  writeFileSync(join(dir, 'host', 'control.json'), JSON.stringify({ origin: base, control: CONTROL }));
  writeFileSync(join(dir, 'host', 'lead-trust.json'), JSON.stringify({ enabled: true, origin, owner: OWNER }));
  writeFileSync(join(dir, 'pc-key'), ROOT);
  // A manual lead key bound to the same session, without any Host lead policy.
  const manualId = 'd'.repeat(24);
  mkdirSync(join(dir, 'manual', 'keys'), { recursive: true });
  mkdirSync(join(dir, 'manual', 'bindings'), { recursive: true });
  writeFileSync(join(dir, 'manual', 'keys', `${manualId}.json`), JSON.stringify({ keyId: manualId, label: 'manual-lead', kind: 'lead',
    rooms: [JOB], sessions: [SESSION], token: `mdg_${manualId}_${'e'.repeat(64)}`, expiresAt: ISO(Date.now() + 3600e3) }));
  writeFileSync(join(dir, 'manual', 'bindings', `${sha256(`t3:${THREAD}`)}.json`), JSON.stringify({ host: 't3', id: THREAD, keyId: manualId }));
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
  requests.length = 0;
  for (const k of Object.keys(canned)) delete canned[k];
  Object.assign(status, { protocols: undefined, http: undefined });
});

const ASSIGN = { assigneeKind: 'local_agent', assigneeId: 'sub1', body: 'Check the parser.', maxExternalRuns: 2,
  deadlineAt: 1900000000000, materialIds: ['m3'], readOnly: true };

test('the stdin field list matches src/work/input.ts', async () => {
  // Evaluate the real schema: only its top-level keys count, never the keys inside nested objects (limits).
  const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('../src/work/input.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' });
  const { workInput, workFields } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
  const server = new Set(Object.keys(workInput.shape).filter((k) => !['action', 'job', 'request'].includes(k)));
  assert.ok(Object.keys(workFields).every((k) => server.has(k)));
  for (const nested of ['followUps', 'checks', 'reviews', 'v', 'model', 'effort', 'scope', 'version', 'parts', 'kind', 'text'])
    assert.ok(!server.has(nested), nested);
  const text = readFileSync(fileURLToPath(new URL('../cli/work.mjs', import.meta.url)), 'utf8');
  const list = text.slice(text.indexOf('const WORK_FIELDS = new Set(['), text.indexOf(']);', text.indexOf('const WORK_FIELDS')));
  const client = new Set([...list.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]));
  assert.ok(server.size > 30);
  assert.deepEqual([...server].filter((k) => !client.has(k)), []);
  assert.deepEqual([...client].filter((k) => !server.has(k)), []);
});

test('lead summary and read take the automatic single-room lease and call mail_admin directly', async () => {
  let r = await run(['summary', '--job', JOB, '--limit', '5', '--state', 'pending_review']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(r.json, { ok: true, action: 'work-summary' });
  assert.equal(leases().length, 1);
  assert.equal(leases()[0].auth, `Bearer ${CONTROL}`);
  assert.equal(leases()[0].body.job, JOB);
  assert.equal(leases()[0].body.session, SESSION);
  assert.deepEqual(admins().map((x) => x.args), [{ action: 'work-summary', job: JOB, limit: 5, state: 'pending_review' }]);
  assert.equal(admins()[0].auth, `Bearer ${LEAD}`);
  assert.equal(admins()[0].session, SUBJECT);
  assert.ok(requests.every((x) => x.path !== '/command/dot-worker'));
  requests.length = 0;
  r = await run(['read', '--job', JOB, '--run', 'run_1', '--after', '3', '--max-bytes', '4096']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(admins().map((x) => x.args), [{ action: 'work-read', job: JOB, runId: 'run_1', afterSeq: 3, maxBytes: 4096 }]);
  assert.ok(!requests.some((x) => String(x.auth).includes(ROOT)));
});

test('lead writes send job and request from the command line and the rest from one stdin object', async () => {
  const request = 'req-assign-0001';
  const r = await run(['assign', '--job', JOB, '--request', request], { stdin: `\uFEFF${JSON.stringify(ASSIGN)}` });
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(admins().map((x) => x.args), [{ action: 'work-assign', ...ASSIGN, job: JOB, request }]);
  assert.equal(admins()[0].auth, `Bearer ${LEAD}`);
  for (const [sub, input] of [['answer', { runId: 'run_1', replyTo: 'm9', body: 'Yes.' }],
    ['resume', { runId: 'run_1', expectedPrevAttemptId: 'att_1', mode: 'confirmed' }],
    ['accept', { runId: 'run_1', attemptId: 'att_1', resultId: 'm12' }],
    ['withdraw', { runId: 'run_1', cascade: true }],
    ['replace-submission', { runId: 'run_1', attemptId: 'att_1', resultId: 'm12', expectedSubmissionId: 'sub_1' }]]) {
    requests.length = 0;
    const out = await run([sub, '--job', JOB, '--request', `req-${sub}-01`], { stdin: JSON.stringify(input) });
    assert.equal(out.code, 0, sub + out.out + out.err);
    assert.deepEqual(admins().map((x) => x.args), [{ action: `work-${sub}`, ...input, job: JOB, request: `req-${sub}-01` }], sub);
  }
});

test('stdin cannot carry the action, room, request, grants, subject or keys, and nothing is sent', async () => {
  for (const field of ['action', 'job', 'request', 'grants', 'subject', 'controllerId', 'keyId', 'token', 'priorKeyId',
    'session', 'verification', '__proto__']) {
    const stdin = field === '__proto__' ? '{"__proto__":{"x":1},"runId":"run_1"}' : JSON.stringify({ runId: 'run_1', [field]: 'x' });
    const r = await run(['withdraw', '--job', JOB, '--request', 'req-bypass-01'], { stdin });
    assert.equal(r.code, 2, field);
    assert.equal(r.json.error, 'usage', field);
  }
  const korean = [Buffer.from('{"runId":"'), Buffer.from([0xc7, 0xd1]), Buffer.from('"}')];    // CP949
  for (const stdin of [Buffer.concat(korean), Buffer.from('\uFEFF{"runId":"a"}', 'utf16le'), '', 'not json', '[]', 'null', '{"runId":"a"}{"runId":"b"}', JSON.stringify({ body: 'x'.repeat(300 * 1024) })]) {
    const r = await run(['withdraw', '--job', JOB, '--request', 'req-bypass-02'], { stdin });
    assert.equal(r.code, 2, stdin.slice(0, 20));
  }
  assert.equal(requests.length, 0);
});

test('a write needs an explicit valid request; options are exact', async () => {
  for (const argv of [['assign', '--job', JOB], ['assign', '--job', JOB, '--request', 'short'], ['assign', '--job', JOB, '--request'],
    ['assign', '--request', 'req-nojob-001'], ['assign', '--job', JOB, '--job', 'other', '--request', 'req-twice-001'],
    ['assign', '--job', JOB, '--request', 'req-as-0001', '--as', 'sub1'], ['assign', '--job', JOB, '--request', 'req-x-0001', '--subject', 'x'],
    ['summary'], ['summary', '--job', JOB, '--limit', '0'], ['read', '--job', JOB], ['spawn', '--job', JOB], ['summary', 'extra', '--job', JOB]]) {
    const r = await run(argv, { stdin: JSON.stringify({ runId: 'run_1' }) });
    assert.equal(r.code, 2, argv.join(' '));
    assert.equal(r.json.error, 'usage', argv.join(' '));
  }
  assert.equal(requests.length, 0);
});

test('record-loss and maintenance are root only; root never takes a lease', async () => {
  for (const argv of [['record-loss', '--job', JOB, '--request', 'req-loss-0001'], ['maintenance', '--paused', 'true']]) {
    const r = await run(argv, { stdin: JSON.stringify({ runId: 'run_1', attemptId: 'att_1', firstSeq: 3, lastSeq: 5 }) });
    assert.equal(r.code, 2, argv[0]);
  }
  assert.equal(requests.length, 0);
  const loss = { runId: 'run_1', attemptId: 'att_1', firstSeq: 3, lastSeq: 5 };
  let r = await run(['record-loss', '--job', JOB, '--request', 'req-loss-0001', '--root'], { stdin: JSON.stringify(loss) });
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(admins().map((x) => x.args), [{ action: 'work-record-loss', ...loss, job: JOB, request: 'req-loss-0001' }]);
  assert.equal(admins()[0].auth, `Bearer ${ROOT}`);
  assert.equal(admins()[0].session, undefined);
  assert.equal(leases().length, 0);
  requests.length = 0;
  r = await run(['maintenance', '--root']);
  assert.equal(r.code, 0, r.out + r.err);
  r = await run(['maintenance', '--root', '--paused', 'true']);
  r = await run(['maintenance', '--root', '--attempt', 'att_1', '--effect-review', ' Checked the host log. ']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(admins().map((x) => x.args), [{ action: 'dot-worker-maintenance' }, { action: 'dot-worker-maintenance', paused: true },
    { action: 'dot-worker-maintenance', attemptId: 'att_1', effectReview: 'Checked the host log.' }]);
  requests.length = 0;
  for (const argv of [['maintenance', '--root', '--paused', 'yes'], ['maintenance', '--root', '--attempt', 'att_1'],
    ['maintenance', '--root', '--paused', 'true', '--attempt', 'att_1', '--effect-review', 'Checked the host log.'],
    ['maintenance', '--root', '--job', JOB]]) assert.equal((await run(argv)).code, 2, argv.join(' '));
  r = await run(['summary', '--job', JOB, '--root']);
  assert.equal(r.code, 0);
  assert.equal(leases().length, 0);
  assert.equal(admins()[0].auth, `Bearer ${ROOT}`);
});

test('a manual lead key, an agent, ilson and remote workers cannot use work', async () => {
  let r = await run(['summary', '--job', JOB], { lead: false });
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'lead_required');
  assert.match(r.json.hint, /asks the owner to end that key/);
  assert.equal(admins().length, 0);
  for (const env of [{ MADANG_AGENT: 'sub1' }, { ILSON_AGENT: 'x/y' }, { MADANG_REMOTE_WORKER: '1' }, { T3CODE_THREAD_ID: undefined }]) {
    requests.length = 0;
    r = await run(['withdraw', '--job', JOB, '--request', 'req-env-0001'], { env, stdin: '{"runId":"run_1"}' });
    assert.equal(r.code, 1, JSON.stringify(env));
    assert.equal(admins().length, 0, JSON.stringify(env));
  }
  r = await run(['summary', '--job', JOB, '--root'], { env: { MADANG_REMOTE_WORKER: '1' } });
  assert.equal(r.code, 1);
  assert.equal(admins().length, 0);
});

test('refusals keep their code, lost replies tell the caller to retry the same request', async () => {
  canned['work-assign'] = { error: 'request_conflict', code: -32009 };
  let r = await run(['assign', '--job', JOB, '--request', 'req-conflict-1'], { stdin: JSON.stringify(ASSIGN) });
  assert.equal(r.code, 2);
  assert.deepEqual(r.json, { ok: false, error: 'request_conflict', request: 'req-conflict-1' });
  canned['work-accept'] = { error: 'worker_lease_required' };
  r = await run(['accept', '--job', JOB, '--request', 'req-refused-1'], { stdin: '{"runId":"run_1","attemptId":"a","resultId":"m1"}' });
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'worker_lease_required');
  canned['work-withdraw'] = { http: 502 };
  r = await run(['withdraw', '--job', JOB, '--request', 'req-lost-0001'], { stdin: '{"runId":"run_1"}' });
  assert.equal(r.code, 4);
  assert.deepEqual(r.json, { ok: false, error: 'outcome_unknown', next: 'retry_same_request', request: 'req-lost-0001' });
  canned['work-summary'] = { http: 503 };
  r = await run(['summary', '--job', JOB]);
  assert.equal(r.code, 4);
  assert.equal(r.json.next, 'retry');
  assert.ok(!r.out.includes(LEAD) && !r.out.includes(ROOT) && !r.err.includes(LEAD));
});

test('a session that gets no key, and a server that refuses for now, are told with what to do', async () => {
  const { LEAD_HINT } = await import('../cli/lead-auto.mjs');
  const off = join(dir, 'off'), summary = ['summary', '--job', JOB];
  mkdirSync(off);
  writeFileSync(join(off, 'lead-trust.json'), JSON.stringify({ enabled: false, origin, owner: OWNER }));
  const told = async (error, env) => {
    const r = await run(summary, { env });
    assert.deepEqual([r.code, r.json], [1, { ok: false, error, hint: LEAD_HINT[error] }]);
  };
  await told('lead_keys_off', { MADANG_HOST_HOME: off });
  status.http = 429;
  await told('server_busy');
  status.http = undefined;
  canned['work-summary'] = { http: 429 };
  await told('server_busy');
});

test('doctor reports the known protocols only', async () => {
  status.protocols = { dotWorkers: 4, threadSessions: 3, dotExtra: 1 };
  let r = await run(['--job', JOB], { verb: 'doctor' });
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(r.json.protocols, { dotWorkers: 4 });
  status.protocols = { dotWorkers: '4' };
  r = await run(['--job', JOB], { verb: 'doctor' });
  assert.equal(r.json.protocols, undefined);
  assert.equal(admins().length, 0);
});
