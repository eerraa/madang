// ChatGPT refuses a start when too many workers of the Dot are at work. The start waits and is asked for again.
import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {codeOf,scoped} from './dot-call-fixture.mjs';
import {dot,setup} from './dot-fixture.mjs';

const FULL='Agent thread limit reached.';
const until=async(what,read,ms=20000)=>{
  for(const end=Date.now()+ms;;await sleep(100)){
    if(await read())return;
    assert(Date.now()<end,'timed out: '+what);
  }
};
async function full(t,brief='Two.'){
  const x=await setup(t);
  const [a,b]=[(await x.spawn(scoped('One.'))),(await x.spawn(scoped(brief)))];
  await x.deliver(a.worker.id);
  const refuse=async id=>{await x.ack(id);await x.report(id,{status:'rejected'},{body:FULL});};
  await refuse(b.worker.id);
  const row=async(id=b.worker.id)=>(await x.shown(id));
  const open=async()=>(await x.web('dot-open')).workers;
  const seat=(fields)=>x.store(db=>{
    for(const [k,v] of Object.entries(fields??{}))db.prepare(`UPDATE dot_seats SET ${k}=?`).run(v);
    return db.prepare('SELECT * FROM dot_seats').all().map(r=>({...r}));
  });
  const arm=()=>x.spawn(scoped('Wakes the server.'));
  return {...x,a:a.worker.id,b:b.worker.id,task:b.taskId,refuse,row,open,seat,arm};
}

test('a start refused for want of a place waits, and begins with the same worker and task when other work ends',async t=>{
  const x=await full(t),first=await x.turn(x.b);
  assert.deepEqual([first.outcome,first.controlId,first.taskId],['queued',null,x.task]);
  const shown=await x.row();
  assert.equal(shown.waitsForSeat.reason,FULL);
  assert.deepEqual((await x.target()).dotWork.others,{});
  const next=Date.parse(shown.waitsForSeat.nextTryAt)-Date.now();
  assert(next>8*60000 && next<=10*60000,'again after ten minutes at the latest: '+next);
  assert.equal((await x.get(x.b)).waitsForSeat.reason,FULL);
  // It is no failure, and not at work either.
  assert.deepEqual((await x.web('rooms')).rooms.find(r=>r.job===x.job).stoppedRequests,[]);
  assert.deepEqual([(await x.target()).dotWork.open,(await x.target()).dotWork.busy],[1,1]);
  const listed=(await x.open()).find(w=>w.id===x.b);
  assert.deepEqual([!!listed.waitsForSeat,listed.idle],[true,false]);
  await x.finish(x.a);
  await until('asked for again',async()=>(await x.turn(x.b)).controlId!==null);
  const again=await x.turn(x.b);
  assert.deepEqual([again.opId,again.taskId],[first.opId,x.task]);
  assert.equal((await x.row()).waitsForSeat,undefined);
  assert.equal((await x.target()).dotWork.others,undefined);
  await x.work(x.b);
  assert.equal((await x.turn(x.b)).outcome,'done');
  assert.deepEqual(await x.seat(),[]);
});

test('an ultra lead asks Madang for parts, while its ultra checker can use its own helpers',async t=>{
  const x=await setup(t,{look:'new'}),lead=await x.spawn(scoped('Repair.'),{effort:'ultra',lead:{helpers:[]}});
  await x.store(db=>db.prepare("INSERT INTO console_modes VALUES(?,?,'dot')").run(lead.taskId,x.job));
  const texts=async id=>{
    const d=await x.deliver(id),{agent}=await x.call(x.cloud,'mail_status',{access:codeOf(d)});
    x.call.keys.set(id,agent.access);
    return [d.args.message,agent.brief];
  };
  for(const text of await texts(lead.worker.id)){
    assert(text.includes('It starts, resumes and messages no other agent itself.'));
    assert(!text.includes('agents of your own'));
  }
  await x.finish(lead.worker.id);
  const check=(await x.get(lead.worker.id)).checkedBy;
  for(const text of await texts(check.worker))assert(text.includes('You may have parts done by agents of your own.'));
});

test('one list explains the seats, without showing other rooms or sending more checks for ten minutes',async t=>{
  const x=await setup(t),a=(await x.spawn(scoped('Read.'),{effort:'ultra'})).worker;
  const d=await x.deliver(a.id),{agent}=await x.call(x.cloud,'mail_status',{access:codeOf(d)});
  x.call.keys.set(a.id,agent.access);
  const limits='You may have parts done by agents of your own. Start each with fork_turns:"none", give it only what its part needs and the same limits, never your code or inbox key, and tell it to start no agents itself. See that they have ended before you send your result. No settings changes.';
  for(const text of [d.args.message,agent.brief])assert(text.includes(limits+' Reading public web pages is allowed'));
  const gone=(await x.spawn(scoped('Done.'))).worker;
  await x.work(gone.id);
  await x.act('retire',{worker:gone.id,force:false,expectedOpId:(await x.turn(gone.id)).opId});
  const other=(await x.web('project',{hostId:x.pc.hostId,projectId:'demo',roomName:'Elsewhere',requestId:crypto.randomUUID()})).job;
  const b=(await x.web('dot-worker',{op:'spawn',job:other,dot,model:'gpt-6.2-sol',effort:'ultra',brief:scoped('Other.'),request:crypto.randomUUID()})).worker;
  const wait=async()=>{
    const id=(await x.spawn(scoped('Next.'))).worker.id;
    await x.ack(id);
    await x.report(id,{status:'rejected'},{body:FULL});
    return id;
  };
  const room='~agent/'+a.rootId,checks=async()=>(await x.mail.read(dot,room)).messages.filter(m=>m.dotAgent?.phase==='check');
  const waiting=await wait();
  await wait();
  const [c,...rest]=await checks();
  assert.equal(rest.length,0);
  const list=[a.path,a.path+'/read',b.path+'/private',gone.path,'/root/outside','/root'].map(path=>({path,status:'running'}));
  list.push({path:a.path+'/test',status:'completed'});
  const ack=id=>x.mail.send(room,{kind:'ACK',fromLabel:dot,replyTo:id,clientRequestId:'ACK-'+id,body:'ACK'});
  assert.equal((await ack(c.id)).args,undefined);
  await x.mail.send(room,{kind:'DONE',fromLabel:dot,replyTo:c.id,clientRequestId:'DONE-'+c.id,body:'DONE',strictDone:true,
    agentResult:{v:1,phase:'check',root:a.rootId,control:c.id,agents:list}});
  const {others}=(await x.target()).dotWork;
  assert.equal((await x.web('dot-open')).workers.find(w=>w.id===a.id).effort.requested,'ultra');
  assert.deepEqual(others,{at:others.at,of:[{worker:a.id,alias:a.alias,running:1}],ended:1,outside:1,elsewhere:1});
  for(const w of [await x.shown(a.id),(await x.web('dot-open')).workers.find(w=>w.id===a.id),await x.get(a.id)])
    assert.deepEqual(w.helpers,{at:others.at,agents:[{name:'read',status:'running'},{name:'test',status:'completed'}]});
  assert.deepEqual((await x.list({job:x.job,worker:waiting})).workers[0].others,others);
  await wait();
  assert.equal((await checks()).length,0);
  await x.store(db=>db.prepare("UPDATE dot_roots SET agent_list=json_set(agent_list,'$.at',?) WHERE root_id=?").run(Date.now()-600000,a.rootId));
  assert.deepEqual((await x.target()).dotWork.others,{});
  await wait();
  const [fresh]=await checks();
  await ack(fresh.id);
  await x.mail.send(room,{kind:'DONE',fromLabel:dot,replyTo:fresh.id,clientRequestId:'DONE-'+fresh.id,body:'DONE',strictDone:true,
    agentResult:{v:1,phase:'check',root:a.rootId,control:fresh.id,agents:list}});
  await x.finish(a.id);
  await x.act('retire',{worker:a.id,force:false,expectedOpId:(await x.turn(a.id)).opId});
  assert.deepEqual((await ack((await checks())[0].id)).args,{stop:[a.path]});
});

test('refused again it waits longer; its time over, it ends with the reason',async t=>{
  const x=await full(t);
  await x.finish(x.a);
  await until('asked for again',async()=>(await x.turn(x.b)).controlId!==null);
  await x.refuse(x.b);
  const [s]=await x.seat();
  assert.equal(s.tries,2);
  assert(s.again-Date.now()>17*60000);
  await x.seat({until:Date.now()-1000,again:Date.now()-1000});
  await x.arm();
  await until('it has ended',async()=>(await x.get(x.b)).state==='retired');
  const w=await x.get(x.b),o=await x.turn(x.b);
  assert.deepEqual([w.retireReason,o.outcome,o.declineReason??o.reportSummary],['spawn_failed','failed',FULL]);
  const mail=(await x.room()).messages.find(m=>m.id===x.task);
  assert.deepEqual([mail.dotReport],[FULL]);
  assert.deepEqual(await x.seat(),[]);
});

test('several that wait are asked for one at a time, in their order',async t=>{
  const x=await full(t),c=(await x.spawn(scoped('Three.'))).worker.id;
  await x.refuse(c);
  await x.finish(x.a);
  await until('the first',async()=>(await x.turn(x.b)).controlId!==null);
  await sleep(700);
  assert.equal((await x.turn(c)).controlId,null,'the second waits for the answer to the first');
  // The first gives up its place in the line.
  await x.act('retire',{worker:x.b,expectedOpId:(await x.turn(x.b)).opId,force:true});
  await until('the second',async()=>(await x.turn(c)).controlId!==null);
  await x.work(c);
});

test('a waiting start can be ended',async t=>{
  const x=await full(t);
  await x.act('retire',{worker:x.b,expectedOpId:(await x.turn(x.b)).opId,force:true});
  assert.equal((await x.get(x.b)).state,'retired');
  assert.deepEqual(await x.seat(),[]);
});

test('another reason ends the start at once',async t=>{
  const x=await setup(t),r=await x.spawn(scoped('One.'));
  await x.ack(r.worker.id);
  await x.report(r.worker.id,{status:'rejected'},{body:'Not permitted here.'});
  assert.equal((await x.get(r.worker.id)).retireReason,'spawn_failed');
});

// Seen on 2026-12-29: five answers refused at six workers went back to open questions, and nobody was told why.
test('an answer and a next task refused for want of a place wait as a start does',async t=>{
  const x=await setup(t),lead=await x.lease();
  const [a,b,c]=[(await x.spawn(scoped('One.'))).worker.id,(await x.spawn(scoped('Two.'))).worker.id,(await x.spawn(scoped('Three.'))).worker.id];
  await x.deliver(a);
  await x.deliver(b);
  await x.work(c);
  const question=(await x.finish(b,'BLOCKED','Which folder?')).id;
  await lead('send',{worker:b,body:'The second.',answerTo:question});
  await lead('send',{worker:c,body:scoped('Four.')});
  const ops=[(await x.turn(b)).opId,(await x.turn(c)).opId];
  for(const id of [b,c]){await x.ack(id);await x.report(id,{status:'rejected'},{body:FULL});}
  for(const id of [b,c]){
    const w=await x.get(id),o=await x.turn(id);
    assert.deepEqual([w.state,w.attention??null,w.waitsForSeat?.reason,o.outcome,o.controlId],['busy',null,FULL,'queued',null],id);
  }
  await x.finish(a);
  await until('the answer',async()=>(await x.turn(b)).controlId!==null);
  await x.work(b);
  await until('the task',async()=>(await x.turn(c)).controlId!==null);
  await x.work(c);
  assert.deepEqual([(await x.turn(b)).opId,(await x.turn(c)).opId],ops);
  assert.deepEqual([(await x.turn(b)).outcome,(await x.turn(c)).outcome],['done','done']);
});
