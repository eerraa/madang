// When a busy worker was last heard from on its active task (taskHeardAt), as the owner, its lead and the Console read it.
// After half an hour Madang asks the Dot for its list of agents, and says of a turn that has ended without DONE that it has. No live provider calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {scoped} from './dot-call-fixture.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {dot,setup} from './dot-fixture.mjs';

test('a busy worker says when it was last heard from on its task, worked out from stored mail',async t=>{
  const x=await setup(t),{mail,job}=x,subject=createHash('sha256').update('lead').digest('hex'),lead=await x.lease(subject);
  const sent=id=>x.store(db=>new Date(db.prepare('SELECT created_at FROM messages WHERE id=?').get(id).created_at).toISOString());
  const w=(await x.spawn(scoped('Check the parser.'))).worker.id;
  const heard=async()=>{
    const [owner,shown,led]=[await x.get(w),await x.shown(w),(await x.list({worker:w,subject})).workers[0]];
    assert.deepEqual([shown.taskHeardAt,led.taskHeardAt],[owner.taskHeardAt,owner.taskHeardAt],'one value for everyone');
    return owner.taskHeardAt;
  };
  assert.equal(await heard(),undefined,'nobody has taken it up yet');
  await x.deliver(w);
  const first=await x.turn(w);
  assert.equal(await heard(),await sent(first.claimId),'no mail yet: when it was taken up');
  // The final summary comes as a REPORT and the worker stops.
  const report=await mail.send(job,{kind:'REPORT',replyTo:first.taskId,fromLabel:w,clientRequestId:'REPORT-'+first.controlId+'-1',body:'COMPLETE. All done.'});
  const before=await x.get(w);
  assert.equal(before.taskHeardAt,await sent(report.id));
  assert.deepEqual([before.state,before.attention],['busy',null]);
  // Hours later it is the same time, and nothing has happened by itself.
  const counts=()=>x.store(db=>db.prepare('SELECT (SELECT COUNT(*) FROM messages) AS mail,(SELECT COUNT(*) FROM dot_operations) AS operations').get());
  const then=await x.store(db=>{
    db.prepare('UPDATE messages SET created_at=created_at-7200000').run();
    return new Date(db.prepare('SELECT created_at FROM messages WHERE id=?').get(report.id).created_at).toISOString();
  });
  const stored=await counts();
  assert.equal(await heard(),then);
  assert.deepEqual([before.quietMinutes,(await x.get(w)).quietMinutes],[0,120],'for how long, by the clock of the server');
  assert.deepEqual([(await x.get(w)).state,(await x.get(w)).attention],['busy',null]);
  assert.deepEqual(await counts(),stored);
  // An answer counts from when it is taken up, not from the question before it.
  const question=await x.finish(w,'QUESTION','Which branch?');
  assert.equal(await heard(),await sent(question.id));
  await lead('send',{worker:w,body:'main',answerTo:question.id});
  assert.equal(await heard(),undefined,'the answer is on its way');
  await x.store(db=>db.prepare('UPDATE messages SET created_at=created_at-7200000 WHERE id=?').run(question.id));
  await x.deliver(w);
  const last=await x.turn(w),taken=await sent(last.claimId);
  assert.equal(await heard(),taken);
  // Asking the Dot for its status does not change when the worker was heard from.
  await x.admin('dot-worker-check',{worker:w,job,request:randomUUID()});
  assert.equal((await x.turn(w)).kind,'check');
  assert.equal(await heard(),taken);
  // Without a task there is nothing to be heard from about.
  await mail.send(job,{kind:'DONE',strictDone:true,replyTo:last.taskId,fromLabel:w,clientRequestId:'DONE-'+last.controlId,body:'Done.'});
  assert.equal((await x.get(w)).state,'idle');
  assert.equal(await heard(),undefined);
});

const until=async(what,read,ms=20000)=>{
  for(const end=Date.now()+ms;;await sleep(100)){
    if(await read())return;
    assert(Date.now()<end,'timed out: '+what);
  }
};
const HOUR=3600000;
const later=(x,ms)=>x.store(db=>{
  db.prepare('UPDATE messages SET created_at=created_at-?').run(ms);
  db.prepare("UPDATE state SET v=v-? WHERE k='quiet_check'").run(ms);
});
// What the Dot has to answer, as it reads it. Reading the store stops the server, and with it a look that is under way.
const checks=async x=>{
  const root=(await x.list()).workers[0].rootId;
  return (await x.mail.read(dot,'~agent/'+root)).messages.filter(m=>m.dotAgent?.phase==='check').map(m=>({id:m.id,root}));
};
const saved=x=>x.store(db=>db.prepare("SELECT v FROM state WHERE k='quiet_check'").get()?.v);
// The Dot answers a check with the list of its agents.
async function listed(x,agents,c){
  c??=(await checks(x)).at(-1);
  const at='~agent/'+c.root;
  await x.mail.send(at,{kind:'ACK',replyTo:c.id,body:'ACK',fromLabel:dot,clientRequestId:'ACK-'+c.id});
  await x.mail.send(at,{kind:'DONE',strictDone:true,replyTo:c.id,body:'DONE',fromLabel:dot,clientRequestId:'DONE-'+c.id,
    agentResult:{v:1,phase:'check',root:c.root,control:c.id,agents}});
}
const wake=x=>x.spawn(scoped('Wakes the server.'));

test('after half an hour of silence Madang asks the Dot itself, and a turn that has ended without DONE is shown as that',async t=>{
  const x=await setup(t);
  const [a,b]=[(await x.spawn(scoped('One.'))).worker.id,(await x.spawn(scoped('Two.'))).worker.id];
  await x.deliver(a);await x.deliver(b);
  const due=Number(await saved(x))-Date.now();
  assert(due>2*60000 && due<=3*60000,'first look in three minutes, at whether they have opened their tasks: '+due);
  assert.deepEqual(await checks(x),[],'nothing is asked before');
  await later(x,HOUR);await wake(x);
  await until('asked',async()=>(await checks(x)).length===1);
  assert(Number(await saved(x))-Date.now()>28*60000,'and again only after another half hour');
  const path=async id=>(await x.get(id)).path;
  await listed(x,[{path:await path(a),status:'completed'},{path:await path(b),status:'running'}]);
  const [w,v]=[await x.get(a),await x.get(b)],shown=(await x.room()).participants.dotWorkers;
  assert.deepEqual([w.state,w.attention,!!w.stoppedAt,w.runtimeStatus],['busy',null,true,'completed']);
  assert.deepEqual([v.state,v.stoppedAt,v.runtimeStatus],['busy',undefined,'running']);
  assert.equal((await x.shown(a)).stoppedAt,w.stoppedAt);
  // An addition wakes nobody, so the Console offers none for the one that has stopped.
  assert.deepEqual([a,b].map(id=>shown.find(s=>s.id===id)).map(s=>[s.canAdd,s.noAddition]),[[false,'lost'],[true,undefined]]);
  assert.match(w.stopSign,/^m\d+$/);
  const card=async()=>(await x.web('rooms')).rooms.find(r=>r.job===x.job).uncertainTasks;
  assert.equal(await card(),1);
  assert.deepEqual((await x.web('dot-open')).workers.filter(o=>o.stopped).map(o=>o.id),[a]);
  // Nobody is asked about it again.
  await later(x,HOUR);
  await x.store(db=>db.prepare('UPDATE dot_agents SET last_seen_at=NULL').run());
  await x.store(db=>db.prepare('UPDATE dot_ended SET heard=heard-?').run(HOUR));
  assert((await x.get(a)).stoppedAt);
  await wake(x);
  await until('asked about the other',async()=>(await checks(x)).length===1);
  // A word of it after all ends that at once, and its DONE counts.
  const o=(await x.list({worker:a})).operations.find(o=>o.kind==='spawn');
  await x.mail.send(x.job,{kind:'REPORT',replyTo:o.taskId,fromLabel:a,clientRequestId:'REPORT-'+o.controlId+'-1',body:'Still here.'});
  assert.equal((await x.get(a)).stoppedAt,undefined);
  assert.equal(await card(),0);
  await x.finish(a);
  assert.equal((await x.get(a)).state,'idle');
});

test('a silent worker that the Dot no longer lists has stopped, as after a daily limit; an idle one or one just heard has not',async t=>{
  const x=await setup(t);
  const [gone,idle]=[(await x.spawn(scoped('One.'))).worker.id,(await x.spawn(scoped('Two.'))).worker.id];
  await x.deliver(gone);await x.deliver(idle);await x.finish(idle);
  const ask=async()=>{await x.admin('dot-worker-check',{job:x.job,request:randomUUID()});await listed(x,[]);};
  await ask();
  assert.deepEqual([(await x.get(gone)).stoppedAt,(await x.get(gone)).runtimeStatus],[undefined,'unknown'],'heard a moment ago');
  await x.store(db=>db.prepare('UPDATE messages SET created_at=created_at-?').run(20*60000));
  await ask();
  assert.equal((await x.get(gone)).stoppedAt,undefined,'twenty minutes of silence are usual');
  await x.store(db=>db.prepare('UPDATE messages SET created_at=created_at-?').run(11*60000));
  await ask();
  assert((await x.get(gone)).stoppedAt);
  assert.deepEqual([(await x.get(idle)).state,(await x.get(idle)).stoppedAt],['idle',undefined]);
});

test('mail that has just come, a question and a turn that goes on are not taken for a stop',async t=>{
  const x=await setup(t);
  const w=(await x.spawn(scoped('One.'))).worker.id;
  await x.deliver(w);
  const path=(await x.get(w)).path,ask=async()=>{
    await x.admin('dot-worker-check',{worker:w,job:x.job,request:randomUUID()});
    await listed(x,[{path,status:'completed'}]);
  };
  await ask();
  assert.equal((await x.get(w)).stoppedAt,undefined,'taken up a moment ago');
  const o=(await x.list({worker:w})).operations.find(o=>o.kind==='spawn');
  await x.mail.send(x.job,{kind:'QUESTION',replyTo:o.taskId,fromLabel:w,clientRequestId:'QUESTION-'+o.controlId,body:'Which one?'});
  await later(x,HOUR);
  await ask();
  assert.equal((await x.get(w)).stoppedAt,undefined,'it waits for an answer');
  await wake(x);
  await sleep(1500);
  const next=await saved(x);
  assert(next===undefined || Number(next)>Date.now(),'the look is over');
  assert.deepEqual(await checks(x),[],'and Madang asks nothing about it');
});
