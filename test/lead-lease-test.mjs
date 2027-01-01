// Automatic lead leases against a real disposable Worker. Synthetic subjects, keys and rooms only.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fixture } from './server-fixture.mjs';
import { mcpRequest } from '../mcp-call.mjs';

const origin = 'https://lease.example.invalid';
const hex = n => randomBytes(n).toString('hex');
const sha = s => createHash('sha256').update(s).digest('hex');
let count = 0;
const pass = label => console.log('PASS', ++count, label);

// One synthetic PC generation: subject + job + generation decide keyId and token, as the broker would.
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
  const ok = async (...a) => {
    const r = await call(...a);
    assert(r.ok, JSON.stringify(r).slice(0, 300));
    return r.ok;
  };
  const fails = async (code, ...a) => {
    const r = await call(...a);
    assert(r.error, 'expected an error: ' + JSON.stringify(r).slice(0, 300));
    if (code !== undefined) assert.equal(r.error.code, code, r.error.error);
    return r.error;
  };
  const admin = (action, args = {}, key = root) => call(key, 'mail_admin', { action, ...args });
  const lease = (subject, job, g, key = root) => admin('lead-lease', { job, subject, keyId: g.keyId, tokenHash: g.tokenHash }, key);
  const leaseOk = async (...a) => { const r = await lease(...a); assert(r.ok, JSON.stringify(r).slice(0, 300)); return r.ok; };
  const leaseErr = async (code, ...a) => { const r = await lease(...a); assert(r.error, JSON.stringify(r).slice(0, 300)); assert.equal(r.error.code, code, r.error.error); return r.error; };
  const list = async () => (await ok(root, 'mail_admin', { action: 'lead-leases' })).leases;

  const [A, B, C] = ['lease/a', 'lease/b', 'lease/c'];
  for (const job of [A, B, C]) await ok(root, 'mail_admin', { action: 'room-register', job });
  const S1 = hex(32), S2 = hex(32), S3 = hex(32), S4 = hex(32);
  const g1 = generation(S1, A, 1);

  // ---------- argument denial ----------
  const base = { job: A, subject: S1, keyId: g1.keyId, tokenHash: g1.tokenHash };
  for (const extra of [{ rooms: [B] }, { ttlHours: 720 }, { label: 'mine' }, { kind: 'lead' }, { note: 'x' }, { firstUse: false }, { add: [B] }])
    await fails(-32602, root, 'mail_admin', { action: 'lead-lease', ...base, ...extra });
  for (const bad of [{ subject: S1.toUpperCase() }, { subject: S1.slice(1) }, { keyId: g1.keyId.slice(1) }, { keyId: 'Z'.repeat(24) },
    { tokenHash: 'x' }, { job: 'lease/*' }, { job: '*' }, { job: undefined }])
    await fails(-32602, root, 'mail_admin', { action: 'lead-lease', ...base, ...bad });
  pass('lead-lease refuses extra permission arguments, malformed subject, keyId, hash and patterns');

  // ---------- unregistered exact job: leased, not registered; the lead may register it ----------
  const U = 'lease/unregistered', gu = generation(S4, U, 1);
  const unreg = await leaseOk(S4, U, gu);
  assert.deepEqual(unreg.rooms, [U]);
  assert(!(await ok(root, 'mail_admin', { action: 'room-list' })).rooms.some(r => r.job === U));
  const reg = await ok(gu.token, 'mail_admin', { action: 'room-register', job: U }, S4);
  assert.equal(reg.existing, false);
  await fails(-32012, gu.token, 'mail_admin', { action: 'room-register', job: 'lease/other' }, S4);
  await ok(gu.token, 'mail_admin', { action: 'room-close', job: U, force: true }, S4);
  assert.notEqual((await call(gu.token, 'mail_status', {}, S4)).status, 200);
  assert.equal((await leaseErr(-32009, S4, U, generation(S4, U, 2))).error, 'room_closed');
  const D = 'lease/archived';
  await ok(root, 'mail_admin', { action: 'room-register', job: D });
  await ok(root, 'mail_admin', { action: 'room-close', job: D, force: true });
  await ok(root, 'mail_admin', { action: 'room-archive-confirm', job: D, count: 0 });
  assert.equal((await leaseErr(-32009, S4, D, generation(S4, D, 1))).error, 'room_closed');
  pass('an unregistered exact job is leased without registering it; the lease may register only that room; closed and archived rooms are refused');

  // ---------- issue, exact shape, idempotent replay ----------
  const before = Date.now();
  const issued = await leaseOk(S1, A, g1);
  assert.deepEqual(Object.keys(issued).sort(), ['expiresAt', 'keyId', 'kind', 'label', 'rooms']);
  assert.deepEqual({ ...issued, expiresAt: undefined }, { keyId: g1.keyId, label: 'auto_' + g1.keyId, rooms: [A], kind: 'lead', expiresAt: undefined });
  const ttl = Date.parse(issued.expiresAt) - before;
  assert(ttl >= 24 * 3600e3 - 1000 && ttl <= 24 * 3600e3 + 5000, 'fixed 24h lifetime');
  await new Promise(r => setTimeout(r, 20));
  const replay = await leaseOk(S1, A, g1);
  assert.equal(replay.replayed, true);
  assert.equal(replay.expiresAt, issued.expiresAt);
  assert.equal(replay.keyId, g1.keyId);
  pass('root issues auto_<keyId> for one exact room for 24 hours; the same tuple replays without extending');

  // ---------- session binding from first use ----------
  assert.notEqual((await call(g1.token, 'mail_status', {})).status, 200);
  assert.notEqual((await call(g1.token, 'mail_status', {}, S2)).status, 200);
  assert.notEqual((await call(g1.token, 'mail_status', {}, 'not-a-session')).status, 200);
  const status = await call(g1.token, 'mail_status', {}, S1);
  assert(status.ok, status.text);
  assert.equal(status.ok.principal, 'pc');
  assert(!status.text.includes(S1));
  const roomStatus = await call(g1.token, 'mail_status', { job: A }, S1);
  assert(roomStatus.ok && !roomStatus.text.includes(S1));
  assert.notEqual((await call(g1.token, 'mail_status', {}, S2)).status, 200);
  await ok(g1.token, 'mail_send', { job: A, to: 'leaseworker', kind: 'INSTRUCTION', body: 'lease instruction', clientRequestId: 'l1' }, S1);
  await fails(-32012, g1.token, 'mail_send', { job: B, to: 'leaseworker', kind: 'INSTRUCTION', body: 'outside', clientRequestId: 'l2' }, S1);
  pass('the lease works only with Madang-Session equal to its subject, from the very first use, and only in its room');

  // ---------- root only ----------
  for (const action of ['lead-lease', 'lead-block', 'lead-leases'])
    await fails(-32012, g1.token, 'mail_admin', { action, ...(action === 'lead-leases' ? {} : action === 'lead-block' ? { subject: S1 } : { ...base, subject: S4 }) }, S1);
  const manualLead = 'mdg_' + hex(8) + '_' + randomBytes(32).toString('base64url');
  await ok(root, 'mail_admin', { action: 'key-issue', kind: 'lead', label: 'wide-lead', rooms: ['*'], keyId: manualLead.slice(4, 20), tokenHash: sha(manualLead) });
  for (const action of ['lead-lease', 'lead-block', 'lead-leases'])
    await fails(-32012, manualLead, 'mail_admin', { action, ...(action === 'lead-leases' ? {} : action === 'lead-block' ? { subject: S1 } : { ...base, subject: S4 }) });
  const agentKey = 'mdg_' + hex(8) + '_' + randomBytes(32).toString('base64url');
  await ok(root, 'mail_admin', { action: 'key-issue', label: 'plainworker', rooms: [A], keyId: agentKey.slice(4, 20), tokenHash: sha(agentKey) });
  const local = await call(agentKey, 'mail_admin', { action: 'lead-leases' });
  assert(local.rpcError || local.error, 'agent keys have no mail_admin');
  const leadList = await call(g1.token, 'mail_admin', { action: 'key-list' }, S1);
  assert(leadList.ok && !leadList.text.includes(S1));
  const rootList = await call(root, 'mail_admin', { action: 'key-list' });
  assert(rootList.ok && !rootList.text.includes(S1));
  pass('lead-lease, lead-block and lead-leases need the root; leases, "*" leads and agent keys are refused and see no subject');

  // ---------- another generation while active, collisions ----------
  const g2 = generation(S1, A, 2);
  const other = await leaseOk(S1, A, g2);
  assert.equal(other.existing, true);
  assert.equal(other.keyId, g1.keyId);
  assert.equal(other.expiresAt, issued.expiresAt);
  assert.notEqual((await call(g2.token, 'mail_status', {}, S1)).status, 200);
  await leaseErr(-32009, S1, A, { ...g1, tokenHash: sha('other') });
  await leaseErr(-32009, S2, A, g1);
  await leaseErr(-32009, S1, B, g1);
  await leaseErr(-32009, S2, A, { keyId: hex(12), tokenHash: g1.tokenHash });
  await leaseErr(-32009, S2, A, { keyId: hex(12), tokenHash: sha(agentKey) });
  const clash = hex(12);
  await ok(root, 'mail_admin', { action: 'key-issue', label: 'clashworker', rooms: [A], keyId: clash, tokenHash: sha('clash' + hex(4)) });
  await leaseErr(-32009, S2, A, { keyId: clash, tokenHash: sha('fresh' + hex(4)) });
  pass('a live lease is returned for any later generation; keyId and tokenHash collisions are refused');

  // ---------- manual flow preserved, no widening ----------
  await fails(-32602, root, 'mail_admin', { action: 'key-issue', kind: 'lead', label: 'auto_' + hex(12), rooms: [A], keyId: hex(8), tokenHash: hex(32) });
  await fails(-32602, root, 'mail_admin', { action: 'key-issue', label: 'auto_' + g1.keyId, rooms: [A], keyId: hex(8), tokenHash: hex(32) });
  await fails(-32012, root, 'mail_admin', { action: 'key-rooms', keyId: g1.keyId, add: [B] });
  await fails(-32012, root, 'mail_admin', { action: 'key-rooms', label: 'auto_' + g1.keyId, remove: [A] });
  const manual = await ok(root, 'mail_admin', { action: 'key-issue', label: 'auto_manual', rooms: [A], keyId: hex(8), tokenHash: hex(32) });
  assert.equal(manual.label, 'auto_manual');
  assert.equal((await call(g1.token, 'mail_status', {}, S1)).status, 200);
  pass('manual key-issue cannot take or replace a lease label, key-rooms cannot widen one, other manual keys still work');

  // ---------- concurrency ----------
  const racers = [1, 2, 3, 4].map(n => generation(S2, B, n));
  const raced = await Promise.all([...racers, racers[0]].map(g => lease(S2, B, g)));
  assert(raced.every(r => r.ok), JSON.stringify(raced).slice(0, 400));
  const winners = new Set(raced.map(r => r.ok.keyId));
  assert.equal(winners.size, 1);
  const winner = [...winners][0];
  assert.equal(raced.filter(r => !r.ok.existing && !r.ok.replayed).length, 1);
  const live = (await list()).filter(l => l.subject === S2 && l.job === B && l.state === 'active');
  assert.deepEqual(live.map(l => l.keyId), [winner]);
  pass('concurrent requests for one subject and room leave exactly one active lease');

  // ---------- expiry permits a fresh id ----------
  await ok(root, 'mail_admin', { action: 'dev-age', label: 'auto_' + g1.keyId, days: 1.01 });
  assert.equal((await list()).find(l => l.keyId === g1.keyId).state, 'expired');
  assert.notEqual((await call(g1.token, 'mail_status', {}, S1)).status, 200);
  const ended = await leaseErr(-32009, S1, A, g1);
  assert.match(ended.error, /ended \(expired\)/);
  const g3 = generation(S1, A, 3);
  const fresh = await leaseOk(S1, A, g3);
  assert.equal(fresh.keyId, g3.keyId);
  assert(!fresh.existing && !fresh.replayed);
  assert.equal((await call(g3.token, 'mail_status', {}, S1)).status, 200);
  pass('an expired lease cannot be replayed or extended; the next generation gets a fresh key');

  // ---------- explicit key-revoke tombstones the subject ----------
  const g4 = generation(S1, B, 1);
  await leaseOk(S1, B, g4);
  const revoked = await ok(root, 'mail_admin', { action: 'key-revoke', keyId: g3.keyId });
  assert.deepEqual(revoked.revoked, [g3.keyId]);
  assert.notEqual((await call(g3.token, 'mail_status', {}, S1)).status, 200);
  for (const [job, n] of [[A, 4], [A, 3], [C, 1]]) {
    const e = await leaseErr(-32012, S1, job, generation(S1, job, n));
    assert(!e.error.includes(S1));
  }
  // The block refuses even a replay of the other still-active lease; its key stays until revoked or expired.
  await leaseErr(-32012, S1, B, g4);
  let rows = await list();
  assert.equal(rows.find(l => l.keyId === g3.keyId).state, 'revoked');
  const block1 = rows.find(l => l.subject === S1 && l.keyId === null);
  assert.deepEqual({ ...block1, blockedAt: undefined },
    { subject: S1, keyId: null, label: null, job: null, expiresAt: null, state: 'blocked', blockedAt: undefined, reason: 'key-revoke', revokedKeyId: g3.keyId });
  pass('key-revoke of a lease blocks its subject for good: no retry, other generation or other room gets a lease');

  // ---------- lead-block ----------
  await fails(-32602, root, 'mail_admin', { action: 'lead-block', subject: S2, job: B });
  await fails(-32602, root, 'mail_admin', { action: 'lead-block' });
  const g5 = generation(S2, C, 1);
  await leaseOk(S2, C, g5);
  const blocked = await ok(root, 'mail_admin', { action: 'lead-block', subject: S2 });
  assert.equal(blocked.blocked, true);
  assert.deepEqual([...blocked.revoked].sort(), [winner, g5.keyId].sort());
  assert.notEqual((await call(racers.find(g => g.keyId === winner).token, 'mail_status', {}, S2)).status, 200);
  assert.notEqual((await call(g5.token, 'mail_status', {}, S2)).status, 200);
  await leaseErr(-32012, S2, B, generation(S2, B, 9));
  await leaseErr(-32012, S2, A, generation(S2, A, 1));
  assert.deepEqual(await ok(root, 'mail_admin', { action: 'lead-block', subject: S2 }), { blocked: true, revoked: [] });
  const fresh4 = await ok(root, 'mail_admin', { action: 'lead-block', subject: S4 });
  assert.deepEqual(fresh4, { blocked: true, revoked: [] });
  await leaseErr(-32012, S4, A, generation(S4, A, 1));
  rows = await list();
  assert.equal(rows.find(l => l.keyId === g5.keyId).state, 'blocked');
  assert.equal(rows.filter(l => l.keyId === null).length, 3);
  pass('lead-block revokes every lease of the subject in every room, blocks never-seen subjects, and retries stay refused');

  // ---------- room close ----------
  const g6 = generation(S3, C, 1);
  await leaseOk(S3, C, g6);
  const closed = await ok(root, 'mail_admin', { action: 'room-close', job: C, force: true });
  assert.equal(closed.state, 'closed');
  assert.notEqual((await call(g6.token, 'mail_status', {}, S3)).status, 200);
  await leaseErr(-32009, S3, C, generation(S3, C, 2));
  await ok(root, 'mail_admin', { action: 'room-reopen', job: C });
  assert.match((await leaseErr(-32009, S3, C, g6)).error, /ended \(closed\)/);
  const reopened = await leaseOk(S3, C, generation(S3, C, 2));
  assert(!reopened.existing);
  const g7 = generation(S3, A, 1);
  await leaseOk(S3, A, g7);
  assert.equal((await list()).find(l => l.keyId === g6.keyId).reason, 'closed');
  pass('closing a room ends its leases and refuses new ones; reopening needs a fresh generation');

  // ---------- audit carries no subject ----------
  const audit = await call(root, 'mail_admin', { action: 'audit', limit: 200 });
  for (const s of [S1, S2, S3, S4]) assert(!audit.text.includes(s));
  const results = audit.ok.audit.filter(a => a.action === 'lead-lease').map(a => a.result);
  for (const r of ['issued', 'replayed', 'reused', 'expired', 'refused:blocked', 'refused:collision', 'refused:ended', 'refused:room', 'closed'])
    assert(results.includes(r), 'audit ' + r);
  assert(audit.ok.audit.some(a => a.action === 'lead-block' && JSON.parse(a.detail).reason === 'key-revoke'));
  assert(audit.ok.audit.some(a => a.action === 'lead-block' && JSON.parse(a.detail).revoked?.length === 2));
  pass('issue, replay, reuse, expiry, refusals, close and blocks are audited by key id and digest, never by subject');

  // ---------- cleanup keeps tombstones ----------
  for (const id of [g1, g3, g4, g5, g6, g7, gu].map(g => g.keyId).concat(winner))
    await ok(root, 'mail_admin', { action: 'dev-age', label: 'auto_' + id, days: 400 });
  await ok(root, 'mail_admin', { action: 'room-list' }); // the next admin call runs the due cleanup
  const keys = (await ok(root, 'mail_admin', { action: 'key-list', limit: 200 })).keys;
  assert(!keys.some(k => k.label.startsWith('auto_') && k.label !== 'auto_manual' && k.id !== reopened.keyId));
  rows = await list();
  assert.deepEqual(rows.filter(l => l.keyId !== null).map(l => l.keyId), [reopened.keyId]);
  assert.deepEqual(rows.filter(l => l.keyId === null).map(l => l.subject).sort(), [S1, S2, S4].sort());
  await leaseErr(-32012, S1, A, generation(S1, A, 99));
  await leaseErr(-32012, S2, B, generation(S2, B, 99));
  const g8 = generation(S3, A, 2);
  const after = await leaseOk(S3, A, g8);
  assert.equal(after.keyId, g8.keyId);
  pass('cleanup removes dead keys and old lease records but every block survives and still refuses');

  // ---------- restart keeps state ----------
  await f.stop();
  await f.start({ test: true });
  await leaseErr(-32012, S1, B, generation(S1, B, 100));
  assert.equal((await leaseOk(S3, A, g8)).replayed, true);
  assert.equal((await call(g8.token, 'mail_status', {}, S3)).status, 200);
  pass('blocks, leases and session binding persist across a server restart');
  console.log('lead-lease tests passed:', count);
} finally {
  await f.cleanup();
}
