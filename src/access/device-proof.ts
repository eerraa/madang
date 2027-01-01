// Browser protocol in console/device-proof.js.txt. All binary headers are
// unpadded base64url. X-Madang-Key = uncompressed P-256 point (04 || x || y),
// X-Madang-Time = decimal Unix milliseconds, X-Madang-Nonce = 16 random bytes,
// X-Madang-Signature = ECDSA P-256/SHA-256 raw (r || s), exactly 64 bytes.
// Sign the UTF-8 encoding of the following fields joined with LF, no final LF:
// madang-device-v1, method, trusted origin, pathname + search, lowercase hex
// SHA-256(body bytes), X-CSRF-Token or empty string, timestamp, nonce.
import {heartbeat} from '../console-api/state.mts';
/** How far the clock of a device may be from the server's. */
export const CLOCK_SKEW_MS = 120_000;
export const deviceClockSkewed = (time: string) => /^[0-9]{13}$/.test(time) && Math.abs(Date.now() - Number(time)) > CLOCK_SKEW_MS;
const MAX_BODY = 65_536; // Same bound as console-route.ts, before DO forwarding.

// An exact recent set per enrolled browser (hex key ID) or the owner PC
// ('owner'). Old releases insert into their original nonce tables, so each
// table also has a trigger rejecting replays of reservations made here.
// The caller must first check its ordinary nonce table. On overflow use
// that table too. Neither store may evict an unexpired reservation.
export function pollNonce(sql: SqlStorage, id: string, nonce: string, timestamp: number, now: number): boolean | undefined {
  const prior = sql.exec('SELECT recent FROM console_poll_nonces WHERE device=?', id).toArray()[0];
  const recent: Record<string, number> = prior ? JSON.parse(String(prior.recent)) : {};
  for (const [key, expires] of Object.entries(recent)) if (expires < now) delete recent[key];
  if (Object.hasOwn(recent, nonce)) return false;
  if (Object.keys(recent).length >= 256) return undefined;
  if (!prior) sql.exec('DELETE FROM console_poll_nonces WHERE expires_at < ?', now);
  recent[nonce] = timestamp + CLOCK_SKEW_MS;
  sql.exec(`INSERT INTO console_poll_nonces(device,recent,expires_at) VALUES(?,?,?) ON CONFLICT(device)
    DO UPDATE SET recent=excluded.recent, expires_at=excluded.expires_at`,
    id, JSON.stringify(recent), Math.max(...Object.values(recent)));
  return true;
}

function decode(value: string, length: number): Uint8Array<ArrayBuffer> | null {
  if (value.length !== Math.ceil(length * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const encoded = value.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(encoded + '='.repeat((4 - encoded.length % 4) % 4));
  // Reject alternative spellings with nonzero unused bits, including for nonces.
  if (raw.length !== length || btoa(raw).replace(/=+$/, '') !== encoded) return null;
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

async function digest(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map(v => v.toString(16).padStart(2, '0')).join('');
}

function consume(sql: SqlStorage, id: string, nonce: string, timestamp: number, poll: boolean): boolean {
  const now = Date.now();
  if (Math.abs(now - timestamp) > CLOCK_SKEW_MS) return false;
  // Future-dated proofs stay reserved through the *signed* timestamp + skew.
  // Never evict an unexpired proof, even under concurrent requests.
  sql.exec('DELETE FROM console_device_nonces WHERE expires_at < ?', now);
  if (poll && sql.exec('SELECT 1 FROM trust_devices WHERE id=?', id).toArray().length) {
    if (sql.exec('SELECT 1 FROM console_device_nonces WHERE device=? AND nonce=?', id, nonce).toArray().length)
      return false;
    const taken = pollNonce(sql, id, nonce, timestamp, now);
    if (taken !== undefined) return taken;
  }
  return sql.exec(
    'INSERT INTO console_device_nonces(device,nonce,expires_at) VALUES(?,?,?) ON CONFLICT DO NOTHING RETURNING nonce',
    id, nonce, timestamp + CLOCK_SKEW_MS,
  ).toArray().length === 1;
}

/** Proof of possession only. The caller must check enrollment and session binding. */
export async function verifyDevice(req: Request, sql: SqlStorage, origin: string): Promise<string | null> {
  const url = new URL(req.url);
  if (url.origin !== origin || !url.pathname.startsWith('/console/api/') ||
      (req.method !== 'GET' && req.method !== 'POST') || req.bodyUsed) return null;
  const time = req.headers.get('X-Madang-Time') ?? '';
  const nonce = req.headers.get('X-Madang-Nonce') ?? '';
  if (!/^[0-9]{13}$/.test(time) || deviceClockSkewed(time) ||
      Number(req.headers.get('Content-Length') ?? 0) > MAX_BODY) return null;
  let id: string;
  try {
    const point = decode(req.headers.get('X-Madang-Key') ?? '', 65);
    const signature = decode(req.headers.get('X-Madang-Signature') ?? '', 64);
    if (!point || point[0] !== 4 || !signature || !decode(nonce, 16)) return null;
    const key = await crypto.subtle.importKey('raw', point, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const body = await req.clone().arrayBuffer();
    if (body.byteLength > MAX_BODY || (req.method === 'GET' && body.byteLength)) return null;
    const message = ['madang-device-v1', req.method, origin, url.pathname + url.search, await digest(body),
      req.headers.get('X-CSRF-Token') ?? '', time, nonce].join('\n');
    if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, new TextEncoder().encode(message)))
      return null;
    id = await digest(point);
  } catch {
    // Invalid curve points, unsupported signatures and unreadable bodies fail closed.
    return null;
  }
  const poll = req.method === 'GET' && ['/console/api/rooms','/console/api/room','/console/api/hosts','/console/api/security'].includes(url.pathname);
  return heartbeat(sql, () => consume(sql, id, nonce, Number(time), poll)) ? id : null;
}
