import { browserAccess, browserRequest, confirmRequired, forgetSessions, giveConfirmation, trustEnabled, trustEvent, trustLocked, trustState } from '../access/trust';
import { deviceClockSkewed, verifyDevice } from '../access/device-proof';
import { heartbeat } from './state.mts';
import { master, matches, prepareMaster, saveMaster, verifyMaster } from '../access/master.mts';
import { safeEqual } from '../mail/webhook';

// Owner sign-in for the /console web pages. Runs inside the Mailbox
// Durable Object, so each synchronous block below is atomic against other
// requests; every check that guards a write is repeated after the last await.
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON, AuthenticatorTransportFuture, RegistrationResponseJSON,
} from '@simplewebauthn/server';

export const CONSOLE_COOKIE = '__Host-madang-console';
const MIN = 60_000, DAY = 24 * 60 * MIN;
export const CONSOLE_LIMITS = {
  enrollTtl: 10 * MIN,       // one-time enrollment code lifetime
  enrollAttempts: 5,         // wrong codes before the active code is void
  flowTtl: 5 * MIN,          // WebAuthn challenge lifetime
  failureWindow: 15 * MIN,
  failuresPerIp: 10,         // failed auth calls per IP and window, then 429
  flowsPerIp: 5,
  flowsTotal: 100,
  sessions: 10,
  passkeys: 10,
  body: 16 * 1024,           // bytes of an auth request body
} as const;

// How long a sign-in lasts: `idle` after the last input, `total` in all. A registered browser signs each request with a key that cannot
// be taken out of it, so its cookie alone is worth nothing. A server without an owner PC has no such key, only the cookie.
export const SIGN_IN = {
  registered: { idle: 90 * DAY, total: 365 * DAY },
  passwordOnly: { idle: 2 * 60 * MIN, total: 12 * 60 * MIN },
} as const;
const signInLimits = (trusted: boolean) => trusted ? SIGN_IN.registered : SIGN_IN.passwordOnly;

export type ConsoleSession = { csrf: string; actor: string; access?:string; hash?:string; device?:string; current(): boolean };

const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url
const DIGEST = /^[0-9a-f]{64}$/;
const meta = (sql: SqlStorage, k: string) =>
  sql.exec('SELECT v FROM console_meta WHERE k=?', k).toArray()[0]?.v as string | undefined;
const setMeta = (sql: SqlStorage, k: string, v: string) =>
  sql.exec('INSERT INTO console_meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v);
const generation = (sql: SqlStorage) => Number(meta(sql, 'gen') ?? 0);

function b64u(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const random = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
async function sha256hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const cookieAttrs = '; Path=/; Secure; HttpOnly; SameSite=Strict';
const clearCookie = CONSOLE_COOKIE + '=' + cookieAttrs + '; Max-Age=0';
function json(body: unknown, status = 200, cookie?: string, extra?: Record<string, string>): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', ...extra });
  if (cookie) headers.append('Set-Cookie', cookie);
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}
const fail = (status: number, error: string, cookie?: string, extra?: Record<string, string>) =>
  json({ error }, status, cookie, extra);

function readCookie(request: Request): string | undefined {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === CONSOLE_COOKIE) return part.slice(i + 1).trim();
  }
}
const isJson = (request: Request) =>
  (request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase() === 'application/json';
const clientIp = (request: Request) => request.headers.get('CF-Connecting-IP') ?? 'unknown';

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get('Content-Length') ?? 0) > CONSOLE_LIMITS.body || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > CONSOLE_LIMITS.body) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  try {
    const v = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(all));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

// Nobody goes by a row that is past its time: every lookup checks that itself. An open page asks every few seconds, so for one
// that only reads they are cleared once a minute.
const pruned = new WeakMap<SqlStorage, number>();
function prune(sql: SqlStorage, now: number, reads: boolean): void {
  if (reads && now - (pruned.get(sql) ?? 0) < MIN) return;
  pruned.set(sql, now);
  sql.exec('DELETE FROM console_flows WHERE expires_at<=?', now);
  sql.exec('DELETE FROM console_setup WHERE expires_at<=?', now);
  sql.exec('DELETE FROM console_sessions WHERE expires_at<=? OR seen_at<=?', now, now - signInLimits(trustEnabled(sql)).idle);
  sql.exec('DELETE FROM console_failures WHERE at<=?', now - CONSOLE_LIMITS.failureWindow);
  sql.exec('DELETE FROM trust_prelogin WHERE expires<=?', now);
  sql.exec('DELETE FROM trust_sessions WHERE hash NOT IN (SELECT hash FROM console_sessions)');
}

function limited(sql: SqlStorage, ip: string, now: number): boolean {
  const n = sql.exec('SELECT COUNT(*) AS n FROM console_failures WHERE ip=? AND at>?',
    ip, now - CONSOLE_LIMITS.failureWindow).one().n;
  return Number(n) >= CONSOLE_LIMITS.failuresPerIp;
}
function failure(sql: SqlStorage, ip: string): void {
  sql.exec('INSERT INTO console_failures(ip,at) VALUES(?,?)', ip, Date.now());
  // Bound the table when many addresses fail at once.
  sql.exec('DELETE FROM console_failures WHERE rowid NOT IN (SELECT rowid FROM console_failures ORDER BY at DESC LIMIT 5000)');
}

function addFlow(sql: SqlStorage, kind: string, challenge: string, enrollHash: string | null, gen: number,
  ip: string): string {
  const now = Date.now();
  sql.exec(`DELETE FROM console_flows WHERE id IN (SELECT id FROM console_flows WHERE ip=?
    ORDER BY created_at DESC LIMIT -1 OFFSET ?)`, ip, CONSOLE_LIMITS.flowsPerIp - 1);
  sql.exec(`DELETE FROM console_flows WHERE id IN (SELECT id FROM console_flows
    ORDER BY created_at DESC LIMIT -1 OFFSET ?)`, CONSOLE_LIMITS.flowsTotal - 1);
  const id = random(18);
  sql.exec('INSERT INTO console_flows(id,kind,challenge,enroll_hash,gen,ip,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)',
    id, kind, challenge, enrollHash, gen, ip, now, now + CONSOLE_LIMITS.flowTtl);
  return id;
}

// Single use: the flow is gone before any await, so a replay finds nothing.
function takeFlow(sql: SqlStorage, id: unknown, kind: string) {
  if (typeof id !== 'string' || id.length > 64) return undefined;
  const row = sql.exec('SELECT challenge,enroll_hash,gen FROM console_flows WHERE id=? AND kind=? AND expires_at>?',
    id, kind, Date.now()).toArray()[0];
  sql.exec('DELETE FROM console_flows WHERE id=?', id);
  return row as { challenge: string; enroll_hash: string | null; gen: number } | undefined;
}

type Prepared = { token: string; hash: string; csrf: string };
async function prepareSession(): Promise<Prepared> {
  const token = random();
  return { token, hash: await sha256hex(token), csrf: random() };
}
function startSession(sql: SqlStorage, s: Prepared, passkeyId: string, actor: string, device = ''): Response {
  const now = Date.now(), trusted = trustEnabled(sql), { total } = signInLimits(trusted);
  if (trusted) {
    if (!device || trustLocked(sql)) return fail(403,'locked');
    const authorized = browserAccess(sql,device);
    if (!authorized) {
      // A valid password or passkey alone creates no owner session. Never evict
      // approved devices to make room for untrusted enrollment attempts.
      sql.exec('DELETE FROM trust_prelogin WHERE device=?',device);
      sql.exec('DELETE FROM trust_prelogin WHERE hash IN (SELECT hash FROM trust_prelogin ORDER BY expires DESC LIMIT -1 OFFSET 63)');
      sql.exec('INSERT INTO trust_prelogin(hash,device,actor,passkey,expires) VALUES(?,?,?,?,?)',s.hash,device,actor,passkeyId,now+600000);
      return json({pending:true},200,CONSOLE_COOKIE+'='+s.token+cookieAttrs+'; Max-Age=600');
    }
    sql.exec('INSERT INTO trust_sessions(hash,device) VALUES(?,?)',s.hash,device);
    trustEvent(sql,'login',String(authorized.name));
  }
  // The one unused the longest makes room.
  sql.exec(`DELETE FROM console_sessions WHERE hash IN (SELECT hash FROM console_sessions
    ORDER BY seen_at DESC LIMIT -1 OFFSET ?)`, CONSOLE_LIMITS.sessions - 1);
  sql.exec('INSERT INTO console_sessions(hash,csrf,actor,passkey_id,created_at,expires_at,seen_at) VALUES(?,?,?,?,?,?,?)',
    s.hash, s.csrf, actor, passkeyId, now, now + total, now);
  const cookie = CONSOLE_COOKIE + '=' + s.token + cookieAttrs + '; Max-Age=' + total / 1000;
  return json({ csrf: s.csrf, actor }, 200, cookie);
}

async function currentSession(request: Request, sql: SqlStorage, device:string) {
  const token = readCookie(request);
  if (!token || !TOKEN.test(token)) return undefined;
  return sessionByHash(sql,device,await sha256hex(token));
}
function sessionByHash(sql: SqlStorage, device: string, hash: string) {
  const now = Date.now(), trust = trustState(sql);
  const row = sql.exec(`SELECT s.csrf,s.actor,s.expires_at,s.seen_at FROM console_sessions s
    WHERE (s.passkey_id='' OR EXISTS(SELECT 1 FROM console_passkeys p WHERE p.id=s.passkey_id)) AND s.hash=? AND s.expires_at>? AND s.seen_at>?`,
    hash, now, now - signInLimits(!!trust).idle).toArray()[0];
  if (!row) return undefined;
  let access = '';
  if (trust) {
    if (!device || trust.locked || !sql.exec('SELECT 1 FROM trust_sessions WHERE hash=? AND device=?',hash,device).toArray().length)
      return undefined;
    const browser = browserAccess(sql,device);
    if (!browser) return undefined;
    access=String(browser.access);
    heartbeat(sql, () => sql.exec('UPDATE trust_devices SET used=? WHERE id=? AND used<?',now,device,now-MIN));
  }
  // Authentication and its in-flight rechecks are passive; only foreground input advances the idle deadline.
  return { hash, access, csrf: String(row.csrf), actor: String(row.actor), expiresAt: Number(row.expires_at) };
}

const passkeyCount = (sql: SqlStorage) => Number(sql.exec('SELECT COUNT(*) AS n FROM console_passkeys').one().n);

type Commit = (apply: () => Response) => Response;
async function auth(request: Request, sql: SqlStorage, origin: string, action: string, installSecret: string, commit: Commit, device:string): Promise<Response> {
  if (request.method !== 'POST') return fail(405, 'method', undefined, { Allow: 'POST' });
  const ip = clientIp(request);
  const rpID = new URL(origin).hostname;

  if (trustEnabled(sql) && ['master/change','master/setup'].includes(action)) return fail(403,'pc_only');
  if (action === 'logout') {
    const token = readCookie(request);
    if (token && TOKEN.test(token)) {
      const hash=await sha256hex(token);
      if (trustEnabled(sql)) {
        sql.exec('DELETE FROM trust_prelogin WHERE hash=? AND device=?',hash,device);
        sql.exec('DELETE FROM console_sessions WHERE hash=? AND hash IN (SELECT hash FROM trust_sessions WHERE device=?)',hash,device);
      } else sql.exec('DELETE FROM console_sessions WHERE hash=?',hash);
    }
    return json(null, 204, clearCookie);
  }
  if (action==='trust' && device) {
    const payload=await readBody(request);
    const token=readCookie(request);
    if (!token || !TOKEN.test(token) || !payload) return fail(401,'unauthenticated');
    const hash=await sha256hex(token), next=await prepareSession();
    const invite=typeof payload.invite==='string' && TOKEN.test(payload.invite) ? await sha256hex(payload.invite) : '';
    return commit(()=>{
      const pre=sql.exec('SELECT * FROM trust_prelogin WHERE hash=? AND device=? AND expires>?',hash,device,Date.now()).toArray()[0];
      if (!pre || trustLocked(sql)) {
        // Another tab may already have promoted the shared cookie. Never expire it from an older poll's response.
        if (payload.action==='status' && sessionByHash(sql,device,hash)) return json({state:'approved'});
        return fail(401,'unauthenticated');
      }
      const result=browserRequest(sql,device,payload.action,payload.name,invite);
      if (result.state==='approved') {
        sql.exec('DELETE FROM trust_prelogin WHERE hash=?',hash);
        const session=startSession(sql,next,String(pre.passkey),String(pre.actor),device);
        return json(result,200,session.headers.get('Set-Cookie')!);
      }
      return json(result);
    });
  }
  if (!['master/setup', 'master/change', 'password', 'register/options', 'register/verify', 'login/options', 'login/verify','approval/options','approval/verify',
    'confirm/options','confirm/verify','confirm/password'].includes(action)) return fail(404, 'not_found');
  if (limited(sql, ip, Date.now())) return fail(429, 'rate_limited', undefined,
    { 'Retry-After': String(CONSOLE_LIMITS.failureWindow / 1000) });
  const body = await readBody(request);
  if (!body) { failure(sql, ip); return fail(400, 'body'); }

  if (trustEnabled(sql) && (!device || trustLocked(sql))) return fail(403,'device_proof');
  const genAtStart = generation(sql);
  const confirming=action.startsWith('approval/') || action.startsWith('confirm/');
  if (confirming && !device) return fail(403,'device_access');
  const protectedAction = confirming || action.startsWith('register/') || action === 'master/change';
  const owner = protectedAction ? await currentSession(request, sql, device) : undefined;
  if (protectedAction) {
    if (!owner) return fail(401, 'unauthenticated');
    if (device && owner.access!=='approve') return fail(403,'device_access');
    if (!same(request.headers.get('X-CSRF-Token') ?? '', owner.csrf)) return fail(403, 'csrf');
  }
  const ownerValid = () => owner && sql.exec(
    'SELECT 1 FROM console_sessions WHERE hash=? AND expires_at>? AND seen_at>?',
    owner.hash, Date.now(), Date.now() - signInLimits(trustEnabled(sql)).idle).toArray().length === 1;
  if (action === 'password' || action === 'master/change' || action === 'register/options' || action === 'confirm/password') {
    if (action === 'confirm/password') {
      if (typeof body.digest !== 'string' || !DIGEST.test(body.digest)) return fail(400, 'body');
      // The owner asked for the passkey each time.
      if (confirmRequired(sql)) return fail(403, 'passkey_required');
    }
    const result = await verifyMaster(sql, ip, action === 'master/change' ? body.currentPassword : body.password);
    if (result !== 'ok') return fail(result === 'setup_required' ? 409 : result === 'rate_limited' ? 429 : 401, result);
    if (action === 'password') {
      const session = await prepareSession();
      if (genAtStart !== generation(sql)) return fail(409, 'revoked');
      return startSession(sql, session, '', 'owner/master', device);
    }
    if (!ownerValid()) return fail(401, 'unauthenticated');
    if (action === 'confirm/password') {
      giveConfirmation(sql, owner!.hash, body.digest as string);
      return json({ ok: true });
    }
  }

  if (action === 'master/setup' || action === 'master/change') {
    const setup = action === 'master/setup';
    const hash = setup && typeof body.token === 'string' && TOKEN.test(body.token) ? await sha256hex(body.token) : '';
    const canSetup = () => sql.exec('SELECT 1 FROM console_setup WHERE hash=? AND expires_at>?', hash, Date.now()).toArray().length === 1;
    if (setup && !canSetup()) {
      failure(sql, ip);
      sql.exec('UPDATE console_setup SET attempts=attempts+1');
      sql.exec('DELETE FROM console_setup WHERE attempts>=?', CONSOLE_LIMITS.enrollAttempts);
      return fail(403, 'setup_expired');
    }
    const password = body.password;
    if (typeof password !== 'string' || !password.trim() || /[\uD800-\uDFFF\r\n\0]/u.test(password) ||
      !(body.mode === 'generated' ? /^[A-Za-z0-9_-]{32}$/.test(password) :
        body.mode === 'manual' && [...password].length >= 12 && [...password].length <= 128))
      return fail(400, 'password_policy');
    if (body.mode === 'generated' && body.saved !== true) return fail(400, 'save_required');
    if (body.confirmation !== password) return fail(400, 'confirmation');
    if ((installSecret && await safeEqual(password, installSecret)) || await matches(master(sql), password))
      return fail(409, 'reused_password');
    const value = await prepareMaster(password);
    const session = await prepareSession();
    return commit(() => {
      if (setup && !canSetup()) return fail(403, 'setup_expired');
      if (generation(sql) !== genAtStart || (!setup && !ownerValid())) return fail(409, 'revoked');
      resetAccess(sql, setup);
      saveMaster(sql, value);
      return startSession(sql, session, '', 'owner/master', device);
    });
  }

  if (action === 'register/options') {
    const hash = owner!.hash;
    if (passkeyCount(sql) >= CONSOLE_LIMITS.passkeys) return fail(409, 'passkey_limit');
    let userId = meta(sql, 'user_id');
    if (!userId) { userId = random(); setMeta(sql, 'user_id', userId); }
    const gen = generation(sql);
    const exclude = sql.exec('SELECT id,transports FROM console_passkeys').toArray().map((r) => ({
      id: String(r.id), transports: JSON.parse(String(r.transports)) as AuthenticatorTransportFuture[] }));
    const options = await generateRegistrationOptions({
      rpName: 'madang', rpID, userName: 'owner', userDisplayName: 'madang owner', userID: unb64u(userId),
      attestationType: 'none', excludeCredentials: exclude, timeout: CONSOLE_LIMITS.flowTtl,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    return json({ flow: addFlow(sql, 'register', options.challenge, hash, gen, ip), options });
  }

  if (action === 'login/options'||action==='approval/options'||action==='confirm/options') {
    let binding: string | null=null;
    if (action==='confirm/options') {
      if (typeof body.digest!=='string' || !DIGEST.test(body.digest)) return fail(400,'body');
      binding=JSON.stringify([owner!.hash,'','',body.digest]);
    } else if (confirming) {
      const {job,id,digest}=body;
      if (typeof job!=='string'||typeof id!=='string'||typeof digest!=='string'||
          !sql.exec("SELECT 1 FROM console_approvals WHERE job=? AND id=? AND digest=? AND state='pending' AND expires>?",job,id,digest,Date.now()).toArray().length)
        return fail(409,'expired');
      binding=JSON.stringify([owner!.hash,job,id,digest]);
    }
    if (passkeyCount(sql) === 0) return fail(409, 'not_enrolled');
    const gen = generation(sql);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required',
      allowCredentials: [], timeout: CONSOLE_LIMITS.flowTtl });
    return json({ flow: addFlow(sql, confirming?'approval':'login', options.challenge, binding, gen, ip), options });
  }

  const response = body.response;
  if (!response || typeof response !== 'object' || typeof (response as { id?: unknown }).id !== 'string') {
    failure(sql, ip);
    return fail(400, 'body');
  }

  if (action === 'register/verify') {
    const flow = takeFlow(sql, body.flow, 'register');
    if (!flow) { failure(sql, ip); return fail(400, 'flow'); }
    let credential;
    try {
      const v = await verifyRegistrationResponse({ response: response as RegistrationResponseJSON,
        expectedChallenge: flow.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
      if (!v.verified) throw new Error('unverified');
      credential = v.registrationInfo.credential;
    } catch {
      failure(sql, ip);
      return fail(400, 'verification');
    }
    const name = 'pk-' + (await sha256hex(credential.id)).slice(0, 8);
    const session = await prepareSession();
    // The registration ceremony belongs to the session which confirmed the master password.
    if (generation(sql) !== Number(flow.gen)) return fail(409, 'revoked');
    if (!ownerValid() || flow.enroll_hash !== owner!.hash) return fail(403, 'session_mismatch');
    if (passkeyCount(sql) >= CONSOLE_LIMITS.passkeys) return fail(409, 'passkey_limit');
    if (sql.exec('SELECT 1 FROM console_passkeys WHERE id=?', credential.id).toArray()[0]) return fail(409, 'duplicate');
    sql.exec('DELETE FROM console_sessions WHERE hash=?', owner!.hash);
    sql.exec('INSERT INTO console_passkeys(id,name,public_key,counter,transports,created_at) VALUES(?,?,?,?,?,?)',
      credential.id, name, b64u(credential.publicKey), credential.counter,
      JSON.stringify(credential.transports ?? []), Date.now());
    return startSession(sql, session, credential.id, 'owner/' + name, device);
  }

  // login/verify
  const flow = takeFlow(sql, body.flow, confirming?'approval':'login');
  if (!flow) { failure(sql, ip); return fail(400, 'flow'); }
  const id = (response as { id: string }).id;
  const row = sql.exec('SELECT name,public_key,counter,transports FROM console_passkeys WHERE id=?', id).toArray()[0];
  if (!row) { failure(sql, ip); return fail(401, 'verification'); }
  let newCounter;
  try {
    const v = await verifyAuthenticationResponse({ response: response as AuthenticationResponseJSON,
      expectedChallenge: flow.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id, publicKey: unb64u(String(row.public_key)), counter: Number(row.counter),
        transports: JSON.parse(String(row.transports)) as AuthenticatorTransportFuture[] } });
    if (!v.verified) throw new Error('unverified');
    newCounter = v.authenticationInfo.newCounter;
  } catch {
    failure(sql, ip);
    return fail(401, 'verification');
  }
  const session = await prepareSession();
  if (generation(sql) !== Number(flow.gen)) return fail(409, 'revoked');
  const now = sql.exec('SELECT counter FROM console_passkeys WHERE id=?', id).toArray()[0];
  if (!now) return fail(401, 'verification');
  // A concurrent login with the same counter value (a cloned key, or a replay) loses.
  if (Number(now.counter) !== 0 && newCounter <= Number(now.counter)) { failure(sql, ip); return fail(401, 'verification'); }
  sql.exec('UPDATE console_passkeys SET counter=?, last_used_at=? WHERE id=?', newCounter, Date.now(), id);
  if(confirming) {
    const [hash,job,message,digest]=JSON.parse(flow.enroll_hash!);
    if(!ownerValid()||owner!.hash!==hash) return fail(403,'session_mismatch');
    giveConfirmation(sql,hash,digest,job,message);
    return json({ok:true});
  }
  return startSession(sql, session, id, 'owner/' + String(row.name), device);
}

/**
 * Gate for every /console/api/* request. Handles /console/api/auth/* and
 * GET /console/api/session itself; for any other path it returns the verified
 * session, or a Response (401, 403, 405, 415, 429) the caller sends as is.
 */
export async function consoleAuth(request: Request, sql: SqlStorage, origin: string, installSecret = '', commit: Commit = fn => fn()): Promise<Response | ConsoleSession> {
  const path = new URL(request.url).pathname;
  const mutating = request.method !== 'GET' && request.method !== 'HEAD';
  prune(sql, Date.now(), !mutating);
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && !(site === 'none' && !mutating)) return fail(403, 'cross_site');
  const from = request.headers.get('Origin');
  if (mutating ? from !== origin : from !== null && from !== origin) return fail(403, 'origin');
  if (mutating && !isJson(request)) return fail(415, 'json');

  let device='';
  const trust = trustState(sql);
  if (trust) {
    // Lock already invalidated server sessions. Only an explicit logout may erase the shared cookie:
    // a locked poll's response can arrive after the device was unlocked and signed in again.
    const onLock = request.method==='POST' && path==='/console/api/auth/logout' ? clearCookie : undefined;
    if (trust.locked) return fail(403,'locked',onLock);
    device=await verifyDevice(request,sql,origin) ?? '';
    if (!device) return fail(403,deviceClockSkewed(request.headers.get('X-Madang-Time') ?? '') ? 'device_clock' : 'device_proof');
    if (trustLocked(sql)) return fail(403,'locked',onLock);
  }
  if (path.startsWith('/console/api/auth/')) return auth(request, sql, origin, path.slice('/console/api/auth/'.length), installSecret, commit, device);

  const session = await currentSession(request, sql, device);
  if (!session) {
    const token=readCookie(request);
    if (device && token && TOKEN.test(token) &&
        sql.exec('SELECT 1 FROM trust_prelogin WHERE hash=? AND device=? AND expires>?',await sha256hex(token),device,Date.now()).toArray().length)
      return fail(403,'device_pending');
    // A response to an old request must not overwrite a newer session in the browser.
    return fail(401, 'unauthenticated');
  }
  if (path === '/console/api/session') {
    if (request.method !== 'GET') return fail(405, 'method', undefined, { Allow: 'GET' });
    return json({ csrf: session.csrf, actor: session.actor, expiresAt: session.expiresAt,
      ...(device ? {trustEnabled:true, access:session.access} : {}) });
  }
  if (mutating && !same(request.headers.get('X-CSRF-Token') ?? '', session.csrf)) return fail(403, 'csrf');
  const operation=path.slice('/console/api/'.length);
  if (operation==='activity') {
    if (request.method!=='POST') return fail(405,'method',undefined,{Allow:'POST'});
    const now=Date.now();
    heartbeat(sql, () => sql.exec('UPDATE console_sessions SET seen_at=? WHERE hash=? AND seen_at<=?',now,session.hash,now-MIN));
    return json({ok:true});
  }
  if (operation==='security' && session.access!=='approve') return fail(403,'device_access');
  if (device && mutating) {
    const allowed = session.access==='work' ? ['actions','folders','project','settings-request','presets','dot-worker','file']
      : session.access==='read' ? ['actions','folders','project'] : [];
    if (session.access!=='approve' && !allowed.includes(operation)) return fail(403,'device_access');
  }
  const current = () => {
    const valid = sessionByHash(sql,device,session.hash);
    return !!valid && valid.access === session.access && valid.actor === session.actor && valid.csrf === session.csrf;
  };
  // Keep the local recheck out of the session data passed to route handlers.
  const result = { csrf: session.csrf, actor: session.actor, current, ...(device && {access:session.access,hash:session.hash,device}) };
  return Object.defineProperty(result, 'current', { enumerable: false });
}

/** Called after root (PC) auth. `hash` = lowercase SHA-256 hex of the base64url text of 32 random bytes. Replaces any earlier code. */
export function consoleSetup(sql: SqlStorage, hash: string): void {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new TypeError('Setup hash must be lowercase SHA-256 hex');
  const now = Date.now();
  sql.exec('DELETE FROM console_setup');
  sql.exec("DELETE FROM console_flows WHERE kind='register'");
  sql.exec('INSERT INTO console_setup(hash,created_at,expires_at,attempts) VALUES(?,?,?,0)',
    hash, now, now + CONSOLE_LIMITS.enrollTtl);
}

/** Called after root (PC) auth. Ends every session and removes every passkey, code and pending flow at once. */
export function consoleRevoke(sql: SqlStorage): void {
  resetAccess(sql, true);
}
export function resetAccess(sql: SqlStorage, removePasskeys: boolean) {
  forgetSessions(sql);
  if (removePasskeys) sql.exec('DELETE FROM console_passkeys');
  setMeta(sql, 'gen', String(generation(sql) + 1));
  for (const table of ['console_sessions', 'console_setup', 'console_flows']) sql.exec('DELETE FROM ' + table);
}
