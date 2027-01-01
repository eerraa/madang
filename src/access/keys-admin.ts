import type {MailService} from '../mailbox';
import {LABEL,labelNames,RESERVED_LABELS} from '../dot/labels.mts';
import {labelOutside,reserveLabel,keyFrom,wakeKeys,labelReserved,reservedAgentId} from './keys';
import {isLease,tightenManual,settleManual} from './lead-leases';
import {KEY_KINDS,HOUR,KEY_ROOMS_MAX,KEY_TTL_MAX_H,conflict,forbidden,iso,validScope,KEY_TTL_DEFAULT_H,LEASE_LABEL,KeyKind,strList,covers,ALL_ROOMS,KEY_ID,AgentKey,Outcome,bad,within} from '../mail/core';

export function keysAdmin(s: MailService, action:string,input:Record<string,unknown>,lead:AgentKey|null,limit:number):Outcome<Record<string,unknown>> {
  const by = lead ? { by: lead.id } : {};
  const mine = (rooms: string[]) => !lead || rooms.every((p) => within(lead.rooms, p));
  if (action === 'key-list') {
    // A lead key sees the agent keys that lie within its rooms; the root sees every key and the label reservations.
    const now = Date.now();
    const visible = s.sql
      .exec(`SELECT id,kind,label,rooms,note,created_at,expires_at,revoked_at,last_used_at,first_use,session_hash IS NOT NULL AS bound,hash='device-only' AS device_only FROM agent_keys ORDER BY created_at DESC,id DESC`)
      .toArray()
      .filter((k) => !lead || (k.kind === 'agent' && mine(JSON.parse(String(k.rooms)) as string[])))
      .filter(k => input.label == null || k.label === input.label);
    const start = input.afterKey == null ? 0 : visible.findIndex(k => k.id === input.afterKey) + 1;
    if (input.afterKey != null && !start) return bad('key cursor no longer visible, restart key-list');
    const hasMore = visible.length > start + limit;
    const keys = visible.slice(start, start + limit)
      .map((k) => ({
        id: k.id,
        kind: k.kind,
        label: k.label,
        rooms: JSON.parse(String(k.rooms)),
        note: k.note,
        state: k.revoked_at !== null ? 'revoked' : Number(k.expires_at) <= now ? 'expired' : 'active',
        createdAt: iso(k.created_at),
        expiresAt: iso(k.expires_at),
        lastUsedAt: iso(k.last_used_at),
        ...(k.first_use ? { firstUse: true, bound: Boolean(k.bound) } : {}),
        // A Console PC profile key has no MCP bearer; the Console issues and revokes it.
        ...(k.device_only ? { managedBy: 'console' } : {}),
      }));
    const reservations = lead
      ? undefined
      : s.sql
          .exec('SELECT label,created_at,rooms FROM label_reservations ORDER BY label')
          .toArray()
          // rooms: every pattern the label has been keyed for.
          .map((r) => ({ label: r.label, since: iso(r.created_at), rooms: JSON.parse(String(r.rooms)) }));
    return { ok: { keys, hasMore, ...(hasMore ? { nextKey: keys.at(-1)?.id } : {}),
      ...(reservations ? { reservations: reservations.filter(r => input.label == null || r.label === input.label) } : {}) } };
  }
  if (action === 'key-issue' || action === 'key-issue-unused') {
    // The PC makes the token and sends only its SHA-256, so the secret is never in a tool call or result.
    const id = String(input.keyId ?? '');
    const hash = String(input.tokenHash ?? '');
    const label = String(input.label ?? '');
    const kind = String(input.kind ?? 'agent') as KeyKind;
    const rooms = strList(input.rooms);
    if (!(KEY_KINDS as readonly string[]).includes(kind)) return bad('kind must be agent or lead');
    if (kind === 'lead' && lead) return forbidden('only the root key issues lead keys');
    if (kind === 'lead' && input.firstUse) return bad('firstUse is for agent keys only');
    if (action === 'key-issue-unused' && kind !== 'agent') return bad('new agent labels only');
    if (!KEY_ID.test(id)) return bad('keyId must be 8-32 lowercase letters or digits');
    if (!/^[0-9a-f]{64}$/.test(hash)) return bad('tokenHash must be the SHA-256 of the token in hex');
    if (!LABEL.test(label) || RESERVED_LABELS.has(label) || s.dots.includes(label))
      return bad(`label must be an agent name (not pc, all, cloud, local, room or a Dot label: ${labelNames(s.dots)})`);
    if (LEASE_LABEL.test(label)) return bad('auto_ followed by 24 hex digits is the label of an automatic lead lease');
    if (rooms.length < 1 || rooms.length > KEY_ROOMS_MAX) return bad(`rooms must list 1-${KEY_ROOMS_MAX} room jobs or "project/*" prefixes`);
    for (const p of rooms) if (!validScope(p, kind)) return bad(p === ALL_ROOMS ? 'only a lead key may have the "*" scope' : `invalid room scope: ${p}`);
    if (lead) for (const p of rooms) if (!within(lead.rooms, p)) return forbidden(`room scope ${p} is outside this lead key's rooms`);
    const ttlH = Math.min(KEY_TTL_MAX_H, Math.max(1, Math.floor(Number(input.ttlHours ?? KEY_TTL_DEFAULT_H[kind])) || KEY_TTL_DEFAULT_H[kind]));
    const now = Date.now();
    // A whole-hour request can have less than an hour of delegated time left.
    const expiresAt = Math.min(now + ttlH * HOUR, lead?.expiresAt ?? Infinity);
    if (expiresAt <= now) return forbidden('lead key expired');
    let result: Outcome<Record<string, unknown>> = bad('not run');
    let replacedIds: string[] = [];
    s.ctx.storage.transactionSync(() => {
      // A key row is removed 30 days after it ended; the id of a manual lead or a lease is never issued again.
      if (reservedAgentId(label)) {
        result = conflict('agent_target_conflict');
        return;
      }
      if (s.sql.exec('SELECT 1 FROM agent_keys WHERE id=? UNION ALL SELECT 1 FROM lead_manual WHERE key_id=? UNION ALL SELECT 1 FROM lead_leases WHERE key_id=?', id, id, id).toArray()[0]) {
        result = conflict('keyId already used');
        return;
      }
      const live = s.sql
        .exec('SELECT id,kind,label,rooms,expires_at FROM agent_keys WHERE label=? AND revoked_at IS NULL AND expires_at>?', label, now)
        .toArray()
        .map((r) => keyFrom(s, r));
      const other = live.find((k) => k.kind !== kind);
      if (other) {
        result = conflict(`label ${label} has a live ${other.kind} key; revoke it first`);
        return;
      }
      if (kind === 'lead' && labelReserved(s, label)) {
        result = conflict(`label ${label} is reserved for an agent until the root releases it`);
        return;
      }
      // A lead key may key a label only if everything that label has been used for lies within its rooms.
      if (lead && labelOutside(s, label, lead.rooms)) {
        result = forbidden("that label is or may be in use, or has had a key, outside this lead key's rooms; choose another label or ask the root");
        return;
      }
      // Do this inside the issuance transaction. Two different jobs can pass
      // the same client preflight before either has made its reservation.
      if (action === 'key-issue-unused' && (labelReserved(s, label) ||
          s.sql.exec('SELECT 1 FROM agent_keys WHERE label=? LIMIT 1', label).toArray().length)) {
        result = conflict('worker label already used');
        return;
      }
      // One live key per label: issuing again replaces the earlier key. A replaced manual lead is revoked, not returned.
      settleManual(s, now);
      s.sql.exec('UPDATE agent_keys SET revoked_at=? WHERE label=? AND revoked_at IS NULL', now, label);
      settleManual(s, now);
      s.sql.exec(
        'INSERT INTO agent_keys(id,label,rooms,hash,note,created_at,expires_at,kind,first_use) VALUES(?,?,?,?,?,?,?,?,?)',
        id,
        label,
        JSON.stringify(rooms),
        hash,
        input.note == null ? null : String(input.note).slice(0, 200),
        now,
        expiresAt,
        kind,
        input.firstUse ? 1 : 0,
      );
      if (kind === 'agent') reserveLabel(s, label, rooms, now);
      else s.sql.exec("INSERT OR IGNORE INTO lead_manual(key_id,label,expires_at,state,at) VALUES(?,?,?,'live',?)", id, label, expiresAt, now);
      s.audit('pc', 'key-issue', { id, kind, label, rooms, ttlH, expiresAt, ...by }, 'ok');
      replacedIds = live.map((k) => k.id);
      result = { ok: { keyId: id, kind, label, rooms, expiresAt: iso(expiresAt), replaced: live.length } };
    });
    wakeKeys(s, replacedIds);
    return result;
  }
  if (action === 'key-revoke') {
    const id = input.keyId == null ? null : String(input.keyId);
    const label = input.label == null ? null : String(input.label);
    if (!id && !label) return bad('key-revoke needs keyId or label');
    const now = Date.now();
    const rows = s.sql
      .exec(`SELECT id,kind,label,rooms,expires_at FROM agent_keys WHERE revoked_at IS NULL AND ${id ? 'id=?' : 'label=?'}`, id ?? label)
      .toArray()
      .map((r) => keyFrom(s, r));
    if (lead && rows.some((k) => k.kind === 'lead')) return forbidden('only the root key revokes a lead key');
    if (rows.some((k) => !mine(k.rooms))) return forbidden("that key has rooms outside this lead key's rooms");
    const ids = rows.map((k) => k.id);
    const tightened: string[] = [];
    let ambiguous = 0;
    s.ctx.storage.transactionSync(() => {
      settleManual(s, now);
      for (const k of ids) s.sql.exec('UPDATE agent_keys SET revoked_at=? WHERE id=?', now, k);
      s.audit('pc', 'key-revoke', { id, label, ...by }, `revoked ${ids.length}`);
      // A manual lead key revoked by the owner is a security revocation, also when it had been returned,
      // or had expired (only the root revokes lead keys).
      if (!lead) for (const k of new Set([...ids, ...(id ? [id] : [])])) if (tightenManual(s, k, now, 'key-revoke') && !ids.includes(k)) tightened.push(k);
      // By label with no current key: the label's one manual lead record that is not revoked yet (returned,
      // or expired and cleaned) is revoked. A label that has had several such keys is skipped: which session the
      // owner means is not known, and other sessions must not lose their right to a lease by accident.
      if (!lead && !id && label && !ids.length) {
        const candidates = s.sql.exec("SELECT key_id FROM lead_manual WHERE label=? AND state<>'revoked'", label).toArray().map((r) => String(r.key_id));
        if (candidates.length === 1) {
          if (tightenManual(s, candidates[0], now, 'key-revoke-label')) tightened.push(candidates[0]);
        } else if (candidates.length > 1) {
          ambiguous = candidates.length;
          s.audit('pc', 'lead-manual', { label, candidates: candidates.length }, 'skipped:ambiguous');
        }
      }
      // Revoking an automatic lead lease is an owner decision about its session: no lease for it again.
      for (const k of ids) {
        const l = s.sql.exec('SELECT subject FROM lead_leases WHERE key_id=?', k).toArray()[0];
        if (!l) continue;
        s.sql.exec("UPDATE lead_leases SET ended_at=?, end_reason='revoked' WHERE key_id=? AND ended_at IS NULL", now, k);
        s.sql.exec("INSERT OR IGNORE INTO lead_blocks(subject,at,reason,key_id) VALUES(?,?,'key-revoke',?)", l.subject, now, k);
        s.audit('pc', 'lead-block', { id: k, reason: 'key-revoke' }, 'ok');
      }
    });
    wakeKeys(s, ids);
    // tightened: manual lead keys already ended that are now recorded as revoked; ambiguous: label records left as they were.
    return { ok: { revoked: ids, ...(tightened.length ? { tightened } : {}), ...(ambiguous ? { ambiguous } : {}) } };
  }
  if (action === 'key-rooms') {
    // Change the rooms of a live key; token and expiry stay.
    const id = input.keyId == null ? null : String(input.keyId);
    const label = input.label == null ? null : String(input.label);
    if (!id && !label) return bad('key-rooms needs keyId or label');
    const row = s.sql
      .exec(
        `SELECT id,kind,label,rooms,expires_at FROM agent_keys WHERE ${id ? 'id=?' : 'label=?'} AND revoked_at IS NULL AND expires_at>? ORDER BY created_at DESC LIMIT 1`,
        id ?? label,
        Date.now(),
      )
      .toArray()[0];
    if (!row) return bad('no live key with that keyId or label');
    const key = keyFrom(s, row);
    if (lead && key.kind === 'lead') return forbidden('only the root key changes a lead key');
    if (isLease(s, key.id)) return forbidden('an automatic lead lease keeps its one room; revoke it instead');
    if (!mine(key.rooms)) return forbidden("that key has rooms outside this lead key's rooms");
    const add = strList(input.add);
    const remove = strList(input.remove);
    if (!add.length && !remove.length) return bad('key-rooms needs add or remove');
    for (const p of add) if (!validScope(p, key.kind)) return bad(p === ALL_ROOMS ? 'only a lead key may have the "*" scope' : `invalid room scope: ${p}`);
    if (lead) for (const p of add) if (!within(lead.rooms, p)) return forbidden(`room scope ${p} is outside this lead key's rooms`);
    const rooms = key.rooms.filter((p) => !remove.includes(p));
    for (const p of add) if (!rooms.includes(p)) rooms.push(p);
    if (rooms.length < 1) return bad('a key needs at least one room; revoke it instead');
    if (rooms.length > KEY_ROOMS_MAX) return bad(`a key covers at most ${KEY_ROOMS_MAX} room patterns`);
    const added = rooms.filter((p) => !key.rooms.includes(p));
    const removed = key.rooms.filter((p) => !rooms.includes(p));
    // A removed exact room that a remaining prefix still covers stays readable and writable for the key.
    const stillCovered = removed
      .filter((p) => p !== ALL_ROOMS && !p.endsWith('/*'))
      .map((job) => ({ job, by: rooms.find((q) => covers([q], job)) }))
      .filter((c) => c.by !== undefined);
    s.ctx.storage.transactionSync(() => {
      s.sql.exec('UPDATE agent_keys SET rooms=? WHERE id=?', JSON.stringify(rooms), key.id);
      if (key.kind === 'agent' && added.length) reserveLabel(s, key.label, added, Date.now());
      s.audit('pc', 'key-rooms', { id: key.id, added, removed, ...by }, 'ok');
    });
    if (removed.length) wakeKeys(s, [key.id]);
    return { ok: { keyId: key.id, kind: key.kind, label: key.label, rooms, expiresAt: iso(key.expiresAt), added, removed, stillCovered } };
  }
  if (action === 'label-release') {
    const label = String(input.label ?? '');
    if (!LABEL.test(label)) return bad('label-release needs label');
    if(reservedAgentId(label))return conflict('agent_target_conflict');
    if (s.sql.exec("SELECT 1 FROM agent_keys WHERE label=? AND kind='agent' AND revoked_at IS NULL AND expires_at>?", label, Date.now()).toArray()[0])
      return conflict(`label ${label} has a live agent key; revoke it first`);
    const rows = s.sql.exec('DELETE FROM label_reservations WHERE label=? RETURNING label', label).toArray();
    s.audit('pc', 'label-release', { label }, rows.length ? 'released' : 'not reserved');
    return { ok: { label, released: rows.length > 0 } };
  }
  return bad('unknown admin action');
}
