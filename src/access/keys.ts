import { DOT_AGENT_ID } from '../dot/workers.mts';
import { KeyKind, KeyCheck, ALL_ROOMS, AgentKey, covers, inScope, within, HOUR, Row } from '../mail/core';
import type { MailService } from '../mailbox';
import { labelNames } from '../dot/labels.mts';
import { safeEqual, sha256Hex } from '../mail/webhook';
import { heartbeat } from '../console-api/state.mts';

export const reservedAgentId=(label:string)=>DOT_AGENT_ID.test(label)||/^ts[0-9a-f]{24}$/.test(label);

export function keyFrom(s: MailService, r: Row): AgentKey {
  return { firstUse:!!r.first_use, id: String(r.id), kind: String(r.kind) as KeyKind, label: String(r.label), rooms: JSON.parse(String(r.rooms)) as string[], expiresAt: Number(r.expires_at) };
}
/** The live key behind a caller, read again on every call so revocation and expiry apply at once. */
export function keyOf(s: MailService, keyId: string | undefined, kind: KeyKind): AgentKey | null {
  if (!keyId) return null;
  const r = s.sql
    .exec('SELECT id,kind,label,rooms,expires_at,first_use FROM agent_keys WHERE id=? AND kind=? AND revoked_at IS NULL AND expires_at>?', keyId, kind, Date.now())
    .toArray()[0];
  return r && !s.dots.includes(String(r.label)) ? keyFrom(s, r) : null;
}
/**
 * Once a label has had an agent key, only local callers may write as it (and cloud callers may not read
 * its inbox) until the root releases it. Expiry, revocation or cleanup of the key does not free it.
 */
export function labelReserved(s: MailService, label: string): boolean {
  return Boolean(reservedAgentId(label) || s.sql.exec('SELECT 1 FROM label_reservations WHERE label=?', label).toArray()[0]);
}
/** Reserve a label for local callers and remember every room pattern it has been keyed for (kept after key cleanup). */
export function reserveLabel(s: MailService, label: string, rooms: string[], now: number): void {
  const r = s.sql.exec('SELECT rooms FROM label_reservations WHERE label=?', label).toArray()[0];
  if (!r) {
    s.sql.exec('INSERT INTO label_reservations(label,created_at,rooms) VALUES(?,?,?)', label, now, JSON.stringify(rooms));
    return;
  }
  const all = new Set<string>([...(JSON.parse(String(r.rooms)) as string[]), ...rooms]);
  s.sql.exec('UPDATE label_reservations SET rooms=? WHERE label=?', JSON.stringify([...all]), label);
}
/**
 * True when a lead key must not key this label. A reservation is server-wide, so a scoped lead may only
 * take labels that are its own: not keyed for rooms outside its scope, and not used by cloud callers
 * (mail still stored, a wait parked now) in a job outside it. Cloud labels are routing names with no
 * registration: one that only reads outside the scope and has no stored mail is not seen here, so leads
 * are to key only labels set aside for local agents (an operating rule, see the README).
 */
export function labelOutside(s: MailService, label: string, scope: string[]): boolean {
  if (scope.includes(ALL_ROOMS)) return false;
  const r = s.sql.exec('SELECT rooms FROM label_reservations WHERE label=?', label).toArray()[0];
  if (r && (JSON.parse(String(r.rooms)) as string[]).some((p) => !within(scope, p))) return true;
  // A reservation inside the scope does not end the check: mail the label still has outside it counts too.
  const outside = (job: string | null): boolean => job === null || job === '' || !covers(scope, job);
  for (const m of s.sql.exec("SELECT DISTINCT job FROM messages WHERE principal='cloud' AND from_label=? UNION SELECT DISTINCT job FROM messages WHERE to_=?", label, label))
    if (outside(String(m.job))) return true;
  // Only a cloud caller's wait is cloud use: the root may wait under any label without holding it.
  for (const w of s.waiters) if (w.principal === 'cloud' && w.targets[0] === label && outside(w.job)) return true;
  return false;
}
/** A bad bearer gets no information about the session the key belongs to. */
export async function verifyKey(s: MailService, token: string, session: string | null): Promise<KeyCheck> {
  const m = /^mdg_([a-z0-9]{8,32})_[A-Za-z0-9_-]{32,128}$/.exec(token);
  if (!m) return null;
  const now = Date.now();
  const r = s.sql.exec('SELECT hash,kind,label,last_used_at,first_use FROM agent_keys WHERE id=? AND revoked_at IS NULL AND expires_at>?', m[1], now).toArray()[0];
  if (!r || !(await safeEqual(await sha256Hex(token), String(r.hash)))) return null;
  if (s.dots.includes(String(r.label))) return { error: `key label reserved for a Dot: ${labelNames(s.dots)}` };
  if (r.first_use) {
    if (!session || !/^[0-9a-f]{64}$/.test(session)) return { error: 'this key needs a session id' };
    // Read and bind after the last await so two first requests cannot both claim the key.
    const bound = s.sql.exec('SELECT session_hash FROM agent_keys WHERE id=?', m[1]).toArray()[0];
    if (!bound) return null;
    if (bound.session_hash === null) s.sql.exec('UPDATE agent_keys SET session_hash=? WHERE id=?', session, m[1]);
    else if (bound.session_hash !== session) return { error: 'this key is bound to another session' };
  }
  if (now - Number(r.last_used_at ?? 0) > HOUR) heartbeat(s.sql, () => s.sql.exec('UPDATE agent_keys SET last_used_at=? WHERE id=?', now, m[1]));
  return { keyId: m[1], kind: String(r.kind) as KeyKind };
}
/** Wake parked mail_wait calls of these keys; each re-checks its key and returns release=true if it lost access. */
export function wakeKeys(s: MailService, ids: string[]): void {
  if (!ids.length) return;
  for (const w of s.waiters) if (w.keyId !== null && ids.includes(w.keyId)) w.wake();
}

/** Why a parked wait must end after a key change, or null when its key still covers what it waits on. */
export function keyLoss(s: MailService, keyId: string | undefined, kind: KeyKind, job: string | null): string | null {
  if (!keyId) return null;
  const r = s.sql.exec('SELECT id,kind,label,rooms,expires_at,revoked_at FROM agent_keys WHERE id=? AND kind=?', keyId, kind).toArray()[0];
  if (!r || r.revoked_at !== null) return 'key_revoked';
  if (Number(r.expires_at) <= Date.now()) return 'key_expired';
  const key = keyFrom(s, r);
  if (job === null ? !key.rooms.includes(ALL_ROOMS) : !inScope(key, job)) return 'removed_from_room';
  return null;
}

