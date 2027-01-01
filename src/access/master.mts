// Both OAuth consent and console login use the same verifier in the owner's Mailbox.
import { safeEqual } from '../mail/webhook';

export function master(sql: SqlStorage) {
  return sql.exec('SELECT * FROM owner_master WHERE id=1').toArray()[0] as
    {salt: string; rounds: number; verifier: string} | undefined;
}

const hex = (b: Uint8Array) => Array.from(b, n => n.toString(16).padStart(2, '0')).join('');
const encode = (s: string) => new TextEncoder().encode(s);
async function derive(password: string, salt: string, rounds: number) {
  const key = await crypto.subtle.importKey('raw', encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name:'PBKDF2', hash:'SHA-256', salt:encode(salt), iterations:rounds}, key, 256);
  return hex(new Uint8Array(bits));
}

export async function prepareMaster(password: string) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(24)));
  const rounds = 100_000; // Workers' per-call PBKDF2 limit.
  return {salt, rounds, verifier: await derive(password, salt, rounds)};
}
export function saveMaster(sql: SqlStorage, value: Awaited<ReturnType<typeof prepareMaster>>) {
  sql.exec('INSERT OR REPLACE INTO owner_master(id,salt,rounds,verifier) VALUES(1,?,?,?)', value.salt, value.rounds, value.verifier);
  sql.exec('DELETE FROM master_attempts');
}

export async function matches(value: ReturnType<typeof master>, password: string) {
  return value !== undefined && await safeEqual(await derive(password, value.salt, value.rounds), value.verifier);
}

// Reserve the attempt before deriving the key so concurrent requests count too.
// Only the connector may give the installation secret, which counts until the owner has set a password.
export async function verifyMaster(sql: SqlStorage, ip: string, password: unknown, installSecret?: string) {
  const current = master(sql);
  if (!current && !installSecret) return 'setup_required';
  const now = Date.now();
  sql.exec('DELETE FROM master_attempts WHERE at<=?', now - 86400000);
  const counts = sql.exec('SELECT COUNT(*) total,COUNT(CASE WHEN ip=? AND at>? THEN 1 END) local_count FROM master_attempts',
    ip, now - 900000).one();
  if (Number(counts.total) >= 50 || Number(counts.local_count) >= 5) return 'rate_limited';
  const id = crypto.randomUUID();
  sql.exec('INSERT INTO master_attempts(id,ip,at) VALUES(?,?,?)', id, ip, now);
  const valid = typeof password === 'string' && password.length <= 4096 &&
    (current ? await matches(current, password) : await safeEqual(password, installSecret!));
  if (!valid || current?.salt !== master(sql)?.salt) return 'credentials';
  sql.exec('DELETE FROM master_attempts WHERE id=?', id);
  return 'ok';
}
