import { RETRY_S, Row } from './core';
import { controlOf,deliverable } from './policy';
import type { MailService } from '../mailbox';
import { readOnce } from '../dot/silent';
import { postSigned, signatureHeader } from './webhook';
import { armAlarm, lookLater } from '../alarm';
import { maybeCleanup } from '../cleanup';
import { expireControls, retrySeats } from '../dot/expire';
import { askQuiet } from '../dot/quiet-ask';
import { cloudRevoked } from '../dot/roles';
import { advanceTeams } from '../dot/team-advance';

// Cloudflare runs a failed alarm again within seconds, six times in all, and then never more. So a passing fault is left to it,
// and what still fails after QUICK such runs is looked at again minutes later.
const QUICK = 2;

export async function runAlarm(s: MailService, run?: AlarmInvocationInfo): Promise<void> {
  readOnce(s,true);
  try{await step(s);}
  catch(error){
    s.armed=false;
    if((run?.retryCount??0)<QUICK)throw error;
    await lookLater(s);
  }finally{readOnce(s,false);}
}
async function step(s: MailService): Promise<void> {
  const now = Date.now();
  expireControls(s,now);
  retrySeats(s,now);
  await advanceTeams(s);
  await askQuiet(s);
  const due = s.sql
    .exec("SELECT * FROM deliveries WHERE state='pending' AND next_at<=? ORDER BY next_at LIMIT 10", now)
    .toArray() as Row[];
  for (const d of due) await deliverEvent(s, d);
  maybeCleanup(s, now);
  await armAlarm(s);
}

export function endDelivery(s: MailService, d: Row, state: string, status: number | null): void {
  s.sql.exec(
    "UPDATE deliveries SET state=?, last_status=?, last_at=? WHERE subscription_id=? AND event_id=? AND state='pending'",
    state,
    status,
    Date.now(),
    d.subscription_id,
    d.event_id,
  );
}

/** A delivery row read earlier may have been cancelled since (stop, unsubscribe, revoke-cloud). */
export function takeDelivery(s: MailService, d: Row): boolean {
  // Rechecked after asynchronous grant lookup and signing, just before posting.
  if (s.sql.exec('SELECT 1 FROM delivery_deadlines WHERE event_id=? AND expires<=?','evt_'+controlOf(String(d.event_id)),Date.now()).toArray().length) {
    endDelivery(s, d,'cancelled',null);
    return false;
  }
  return s.sql.exec("SELECT 1 FROM deliveries WHERE subscription_id=? AND event_id=? AND state='pending'", d.subscription_id, d.event_id).toArray().length > 0;
}

export async function deliverEvent(s: MailService, d: Row): Promise<void> {
  if (!takeDelivery(s, d)) return;
  const now = Date.now();
  const sub = s.sql.exec('SELECT * FROM subscriptions WHERE id=?', d.subscription_id).toArray()[0] as Row | undefined;
  if (cloudRevoked(s)) return endDelivery(s, d, 'cancelled', null);
  if (!sub || sub.state !== 'active' || Number(sub.expires_at) <= now) return endDelivery(s, d, 'dropped', null);
  // A grant left in KV during cleanup must still match this subscription,
  // label, approval and generation before any delivery.
  const dot = JSON.parse(String(sub.args)).to;
  const grant = sub.grant_id ? await s.grants.connected(String(sub.grant_id), dot) : null;
  if (!grant) {
    // The lookup awaited. Its answer is about the grant read above, so it may only end the subscription
    // that still has that grant: a stop followed by a new subscribe under another grant keeps its row.
    if (!takeDelivery(s, d)) return;
    const cur = s.sql.exec('SELECT grant_id,state FROM subscriptions WHERE id=?', sub.id).toArray()[0] as Row | undefined;
    if (!cur || cur.state !== 'active') return endDelivery(s, d, 'dropped', null);
    if (String(cur.grant_id ?? '') !== String(sub.grant_id ?? '')) return; // renewed under another grant: the next alarm checks that one
    s.sql.exec("UPDATE subscriptions SET state='revoked', updated_at=? WHERE id=? AND state='active'", Date.now(), sub.id);
    s.audit(null, 'deliver', { event: d.event_id }, 'grant_revoked');
    return endDelivery(s, d, 'cancelled', null);
  }
  const secrets = [String(sub.secret)];
  if (sub.old_secret && Number(sub.old_until ?? 0) > now) secrets.push(String(sub.old_secret));
  const ts = Math.floor(now / 1000);
  const body = String(d.body);
  const signature = await signatureHeader(secrets, String(d.event_id), ts, body);
  // The awaits above let other requests run. A stop, an unsubscribe or a revoke that came in meanwhile wins:
  // nothing is sent for a delivery that is no longer pending or a subscription that is no longer live.
  if (!takeDelivery(s, d)) return;
  if (cloudRevoked(s) || !s.grants.matches(grant)) return endDelivery(s, d, 'cancelled', null);
  if (s.sql.exec("SELECT 1 FROM subscriptions WHERE id=? AND grant_id=? AND state='active' AND expires_at>?",
    sub.id, grant.id, Date.now()).toArray().length === 0)
    return endDelivery(s, d, 'dropped', null);
  if (!deliverable(s, String(d.event_id),dot))
    return endDelivery(s, d,'cancelled',null);
  const res = await postSigned(
    String(sub.url),
    {
      'webhook-id': String(d.event_id),
      'webhook-timestamp': String(ts),
      'webhook-signature': signature,
      'X-MCP-Subscription-Id': String(sub.id),
    },
    body,
  );
  if (res.status >= 200 && res.status < 300) {
    endDelivery(s, d, 'delivered', res.status);
    s.audit(null, 'deliver', { event: d.event_id }, `ok:${res.status}`);
    return;
  }
  if (res.status === 410 || res.status === 413) {
    endDelivery(s, d, 'rejected', res.status); // subscription stays active
    s.audit(null, 'deliver', { event: d.event_id }, `rejected:${res.status}`);
    return;
  }
  const attempt = Number(d.attempt) + 1;
  if (attempt > RETRY_S.length) {
    endDelivery(s, d, 'failed', res.status);
    s.audit(null, 'deliver', { event: d.event_id }, `failed:${res.status}`);
    return;
  }
  s.sql.exec(
    "UPDATE deliveries SET attempt=?, next_at=?, last_status=?, last_at=? WHERE subscription_id=? AND event_id=? AND state='pending'",
    attempt,
    now + RETRY_S[attempt - 1] * 1000,
    res.status,
    now,
    d.subscription_id,
    d.event_id,
  );
}
