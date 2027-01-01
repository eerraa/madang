// What a lead command, a Dot worker and an open Console page read must not grow with what lies behind them: the leases of
// other sessions, earlier workers and their mail. On 24 December 2026 one summon read 70,000 rows of a busy room, and the
// daily limit of the free plan is 5,000,000. Real SqlStorage cursors of a disposable Worker, as in row-budget-test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {scoped,codeOf} from './dot-call-fixture.mjs';
import {dot,setup} from './dot-fixture.mjs';
import {kvFixture} from './kv-fixture.mjs';

// Each earlier worker left ten mails: k 0 task, 1 control, 2 ACK and 3 DONE of the Dot, 4 its question and 5 the answer, 6 to 8
// reports, 9 DONE of the worker. Every fourth was let go before it was done, so its last mail is one more report.
// Before them an agent on this PC had five tasks for each of them, and finished them all.
function past(db,{job,first,workers}) {
  const now=Date.now(),then=now-7200000,a=db.prepare('SELECT * FROM dot_agents WHERE agent_id=?').get(first);
  const before=db.prepare('SELECT MAX(seq) m FROM messages').get().m,base=before+workers*10,root=db.prepare('SELECT * FROM dot_roots WHERE root_id=?').get(a.root_id);
  db.exec(`BEGIN; CREATE TEMP TABLE s(i INTEGER PRIMARY KEY);
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${workers*10}) INSERT INTO s SELECT i FROM n;`);
  db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at,reply_to)
    SELECT 'm'||(${before}+i),?,CASE WHEN i%2 THEN 'pc' ELSE 'local' END,CASE WHEN i%2 THEN 'pc' ELSE 'desk' END,CASE WHEN i%2 THEN 'desk' ELSE 'pc' END,
      CASE WHEN i%2 THEN 'INSTRUCTION' ELSE 'DONE' END,'x','desk'||i,'h',200,?+i,CASE WHEN i%2=0 THEN 'm'||(${before}+i-1) END FROM s`).run(job,then-3600000);
  db.prepare(`INSERT INTO dot_agents(agent_id,root_id,kind,controller,job,alias,path,state,created_at,retired_at)
    SELECT 'dw'||printf('%024x',i+4096),?,'worker',?,?,'old-'||i,'/root/old'||i,'retired',?,? FROM s WHERE i<=${workers}`)
    .run(a.root_id,a.controller,job,then,then);
  db.prepare(`INSERT INTO dot_requests SELECT ?,'old'||i,'h','spawn',? FROM s WHERE i<=${workers}`).run(a.controller,then);
  db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at,reply_to,strict_done,sender_dot,sender_binding)
    SELECT 'm'||(${base}+i),CASE WHEN k IN (1,2,3) THEN '~agent/'||? ELSE ? END,CASE WHEN k IN (0,1,5) THEN 'pc' ELSE 'cloud' END,
      CASE WHEN k IN (0,1,5) THEN 'pc' WHEN k IN (2,3) THEN '${dot}' ELSE w END,CASE WHEN k IN (0,5) THEN w WHEN k=1 THEN '${dot}' ELSE 'pc' END,
      CASE WHEN k IN (0,1) THEN 'INSTRUCTION' WHEN k=2 THEN 'ACK' WHEN k=4 THEN 'QUESTION' WHEN k=5 THEN 'ANSWER' WHEN k=3 OR k=9 AND d%4 THEN 'DONE' ELSE 'REPORT' END,
      'x',CASE WHEN k=9 AND d%4 THEN 'DONE-m'||(${base}+d*10+2) ELSE 'old'||i END,'h',200,?+i,
      CASE WHEN k IN (0,1) THEN NULL WHEN k IN (2,3) THEN 'm'||(${base}+d*10+2) WHEN k=5 THEN 'm'||(${base}+d*10+5) ELSE 'm'||(${base}+d*10+1) END,
      CASE WHEN k=3 OR k=9 AND d%4 THEN 1 END,CASE WHEN k NOT IN (0,1,5) THEN '${dot}' END,CASE WHEN k NOT IN (0,1,5) THEN ? END
    FROM (SELECT i,(i-1)%10 AS k,(i-1)/10 AS d,'dw'||printf('%024x',(i-1)/10+1+4096) AS w FROM s)`).run(a.root_id,job,then,root.connection_id);
  db.prepare(`INSERT INTO dot_operations(op_id,agent_id,root_id,controller,request,ordinal,kind,job,task_id,control_id,claim_id,report_id,result_id,outcome,created_at,updated_at)
    SELECT 'op'||i,'dw'||printf('%024x',i+4096),?,?,'old'||i,0,'spawn',?,'m'||(${base}+i*10-9),'m'||(${base}+i*10-8),'m'||(${base}+i*10-7),
      'm'||(${base}+i*10-6),CASE WHEN i%4<>1 THEN 'm'||(${base}+i*10) END,CASE WHEN i%4=1 THEN 'withdrawn' ELSE 'done' END,?,? FROM s WHERE i<=${workers}`).run(a.root_id,a.controller,job,then,then);
  db.prepare(`INSERT INTO dot_watch SELECT ?,${base}+i*10,CASE WHEN i%4<>1 THEN 'done' ELSE 'ended' END,'dw'||printf('%024x',i+4096),'op'||i,CASE WHEN i%4<>1 THEN 'm'||(${base}+i*10) END
    FROM s WHERE i<=${workers}`).run(job);
  db.prepare(`INSERT INTO presence(job,label,principal,first_contact_at,last_contact_at,last_sent_at,delivered_seq,confirmed_seq,reads,sends,busy)
    SELECT ?,'dw'||printf('%024x',i+4096),'cloud',?,?,?,${base}+i*10-9,0,1,6,0 FROM s WHERE i<=${workers}`).run(job,then,then,then);
  // As many sessions that hold a live lease of their own.
  db.prepare(`INSERT INTO agent_keys(id,label,rooms,hash,note,created_at,expires_at,kind,first_use)
    SELECT printf('%024x',i),'auto_'||printf('%024x',i),json_array('old/'||i),'h'||i,'x',?,?,'lead',1 FROM s WHERE i<=${workers}`).run(then,now+3600000);
  db.prepare(`INSERT INTO lead_leases(key_id,subject,job,hash,created_at,expires_at)
    SELECT printf('%024x',i),printf('%064x',i),'old/'||i,'h'||i,?,? FROM s WHERE i<=${workers}`).run(then,now+3600000);
  db.exec('COMMIT');
}

async function read(t,workers) {
  const meter=kvFixture(),x=await setup(t,{events:[]}),{job}=x,stats={};
  const lead=await x.lease(),how={dot,workers:[{effort:'low',count:1}]};
  const first=(await lead('spawn',{...how,brief:scoped('a'),apply:true})).workers[0].id;
  await x.work(first);
  await x.store(db=>past(db,{job,first,workers}),{preload:meter.preload});
  const measure=async(name,fn)=>{
    await meter.counts(x.f,{trace:true});
    const result=await fn(),r=await meter.counts(x.f,{trace:true});
    stats[name]=r.rowsRead;
    if(process.env.MADANG_TEST_TRACE_ROWS)for(const [q,[n,,c]] of Object.entries(r.queries).sort((a,b)=>b[1][0]-a[1][0]).slice(0,6))
      if(n>=20)console.log(name,n,c,q.replace(/\s+/g,' ').slice(0,180));
    return result;
  };
  const lease={job,subject:'a'.repeat(64),keyId:'b'.repeat(24),tokenHash:createHash('sha256').update('x').digest('hex')};
  await x.admin('lead-lease',lease);
  assert.equal((await measure('lease',()=>x.admin('lead-lease',lease))).replayed,true);
  const other={...lease,subject:'c'.repeat(64),keyId:'d'.repeat(24),tokenHash:createHash('sha256').update('y').digest('hex')};
  assert.equal((await measure('new lease',()=>x.admin('lead-lease',other))).keyId,other.keyId);
  // The first question after the seed sorts the room out once. Every command of a lead asks it again.
  const open=async()=>(await lead.tool('mail_status',{job,diagnose:true})).diagnosis.outstanding;
  const before=await open();
  assert.deepEqual([before.instructions,before.questions],[0,0],'nothing of the earlier workers is open');
  assert.deepEqual(await measure('diagnose',open),before);
  await measure('preview',()=>lead('spawn',{...how,brief:scoped('b'),apply:false}));
  const w=(await measure('summon',()=>lead('spawn',{...how,brief:scoped('b'),apply:true}))).workers[0].id;
  // The Dot has its event. Until it answers, every alarm looks for a word from it since.
  for(let i=0,seen;!seen;i++) {
    assert(i<100,'the event was not delivered');
    if(i)await new Promise(r=>setTimeout(r,50));
    const r=await meter.counts(x.f,{trace:true,alarm:true});
    seen=Object.keys(r.queries).some(q=>q.startsWith('SELECT MAX(created_at) AS any,'));
    stats.alarm=r.rowsRead;
  }
  const at=await x.control(w),o=await x.turn(w);
  const d=(await measure('control',()=>x.mail.read(dot,at))).messages.find(m=>m.id===o.controlId).dotAgent;
  await measure('ack',()=>x.mail.send(at,{kind:'ACK',replyTo:o.controlId,body:'ACK',fromLabel:dot,clientRequestId:'ACK-'+o.controlId}));
  await measure('started',()=>x.mail.send(at,{kind:'DONE',strictDone:true,replyTo:o.controlId,body:'DONE',fromLabel:dot,clientRequestId:'DONE-'+o.controlId,
    agentResult:{v:1,phase:'spawn',root:d.root,control:o.controlId,worker:w,path:d.expectedPath,status:'spawned'}}));
  const {agent}=await x.call(x.cloud,'mail_status',{access:codeOf(d)}),mail={job,to:'pc',access:agent.access,fromLabel:w,replyTo:o.taskId};
  await measure('task',()=>x.call(x.cloud,'mail_read',{for:w,job,access:agent.access}));
  assert.equal((await open()).instructions,1,'the new task is');
  await x.room();
  const report=n=>x.call(x.cloud,'mail_send',{...mail,kind:'REPORT',clientRequestId:'REPORT-'+o.controlId+'-'+n,body:'working'});
  await measure('report',()=>report(1));
  // The open page: what one new mail costs, and what it costs to ask again when nothing is new.
  const page=await measure('page',()=>x.room());
  assert(page.messages.some(m=>m.from===w && m.kind==='REPORT'));
  assert(page.participants.engagedIds.includes('dw'+(4097).toString(16).padStart(24,'0')),'everyone who took part is still named');
  await measure('page again',()=>x.room());
  // With every answer that brought something new it asks for the older instructions it still shows and that have not ended.
  const kept=[(await x.turn(first)).taskId,o.taskId];
  assert.deepEqual((await measure('two older cards',()=>x.web('room-older?job='+encodeURIComponent(job)+'&ids='+kept))).messages.map(m=>m.id),kept);
  // dot watch asks this once a minute for as long as anybody is at work.
  const seen=await measure('watch',()=>x.admin('dot-worker-list',{job,afterSeq:Number(o.taskId.slice(1))}));
  assert.deepEqual([seen.events,seen.working.map(a=>a.id)],[[],[w]]);
  await measure('done',()=>x.call(x.cloud,'mail_send',{...mail,kind:'DONE',strictDone:true,clientRequestId:'DONE-'+o.controlId,body:'ok'}));
  assert.equal((await open()).instructions,0,'and its DONE finishes it');
  await measure('retire',()=>x.admin('dot-worker-retire',{job,worker:w,request:randomUUID()}));
  assert.equal((await measure('one worker',()=>x.admin('dot-worker-list',{job,worker:w,includeRetired:true,includeTurns:true}))).workers.length,1);
  await measure('the workers',()=>x.admin('dot-worker-list',{job}));
  const ended=(await measure('those that ended last',()=>x.admin('dot-worker-list',{job,includeRetired:true}))).workers.filter(a=>a.state==='retired');
  assert(ended.length<=50 && ended.at(-1).id===w,'the last to end comes last');

  // One that asks, is answered, and whose result a new worker takes over together with that answer.
  await x.admin('dot-look',{dot,look:'new'});
  const asker=(await lead('spawn',{...how,brief:scoped('c'),apply:true})).workers[0].id;
  await x.deliver(asker);
  await x.finish(asker,'BLOCKED','Which one?');
  assert.equal((await measure('diagnose a question',open)).questions,1);
  await lead('send',{worker:asker,body:'This one.',answerTo:(await x.turn(asker)).resultId});
  await x.deliver(asker);
  assert.equal((await open()).questions,0,'answered');
  const last=await x.turn(asker);
  await measure('handover',()=>x.mail.send(job,{kind:'DONE',strictDone:true,replyTo:last.taskId,body:'Done.',fromLabel:asker,clientRequestId:'DONE-'+last.controlId}));
  const next=(await x.admin('dot-worker-list',{job})).workers.at(-1);
  await x.deliver(next.id);
  assert.match((await x.mail.read(next.id,job)).messages[0].body,/Question: Which one\?\nAnswer: This one\./);

  // The agent on this PC, whose last task lies behind all that the workers wrote. It waits, and a lead looks after it.
  const keyId=randomBytes(12).toString('hex'),desk='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
  await x.admin('key-issue',{keyId,tokenHash:createHash('sha256').update(desk).digest('hex'),label:'desk',rooms:[job],ttlHours:1});
  const {lastSeq}=(await lead.tool('mail_status',{job})).room,wait=()=>x.call(desk,'mail_wait',{for:'desk',job,afterSeq:lastSeq,timeoutSeconds:1});
  assert.equal((await wait()).timedOut,true);
  await measure('agent waits',wait);
  await measure('agent reads',()=>x.call(desk,'mail_read',{for:'desk',job,afterSeq:lastSeq}));
  const {agents}=(await measure('room status',()=>lead.tool('mail_status',{job}))).room;
  assert.deepEqual(agents.find(a=>a.label==='desk').open,[]);
  const {id}=await measure('agent gets a task',()=>lead.tool('mail_send',{job,to:'desk',kind:'INSTRUCTION',body:'x',clientRequestId:'desk-task'}));
  assert.deepEqual((await lead.tool('mail_status',{job})).room.agents.find(a=>a.label==='desk').open,[id]);
  // dot check --wait asks the second one again and again.
  const ask={job,worker:next.id,request:randomUUID()},asked=await measure('check',()=>x.admin('dot-worker-check',ask));
  assert.equal((await measure('check again',()=>x.admin('dot-worker-check',ask))).operations[0].opId,asked.operations[0].opId);
  return stats;
}

test('commands, workers and an open page read the same with three times the history behind them',async t=>{
  const [small,large]=await Promise.all([read(t,60),read(t,180)]);
  t.diagnostic(JSON.stringify({small,large}));
  const limits={'those that ended last':600,lease:20,'new lease':20,diagnose:40,preview:40,summon:140,alarm:45,control:50,ack:60,started:65,task:40,report:55,'page again':110,'two older cards':60,done:95,retire:40,
    'one worker':15,'the workers':12,watch:20,'diagnose a question':70,handover:300,'agent waits':50,'agent reads':20,'agent gets a task':30,check:125,'check again':50};
  // Two of them name everyone who took part, so they may read a few rows for each of them, but none for each mail. The page also
  // goes through every question ever asked in the room: here one of each worker.
  assert(large['room status']<=10*180,`room status: ${large['room status']}`);
  assert(large.page<=650+3*180,`page: ${large.page}`);
  for(const [name,most] of Object.entries(limits)) {
    assert(large[name]<=most,`${name}: ${large[name]} exceeds ${most}`);
    // The page shows the last 200 mails, which are not of the same kinds in both. The Dot's answer to the event of a new task or a
    // check falls into it or comes after it.
    if(!name.startsWith('page'))assert(large[name]<=small[name]+(['handover','check'].includes(name)?30:4),`${name} grew from ${small[name]} to ${large[name]}`);
  }
});

// An open settings page asks for the first all day, and a Dot asks for its own with every control that wakes it. The object
// starts anew for almost every question.
test('the state of the server and that of a Dot cost the same however many subscriptions lie behind them',async t=>{
  const meter=kvFixture(),x=await setup(t),old='dot9';
  const seed=n=>x.store(db=>{
    db.exec(`CREATE TEMP TABLE s(i INTEGER PRIMARY KEY); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${n}) INSERT INTO s SELECT i FROM n;`);
    db.prepare(`INSERT INTO subscriptions(id,grant_id,event,args,url,secret,expires_at,state,created_at,updated_at)
      SELECT 'old'||i,'gone'||i,'mail.received','{"to":"${old}"}','http://127.0.0.1:9999/'||i,'x',?,'stopped',?,? FROM s`).run(...Array(3).fill(Date.now()));
    // Its connection ran out without being ended, so the label still has its row.
    db.prepare("INSERT INTO state(k,v) VALUES('dot-role:'||?,?)").run(old,JSON.stringify({binding:'a'.repeat(64),role:'workers',revision:'b'.repeat(64)}));
  },{preload:meter.preload});
  const rows=async()=>(await meter.counts(x.f,{trace:true})).rowsRead;
  const cost=async()=>{
    await rows();
    const {dots}=await x.status();
    assert.deepEqual([dot,old].map(label=>dots.find(d=>d.label===label)?.connections),[1,0]);
    return rows();
  };
  await seed(300);
  const first=await cost();
  await x.store(()=>{},{preload:meter.preload});
  const again=await cost();
  t.diagnostic(JSON.stringify({first,again}));
  for(const n of [first,again])assert(n<=100,`read ${n} rows`);
  for(const ask of [{},{guide:'dot-workers'},{job:x.job}]){
    const seen=await x.call(x.cloud,'mail_status',ask),n=await rows();
    if(!ask.guide)assert.deepEqual([seen.activeSubscriptions,seen.subscriptions.length],[1,1],'its own subscription and no other');
    assert(n<=30,`a Dot asking ${JSON.stringify(ask)} read ${n} rows`);
  }
});
