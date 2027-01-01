// madang admin and madang label: what only the owner's key may ask.
import { LABEL, print } from './base.mjs';
import { admin } from './call.mjs';
import { credential, needRoot } from './credentials.mjs';
import { needLabel } from './keys.mjs';

export async function adminCommand(a) {
  const [action] = a._;
  if (action === 'revoke-cloud') {
    // Never let an incomplete selector turn into a full reset.
    if (a.dot !== undefined && !LABEL.test(a.dot)) throw new Error('usage: madang admin revoke-cloud [--dot <label>] --root');
    needRoot(a, 'admin revoke-cloud');
    if (a.dot) return print(await admin(credential(a), 'revoke-dot', { dot: a.dot }));
  }
  if (action.startsWith('subscription-') && !a.id) throw new Error(`usage: madang admin ${action} --id <subscription id> --root`);
  print(await admin(credential(a), action, {
    ...(a.limit && { limit: Number(a.limit) }), ...(a.id && { subscriptionId: a.id }), ...(a.days && { ttlDays: Number(a.days) }),
  }));
}

export async function labelCommand(a) {
  const label = needLabel(a, 'usage: madang label release --label <x> --root');
  needRoot(a, 'label release');
  print(await admin(credential(a), 'label-release', { label }));
}
