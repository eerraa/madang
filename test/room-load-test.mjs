// Count real SqlStorage cursor rows on a loopback Worker. Only the stopped fixture is seeded.
// Seven live workers already have tasks; the measured summons opens the eighth. Grow mail, not the roster.
// Run with node --test test/room-load-test.mjs. Set MADANG_TEST_TRACE_ROWS=1 for the costliest SQL templates.
import test from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {createHash,randomBytes} from 'node:crypto';
import {dot,setup} from './dot-fixture.mjs';
import {codeOf,scoped} from './dot-call-fixture.mjs';
import {kvFixture} from './kv-fixture.mjs';

function fillRoom(db,job,size){
  const before=db.prepare('SELECT COUNT(*) AS n FROM messages WHERE job=?').get(job).n;
  const add=size-before, full=5*Math.floor(add/5);
  const base=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='messages'").get().seq;
  const then=Date.now()-3*3600000;
  assert(add>0);
  db.exec('BEGIN');
  db.prepare(`WITH RECURSIVE ns(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ns WHERE i<?),
      parts AS (SELECT i,CASE WHEN i<=? THEN (i-1)%5 ELSE 1 END k FROM ns)
    INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at,reply_to)
    SELECT 'm'||(?3+i),?4,CASE WHEN k IN (0,3) THEN 'pc' ELSE 'local' END,
      CASE WHEN k IN (0,3) THEN 'pc' ELSE 'desk' END,CASE WHEN k IN (0,3) THEN 'desk' ELSE 'pc' END,
      CASE k WHEN 0 THEN 'INSTRUCTION' WHEN 1 THEN 'REPORT' WHEN 2 THEN 'QUESTION' WHEN 3 THEN 'ANSWER' ELSE 'DONE' END,
      'x','history-'||i,'fixture',1,?5+i,
      CASE WHEN i<=?2 AND k>0 THEN 'm'||(?3+i-CASE WHEN k=3 THEN 1 ELSE k END) END FROM parts ORDER BY i`)
    .run(add,full,base,job,then);
  // Half came through Console; the others were normal local mail. Each question has a real answer and a later DONE.
  db.prepare(`INSERT INTO console_tasks(id,job,target,instruction,state,expires,updated,accepted)
    SELECT id,job,to_,id,'DONE',?1,created_at+4,(SELECT id FROM messages d WHERE d.seq=m.seq+4) FROM messages m
    WHERE job=?2 AND seq>?3 AND seq<=?4 AND (seq-?3-1)%10=0`).run(then,job,base,base+full);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE job=?').get(job).n,size);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM dot_agents WHERE job=? AND state='busy' AND retired_at IS NULL").get(job).n,7);
  db.exec('COMMIT');
}

async function sample(t,size){
  const x=await setup(t,{events:[]}),{job}=x,meter=kvFixture(),stats={};
  // These are simulated clients of the local server, not real agent sessions.
  const lead=await x.lease(), workers=[];
  const summon=()=>lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped('task'),apply:true});
  for(let i=0;i<7;i++){
    const w=(await summon()).workers[0].id;
    await x.deliver(w);
    await x.mail.read(w,job);
    workers.push(w);
  }
  await x.store(db=>fillRoom(db,job,size-1),{preload:meter.preload});
  await meter.counts(x.f,{trace:true});
  async function cost(name,fn){
    await meter.counts(x.f,{trace:true});
    const start=performance.now();
    const result=await fn(),ms=performance.now()-start,r=await meter.counts(x.f,{trace:true});
    stats[name]={read:r.rowsRead,write:r.rowsWritten,ms:+ms.toFixed(1)};
    if(name==='room status')t.diagnostic('status describer queries: '+Object.entries(r.queries).filter(([q])=>q.startsWith('SELECT describer_id FROM dot_descriptions WHERE job=')).reduce((n,[,v])=>n+v[2],0));
    if(process.env.MADANG_TEST_TRACE_ROWS){
      const top=Object.entries(r.queries).sort((a,b)=>b[1][0]-a[1][0]).slice(0,3);
      for(const [sql,[read,,calls]] of top)if(read>=100)
        t.diagnostic(size+' '+name+': '+read+' rows / '+calls+' call(s) '+sql.slice(0,165));
    }
    return result;
  }
  const cold=await cost('room before summon (7)',()=>x.room());
  // The last 200, and the tasks the seven work on.
  assert.deepEqual([cold.messages.length,cold.messages.slice(0,7).map(m=>m.to)],[207,workers]);
  const w=(await cost('summon',summon)).workers[0].id,op=await x.turn(w),control=await x.control(w);
  const d=(await cost('control read',()=>x.mail.read(dot,control))).messages.find(m=>m.id===op.controlId).dotAgent;
  await cost('control ACK',()=>x.mail.send(control,{fromLabel:dot,kind:'ACK',replyTo:op.controlId,clientRequestId:'ACK-'+op.controlId,body:'ACK'}));
  await cost('spawned',()=>x.mail.send(control,{fromLabel:dot,kind:'DONE',strictDone:true,replyTo:op.controlId,clientRequestId:'DONE-'+op.controlId,body:'DONE',
    agentResult:{v:1,phase:'spawn',root:d.root,control:op.controlId,worker:w,path:d.expectedPath,status:'spawned'}}));
  const {agent}=await cost('redeem',()=>x.call(x.cloud,'mail_status',{access:codeOf(d)}));
  const args={for:w,job,access:agent.access};
  const inbox=await cost('worker read',()=>x.call(x.cloud,'mail_read',args));
  assert.equal(inbox.messages[0].id,op.taskId);
  // Exactly size mails and eight active tasks, on a fresh Durable Object.
  await meter.evict(x.f);
  const full=await cost('cold room (8)',()=>x.room());
  assert.equal(full.participants.dotWorkers.filter(w=>w.state==='busy').length,8);
  const wait=await cost('worker wait 1s',()=>x.call(x.cloud,'mail_wait',{...args,afterSeq:inbox.nextSeq,timeoutSeconds:1}));
  assert.equal(wait.timedOut,true);
  const send=(kind,n,body)=>x.call(x.cloud,'mail_send',{job,fromLabel:w,to:'pc',access:agent.access,replyTo:op.taskId,kind,body,
    clientRequestId:kind+'-'+op.controlId+(n?'-'+n:''),...(kind==='DONE'?{strictDone:true}:{})});
  const status=await cost('room status',()=>lead.tool('mail_status',{job}));
  assert.equal(status.room.agents.filter(a=>a.open.length>0).length,8);
  await cost('room status repeat',()=>lead.tool('mail_status',{job}));
  // The operator has already seen the task. A plain progress report changes its timeline, not which answers or questions await attention.
  await cost('room before report',()=>x.room());
  await cost('report',()=>send('REPORT',1,'working'));
  const page=await cost('room after report',()=>x.room());
  assert(page.messages.some(m=>m.from===w && m.kind==='REPORT'));
  const warm=await cost('room repeat',()=>x.room());
  assert.deepEqual(warm.messages,page.messages);
  await cost('done',()=>send('DONE',0,'ok'));
  const diag=await cost('diagnose',()=>lead.tool('mail_status',{job,diagnose:true}));
  assert.equal(diag.diagnosis.outstanding.instructions,7);
  assert.equal(diag.diagnosis.outstanding.questions,0);
  await cost('diagnose repeat',()=>lead.tool('mail_status',{job,diagnose:true}));
  const last=Number(status.room.lastSeq);
  const seen=await cost('PC inbox read',()=>x.call(x.root,'mail_read',{for:'pc',job,afterSeq:last-40,limit:20}));
  assert(seen.messages.length>0);
  await cost('PC sends instruction',()=>x.call(x.root,'mail_send',{job,to:'desk',kind:'INSTRUCTION',clientRequestId:'desk-next',body:'next'}));
  // Only the eight real RPC calls on this path, without the meter, UI polls, 1s wait or human work time.
  const names=['summon','control read','control ACK','spawned','redeem','worker read','report','done'];
  stats['RPC path sum']=Object.fromEntries(['read','write','ms'].map(k=>[k,+names.reduce((n,name)=>n+stats[name][k],0).toFixed(1)]));
  t.diagnostic(size+' mail: '+JSON.stringify(stats));

  // A progress report must not lose a different worker's actionable question; a real answer must invalidate it.
  const asker=workers[0], reporter=workers[1],it=await x.turn(reporter);
  const card=async()=>(await x.web('rooms')).rooms.find(r=>r.job===job);
  const q=await x.finish(asker,'QUESTION','Which one?');
  // The lead at work has it first; nobody answers for half an hour, and it is the owner's.
  assert.deepEqual([(await card()).leadQuestions,(await card()).questions.length],[1,0]);
  await x.store(db=>db.prepare('UPDATE messages SET created_at=created_at-1860000 WHERE id=?').run(q.id));
  assert((await card()).questions.some(v=>v.id===q.id));
  await x.mail.send(job,{kind:'REPORT',replyTo:it.taskId,fromLabel:reporter,clientRequestId:'REPORT-'+it.controlId+'-1',body:'working'});
  assert((await card()).questions.some(v=>v.id===q.id));
  await lead('send',{worker:asker,body:'This one.',answerTo:q.id});
  assert(!(await card()).questions.some(v=>v.id===q.id));
  return stats;
}

test('same eight-worker workload with 1,000 and 10,000 room mails',async t=>{
  const samples=[];
  for(const n of [1000,10000])await t.test(String(n)+' mails',async t=>{samples.push(await sample(t,n));});
  const [small,large]=samples;
  assert(small && large);
  // Only the first look at an old room reads all its mail. What it found is saved, so a server that slept starts from there.
  assert(large['room before summon (7)'].read<30000 && large['room before summon (7)'].write<=4);
  assert(large['cold room (8)'].read<6000 && large['cold room (8)'].write===0);
  assert(large['room after report'].read<1850 && large['room after report'].read<=small['room after report'].read+40);
  assert(large['room status'].read<4500);
  assert(large['room repeat'].read<240 && large['room status repeat'].read<210);
  for(const name of ['worker read','worker wait 1s','report','done','PC inbox read','PC sends instruction','RPC path sum']){
    assert(large[name].read<=small[name].read+32,name+' grew with mail');
    assert(large[name].write<=small[name].write+4,name+' wrote more with mail');
  }
  assert(large['RPC path sum'].write<=155);
  // Wall time is informational: the host can be running unrelated tasks.
});

test('contact summaries keep participants and both clocks, cold and after new mail',async t=>{
  const x=await setup(t,{events:[]}),{job}=x,meter=kvFixture();
  const w=(await x.spawn(scoped('test clocks'))).worker.id;
  await x.deliver(w);
  const op=await x.turn(w),keyId=randomBytes(12).toString('hex');
  await x.admin('key-issue',{keyId,tokenHash:createHash('sha256').update(randomBytes(32)).digest('hex'),label:'desk',rooms:[job],ttlHours:1});
  const start=Date.now()-2*3600000;
  for(const batch of ['few','signals','others']){
    const expected=await x.store(db=>{
      let seq=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='messages'").get().seq;
      const insert=db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at,reply_to)
        VALUES(?,?,?,?,?,?,'x',?,'fixture',1,?,?)`);
      const put=(from,to,at,reply=null,kind='REPORT',principal=from===w?'cloud':'local')=>{
        const id='m'+(++seq);insert.run(id,job,principal,from,to,kind,'clock-'+id,at,reply);
      };
      db.exec('BEGIN');
      if(batch==='few'){
        for(let i=0;i<600;i++)put('desk','pc',start+i);
        // Latest by time and latest by insertion order intentionally disagree.
        for(const label of [w,'desk']){put(label,'pc',start+5000);put(label,'pc',start+1000);}
        put('relay','pc',start,op.controlId); // control-only mail does not make a participant
        put('pc','signal-only',start,null,'INSTRUCTION','pc');
        put('pc','release-only',start,null,'RELEASE','pc');
        put('pc','delivery-only',start,op.controlId,'RELEASE','pc');
        for(let i=0;i<800;i++)put('other-owner-label','other-recipient',start+i,null,'INSTRUCTION','pc');
        put('alt-control','alternate-control-only',start,op.controlId,'INSTRUCTION','pc');
      }else if(batch==='signals')for(let i=0;i<70;i++)put('pc','sent-to-'+i,start+i,null,'INSTRUCTION','pc');
      else for(let i=0;i<70;i++)put('extra-'+i,'pc',start+i);
      db.exec('COMMIT');
      const controls=new Set(db.prepare('SELECT control_id FROM dot_operations').all().map(o=>o.control_id)),people=new Set();
      let workerAt=null,deskAt=null;
      for(const m of db.prepare('SELECT id,from_label,to_,created_at,reply_to FROM messages WHERE job=? ORDER BY seq').all(job)){
        if(!controls.has(m.id) && !controls.has(m.reply_to)){people.add(m.from_label);people.add(m.to_);}
        if(m.from_label===w)workerAt=m.created_at;
        if(m.from_label==='desk')deskAt=Math.max(deskAt??-Infinity,m.created_at);
      }
      for(const reserved of ['pc','all','room'])people.delete(reserved);
      return {people:[...people].sort(),worker:new Date(workerAt).toISOString(),desk:new Date(deskAt).toISOString()};
    },{preload:meter.preload});
    const p=(await x.room()).participants;
    assert.deepEqual(p.engagedIds,expected.people);
    assert.equal(p.dotWorkers.find(a=>a.id===w).lastContactAt,expected.worker);
    assert.equal(p.agents.find(a=>a.label==='desk').lastUsedAt,expected.desk);
    assert(!p.engagedIds.includes('relay'));
    // A new sender/recipient pair after the cold snapshot is picked up by the incremental read.
    const to='fresh-'+batch;
    await x.call(x.root,'mail_send',{job,to,kind:'NOTICE',clientRequestId:to,body:'x'});
    assert((await x.room()).participants.engagedIds.includes(to));
  }
});

// Keep the number of tasks fixed but fan thousands of reports into the same reply chains.
// A DONE-only lookup must not reopen those reports for every status request or screen refresh.
test('an unfinished instruction stays cheap however many progress reports name it',async t=>{
  const x=await setup(t,{events:[]}),{job}=x,lead=await x.lease(),meter=kvFixture();
  const labels=['desk'],tasks=[];
  const keyId=randomBytes(12).toString('hex'),deskKey='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
  await x.admin('key-issue',{keyId,tokenHash:createHash('sha256').update(deskKey).digest('hex'),label:'desk',rooms:[job],ttlHours:1});
  tasks.push((await x.call(x.root,'mail_send',{job,to:'desk',kind:'INSTRUCTION',clientRequestId:'desk-long',body:'long task'})).id);
  for(let i=0;i<8;i++){
    const id=(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped('long task'),apply:true})).workers[0].id;
    await x.deliver(id);await x.mail.read(id,job);
    labels.push(id);tasks.push((await x.turn(id)).taskId);
  }
  for(const size of [1000,10000]){
    await x.store(db=>{
      const n=db.prepare('SELECT COUNT(*) AS n FROM messages WHERE job=?').get(job).n;
      const base=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='messages'").get().seq;
      db.exec('BEGIN');
      if(size===1000)db.prepare(`INSERT INTO console_tasks(id,job,target,instruction,state,expires,updated)
        VALUES(?,?,'desk',?,'started',?,?)`).run(tasks[0],job,tasks[0],Date.now()+3600000,Date.now());
      const insert=db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at,reply_to)
        VALUES(?,?,?,?,'pc','REPORT','x',?,'fixture',1,?,?)`);
      for(let i=1;i<=size-n;i++){
        const seq=base+i,k=seq%labels.length;
        insert.run('m'+seq,job,k?'cloud':'local',labels[k],'long-'+seq,seq,tasks[k]);
      }
      db.exec('COMMIT');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE job=?').get(job).n,size);
    },{preload:meter.preload});
    const cost=async(name,budget,fn)=>{
      await meter.counts(x.f,{trace:true});
      const start=performance.now(),r=await fn(),ms=performance.now()-start,m=await meter.counts(x.f,{trace:true});
      t.diagnostic(size+' reports workload '+name+': '+m.rowsRead+' read, '+m.rowsWritten+' written, '+ms.toFixed(1)+' ms');
      assert(m.rowsRead<=budget,name+': '+m.rowsRead+' > '+budget);
      return r;
    };
    const status=await cost('room status',210,()=>lead.tool('mail_status',{job}));
    assert.equal(status.room.agents.filter(a=>a.open.length && labels.slice(1).includes(a.label)).length,8);
    const one=await cost('one instruction',20,()=>lead.tool('mail_status',{job,instruction:tasks[1]}));
    assert.equal(one.instruction.state,'open');
    const page=await cost('cold room',2*size+1750,()=>x.room());
    assert.equal(page.participants.dotWorkers.filter(w=>w.state==='busy').length,8);
  }
  const card=async()=>(await x.web('rooms')).rooms.find(r=>r.job===job);
  const status=async id=>(await lead.tool('mail_status',{job,instruction:id})).instruction;
  assert.equal((await card()).pendingAccepts,0);
  const send=(kind,clientRequestId,extra)=>x.call(deskKey,'mail_send',{job,to:'pc',kind,clientRequestId,body:'update',...extra});
  const done=await send('DONE','desk-explicit',{replyTo:tasks[0],strictDone:true});
  assert.equal((await status(tasks[0])).done.id,done.id);
  assert.equal((await card()).pendingAccepts,1);
  await send('REPORT','desk-withdraw-result',{supersedes:done.id,replyTo:tasks[0]});
  assert.notEqual((await status(tasks[0])).state,'done');
  assert.equal((await card()).pendingAccepts,0);
  const last=await send('DONE','desk-legacy',{});
  assert.equal((await status(tasks[0])).done.id,last.id);
  assert.equal((await status(tasks[0])).done.explicit,false);
});
