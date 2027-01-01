import { Outcome, DotGrant, DotConnection, HOUR, DAY, EVENT, bad, forbidden, conflict, canonical, grantUnexpired } from '../mail/core';
import type { MailService } from '../mailbox';
import { verifyMaster } from '../access/master.mts';
import { acceptUntil, cleanName, consumeConnector, signInText, trustEnabled, trustLocked, verifyRoleManagement, windowRequest, type SignIn } from '../access/trust';
import { check } from '../console-api/policy';
import { usedDots } from '../console-api/state.mts';
import { labelNames } from './labels.mts';
import { sha256Hex } from '../mail/webhook';
import { z } from 'zod';
import {labelReserved} from '../access/keys';
import { invalidateDotWorkers } from './end';
import { cloudRevoked, savedRole, roleFor } from './roles';

// workers-oauth-provider stores grants separately from access tokens. Keep the
// dependency on its KV format here. Never send encrypted props or tokens to the DO.
const prefix = 'grant:owner:';
const validId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);

type LiveGrant = DotGrant & { expiresAt: number };
const grantRecord = z.object({
  id: z.string(), userId: z.literal('owner'), createdAt: z.int().positive(), expiresAt: z.int().positive().optional(),
  metadata: z.object({ dot: z.string(), dotVersion: z.string(), roleBinding: z.string().regex(/^[a-f0-9]{64}$/) }),
});
function summary(id: string, value: unknown): LiveGrant | null {
  const parsed = grantRecord.safeParse(value);
  if (!parsed.success || !validId(id) || parsed.data.id !== id) return null;
  const g = parsed.data;
  const { dot, dotVersion: version, roleBinding: binding } = g.metadata, pending = g.expiresAt === undefined;
  const expiresAt = (g.expiresAt ?? g.createdAt + 600) * 1000;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null;
  return { id, dot, version, pending, expiresAt, binding };
}

// The provider's exchange callback runs BEFORE storage and can still fail.
// Observe the actual grant writes, including refresh (which can shorten the
// expiry). In this provider revokeGrant first lists the grant's tokens,
// then deletes them and the grant. Fence it before even the first page:
// cleanup can fail if the list quota is already exhausted. Revoking only
// an access token deletes that token directly and leaves the grant alone.
export function observeGrantChanges(kv: KVNamespace, box: {
  noteGrant(grant: LiveGrant): Promise<void>;
  endGrant(id: string): Promise<void>;
}): KVNamespace {
  const ended = new Set<string>();
  async function end(id: string) {
    if (ended.has(id) || !validId(id)) return;
    await box.endGrant(id);
    ended.add(id);
  }
  return {
    get: kv.get.bind(kv), getWithMetadata: kv.getWithMetadata.bind(kv),
    async list(options) {
      const id = /^token:owner:([a-zA-Z0-9_-]{1,128}):$/.exec(options?.prefix ?? '')?.[1];
      if (id) await end(id);
      return kv.list(options);
    },
    async put(key, value, options) {
      await kv.put(key, value, options);
      if (!key.startsWith(prefix) || typeof value !== 'string') return;
      const grant = summary(key.slice(prefix.length), JSON.parse(value));
      if (grant) await box.noteGrant(grant);
    },
    async delete(key) {
      if (key.startsWith(prefix)) await end(key.slice(prefix.length));
      await kv.delete(key);
    },
  };
}

// The persistent index is only a lookup hint. Never trust it, a subscription
// or a saved role as evidence of a live grant. Cold starts validate the provider record. Only read-only displays reuse a
// recent snapshot. Every operation that can authorize work reads KV directly.
export class DotGrants {
  private display = new Map<string, { grant: LiveGrant; until: number }>();
  private absentUntil = new Map<string, number>();
  constructor(private service: MailService) {}

  private async read(id: string) {
    if (!validId(id)) return null;
    const value = await this.service.env.OAUTH_KV.get(prefix + id, 'json'), stored = summary(id, value);
    if (value !== null && !stored?.pending) return stored;
    // KV may still give the state before the sign-in for a minute or so, or none, which refused ChatGPT its first requests. The
    // sign-in itself was kept here, also over a restart of this object. matches() refuses it once the connection is ended.
    for (const { v } of this.service.sql.exec('SELECT v FROM state WHERE k>? AND k<?', 'dot-signed:', 'dot-signed;').toArray()) {
      const { grant, until } = JSON.parse(String(v)) as { grant: LiveGrant; until: number };
      if (grant.id === id && until > Date.now()) return grant;
    }
    return stored;
  }
  /** The OAuth provider wrote this grant: at the approval, at the sign-in, and again whenever a token is renewed. */
  written(grant: LiveGrant) {
    const key = 'dot-signed:' + grant.dot, last = this.service.get(key);
    if (!grant.pending && this.matches(grant) && (!last || JSON.parse(last).grant.id !== grant.id))
      this.service.set(key, JSON.stringify({ grant, until: Date.now() + 5 * 60_000 }));
    this.note(grant);
  }
  matches(grant: LiveGrant) {
    const s = this.service;
    return grant.expiresAt > Date.now() && s.versions.get(grant.dot) === grant.version && !!roleFor(s, grant);
  }
  note(grant: LiveGrant) {
    if (!this.matches(grant)) return;
    const key = 'dot-grant:' + grant.dot;
    if (this.service.get(key) !== grant.id) this.service.set(key, grant.id);
    this.absentUntil.delete(grant.dot);
    this.display.set(grant.dot, { grant, until: Date.now() + 60_000 });
  }
  async end(id: string) {
    const known = [...this.display.values()].find(entry => entry.grant.id === id)?.grant;
    const grant = known && this.matches(known) ? known : await this.read(id);
    if (grant && this.matches(grant)) revokeGrant(this.service, grant.dot);
  }
  async connected(id: string, dot: string) {
    const grant = await this.read(id);
    return grant && !grant.pending && grant.dot === dot && this.matches(grant) ? grant : null;
  }
  async authenticate(c: DotConnection) {
    const grant = await this.connected(c.grantId, c.dot);
    if (!grant || grant.binding !== c.binding || !this.matches(grant)) {
      if (this.display.get(c.dot)?.grant.id === c.grantId) this.display.delete(c.dot);
      return false;
    }
    this.note(grant);
    return true;
  }
  private async forLabel(dot: string, displayOnly: boolean) {
    const s = this.service;
    const cached = this.display.get(dot);
    if (displayOnly && cached && cached.until > Date.now() && this.matches(cached.grant)) return cached.grant;
    if (displayOnly && (this.absentUntil.get(dot) ?? 0) > Date.now()) return null;
    const id = s.get('dot-grant:' + dot);
    if (id) {
      const grant = await this.read(id);
      if (grant && grant.dot === dot && this.matches(grant)) {
        this.note(grant);
        return grant;
      }
      if (this.display.get(dot) === cached) {
        this.display.delete(dot);
        this.absentUntil.set(dot, Date.now() + 60_000);
      }
    }
    return null;
  }
  /** Whether the client has fetched its token for this label, and for which grant. For display: writes nothing. */
  async joined(dot: string, binding: string): Promise<string | null> {
    const id = this.service.get('dot-grant:' + dot), cached = this.display.get(dot);
    if (!id) return null;
    if (cached?.grant.id !== id || cached.until <= Date.now()) {
      const grant = await this.read(id);
      if (!grant || grant.dot !== dot || !this.matches(grant)) return null;
      this.note(grant);
    }
    const grant = this.display.get(dot)?.grant;
    return grant && grant.binding === binding && !grant.pending && this.matches(grant) ? grant.id : null;
  }
  async live(dot?: string, displayOnly = false): Promise<DotGrant[]> {
    const s = this.service;
    const labels = dot === undefined ? usedDots(s.sql, s.dots) : s.dots.includes(dot) ? [dot] : [];
    const grants = await Promise.all(labels.map(label => this.forLabel(label, displayOnly)));
    return grants.filter((g): g is LiveGrant => !!g && this.matches(g));
  }
}

export async function manageDot(s: MailService, action: 'dot-role' | 'dot-disconnect', input: Record<string, unknown>): Promise<Outcome<Record<string, unknown>>> {
  // Only the mailbox supplies grants. Recheck after the signature awaits.
  const { dot, role, roleRevision } = input;
  if (typeof dot !== 'string' || !s.dots.includes(dot) || typeof roleRevision !== 'string' || !Array.isArray(input.grants))
    return bad('Check dot and roleRevision');
  if (action === 'dot-role' ? !(role === 'workers' || role === 'off') : role !== undefined)
    return bad('Check role');
  const revision = action === 'dot-role' ? await sha256Hex(crypto.randomUUID()) : undefined;
  if (trustEnabled(s.sql)) {
    try {
      const recheck = await verifyRoleManagement(s.sql, s.env.PUBLIC_ORIGIN.replace(/\/$/, ''),
        action === 'dot-role' ? {op:action, dot, role, roleRevision} : {op:action, dot, roleRevision}, input.management);
      recheck();
    } catch {
      return forbidden('Manage Dot connections in This PC settings on the owner PC. A valid management signature is required.');
    }
  }
  // No await between checking the connection, revision and lock and saving.
  const matches = (input.grants as DotGrant[]).filter(g => g.dot === dot && g.version === s.versions.get(dot) && grantUnexpired(g));
  const changed = () => conflict('Dot connection or role changed. Refresh Dot connections.');
  if (action === 'dot-disconnect') {
    // What the owner allowed says which Dot is meant, whether its connection still stands, waits for its sign-in or is long
    // gone, and also while the server is locked.
    if (savedRole(s, dot)?.revision !== roleRevision) return changed();
    // What its connection left at the OAuth provider: none, the one in use, or the last one that was seen here. The IDs are
    // internal to the Worker and never returned by mail_admin.
    const grantIds = [...new Set([...matches.map(g => g.id), s.get('dot-grant:' + dot) ?? ''])].filter(validId), result = revokeGrant(s, dot);
    return 'error' in result ? result : {ok:{grantIds}};
  }
  if (cloudRevoked(s)) return forbidden('Dot access is locked or revoked');
  const grant = matches.length === 1 && !matches[0].pending ? matches[0] : null;
  if (!grant || roleFor(s, grant)?.revision !== roleRevision) return changed();
  s.ctx.storage.transactionSync(() => {
    invalidateDotWorkers(s, 'connection_changed',dot);
    s.set('dot-role:' + dot, JSON.stringify({ binding: grant.binding, role, revision }));
    s.audit('pc', 'dot-role', { dot, role }, 'ok');
  });
  for (const waiter of s.waiters) if (waiter.dot === dot) waiter.wake();
  return { ok: { dot, role, roleRevision: revision } };
}

export async function configuredDots(s: MailService): Promise<string[]> {
  return s.dots;
}

// A temporary lock (false) must not invalidate a grant like a removed label (null).
export async function dotVersion(s: MailService, dot: string): Promise<string | null | false> {
  return trustLocked(s.sql) ? false : s.versions.get(dot) ?? null;
}

export function stopDot(s: MailService, dot: string): void {
  invalidateDotWorkers(s, 'revoked',dot);
  const args = canonical({ to: dot });
  s.sql.exec('DELETE FROM state WHERE k IN (?,?,?,?)', `consent:${dot}`, `dot-role:${dot}`, `dot-grant:${dot}`, `dot-signed:${dot}`);
  s.sql.exec("UPDATE subscriptions SET state='revoked', updated_at=? WHERE state='active' AND args=?", Date.now(), args);
  s.sql.exec("UPDATE deliveries SET state='cancelled' WHERE state IN ('pending','pc_wait') AND subscription_id IN (SELECT id FROM subscriptions WHERE args=?)", args);
  if (trustEnabled(s.sql))
    s.sql.exec('DELETE FROM trust_requests WHERE id IN (SELECT approval FROM connector_consents WHERE dot=?)', dot);
  s.sql.exec('DELETE FROM connector_consents WHERE dot=?', dot);
  s.sql.exec('DELETE FROM connector_reservations WHERE dot=?', dot);
}

export async function revokeCloud(s: MailService, dot?: string): Promise<Outcome<Record<string, unknown>>> {
  return revokeGrant(s, dot);
}

export function revokeGrant(s: MailService, dot?: string): Outcome<Record<string, unknown>> {
  if (dot !== undefined && !s.dots.includes(dot)) return bad(`dot must be one of ${labelNames(s.dots)}`);
  const next = new Map(s.versions);
  for (const label of dot ? [dot] : s.dots) next.set(label, crypto.randomUUID());
  s.ctx.storage.transactionSync(() => {
    s.set('dot_versions', JSON.stringify([...next]));
    if (dot !== undefined) {
      stopDot(s, dot);
      s.audit('pc', 'revoke-cloud', { dot }, 'ok');
      return;
    }
    invalidateDotWorkers(s, 'revoked');
    s.set('cloud_revoked', '1');
    s.sql.exec("DELETE FROM state WHERE k LIKE 'consent:%' OR k LIKE 'dot-role:%' OR k LIKE 'dot-grant:%' OR k LIKE 'dot-signed:%'");
    s.sql.exec("UPDATE subscriptions SET state='revoked', updated_at=? WHERE state='active'", Date.now());
    s.sql.exec("UPDATE deliveries SET state='cancelled' WHERE state IN ('pending','pc_wait')");
    if (trustEnabled(s.sql)) s.sql.exec("DELETE FROM trust_requests WHERE kind='window'");
    s.sql.exec('DELETE FROM connector_consents');
    s.sql.exec('DELETE FROM connector_reservations');
    s.audit('pc', 'revoke-cloud', undefined, 'ok');
  });
  s.versions = next;
  for (const waiter of s.waiters) if (waiter.dot && (!dot || waiter.dot === dot)) waiter.wake();
  return { ok: dot ? { dot, dotRevoked: true } : { cloudRevoked: true } };
}

/** Cover concurrent approvals and KV propagation for the authorization code's ten-minute lifetime. */
export async function reserveDot(s: MailService, dot: string, version?: string, request: string | null = null, binding?: string): Promise<boolean> {
  const now = Date.now();
  if (trustLocked(s.sql) || (trustEnabled(s.sql) && !request)) return false;
  const hold = s.sql.exec('SELECT request,binding FROM connector_reservations WHERE dot=? AND expires>?', dot, now).toArray()[0];
  if (request ? !hold || hold.request !== request || hold.binding !== binding : !!hold) return false;
  if (!s.versions.has(dot) || (version !== undefined && s.versions.get(dot) !== version)) return false;
  if (labelReserved(s, dot) || Number(s.get(`consent:${dot}`)) > now) return false;
  s.set(`consent:${dot}`, now + 10 * 60_000);
  // The owner has just allowed this very connection, so it starts on, whatever its label was set to
  // before. Until it is subscribed, a start that names several Dots passes it over. Token refresh makes no new reservation.
  if (binding && savedRole(s, dot)?.binding!==binding)invalidateDotWorkers(s, 'connection_changed',dot);
  if (binding) s.set('dot-role:' + dot, JSON.stringify({binding, role:'workers', revision:binding}));
  return true;
}

/** Called after the owner completes a new consent. */
export async function restoreCloud(s: MailService): Promise<void> {
  if (!trustLocked(s.sql) && cloudRevoked(s)) {
    s.set('cloud_revoked', '0');
    s.audit('pc', 'restore-cloud', undefined, 'ok');
  }
}

export async function checkOwner(s: MailService, ip: string, password: string) {
  // On the owner's server a sign-in goes through the connection window only.
  if (trustEnabled(s.sql)) return 'closed' as const;
  return verifyMaster(s.sql, ip, password, s.env.OWNER_PASSPHRASE);
}

// The OAuth provider keeps its own encrypted request and binding cookie. Keep
// only digests here so a status POST can wait without consuming that handle.
type Consent = Record<string, SqlStorageValue>;
const consentBinding = (row: Consent, ...label: string[]) =>
  sha256Hex(JSON.stringify([row.handle_hash, row.cookie_hash, row.request_hash, JSON.parse(String(row.scopes)), ...label]));
async function consentRow(service: MailService, handle: string, cookies: string) {
  const row = service.sql.exec('SELECT * FROM connector_consents WHERE handle_hash=? AND expires>?', await sha256Hex(handle), Date.now()).toArray()[0];
  const cookie = row && cookies.split(';').map(c => c.trim()).find(c => c.startsWith(row.cookie_name + '='));
  return cookie && await sha256Hex(cookie) === row.cookie_hash ? row : null;
}

/** 'password': a server without a PC goes by the master password. A code: the connection window is open and shows this request.
 *  'closed': it is not open. 'full': too many are waiting there. */
export async function rememberConsent(s: MailService, handle: string, cookie: string, requestHash: string, signIn: SignIn, scopes: string[]):
  Promise<'password' | 'locked' | 'closed' | 'full' | { code: string }> {
  if (!trustEnabled(s.sql)) return 'password';
  if (trustLocked(s.sql)) return 'locked';
  if (!cookie || !acceptUntil(s.sql)) return 'closed';
  const row = { handle_hash: await sha256Hex(handle), cookie_hash: await sha256Hex(cookie), request_hash: requestHash, scopes: JSON.stringify(scopes) };
  const binding = await consentBinding(row);
  const from = { ...signIn, app: cleanName(signIn.app) };
  return s.ctx.storage.transactionSync(() => {
    if (!acceptUntil(s.sql)) return 'closed';
    s.sql.exec('DELETE FROM connector_consents WHERE expires<=?', Date.now());
    // The same sign-in loaded again takes the place of its earlier page.
    s.sql.exec(`DELETE FROM trust_requests WHERE kind='window' AND state='pending'
      AND id IN (SELECT approval FROM connector_consents WHERE request_hash=?)`, requestHash);
    const pending = windowRequest(s.sql, binding, signInText(from));
    if (!pending) return 'full';
    s.sql.exec(`INSERT INTO connector_consents(handle_hash,cookie_name,cookie_hash,request_hash,destination,scopes,expires,binding,approval,code)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, row.handle_hash, cookie.split('=')[0], row.cookie_hash, requestHash, JSON.stringify(from), row.scopes,
      Date.now() + 600000, binding, pending.id, pending.code);
    return { code: pending.code };
  });
}

export async function forgetConsent(s: MailService, handle: string) {
  const key = await sha256Hex(handle);
  s.sql.exec('DELETE FROM connector_reservations WHERE request IN (SELECT approval FROM connector_consents WHERE handle_hash=?)', key);
  if (trustEnabled(s.sql))
    s.sql.exec('DELETE FROM trust_requests WHERE id IN (SELECT approval FROM connector_consents WHERE handle_hash=?)', key);
  s.sql.exec('DELETE FROM connector_consents WHERE handle_hash=?', key);
}

/** How a waiting sign-in page stands. It is asked every two seconds, so it writes nothing and reads a row or two. */
export async function consentState(s: MailService, handle: string, cookies: string): Promise<'pending' | 'approved' | 'denied' | 'expired'> {
  const row = await consentRow(s, handle, cookies);
  if (!row?.approval || trustLocked(s.sql)) return 'expired';
  const request = s.sql.exec('SELECT state,expires FROM trust_requests WHERE id=?', row.approval).toArray()[0];
  return request && Number(request.expires) > Date.now() ? request.state as 'pending' | 'approved' | 'denied' : 'expired';
}

/** Uses up the approval of the PC, once. The label is the one that approval names, never one the page sends. */
export async function finishConsent(s: MailService, handle: string, cookies: string, scopes: string[]): Promise<{ dot: string; version: string; request: string; binding: string } | null> {
  const row = await consentRow(s, handle, cookies);
  const dot = String(row?.dot ?? ''), version = s.versions.get(dot);
  if (!row || !version || row.scopes !== JSON.stringify(scopes)) return null;
  const binding = await consentBinding(row, dot, version);
  return s.ctx.storage.transactionSync(() => {
    if (s.versions.get(dot) !== version || !consumeConnector(s.sql, String(row.approval), binding)) return null;
    s.sql.exec('DELETE FROM connector_consents WHERE handle_hash=?', row.handle_hash);
    return { dot, version, request: String(row.approval), binding };
  });
}

/** The labels a new connection can take now. */
export async function freeDots(s: MailService, dot?: string): Promise<string[]> {
  const taken = new Set((await s.grants.live(dot)).map(g => g.dot));
  for (const row of s.sql.exec('SELECT dot FROM connector_reservations WHERE expires>?', Date.now()).toArray()) taken.add(String(row.dot));
  return s.dots.filter(label => (dot === undefined || label === dot) && !taken.has(label) && !held(s, label));
}
const held = (service: MailService, dot: string) => labelReserved(service, dot) || Number(service.get('consent:' + dot)) > Date.now();

/** For the approval of a request without a label (connection window). The label joins what the request is bound to. */
export async function joinConsent(s: MailService, request: string, dot: string): Promise<() => void> {
  const row = s.sql.exec('SELECT * FROM connector_consents WHERE approval=? AND dot IS NULL AND expires>?', request, Date.now()).toArray()[0];
  check(row, '만료되거나 처리된 요청입니다.');
  const version = s.versions.get(dot);
  check(version && (await freeDots(s, dot)).length, 'dot_taken');
  const binding = await consentBinding(row, dot, version);
  return () => {
    const now = Date.now();
    check(s.versions.get(dot) === version && !held(s, dot), 'dot_taken');
    // Recheck and take the slot in the very transaction that records the owner's approval.
    check(s.sql.exec(`INSERT INTO connector_reservations(dot,request,binding,expires) VALUES(?,?,?,?)
      ON CONFLICT(dot) DO UPDATE SET request=excluded.request,binding=excluded.binding,expires=excluded.expires
      WHERE connector_reservations.expires<=? RETURNING dot`, dot, request, binding, Math.min(Number(row.expires), now + 120000), now)
      .toArray().length, 'dot_taken');
    check(s.sql.exec('UPDATE connector_consents SET dot=?,binding=? WHERE approval=? AND dot IS NULL AND expires>? RETURNING approval', dot, binding, request, now)
      .toArray().length, '만료되거나 처리된 요청입니다.');
    s.sql.exec('UPDATE trust_requests SET subject=? WHERE id=?', binding, request);
  };
}

/** How far a Dot that was just allowed is. */
export async function dotState(s: MailService, request: string) {
  const row = s.sql.exec('SELECT dot,binding FROM connector_reservations WHERE request=?', request).toArray()[0];
  if (!row) return null;
  const dot = String(row.dot), grant = await s.grants.joined(dot, String(row.binding));
  return { label: dot, connected: grant !== null, subscribed: grant !== null && s.sql.exec(`SELECT 1 FROM subscriptions
    WHERE args=? AND grant_id=? AND event=? AND state='active' AND expires_at>? LIMIT 1`, canonical({ to: dot }), grant, EVENT, Date.now()).toArray().length > 0 };
}

// ---------- consent page rate limits ----------

/** kind: 'view' (page loads) or 'fail' (wrong passphrase). Returns false when over limit. */
export async function authGate(s: MailService, ip: string, kind: 'view' | 'fail', record: boolean): Promise<boolean> {
  const now = Date.now();
  s.sql.exec('DELETE FROM auth_events WHERE at<?', now - DAY);
  const perIp = Number(
    s.sql.exec('SELECT COUNT(*) AS c FROM auth_events WHERE kind=? AND ip=? AND at>?', kind, ip, now - (kind === 'fail' ? 15 * 60_000 : HOUR)).toArray()[0].c,
  );
  const global = Number(s.sql.exec('SELECT COUNT(*) AS c FROM auth_events WHERE kind=? AND at>?', kind, now - DAY).toArray()[0].c);
  const ok = kind === 'fail' ? perIp < 5 && global < 50 : perIp < 30 && global < 300;
  if (record) s.sql.exec('INSERT INTO auth_events(ip,kind,at) VALUES(?,?,?)', ip, kind, now);
  if (record && kind === 'fail') s.audit(null, 'consent-fail', { ip }, 'refused');
  return ok;
}
