import { check, nativeMode } from './policy';
import { confirmRequired, confirmed } from '../access/trust';
import { reconcileConsoleWork } from '../work/delivery';
import type { Page } from './context';
import { approval, ok, parse } from './schemas';

/** The owner's decision on one request. */
export function decideApproval(p: Page, body: unknown) {
  const { storage, sql, room, policy, session, actor } = p;
  const input = parse(approval, body);
  return storage.transactionSync(() => {
    check(room(input.job), '허용된 방이 아닙니다.', 403);
    if (nativeMode(policy.mode(input.job,input.id)))
      check(session.access === 'approve' && session.hash, 'device_access', 403);
    if (input.decision==='approve' && confirmRequired(sql)) {
      check(session.hash && confirmed(sql,session.hash,input.digest,input.job,input.id),'passkey_required',403);
    }
    const decision=policy.decide(input,actor);
    reconcileConsoleWork(sql,input.job,Date.now());
    return ok(decision);
  });
}
