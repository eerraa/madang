// Dot workers from the Console: start, send, add, check and end, what each request may carry and from which device.
// Against a disposable Worker. No live provider calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {fixture} from './server-fixture.mjs';
import {api,authorizeAt} from './server-client.mjs';
import {manager,takeOver} from './trust-fixture.mjs';
import {DOT_WORKER_EFFORTS,DOT_WORKER_MODELS} from '../src/dot/workers.mts';
import {DIRECT_CONTROL} from '../src/dot/direct.mts';
import {codeOf,dotCalls,scoped,withAccess} from './dot-call-fixture.mjs';
import {addPc,alone,dot,setup as setupDot} from './dot-fixture.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const fresh=()=>randomBytes(32).toString('base64url');
// What the room says about new workers on a Dot.
const offer=fields=>({available:true,reason:null,open:0,busy:0,...fields});

async function setup(t,options){
  const x=await setupDot(t,options),{f,root,web,job,admin}=x;
  const room=(name=job)=>web('room?job='+name);
  const spawnBody=async(fields={})=>({op:'spawn',job,request:randomUUID(),
    dot,model:'gpt-6.2-sol',effort:'high',...fields,brief:scoped(fields.brief??'console brief')});
  const sendBody=async(worker,fields={})=>({op:'send',job,request:randomUUID(),
    worker,...fields,body:scoped(fields.body??'console work')});
  // Something more for what a worker is at, as the page sees it now.
  const addBody=async(worker,fields={})=>({op:'add',job,request:randomUUID(),worker,
    expectedOpId:(await x.shown(worker)).opId,body:'Look at the phone width too.',...fields});
  const takes=async id=>{const {canSend,canAdd,noAddition}=await x.shown(id);return [canSend,canAdd,noAddition];};
  const notAdded=async(input,status=409)=>{const {error,reason}=await web('dot-worker',input,status);return [error,reason];};
  const otherRoom=async()=>(await web('project',{hostId:x.pc.hostId,projectId:'demo',roomName:'Elsewhere',requestId:randomUUID()})).job;
  // Started from the Console, at work with its brief, or done with it.
  const start=async(fields)=>{const {worker}=await web('dot-worker',await spawnBody(fields));await x.deliver(worker.id);return worker;};
  const idle=async(fields)=>{const w=await start(fields);await x.finish(w.id);return w;};
  const target=async(id=dot)=>(await room()).targets.find(d=>d.id===id);
  const stopSubscriptions=async()=>{
    for(const s of (await admin('subscriptions')).subscriptions.filter(s=>s.state==='active'))
      await admin('subscription-stop',{subscriptionId:s.id});
  };
  return {...x,room,spawnBody,sendBody,addBody,takes,notAdded,otherRoom,start,idle,target,stopSubscriptions,
    // The controls the Dot can still take up.
    open:async w=>(await x.mail.read(dot,await x.control(w))).messages.map(m=>m.id)};
}

test('Console reopens a worker question when the Dot declines an answer and can deliver a new answer',async t=>{
  const x=await setup(t),{web,room,job}=x,w=await x.start(),{taskId}=await x.turn(w.id);
  const q=await x.finish(w.id,'QUESTION','Which one?');
  const respond=async(status,body)=>{
    const page=await room(), worker=page.participants.dotWorkers.find(x=>x.id===w.id);
    assert.deepEqual([page.messages.find(x=>x.id===taskId).state,worker.activeOp,worker.answerId,
      page.messages.find(x=>x.id===q.id).actions],['question',{kind:'spawn',outcome:'sent'},q.id,['answer']]);
    assert((await web('rooms')).rooms.find(r=>r.job===job).questions.some(x=>x.id===q.id));
    const result=await web('actions',{op:'answer',job,relatedId:q.id,requestId:randomUUID(),targetIds:[],body,
      expectedRevision:page.revision,permission:page.permission});
    await x.look(w.id);await x.ack(w.id);
    await x.report(w.id,{status});
    return result.receipt.sent[0];
  };
  const rejected=await respond('rejected','first');
  const delivered=await respond('sent','second');
  const inbox=(await x.mail.read(w.id,job)).messages;
  assert(!inbox.some(m=>m.id===rejected));
  assert(inbox.some(m=>m.id===delivered && m.body==='second'));
  assert.equal((await x.shown(w.id)).answerId,null);
});

test('Console spawn with a brief starts one worker, shows its state and replays idempotently',async t=>{
  const x=await setup(t),{web,room,job,mail}=x;
  assert.deepEqual((await room()).dotWorkerOptions,{models:[...DOT_WORKER_MODELS],defaultModel:DOT_WORKER_MODELS[0],
    efforts:[...DOT_WORKER_EFFORTS],defaultEffort:'max'});
  assert.deepEqual((await x.target()).dotWork,offer());
  const body=await x.spawnBody(),started=Date.now(),r=await web('dot-worker',body),w=r.worker;
  assert.deepEqual(Object.keys(r).sort(),['next','ok','op','operation','replayed','request','taskId','worker']);
  assert.deepEqual([r.ok,r.op,r.request,r.replayed,r.next],[true,'spawn',body.request,false,'wait']);
  assert.deepEqual([w.controlledBy,w.state,w.job,w.dot],['owner','busy',job,dot]);
  assert.deepEqual(w.model,{requested:'gpt-6.2-sol'});
  assert.deepEqual(w.effort,{requested:'high'});
  assert.deepEqual(Object.keys(r.operation).sort(),['kind','opId','outcome','taskId']);
  assert.deepEqual([r.operation.kind,r.operation.outcome,r.operation.taskId],['spawn','queued',r.taskId]);
  assert.match(r.taskId,/^m\d+$/);
  for(const field of ['subject','controller','controlId','claimId','access'])assert(!JSON.stringify(r).includes('"'+field+'"'),field);
  // The brief is an INSTRUCTION to the worker in this room, never inside a control.
  const task=(await room()).messages.find(m=>m.id===r.taskId);
  assert.deepEqual([task.kind,task.to,task.body],['INSTRUCTION',w.id,scoped('console brief')]);
  const {controlId}=await x.turn(w.id),asked=(await mail.read(dot,await x.control(w.id))).messages;
  assert.deepEqual(asked.map(m=>[m.id,m.body]),[[controlId,DIRECT_CONTROL]]);
  assert(!JSON.stringify(asked).includes('console brief'));
  assert.deepEqual((await x.target()).dotWork,offer({open:1,busy:1}));
  assert.deepEqual([(await x.shown(w.id)).canSend,(await x.shown(w.id)).activeOp],[false,{kind:'spawn',outcome:'queued'}]);
  const {d}=await x.look(w.id);
  assert.deepEqual([d.args.model,d.args.reasoning_effort,d.args.fork_turns,d.worker,d.expectedPath],['gpt-6.2-sol','high','none',w.id,w.path]);
  await x.deliver(w.id);
  // The worker itself reads the brief with the key it gets for its code.
  assert.deepEqual((await mail.read(w.id,job)).messages.map(m=>[m.id,m.body]),[[r.taskId,scoped('console brief')]]);
  assert.deepEqual(await x.open(w.id),[]);
  // Replays return the same worker and task; another payload under the same request is a conflict.
  const replay=await web('dot-worker',body);
  assert.deepEqual([replay.replayed,replay.worker.id,replay.taskId,replay.operation.opId],[true,w.id,r.taskId,r.operation.opId]);
  assert.deepEqual(Object.keys(replay).sort(),Object.keys(r).sort());
  assert.equal((await web('dot-worker',{...body,brief:'changed'},409)).error,'request_conflict');
  assert.equal((await x.list()).workers.length,1);
  const row=await x.shown(w.id);
  assert.deepEqual([row.controlledBy,row.canSend,row.answerId,row.activeOp],['owner',false,null,{kind:'spawn',outcome:'sent'}]);
  const until=await x.store(db=>Number(db.prepare('SELECT expires FROM delivery_deadlines WHERE event_id=?').get('evt_'+controlId).expires));
  assert(until>started && until<=Date.now()+86400000,'the start has a wake deadline');
});

test('Console sends to idle workers of its own and of a lead, takes nothing else, and starts more with eight open',async t=>{
  const x=await setup(t),{web,job,otherRoom}=x;
  const a=await x.start();
  assert.equal((await web('dot-worker',await x.sendBody(a.id),409)).error,'worker_busy');
  const lead=await x.lease(),b=(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped('For the lead.'),apply:true})).workers[0];
  assert.equal((await web('dot-worker',await x.sendBody(b.id),409)).error,'worker_busy');
  await x.work(b.id);await x.finish(a.id);
  assert.deepEqual((await x.room()).participants.dotWorkers.map(w=>[w.id,w.controlledBy,w.state,w.canSend,w.activeOp,w.answerId]),
    [[a.id,'owner','idle',true,null,null],[b.id,'lead','idle',true,null,null]]);
  for(const w of [a,b]){
    const body=await x.sendBody(w.id),sent=await web('dot-worker',body);
    assert.deepEqual([sent.op,sent.replayed,sent.worker.id,sent.worker.state,sent.operation.kind,sent.operation.outcome],['send',false,w.id,'busy','dispatch','queued']);
    assert.equal((await web('dot-worker',body)).taskId,sent.taskId);
    assert.equal((await web('dot-worker',{...body,body:'other'},409)).error,'request_conflict');
    const {d}=await x.look(w.id);
    assert.deepEqual([d.worker,d.args.target,d.task],[w.id,w.path,sent.taskId]);
    await x.ack(w.id);
    assert.deepEqual([(await x.shown(w.id)).canSend,(await x.shown(w.id)).activeOp],[false,{kind:'dispatch',outcome:'claimed'}]);
    assert.equal((await web('dot-worker',await x.sendBody(w.id),409)).error,'worker_busy');
  }
  // Only an immutable worker ID in this exact room, and only the fields of the page.
  await web('dot-worker',await x.sendBody(a.alias),400);
  assert.equal((await web('dot-worker',await x.sendBody('dw'+'f'.repeat(24)),403)).error,'worker_not_found');
  const other=await otherRoom(),far=await web('dot-worker',await x.spawnBody({job:other}));
  assert.equal((await web('dot-worker',await x.sendBody(far.worker.id),403)).error,'worker_not_found');
  assert.equal((await web('dot-worker',{...await x.sendBody(a.id),extra:true},400)).error,'잘못된 요청입니다.');
  for(const field of ['subject','answerTo','alias','count','ownerOverride'])
    await web('dot-worker',{...await x.sendBody(a.id),[field]:'x'},400);
  for(const fields of [{count:2},{ownerOverride:true},{subject:'x'},{model:'gpt-x'},{op:'attach'}])
    await web('dot-worker',{...await x.spawnBody(),...fields},400);
  const eight=[];
  for(let n=0;n<8;n++)eight.push(await web('dot-worker',await x.spawnBody()));
  assert(eight.every(r=>r.operation.outcome==='queued'));
  assert.deepEqual((await x.target()).dotWork,offer({open:11,busy:11}));
});

test('Console adds to what a worker is at: once, to the work the owner saw and to no other, and wakes nobody',async t=>{
  const x=await setup(t),{web,room,job,mail,addBody,takes,notAdded}=x,w=(await x.start()).id,{taskId,controlId}=await x.turn(w);
  const added=async()=>(await room()).messages.filter(m=>m.addition);
  assert.deepEqual(await takes(w),[false,true,undefined]);
  const body=await addBody(w),sent=await web('dot-worker',body);
  assert.deepEqual(Object.keys(sent).sort(),['addedId','next','ok','op','replayed','request','taskId','worker']);
  assert.deepEqual([sent.op,sent.replayed,sent.worker.id,sent.worker.state,sent.taskId],['add',false,w,'busy',taskId]);
  // Its answer was lost: the same request adds nothing twice.
  const again=await web('dot-worker',body);
  assert.deepEqual([again.replayed,again.addedId],[true,sent.addedId]);
  assert.deepEqual(await notAdded({...body,body:'Something else.'}),['request_conflict',undefined]);
  // The Dot gets nothing, and the worker is still at the same turn.
  assert.deepEqual([await x.open(w),(await x.shown(w)).opId],[[],body.expectedOpId]);
  // Not to other work than the owner saw, not longer than the worker is told at once, and only what an addition has.
  assert.deepEqual(await notAdded(await addBody(w,{expectedOpId:randomUUID()})),['worker_changed',undefined]);
  for(const text of ['x'.repeat(4097),' '])assert.deepEqual(await notAdded(await addBody(w,{body:text}),400),['invalid_body',undefined]);
  for(const fields of [{expectedOpId:undefined},{recheck:false},{lead:{helpers:[]}}])await web('dot-worker',await addBody(w,fields),400);
  // The room says that it is an addition, and whether the worker has it: it comes with the answer to its next report. So does the full history.
  const kept=async()=>(await web('history-room?job='+encodeURIComponent(job))).messages.filter(m=>m.addition).map(m=>[m.id,!!m.deliveredAt]);
  assert.deepEqual((await added()).map(m=>[m.id,m.kind,m.to,m.replyTo,m.body,m.addition]),[[sent.addedId,'NOTICE',w,taskId,body.body,'waiting']]);
  assert.deepEqual(await kept(),[[sent.addedId,false]]);
  const told=await mail.send(job,{fromLabel:w,to:'pc',kind:'REPORT',replyTo:taskId,clientRequestId:'REPORT-'+controlId+'-1',body:'Halfway.'});
  assert.match(told.added,/<added>\nLook at the phone width too\.\n<\/added>$/);
  assert.deepEqual([(await added()).map(m=>m.addition),await kept()],[['received'],[[sent.addedId,true]]]);
  // It asks: the answer is the place for more. With the answer it goes on in a new turn.
  const q=await x.finish(w,'QUESTION','Which one?'),asking=await room();
  assert.deepEqual([await takes(w),await notAdded(await addBody(w))],[[false,false,'asks'],['worker_not_at_work','asks']]);
  await web('actions',{op:'answer',job,relatedId:q.id,requestId:randomUUID(),targetIds:[],body:'The first.',expectedRevision:asking.revision,permission:asking.permission});
  assert.deepEqual(await notAdded(await addBody(w,{expectedOpId:body.expectedOpId})),['worker_changed',undefined]);
  await x.deliver(w);
  await web('dot-worker',await addBody(w,{body:'And at the dark colours.'}));
  assert.match((await x.finish(w)).message,/dark colours/);await x.finish(w,'DONE','Done, dark too.');
  // Done: there is nothing to add to, and it takes a task of its own.
  assert.deepEqual([await takes(w),await notAdded(await addBody(w))],[[true,undefined,undefined],['worker_not_at_work','none']]);
});

test('nothing is added to a task once the Dot has refused its start after all: whatever its worker sends from then on is refused',async t=>{
  const x=await setup(t,{look:'again'});
  const lead=await x.lease(),w=(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped('Fix it.'),apply:true})).workers[0].id;
  await x.look(w);await x.ack(w);
  // It has answered already, and its first DONE went back to it.
  assert.match((await x.finish(w)).message,/does not count as finished yet/);
  assert.deepEqual(await x.takes(w),[false,true,undefined]);
  await x.report(w,{status:'rejected'});
  await assert.rejects(x.finish(w,'DONE','Looked again.'),/worker_generation_mismatch/);
  assert.deepEqual([await x.takes(w),await x.notAdded(await x.addBody(w))],[[false,false,'lost'],['worker_not_at_work','lost']]);
});

test('only a device that may approve adds to a task: what its worker is at may do more than another device hands out',async t=>{
  const x=await setup(t),{job}=x,work=await x.enroll('work'),approver=await x.enroll('approve');
  const start=async()=>(await approver.call('dot-worker',{op:'spawn',job,request:randomUUID(),dot,model:'gpt-6.2-sol',effort:'high',brief:scoped('x')})).worker.id;
  const add=async(client,id,status)=>{
    const {participants}=await client.call('room?job='+job),{opId,canAdd,noAddition}=participants.dotWorkers.find(w=>w.id===id);
    const {error,reason}=await client.call('dot-worker',{op:'add',job,request:randomUUID(),worker:id,expectedOpId:opId,body:'and the files'},status);
    return [canAdd,noAddition,error,reason];
  };
  const refused=[false,'device','device_access','device'],taken=[true,undefined,undefined,undefined];
  const w=await start();
  assert.deepEqual([await add(work,w,403),await add(approver,w)],[refused,taken],'while it waits to start');
  assert.match((await x.deliver(w)).args.message,/What this task may do: read, edit and run/);
  assert.deepEqual([await add(work,w,403),await add(approver,w)],[refused,taken],'and at work');
});

test('what a task that may do more than read asks is answered only from a device that may approve, a read-only one from each',async t=>{
  const x=await setup(t),{job}=x,work=await x.enroll('work'),approver=await x.enroll('approve');
  const asks=async(client,fields)=>{
    const {id}=(await client.call('dot-worker',{op:'spawn',job,request:randomUUID(),dot,model:'gpt-6.2-sol',effort:'high',brief:scoped('x'),...fields})).worker;
    await x.deliver(id);
    await x.finish(id,'QUESTION','Which one?');
    return id;
  };
  // Whether the page offers it with the worker and with the question, and what comes of it.
  const answer=async(client,id,status)=>{
    const r=await client.call('room?job='+job),{answerId,attentionMessageId:q}=r.participants.dotWorkers.find(w=>w.id===id);
    const {error}=await client.call('actions',{op:'answer',job,relatedId:q,requestId:randomUUID(),targetIds:[],body:'The first.',
      expectedRevision:r.revision,permission:r.permission},status);
    return [answerId===q,r.messages.find(m=>m.id===q).actions,error];
  };
  const refused=[false,[],'device_access'],taken=[true,['answer'],undefined];
  for(const fields of [{},{lead:{helpers:[]}}]){
    const edits=await asks(approver,fields),reads=await asks(work,fields);
    assert.deepEqual([await answer(work,edits,403),await answer(approver,edits),await answer(work,reads)],[refused,taken,taken]);
  }
});

test('a Console addition follows the active checker and a committed one replays its original receipt',async t=>{
  const x=await setup(t,{look:'new'}),{web,addBody,takes,notAdded}=x,w=(await x.start()).id;
  const body=await addBody(w),{addedId}=await web('dot-worker',body);
  // A result that may have changed something gets the second look.
  await x.store(db=>db.prepare('INSERT INTO console_modes VALUES(?,?,?)').run(db.prepare('SELECT active_task_id AS id FROM dot_agents WHERE agent_id=?').get(w).id,x.job,'dot'));
  await x.finish(w);await x.finish(w,'DONE','Done, on the phone too.');
  const [author,next,...more]=(await x.room()).participants.dotWorkers.map(a=>a.id);
  assert.deepEqual([author,next===w,more],[w,false,[]]);
  // Until it has started for certain, the task may still go back to the first.
  assert.deepEqual([await takes(next),await notAdded(await addBody(next))],[[false,false,'starting'],['worker_not_at_work','starting']]);
  assert.deepEqual(await notAdded(await addBody(w)),['worker_not_at_work','starting']);
  await x.deliver(next);
  const added=await web('dot-worker',await addBody(w,{body:'Also check contrast.'}));
  assert.equal(added.taskId,(await x.turn(next)).taskId);
  assert.match((await x.finish(next)).message,/Also check contrast/);
  const again=await web('dot-worker',body);
  assert.deepEqual([again.replayed,again.addedId,again.worker.id],[true,addedId,w]);
});

test('a refused spawn shows the report summary of the Dot in the worker list and the room; a spawned one does not',async t=>{
  const x=await setup(t),ok=await x.start({brief:'works'});
  const {worker:bad,taskId}=await x.web('dot-worker',await x.spawnBody({brief:'refused'})),okTask=(await x.turn(ok.id)).taskId;
  await x.ack(bad.id);
  await x.report(bad.id,{status:'rejected'},{body:'  Single-task spawn refused  '});
  const failed=await x.turn(bad.id);
  assert.deepEqual([failed.outcome,failed.reportSummary],['failed','Single-task spawn refused']);
  assert(!('reportSummary' in await x.turn(ok.id)));
  const {messages}=await x.room(),refused=messages.find(m=>m.id===taskId);
  assert.deepEqual([refused.state,refused.dotReport],['failed','Single-task spawn refused']);
  assert(messages.some(m=>m.id===okTask));
  assert(messages.every(m=>m.id===taskId||!('dotReport' in m)));
});

test('the Console gives no new work into a closed room or one that is not there',async t=>{
  const x=await setup(t),{web}=x,closed=await x.otherRoom(),body=await x.spawnBody({job:closed});
  assert.equal((await x.admin('room-close',{job:closed})).closed,true);
  assert.equal((await web('dot-worker',body,403)).error,'room_closed');
  assert.equal((await web('dot-worker',{...body,job:'console/missing'},403)).error,'room_unavailable');
});

test('a committed Console request replays whatever has changed since; new work is checked again',async t=>{
  const x=await setup(t),{web}=x,body=await x.spawnBody(),first=await web('dot-worker',body);
  await x.stopSubscriptions();
  const again=await web('dot-worker',body);
  assert.deepEqual([again.replayed,again.worker.id,again.taskId,again.operation.opId],[true,first.worker.id,first.taskId,first.operation.opId]);
  assert.equal((await web('dot-worker',{...body,brief:'changed'},409)).error,'request_conflict');
  assert.equal((await web('dot-worker',{...body,request:randomUUID()},403)).error,'dot_not_subscribed');
});

test('a Dot without a live subscription offers no worker work and refuses spawn and send',async t=>{
  const x=await setup(t),{web}=x,idle=await x.idle();
  await x.stopSubscriptions();
  const target=await x.target();
  assert.equal(target.disabled,true);
  assert.deepEqual(target.dotWork,offer({available:false,reason:'not_subscribed',open:1}));
  assert.equal((await x.shown(idle.id)).canSend,false);
  assert.equal((await web('dot-worker',await x.spawnBody(),403)).error,'dot_not_subscribed');
  assert.equal((await web('dot-worker',await x.sendBody(idle.id),403)).error,'dot_not_subscribed');
  await x.subscribe(x.cloud,dot);
  assert.deepEqual([(await x.target()).disabled,(await x.target()).dotWork],[false,offer({open:1})]);
  assert.equal((await x.shown(idle.id)).canSend,true);
  assert.equal((await web('dot-worker',await x.sendBody(idle.id))).worker.id,idle.id);
});

test('a configured mixed-case, dotted Dot label over 40 characters reaches room and spawn',async t=>{
  const long='Dot.Alpha_01'+'-long'.repeat(8);
  assert(long.length>40 && long.length<=64);
  const x=await setup(t,{labels:[dot,long],also:[long]}),{web,admin}=x;
  await admin('dot-role',{role:'workers',dot:long,roleRevision:(await x.status()).dots.find(d=>d.label===long).roleRevision});
  await x.subscribe(x.clouds[long],long);
  assert.deepEqual((await x.target(long)).dotWork,offer());
  const r=await web('dot-worker',await x.spawnBody({dot:long}));
  assert.deepEqual([r.worker.dot,r.replayed],[long,false]);
});

test('read and view devices are refused; a work device reaches the endpoint',async t=>{
  const f=await fixture();
  t.after(()=>f.cleanup());
  const origin='https://console.example.invalid';
  f.initDisposable(origin);
  await f.start({test:true});
  const {PC_KEY:root,OWNER_PASSPHRASE:pass}=JSON.parse(readFileSync(join(f.home,'secrets.json')));
  const {send:raw,rpc,tool}=api(f),uri='http://127.0.0.1:9999/cb';
  const {client_id}=(await raw('/oauth/register',JSON.stringify({client_name:'test',redirect_uris:[uri],
    token_endpoint_auth_method:'none'}),{'Content-Type':'application/json'})).json();
  const cloud=await authorizeAt(origin)(raw,client_id,uri,pass,dot),call=withAccess(tool),mail=dotCalls((name,args)=>call(cloud,name,args),dot);
  await tool(root,'mail_admin',{action:'dot-role',role:'workers',dot,roleRevision:(await tool(root,'mail_status')).dots.find(d=>d.label===dot).roleRevision});
  await tool(root,'mail_admin',{action:'dot-look',dot,look:'off'});
  const hook=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const event=JSON.parse(body);
    if(event.type==='verification')return res.end(JSON.stringify({challenge:event.challenge}));
    res.statusCode=503;res.end();
  }).listen(0,'127.0.0.1');
  t.after(()=>{hook.close();hook.closeAllConnections();});
  await new Promise(resolve=>hook.once('listening',resolve));
  await rpc(cloud,'events/subscribe',{name:'mail.received',arguments:{to:dot},
    delivery:{mode:'webhook',url:'http://127.0.0.1:'+hook.address().port+'/mail',secret:'whsec_'+randomBytes(32).toString('base64')}});
  const admin=body=>fetch(f.base+'/console/admin',{method:'POST',
    headers:{Authorization:'Bearer '+root,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const browser=()=>{
    const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'P-256'});
    const {x,y}=publicKey.export({format:'jwk'});
    const key=Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),Buffer.from(y,'base64url')]).toString('base64url');
    const b={cookie:'',csrf:''};
    async function call(op,input,status=200){
      const path='/console/api/'+op,method=input?'POST':'GET',body=input?JSON.stringify(input):undefined;
      const time=String(Date.now()),nonce=randomBytes(16).toString('base64url');
      const data=['madang-device-v1',method,origin,path,hash(body||''),b.csrf,time,nonce].join('\n');
      const signature=sign('sha256',Buffer.from(data),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
      const r=await fetch(f.base+path,{method,body,headers:{'Content-Type':'application/json',Origin:origin,Cookie:b.cookie,
        'X-CSRF-Token':b.csrf,'X-Madang-Key':key,'X-Madang-Nonce':nonce,'X-Madang-Time':time,'X-Madang-Signature':signature}});
      const cookie=r.headers.get('set-cookie')?.split(';')[0];
      if(cookie)b.cookie=cookie;
      const out=await r.json().catch(()=>({}));
      assert.equal(r.status,status,op+' '+(out.error||r.status));
      if(out.csrf)b.csrf=out.csrf;
      return out;
    }
    return Object.assign(b,{call});
  };
  const token=fresh(),password=fresh();
  assert.equal((await admin({op:'setup',hash:hash(token)})).status,200);
  const owner=browser();
  await owner.call('auth/master/setup',{token,mode:'manual',password,confirmation:password});
  const {job}=await addPc(f,root,owner.call,'desktop',{id:'demo',name:'Demo'});
  // Four workers of the owner, done with their first task.
  const workers=[];
  for(let n=0;n<4;n++){
    const {worker,taskId}=await owner.call('dot-worker',{op:'spawn',job,request:randomUUID(),dot,model:'gpt-6.2-sol',effort:'high',brief:scoped('x')});
    const {controlId,rootId}=(await tool(root,'mail_admin',{action:'dot-worker-list',job,includeTurns:true})).operations.find(o=>o.workerId===worker.id);
    await mail.start({...worker,rootId},controlId);
    await mail.send(job,{kind:'DONE',strictDone:true,replyTo:taskId,fromLabel:worker.id,clientRequestId:'DONE-'+controlId,body:'Done.'});
    workers.push({...worker,rootId});
  }
  const [idle,...others]=workers;
  const keys=await takeOver(f),security=manager(f.base,origin,root,keys);
  const enroll=async(client,access)=>{
    await client.call('auth/password',{password});
    const request=await client.call('auth/trust',{action:'request',name:'test browser'});
    const row=(await security()).requests.find(v=>v.code===request.code);
    await security({action:'approve',id:row.id,access});
    assert.equal((await client.call('auth/trust',{action:'status'})).state,'approved');
    assert.equal((await client.call('session')).access,access);
    return client;
  };
  const offered=async(client,reason)=>{
    const r=await client.call('room?job='+job);
    assert.deepEqual(r.targets.find(t=>t.id===dot).dotWork,offer({available:reason===null,reason,open:4}));
    assert.equal(r.participants.dotWorkers.find(w=>w.id===idle.id).canSend,reason===null);
  };
  const reader=await enroll(browser(),'read');
  await offered(reader,'read_access');
  const base=()=>({job,request:randomUUID()});
  const body={op:'spawn',...base(),dot,model:'gpt-6.2-astra',effort:'high',brief:scoped('x')};
  const every=[body,{op:'send',...base(),worker:idle.id,body:scoped('x')},{op:'add',...base(),worker:idle.id,expectedOpId:'x',body:'x'},{op:'check',...base(),worker:idle.id},
    {op:'retire',...base(),worker:idle.id,expectedOpId:'x',expectedEnds:alone,force:true}];
  for(const input of every)assert.equal((await reader.call('dot-worker',input,403)).error,'device_access');
  const viewer=await enroll(browser(),'view');
  await offered(viewer,'read_access');
  for(const input of every)assert.equal((await viewer.call('dot-worker',input,403)).error,'device_access');
  const work=await enroll(browser(),'work');
  await offered(work,null);
  // Only a device that may approve, with its own key, hands out more than reading.
  const approver=await enroll(browser(),'approve');
  const told=async(client,worker)=>{
    await client.call('dot-worker',{op:'send',job,request:randomUUID(),worker:worker.id,body:scoped('list the folders')});
    return (await mail.read(dot,'~agent/'+idle.rootId,{afterSeq:0})).messages
      .find(m=>m.dotAgent?.worker===worker.id).dotAgent.args.message.match(/What this task may do: (read-only|read, edit and run)/)[1];
  };
  assert.deepEqual([await told(approver,idle),await told(work,others[0])],['read, edit and run','read-only']);
});

// Work Console: dotConnected on kind:'dot' targets reports a live, current-version grant right now.
// It ignores subscriptions and room activity and leaves visibility, role, policy and availability as they were.
test('Console dot targets carry dotConnected from the live grants only',async t=>{
  const other='dot2',x=await setup(t),{f,root,call,admin,room,web,job}=x;
  // An unsubscribed, OAuth-connected Dot is connected although no delivery reaches it.
  await x.stopSubscriptions();
  let target=(await room()).targets.find(x=>x.id===dot);
  assert.equal(target.kind,'dot');assert.equal(target.dotConnected,true);
  assert.equal(target.online,false);assert.equal(target.disabled,true);assert.equal(target.role,'workers');
  await assert.rejects(call(root,'mail_send',{job,to:other,kind:'INSTRUCTION',body:'hello',clientRequestId:randomUUID()}),/dot_takes_no_work/);
  assert.equal((await room()).targets.find(x=>x.id===other),undefined);
  // The field adds nothing else: every other target field is unchanged.
  const before=(await room()).targets.find(x=>x.id===dot);
  const {dotConnected,...rest}=before,{dotConnected:earlier,...initial}=target;
  assert.deepEqual(Object.keys(before).sort(),['disabled','dotConnected','dotLook','dotWork','host','id','kind','online','providerId','role']);
  assert.deepEqual([dotConnected,earlier],[true,true]);
  assert.deepEqual(rest,initial);
  // Disconnecting the Dot ends the live grant, and the room no longer offers it.
  const roleRevision=(await call(root,'mail_status',{})).dots.find(d=>d.label===dot).roleRevision;
  await admin('dot-disconnect',{dot,roleRevision});
  assert.equal((await room()).targets.find(x=>x.id===dot),undefined);
  assert.equal((await call(root,'mail_status',{})).dots.find(d=>d.label===dot),undefined);
});

test('Console checks a worker through its Dot and shows a code that was offered again',async t=>{
  const x=await setup(t),{web,job}=x,{worker:w}=await web('dot-worker',await x.spawnBody());
  const checkBody=async(worker,fields={})=>({op:'check',job,request:randomUUID(),worker,...fields});
  const d=await x.deliver(w.id);
  await x.mail.read(w.id,job);
  assert.equal((await x.shown(w.id)).canCheck,true);
  const body=await checkBody(w.id),r=await web('dot-worker',body);
  assert.deepEqual([r.op,r.replayed,r.worker.id,r.operation.kind,r.operation.outcome,r.taskId],['check',false,w.id,'check','queued',null]);
  assert.equal((await web('dot-worker',body)).operation.opId,r.operation.opId);
  // The question names nobody's task.
  const {controlId}=await x.turn(w.id),probe=await x.mail.claim(await x.control(w.id),controlId,'check');
  assert.deepEqual(probe.d.args,{});
  await probe.report({agents:[{path:w.path,status:'running'}]});
  assert.deepEqual([(await x.get(w.id)).runtimeStatus,(await x.get(w.id)).state],['running','busy']);
  // Somebody offers the worker's code after the worker opened its inbox with it.
  assert.equal((await x.shown(w.id)).accessReused,undefined);
  await assert.rejects(x.call(x.cloud,'mail_status',{access:codeOf(d)}),/access_code_used/);
  assert.equal((await x.shown(w.id)).accessReused,true);
  await web('dot-worker',await checkBody(w.alias),400);
  await web('dot-worker',{...await checkBody(w.id),body:'x'},400);
  const far=await web('dot-worker',await x.spawnBody({job:await x.otherRoom()}));
  assert.equal((await web('dot-worker',await checkBody(far.worker.id),403)).error,'worker_not_found');
});

test('the workers open in every room are listed by Dot, and one of another room is ended from the list',async t=>{
  const x=await setup(t),{web,job}=x,a=await x.idle(),b=await x.start(),other=await x.otherRoom();
  const {worker:far}=await web('dot-worker',await x.spawnBody({job:other}));
  const {workers}=await web('dot-open'),of=id=>workers.find(w=>w.id===id);
  assert.deepEqual([of(a.id).idle,of(a.id).job,of(b.id).idle,of(b.id).state,of(far.id).idle,of(far.id).job,of(far.id).dot],[true,job,false,'busy',false,other,dot]);
  // An idle one says when it ends if nobody uses it: here, in the room and in the lead's list.
  const {endsAt}=await x.get(a.id);
  assert.ok(Date.parse(endsAt)>Date.now()+6*86400000);
  assert.deepEqual([of(a.id).endsAt,(await x.shown(a.id)).endsAt,of(b.id).endsAt,(await x.shown(b.id)).endsAt],[endsAt,endsAt,undefined,undefined]);
  const shown=of(far.id),ended=await web('dot-worker',{op:'retire',job:shown.job,request:randomUUID(),worker:shown.id,expectedOpId:shown.opId,expectedEnds:alone,force:true});
  assert.equal(ended.worker.state,'retired');
  assert.equal((await web('dot-open')).workers.some(w=>w.id===far.id),false);
});

test('Console ends one worker, also of a Dot that is not there, and no other',async t=>{
  const x=await setup(t),{web,job,mail}=x,a=await x.idle(),b=await x.start(),c=await x.start();
  const retireBody=async(worker,fields={})=>({op:'retire',job,request:randomUUID(),worker,
    expectedOpId:(await x.shown(worker)).opId,expectedEnds:alone,force:false,...fields});
  const reason=async id=>(await x.get(id)).retireReason;
  // A changed view and a busy worker are refused first. The owner confirms a busy one.
  assert.equal((await web('dot-worker',await retireBody(a.id,{expectedOpId:randomUUID()}),409)).error,'worker_changed');
  assert.equal((await web('dot-worker',await retireBody(b.id),409)).error,'worker_busy');
  // Nor is one ended without a word on who else ends.
  await web('dot-worker',await retireBody(a.id,{expectedEnds:undefined}),400);
  for(const w of [a,b])assert.equal(await reason(w.id),null);
  const body=await retireBody(a.id),one=await web('dot-worker',body);
  assert.deepEqual([one.op,one.replayed,one.worker.id,one.worker.state,one.operation.kind,one.operation.outcome],['retire',false,a.id,'retired','retire','retired']);
  assert.equal((await web('dot-worker',body)).replayed,true);
  assert.deepEqual(one.ended,[a.id]);
  await assert.rejects(mail.read(a.id,job),/agent_inactive/);
  // Ending takes access away, so it needs nobody there.
  const forced=await retireBody(b.id,{force:true});
  await x.stopSubscriptions();
  const ended=await web('dot-worker',forced);
  assert.deepEqual([ended.worker.id,ended.worker.state,ended.operation.outcome,await reason(b.id)],[b.id,'retired','retired','owner_ended']);
  await assert.rejects(mail.read(b.id,job),/agent_inactive/);
  assert.equal(await reason(c.id),null);
  assert.equal((await mail.read(c.id,job)).messages.length,1);
  const other=await x.otherRoom();
  await x.subscribe(x.cloud,dot);
  const far=await web('dot-worker',await x.spawnBody({job:other}));
  assert.equal((await web('dot-worker',{...forced,request:randomUUID(),worker:far.worker.id,expectedOpId:'x'},403)).error,'worker_not_found');
});

test('one task of the Console can go without the second look that its Dot asks for',async t=>{
  const x=await setup(t,{look:'new'}),{web}=x,tasks=[];
  const a=await x.start({recheck:false});tasks.push((await x.turn(a.id)).taskId);await x.finish(a.id);
  for(const more of [{recheck:false},{}]){
    tasks.push((await web('dot-worker',await x.sendBody(a.id,more))).taskId);
    await x.deliver(a.id);await x.finish(a.id);
  }
  await web('dot-worker',{...await x.sendBody(a.id),recheck:true},400);
  await x.store(db=>assert.deepEqual(db.prepare('SELECT * FROM dot_no_look').all().map(r=>Object.values(r)[0]).sort(),tasks.slice(0,2).sort()));
});
