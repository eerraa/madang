import assert from 'node:assert/strict';
import test from 'node:test';
import {scoped} from './dot-call-fixture.mjs';
import {dot,setup} from './dot-fixture.mjs';
import {randomUUID} from 'node:crypto';

test('checking another worker cannot remove an overdue uncertain task from the owner’s inbox',async t=>{
  const x=await setup(t),lead=await x.lease();
  const {workers:[w]}=await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped('Check the parser.'),apply:true});
  await x.look(w.id);
  await x.ack(w.id);
  await x.report(w.id,{status:'unknown'},{body:'No delivery confirmation.'});
  assert.equal((await x.get(w.id)).attention,'uncertain');

  // The lead stays active, but this task has been uncertain for longer than half an hour.
  await x.store(db=>{
    const age=31*60000;
    db.prepare('UPDATE messages SET created_at=created_at-?').run(age);
    db.prepare('UPDATE dot_operations SET created_at=created_at-?,updated_at=updated_at-?').run(age,age);
    db.prepare('UPDATE dot_agents SET created_at=created_at-?').run(age);
  });
  const card=async()=>(await x.web('rooms')).rooms.find(r=>r.job===x.job);
  assert.equal((await card()).led,true);
  assert.equal((await card()).uncertainTasks,1);

  const {worker:other}=await x.spawn(scoped('Review the docs.'));
  await x.deliver(other.id);
  await x.act('check',{worker:other.id});
  const probe=await x.mail.claim(await x.control(other.id),(await x.turn(other.id)).controlId,'check');
  await probe.report({agents:[{path:w.path,status:'completed'},{path:other.path,status:'running'}]});
  assert.equal((await x.shown(w.id)).attention,'uncertain','the check cannot settle this task');
  assert.equal((await card()).uncertainTasks,1,'a runtime sighting must not restart the 30-minute wait');
});

test('reopening a connected CLI room from history cannot put it back in a closed project',async t=>{
  const x=await setup(t),job='parser/review',project={hostId:'desktop',projectId:'demo'};
  await x.admin('room-register',{job});
  await x.web('room-manage',{job,action:'connect',name:'Review',...project});
  const inspect=()=>x.web('project-manage',{action:'inspect',...project});
  const {name,revision}=await inspect();
  await x.web('project-manage',{action:'close',...project,expectedName:name,revision});
  const listed=async()=>(await x.web('rooms')).rooms.some(r=>r.job===job);
  assert.equal(await listed(),false);
  await assert.rejects(x.admin('room-reopen',{job}),/Reopen the project/);

  const room=(await x.web('history')).rooms.find(r=>r.job===job);
  assert.deepEqual([room.source,room.state],['mail','closed']);
  await x.web('history-manage',{action:'reopen',job,expectedState:room.state,expectedSeq:room.lastSeq,
    expectedNote:room.note},[200,409]);
  assert.equal((await inspect()).state,'closed');
  assert.equal(await listed(),false,'Open rooms must not offer a room of a still-closed project');
});

test('a PC result awaiting acceptance still counts in the inbox after disconnecting the CLI room',async t=>{
  const x=await setup(t),job='parser/review';
  await x.admin('room-register',{job});
  await x.web('room-manage',{action:'connect',job,hostId:'desktop',projectId:'demo',name:'Review'});
  const room=()=>x.web('room?job='+encodeURIComponent(job));
  const pending=async()=>(await x.web('rooms')).rooms.find(r=>r.job===job).pendingAccepts;
  const send=(s,op,body,targetIds,relatedId)=>x.web('actions',{op,job,body,targetIds,relatedId,
    requestId:randomUUID(),expectedRevision:s.revision,permission:s.permission});
  const s=await room(),worker=s.targets.find(w=>w.providerId==='agent').id;
  const [id]=(await send(s,'send','Review the parser.',[worker])).receipt.sent;
  await x.pc.device('claim',{job,labels:[worker]});
  await x.pc.device('events',{job,id,state:'started'});
  await x.pc.device('events',{job,id,state:'DONE',body:'No problems found.'});
  assert.equal(await pending(),1);

  await x.web('room-manage',{action:'disconnect',job});
  const after=await room(),count=await pending();
  const results=after.messages.filter(m=>m.actions.includes('accept'));
  assert.equal(results.length,1);
  await send(after,'accept','',[],results[0].id);
  assert.equal((await room()).messages.find(m=>m.id===results[0].id).state,'accepted');
  assert.equal(count,results.length,'the inbox must count the result the owner could still accept');
});

test('a new question in an older CLI room reaches the owner even with 100 newer CLI rooms',async t=>{
  const x=await setup(t),job='parser/review';
  await x.admin('room-register',{job});
  const room=()=>x.web('room?job='+encodeURIComponent(job)),{worker}=await x.spawn(scoped('Review the parser.'),{job});
  await x.deliver(worker.id);
  assert((await x.web('rooms')).rooms.some(r=>r.job===job));
  for(let i=0;i<100;i++)await x.admin('room-register',{job:'notes/review-'+i});

  // The oldest room now has the newest message and is the only room waiting for the owner.
  const {taskId,controlId}=await x.turn(worker.id);
  const q=await x.mail.send(job,{kind:'QUESTION',replyTo:taskId,fromLabel:worker.id,
    clientRequestId:'QUESTION-'+controlId,body:'Which parser version?'});
  const detail=await room();
  assert(!detail.led);
  assert(detail.messages.find(m=>m.id===q.id).actions.includes('answer'));
  const {rooms}=await x.web('rooms');
  assert.deepEqual(rooms.flatMap(r=>r.questions.map(question=>[r.job,question.id])),[[job,q.id]],
    'the open room with the only unanswered question was dropped from the inbox');
  // Another one is left out for it. The answer says so, and a page that names the room gets it as well, while it is open.
  const listed=async(at='')=>{const {rooms,more}=await x.web('rooms'+at);return [rooms.map(r=>r.job),more];};
  const [jobs,more]=await listed(),left=Array.from({length:100},(_,i)=>'notes/review-'+i).filter(j=>!jobs.includes(j)),named='?job='+encodeURIComponent(left[0]);
  assert.deepEqual([left.length,more],[1,true]);
  const [withIt]=await listed(named);
  assert.deepEqual([withIt.length,withIt.filter(j=>!jobs.includes(j))],[jobs.length+1,left]);
  assert.deepEqual((await listed('?job='+encodeURIComponent(job)))[0],jobs,'a room that is listed is there once');
  await x.admin('room-close',{job:left[0]});
  assert.deepEqual(await listed(named),[jobs,undefined]);
});

test('deleting a project closes a lead\u2019s room connected to it and keeps its record',async t=>{
  const x=await setup(t),job='parser/review',project={hostId:'desktop',projectId:'demo'};
  await x.admin('room-register',{job});
  await x.web('room-manage',{job,action:'connect',name:'Review',...project});
  const d=await x.web('project-manage',{action:'inspect',...project});
  assert.deepEqual([d.rooms,d.openRooms,d.leadRooms],[2,2,1]);
  // The sheet names open and closed rooms apart.
  await x.admin('room-close',{job});
  const closed=await x.web('project-manage',{action:'inspect',...project});
  assert.deepEqual([closed.rooms,closed.openRooms],[2,1]);
  await x.admin('room-reopen',{job});
  await x.web('project-manage',{action:'delete',...project,expectedName:d.name,revision:(await x.web('project-manage',{action:'inspect',...project})).revision});
  assert.deepEqual((await x.web('history')).rooms.map(r=>[r.job,r.state]),[[job,'closed']]);
  // It is its lead's again, without the project.
  await x.admin('room-reopen',{job});
  const room=(await x.web('rooms')).rooms.find(r=>r.job===job);
  assert.deepEqual([room.cli,room.projectId],[true,undefined]);
});

test('closing a project counts only open-room questions; deleting counts both',async t=>{
  const x=await setup(t),project={hostId:'desktop',projectId:'demo'};
  const {job:extra}=await x.web('project',{...project,roomName:'Review',requestId:randomUUID()});
  const ask=job=>x.call(x.root,'mail_send',{job,to:'pc',fromLabel:'helper',kind:'QUESTION',body:'Which file?',clientRequestId:randomUUID()});
  await ask(x.job);
  await ask(extra);
  const room=await x.web('room-manage',{job:extra,action:'inspect'});
  await x.web('room-manage',{job:extra,action:'close',expectedName:room.roomName,revision:room.revision,force:true});
  const info=await x.web('project-manage',{...project,action:'inspect'});
  assert.deepEqual([info.openQuestions,info.questions],[1,2]);
});

test('a lead cannot take a name of the Console, which no list would show',async t=>{
  const x=await setup(t);
  for(const job of ['console/plan','Console/plan'])await assert.rejects(x.admin('room-register',{job}),/belong to the Console|job/);
});
