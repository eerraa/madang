import type {MailService} from './mailbox';
import {tidyWorkers} from './dot/end';
import {forgetSilence} from './dot/silent';
import {settleLeases,settleManual} from './access/lead-leases';
import {HOUR,KEEP_LEASES,KEEP_AUDIT,KEEP_DEAD_KEYS,KEEP_WAIT_COUNTERS,KEEP_DELIVERIES,DAY} from './mail/core';

/** Hourly housekeeping; returns what it removed, or null when it did not run. */
export function maybeCleanup(s: MailService, now: number): { keys: number; waitCounters: number } | null {
  const last = Number(s.get('last_cleanup') ?? '0');
  if (now - last < HOUR) return null;
  let keys = 0;
  let waitCounters = 0;
  s.ctx.storage.transactionSync(() => {
    // Up to the first record that is still kept, or all of them when there is none.
    s.sql.exec('DELETE FROM audit WHERE rowid<COALESCE((SELECT rowid FROM audit WHERE at>=? ORDER BY rowid LIMIT 1),9223372036854775807)', now - KEEP_AUDIT);
    // Seek by last_at, including deliveries cancelled before their first attempt.
    s.sql.exec("DELETE FROM deliveries WHERE state<>'pending' AND last_at<?", now - KEEP_DELIVERIES);
    s.sql.exec("DELETE FROM deliveries WHERE state<>'pending' AND last_at IS NULL AND next_at<?", now - KEEP_DELIVERIES);
    s.sql.exec(`DELETE FROM delivery_deadlines WHERE expires<=? AND NOT EXISTS
      (SELECT 1 FROM dot_operations o WHERE o.outcome='queued' AND 'evt_'||o.control_id=delivery_deadlines.event_id)
      AND NOT EXISTS
      (SELECT 1 FROM deliveries d WHERE d.event_id=delivery_deadlines.event_id AND d.state IN ('pending','pc_wait'))`, now);
    s.sql.exec("DELETE FROM subscriptions WHERE state<>'active' AND updated_at<?", now - KEEP_DELIVERIES);
    const cutoff = new Date(now - 7 * DAY).toISOString().slice(0, 13);
    s.sql.exec("DELETE FROM state WHERE k GLOB 'empty_reads:*' AND k<?", `empty_reads:${cutoff}`);
    // Lease records outlive their key rows; blocked sessions are never cleared.
    settleLeases(s, now);
    s.sql.exec('DELETE FROM lead_leases WHERE ended_at IS NOT NULL AND ended_at<?', now - KEEP_LEASES);
    // Manual lead classifications (lead_manual) are kept for good: classify before key rows go.
    settleManual(s, now);
    // Key rows dead (revoked or expired) for KEEP_DEAD_KEYS go; label_reservations keeps their labels reserved.
    keys = s.sql
      .exec('DELETE FROM agent_keys WHERE MIN(expires_at, COALESCE(revoked_at, expires_at))<? RETURNING id', now - KEEP_DEAD_KEYS)
      .toArray().length;
    // Wait counters (count|first|last) of labels that have not waited for KEEP_WAIT_COUNTERS.
    for (const r of s.sql.exec("SELECT k,v FROM state WHERE k GLOB 'wait:*'").toArray())
      if (Number(String(r.v).split('|')[2] ?? 0) < now - KEEP_WAIT_COUNTERS) {
        s.sql.exec('DELETE FROM state WHERE k=?', r.k);
        waitCounters++;
      }
    tidyWorkers(s, now);
    forgetSilence(s, now);
    s.set('last_cleanup', now);
  });
  return { keys, waitCounters };
}
