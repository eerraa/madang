// How a Dot starts and continues its workers. A disposable Worker, no live provider calls. What a request needs before it is
// started, what ends or waits meanwhile, and what the owner sees of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {SCOPE,codeOf,scoped} from './dot-call-fixture.mjs';
import {chatter,dot,setup} from './dot-fixture.mjs';
import {DIRECT_CONTROL,DIRECT_GUIDE,describedScope,parseDescription} from '../src/dot/direct.mts';
import {DOT_SCOPE_MAX_BYTES,parseTaskScope,workerBrief} from '../src/dot/workers.mts';

const one=[{effort:'low',count:1}],MIN=60000;
const SAID={purpose:'회의록에서 할 일을 뽑기',material:'notes.md',needs:'read'};
const LINE="Purpose: 회의록에서 할 일을 뽑기. Material: notes.md in project folder 'Demo'. Tools: file read, list and search in the whole project, also reading other paths the task names, and Ilson's skills and MCP tools with their files. "+
  'Report the findings in Madang, then end. No edits, no commands.';
const refusal=async(promise,error)=>{
  let e;
  try{await promise;}catch(caught){e=caught;}
  assert(e,'expected '+error);
  assert.equal(JSON.parse(e.message).error,error);
};
const failed=async(x,worker)=>{
  const w=await x.get(worker);
  return [w.state,w.retireReason];
};

test('the Dot itself starts, continues and checks a worker, and Madang keeps its task',async t=>{
  const x=await setup(t),{call,cloud,admin,job}=x;
  assert.equal((await call(cloud,'mail_status',{guide:'dot-workers'})).guide,DIRECT_GUIDE);
  const r=await x.spawn(scoped('private words'));
  assert.equal(r.describing,undefined);
  const w=r.worker.id,{d,message}=await x.look(w);
  assert.equal(message.body,DIRECT_CONTROL);
  assert.equal(d.request,undefined);
  assert.match(d.args.message,/Disclosed scope "Read the test notes and answer\."/);
  assert(!JSON.stringify(message).includes('private words'));
  assert.match(d.args.message,/^Madang worker\. Disclosed scope /);
  await x.deliver(w);
  assert.equal((await x.mail.read(w,job)).messages[0].body,scoped('private words'));
  await x.finish(w,'QUESTION','Which one?');
  assert.equal((await x.get(w)).attention,'question');
  const lead=await x.lease();
  const asked=(await x.turn(w));
  await lead('send',{worker:w,body:'The first.',answerTo:asked.resultId});
  // The Dot sees that it passes on an answer and which one, not what it says.
  const passed=await x.look(w),answer=(await x.turn(w)).answerId;
  assert.match(answer,/^m\d+$/);
  assert(passed.d.args.message.startsWith(`Madang worker. Answer ${answer} to your last message is in your Madang inbox. Disclosed scope "Read the test notes`));
  assert(!JSON.stringify(passed.message).includes('The first.'));
  await x.work(w);
  assert.equal((await x.get(w)).state,'idle');
  assert.equal((await x.shown(w)).canSend,true);
  // The next task goes to the same worker, by the Dot again.
  await x.task(w,scoped('more'));
  assert.equal((await x.look(w)).d.args.target,(await x.get(w)).path);
  await x.work(w);
  const check=await admin('dot-worker-check',{job,worker:w,request:randomUUID()});
  const {d:probe,report}=await x.mail.claim(await x.control(w),check.operations[0].controlId,'check');
  assert.deepEqual(probe.args,{});
  await report({agents:[{path:(await x.get(w)).path,status:'completed'}]});
  assert.equal((await x.get(w)).runtimeStatus,'completed');
  // A lead states the scope itself.
  await refusal(lead('spawn',{dot,workers:one,brief:'no scope',apply:true}),'task_scope_required');
  assert.equal((await lead('spawn',{dot,workers:one,brief:SCOPE+'x',apply:true})).workers[0].state,'busy');
});

test('the Dot describes a plain request in its ACK and gets what the start takes once',async t=>{
  const x=await setup(t),{call,cloud,job}=x;
  const text='notes.md 읽고 할 일만 뽑아줘. 비밀 단어는 없음';
  const r=await x.spawn(text),w=r.worker.id;
  assert.equal(r.describing,true);
  const {o,d}=await x.look(w);
  assert.deepEqual(d.request,{text,folder:'Demo'});
  assert.deepEqual([d.args,d.phase,d.expectedPath],[undefined,'spawn',(await x.get(w)).path]);
  assert.equal((await x.requests())[0].state,'describing');
  const got=await x.ack(w,JSON.stringify(SAID));
  assert.equal(got.duplicate,false);
  assert.deepEqual([got.args.model,got.args.reasoning_effort,got.args.fork_turns],['gpt-6.2-sol','high','none']);
  assert(got.args.message.includes('Disclosed scope "'+LINE.replace(/\.$/,'')));
  // Asked again, it gets neither the request nor the code a second time.
  const again=await x.ack(w,JSON.stringify(SAID));
  assert.deepEqual([again.duplicate,again.args],[true,undefined]);
  const second=(await x.look(w)).d;
  assert.deepEqual([second?.args,second?.request],[undefined,undefined]);
  await x.report(w,{path:d.expectedPath,status:'spawned'});
  const {agent}=await call(cloud,'mail_status',{access:codeOf(got)});
  assert(agent.brief.includes("Madang wrote the first line of that instruction from a short description of the owner's text below it."));
  assert(agent.brief.includes('Madang keeps this work and may send your next message through a different agent;'));
  const mail=(await call(cloud,'mail_read',{for:w,job,access:agent.access})).messages;
  assert.deepEqual(mail.map(m=>[m.id,m.body]),[[o.taskId,'MADANG-SCOPE-V1: '+LINE+'\n'+text]]);
  const row=(await x.requests())[0];
  assert.deepEqual({...row,at:null},{task:o.taskId,worker:w,alias:r.worker.alias,dot,state:'described',purpose:SAID.purpose,material:SAID.material,
    needs:'read',scope:LINE,question:null,reason:null,code:null,at:null});
  await call(cloud,'mail_send',{job,to:'pc',access:agent.access,fromLabel:w,kind:'DONE',strictDone:true,replyTo:o.taskId,clientRequestId:'DONE-'+o.controlId,body:'ok'});
  // The next plain request carries the scope of the last one.
  const next=await x.task(w,'계속해줘');
  assert.equal(next.describing,true);
  assert.deepEqual((await x.look(w)).d.request,{text:'계속해줘',folder:'Demo',previous:LINE});
  const more=await x.ack(w,'```json\n'+JSON.stringify({purpose:'할 일 정리 이어서 하기',material:'',needs:'read'})+'\n```');
  assert.equal(more.args.target,(await x.get(w)).path);
  await x.report(w,{status:'sent'});
  assert.match((await x.requests())[0].scope,/^Purpose: 할 일 정리 이어서 하기\. Material: project folder 'Demo'\. /);
  assert.equal((await x.get(w)).state,'busy');
});

test('a request that is unclear, unreadable or takes more than the room allows starts nothing',async t=>{
  const x=await setup(t);
  const a=(await x.spawn('그거 해줘')).worker.id;
  assert.equal((await x.ack(a)).args,undefined);
  await assert.rejects(x.report(a,{path:(await x.get(a)).path,status:'spawned'}),/agent_report_invalid/);
  await x.report(a,{status:'rejected'},{body:'어떤 것을 말씀하시나요?'});
  assert.deepEqual(await failed(x,a),['retired','spawn_failed']);
  let row=(await x.requests())[0];
  assert.deepEqual([row.state,row.question,row.scope],['question','어떤 것을 말씀하시나요?',null]);
  assert.equal(await x.shown(a),undefined);
  // The room is read-only, so an edit is refused by Madang whatever the Dot thinks of it.
  const b=(await x.spawn('main.js 고쳐줘')).worker.id;
  assert.equal((await x.ack(b,JSON.stringify({...SAID,needs:'edit'}))).args,undefined);
  assert.deepEqual(await failed(x,b),['retired','spawn_failed']);
  row=(await x.requests())[0];
  assert.deepEqual([row.state,row.reason,row.needs],['refused','needs_permission','edit']);
  const c=(await x.spawn('notes.md 요약')).worker.id;
  assert.equal((await x.ack(c,'I will do that.')).args,undefined);
  row=(await x.requests())[0];
  assert.deepEqual([row.state,row.reason],['refused','unreadable']);
  // Accepted, but the Dot was not allowed to start it.
  const d=(await x.spawn('notes.md 요약')).worker.id;
  await x.ack(d,JSON.stringify(SAID));
  await x.report(d,{status:'rejected'},{body:'Not permitted here.'});
  row=(await x.requests())[0];
  assert.deepEqual([row.state,row.reason,row.purpose],['failed','Not permitted here.',SAID.purpose]);
  // An existing worker is free again.
  const w=(await x.spawn(scoped('x'))).worker.id;
  await x.work(w);
  await x.task(w,'그거');
  await x.ack(w);
  await x.report(w,{status:'rejected'},{body:'무엇을요?'});
  assert.equal((await x.get(w)).state,'idle');
  assert.equal((await x.requests())[0].state,'question');
});

test('controls nobody takes up end by themselves, and a worker unused for a week goes',async t=>{
  const x=await setup(t);
  const a=(await x.spawn(scoped('one'))).worker.id,b=(await x.spawn('plain')).worker.id;
  const later=(id,ms)=>x.store(db=>{
    db.prepare('UPDATE dot_operations SET created_at=created_at-?,updated_at=updated_at-? WHERE agent_id=?').run(ms,ms,id);
  });
  const until=async(id,state)=>{
    for(let i=0;i<80 && (await x.get(id)).state!==state;i++)await new Promise(r=>setTimeout(r,100));
    return failed(x,id);
  };
  // Every new control sets the alarm for the first one that is due.
  const arm=()=>x.spawn(scoped('next'));
  await later(a,16*MIN);
  await arm();
  assert.deepEqual(await until(a,'retired'),['retired','spawn_failed']);
  assert.equal((await x.get(b)).state,'busy');
  await later(b,16*MIN);
  await arm();
  await until(b,'retired');
  assert.equal((await x.requests())[0].state,'failed');
  const c=(await x.spawn(scoped('two'))).worker.id;
  await x.look(c);
  await x.ack(c);
  await later(c,11*MIN);
  await arm();
  for(let i=0;i<80 && (await x.get(c)).attention!=='uncertain';i++)await new Promise(r=>setTimeout(r,100));
  assert.deepEqual([(await x.get(c)).attention,(await x.turn(c)).outcome],['uncertain','uncertain']);
  // The worker answers after all.
  await x.finish(c);
  assert.deepEqual([(await x.get(c)).state,(await x.get(c)).attention],['idle',null]);
  const age=days=>x.store(db=>{
    db.prepare('UPDATE dot_operations SET updated_at=? WHERE agent_id=?').run(Date.now()-days*86400000,c);
    db.prepare('UPDATE dot_agents SET created_at=?,last_seen_at=? WHERE agent_id=?').run(Date.now()-days*86400000,Date.now()-days*86400000,c);
    db.prepare("UPDATE state SET v='0' WHERE k='last_cleanup'").run();
  });
  await age(6);
  await x.admin('counters');
  assert.equal((await x.get(c)).state,'idle');
  // The list says until when it stays.
  const left=Date.parse((await x.get(c)).endsAt)-Date.now();
  assert.ok(left>86400000-60000 && left<=86400000,String(left));
  await age(8);
  await x.admin('counters');
  assert.deepEqual(await failed(x,c),['retired','worker_expired']);
});

test('a Dot gets no fictional folder for the PC room and the lead can tell it from an unconnected CLI room',async t=>{
  const x=await setup(t,{project:{id:'pc-workspace',name:'프로젝트 없음'}});
  const w=(await x.spawn('notes.md 읽고 할 일만 뽑아줘')).worker.id;
  assert.equal((await x.look(w)).d.request.folder,'');
  assert.deepEqual((await x.list({allControllers:true})).workers.find(v=>v.id===w).room,{project:null,workspace:true,name:null});
  await x.admin('room-register',{job:'notes/unconnected'});
  const rooms=(await x.admin('room-list',{subject:'a'.repeat(64)})).rooms;
  assert.equal(rooms.find(r=>r.job===x.job).project,'No project');
  assert.equal(rooms.find(r=>r.job==='notes/unconnected').project,null);
  await x.ack(w,JSON.stringify(SAID));
  assert.equal((await x.requests())[0].scope,LINE.replace("in project folder 'Demo'",'on this PC'));
});

test('a bound project with no known name is not an unconnected room or a fictional folder',async t=>{
  const x=await setup(t);
  const w=(await x.spawn('notes.md 읽고 할 일만 뽑아줘')).worker.id;
  // Simulate a room whose binding survived but whose project name is no longer known.
  await x.store(db=>{
    db.prepare("UPDATE console_hosts SET catalog=json_set(catalog,'$.projects',json('[]')) WHERE host_id=?").run(x.pc.hostId);
    db.prepare("DELETE FROM console_project_names WHERE host_id=? AND project_id='demo'").run(x.pc.hostId);
    assert.equal(db.prepare('SELECT project_id FROM console_projects WHERE job=?').get(x.job).project_id,'demo');
  });
  assert.equal((await x.look(w)).d.request.folder,'');
  assert.deepEqual((await x.list({allControllers:true})).workers.find(v=>v.id===w).room,
    {project:null,workspace:false,unlisted:true,name:null});
  const rooms=(await x.admin('room-list',{subject:'a'.repeat(64)})).rooms;
  assert.equal(rooms.find(r=>r.job===x.job).project,'a project no longer listed');
});

test('the owner’s name for a project is what the lists show, and its folder what a Dot reads',async t=>{
  const x=await setup(t);
  const w=(await x.spawn('notes.md 읽고 할 일만 뽑아줘')).worker.id;
  await x.store(db=>db.prepare(`INSERT INTO console_project_state(host_id,project_id,state,alias,version) VALUES(?,'demo','open','회의 정리','v')
    ON CONFLICT(host_id,project_id) DO UPDATE SET alias=excluded.alias`).run(x.pc.hostId));
  assert.equal((await x.look(w)).d.request.folder,'Demo');
  assert.equal((await x.list({allControllers:true})).workers.find(v=>v.id===w).room.project,'회의 정리');
  assert.equal((await x.admin('room-list',{subject:'a'.repeat(64)})).rooms.find(r=>r.job===x.job).project,'회의 정리');
});

test('the rooms a lead chooses from: the open ones used last come first, and a list goes on after fifty',async t=>{
  const x=await setup(t),now=Date.now(),subject='a'.repeat(64);
  // Made one after the other, the last of them closed. Mail came to the first long after they were made.
  await x.store(db=>{
    const room=db.prepare("INSERT INTO rooms(job,state,created_at) VALUES(?,?,?)");
    for(let i=1;i<=60;i++)room.run('plan/'+i,i>55?'closed':'open',now-3600000+i*1000);
    db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at)
      VALUES('m900','plan/1','local','desk','pc','REPORT','Still at it.','late','h',12,?)`).run(now);
  });
  const names=async more=>{const r=await x.admin('room-list',{subject,...more});return {jobs:r.rooms.map(o=>o.job),more:r.more,cursor:r.cursor};};
  const first=await names({}),rest=await names({cursor:first.cursor});
  assert.deepEqual([first.jobs.length,first.more,first.cursor,rest.more,rest.cursor],[50,true,50,undefined,undefined]);
  const all=[...first.jobs,...rest.jobs].filter(j=>j.startsWith('plan/'));
  assert.deepEqual([all[0],all[1],all[54],all[55],all[59],new Set(all).size],['plan/1','plan/55','plan/2','plan/60','plan/56',60]);
  assert.deepEqual((await x.admin('room-list',{state:'open',cursor:50})).rooms.map(r=>r.job).slice(-1),['plan/2'],'and so does that of the root key');
});

const last=async x=>(await x.requests())[0];
const until=async(read,want)=>{
  let got;
  for(let i=0;i<80;i++){got=await read();if(want(got))break;await new Promise(r=>setTimeout(r,100));}
  return got;
};
test('with more than eight idle workers open one of them still takes a request to be described',async t=>{
  const x=await setup(t),a=(await x.spawn(scoped('one'))).worker.id;
  await x.work(a);
  for(let i=0;i<8;i++)await x.work((await x.spawn(scoped('w'+i))).worker.id);
  assert.equal((await x.shown(a)).canSend,true);
  const {open,busy}=(await x.target()).dotWork;
  assert.deepEqual([open,busy],[9,0]);
  assert.equal((await x.task(a,'정리해줘')).describing,true);
  await x.ack(a,JSON.stringify(SAID));
  await x.report(a,{status:'sent'});
  await x.finish(a);
  assert.equal((await last(x)).state,'described');
});

test('a short page keeps what is open in front of the owner, and the older pages join without a gap',async t=>{
  const x=await setup(t),{job,web}=x;
  const begin=async body=>{const r=await x.spawn(scoped(body));return {id:r.worker.id,alias:r.worker.alias,task:r.taskId};};
  const stopped=async()=>(await web('rooms')).rooms.find(r=>r.job===job).stoppedRequests;
  // One that is done and ended, one that asks, one at work, one the Dot did not start, one that is done.
  const ended=await begin('ended');
  await x.work(ended.id);
  await x.act('retire',{worker:ended.id,expectedOpId:(await x.shown(ended.id)).opId,force:false});
  const asks=await begin('asks');
  await x.deliver(asks.id);
  const question=(await x.finish(asks.id,'QUESTION','Which one?')).id;
  const works=await begin('works');
  await x.deliver(works.id);
  await x.finish(works.id,'REPORT','Begun.');
  const word=(await x.mail.send(job,{kind:'REPORT',replyTo:works.task,fromLabel:works.id,clientRequestId:'REPORT-'+(await x.turn(works.id)).controlId+'-2',body:'Half done.'})).id;
  // A result of an agent on the PC that the owner has not accepted.
  const page=await x.room(),pc=page.targets.find(v=>v.kind==='pc').id;
  const {receipt}=await web('actions',{op:'send',job,requestId:randomUUID(),expectedRevision:page.revision,permission:page.permission,body:'Look.',targetIds:[pc]});
  const device=async(path,body)=>{
    const r=await fetch(x.f.base+'/device/v1/'+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+x.pc.token},body:JSON.stringify(body)});
    assert.equal(r.status,200);
    return r.json();
  };
  const [given]=(await device('claim',{job,labels:[pc]})).tasks;
  assert.equal(given.id,receipt.sent[0]);
  for(const [state,body] of [['started'],['DONE','Looked.']])await device('events',{job,id:given.id,state,...(body&&{body})});
  const result=(await x.room()).messages.find(m=>m.kind==='DONE' && m.replyTo===given.id).id;
  const refused=await begin('refused');
  await x.ack(refused.id);
  await x.report(refused.id,{status:'rejected'},{body:'Not permitted here.'});
  const latest=await begin('latest');
  await x.work(latest.id);
  assert.deepEqual([await stopped(),(({open,busy})=>[open,busy])((await x.target()).dotWork)],[[refused.task],[3,2]]);
  await chatter(x.f,job,230);

  const all=await x.store(db=>db.prepare('SELECT id FROM messages WHERE job=? ORDER BY seq').all(job).map(m=>m.id));
  const kept=new Set([asks.task,question,works.task,word,given.id,result,refused.task,latest.task]);
  const ids=v=>v.messages.map(m=>m.id),at=(path,q)=>web(path+'?job='+job+q);
  for(const [q,n] of [['&limit=20',20],['&limit=50',50],['&limit=100',100],['&limit=30',200],['',200]]){
    const got=await at('room',q),tail=new Set(all.slice(-n));
    assert.deepEqual([ids(got),got.more,got.oldest,got.previous],[all.filter(id=>tail.has(id) || kept.has(id)),true,all.at(-n),all.at(-n-1)],q);
    assert.deepEqual(got.messages.filter(m=>m.actions.includes('answer') || m.actions.includes('accept')).map(m=>m.id),[question,result],q);
    assert.deepEqual([got.names[asks.id],got.names[ended.id]],[{alias:asks.alias,dot},undefined],q);
  }
  for(const n of [20,50,100]){
    let {oldest}=await at('room','&limit='+n),seen=all.slice(-n),older;
    do{
      older=await at('room-older','&before='+oldest+'&limit='+n);
      assert.equal(older.messages.length,Math.min(n,all.length-seen.length));
      seen=[...ids(older),...seen];
      oldest=seen[0];
      assert.deepEqual([older.more,older.previous],[seen.length<all.length,all.at(-seen.length-1)]);
    }while(older.more);
    assert.deepEqual(seen,all,'pages of '+n);
    // Ended since, it still has its name.
    assert.deepEqual(older.names[ended.id],{alias:ended.alias,dot});
  }
  // Exactly one page is left, and nothing is.
  assert.deepEqual((({messages,more})=>[messages.length,more])(await at('room-older','&before='+all[20]+'&limit=20')),[20,false]);
  assert.deepEqual(await at('room-older','&before='+all[0]+'&limit=20'),{ok:true,messages:[],more:false,names:{}});
  // Neither an unknown message nor one of another room is a place to go on from.
  const elsewhere=(await x.turn(works.id)).controlId;
  for(const id of ['m999999','',elsewhere])await web('room-older?job='+job+'&before='+id,undefined,404);
  // Those a page still shows from further back, as they are now. No other room answers.
  const again=await at('room-older','&ids='+[works.task,refused.task,elsewhere,'m999999']);
  assert.deepEqual(again.messages.map(m=>[m.id,m.state]),[[works.task,'started'],[refused.task,'failed']]);
  for(const ids of ['','x',`m1,' OR 1`,Array(101).fill('m1').join()])await web('room-older?job='+job+'&ids='+encodeURIComponent(ids),undefined,400);

  // After a day a start that failed is over.
  await x.store(db=>{
    db.prepare('UPDATE dot_operations SET updated_at=updated_at-86400000 WHERE agent_id=?').run(refused.id);
    db.prepare('UPDATE messages SET created_at=created_at-86400000 WHERE id=?').run(refused.task);
  });
  assert.deepEqual([await stopped(),ids(await at('room','&limit=20')).includes(refused.task)],[[],false]);
});

test('a request the Dot ends in its ACK holds no messages back',async t=>{
  const x=await setup(t),a=(await x.spawn(scoped('one'))).worker.id;
  await x.work(a);
  await x.task(a,'정리해줘');
  await x.ack(a,JSON.stringify({question:'무엇을요?'}));
  assert.deepEqual([(await last(x)).state,(await last(x)).question,(await x.get(a)).state],['question','무엇을요?','idle']);
  assert.deepEqual(await x.store(db=>db.prepare('SELECT * FROM work_quota_reservations').all()),[]);
});

test('a lead’s worker takes work from the owner, also when the lead’s lease has run out',async t=>{
  const x=await setup(t),{job}=x,lead=await x.lease();
  const {workers:[w]}=await lead('spawn',{dot,workers:one,brief:scoped('lead'),apply:true});
  await x.work(w.id);
  await lead('send',{worker:w.id,body:scoped('more')});
  await x.work(w.id);
  await x.store(db=>db.prepare('UPDATE lead_leases SET expires_at=? WHERE job=?').run(Date.now()-1,job));
  assert.equal((await x.shown(w.id)).canSend,true);
  await x.task(w.id,scoped('from the owner'));
  await x.work(w.id);
  assert.equal((await x.get(w.id)).state,'idle');
});

test('only a request that still waits for its description keeps its messages reserved',async t=>{
  const x=await setup(t),held=()=>x.store(db=>db.prepare('SELECT agent_id FROM work_quota_reservations ORDER BY agent_id').all().map(r=>r.agent_id));
  const [a,b]=[(await x.spawn(scoped('one'))).worker.id,(await x.spawn(scoped('two'))).worker.id];
  for(const w of [a,b])await x.work(w);
  await x.task(a,'하나');
  await x.task(b,'둘');
  const before=await held();
  assert(before.includes(a) && before.includes(b),JSON.stringify(before));
  await x.ack(a);
  await x.report(a,{status:'rejected'},{body:'Refused.'});
  const rows=await held();
  assert.deepEqual([rows.filter(id=>id===a).length,rows.filter(id=>id===b).length],[0,before.filter(id=>id===b).length]);
  await x.ack(b,JSON.stringify(SAID));
  await x.report(b,{status:'sent'});
  await x.finish(b);
  assert.deepEqual(await held(),[]);
});

test('Madang says why a request ended before the Dot took it up',async t=>{
  const x=await setup(t),{job,web}=x,w=(await x.spawn('정리해줘')).worker.id;
  await x.store(db=>db.prepare('UPDATE dot_operations SET updated_at=updated_at-? WHERE agent_id=?').run(16*MIN,w));
  await x.spawn(scoped('next'));
  const ended=await until(async()=>(await x.requests()).find(r=>r.code==='dot_no_answer' && r.worker===w),r=>!!r);
  assert.equal(ended.state,'failed');
  // The owner hears of it from any room.
  assert.deepEqual((await web('rooms')).rooms.find(r=>r.job===job).stoppedRequests,[ended.task]);
});

test('an event the Dot never answered is sent once more, for the control that is next in line',async t=>{
  const events=[],x=await setup(t,{events}),start=async name=>(await x.spawn(scoped(name))).worker.id;
  const event=async worker=>'evt_'+(await x.turn(worker)).controlId,sorted=a=>a.toSorted();
  const sent=n=>until(()=>sorted(events.map(e=>e.eventId)),got=>got.length>=n);
  // Three minutes go by without a word from the Dot. What happens next sets the alarm.
  const silence=()=>x.store(db=>{
    db.prepare('UPDATE deliveries SET last_at=last_at-?').run(3*MIN);
    db.prepare('UPDATE messages SET created_at=created_at-?').run(3*MIN);
  });
  const a=await start('one'),b=await start('two'),one=await event(a),two=await event(b);
  assert.deepEqual(await sent(2),sorted([one,two]));
  await silence();
  const c=await start('three'),three=await event(c);
  assert.deepEqual(await sent(4),sorted([one,one+'_2',two,three]));
  const [first,second]=[one,one+'_2'].map(id=>events.find(e=>e.eventId===id));
  assert.deepEqual(second.data,first.data);
  // The second has only now become the next one.
  await x.work(a);
  await new Promise(r=>setTimeout(r,1000));
  assert.equal(events.length,4);
  // An answer to a later one does not hold it back.
  await silence();
  await x.work(c);
  assert.deepEqual(await sent(5),sorted([one,one+'_2',two,two+'_2',three]));
  await silence();
  const four=await event(await start('four'));
  await sent(6);
  await new Promise(r=>setTimeout(r,1000));
  assert.deepEqual(await sent(6),sorted([one,one+'_2',two,two+'_2',three,four]));
  await x.work(b);
  assert.equal((await x.get(b)).state,'idle');
});

test('a description becomes one public line within its limit',()=>{
  assert.equal(describedScope(SAID,'Demo'),LINE);
  assert.equal(parseDescription('sure'),null);
  assert.equal(parseDescription('{"purpose":"x"}'),null);
  assert.deepEqual(parseDescription('{"question":"a\\n b"}'),{question:'a b'});
  assert.match(describedScope(SAID,null),/ Material: notes\.md on this PC\. /);
  for(const needs of ['read','run','edit'])for(const folder of [null,'','폴더'.repeat(60)]){
    const line=describedScope({purpose:'가'.repeat(120),material:'나'.repeat(160),needs},folder);
    assert(Buffer.byteLength(line)<=DOT_SCOPE_MAX_BYTES);
    // The rules of the project and the files next to the material stay readable, whatever the work is.
    assert.match(line,/ Tools: file read[^.]* in the whole project[.,] /);
    // So do the skills and MCP servers the owner switched on in Ilson.
    assert.match(line,/ and Ilson's skills and MCP tools with their files\. /);
    assert.equal(parseTaskScope('MADANG-SCOPE-V1: '+line+'\nbody'),line);
  }
});

test('the brief of a worker names its own key, inbox and task',()=>{
  const worker='dw'+'a'.repeat(24),room='~agent/dr'+'b'.repeat(24),key='dk'+'c'.repeat(32);
  const brief=workerBrief({worker,dot:'dot2',control:'m42',room,job:'proj/main',key,turn:{task:'m50',answer:'m51',readOnly:false,scope:null}});
  assert(brief.startsWith('You are Madang worker '+worker+' on Dot dot2. Pass access:"'+key+'"'));
  for(const s of ['It opens your own inbox only. Never show, send or pass it on.','for owner instruction m50 and answer m51.',
    'What this task may do: read, edit and run','DONE-m42','REPORT-m42-N'])assert(brief.includes(s),s);
  assert(!brief.includes('Disclosed scope'));
});

test('the owner’s list of workers says what each room is called',async t=>{
  const x=await setup(t),{worker}=await x.spawn(scoped('one'));
  assert.deepEqual((await x.list({allControllers:true})).workers.find(w=>w.id===worker.id).room,{project:'Demo',workspace:false,name:null});
  // Who looks at one worker again and again is not told, and costs no reads for it.
  assert.equal('room' in await x.get(worker.id),false);
});
