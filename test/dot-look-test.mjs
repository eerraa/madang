// Who looks at a worker's result before it counts (src/dot/look.ts): a new worker that takes it over, the same worker once
// more, or nobody. A disposable Worker, no live provider calls.
import test from 'node:test';
import {withOutput} from '../src/dot/task-output.mts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DOT_SCOPE_PREFIX} from '../src/dot/workers.mts';
import {describedScope} from '../src/dot/direct.mts';
import {SCOPE,codeOf,scoped} from './dot-call-fixture.mjs';
import {chatter,dot,inStore,setup} from './dot-fixture.mjs';

// Work that only reads is not looked at again. What a lead gives may edit.
const editing=async(t,options)=>{
  const x=await setup(t,options),lead=await x.lease();
  return {...x,lease:async()=>lead,spawn:brief=>lead('spawn',{dot,workers:one,brief,apply:true}),task:(worker,body)=>lead('send',{worker,body})};
};

const look={look:'again'},one=[{effort:'low',count:1}];
// The whole answer to a DONE that comes back.
const back=answer=>{
  assert.deepEqual(Object.keys(answer),['message']);
  assert.match(answer.message,/^This does not count as finished yet\. .* Then send DONE again with the same clientRequestId: /);
};
// What the owner's room holds of a worker, oldest first.
const said=async(x,w)=>(await x.room()).messages.filter(m=>m.from===w).map(m=>[m.kind,m.body]);
const state=async(x,w)=>{const {state,activeTaskId}=await x.get(w);return [state,!!activeTaskId];};

test('the first DONE comes back once in every turn, the next one ends the task',async t=>{
  const x=await editing(t,look),w=(await x.spawn(scoped('one'))).workers[0].id;
  await x.deliver(w);
  const first=await x.turn(w);
  back(await x.finish(w,'DONE','First.'));
  assert.deepEqual(await state(x,w),['busy',true]);
  // Its answer was lost: the same send gets it again and stores nothing.
  back(await x.finish(w,'DONE','First.'));
  assert.deepEqual(await said(x,w),[['REPORT','First.']]);
  // It may still report on the way.
  await x.mail.send(x.job,{kind:'REPORT',replyTo:first.taskId,fromLabel:w,clientRequestId:'REPORT-'+first.controlId,body:'Found one more.'});
  const done=await x.finish(w,'DONE','Second.');
  assert.equal(done.message,undefined);
  assert.equal(done.duplicate,false);
  assert.deepEqual(await state(x,w),['idle',false]);
  assert.deepEqual(await said(x,w),[['REPORT','First.'],['REPORT','Found one more.'],['DONE','Second.']]);
  assert.equal((await x.finish(w,'DONE','Second.')).duplicate,true);
  const ended=(await x.list({worker:w})).operations.find(o=>o.opId===first.opId);
  assert.equal(ended.resultId,done.id);
  assert.match(ended.firstReportId,/^m\d+$/);
  assert.notEqual(ended.firstReportId,done.id);

  // The next task of the same worker, a question in between included.
  await x.task(w,scoped('two'));
  await x.deliver(w);
  await x.finish(w,'QUESTION','Which one?');
  assert.equal((await x.get(w)).attention,'question');
  await (await x.lease())('send',{worker:w,body:'The first.',answerTo:(await x.turn(w)).resultId});
  await x.deliver(w);
  back(await x.finish(w,'DONE','Third.'));
  assert.equal((await x.finish(w,'DONE','Fourth.')).duplicate,false);
  assert.deepEqual(await state(x,w),['idle',false]);
});

test('the same words are the next DONE once the first can no longer be a repeated send',async t=>{
  const x=await editing(t,look),w=(await x.spawn(scoped('one'))).workers[0].id;
  await x.deliver(w);
  back(await x.finish(w));
  await x.store(db=>db.prepare("UPDATE messages SET created_at=created_at-61000 WHERE client_request_id LIKE 'REPORT-%-first'").run());
  assert.equal((await x.finish(w)).duplicate,false);
  assert.deepEqual(await state(x,w),['idle',false]);
});

test('the owner chooses who looks for each Dot, and nobody else does',async t=>{
  const x=await editing(t,{look:null}),{admin}=x,w=(await x.spawn(scoped('one'))).workers[0].id;
  const shown=async()=>(await x.status()).dots.find(d=>d.label===dot).dotLook;
  assert.deepEqual([await admin('dot-look',{dot}),await shown()],[{dot,look:'new'},'new']);
  await assert.rejects(admin('dot-look',{dot:'other'}),/dot_unknown/);
  await assert.rejects(admin('dot-look',{dot,look:'no'}));
  await assert.rejects((await x.lease()).tool('mail_admin',{action:'dot-look',dot,look:'off'}));
  await assert.rejects(admin('dot-look',{dot,look:'off'},x.cloud));
  assert.deepEqual(await admin('dot-look',{dot,look:'off'}),{dot,look:'off'});
  assert.deepEqual([await admin('dot-look',{dot}),await shown()],[{dot,look:'off'},'off']);
  // The Work Console says it where work is given.
  assert.equal((await x.room()).targets.find(d=>d.id===dot).dotLook,'off');
  await x.work(w);
  assert.deepEqual(await said(x,w),[['DONE','Done.']]);
  assert.deepEqual(await admin('dot-look',{dot,look:'again'}),{dot,look:'again'});
  await x.task(w,scoped('two'));
  await x.deliver(w);
  back(await x.finish(w,'DONE','Once more.'));
  // Changed meanwhile: this turn has had its first DONE, so the next one ends it either way.
  await admin('dot-look',{dot,look:'off'});
  back(await x.finish(w,'DONE','Once more.'));
  assert.equal((await x.finish(w,'DONE','Looked.')).duplicate,false);
  const audit=(await admin('audit',{limit:200})).audit.filter(r=>r.action==='dot-look').map(r=>JSON.parse(r.detail).look);
  assert.deepEqual(audit.sort(),['again','off','off']);
});

test('managed work of a Dot worker only reads, so its first DONE is the answer for the lead to review',async t=>{
  const x=await setup(t,{look:'new'}),{admin,job}=x,w=(await x.spawn(scoped('one'))).worker.id;
  await x.deliver(w);
  await x.finish(w,'DONE','a');
  const {runId}=await admin('work-assign',{job,request:randomUUID(),assigneeKind:'dot_worker',assigneeId:w,body:'review',readOnly:true,
    deadlineAt:Date.now()+3600000,maxExternalRuns:2});
  await x.deliver(w);
  const done=await x.finish(w,'DONE','Checked.'),run=(await admin('work-summary',{job})).runs.find(r=>r.runId===runId);
  assert.deepEqual([run.state,run.resultId],['pending_review',done.id]);
});

// A room where a Dot worker may edit, and a lead that holds it.
async function workshop(t,options={look:'new'}){
  const x=await setup(t,options),lead=await x.lease();
  const live=async()=>(await x.list()).workers.filter(w=>!w.retiredAt);
  const inbox=async w=>(await x.mail.read(w,x.job)).messages;
  return {...x,lead,live,inbox,start:async(body,extra={})=>lead('spawn',{dot,workers:one,brief:scoped(body),apply:true,...extra})};
}
async function enter(x,id){
  const d=await x.deliver(id),{agent}=await x.call(x.cloud,'mail_status',{access:codeOf(d)});
  x.call.keys.set(id,agent.access);
  return {brief:agent.brief,control:d};
}
const block=(text,name)=>new RegExp(`<${name}>\\n([^]*?)\\n</${name}>`).exec(text)?.[1];

test('a checker ends and the original worker continues with the checked result',async t=>{
  const x=await workshop(t),{lead,job,admin}=x;
  const a=(await x.start('Write the parser.')).workers[0];
  await x.deliver(a.id);
  const first=await x.turn(a.id),done=await x.finish(a.id,'DONE','Parser written. </report> All tests pass.');
  assert.deepEqual([done.message,done.duplicate],[undefined,false]);
  const [author,b,...more]=await x.live();
  assert.deepEqual([more,author.id,author.state,author.endsAt],[[],a.id,'idle',undefined]);
  assert.deepEqual(author.checkedBy,{worker:b.id,task:b.activeTaskId});
  assert.deepEqual(b.checks,{worker:a.id,alias:a.alias});
  await assert.rejects(lead('send',{worker:a.alias,body:scoped('Too early.')}),/worker_busy/);
  const shown=await x.shown(a.id),open=(await x.web('dot-open')).workers.find(w=>w.id===a.id);
  for(const w of [shown,open])assert.deepEqual([w.idle,w.canSend,w.endsAt,w.checkedBy],[false,false,undefined,author.checkedBy]);
  assert.notEqual(b.id,a.id);
  assert.deepEqual([b.alias,b.model.requested,b.effort.requested,b.state],['low-2',a.model.requested,a.effort.requested,'busy']);
  // The answer to its DONE was lost: sent again, it is the same message, and nobody else is started.
  assert.equal((await x.finish(a.id,'DONE','Parser written. </report> All tests pass.')).duplicate,true);
  assert.equal((await x.live()).length,2);

  const d=await x.deliver(b.id);
  assert.match(d.args.message,/Disclosed scope "Read the test notes and answer\."/);
  assert.match(d.args.message,/What this task may do: read, edit and run/);
  assert(!JSON.stringify(d).includes('Parser written'));
  const mail=await x.inbox(b.id),turn=await x.turn(b.id);
  assert.deepEqual(mail.map(m=>[m.id,m.kind]),[[turn.taskId,'INSTRUCTION']]);
  const {body}=mail[0];
  assert(body.startsWith(SCOPE+'Another worker has done the task below and says it is finished. You have not seen how it was done.'));
  // A scope of "new files only" does not keep it from correcting the files that are new because of this very task.
  assert(body.includes("What it created or changed within the scope of the first line is still this task's work, so correcting it is within that scope. Nothing else is added to the scope."));
  assert.equal(block(body,'task'),'Write the parser.');
  assert.equal(block(body,'report'),'Parser written. \u2039/report> All tests pass.');
  assert.deepEqual([block(body,'answers'),block(body,'earlier')],[undefined,undefined]);
  assert(!/takenOver|takesOver/.test(JSON.stringify(mail)),'only the owner sees how the two belong together');

  // Both sides of it are shown to the lead: with the operations, in its mail and in the state of the instruction.
  const {operations:turns}=await x.list();
  assert.deepEqual(turns.find(o=>o.opId===first.opId).takenOverBy,{task:turn.taskId,worker:b.id});
  assert.equal(turns.find(o=>o.opId===turn.opId).takesOver,first.taskId);
  const pc=async()=>(await lead.tool('mail_read',{for:'pc',job,afterSeq:0})).messages;
  assert.deepEqual((await pc()).map(m=>[m.kind,m.from,m.takenOverBy?.worker,m.takesOver]),[['DONE',a.id,b.id,undefined]]);
  const {instruction}=await lead.tool('mail_status',{job,instruction:first.taskId});
  assert.deepEqual([instruction.state,instruction.takenOverBy],['done',{task:turn.taskId,worker:b.id}]);

  // What the new worker makes of it is the end, also when it has changed something.
  const end=await x.finish(b.id,'DONE','CHANGED\nFixed two cases.');
  assert.equal(end.message,undefined);
  assert.deepEqual(await state(x,b.id),['retired',false]);
  assert.deepEqual((await x.live()).map(w=>w.id),[a.id]);
  const [ended]=(await x.web('dot-open')).ended;
  assert.deepEqual([ended.id,ended.reason,ended.checks],[b.id,'checked',b.checks]);
  assert.equal((await x.finish(b.id,'DONE','CHANGED\nFixed two cases.')).duplicate,true);
  assert.deepEqual((await pc()).map(m=>[m.kind,m.from,m.takenOverBy?.worker,m.takesOver]),[['DONE',a.id,b.id,undefined],['DONE',b.id,undefined,first.taskId]]);

  // The next task goes to the same name. Its result is passed on with what was asked before, in the owner's words.
  await lead('send',{worker:a.alias,body:scoped('Make it faster.')});
  assert.equal((await x.get(a.id)).state,'busy');
  const follow=await enter(x,a.id);
  assert.equal(block(follow.brief,'report'),'CHANGED\nFixed two cases.');
  assert(!follow.control.args.message.includes('Fixed two cases.'));
  await x.finish(a.id,'QUESTION','How fast?');
  await lead('send',{worker:a.alias,body:'Twice as fast.',answerTo:(await x.turn(a.id)).resultId});
  assert(!((await enter(x,a.id)).brief.includes('Fixed two cases.')));
  await x.finish(a.id,'DONE','Twice as fast now.');
  const [,c]=await x.live();
  assert.equal(c.alias,'low-3');
  await x.deliver(c.id);
  const next=(await x.inbox(c.id))[0].body;
  assert.equal(block(next,'task'),'Make it faster.');
  assert.equal(block(next,'answers'),'Question: How fast?\nAnswer: Twice as fast.');
  assert.equal(block(next,'earlier'),'Request: Write the parser.\nReport: CHANGED\nFixed two cases.');
  assert.equal(block(next,'report'),'Twice as fast now.');
  await x.finish(c.id);
  assert.equal((await admin('dot-worker-list',{job})).workers.length,1);
});

test('until nothing is left to fix: as long as one has put something right, another new worker takes over',async t=>{
  const x=await workshop(t,{look:'until'}),r=await x.start('Write the parser.'),ids=[r.workers[0].id],tasks=[];
  // The present worker is told its task and ends it with this report. Another one is there then, or it stays.
  const next=async report=>{
    const id=(await x.live()).find(w=>w.state==='busy').id;
    const {brief}=await enter(x,id);
    if(tasks.length===3)assert.match(brief,/<report>[^]*Two cases were missing[^]*UNCHANGED[^]*It holds\.[^]*<\/report>/);
    const {taskId}=await x.turn(id),{body}=(await x.inbox(id)).find(m=>m.id===taskId);
    tasks.push(taskId);
    assert.equal((await x.finish(id,'DONE',report)).message,undefined);
    const [owner,w,...more]=await x.live();
    assert.deepEqual([more,owner.id,owner.state,owner.checkedBy?.worker],[[],ids[0],'idle',w?.id]);
    if(w){assert.equal(w.checks.worker,ids[0]);ids.push(w.id);}
    return body;
  };
  await next('Parser written.');
  await next('**CHANGED**\n\nTwo cases were missing.');
  const third=await next('UNCHANGED\nIt holds.');
  assert.equal(ids.length,3);
  assert.deepEqual(['task','report','earlier'].map(n=>block(third,n)),['Write the parser.','**CHANGED**\n\nTwo cases were missing.',undefined]);
  assert.match(third,/Begin your report with the line CHANGED or UNCHANGED, for whether you changed the result, and add NOT CHECKED to that line when the checks it needs could not run\. After UNCHANGED the report above stays the answer[^]*After CHANGED [^]*write the whole answer to the task/);
  assert(!/another|again/i.test(third.slice(third.lastIndexOf('</report>'))),'it is not told that its answer decides whether another one follows');
  // Each stands for the one before it, and the first task is the owner's.
  const {operations:turns}=await x.list(),of=id=>turns.find(o=>o.taskId===id);
  assert.deepEqual(tasks.map(id=>[of(id).takesOver,of(id).takenOverBy?.task]),[[undefined,tasks[1]],[tasks[0],tasks[2]],[tasks[1],undefined]]);
  // The last one changed nothing: the result before it stays, and is named with it.
  const kept=of(tasks[2]).keepsResult;
  assert.deepEqual([kept.id,of(tasks[1]).keepsResult,of(tasks[0]).keepsResult],[of(tasks[1]).resultId,undefined,undefined]);
  assert.equal((await x.lead.tool('mail_read',{for:'pc',job:x.job,view:'room',afterSeq:kept.seq-1,limit:1})).messages[0].id,kept.id);
  // The next task of the same name: what was asked before is told once, with the last report.
  await x.lead('send',{worker:r.workers[0].alias,body:scoped('Make it faster.')});
  const from=ids.length;
  await next('Twice as fast.');
  // It ends in any case.
  const later=await next('CHANGED\nOne more.');
  assert.deepEqual(['task','earlier'].map(n=>block(later,n)),['Make it faster.','Request: Write the parser.\nReport: **CHANGED**\n\nTwo cases were missing.\n\nChecked by another worker: UNCHANGED\nIt holds.']);
  while((await x.live()).some(w=>w.state==='busy')){
    assert(ids.length<from+9);
    await next('CHANGED\nOne more.');
  }
  assert.equal(ids.length,from+5);
});

test('a result that changed nothing is the last word at once, and none is lost when nobody new can be started',async t=>{
  const x=await workshop(t),{admin}=x;
  // Only reading was allowed: by the device it came from, by what the request needs or by the scope line of the command line.
  const a=(await x.spawn(scoped('Read it.'))).worker.id;
  await x.deliver(a);
  assert.equal((await x.finish(a,'DONE','Read.')).duplicate,false);
  const approver=await x.enroll('approve');
  const b=(await approver.call('dot-worker',{op:'spawn',job:x.job,request:randomUUID(),dot,model:'gpt-6.2-sol',effort:'high',brief:'notes.md 요약해줘'})).worker.id;
  const {d}=await x.look(b),start=await x.ack(b,JSON.stringify({purpose:'요약',material:'notes.md',needs:'read'}));
  await x.report(b,{path:d.expectedPath,status:'spawned'});
  // Only the answer to the description carries the worker's code.
  x.call.keys.set(b,(await x.call(x.cloud,'mail_status',{access:codeOf(start)})).agent.access);
  assert.equal((await x.finish(b,'DONE','Summary.')).duplicate,false);
  const line=describedScope({purpose:'Find the gaps',material:'notes.md',needs:'read'},'Demo'),e=(await x.start(DOT_SCOPE_PREFIX+line+'\nFind them.')).workers[0].id;
  await x.deliver(e);
  assert.equal((await x.finish(e,'DONE','Two gaps.')).duplicate,false);
  // It was allowed to change something and says that it did not.
  const u=(await x.start('Fix it if it is broken.')).workers[0].id;
  await x.deliver(u);
  assert.equal((await x.finish(u,'DONE','UNCHANGED\nIt works.')).duplicate,false);
  assert.deepEqual((await x.live()).map(w=>[w.id,w.state]),[[a,'idle'],[b,'idle'],[e,'idle'],[u,'idle']]);
  // New controls are paused, so the worker looks for itself, and that is the end of this task.
  const c=(await x.start('Change it.')).workers[0].id;
  await x.deliver(c);
  await admin('dot-worker-maintenance',{paused:true});
  back(await x.finish(c,'DONE','Changed.'));
  await admin('dot-worker-maintenance',{paused:false});
  await x.finish(c,'DONE','Changed and checked.');
  assert.deepEqual(await state(x,c),['idle',false]);
  assert.equal((await x.live()).length,5);
  // A task as long as a message leaves no room for the report.
  const long=(await x.start('x'.repeat(15800))).workers[0].id;
  await x.deliver(long);
  back(await x.finish(long,'DONE','Changed.'));
  // How many are at work is no reason either. The check adds one worker and keeps the number busy.
  await x.finish(long,'DONE','Changed.  ');
  const many=[];
  for(let n=0;n<9;n++)many.push((await x.start('Part '+n)).workers[0].id);
  const open=(await x.live()).length;
  await x.deliver(many[0]);
  assert.equal((await x.finish(many[0])).message,undefined);
  assert((await x.get(many[0])).checkedBy);
  assert.deepEqual([(await x.live()).length,(await x.live()).filter(w=>w.state!=='idle').length],[open+1,9]);
});

test('a short page gives the whole of the one task it looks at, with the worker that took it over',async t=>{
  const x=await workshop(t),{lead,job,web}=x;
  const a=(await x.start('One.')).workers[0],first=(await x.turn(a.id)).taskId;
  await x.deliver(a.id);
  const done=(await x.finish(a.id,'DONE','Written.')).id,[,b]=await x.live(),second=b.activeTaskId;
  await x.deliver(b.id);
  const question=(await x.finish(b.id,'QUESTION','Which one?')).id;
  await lead('send',{worker:a.alias,body:'The first.',answerTo:question});
  const reply=(await x.turn(b.id)).answerId;
  await x.deliver(b.id);
  const end=(await x.finish(b.id,'DONE','Checked.')).id;
  // The next task of the same worker is another one.
  await lead('send',{worker:a.id,body:scoped('Two.')});
  const next=(await x.turn(a.id)).taskId;
  await chatter(x.f,job,40);
  const chain=[first,done,second,question,reply,end];
  const look=async q=>{const r=await web('room?job='+job+'&limit=20'+q),ids=r.messages.map(m=>m.id);return {r,ids:[...chain,next].filter(id=>ids.includes(id))};};
  for(const q of ['','&task=x','&task=m999999']){
    const {r,ids}=await look(q);
    assert.deepEqual([ids,r.task],[[next],undefined],q);
  }
  // Whichever of its messages the page names.
  for(const id of chain){
    const {r,ids}=await look('&task='+id);
    assert.deepEqual([r.task.id,[...r.task.ids].sort(),ids],[first,[...chain].sort(),[...chain,next]],id);
    assert.deepEqual([r.names[a.id],r.names[b.id]],[{alias:a.alias,dot},{alias:b.alias,dot,checks:b.checks}]);
    assert.deepEqual([r.more,r.messages.length],[true,20+chain.length+1]);
  }
});

test('of a task with very many reports the page gets the newest, its instruction and the one a link names',async t=>{
  const x=await workshop(t),{job,web}=x,a=(await x.start('Long.')).workers[0],task=(await x.turn(a.id)).taskId;
  await x.deliver(a.id);
  await inStore(x.f,db=>{
    const add=db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at,reply_to)
      SELECT 'm'||(seq+1),?,'cloud',?,'pc','REPORT','Step '||?,'step'||seq,'h',1,?,? FROM sqlite_sequence WHERE name='messages'`);
    for(let i=0;i<230;i++)add.run(job,a.id,i,Date.now(),task);
  });
  const reports=await inStore(x.f,db=>db.prepare("SELECT id FROM messages WHERE reply_to=? AND body LIKE 'Step %' ORDER BY seq").all(task).map(m=>m.id));
  const {messages,task:shown}=await web('room?job='+job+'&limit=20&task='+reports[3]),ids=messages.map(m=>m.id);
  assert.deepEqual([shown.id,...[task,reports[3],reports[4],reports.at(-1)].map(id=>ids.includes(id)&&shown.ids.includes(id))],[task,true,true,false,true]);
});

test('a result that comes before the word that its worker was started is passed on with that word',async t=>{
  const x=await workshop(t),a=(await x.start('One.')).workers[0].id;
  const {d}=await x.look(a);
  await x.ack(a);
  await x.finish(a,'DONE','Quick.');
  assert.deepEqual((await x.live()).map(w=>w.id),[a]);
  await x.report(a,{path:d.expectedPath,status:'spawned'});
  const [owner,b,...more]=await x.live();
  assert.deepEqual([more,b.state,owner.checkedBy.worker],[[],'busy',b.id]);
  await x.deliver(b.id);
  await x.finish(b.id);
  assert.deepEqual(await state(x,b.id),['retired',false]);
});

test('the pinned folder goes to the worker, its answers and its checker, but not to the Dot or a viewer',async t=>{
  const x=await workshop(t),{hostId,device}=x.pc;
  const folder='D:\\Private projects\\Demo',moved='D:\\Elsewhere\\Demo';
  const sync=path=>device('sync',{hostId,projectPaths:[{id:'demo',folder:path},{id:'pc-workspace',folder:'D:\\Excluded'}]});
  await sync(folder);
  assert.equal((await x.room()).folder,folder);
  const a=(await x.start('Write it.')).workers[0].id;
  await sync(moved);
  const inside=async (id,path,edits=true)=>{
    const {brief,control}=await enter(x,id);
    assert(brief.includes("The project folder 'Demo' is "+'"'+path+'" on the owner\'s PC.'));
    assert.equal(brief.includes('Files meant for the owner go into the project folder. If that fails, the first sentence of your result says so and where they are.'),edits);
    for(const record of [control,await x.inbox(id),await x.list(),await x.web('hosts'),await x.web('history-room?job='+x.job),await x.admin('audit',{limit:100})])
      assert.doesNotMatch(JSON.stringify(record),/Private projects|Elsewhere|Excluded/);
  };
  await inside(a,folder);
  const question=await x.finish(a,'QUESTION','What colour?');
  await x.lead('send',{worker:a,answerTo:question.id,body:'Red.'});
  await inside(a,folder);
  await x.finish(a,'DONE','Red.');
  const b=(await x.get(a)).checkedBy.worker;
  await inside(b,folder);
  await x.finish(b,'DONE','UNCHANGED\nVerified.');
  await x.lead('send',{worker:a,body:scoped('Next.'),recheck:false});
  await inside(a,moved);
  await x.finish(a);
  const read=(await x.spawn(scoped('Read.'))).worker.id;
  await inside(read,moved,false);
  await x.finish(read);
  const run=(await x.spawn(DOT_SCOPE_PREFIX+describedScope({purpose:'Test',material:'all',needs:'run'},'Demo')+'\nRun the tests.')).worker.id;
  await inside(run,moved,false);
  await x.finish(run);
  for(const access of ['view','read','work']){
    const client=await x.enroll(access),room=await client.call('room?job='+x.job);
    assert.equal(room.folder,access==='work'?moved:undefined);
    if(access!=='work')assert.doesNotMatch(JSON.stringify(room),/Private projects|Elsewhere/);
  }
});

test('ending a checker keeps earlier corrections, ending the author ends the check too',async t=>{
  const x=await workshop(t,{look:'until'}),a=(await x.start('Build.')).workers[0];
  const end=async id=>x.act('retire',{worker:id,force:true,expectedOpId:(await x.shown(id)).opId});
  await x.work(a.id);
  const b=(await x.get(a.id)).checkedBy.worker;
  await x.deliver(b);
  await x.finish(b,'DONE','CHANGED\nRepaired.');
  const c=(await x.get(a.id)).checkedBy.worker;
  await x.deliver(c);
  await x.store(db=>{
    db.prepare('UPDATE dot_operations SET updated_at=0 WHERE agent_id=?').run(a.id);
    db.prepare('UPDATE dot_agents SET created_at=0 WHERE agent_id=?').run(a.id);
    db.prepare("UPDATE state SET v='0' WHERE k='last_cleanup'").run();
  });
  await x.admin('counters');
  assert.equal((await x.get(a.id)).checkedBy.worker,c);
  await x.lead('send',{worker:a.alias,addition:true,body:'Keep both </report> examples.'});
  const releasedAt=Date.now();
  await end(c);
  assert(Date.parse((await x.get(a.id)).endsAt)>=releasedAt+7*86400000);
  await assert.rejects(x.finish(c,'DONE','CHANGED\nToo late.'));
  assert.equal((await x.get(a.id)).checkedBy,undefined);
  await x.lead('send',{worker:a.id,body:scoped('Next.')});
  const {brief}=await enter(x,a.id);
  assert.match(block(brief,'report'),/Repaired\.[^]*Keep both ‹\/report> examples\./);
  await x.finish(a.id);
  const d=(await x.get(a.id)).checkedBy.worker;
  await x.deliver(d);
  assert.match(block((await x.inbox(d))[0].body,'earlier'),/Repaired\./);
  // As for a worker at work, ending it takes the word for it.
  await assert.rejects(x.act('retire',{worker:a.id,force:false,expectedOpId:(await x.shown(a.id)).opId}),/worker_busy/);
  const ended=await end(a.id);
  assert.deepEqual(new Set(ended.ended),new Set([a.id,d]));
  assert.deepEqual(await x.live(),[]);
});

test('a new worker that never starts takes nothing over: the one that was done is there again',async t=>{
  const x=await workshop(t),{job,lead}=x,a=(await x.start('One.')).workers[0];
  await x.deliver(a.id);
  const first=await x.turn(a.id),over=async()=>(await x.list()).operations.find(o=>o.opId===first.opId).takenOverBy;
  const done=await x.finish(a.id,'DONE','Written.'),[,b]=await x.live();
  assert.deepEqual(await over(),{task:b.activeTaskId,worker:b.id});
  // The Dot declined it.
  await x.ack(b.id);
  await x.report(b.id,{status:'rejected'},{body:'Not permitted here.'});
  assert.deepEqual([(await x.get(b.id)).retireReason,(await x.live()).map(w=>[w.id,w.alias,w.state])],['spawn_failed',[[a.id,a.alias,'idle']]]);
  assert.equal(await over(),undefined);
  const mail=async()=>(await lead.tool('mail_read',{for:'pc',job,afterSeq:0})).messages.filter(m=>m.kind==='DONE').map(m=>[m.id,m.takenOverBy?.worker]);
  assert.deepEqual(await mail(),[[done.id,undefined]]);
  // It goes on with the next task of its name, and that result is passed on as usual.
  await lead('send',{worker:a.alias,body:scoped('Two.')});
  await x.deliver(a.id);
  await x.finish(a.id,'DONE','Second.');
  const [,c]=await x.live();
  assert.deepEqual([c.alias,c.state,(await x.get(a.id)).checkedBy.worker],['low-3','busy',c.id]);
  // Ended before anyone had read its start, it has taken nothing over either. The original stays available.
  await x.act('retire',{worker:c.id,force:true,expectedOpId:(await x.shown(c.id)).opId});
  assert.deepEqual([(await x.list()).operations.filter(o=>o.takenOverBy),(await x.live()).map(w=>[w.id,w.checkedBy])],[[],[[a.id,undefined]]]);
});

test('regression: a successor that already worked is not undone by the carrier’s rejection',async t=>{
  const x=await workshop(t),a=(await x.start('Repair the parser.')).workers[0].id;
  await x.deliver(a);
  const first=await x.finish(a,'DONE','Written.'),[,b]=await x.live(),{o}=await x.look(b.id);
  await x.ack(b.id);
  const done=await x.finish(b.id,'DONE','CHANGED\nFixed the last case.');
  const carrier=await x.report(b.id,{status:'rejected'},{body:'Agent thread limit reached.'});
  const turns=(await x.list()).operations;
  assert.deepEqual(turns.find(it=>it.taskId===o.taskId).takesOver,(await x.turn(a)).taskId);
  assert.deepEqual((await x.turn(a)).takenOverBy,{worker:b.id,task:o.taskId});
  assert.deepEqual(await state(x,a),['idle',false]);
  assert.equal((await x.get(a)).checkedBy,undefined);
  const op=await x.turn(b.id);
  assert.deepEqual([op.reportId,op.resultId,op.reportSummary],[carrier.id,done.id,'Agent thread limit reached.']);
  for(const view of ['inbox','room','handover']){
    const mail=(await x.lead.tool('mail_read',{for:'pc',job:x.job,view,afterSeq:0})).messages;
    const result=mail.find(m=>m.id===done.id);
    assert.equal(mail.find(m=>m.id===first.id)?.takenOverBy?.worker,b.id,view);
    assert.equal(result?.body,'CHANGED\nFixed the last case.',view);
    assert.equal(result?.deliveryConflict?.reportId,carrier.id,view);
  }
  assert.notEqual((await x.lead.tool('mail_status',{job:x.job,instruction:o.taskId})).instruction.state,'done');
  const shown=(await x.room()).messages;
  assert.equal(shown.find(m=>m.id===o.taskId).state,'uncertain');
  assert.equal(shown.find(m=>m.id===o.taskId).deliveryConflict.evidenceId,done.id);
  assert(shown.some(m=>m.id===done.id));
});

test('regression: progress on a takeover prevents a second launch; a late DONE remains conflicting evidence',async t=>{
  const x=await workshop(t),a=(await x.start('Repair the parser.')).workers[0].id;
  await x.deliver(a);
  await x.finish(a);
  const [,b]=await x.live(),{o}=await x.look(b.id);
  await x.ack(b.id);
  const progress=await x.mail.send(x.job,{kind:'REPORT',replyTo:o.taskId,fromLabel:b.id,clientRequestId:'REPORT-'+o.controlId+'-1',body:'Saved a correction.'});
  const refused=await x.report(b.id,{status:'rejected'},{body:'Too many agents.'});
  assert.deepEqual((await x.turn(b.id)).deliveryConflict,{reportId:refused.id,evidenceId:progress.id,reason:'Too many agents.'});
  assert.deepEqual((await x.live()).map(w=>w.id),[a,b.id]);
  const last=await x.finish(b.id,'DONE','CHANGED\nVerified the saved correction.');
  assert.equal((await x.turn(b.id)).deliveryConflict.evidenceId,last.id);
  const mail=(await x.lead.tool('mail_read',{for:'pc',job:x.job,view:'handover',afterSeq:0})).messages;
  for(const evidence of [progress.id,last.id])assert(mail.some(m=>m.id===evidence && m.deliveryConflict.reportId===refused.id));
});

test('takeover boundary: a conflicting BLOCKED remains visible in the handover, not just on its task',async t=>{
  const x=await workshop(t),a=(await x.start('Repair the parser.')).workers[0].id;
  await x.deliver(a);
  await x.finish(a);
  const [,b]=await x.live(),{o}=await x.look(b.id);
  await x.ack(b.id);
  const blocked=await x.finish(b.id,'BLOCKED','Saved a partial fix; input is missing.');
  const refused=await x.report(b.id,{status:'rejected',reason:'Start not confirmed.'});
  const handover=(await x.lead.tool('mail_read',{for:'pc',job:x.job,view:'handover',afterSeq:0})).messages;
  const evidence=handover.find(m=>m.id===blocked.id);
  assert.equal(evidence?.body,'Saved a partial fix; input is missing.');
  assert.deepEqual(evidence.deliveryConflict,{reportId:refused.id,evidenceId:blocked.id,reason:'Start not confirmed.'});
  assert.equal(handover.find(m=>m.id===o.taskId).deliveryConflict.evidenceId,blocked.id);
});

test('takeover boundary: a retry after the Dot returns carries the original wait cutoff',async t=>{
  const x=await workshop(t),a=(await x.start('Repair the parser.')).workers[0].id;
  await x.deliver(a);
  await x.store(db=>db.prepare('INSERT INTO dot_silent(dot,since,next) VALUES(?,?,?)').run(dot,Date.now(),Date.now()+600000));
  await x.finish(a);
  const [,b]=await x.live(),until=Date.parse(b.waitsForDot.until);
  await x.store(db=>db.prepare('UPDATE dot_silent SET back=?,next=NULL WHERE dot=?').run(Date.now(),dot));
  await x.spawn(scoped('Wake the server.'));
  let control;
  for(let i=0;i<50 && !control;i++){
    control=(await x.turn(b.id)).controlId;
    if(!control)await new Promise(r=>setTimeout(r,100));
  }
  assert(control,'the reviewer was offered its seat again');
  const wake=await x.store(db=>db.prepare('SELECT expires FROM delivery_deadlines WHERE event_id=?').get('evt_'+control));
  assert.equal(wake.expires,until,'regaining a seat must not extend the time to take up the work');
});

test('regression: early DONE cannot drop the required look when controls pause before the receipt',async t=>{
  const x=await workshop(t),a=(await x.start('Repair the parser.')).workers[0].id,{d,o}=await x.look(a);
  await x.ack(a);
  const done=await x.finish(a,'DONE','Quick change.');
  await x.admin('dot-worker-maintenance',{paused:true});
  await x.report(a,{path:d.expectedPath,status:'spawned'});
  // Even a restart cannot promote the unreviewed result to the final answer.
  await x.store(()=>0);
  assert.deepEqual(await state(x,a),['busy',true]);
  const room=(await x.room()).messages;
  assert.equal(room.find(m=>m.id===o.taskId)?.reviewPending,true);
  assert(!room.some(m=>m.id===done.id));
  assert.notEqual((await x.lead.tool('mail_status',{job:x.job,instruction:o.taskId})).instruction.state,'done');
  // Something else is said in the room while the result is held.
  await x.lead.tool('mail_send',{job:x.job,to:'desk',kind:'NOTICE',body:'Break.',clientRequestId:'break'});
  const onward=afterSeq=>x.lead.tool('mail_read',{for:'pc',job:x.job,view:'room',afterSeq}),before=await onward(0);
  assert(before.messages.some(m=>m.kind==='NOTICE'));
  assert(!before.messages.some(m=>m.id===done.id));
  await x.admin('dot-worker-maintenance',{paused:false});
  let b;
  for(let i=0;i<60 && !b;i++){
    b=(await x.live()).find(v=>v.id!==a);
    if(!b)await new Promise(r=>setTimeout(r,100));
  }
  assert(b,'the review resumes without another DONE from the ended worker');
  assert((await onward(before.nextSeq)).messages.some(m=>m.id===done.id),
    'a lead reading onward meets the DONE that was held until now');
  await x.deliver(b.id);
  assert.match((await x.inbox(b.id))[0].body,/Quick change\./);
  await x.finish(b.id,'DONE','UNCHANGED\nVerified.');
  assert.deepEqual(await state(x,b.id),['retired',false]);
});

test('regression: a review joining an already silent Dot has only an hour, not a day',async t=>{
  const x=await workshop(t),a=(await x.start('Repair the parser.')).workers[0].id;
  await x.deliver(a);
  await x.store(db=>db.prepare('INSERT INTO dot_silent(dot,since,next) VALUES(?,?,?)').run(dot,Date.now(),Date.now()+600000));
  await x.finish(a,'DONE','Ready for review.');
  const [,b]=await x.live(),o=await x.turn(b.id);
  assert.equal(o.controlId,null);
  assert.equal(Date.parse(b.waitsForDot.until),Date.parse(o.createdAt)+3600000);
  await x.store(db=>{
    db.prepare('UPDATE dot_seats SET until=until-3660000,again=0 WHERE agent_id=?').run(b.id);
    db.prepare('UPDATE dot_silent SET back=?,next=NULL WHERE dot=?').run(Date.now(),dot);
  });
  await x.spawn(scoped('Wake the server.'));
  for(let i=0;i<50 && (await x.get(b.id)).state!=='retired';i++)await new Promise(r=>setTimeout(r,100));
  assert.deepEqual([(await x.turn(b.id)).controlId,(await x.get(b.id)).retireReason],[null,'spawn_failed']);
});

test('a lead can end a task without a second look, at the start or with its answer',async t=>{
  const x=await setup(t,{look:'new'}),lead=await x.lease();
  const start=async(body,more={})=>(await lead('spawn',{dot,workers:one,brief:scoped(body),apply:true,...more})).workers[0].id;
  const live=async()=>(await x.list()).workers.filter(w=>!w.retiredAt).map(w=>[w.id,w.state,w.rechecks]);
  const a=await start('Repair the parser.',{recheck:false});
  await x.deliver(a);
  await x.finish(a,'DONE','Written.');
  assert.deepEqual(await live(),[[a,'idle',undefined]]);
  // Blocked before it changed anything, it is told to finish: no other worker looks at nothing.
  await lead('send',{worker:a,body:scoped('Repair the docs.')});
  await x.deliver(a);
  await x.finish(a,'BLOCKED','No connection.');
  await lead('send',{worker:a,body:'Finish without a change.',answerTo:(await x.turn(a)).resultId,recheck:false});
  await x.deliver(a);
  await x.finish(a,'DONE','Nothing was changed.');
  assert.deepEqual(await live(),[[a,'idle',undefined]]);
  // The next task is looked at again, and the worker that does so says whose result it has.
  await lead('send',{worker:a,body:scoped('Repair the tests.')});
  const task=(await x.turn(a)).taskId;
  await x.deliver(a);
  await x.finish(a,'DONE','Written.');
  assert.deepEqual((await live()).map(w=>w.slice(1)),[['idle',undefined],['busy',task]]);
});

test('what a lead adds to a task at work meets the worker at its DONE, and goes on to the next one',async t=>{
  const x=await workshop(t),w=(await x.start('Build the page.')).workers[0].id,call=x.lead;
  await x.deliver(w);
  const request=randomUUID(),input={worker:w,body:'Look at the phone width too.',addition:true,request},one=await call('send',input);
  assert.match(one.addedId,/^m\d+$/);
  assert.equal((await call('send',input)).addedId,one.addedId,'the same request adds nothing twice');
  await call('send',{worker:w,body:'And at the dark colours.',addition:true});
  // By its name too, as often as it is sent.
  const named={worker:(await x.get(w)).alias,body:'In both languages.',addition:true,request:randomUUID()};
  assert.equal((await call('send',named)).addedId,(await call('send',named)).addedId);
  // Nothing was sent to the Dot, and the worker is still at the same task.
  assert.equal((await x.get(w)).state,'busy');
  assert((await x.mail.read(w,x.job)).messages.some(m=>m.id===one.addedId));
  const first=await x.finish(w,'DONE','Built.');
  assert.match(first.message,/^This does not count as finished yet\. While you were at work the following was added/);
  assert.match(first.message,/<added>\nLook at the phone width too\.\n<\/added>\n\n<added>\nAnd at the dark colours\.\n<\/added>\n\n<added>\nIn both languages\.\n<\/added>$/);
  // Its answer was lost: the same send gets it again.
  assert.equal((await x.finish(w,'DONE','Built.')).message,first.message);
  assert.deepEqual(await said(x,w),[['REPORT','Built.']]);
  // Also later, and with what was added in the meantime.
  await x.store(db=>db.prepare("UPDATE messages SET created_at=created_at-300000 WHERE client_request_id LIKE 'REPORT-%-added-%'").run());
  await call('send',{worker:w,body:'And at the print view.',addition:true});
  const late=(await x.finish(w,'DONE','Built.')).message;
  assert.match(late,/phone width too[^]*dark colours[^]*print view/);
  assert.equal((await x.finish(w,'DONE','Built.')).message,late);
  // Whoever leads on reads in the handover what was added.
  assert((await x.lead.tool('mail_read',{for:'pc',job:x.job,view:'handover',afterSeq:0})).messages.some(m=>m.id===one.addedId));
  // Then it goes on as always: a new worker takes it over, and knows what was added.
  await x.finish(w,'DONE','Built for the phone.');
  const next=(await x.live())[1];
  assert.notEqual(next.id,w);
  // Nobody knows yet whether it starts: an addition would be lost if the task went back to the first.
  await assert.rejects(call('send',{worker:next.id,body:'Mind the print view.',addition:true}),/worker_not_at_work/);
  await x.deliver(next.id);
  await assert.rejects(call('send',{worker:next.id,body:'Mind the print view.',addition:true,expectedOpId:randomUUID()}),/worker_changed/);
  const brief=(await x.mail.read(next.id,x.job)).messages.find(m=>m.kind==='INSTRUCTION').body;
  assert.match(brief,/<task>\nBuild the page\.\n\nAdded while it was being done:\nLook at the phone width too\.\n\nAdded while it was being done:\nAnd at the dark colours\.\n\nAdded while it was being done:\nIn both languages\.\n\nAdded while it was being done:\nAnd at the print view\.\n<\/task>/);
  // A repeated send whose answer was lost still finds what it added.
  assert.equal((await call('send',input)).addedId,one.addedId);
  // The one that checks gets additions too.
  await call('send',{worker:w,body:'Mind the print view.',addition:true});
  assert.match((await x.finish(next.id,'DONE','UNCHANGED\nFine.')).message,/<added>\nMind the print view\.\n<\/added>$/);
  assert.equal((await x.finish(next.id,'DONE','CHANGED\nPrint view.')).message,undefined);
  await assert.rejects(call('send',{worker:w,body:'Too late.',addition:true}),/worker_not_at_work/);
});

test('two leads may use the same request number: each addition is made once, and each lead gets its own receipt',async t=>{
  const x=await setup(t),request=randomUUID(),sent=[];
  for(const who of ['a','b']){
    const lead=await x.lease(who.repeat(64)),w=(await lead('spawn',{dot,workers:one,brief:scoped('Part '+who),apply:true})).workers[0].id;
    await x.deliver(w);
    sent.push({w,add:()=>lead('send',{worker:w,body:'More of '+who,addition:true,request})});
  }
  for(const s of sent)s.first=await s.add();
  for(const {w,add,first} of sent){
    const again=await add();
    assert.deepEqual([again.addedId,again.workers.map(a=>a.id)],[first.addedId,[w]]);
    assert.deepEqual((await x.mail.read(w,x.job)).messages.filter(m=>m.kind==='NOTICE').map(m=>m.id),[first.addedId]);
  }
});

test('an addition comes with the answer to the next report, and the DONE that confirms it is the end',async t=>{
  const x=await workshop(t),w=(await x.start('Build the page.')).workers[0].id,add=(body,to=w)=>x.lead('send',{worker:to,body,addition:true});
  await x.deliver(w);
  const o=await x.turn(w),control=o.controlId;
  const report=n=>x.mail.send(x.job,{fromLabel:w,to:'pc',kind:'REPORT',replyTo:o.taskId,clientRequestId:`REPORT-${control}-${n}`,body:'Step '+n+'.'});
  const done=(body,seen='')=>x.mail.send(x.job,{fromLabel:w,to:'pc',kind:'DONE',strictDone:true,replyTo:o.taskId,clientRequestId:'DONE-'+control+seen,body});
  assert.equal((await report(1)).added,undefined);
  const a=await add('Look at the phone width too.'),first=await report(2);
  assert.match(first.added,/<added>\nLook at the phone width too\.\n<\/added>$/);
  assert(first.added.includes(`clientRequestId:"DONE-${control}-${a.addedId}"`));
  // The answer got lost: the same report gets it again, with what has come since. A new report is told nothing twice.
  assert.equal((await report(2)).added,first.added);
  const b=await add('And the dark colours.'),again=await report(2);
  assert(again.duplicate && /phone width[^]*dark colours/.test(again.added) && again.added.includes(`-${b.addedId}"`));
  assert.equal((await report(3)).added,undefined);
  // It has seen the first one only: the second meets it at its DONE, and that one is not told the first again.
  const held=await done('Built.','-'+a.addedId);
  assert.match(held.message,/<added>\nAnd the dark colours\.\n<\/added>$/);assert.doesNotMatch(held.message,/phone width/);
  const end=await done('Built, dark too.','-'+b.addedId);
  assert.equal(end.message,undefined);
  const again2=await done('Built, dark too.','-'+b.addedId);
  assert.deepEqual([again2.id,again2.duplicate],[end.id,true]);
  assert.deepEqual((await said(x,w)).at(-1),['DONE','Built, dark too.']);
  // One that never tells the ID, as after a lost answer, is asked again. An ID that is none confirms nothing.
  const n=(await x.live())[1].id;await x.deliver(n);
  const c=await add('Mind the print view.',n),turn=await x.turn(n);
  const read=(await x.mail.read(n,x.job)).messages.find(m=>m.id===c.addedId);
  assert(read.addition.includes(`"DONE-${turn.controlId}-${c.addedId}"`));
  const last=(seen,body)=>x.mail.send(x.job,{fromLabel:n,to:'pc',kind:'DONE',strictDone:true,replyTo:turn.taskId,clientRequestId:'DONE-'+turn.controlId+seen,body});
  assert.match((await last('-m999999','UNCHANGED\nFine.')).message,/print view/);
  assert.equal((await last('','UNCHANGED\nFine, print too.')).message,undefined);
});

test('a result of an agreed shape: one that does not fit is not stored, and a new worker keeps to it too',async t=>{
  const x=await workshop(t),shape={type:'object',required:['files'],properties:{files:{type:'array',items:{type:'string'}}}};
  await assert.rejects(x.start(withOutput('List them.',{type:'object',format:'x'})),/output_refused[^]*"format\\?" is not supported/);
  const w=(await x.start(withOutput('Write the files and list them.',shape))).workers[0].id;
  await x.deliver(w);
  await assert.rejects(x.finish(w,'DONE','Written.'),/output_invalid[^]*not one JSON object[^]*same clientRequestId/);
  await assert.rejects(x.finish(w,'DONE','{"files":"a.js"}'),/the object\.files is string, not array/);
  assert.deepEqual(await said(x,w),[]);
  // What was added comes first: the result is about to change anyway.
  await x.lead('send',{worker:w,body:'And b.js.',addition:true});
  assert.match((await x.finish(w,'DONE','{"files":["a.js"]}')).message,/And b\.js/);
  const first=await x.finish(w,'DONE','{"files":["a.js","b.js"]}');
  const next=(await x.live())[1];await x.deliver(next.id);
  assert.match((await x.mail.read(next.id,x.job)).messages.find(m=>m.kind==='INSTRUCTION').body,/<task>[^]*MADANG-OUTPUT-V1[^]*<\/task>/);
  await assert.rejects(x.finish(next.id,'DONE','CHANGED\nOne more file.'),/output_invalid/);
  const task=(await x.turn(next.id)).taskId;
  assert.equal((await x.finish(next.id,'DONE','UNCHANGED\nBoth are there.')).message,undefined);
  const {operations:turns}=await x.list();
  assert.equal(turns.find(o=>o.taskId===task).keepsResult.id,first.id);
});

test('a name the lead gives stays with the original worker, and is taken once in a room',async t=>{
  const x=await workshop(t),start=workers=>x.lead('spawn',{dot,workers,brief:scoped('Build it.'),apply:true});
  const {workers:[worker]}=await start([{count:1,effort:'high',name:'parser'}]);
  assert.equal(worker.alias,'parser');
  await assert.rejects(start([{count:1,effort:'low',name:'parser'}]),/worker_name_taken/);
  for(const bad of [{count:2,name:'many'},{count:1,name:'Upper'},{count:1,name:dot},{count:1,name:'dw'+'0'.repeat(24)}])
    await assert.rejects(start([{effort:'high',...bad}]),/invalid_workers/);
  await x.deliver(worker.id);await x.finish(worker.id,'DONE','Built.');
  const [original,next]=await x.live();
  assert.deepEqual([original.alias,original.id,next.checks.worker],['parser',worker.id,worker.id]);
});

test('a report repeated after the task has ended, or by one without the key, brings no addition',async t=>{
  const x=await workshop(t),w=(await x.start('Build it.')).workers[0].id;
  await x.deliver(w);
  const o=await x.turn(w),send=(input={})=>x.mail.send(x.job,{fromLabel:w,to:'pc',kind:'REPORT',replyTo:o.taskId,clientRequestId:'REPORT-'+o.controlId+'-1',body:'Begun.',...input});
  await send();await x.lead('send',{worker:w,body:'Secret wish.',addition:true});
  const other=await send({access:'dk'+'0'.repeat(32)});
  assert(other.duplicate && other.added===undefined);
  assert.match((await x.finish(w,'DONE','Built.')).message,/Secret wish/);
  await x.finish(w,'DONE','Built with the wish.');
  assert.equal((await send()).added,undefined);
});

test('an addition is not for one that waits for an answer, nor longer than the worker is told at once',async t=>{
  const x=await workshop(t),w=(await x.start('Build it.')).workers[0].id,call=x.lead;
  await x.deliver(w);
  await assert.rejects(call('send',{worker:w,body:'x'.repeat(4097),addition:true}),/invalid_body/);
  await assert.rejects(call('send',{worker:w,body:'More.',addition:true,recheck:false}),/invalid_request/);
  await x.finish(w,'QUESTION','Which one?');
  await assert.rejects(call('send',{worker:w,body:'More.',addition:true}),/worker_not_at_work/);
});
