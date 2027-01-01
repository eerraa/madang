// Disposable owner, hosts and real Worker storage. No login or model service is contacted.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from './server-fixture.mjs';

const f = await fixture();
const origin = 'https://console.example.invalid';
const fresh = () => randomBytes(32).toString('base64url');
const sha = s => createHash('sha256').update(s).digest('hex');
const bearer = s => ({ Authorization: 'Bearer ' + s });
const hostId = 'desktop', name = '내 PC', token = fresh(), second = fresh();
const provider = {
  id: 'work', name: '업무 계정', host: 'codex', available: true,
  model: 'gpt-default', effort: 'medium', models: ['gpt-default'], efforts: ['medium', 'high'],
};
const catalog = {
  hostId, name, permission: 'full', projects: [{ id: 'p1', name: '문서' }, { id: 'p2', name: '앱' }],
  providers: [provider, ...['claude', 'agy', 'pi'].map(host => ({ ...provider, host, id: host }))],
};
try {
  f.initDisposable(origin);
  await f.start({ test: true });
  const root = JSON.parse(readFileSync(f.home + '/secrets.json')).PC_KEY;
  const call = async (path, headers, body, status = 200) => {
    const response = await fetch(f.base + path, {
      method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    assert.equal(response.status, status, path + ' ' + (response.ok ? response.status : text.slice(0, 150)));
    return { data: JSON.parse(text), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const admin = async body => (await call('/console/admin', bearer(root), body)).data;
  const pc = async (path, body, status, key = token) =>
    (await call('/device/v1/' + path, bearer(key), body, status)).data;
  const sync = (catalog, status) => pc('sync', { hostId, catalog }, status);
  // WebKit derives POST Origin from the document's referrer policy.
  for (const path of ['/console', '/console/', '/']) {
    const page = await fetch(f.base + path, { headers: { Accept: 'text/html' } });
    assert.equal(page.headers.get('referrer-policy'), 'same-origin');
    assert.match(await page.text(), /<meta name="referrer" content="same-origin">/);
  }
  const setup = fresh(), password = fresh();
  assert.equal((await admin({ op: 'owner-state' })).configured, false);
  await admin({ op: 'setup', hash: sha(setup) });
  const user = await call('/console/api/auth/master/setup', { Origin: origin }, {
    mode: 'manual', token: setup, password, confirmation: password, saved: false,
  });
  const denied = await call('/console/api/auth/password', { Origin: 'null' }, { password }, 403);
  assert.equal(denied.data.error, 'origin');
  const signedIn = await call('/console/api/auth/password', { Origin: origin }, { password });
  assert.ok(signedIn.cookie);
  await call('/console/api/session', { Cookie: signedIn.cookie });
  const headers = { Origin: origin, Cookie: user.cookie, 'X-CSRF-Token': user.data.csrf };
  const web = async (path, body, status) => (await call('/console/api/' + path, headers, body, status)).data;
  assert.equal((await admin({ op: 'owner-state' })).configured, true);
  await call('/console/api/hosts', {}, undefined, 401);
  await call('/console/admin', bearer(token), { op: 'host-status', hostId }, 403);
  assert.equal((await admin({ op: 'host-status', hostId })).exists, false);
  const register = { op: 'host', hostId, name, hash: sha(token) };
  await admin(register);
  assert.equal((await admin({ op: 'host-status', hostId })).exists, true);
  assert.equal((await sync()).needCatalog, true);
  await sync({ ...catalog, home: 'private' }, 400);
  await sync({ ...catalog, providers: [{ ...provider, args: [] }] }, 400);
  await sync({ ...catalog, providers: [provider, provider] }, 400);
  await sync({ ...catalog, hostId: 'other' }, 400);
  for (const permission of ['admin', 'checked', null, undefined]) await sync({ ...catalog, permission }, 400);
  await sync({ ...catalog, readOnly: true }, 400);
  const general = { id: 'pc-workspace', name: '프로젝트 없음' };
  const maximum = Array.from({length:200},(_,i)=>({id:'root'+i,name:'Folder '+i}));
  await sync({ ...catalog, projects: [...maximum,{id:'root201',name:'Overflow'}] }, 400);
  await sync({ ...catalog, projects: [general,...maximum] });
  assert.equal((await web('hosts')).hosts[0].projects.length,201);
  await sync(catalog);
  assert.deepEqual(await web('hosts'), { ok: true, hosts: [{ ...catalog, online: true }], presets: [] });
  const requestId = randomUUID(), child = { id: 'child', name: '첫 폴더' };
  // A device without a key of its own cannot have a folder made.
  await web('new-folder', { hostId, parentId: 'p1', name: child.name, requestId }, 403);
  assert.equal((await sync()).createFolder, undefined);
  const reply = createdFolder => ({ hostId, createdFolder: { requestId, ...createdFolder } });
  for (const invalid of [{}, { folder: child, error: 'exists' }, { error: 'busy' }, { folder: child, path: '/private' }])
    await pc('sync', reply(invalid), 400);
  for (const name of ['../dir', 'a\\b', 'x:y', 'NUL', 'conout$.txt', 'clock$', 'LPT¹.txt', 'COM2 .md',
    '.hidden', 'dir.', 'name ', ' leading', 'a\nb', 'a\u200bb', 'a\u2028b', 'a\u2029b', 'Program Files', 'node_modules', 'a'.repeat(81)])
    await pc('sync', reply({ folder: { ...child, name } }), 400);
  await pc('sync', reply({ folder: child }));
  assert.deepEqual((await web('hosts')).hosts[0].projects, catalog.projects);
  console.log('PASS no folder without a device key, strict PC replies and no unsolicited pins');
  const largest = {
    ...catalog,
    providers: Array.from({ length: 16 }, (_, i) => ({
      ...provider, id: 'tool' + i, models: Array.from({ length: 64 }, (_, n) => String(n).padEnd(120, 'x')),
      modelEfforts: Object.fromEntries(Array.from({length:64}, (_, n) => [String(n).padEnd(120, 'x'), ['medium','high']])),
    })),
    projects: Array.from({ length: 200 }, (_, i) => ({ id: 'project' + i, name: '가'.repeat(100) })),
  };
  await sync(largest);
  assert.deepEqual((await web('hosts')).hosts, [{ ...largest, online: true }]);
  await sync(catalog);
  await admin(register);
  assert.deepEqual((await web('hosts')).hosts, [{ ...catalog, online: true }]);
  assert.deepEqual((await sync()).rooms, []);
  const project = { hostId, projectId: 'p1' };
  await call('/console/api/project', { Origin: origin, Cookie: user.cookie }, project, 403);
  await web('project', { hostId, projectId: 'missing' }, 409);
  const { job } = await web('project', project);
  assert.equal((await web('project', project)).job, job);
  const { job: other } = await web('project', { ...project, projectId: 'p2' });
  assert.notEqual(job, other);
  const binding = async () => (await sync()).rooms.find(r => r.job === job).bindings;
  const target = (await binding()).find(b => b.providerId === provider.id).id;
  assert.equal((await binding()).length, 4);
  const room = () => web('room?job=' + job);
  // The PC cannot open its record of one room: nobody there can be given work, and the room says why.
  for (const unreadable of [['no room'], Array(201).fill(job)]) await sync({ ...catalog, unreadable }, 400);
  await sync({ ...catalog, unreadable: [job] });
  for (const [id, state] of [[job, [true, true]], [other, [false, undefined]]])
    assert.deepEqual((await web('room?job=' + id)).targets.map(t => [t.disabled, t.unreadable]), Array(4).fill(state));
  await sync(catalog);
  const initial = await room();
  assert.equal(initial.permission, 'full');
  assert.equal(initial.hostId, hostId);
  assert.equal(initial.projectId, 'p1');
  assert.equal(initial.targets.find(t => t.id === target).providerId, provider.id);
  const preset = { hostId, id: 'fast', name: '빠르게 vendor/model', providerId: provider.id, model: 'vendor/model:custom', effort: 'high' };
  await web('presets', { presets: [preset] });
  await web('presets', { presets: [{ ...preset, effort: 'max' }] }, 400);
  await web('presets', { presets: [{ ...preset, model: '--flags' }] }, 400);
  assert.deepEqual((await web('hosts')).presets, [preset]);
  console.log('PASS host setup, catalog privacy, room bindings, presets, permission and idempotency');
  const named = { ...project, roomName: '코드 검토', requestId: randomUUID() };
  await web('project', { ...project, roomName: '새 방' }, 400);
  await web('project', { ...named, roomName: '  ' }, 400);
  await web('project', { ...named, roomName: 'a'.repeat(61) }, 400);
  const [one, two] = await Promise.all([web('project', named), web('project', named)]);
  assert.equal(one.job, two.job);
  assert.notEqual(one.job, job);
  await web('project', { ...named, roomName: '계획' }, 409);
  await web('project', { ...named, projectId: 'p2' }, 409);
  const namedRoom = () => web('room?job=' + one.job);
  const inspect = await namedRoom();
  assert.equal(inspect.roomName, named.roomName);
  assert.equal(inspect.projectId, project.projectId);
  assert.equal((await web('rooms')).rooms.find(r => r.job === one.job).roomName, named.roomName);
  assert.equal((await web('project', project)).job, job);
  const sameProject = (await sync()).rooms.filter(r => r.projectId === project.projectId);
  assert.equal(sameProject.length, 2);
  assert.equal(new Set(sameProject.flatMap(r => r.bindings.map(b => b.id))).size, 8);
  const newTarget = inspect.targets.find(t => t.providerId === provider.id).id;
  assert.notEqual(newTarget, target);
  const actionInNamed = () => web('actions', {
    job: one.job, requestId: randomUUID(), expectedRevision: inspect.revision, permission: inspect.permission,
    op: 'send', body: 'Only here', targetIds: [newTarget],
  });
  const separate = (await actionInNamed()).receipt.sent[0];
  assert((await sync()).pending.includes(one.job));
  assert.deepEqual((await pc('claim', { job, labels: [newTarget] })).tasks, []);
  assert.equal((await pc('claim', { job: one.job, labels: [newTarget] })).tasks[0].id, separate);
  assert.equal((await room()).revision, 0);
  await sync({ ...catalog, projects: [] });
  assert((await sync()).cancelled.includes(separate));
  await web('room?job=' + one.job, undefined, 403);
  await sync(catalog);
  assert.equal((await namedRoom()).messages[0].state, 'cancelled');
  const peer = await namedRoom();
  const siblingTask = (await web('actions', {
    job: one.job, requestId: randomUUID(), expectedRevision: peer.revision, permission: peer.permission,
    op: 'send', body: 'A narrower permission must cancel me.', targetIds: [newTarget],
  })).receipt.sent[0];
  await sync({ ...catalog, permission: 'read' });
  for (const id of [job, one.job, other]) assert.equal((await web('room?job=' + id)).permission, 'read');
  assert((await sync()).cancelled.includes(siblingTask));
  await sync(catalog);
  assert.equal((await room()).permission, 'full');
  console.log('PASS named rooms, idempotent retries, independent queues, bindings and shared availability');

  await call('/console/api/folders', { Origin: origin, Cookie: user.cookie }, {hostId}, 403);
  await web('folders', {hostId, parentId: '../outside'}, 400);
  await web('folders', {hostId, path: 'C:/private'}, 400);
  const browse = () => web('folders', {hostId});
  assert.equal((await browse()).pending, true);
  const {folderRequest} = await sync();
  assert.equal(folderRequest.parentId, undefined);
  assert.equal((await browse()).pending, true);
  assert.deepEqual((await sync()).folderRequest, folderRequest);
  const folderReply = {requestId: folderRequest.requestId, folders: [{id: 'deep', name: '직접 선택'}], truncated: false};
  await pc('sync', {hostId, folderReply: {...folderReply, folders: [{id: 'deep', name: '/private'}]}}, 400);
  await pc('sync', {hostId, folderReply: {...folderReply, requestId: randomUUID()}});
  assert.equal((await browse()).pending, true);
  await pc('sync', {hostId, folderReply});
  assert.deepEqual((await browse()).folders, folderReply.folders);
  assert.equal((await sync()).folderRequest, undefined);
  // Whoever opens the list again later asks the PC again: it may allow other folders by now.
  await f.stop();
  for (const file of readdirSync(join(f.home, 'storage'), { recursive: true }).filter(n => n.endsWith('.sqlite'))) {
    const db = new DatabaseSync(join(f.home, 'storage', file));
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='console_folder_queries'").get())
      db.exec('UPDATE console_folder_queries SET expires=expires-15000');
    db.close();
  }
  await f.start({ test: true });
  assert.equal((await browse()).pending, true);
  const again = (await sync()).folderRequest;
  assert.notEqual(again.requestId, folderRequest.requestId);
  await pc('sync', {hostId, folderReply: {...folderReply, requestId: again.requestId}});
  assert.deepEqual((await browse()).folders, folderReply.folders);
  const custom = {hostId, projectId: 'deep'};
  const {job: nested} = await web('project', custom);
  assert.equal((await web('hosts')).hosts[0].projects[0].id, 'deep');
  assert.deepEqual((await sync()).folderProjects, [{id:'deep', available:true, name:'직접 선택'}]);
  // The PC tells apart two that are called the same.
  await pc('sync', {hostId, folderAvailability: [{id:'deep', available:true, name:'직접 선택 · 위'}]});
  assert.deepEqual([(await web('hosts')).hosts[0].projects[0].name, (await sync()).folderProjects[0].name], Array(2).fill('직접 선택 · 위'));
  await pc('sync', {hostId, folderAvailability: [{id:'deep', available:false}]});
  await web('room?job=' + nested, undefined, 403);
  await web('project', custom, 409);
  await pc('sync', {hostId, folderAvailability: [{id:'deep', available:true}]});
  assert.equal((await web('project', custom)).job, nested);
  console.log('PASS on-demand folders, opaque selection, cached replies and PC revocation');

  const pair = { hostId: 'laptop', name: 'Laptop', code: '03456789', hash: sha(second) };
  const accept = { hostId: pair.hostId, code: pair.code };
  const request = (data, status) => call('/device/v1/pair', {}, data, status);
  await request({ ...pair, hostId }, 409);
  await request(pair);
  await request(pair);
  await request({ ...pair, hash: sha(fresh()) }, 409);
  await pc('sync', { hostId: pair.hostId }, 403, second);
  await web('pair', { ...accept, code: '00000000' }, 403);
  await web('pair', accept);
  await web('pair', accept, 403);
  await pc('sync', { hostId: pair.hostId }, 200, second);
  await pc('claim', { job, labels: [target] }, 403, second);
  await pc('sync', { hostId }, 403, second);
  const blocked = { ...pair, hostId: 'tablet', hash: sha(fresh()) };
  await request(blocked);
  for (let n = 0; n < 5; n++) await web('pair', { hostId: blocked.hostId, code: '01234567' }, 403);
  await web('pair', { hostId: blocked.hostId, code: blocked.code }, 403);
  for (let n = 0; n < 5; n++) await request(pair, 409);
  await request(pair, 429);
  console.log('PASS short-lived pairing, retry limits, one-time acceptance and per-host isolation');

  const action = async (op, relatedId, selections, status) => {
    const { revision, permission } = await room();
    return web('actions', { job, op, requestId: randomUUID(), expectedRevision: revision, permission,
      body: ['accept', 'withdraw'].includes(op) ? '' : 'Read the guide.', relatedId,
      targetIds: op === 'send' ? [target] : [], selections }, status);
  };
  const choice = { target, model: preset.model, effort: preset.effort };
  const send = async () => (await action('send', undefined, [choice])).receipt.sent[0];
  const claim = async () => (await pc('claim', { job, labels: [target] })).tasks;
  const report = (id, state, status) => pc('events', { job, id, state, body: state === 'started' ? undefined : 'Report.' }, status);
  const start = async (id, mode = 'develop', resume = false) => {
    assert((await sync()).pending.includes(job));
    const [task] = await claim();
    assert.equal(task.id, id);
    assert.equal(task.model, choice.model);
    assert.equal(task.effort, choice.effort);
    assert.equal(task.mode, mode);
    assert.equal(task.resume, resume);
    assert.deepEqual(await claim(), []);
    await report(id, 'started');
    return task;
  };
  const message = async id => (await room()).messages.find(m => m.id === id);
  for (const invalid of [{ effort: 'max' }, { model: '--arg' }, { target: 'dot' }, { home: 'private' }])
    await action('send', undefined, [{ ...choice, ...invalid }], 400);
  assert.equal((await room()).revision, 0);
  const detailed = {
    ...provider, models: ['astra', 'basic', 'auto'], model: 'astra', effort: 'persistent',
    efforts: ['low', 'high', 'persistent'], modelEfforts: {astra:['high','persistent'],basic:['low','high'],auto:[]},
  };
  const syncDetailed = fields => ({...catalog,providers:[{...detailed,...fields},...catalog.providers.slice(1)]});
  await sync(syncDetailed({modelEfforts:{unlisted:['high']}}),400);
  await sync(syncDetailed({modelEfforts:{basic:['xhigh']}}),400);
  await sync(syncDetailed({}));
  const savedAstra = {...preset, model:'astra', effort:'persistent'};
  await web('presets',{presets:[savedAstra]});
  await sync(syncDetailed({efforts:['low','high'],effort:'high',modelEfforts:{astra:['high']}}));
  assert.deepEqual((await web('hosts')).presets,[savedAstra]);
  await web('presets',{presets:[{...savedAstra,name:'Saved'}, {...preset,id:'other'}]});
  // A list that another window has changed meanwhile is not replaced.
  await web('presets',{presets:[savedAstra],before:[savedAstra]},409);
  await web('presets',{presets:[{...savedAstra,name:'Saved'}, {...preset,id:'other'}],before:[{...savedAstra,name:'Saved'}, {...preset,id:'other'}]});
  await web('presets',{presets:[{...savedAstra,id:'copy'}]},400);
  await web('presets',{presets:[{...savedAstra,model:'basic'}]},400);
  await action('send',undefined,[{target,model:'astra',effort:'persistent'}],400);
  await web('presets',{presets:[preset]});
  await sync(syncDetailed({}));
  await web('presets',{presets:[{...preset,model:'basic',effort:'persistent'}]},400);
  await action('send',undefined,[{target,model:'basic',effort:'persistent'}],400);
  await action('send',undefined,[{target,model:'auto',effort:'low'}],400);
  for (const [model, effort, resolved] of [['basic','',''],['auto','',''],['astra','persistent','persistent']]) {
    const turn = (await action('send',undefined,[{target,model,effort}])).receipt.sent[0];
    assert.equal((await message(turn)).effort,resolved);
    await action('withdraw',turn);
  }
  await sync(catalog);
  console.log('PASS per-model effort choices, unsupported defaults, explicit empty list and persistent');
  const defaults = (await action('send', undefined, [{ target, model: '', effort: '' }])).receipt.sent[0];
  assert.equal((await message(defaults)).model, provider.model);
  assert.equal((await message(defaults)).effort, provider.effort);
  await action('withdraw', defaults);
  const id = await send();
  await report(id, 'progress', 409);
  await start(id);
  await report(id, 'progress');
  assert.equal((await message(id)).progress, 'Report.');
  const note = {job,id,state:'progress',reportNo:1,body:'Checking the guide.'};
  await pc('events',note);
  await pc('events',note);
  await pc('events',{...note,body:'Changed.'},409);
  await pc('events',{...note,state:'DONE'},400);
  assert.equal((await message(id)).state,'started');
  assert.equal((await message(id)).progress,note.body);
  await report(id, 'DONE');
  assert.equal((await message(id)).progress, null);
  assert.deepEqual((await room()).messages.filter(m=>m.kind==='REPORT' && m.replyTo===id).map(m=>m.body),[note.body]);
  await pc('events',{...note,reportNo:2},409);
  await report(id, 'DONE');
  await report(id, 'progress', 409);
  const done = (await room()).messages.at(-1);
  assert.equal(done.model, choice.model);
  assert.equal(done.effort, choice.effort);
  await action('accept', done.id);
  assert((await message(id)).actions.includes('resume'));
  await action('resume', id, [choice], 400);
  const followup = (await action('resume', id)).receipt.sent[0];
  await action('resume', id, undefined, 409);
  await action('accept', done.id, undefined, 409);
  const resumed = await start(followup, 'develop', true);
  assert.equal(resumed.kind, 'ANSWER');
  assert.equal(resumed.instruction, id);
  const followNote = {...note,id:followup,body:'Checking the follow-up.'};
  await pc('events',followNote);
  assert.deepEqual((await room()).messages.filter(m=>m.kind==='REPORT' && m.replyTo===id).map(m=>m.body),
    [note.body,followNote.body]);
  assert.equal((await message(id)).state, 'started');
  await report(followup, 'QUESTION');
  const question = (await web('rooms')).rooms.find(r => r.job === job).questions[0];
  const answer = (await action('answer', question.id)).receipt.sent[0];
  assert.equal((await start(answer)).instruction, id);
  await report(answer, 'DONE');
  assert((await message(id)).actions.includes('resume'));
  console.log('PASS immutable model choices, progress, completed session resume, new questions and answers');

  // A conversation from before this PC allowed less gets no more than that again.
  await sync({ ...catalog, permission: 'read' });
  await sync(catalog);
  const stillRead = (await action('resume', id)).receipt.sent[0];
  await start(stillRead, 'read', true);
  await report(stillRead, 'DONE');

  const old = await send();
  await start(old);
  const replacement = (await action('replace', old)).receipt.sent[0];
  assert((await sync()).cancelled.includes(old));
  await start(replacement);
  await action('withdraw', replacement);
  assert((await sync()).cancelled.includes(replacement));
  const running = await send();
  await start(running);
  const plan = { job, id: running, digest: sha(fresh()), kind: 'edit', summary: 'Edit a file.' };
  assert.equal((await pc('propose', plan)).state, 'approved');
  // What runs goes on, and may only read from here on.
  await sync({ ...catalog, permission: 'read' });
  assert(!(await sync()).cancelled.includes(running));
  assert.equal((await pc('decision', { job, id: running, digest: plan.digest })).state, 'cancelled');
  await pc('propose', { ...plan, digest: sha(fresh()) }, 409);
  await report(running, 'DONE');
  const read = await send();
  await start(read, 'read');
  await pc('propose', { ...plan, id: read }, 409);
  await report(read, 'DONE');
  await sync({ ...catalog, permission: 'ask-read' });
  const guarded = await send();
  assert.deepEqual(await claim(), []);
  const approval = (await room()).approvals.find(a => a.id === guarded);
  await web('approval', { job, id: guarded, digest: approval.digest, decision: 'approve' });
  await start(guarded);
  assert.equal((await pc('propose', { ...plan, id: guarded })).state, 'pending');
  await report(guarded, 'DONE');
  await sync(catalog);
  const pending = await send();
  await sync({ ...catalog, providers: [] });
  assert((await sync()).cancelled.includes(pending));
  assert.deepEqual(await binding(), []);
  await sync({ ...catalog, projects: [] });
  await web('room?job=' + job, undefined, 403);
  await pc('claim', { job, labels: [target] }, 403);
  // The records of a project taken off the list keep its name, also for a search.
  const kept = (await web('history?q=' + encodeURIComponent('문서'))).rooms.find(r => r.job === one.job);
  assert.deepEqual([kept?.name?.project, kept?.name?.gone], ['문서', true]);
  await sync(catalog);
  assert.equal((await binding()).find(b => b.providerId === provider.id).id, target);
  assert.deepEqual(await claim(), []);
  await admin({ op: 'host-disable', hostId });
  await sync(undefined, 403);
  await pc('claim', { job, labels: [target] }, 403);
  assert.equal((await admin({ op: 'host-status', hostId })).exists, false);
  console.log('PASS replacement, cancellation, narrower permission, removed projects, stable labels and host revocation');
} finally {
  await f.cleanup();
}
