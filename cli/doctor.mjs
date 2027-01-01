// Whether this session may lead a room.
import { LEAD_HINT } from './lead-auto.mjs';
import { LABEL, client, print } from './base.mjs';
import { call } from './call.mjs';
import { acquireLead, boundKey, ilson, sessions } from './credentials.mjs';

// Use only the current session binding. Do not select a key by label, fall
// back to root, or echo untrusted server errors, room notes or credentials.
export async function doctor(argv) {
  // The flag can surround --job <room>, but cannot separate an option from its value.
  if (argv[0] === '--full') argv = argv.slice(1);
  else if (argv.at(-1) === '--full') argv = argv.slice(0, -1);
  const [, job] = argv;
  const fail = (error, code = 1, hint = LEAD_HINT[error]) => {
    process.exitCode = code;
    print({ ok: false, error, ...(hint && { hint }), ...(error === 'lead_keys_off' && { next: 'ask_owner' }) });
  };
  if (argv.length !== 2 || argv[0] !== '--job' || !/^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/.test(job))
    return fail('usage: madang doctor --job <job> [--full]', 2);
  const checked = await checkLead(job, fail);
  if (checked) print(checked.status);
}

function localLead(fail) {
  if (ilson || process.env.MADANG_AGENT || process.env.MADANG_REMOTE_WORKER) return fail('binding_required');
  let key;
  try { key = client.lead || boundKey(sessions()); }
  catch (e) { return fail(e.bindingError ?? 'invalid_binding'); }
  if (!key) return fail('not_enrolled');
  if (key.kind !== 'lead' || key.firstUse || !LABEL.test(key.label)) return fail('lead_required');
  return key;
}

export async function checkLead(job, fail, request = call) {
  try { await acquireLead(job); } catch(e) {
    return fail(e.bindingError ?? 'invalid_binding');
  }
  const key = localLead(fail);
  if (!key) return;
  let result;
  try {
    result = await request('mail_status', { job, diagnose: true }, { token: key.token, session:key.subject }, AbortSignal.timeout(10000));
  } catch (e) {
    if (e.name === 'TimeoutError') return fail('status_unavailable', 1, 'The server did not answer in time.');
    // What this PC says of the way to the server, never the words of an answer.
    if (e.code === undefined || e.code === 'not-json') return fail('status_unavailable', 1, e.message);
    return fail(e.code === 401 || e.code === 403 ? 'access_refused' : e.code === 429 ? 'server_busy' : 'status_unavailable');
  }
  const { now, keyId, label, expiresAt, diagnosis: d } = result;
  const timestamp = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
  if (keyId !== key.keyId || label !== key.label || !timestamp(now) || !timestamp(expiresAt) ||
      expiresAt <= now || d?.job !== job || typeof d.covered !== 'boolean') return fail('incompatible_status');
  if (!d.covered) return fail('outside_scope');
  const { state, incomplete, outstanding } = d;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (state === null ? incomplete !== null || outstanding !== null :
      !['open', 'closed', 'archived'].includes(state) || typeof incomplete !== 'boolean' ||
      !count(outstanding?.instructions) || !count(outstanding?.questions) || !count(outstanding?.waiters) || !count(outstanding?.workers))
    return fail('incompatible_status');
  const pending = outstanding && { instructions: outstanding.instructions, questions: outstanding.questions,
    waiters: outstanding.waiters, workers: outstanding.workers, atLimit: outstanding.instructions >= 50 || outstanding.questions >= 50 };
  const next = state === null ? 'consider_registration' : state !== 'open' ? 'stop' :
    incomplete ? 'reconcile_history' : pending.questions || pending.instructions || pending.waiters || pending.workers ? 'review_pending' : 'choose_route';
  // Server features the CLI can use (§6.3), only when the server reports them.
  const reported = result.protocols && typeof result.protocols === 'object' && !Array.isArray(result.protocols) ?
    Object.fromEntries(['dotWorkers'].filter((k) => Number.isSafeInteger(result.protocols[k]))
      .map((k) => [k, result.protocols[k]])) : {};
  const protocols = Object.keys(reported).length ? reported : undefined;
  const status = { ok: true, job, now, lead: { label, expiresAt, ...(key.subject && {automatic:true}) }, ...(protocols && { protocols }),
    state: state ?? 'unregistered', incomplete, outstanding: pending, next };
  return { status, cred: { key, token: key.token, label, session:key.subject, quiet: true } };
}
