// madang dot enable and disable. The workers of a Dot are in dot-worker.mjs.
import { LABEL, print, usageError } from './base.mjs';
import { admin, call, lostAnswer } from './call.mjs';
import { credential, needRoot } from './credentials.mjs';

const DOT_ACTIONS = { enable: 'workers', disable: 'off' };
const ROLE_REVISION = /^[0-9a-f]{64}$/;
const DOT_USAGE = 'usage: madang dot enable|disable <label> --root';

/**
 * Turn background workers on (role "workers") or off for one Dot, with the root key only. The revision
 * comes from the current root status, so the change applies to the state just read. Nothing is retried, the PC
 * security key is never read, and only the label and role are printed: no server text, grant or
 * subscription detail.
 */
export async function dotCommand(a) {
  const [sub, label] = a._;
  const role = DOT_ACTIONS[sub];
  if (!LABEL.test(label) || ['pc', 'all', 'room'].includes(label)) throw usageError(DOT_USAGE);
  needRoot(a, `dot ${sub}`);
  const cred = credential(a);
  const failed = (what, e) => {
    const code = typeof e?.code === 'number' ? ` (${e.code})` : '';
    return new Error(`${what}${code}`);
  };
  let status;
  try {
    status = await call('mail_status', {}, cred, AbortSignal.timeout(15000));
  } catch (e) {
    throw failed(`dot ${sub}: could not read the root status; check the server address and the root key`, e);
  }
  const rows = status?.principal === 'pc' && Array.isArray(status.dots) ? status.dots : null;
  if (!rows) throw new Error(`dot ${sub}: the root status has no Dot list`);
  const row = rows.find((d) => d && d.label === label);
  if (!row) throw new Error(`dot ${sub}: no connected Dot named ${label}`);
  if (row.connections !== 1) throw new Error(`dot ${sub}: ${label} needs exactly one active connection`);
  if (!row.role || typeof row.roleRevision !== 'string' || !ROLE_REVISION.test(row.roleRevision))
    throw new Error(row.pending ? `dot ${sub}: ${label} also has a pending connection; finish or remove it, then try again`
      : `dot ${sub}: the connection of ${label} has just changed; try again`);
  let out;
  try {
    out = await admin(cred, 'dot-role', { dot: label, role, roleRevision: row.roleRevision });
  } catch (e) {
    if (lostAnswer(e))
      throw failed(`dot ${sub}: the outcome is unknown; check madang status --root before trying again`, e);
    throw failed(`dot ${sub}: the server refused the change. On a server made with the Windows app, change it in This PC settings ` +
      'on the PC that created it. Otherwise read madang status --root and try again', e);
  }
  if (out?.dot !== label || out.role !== role || typeof out.roleRevision !== 'string' || !ROLE_REVISION.test(out.roleRevision))
    throw new Error(`dot ${sub}: the outcome is unknown; check madang status --root before trying again`);
  print({ dot: out.dot, role: out.role });
}
