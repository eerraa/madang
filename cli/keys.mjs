// madang key, and the keys of leads.
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { LABEL, client, list, print, sha256, writeAtomic } from './base.mjs';
import { admin } from './call.mjs';
import { KEY_ID, MAX_SESSION_ID, bindingFile, checkBindingKind, credential, isLive, keyByLabel, keyFile, listKeys, loadKey, needRoot, sessionHash } from './credentials.mjs';

function parseHostId(target) {
  const m = /^(t3|paseo|codex|ilson):([\s\S]+)$/.exec(String(target));
  if (!m || m[2].length > MAX_SESSION_ID) throw new Error('bind target must be t3:<threadId>, paseo:<agentId>, codex:<threadId> or ilson:<connection>/<agentId>');
  if (m[1] === 'ilson' && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\/[a-z0-9-]{1,40}$/.test(m[2]))
    throw new Error('ilson binding needs a connection UUID and a 1-40 character agent ID');
  return { host: m[1], id: m[2] };
}

function bind(keyId, {host, id}) {
  writeAtomic(bindingFile(host, id), JSON.stringify({ host, id, keyId }) + '\n');
  return `${host}:${id}`;
}

/** Bind a key that is already on this PC: record the session in the key file first, then point the binding at it. */
function bindExisting(k, target) {
  const { host, id } = parseHostId(target);
  checkBindingKind(host, k.kind);
  const h = sessionHash(host, id);
  if (!k.sessions.includes(h)) writeAtomic(keyFile(k.keyId), JSON.stringify({ ...k, sessions: [...k.sessions, h] }) + '\n');
  return bind(k.keyId, {host, id});
}

const localKeyIds = (label) => listKeys().filter(({ k }) => k.label === label).map(({ k }) => String(k.keyId));

/**
 * Remove these local key files. Bindings are left alone: one that points at a removed key tells its session
 * the key is gone, and deleting it could race with a new key being bound to the same session.
 */
export function forgetKeys(keyIds) {
  const ids = [...new Set(keyIds)].filter((id) => KEY_ID.test(id));
  for (const id of ids) rmSync(keyFile(id), { force: true });
  return { removedKeys: ids };
}

export const needLabel = (a, usage) => {
  const label = typeof a.label === 'string' ? a.label : '';
  if (!LABEL.test(label)) throw new Error(usage);
  return label;
};

export async function issueKey(a, kind) {
  const hosts = 't3:<id>|paseo:<id>|codex:<id>';
  const usage = `usage: madang ${kind === 'lead' ? 'lead' : 'key'} issue --label <name> --rooms <job[,project/*]> [--ttl hours] [--note ..] [--bind ${kind === 'agent' ? `first|${hosts}|ilson:<id>` : hosts}]${kind === 'lead' ? ' --root' : ''}`;
  const label = needLabel(a, usage);
  const rooms = list(a.rooms);
  if (!rooms.length) throw new Error(usage);
  if (a.ttl !== undefined && !(Number.isInteger(Number(a.ttl)) && Number(a.ttl) > 0)) throw new Error('--ttl must be a whole number of hours');
  const firstUse = a.bind === 'first';
  if (firstUse && kind !== 'agent') throw new Error('--bind first is for agent keys only');
  const target = a.bind !== undefined && !firstUse ? parseHostId(a.bind) : null; // fail before the network
  if (target) checkBindingKind(target.host, kind);
  if (kind === 'lead') needRoot(a, 'lead issue');
  const cred = credential(a);
  const keyId = randomBytes(8).toString('hex');
  const token = `mdg_${keyId}_${randomBytes(32).toString('base64url')}`;
  const out = await admin(cred, a._[0] === 'issue-unused' ? 'key-issue-unused' : 'key-issue', {
    keyId,
    tokenHash: sha256(token),
    ...(firstUse ? { firstUse } : {}),
    label,
    rooms,
    kind,
    ...(a.ttl !== undefined ? { ttlHours: Number(a.ttl) } : {}),
    ...(typeof a.note === 'string' ? { note: a.note } : {}),
  });
  if (target && out.kind !== undefined) checkBindingKind(target.host, out.kind);
  const file = keyFile(keyId);
  writeAtomic(
    file,
    // sessions: the sessions this key was issued for, in the same write as the token.
    JSON.stringify({
      keyId, kind, label, ...(client.lead && {endpoint:client.lead.endpoint}), rooms: out.rooms ?? rooms, expiresAt: out.expiresAt, token, issuedAt: new Date().toISOString(),
      sessions: target ? [sessionHash(target.host, target.id)] : [], ...(firstUse ? { firstUse } : {}),
    }) + '\n',
  );
  const bound = target ? bind(keyId, target) : null;
  // The result is the server's answer plus where the key lives; the token itself is never printed.
  const receipt = { keyId: out.keyId ?? keyId, kind, label: out.label ?? label, rooms: out.rooms ?? rooms, expiresAt: out.expiresAt, replaced: out.replaced,
    ...(firstUse ? { firstUse: true } : {}), keyFile: file, bound };
  console.log(JSON.stringify(receipt));
  return receipt;
}

async function returnLead(a) {
  const label=needLabel(a,'usage: madang lead return --label <name> --root');
  needRoot(a,'lead return');
  const matches=listKeys().filter(({k})=>k.label===label&&isLive(k));
  if(matches.length!==1)throw new Error('Expected one active local manual lead for that label.');
  const {file}=matches[0];
  const k=loadKey(file);
  if(k.kind!=='lead'||k.firstUse||k.label!==label||file!==keyFile(k.keyId))
    throw new Error('Only an active manual lead can be returned.');
  const {keyId}=k;
  const out=await admin(credential(a),'lead-return',{keyId});
  if(out?.keyId!==keyId||out.returned!==true)throw new Error('Unconfirmed lead return. Check the key before retrying.');
  print({keyId,returned:true,...forgetKeys([keyId])});
}

async function revokeKey(a, what) {
  if (a.id !== undefined) {
    if (what !== 'key' || a.label !== undefined || typeof a.id !== 'string' || !KEY_ID.test(a.id))
      throw new Error('use key revoke --id <keyId> alone or revoke by label');
    const out = await admin(credential(a), 'key-revoke', { keyId: a.id });
    return print({ ...out, ...forgetKeys(out.revoked?.includes(a.id) ? [a.id] : []) });
  }
  const label = needLabel(a, `usage: madang ${what} revoke --label <name>${what === 'lead' ? ' --root' : ''}`);
  if (what === 'lead') needRoot(a, 'lead revoke');
  // Only the keys that were on this PC before the call are removed, so a key issued for the same label by
  // another process while this command runs keeps its file.
  const before = localKeyIds(label);
  const out = await admin(credential(a), 'key-revoke', { label });
  if(out?.ambiguous>1)
    throw new Error('Several earlier manual leads used that label. Nothing was revoked. Check the enrollment receipt and use key revoke --id <keyId> --root for the exact key.');
  console.log(JSON.stringify({ ...out, ...forgetKeys([...before, ...(Array.isArray(out.revoked) ? out.revoked.map(String) : [])]) }));
}

export async function keyCommand(a) {
  const sub = a._[0];
  const usage = 'usage: madang key issue|issue-unused|bind|list|revoke|rooms --label <agent> ...';
  if (sub === 'issue' || sub === 'issue-unused') return issueKey(a, 'agent');
  if (sub === 'list') {
    const query = {};
    for (const field of ['label', 'dot']) if (a[field] !== undefined) {
      if (typeof a[field] !== 'string' || !LABEL.test(a[field])) throw new Error('invalid --' + field);
      query[field] = a[field];
    }
    if (a['after-key'] !== undefined) {
      if (typeof a['after-key'] !== 'string' || !KEY_ID.test(a['after-key'])) throw new Error('invalid --after-key');
      query.afterKey = a['after-key'];
    }
    return print(await admin(credential(a), 'key-list', query));
  }
  if (sub === 'revoke') return revokeKey(a, 'key');
  if (sub === 'bind') {
    const label = needLabel(a, 'usage: madang key bind --label <agent> --to t3:<id>|paseo:<id>|codex:<id>|ilson:<id>');
    if (a.to === undefined) throw new Error('usage: madang key bind --label <agent> --to t3:<id>|paseo:<id>|codex:<id>|ilson:<id>');
    const k = keyByLabel(label);
    return console.log(JSON.stringify({ label, keyId: k.keyId, bound: bindExisting(k, a.to) }));
  }
  if (sub === 'rooms') {
    const label = needLabel(a, 'usage: madang key rooms --label <agent> [--add a,b] [--remove c]');
    const add = list(a.add);
    const remove = list(a.remove);
    if (!add.length && !remove.length) throw new Error('key rooms needs --add and/or --remove');
    const out = await admin(credential(a), 'key-rooms', { label, ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) });
    // Keep the local copy of the room list in step when the server reports it.
    if (Array.isArray(out.rooms))
      for (const { file, k } of listKeys()) {
        if (k.label !== label || (out.keyId && out.keyId !== k.keyId)) continue;
        writeAtomic(file, JSON.stringify({ ...k, rooms: out.rooms }) + '\n');
      }
    return print(out);
  }
  throw new Error(usage);
}

export async function leadCommand(a) {
  const sub = a._[0];
  if (sub === 'issue') await issueKey(a, 'lead');
  else if (sub === 'return') await returnLead(a);
  else await revokeKey(a, 'lead');
}
