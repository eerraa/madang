import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  REGISTRY_FILE, PREVIEW_FILE, RETIRE_FILE, INTENT_KINDS, saveIntent, saveIntents, joinIntent, getIntent, updateIntent,
  savePreview, getPreview, findPreview, markPreviewDrifted, saveRetireTarget, getRetireTarget,
} from '../cli/dot-intents.mjs';

const ORIGIN = 'https://madang.example';
const CONTROLLER = 'c'.repeat(64);
const HASH = 'a'.repeat(64);
const homes = [];
const home = () => {
  const h = mkdtempSync(join(tmpdir(), 'madang-intents-'));
  homes.push(h);
  return h;
};
test.after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true, maxRetries: 5 }); });

function pragma(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return { app: db.prepare('PRAGMA application_id').get().application_id, version: db.prepare('PRAGMA user_version').get().user_version,
      rows: db.prepare('SELECT count(*) AS n FROM dot_intents').get().n };
  } finally { db.close(); }
}

test('a fresh home: reads create nothing, the first write creates MDDI v1', () => {
  const h = home();
  const request = randomUUID();
  assert.equal(getIntent(h, ORIGIN, CONTROLLER, request), null);
  assert.equal(existsSync(join(h, REGISTRY_FILE)), false);
  const saved = saveIntent(h, ORIGIN, { controller: CONTROLLER, request, kind: 'spawn', inputHash: HASH, state: 'pending', job: 'research/a' });
  assert.equal(saved.created, true);
  assert.equal(saved.intent.state, 'pending');
  assert.deepEqual(pragma(join(h, REGISTRY_FILE)), { app: 0x4d444449, version: 1, rows: 1 });
  // The same request again is the same intent; another input under it is a conflict (exit 2).
  assert.equal(saveIntent(h, ORIGIN, { controller: CONTROLLER, request, kind: 'spawn', inputHash: HASH, state: 'pending' }).created, false);
  assert.throws(() => saveIntent(h, ORIGIN, { controller: CONTROLLER, request, kind: 'spawn', inputHash: 'b'.repeat(64), state: 'pending' }),
    (e) => e.code === 'request_conflict' && e.exit === 2);
  const updated = updateIntent(h, ORIGIN, CONTROLLER, request, { state: 'idle', workerId: 'dw' + '1'.repeat(24) });
  assert.equal(updated.state, 'idle');
  assert.equal(getIntent(h, ORIGIN, CONTROLLER, request).state, 'idle');
  assert.equal(updateIntent(h, ORIGIN, CONTROLLER, randomUUID(), { state: 'idle' }), null);
  assert.throws(() => updateIntent(h, ORIGIN, CONTROLLER, request, { state: HASH }), { code: 'invalid_intent' });
  assert.throws(() => saveIntent(h, ORIGIN, { controller: CONTROLLER, request: 'nope', kind: 'spawn', inputHash: HASH, state: 'x' }),
    (e) => e.code === 'invalid_request' && e.exit === 2);
  assert.throws(() => saveIntent(h, ORIGIN, { controller: CONTROLLER, request: randomUUID(), kind: 'spawn', inputHash: HASH,
    state: 'pending', job: 'mdg_abcdefgh_secret' }), (e) => e.code === 'invalid_intent');
  assert.throws(() => getIntent('relative/home', ORIGIN, CONTROLLER, request), (e) => e.code === 'invalid_home');
});

test('several intents are recorded together or not at all, and those that are known come back as they were', () => {
  const h = home(), [a, b, c] = [randomUUID(), randomUUID(), randomUUID()], first = 'dw' + '1'.repeat(24);
  const row = (request, over) => ({ controller: CONTROLLER, request, kind: 'send', inputHash: HASH, state: 'pending', job: 'research/a', ...over });
  assert.deepEqual(saveIntents(h, ORIGIN, [row(a, { workerId: first }), row(b)]).map((r) => r.created), [true, true]);
  assert.throws(() => saveIntents(h, ORIGIN, [row(c), row(b, { inputHash: 'b'.repeat(64) })]), (e) => e.code === 'request_conflict');
  assert.equal(getIntent(h, ORIGIN, CONTROLLER, c), null);
  updateIntent(h, ORIGIN, CONTROLLER, a, { state: 'accepted', taskId: 'm7' });
  const again = saveIntents(h, ORIGIN, [row(a, { workerId: 'dw' + '2'.repeat(24) }), row(c)]);
  assert.deepEqual(again.map((r) => [r.created, r.intent.state, r.intent.workerId, r.intent.taskId]), [[false, 'accepted', first, 'm7'], [true, 'pending', null, null]]);
});

test('an update tells the state until then, and is always later than the one before', (t) => {
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const h = home(), request = randomUUID();
  const { intent } = saveIntent(h, ORIGIN, { controller: CONTROLLER, request, kind: 'send', inputHash: HASH, state: 'pending' });
  const first = updateIntent(h, ORIGIN, CONTROLLER, request, { state: 'applying' });
  const second = updateIntent(h, ORIGIN, CONTROLLER, request, { state: 'applying' });
  assert.deepEqual([first.was, second.was], ['pending', 'applying']);
  assert.deepEqual([first.updatedAt, second.updatedAt].map((at) => at - intent.updatedAt), [1, 2]);
  const { was, ...now } = second;
  assert.deepEqual(getIntent(h, ORIGIN, CONTROLLER, request), now);
});

test('an intent joins the last one of the same kind and input only while that is pending', (t) => {
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const h = home(), join1 = (over) => joinIntent(h, ORIGIN, { controller: CONTROLLER, request: randomUUID(), kind: 'send', inputHash: HASH, state: 'pending', ...over });
  const first = join1();
  assert.equal(first.created, true);
  assert.deepEqual(join1(), { created: false, intent: first.intent });
  for (const over of [{ kind: 'spawn' }, { inputHash: 'b'.repeat(64) }, { controller: 'd'.repeat(64) }]) assert.equal(join1(over).created, true);
  updateIntent(h, ORIGIN, CONTROLLER, first.intent.request, { state: 'refused' });
  const second = join1();
  assert.deepEqual([second.created, join1().intent.request], [true, second.intent.request]);
  // An older one that never ended does not count once a newer one has.
  updateIntent(h, ORIGIN, CONTROLLER, first.intent.request, { state: 'pending' });
  updateIntent(h, ORIGIN, CONTROLLER, second.intent.request, { state: 'accepted' });
  assert.equal(join1().created, true);
});

test('a foreign database under the journal name is refused', () => {
  const h = home();
  const db = new DatabaseSync(join(h, REGISTRY_FILE));
  db.exec('CREATE TABLE other (x); PRAGMA application_id = 7;');
  db.close();
  assert.throws(() => getIntent(h, ORIGIN, CONTROLLER, randomUUID()), (e) => e.code === 'registry_mismatch');
});

test('preview and retire guards keep their file names, owner-only mode, drift and fence', () => {
  const h = home();
  const request = randomUUID();
  assert.equal(PREVIEW_FILE, 'dot-spawn-previews.json');
  assert.equal(RETIRE_FILE, 'dot-retire-targets.json');
  assert.equal(getPreview(h, ORIGIN, CONTROLLER, request), null);
  savePreview(h, ORIGIN, CONTROLLER, { request, inputHash: HASH, bindingHash: 'binding-hash-1' });
  assert.equal(getPreview(h, ORIGIN, CONTROLLER, request).bindingHash, 'binding-hash-1');
  assert.equal(findPreview(h, ORIGIN, CONTROLLER, { inputHash: HASH }).request, request);
  assert.equal(findPreview(h, ORIGIN, 'd'.repeat(64), { inputHash: HASH }), null, 'another controller never matches');
  markPreviewDrifted(h, ORIGIN, CONTROLLER, request);
  assert.equal(getPreview(h, ORIGIN, CONTROLLER, request).drifted, true);
  const workerId = 'dw' + 'b'.repeat(24);
  saveRetireTarget(h, ORIGIN, CONTROLLER, { request, workerId, expectedState: 'busy', expectedOpId: 'op-1' });
  assert.deepEqual(Object.entries(getRetireTarget(h, ORIGIN, CONTROLLER, request)).filter(([k]) => k !== 'at'),
    [['request', request], ['workerId', workerId], ['expectedState', 'busy'], ['expectedOpId', 'op-1']]);
  assert.throws(() => saveRetireTarget(h, ORIGIN, CONTROLLER, { request, workerId, expectedState: 'idle', expectedOpId: 'op-2' }),
    { code: 'request_conflict' });
  assert.throws(() => saveRetireTarget(h, ORIGIN, CONTROLLER, { request, workerId: 'nope' }), (e) => e.code === 'invalid_intent');
  if (process.platform !== 'win32')
    for (const f of [PREVIEW_FILE, RETIRE_FILE]) assert.equal(statSync(join(h, f)).mode & 0o777, 0o600);
  writeFileSync(join(h, PREVIEW_FILE), '{"v":2}');
  assert.throws(() => getPreview(h, ORIGIN, CONTROLLER, request), (e) => e.code === 'registry_failed');
  assert.equal(pragma(join(h, REGISTRY_FILE)).rows, 0);
});

test('an intent is one of the commands there are', () => {
  assert.deepEqual([...INTENT_KINDS], ['spawn', 'send', 'answer', 'retire', 'check']);
  const h = home();
  for (const kind of ['attach', 'warm', 'seed_set'])
    assert.throws(() => saveIntent(h, ORIGIN, { controller: CONTROLLER, request: randomUUID(), kind, inputHash: HASH, state: 'pending' }),
      (e) => e.code === 'invalid_intent' && e.exit === 2);
});

test('a preview keeps its binding hash and drift, and a tampered one fails closed', () => {
  const h = home(), request = randomUUID();
  savePreview(h, ORIGIN, CONTROLLER, { request, inputHash: HASH, bindingHash: 'binding-hash-2' });
  const saved = getPreview(h, ORIGIN, CONTROLLER, request);
  assert.deepEqual({ ...saved, at: 0 }, { request, inputHash: HASH, bindingHash: 'binding-hash-2', drifted: false, at: 0 });
  assert.equal(findPreview(h, ORIGIN, CONTROLLER, { inputHash: HASH }).request, request);
  assert.throws(() => savePreview(h, ORIGIN, CONTROLLER, { request, inputHash: 'b'.repeat(64), bindingHash: 'binding-hash-3' }),
    (e) => e.code === 'request_conflict' && e.exit === 2);
  for (const over of [{ kind: 'spawn' }, { bindingHash: 'x' }, { inputHash: 'x' }])
    assert.throws(() => savePreview(h, ORIGIN, CONTROLLER, { request: randomUUID(), inputHash: HASH, bindingHash: 'binding-hash-5', ...over }),
      (e) => e.code === 'invalid_intent' && e.exit === 2, JSON.stringify(over));
  markPreviewDrifted(h, ORIGIN, CONTROLLER, request);
  assert.deepEqual({ ...getPreview(h, ORIGIN, CONTROLLER, request), at: 0 }, { ...saved, drifted: true, at: 0 });
  const file = join(h, PREVIEW_FILE), data = JSON.parse(readFileSync(file, 'utf8'));
  for (const r of Object.values(data.records)) r.bindingHash = 'x';
  writeFileSync(file, JSON.stringify(data));
  assert.throws(() => getPreview(h, ORIGIN, CONTROLLER, request), (e) => e.code === 'registry_failed');
});
