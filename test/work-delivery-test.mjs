// Real MailService, migrations, admin transitions and device routes. Only
// Durable Object storage and wake transport are replaced for this local test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {build} from 'esbuild';
import {manager} from './trust-fixture.mjs';

const {outputFiles}=await build({stdin:{resolveDir:join(import.meta.dirname,'..','src'),loader:'ts',contents:`
  export {MailService,calls} from '../test/service-calls';
  export {endControl} from './dot/settle';
  export {reconcileQuota,canReserve} from './work/quota';
  export {writeWork} from './work/actions';
  export {syncWork} from './work/interop';`},bundle:true,write:false,format:'esm',
  plugins:[{name:'durable-object',setup(b){
    b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'workers',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export class DurableObject {}'}));
  }}]});
const {MailService,calls,endControl,writeWork,syncWork,reconcileQuota,canReserve}=await import('data:text/javascript;base64,'+
  Buffer.from(outputFiles[0].text+'\n//# sourceURL=work-delivery-fixture.mjs').toString('base64'));
crypto.subtle.timingSafeEqual ??= timingSafeEqual; // Workers extension
const hash=body=>createHash('sha256').update(body).digest('hex');
const worker='dw'+'1'.repeat(24),root='dr'+'2'.repeat(24),token='h'.repeat(43);
const explicit={mode:'explicit',acknowledgeDuplicateRisk:true,reason:'Read-only, no other outstanding actions'};
const ok=r=>{assert.equal(r.error,undefined,JSON.stringify(r.error));return r.ok;};
function storage(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>{assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);db.close();});
  const sql={exec(query,...args){
    if(!args.length && query.split(';').filter(s=>s.trim()).length>1){db.exec(query);return;}
    const st=db.prepare(query), rows=st.all(...args);
    return {toArray:()=>rows,rowsWritten:db.prepare('SELECT changes() n').get().n,[Symbol.iterator]:()=>rows[Symbol.iterator]()};
  }};
  const ctx={getWebSockets:()=>[],storage:{sql,getAlarm:async()=>null,setAlarm:async()=>{},transactionSync(fn){
    db.exec('SAVEPOINT work');
    try{const v=fn();db.exec('RELEASE work');return v;}
    catch(e){db.exec('ROLLBACK TO work; RELEASE work');throw e;}
  }}};
  return {ctx,sql,db};
}
function fixture(t,job='project/test'){
  const {ctx,sql,db}=storage(t);
  const origin='https://test.invalid';
  const s=calls(new MailService(ctx,{DOT_LABELS:'dot',CONSOLE_ENABLED:'1',PUBLIC_ORIGIN:origin}));
  const now=Date.now(),expires=now+3600000;
  const one=(q,...args)=>db.prepare(q).get(...args);
  sql.exec("INSERT INTO rooms(job,state,created_at) VALUES(?,'open',?)",job,now);
  const run=()=>one('SELECT * FROM work_runs ORDER BY rowid DESC LIMIT 1');
  const attempt=()=>one('SELECT * FROM work_attempts WHERE attempt_id=?',run().current_attempt_id);
  const write=(action,data)=>writeWork(s,{job,action,request:randomUUID(),...data});
  const assign=(assigneeKind,assigneeId,extra={})=>write('work-assign',{assigneeKind,assigneeId,
    maxExternalRuns:8,deadlineAt:expires,readOnly:true,body:'MADANG-SCOPE-V1: Read the worksheet.\nFind the total',...extra});
  const answer=()=>write('work-answer',{runId:run().run_id,replyTo:run().latest_attention_message_id,body:'Use column B'});
  const resume=extra=>write('work-resume',{runId:run().run_id,expectedPrevAttemptId:attempt().attempt_id,...extra});
  const key=(id='localkey',label='alice',device=false)=>sql.exec(`INSERT INTO agent_keys
    (id,label,rooms,hash,created_at,expires_at,first_use,session_hash) VALUES(?,?,?,?,?,?,?,?)`,
    id,label,JSON.stringify([job]),device?'device-only':hash(id),now,expires,Number(!device),device?null:hash('session'));
  const device=async(path,data)=>s.consoleFetch(new Request(origin+'/device/v1/'+path,{method:'POST',
    headers:{Authorization:'Bearer '+token},body:JSON.stringify(data)}));
  async function consoleRoom(){
    await device('claim',{job,labels:[]}); // Initialize the console tables.
    key('pc-key','desktop',true);
    const catalog={hostId:'pc1',name:'PC',permission:'read',projects:[{id:'proj',name:'Test'}],
      providers:[{id:'tool',name:'Tool',host:'codex',available:true,model:'test',models:['test'],effort:'',efforts:[]}]};
    sql.exec("INSERT INTO console_hosts VALUES('pc1','PC',?,?,?)",hash(token),JSON.stringify(catalog),now);
    sql.exec("INSERT INTO console_projects VALUES(?,'pc1','proj',1)",job);
    sql.exec("INSERT INTO console_rooms VALUES(?,'host')",job);
    sql.exec("INSERT INTO console_profiles VALUES(?,'desktop','pc-key','codex')",job);
    sql.exec("INSERT INTO console_bindings VALUES(?,'desktop','tool',1)",job);
    syncWork(sql,'pc1',{v:1,grants:[{grantRef:'grant',label:'Test'}],specs:[]},now);
    return catalog;
  }
  const permit=permission=>sql.exec("UPDATE console_hosts SET catalog=json_set(catalog,'$.permission',?)",permission);
  // look: who looks at a worker's result before it counts (src/dot/look.ts).
  function dotRoom(look='off'){
    const auth={authenticatedDot:'dot',authenticatedBinding:'binding'};
    const grants=[{dot:'dot',binding:'binding',version:s.versions.get('dot'),pending:false,id:'approved'}];
    s.set('dot-role:dot',JSON.stringify({binding:'binding',role:'workers',revision:'rev'}));
    s.set('dot_look:dot',look);
    sql.exec("INSERT INTO dot_roots(root_id,dot,connection_id,role_revision,state,created_at,retired_at,retire_reason) VALUES(?,'dot','binding','rev','active',?,NULL,NULL)",root,now);
    sql.exec("INSERT INTO dot_agents(agent_id,root_id,kind,path,state,created_at) VALUES(?,?,'root','/root','idle',?)",root,root,now);
    sql.exec(`INSERT INTO dot_agents(agent_id,root_id,kind,controller,job,path,state,created_at)
      VALUES(?,?,'worker','owner',?,'/root/helper','idle',?)`,worker,root,job,now);
    for(const id of ['approved','other'])sql.exec(`INSERT INTO subscriptions(id,grant_id,event,args,url,secret,expires_at,state,created_at,updated_at)
      VALUES(?,?,'mail.received','{"to":"dot"}','https://test.invalid','secret',?,'active',?,?)`,id,id,expires,now,now);
    // The worker's key and brief of its present turn.
    const turn={access:undefined,brief:undefined};
    const send=(fromLabel,job,kind,replyTo,control,extra={})=>s.sendMail('cloud',{...auth,job,fromLabel,to:'pc',
      ...(fromLabel===worker&&{access:turn.access}),
      body:kind,kind,replyTo,clientRequestId:kind+'-'+control,...(kind==='DONE'&&{strictDone:true}),...extra});
    const child=(kind,control=attempt().control_id)=>send(worker,job,kind,run().root_instruction_id,control);
    const open=code=>s.mailStatus('cloud',{access:code},undefined,undefined,{...grants[0],grantId:'approved'});
    // The Dot takes a control from its room and passes the code on. The worker trades it.
    const claim=async id=>{
      const room='~agent/'+root;
      const bell=ok(await s.readMail('cloud',{...auth,for:'dot',job:room})).messages.find(m=>m.id===id);
      const sent=await send('dot',room,'ACK',id,id);
      if(sent.error)return sent;
      const code=/"access":"(dc[0-9a-f]{32})"/.exec(bell.dotAgent.args.message)[1];
      const {agent}=ok(await open(code));
      assert.deepEqual([agent.for,agent.job,agent.control],[worker,job,id]);
      Object.assign(turn,{access:agent.access,brief:agent.brief,message:bell.dotAgent.args.message});
      return sent;
    };
    const control=(status,id=attempt().control_id)=>!status?claim(id):send('dot','~agent/'+root,'DONE',id,id,
      {agentResult:{v:1,phase:'dispatch',root,worker,control:id,task:run().root_instruction_id,status}});
    const read=access=>s.readMail('cloud',{...auth,job,for:worker,access});
    const inbox=async()=>ok(await read(turn.access)).messages;
    return {grants,auth,child,control,inbox,send,claim,read,turn};
  }
  return {s,sql,job,one,run,attempt,write,assign,answer,resume,key,device,consoleRoom,permit,dotRoom};
}

test('local session, room and inbox visibility, one answer, stale generation and independent evidence',async t=>{
  const {s,job,key,run,attempt,write,assign,answer,resume,one}=fixture(t);
  key();key('otherkey','bob');
  const first=ok(await assign('local_agent','alice'));
  const read=async(view='inbox',id='localkey')=>ok(await s.readMail('local',{job,view,afterSeq:0},id)).messages;
  assert.equal((await read())[0].managedWork.attemptId,first.attemptId);
  const reply=(kind,id=attempt().attempt_id)=>s.sendMail('local',{job,to:'pc',kind,body:'결과',replyTo:first.instructionId,
    clientRequestId:kind+'-'+id,...(kind==='DONE'&&{strictDone:true})},'localkey');
  assert.match((await reply('DONE','wrong')).error.message,/^attempt_id_required: .*<kind>-<attemptId>.*REPORT-<attemptId>-2/);
  ok(await reply('ACK'));
  assert.equal(run().state,'assigned');
  for(const more of ['','-2','-3'])ok(await reply('REPORT',attempt().attempt_id+more));
  const question=ok(await reply('QUESTION'));
  assert(!(await read('room','otherkey')).some(m=>m.id===question.id));
  const saved=ok(await answer());
  assert.equal(run().used_external_runs,1);
  for(const view of ['inbox','room','handover'])assert(!(await read(view)).some(m=>m.id===saved.answerId));
  const notice=ok(await s.sendMail('pc',{job,to:'alice',kind:'NOTICE',body:'other',clientRequestId:'unrelated'}));
  assert((await s.sendMail('pc',{job,to:'alice',kind:'ANSWER',body:'bypass',replyTo:question.id,clientRequestId:'x'})).error);
  assert((await s.sendMail('pc',{job,to:'alice',kind:'INSTRUCTION',body:'bypass',supersedes:first.instructionId,clientRequestId:'y'})).error);
  const again=ok(await resume(explicit));
  const dispatch=ok(await s.readMail('local',{job,afterSeq:notice.seq},'localkey')).messages[0];
  assert.equal(dispatch.managedWork.attemptId,again.attemptId);
  assert.equal(dispatch.body,'Use column B');
  assert(!(await read('room','otherkey')).some(m=>m.id===saved.answerId));
  assert.equal((await reply('DONE',first.attemptId)).error.message,'stale_generation');
  ok(await reply('REPORT'));
  assert.equal(run().latest_report_preview,'결과');
  const done=ok(await reply('DONE'));
  assert.equal(s.instructionStatus(s.roomOf(job),first.instructionId).done.id,done.id);
  assert.equal(attempt().result_body_hash,hash('결과'));
  assert.equal(attempt().attribution,'unknown');
  assert.equal(run().state,'pending_review');
  assert.equal(one("SELECT count(*) n FROM messages WHERE kind='ANSWER'").n,1);
  const accept={runId:first.runId,attemptId:again.attemptId,resultId:done.id};
  assert.equal((await write('work-accept',accept)).error.message,'attribution_confirmation_required');
  ok(await write('work-accept',{...accept,confirmIndependentEvidence:true}));
});

for(const kind of ['dot_worker','local_agent'])test(kind+' reads only selected material and live dispatch',async t=>{
  const {s,sql,job,key,assign,dotRoom}=fixture(t);
  const dot=kind==='dot_worker'?dotRoom():null;
  if(!dot)key();
  const label=dot?worker:'alice';
  const notice=async body=>ok(await s.sendMail('pc',{job,to:'bob',kind:'NOTICE',body,clientRequestId:body}));
  const material=await notice('selected');
  await notice('unrelated');
  const extra={grants:dot?.grants,materialIds:[material.id]};
  const first=ok(await assign(kind,label,extra));
  if(dot){
    assert.equal((await dot.read()).error.message,'agent_access_required');
    ok(await dot.control());
  }
  const read=async()=>dot?dot.inbox():ok(await s.readMail('local',{job,afterSeq:0},'localkey')).messages;
  const messages=await read();
  assert.deepEqual(messages.map(m=>m.id),[material.id,first.instructionId]);
  assert.equal(messages[0].provenance,'lifecycle');
  assert.equal((await assign(kind,label,{...extra,materialIds:[first.instructionId]})).error.message,'invalid_material');
  if(dot){
    sql.exec('UPDATE work_runs SET history_incomplete=1');
    const lost=ok(await dot.read(dot.turn.access));
    assert.equal(lost.incomplete,true);
    assert.deepEqual(lost.messages,[]);
  }else{
    assert.deepEqual(ok(await s.readMail('local',{job,view:'room'},'localkey')).messages.map(m=>m.id),
      [material.id,first.instructionId]);
  }
});


// Boundaries where storing one message changes what another reader may see.
for(const managed of [false,true])test('mail boundary: a rejected reply keeps all mail ('+(managed?'managed':'strict')+')',async t=>{
  const {s,job,sql,one,key,assign}=fixture(t);key();
  const task=managed?ok(await assign('local_agent','alice')):ok(await s.sendMail('pc',
    {job,to:'alice',kind:'INSTRUCTION',body:'sample',clientRequestId:'task'}));
  const id=task.instructionId??task.id;
  // Model a full store by its accounting counters; there is only one tiny fixture message.
  s.set('total_bytes',500*1024*1024);
  const before=one('SELECT COUNT(*) n FROM messages').n;
  const reply=await s.sendMail('local',{job,to:'pc',kind:'DONE',body:'received',replyTo:id,
    clientRequestId:managed?'DONE-'+task.attemptId:'result',strictDone:true},'localkey');
  assert.deepEqual({
    error:reply.error?.message,count:one('SELECT COUNT(*) n FROM messages').n,
    original:one('SELECT id FROM messages WHERE id=?',id)?.id,pruned:s.get('pruned_upto'),
    bytes:s.get('total_bytes'),lost:s.roomOf(job).lostUpTo
  },{error:'incomplete_history',count:before,original:id,pruned:null,bytes:String(500*1024*1024),lost:null});
});

for(const kind of ['DONE','QUESTION','BLOCKED'])test('mail boundary: pending '+kind+' wakes the advanced cursor once',async t=>{
  const {s,job,key,assign,dotRoom}=fixture(t);key('writer','writer');
  const dot=dotRoom();ok(await assign('dot_worker',worker,{grants:dot.grants}));ok(await dot.control());
  const early=ok(await dot.child(kind));
  const later=ok(await s.sendMail('local',{job,to:'pc',kind:'REPORT',body:'Independent update',clientRequestId:'later'},'writer'));
  const before=ok(await s.readMail('pc',{job,for:'pc'}));
  assert.deepEqual(before.messages.map(m=>m.id),[later.id]);
  const waiting=s.waitMail('pc',{job,for:'pc',afterSeq:before.nextSeq,timeoutSeconds:1});
  assert.equal(s.waiters.size,1);
  ok(await dot.control('sent'));
  const page=ok(await waiting);
  assert.deepEqual({ids:page.messages.map(m=>m.id),timedOut:page.timedOut},{ids:[early.id],timedOut:false});
  assert(page.nextSeq>later.seq);
  assert.equal(page.messages[0].kind,kind);
  assert.deepEqual(ok(await s.readMail('pc',{job,for:'pc',afterSeq:page.nextSeq})).messages,[]);
  assert.deepEqual(ok(await s.readMail('pc',{job,for:'pc'})).messages.map(m=>m.id),[later.id,early.id]);
});

test('mail boundary: an incremental dispatch points to each older selected material',async t=>{
  const {s,job,key,assign}=fixture(t);key();
  const post=async(to,body)=>ok(await s.sendMail('pc',{job,to,kind:'NOTICE',body,clientRequestId:body}));
  const selected=await post('bob','선택한 자료'),unrelated=await post('bob','unrelated'),second=await post('bob','다른 자료');
  const mark=await post('alice','read to here');
  const read=async extra=>ok(await s.readMail('local',{job,...extra},'localkey'));
  assert.deepEqual((await read({})).messages.map(m=>m.id),[mark.id]);
  await read({afterSeq:mark.seq});
  const task=ok(await assign('local_agent','alice',{materialIds:[second.id,selected.id]}));
  const page=await read({});
  assert.deepEqual(page.messages.map(m=>m.id),[task.instructionId]);
  const refs=page.messages[0].managedWork.materials;
  assert.deepEqual(refs,[selected,second].map(m=>({id:m.id,afterSeq:m.seq-1})));
  await read({afterSeq:page.nextSeq});
  for(const [ref,expected] of [[refs[1],'다른 자료'],[refs[0],'선택한 자료']]){
    const looked=(await read({afterSeq:ref.afterSeq,limit:1})).messages;
    assert.deepEqual(looked.map(m=>[m.id,m.body]),[[ref.id,expected]]);
  }
  assert.equal((await read({})).nextSeq,page.nextSeq); // Backward lookups do not rewind the server's main cursor.
  assert(!(await read({afterSeq:0})).messages.some(m=>m.id===unrelated.id));
});

test('mail boundary: two hundred accepted runs do not pin the room progress cursor',async t=>{
  const {s,job,key,assign,write}=fixture(t);key();
  let last=0;
  for(let i=0;i<205;i++){
    const task=ok(await assign('local_agent','alice'));
    const done=ok(await s.sendMail('local',{job,to:'pc',kind:'DONE',strictDone:true,body:'checked',
      replyTo:task.instructionId,clientRequestId:'DONE-'+task.attemptId},'localkey'));
    ok(await write('work-accept',{runId:task.runId,attemptId:task.attemptId,resultId:done.id}));
    last=Number(task.instructionId.slice(1));
  }
  assert.deepEqual(s.openWork(job).instructions,[]);
  assert.deepEqual(JSON.parse(s.get('sorted_out:'+job)),{upTo:last,kept:[]});
  assert.deepEqual(s.openWork(job).instructions,[]);
});

test('mail boundary: a replacement returns only its previously settled root to the room list',async t=>{
  const {s,job,assign,key,write}=fixture(t);key();key('bobkey','bob');
  const first=ok(await assign('local_agent','alice'));
  const seq=Number(first.instructionId.slice(1));
  ok(await write('work-withdraw',{runId:first.runId}));
  assert.deepEqual(s.openWork(job).instructions,[]);
  assert.deepEqual(JSON.parse(s.get('sorted_out:'+job)),{upTo:seq,kept:[]});
  ok(await assign('local_agent','bob',{relationKind:'replacement',parentRunId:first.runId}));
  assert.deepEqual(s.openWork(job).instructions.map(m=>m.id),[first.instructionId]);
  assert.deepEqual(JSON.parse(s.get('sorted_out:'+job)).kept,[seq]);
});

for(const view of ['inbox','room-archive-export','archive-export'])test('mail boundary: SQL returns only the page bodies for '+view,async t=>{
  const {s,sql,job}=fixture(t),body='z'.repeat(16*1024);
  for(let i=0;i<201;i++)ok(await s.sendMail('pc',{job,to:'pc',kind:'REPORT',body,clientRequestId:'chunk'+i}));
  if(view==='room-archive-export')sql.exec("UPDATE rooms SET state='closed' WHERE job=?",job);
  const exec=sql.exec,read=async afterSeq=>view==='inbox'?ok(await s.readMail('pc',{job,for:'pc',afterSeq,limit:50})):
    view==='room-archive-export'?ok(s.roomsAdmin(view,{job,afterSeq,limit:200},null,200)):
    ok(s.archiveAdmin(view,{afterSeq,limit:200}));
  let got=0;sql.exec=(q,...args)=>{
    const result=exec(q,...args);
    if(/^\s*(SELECT|WITH)\b/i.test(q))for(const row of result.toArray())if(typeof row.body==='string')got+=Buffer.byteLength(row.body);
    return result;
  };
  let cursor=0;
  for(let page=0;page<2;page++){
    got=0;
    const r=await read(cursor);
    assert.equal(r.messages.length,view==='inbox'?15:16);
    assert.equal(got,r.messages.length*Buffer.byteLength(body),'bytes returned by SQL on page '+page);
    assert(r.more && r.nextSeq>cursor);
    cursor=r.nextSeq;
  }
});

test('mail boundary: allowed cleanup rolls back if the later insert fails, and commits on retry',async t=>{
  const {s,sql,job,key,one}=fixture(t);key();
  const old=ok(await s.sendMail('pc',{job:'sample/other',to:'pc',kind:'NOTICE',body:'old',clientRequestId:'old'}));
  const task=ok(await s.sendMail('pc',{job,to:'alice',kind:'INSTRUCTION',body:'current',clientRequestId:'task'}));
  // One old, unrelated row accounts for the reclaimable space; no large body is allocated.
  sql.exec('UPDATE messages SET bytes=?,created_at=0 WHERE id=?',60*1024*1024,old.id);
  s.set('total_bytes',500*1024*1024);
  const input={job,to:'pc',kind:'DONE',body:'ok',replyTo:task.id,strictDone:true,clientRequestId:'result'};
  const exec=sql.exec;let interrupted=false;
  sql.exec=(q,...args)=>{
    if(q.trimStart().startsWith('INSERT INTO messages(')){interrupted=true;throw Error('fixture write interruption');}
    return exec(q,...args);
  };
  try{await assert.rejects(s.sendMail('local',input,'localkey'),/fixture write interruption/);}finally{sql.exec=exec;}
  assert(interrupted);
  assert.equal(one('SELECT COUNT(*) n FROM messages').n,2);
  assert.equal(s.get('pruned_upto'),null);
  assert.equal(s.get('total_bytes'),String(500*1024*1024));
  const sent=ok(await s.sendMail('local',input,'localkey'));
  assert.equal(s.get('pruned_upto'),String(old.seq));
  assert.equal(s.get('total_bytes'),String(440*1024*1024+2));
  assert.equal(one('SELECT reply_to FROM messages WHERE id=?',sent.id).reply_to,task.id);
  assert.equal(one('SELECT id FROM messages WHERE id=?',task.id).id,task.id);
  assert.equal(ok(await s.sendMail('local',input,'localkey')).id,sent.id);
});

test('mail boundary: a deadline publishes held mail without a controller report or a public copy',async t=>{
  const {s,job,one,assign,dotRoom}=fixture(t),dot=dotRoom();
  ok(await assign('dot_worker',worker,{grants:dot.grants}));ok(await dot.control());
  const early=ok(await dot.child('QUESTION'));
  const later=ok(await s.sendMail('pc',{job,to:'pc',kind:'REPORT',body:'progress',clientRequestId:'later'}));
  const o=s.currentOperation(worker),wait=s.waitMail('pc',{for:'pc',afterSeq:later.seq,timeoutSeconds:1});
  s.ctx.storage.transactionSync(()=>endControl(s,o,Date.now()));
  const page=ok(await wait);
  assert.deepEqual(page.messages.map(m=>m.id),[early.id]);
  assert.equal(page.timedOut,false);
  for(const view of ['room','handover']){
    const p=ok(await s.readMail('pc',{for:'pc',view,job,afterSeq:later.seq}));
    assert.deepEqual(p.messages.map(m=>m.id),[early.id]);assert.equal(p.nextSeq,page.nextSeq);
  }
  assert.deepEqual(ok(await s.readMail('pc',{for:'pc',afterSeq:page.nextSeq})).messages,[]);
  assert.equal(one('SELECT count(*) n FROM messages WHERE job=? AND id=? AND seq=?',job,early.id,early.seq).n,1);
  const archived=ok(s.archiveAdmin('archive-export',{limit:100})).messages.filter(m=>m.job===job);
  assert.deepEqual(archived.filter(m=>m.id===early.id).map(m=>m.seq),[early.seq]);
  assert(!archived.some(m=>m.seq===page.nextSeq));
});

test('review: trimming an unrelated private control does not reject the current admission',async t=>{
  const {s,sql,job,assign,dotRoom,one}=fixture(t),dot=dotRoom();
  // Older controls under the same Dot root can belong to an entirely different room.
  const old=s.agentMail('~agent/'+root,'room','older unrelated notice',null,'old',Date.now(),undefined,undefined,undefined,true);
  ok(await assign('dot_worker',worker,{grants:dot.grants}));ok(await dot.control());
  const result=ok(await dot.child('QUESTION'));
  sql.exec('UPDATE messages SET bytes=?,created_at=0 WHERE id=?',60*1024*1024,old);
  s.set('total_bytes',500*1024*1024);
  ok(await dot.control('sent'));
  assert.equal(one('SELECT id FROM messages WHERE id=?',old),undefined);
  assert.equal(s.roomOf(job).lostUpTo,null);
  assert.deepEqual(ok(await s.readMail('pc',{for:'pc',job})).messages.map(m=>m.id),[result.id]);
});

test('review: publication without new mail does not spend a PC send or store a synthetic body',async t=>{
  const {s,job,assign,dotRoom,one}=fixture(t),dot=dotRoom();
  ok(await assign('dot_worker',worker,{grants:dot.grants}));ok(await dot.control());
  const early=ok(await dot.child('DONE'));
  const later=ok(await s.sendMail('pc',{job,to:'pc',kind:'NOTICE',body:'seen',clientRequestId:'seen'}));
  const counts=()=>[one("SELECT count(*) n FROM sent_totals WHERE who='pc'").n,
    one('SELECT count(*) n FROM messages').n,s.get('total_bytes')];
  const before=counts(),op=s.currentOperation(worker);
  assert.throws(()=>s.ctx.storage.transactionSync(()=>{
    endControl(s,op,Date.now());throw Error('fixture: undo admission');
  }),/undo admission/);
  assert.equal(one("SELECT seq FROM sqlite_sequence WHERE name='messages'").seq,later.seq);
  assert.equal(one('SELECT COUNT(*) n FROM mail_publications').n,0);
  assert.deepEqual(counts(),before);
  s.ctx.storage.transactionSync(()=>endControl(s,op,Date.now()));
  const page=ok(await s.readMail('pc',{for:'pc',job,afterSeq:later.seq}));
  assert.deepEqual(page.messages.map(m=>m.id),[early.id]);assert(page.nextSeq>later.seq);
  assert.deepEqual(counts(),before);
  const next=ok(await s.sendMail('pc',{job,to:'pc',kind:'NOTICE',body:'new',clientRequestId:'new'}));
  assert(next.seq>page.nextSeq);
  assert.deepEqual(ok(await s.readMail('pc',{for:'pc',job,afterSeq:page.nextSeq})).messages.map(m=>m.id),[next.id]);
});

test('review: reopening an old root cannot overflow a full room recheck list',async t=>{
  const {s,job,assign,write,key}=fixture(t);key();key('bobkey','bob');
  const old=ok(await assign('local_agent','alice'));
  ok(await write('work-withdraw',{runId:old.runId}));
  for(let i=0;i<200;i++)ok(await s.sendMail('pc',{job,to:'desk',kind:'INSTRUCTION',body:'still open',clientRequestId:'open'+i}));
  const cached=()=>JSON.parse(s.get('sorted_out:'+job));
  s.openWork(job);
  const first=cached();assert.equal(first.kept.length,200);
  ok(await assign('local_agent','bob',{relationKind:'replacement',parentRunId:old.runId}));
  s.openWork(job);
  const changed=cached();assert.equal(changed.kept.length,200);assert(changed.kept.includes(Number(old.instructionId.slice(1))));
  assert(changed.upTo<first.upTo);
  // Once one of the cached instructions finishes, the item above the new watermark is found again.
  ok(await s.sendMail('pc',{job,fromLabel:'desk',to:'pc',kind:'DONE',strictDone:true,body:'done',
    replyTo:'m'+first.kept[0],clientRequestId:'desk-done'}));
  s.openWork(job);
  assert.equal(cached().upTo,first.upTo);assert.deepEqual(cached().kept,[Number(old.instructionId.slice(1)),...first.kept.slice(1)]);
});

test('Dot rejected answer restores attention, retry and uncertain retransmission reuse the same stored answer',async t=>{
  const {s,sql,job,run,attempt,assign,answer,resume,one,dotRoom}=fixture(t);
  const {grants,child,control,inbox,read,turn}=dotRoom();
  assert.equal((await assign('dot_worker',worker)).error.message,'dot_not_single');
  const first=ok(await assign('dot_worker',worker,{grants}));
  assert.equal(one('SELECT count(*) n FROM deliveries').n,1,'the Dot is rung for its control');
  ok(await control());
  const question=ok(await child('BLOCKED'));
  assert.equal(attempt().outcome,'claimed');
  ok(await control('sent'));
  assert.equal(run().latest_attention_message_id,question.id);
  assert.equal((s.dotWorkerAnswer(job,worker,'bad',question.id,hash('bad'),grants,Date.now()+60000)).error.message,'managed_work_required');
  const saved=ok(await answer());
  assert.deepEqual((await inbox()).map(m=>m.id),[first.instructionId]);
  const old=turn.access;
  const next=ok(await resume({...explicit,grants}));
  ok(await control());ok(await control('rejected'));
  assert.equal(run().state,'awaiting_answer');
  assert.equal(run().pending_answer_id,saved.answerId);
  assert.equal(s.agentRow(worker).attention_message_id,question.id);
  assert.equal(attempt().outcome,'rejected');
  assert.deepEqual(await inbox(),[]);
  assert.equal((await read(old)).error.message,'agent_access_required','the key of the earlier turn');
  sql.exec('DELETE FROM work_quota_reservations');
  reconcileQuota(sql,Date.now());
  assert.deepEqual(sql.exec('SELECT slot_kind FROM work_quota_reservations').toArray().map(r=>r.slot_kind),['worker_done']);
  ok(await resume({mode:'confirmed',grants}));
  ok(await control());ok(await control('unknown'));
  assert.equal(run().state,'uncertain');
  const retry=ok(await resume({...explicit,grants}));
  assert.equal(attempt().answer_id,saved.answerId);
  assert.equal(one("SELECT count(*) n FROM dot_operations WHERE kind='answer'").n,3);
  assert.equal(one('SELECT count(*) n FROM dot_operations WHERE answer_id=?',saved.answerId).n,1);
  assert.equal(attempt().control_id,retry.controlId);
  ok(await control());
  // The Dot passes on a code, the permission and which answer waits. The task and the way to it are for the worker alone.
  assert.match(turn.brief,new RegExp(`owner instruction ${first.instructionId} and answer ${saved.answerId}\\.`));
  assert.match(turn.brief,/afterSeq:0/);
  assert(turn.message.includes(saved.answerId));
  for(const hidden of [first.instructionId,'afterSeq'])assert(!turn.message.includes(hidden),hidden);
  assert.deepEqual((await inbox()).map(m=>m.id),[first.instructionId,saved.answerId]);
  assert.equal((await child('DONE',next.controlId)).error.message,'worker_generation_mismatch');
  ok(await control('sent'));
  const before=one('SELECT count(*) n FROM work_quota_reservations').n;
  ok(await child('REPORT'));
  assert.equal(one('SELECT count(*) n FROM work_quota_reservations').n,before);
  const done=ok(await child('DONE'));
  assert.equal(s.instructionStatus(s.roomOf(job),first.instructionId).done.id,done.id);
  assert.equal(attempt().result_id,done.id);
  assert.equal(attempt().attribution,'unknown');
  assert.equal(one('SELECT count(*) n FROM work_quota_reservations').n,0);
  assert.equal(s.agentRow(worker).state,'idle');
  assert.equal(sql.exec("SELECT count(*) n FROM messages WHERE kind='ANSWER'").toArray()[0].n,1);
});

async function managedDesktop(t){
  const f=fixture(t,'console/project');
  const {s,sql,job,assign,device,consoleRoom,permit}=f;
  const catalog=await consoleRoom();
  const origin=s.env.PUBLIC_ORIGIN,pcKey='p'.repeat(43);
  s.env.PC_KEY=pcKey;
  const {signed}=manager(origin,origin,pcKey);
  async function admin(body){
    const reply=await s.consoleFetch(new Request(origin+'/console/admin',{method:'POST',
      headers:{Authorization:'Bearer '+pcKey},body:JSON.stringify(body)}));
    assert.equal(reply.status,200,await reply.text());
  }
  sql.exec('INSERT INTO trust_owner VALUES(1,?,0)',signed({}).management.key);
  permit('develop');
  ok(await assign('console_pc','desktop'));
  const sync=async changed=>{
    const reply=await device('sync',{hostId:'pc1',...(changed&&{catalog:{...catalog,permission:'develop',...changed}})});
    assert.equal(reply.status,200,await reply.text());
  };
  return {...f,sync,actions:{
    read:()=>sync({permission:'read'}),
    ask:()=>sync({permission:'ask-read'}),
    close:()=>s.ctx.storage.transactionSync(()=>s.markClosed(job,true)),
    withdraw:async()=>ok(await f.write('work-withdraw',{runId:f.run().run_id})),
    catalog:()=>sync({providers:[]}),
    disable:()=>admin({op:'host-disable',hostId:'pc1'}),
    lock:()=>admin(signed({action:'lock'})),
  }};
}

for(const cause of ['read','catalog','disable','lock'])
test('cancelled managed PC task settles without a later claim: '+cause,async t=>{
  const {run,attempt,one,actions,sync}=await managedDesktop(t);
  const states=()=>[one('SELECT state FROM console_tasks WHERE id=?',attempt().console_task_id).state,
    run().state,attempt().outcome,attempt().external_stop_state];
  assert.deepEqual(states().slice(0,3),['queued','assigned','queued']);
  await actions[cause]();
  const after=states();
  if(!['disable','lock'].includes(cause))await sync();
  assert.deepEqual(states(),after);
  assert.deepEqual(after,['cancelled','failed','rejected','confirmed_stopped']);
});

test('an undelivered managed answer returns to its question with the saved answer intact',async t=>{
  const {job,run,attempt,answer,resume,actions,device}=await managedDesktop(t);
  const [task]=(await (await device('claim',{job,labels:['desktop']})).json()).tasks;
  assert.equal((await device('events',{job,id:task.id,state:'started'})).status,200);
  assert.equal((await device('events',{job,id:task.id,state:'QUESTION',body:'Which column?'})).status,200);
  const question=run().latest_attention_message_id;
  const saved=ok(await answer());
  ok(await resume({mode:'confirmed'}));
  await actions.catalog();
  assert.deepEqual([run().state,run().latest_attention_message_id,run().pending_answer_id,attempt().outcome],
    ['awaiting_answer',question,saved.answerId,'rejected']);
});

test('a failed settlement rolls back the restriction and its task',async t=>{
  const {sql,one,actions,run}=await managedDesktop(t),catalog=()=>one('SELECT catalog FROM console_hosts').catalog,before=catalog();
  sql.exec(`CREATE TRIGGER fail_settlement BEFORE UPDATE ON work_runs BEGIN SELECT RAISE(ABORT,'rollback'); END;`);
  await assert.rejects(actions.read,/rollback/);
  assert.equal(one('SELECT state FROM console_tasks').state,'queued');
  assert.equal(catalog(),before);
  assert.equal(run().state,'assigned');
});

for(const cause of ['lock','catalog'])
test('cancelling a started task cannot confirm its outcome: '+cause,async t=>{
  const {run,attempt,device,job,actions}=await managedDesktop(t);
  const [task]=(await (await device('claim',{job,labels:['desktop']})).json()).tasks;
  assert.equal((await device('events',{job,id:task.id,state:'started'})).status,200);
  await actions[cause]();
  assert.deepEqual([run().state,attempt().outcome,attempt().external_stop_state],['uncertain','uncertain','unknown']);
});

// Pin the different scopes, mode retention, timestamps and wake rules before sharing cancellation SQL.
for(const cause of ['read','ask','catalog','disable','lock','close','withdraw'])
test('cancellation scope and side effects: '+cause,async t=>{
  const {sql,job,actions,one,attempt}=await managedDesktop(t);
  const managed=attempt().console_task_id;
  const rows=[];
  for(const target of ['desktop','other'])for(const state of ['awaiting','queued','claimed','started','uncertain','pc_wait','sent']){
    const id='task-'+state+'-'+target;
    const mode=target==='desktop'?'agent':'develop';
    sql.exec(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at)
      VALUES(?,?,'pc','pc',?,'INSTRUCTION','body',?,'h',4,1)`,id,job,target,'web-'+id);
    sql.exec('INSERT INTO console_tasks VALUES(?,?,?,?,?,9999999999999,1,NULL,NULL)',id,job,target,id,state);
    sql.exec('INSERT INTO console_modes VALUES(?,?,?)',id,job,mode);
    sql.exec("INSERT INTO console_approvals VALUES(?,?,'digest','read','','approved',9999999999999)",id,job);
    sql.exec("INSERT INTO deliveries VALUES('demo',?,'',0,1,'pending',NULL,NULL)",'evt_'+id);
    rows.push({id,state,target});
  }
  sql.exec("INSERT INTO console_modes VALUES(?,?,'develop')",managed,job);
  sql.exec("INSERT INTO console_approvals VALUES(?,?,'digest','read','','pending',9999999999999)",managed,job);
  await actions[cause]();
  assert.equal(one('SELECT state FROM console_approvals WHERE id=?',managed).state,'cancelled');
  const keepModes=['lock','close','withdraw'].includes(cause);
  assert.equal(!!one('SELECT 1 FROM console_modes WHERE id=?',managed),keepModes);
  for(const {id,state,target} of rows){
    const selected=cause!=='withdraw' && (target==='desktop' || cause!=='catalog');
    const narrower=['read','ask'].includes(cause),running=['started','uncertain'].includes(state);
    const cancel=selected && state!=='sent' && !(cause==='lock' && state==='uncertain') &&
      !(narrower && (running && target==='other' || state==='pc_wait'));
    const wake=['close','disable','lock'].includes(cause);
    const task=one('SELECT state,updated FROM console_tasks WHERE id=?',id);
    assert.deepEqual([task.state,task.updated!==1,one('SELECT state FROM console_approvals WHERE id=?',id).state,
      !!one('SELECT 1 FROM console_modes WHERE id=?',id),one('SELECT state FROM deliveries WHERE event_id=?','evt_'+id).state],
      [cancel?'cancelled':state,cancel,selected?'cancelled':'approved',keepModes || !selected,
        wake?'cancelled':'pending'],id);
  }
});

test('approval of each task, previous task cancelled, dedicated file result and replay',async t=>{
  const {sql,job,run,attempt,assign,answer,resume,one,device,consoleRoom,permit}=fixture(t,'console/project');
  await consoleRoom();
  sql.exec('UPDATE console_bindings SET enabled=0');
  assert.equal((await assign('console_pc','desktop')).error.message,'console_profile_unavailable');
  sql.exec('UPDATE console_bindings SET enabled=1');
  permit('ask-read');
  const first=ok(await assign('console_pc','desktop',{hostId:'pc1',resultFormat:'files'}));
  const claim=async()=>{const response=await device('claim',{job,labels:['desktop']});return (await response.json()).tasks;};
  const approve=()=>{
    sql.exec("UPDATE console_approvals SET state='approved' WHERE state='pending'");
    sql.exec("UPDATE console_tasks SET state='queued' WHERE state='awaiting'");
  };
  const event=(id,state,body)=>device('events',{job,id,state,body});
  assert.deepEqual(await claim(),[]);
  approve();
  const [initial]=await claim();
  assert.equal(initial.attemptId,first.attemptId);
  assert.equal(initial.mode,'read');
  assert.equal((await event(initial.id,'started')).status,200);
  const note={job,id:initial.id,state:'progress',reportNo:1,body:'Checking the worksheet.'};
  for(let n=0;n<2;n++)assert.equal((await device('events',note)).status,200);
  const report=one("SELECT * FROM messages WHERE kind='REPORT'");
  assert.equal(report.client_request_id,'REPORT-'+first.attemptId+'-1');
  assert.equal(report.reply_to,initial.instruction);
  assert.equal(run().latest_report_id,report.id);
  assert.equal(run().state,'running');
  assert.equal((await event(initial.id,'progress','Pi running')).status,200);
  assert.equal(run().latest_report_preview,note.body);
  assert.equal((await device('events',{...note,body:'Different'})).status,409);
  assert.equal(one("SELECT COUNT(*) n FROM messages WHERE kind='REPORT'").n,1);
  assert.equal((await event(initial.id,'QUESTION','Which column?')).status,200);
  assert.equal((await device('events',{...note,reportNo:2})).status,409);
  ok(await answer());
  assert.deepEqual(await claim(),[]);
  ok(await resume({mode:'confirmed'}));
  assert.equal(one('SELECT state FROM console_tasks WHERE id=?',initial.id).state,'QUESTION');
  assert.equal((await event(initial.id,'DONE','stale')).ok,false);
  assert.deepEqual(await claim(),[]);
  approve();
  const [next]=await claim();
  assert.notEqual(next.id,initial.id);
  assert.equal(next.body,'Use column B');
  assert.equal((await event(next.id,'started')).status,200);
  for(let n=0;n<2;n++)assert.equal((await event(next.id,'DONE','Final')).status,200);
  assert.equal(run().state,'pending_review');
  assert.equal(attempt().attribution,'verified_local');
  assert.equal(one("SELECT client_request_id FROM messages WHERE kind='DONE'").client_request_id,'DONE-'+next.attemptId);
  assert.equal(one("SELECT count(*) n FROM work_result_requests WHERE state='open' AND result_id=?",attempt().result_id).n,1);
});

test('binding blocks all local views until ready, withdrawal suppresses a queued Dot only for that run',async t=>{
  const {s,job,key,sql,run,assign,write,one,device,consoleRoom,dotRoom}=fixture(t,'console/project');
  await consoleRoom();key();
  const first=ok(await assign('local_agent','alice',{hostId:'pc1',grantRef:'grant',limits:{followUps:1,reviews:0,checks:0}}));
  assert.equal(run().state,'binding_pending');
  for(const view of ['inbox','room','handover'])assert.deepEqual(ok(await s.readMail('local',{job,view},'localkey')).messages,[]);
  const {grants,auth}=dotRoom();
  const other=ok(await assign('dot_worker',worker,{grants}));
  const queued=async()=>ok(await s.readMail('cloud',{...auth,for:'dot',job:'~agent/'+root})).messages.map(m=>m.id);
  assert.deepEqual(await queued(),[other.controlId]);
  ok(await write('work-withdraw',{runId:other.runId}));
  assert.deepEqual(await queued(),[]);
  assert.equal(one('SELECT outcome FROM dot_operations WHERE control_id=?',other.controlId).outcome,'withdrawn');
  assert.equal(one('SELECT state FROM work_runs WHERE run_id=?',first.runId).state,'binding_pending');
  const ready={hostId:'pc1',requestId:one('SELECT request_id FROM work_bindings').request_id,
    runId:first.runId,attemptId:first.attemptId,status:'binding_ready',grantGenerationDigest:hash('generation')};
  for(let i=0;i<2;i++)assert.equal((await device('work-bindings',ready)).status,200);
  const messages=ok(await s.readMail('local',{job},'localkey')).messages;
  assert.equal(messages.length,1);
  assert.equal(messages[0].managedWork.attemptId,first.attemptId);
  assert.equal(one('SELECT count(*) n FROM work_quota_reservations').n,0);
  assert.equal(s.agentRow(worker).state,'idle');
  assert.equal(sql.exec('SELECT count(*) n FROM work_requests WHERE status=\'pending\'').toArray()[0].n,0);
});

test('local replacement on a Dot root receives its own cursor and answers the shared instruction',async t=>{
  const {s,job,assign,key,dotRoom,write}=fixture(t);
  const {grants,inbox,control}=dotRoom();
  const first=ok(await assign('dot_worker',worker,{grants}));
  ok(await control());
  ok(await write('work-withdraw',{runId:first.runId}));
  key();
  const replacement=ok(await assign('local_agent','alice',{relationKind:'replacement',parentRunId:first.runId}));
  const [m]=ok(await s.readMail('local',{job},'localkey')).messages;
  assert.equal(m.managedWork.rootInstructionId,first.instructionId);
  assert.notEqual(m.id,first.instructionId);
  assert.equal(m.body,'MADANG-SCOPE-V1: Read the worksheet.\nFind the total');
  assert.deepEqual(await inbox(),[]);
  const done=ok(await s.sendMail('local',{job,to:'pc',kind:'DONE',strictDone:true,replyTo:first.instructionId,
    clientRequestId:'DONE-'+replacement.attemptId,body:'42'},'localkey'));
  assert.equal(s.instructionStatus(s.roomOf(job),first.instructionId).done.id,done.id);
});

test('a device declining a claim is a refusal, a conflicting Dot report is uncertain',async t=>{
  const {run,attempt,assign,device,job,consoleRoom,dotRoom}=fixture(t,'console/project');
  await consoleRoom();
  ok(await assign('console_pc','desktop'));
  const [task]=(await (await device('claim',{job,labels:['desktop']})).json()).tasks;
  assert.equal((await device('events',{job,id:task.id,state:'BLOCKED',body:'preflight refused'})).status,200);
  assert.equal(run().state,'failed');
  assert.equal(attempt().outcome,'rejected');
  assert.equal(attempt().external_stop_state,'confirmed_stopped');
  const {grants,control,child}=dotRoom();
  ok(await assign('dot_worker',worker,{grants}));
  ok(await control());
  ok(await child('DONE'));
  ok(await control('rejected'));
  assert.equal(run().state,'uncertain');
  assert.equal(attempt().external_stop_state,'unknown');
  assert.equal(attempt().result_id,null);
});

test('unmanaged answer refusal closes only that bell and the historical answer',async t=>{
  const {s,job,dotRoom,one}=fixture(t);
  const {grants,send,inbox,claim}=dotRoom();
  const via={console:true,authGuard:()=>null,guard:()=>null,deadline:()=>null};
  const input={job,grants,worker,request:randomUUID(),body:'MADANG-SCOPE-V1: Read the worksheet.\nReview'};
  const first=ok(await s.dotWorkerAdmin('dot-worker-send',input,undefined,via)).operations[0];
  const control=async(id,status)=>{
    const room='~agent/'+root;
    ok(await claim(id));
    ok(await send('dot',room,'DONE',id,id,{agentResult:{v:1,phase:'dispatch',root,worker,
      control:id,task:first.taskId,status}}));
  };
  await control(first.controlId,'sent');
  const question=ok(await send(worker,job,'QUESTION',first.taskId,first.controlId));
  const answer=()=>ok(s.dotWorkerAnswer(job,worker,'answer',question.id,hash('answer'),grants,Date.now()+60000));
  const rejected=answer();
  const bell=s.currentOperation(worker).control_id;
  await control(bell,'rejected');
  assert.equal(s.currentOperation(worker).op_id,first.opId);
  assert.equal(s.agentRow(worker).attention_message_id,question.id);
  assert.equal(one('SELECT COUNT(*) AS n FROM mail_set_aside WHERE message_id=?',rejected).n,1);
  const again=answer();
  ok(await claim(s.currentOperation(worker).control_id));
  assert.deepEqual((await inbox()).map(m=>m.id),[first.taskId,again]);
});

test('a replacement key under the same label cannot read or submit the previous key’s dispatch',async t=>{
  const {s,sql,job,key,assign}=fixture(t);
  key();
  const first=ok(await assign('local_agent','alice'));
  sql.exec('UPDATE agent_keys SET revoked_at=?',Date.now());
  key('nextkey');
  for(const view of ['room','handover','inbox'])
    assert.deepEqual(ok(await s.readMail('local',{job,view},'nextkey')).messages,[]);
  assert.equal((await s.sendMail('local',{job,to:'pc',kind:'DONE',strictDone:true,replyTo:first.instructionId,
    clientRequestId:'DONE-'+first.attemptId,body:'42'},'nextkey')).error.message,'session_key_required');
});

test('a store this server did not make is refused without a change to it',t=>{
  for(const version of [null,'missing','invalid','0','1','3','16']){
    const {ctx,db}=storage(t);
    db.exec("CREATE TABLE messages(id TEXT,body TEXT); INSERT INTO messages VALUES('m1','keep');");
    if(version!==null){
      db.exec("CREATE TABLE state(k TEXT PRIMARY KEY,v TEXT); INSERT INTO state VALUES('dot_versions','[]')");
      if(version!=='missing')db.prepare("INSERT INTO state VALUES('schema',?)").run(version);
    }
    const before=db.prepare('SELECT * FROM sqlite_master').all();
    assert.throws(()=>new MailService(ctx,{DOT_LABELS:'dot'}),/Unsupported Madang store/,String(version));
    assert.deepEqual(db.prepare('SELECT * FROM sqlite_master').all(),before);
    assert.equal(db.prepare('SELECT body FROM messages').get().body,'keep');
    assert.equal(db.prepare('SELECT total_changes() n').get().n,version===null?1:version==='missing'?2:3);
  }
});

test('an empty store gets every table at once, and opening it again writes nothing',t=>{
  const {ctx,db,sql}=storage(t),env={DOT_LABELS:'dot'},exec=sql.exec;
  // Stopped half way, nothing of it stays.
  sql.exec=(q,...args)=>{if(args[0]==='schema')throw Error('fixture interruption');return exec(q,...args);};
  assert.throws(()=>new MailService(ctx,env),/fixture interruption/);
  assert.deepEqual(db.prepare('SELECT name FROM sqlite_master').all(),[]);
  sql.exec=exec;
  const first=new MailService(ctx,env);
  assert.equal(first.get('schema'),'4');
  const all=()=>[db.prepare('SELECT * FROM sqlite_master').all(),db.prepare('SELECT * FROM state').all(),db.prepare('SELECT total_changes() n').get().n];
  const before=all(),asked=[];
  sql.exec=(q,...args)=>{asked.push(q);return exec(q,...args);};
  new MailService(ctx,env);
  assert.deepEqual(all(),before);
  assert(asked.length<=6 && !asked.some(q=>/sqlite_master|CREATE|DROP|ALTER/.test(q)),'a start asks only for the version and what it needs: '+asked.join(' | '));
});

test('the reservations follow what is under way, a check and a pending READY independently of the latest task',t=>{
  const {sql,dotRoom}=fixture(t);
  dotRoom();
  const controls=[['check','claimed',null],['spawn','done',null],['dispatch','done','old-result']];
  for(const [i,[kind,state,result]] of controls.entries()){
    sql.exec("INSERT INTO dot_requests VALUES('owner',?,'h',?,0)",'req'+i,kind);
    sql.exec(`INSERT INTO dot_operations(op_id,agent_id,root_id,controller,request,kind,control_id,result_id,outcome,created_at,updated_at)
      VALUES(?,?,?,'owner',?,?,?,?,?,0,0)`,'op'+i,worker,root,'req'+i,kind,'c'+i,result,state);
  }
  const slots=()=>sql.exec('SELECT slot_kind FROM work_quota_reservations ORDER BY slot_kind').toArray().map(r=>r.slot_kind);
  reconcileQuota(sql,Date.now());
  assert.deepEqual(slots(),['control_done','worker_ready']);
  sql.exec("UPDATE dot_operations SET outcome='done',result_id='r'||op_id");
  reconcileQuota(sql,Date.now());
  assert.deepEqual(slots(),[]);
});

test('retiring a worker fences its outstanding run and does not claim termination',async t=>{
  const {s,assign,dotRoom,attempt,run,one}=fixture(t);
  const {grants,control}=dotRoom();
  ok(await assign('dot_worker',worker,{grants}));
  ok(await control());
  s.ctx.storage.transactionSync(()=>s.retireWorker(s.agentRow(worker),'forced',Date.now()));
  assert.equal(attempt().external_stop_state,'unknown');
  assert.equal(run().state,'withdrawn');
  assert.equal(one("SELECT count(*) n FROM work_quota_reservations WHERE holder_id NOT LIKE 'check:%'").n,0);
  assert.equal(one("SELECT count(*) n FROM work_quota_reservations WHERE holder_id LIKE 'check:%'").n,2);
  assert.deepEqual(JSON.parse(one("SELECT pending_stop FROM dot_roots WHERE state='active'").pending_stop).paths,['/root/helper']);
  assert((await control('sent')).error);
});

test('a console fork requires a completed source and a capable provider, and gets no more than its source had',async t=>{
  const {assign,job,device,sql,consoleRoom,permit}=fixture(t,'console/project');
  await consoleRoom();
  const start=ok(await assign('console_pc','desktop'));
  const fork=()=>assign('console_pc','desktop',{relationKind:'fork',parentRunId:start.runId,readOnly:false});
  const claim=async()=> (await (await device('claim',{job,labels:['desktop']})).json()).tasks[0];
  const initial=await claim();
  assert.equal((await fork()).error.message,'console_fork_unavailable');
  for(const state of ['started','DONE'])
    assert.equal((await device('events',{job,id:initial.id,state,body:'42'})).status,200);
  assert.equal((await fork()).error.message,'console_fork_unavailable');
  sql.exec("UPDATE console_hosts SET catalog=json_set(catalog,'$.providers[0].fork',json('true'))");
  permit('develop');
  ok(await fork());
  const child=await claim();
  assert.equal(child.forkOf,initial.id);
  assert.equal(child.instruction,child.id);
  assert.equal(child.mode,'read');
});
