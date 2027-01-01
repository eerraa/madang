// The way to the server.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mcpRequest } from '../mcp-call.mjs';
import { trustSystem, untrusted, wall } from '../network.mjs';
import { client } from './base.mjs';

const endpoint = () => client.lead?.endpoint || process.env.MADANG_URL || readFileSync(join(client.home, 'url'), 'utf8').trim();
let rpcId = 0;

export async function call(name, toolArgs, cred, signal) {
  if (!cred?.token) throw new Error('no credential');
  // Workers issued on a fresh Host need no shared root profile or url file.
  const pin=cred.key?.endpoint;
  const url=pin || endpoint();
  if(pin && ((process.env.MADANG_URL && process.env.MADANG_URL!==pin) ||
      (existsSync(join(client.home,'url')) && readFileSync(join(client.home,'url'),'utf8').trim()!==pin)))
    throw Error('Worker endpoint changed');
  const { headers, body } = mcpRequest('tools/call', { name, arguments: toolArgs }, ++rpcId);
  const send = () => fetch(url, {
    signal,
    method: 'POST', redirect:'error',
    headers: { ...headers, Authorization: `Bearer ${cred.token}`, ...(cred.session ? { 'Madang-Session': cred.session } : {}) },
    body,
  });
  const res = await send().catch(e => {
    if (!untrusted(e)) throw e;
    // Nothing has been sent yet.
    trustSystem();
    return send();
  }).catch(e => {
    if (signal?.aborted) throw e;
    const { code } = e.cause ?? {}, local = ['127.0.0.1','localhost','[::1]'].includes(URL.parse(url)?.hostname);
    const message = local && code === 'ECONNREFUSED' ?
      'Local mailbox connection refused. Check the client URL and run node server.mjs status --home <server-folder>.' :
      wall(e)?.en ?? `The server cannot be reached (${code ?? e.message}).`;
    throw Object.assign(new Error(message, { cause: e }),
      (wall(e) || ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)) && { unsent: true });
  });
  const err = (message, code) => Object.assign(new Error(message), { code });
  if (res.status === 403 && cred.session) {
    const refusal = await res.json().catch(() => null);
    throw err(refusal?.error_description ?? 'HTTP 403', res.status);
  }
  if (!res.ok) throw err(res.status === 401
    ? 'HTTP 401 (key missing, revoked or expired, or the url host differs from the server\'s PUBLIC_ORIGIN host)'
    : `HTTP ${res.status}`, res.status);
  const text = await res.text().catch(e => {
    signal?.throwIfAborted();
    throw new Error('The answer of the server was cut off on the way.', { cause: e });
  });
  let j;
  try { j = JSON.parse(text); }
  catch { throw err('A web page answered, not the server. Check the madang URL and open it in a browser: this network may have a sign-in page.', 'not-json'); }
  if (j?.error) throw err(`${j.error.code} ${j.error.message}`, j.error.code);
  const r = j?.result;
  // SDK validation failures can be plain text. Never echo rejected arguments or
  // treat a malformed receipt as an empty success or a transient network error.
  const invalid = () => Object.assign(err(r?.isError ? `${name} refused the request. Check the arguments.`
    : `Invalid ${name} reply. Check the outcome before retrying.`, 'invalid-reply'), r?.isError && { unsent: true });
  let data = r?.structuredContent;
  if (data == null) {
    try { data = JSON.parse(r?.content?.[0]?.text); }
    catch { throw invalid(); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid();
  // A refusal may name a short reason code (worker_busy), why each named Dot was passed over, where a schema is wrong, that the mailbox is
  // overloaded, which passes, and that trying again is no use. Nothing else from the reply is kept.
  const word = v => typeof v === 'string' && /^[a-z][a-z_]{0,39}$/.test(v), dots = Object.entries(data.data?.dots ?? {});
  if (r.isError) throw Object.assign(err(data.error ?? 'tool error', data.code ?? 'tool-error'), word(data.reason) ? { reason: data.reason } : {},
    dots.length && dots.length <= 64 && dots.every(([dot, why]) => /^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$/.test(dot) && word(why)) ? { dots: data.data.dots } : {},
    data.error === 'output_refused' && typeof data.data?.reason === 'string' ? { detail: data.data.reason.slice(0, 300) } : {},
    data.data?.reason === 'overloaded' ? { overloaded: true } : data.data?.retryable === false ? { retryable: false } : {});
  return data;
}

/** Worth retrying: no answer at all, a page of the network in its place, a server-side failure that is not said to last, or a rate limit.
 *  Everything else (a refused key, a rejected request) is final. */
export const isTransient = (e) => e?.retryable !== false &&
  (e?.code === undefined || e.code === 'not-json' || e.code === 408 || e.code === 429 || e.code >= 500 || e.code === -32029 || e.code === -32603);
/** No answer that can be read: the server may have done what it was asked. */
export const lostAnswer = (e) => e?.code === undefined || ['not-json', 'invalid-reply', 408, -32603].includes(e.code) || e.code >= 500 || e.name === 'TimeoutError';
/** After a send whose answer was lost, what the sender can do. again: its request ID as the sender names it. */
export const sentPerhaps = (e, again) => lostAnswer(e) && !e.unsent ? ` The mail may have been sent. Send the same again with ${again}: it is kept once.` : '';
export const admin = (cred, action, input = {}) => call('mail_admin', { action, ...input }, cred);
