// Owner password and optional passkey auth against a software authenticator and node:sqlite standing in for SqlStorage.
import assert from 'node:assert/strict';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { AUTH_SCHEMA } from '../src/storage/auth-schema.mts';

const dir = mkdtempSync(join(tmpdir(), 'madang-console-auth-'));
const out = join(dir, 'console-auth.mjs');
const bundle = await build({ entryPoints: [join(import.meta.dirname, '..', 'src', 'console-api', 'auth.ts')], bundle: true,
  write: false, platform: 'neutral', format: 'esm', mainFields: ['module', 'main'], conditions: ['workerd', 'worker'],
  logLevel: 'silent' });
writeFileSync(out, bundle.outputFiles[0].text);
const { consoleAuth, consoleSetup, consoleRevoke, CONSOLE_COOKIE, CONSOLE_LIMITS, SIGN_IN } = await import(pathToFileURL(out));
// The Worker exposes this primitive on SubtleCrypto. Node ships it in node:crypto.
const needsComparison = !crypto.subtle.timingSafeEqual;
if (needsComparison) crypto.subtle.timingSafeEqual = timingSafeEqual;

let count = 0;
const pass = label => console.log('PASS', ++count, label);
const origin = 'https://mail.example.invalid';
const legacy = randomBytes(24).toString('base64url');
const password = randomBytes(24).toString('base64url');
const manual = ' 마당 ' + '🌙'.repeat(8);
const api = '/console/api/auth/';
const setup = api + 'master/setup';
const change = api + 'master/change';
const options = api + 'register/options';
const verify = api + 'register/verify';
const generated = { mode: 'generated', password, confirmation: password, saved: true };
const custom = phrase => ({ mode: 'manual', password: phrase, confirmation: phrase, saved: false });
const signIn = (c, phrase) => c.call(api + 'password', { body: { password: phrase } });
const session = c => c.call('/console/api/session', { method: 'GET' });

function storage() {
  const db = new DatabaseSync(':memory:');
  db.exec(AUTH_SCHEMA);
  return { db, exec(query, ...args) {
    if (!args.length && query.split(';').filter(s => s.trim()).length > 1) { db.exec(query); return cursor([]); }
    return cursor(db.prepare(query).all(...args));
  } };
}
function cursor(rows) {
  return { toArray: () => rows, one() { assert.equal(rows.length, 1); return rows[0]; }, [Symbol.iterator]: () => rows[Symbol.iterator]() };
}

import {softwarePasskey} from './console-authenticator.mjs';
const authenticator=()=>softwarePasskey(origin);
function client(sql, ip = '192.0.2.1') {
  let cookie, csrf;
  async function call(path, { method = 'POST', body, headers = {} } = {}) {
    const h = { 'CF-Connecting-IP': ip, 'Sec-Fetch-Site': 'same-origin', ...headers };
    if (method !== 'GET') { if (!('Origin' in h)) h.Origin = origin; if (!('Content-Type' in h)) h['Content-Type'] = 'application/json'; }
    if (cookie) h.Cookie = CONSOLE_COOKIE + '=' + cookie;
    if (csrf && method !== 'GET' && !('X-CSRF-Token' in h)) h['X-CSRF-Token'] = csrf;
    for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
    const r = await consoleAuth(new Request(origin + path, { method, headers: h,
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }), sql, origin, legacy);
    if (!(r instanceof Response)) return r;
    const set = r.headers.get('Set-Cookie');
    if (set) cookie = /=([^;]*)/.exec(set)[1] || undefined;
    const text = await r.text();
    const json = text ? JSON.parse(text) : null;
    if (json?.csrf) csrf = json.csrf;
    assert.equal(r.headers.get('Cache-Control'), 'no-store');
    return { status: r.status, json, set };
  }
  return { call, get cookie() { return cookie; }, set cookie(v) { cookie = v; }, get csrf() { return csrf; } };
}

function issue(sql) {
  const token = randomBytes(32).toString('base64url');
  consoleSetup(sql, createHash('sha256').update(token).digest('hex'));
  return token;
}
async function register(c, key) {
  const o = await c.call(options, { body: { password } });
  assert.equal(o.status, 200);
  return c.call(verify, { body: { flow: o.json.flow, response: key.register(o.json.options) } });
}
async function login(c, key, opts) {
  const o = await c.call('/console/api/auth/login/options');
  assert.equal(o.status, 200);
  return c.call('/console/api/auth/login/verify', { body: { flow: o.json.flow, response: key.login(o.json.options, opts) } });
}

try {
  {
    const sql = storage();
    const c = client(sql);
    assert.equal((await c.call('/console/api/session', { method: 'GET' })).status, 401);
    assert.equal((await c.call('/console/api/auth/login/options')).json.error, 'not_enrolled');
    assert.equal((await signIn(c, legacy)).json.error, 'setup_required');
    assert.equal((await c.call(options, { body: { password } })).status, 401);
    pass('no password fallback or unauthenticated passkey enrollment');

    const token = issue(sql);
    const configure = body => c.call(setup, { body: { token, ...body } });
    assert.equal((await configure({ ...generated, saved: false })).json.error, 'save_required');
    assert.equal((await configure({ ...generated, confirmation: '' })).json.error, 'confirmation');
    for (const bad of [password.slice(1), password + 'x', ' '.repeat(32)])
      assert.equal((await configure({ ...generated, password: bad, confirmation: bad })).json.error, 'password_policy');
    assert.equal((await configure(custom(legacy))).json.error, 'reused_password');
    const initialized = await configure(generated);
    assert.equal(initialized.status, 200);
    assert(initialized.json.csrf && c.cookie);
    const stored = sql.db.prepare('SELECT salt, rounds, verifier FROM owner_master').get();
    assert(stored.salt && stored.rounds > 0 && stored.verifier && !JSON.stringify(stored).includes(password));
    assert.equal((await configure(generated)).json.error, 'setup_expired');
    assert.equal((await session(c)).status, 200);
    pass('32-character generated password requires save and exact confirmation, setup is single use');

    const key = authenticator();
    const r = await register(c, key);
    assert.equal(r.status, 200);
    assert.match(r.set, new RegExp('^' + CONSOLE_COOKIE + '=[A-Za-z0-9_-]{43}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='));
    assert.match(r.json.actor, /^owner\/pk-[0-9a-f]{8}$/);
    assert.deepEqual(await c.call('/console/api/rooms', { method: 'GET' }), { csrf: c.csrf, actor: r.json.actor });
    assert.equal((await c.call('/console/api/session', { method: 'GET' })).json.csrf, c.csrf);
    assert.equal(sql.db.prepare('SELECT COUNT(*) n FROM console_sessions WHERE hash=?').get(c.cookie).n, 0, 'only the hash is stored');
    pass('passkey registration after password verification starts a session');

    assert.deepEqual(await c.call('/console/api/actions', { body: {} }), { csrf: c.csrf, actor: r.json.actor });
    assert.equal((await c.call('/console/api/actions', { body: {}, headers: { 'X-CSRF-Token': 'wrong' } })).json.error, 'csrf');
    assert.equal((await c.call('/console/api/actions', { body: {}, headers: { 'X-CSRF-Token': null } })).json.error, 'csrf');
    assert.equal((await c.call('/console/api/actions', { body: {}, headers: { Origin: 'https://evil.invalid' } })).json.error, 'origin');
    assert.equal((await c.call('/console/api/actions', { body: {}, headers: { Origin: null } })).json.error, 'origin');
    assert.equal((await c.call('/console/api/actions', { body: {}, headers: { 'Sec-Fetch-Site': 'cross-site' } })).json.error, 'cross_site');
    assert.equal((await c.call('/console/api/actions', { body: {}, headers: { 'Content-Type': 'text/plain' } })).status, 415);
    assert.equal((await c.call('/console/api/session')).status, 405);
    pass('writes need exact Origin, CSRF token and JSON');

    const other = client(sql, '192.0.2.2');
    assert.equal((await login(other, key)).status, 200);
    assert.notEqual(other.csrf, c.csrf);
    const replay = await other.call('/console/api/auth/login/options');
    const signed = key.login(replay.json.options);
    assert.equal((await other.call('/console/api/auth/login/verify', { body: { flow: replay.json.flow, response: signed } })).status, 200);
    assert.equal((await other.call('/console/api/auth/login/verify', { body: { flow: replay.json.flow, response: signed } })).json.error, 'flow');
    pass('login works and a challenge is single use');

    const stale = await other.call('/console/api/auth/login/options');
    assert.equal((await other.call('/console/api/auth/login/verify',
      { body: { flow: stale.json.flow, response: key.login(stale.json.options, { bump: 0 }) } })).status, 401);
    const bad = await other.call('/console/api/auth/login/options');
    assert.equal((await other.call('/console/api/auth/login/verify',
      { body: { flow: bad.json.flow, response: key.login(bad.json.options, { o: 'https://evil.invalid' }) } })).status, 401);
    pass('a lower counter and a foreign origin are refused');

    const inFlight = await other.call('/console/api/room', { method: 'GET' });
    assert(inFlight.current());
    assert.equal((await other.call('/console/api/auth/logout')).status, 204);
    assert(!inFlight.current(), 'logout fences a request that was awaiting grant reads');
    assert.equal(other.cookie, undefined);
    assert.equal((await c.call('/console/api/session', { method: 'GET' })).status, 200);
    pass('logout ends only its own session');

    const realNow = Date.now;
    try {
      const hash = createHash('sha256').update(c.cookie).digest('hex');
      const last = () => sql.db.prepare('SELECT seen_at FROM console_sessions WHERE hash=?').get(hash).seen_at;
      const initial = last();
      Date.now = () => initial + 5 * 60_000;
      const poll = await c.call('/console/api/rooms', {method:'GET'});
      assert.ok(poll.current());
      assert.equal(last(),initial,'a room poll and its in-flight check are not owner input');
      const activity = await c.call('/console/api/activity');
      assert.equal(activity.status,200);
      assert.equal(last(),Date.now(),'foreground input refreshes this session');
      Date.now = () => initial + 5 * 60_000 + SIGN_IN.passwordOnly.idle + 1000;
      assert.equal((await c.call('/console/api/session', { method: 'GET' })).status, 401);
    } finally { Date.now = realNow; }
    assert.equal((await login(c, key)).status, 200);
    assert.equal(sql.db.prepare('SELECT max(expires_at-created_at) t FROM console_sessions').get().t, 12 * 60 * 60_000);
    pass('without an owner PC a session ends after two idle hours or twelve in all');

    {
      const many = storage(), used = client(many), unused = client(many);
      const token = issue(many);
      assert.equal((await used.call(setup, { body: { token, ...generated } })).status, 200);
      assert.equal((await signIn(unused, password)).status, 200);
      many.db.exec('UPDATE console_sessions SET created_at=created_at-5000, seen_at=seen_at-5000');
      many.db.prepare('UPDATE console_sessions SET created_at=created_at-5000, seen_at=seen_at+4000 WHERE hash=?')
        .run(createHash('sha256').update(used.cookie).digest('hex'));
      for (let i = 2; i <= CONSOLE_LIMITS.sessions; i++) assert.equal((await signIn(client(many), password)).status, 200);
      assert.equal((await session(used)).status, 200);
      assert.equal((await session(unused)).status, 401);
      pass('above the limit of sign-ins the one unused the longest ends, not the oldest');
    }

    const pending = await c.call('/console/api/auth/login/options');
    consoleRevoke(sql);
    assert.equal((await c.call('/console/api/session', { method: 'GET' })).status, 401);
    assert.equal((await c.call('/console/api/auth/login/verify',
      { body: { flow: pending.json.flow, response: key.login(pending.json.options) } })).status, 400);
    assert.equal((await c.call('/console/api/auth/login/options')).json.error, 'not_enrolled');
    assert.equal((await signIn(c, password)).status, 200);
    pass('revoke ends sessions, passkeys and pending flows and preserves the password');
  }
  {
    const sql = storage();
    const c = client(sql);
    const first = issue(sql);
    const token = issue(sql);
    const body = { token, ...custom(manual) };
    assert.equal((await c.call(setup, { body: { ...body, token: first } })).json.error, 'setup_expired');
    for (const invalid of [' '.repeat(16), '🌙'.repeat(11), 'x'.repeat(129)])
      assert.equal((await c.call(setup, { body: { token, ...custom(invalid) } })).json.error, 'password_policy');
    assert.equal((await c.call(setup, { body: { ...body, confirmation: manual.trim() } })).json.error, 'confirmation');
    const other = client(sql, '192.0.2.2');
    const race = await Promise.all([c.call(setup, { body }), other.call(setup, { body })]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 403]);
    assert.equal((await signIn(c, manual.trim())).status, 401);
    assert.equal((await signIn(c, manual)).status, 200);
    assert.equal((await signIn(other, manual)).status, 200);
    pass('manual length counts code points, spaces are preserved and only one simultaneous setup wins');

    const missing = { 'X-CSRF-Token': null };
    const currentPassword = manual;
    const update = { currentPassword, ...generated };
    assert.equal((await c.call(change, { body: update, headers: missing })).json.error, 'csrf');
    assert.equal((await c.call(change, { body: { ...update, currentPassword: password } })).status, 401);
    assert.equal((await c.call(change, { body: { currentPassword, ...custom(manual) } })).json.error, 'reused_password');
    assert.equal((await c.call(change, { body: { ...update, saved: false } })).json.error, 'save_required');
    const previous = c.cookie;
    assert.equal((await c.call(change, { body: update })).status, 200);
    assert.notEqual(c.cookie, previous);
    assert.equal((await session(c)).status, 200);
    assert.equal((await session(other)).status, 401);
    assert.equal((await signIn(other, manual)).status, 401);
    assert.equal((await signIn(other, password)).status, 200);
    pass('change needs CSRF and current password, rotates the session and expires other sessions');

    const key = authenticator();
    assert.equal((await c.call(options, { body: { password }, headers: missing })).json.error, 'csrf');
    assert.equal((await c.call(options, { body: { password: legacy } })).status, 401);
    const begin = async () => {
      const r = await c.call(options, { body: { password } });
      assert.equal(r.status, 200);
      return { flow: r.json.flow, response: key.register(r.json.options) };
    };
    assert.equal((await c.call(verify, { body: await begin(), headers: missing })).json.error, 'csrf');
    assert.equal((await other.call(verify, { body: await begin() })).json.error, 'session_mismatch');
    const attempt = await c.call(options, { body: { password } });
    assert.equal((await c.call(verify, { body: { flow: attempt.json.flow,
      response: key.register(attempt.json.options, 'https://evil.invalid') } })).json.error, 'verification');
    assert.equal((await register(c, key)).status, 200);
    pass('passkey enrollment needs the current password, same session, CSRF and matching origin');

    const replacement = custom('🌙'.repeat(128));
    assert.equal((await c.call(change, { body: { currentPassword: password, ...replacement } })).status, 200);
    assert.equal((await login(other, key)).status, 200);
    assert.equal((await signIn(c, replacement.password)).status, 200);
    assert.equal((await c.call(setup, { body: { token: issue(sql), ...generated } })).status, 200);
    assert.equal((await session(other)).status, 401);
    assert.equal((await c.call(api + 'login/options')).json.error, 'not_enrolled');
    assert.equal((await signIn(other, replacement.password)).status, 401);
    assert.equal((await signIn(other, password)).status, 200);
    pass('normal change keeps passkeys, PC recovery clears passkeys and all previous sessions');
  }
  {
    const sql = storage();
    const c = client(sql);
    const token = issue(sql);
    const wrong = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    for (let i = 0; i < 5; i++)
      assert.equal((await client(sql, '198.51.100.' + i).call(setup, { body: { ...generated, token: wrong } })).status, 403);
    assert.equal((await c.call(setup, { body: { token, ...generated } })).json.error, 'setup_expired');
    const expired = issue(sql);
    const now = Date.now;
    try {
      Date.now = () => now() + 10 * 60_000 + 1;
      assert.equal((await c.call(setup, { body: { token: expired, ...generated } })).json.error, 'setup_expired');
    } finally { Date.now = now; }
    assert.throws(() => consoleSetup(sql, 'ABC'), TypeError);
    assert.equal((await c.call(setup, { body: { token: issue(sql), ...generated } })).status, 200);
    pass('setup hash is validated and links expire after ten minutes or five wrong attempts');

    const flood = client(sql, '203.0.113.7');
    for (let i = 0; i < CONSOLE_LIMITS.failuresPerIp; i++)
      await flood.call(api + 'login/verify', { body: { flow: 'x', response: { id: 'x' } } });
    assert.equal((await signIn(flood, password)).status, 429);
    assert.equal((await signIn(c, password)).status, 200);
    assert.equal((await c.call(api + 'login/verify', { body: 'x'.repeat(CONSOLE_LIMITS.body) })).json.error, 'body');
    pass('failures are limited per address and bodies are bounded');

    const concurrent = client(sql, '203.0.113.8');
    const attempts = await Promise.all(Array.from({ length: 6 }, () => signIn(concurrent, legacy)));
    assert.deepEqual(attempts.map(r => r.status).sort(), [401, 401, 401, 401, 401, 429]);
    assert.equal((await signIn(concurrent, password)).status, 429);
    assert.equal((await signIn(c, password)).status, 200);
    pass('the password attempt budget counts concurrent requests at the same address');
  }
  console.log('console auth: ' + count + ' passed');
} finally {
  if (needsComparison) delete crypto.subtle.timingSafeEqual;
  rmSync(dir, { recursive: true, force: true });
}
