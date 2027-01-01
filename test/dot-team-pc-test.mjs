// A lead on a Dot that has a part done by an agent on the owner's PC (src/dot/pc.ts). A disposable Worker and a stand-in for the PC.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {scoped} from './dot-call-fixture.mjs';
import {setup} from './dot-fixture.mjs';

const until=async(what,read,ms=20000)=>{
  for(const end=Date.now()+ms;;await sleep(100)){
    const v=await read();
    if(v)return v;
    if(Date.now()>end)throw Error('timed out: '+what);
  }
};
const TASK=scoped('Check the parser and repair it.');
// permission: that of the PC. reads: the lead's own task is only for reading.
async function team(t,{permission='access',reads=false}={}){
  const x=await setup(t),{device}=x.pc;
  await x.pc.permit(permission);
  const pc=(await x.room()).targets.find(v=>v.kind==='pc').id;
  const claim=async()=>(await device('claim',{job:x.job,labels:[pc]})).tasks[0];
  const take=()=>until('a task for the PC',claim);
  const say=(id,state,body)=>device('events',{job:x.job,id,state,...(body&&{body})});
  const run=async(state,body)=>{const task=await take();await say(task.id,'started');await say(task.id,state,body);return task;};
  const lead=(await x.spawn(TASK,{lead:{helpers:[pc]}})).worker.id,task=(await x.turn(lead)).taskId;
  if(!reads)await x.store(db=>db.prepare('INSERT INTO console_modes VALUES(?,?,?)').run(task,x.job,'dot'));
  await x.deliver(lead);
  const part=(over={})=>({to:pc,purpose:'Find wrong numbers',material:'parser.js',needs:'read',task:'Read parser.js and list every wrong number.',...over});
  const ask=(...parts)=>x.finish(lead,'QUESTION',JSON.stringify({parts}));
  const now=async()=>(await x.room()).dotTeams[0];
  const resumed=()=>until('the lead goes on',async()=>{const o=await x.turn(lead);return o.kind==='answer' && o;});
  const notices=async()=>(await x.mail.read(lead,x.job)).messages.filter(m=>m.kind==='NOTICE').map(m=>m.body);
  const inbox=async()=>(await x.web('rooms')).rooms.find(r=>r.job===x.job);
  return {...x,pcAgent:pc,device,claim,take,say,run,lead,task,part,ask,now,resumed,notices,inbox};
}

test('an agent on the PC does a part, is answered when it asks, and its lead ends the task',async t=>{
  const x=await team(t);
  await x.ask(x.part());
  const task=await x.take();
  assert.equal(task.kind,'INSTRUCTION');
  assert.equal(task.mode,'read','it gets what the part needs, not what the PC allows');
  assert.match(task.body,/^MADANG-SCOPE-V1: Purpose: Find wrong numbers\. .*No edits, no commands\.\nThis is one part of a larger task .* of your work\.\n\nRead parser\.js/);
  let [p]=(await x.now()).parts;
  assert.deepEqual([p.to,p.worker,p.task,p.state,p.stage],[x.pcAgent,null,task.id,'working','claimed']);
  await x.say(task.id,'started');
  await x.say(task.id,'QUESTION','Which numbers?');
  await x.resumed();
  const asked=await x.inbox();
  assert.deepEqual([asked.questions,asked.pendingAccepts],[[],0],'the owner is not asked');
  await x.deliver(x.lead);
  assert.deepEqual(await x.notices(),[`Part 1 (${x.pcAgent}) QUESTION: Which numbers?`]);

  // The lead answers, and the same conversation goes on.
  await x.ask(x.part({task:'All of them.'}));
  const more=await x.take();
  assert.deepEqual([more.kind,more.instruction,more.body],['ANSWER',task.id,'All of them.']);
  await x.say(more.id,'started');
  await x.say(more.id,'DONE','Line 3 says 7, it is 8.');
  await until('goes on again',async()=>(await x.turn(x.lead)).outcome==='queued');
  await x.deliver(x.lead);
  assert.equal((await x.notices())[1],`Part 1 (${x.pcAgent}) DONE: Line 3 says 7, it is 8.`);
  assert.equal((await x.inbox()).pendingAccepts,0,'nor for its word on the result of a part');

  // A further part is a task of its own, with the permission of the PC when it needs more than reading.
  await x.ask(x.part({needs:'edit',task:'Repair line 3.'}));
  const edit=await x.run('DONE','Repaired.');
  assert.deepEqual([edit.kind,edit.mode],['INSTRUCTION','access']);
  assert.deepEqual((await x.room()).messages.filter(m=>m.from===x.pcAgent && m.actions.includes('accept')),[],'no button for it either');
  await until('goes on once more',async()=>(await x.turn(x.lead)).outcome==='queued');
  await x.deliver(x.lead);
  await x.finish(x.lead,'DONE','Repaired and checked.');
  p=await x.now();
  assert.deepEqual([p.active,p.waiting,p.parts.map(v=>v.state)],[false,false,['question','done','done']]);
  const end=await x.inbox();
  assert.deepEqual([end.questions,end.pendingAccepts],[[],0]);
});

test('an agent on the PC that could not go on gets the next part as a task of its own: its conversation is closed',async t=>{
  const x=await team(t);
  await x.ask(x.part());
  const first=await x.run('BLOCKED','That file is outside this folder.');
  await x.resumed();
  await x.deliver(x.lead);
  assert.deepEqual(await x.notices(),[`Part 1 (${x.pcAgent}) BLOCKED: That file is outside this folder.`]);
  await x.ask(x.part({task:'Read this text instead: 1 2 4.'}));
  const next=await x.run('DONE','4 is wrong.');
  assert.deepEqual([next.kind,next.instruction===first.instruction],['INSTRUCTION',false]);
  assert.match(next.body,/^MADANG-SCOPE-V1: .*\nThis is one part of a larger task .*\n\nRead this text instead: 1 2 4\.$/s);
  await until('goes on again',async()=>(await x.turn(x.lead)).outcome==='queued');
  await x.deliver(x.lead);
  assert.equal((await x.notices()).at(-1),`Part 1 (${x.pcAgent}) DONE: 4 is wrong.`);
  assert.deepEqual((await x.now()).parts.map(v=>v.state),['blocked','done']);
});

test('a lead asks only agents of the PC the owner marked, one part at a time, and for no edits when its own task only reads',async t=>{
  const x=await team(t,{reads:true});
  const wrong=async(why,...parts)=>assert.match((await x.ask(...parts).then(()=>assert.fail('accepted'),e=>e)).message,why);
  await wrong(/one part per agent at a time/,x.part(),x.part());
  await wrong(/to is one of/,x.part({to:'somebody'}));
  await wrong(/this task allows \\?"read\\?" at most/,x.part({needs:'run'}));
  assert.equal((await x.spawn(TASK,{lead:{helpers:['somebody']}},400)).error,'invalid_lead');
});

test('the lead ends: the PC stops what it still does and nobody waits for it',async t=>{
  const x=await team(t);
  await x.ask(x.part());
  const task=await x.take();
  await x.say(task.id,'started');
  await x.act('retire',{worker:x.lead,expectedOpId:(await x.turn(x.lead)).opId,force:true});
  const sync=await x.device('sync',{hostId:x.pc.hostId});
  assert(sync.cancelled.includes(task.id),'the PC is told');
  const ended=await x.now();
  assert.deepEqual([ended.active,ended.parts[0].state],[false,'ended']);
  assert.equal((await x.room()).messages.find(m=>m.id===task.id).state,'withdrawn');
});

test('what the owner refuses, a PC that is away and a start nobody takes up: the lead hears that it was not started',async t=>{
  const x=await team(t),back=async()=>{await x.resumed();await until('queued',async()=>(await x.turn(x.lead)).outcome==='queued');await x.deliver(x.lead);return (await x.notices()).at(-1);};
  // Asked before it starts, as the owner set for this PC.
  await x.pc.permit('ask-read');
  await x.ask(x.part());
  const [a]=await until('an approval',async()=>{const v=(await x.room()).approvals.filter(v=>v.state==='pending');return v.length && v;});
  assert.equal(await x.claim(),undefined,'nothing starts before the owner says so');
  assert.equal((await x.now()).parts[0].stage,'awaiting');
  await x.web('approval',{job:x.job,id:a.id,digest:a.digest,decision:'deny'});
  assert.equal(await back(),`Part 1 (${x.pcAgent}) NOT STARTED: approval_denied`);
  // Nobody takes it up for a quarter of an hour.
  await x.pc.permit('access');
  await x.ask(x.part());
  const id=(await until('a queued part',async()=>{const p=(await x.now()).parts.at(-1);return p.stage==='queued' && p;})).task;
  await x.store(db=>db.prepare('UPDATE messages SET created_at=created_at-901000 WHERE id=?').run(id));
  await x.spawn(scoped('next'));
  assert.equal(await back(),`Part 1 (${x.pcAgent}) NOT STARTED: request_expired`);
  assert.equal(await x.claim(),undefined);
  // The PC is not there.
  await x.store(db=>db.exec('UPDATE console_hosts SET seen=0'));
  await x.ask(x.part());
  assert.equal(await back(),`Part 1 (${x.pcAgent}) NOT STARTED: pc_offline`);
});

test('the owner lowers the permission of the PC: the lead hears that its waiting part was not started',async t=>{
  const x=await team(t);
  await x.ask(x.part());
  await until('a queued part',async()=>(await x.now()).parts.at(-1)?.stage==='queued');
  await x.pc.permit('ask-write');
  await x.resumed();
  await x.deliver(x.lead);
  assert.deepEqual(await x.notices(),[`Part 1 (${x.pcAgent}) NOT STARTED: request_stopped`]);
  assert.equal(await x.claim(),undefined);
});

test('a folder that the PC no longer has, or a PC that the owner lets go: the lead hears that its waiting part was not started',async t=>{
  const x=await team(t),{hostId}=x.pc,folder=available=>x.device('sync',{hostId,folderAvailability:[{id:'demo',available}]});
  // The room of a lead on the command line, which stays open without its project: a folder that the owner opened.
  await x.store(db=>db.exec(`UPDATE console_rooms SET device='cli:'||job;
    INSERT INTO console_folder_projects(host_id,project_id,name,available) VALUES('desktop','demo','Demo',0);
    UPDATE console_hosts SET catalog=json_set(catalog,'$.projects',json('[]'))`));
  for(const end of [()=>folder(false),()=>x.web('host-disable',{hostId})]){
    await folder(true);
    await x.ask(x.part());
    await until('a queued part',async()=>(await x.now()).parts.at(-1)?.stage==='queued');
    await end();
    await until('the lead goes on',async()=>(await x.turn(x.lead)).outcome==='queued');
    await x.deliver(x.lead);
    assert.equal((await x.notices()).at(-1),`Part 1 (${x.pcAgent}) NOT STARTED: request_stopped`);
  }
});

test('handoff: expiry after a PC start does not tell the lead it never ran',async t=>{
  const x=await team(t);
  await x.ask(x.part());
  const work=await x.take();
  await x.say(work.id,'started');
  await x.store(db=>db.prepare('UPDATE console_tasks SET expires=? WHERE id=?').run(Date.now()-1000,work.id));
  await x.spawn(scoped('next'));
  await x.resumed();
  await x.deliver(x.lead);
  const [p]=(await x.now()).parts,notice=(await x.notices())[0];
  assert.deepEqual(p.state,'ended');
  assert.match(notice,/started.*no final report/i);
  assert.doesNotMatch(notice,/NOT STARTED/);
  assert((await x.device('sync',{hostId:x.pc.hostId})).cancelled.includes(work.id));
});

test('handoff: replacing a running PC part leaves the new owner instruction alone when the lead ends',async t=>{
  const x=await team(t,{permission:'read'});
  await x.ask(x.part());
  const original=await x.take();
  await x.say(original.id,'started');
  const {revision,permission}=await x.room();
  const {receipt}=await x.web('actions',{op:'replace',job:x.job,relatedId:original.id,requestId:crypto.randomUUID(),targetIds:[],
    body:'Separate replacement from the owner.',expectedRevision:revision,permission});
  const [next]=receipt.sent;
  await x.resumed();
  await x.deliver(x.lead);
  const [p]=(await x.now()).parts;
  assert.equal(p.state,'ended');
  await x.finish(x.lead,'DONE','The former part was stopped.');
  const sync=await x.device('sync',{hostId:x.pc.hostId});
  assert(sync.cancelled.includes(original.id));
  assert(!sync.cancelled.includes(next));
  assert.equal((await x.take()).id,next);
  await x.say(next,'started');
  await x.say(next,'DONE','Independent replacement finished.');
});
