// Real Worker, disposable owner and loopback OAuth client and callback only.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './server-fixture.mjs';
import { manager, takeOver } from './trust-fixture.mjs';
import { scoped } from './dot-call-fixture.mjs';
import { mcpRequest } from '../mcp-call.mjs';

const f = await fixture(), origin = 'https://console.example.invalid';
const fresh = () => randomBytes(32).toString('base64url');
const sha = (s, format = 'hex') => createHash('sha256').update(s).digest(format);
const password = fresh(), setup = fresh();
const redirect_uri = 'http://127.0.0.1:9999/cb';
const events = [];
const receiver = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const event = JSON.parse(body);
  events.push(event);
  res.end(JSON.stringify({ challenge: event.challenge }));
});
try {
  f.initDisposable(origin);
  await f.start({ test: true });
  const { PC_KEY: root } = JSON.parse(readFileSync(f.home + '/secrets.json'));
  const post = (path, body, headers = {}) => fetch(f.base + path, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const rpc = (key, method, params, headers) => {
    const request = mcpRequest(method, params);
    return fetch(f.base + '/mcp', { method: 'POST', headers: { ...request.headers, ...headers, Authorization: 'Bearer ' + key }, body: request.body });
  };
  const tool = async (key, name, args = {}) => {
    const res = await rpc(key, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200);
    const { result } = await res.json();
    assert(result && !result.isError, name);
    return result.structuredContent;
  };
  const register = async () => (await (await post('/oauth/register', {
    client_name: 'Fixture', redirect_uris:[redirect_uri], token_endpoint_auth_method:'none',
  })).json()).client_id;
  const client_id = await register();
  async function start(dot, client = client_id) {
    const verifier = fresh(), state = fresh();
    const params = { client_id: client, redirect_uri, resource: origin + '/mcp' };
    const query = new URLSearchParams({ ...params, scope:'mail', state, response_type:'code',
      code_challenge: sha(verifier, 'base64url'), code_challenge_method:'S256' });
    const page = await fetch(f.base + '/authorize?' + query);
    assert.equal(page.status, 200);
    const html = await page.text(), handle = html.match(/name="handle" value="([^"]+)"/)[1];
    const code = html.match(/<p class="code"[^>]*>(\d{3}) (\d{3})<\/p>/)?.slice(1).join('');
    const cookie = page.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const submit = (decision, extra = {}, headers = {}) => fetch(f.base + '/authorize', {
      method:'POST', redirect:'manual', headers:{ Origin:origin, Cookie:cookie, ...headers },
      body: new URLSearchParams({ handle, scope:'mail', decision, dot, ...extra }),
    });
    const exchange = async consent => {
      assert.equal(consent.status, 302);
      const location = new URL(consent.headers.get('location'));
      assert.equal(location.searchParams.get('state'), state);
      const res = await fetch(f.base + '/oauth/token', { method:'POST', body:new URLSearchParams({
        ...params, grant_type:'authorization_code', code:location.searchParams.get('code'), code_verifier:verifier,
      }) });
      assert.equal(res.status, 200);
      return res.json();
    };
    return { cookie, handle, code, exchange, submit, approve: () => submit('approve', {passphrase:password}) };
  }

  assert.equal((await post('/console/admin', { op:'setup', hash:sha(setup) }, {Authorization:'Bearer ' + root})).status, 200);
  assert.equal((await post('/console/api/auth/master/setup', {
    mode:'manual', token:setup, password, confirmation:password, saved:false,
  }, {Origin:origin})).status, 200);
  const first = await start('dot');
  const original = await first.exchange(await first.approve());
  const refresh = () => fetch(f.base + '/oauth/token', { method:'POST', body:new URLSearchParams({
    grant_type:'refresh_token', client_id, refresh_token:original.refresh_token,
  }) });
  // Another PC would find this server with its Dot connected by password. Made its own, the Dot stays and the password no longer opens.
  const late = await start('dot2');
  const security = manager(f.base, origin, root, await takeOver(f));
  assert.equal((await late.approve()).status, 403);
  {
    const row=(await tool(root,'mail_status')).dots.find(d=>d.label==='dot');
    assert.equal(row.role,'workers','a new connection starts on');
    const request={dot:'dot',role:'workers',roleRevision:row.roleRevision};
    const {management}=security.signed({op:'dot-role',...request});
    const writeRole=async input=>(await (await rpc(root,'tools/call',{name:'mail_admin',
      arguments:{action:'dot-role',...request,...input}})).json()).result;
    assert((await writeRole({})).isError);
    assert((await writeRole({management,role:'off'})).isError);
    assert.equal((await writeRole({management})).structuredContent.role,'workers');
    assert((await writeRole({management})).isError);
    assert.equal((await tool(original.access_token,'mail_status')).role,'workers');
    console.log('PASS trusted PC signature required and bound to Dot, role and revision');
  }
  assert.deepEqual((await security()).connectors.map(c => c.id), ['dot']);
  assert.equal((await tool(original.access_token, 'mail_status')).principal, 'cloud');
  console.log('PASS password-only consent on a server without a PC; its grants stay when a PC takes it over');

  await security({ action:'accept' });
  const a = await start('dot2'), b = await start('dot3', await register());
  assert.equal((await a.submit('check')).status, 403, 'not before the owner allowed it');
  assert.equal((await a.approve()).status, 403);
  const waiting = (await security()).accept.requests;
  assert.deepEqual(waiting.map(r => r.code), [a.code, b.code]);
  await security({ action:'approve', id:waiting[0].id, dot:'dot2' });
  for (const attempt of [
    () => a.submit('check', {}, {Origin:'https://other.example.invalid'}),
    () => a.submit('check', {}, {Cookie:b.cookie}),
    () => a.submit('check', {handle:b.handle}),
    () => a.submit('check', {scope:'offline_access'}),
    () => b.submit('check', {dot:'dot2'}),
  ]) assert.equal((await attempt()).status, 403);
  const results = await Promise.all([a.submit('check', {dot:'dot3'}), a.submit('check')]);
  assert.deepEqual(results.map(r=>r.status).sort(), [302,403]);
  const {access_token} = await a.exchange(results.find(r => r.status === 302));
  assert.equal((await tool(access_token,'mail_status')).principal, 'cloud');
  console.log('PASS one-use approval tied to browser, client, Dot, handle and scopes');

  await security({ action:'accept' });
  const denied = await start('dot3'), cancelled = await start('dot3', await register());
  const rows = (await security()).accept.requests;
  await security({ action:'deny', id:rows.find(r => r.code === denied.code).id });
  assert.notEqual((await denied.submit('check')).status, 302);
  assert.equal((await cancelled.submit('deny')).status, 302);
  assert.deepEqual((await security()).accept.requests, []);
  await security({ action:'accept-close' });
  console.log('PASS browser cancellation and denial cannot issue a grant');

  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const subscribe = await rpc(access_token, 'events/subscribe', {
    name: 'mail.received', arguments:{to:'dot2'}, delivery:{
      mode:'webhook',url:'http://127.0.0.1:' + receiver.address().port + '/callback',secret:'whsec_' + randomBytes(32).toString('base64'),
    },
  });
  assert.equal(subscribe.status, 200);
  assert.equal(events.length, 1);
  const workerId = randomBytes(8).toString('hex');
  const worker = 'mdg_' + workerId + '_' + fresh();
  await tool(root, 'mail_admin', { action:'room-register', job:'trust/worker' });
  await tool(root, 'mail_admin', { action:'key-issue', keyId:workerId, label:'review', rooms:['trust/worker'],
    tokenHash:sha(worker) });
  assert.equal((await tool(worker, 'mail_status')).principal, 'local');
  // A lead that starts a worker rings the Dot.
  const subject = sha('lead'), keyId = randomBytes(12).toString('hex'), lead = 'mdg_' + keyId + '_' + fresh();
  await tool(root, 'mail_admin', {action:'lead-lease', job:'trust/worker', subject, keyId, tokenHash:sha(lead)});
  const ring = async () => {
    const {result} = await (await rpc(lead, 'tools/call', {name:'mail_admin', arguments:{action:'dot-worker-spawn', dot:'dot2', job:'trust/worker',
      workers:[{effort:'low',count:1}], brief:scoped('x'), apply:true, request:randomUUID()}}, {'Madang-Session':subject})).json();
    return result.isError ? JSON.parse(result.content[0].text) : result.structuredContent;
  };
  // A Dot that is off may subscribe, but reads, waits and webhooks are refused. Then turn dot2 on again
  // (signed, as trust is enabled) so that the lock below meets a parked wait and a live delivery.
  const turn = async role => {
    const row = (await tool(root,'mail_status')).dots.find(d=>d.label==='dot2');
    const request = {dot:'dot2',role,roleRevision:row.roleRevision};
    const {management} = security.signed({op:'dot-role',...request});
    assert.equal((await tool(root,'mail_admin',{action:'dot-role',...request,management})).role, role);
  };
  await turn('off');
  for (const name of ['mail_read','mail_wait']) {
    const off = await (await rpc(access_token,'tools/call',{name,arguments:{for:'dot2',job:'trust/test',timeoutSeconds:1}})).json();
    assert.equal(JSON.parse(off.result.content[0].text).error, 'dot_role_off');
  }
  assert.equal((await ring()).error, 'dot_role_incompatible');
  assert.equal(events.length, 1);
  await turn('workers');
  const wait = rpc(access_token,'tools/call',{name:'mail_wait', arguments:{for:'dot2',job:'trust/test',timeoutSeconds:10}});
  await delay(150);
  await security({action:'lock'});
  const lockedRefresh = await refresh();
  assert.equal(lockedRefresh.status, 503);
  assert.equal((await lockedRefresh.json()).error, 'temporarily_unavailable');
  const parked = await wait;
  assert(parked.status === 403 || (await parked.json()).result?.isError);
  for (const key of [access_token,original.access_token]) assert.equal((await rpc(key,'tools/list',{})).status,403);
  assert.equal((await rpc(worker,'tools/list',{})).status,200);
  assert.equal((await ring()).error, 'dot_not_single');
  assert.equal(events.length, 1);
  await security({action:'unlock'});
  const refreshed=await refresh();
  assert.equal(refreshed.status, 200);
  assert.equal((await tool((await refreshed.json()).access_token,'mail_status')).role,'workers');
  assert.equal((await tool(worker,'mail_status')).principal, 'local');
  assert.equal((await tool(access_token,'mail_status')).principal, 'cloud');
  const {operations:[operation]} = await ring();
  for (let i = 0; i < 50 && events.length < 2; i++) await delay(100);
  assert.equal(events.length, 2);
  assert.deepEqual([events[1].data.id, events[1].data.to], [operation.controlId, 'dot2']);
  const row = (await tool(root,'mail_status')).dots.find(d=>d.label==='dot2');
  assert.equal(row.subscriptions,1);
  const args={dot:'dot2',roleRevision:row.roleRevision};
  const disconnect=async input=>(await (await rpc(root,'tools/call',{name:'mail_admin',
    arguments:{action:'dot-disconnect',...args,...input}})).json()).result;
  assert((await disconnect({})).isError);
  assert((await disconnect(security.signed({op:'dot-role',...args,role:'workers'}))).isError);
  assert.equal((await tool(access_token,'mail_status')).activeSubscriptions,1);
  const signed=security.signed({op:'dot-disconnect',...args});
  assert((await disconnect({...signed,dot:'dot'})).isError);
  assert.deepEqual((await disconnect(signed)).structuredContent,{dot:'dot2',disconnected:true});
  assert((await disconnect(signed)).isError);
  assert.equal((await rpc(access_token,'tools/list',{})).status,401);
  assert.equal((await ring()).error,'dot_not_single');
  assert.equal(events.length, 2);
  assert.equal((await tool(original.access_token,'mail_status')).principal,'cloud');
  console.log('PASS signed Dot disconnect binds the action and label and revokes the subscription');

  const after = await security({action:'disconnect', id:'dot'});
  assert.deepEqual(after.connectors, []);
  assert.equal((await rpc(original.access_token,'tools/list',{})).status,401);
  console.log('PASS lock stops active waits, MCP access and delivery, unlock preserves grants, disconnect isolates one Dot');

  await security({action:'accept'});
  const last = await start('dot3'), [asks] = (await security()).accept.requests;
  await security({action:'approve', id:asks.id, dot:'dot3'});
  const kept = await last.exchange(await last.submit('check'));
  assert.equal((await tool(kept.access_token,'mail_status')).label,'dot3');
  await security({action:'lock'});
  const locked = await tool(root,'mail_status'), [held] = locked.dots;
  assert.deepEqual([locked.cloudRevoked,locked.dots.length,held.label,held.connections,held.role], [true,1,'dot3',0,undefined]);
  const gone = {dot:'dot3',roleRevision:held.roleRevision};
  assert((await disconnect({...gone,management:undefined})).isError, 'its signature is needed as ever');
  assert.deepEqual((await disconnect({...gone,...security.signed({op:'dot-disconnect',...gone})})).structuredContent, {dot:'dot3',disconnected:true});
  assert.deepEqual((await tool(root,'mail_status')).dots, []);
  await security({action:'unlock'});
  assert.equal((await rpc(kept.access_token,'tools/list',{})).status,401);
  console.log('PASS a Dot can be deleted while the server is locked and does not come back with the unlock');
} finally {
  receiver.close();
  await f.cleanup();
}
