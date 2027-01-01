// Which key this session acts with. Keys are read from files only and are never printed.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { KEYS_OFF, leadKeysOff } from './lead-auto.mjs';
import { LABEL, client, sha256 } from './base.mjs';

export const TOKEN = /^mdg_([a-z0-9]{8,32})_[A-Za-z0-9_-]{32,128}$/;
export const KEY_ID = /^[a-z0-9]{8,32}$/;
export const MAX_SESSION_ID = 512;
export const ilson = process.env.ILSON_AGENT;
const keysDir = () => join(client.home, 'keys');
const bindingsDir = () => join(client.home, 'bindings');
export const keyFile = (keyId) => join(keysDir(), `${keyId}.json`);
export const sessionHash = (host, id) => sha256(`${host}:${id}`);
export const bindingFile = (host, id) => join(bindingsDir(), `${sessionHash(host, id)}.json`);

/**
 * The session ids to look a key up by, in order. Any characters; non-empty and at most 512.
 * A shell command (no `call`) uses its environment: T3, Paseo, then the Codex thread the shell belongs to.
 * The bridge passes `call` = { codex, ids } for one request. For a Codex client only the ids of that request
 * count (the thread id Codex sends in the _meta of every tool call): one Codex process serves every thread, so
 * nothing in the bridge's environment can say which thread is calling, and a session variable found there
 * would put every thread on one key. For other clients the bridge uses its environment, T3 then Paseo. The
 * bridge never takes a Codex thread id from its own environment.
 */
export function sessions(call) {
  // An engine started in someone else's shell can inherit that shell's session ids.
  if (ilson) return [['ilson', ilson]];
  const env = [['t3', process.env.T3CODE_THREAD_ID], ['paseo', process.env.PASEO_AGENT_ID]];
  const all = !call ? [...env, ['codex', process.env.CODEX_THREAD_ID]] : call.codex ? call.ids : [...env, ...call.ids];
  return all.filter(([host, id], i) => typeof id === 'string' && id.length > 0 && id.length <= MAX_SESSION_ID && all.findIndex(([h, other]) => h === host && other === id) === i);
}

// Enrolling is the lead's step, so the answer names no command for the agent. It names the host id, because
// a Codex thread that skipped the check-in has an id the lead has not seen.
function notEnrolled(forCli, call) {
  const ids = sessions(call).map(([h, id]) => `${h}:${id}`);
  return new Error(
    `This session is not enrolled in madang. Host id: ${ids.join(', ') || 'none found'}. ${forCli && leadKeysOff(client.home) ? KEYS_OFF : 'Ask the lead to enroll this session.'}` +
      (forCli && !ilson ? ' (A key already on this PC can be chosen with --as <label> or MADANG_AGENT.)' : ''),
  );
}

const expiredError = (k) => Object.assign(new Error(`The madang key ${k.keyId} (label ${k.label}) expired at ${k.expiresAt}. Ask the lead for a new key.`),
  { bindingError: Number.isFinite(Date.parse(k.expiresAt)) ? 'expired' : 'invalid_binding' });

export const isLive = (k) => Date.parse(k.expiresAt) > Date.now();

/** Load one key file. A file without a valid token or without its list of sessions, or an expired key, is an error, never a reason to try another key. */
export function loadKey(file) {
  let k;
  try {
    k = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`Key file ${basename(file)} is missing or unreadable. Ask the lead to enroll this session again.`);
  }
  const m = TOKEN.exec(typeof k?.token === 'string' ? k.token : '');
  if (!m || m[1] !== k.keyId) throw new Error(`Key file ${basename(file)} holds no valid token; nothing was sent.`);
  if (!Array.isArray(k.sessions)) throw new Error(`Key file ${basename(file)} does not say which sessions it is for. Ask the lead to issue the key again.`);
  if (!isLive(k)) throw expiredError(k);
  return k;
}

/** Every readable key file on this PC (token not checked here). */
export function listKeys() {
  const dir = keysDir();
  const out = [];
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    if (f.startsWith('.') || !f.endsWith('.json')) continue;
    try {
      const k = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      if (k && typeof k === 'object') out.push({ file: join(dir, f), k });
    } catch {
      /* not a key file */
    }
  }
  return out;
}

export const newestFirst = (x, y) => String(y.k.issuedAt ?? '').localeCompare(String(x.k.issuedAt ?? '')) || Date.parse(y.k.expiresAt) - Date.parse(x.k.expiresAt);

/** The newest unexpired key file for a label; if every key for the label has expired, say so. */
export function keyByLabel(label) {
  if (!LABEL.test(label)) throw new Error(`invalid label: ${label}`);
  const all = listKeys().filter(({ k }) => k.label === label).sort(newestFirst);
  if (!all.length) throw new Error(`No madang key for label ${label} on this PC. Ask the lead to enroll this session.`);
  const live = all.find(({ k }) => isLive(k));
  if (!live) throw expiredError(all[0].k);
  return loadKey(live.file);
}

/** The sessions (as hashes) whose binding file points at this key. */
export function boundByFile(keyId) {
  const dir = bindingsDir();
  const out = [];
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    if (f.startsWith('.') || !f.endsWith('.json')) continue;
    try {
      const b = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      if (b && String(b.keyId) === keyId && typeof b.host === 'string' && typeof b.id === 'string') out.push(sessionHash(b.host, b.id));
    } catch {
      /* not a binding */
    }
  }
  return out;
}

/** The key id a session's binding file names, or null when the session has no binding. A damaged binding is an error. */
function bindingOf(host, id) {
  const f = bindingFile(host, id);
  if (!existsSync(f)) return null;
  let b;
  try {
    b = JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    b = null;
  }
  if (!b || b.host !== host || b.id !== id || typeof b.keyId !== 'string' || !KEY_ID.test(b.keyId)) throw new Error(`The binding of ${host}:${id} is damaged. Ask the lead to enroll this session again.`);
  return b.keyId;
}

/**
 * A label that comes from standing configuration (MADANG_AGENT, or --as in the bridge's launch arguments) must
 * not carry a session over to a key that was issued for other sessions. A key counts as bound when its key
 * file lists sessions (written in the same step as the token, so a bound key never looks unbound while it is
 * being issued) or when a binding file points at it (another command rewrote the key file from an earlier
 * copy). A key whose list is empty and that no binding file points at was issued without --bind: it belongs
 * to whoever is configured with its label.
 * A session that a key lists but whose binding file points at another key was moved there (key bind): the
 * binding decides, so the key it left no longer accepts it.
 */
function ambientKey(label, call) {
  const k = keyByLabel(label);
  const bound = [...k.sessions, ...boundByFile(k.keyId)];
  const own = ([host, id]) => bound.includes(sessionHash(host, id)) && [null, String(k.keyId)].includes(bindingOf(host, id));
  if (bound.length && !sessions(call).some(own))
    throw new Error(`The madang key for label ${label} is bound to another session. Ask the lead to enroll this session.`);
  return k;
}

/**
 * The key bound to the first of these sessions that has a binding, or null when none has one. A damaged
 * binding, a key that is gone, a key file that holds another key or an expired key is an error, never a
 * reason to try the next session.
 */
export function boundKey(ids) {
  for (const [host, id] of ids) {
    const keyId = bindingOf(host, id);
    if (keyId === null) continue;
    if (!existsSync(keyFile(keyId))) throw Object.assign(new Error(`The key bound to ${host}:${id} is no longer on this PC (revoked). Ask the lead to enroll this session again.`),
      { bindingError: 'missing_key' });
    const k = loadKey(keyFile(keyId));
    // The binding names the key by id. A file under that name that holds another key is not the key it names.
    if (String(k.keyId) !== keyId) throw new Error(`The key file bound to ${host}:${id} holds another key. Nothing was sent. Ask the lead to enroll this session again.`);
    return k;
  }
  return null;
}

export function checkBindingKind(host, kind) {
  if (host === 'ilson' && kind !== 'agent') throw new Error('ilson requires an agent key');
}

/** Under ilson, --as is an assertion. Never look up a newer key by that label. */
export function agentKey(as, forCli, call) {
  if (process.env.MADANG_REMOTE_WORKER) {
    const k=boundKey(sessions(call));
    if (!k || k.kind!=='agent' || (as && as!==k.label) ||
        (process.env.MADANG_AGENT && process.env.MADANG_AGENT!==k.label))
      throw new Error('A remote worker needs its own bound agent key');
    return k;
  }
  if (ilson) {
    const k = boundKey(sessions(call));
    if (!k) throw notEnrolled(forCli, call);
    checkBindingKind('ilson', k.kind);
    if (as && as !== k.label) throw new Error('--as must match the label bound to this ilson session');
    return k;
  }
  // --as typed on a command line is a deliberate choice; in the bridge it is part of the launch configuration.
  if (as) return forCli ? keyByLabel(as) : ambientKey(as, call);
  if (process.env.MADANG_AGENT) return ambientKey(process.env.MADANG_AGENT, call);
  const k = boundKey(sessions(call));
  if (k) return k;
  throw notEnrolled(forCli, call);
}

// The local binding of the first session id: {live:true} for a usable bound key, {priorKeyId, stale} for the exact
// stale manual lead key (missing or expired) the Host may replace, or {} when nothing is bound. Any other state, or a
// second identity inherited from a parent process, throws.
export function priorBinding(ids) {
  try {
    if (boundKey(ids)) return {live:true};
    return {};
  } catch(e) {
    if(!['missing_key','expired'].includes(e.bindingError))throw e;
    const priorKeyId=bindingOf(...ids[0]);
    if(!priorKeyId||ids.slice(1).some(s=>bindingOf(...s)!==null))throw e;
    if(e.bindingError==='expired'){
      const k=JSON.parse(readFileSync(keyFile(priorKeyId),'utf8'));
      if(k.keyId!==priorKeyId||k.kind!=='lead'||k.firstUse||isLive(k))throw e;
    }
    return {priorKeyId,stale:e};
  }
}

// A stale binding remains in place. Only the owner Host and server together
// can authorize a transition from that exact manual key. Never fall through
// to a second identity inherited from a parent process.
export async function acquireLead(job,{localOnly=false}={}) {
  const ids=sessions();
  if (!ids.length || ilson || process.env.MADANG_AGENT || process.env.MADANG_REMOTE_WORKER ||
      typeof job!=='string' || !/^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,95}$/.test(job)) return;
  const prior=priorBinding(ids);
  if (prior.live) {
    if(client.lead)throw new Error('Session binding changed. Run doctor again.');
    return;
  }
  const {stale,priorKeyId}=prior;
  if(client.lead && client.leadBinding!==priorKeyId)throw new Error('Session binding changed. Run doctor again.');
  if(client.lead?.rooms[0]===job && (client.lead.token||localOnly))return;
  const {automaticLead}=await import('./lead-auto.mjs');
  const next=await automaticLead({home:client.home,job,session:sessionHash(...ids[0]),priorKeyId,localOnly});
  if(stale&&!next)throw stale;
  if(next && (bindingOf(...ids[0])!==(priorKeyId??null)||ids.slice(1).some(s=>bindingOf(...s)!==null)))
    throw new Error('Session binding changed. Run doctor again.');
  client.lead=next;
  client.leadBinding=priorKeyId;
}

/** Root only with --root; the automatic lease never reaches MCP or named workers. */
export function credential(a) {
  if (a.root === true) {
    if (process.env.MADANG_REMOTE_WORKER) throw new Error('Remote workers cannot use the owner key');
    const file = process.env.MADANG_KEY_FILE || join(client.home, 'pc-key');
    let token;
    try {
      token = readFileSync(file, 'utf8').trim();
    } catch {
      throw new Error(`--root: no root key at ${file}`);
    }
    if (!token) throw new Error(`--root: the root key file ${file} is empty`);
    return { token, root: true, label: 'pc' };
  }
  if (a.as === true) throw new Error('--as needs a label');
  if (client.lead && a.as===undefined) return {token:client.lead.token,key:client.lead,label:client.lead.label,session:client.lead.subject,root:false};
  const k = agentKey(typeof a.as === 'string' ? a.as : '', true);
  const session = k.firstUse && sessions()[0];
  if (k.firstUse && !session) throw new Error('this key needs a session id');
  return { token: k.token, root: false, label: k.label, key: k, session: session && sessionHash(...session) };
}

/** Whose inbox a command reads when --for is absent: reports go to pc, which the root and lead keys read. */
export const defaultFor = (a, cred) => (typeof a.for === 'string' ? a.for : cred.root || cred.key?.kind === 'lead' ? 'pc' : cred.label);

export function needRoot(a, what) {
  if (a.root !== true) throw new Error(`${what} needs the root key: add --root`);
}

/** The lead session (hashed host id) a Dot worker command runs for, or null for agents and workers. */
export function leadSession() {
  const ids = sessions();
  if (!ids.length || ilson || process.env.MADANG_AGENT || process.env.MADANG_REMOTE_WORKER) return null;
  return sessionHash(...ids[0]);
}

/** The stale manual lead key id the Host may replace for this lead session (as acquireLead resolves it), or undefined. */
export function leadPriorKeyId() {
  const ids = sessions();
  if (!ids.length || ilson || process.env.MADANG_AGENT || process.env.MADANG_REMOTE_WORKER) return undefined;
  const prior = priorBinding(ids);
  if (client.lead && client.leadBinding !== prior.priorKeyId) throw new Error('Session binding changed. Run doctor again.');
  return prior.priorKeyId ?? undefined;
}
