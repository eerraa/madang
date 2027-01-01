// Real Host controller, disposable Worker and OAuth grant. Route the test
// origin to loopback only, including the owner's signed management requests.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './server-fixture.mjs';
import { api, authorizeAt } from './server-client.mjs';
import { scoped } from './dot-call-fixture.mjs';
import { own } from './trust-fixture.mjs';

const f = await fixture();
const origin = 'https://roles.example.invalid';
const network = globalThis.fetch;
const random = () => randomBytes(32).toString('base64url');
let host, asked = '';
try {
  f.initDisposable(origin);
  await f.start({ test: true });
  const { PC_KEY: key } = JSON.parse(readFileSync(join(f.home, 'secrets.json')));
  const { send, tool } = api(f);
  const post = (path, body, headers = {}) =>
    send(path, JSON.stringify(body), { 'Content-Type': 'application/json', ...headers });
  const setup = random(), password = random();
  assert.equal((await post('/console/admin', { op: 'setup', hash: createHash('sha256').update(setup).digest('hex') },
    { Authorization: 'Bearer ' + key })).status, 200);
  assert.equal((await post('/console/api/auth/master/setup', {
    mode: 'manual', token: setup, password, confirmation: password, saved: false,
  }, { Origin: origin })).status, 200);
  const redirect = 'http://127.0.0.1:9999/cb';
  const { client_id } = (await post('/oauth/register', {
    client_name: 'Fixture', redirect_uris: [redirect], token_endpoint_auth_method: 'none',
  })).json();
  const cloud = await authorizeAt(origin)(send, client_id, redirect, password, 'dot');

  const dir = join(f.root, 'host');
  mkdirSync(dir);
  const { controller } = await import('../host/control.mjs');
  const { dotRoleErrors, dotDisconnectErrors } = await import('../host/dots.mjs');
  const { ownerKey } = await import('../host/owner-key.mjs');
  const { saveJSON } = await import('../host/platform.mjs');
  const device = { origin, token: random(), hostId: 'pc_000000000001' };
  saveJSON(join(dir, 'servers.json'), [{ ...device, key }]);
  saveJSON(join(dir, 'host.json'), { ...device, name: 'PC', roots: [], providers: [], permission: 'read', pcWorkspace: false, discoverGit: false,
    userProviders: false });
  globalThis.fetch = (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, origin);
    assert.ok(['/mcp', '/console/admin'].includes(u.pathname));
    assert.equal(options.redirect, 'error');
    if (String(options.body).includes('dot-worker-list')) asked = String(options.body);
    return network(f.base + u.pathname, options);
  };
  // The Dot was connected before this PC became the owner PC, and stays.
  await f.stop();
  own(f.home, ownerKey(dir));
  await f.start({ test: true });
  host = controller(dir);
  const read = async () => (await host.handle('dot-status', {})).dots.find(d => d.label === 'dot');
  // The answer tells what the server confirmed, and the list read after it says the same.
  const apply = async (current, role) => {
    const answer = await host.handle('dot-role', { origin, label: current.label, role, roleRevision: current.roleRevision }), now = await read();
    assert.deepEqual(answer, { origin, label: 'dot', role: now.role, roleRevision: now.roleRevision });
    return now;
  };
  // Madang 0.3: a Dot's role is binary. A new connection starts on.
  const initial = await read();
  assert.equal(initial.role, 'workers');
  const on = await apply(await apply(initial, 'off'), 'workers');
  assert.equal(on.role, 'workers');
  assert.equal((await tool(cloud, 'mail_status')).role, 'workers');
  assert.equal((await tool(cloud, 'mail_status', { guide: 'dot-workers' })).role, 'workers');
  const off = await apply(on, 'off');
  assert.equal(off.role, 'off');
  await assert.rejects(apply(on, 'workers'), { message: dotRoleErrors.rejected });
  for (const retired of ['ilson', 'shell', 'review', 'unset'])
    await assert.rejects(apply(off, retired), { message: dotRoleErrors.request });
  await f.stop();
  await f.start({ test: true });
  assert.deepEqual(await read(), off);
  const current = await apply(off, 'workers');
  assert.equal(current.role, 'workers');
  assert.equal((await tool(cloud, 'mail_status')).role, 'workers');
  console.log('PASS Host workers/off changes signed by this PC, stale and retired refusal, restart');
  assert.equal((await host.handle('status',{})).dotWorkersAvailable,true);
  for (const op of ['dot-seed-set','dot-seed-check','dot-seed-clear','dot-seed-discover','dot-seed-create'])
    await assert.rejects(host.handle(op,{origin,dot:'dot',seedPath:'/root/seed'}));
  const job='host/worker',keyId=randomBytes(12).toString('hex'),lead='mdg_'+keyId+'_'+random();
  await tool(key,'mail_admin',{action:'room-register',job});
  await tool(key,'mail_admin',{action:'lead-lease',job,keyId,tokenHash:createHash('sha256').update(lead).digest('hex'),
    subject:createHash('sha256').update('host').digest('hex')});
  await api(f,{'Madang-Session':createHash('sha256').update('host').digest('hex')}).tool(lead,'mail_admin',{action:'dot-worker-spawn',dot:'dot',job,
    workers:[{effort:'high',count:1}],brief:scoped('Read it.'),apply:true,request:crypto.randomUUID()});
  const listed=await host.handle('dot-workers',{origin});
  assert(!JSON.stringify(listed).match(/connectionId|roleRevision|keyId|controller|seed|Read it/));
  assert(!('roots' in listed) && !('discoveries' in listed));
  assert.match(asked,/"includeReasons":true/,'the owner reads why the Dot refused');
  const [worker,...more]=listed.workers;
  assert.deepEqual([more,worker.job,worker.controlledBy],[[],job,'lead']);
  // Whom it ends with it has to be what was shown: '' for nobody.
  const end=expectedEnds=>host.handle('dot-worker-retire',{origin,worker:worker.id,expectedState:worker.state,expectedOpId:worker.activeOpId,expectedEnds,force:true});
  assert.deepEqual(await end('others'),{ok:false,error:'worker_changed'});
  assert.equal((await host.handle('dot-workers',{origin})).workers.length,1,'nobody ended');
  const stopped=await end('');
  assert.deepEqual([stopped.workers[0].id,stopped.workers[0].state],[worker.id,'retired']);
  assert.deepEqual((await host.handle('dot-workers',{origin})).workers,[]);
  // Who looks at a result: read as it is, signed when changed.
  const look=to=>host.handle('dot-look',{origin,dot:'dot',...(to&&{look:to})}),looks=to=>({ok:true,dot:'dot',look:to});
  assert.deepEqual([await look(),await look('off'),await look()],[looks('new'),looks('off'),looks('off')]);
  await assert.rejects(tool(key,'mail_admin',{action:'dot-look',dot:'dot',look:'new'}));
  assert.deepEqual([await look(),(await read()).dotLook],[looks('off'),'off']);
  assert.deepEqual(await look('new'),looks('new'));
  console.log('PASS Host lists and ends workers, and reads and signs who looks at a result');
  const disconnect = ({ label, roleRevision }) => host.handle('dot-disconnect', { origin, label, roleRevision });
  await assert.rejects(disconnect(off), { message: dotDisconnectErrors.stale });
  assert.deepEqual(await read(), current);
  assert.deepEqual(await disconnect(current), { origin, label: 'dot', disconnected: true });
  assert.equal(await read(), undefined, 'a Dot that was deleted has no row');
  console.log('PASS owner Host signs the deletion, rejects an old confirmation and no longer lists the Dot');
} finally {
  globalThis.fetch = network;
  try { await host?.stop(); } finally { await f.cleanup(); }
}
