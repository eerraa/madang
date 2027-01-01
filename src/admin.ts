import type { AdminAction } from './mcp/contracts';
import { controlMaintenance } from './work/maintenance';
import { readWork } from './work/read';
import { writeWork } from './work/actions';
import { Outcome, ALL_ROOMS, ROOT_ONLY, ALL_JOBS, HOUR, DAY, BYTES_PER_DAY, bad, forbidden } from './mail/core';
import { publicJob,callerKey } from './mail/policy';
import { noteEarlier } from './mail/usage';
import type { MailService } from './mailbox';
import { LABEL } from './dot/labels.mts';
import { lookAdmin } from './dot/look';
import { teamsGoOn } from './dot/team';
import {archiveAdmin} from './rooms/archive';
import {dotWorkerAdmin} from './dot/service';
import {leadBlock,leadLease,leadLeases,leadReturn,leadTransition} from './access/lead-leases';
import {manageDot} from './dot/connections';
import {subscriptionsAdmin} from './mail/subscriptions';
import { armAlarm } from './alarm';
import { maybeCleanup } from './cleanup';
import { keysAdmin } from './access/keys-admin';
import { roomsAdmin } from './rooms/admin';

export async function mailAdmin(s: MailService, action: AdminAction, input: Record<string, unknown>, keyId?: string): Promise<Outcome<Record<string, unknown>>> {
  const ck = callerKey(s, 'pc', keyId);
  if ('error' in ck) return ck;
  const lead = ck.key;
  if (lead && ROOT_ONLY.has(action)) return forbidden(`${action} needs the root key`);
  if ((input.job!=null && !publicJob(String(input.job))) || (input.continues!=null && !publicJob(String(input.continues))))
    return bad('invalid job');
  if (action==='dot-worker-maintenance') {
    if(keyId)return forbidden('root key required');
    if(input.paused!==undefined && typeof input.paused!=='boolean')return bad('invalid paused');
    const result=controlMaintenance(s,input.paused,input.attemptId,input.effectReview);
    if(input.paused===false && 'ok' in result){
      s.sql.exec('UPDATE dot_pending_looks SET again=0 WHERE again IS NOT NULL');
      teamsGoOn(s);
      await armAlarm(s);
    }
    return result;
  }
  if (action==='dot-look') return lookAdmin(s, input);
  if (action.startsWith('dot-worker-')) return dotWorkerAdmin(s, action,input,keyId);
  if (action==='work-summary' || action==='work-read' || action==='work-request')
    return readWork(s,action,input,keyId);
  if (action.startsWith('work-'))return writeWork(s,{...input,action},keyId);
  if (action === 'dot-role' || action === 'dot-disconnect') return manageDot(s, action, input);
  if (lead && ALL_JOBS.has(action) && !lead.rooms.includes(ALL_ROOMS)) return forbidden(`${action} reads across the whole server: it needs the root key or a lead key with the "*" scope`);
  const limit = Math.min(200, Math.max(1, Number(input.limit ?? 50) || 50));
  maybeCleanup(s, Date.now());
  if (action.startsWith('lead-')) {
    if (lead) return forbidden(`${action} needs the root key`);
    if (action === 'lead-lease') return leadLease(s, input);
    if (action === 'lead-block') return leadBlock(s, input);
    if (action === 'lead-leases') return leadLeases(s, input);
    if (action === 'lead-return') return leadReturn(s, input);
    if (action === 'lead-transition') return leadTransition(s, input);
  }
  if (action === 'audit')
    return { ok: { audit: s.sql.exec('SELECT * FROM audit ORDER BY rowid DESC LIMIT ?', limit).toArray() } };
  if (action === 'deliveries')
    return {
      ok: {
        deliveries: s.sql
          .exec('SELECT subscription_id,event_id,attempt,next_at,state,last_status,last_at FROM deliveries ORDER BY rowid DESC LIMIT ?', limit)
          .toArray(),
      },
    };
  if (action === 'subscriptions')
    return {
      ok: {
        subscriptions: s.sql
          .exec('SELECT id,grant_id,event,args,url,expires_at,state,verified_at,created_at,updated_at FROM subscriptions')
          .toArray(),
      },
    };
  if (action.startsWith('subscription-')) return subscriptionsAdmin(s, action,input);
  if (action === 'counters')
    return {
      ok: {
        state: s.sql.exec("SELECT k,v FROM state WHERE k LIKE 'empty_reads:%' OR k LIKE 'wait:%' OR k IN ('total_bytes','min_seq_kept','cloud_revoked','archived_upto','pruned_upto','last_cleanup')").toArray(),
      },
    };
  if (action.startsWith('key-') || action==='label-release') return keysAdmin(s, action,input,lead,limit);
  if (action.startsWith('room-')) {
    const result = roomsAdmin(s, action,input,lead,limit);
    // A worker of another room may wait for the place of one that ended here.
    if (action === 'room-close' && 'ok' in result) await armAlarm(s);
    return result;
  }
  if (action.startsWith('archive-')) return archiveAdmin(s, action,input);
  if (action === 'dev-age' && s.env.DEV_MODE === '1' && !lead) {
    // Test only (DEV_MODE=1): move a label's key rows and wait counter back in time and make the hourly cleanup
    // due. The cleanup itself is not run here: the next send, wait, admin call or delivery alarm runs it.
    const label = String(input.label ?? '');
    const shift = Math.floor(Number(input.days ?? 0) * DAY);
    s.sql.exec(
      'UPDATE lead_leases SET created_at=created_at-?, expires_at=expires_at-?, ended_at=ended_at-? WHERE key_id IN (SELECT id FROM agent_keys WHERE label=?)',
      shift,
      shift,
      shift,
      label,
    );
    s.sql.exec('UPDATE lead_manual SET expires_at=expires_at-? WHERE label=?', shift, label);
    s.sql.exec(
      'UPDATE agent_keys SET created_at=created_at-?, expires_at=expires_at-?, revoked_at=revoked_at-? WHERE label=?',
      shift,
      shift,
      shift,
      label,
    );
    const w = s.get(`wait:${label}`)?.split('|');
    if (w) s.set(`wait:${label}`, `${w[0]}|${Number(w[1]) - shift}|${Number(w[2]) - shift}`);
    s.set('last_cleanup', 0);
    return { ok: { label, aged: true } };
  }
  if (action === 'dev-carry' && s.env.DEV_MODE === '1' && !lead) {
    const { principal, label, bytes, ageHours } = input;
    if (principal !== 'pc' && principal !== 'cloud' && principal !== 'local') return bad('dev-carry needs a valid principal');
    if (typeof label !== 'string' || !LABEL.test(label)) return bad('dev-carry needs a valid sender label');
    // One row never holds more than a day's allowance, so no number of rows a test inserts can overflow the sum.
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > BYTES_PER_DAY) return bad('dev-carry needs positive integer bytes, at most the daily allowance');
    if (typeof ageHours !== 'number' || !Number.isSafeInteger(ageHours) || ageHours < 0) return bad('dev-carry needs a nonnegative integer ageHours');
    const createdAt = Date.now() - ageHours * HOUR;
    if (!Number.isSafeInteger(createdAt)) return bad('dev-carry ageHours is out of range');
    noteEarlier(s.sql, principal, label, createdAt, bytes);
    return { ok: { principal, label, createdAt, bytes } };
  }
  return bad('unknown admin action');
}
