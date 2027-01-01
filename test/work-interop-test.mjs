// Server-side v1. Exercise the real P2 DDL, request wrapper and SQL in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {build} from 'esbuild';

const bundle=await build({stdin:{resolveDir:join(import.meta.dirname,'..','src'),loader:'ts',contents:`
  export {CORE_SCHEMA} from './storage/schema';
  export {DOT_SCHEMA} from './storage/dot-schema';
  export {WORK_SCHEMA,WORK_INTEROP_SCHEMA} from './storage/work-schema';
  export * from './work/store';
  export * from './work/interop';
  export {canonical} from './mail/core';`},bundle:true,write:false,platform:'node',format:'esm'});
const W=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text+'\n//# sourceURL=work-interop-fixture.mjs').toString('base64'));
const hex=s=>createHash('sha256').update(s).digest('hex');
const spec={v:1,specRef:'s1',localSpecDigest:'d5d935e412e742d8a01c119390d09875e2671d5d00ffa1af4dc47c94d35772e6',
  requiredCheckIds:['A','B'],trustedVerifierRefs:['v1']};
const hostId='pc1',job='project/m1',token=hex('pc1'),grant=hex('generation');
const registration={v:1,grants:[{grantRef:'g1',label:'Worker'}],specs:[spec]};
const snap=hex('snapshot'),limits={followUps:2,checks:8,reviews:1};
const bound={job,hostId,grantRef:'g1',limits,resultFormat:'files',verifyMode:'required',specRef:'s1'};
const onlyCopy={job,hostId,resultFormat:'files'};
const bare={job};
const ok=r=>{assert.ok(r.ok,JSON.stringify(r));return r.ok};
const failure=(r,message)=>assert.equal(r.error?.message,message,JSON.stringify(r));

function fixture(input=bound,reg=registration) {
  const db=new DatabaseSync(':memory:');
  const sql={exec(query,...params){
    const st=db.prepare(query);
    const rows=st.columns().length?st.all(...params):[];
    const rowsWritten=st.columns().length?0:st.run(...params).changes;
    return {rowsWritten,toArray:()=>rows,[Symbol.iterator]:()=>rows[Symbol.iterator]()};
  }};
  const one=(q,...args)=>db.prepare(q).get(...args);
  const storage={transactionSync(fn){
    db.exec('BEGIN');
    try {const r=fn();db.exec('COMMIT');return r}
    catch(e){db.exec('ROLLBACK');throw e}
  }};
  const service={sql,ctx:{storage}};
  db.exec(W.CORE_SCHEMA+W.DOT_SCHEMA+W.WORK_SCHEMA+W.WORK_INTEROP_SCHEMA+`
    CREATE TABLE console_hosts(host_id TEXT PRIMARY KEY,hash TEXT UNIQUE);
    CREATE TABLE console_rooms(job TEXT PRIMARY KEY,device TEXT);
    CREATE TABLE console_room_projects(job TEXT PRIMARY KEY,host_id TEXT,active INTEGER);
    CREATE TABLE sent(id INTEGER PRIMARY KEY,attempt_id TEXT);
    INSERT INTO rooms(job,state,created_at) VALUES('project/m1','open',0);
    INSERT INTO console_room_projects VALUES('project/m1','pc1',1);
    INSERT INTO console_rooms VALUES('project/m1','device');
    INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at) VALUES
      ('m1','project/m1','pc','pc','worker','INSTRUCTION','Start','start','x',5,0),
      ('m2','project/m1','local','worker','pc','DONE','한글'||char(13)||char(10),'done','x',8,0);`);
  sql.exec("INSERT INTO console_hosts VALUES('pc1',?),('pc2',?)",token,hex('pc2'));
  const sync=(value,id=hostId,now=Date.now())=>storage.transactionSync(()=>W.syncWork(sql,id,value,now));
  sync(reg);sync(reg,'pc2');
  const now=Date.now(),deadlineAt=now+3600_000,runId=W.newWorkId('wr_');
  const settings=W.validateWorkRegistration(sql,input,now);
  const {specHash}=settings;
  const request=(action,input,fn,controllerId='owner')=>W.workRequest(storage,sql,{action,controllerId,requestId:input.request,
    inputHash:hex(W.canonical(input))},fn);
  const assign={...input,request:randomUUID()};
  const {attemptId}=ok(request('work-assign',assign,at=>{
    const {hostId,grantRef,specRef,specJson,verifyMode,resultFormat,limits:l}=settings;
    sql.exec(`INSERT INTO work_runs(run_id,job,root_instruction_id,controller_kind,controller_id,assignee_kind,assignee_id,
      host_id,grant_ref,result_format,spec_ref,spec_json,spec_hash,verify_mode,limit_follow_ups,limit_checks,limit_reviews,
      max_external_runs,deadline_at,state,created_at,updated_at) VALUES(?,?,'m1','owner','owner','local_agent','worker',
      ?,?,?,?,?,?,?,?,?,?,3,?,'assigned',?,?)`,runId,job,hostId,grantRef,resultFormat,specRef,specJson,specHash,
    verifyMode,l?.followUps??null,l?.checks??null,l?.reviews??null,deadlineAt,at,at);
    const next=W.beginAttempt(sql,at,{runId,controllerId:'owner',requestId:assign.request,expectedPrevAttemptId:null,cause:'initial'});
    W.queueWorkBinding(sql,runId,next.attemptId,at);
    return {ok:next};
  }));
  const target={runId,attemptId};
  function deliver(id,a) {
    assert.equal(id,runId);
    sql.exec('INSERT INTO sent(attempt_id) VALUES(?)',a);
    return {ok:{opId:a}};
  }
  const post=async (path,body,status=200,auth=token,callback=deliver)=>{
    const response=await W.workDevice(service,'/device/v1/'+path,{hostId,...body},auth,callback);
    const value=await response.json();
    assert.equal(response.status,status,path+' '+JSON.stringify(value));
    assert.equal(value.ok,status<400);
    if(status===429)assert.ok(+response.headers.get('Retry-After')>0);
    return value;
  };
  const ready=(b=sync().workBindings[0])=>({runId:b.runId,attemptId:b.attemptId,
    requestId:b.requestId,status:'binding_ready',grantGenerationDigest:grant});
  const bind=()=>post('work-bindings',ready());
  const done=()=>{
    sql.exec("UPDATE work_attempts SET outcome='submitted',attribution='verified_local',result_id='m2',result_body_hash=? WHERE attempt_id=?",
      hex('한글\r\n'),attemptId);
    sql.exec("UPDATE work_runs SET state='pending_review' WHERE run_id=?",runId);
    W.requestWorkResult(sql,runId,attemptId,Date.now());
  };
  const sub={...target,resultId:'m2',submissionId:'sub1',expectedSubmissionId:null,snapshotHash:snap};
  const verify=(id='A',no=1,changes={})=>({...target,submissionId:'sub1',snapshotHash:snap,receiptId:hex(id+no),
    verifierRef:'v1',specHash,checkId:id,checkNo:no,revision:null,verdict:'passed',reasonCode:null,
    coverage:{requiredCovered:true,outOfScopeCount:1},...changes});
  const accept=(extra={},controller='owner')=>{
    const input={job,...target,resultId:'m2',request:randomUUID(),...extra};
    return request('work-accept',input,at=>W.acceptWork(sql,input,controller,at),controller);
  };
  const state=(queryId,changes={})=>({...target,queryId,grantGenerationDigest:input.grantRef?grant:null,
    grantLive:input.grantRef?true:null,activeTaskCount:0,pendingApprovalCount:0,pendingCheckCount:0,exchangePending:false,
    remaining:input.grantRef?{...limits,checks:0}:null,deadlineAt,lastSeq:0,acceptanceProof:{resultId:'m2',
      submissionId:input.resultFormat==='files'?'sub1':null,snapshotHash:input.resultFormat==='files'?snap:null,specHash,
      checks:(reg.specs[0]?.requiredCheckIds??[]).filter(()=>specHash).map(checkId=>({checkId,checkNo:1,receiptId:hex(checkId+'1')})),
      matched:true},...changes});
  const count=table=>one('SELECT COUNT(*) AS n FROM '+table).n;
  return {db,sql,one,count,sync,post,ready,bind,done,accept,state,sub,verify,target,deadlineAt,request,storage};
}
async function submitted() {
  const f=fixture();
  await f.bind();
  f.done();
  await f.post('verifications',f.verify(),201);
  await f.post('submissions',f.sub,201);
  await f.post('verifications',f.verify('B'),201);
  return f;
}

test('v1 SHA-256 canonical vectors, UTF-8 and padding boundaries',()=>{
  for(const s of ['', 'abc', '한글\r\n',...Array.from({length:120},(_,i)=>'a'.repeat(i)),'a'.repeat(16384)])
    assert.equal(W.workBodyHash(s),hex(s));
  const manifest=[{kind:'file',path:'a.txt',sha256:hex('A\r\n'),size:3},{kind:'file',path:'café.txt',sha256:hex('abc'),size:3}];
  assert.equal(W.workBodyHash(W.canonical(manifest)),'eb9440d07e026f58eb2e55737d5fdc6e3f3e3150ab3e1c4366ad4ccd50b112eb');
  const local=[{build:null,check:{args:['--check','a.txt'],cwd:'.',produces:[],program:'node',timeoutSeconds:30,track:['a.txt']},checkId:'lint'}];
  assert.equal(W.workBodyHash(W.canonical(local)),spec.localSpecDigest);
  assert.equal(W.workBodyHash(W.canonical({...spec,requiredCheckIds:['lint']})),'be3df54dedceab73a34ddeff539fff37411a0dda0a3b17de604f2c236ec13c3e');
});

test('only a registered host owning the room can bind, first ready atomically delivers once',async()=>{
  const f=fixture(), b=f.sync().workBindings[0], ready=f.ready(b);
  assert.equal(f.count('sent'),0);
  assert.deepEqual(f.sync().workBindings,[b]);
  assert.deepEqual(f.sync(undefined,'pc2').workBindings,[]);
  await f.post('work-bindings',ready,403,hex('pc2'));
  await f.post('work-bindings',{...ready,hostId:'pc2'},403,hex('pc2'));
  f.db.exec('UPDATE console_room_projects SET active=0');
  await f.post('work-bindings',ready,403);
  f.db.exec('UPDATE console_room_projects SET active=1');
  await f.post('work-bindings',ready,409,token,()=>{
    f.db.exec("INSERT INTO sent(attempt_id) VALUES('rollback')");
    return {error:{code:-32009,message:'no_delivery'}};
  });
  assert.equal(f.count('sent'),0);
  assert.equal(f.one('SELECT grant_generation_digest d FROM work_runs').d,null);
  const first=await f.post('work-bindings',ready);
  assert.deepEqual(await f.post('work-bindings',ready),first);
  await f.post('work-bindings',{...ready,grantGenerationDigest:hex('new')},409);
  assert.equal(f.count('sent'),1);
  assert.equal(f.sync().workBindings.length,0);
  f.sql.exec('UPDATE console_hosts SET hash=? WHERE host_id=?',hex('rotated'),hostId);
  f.sync(registration);
  await f.post('work-bindings',ready,403,hex('rotated'));
});

test('registration, rights and budget limits, withdrawal fences a pending ready',async()=>{
  const f=fixture();
  for(const extra of [{grantRef:'other'},{relationKind:'fork'},{relationKind:'child'},{limits:{...limits,checks:1}},
    {limits:{...limits,reviews:2}},{specRef:'bad'},{specHash:snap},{verifyMode:'optional'},{grantRef:null},{resultFormat:'text'}])
    assert.throws(()=>W.validateWorkRegistration(f.sql,{...bound,...extra},Date.now()));
  for(const extra of [{trustedVerifierRefs:[]},{requiredCheckIds:['b','a']},{requiredCheckIds:['a','a']},{path:'bad'}])
    assert.throws(()=>f.sync({...registration,specs:[{...spec,...extra}]}));
  const ready=f.ready();
  W.revokeWork(f.sql,f.target.runId,f.target.attemptId,Date.now());
  f.db.exec("UPDATE work_runs SET state='withdrawn'");
  await f.post('work-bindings',ready,409);
  const revoke=f.sync().workBindings[0];
  assert.equal(revoke.op,'revoke');
  await f.post('work-bindings',{...ready,requestId:revoke.requestId,status:'revoked'});
  assert.equal(f.count('sent'),0);
  assert.equal(f.sync().workBindings.length,0);
});

test('8 allowlisted envelopes, 1/3/2/3, replay, collision, approval pairing and no execution',async()=>{
  const f=fixture();
  await f.bind();
  const approvalRef='0000000000000001';
  const events=[
    ['approval_requested',{approvalRef,toolClass:'command',reason:'command',expiresAt:f.deadlineAt}],
    ['approval_resolved',{approvalRef,outcome:'approved'}],
    ['decision_needed',{reasonCode:'ambiguous_scope'}],
    ['review_candidate',{submissionId:'sub1',receiptId:hex('A1'),specHash:hex(W.canonical(spec)),snapshotHash:snap}],
    ['follow_up_recommended',{reasonCode:'verification_failed',remainingFollowUps:1}],
    ['blocked',{reasonCode:'permission_denied',retryable:true}],
    ['budget_exhausted',{dimension:'checks',remaining:0,effectiveDeadline:f.deadlineAt}],
    ['execution_interrupted',{reasonCode:'transport_error',uncertain:true}],
  ].map(([kind,payload],i)=>({v:1,...f.target,eventId:'evt_'+i,seq:i+1,kind,payload}));
  const send=(event,code=201)=>f.post('work-events',{event},code);
  for(const e of events) await send({...e,payload:{...e.payload,log:'secret'}},400);
  await send({...events[0],kind:'verification_receipt'},400);
  await send({...events[1],seq:1},400);
  await send(events[0]);
  assert.equal((await send(events[2],409)).expectedSeq,2);
  assert.equal(f.count('work_events'),1);
  await send(events[1]);
  assert.equal(f.one('SELECT event_gap n FROM work_runs').n,1);
  for(const e of events.slice(2))await send(e);
  assert.equal(f.one('SELECT event_gap n FROM work_runs').n,0);
  assert.equal((await send(events[7],200)).status,'duplicate');
  for(const e of [{...events[0],eventId:'evt_other'},{...events[1],seq:9},{...events[0],payload:{...events[0].payload,reason:'outside'}}])
    assert.equal((await send(e,409)).status,'event_conflict');
  assert.equal(f.count('work_event_conflicts'),4);
  assert.equal(f.count('work_events'),8);
  assert.equal(f.one('SELECT event_conflict n FROM work_runs').n,1);
  assert.equal(f.count('sent'),1);
});

test('receipts before and after submission, duplicate, scope, newer failure and stale pass',async()=>{
  const f=fixture();
  await f.bind();
  await f.post('submissions',f.sub,409);
  await f.post('verifications',f.verify(),409);
  f.done();
  assert.deepEqual(f.sync().workResults,[{v:1,...f.target,resultId:'m2',expectedSubmissionId:null}]);
  assert.deepEqual(f.sync().workResults,f.sync().workResults);
  await f.post('verifications',f.verify('A',1,{verifierRef:'alien'}),403);
  await f.post('verifications',f.verify('A',1,{specHash:hex('wrong')}),409);
  const a=await f.post('verifications',f.verify(),201);
  assert.deepEqual(await f.post('verifications',f.verify()),a);
  await f.post('verifications',f.verify('A',1,{receiptId:hex('different')}),409);
  await f.post('submissions',{...f.sub,snapshotHash:hex('wrong')},409);
  await f.post('submissions',f.sub,201);
  await f.post('submissions',f.sub);
  assert.equal(f.sync().workResults.length,0);
  assert.equal(f.count('work_submissions'),1);
  failure(f.accept(),'verification_missing');
  await f.post('verifications',f.verify('B',1,{coverage:{requiredCovered:false,outOfScopeCount:0}}),201);
  failure(f.accept(),'required_scope_missing');
  await f.post('verifications',f.verify('B',2),201);
  const q=ok(f.accept()).queryId;
  await f.post('verifications',f.verify('A',2,{verdict:'failed'}),201);
  assert.equal(f.sync().workDecisions.find(d=>d.queryId===q).action,'cancelled');
  await f.post('verifications',f.verify());
  failure(f.accept(),'verification_mismatch');
  await f.post('verifications',f.verify('A',9),409);
  assert.equal(f.count('work_acceptances'),0);
});

test('server-ordered replacement, late registration replay and stale confirmation never restore old snapshot',async()=>{
  const f=await submitted();
  const q=ok(f.accept()).queryId;
  await f.post('work-state',f.state(q));
  const next={...f.sub,submissionId:'sub2',expectedSubmissionId:'sub1'};
  await f.post('submissions',next,409);
  W.requestWorkResult(f.sql,f.target.runId,f.target.attemptId,Date.now(),'sub1');
  assert.equal(f.sync().workResults[0].expectedSubmissionId,'sub1');
  assert.equal(f.sync().workDecisions[0].action,'cancelled');
  await f.post('submissions',next,201);
  await f.post('submissions',f.sub);
  assert.equal(f.one('SELECT result_submission_id id FROM work_attempts').id,'sub2');
  assert.equal((await f.post('work-state',f.state(q))).status,'cancelled');
  failure(f.accept({queryId:q}),'verification_missing');
  assert.equal(f.count('work_acceptances'),0);
});

for(const first of ['cancel','accept'])test('host cancellation race: '+first+' wins once, including after retries',async()=>{
  const f=await submitted();
  const queryId=ok(f.accept()).queryId, cancel={...f.target,queryId,status:'cancelled'}, state=f.state(queryId);
  assert.equal(f.sync().workStateRequests[0].queryId,queryId);
  await f.post('work-state',state);
  await f.post('work-state',state);
  await f.post('work-state',cancel,403,hex('pc2'));
  const request=randomUUID();
  if(first==='cancel'){
    assert.equal((await f.post('work-state',cancel)).status,'cancelled');
    failure(f.accept({queryId,request}),'confirmation_required');
    assert.equal((await f.post('work-state',state)).status,'cancelled');
    assert.equal((await f.post('work-state',cancel)).status,'cancelled');
    assert.equal(f.count('work_acceptances'),0);
    return;
  }
  const receipt=ok(f.accept({queryId,request}));
  assert.equal(receipt.state,'accepted');
  assert.equal(receipt.disclosures.length,2);
  assert.equal(ok(f.accept({queryId,request})).replayed,true);
  for(const c of [cancel,cancel,state])assert.equal((await f.post('work-state',c)).status,'accepted');
  assert.equal(f.count('work_acceptances'),1);
  assert.equal(f.count('work_acceptance_checks'),2);
  assert.equal(f.one('SELECT local_settlement_pending n FROM work_acceptances').n,1);
  const {workBindings:[b],workDecisions:[d]}=f.sync();
  assert.equal(b.acceptanceId,receipt.acceptanceId);
  assert.equal(d.decisionRef,b.acceptanceId);
  assert.deepEqual(d.acceptanceProof,state.acceptanceProof);
  await f.post('work-bindings',{...f.ready(b),status:'completed'});
  assert.equal(f.sync().workDecisions.length,0);
  assert.equal(f.one('SELECT local_settlement_pending n FROM work_acceptances').n,0);
  assert.equal(f.db.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('cancel before reply, server expiry, reassigned verifier, unconfirmed and mismatched proofs',async()=>{
  const f=await submitted();
  let queryId=ok(f.accept()).queryId;
  await f.post('work-state',{...f.target,queryId,status:'cancelled'});
  assert.equal((await f.post('work-state',f.state(queryId))).status,'cancelled');
  queryId=ok(f.accept()).queryId;
  const expired=f.sync(undefined,hostId,Date.now()+130000);
  assert.equal(expired.workDecisions[0].queryId,queryId);
  assert.equal((await f.post('work-state',f.state(queryId))).status,'cancelled');
  queryId=ok(f.accept()).queryId;
  const s=f.state(queryId);
  s.acceptanceProof.checks[0].checkNo=2;
  await f.post('work-state',s);
  failure(f.accept({queryId}),'verification_mismatch');
  await f.post('work-state',{...f.target,queryId,status:'cancelled'});
  queryId=ok(f.accept()).queryId;
  await f.post('work-state',f.state(queryId));
  f.sync({...registration,specs:[]});
  failure(f.accept({queryId}),'verifier_not_designated');
  assert.equal(f.count('work_acceptances'),0);
});

test('standalone text binds current original UTF-8 bytes and requires independent attribution',()=>{
  const f=fixture(bare);
  f.done();
  f.db.exec("UPDATE work_attempts SET attribution='unknown'");
  failure(f.accept(),'attribution_confirmation_required');
  failure(f.accept({confirmIndependentEvidence:true},'not-an-owner'),'accept_forbidden');
  f.db.exec("UPDATE messages SET body='changed' WHERE id='m2'");
  failure(f.accept({confirmIndependentEvidence:true}),'stale_result');
  f.db.exec("UPDATE messages SET body='한글'||char(13)||char(10) WHERE id='m2'");
  const accepted=ok(f.accept({confirmIndependentEvidence:true}));
  assert.equal(accepted.resultBodyHash,hex('한글\r\n'));
  assert.equal(f.count('work_state_queries'),0);
  assert.equal(f.count('work_decisions'),0);
});

test('copy-only host must use null grant fields and acknowledge a durable completion decision',async()=>{
  const f=fixture(onlyCopy);
  f.done();
  await f.post('submissions',f.sub,201);
  const queryId=ok(f.accept()).queryId;
  await f.post('work-state',f.state(queryId,{grantLive:true}),400);
  await f.post('work-state',f.state(queryId));
  ok(f.accept({queryId}));
  assert.equal(f.sync().workBindings.length,0);
  assert.equal(f.sync().workDecisions[0].action,'accepted');
  await f.post('work-state',{...f.target,queryId,status:'completed'});
  assert.equal(f.sync().workDecisions.length,0);
});

test('optional verification skipped is distinct from required; pending checks cancel',async()=>{
  const f=fixture({...bound,verifyMode:'optional'},{...registration,specs:[{...spec,requiredCheckIds:[]}]});
  await f.bind();f.done();
  await f.post('submissions',f.sub,201);
  let queryId=ok(f.accept()).queryId;
  assert.equal((await f.post('work-state',f.state(queryId,{pendingCheckCount:1}))).status,'cancelled');
  queryId=ok(f.accept()).queryId;
  await f.post('work-state',f.state(queryId));
  assert.equal(ok(f.accept({queryId})).optionalChecksSkipped,true);
});

test('separate authenticated host rate limit with Retry-After',async()=>{
  const f=fixture();
  f.sql.exec('INSERT INTO work_host_limits VALUES(?,?,?)',hostId,Date.now()+60000,W.WORK_DEVICE_LIMIT);
  await f.post('work-bindings',f.ready(),429);
  assert.equal(f.count('work_events'),0);
  assert.equal(f.count('sent'),0);
});

async function pendingRebind(){
  const f=fixture();
  await f.bind();
  f.db.exec("UPDATE work_runs SET state='uncertain'; UPDATE work_attempts SET outcome='uncertain',external_stop_state='confirmed_stopped'");
  const resume=(queryId)=>{
    const input={job,runId:f.target.runId,expectedPrevAttemptId:f.target.attemptId,request:randomUUID(),mode:'confirmed',queryId};
    return f.request('work-resume',input,now=>{
      const ready=W.prepareWorkResume(f.sql,input,'owner',now);
      if(!('decisionRef' in ready))return {ok:ready};
      const next=W.beginAttempt(f.sql,now,{runId:f.target.runId,controllerId:'owner',requestId:input.request,
        expectedPrevAttemptId:f.target.attemptId,cause:'confirmed_resume',
        resume:{reason:'interruption_cleared',explicitAck:false,decisionRef:ready.decisionRef}});
      W.queueWorkBinding(f.sql,next.runId,next.attemptId,now);
      return {ok:next};
    });
  };
  const queryId=ok(resume()).queryId;
  assert.equal(f.one('SELECT used_external_runs n FROM work_runs').n,1);
  failure(resume(queryId),'confirmation_required');
  const s=f.state(queryId,{acceptanceProof:null});
  await f.post('work-state',s);
  const next=ok(resume(queryId));
  assert.equal(f.one('SELECT used_external_runs n FROM work_runs').n,2);
  failure(resume(queryId),'generation_conflict');
  const {workDecisions:[d],workBindings:[b]}=f.sync();
  assert.equal(b.op,'rebind');
  assert.equal(d.attemptId,f.target.attemptId);
  assert.equal(d.decisionRef,b.resume.decisionRef);
  assert.equal(b.expectedAttemptId,f.target.attemptId);
  assert.equal(next.attemptId,b.attemptId);
  return {f,b,queryId};
}

test('failed rebind retires the prior binding once even on response replay',async()=>{
  const {f,b}=await pendingRebind();
  const failure={...f.ready(b),status:'binding_failed',reasonCode:'invalid_transition'};
  await f.post('work-bindings',failure);
  await f.post('work-bindings',failure);
  const {workBindings,workDecisions}=f.sync();
  assert.deepEqual(workDecisions,[]);
  assert.equal(workBindings.length,1);
  assert.equal(workBindings[0].op,'revoke');
  assert.equal(workBindings[0].attemptId,b.attemptId);
  assert.equal(f.count('sent'),1);
  const revoked={...f.ready(workBindings[0]),status:'revoked'};
  await f.post('work-bindings',revoked);
  await f.post('work-bindings',failure);
  assert.deepEqual(f.sync().workBindings,[]);
  assert.equal(f.one('SELECT state FROM work_runs').state,'failed');
});

test('resume consumes a live query once and rebind keeps the first generation digest; stale events are audit-only',async()=>{
  const {f,b,queryId}=await pendingRebind();
  await f.post('work-bindings',{...f.ready(b),grantGenerationDigest:hex('other')},409);
  assert.equal(f.count('sent'),1);
  await f.post('work-bindings',f.ready(b));
  assert.equal(f.count('sent'),2);
  assert.deepEqual(f.sync().workDecisions,[]);
  const event={v:1,...f.target,eventId:'evt_old',seq:5,kind:'blocked',payload:{reasonCode:'grant_revoked',retryable:false}};
  assert.equal((await f.post('work-events',{event})).status,'stale_attempt');
  assert.equal(f.one('SELECT event_gap+event_conflict n FROM work_runs').n,0);
  assert.equal(f.one('SELECT latest_attention a FROM work_runs').a,null);
  assert.equal(f.one('SELECT stale_attempt n FROM work_events').n,1);
  await f.post('work-state',{...f.target,queryId,status:'cancelled'},409);
  assert.deepEqual(f.sync().workDecisions,[]);
});

test('loss, failure, or expired ready cannot dispatch',async()=>{
  for(const reason of ['history','deadline','failure']){
    const f=fixture(),ready=f.ready();
    if(reason==='failure'){
      const failed={...ready,status:'binding_failed',reasonCode:'grant_revoked',grantGenerationDigest:null};
      await f.post('work-bindings',failed);
      await f.post('work-bindings',failed);
    }else if(reason==='deadline')f.db.exec('UPDATE work_runs SET deadline_at=0');
    else W.markWorkLoss(f.sql,W.WORK_LOSS_ROOM,job);
    await f.post('work-bindings',ready,409);
    assert.equal(f.count('sent'),0);
  }
});

test('revoked lead or stopped grant before first ready cannot launch the worker',async()=>{
  for(const stop of ['lease','grant']){
    const f=fixture(),ready=f.ready();
    if(stop==='lease'){
      f.db.exec(`INSERT INTO work_requests SELECT 'expired',request_id,action,input_hash,status,receipt_json,created_at,committed_at
        FROM work_requests; UPDATE work_attempts SET controller_id='expired'`);
    }else{
      const event={...f.target,v:1,eventId:'evt_stop',seq:1,kind:'execution_interrupted',payload:{reasonCode:'grant_stopped',uncertain:true}};
      await f.post('work-events',{event},201);
    }
    await f.post('work-bindings',ready,409);
    assert.equal(f.count('sent'),0);
  }
});

test('a single replacement inherits a ceiling after confirmed revoke, without replenishing checks',async()=>{
  const f=await submitted();
  f.sync({...registration,grants:[...registration.grants,{grantRef:'g2',label:'Next'}]});
  const validate=(extra={})=>W.validateWorkRegistration(f.sql,{...bound,relationKind:'replacement',
    parentRunId:f.target.runId,grantRef:'g2',deadlineAt:f.deadlineAt,limits:{...limits,checks:6},...extra},Date.now());
  W.revokeWork(f.sql,f.target.runId,f.target.attemptId,Date.now());
  f.db.exec("UPDATE work_runs SET state='withdrawn'");
  assert.throws(()=>validate());
  const b=f.sync().workBindings[0];
  await f.post('work-bindings',{...f.ready(b),status:'revoked'});
  assert.throws(()=>validate({limits}));
  assert.throws(()=>validate({deadlineAt:f.deadlineAt+1}));
  assert.throws(()=>validate({grantRef:'g1'}));
  assert.equal(validate().limits.checks,6);
  const child=()=>f.sql.exec(`INSERT INTO work_runs(run_id,job,root_instruction_id,parent_run_id,relation_kind,
    controller_kind,controller_id,assignee_kind,assignee_id,host_id,grant_ref,verify_mode,max_external_runs,
    deadline_at,state,created_at,updated_at,limit_checks,limit_reviews,limit_follow_ups)
    VALUES(?,?,'m1',?,'replacement','owner','owner','local_agent','w2','pc1','g2','none',2,?,'assigned',0,0,6,1,2)`,
  W.newWorkId('wr_'),job,f.target.runId,f.deadlineAt);
  child();
  assert.throws(()=>validate());
  assert.throws(child,/UNIQUE/);
});

test('no stale confirmation after verifier loss, event advance, or inflated remaining checks',async()=>{
  const f=await submitted();
  let queryId=ok(f.accept()).queryId;
  assert.equal((await f.post('work-state',f.state(queryId,{remaining:limits}))).status,'cancelled');
  queryId=ok(f.accept()).queryId;
  await f.post('work-state',f.state(queryId));
  f.sync({...registration,specs:[]});
  f.sync(registration);
  failure(f.accept({queryId}),'confirmation_required');
  queryId=ok(f.accept()).queryId;
  await f.post('work-state',f.state(queryId));
  const event={...f.target,v:1,eventId:'evt_change',seq:1,kind:'blocked',payload:{reasonCode:'verifier_unavailable',retryable:true}};
  await f.post('work-events',{event},201);
  failure(f.accept({queryId}),'stale_confirmation');
  assert.equal(f.sync().workDecisions.find(d=>d.queryId===queryId).action,'cancelled');
  assert.equal(f.count('work_acceptances'),0);
});

test('work-state detects an outbox tail lost without a later event and requires contiguous replay',async()=>{
  const f=await submitted();
  const {queryId}=ok(f.accept());
  assert.equal((await f.post('work-state',f.state(queryId,{lastSeq:2}))).status,'cancelled');
  failure(f.accept(),'event_reconciliation_required');
  for(const seq of [1,2]){
    await f.post('work-events',{event:{...f.target,v:1,eventId:'evt_'+seq,seq,
      kind:'decision_needed',payload:{reasonCode:'ambiguous_scope'}}},201);
    assert.equal(f.one('SELECT event_gap n FROM work_runs').n,2-seq);
  }
  const fresh=ok(f.accept()).queryId;
  await f.post('work-state',f.state(fresh,{lastSeq:2}));
  assert.equal(ok(f.accept({queryId:fresh})).state,'accepted');
});

function deleteRoom(f){
  f.storage.transactionSync(()=>{
    if(f.one('SELECT state FROM work_runs').state!=='accepted'){
      W.revokeWork(f.sql,f.target.runId,f.target.attemptId,Date.now());
      f.db.exec("UPDATE work_attempts SET outcome='withdrawn'; UPDATE work_runs SET state='withdrawn'");
    }
    W.markWorkLoss(f.sql,W.WORK_LOSS_ROOM,job);
    f.db.exec(`UPDATE work_runs SET room_deleted=1;
      DELETE FROM console_room_projects; DELETE FROM rooms; DELETE FROM console_rooms; DELETE FROM messages;`);
  });
}

test('deleted project: pinned host alone receives revoke and cancelled, with ACKs but no new evidence or launch',async()=>{
  const f=await submitted();
  const {queryId}=ok(f.accept());
  await f.post('work-state',f.state(queryId));
  deleteRoom(f);
  assert.throws(()=>W.validateWorkRegistration(f.sql,bound,Date.now()));
  const sync=f.sync();
  assert.deepEqual(f.sync(),sync);
  assert.equal(sync.workResults.length+sync.workStateRequests.length,0);
  assert.deepEqual(sync.workBindings.map(x=>x.op),['revoke']);
  assert.deepEqual(sync.workDecisions.map(x=>[x.action,x.queryId]),[['cancelled',queryId]]);
  const other=f.sync(undefined,'pc2');
  assert.equal(other.workBindings.length+other.workDecisions.length,0);
  const revoke={...f.ready(sync.workBindings[0]),status:'revoked'};
  const cancel={...f.target,queryId,status:'cancelled'};
  await f.post('work-bindings',{...revoke,hostId:'pc2'},403,hex('pc2'));
  await f.post('work-state',{...cancel,hostId:'pc2'},403,hex('pc2'));
  await f.post('work-bindings',f.ready(sync.workBindings[0]),403);
  await f.post('work-bindings',{...revoke,status:'binding_failed',reasonCode:'grant_revoked'},403);
  await f.post('work-state',f.state(queryId),403);
  await f.post('submissions',f.sub,403);
  await f.post('verifications',f.verify('A',2),403);
  await f.post('work-events',{event:{...f.target,v:1,eventId:'evt_late',seq:1,kind:'decision_needed',
    payload:{reasonCode:'missing_check_spec'}}},403);
  assert.equal((await f.post('work-state',cancel)).status,'cancelled');
  assert.equal((await f.post('work-bindings',revoke)).status,'revoked');
  assert.equal(f.sync().workBindings.length+f.sync().workDecisions.length,0);
  assert.equal(f.count('sent'),1);
  assert.equal(f.count('work_acceptances'),0);
});

test('deleted room: accepted decision survives for managed and copy-only settlement',async()=>{
  for(const managed of [true,false]){
    const f=managed?await submitted():fixture(onlyCopy);
    if(!managed){f.done();await f.post('submissions',f.sub,201)}
    const {queryId}=ok(f.accept());
    await f.post('work-state',f.state(queryId));
    const {acceptanceId}=ok(f.accept({queryId}));
    deleteRoom(f);
    const sync=f.sync();
    assert.deepEqual(sync.workDecisions.map(d=>d.decisionRef),[acceptanceId]);
    if(managed){
      assert.equal(sync.workBindings[0].op,'accepted');
      await f.post('work-bindings',{...f.ready(sync.workBindings[0]),status:'completed'});
    }else{
      assert.equal(sync.workBindings.length,0);
      await f.post('work-state',{...f.target,queryId,status:'completed'});
    }
    assert.equal(f.one('SELECT local_settlement_pending n FROM work_acceptances').n,0);
    assert.equal(f.sync().workDecisions.length+f.sync().workBindings.length,0);
  }
});

test('deleted room: re-enrolling the same host ID with a new credential cannot settle an old command',async()=>{
  const f=fixture(),late=f.ready();
  deleteRoom(f);
  await f.post('work-bindings',late,403);
  assert.equal(f.count('sent'),0);
  const revoke={...f.ready(),status:'revoked'};
  f.sql.exec('UPDATE console_hosts SET hash=? WHERE host_id=?',hex('rotated'),hostId);
  assert.deepEqual(f.sync(registration).workBindings,[]);
  await f.post('work-bindings',revoke,403,hex('rotated'));
  assert.equal(f.one("SELECT status FROM work_bindings WHERE op='revoke'").status,'pending');
});
