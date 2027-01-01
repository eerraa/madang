// Public MCP and HTTP routes against one disposable Worker, no database seeding.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fixture,env} from './server-fixture.mjs';
import {api} from './server-client.mjs';
import {historySession} from './history-fixture.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const sha=s=>createHash('sha256').update(s).digest('hex');
const token=()=>randomBytes(32).toString('base64url');
const hostId='desk';
async function setup(t){
  const f=await fixture();
  t.after(()=>f.cleanup());
  f.initDisposable(undefined,true);
  await f.start({test:true});
  const {root,call:web}=await historySession(f);
  const secret=token();
  async function post(path,body,key=secret,status=200){
    const response=await fetch(f.base+path,{method:'POST',headers:{'Content-Type':'application/json',
      Authorization:'Bearer '+key},body:JSON.stringify(body)});
    const text=await response.text();
    assert.equal(response.status,status,path+' '+text.slice(0,200));
    return JSON.parse(text);
  }
  const device=(path,body,status,key)=>post('/device/v1/'+path,body,key,status);
  const sync=fields=>device('sync',{hostId,...fields});
  const catalog={hostId,name:'Desktop',permission:'read',projects:[{id:'doc',name:'Docs'}],providers:[
    {id:'work',name:'Review',host:'codex',available:true,model:'default',effort:'medium',models:['default'],efforts:['medium']}]};
  await post('/console/admin',{op:'host',hostId,name:catalog.name,hash:sha(secret)},root);
  await sync({catalog});
  const {job}=await web('project',{hostId,projectId:'doc'});
  const assigneeId=(await sync()).rooms.find(r=>r.job===job).bindings[0].id;
  const admin=async(action,fields={},credential=root,subject)=>{
    const rpc=api(f,subject?{'Madang-Session':subject}:{});
    const r=await rpc.requestRpc(credential,'tools/call',{name:'mail_admin',arguments:{action,job,...fields}});
    const {result,error}=r.json();
    if(!result||error||result.isError)throw Error(error?.message??result?.content[0].text??('HTTP '+r.status+' '+r.text.slice(0,200)));
    return result.structuredContent;
  };
  const assign=fields=>admin('work-assign',{request:randomUUID(),assigneeKind:'console_pc',assigneeId,readOnly:true,
    body:'Review the supplied document',maxExternalRuns:3,deadlineAt:Date.now()+3600000,...fields});
  const claim=async()=> (await device('claim',{job,labels:[assigneeId]})).tasks;
  const report=(id,state,body,status)=>device('events',{job,id,state,body},status);
  return {web,device,sync,admin,assign,claim,report,job,assigneeId,client:f.client,host:{hostId,origin:f.base,token:secret}};
}

test('a room lease owns its run and receipts, another lead cannot inspect, withdraw or accept it',async t=>{
  const {admin,claim,report,assigneeId}=await setup(t);
  async function lease(){
    const subject=sha(token()),keyId=randomBytes(12).toString('hex'),credential='mdg_'+keyId+'_'+token();
    await admin('lead-lease',{subject,keyId,tokenHash:sha(credential)});
    return (action,fields)=>admin(action,fields,credential,subject);
  }
  const a=await lease(),b=await lease();
  const input={request:randomUUID(),assigneeKind:'console_pc',assigneeId,readOnly:true,
    body:'Review the supplied document',maxExternalRuns:2,deadlineAt:Date.now()+3600000};
  const {runId,attemptId}=await a('work-assign',input);
  assert.equal((await a('work-assign',input)).replayed,true);
  assert.equal((await a('work-summary')).runs[0].usedRuns,1);
  assert.equal((await admin('work-summary')).runs[0].controllerKind,'lead');
  assert.deepEqual((await b('work-summary')).runs,[]);
  await assert.rejects(b('work-read',{runId}),/work_run_forbidden/);
  await assert.rejects(b('work-withdraw',{runId,request:randomUUID()}),/work_run_forbidden/);
  const tasks=await claim();
  assert.equal(tasks.length,1);
  await report(tasks[0].id,'started');
  await report(tasks[0].id,'DONE','Reviewed.');
  const {resultId}=(await a('work-summary')).runs[0];
  const intent={runId,attemptId,resultId,request:randomUUID()};
  await assert.rejects(b('work-accept',intent),/work_run_forbidden/);
  await a('work-accept',intent);
  assert.equal((await admin('work-summary')).runs[0].acceptanceState,'accepted');
});

test('a controller replaces a file copy once, cancels the old acceptance query and keeps the original execution count',async t=>{
  const {device,sync,admin,assign,claim,report,client,job}=await setup(t);
  await sync({workRegistration:{v:1,grants:[],specs:[]}});
  const {runId,attemptId}=await assign({hostId,resultFormat:'files'});
  const [task]=await claim();
  await report(task.id,'started');
  await report(task.id,'DONE','Review ready.');
  const [{resultId}]=(await sync()).workResults;
  const target={runId,attemptId,resultId};
  const first={...target,hostId,submissionId:randomUUID(),expectedSubmissionId:null,snapshotHash:sha('same bytes')};
  await device('submissions',first,201);
  const pending=await admin('work-accept',{...target,request:randomUUID()});
  const {submissionId}=(await admin('work-summary')).runs[0];
  assert.equal(submissionId,first.submissionId);
  const command={...target,request:randomUUID(),expectedSubmissionId:submissionId};
  const replace=fields=>admin('work-replace-submission',{...command,...fields});
  await assert.rejects(replace({expectedSubmissionId:randomUUID()}),/stale_submission/);
  const cli=JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,'..','madang.mjs'),
    'work','replace-submission','--job',job,'--request',command.request,'--root'],{
    env:{...env,MADANG_HOME:client},input:JSON.stringify({...target,expectedSubmissionId:submissionId}),
    encoding:'utf8',windowsHide:true,timeout:30000}));
  assert.equal(cli.state,'submission_pending');
  assert.equal((await replace()).replayed,true);
  const [replacing]=(await admin('work-summary')).runs;
  assert.equal(replacing.submissionPending,true);
  assert.equal(replacing.verificationState,'awaiting_submission');
  await assert.rejects(admin('work-accept',{...target,request:randomUUID()}),/submission_snapshot_missing/);
  const {workResults,workDecisions}=await sync();
  assert.deepEqual(workResults,[{v:1,...target,expectedSubmissionId:submissionId}]);
  assert.equal(workDecisions[0].action,'cancelled');
  assert.equal(workDecisions[0].queryId,pending.queryId);
  const next={...first,expectedSubmissionId:submissionId,submissionId:randomUUID()};
  await device('submissions',next,201);
  await device('submissions',first);
  assert.deepEqual((await sync()).workResults,[]);
  const [current]=(await admin('work-summary')).runs;
  assert.equal(current.submissionId,next.submissionId);
  assert.equal(current.submissionPending,false);
  assert.equal(current.usedRuns,1);
  await assert.rejects(replace({request:randomUUID()}),/stale_submission/);
});

test('console saves a managed reply separately, resumes and accepts against the current task',async t=>{
  const {web,admin,assign,claim,report,job}=await setup(t);
  const r=await assign(), [first]=await claim();
  const original=(await web('room?job='+job)).messages.find(m=>m.id===r.instructionId);
  assert.equal(original.work.runId,r.runId);
  assert(!original.actions.includes('replace'));
  await report(first.id,'started');
  await report(first.id,'QUESTION','Which file?');
  const room=()=>web('room?job='+job);
  const action=async(op,relatedId,body,fields)=>{
    const page=await room();
    const a={job,op,requestId:randomUUID(),targetIds:[],body,relatedId,expectedRevision:page.revision,
      permission:page.permission,work:{runId:r.runId,...fields}};
    const {receipt}=await web('actions',a);
    assert.deepEqual((await web('actions',a)).receipt,receipt);
    return receipt.work;
  };
  const q=(await room()).messages.find(m=>m.kind==='QUESTION');
  const saved=await action('answer',q.id,'Review both files.');
  assert.equal(saved.woke,false);
  assert.deepEqual(await claim(),[]);
  const next=await action('resume',r.instructionId,'',{expectedPrevAttemptId:r.attemptId,answerId:saved.answerId});
  const [second]=await claim();
  assert.equal(second.attemptId,next.attemptId);
  assert.equal(second.instruction,r.instructionId);
  assert.equal(second.body,'Review both files.');
  await report(second.id,'started');
  await report(second.id,'DONE','Checked.');
  const done=(await room()).messages.find(m=>m.kind==='DONE');
  assert(done.actions.includes('accept'));
  assert.equal((await action('accept',done.id,'')).state,'accepted');
  const final=(await room()).messages.find(m=>m.id===done.id);
  assert.equal(final.state,'accepted');
  assert.deepEqual(final.actions,[]);
  assert.equal((await web('rooms')).rooms.find(r=>r.job===job).pendingAccepts,0);
  assert.equal((await admin('work-summary')).runs[0].usedRuns,2);
});

test('paired PC binding through DONE, verification, fresh acceptance proof and local settlement',async t=>{
  const {device,sync,admin,assign,claim,report}=await setup(t);
  await assert.rejects(assign({verification:{mode:'required'}}),/invalid_work_request/);
  assert.deepEqual((await admin('work-summary')).runs,[]);
  const spec={v:1,specRef:'lint',localSpecDigest:sha('lint'),requiredCheckIds:['syntax'],trustedVerifierRefs:['checker']};
  await sync({workRegistration:{v:1,grants:[{grantRef:'doc',label:'Docs'}],specs:[spec]}});
  const deadlineAt=Date.now()+3600000,limits={followUps:0,checks:1,reviews:0};
  const r=await assign({hostId,grantRef:'doc',limits,verifyMode:'required',resultFormat:'files',specRef:'lint',deadlineAt});
  assert.equal(r.state,'binding_pending');
  for(const relationKind of ['child','fork']){
    await assert.rejects(assign({parentRunId:r.runId,relationKind,deadlineAt}),/unsupported_relation/);
  }
  assert.deepEqual(await claim(),[]);
  const {runId,attemptId}=r, target={hostId,runId,attemptId};
  const [bind]=(await sync()).workBindings;
  const grantGenerationDigest=sha('generation');
  const ready={...target,requestId:bind.requestId,status:'binding_ready',grantGenerationDigest};
  await device('work-bindings',ready,403,token());
  await device('work-bindings',ready);
  await device('work-bindings',ready);
  const [task]=await claim();
  assert.equal(task.attemptId,attemptId);
  assert.deepEqual(await claim(),[]);
  await report(task.id,'started');
  await report(task.id,'DONE','Checked.');
  await report(task.id,'DONE','Checked.');
  const [result]=(await sync()).workResults;
  assert.equal(result.attemptId,attemptId);
  const {resultId}=result, submissionId=randomUUID(),snapshotHash=sha('copy'),specHash=bind.specHash;
  const snapshot={...target,submissionId,snapshotHash};
  const check={checkId:'syntax',checkNo:1,receiptId:randomUUID()};
  await device('verifications',{...snapshot,...check,specHash,verifierRef:'checker',revision:null,verdict:'passed',
    reasonCode:null,coverage:{requiredCovered:true,outOfScopeCount:1}},201);
  const submission={...snapshot,resultId,expectedSubmissionId:null};
  await device('submissions',submission,201);
  await device('submissions',submission);
  assert.deepEqual((await sync()).workResults,[]);
  const accept=queryId=>admin('work-accept',{runId,attemptId,resultId,submissionId,snapshotHash,request:randomUUID(),queryId});
  const {queryId,state}=await accept();
  assert.equal(state,'confirmation_pending');
  assert.equal((await sync()).workStateRequests[0].queryId,queryId);
  await device('work-state',{...target,queryId,grantGenerationDigest,grantLive:true,activeTaskCount:0,
    pendingApprovalCount:0,pendingCheckCount:0,exchangePending:false,remaining:{...limits,checks:0},deadlineAt,lastSeq:0,
    acceptanceProof:{matched:true,resultId,submissionId,snapshotHash,specHash,checks:[check]}});
  const accepted=await accept(queryId);
  assert.equal(accepted.state,'accepted');
  assert.equal(accepted.localSettlementPending,true);
  const {workBindings,workDecisions}=await sync();
  assert.equal(workBindings[0].acceptanceId,accepted.acceptanceId);
  assert.equal(workDecisions[0].decisionRef,accepted.acceptanceId);
  await device('work-bindings',{...ready,requestId:workBindings[0].requestId,status:'completed'});
  assert.equal((await admin('work-summary')).runs[0].localSettlementPending,false);
});

test('withdrawal fences a pending ready and owner records the exact missing event range',async t=>{
  const {device,sync,admin,assign,claim}=await setup(t);
  await sync({workRegistration:{v:1,grants:[{grantRef:'doc',label:'Docs'}],specs:[]}});
  const {runId,attemptId}=await assign({hostId,grantRef:'doc',limits:{followUps:0,checks:0,reviews:0}});
  const [bind]=(await sync()).workBindings;
  const loss={request:randomUUID(),runId,attemptId,firstSeq:2,lastSeq:3};
  await assert.rejects(admin('work-record-loss',loss),/withdraw_first/);
  await admin('work-withdraw',{runId,request:randomUUID()});
  assert.equal((await sync()).workBindings[0].op,'revoke');
  await device('work-bindings',{hostId,runId,attemptId,requestId:bind.requestId,status:'binding_ready',
    grantGenerationDigest:sha('generation')},409);
  assert.deepEqual(await claim(),[]);
  const receipt=await admin('work-record-loss',loss);
  assert.equal(receipt.historyIncomplete,true);
  assert.equal((await admin('work-record-loss',loss)).lossId,receipt.lossId);
  await assert.rejects(admin('work-record-loss',{...loss,lastSeq:4}),/request_conflict/);
  const [run]=(await admin('work-summary')).runs;
  assert.equal(run.historyIncomplete,true);
  assert.equal(run.state,'withdrawn');
});

const ilson=process.env.MADANG_TEST_ILSON_ROOT;
test('real Worker, host transport, Ilson CLI and verifier pipe settle one required check',
  {skip:!ilson || process.platform!=='win32',timeout:180000},async t=>{
    const {host,sync,admin,assign,claim,report}=await setup(t);
    const installation=resolve(ilson);
    const load=file=>import(pathToFileURL(join(installation,file)).href);
    const {engine}=await load('test/engine/fixture.ts');
    const {openDatabase}=await load('src/state.ts');
    const {initHostVerifier}=await load('src/verifier.ts');
    const {enroll}=await import('../host/work-register.mjs');
    const {openRelay}=await import('../host/work-relay.mjs');
    const f=await engine(t,{},{},false,Date.now);
    assert.equal(process.env.ILSON_HOME,f.home);
    const author=await f.connect();
    await author.add('writer');
    const db=openDatabase();
    let verifier;
    try{
      verifier=initHostVerifier(db,{label:'work-flow',folders:[f.project],commands:'all',verifierAgent:'review'});
    }finally{db.close();}
    const dir=join(f.root,'madang');
    mkdirSync(dir);
    writeFileSync(join(dir,'host.json'),JSON.stringify(host));
    const reg=await enroll(dir,{enabled:true,origin:host.origin,hostId,installation,grants:[
      {connection:author.connection,workerAgent:'writer',mode:'mcp',label:'Docs',verifyMode:'required',
        verifierConnection:verifier.verifierConnection,verifierAgent:'review',source:{root:f.project,files:['test.txt']},
        requiredCheckIds:['syntax'],checks:[{checkId:'syntax',check:{program:process.execPath,
          args:['-e','require("fs").readFileSync("test.txt")'],track:['test.txt'],timeoutSeconds:20}}]}]});
    const log=[],responses=[];
    const options={host,namespace:dir,signal:AbortSignal.timeout(150000),file:join(dir,'rooms','managed-host.json'),log:m=>log.push(m),
      fetch:async(url,opts)=>{
        const res=await fetch(url,opts),body=await res.clone().json();
        responses.push([url.pathname,res.status,body.status??body.error]);
        return res;
      }};
    async function cycle(){
      const relay=openRelay(options);
      try{relay.sync(await sync({workRegistration:relay.registration()}));}
      finally{await relay.close();}
    }
    await cycle();
    const r=await assign({hostId,grantRef:reg.grants[0].grantRef,verifyMode:'required',
      specRef:reg.specs[0].specRef,limits:{followUps:0,checks:1,reviews:0},resultFormat:'files'});
    const trace=()=>JSON.stringify({responses,log});
    await cycle();
    const [task]=await claim();
    assert.equal(task?.attemptId,r.attemptId,trace());
    await report(task.id,'started');
    await report(task.id,'DONE','Review complete');
    const {resultId}=(await sync()).workResults[0];
    for(let n=0;n<8 && !responses.some(([p])=>p.endsWith('/verifications'));n++){
      await cycle();
      await delay(100);
    }
    assert.ok(responses.some(([p,s])=>p.endsWith('/verifications')&&s===201),trace());
    const accept=queryId=>admin('work-accept',{request:randomUUID(),runId:r.runId,attemptId:r.attemptId,resultId,queryId});
    const pending=await accept();
    assert.equal(pending.state,'confirmation_pending');
    await cycle();
    assert.equal((await accept(pending.queryId)).state,'accepted',trace());
    await cycle();
    assert.equal((await admin('work-summary')).runs[0].localSettlementPending,false,trace());
  });
