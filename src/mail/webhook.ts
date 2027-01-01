// Standard Webhooks signing and callback URL checks for MCP Events delivery.
// Spec: https://developers.openai.com/plugins/build/mcp-events

const enc = new TextEncoder();

export function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
}

export function decodeWhsec(secret: unknown): Uint8Array | null {
  if (typeof secret !== 'string' || !secret.startsWith('whsec_')) return null;
  const raw = secret.slice(6);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null;
  let bin: string;
  try {
    bin = atob(raw);
  } catch {
    return null;
  }
  if (bin.length < 24 || bin.length > 64) return null;
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmac(key: Uint8Array, data: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

/** Signature header value; several secrets give space-separated signatures (rotation window). */
export async function signatureHeader(secrets: string[], id: string, ts: number, body: string): Promise<string> {
  const parts: string[] = [];
  for (const s of secrets) {
    const key = decodeWhsec(s);
    if (key) parts.push(`v1,${await hmac(key, `${id}.${ts}.${body}`)}`);
  }
  return parts.join(' ');
}

export async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time string equality (hash both sides first so lengths match). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  return (crypto.subtle as unknown as { timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean }).timingSafeEqual(x, y);
}

const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i;

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
}

/**
 * Returns null when the callback URL is acceptable, else a reason.
 * Public-address enforcement at connect time comes from the `global_fetch_strictly_public` flag.
 */
export function checkCallbackUrl(raw: unknown, allowedHosts: string, devLoopback: boolean): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return 'invalid_url';
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'invalid_url';
  }
  if (u.username || u.password || u.hash) return 'invalid_url';
  const host = u.hostname.toLowerCase();
  if (devLoopback && u.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1')) return null;
  if (u.protocol !== 'https:') return 'https_required';
  if (u.port && u.port !== '443') return 'port_not_allowed';
  if (isIpLiteral(host) || PRIVATE_HOST.test(host) || !host.includes('.')) return 'host_not_public';
  const allow = allowedHosts
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (allow.length && !allow.some((h) => host === h || host.endsWith(`.${h}`))) return 'host_not_allowed';
  return null;
}

export interface PostResult {
  status: number; // 0 = network error or timeout
  text: string;
}

/** POST with no redirects, a timeout and a capped response read. */
export async function postSigned(url: string, headers: Record<string, string>, body: string): Promise<PostResult> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
    let text = '';
    if (res.body) {
      const reader = res.body.getReader();
      let total = 0;
      const chunks: Uint8Array[] = [];
      while (total < 4096) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.length;
      }
      await reader.cancel().catch(() => {});
      text = new TextDecoder().decode(chunks.length === 1 ? chunks[0] : concat(chunks)).slice(0, 4096);
    }
    return { status: res.status, text };
  } catch {
    return { status: 0, text: '' };
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
