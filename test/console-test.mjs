import {createServer} from 'node:http';
import {once} from 'node:events';
import { fixture } from './server-fixture.mjs';
import { softwarePasskey } from './console-authenticator.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {api} from './server-client.mjs';
import {dotCalls,scoped,withAccess} from './dot-call-fixture.mjs';
import {addPc,inStore} from './dot-fixture.mjs';

const f = await fixture();
const fresh = () => randomBytes(32).toString('base64url');
const setupToken = fresh(),
  sha = (s) => createHash('sha256').update(s).digest('hex');
const origin = 'https://console.example.invalid';
try {
  f.initDisposable(origin);
  await f.start({ test: true });
  const { PC_KEY: root, OWNER_PASSPHRASE: legacy } = JSON.parse(readFileSync(f.home + '/secrets.json'));
  const call = async (path, body, headers = {}, status = 200) => {
    const res = await fetch(f.base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    assert.equal(res.status, status, path + ' ' + (data.error ?? 'unexpected status'));
    return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const admin = (body, status) => call('/console/admin', body, { Authorization: 'Bearer ' + root }, status);
  await call('/console/api/rooms', null, {}, 401);
  await call('/console/admin', { op: 'revoke' }, {}, 403);
  // Only the disposable server receives these credentials. Do not follow the OAuth redirect.
  const redirect_uri = 'http://127.0.0.1:9999/cb';
  const registration = await fetch(f.base + '/oauth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'master-test', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' }),
  });
  const { client_id } = await registration.json();
  assert(client_id);
  async function consent(passphrase, index, expected) {
    const verifier = fresh();
    const query = new URLSearchParams({ client_id, redirect_uri, resource: origin + '/mcp',
      scope: 'mail', response_type: 'code', state: fresh(), code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    const page = await fetch(f.base + '/authorize?' + query);
    assert.equal(page.status, 200);
    const html = await page.text();
    const handle = html.match(/name="handle" value="([^"]+)"/)[1].replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
    const dot = [...html.matchAll(/<option(?: selected)?>([^<]+)</g)][index][1];
    const result = await fetch(f.base + '/authorize', {
      method: 'POST', redirect: 'manual',
      headers: { Origin: origin, Cookie: page.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') },
      body: new URLSearchParams({ handle, scope: 'mail', decision: 'approve', passphrase, dot }),
    });
    assert.equal(result.status, expected);
    if (expected === 302) assert(new URL(result.headers.get('Location')).searchParams.has('code'));
    await result.body?.cancel();
    if (expected === 302) return {dot, form:new URLSearchParams({
      grant_type:'authorization_code', client_id, redirect_uri, resource:origin + '/mcp',
      code:new URL(result.headers.get('Location')).searchParams.get('code'), code_verifier:verifier,
    })};
  }
  const approved = await consent(legacy, 0, 302);
  await call('/console/api/auth/password', { password: legacy }, { Origin: origin }, 409);
  await admin({ op: 'setup', hash: sha(setupToken) });
  const password = randomBytes(24).toString('base64url');
  const setup = await call('/console/api/auth/master/setup', {
    token: setupToken, mode: 'generated', password, confirmation: password, saved: true,
  }, { Origin: origin });
  await f.stop();
  await f.start({ test: true });
  await consent(legacy, 1, 401);
  const connector = await consent(password, 1, 302);
  const exchange = await fetch(f.base + '/oauth/token', {method:'POST',body:connector.form});
  const {access_token} = await exchange.json();
  assert(access_token);
  console.log('PASS connector accepts only the console master after setup and restart');
  const passkey = softwarePasskey(origin);
  const session = { Origin: origin, Cookie: setup.cookie, 'X-CSRF-Token': setup.data.csrf };
  const { data: start } = await call('/console/api/auth/register/options', { password }, session);
  const { data, cookie } = await call(
    '/console/api/auth/register/verify',
    { flow: start.flow, response: passkey.register(start.options) },
    session,
  );
  const web = async (path, body, status) =>
    (await call('/console/api/' + path, body, { Origin: origin, Cookie: cookie, 'X-CSRF-Token': data.csrf }, status))
      .data;
  const agent = host => ({id:host,name:host,host,available:true,fork:true,model:'m',models:['m'],effort:'high',efforts:['high']});
  const project = {id:'demo',name:'Demo'}, pc = await addPc(f,root,web,'desktop',project,[agent('codex'),agent('claude')]), {job} = pc;
  const device = (path, body, status) => pc.device(path, {job, ...body}, status);
  const room = () => web('room?job=' + job);
  const inbox = async () => (await web('rooms')).rooms.find(r=>r.job===job);
  const initial=await room(), [codex,claude]=['codex','claude'].map(id=>initial.targets.find(t=>t.providerId===id).id);
  const {agents,dotWorkers}=initial.participants;
  assert.deepEqual(dotWorkers,[]);
  // A Dot with an approved OAuth connection but no subscription stays a disabled target. Unconnected
  // slots that never took part in this room are not offered.
  const dotTargets = r => r.targets.filter(t=>t.kind==='dot').map(t=>[t.id,t.disabled]);
  assert.deepEqual(initial.targets.filter(t=>t.kind==='dot').map(t=>[t.id,t.role,t.disabled]),
    [[approved.dot,'workers',true],[connector.dot,'workers',true]]);
  assert.deepEqual(initial.participants.engagedIds,[]);
  // Console PC profiles are targets, not separate agents.
  assert.deepEqual(agents,[]);
  assert.equal((await inbox()).pendingApprovals,0);
  await web('host-disable',{hostId:'missing'},404);
  await web('host-disable',{hostId:'bad/id'},400);
  await web('host-disable',{hostId:'pc',extra:true},400);
  await admin({op:'host',hostId:'spare',name:'Spare',hash:sha(fresh())});
  assert.deepEqual(await web('host-disable',{hostId:'spare'}),{ok:true,hostId:'spare',disabled:true});
  assert.equal((await admin({op:'host-status',hostId:'spare'})).data.exists,false);
  const action = async (op, body, targetIds = [], relatedId) => {
    const { revision, permission } = await room();
    return { op, job, expectedRevision: revision, permission, requestId: randomUUID(), body, targetIds, relatedId };
  };
  await web('room?job=other/job', null, 403);
  await call('/console/api/actions', {}, { Origin: origin, Cookie: cookie }, 403);
  await web('actions', await action('send', 'rollback', [codex, 'missing']), 409);
  assert.equal((await room()).revision, 0);
  const payload = await action('send', 'first', [codex, claude]);
  const first = await web('actions', payload);
  const [cx, cl] = first.receipt.sent;
  assert.deepEqual(await web('actions', payload), first);
  assert.deepEqual(await web('actions/' + payload.requestId + '?job=' + job), first);
  await web('actions', { ...payload, body: 'changed' }, 409);
  await web('actions', await action('withdraw', '', [], cl));
  const claim = async () => (await device('claim', { labels: [codex, claude] })).tasks;
  assert.deepEqual(
    (await claim()).map((t) => t.id),
    [cx],
  );
  assert.deepEqual(await claim(), []);
  const report = (id, state, body, status) => device('events', { id, state, body }, status);
  await report(cx, 'started');
  await report(cx, 'started', undefined, 409);
  await report(cx, 'QUESTION', 'which?');
  await report(cx, 'QUESTION', 'which?');
  await report(cx, 'QUESTION', 'changed?', 409);
  const question = (await web('rooms')).rooms[0].questions[0];
  await web('actions', await action('answer', 'both', [], question.id));
  const [answer] = await claim();
  assert.equal(answer.instruction, cx);
  await report(answer.id, 'started');
  await report(answer.id,'uncertain');
  assert.equal((await inbox()).uncertainTasks,1);
  await report(answer.id, 'DONE', 'OK');
  assert.equal((await inbox()).uncertainTasks,0);
  assert.equal((await inbox()).pendingAccepts,1);
  const last = (await room()).messages.at(-1);
  assert.equal(last.replyTo, cx);
  await web('actions', await action('accept', '', [], last.id));
  assert.equal((await room()).messages.at(-1).state, 'accepted');
  assert.equal((await inbox()).pendingAccepts,0);
  const next = await web('actions', await action('send', 'v1', [claude]));
  const [old] = await claim();
  assert.equal(old.id, next.receipt.sent[0]);
  await web('actions', await action('replace', 'v2', [], old.id));
  await report(old.id, 'started', undefined, 409);
  const [replacement] = await claim();
  assert.equal(replacement.body, 'v2');
  await report(replacement.id, 'BLOCKED', 'offline');
  const tool=withAccess(api(f).tool);
  const dot=connector.dot;
  await tool(root,'mail_admin',{action:'dot-look',dot,look:'off'});
  await web('actions',{...await action('send','retired',[dot]),cloudPair:true},400);
  let engagedBefore;
  const receiver=createServer(async(req,res)=>{
    let body='';
    for await(const bytes of req)body+=bytes;
    res.end(JSON.stringify({challenge:JSON.parse(body).challenge}));
  }).listen(0,'127.0.0.1');
  await once(receiver,'listening');
  try {
    await api(f).rpc(access_token,'events/subscribe',{name:'mail.received',arguments:{to:dot},
      delivery:{mode:'webhook',url:'http://127.0.0.1:'+receiver.address().port+'/mail',secret:'whsec_'+randomBytes(32).toString('base64')}});
  assert.deepEqual((await room()).targets.filter(t=>t.kind==='dot').map(t=>[t.id,t.role,t.disabled]),[[approved.dot,'workers',true],[dot,'workers',false]]);
  // The Dot only starts workers, so the Console cannot give it a task itself, alone or next to a PC agent.
  const {revision}=await room();
  for(const targets of [[dot],[claude,dot]])
    assert.equal((await web('actions',await action('send','ordinary',targets),403)).error,'dot_takes_no_work');
  assert.equal((await room()).revision,revision);
  assert.deepEqual((await tool(access_token,'mail_read',{job,for:dot})).messages,[]);
  const leaseId=randomBytes(12).toString('hex'),lead='mdg_'+leaseId+'_'+fresh();
  await tool(root,'mail_admin',{action:'lead-lease',job,subject:sha('console lead'),keyId:leaseId,tokenHash:sha(lead)});
  const leadSpawn=await api(f,{'Madang-Session':sha('console lead')}).tool(lead,'mail_admin',{action:'dot-worker-spawn',dot,job,
    workers:[{effort:'high',count:1}],brief:scoped('ask'),apply:true,request:randomUUID()});
  const {operations:[operation],workers:[worker]}=leadSpawn;
  const calls=dotCalls((name,args)=>tool(access_token,name,args),dot);
  const sendCloud=(kind,job,replyTo,fields={})=>tool(access_token,'mail_send',{kind,job,to:'pc',replyTo,
    body:kind,clientRequestId:randomUUID(),...fields});
  const tree={id:worker.rootId};
  const roomId='~agent/'+tree.id;
  const taskState=async state=>{
    const task=(await room()).messages.find(m=>m.id===operation.taskId);
    assert.equal(task.dotControl,undefined);
    assert.equal(task.state,state);
  };
  await taskState('queued');
  const launch=await calls.claim(roomId,operation.controlId,'spawn');
  await taskState('sent');
  await launch.report({worker:worker.id,path:worker.path,status:'spawned'});
  await taskState('started');
  let control=operation.controlId,opId=operation.opId;
  for(const kind of ['QUESTION','BLOCKED']){
    const q=await sendCloud(kind,job,operation.taskId,{fromLabel:worker.id,clientRequestId:kind+'-'+control});
    const participants=(await room()).participants;
    assert.deepEqual(participants.agents,[]);
    assert.deepEqual(participants.dotWorkers.map(w=>w.id),[worker.id]);
    const [child]=participants.dotWorkers;
    const contact=child.lastContactAt;
    assert.equal(new Date(contact).toISOString(),contact);
    assert.deepEqual(child,{id:worker.id,alias:worker.alias,dot,path:worker.path,
      model:{requested:'gpt-6.2-astra'},effort:{requested:'high'},
      state:'busy',attention:kind.toLowerCase(),attentionMessageId:q.id,lastContactAt:contact,taskHeardAt:contact,
      // Its brief task is still out, and the open question is answerable inline. What the owner wants to add goes with the answer.
      controlledBy:'lead',activeOp:{kind:kind==='QUESTION'?'spawn':'answer',outcome:'sent'},canSend:false,canAdd:false,noAddition:'asks',answerId:q.id,
      opId,canCheck:true,canRetire:true});
    const dotTarget=(await room()).targets.find(t=>t.id===dot);
    assert.deepEqual(dotTarget.dotWork,{available:true,reason:null,open:1,busy:1});
    const pending=(await room()).messages.find(m=>m.id===q.id);
    assert.deepEqual(pending.actions,['answer']);
    await taskState(kind.toLowerCase());
    const submit=await action('answer','continue',[],q.id);
    const response=await web('actions',submit);
    assert.deepEqual(await web('actions',submit),response);
    // The answer's control does not show the answer.
    const {controlId}=(await tool(root,'mail_admin',{action:'dot-worker-list',job,includeTurns:true})).operations
      .find(o=>o.answerId===response.receipt.sent[0]);
    const dispatch=(await calls.read(dot,roomId)).messages.find(m=>m.id===controlId);
    assert.doesNotMatch(JSON.stringify(dispatch),/continue/);
    assert.equal(dispatch.dotAgent.args.target,worker.path);
    assert.equal(dispatch.dotAgent.task,operation.taskId);
    control=dispatch.id;
    assert.equal((await room()).messages.some(m=>m.id===control),false);
    const snapshot=await tool(root,'mail_admin',{action:'dot-worker-list',job,includeTurns:true});
    assert.equal(snapshot.workers.find(w=>w.id===worker.id).attention,null);
    const answerOp=snapshot.operations.find(o=>o.controlId===control);
    assert.equal(answerOp.kind,'answer');
    opId=answerOp.opId;
    assert.equal(answerOp.outcome,'queued');
    await taskState('queued');
    const relay=await calls.claim(roomId,control,'dispatch');
    await taskState('sent');
    await relay.report({worker:worker.id,task:operation.taskId,status:'sent'});
    await taskState('started');
  }
  await sendCloud('DONE',job,operation.taskId,{fromLabel:worker.id,strictDone:true,clientRequestId:'DONE-'+control});
  assert.equal((await tool(root,'mail_admin',{action:'dot-worker-list',job})).workers.find(w=>w.id===worker.id).state,'idle');
  await taskState('done');
  // Controls are not participation; the worker's own task mail is.
  engagedBefore=[claude,codex,worker.id].sort();
  assert.deepEqual((await room()).participants.engagedIds,engagedBefore);
  // A room where the Dot only took up controls: the worker took part, the Dot did not.
  const onlySubject=sha('console lead 2');
  const {job:dotOnly}=await web('project',{hostId:pc.hostId,projectId:project.id,roomName:'Dot only',requestId:randomUUID()});
  const onlyLeaseId=randomBytes(12).toString('hex'),onlyLead='mdg_'+onlyLeaseId+'_'+fresh();
  await tool(root,'mail_admin',{action:'lead-lease',job:dotOnly,subject:onlySubject,keyId:onlyLeaseId,tokenHash:sha(onlyLead)});
  const onlyAdmin=args=>api(f,{'Madang-Session':onlySubject}).tool(onlyLead,'mail_admin',{job:dotOnly,request:randomUUID(),...args});
  const spawned=await onlyAdmin({action:'dot-worker-spawn',dot,workers:[{effort:'high',count:1}],brief:scoped('only'),apply:true});
  const onlyWorker=spawned.workers[0],onlySpawn=spawned.operations[0];
  await calls.start(onlyWorker,onlySpawn.controlId);
  await sendCloud('DONE',dotOnly,onlySpawn.taskId,{fromLabel:onlyWorker.id,strictDone:true,clientRequestId:'DONE-'+onlySpawn.controlId});
  const {operations:[bell]}=await onlyAdmin({action:'dot-worker-send',worker:onlyWorker.id,body:scoped('again')});
  const onlyRelay=await calls.claim('~agent/'+onlyWorker.rootId,bell.controlId,'dispatch');
  await onlyRelay.report({worker:onlyWorker.id,task:bell.taskId,status:'sent'});
  await sendCloud('DONE',dotOnly,bell.taskId,{fromLabel:onlyWorker.id,strictDone:true,clientRequestId:'DONE-'+bell.controlId});
  const onlyRoom=await web('room?job='+dotOnly);
  assert(!onlyRoom.messages.some(m=>m.id===bell.controlId));
  assert(!onlyRoom.messages.some(m=>m.replyTo===bell.controlId));
  assert.deepEqual(onlyRoom.participants.engagedIds,[onlyWorker.id]);
  assert.deepEqual(onlyRoom.participants.dotWorkers.map(w=>w.id),[onlyWorker.id]);
  // The connected Dot is still offered here although it never took part.
  assert.deepEqual(dotTargets(onlyRoom),[[approved.dot,true],[dot,false]]);
  const {subscriptions}=await tool(root,'mail_admin',{action:'subscriptions'});
  for(const sub of subscriptions.filter(x=>x.state==='active'))
    await tool(root,'mail_admin',{action:'subscription-stop',subscriptionId:sub.id});
  // A connected Dot with no subscription stays visible, disabled.
  assert.deepEqual((await room()).targets.filter(t=>t.kind==='dot').map(t=>[t.id,t.online,t.disabled]),[[approved.dot,false,true],[dot,false,true]]);
  assert.deepEqual(dotTargets(await web('room?job='+dotOnly)),[[approved.dot,true],[dot,true]]);
  console.log('PASS Console answers worker QUESTION and BLOCKED with atomic dispatch and idempotent receipts');
  } finally { receiver.close(); receiver.closeAllConnections(); }
  if (process.argv.includes('--recovery')) {
    await web('actions', await action('send', 'lost response', [codex,claude]));
    const [lost, running] = await claim();
    await report(running.id, 'started');
    await new Promise(resolve => setTimeout(resolve, 31000));
    const offered = await claim();
    assert.deepEqual(offered.map(t => t.id), [lost.id]);
    await report(lost.id, 'started');
    await report(lost.id, 'started', undefined, 409);
    for(const task of [running,lost]) await report(task.id, 'DONE', 'complete');
    assert.deepEqual(await claim(), []);
    assert.equal((await inbox()).pendingAccepts,2);
    for(const task of [running,lost]){
      const done=(await room()).messages.find(m=>m.replyTo===task.id && m.kind==='DONE');
      await web('actions', await action('accept','',[],done.id));
    }
    assert.equal((await inbox()).pendingAccepts,0);
    console.log('PASS return unstarted task after loss without reissuing a started task');
  }
  const {job:other,permit}=await addPc(f,root,web,'laptop',{id:'docs',name:'Docs'});
  await permit('ask-read');
  const isolated=await web('room?job='+other),otherpc=isolated.targets.find(t=>t.kind==='pc').id;
  assert.deepEqual(isolated.participants.dotWorkers,[]);
  assert.deepEqual(isolated.participants.agents,[]);
  await web('actions',{job:other,requestId:randomUUID(),expectedRevision:isolated.revision,
    permission:isolated.permission,op:'send',body:'review',targetIds:[otherpc]});
  const rooms=(await web('rooms')).rooms;
  assert.equal(rooms.find(r=>r.job===other).pendingApprovals,1);
  assert.equal(rooms.find(r=>r.job===job).pendingApprovals,0);
  // What nobody approved in time no longer counts in the Inbox.
  const over=Date.now()-1;
  await inStore(f,db=>{for(const table of ['console_approvals','console_tasks'])db.prepare(`UPDATE ${table} SET expires=? WHERE job=?`).run(over,other);});
  assert.equal((await web('rooms')).rooms.find(r=>r.job===other).pendingApprovals,0);
  // It never ran, and the owner hears of it from any room.
  const missed=(await web('room?job='+other)).messages.find(m=>m.to===otherpc);
  assert.equal(missed.state,'expired');
  assert.deepEqual((await web('rooms')).rooms.map(r=>[r.job,r.stoppedRequests]).filter(([,ids])=>ids.length),[[other,[missed.id]]]);
  assert.deepEqual((await room()).participants.agents,[]);
  // Console PC profile keys are marked for the Key Manager and never repeated among the room's agents.
  const listed=(await tool(root,'mail_admin',{action:'key-list'})).keys;
  for(const label of [codex,claude,otherpc]) assert.equal(listed.find(k=>k.label===label).managedBy,'console');
  // A shared agent key shows only this room's own activity, never its use in another room.
  const helperId=randomBytes(8).toString('hex'),helper='mdg_'+helperId+'_'+fresh();
  await tool(root,'mail_admin',{action:'key-issue',keyId:helperId,label:'helper',rooms:[job,other],
    tokenHash:sha(helper)});
  assert.equal((await tool(root,'mail_admin',{action:'key-list',label:'helper'})).keys[0].managedBy,undefined);
  await tool(helper,'mail_send',{job:other,to:'pc',kind:'REPORT',body:'elsewhere',clientRequestId:randomUUID()});
  assert.deepEqual((await room()).participants.agents,[{id:helperId,label:'helper',lastUsedAt:null}]);
  assert.deepEqual((await web('room?job='+other)).participants.agents.map(a=>a.label),['helper']);
  assert.notEqual((await web('room?job='+other)).participants.agents[0].lastUsedAt,null);
  // An agent that nobody started from the Console asks the owner too. It gets the answer as mail; nothing is started for it.
  const asks=async(label,fields)=>(await tool(label,'mail_send',{job:other,to:'pc',clientRequestId:randomUUID(),...fields})).id;
  const waitingFor=async()=>(await web('rooms')).rooms.find(r=>r.job===other).questions.map(q=>q.id);
  const own={...await action('answer','blue',[]),job:other};
  const told=(await tool(root,'mail_send',{job:other,to:'helper',kind:'INSTRUCTION',body:'paint it',clientRequestId:randomUUID()})).id;
  const shown=async id=>{const m=(await web('room?job='+other)).messages.find(m=>m.id===id);return [m.state,m.actions];};
  assert.deepEqual(await shown(told),['unread',['withdraw']],'an instruction nobody has read is neither running nor finished');
  const alone=await asks(helper,{kind:'QUESTION',body:'may I start?'}),colour=await asks(helper,{kind:'QUESTION',body:'which colour?',replyTo:told});
  assert.deepEqual(await waitingFor(),[colour,alone]);
  const at=async()=>{const r=await web('room?job='+other);return {expectedRevision:r.revision,permission:r.permission,requestId:randomUUID()};};
  assert.deepEqual((await web('room?job='+other)).messages.find(m=>m.id===colour).actions,['answer']);
  const answered=(await web('actions',{...own,...await at(),relatedId:colour})).receipt.sent[0];
  assert.deepEqual(await waitingFor(),[alone]);
  const got=(await tool(helper,'mail_read',{job:other,for:'helper'})).messages.find(m=>m.id===answered);
  assert.deepEqual([got.provenance,got.replyTo,got.body],['owner_answer',colour,'blue']);
  assert.equal((await device('claim',{labels:[codex,claude]})).tasks.length,0);
  assert.deepEqual(await shown(told),['delivered',['withdraw']]);
  const later2=await asks(helper,{kind:'QUESTION',body:'and the frame?',replyTo:told});
  assert.deepEqual(await waitingFor(),[later2,alone]);
  assert.deepEqual(await shown(told),['question',['withdraw']]);
  await asks(helper,{kind:'DONE',body:'painted',replyTo:told,strictDone:true});
  assert.deepEqual(await waitingFor(),[alone]);
  assert.deepEqual(await shown(told),['done',[]]);
  const second=(await tool(root,'mail_send',{job:other,to:'helper',kind:'INSTRUCTION',body:'paint more',clientRequestId:randomUUID()})).id;
  await web('actions',{...own,...await at(),op:'withdraw',body:'',relatedId:second});
  assert.deepEqual(await shown(second),['withdrawn',[]]);
  await web('actions',{...own,...await at(),relatedId:alone});
  assert.deepEqual(await waitingFor(),[]);
  console.log('PASS the Inbox shows and answers the questions of an agent with no Console task');
  // A result awaiting acceptance stays actionable with its instruction after 200 newer messages.
  const waiting=(await web('actions',await action('send','old work',[codex]))).receipt.sent[0];
  assert((await claim()).some(t=>t.id===waiting));
  await report(waiting,'started');
  await report(waiting,'DONE','old result');
  const done=(await room()).messages.find(m=>m.replyTo===waiting && m.kind==='DONE').id;
  for(let i=0;i<201;i++)
    await tool(helper,'mail_send',{job,to:'pc',kind:'REPORT',body:'filler '+i,clientRequestId:'filler-'+i});
  const later=await room();
  assert.equal((await inbox()).pendingAccepts,1);
  assert.ok(later.messages.length>200);
  const ids=later.messages.map(m=>m.id);
  assert(ids.includes(waiting),'the root instruction is in the room');
  assert.deepEqual(later.messages.find(m=>m.id===done).actions,['accept']);
  assert(ids.indexOf(waiting)<ids.indexOf(done) && ids.indexOf(done)<ids.length-200,'older messages keep their order');
  // Participation spans the room's whole history, not only the visible page.
  assert.deepEqual(later.participants.engagedIds,[...engagedBefore,'helper'].sort());
  const lastAt=later.participants.agents.find(a=>a.label==='helper').lastUsedAt;
  assert.equal(new Date(lastAt).toISOString(),lastAt);
  await web('actions',await action('accept','',[],done));
  assert.equal((await inbox()).pendingAccepts,0);
  console.log('PASS Inbox counts and room participants stay actionable, current and room-local');
  await admin({ op: 'revoke' });
  await web('rooms', null, 401);
  await call('/console/api/auth/password', { password }, { Origin: origin });
  // One failed OAuth attempt above and four failed console attempts share the same address.
  for (let i = 0; i < 4; i++)
    await call('/console/api/auth/password', { password: legacy }, { Origin: origin }, 401);
  await consent(password, 0, 429);
  console.log('PASS connector and console share the password attempt limit');
  console.log(
    'PASS console access, atomic batch, retry, question, answer, acceptance, withdrawal, replacement and revocation',
  );
} finally {
  await f.cleanup();
}
