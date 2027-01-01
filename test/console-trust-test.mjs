// Full worker with disposable owner and browser keys. No real account or files.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fixture } from './server-fixture.mjs';
import { softwarePasskey } from './console-authenticator.mjs';
import { confirmWith, manager, own, trustedBrowser } from './trust-fixture.mjs';
import { kvFixture } from './kv-fixture.mjs';
import { mcpRequest } from '../mcp-call.mjs';

const f = await fixture();
const origin = 'https://console.example.invalid';
const fresh = (n = 32) => randomBytes(n).toString('base64url');
const hash = (s) => createHash('sha256').update(s).digest('hex');
const browser = () => trustedBrowser(f,origin);
try {
  f.initDisposable(origin);
  const keys = own(f.home);
  const meter=kvFixture();
  await f.start({ test: true,preload:meter.preload });
  const root = JSON.parse(readFileSync(f.home + '/secrets.json')).PC_KEY;
  const security = manager(f.base, origin, root, keys);
  const admin = (body) =>
    fetch(f.base + '/console/admin', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + root, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const mailAdmin = args => {
    const { headers, body } = mcpRequest('tools/call', { name: 'mail_admin', arguments: args });
    return fetch(f.base + '/mcp', { method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + root }, body });
  };
  const b = browser(),
    token = fresh(),
    password = fresh();
  // A server of a PC belongs to it from its first start. Only that PC sets the password.
  assert.deepEqual(await (await admin({ op: 'owner-state' })).json(), { ok: true, configured: false, owned: true, locked: false });
  await b.call('auth/password', { password }, 409);
  await security({ action: 'recover', password, confirmation: password });
  await b.call('rooms', null, 401);
  assert.equal((await admin({ op: 'setup', hash: hash(token) })).status, 403);
  assert.equal((await admin({ op: 'revoke' })).status, 403);
  await assert.rejects(manager(f.base, origin, root)({ action: 'unlock' }), /403/);
  const read = security.signed({});
  assert.equal((await admin(read)).status, 200);
  assert.equal((await admin(read)).status, 403);
  console.log('PASS owner key from the first start, replay prevention, password from the PC only');
  const enroll = async (client, access) => {
    await client.call('auth/password', { password });
    assert.equal((await client.call('session', null, 403)).error, 'device_pending');
    await client.call('rooms', null, 403);
    await client.call('auth/register/options', { password }, 401);
    const request = await client.call('auth/trust', { action: 'request', name: 'test browser' });
    assert.match(request.code, /^\d{6}$/);
    const row = (await security()).requests.find((v) => v.code === request.code);
    if (!access) {
      await security({ action: 'deny', id: row.id });
      assert.equal((await client.call('auth/trust', { action: 'status' })).state, 'denied');
      await client.call('rooms', null, 403);
      return;
    }
    await security({ action: 'approve', id: row.id, access });
    assert.equal((await client.call('auth/trust', { action: 'status' })).state, 'approved');
    const signedIn = await client.call('session'), year = 365 * 86400000;
    assert.equal(signedIn.access, access);
    assert(Math.abs(signedIn.expiresAt - Date.now() - year) < 60000, 'a registered browser stays signed in for a year at most');
    await client.call('rooms');
  };
  await enroll(browser(), null);
  await enroll(b, 'view');
  await b.call('history', null, 403);
  await b.call('history-room?job=demo', null, 403);
  await b.call('actions', {}, 403);
  await b.call('auth/register/options', { password }, 403);
  const work = browser();
  await enroll(work, 'work');
  await work.call('history', null, 403);
  await work.call('history-manage', {action:'create',job:'forbidden'}, 403);
  await work.call('approval', {}, 403);
  await work.call('pair', { hostId: 'desktop', code: '12345678' }, 403);
  const full = browser();
  await enroll(full, 'approve');
  assert.deepEqual((await full.call('history')).rooms,[]);
  for (const limited of [b, work]) {
    await limited.call('security', null, 403);
    await limited.call('security', { action: 'accept' }, 403);
    await limited.call('auth/confirm/password', { password, digest: hash('x') }, 403);
  }
  await full.call('auth/master/change', {}, 403);
  await full.call('auth/mobile/new', {}, 404);
  const request = full.signed('rooms');
  assert.equal((await fetch(request.clone())).status, 200);
  assert.equal((await fetch(request.clone())).status, 403);
  const hostPoll=full.signed('hosts');
  assert.equal((await fetch(hostPoll.clone())).status,200);
  assert.equal((await fetch(hostPoll.clone())).status,403);
  const race=full.signed('rooms');
  assert.deepEqual((await Promise.all([fetch(race.clone()),fetch(race.clone())])).map(r=>r.status).sort(),[200,403]);
  await meter.counts(f);
  for(let n=0;n<10;n++)await full.call('rooms');
  const polls=await meter.counts(f);
  assert.equal(polls.rowsWritten,10);
  assert.equal(polls.list,0);
  for(let n=0;n<10;n++)await security();
  const settings=await meter.counts(f);
  assert.equal(settings.rowsWritten,10);
  assert.equal(settings.list,0);
  const status=security.signed({});
  assert.deepEqual((await Promise.all([admin(status),admin(status)])).map(r=>r.status).sort(),[200,403]);
  // What was used once stays used after a restart.
  await f.stop();
  await f.start({test:true,preload:meter.preload});
  assert.equal((await fetch(request)).status,403,'signed poll');
  assert.equal((await fetch(hostPoll)).status,403,'host list');
  assert.equal((await admin(status)).status,403,'settings poll');
  const other = browser();
  other.cookie = full.cookie;
  await other.call('rooms', null, 401);
  await full.call('rooms');
  console.log('PASS enrollment, denial, access limits, signed session binding and replay prevention');
  const reader = browser();
  await enroll(reader, 'read');
  const hostId = 'desktop',
    hostToken = fresh(),
    projectId = 'demo';
  const pc = async (path, body, status = 200) => {
    const r = await fetch(f.base + '/device/v1/' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + hostToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, status, path);
    return r.json();
  };
  assert.equal((await admin({ op: 'host', hostId, name: 'PC', hash: hash(hostToken) })).status, 200);
  const catalog = {
    hostId,
    name: 'PC',
    projects: [{ id: projectId, name: 'Demo' }],
    permission: 'read',
    providers: [
      {
        id: 'agent',
        name: 'Agent',
        host: 'codex',
        available: true,
        model: 'm',
        models: ['m'],
        effort: 'high',
        efforts: ['high'],
      },
    ],
  };
  await pc('sync', { hostId, catalog });
  const { job } = await full.call('project', { hostId, projectId });
  const target = (await pc('sync', { hostId })).rooms[0].bindings[0].id;
  {
    const make = {hostId,projectId,roomName:'Temporary',requestId:crypto.randomUUID()};
    const {job:extra} = await full.call('project',make);
    const manage = (action,params={},status=200) => full.call('room-manage',{action,job:extra,...params},status);
    const project = (action,params={},status=200) => full.call('project-manage',{action,hostId,projectId,...params},status);
    const edit = async (action,params={},status=200) => {
      const {name,revision} = await project('inspect');
      return project(action,{expectedName:name,revision,...params},status);
    };
    const closed = 'rooms?state=closed&hostId='+hostId+'&projectId='+projectId;
    for (const limited of [b,reader,work]) {
      await limited.call('project-manage',{action:'inspect',hostId,projectId},403);
      await limited.call('project',{hostId,projectId,restore:true},403);
      await limited.call(closed,null,403);
      await limited.call('room-manage',{action:'inspect',job:extra},403);
      await limited.call('room-manage',{action:'close',job:extra,expectedName:'Temporary',revision:0,force:true},403);
    }
    assert.equal((await manage('close',{job,expectedName:'Default room',revision:0,force:true},403)).error,'room_default');
    await manage('delete',{job,expectedName:'Default room',revision:0,expectedState:'open'},403);
    const stale = await project('inspect');
    const cliClose = async (job,force=true) => {
      const response = await mailAdmin({action:'room-close',job,force});
      const text = await response.text();
      return JSON.parse(text.startsWith('data:') ? text.slice(5) : text).result;
    };
    const protectedRoom = await cliClose(job);
    assert.ok(protectedRoom.isError);
    assert.match(JSON.stringify(protectedRoom),/default project room/);
    await manage('inspect',{force:true},400);
    const initial = await manage('inspect');
    assert.equal(initial.defaultJob,job);
    assert.equal(initial.state,'open');
    const expectedName = 'Renamed';
    await manage('rename',{expectedName:initial.roomName,name:'기본 방'},409);
    await manage('rename',{expectedName:initial.roomName,name:'Default   Room'},409);
    await manage('rename',{expectedName:initial.roomName,name:' '},400);
    assert.equal((await manage('rename',{expectedName:initial.roomName,name:expectedName})).roomName,expectedName);
    assert.equal((await manage('close',{expectedName:initial.roomName,revision:0},409)).error,'room_changed');
    const room = () => full.call('room?job='+extra);
    const worker = (await room()).targets.find(t=>t.providerId==='agent').id;
    const send = async body => {
      const s = await room();
      const {receipt} = await full.call('actions',{op:'send',job:extra,body,requestId:crypto.randomUUID(),
        expectedRevision:s.revision,permission:s.permission,targetIds:[worker]});
      return receipt.sent[0];
    };
    const id = await send('Test active work');
    const close = (revision,force,status=409) => manage('close',{expectedName,revision,force},status);
    assert.equal((await close(initial.revision,true)).error,'room_changed');
    const queued = await manage('inspect');
    await project('delete',{expectedName:stale.name,revision:stale.revision,force:true},409);
    assert.equal((await edit('delete',{},409)).error,'project_pending');
    assert.equal((await edit('close',{},409)).error,'project_pending');
    const remove = (info,expectedState,status,force=false) => manage('delete',
      {expectedName,expectedState,revision:info.revision,force},status);
    assert.equal((await remove(queued,'open',409)).error,'room_pending');
    assert.equal(queued.instructions,1);
    assert.match(JSON.stringify(await cliClose(extra,false)),/Test active work|instructions/);
    assert.equal((await close(queued.revision,false)).error,'room_pending');
    await pc('claim',{job:extra,labels:[worker]});
    await pc('events',{job:extra,id,state:'started'});
    const running = await manage('inspect');
    assert.equal(running.active,1);
    assert.equal((await remove(running,'open',409,true)).error,'room_active');
    for (const action of ['close','delete']) assert.equal((await edit(action,{force:true},409)).error,'project_active');
    assert.equal((await close(running.revision,true)).error,'room_active');
    assert.match(JSON.stringify(await cliClose(extra)),/running PC task/);
    await pc('events',{job:extra,id,state:'DONE',body:'Saved result'});
    await send('Cancel this pending task');
    assert.equal((await close((await manage('inspect')).revision,true,200)).state,'closed');
    assert.ok(!(await full.call('rooms')).rooms.some(r=>r.job===extra));
    const archived = (await full.call(closed)).rooms;
    assert.deepEqual(archived.map(r=>r.roomName),[expectedName]);
    assert.equal(archived[0].job,extra);
    await full.call('project',{...make,requestId:crypto.randomUUID(),roomName:'renamed'},409);
    await manage('reopen',{expectedName:'Old name'},409);
    assert.equal((await manage('reopen',{expectedName})).state,'open');
    assert.deepEqual((await full.call(closed)).rooms,[]);
    assert.deepEqual((await pc('claim',{job:extra,labels:[worker]})).tasks,[]);
    assert.ok((await room()).messages.some(m=>m.body==='Saved result'));
    const reopened = await manage('inspect');
    assert.equal(reopened.instructions,0);
    await close(reopened.revision,false,200);
    const other = await full.call('project',{...make,roomName:'Other',requestId:crypto.randomUUID()});
    const host = async () => (await full.call('hosts')).hosts.find(h=>h.hostId===hostId);
    await edit('rename',{name:'New display'});
    assert.equal((await host()).projects[0].name,'New display');
    await edit('close');
    await pc('sync',{hostId,catalog:{...catalog,name:'New PC'}});
    assert.deepEqual((await host()).closedProjects,[{id:projectId,name:'New display'}]);
    assert.equal((await host()).projects.length,0);
    assert.equal((await pc('sync',{hostId})).rooms.length,0);
    assert.equal((await full.call('project',{hostId,projectId},409)).error,'project_closed');
    await manage('reopen',{expectedName},404);
    await edit('reopen');
    assert.deepEqual((await full.call(closed)).rooms.map(r=>r.job),[extra]);
    assert.deepEqual((await pc('sync',{hostId})).rooms.map(r=>r.job).sort(),[job,other.job].sort());
    assert.equal((await remove(reopened,'open',409)).error,'room_changed');
    assert.equal((await remove(reopened,'closed',200)).state,'deleted');
    await manage('inspect',{},404);
    assert.deepEqual((await full.call(closed)).rooms,[]);
    await manage('delete',{job:other.job,expectedName:'Other',expectedState:'open',revision:0});
    const ref = {hostId,projectId:'second'};
    const catalog2 = {...catalog,projects:[...catalog.projects,{id:ref.projectId,name:'Test 2'}]};
    await pc('sync',{hostId,catalog:catalog2});
    await edit('rename',{name:'test 2'},409);
    const changeSecond = async action => {
      const {name,revision} = await project('inspect',ref);
      return project(action,{...ref,expectedName:name,revision});
    };
    await changeSecond('close');
    await changeSecond('reopen');
    const temp = await full.call('project',ref);
    const child = await full.call('project',{...ref,roomName:'Test',requestId:crypto.randomUUID()});
    await changeSecond('close');
    await changeSecond('delete');
    await pc('sync',{hostId,catalog});
    await pc('sync',{hostId,catalog:catalog2});
    assert.deepEqual((await host()).excludedProjects,[catalog2.projects[1]]);
    assert.equal((await full.call('project',ref,409)).error,'project_deleted');
    const restored = await full.call('project',{...ref,restore:true});
    assert.notEqual(restored.job,temp.job);
    assert.deepEqual((await full.call('room?job='+restored.job)).messages,[]);
    assert.equal((await project('inspect',ref)).rooms,1);
    await manage('inspect',{job:child.job},404);
    await changeSecond('delete');
    await pc('sync',{hostId,catalog});
    console.log('PASS project lifecycle, snapshot checks, permanent deletion, suppression and fresh re-add');
    assert.ok((await full.call('rooms')).rooms.some(r=>r.job===job));
    console.log('PASS named room lifecycle, access, default protection, conflicts, pending and running work, history');
  }
  const create = {hostId, parentId:projectId, name:'새 작업', requestId:crypto.randomUUID()};
  for (const limited of [b, reader, work]) await limited.call('new-folder', create, 403);
  for (const name of ['..', '../x', 'A/B', 'nul.txt', 'x.', 'c:foo', '.git', 'a\\b']) {
    await full.call('new-folder', {...create,name}, 400);
  }
  assert.equal((await pc('sync', {hostId})).createFolder, undefined);
  assert.equal((await full.call('new-folder',create)).pending, true);
  const pendingFolder = (await pc('sync',{hostId})).createFolder;
  assert.equal(pendingFolder.requestId,create.requestId);
  assert.equal(pendingFolder.parentId,projectId);
  assert.equal(pendingFolder.name,create.name);
  const folder = {id:'child',name:create.name};
  await pc('sync',{hostId,createdFolder:{requestId:create.requestId,folder}});
  assert.deepEqual((await full.call('new-folder',create)).folder,folder);
  assert.deepEqual((await full.call('new-folder',create)).folder,folder);
  assert.equal((await pc('sync',{hostId})).createFolder,undefined);
  const named = await full.call('project',{hostId,projectId:folder.id,roomName:'Design',requestId:crypto.randomUUID()});
  assert.equal((await full.call('room?job='+named.job)).projectId,folder.id);
  console.log('PASS trusted owner creates a project folder once and opens a named room');
  {
    const sessionRoom = () => full.call('room?job='+named.job);
    const worker = (await sessionRoom()).targets.find(t=>t.providerId==='agent').id;
    const submit = async (op,body,relatedId) => {
      const snapshot=await sessionRoom();
      const {receipt}=await full.call('actions',{job:named.job,op,body,relatedId,requestId:crypto.randomUUID(),
        expectedRevision:snapshot.revision,permission:snapshot.permission,targetIds:op==='send'?[worker]:[]});
      return receipt.sent[0];
    };
    const root=await submit('send','Keep this context. '.repeat(10));
    const complete=async id=>{
      const {tasks}=await pc('claim',{job:named.job,labels:[worker]});
      assert.equal(tasks[0].instruction,root);
      assert.equal(tasks[0].resume,id!==root);
      await pc('events',{job:named.job,id,state:'started'});
      await pc('events',{job:named.job,id,state:'DONE',body:'OK',usage:{input:60,cached:40,output:10}});
    };
    await complete(root);
    // Accept the result so the root is no longer pending and can leave the 200-message page.
    const doneMsg=(await sessionRoom()).messages.find(m=>m.replyTo===root && m.kind==='DONE');
    await submit('accept','',doneMsg.id);
    let {revision,permission}=await sessionRoom();
    for (let i=0;i<201;i++) {
      await full.call('actions',{job:named.job,op:'note',body:'Note '+i,requestId:crypto.randomUUID(),
        expectedRevision:revision++,permission,targetIds:[]});
    }
    const snapshot=await sessionRoom();
    // It is older than the page, which holds it only as the last thing the owner asked for. Its result is not there.
    assert.deepEqual([snapshot.messages.length,snapshot.messages[0].id,snapshot.oldest===snapshot.messages[1].id],[201,root,true]);
    assert(!snapshot.messages.some(m=>m.id===doneMsg.id));
    assert.equal(snapshot.threads[0].id,root);
    assert.equal(snapshot.threads[0].body.length,140);
    assert.equal(snapshot.threads[0].usage.cached,40);
    assert(snapshot.threads[0].actions.includes('resume'));
    const again=await submit('resume','Continue.',root);
    await complete(again);
    assert.equal((await sessionRoom()).threads[0].turns,2);
    assert.deepEqual((await full.call('room?job='+job)).threads,[]);
    console.log('PASS independent room sessions and native continuation beyond the 200-message history page');
    const ref = {hostId,projectId:folder.id};
    const details = await full.call('project-manage',{...ref,action:'inspect'});
    await full.call('project-manage',{...ref,action:'delete',expectedName:folder.name,revision:details.revision});
    assert.ok(!(await pc('sync',{hostId})).folderProjects?.some(p=>p.id===folder.id));
    const host = (await full.call('hosts')).hosts.find(h=>h.hostId===hostId);
    assert.ok(!host.excludedProjects?.some(p=>p.id===folder.id));
    await full.call('folders',{hostId});
    const {folderRequest} = await pc('sync',{hostId});
    await pc('sync',{hostId,folderReply:{requestId:folderRequest.requestId,folders:[folder],truncated:false}});
    await full.call('project',ref,409);
    const freshProject = await full.call('project',{...ref,restore:true});
    assert.notEqual(freshProject.job,details.defaultJob);
    assert.deepEqual((await full.call('room?job='+freshProject.job)).threads,[]);
    console.log('PASS delete a pinned folder project with history and explicitly reselect the folder');
  }
  const room = () => full.call('room?job=' + job);
  const permit = permission => pc('sync', { hostId, catalog: { ...catalog, permission } });
  const send = async (client) => {
    const { revision, permission } = await room();
    const task = await client.call('actions', {
      job,
      op: 'send',
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      permission,
      body: 'Describe project.',
      targetIds: [target],
    });
    return task.receipt.sent[0];
  };
  await permit('full');
  await send(reader);
  const claim = await pc('claim', { job, labels: [target] });
  assert.equal(claim.tasks[0].mode, 'read');
  {
    // The PC holds one active task per agent. Finish each claimed task so the next one is claimable.
    const finish = async (id) => {
      await pc('events', { job, id, state: 'started' });
      await pc('events', { job, id, state: 'DONE', body: 'OK' });
    };
    await finish(claim.tasks[0].id);
    const claimMode = async () => {
      const id = await send(full);
      const { tasks } = await pc('claim', { job, labels: [target] });
      for (const t of tasks) await finish(t.id);
      assert.deepEqual(tasks.map((t) => t.id), [id]);
      return tasks[0].mode;
    };
    assert.equal(await claimMode(), 'develop');

    await permit('agent');
    const state = await room();
    await work.call('actions', {job,op:'send',requestId:crypto.randomUUID(),expectedRevision:state.revision,
      permission:state.permission,body:'No access',targetIds:[target]},403);
    const readId = await send(reader);
    assert.equal((await pc('claim',{job,labels:[target]})).tasks[0].mode,'read');
    await finish(readId);
    const native = await send(full);
    assert.equal((await pc('claim',{job,labels:[target]})).tasks[0].mode,'agent');
    await pc('events',{job,id:native,state:'started'});
    for (const command of ['one','two']) {
      const ref = {job,id:native,digest:hash(command)};
      const proposal = {...ref,kind:'tool',summary:'Example '+command};
      assert.equal((await pc('propose',proposal)).state,'pending');
      await work.call('approval',{...ref,decision:'approve'},403);
      await full.call('approval',{...ref,decision:'approve'});
      assert.equal((await pc('decision',ref)).state,'approved');
      assert.equal((await pc('decision',ref)).state,'cancelled');
      assert.equal((await pc('propose',proposal)).state,'cancelled');
    }
    await pc('events',{job,id:native,state:'DONE',body:'OK'});
    await work.call('folders',{hostId});
    await permit('access');
    // Its list goes over every drive.
    for (const client of [work,reader]) await client.call('folders',{hostId},403);
    await full.call('folders',{hostId});
    const changed = await room();
    await full.call('actions', {job,op:'resume',relatedId:native,requestId:crypto.randomUUID(),
      expectedRevision:changed.revision,permission:changed.permission,body:'Continue',targetIds:[]},409);
    assert.equal(await claimMode(),'access');
    const active = await send(full);
    await pc('claim',{job,labels:[target]});
    await pc('events',{job,id:active,state:'started'});
    await permit('full');
    assert.ok((await pc('sync',{hostId})).cancelled.includes(active));
    await pc('events',{job,id:active,state:'started'},409);
    await pc('propose',{job,id:active,digest:hash('late'),kind:'tool',summary:'Late proposal'},409);
    const saved = {job,id:active,state:'DONE',body:'Finished on PC before its permission changed.'};
    await pc('events',saved);
    await pc('events',saved); // A lost acknowledgment resends the same journal entry.
    await pc('events',{...saved,state:'BLOCKED'},409);
    await pc('events',{...saved,body:'Different final'},409);
    assert.equal((await room()).messages.filter(m=>m.replyTo===active && m.kind==='DONE' && m.body===saved.body).length,1);
    await permit('agent');
    const stopped = await send(full);
    await pc('claim',{job,labels:[target]});
    await pc('events',{job,id:stopped,state:'started'});
    await permit('full');
    const interrupted = {job,id:stopped,state:'BLOCKED',body:'Stopped on PC before delivery.'};
    await pc('events',interrupted);
    await pc('events',interrupted);
    assert.equal((await room()).messages.filter(m=>m.replyTo===stopped && m.kind==='BLOCKED' && m.body===interrupted.body).length,1);
    console.log('PASS native mode ceiling, trusted browser, one-time approvals and downgrade without lost or duplicated finals');

    // A lead's room: only a device that may approve sees it and connects it. It has the permission of the PC it is on.
    const cli = 'lead/plan', at = 'room?job=' + encodeURIComponent(cli), connect = { action: 'connect', job: cli, hostId, projectId: (await room()).projectId, name: 'Plan' };
    await mailAdmin({ action: 'room-register', job: cli });
    const listed = async client => (await client.call('rooms')).rooms.some(r => r.job === cli);
    assert.deepEqual([await listed(full), await listed(work), await listed(reader)], [true, false, false]);
    for (const client of [work, reader]) {
      await client.call(at, null, 403);
      await client.call('room-manage', connect, 403);
    }
    assert.equal((await full.call(at)).permission, null);
    await full.call('room-manage', connect);
    assert.equal((await full.call(at)).permission, 'full');
    assert.equal(await listed(work), true, 'a project’s room like any other');
    await full.call('room-manage', { action: 'disconnect', job: cli });
    assert.deepEqual([(await full.call(at)).permission, await listed(work)], [null, false]);
    await mailAdmin({ action: 'room-close', job: cli });
    console.log('PASS who sees and connects the room of a lead');
  }
  {
    // Browsers and Dots: what the PC does, a device with approve access does too.
    const look = () => full.call('security');
    const first = await look();
    assert.deepEqual(Object.keys(first).sort(), ['accept', 'confirm', 'devices', 'ok', 'requests']);
    assert.equal(first.confirm, 'password');
    assert.deepEqual(first.accept, { left: 0, requests: [] });
    assert.deepEqual(first.devices.filter(d => d.self).map(d => d.access), ['approve']);
    assert.equal((await full.call('security?dot=dot3')).dot, undefined, 'a name alone is not a completion receipt');
    assert.equal((await full.call('security?request='+crypto.randomUUID())).dot, undefined, 'unknown request');
    await full.call('security', { action: 'lock' }, 400);
    await full.call('security', { action: 'invite', hash: hash('x') }, 400);
    await full.call('security', { action: 'recover', password: fresh(), confirmation: '' }, 400);

    const ask = async () => {
      const guest = browser();
      await guest.call('auth/password', { password });
      const { code } = await guest.call('auth/trust', { action: 'request', name: 'New phone' });
      assert.equal((await full.call('rooms')).waiting, 1);
      assert.equal((await work.call('rooms')).waiting, undefined);
      return { guest, row: (await look()).requests.find(r => r.code === code) };
    };
    const { guest, row } = await ask();
    const allow = { action: 'approve', id: row.id, access: 'approve' };
    const digestOf = input => hash('/console/api/security\n' + JSON.stringify(input));
    assert.deepEqual(await full.call('security', allow, 403), { error: 'confirm_required', confirm: 'password' });
    assert.equal((await full.call('auth/confirm/password', { password: 'wrong', digest: digestOf(allow) }, 401)).error, 'credentials');
    await full.call('security', allow, 403);
    // A confirmation is for one request, one time, for half a minute.
    await full.call('auth/confirm/password', { password, digest: digestOf({ ...allow, access: 'view' }) });
    await full.call('security', allow, 403);
    await full.call('auth/confirm/password', { password, digest: digestOf(allow) });
    await full.call('security', { ...allow, id: 'other' }, 403);
    const done = await full.call('security', allow);
    assert(done.devices.some(d => d.name === 'New phone' && !d.self));
    assert.equal((await guest.call('auth/trust', { action: 'status' })).state, 'approved');
    await guest.call('rooms');
    await full.call('security', allow, 403);
    assert.equal((await full.call('rooms')).waiting, 0);
    // Taking away needs none, and it ends the sessions there.
    const added = done.devices.find(d => d.name === 'New phone');
    await full.call('security', { action: 'remove', id: added.id });
    await guest.call('rooms', null, 401);
    const other = await ask();
    await full.call('security', { action: 'deny', id: other.row.id });
    assert.equal((await other.guest.call('auth/trust', { action: 'status' })).state, 'denied');

    const open = await full.call('security', { action: 'accept' });
    assert(open.accept.left > 290000 && open.free[0] === 'dot1');
    assert((await security()).accept.left > 0, 'the PC sees the same window');
    assert.equal((await full.call('security', { action: 'accept-close' })).accept.left, 0);
    console.log('PASS a registered device lets in browsers with a confirmation, removes and denies without one, and opens the window');
  }
  {
    // The link of "Open the work console" registers the browser it opens in, once.
    const guest = browser(), late = browser(), invite = fresh();
    await security({ action: 'invite', hash: hash(invite) });
    await guest.call('auth/password', { password });
    assert.equal((await guest.call('auth/trust', { action: 'request', name: 'This PC', invite: fresh() })).state, 'pending');
    assert.deepEqual(await guest.call('auth/trust', { action: 'request', name: 'This PC', invite }), { state: 'approved' });
    assert.equal((await guest.call('session')).access, 'approve');
    await late.call('auth/password', { password });
    assert.equal((await late.call('auth/trust', { action: 'request', name: 'Again', invite })).state, 'pending');
    const view = await security();
    await security({ action: 'deny', id: view.requests[0].id });
    await security({ action: 'remove', id: view.devices.find(d => d.name === 'This PC').id });
    console.log('PASS the link of the settings program registers one browser');
  }
  const key = softwarePasskey(origin);
  const reg = await full.call('auth/register/options', { password });
  await full.call('auth/register/verify', { flow: reg.flow, response: key.register(reg.options) });
  await full.call('session');
  {
    // With a passkey either way confirms; with "passkey for approvals" only the passkey does.
    const wide = async () => {
      const guest = browser();
      await guest.call('auth/password', { password });
      const { code } = await guest.call('auth/trust', { action: 'request', name: 'Spare' });
      return { action: 'approve', id: (await full.call('security')).requests.find(r => r.code === code).id, access: 'view' };
    };
    const byPasskey = async input => {
      const { confirm } = await full.call('security', input, 403);
      const digest = hash('/console/api/security\n' + JSON.stringify(input));
      const { flow, options } = await full.call('auth/confirm/options', { digest });
      await full.call('auth/confirm/verify', { flow, response: key.login(options) });
      await full.call('security', input);
      return confirm;
    };
    assert.equal(await byPasskey(await wide()), 'either');
    await confirmWith(full, password, 'security', await wide());
    await security({ action: 'require-passkey' });
    const input = await wide();
    assert.equal((await full.call('auth/confirm/password', { password, digest: hash('x') }, 403)).error, 'passkey_required');
    assert.equal(await byPasskey(input), 'passkey');
    for (const { id } of (await security()).devices.filter(d => d.name === 'Spare')) await security({ action: 'remove', id });
    console.log('PASS confirmation with a passkey');
  }
  await permit('ask-read');
  const id = await send(work);
  const { digest } = (await room()).approvals.find((a) => a.id === id);
  const grant = { id, digest, job, decision: 'approve' };
  assert.equal((await full.call('approval', grant, 403)).error, 'passkey_required');
  const opts = await full.call('auth/approval/options', grant);
  await full.call('auth/approval/verify', { flow: opts.flow, response: key.login(opts.options) });
  await full.call('approval', grant);
  await full.call('approval', grant, 403);
  const freshBrowser = browser(),
    opt = await freshBrowser.call('auth/login/options', {});
  await freshBrowser.call('auth/login/verify', { flow: opt.flow, response: key.login(opt.options) });
  assert.equal((await freshBrowser.call('session', null, 403)).error, 'device_pending');
  console.log('PASS one-off WebAuthn approval and mandatory enrollment with passkey');
  const view = (await security()).devices.find((d) => d.access === 'view');
  await security({ action: 'remove', id: view.id });
  await b.call('rooms', null, 401);
  await full.call('rooms');
  const abandoned = {...create,name:'abandoned',requestId:crypto.randomUUID()};
  assert.equal((await full.call('new-folder',abandoned)).pending,true);
  await security({ action: 'logout-all' });
  assert.equal((await pc('sync',{hostId})).createFolder,undefined);
  await full.call('rooms', null, 401);
  await full.call('auth/password', { password });
  await full.call('rooms');
  await security({ action: 'lock' });
  await full.call('rooms', null, 403);
  await full.call('auth/password', { password }, 403);
  await assert.rejects(security({ action: 'accept' }), /security 409/);
  await security({ action: 'remove', id: (await security()).devices.find((d) => d.access === 'read').id });
  await security({ action: 'unlock' });
  await full.call('rooms', null, 401);
  const next = fresh();
  const after = await security({ action: 'recover', password: next, confirmation: next });
  assert.equal(after.devices.length, 0);
  await full.call('auth/password', { password }, 401);
  await full.call('auth/password', { password: next });
  assert.equal((await full.call('session', null, 403)).error, 'device_pending');
  console.log('PASS device removal, lockdown, logout, local recovery and re-registration');
  {
    // Another PC takes over with a new OWNER_KEY: what was let in goes, the password and the rooms stay.
    const { code } = await full.call('auth/trust', { action: 'request', name: 'Phone' });
    await security({ action: 'approve', id: (await security()).requests.find(r => r.code === code).id, access: 'approve' });
    await full.call('auth/trust', { action: 'status' });
    await full.call('rooms');
    await f.stop();
    const heir = own(f.home);
    await f.start({ test: true, preload: meter.preload });
    security.at(f.base);
    await assert.rejects(security(), /403/);
    const now = manager(f.base, origin, root, heir), view = await now();
    assert.deepEqual([view.devices, view.requests, view.configured, view.confirmPasskey], [[], [], true, false]);
    await full.call('rooms', null, 401);
    await full.call('auth/password', { password: next });
    assert.equal((await full.call('session', null, 403)).error, 'device_pending');
    // The same key again changes nothing, and the rooms are still there.
    await now({ action: 'approve', id: (await now(), await full.call('auth/trust', { action: 'request', name: 'Phone' }), (await now()).requests[0].id), access: 'work' });
    await f.stop();
    await f.start({ test: true, preload: meter.preload });
    now.at(f.base);
    assert.equal((await now()).devices.length, 1);
    await full.call('auth/trust', { action: 'status' });
    assert((await full.call('rooms')).rooms.length);
    console.log('PASS a new owner key hands the server over');
  }
} finally {
  await f.cleanup();
}
