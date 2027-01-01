// The workers of one Dot in several rooms of the owner: each keeps to its own room, and what is done to a room ends or stops
// its own workers only. Against a disposable Worker. No live provider calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {scoped} from './dot-call-fixture.mjs';
import {alone,dot,setup as setupDot} from './dot-fixture.mjs';

// Room B is the room of another project. Room A, a named one, can be deleted.
async function setup(t){
  const x=await setupDot(t),{web,pc}=x,{hostId}=pc,name='First room';
  await pc.device('sync',{hostId,catalog:{hostId,name:'PC',projects:[{id:'demo',name:'Demo'},{id:'other',name:'Other'}],permission:'read',
    providers:[{id:'agent',name:'Agent',host:'codex',available:true,model:'m',models:['m'],effort:'high',efforts:['high']}]}});
  const {job:B}=await web('project',{hostId,projectId:'other'});
  const {job:A}=await web('project',{hostId,projectId:'demo',roomName:name,requestId:randomUUID()});
  const room=job=>web('room?job='+job);
  const act=async(op,job,extra={},status=200)=>web('dot-worker',{op,job,request:randomUUID(),...(op==='retire'&&{expectedEnds:alone}),...extra},status);
  const start=async job=>(await act('spawn',job,{dot,model:'gpt-6.2-sol',effort:'high',brief:scoped('work in '+job)})).worker.id;
  const finish=async(job,worker)=>{
    const o=await x.turn(worker);
    return x.mail.send(job,{kind:'DONE',strictDone:true,replyTo:o.taskId,fromLabel:worker,clientRequestId:'DONE-'+o.controlId,body:'Done.'});
  };
  const idle=async job=>{const w=await start(job);await x.deliver(w);await finish(job,w);return w;};
  const manage=async(action,extra={})=>web('room-manage',{action,job:A,expectedName:name,revision:(await web('room-manage',{action:'inspect',job:A})).revision,...extra});
  return {...x,A,B,name,room,act,start,finish,idle,manage,task:(job,worker,status)=>act('send',job,{worker,body:scoped('more work')},status)};
}

test('a worker reads, writes and is reached in its own room only',async t=>{
  const x=await setup(t),{A,B,name,call,cloud,root,mail}=x,a=await x.idle(A),b=await x.start(B),d=await x.deliver(b);
  // Its control tells the Dot neither room nor project.
  for(const word of [A,B,name,'Demo'])assert(!JSON.stringify(d).includes(word),word);
  const page=await x.room(B),said=JSON.stringify([page.participants,page.targets]);
  assert.deepEqual(page.participants.dotWorkers.map(w=>w.id),[b]);
  for(const word of [a,A,name])assert(!said.includes(word),word);
  // Of the other room it shows the numbers alone.
  for(const job of [A,B]){
    const {open,busy}=(await x.room(job)).targets.find(d=>d.id===dot).dotWork;
    assert.deepEqual([open,busy],[2,1]);
  }
  for(const [job,own] of [[A,a],[B,b]]){
    assert.deepEqual((await x.list({job})).workers.map(w=>w.id),[own]);
    assert.deepEqual((await x.web('history-room?job='+job)).dotWorkers.map(w=>w.id),[own]);
  }
  await call(root,'mail_send',{job:A,kind:'NOTICE',to:'all',clientRequestId:randomUUID(),body:'room A only'});
  assert.equal((await mail.read(b,B)).messages.length,1);
  await assert.rejects(mail.read(b,A));
  await assert.rejects(mail.read(a,B));
  for(const [worker,job] of [[b,A],[a,B]])await assert.rejects(mail.send(job,{kind:'REPORT',fromLabel:worker,body:'x'}));
  for(const [worker,job] of [[a,A],[b,B]])await assert.rejects(call(cloud,'mail_read',{for:worker,job,access:undefined}));
  assert.equal((await x.task(B,a,403)).error,'worker_not_found');
  assert.equal((await x.act('check',B,{worker:a},403)).error,'worker_not_found');
  assert.equal((await x.act('retire',B,{worker:a,force:true,expectedOpId:'x'},403)).error,'worker_not_found');
});

test('a lead of one room neither sees nor reaches a worker of another',async t=>{
  const x=await setup(t),{A,B}=x,a=await x.idle(A),subject='b'.repeat(64),lead=await x.lease(subject,B);
  const view=(action,extra={})=>x.admin('dot-worker-'+action,{subject,job:B,...extra});
  const seen=await view('list',{includeRetired:true,includeTurns:true});
  assert.deepEqual([seen.workers,seen.operations],[[],[]]);
  for(const [job,extra] of [[B,{}],[A,{}]])
    await assert.rejects(x.admin('dot-worker-check',{subject,job,worker:a,request:randomUUID(),...extra}),/worker_not_found|worker_lease_required/);
  await assert.rejects(lead('send',{worker:a,body:scoped('mine now')}),/worker_not_found/);
  const own=(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped('mine'),apply:true})).workers[0];
  assert.deepEqual((await view('list')).workers.map(w=>w.id),[own.id]);
  assert.equal((await x.get(a)).state,'idle');
});

test('closing and deleting a room ends its workers and leaves those of the others',async t=>{
  const x=await setup(t),{A,B}=x,a=await x.idle(A),b=await x.start(B);
  await x.deliver(b);
  await x.manage('close',{force:true});
  assert.deepEqual([(await x.get(a)).retireReason,(await x.get(b)).state],['room_closed','busy']);
  await x.finish(B,b);
  await x.task(B,b);
  await x.deliver(b);
  await x.manage('delete',{expectedState:'closed',force:true});
  await x.finish(B,b);
  // Nothing needs that room any more, not even after a restart.
  await x.store(()=>{});
  await x.task(B,b);
  await x.deliver(b);
  await x.finish(B,b);
  assert.equal((await x.get(b)).state,'idle');
  await x.idle(B);
});
