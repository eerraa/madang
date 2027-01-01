import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export const trustedBrowser = (f,origin=f.base) => {
  const fresh = n => randomBytes(n).toString('base64url');
  const hash = s => createHash('sha256').update(s).digest('hex');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const key = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString(
    'base64url',
  );
  const b = { cookie: '', csrf: '' };
  function signed(op, input) {
    const path = '/console/api/' + op;
    const method = input ? 'POST' : 'GET',
      body = input ? JSON.stringify(input) : undefined;
    const time = String(Date.now()),
      nonce = fresh(16);
    const data = ['madang-device-v1', method, origin, path, hash(body || ''), b.csrf, time, nonce].join('\n');
    const signature = sign('sha256', Buffer.from(data), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString(
      'base64url',
    );
    return new Request(f.base + path, {
      method,
      body,
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        Cookie: b.cookie,
        'X-CSRF-Token': b.csrf,
        'X-Madang-Key': key,
        'X-Madang-Nonce': nonce,
        'X-Madang-Time': time,
        'X-Madang-Signature': signature,
      },
    });
  }
  async function call(op, input, status = 200) {
    const r = await fetch(signed(op, input));
    const cookie = r.headers.get('set-cookie')?.split(';')[0];
    if (cookie) b.cookie = cookie;
    const data = await r.json().catch(() => ({}));
    assert.equal(r.status, status, op + ' ' + (data.error || r.status));
    if (data.csrf) b.csrf = data.csrf;
    return data;
  }
  return Object.assign(b, { call, signed });
};

/** Makes the server in this home belong to a PC, as the settings program does. Call it before the server starts. key: the public
 *  key of a real settings program. */
export function own(home, key) {
  const keys = key ? undefined : generateKeyPairSync('ed25519'), file = join(home, 'secrets.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), OWNER_KEY: key ?? keys.publicKey.export({ format: 'jwk' }).x }));
  return keys;
}
/** The settings program takes a running server over: its sign-ins and browsers go, its Dots, rooms and password stay. */
export async function takeOver(f, options) {
  await f.stop();
  const keys = own(f.home);
  await f.start({ test: true, ...options });
  return keys;
}
/** The console's answer to confirm_required: the master password for exactly this request, which is then sent again. */
export async function confirmWith(b, password, op, input, status = 200) {
  const asked = await b.call(op, input, 403);
  assert.equal(asked.error, 'confirm_required');
  const digest = createHash('sha256').update('/console/api/' + op + '\n' + JSON.stringify(input)).digest('hex');
  await b.call('auth/confirm/password', { password, digest });
  return b.call(op, input, status);
}
export function manager(base, origin, root, { privateKey, publicKey } = generateKeyPairSync('ed25519')) {
  const key = publicKey.export({ format: 'jwk' }).x;
  const signed = (input) => {
    const time = Date.now(),
      nonce = randomBytes(32).toString('base64url');
    const body = { op: 'security', ...input };
    const signature = sign(null, Buffer.from(JSON.stringify([origin, time, nonce, body])), privateKey).toString(
      'base64url',
    );
    return { ...body, management: { key, time, nonce, signature } };
  };
  const security = async (input = {}) => {
    const response = await fetch(base + '/console/admin', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + root, 'Content-Type': 'application/json' },
      body: JSON.stringify(signed(input)),
    });
    if (!response.ok) throw Error('security ' + response.status + ' ' + (await response.text()).slice(0, 100));
    return response.json();
  };
  // at: the server came up again on another port.
  return Object.assign(security, { signed, at: to => { base = to; } });
}
