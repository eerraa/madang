import { consoleRevoke, consoleSetup, resetAccess } from './auth';
import { Problem, check } from './policy';
import { master } from '../access/master.mts';
import { securityAdmin, trustEnabled, trustLocked } from '../access/trust';
import { safeEqual, sha256Hex } from '../mail/webhook';
import { z } from 'zod';
import type { Console } from './context';
import { admin, ok, parse } from './schemas';

type Admin = z.infer<typeof admin>;
function recordReview(x: Console, { job, review }: Extract<Admin, { op: 'review' }>, adminHash: string) {
  const { hooks, room } = x;
  const {snapshot, planHash, round, checks, cases} = review;
  check(room(job) && cases >= checks, 'Check the room and the PC review');
  // Record a separate PC report, never mark a console task accepted
  // or treat matching labels as proof of the same artifact.
  const r = hooks.send({job, to:'room', kind:'REPORT', clientRequestId:'pc-review-' + adminHash,
    body:['PC harness · 소유자 PC 검토 기록 / Owner PC review',
      '검사 통과 / Checks passed · ' + checks + ' (' + cases + ' cases)',
      '독립 검토 통과 / Independent review passed · ' + round,
      '수락된 사본 / Accepted snapshot · ' + snapshot,
      '계획 / Plan · ' + planHash].join('\n')}, adminHash);
  if ('error' in r) throw new Problem(409, r.error.message);
  return ok({job, report:r.ok.id});
}

// The owner's PC signs in new devices and connectors.
function ownerSecurity(x: Console, body: unknown) {
  const { env, storage, sql, hooks, origin, reconcile } = x;
  if (!trustEnabled(sql)) throw new Problem(409,'no_owner_key');
  return securityAdmin(sql,origin,body as Record<string, unknown>,env.OWNER_PASSPHRASE||'',{
    reconcile,connectors:hooks.connectors,disconnect:hooks.disconnect,
    freeDots:hooks.freeDots,joinDot:hooks.joinDot,dotState:hooks.dotState,
    reset:clear=>resetAccess(sql,clear),
  },fn=>storage.transactionSync(fn));
}

/** What the owner's PC asks with its own key. */
export async function pcAdmin(x: Console, body: unknown) {
  const { req, env, storage, sql, hooks, post, bearer, hosts } = x;
  check(
    post && !req.headers.has('Origin') && env.PC_KEY?.length >= 32 && (await safeEqual(bearer, env.PC_KEY)),
    'PC only',
    403,
  );
  if (body && typeof body==='object' && 'op' in body && body.op==='security') return ownerSecurity(x, body);
  const a = parse(admin, body);
  const adminHash = a.op === 'review' ? await sha256Hex(JSON.stringify(a)) : '';
  return storage.transactionSync(() => {
    if (a.op === 'owner-state') return ok({ configured: !!master(sql), owned:trustEnabled(sql), locked:trustLocked(sql) });
    if (trustEnabled(sql) && (a.op==='setup'||a.op==='revoke')) throw new Problem(403,'pc_only');
    if (a.op !== 'host-status') hooks.audit('console-' + a.op, 'job' in a ? { job: a.job } : 'hostId' in a ? { hostId: a.hostId } : {});
    if ('hostId' in a) return ok(hosts.admin(a));
    if (a.op === 'setup') {
      consoleSetup(sql, a.hash);
      return ok();
    }
    if (a.op === 'revoke') {
      consoleRevoke(sql);
      return ok();
    }
    return recordReview(x, a, adminHash);
  });
}
