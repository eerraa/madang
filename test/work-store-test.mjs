// P2 managed-work store: schema v16, request claim/receipt/replay/rollback, retention loss marking and the
// read-only work-summary / work-read queries, against node:sqlite standing in for Durable Object SqlStorage.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';

const src=join(import.meta.dirname,'..','src');
const dir=mkdtempSync(join(tmpdir(),'madang-work-store-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const bundle=await build({stdin:{contents:`
  export {CORE_SCHEMA} from './storage/schema.ts';
  export {DOT_SCHEMA} from './storage/dot-schema.ts';
  export * from './storage/work-schema.ts';
  export * from './work/store.ts';
  export * from './work/read.ts';`,resolveDir:src,loader:'ts'},
  bundle:true,write:false,platform:'neutral',format:'esm',logLevel:'silent'});
const out=join(dir,'work.mjs');
writeFileSync(out,bundle.outputFiles[0].text);
const W=await import(pathToFileURL(out));

// SqlStorage over node:sqlite: multi-statement strings without bindings go through exec, like the DO API.
function storage(){
  const db=new DatabaseSync(':memory:');
  const cursor=(rows,written=0)=>({toArray:()=>rows,one(){assert.equal(rows.length,1);return rows[0];},
    rowsWritten:written,[Symbol.iterator]:()=>rows[Symbol.iterator]()});
  const sql={exec(query,...args){
    if(!args.length && query.split(';').filter(s=>s.trim()).length>1){db.exec(query);return cursor([]);}
    const st=db.prepare(query);
    if(/^\s*(SELECT|WITH|PRAGMA)/i.test(query) || /RETURNING/i.test(query))return cursor(st.all(...args));
    return cursor([],Number(st.run(...args).changes));
  }};
  let depth=0;
  const ctx={storage:{transactionSync(fn){
    const sp='sp'+(++depth);
    db.exec('SAVEPOINT '+sp);
    try{const r=fn();db.exec('RELEASE '+sp);return r;}
    catch(e){db.exec('ROLLBACK TO '+sp);db.exec('RELEASE '+sp);throw e;}
    finally{depth--;}
  }}};
  return {db,sql,ctx};
}
function store(){
  const s=storage();
  s.sql.exec(W.CORE_SCHEMA);
  s.sql.exec(W.DOT_SCHEMA);
  s.sql.exec(W.WORK_SCHEMA);
  return s;
}
const hex=(n,w=24)=>n.toString(16).padStart(w,'0');
const H=c=>c.repeat(64);
let seq=0;
function msg(s,{job='p/r',principal='pc',from='pc',to='w1',kind='INSTRUCTION',body='body',replyTo=null}={}){
  const id='m'+(++seq);
  s.sql.exec(`INSERT INTO messages(seq,id,job,principal,from_label,to_,kind,body,reply_to,client_request_id,body_hash,bytes,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,seq,id,job,principal,from,to,kind,body,replyTo,'c'+seq,H('0'),body.length,Date.now());
  return id;
}
let runs=0;
function run(s,f={}){
  const id='wr_'+hex(++runs);
  const r={job:'p/r',root_instruction_id:msg(s,{job:f.job??'p/r',to:f.assignee??'w1'}),relation_kind:'root',controller_kind:'owner',
    controller_id:'owner',assignee_kind:'local_agent',assignee_id:'w1',verify_mode:'none',max_external_runs:3,
    deadline_at:Date.now()+3600e3,state:'assigned',...f};
  const cols=Object.keys(r);
  s.sql.exec(`INSERT INTO work_runs(run_id,${cols.join(',')},created_at,updated_at) VALUES(?,${cols.map(()=>'?').join(',')},?,?)`,
    id,...Object.values(r),Date.now(),Date.now());
  return id;
}
const hashOf=input=>W.workInputHash(input);
async function attempt(s,runId,{prev=null,cause=prev?'confirmed_resume':'initial',request,resume,answerId}={}){
  const req={controllerId:'owner',requestId:request??('req-'+crypto.randomUUID()),action:prev?'work-resume':'work-assign',
    inputHash:await hashOf({runId,prev,request})};
  return W.workRequest(s.ctx.storage,s.sql,req,now=>({ok:W.beginAttempt(s.sql,now,{runId,controllerId:'owner',requestId:req.requestId,
    expectedPrevAttemptId:prev,cause,answerId,
    resume:resume??(cause==='confirmed_resume'?{reason:'decision_resolved',explicitAck:false}:undefined)})}));
}
const count=(s,t,w='1')=>Number(s.sql.exec(`SELECT COUNT(*) AS n FROM ${t} WHERE ${w}`).one().n);

test('the work tables have clean foreign keys, and closed states are the same in code and SQL',()=>{
  const s=store();
  assert.deepEqual(W.WORK_STATES.filter(W.workClosed),['accepted','withdrawn','failed']);
  for(const state of W.WORK_STATES)
    assert.equal(s.sql.exec(`SELECT ? IN ${W.WORK_CLOSED_SQL} AS closed`,state).one().closed,Number(W.workClosed(state)));
  assert.deepEqual(s.sql.exec('PRAGMA foreign_key_check').toArray(),[]);
  assert.throws(()=>s.sql.exec("INSERT INTO work_quota_reservations VALUES('worker:x','other','cloud',NULL,NULL,1,1,0)"),/CHECK/);
});

test('v16 constraints: states, limits, spec, events, verifications, submissions, acceptance',()=>{
  const s=store();
  assert.throws(()=>run(s,{state:'binding_pending'}),/CHECK/,'binding_pending needs a grant');
  assert.throws(()=>run(s,{grant_ref:'g1',host_id:'pc1',limit_follow_ups:1,limit_checks:1,limit_reviews:2}),/CHECK/,'reviews is 0 or 1');
  assert.throws(()=>run(s,{grant_ref:'g1',host_id:'pc1'}),/CHECK/,'a grant needs limits');
  assert.throws(()=>run(s,{verify_mode:'required'}),/CHECK/,'required needs a spec');
  assert.throws(()=>run(s,{verify_mode:'optional',spec_ref:'s1',spec_json:'{}',spec_hash:H('a')}),/CHECK/,'a spec needs a host');
  assert.throws(()=>run(s,{result_format:'files'}),/CHECK/,'files need a host');
  const bound=run(s,{state:'binding_pending',grant_ref:'g1',host_id:'pc1',limit_follow_ups:2,limit_checks:3,limit_reviews:1,
    verify_mode:'required',spec_ref:'s1',spec_json:JSON.stringify({requiredCheckIds:['lint'],trustedVerifierRefs:['v1']}),spec_hash:H('b'),result_format:'files'});
  s.sql.exec("INSERT INTO work_requests VALUES('owner','req-00000001','work-assign',?,'committed','{}',0,0)",H('c'));
  const wa='wa_'+hex(1);
  s.sql.exec(`INSERT INTO work_attempts(attempt_id,run_id,generation,controller_id,request_id,cause,outcome,created_at,updated_at)
    VALUES(?,?,1,'owner','req-00000001','initial','binding_pending',0,0)`,wa,bound);
  assert.throws(()=>s.sql.exec(`INSERT INTO work_attempts(attempt_id,run_id,generation,prev_attempt_id,controller_id,request_id,cause,resume_reason,explicit_ack,outcome,created_at,updated_at)
    VALUES(?,?,2,?,'owner','req-00000001','explicit_resume','decision_resolved',0,'queued',0,0)`,'wa_'+hex(2),bound,wa),/CHECK/,'explicit resume needs the explicit reason and ack');
  // Events: the eight shared kinds only, per-stream unique id and number.
  s.sql.exec("INSERT INTO work_event_streams(host_id,run_id,attempt_id,updated_at) VALUES('pc1',?,?,0)",bound,wa);
  W.WORK_EVENT_KINDS.forEach((kind,i)=>s.sql.exec(`INSERT INTO work_events(v,host_id,run_id,attempt_id,event_id,seq,kind,payload_json,envelope_digest,received_at)
    VALUES(1,'pc1',?,?,?,?,?,'{}',?,0)`,bound,wa,'evt_'+i,i+1,kind,H('d')));
  assert.equal(count(s,'work_events'),8);
  assert.throws(()=>s.sql.exec(`INSERT INTO work_events(v,host_id,run_id,attempt_id,event_id,seq,kind,payload_json,envelope_digest,received_at)
    VALUES(1,'pc1',?,?,'evt_x',9,'verification_receipt','{}',?,0)`,bound,wa,H('d')),/CHECK/);
  assert.throws(()=>s.sql.exec(`INSERT INTO work_events(v,host_id,run_id,attempt_id,event_id,seq,kind,payload_json,envelope_digest,received_at)
    VALUES(1,'pc1',?,?,'evt_y',1,'blocked','{}',?,0)`,bound,wa,H('d')),/UNIQUE/);
  assert.throws(()=>s.sql.exec(`INSERT INTO work_events(v,host_id,run_id,attempt_id,event_id,seq,kind,payload_json,envelope_digest,received_at)
    VALUES(1,'pc1',?,?,'evt_z',20,'blocked',?,?,0)`,bound,wa,'x'.repeat(4097),H('d')),/CHECK/,'payload is at most 4096 bytes');
  // Submissions: a host-issued ID per registration; the same bytes under a new ID are allowed; one current pointer.
  const sub=(id,state='current',expected=null)=>s.sql.exec(`INSERT INTO work_submissions(submission_id,run_id,attempt_id,result_id,host_id,expected_submission_id,snapshot_hash,request_digest,state,recorded_at)
    VALUES(?,?,?,'m999','pc1',?,?,?,?,0)`,id,bound,wa,expected,H('e'),H('f'),state);
  sub('s-1','replaced');sub('s-2','current','s-1');
  assert.throws(()=>sub('s-3','current'),/UNIQUE/,'one current submission per attempt');
  // Verifications: a receipt may arrive before its submission and passed with an empty required scope is kept.
  const ver=(n,receipt,checkNo,verdict='passed',covered=1,reason=null)=>s.sql.exec(`INSERT INTO work_verifications(verification_id,host_id,verifier_ref,receipt_id,run_id,attempt_id,submission_id,snapshot_hash,spec_hash,check_id,check_no,verdict,reason_code,required_covered,out_of_scope_count,request_digest,recorded_at)
    VALUES(?,'pc1','v1',?,?,?,'s-early',?,?,'lint',?,?,?,?,0,?,0)`,'wv_'+hex(n),receipt,bound,wa,H('e'),H('b'),checkNo,verdict,reason,covered,H('a'));
  ver(1,'r1',1,'passed',0);
  assert.throws(()=>ver(2,'r1',2),/UNIQUE/,'receipt IDs are unique per host');
  assert.throws(()=>ver(3,'r3',1),/UNIQUE/,'one receipt per check number');
  assert.throws(()=>ver(4,'r4',2,'incomplete',0,null),/CHECK/,'incomplete needs its reason');
  ver(5,'r5',2,'incomplete',0,'awaiting_decision');
  // Acceptance: one per run, its check set as child rows.
  s.sql.exec(`INSERT INTO work_acceptances(acceptance_id,run_id,attempt_id,result_id,submission_id,snapshot_hash,spec_hash,controller_id,request_id,actor_kind,actor_id,accepted_at)
    VALUES(?,?,?,'m999','s-2',?,?,'owner','req-00000001','owner','owner',0)`,'wac_'+hex(1),bound,wa,H('e'),H('b'));
  s.sql.exec(`INSERT INTO work_acceptance_checks VALUES(?,'lint',?,1,'r1','v1')`,'wac_'+hex(1),'wv_'+hex(1));
  assert.throws(()=>s.sql.exec(`INSERT INTO work_acceptances(acceptance_id,run_id,attempt_id,result_id,result_body_hash,controller_id,request_id,actor_kind,actor_id,accepted_at)
    VALUES(?,?,?,'m998','h','owner','req-00000001','owner','owner',0)`,'wac_'+hex(2),bound,wa),/UNIQUE/);
  assert.deepEqual(s.sql.exec('PRAGMA foreign_key_check').toArray(),[]);
});

test('request claim, record and receipt; replay, conflict and rollback leave no pending row',async()=>{
  const s=store();
  const r=run(s);
  const first=await attempt(s,r,{request:'req-first-1'});
  assert.equal(first.ok.replayed,false);
  assert.equal(first.ok.attemptNo,1);
  assert.equal(first.ok.outcome,'queued');
  assert.equal(first.ok.remainingRuns,2);
  const replay=await attempt(s,r,{request:'req-first-1'});
  assert.deepEqual(replay.ok,{...first.ok,replayed:true});
  assert.equal(count(s,'work_attempts'),1,'a replay writes nothing');
  // The same request ID with other input is a conflict and writes nothing.
  const other=await W.workRequest(s.ctx.storage,s.sql,{controllerId:'owner',requestId:'req-first-1',action:'work-assign',inputHash:H('9')},
    ()=>assert.fail('not run'));
  assert.equal(other.error.code,-32009);
  assert.equal(other.error.message,'request_conflict');
  // A domain refusal after the claim rolls back the claim too.
  const stale=await attempt(s,r,{prev:'wa_'+hex(99),request:'req-stale-1'});
  assert.equal(stale.error.message,'generation_conflict');
  assert.equal(stale.error.data.currentAttemptId,first.ok.attemptId);
  assert.equal(count(s,'work_requests',"request_id='req-stale-1'"),0);
  // A constraint failure inside the work rolls back everything.
  const broken=await W.workRequest(s.ctx.storage,s.sql,{controllerId:'owner',requestId:'req-broken-1',action:'work-answer',inputHash:H('8')},
    now=>{s.sql.exec("UPDATE work_runs SET pending_answer_id='m1',updated_at=? WHERE run_id=?",now,r);
      s.sql.exec("INSERT INTO work_materials VALUES(?,'m1','bogus',0)",r);return {ok:{}};});
  assert.equal(broken.error.message,'work_constraint');
  assert.equal(s.sql.exec('SELECT pending_answer_id FROM work_runs WHERE run_id=?',r).one().pending_answer_id,null);
  assert.equal(count(s,'work_requests',"status='pending'"),0);
  assert.equal(count(s,'work_requests'),1);
  // Two resumes from the same previous attempt: exactly one new generation and one charge.
  const a=await attempt(s,r,{prev:first.ok.attemptId,request:'req-resume-a'});
  const b=await attempt(s,r,{prev:first.ok.attemptId,request:'req-resume-b'});
  assert.equal(a.ok.attemptNo,2);
  assert.equal(b.error.message,'generation_conflict');
  const row=s.sql.exec('SELECT used_external_runs,current_attempt_id FROM work_runs WHERE run_id=?',r).one();
  assert.deepEqual([row.used_external_runs,row.current_attempt_id],[2,a.ok.attemptId]);
  assert.equal(s.sql.exec('SELECT outcome FROM work_attempts WHERE attempt_id=?',first.ok.attemptId).one().outcome,'superseded');
  // The root instruction's budget is shared and never exceeded.
  const c=await attempt(s,r,{prev:a.ok.attemptId,request:'req-resume-c'});
  assert.equal(c.ok.remainingRuns,0);
  const d=await attempt(s,r,{prev:c.ok.attemptId,request:'req-resume-d'});
  assert.equal(d.error.message,'budget_exhausted');
  // Invalid explicit resume pairing is refused by the schema and rolled back.
  const r2=run(s);
  const i2=await attempt(s,r2,{request:'req-r2-init'});
  const bad=await attempt(s,r2,{prev:i2.ok.attemptId,cause:'explicit_resume',request:'req-r2-bad',resume:{reason:'decision_resolved',explicitAck:true}});
  assert.equal(bad.error.message,'work_constraint');
  assert.equal(count(s,'work_requests',"request_id='req-r2-bad'"),0);
  assert.equal(count(s,'work_requests',"status='pending'"),0);
  // A host-bound run starts in binding_pending: nothing wakes a model before ready.
  const r3=run(s,{state:'binding_pending',grant_ref:'g',host_id:'pc1',limit_follow_ups:0,limit_checks:0,limit_reviews:0});
  const i3=await attempt(s,r3,{request:'req-r3-init'});
  assert.equal(i3.ok.outcome,'binding_pending');
  assert.equal(s.sql.exec('SELECT state FROM work_runs WHERE run_id=?',r3).one().state,'binding_pending');
  // Invalid request IDs never reach the store.
  assert.equal((await W.workRequest(s.ctx.storage,s.sql,{controllerId:'owner',requestId:'x',action:'work-assign',inputHash:H('1')},()=>({ok:{}}))).error.code,-32602);
  assert.deepEqual(s.sql.exec('PRAGMA foreign_key_check').toArray(),[]);
});

async function lossFixture(){
  const s=store();
  // A local-agent run in a public room with an attempt whose control bell sits in ~agent/...
  const open=run(s);
  const init=await attempt(s,open,{request:'req-open-1'});
  const control=msg(s,{job:'~agent/dr'+hex(1),to:'dot'});
  s.sql.exec('UPDATE work_attempts SET control_id=? WHERE attempt_id=?',control,init.ok.attemptId);
  // A host-bound run waiting for ready.
  const bound=run(s,{state:'binding_pending',grant_ref:'g',host_id:'pc1',limit_follow_ups:0,limit_checks:0,limit_reviews:0});
  const b=await attempt(s,bound,{request:'req-bound-1'});
  s.sql.exec(`INSERT INTO work_bindings(request_id,op,run_id,attempt_id,host_id,request_json,request_digest,created_at,updated_at)
    VALUES('wbr-1','bind',?,?,'pc1','{}',?,0,0)`,bound,b.ok.attemptId,H('1'));
  // An accepted run: its acceptance and check rows must survive.
  const done=run(s);
  const d=await attempt(s,done,{request:'req-done-1'});
  const result=msg(s,{principal:'local',from:'w1',to:'pc',kind:'DONE'});
  s.sql.exec("UPDATE work_attempts SET result_id=?,result_body_hash='h',outcome='submitted' WHERE attempt_id=?",result,d.ok.attemptId);
  s.sql.exec("UPDATE work_runs SET state='accepted' WHERE run_id=?",done);
  s.sql.exec(`INSERT INTO work_acceptances(acceptance_id,run_id,attempt_id,result_id,result_body_hash,controller_id,request_id,actor_kind,actor_id,accepted_at)
    VALUES(?,?,?,?,'h','owner','req-done-1','owner','owner',0)`,'wac_'+hex(7),done,d.ok.attemptId,result);
  // A run in another room that later mail never touches.
  const elsewhere=run(s,{job:'p/other'});
  const later=msg(s,{body:'later'});
  return {s,open,init,control,bound,done,elsewhere,later};
}
const state=(s,r)=>s.sql.exec('SELECT state,history_incomplete,latest_attention FROM work_runs WHERE run_id=?',r).one();

test('archive condition: public mail only, so a control bell in ~agent is not lost',async()=>{
  const {s,open,init,control,bound,done,elsewhere}=await lossFixture();
  const upTo=seq-1; // everything but the last message
  W.markWorkLoss(s.sql,W.WORK_LOSS_ARCHIVE,upTo);
  s.sql.exec("DELETE FROM messages WHERE job NOT LIKE '~%' AND seq<=?",upTo);
  // The open run lost its root instruction: uncertain, attempt uncertain with an unknown stop.
  assert.deepEqual({...state(s,open)},{state:'uncertain',history_incomplete:1,latest_attention:'uncertain'});
  const a=s.sql.exec('SELECT outcome,external_stop_state FROM work_attempts WHERE attempt_id=?',init.ok.attemptId).one();
  assert.deepEqual({...a},{outcome:'uncertain',external_stop_state:'unknown'});
  assert.equal(count(s,'work_message_losses',`message_id='${control}'`),0,'control bell kept');
  assert.equal(count(s,'messages',`id='${control}'`),1);
  // The pending binding is blocked: a late ready launches nothing.
  assert.equal(s.sql.exec("SELECT delivery_blocked FROM work_bindings WHERE request_id='wbr-1'").one().delivery_blocked,1);
  assert.equal(state(s,bound).state,'uncertain');
  // The accepted run only gets the history mark; its acceptance stays.
  assert.deepEqual({...state(s,done)},{state:'accepted',history_incomplete:1,latest_attention:null});
  assert.equal(count(s,'work_acceptances',`run_id='${done}'`),1);
  assert.equal(state(s,elsewhere).history_incomplete,1);
  assert.deepEqual(s.sql.exec('PRAGMA foreign_key_check').toArray(),[]);
});

test('emergency prune condition loses the control bell; room condition stays in its room; rollback undoes marks',async()=>{
  {
    const {s,open,init,control}=await lossFixture();
    // Only the control bell goes: the current attempt's essential control is lost.
    const at=Number(s.sql.exec('SELECT seq FROM messages WHERE id=?',control).one().seq);
    s.sql.exec("UPDATE messages SET seq=seq+1000 WHERE seq<? AND job NOT LIKE '~%'",at); // keep the rest past the boundary
    W.markWorkLoss(s.sql,W.WORK_LOSS_PRUNE,at);
    assert.equal(state(s,open).state,'uncertain');
    assert.equal(s.sql.exec('SELECT role,attempt_id FROM work_message_losses WHERE message_id=?',control).one().attempt_id,init.ok.attemptId);
  }
  {
    const {s,open,elsewhere}=await lossFixture();
    W.markWorkLoss(s.sql,W.WORK_LOSS_ROOM,'p/other');
    assert.equal(state(s,elsewhere).history_incomplete,1);
    assert.equal(state(s,elsewhere).state,'uncertain');
    assert.deepEqual({...state(s,open)},{state:'assigned',history_incomplete:0,latest_attention:null});
  }
  {
    const {s,open,bound}=await lossFixture();
    assert.throws(()=>s.ctx.storage.transactionSync(()=>{
      W.markWorkLoss(s.sql,W.WORK_LOSS_ARCHIVE,seq);
      throw new Error('export again');
    }),/export again/);
    assert.deepEqual({...state(s,open)},{state:'assigned',history_incomplete:0,latest_attention:null});
    assert.equal(state(s,bound).state,'binding_pending');
    assert.equal(count(s,'work_message_losses'),0);
    assert.equal(s.sql.exec("SELECT delivery_blocked FROM work_bindings WHERE request_id='wbr-1'").one().delivery_blocked,0);
  }
  {
    const s=store();
    assert.throws(()=>W.markWorkLoss(s.sql,'1=1'),/prepared retention condition/);
  }
});

// MailService stand-in: the real readWork needs sql and callerKey('pc', keyId) only.
function leadKey(s,id,rooms){
  s.sql.exec("INSERT INTO agent_keys(id,label,rooms,hash,created_at,expires_at,kind) VALUES(?,?,?,'h',0,?,'lead')",id,'lead_'+id,JSON.stringify(rooms),Date.now()+3600e3);
}

test('work-summary and work-read: scope, ownership, run isolation, paging and missing history',async()=>{
  const s=store();
  const svc={sql:s.sql,dots:['dot']};
  leadKey(s,'leadaaaa1',['p/*']);
  leadKey(s,'leadbbbb2',['p/r']);
  leadKey(s,'leadcccc3',['q/*']);
  s.sql.exec("INSERT INTO lead_leases(key_id,subject,job,hash,created_at,expires_at) VALUES('leadbbbb2',?,'p/r','lh',0,?)",'b'.repeat(64),Date.now()+3600e3);
  const owner=run(s);
  const mine=run(s,{controller_kind:'lead',controller_id:'leadaaaa1',assignee_id:'w2'});
  const leased=run(s,{controller_kind:'lead',controller_id:'b'.repeat(64),assignee_id:'w3'});
  const o=await attempt(s,owner,{request:'req-sum-owner'});
  // Owner run record: instruction, a material, a worker question, the owner's answer, a result.
  const root=s.sql.exec('SELECT root_instruction_id AS id FROM work_runs WHERE run_id=?',owner).one().id;
  const material=msg(s,{to:'w1',kind:'NOTICE',body:'material'});
  s.sql.exec("INSERT INTO work_materials VALUES(?,?,'material',0)",owner,material);
  const question=msg(s,{principal:'local',from:'w1',to:'pc',kind:'QUESTION',replyTo:root,body:'q?'});
  s.sql.exec("INSERT INTO work_materials VALUES(?,?,'attention',0)",owner,question);
  msg(s,{principal:'local',from:'w1',to:'pc',kind:'REPORT',replyTo:root,body:'different branch'});
  const answer=msg(s,{to:'w1',kind:'ANSWER',replyTo:question,body:'a!'});
  const result=msg(s,{principal:'local',from:'w1',to:'pc',kind:'DONE',replyTo:root,body:'x'.repeat(3000)});
  s.sql.exec("UPDATE work_attempts SET answer_id=?,result_id=?,outcome='submitted' WHERE attempt_id=?",answer,result,o.ok.attemptId);
  s.sql.exec("UPDATE work_runs SET state='pending_review',latest_report_preview='p' WHERE run_id=?",owner);
  // Another run's worker reply in the same room must not leak into the owner run's record.
  const mineRoot=s.sql.exec('SELECT root_instruction_id AS id FROM work_runs WHERE run_id=?',mine).one().id;
  const foreign=msg(s,{principal:'local',from:'w2',to:'pc',kind:'REPORT',replyTo:mineRoot});

  const all=W.readWork(svc,'work-summary',{job:'p/r'});
  assert.deepEqual(all.ok.runs.map(r=>r.runId),[owner,mine,leased]);
  const ownerRow=all.ok.runs[0];
  assert.equal(ownerRow.acceptanceState,'pending_review');
  assert.equal(ownerRow.verificationState,'not_required');
  assert.equal(ownerRow.attemptNo,1);
  assert.equal(ownerRow.remainingRuns,2);
  assert.equal(all.ok.more,false);
  assert.deepEqual(W.readWork(svc,'work-summary',{job:'p/r'},'leadaaaa1').ok.runs.map(r=>r.runId),[owner,mine]);
  assert.deepEqual(W.readWork(svc,'work-summary',{job:'p/r'},'leadbbbb2').ok.runs.map(r=>r.runId),[owner,leased],'a lease sees runs under its session subject');
  assert.equal(W.readWork(svc,'work-summary',{job:'p/r'},'leadcccc3').error.message,'outside_scope');
  assert.equal(W.readWork(svc,'work-read',{job:'p/r',runId:mine},'leadbbbb2').error.message,'work_run_forbidden');
  assert.equal(W.readWork(svc,'work-read',{job:'p/other',runId:owner}).error.code,-32602,'a run is read through its own room');
  assert.equal(W.readWork(svc,'work-summary',{job:'~agent/x'}).error.code,-32602);
  assert.equal(W.readWork(svc,'work-assign',{job:'p/r'}).error.message,'unknown admin action','no write action is exposed');
  const page1=W.readWork(svc,'work-summary',{job:'p/r',limit:1});
  assert.equal(page1.ok.more,true);
  assert.deepEqual(W.readWork(svc,'work-summary',{job:'p/r',cursor:page1.ok.nextCursor,limit:5}).ok.runs.map(r=>r.runId),[mine,leased]);

  const rec=W.readWork(svc,'work-read',{job:'p/r',runId:owner},'leadaaaa1');
  assert.deepEqual(rec.ok.messages.map(m=>[m.id,m.role]),
    [[root,'instruction'],[material,'material'],[question,'attention'],[answer,'answer'],[result,'result']]);
  assert.equal(rec.ok.messages.find(m=>m.id===answer).provenance,'owner_answer');
  assert.ok(!rec.ok.messages.some(m=>m.id===foreign));
  assert.equal(rec.ok.incomplete,false);
  // A small byte budget pages without skipping.
  const small=W.readWork(svc,'work-read',{job:'p/r',runId:owner,maxBytes:2048});
  assert.equal(small.ok.more,true);
  const rest=W.readWork(svc,'work-read',{job:'p/r',runId:owner,afterSeq:small.ok.nextSeq});
  assert.deepEqual([...small.ok.messages,...rest.ok.messages].map(m=>m.id),rec.ok.messages.map(m=>m.id));
  assert.ok(small.ok.bytesUsed<=2048);

  // After an archive deletes mail up to the material, the record says so instead of failing.
  const upTo=Number(s.sql.exec('SELECT seq FROM messages WHERE id=?',material).one().seq);
  s.ctx.storage.transactionSync(()=>{
    W.markWorkLoss(s.sql,W.WORK_LOSS_ARCHIVE,upTo);
    s.sql.exec("DELETE FROM messages WHERE job NOT LIKE '~%' AND seq<=?",upTo);
  });
  const lost=W.readWork(svc,'work-read',{job:'p/r',runId:owner});
  assert.equal(lost.ok.incomplete,true);
  assert.deepEqual(lost.ok.missingMessageIds,[root,material].sort());
  assert.deepEqual(lost.ok.messages.map(m=>m.id),[question,answer,result]);
  const after=W.readWork(svc,'work-summary',{job:'p/r'}).ok.runs[0];
  assert.deepEqual([after.historyIncomplete,after.state],[true,'pending_review'],'a closed-for-review run is marked, not reopened');
  // A revoked lead key reads nothing.
  s.sql.exec("UPDATE agent_keys SET revoked_at=1 WHERE id='leadaaaa1'");
  assert.equal(W.readWork(svc,'work-summary',{job:'p/r'},'leadaaaa1').error.code,-32012);
});

test('work-summary verification state follows the latest receipt per check from trusted verifiers',async()=>{
  const s=store();
  const svc={sql:s.sql,dots:['dot']};
  const spec=JSON.stringify({v:1,specRef:'s1',localSpecDigest:H('1'),requiredCheckIds:['a','b'],trustedVerifierRefs:['v1']});
  const r=run(s,{host_id:'pc1',verify_mode:'required',spec_ref:'s1',spec_json:spec,spec_hash:H('5'),result_format:'files'});
  const a=await attempt(s,r,{request:'req-ver-1'});
  const result=msg(s,{principal:'local',from:'w1',to:'pc',kind:'DONE'});
  s.sql.exec('UPDATE work_attempts SET result_id=? WHERE attempt_id=?',result,a.ok.attemptId);
  const summary=()=>W.readWork(svc,'work-summary',{job:'p/r'}).ok.runs[0];
  assert.equal(summary().verificationState,'awaiting_submission');
  s.sql.exec(`INSERT INTO work_submissions(submission_id,run_id,attempt_id,result_id,host_id,snapshot_hash,request_digest,recorded_at)
    VALUES('sub-1',?,?,?,'pc1',?,?,0)`,r,a.ok.attemptId,result,H('6'),H('7'));
  let n=0;
  const ver=(check,no,verdict,{host='pc1',verifier='v1',covered=1}={})=>s.sql.exec(`INSERT INTO work_verifications(verification_id,host_id,verifier_ref,receipt_id,run_id,attempt_id,submission_id,snapshot_hash,spec_hash,check_id,check_no,verdict,reason_code,required_covered,out_of_scope_count,request_digest,recorded_at)
    VALUES(?,?,?,?,?,?,'sub-1',?,?,?,?,?,?,?,0,?,0)`,'wv_'+hex(++n),host,verifier,'rc'+n,r,a.ok.attemptId,H('6'),H('5'),check,no,verdict,
    verdict==='incomplete'?'missing':null,covered,H('8'));
  ver('a',1,'passed');
  assert.equal(summary().verificationState,'pending','B missing');
  ver('b',1,'passed',{covered:0});
  assert.equal(summary().verificationState,'pending','required scope not covered');
  ver('b',2,'passed');
  ver('b',3,'passed',{host:'pc2'});
  ver('a',2,'passed',{verifier:'v9'});
  assert.equal(summary().verificationState,'passed');
  ver('a',3,'failed');
  assert.equal(summary().verificationState,'failed','a later failure is not hidden by an older pass');
  assert.deepEqual(summary().checks.map(c=>[c.checkId,c.checkNo,c.verdict]),[['a',3,'failed'],['b',2,'passed']]);
});
