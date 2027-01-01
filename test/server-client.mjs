import assert from 'node:assert/strict';
import {request} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {mcpRequest} from '../mcp-call.mjs';

export function api(server, headers = {}) {
  function send(path, body, more = {}) {
    return new Promise((resolve, reject) => {
      const req = request(server.base + path, { method: body ? 'POST' : 'GET', headers: { ...headers, ...more },
        signal: AbortSignal.timeout(10000) }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  function requestRpc(key, method, params) {
    const { headers, body } = mcpRequest(method, params);
    return send('/mcp', body, { ...headers, Authorization: 'Bearer ' + key });
  }
  async function rpc(key, method, params) {
    const r = await requestRpc(key, method, params);
    assert.equal(r.status, 200);
    const { result, error } = r.json();
    assert(!error && !result.isError, method + ' failed ' + (error?.code ?? ''));
    return result;
  }
  const tool = async (key, name, args = {}) => (await rpc(key, 'tools/call', { name, arguments: args })).structuredContent;
  return { send, requestRpc, rpc, tool };
}

export const authorizeAt = origin => async function authorize(send, client_id, redirect_uri, passphrase, dot, labels, pending = false) {
  const verifier = randomBytes(32).toString('base64url');
  const params = { client_id, redirect_uri, resource: origin + '/mcp' };
  const query = new URLSearchParams({ ...params, scope: 'mail', state: 'test', response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  const page = await send('/authorize?' + query);
  assert.equal(page.status, 200);
  if (labels) {
    const offered = labels.length === 1 ? page.text.matchAll(/type="hidden" name="dot" value="([^"]+)"/g) : page.text.matchAll(/<option(?: selected)?>([^<]+)</g);
    assert.deepEqual([...offered].map(m => m[1]), labels);
    assert.deepEqual([...page.text.matchAll(/<option selected>([^<]+)</g)].map(m => m[1]), labels.length === 1 ? [] : [labels[0]]);
  }
  const handle = page.text.match(/name="handle" value="([^"]+)"/)[1].replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const consent = await send('/authorize', new URLSearchParams({ handle, scope: 'mail', decision: 'approve',
    passphrase, dot: dot ?? 'dot' }).toString(), { ...form, Origin: origin,
    Cookie: page.headers['set-cookie'].map(cookie => cookie.split(';')[0]).join('; ') });
  if (labels && !labels.includes(dot ?? 'dot')) {
    assert.equal(consent.status, 400);
    assert(consent.text.includes(labels.join(', ')));
    return;
  }
  assert.equal(consent.status, 302);
  const location = new URL(consent.headers.location);
  assert(location.origin + location.pathname === redirect_uri && location.searchParams.get('state') === 'test');
  const exchange = () => send('/oauth/token', new URLSearchParams({ ...params, grant_type: 'authorization_code',
    code: location.searchParams.get('code'), code_verifier: verifier }).toString(), form);
  if (pending) return exchange;
  const token = (await exchange()).json();
  assert(token.access_token && token.refresh_token);
  return token.access_token;
};

// Dot connections start with role off, which (from P0) refuses every read, wait, send and webhook.
// Tests of direct Dot mail turn Receive Dot work on first, as the owner does in This PC settings.
export async function dotWorkers(tool, root, dot = 'dot', role = 'workers') {
  const { roleRevision } = (await tool(root, 'mail_status')).dots.find(d => d.label === dot);
  const updated = await tool(root, 'mail_admin', { action: 'dot-role', dot, role, roleRevision });
  assert.equal(updated.role, role);
  return updated;
}
