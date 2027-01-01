// mail_wait: an exception across the Durable Object wait RPC becomes a bounded MCP tool error.
// Runs the real Worker entry (src/index.ts) against a stub Durable Object, plus the classifier alone.
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { classifyWaitError, waitFailureOutcome } from '../src/mcp/wait-error.mts';
import { mcpRequest } from '../mcp-call.mjs';

const ORIGIN = 'https://mail.example.invalid';
const PC_KEY = 'k'.repeat(40);
const SECRET = 'sk-secret-room-body-7f3a';
const RESET = 'Durable Object reset because its code was updated.';

const dir = mkdtempSync(join(tmpdir(), 'madang-wait-error-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const out = join(dir, 'worker.mjs');
const runtime = {
  name: 'cloudflare-runtime',
  setup(b) {
    b.onResolve({ filter: /^cloudflare:/ }, a => ({ path: a.path, namespace: 'cf' }));
    b.onLoad({ filter: /.*/, namespace: 'cf' }, () => ({ loader: 'js', contents:
      `export const env = ${JSON.stringify({ PUBLIC_ORIGIN: ORIGIN })};
       export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
       export class WorkerEntrypoint {} export class RpcTarget {}` }));
  },
};
const bundle = await build({ entryPoints: [join(import.meta.dirname, '..', 'src', 'index.ts')], bundle: true, write: false,
  platform: 'neutral', format: 'esm', mainFields: ['module', 'main'], conditions: ['workerd', 'worker'],
  loader: { '.txt': 'text', '.html': 'text', '.css': 'text' }, external: ['node:*'], plugins: [runtime], logLevel: 'silent' });
writeFileSync(out, bundle.outputFiles[0].text);
const worker = (await import(pathToFileURL(out))).default;
// The Worker exposes this primitive on SubtleCrypto. Node ships it in node:crypto.
if (!crypto.subtle.timingSafeEqual) crypto.subtle.timingSafeEqual = timingSafeEqual;

// The only Durable Object method this test changes per case is wait.
let wait = async () => { throw new Error('wait not set'); };
const box = {
  configuredDots: async () => ['dot'],
  verifyKey: async () => null,
  wait: (...a) => wait(...a),
};
const kv = { get: async () => null, put: async () => {}, delete: async () => {}, list: async () => ({ keys: [], list_complete: true }) };
const env = { PUBLIC_ORIGIN: ORIGIN, PC_KEY, DOT_LABELS: 'dot', OAUTH_KV: kv, MAILBOX: { idFromName: n => n, get: () => box } };
const ctx = { waitUntil() {}, passThroughOnException() {} };

let id = 0;
async function callWait(args = { job: 'job-1', for: 'pc', afterSeq: 0, timeoutSeconds: 1 }) {
  const { headers, body } = mcpRequest('tools/call', { name: 'mail_wait', arguments: args }, ++id);
  const response = await worker.fetch(new Request(ORIGIN + '/mcp', {
    method: 'POST',
    headers: { ...headers, Host: new URL(ORIGIN).host, Authorization: 'Bearer ' + PC_KEY },
    body,
  }), env, ctx);
  assert.equal(response.status, 200, await response.clone().text());
  const { result, error } = await response.json();
  assert.equal(error, undefined, JSON.stringify(error));
  const { resultType, _meta, ...answer } = result;
  assert.equal(resultType, 'complete');
  return answer;
}

const warnings = [];
const warn = console.warn;
console.warn = (...a) => warnings.push(a);
after(() => { console.warn = warn; });

async function failure(thrown) {
  wait = async () => { throw thrown; };
  warnings.length = 0;
  const result = await callWait();
  assert.equal(result.isError, true);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, 'text');
  const text = result.content[0].text;
  // ChatGPT shows a script the structured part alone, and without one only {"error_code":"INVALID_ARGUMENT"}.
  assert.deepEqual(result.structuredContent, JSON.parse(text));
  assert(!text.includes(SECRET) && !text.includes('job-1'), text);
  const logged = JSON.stringify(warnings);
  assert.equal(warnings.length, 1, logged);
  assert(!logged.includes(SECRET) && !logged.includes('job-1') && !logged.includes(PC_KEY), logged);
  const [label, fields] = warnings[0];
  assert.equal(label, 'mail_wait failed');
  assert.deepEqual(Object.keys(fields).sort(), ['elapsedMs', 'reason', 'retryable']);
  assert(Number.isInteger(fields.elapsedMs) && fields.elapsedMs >= 0);
  return { text, fields };
}
const expected = data => JSON.stringify({ error: 'mailbox_wait_failed', code: -32603, data: { source: 'mailbox', ...data } });
const err = (message, props = {}) => Object.assign(new Error(message), props);

test('wrong arguments are refused with their reason in the structured part as well', async () => {
  const result = await callWait({ job: 'job-1', for: 'pc', afterSeq: 'first' });
  assert.equal(result.isError, true);
  assert.match(result.structuredContent?.error ?? '', /afterSeq/);
  assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
});

test('a reset with the exact runtime message is retryable', async () => {
  const { text, fields } = await failure(err(RESET));
  assert.equal(text, expected({ reason: 'reset', retryable: true }));
  assert.deepEqual({ ...fields, elapsedMs: 0 }, { reason: 'reset', retryable: true, elapsedMs: 0 });
});

test('the durableObjectReset flag marks a reset without the message', async () => {
  const { text } = await failure(err(SECRET, { durableObjectReset: true }));
  assert.equal(text, expected({ reason: 'reset', retryable: true }));
});

test('overloaded takes priority over reset and retryable', async () => {
  const { text, fields } = await failure(err(RESET, { overloaded: true, retryable: true, durableObjectReset: true }));
  assert.equal(text, expected({ reason: 'overloaded', retryable: false }));
  assert.equal(fields.retryable, false);
});

test('retryable=true without a reset is transient', async () => {
  const { text } = await failure(err(SECRET, { retryable: true }));
  assert.equal(text, expected({ reason: 'transient', retryable: true }));
});

test('an exception without a cause is unknown and omits retryable', async () => {
  for (const thrown of [err(SECRET), new TypeError(SECRET), SECRET, null, undefined, 42]) {
    const { text, fields } = await failure(thrown);
    assert.equal(text, expected({ reason: 'unknown' }));
    assert.equal(fields.retryable, null);
  }
});

test('explicit retryable=false is kept', async () => {
  assert.equal((await failure(err(SECRET, { retryable: false }))).text, expected({ reason: 'unknown', retryable: false }));
  assert.equal((await failure(err(RESET, { retryable: false }))).text, expected({ reason: 'reset', retryable: false }));
});

test('the reset message must match whole', async () => {
  for (const message of ['Error: ' + RESET, RESET + ' ' + SECRET, RESET.toLowerCase(), RESET.slice(0, -1)]) {
    assert.equal((await failure(err(message))).text, expected({ reason: 'unknown' }), message);
  }
});

test('the compact idle success is unchanged', async () => {
  wait = async () => ({ ok: { messages: [], nextSeq: 7, timedOut: true, release: false, gap: false, more: false, job: 'job-1' } });
  warnings.length = 0;
  const result = await callWait();
  assert.deepEqual(result, { content: [{ type: 'text', text: 'Waiting.' }],
    structuredContent: { messages: [], nextSeq: 7, timedOut: true, release: false } });
  assert.equal(warnings.length, 0);
});

test('a full success is unchanged', async () => {
  const ok = { messages: [{ seq: 3, body: SECRET }], nextSeq: 3, timedOut: false, release: false, more: false };
  wait = async () => ({ ok });
  const result = await callWait();
  assert.deepEqual(result, { content: [{ type: 'text', text: JSON.stringify(ok) }], structuredContent: ok });
});

test('a semantic refusal is unchanged and not logged', async () => {
  wait = async () => ({ error: { code: -32012, message: 'dot_role_off', data: { retryable: true } } });
  warnings.length = 0;
  const result = await callWait();
  const refusal = { error: 'dot_role_off', code: -32012, data: { retryable: true } };
  assert.deepEqual(result, { content: [{ type: 'text', text: JSON.stringify(refusal) }], structuredContent: refusal, isError: true });
  assert.equal(warnings.length, 0);
});

test('the classifier tolerates hostile error objects', () => {
  const hostile = new Proxy({}, { get() { throw new Error(SECRET); } });
  assert.deepEqual(classifyWaitError(hostile), { reason: 'unknown' });
  assert.deepEqual(classifyWaitError({ overloaded: 'true', retryable: 'yes', durableObjectReset: 1 }), { reason: 'unknown' });
  assert.deepEqual(waitFailureOutcome({ reason: 'unknown' }),
    { error: { code: -32603, message: 'mailbox_wait_failed', data: { source: 'mailbox', reason: 'unknown' } } });
});
