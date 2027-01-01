// The connection window: only while the owner has it open, on the PC or on a registered device, a sign-in of ChatGPT gets in, by a
// press there after comparing six digits. There is no way in with the master password.
// Real Worker, disposable owner and loopback OAuth client and callback only.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from './server-fixture.mjs';
import { confirmWith, manager, own, trustedBrowser } from './trust-fixture.mjs';
import { mcpRequest } from '../mcp-call.mjs';

const f = await fixture(), origin = 'https://console.example.invalid';
const fresh = () => randomBytes(32).toString('base64url');
const sha = (s, format = 'hex') => createHash('sha256').update(s).digest(format);
const password = fresh(), redirect_uri = 'http://127.0.0.1:9999/cb';
const receiver = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  res.end(JSON.stringify({ challenge: JSON.parse(body).challenge }));
});
try {
  f.initDisposable(origin);
  const keys = own(f.home);
  await f.start({ test: true });
  const texts = JSON.parse(readFileSync(new URL('../host/instructions.json', import.meta.url)));
  const { PC_KEY: root } = JSON.parse(readFileSync(f.home + '/secrets.json'));
  const security = manager(f.base, origin, root, keys), stranger = manager(f.base, origin, root);
  const post = (path, body, headers = {}) => fetch(f.base + path, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const admin = body => post('/console/admin', body, { Authorization: 'Bearer ' + root });
  const mcp = (key, method, params) => {
    const { headers, body } = mcpRequest(method, params);
    return fetch(f.base + '/mcp', { method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + key }, body });
  };
  const tool = async (key, name, args = {}) => {
    const res = await mcp(key, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200);
    return (await res.json()).result.structuredContent;
  };
  const client_id = (await (await post('/oauth/register', { client_name: '<b>Chat\u202eGPT</b>', redirect_uris: [redirect_uri],
    token_endpoint_auth_method: 'none' })).json()).client_id;
  const accept = () => security({ action: 'accept' });
  const look = async (request) => security({ action: 'accept-status', ...(request && { request }) });
  // One sign-in page in a browser of its own.
  async function open(lang = 'en') {
    const verifier = fresh(), state = fresh();
    const params = { client_id, redirect_uri, resource: origin + '/mcp' };
    const url = f.base + '/authorize?' + new URLSearchParams({ ...params, scope: 'mail', state, response_type: 'code',
      code_challenge: sha(verifier, 'base64url'), code_challenge_method: 'S256' });
    async function load() {
      const page = await fetch(url, { headers: { 'Accept-Language': lang } });
      const html = await page.text();
      const it = { status: page.status, html, csp: page.headers.get('content-security-policy'),
        handle: html.match(/name="handle" value="([^"]+)"/)?.[1], cookie: page.headers.getSetCookie().map(c => c.split(';')[0]).join('; '),
        code: html.match(/<p class="code"[^>]*>(\d{3}) (\d{3})<\/p>/)?.slice(1).join('') };
      it.submit = (decision, extra = {}, headers = {}) => fetch(f.base + '/authorize', { method: 'POST', redirect: 'manual',
        headers: { Origin: origin, Cookie: it.cookie, ...headers }, body: new URLSearchParams({ handle: it.handle, scope: 'mail', decision, ...extra }) });
      it.ask = async (headers = {}, more = {}) => {
        const r = await fetch(f.base + '/authorize/status', { method: 'POST', headers: { Origin: origin, Cookie: it.cookie, ...headers },
          body: new URLSearchParams({ handle: it.handle }), ...more });
        return r.ok ? (await r.json()).state : r.status;
      };
      it.token = async () => {
        const done = await it.submit('check');
        assert.equal(done.status, 302);
        const back = new URL(done.headers.get('location'));
        assert.equal(back.searchParams.get('state'), state);
        const res = await fetch(f.base + '/oauth/token', { method: 'POST', body: new URLSearchParams({ ...params, grant_type: 'authorization_code',
          code: back.searchParams.get('code'), code_verifier: verifier }) });
        assert.equal(res.status, 200);
        return (await res.json()).access_token;
      };
      return it;
    }
    return { ...await load(), load };
  }
  const refuses = p => p.status === 403 && !p.html.includes('<form') && !p.html.includes('passphrase') && !p.code;
  // The sign-in form of a server without a PC, sent to this one with the right password.
  const byForce = async p => {
    const res = await p.submit('approve', { dot: 'dot2', passphrase: password });
    return res.status === 403 && !res.headers.get('location');
  };

  await security({ action: 'recover', password, confirmation: password });
  const shut = await open();
  assert(refuses(shut) && shut.html.includes('Press ‘New connection’ in Madang') && shut.html.includes('Try again'));
  assert(shut.html.includes('href="/authorize?') && !shut.html.includes(password));
  assert((await open('ko')).html.includes('‘새 연결’을 누르세요'));
  assert.equal((await shut.submit('check')).status, 403);
  assert(await byForce(shut));
  assert.deepEqual((await look()).accept, { left: 0, requests: [] });
  // Opening takes the PC's own signature, once.
  for (const action of ['accept', 'accept-close', 'accept-status']) await assert.rejects(() => stranger({ action }), /security 403/);
  assert.equal((await admin({ op: 'security', action: 'accept' })).status, 403);
  const opening = security.signed({ action: 'accept' });
  assert.equal((await admin({ ...opening, action: 'accept-status' })).status, 403);
  const opened = await (await admin(opening)).json();
  assert(opened.accept.left > 295000 && opened.accept.left <= 300000);
  assert.deepEqual(opened.free, [...Array.from({ length: 99 }, (_, i) => 'dot' + (i + 1)), 'dot'], 'only free labels are offered');
  await security({ action: 'accept-close' });
  assert.equal((await admin(opening)).status, 403, 'a repeated command opens nothing');
  assert(refuses(await open()));
  console.log('PASS only a fresh command signed by the PC opens the window; closed, nothing gets in, not even with the password');

  await accept();
  const a = await open('ko'), b = await open();
  for (const p of [a, b]) {
    assert.match(p.code, /^\d{6}$/);
    assert(!p.html.includes('passphrase') && !p.html.includes('name="dot"') && !p.html.includes('<button'));
    assert(!p.html.includes(password) && !p.html.includes('ChatGPT</b>'));
    const nonce = p.html.match(/<script nonce="([^"]+)">/)[1];
    assert(p.csp.includes(`script-src 'nonce-${nonce}'; connect-src 'self'`) && p.csp.startsWith("default-src 'none'"));
  }
  assert(await byForce(a) && await a.ask() === 'pending', 'the password opens nothing');
  assert(a.html.includes('마당의 ‘새 연결’ 창에 같은 번호가 보이면 거기서 허용하세요.') && a.html.includes('허용을 기다리는 중…'));
  const { accept: shown } = await look();
  assert.deepEqual(shown.requests.map(r => [r.code, r.app, r.verified, r.to]), [a, b].map(p => [p.code, '<b>ChatGPT</b>', false, '127.0.0.1']));
  assert.deepEqual((await security()).requests, [], 'browsers only');
  // The same sign-in loaded again keeps one place in the window.
  const again = await b.load();
  assert.equal((await look()).accept.requests.length, 2);
  assert.equal(await b.ask(), 'expired');
  const [ra, rb] = (await look()).accept.requests;
  assert.deepEqual([ra.code, rb.code], [a.code, again.code]);
  assert.equal(await a.ask(), 'pending');
  assert.equal(await a.ask({ Cookie: again.cookie }), 'expired', 'another browser learns nothing');
  assert.equal(await a.ask({ Origin: 'https://other.example.invalid' }), 403);
  assert.equal((await fetch(f.base + '/authorize/status?handle=' + a.handle)).status, 403);
  assert.equal((await a.submit('check')).status, 403, 'not before the PC allowed it');
  console.log('PASS requests appear by themselves with their number, bound to their browser');

  // Label and request are signed together.
  const signed = security.signed({ action: 'approve', id: ra.id, dot: 'dot3' });
  assert.equal((await admin({ ...signed, dot: 'dot2' })).status, 403);
  assert.equal((await admin({ ...signed, id: rb.id })).status, 403);
  assert.equal((await admin({ op: 'security', action: 'approve', id: ra.id, dot: 'dot3' })).status, 403);
  await assert.rejects(() => stranger({ action: 'approve', id: ra.id, dot: 'dot3' }), /security 403/);
  await assert.rejects(() => security({ action: 'approve', id: ra.id }), /security 403/);
  await assert.rejects(() => security({ action: 'approve', id: ra.id, access: 'work' }), /security 400/);
  await assert.rejects(() => security({ action: 'approve', id: ra.id, dot: 'nobody' }), /security 409 .*dot_taken/);
  assert.equal(await a.ask(), 'pending');
  assert.equal((await admin(signed)).status, 200);
  assert.equal((await admin(signed)).status, 403);
  assert.deepEqual((await look()).accept, { left: 0, requests: [] }, 'one connection each time');
  assert.equal(await again.ask(), 'denied');
  assert.equal((await again.submit('check')).status, 403);
  await assert.rejects(() => security({ action: 'approve', id: rb.id, dot: 'dot2' }), /security 409/);
  assert.equal(await a.ask(), 'approved');
  const offered = await accept();
  assert(!offered.free.includes('dot3'), 'an approved request reserves its label before the browser returns');
  const competing = await open();
  const [waitingAgain] = (await look()).accept.requests;
  assert.equal(waitingAgain.code,competing.code);
  await assert.rejects(security({action:'approve',id:waitingAgain.id,dot:'dot3'}),/409 .*dot_taken/);
  await security({action:'accept-close'});
  assert.deepEqual((await look(ra.id)).dot, { label: 'dot3', connected: false, subscribed: false }, 'allowed, but not signed in yet');
  for (const attempt of [() => a.submit('check', {}, { Cookie: again.cookie }), () => a.submit('check', { scope: 'offline_access' }),
    () => a.submit('check', { handle: again.handle }), () => a.submit('check', {}, { Origin: 'https://other.example.invalid' })])
    assert.equal((await attempt()).status, 403);
  const token = await a.token();
  assert.equal((await tool(token, 'mail_status')).label ?? 'dot3', 'dot3');
  const row = (await tool(root, 'mail_status')).dots.find(d => d.label === 'dot3');
  assert.deepEqual([row.connections, row.role], [1, 'workers']);
  assert.equal((await a.submit('check')).status, 403, 'an approval is used once');
  assert(refuses(await open()), 'closed again after one connection');
  console.log('PASS the label joins with the signed approval; the other request is denied');

  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  assert.deepEqual((await look(ra.id)).dot, { label: 'dot3', connected: true, subscribed: false });
  assert.equal((await look(rb.id)).dot,null,'a denied request cannot show a different connection as its own');
  const subscribe = await mcp(token, 'events/subscribe', { name: 'mail.received', arguments: { to: 'dot3' },
    delivery: { mode: 'webhook', url: 'http://127.0.0.1:' + receiver.address().port + '/', secret: 'whsec_' + randomBytes(32).toString('base64') } });
  assert.equal(subscribe.status, 200);
  assert.deepEqual((await look(ra.id)).dot, { label: 'dot3', connected: true, subscribed: true });
  console.log('PASS the window sees the connection and its subscription');

  await accept();
  const no = await open();
  await security({ action: 'deny', id: (await look()).accept.requests[0].id });
  assert.equal(await no.ask(), 'denied');
  assert.equal((await no.submit('check')).status, 403);
  assert((await look()).accept.left > 0, 'a refusal leaves the window open');
  // A label that is taken between showing it and allowing it.
  const late = await open(), { requests: [waiting] } = (await look()).accept;
  const rival = await open();
  await security({ action: 'accept-close' });
  assert.equal(await late.ask(), 'expired');
  assert.equal(await rival.ask(), 'expired');
  await assert.rejects(() => security({ action: 'approve', id: waiting.id, dot: 'dot2' }), /security 409/);
  assert(!(await accept()).free.includes('dot3') && (await accept()).free.includes('dot2'));
  const next = await open();
  const [last] = (await look()).accept.requests;
  await assert.rejects(() => security({ action: 'approve', id: last.id, dot: 'dot3' }), /security 409 .*dot_taken/);
  await security({ action: 'approve', id: last.id, dot: 'dot4' });
  await next.token();
  console.log('PASS denial, closing and a label that is taken');

  // A registered phone does the same with the PC off, and confirms with the password.
  const phone = trustedBrowser(f, origin);
  await phone.call('auth/password', { password });
  await phone.call('auth/trust', { action: 'request', name: 'Phone' });
  await security({ action: 'approve', id: (await security()).requests[0].id, access: 'approve' });
  await phone.call('auth/trust', { action: 'status' });
  await phone.call('session');
  assert((await phone.call('security', { action: 'accept' })).free.includes('dot2'));
  const fromPhone = await open();
  const { accept: seen } = await phone.call('security');
  assert.deepEqual(seen.requests.map(r => [r.code, r.app, r.verified, r.to]), [[fromPhone.code, '<b>ChatGPT</b>', false, '127.0.0.1']]);
  const [{ id: wanted }] = seen.requests;
  assert.equal((await phone.call('security', { action: 'approve', id: wanted, dot: 'dot2' }, 403)).error, 'confirm_required');
  assert.equal(await fromPhone.ask(), 'pending');
  await phone.call('security', { action: 'approve', id: wanted, access: 'work' }, 403);
  const allowed = await confirmWith(phone, password, 'security', { action: 'approve', id: wanted, dot: 'dot2' });
  assert.deepEqual(allowed.accept, { left: 0, requests: [] });
  await fromPhone.token();
  assert.deepEqual((await phone.call('security?request='+wanted)).dot, { label: 'dot2', connected: true, subscribed: false,
    instructions: texts['dot/START.md'], subscribe: texts['dot/SUBSCRIBE.md'] });
  console.log('PASS a registered phone opens the window, compares and allows');

  // Five wait at most; locking ends everything.
  await accept();
  const many = [];
  for (let i = 0; i < 5; i++) many.push(await open());
  const sixth = await open();
  assert.equal(sixth.status, 429);
  assert(!sixth.code);
  await security({ action: 'lock' });
  assert.equal(await many[0].ask(), 'expired');
  const locked = await open();
  assert(refuses(locked) && locked.html.includes('Remote access is locked'));
  await assert.rejects(accept, /security 409/);
  await security({ action: 'unlock' });
  assert.deepEqual((await look()).accept, { left: 0, requests: [] });
  assert.equal((await many[0].submit('check')).status, 403);
  console.log('PASS at most five wait, and a locked server accepts none');

  // Time that passes: moved in the store of the stopped server.
  const late5 = async query => {
    await f.stop();
    const dir = join(f.home, 'storage');
    for (const file of readdirSync(dir, { recursive: true }).filter(x => x.endsWith('.sqlite'))) {
      const db = new DatabaseSync(join(dir, file));
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='trust_requests'").get()) for (const q of query) db.prepare(q[0]).run(...q.slice(1));
      db.close();
    }
    await f.start({ test: true });
  };
  await accept();
  const slow = await open();
  const soon = Date.now() + 30000;
  await late5([["UPDATE console_meta SET v=? WHERE k='acceptUntil'", String(soon)], ["UPDATE trust_requests SET expires=? WHERE kind='window'", soon]]);
  security.at(f.base);
  assert((await look()).accept.left <= 30000);
  assert((await accept()).accept.left > 295000, 'the PC can start the time again');
  assert.equal((await look()).accept.requests.length, 1);
  await late5([["UPDATE console_meta SET v=? WHERE k='acceptUntil'", String(Date.now() - 1)], ["UPDATE trust_requests SET expires=? WHERE kind='window'", Date.now() - 1]]);
  security.at(f.base);
  assert.equal(await slow.ask(), 'expired');
  assert.deepEqual((await look()).accept, { left: 0, requests: [] });
  assert.equal((await slow.submit('check')).status, 403);
  assert(refuses(await open()), 'after five minutes it is closed');
  // An approval whose page never went on ends too.
  await accept();
  const gone = await open();
  await security({ action: 'approve', id: (await look()).accept.requests[0].id, dot: 'dot5' });
  await late5([["UPDATE trust_requests SET expires=? WHERE kind='window'", Date.now() - 1],
    ["UPDATE connector_reservations SET expires=? WHERE dot='dot5'", Date.now() - 1]]);
  security.at(f.base);
  assert((await accept()).free.includes('dot5'), 'an abandoned, expired approval releases its label');
  assert.equal(await gone.ask(), 'expired');
  assert.equal((await gone.submit('check')).status, 403);
  console.log('PASS time runs out for the window, a request and an unused approval; only the owner renews it');
} finally {
  receiver.close();
  await f.cleanup();
}
