// Manual lead keys after the end of their work: lead-return, lead-transition and lead-lease priorKeyId,
// against a real disposable Worker. Synthetic subjects, keys and rooms only.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fixture } from './server-fixture.mjs';
import { mcpRequest } from '../mcp-call.mjs';

const origin = 'https://transition.example.invalid';
const hex = n => randomBytes(n).toString('hex');
const sha = s => createHash('sha256').update(s).digest('hex');
let count = 0;
const pass = label => console.log('PASS', ++count, label);

// A manual key as madang key issue makes it: 16 hex digits and a random token; only the hash goes to the server.
function manual(bytes = 8) {
  const keyId = hex(bytes);
  const token = `mdg_${keyId}_${randomBytes(32).toString('base64url')}`;
  return { keyId, token, tokenHash: sha(token) };
}
function generation(subject, job, n) {
  const keyId = sha('id:' + subject + job + n).slice(0, 24);
  const token = 'mdg_' + keyId + '_' + Buffer.from(sha('token:' + subject + job + n), 'hex').toString('base64url');
  return { keyId, token, tokenHash: sha(token) };
}
const f = await fixture();
try {
  f.initDisposable(origin);
  await f.start({ test: true });
  const { PC_KEY: root } = JSON.parse(readFileSync(f.home + '/secrets.json'));
  async function call(key, name, args = {}, session) {
    const { headers, body } = mcpRequest('tools/call', { name, arguments: args });
    const res = await fetch(f.base + '/mcp', {
      method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + key, ...(session ? { 'Madang-Session': session } : {}) }, body,
    });
    if (res.status !== 200) return { status: res.status, text: await res.text() };
    const { result, error } = await res.json();
    if (error) return { status: 200, rpcError: error };
    const text = result.content[0].text;
    return result.isError ? { status: 200, error: JSON.parse(text), text } : { status: 200, ok: result.structuredContent, text };
  }
  const admin = (action, args = {}, key = root) => call(key, 'mail_admin', { action, ...args });
  const ok = async (action, args, key) => {
    const r = await admin(action, args, key);
    assert(r.ok, action + ' ' + JSON.stringify(r).slice(0, 300));
    return r.ok;
  };
  const fails = async (code, action, args, key) => {
    const r = await admin(action, args, key);
    assert(r.error, `${action}: expected an error: ` + JSON.stringify(r).slice(0, 300));
    assert.equal(r.error.code, code, r.error.error);
    return r.error;
  };
  const issue = (k, label, extra = {}) => ok('key-issue', { kind: 'lead', label, rooms: [A], keyId: k.keyId, tokenHash: k.tokenHash, ...extra });
  const state = async (k, subject) => (await ok('lead-transition', { keyId: k.keyId ?? k, subject })).state;
  const lease = (subject, g, prior, job = A) => admin('lead-lease', { job, subject, keyId: g.keyId, tokenHash: g.tokenHash, ...(prior ? { priorKeyId: prior.keyId } : {}) });
  const leaseOk = async (...a) => { const r = await lease(...a); assert(r.ok, JSON.stringify(r).slice(0, 300)); return r.ok; };
  const leaseRefused = async (priorState, ...a) => {
    const r = await lease(...a);
    assert(r.error, JSON.stringify(r).slice(0, 300));
    assert.equal(r.error.code, -32012);
    if (priorState) assert.equal(r.error.error, 'the previous lead key of this session is ' + priorState);
    return r.error;
  };
  const authFails = async k => assert.notEqual((await call(k.token, 'mail_status', { job: A })).status, 200);

  const [A, B] = ['transition/a', 'transition/b'];
  for (const job of [A, B]) await ok('room-register', { job });
  const [S0, S1, S2, S3, S4, S5, S6] = Array.from({ length: 7 }, () => hex(32));

  // ---------- revoked, replaced, expired and cleaned keys ----------
  const revoked = manual(), stillLive = manual(), willExpire = manual(), replaced = manual(), replacement = manual(), gone = manual();
  const worker = manual();
  await issue(revoked, 'revoked-lead');
  await issue(stillLive, 'live-lead');
  await issue(willExpire, 'expiring-lead', { ttlHours: 1 });
  await issue(replaced, 'replaced-lead');
  await issue(replacement, 'replaced-lead');
  await issue(gone, 'gone-lead');
  await ok('key-issue', { label: 'worker-a', rooms: [A], keyId: worker.keyId, tokenHash: worker.tokenHash });
  await ok('key-revoke', { keyId: revoked.keyId });
  await ok('key-revoke', { keyId: gone.keyId });
  await ok('key-revoke', { keyId: worker.keyId });
  const g0 = generation(S0, A, 1);
  await leaseOk(S0, g0);
  await ok('key-revoke', { keyId: g0.keyId }); // a revoked lease is never a manual lead
  await ok('dev-age', { label: 'expiring-lead', days: 1 });
  await ok('dev-age', { label: 'gone-lead', days: 40 });
  await ok('room-list', {}); // runs the due cleanup: the key row of gone-lead is removed

  assert.deepEqual(await ok('lead-transition', { keyId: revoked.keyId, subject: S1 }), { state: 'revoked', label: 'revoked-lead' });
  assert.equal(await state(replaced, S1), 'revoked');
  assert.equal(await state(gone, S1), 'revoked');
  assert.equal(await state(stillLive, S1), 'active');
  assert.equal(await state(replacement, S1), 'active');
  assert.equal(await state(willExpire, S1), 'expired');
  assert.deepEqual(await ok('lead-transition', { keyId: worker.keyId, subject: S1 }), { state: 'worker', label: 'worker-a' });
  assert.deepEqual(await ok('lead-transition', { keyId: g0.keyId, subject: S0 }), { state: 'blocked' }); // key-revoke of a lease blocks its subject
  assert.deepEqual(await ok('lead-transition', { keyId: g0.keyId, subject: S5 }), { state: 'unknown' });
  assert.equal(await state(hex(8), S1), 'unknown');
  pass('revoked, replaced and cleaned manual leads are told from live, expired, worker and lease keys');

  // ---------- argument checks and root only ----------
  for (const [action, args] of [
    ['lead-return', { keyId: revoked.keyId, subject: S1 }],
    ['lead-return', { keyId: 'NOT-A-KEY' }],
    ['lead-return', {}],
    ['lead-transition', { keyId: revoked.keyId }],
    ['lead-transition', { keyId: revoked.keyId, subject: S1.toUpperCase() }],
    ['lead-transition', { keyId: revoked.keyId, subject: S1, job: A }],
    ['lead-lease', { job: A, subject: S1, ...generation(S1, A, 50), priorKeyId: 'Bad Id' }],
  ]) await fails(-32602, action, args);
  const wide = manual();
  await ok('key-issue', { kind: 'lead', label: 'wide-lead', rooms: ['*'], keyId: wide.keyId, tokenHash: wide.tokenHash });
  for (const action of ['lead-return', 'lead-transition'])
    await fails(-32012, action, { keyId: revoked.keyId, subject: S1 }, wide.token);
  pass('the new actions validate their arguments and need the root key');

  // ---------- revoked: never a return, and a block wins ----------
  await leaseRefused('revoked', S1, generation(S1, A, 1), revoked);
  await fails(-32009, 'lead-return', { keyId: revoked.keyId });
  assert.equal(await state(revoked, S1), 'revoked');
  await authFails(revoked);
  assert.equal((await ok('key-list', { label: 'revoked-lead' })).keys[0].state, 'revoked');
  await ok('lead-block', { subject: S3 });
  for (const k of [revoked, stillLive, worker]) assert.equal(await state(k, S3), 'blocked');
  await leaseOk(S4, generation(S4, B, 1), willExpire, B);
  await ok('lead-block', { subject: S4 });
  assert.equal(await state(willExpire, S4), 'blocked');
  await leaseRefused('', S4, generation(S4, A, 1), willExpire);
  pass('a revoked key is never returned and gives no lease, and a block wins over revocation, return and expiry');

  // ---------- returns ----------
  await leaseRefused('active', S2, generation(S2, A, 1), stillLive);
  const parallel = await Promise.all(Array.from({ length: 5 }, () => admin('lead-return', { keyId: stillLive.keyId })));
  for (const r of parallel) assert.deepEqual(r.ok, { keyId: stillLive.keyId, returned: true });
  assert.equal(await state(stillLive, S2), 'returned');
  await authFails(stillLive);
  const g2 = generation(S2, A, 1);
  await leaseOk(S2, g2, stillLive);
  assert.equal((await leaseOk(S2, g2, stillLive)).replayed, true);
  assert.equal((await leaseOk(S2, generation(S2, A, 2), stillLive)).existing, true);
  await leaseOk(S2, g2); // without priorKeyId: unchanged behaviour
  pass('lead-return revokes like a normal end, is idempotent under concurrency, and lets the session lease, replay and reuse');

  await ok('key-revoke', { keyId: stillLive.keyId });
  assert.equal(await state(stillLive, S2), 'revoked');
  await leaseRefused('revoked', S2, g2, stillLive);
  await leaseRefused('revoked', S2, generation(S2, A, 3), stillLive);
  await fails(-32009, 'lead-return', { keyId: stillLive.keyId });
  await ok('key-revoke', { keyId: willExpire.keyId });
  assert.equal(await state(willExpire, S5), 'revoked');
  pass('an explicit key-revoke after a return or expiry makes the key revoked; replay and reuse are refused at once');

  // ---------- security revocations stay revoked ----------
  const sec = manual(), rep1 = manual(), rep2 = manual(), exp = manual();
  await issue(sec, 'sec-lead');
  await ok('key-revoke', { label: 'sec-lead' });
  assert.equal(await state(sec, S5), 'revoked');
  await fails(-32009, 'lead-return', { keyId: sec.keyId });
  await leaseRefused('revoked', S5, generation(S5, A, 1), sec);
  await issue(rep1, 'rep-lead');
  await issue(rep2, 'rep-lead');
  assert.equal(await state(rep1, S5), 'revoked');
  assert.equal(await state(rep2, S5), 'active');
  await fails(-32009, 'lead-return', { keyId: rep1.keyId });
  await issue(exp, 'exp-lead', { ttlHours: 1 });
  await ok('dev-age', { label: 'exp-lead', days: 1 });
  assert.equal(await state(exp, S5), 'expired');
  await leaseOk(S5, generation(S5, B, 1), exp, B);
  assert.deepEqual(await ok('lead-return', { keyId: exp.keyId }), { keyId: exp.keyId, returned: true });
  assert.equal(await state(exp, S5), 'returned');
  pass('key-revoke and replacement are revocations, not returns; expiry allows a lease');

  // ---------- security revoke by label ----------
  const retOnly = manual();
  await issue(retOnly, 'ret-only-lead');
  await ok('lead-return', { keyId: retOnly.keyId });
  assert.deepEqual(await ok('key-revoke', { label: 'ret-only-lead' }, wide.token), { revoked: [] }); // a lead key never tightens
  assert.equal(await state(retOnly, S5), 'returned');
  assert.deepEqual(await ok('key-revoke', { label: 'ret-only-lead' }), { revoked: [], tightened: [retOnly.keyId] });
  assert.equal(await state(retOnly, S5), 'revoked');
  await leaseRefused('revoked', S5, generation(S5, A, 7), retOnly);
  assert.deepEqual(await ok('key-revoke', { label: 'ret-only-lead' }), { revoked: [] }); // a retry changes nothing

  const twice1 = manual(), twice2 = manual();
  await issue(twice1, 'twice-lead');
  await ok('lead-return', { keyId: twice1.keyId });
  await issue(twice2, 'twice-lead');
  await ok('lead-return', { keyId: twice2.keyId });
  assert.deepEqual(await ok('key-revoke', { label: 'twice-lead' }), { revoked: [], ambiguous: 2 });
  for (const k of [twice1, twice2]) assert.equal(await state(k, S5), 'returned');

  const older = manual(), current = manual();
  await issue(older, 'current-lead');
  await ok('lead-return', { keyId: older.keyId });
  await issue(current, 'current-lead');
  assert.deepEqual(await ok('key-revoke', { label: 'current-lead' }), { revoked: [current.keyId] });
  assert.equal(await state(current, S5), 'revoked');
  assert.equal(await state(older, S5), 'returned');
  pass('key-revoke by label revokes the one returned record of a label with no current key, skips ambiguous labels, and never acts for a lead key');

  // ---------- an active block wins over a valid prior ----------
  const blockedPrior = manual();
  await issue(blockedPrior, 'blocked-prior-lead');
  await ok('lead-return', { keyId: blockedPrior.keyId });
  assert.equal(await state(blockedPrior, S2), 'returned');
  await leaseOk(S6, generation(S6, B, 1), blockedPrior, B);
  await ok('lead-block', { subject: S6 });
  assert.equal(await state(blockedPrior, S6), 'blocked');
  for (const [job, n] of [[B, 1], [B, 2], [A, 1]]) {
    const e = await leaseRefused('', S6, generation(S6, job, n), blockedPrior, job);
    assert.equal(e.error, 'this session may not hold automatic lead leases');
  }
  assert.equal(await state(blockedPrior, S2), 'returned');
  pass('a blocked subject is refused before its prior key is looked at, on issue, replay and other rooms, while other subjects are unaffected');

  // ---------- cleanup keeps the evidence and reserves the ids ----------
  const back = manual(12), sec2 = manual(12);
  await issue(back, 'back-lead');
  await issue(sec2, 'sec2-lead');
  await ok('lead-return', { keyId: back.keyId });
  await ok('key-revoke', { keyId: sec2.keyId });
  for (const label of ['back-lead', 'sec2-lead', 'exp-lead', 'rep-lead', 'sec-lead', 'revoked-lead', 'replaced-lead']) await ok('dev-age', { label, days: 60 });
  await ok('room-list', {});
  const left = (await ok('key-list', { limit: 200 })).keys.map(k => k.id);
  for (const k of [back, sec2, exp, rep1, sec, revoked, replaced]) assert(!left.includes(k.keyId), 'key row removed');
  assert.equal(await state(back, S5), 'returned');
  assert.equal(await state(sec2, S5), 'revoked');
  assert.equal(await state(exp, S5), 'returned');
  assert.equal(await state(rep1, S5), 'revoked');
  assert.equal(await state(revoked, S1), 'revoked');
  assert.equal(await state(replaced, S2), 'revoked');
  for (const k of [back, sec2, revoked]) {
    const fresh = manual();
    await fails(-32009, 'key-issue', { kind: 'lead', label: 'reuse-' + hex(3), rooms: [A], keyId: k.keyId, tokenHash: fresh.tokenHash });
    await fails(-32009, 'key-issue', { label: 'reuse-' + hex(3), rooms: [A], keyId: k.keyId, tokenHash: fresh.tokenHash });
  }
  await fails(-32009, 'lead-lease', { job: A, subject: S5, keyId: back.keyId, tokenHash: sha('x' + hex(4)) });
  await fails(-32009, 'key-issue', { label: 'reuse-lease', rooms: [A], keyId: g0.keyId, tokenHash: sha(hex(4)) });
  await leaseRefused('revoked', S5, generation(S5, A, 2), sec2);
  await leaseOk(S5, generation(S5, A, 2), back);
  pass('key cleanup keeps returned and revoked classifications and never lets an old id be issued again');

  // ---------- audit ----------
  const audit = await admin('audit', { limit: 200 });
  for (const s of [S0, S1, S2, S3, S4, S5, S6]) assert(!audit.text.includes(s), 'audit has no subject');
  for (const k of [revoked, stillLive, back, sec2]) assert(!audit.text.includes(k.tokenHash) && !audit.text.includes(k.token), 'audit has no token');
  const rows = audit.ok.audit;
  const has = (action, result) => assert(rows.some(a => a.action === action && a.result === result), `audit ${action} ${result}`);
  has('lead-return', 'returned');
  has('lead-return', 'replayed');
  has('lead-return', 'refused:revoked');
  has('lead-lease', 'refused:prior-revoked');
  has('lead-lease', 'refused:prior-active');
  has('lead-manual', 'revoked');
  has('lead-manual', 'skipped:ambiguous');
  assert.equal(rows.filter(a => a.action === 'lead-return' && a.result === 'returned' && JSON.parse(a.detail).id === stillLive.keyId).length, 1);
  pass('returns, refusals and revocations are audited by key id and subject digest only');

  // ---------- restart keeps state ----------
  await f.stop();
  await f.start({ test: true });
  assert.equal(await state(replaced, S2), 'revoked');
  assert.equal(await state(revoked, S1), 'revoked');
  assert.equal(await state(back, S5), 'returned');
  assert.equal(await state(replaced, S3), 'blocked');
  assert.equal(await state(rep2, S5), 'expired'); // aged with its label: expired, and still expired once its row is gone
  pass('a restart keeps classifications and blocks');
} finally {
  await f.cleanup();
}
console.log(`lead-transition-test: ${count} passed`);
