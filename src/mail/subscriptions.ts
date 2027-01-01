import { Principal, RpcError, Outcome, DAY, SUB_MAX, SUB_DEFAULT, SUB_MIN, VERIFY_CACHE, ROTATION, EVENT, bad, wrongDot, forbidden, iso, canonical, Row } from './core';
import type { MailService } from '../mailbox';
import { labelNames } from '../dot/labels.mts';
import { checkCallbackUrl, decodeWhsec, postSigned, safeEqual, sha256Hex, signatureHeader } from './webhook';
import { armAlarm } from '../alarm';
import { cloudRevoked } from '../dot/roles';

export function subId(s: MailService, url: string, name: string, args: string): Promise<string> {
  return sha256Hex(`cloud|${url}|${name}|${args}`).then((h) => `sub_${h.slice(0, 32)}`);
}

export function validateSubscribe(s: MailService, params: Record<string, unknown>, dot: string): { error: RpcError } | { name: string; args: string; url: string; secret: string } {
  const name = params.name;
  if (name !== EVENT) return { error: { code: -32011, message: 'unknown event', data: { kind: 'event' } } };
  const args = params.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return bad('arguments must be an object');
  const keys = Object.keys(args as object);
  if (keys.length !== 1 || keys[0] !== 'to') return bad(`arguments must be exactly {"to":"${dot}"}`);
  const to = (args as Record<string, unknown>).to;
  if (typeof to !== 'string' || !s.dots.includes(to)) return bad(`to must be one of ${labelNames(s.dots)}`);
  if (to !== dot) return wrongDot(dot);
  const delivery = (params.delivery ?? {}) as Record<string, unknown>;
  if (delivery.mode !== undefined && delivery.mode !== 'webhook') return bad('only webhook delivery is supported');
  const reason = checkCallbackUrl(delivery.url, s.env.CALLBACK_HOSTS ?? '', s.env.DEV_MODE === '1');
  if (reason) return bad(`invalid callback url: ${reason}`);
  if (!decodeWhsec(delivery.secret)) return bad('secret must be whsec_ with 24-64 base64-decoded bytes');
  return { name: EVENT, args: canonical({ to: dot }), url: String(delivery.url), secret: String(delivery.secret) };
}

export async function subscribe(s: MailService, principal: Principal, grantId: string, params: Record<string, unknown>, dot = 'dot'): Promise<Outcome<Record<string, unknown>>> {
  if (principal !== 'cloud') return forbidden('only the ChatGPT connection subscribes to events');
  if (cloudRevoked(s)) return forbidden('cloud access revoked by owner');
  const v = validateSubscribe(s, params, dot);
  if ('error' in v) return v;
  const before = s.versions.get(dot);
  const now = Date.now();
  const id = await subId(s, v.url, v.name, v.args);
  const existing = s.sql.exec('SELECT * FROM subscriptions WHERE id=?', id).toArray()[0] as Row | undefined;

  const cached = existing && existing.secret === v.secret && existing.verified_at !== null && now - Number(existing.verified_at) < VERIFY_CACHE;
  if (!cached) {
    const challenge = crypto.randomUUID() + crypto.randomUUID();
    const body = JSON.stringify({ type: 'verification', challenge });
    const msgId = `msg_verification_${crypto.randomUUID()}`;
    const ts = Math.floor(now / 1000);
    const signature = await signatureHeader([v.secret], msgId, ts, body);
    if (cloudRevoked(s) || before !== s.versions.get(dot)) return forbidden('cloud access revoked by owner');
    const res = await postSigned(
      v.url,
      {
        'webhook-id': msgId,
        'webhook-timestamp': String(ts),
        'webhook-signature': signature,
        'X-MCP-Subscription-Id': id,
      },
      body,
    );
    let reason: string | null = null;
    if (res.status === 0) reason = 'timeout';
    else if (res.status >= 300 && res.status < 400) reason = 'http_redirect';
    else if (res.status >= 400 && res.status < 500) reason = 'http_4xx';
    else if (res.status >= 500) reason = 'http_5xx';
    else {
      let echoed = '';
      try {
        echoed = String(JSON.parse(res.text).challenge ?? '');
      } catch {
        echoed = '';
      }
      if (!(await safeEqual(echoed, challenge))) reason = 'challenge_failed';
    }
    if (reason) {
      s.audit('cloud', 'subscribe', { id, host: new URL(v.url).hostname }, `verify_failed:${reason}`);
      return { error: { code: -32015, message: 'CallbackEndpointError', data: { reason } } };
    }
  }

  if (cloudRevoked(s) || before !== s.versions.get(dot)) return forbidden('cloud access revoked by owner');
  const raw = (params as { ttlMs?: unknown }).ttlMs;
  let ttl = SUB_DEFAULT;
  if (raw === null) ttl = SUB_MAX;
  else if (typeof raw === 'number' && Number.isFinite(raw)) ttl = Math.min(SUB_MAX, Math.max(SUB_MIN, Math.floor(raw)));
  const expires = now + ttl;
  const rotating = existing && existing.secret !== v.secret;
  // A Dot has one subscription: the last conversation that asked for it. ChatGPT renews a subscription by asking for the
  // same one again, also in a conversation that was replaced and never hears of it, so that must not take it back.
  const others = s.sql.exec("SELECT id,expires_at FROM subscriptions WHERE args=? AND event=? AND state='active' AND id<>?", v.args, v.name, id).toArray();
  if (existing?.state === 'replaced' && !rotating && others.some(o => Number(o.expires_at) > now))
    return forbidden('this Dot has subscribed from another conversation since, which gets its events now');
  s.ctx.storage.transactionSync(() => {
    for (const other of others) {
      s.sql.exec("UPDATE subscriptions SET state='replaced', updated_at=? WHERE id=?", now, other.id);
      // What was still on its way goes to the new one.
      s.sql.exec("UPDATE OR IGNORE deliveries SET subscription_id=?, attempt=0, next_at=? WHERE state='pending' AND subscription_id=?", id, now, other.id);
      s.sql.exec("UPDATE deliveries SET state='cancelled' WHERE state='pending' AND subscription_id=?", other.id);
    }
    s.sql.exec(
      `INSERT INTO subscriptions(id,grant_id,event,args,url,secret,old_secret,old_until,expires_at,state,verified_at,created_at,updated_at)
       VALUES(?,?,?,?,?,?,NULL,NULL,?,'active',?,?,?)
       ON CONFLICT(id) DO UPDATE SET grant_id=excluded.grant_id, secret=excluded.secret,
         old_secret=?, old_until=?, expires_at=excluded.expires_at, state='active',
         verified_at=COALESCE(?, subscriptions.verified_at), updated_at=excluded.updated_at`,
      id,
      grantId,
      v.name,
      v.args,
      v.url,
      v.secret,
      expires,
      now,
      now,
      now,
      rotating ? String(existing!.secret) : existing ? existing.old_secret : null,
      rotating ? now + ROTATION : existing ? existing.old_until : null,
      cached ? null : now,
    );
    s.audit('cloud', 'subscribe', { id, host: new URL(v.url).hostname, ttl, refresh: Boolean(existing), replaced: others.length }, 'ok');
  });
  if (others.length) await armAlarm(s);
  return { ok: { id, refreshBefore: new Date(expires).toISOString(), cursor: null, truncated: false } };
}

export async function unsubscribe(s: MailService, principal: Principal, params: Record<string, unknown>, dot = 'dot'): Promise<Outcome<Record<string, unknown>>> {
  if (principal !== 'cloud') return { ok: {} };
  const name = params.name;
  const delivery = (params.delivery ?? {}) as Record<string, unknown>;
  if (name !== EVENT || typeof delivery.url !== 'string') return { ok: {} };
  const to = (params.arguments as Record<string, unknown> | undefined)?.to;
  if (typeof to !== 'string' || !s.dots.includes(to)) return { ok: {} };
  if (to !== dot) return wrongDot(dot);
  const args = canonical(params.arguments ?? {});
  const before = s.versions.get(dot);
  const id = await subId(s, delivery.url, EVENT, args);
  if (cloudRevoked(s) || before !== s.versions.get(dot)) return forbidden('cloud access revoked by owner');
  s.ctx.storage.transactionSync(() => {
    s.sql.exec("UPDATE subscriptions SET state='stopped', updated_at=? WHERE id=?", Date.now(), id);
    s.sql.exec("UPDATE deliveries SET state='cancelled' WHERE subscription_id=? AND state='pending'", id);
    s.audit('cloud', 'unsubscribe', { id }, 'ok');
  });
  return { ok: {} };
}

export function subscriptionsAdmin(s: MailService, action:string,input:Record<string,unknown>):Outcome<Record<string,unknown>> {
  if (action === 'subscription-extend' || action === 'subscription-stop') {
    // The PC cannot subscribe for ChatGPT; it can keep one of ChatGPT's subscriptions alive or end it.
    const id = String(input.subscriptionId ?? '');
    const sub = s.sql.exec('SELECT id,state FROM subscriptions WHERE id=?', id).toArray()[0];
    if (!sub) return bad('no subscription with that subscriptionId');
    const now = Date.now();
    if (action === 'subscription-stop') {
      s.ctx.storage.transactionSync(() => {
        s.sql.exec("UPDATE subscriptions SET state='stopped', updated_at=? WHERE id=?", now, id);
        s.sql.exec("UPDATE deliveries SET state='cancelled' WHERE subscription_id=? AND state='pending'", id);
        s.audit('pc', 'subscription-stop', { id }, 'ok');
      });
      return { ok: { id, state: 'stopped' } };
    }
    // Only a subscription ChatGPT has not ended: one that merely ran out is active again afterwards.
    if (sub.state !== 'active') return bad(`subscription is ${String(sub.state)}: only ChatGPT can subscribe again`);
    const days = Math.min(SUB_MAX / DAY, Math.max(1, Math.floor(Number(input.ttlDays ?? SUB_MAX / DAY)) || SUB_MAX / DAY));
    const expires = now + days * DAY;
    s.ctx.storage.transactionSync(() => {
      s.sql.exec('UPDATE subscriptions SET expires_at=?, updated_at=? WHERE id=?', expires, now, id);
      s.audit('pc', 'subscription-extend', { id, days }, 'ok');
    });
    return { ok: { id, state: 'active', expiresAt: iso(expires) } };
  }
  return bad('unknown admin action');
}
