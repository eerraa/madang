import { RpcError, Outcome, JOB, KEY_ID, LEASE_TTL, LEASE_KEY_ID, LEASE_SUBJECT, ManualState, LeadTransition, PRIOR_ALLOWED, LEASE_LABEL_SQL, bad, forbidden, conflict, iso, Row } from '../mail/core';
import type { MailService } from '../mailbox';
import { sha256Hex } from '../mail/webhook';
import { heartbeat } from '../console-api/state.mts';
import {labelReserved,wakeKeys} from './keys';
import {roomOf} from '../rooms/rooms';

// ---------- automatic lead leases ----------

/**
 * Bring lease records up to date with their keys; call inside a transaction. A key revoked elsewhere (room
 * deletion, a console reset) ends its lease as revoked; a lease past its expiry is recorded and audited once.
 * With a subject, only the leases of that session: every lead command asks for its lease again, and going through
 * those of all sessions each time was most of what a command read. The hourly cleanup and the listing settle the
 * rest; until then nothing takes such a lease for live, because whoever looks for one also checks its expiry.
 */
export function settleLeases(s: MailService, now: number, subject?: string): void {
  const whose = subject === undefined ? '' : 'subject=? AND ';
  const who = subject === undefined ? [] : [subject];
  s.sql.exec(
    `UPDATE lead_leases SET end_reason='revoked',
       ended_at=COALESCE((SELECT revoked_at FROM agent_keys k WHERE k.id=lead_leases.key_id), ?)
     WHERE ${whose}ended_at IS NULL AND (EXISTS(SELECT 1 FROM agent_keys k WHERE k.id=lead_leases.key_id AND k.revoked_at IS NOT NULL)
       OR (expires_at>? AND NOT EXISTS(SELECT 1 FROM agent_keys k WHERE k.id=lead_leases.key_id)))`,
    now,
    ...who,
    now,
  );
  for (const r of s.sql.exec(`UPDATE lead_leases SET ended_at=expires_at, end_reason='expired' WHERE ${whose}ended_at IS NULL AND expires_at<=? RETURNING key_id,job`, ...who, now).toArray())
    s.audit('pc', 'lead-lease', { id: r.key_id, job: r.job }, 'expired');
}
/** End the live leases matching where and revoke their keys; call inside a transaction after settleLeases. */
export function endLeases(s: MailService, where: string, args: SqlStorageValue[], reason: string, now: number): string[] {
  const ids = s.sql
    .exec(`UPDATE lead_leases SET ended_at=?, end_reason=? WHERE ended_at IS NULL AND ${where} RETURNING key_id`, now, reason, ...args)
    .toArray()
    .map((r) => String(r.key_id));
  for (const id of ids) s.sql.exec('UPDATE agent_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL', now, id);
  return ids;
}
export function isLease(s: MailService, keyId: string): boolean {
  return Boolean(s.sql.exec('SELECT 1 FROM lead_leases WHERE key_id=?', keyId).toArray()[0]);
}
/** Audits name a subject only by a short digest: the session digest itself stays with the root. */
export async function subjectRef(s: MailService, subject: string): Promise<string> {
  return (await sha256Hex('madang-lead-subject:' + subject)).slice(0, 12);
}
export function onlyArgs(s: MailService, input: Record<string, unknown>, allowed: string[]): string[] {
  return Object.keys(input).filter((k) => k !== 'action' && input[k] !== undefined && !allowed.includes(k));
}

/**
 * lead-lease: one lead key for one exact job (open or not yet registered) and one local host session, for a fixed 24 hours. The PC derives
 * keyId and token from its own secret, so a retry sends the same tuple and gets the same lease back unchanged.
 * While a lease of the session and room is live a request for another generation gets that lease; after it
 * expires a fresh keyId gets a new one. A blocked or revoked session gets none again.
 * priorKeyId (optional): the manual lead key the session was bound to. When given, the lease is issued, replayed
 * or reused only while that key is expired or returned; checked in the
 * same transaction, after the block.
 */
export async function leadLease(s: MailService, input: Record<string, unknown>): Promise<Outcome<Record<string, unknown>>> {
  const extra = onlyArgs(s, input, ['job', 'subject', 'keyId', 'tokenHash', 'priorKeyId']);
  if (extra.length) return bad(`lead-lease takes only job, subject, keyId, tokenHash and priorKeyId (not ${extra.join(', ')})`);
  const { job, subject, keyId: id, tokenHash: hash, priorKeyId: prior } = input;
  if (typeof job !== 'string' || !JOB.test(job)) return bad('job must be one exact room job');
  if (typeof subject !== 'string' || !LEASE_SUBJECT.test(subject)) return bad('subject must be 64 lowercase hex digits');
  if (typeof id !== 'string' || !LEASE_KEY_ID.test(id)) return bad('keyId must be 24 lowercase hex digits');
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return bad('tokenHash must be the SHA-256 of the token in hex');
  if (prior !== undefined && (typeof prior !== 'string' || !KEY_ID.test(prior))) return bad('priorKeyId must be 8-32 lowercase letters or digits');
  const ref = await subjectRef(s, subject);
  const label = 'auto_' + id;
  const lease = (r: Row, extra: Record<string, unknown> = {}) => ({
    ok: { keyId: String(r.key_id), label: 'auto_' + String(r.key_id), rooms: [String(r.job)], expiresAt: iso(r.expires_at), kind: 'lead', ...extra },
  });
  let result: Outcome<Record<string, unknown>> = bad('not run');
  s.ctx.storage.transactionSync(() => {
    const now = Date.now();
    settleLeases(s, now, subject);
    const refuse = (o: { error: RpcError }, why: string) => {
      s.audit('pc', 'lead-lease', { id, job, subject: ref }, 'refused:' + why);
      result = o;
    };
    const one = (q: string, ...a: SqlStorageValue[]) => s.sql.exec(q, ...a).toArray()[0];
    if (one('SELECT 1 FROM lead_blocks WHERE subject=?', subject)) return refuse(forbidden('this session may not hold automatic lead leases'), 'blocked');
    if (typeof prior === 'string') {
      settleManual(s, now);
      const t = leaseTransition(s, prior, subject, now);
      if (!PRIOR_ALLOWED.includes(t.state)) {
        s.audit('pc', 'lead-lease', { id, job, subject: ref, prior }, 'refused:prior-' + t.state);
        // Fixed wording: the last word is the lead-transition state of priorKeyId.
        result = forbidden(`the previous lead key of this session is ${t.state}`);
        return;
      }
    }
    // An unregistered job is allowed and stays unregistered: the new lead may check it and register the room
    // itself. A deleted, closed or archived room is not, and the Host tells its lead so by this code.
    const room = roomOf(s, job);
    if (room ? room.state !== 'open' : one('SELECT 1 FROM deleted_jobs WHERE job=?', job)) return refuse(conflict('room_closed'), 'room');
    const same = one('SELECT * FROM lead_leases WHERE key_id=?', id);
    if (same) {
      if (same.subject !== subject || same.job !== job || same.hash !== hash) return refuse(conflict('keyId already used'), 'collision');
      if (same.ended_at !== null) return refuse(conflict(`lease ended (${String(same.end_reason)}); request the next generation`), 'ended');
      s.audit('pc', 'lead-lease', { id, job, subject: ref }, 'replayed');
      result = lease(same, { replayed: true });
      return;
    }
    if (one('SELECT 1 FROM agent_keys WHERE id=? OR label=? UNION ALL SELECT 1 FROM lead_manual WHERE key_id=?', id, label, id) ||
        labelReserved(s, label) || s.dots.includes(label))
      return refuse(conflict('keyId already used'), 'collision');
    if (one('SELECT 1 FROM agent_keys WHERE hash=? UNION ALL SELECT 1 FROM lead_leases WHERE hash=?', hash, hash))
      return refuse(conflict('tokenHash already used'), 'collision');
    const live = one('SELECT * FROM lead_leases WHERE subject=? AND job=? AND ended_at IS NULL', subject, job);
    if (live) {
      s.audit('pc', 'lead-lease', { id: live.key_id, requested: id, job, subject: ref }, 'reused');
      result = lease(live, { existing: true });
      return;
    }
    const expiresAt = now + LEASE_TTL;
    heartbeat(s.sql, () => {
      s.sql.exec(
        `INSERT INTO agent_keys(id,label,rooms,hash,note,created_at,expires_at,kind,first_use,session_hash)
         VALUES(?,?,?,?,'Automatic lead lease',?,?,'lead',1,?)`,
        id, label, JSON.stringify([job]), hash, now, expiresAt, subject,
      );
      s.sql.exec('INSERT INTO lead_leases(key_id,subject,job,hash,created_at,expires_at) VALUES(?,?,?,?,?,?)', id, subject, job, hash, now, expiresAt);
    });
    s.audit('pc', 'lead-lease', { id, job, subject: ref, expiresAt }, 'issued');
    result = lease({ key_id: id, job, expires_at: expiresAt });
  });
  return result;
}

/** lead-block: the session never gets another lease; every live lease of it ends now. */
export async function leadBlock(s: MailService, input: Record<string, unknown>): Promise<Outcome<Record<string, unknown>>> {
  const extra = onlyArgs(s, input, ['subject']);
  if (extra.length) return bad(`lead-block takes only subject (not ${extra.join(', ')})`);
  const subject = input.subject;
  if (typeof subject !== 'string' || !LEASE_SUBJECT.test(subject)) return bad('subject must be 64 lowercase hex digits');
  const ref = await subjectRef(s, subject);
  let revoked: string[] = [];
  s.ctx.storage.transactionSync(() => {
    const now = Date.now();
    settleLeases(s, now);
    s.sql.exec("INSERT OR IGNORE INTO lead_blocks(subject,at,reason) VALUES(?,?,'lead-block')", subject, now);
    revoked = endLeases(s, 'subject=?', [subject], 'blocked', now);
    s.audit('pc', 'lead-block', { subject: ref, revoked }, 'ok');
  });
  wakeKeys(s, revoked);
  return { ok: { blocked: true, revoked } };
}

/** lead-leases: lease records, newest first, and every blocked session. Root only. */
export function leadLeases(s: MailService, input: Record<string, unknown>): Outcome<Record<string, unknown>> {
  const extra = onlyArgs(s, input, []);
  if (extra.length) return bad(`lead-leases takes no arguments (not ${extra.join(', ')})`);
  const now = Date.now();
  s.ctx.storage.transactionSync(() => settleLeases(s, now));
  const LIST_MAX = 500;
  const rows = s.sql.exec('SELECT * FROM lead_leases ORDER BY created_at DESC, key_id LIMIT ?', LIST_MAX + 1).toArray();
  const state = (r: Row) => (r.ended_at === null ? 'active' : r.end_reason === 'expired' ? 'expired' : r.end_reason === 'blocked' ? 'blocked' : 'revoked');
  const leases: Record<string, unknown>[] = rows.slice(0, LIST_MAX).map((r) => ({
    subject: r.subject,
    keyId: r.key_id,
    label: 'auto_' + String(r.key_id),
    job: r.job,
    expiresAt: iso(r.expires_at),
    state: state(r),
    createdAt: iso(r.created_at),
    ...(r.ended_at !== null ? { endedAt: iso(r.ended_at), reason: r.end_reason } : {}),
  }));
  for (const b of s.sql.exec('SELECT subject,at,reason,key_id FROM lead_blocks ORDER BY at DESC').toArray())
    leases.push({ subject: b.subject, keyId: null, label: null, job: null, expiresAt: null, state: 'blocked', blockedAt: iso(b.at), reason: b.reason,
      ...(b.key_id !== null ? { revokedKeyId: b.key_id } : {}) });
  return { ok: { leases, hasMore: rows.length > LIST_MAX } };
}

// ---------- manual lead keys: return, transition ----------

/**
 * Bring lead_manual up to date with the key rows; call inside a transaction, and always before key rows are
 * deleted. A manual lead key not yet classified is recorded. A live one whose
 * key row was revoked by any path other than lead-return becomes revoked, once, with an audit line.
 */
export function settleManual(s: MailService, now: number): void {
  s.sql.exec(
    `INSERT OR IGNORE INTO lead_manual(key_id,label,expires_at,state,at)
     SELECT id,label,expires_at,CASE WHEN revoked_at IS NULL THEN 'live' ELSE 'revoked' END,? FROM agent_keys k
     WHERE kind='lead' AND NOT ${LEASE_LABEL_SQL} AND NOT EXISTS(SELECT 1 FROM lead_leases l WHERE l.key_id=k.id)`,
    now,
  );
  for (const r of s.sql
    .exec(
      `UPDATE lead_manual SET state='revoked', at=? WHERE state='live'
         AND EXISTS(SELECT 1 FROM agent_keys k WHERE k.id=lead_manual.key_id AND k.revoked_at IS NOT NULL) RETURNING key_id`,
      now,
    )
    .toArray())
    s.audit('pc', 'lead-manual', { id: r.key_id }, 'revoked');
  // A live key's expiry can still change (console team limits); a dead key's record keeps what it had.
  s.sql.exec(
    `UPDATE lead_manual SET expires_at=(SELECT expires_at FROM agent_keys k WHERE k.id=lead_manual.key_id)
     WHERE state='live' AND EXISTS(SELECT 1 FROM agent_keys k WHERE k.id=lead_manual.key_id AND k.expires_at<>lead_manual.expires_at)`,
  );
}
/** An explicit owner revocation of a manual lead key: whatever it was, it is revoked from now on. */
export function tightenManual(s: MailService, keyId: string, now: number, why: string): boolean {
  const r = s.sql.exec("UPDATE lead_manual SET state='revoked', at=? WHERE key_id=? AND state<>'revoked' RETURNING key_id", now, keyId).toArray();
  if (r.length) s.audit('pc', 'lead-manual', { id: keyId, by: why }, 'revoked');
  return r.length > 0;
}
/**
 * What a session (subject) may do after the key keyId it was bound to; call inside a transaction after
 * settleManual. Block wins over everything. Lease keys are not manual leads and report unknown.
 */
export function leaseTransition(s: MailService, keyId: string, subject: string, now: number): { state: LeadTransition; label?: string } {
  const one = (q: string, ...a: SqlStorageValue[]) => s.sql.exec(q, ...a).toArray()[0];
  const m = one('SELECT label,expires_at,state FROM lead_manual WHERE key_id=?', keyId);
  const label = m ? { label: String(m.label) } : {};
  if (one('SELECT 1 FROM lead_blocks WHERE subject=?', subject)) return { state: 'blocked', ...label };
  if (!m) {
    if (one('SELECT 1 FROM lead_leases WHERE key_id=?', keyId)) return { state: 'unknown' };
    const k = one("SELECT label FROM agent_keys WHERE id=? AND kind='agent'", keyId);
    return k ? { state: 'worker', label: String(k.label) } : { state: 'unknown' };
  }
  const state = String(m.state) as ManualState;
  if (state !== 'live') return { state: state === 'returned' ? 'returned' : 'revoked', ...label };
  return { state: Number(m.expires_at) <= now ? 'expired' : 'active', ...label };
}
export function manualArgs(s: MailService, input: Record<string, unknown>, action: string, withSubject: boolean): Outcome<{ keyId: string; subject: string }> {
  const allowed = withSubject ? ['keyId', 'subject'] : ['keyId'];
  const extra = onlyArgs(s, input, allowed);
  if (extra.length) return bad(`${action} takes only ${allowed.join(' and ')} (not ${extra.join(', ')})`);
  const { keyId, subject } = input;
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) return bad('keyId must be 8-32 lowercase letters or digits');
  if (withSubject && (typeof subject !== 'string' || !LEASE_SUBJECT.test(subject))) return bad('subject must be 64 lowercase hex digits');
  return { ok: { keyId, subject: withSubject ? String(subject) : '' } };
}

/**
 * lead-return: the normal end of a manual lead key's work. The key is revoked like key-revoke, but recorded as
 * returned, so a session bound to it may get an automatic lease next. Idempotent; a key that was revoked any
 * other way is never turned into a return. Lease and agent keys are refused.
 */
export function leadReturn(s: MailService, input: Record<string, unknown>): Outcome<Record<string, unknown>> {
  const args = manualArgs(s, input, 'lead-return', false);
  if ('error' in args) return args;
  const { keyId } = args.ok;
  let result: Outcome<Record<string, unknown>> = bad('not run');
  let woken: string[] = [];
  s.ctx.storage.transactionSync(() => {
    const now = Date.now();
    settleLeases(s, now);
    settleManual(s, now);
    const m = s.sql.exec('SELECT state FROM lead_manual WHERE key_id=?', keyId).toArray()[0];
    const refuse = (o: { error: RpcError }, why: string) => {
      s.audit('pc', 'lead-return', { id: keyId }, 'refused:' + why);
      result = o;
    };
    if (!m) return refuse(bad('keyId is not a manual lead key'), 'not-manual');
    const state = String(m.state) as ManualState;
    if (state === 'returned') {
      s.audit('pc', 'lead-return', { id: keyId }, 'replayed');
      result = { ok: { keyId, returned: true } };
      return;
    }
    if (state !== 'live') return refuse(conflict('this lead key was revoked; a revocation is never turned into a return'), state);
    s.sql.exec('UPDATE agent_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL', now, keyId);
    s.sql.exec("UPDATE lead_manual SET state='returned', at=? WHERE key_id=?", now, keyId);
    s.audit('pc', 'lead-return', { id: keyId }, 'returned');
    woken = [keyId];
    result = { ok: { keyId, returned: true } };
  });
  wakeKeys(s, woken);
  return result;
}

/** lead-transition: what the session subject may do after the key it was bound to. Read only. */
export function leadTransition(s: MailService, input: Record<string, unknown>): Outcome<Record<string, unknown>> {
  const args = manualArgs(s, input, 'lead-transition', true);
  if ('error' in args) return args;
  let result: Outcome<Record<string, unknown>> = bad('not run');
  s.ctx.storage.transactionSync(() => {
    const now = Date.now();
    settleLeases(s, now);
    settleManual(s, now);
    result = { ok: leaseTransition(s, args.ok.keyId, args.ok.subject, now) };
  });
  return result;
}
