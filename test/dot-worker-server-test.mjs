// Disposable Worker/OAuth integration. No live provider calls.
import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdirSync} from 'node:fs';
import {listen} from '../host/main.mjs';
import {saveJSON} from '../host/platform.mjs';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './server-fixture.mjs';
import {api,authorizeAt} from './server-client.mjs';
import {historySession} from './history-fixture.mjs';
import {codeOf,scoped,withAccess} from './dot-call-fixture.mjs';
import {projectRoom} from './dot-fixture.mjs';
import {DIRECT_CONTROL,DIRECT_GUIDE} from '../src/dot/direct.mts';
import {parseAgentResult,parseTaskScope,DOT_WORKER_ID,DOT_ROOT_ID,DOT_TASK_NAME,DOT_WORKER_EFFORTS,DOT_WORKER_MODELS} from '../src/dot/workers.mts';

const hash=s=>createHash('sha256').update(s).digest('hex');
const subject=hash('controller');
const dot='dot',job='project/alpha';
const request=()=>randomUUID();
const answer=(kind,replyTo,fields={})=>({kind,replyTo,body:kind,to:'pc',clientRequestId:request(),
  ...(kind==='DONE'&&{strictDone:true}),...fields});
const refusal=async(promise,error)=>{
  try {await promise;} catch(e) {
    const body=JSON.parse(e.message);
    assert.equal(body.error,error);
    return body;
  }
  assert.fail('expected '+error);
};

async function setup(t){
  const f=await fixture();
  t.after(()=>f.cleanup());
  f.initDisposable();
  await f.start({test:true});
  const {PC_KEY:root,OWNER_PASSPHRASE:pass}=JSON.parse(readFileSync(join(f.home,'secrets.json')));
  const {send,requestRpc}=api(f,{'Madang-Session':subject});
  const uri='http://127.0.0.1:9999/cb';
  const {client_id}=(await send('/oauth/register',JSON.stringify({client_name:'test',redirect_uris:[uri],
    token_endpoint_auth_method:'none'}),{'Content-Type':'application/json'})).json();
  const login=label=>authorizeAt(f.base)(send,client_id,uri,pass,label);
  const cloud=await login(dot);
  const call=withAccess(async(key,name,args)=>{
    const res=await requestRpc(key,'tools/call',{name,arguments:args});
    assert.equal(res.status,200,name);
    const {result,error}=res.json();
    if(error)throw Error(error.message);
    if(result.isError)throw Error(result.content[0].text);
    return result.structuredContent;
  });
  const admin=(action,args={},key=root)=>call(key,'mail_admin',{action,...args});
  const status=(args={})=>call(root,'mail_status',args);
  const role=async role=>admin('dot-role',{role,dot,roleRevision:(await status()).dots.find(d=>d.label===dot).roleRevision});
  await role('workers');
  await admin('dot-look',{dot,look:'off'});
  const lease=async room=>{
    await admin('room-register',{job:room});
    const keyId=randomBytes(12).toString('hex'),token='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
    await admin('lead-lease',{subject,job:room,keyId,tokenHash:hash(token)});
    const lead=(action,fields)=>admin('dot-worker-'+action,{job:room,request:request(),...fields},token);
    lead.token=token;
    lead.work=(action,fields)=>admin('work-'+action,{job:room,...fields},token);
    return lead;
  };
  const lead=await lease(job);
  // Another lead session. Its lease key is bound to its own session, so its calls carry that session id.
  const leaseAs=async(room,who)=>{
    const keyId=randomBytes(12).toString('hex'),token='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
    await admin('lead-lease',{subject:who,job:room,keyId,tokenHash:hash(token)});
    const rpc=api(f,{'Madang-Session':who}).requestRpc;
    return async(action,fields)=>{
      const res=await rpc(token,'tools/call',{name:'mail_admin',arguments:{action:'dot-worker-'+action,job:room,request:request(),...fields}});
      assert.equal(res.status,200);
      const {result,error}=res.json();
      if(error)throw Error(error.message);
      if(result.isError)throw Error(result.content[0].text);
      return result.structuredContent;
    };
  };
  // What an agent gets for the code in its control. Only before that agent's first read, wait or send.
  const opened=async(d,key=cloud)=>(await call(key,'mail_status',{access:codeOf(d)})).agent;
  const mail=(room,args,key=cloud)=>call(key,'mail_send',{job:room,...args});
  const read=(label=dot,fields={},key=cloud)=>call(key,'mail_read',{for:label,...fields});
  const list=(fields={})=>admin('dot-worker-list',{subject,includeRetired:true,includeTurns:true,...fields});
  const get=async worker=>(await list({worker})).workers[0];
  const any=async worker=>(await admin('dot-worker-list',{worker,includeRetired:true})).workers[0];
  const claim=async (room,id,phase,fromLabel=dot,key=cloud)=>{
    const msg=(await read(fromLabel,{job:room},key)).messages.find(m=>m.id===id);
    assert.equal(msg?.provenance,'owner_instruction');
    const {dotAgent:d}=msg;
    assert.equal(d.v,1);assert.equal(d.phase,phase);assert.equal(d.control,id);
    const ack=answer('ACK',id,{fromLabel,clientRequestId:'ACK-'+id});
    assert.equal((await mail(room,ack,key)).duplicate,false);
    assert.equal((await mail(room,ack,key)).duplicate,true);
    const report=(fields,body='DONE')=>mail(room,answer('DONE',id,{fromLabel,clientRequestId:'DONE-'+id,body,
      agentResult:{v:1,phase,root:d.root,control:id,...fields}}),key);
    return {d,report};
  };
  const spawn=(fields={})=>lead('spawn',{dot,workers:[{effort:'max',count:1}],apply:true,...fields});
  const control=(o,phase,key=cloud)=>claim('~agent/'+o.rootId,o.controlId,phase,dot,key);
  const admit=async (o,model='gpt-6.2-astra',key=cloud)=>{
    const spawn=await control(o,'spawn',key),{d}=spawn;
    assert.deepEqual(Object.keys(d.args).sort(),['fork_turns','message','model','reasoning_effort','task_name']);
    assert.equal(d.args.fork_turns,'none');assert.match(d.args.task_name,DOT_TASK_NAME);
    assert.equal(d.args.model,model);
    assert.equal(d.expectedPath,'/root/'+d.args.task_name);
    assert.equal(d.worker,o.workerId);assert.match(d.worker,DOT_WORKER_ID);assert.equal(d.root,o.rootId);
    assert(!d.args.message.includes('\n'));
    return {...spawn,confirm:()=>spawn.report({worker:d.worker,path:d.expectedPath,status:'spawned'})};
  };
  // A worker started without a task, which has said that it is there.
  const ready=async(fields={})=>{
    const {workers:[worker],operations:[o]}=await spawn(fields);
    await (await admit(o)).confirm();
    await mail('~agent/'+o.rootId,answer('REPORT',o.controlId,{fromLabel:worker.id,clientRequestId:'READY-'+o.controlId,
      body:'READY '+o.controlId+' '+worker.id}));
    return worker;
  };
  const dispatch=async o=>{
    const {d,report}=await control(o,'dispatch');
    assert.deepEqual(Object.keys(d.args).sort(),['message','target']);
    assert.equal(d.args.target,(await get(o.workerId)).path);
    assert.equal(d.task,o.taskId);assert(!d.args.message.includes('\n'));
    await report({worker:o.workerId,task:o.taskId,status:'sent'});
  };
  const child=(o,kind='DONE',extra={})=>mail(job,answer(kind,o.taskId,{fromLabel:o.workerId,
    clientRequestId:kind+'-'+o.controlId,...extra}));
  return {f,root,cloud,call,admin,role,status,login,lead,lease,mail,read,get,any,list,spawn,ready,
    claim,control,admit,dispatch,child,leaseAs,opened,keyOf:id=>call.keys.get(id)};
}


test('a control declined without an ACK ends at once, and nothing else is accepted without one',async t=>{
  const {admin,mail,ready,spawn,lead}=await setup(t);
  const seen=async worker=>(await admin('dot-worker-list',{worker,includeRetired:true,includeReasons:true})).workers[0];
  // What the Dot says in the control's room, straight after reading the control.
  const say=(o,phase,fields)=>mail('~agent/'+o.rootId,answer('DONE',o.controlId,{clientRequestId:'DONE-'+o.controlId+'-'+fields.status,
    body:'The guide allows no such call.',agentResult:{v:1,phase,root:o.rootId,control:o.controlId,worker:o.workerId,...fields}}));
  const {workers:[first],operations:[start]}=await spawn();
  await refusal(say(start,'spawn',{status:'spawned',path:first.path}),'agent_claim_required');
  await refusal(say(start,'spawn',{status:'unknown'}),'agent_claim_required');
  await say(start,'spawn',{status:'rejected'});
  const declined=await seen(first.id);
  assert.deepEqual([declined.state,declined.retireReason,declined.declineReason],['retired','spawn_failed','The guide allows no such call.']);
  // The reason is material: a list shows it only when asked.
  assert(!('declineReason' in (await admin('dot-worker-list',{worker:first.id,includeRetired:true})).workers[0]));
  const w=await ready(),task=(await lead('send',{worker:w.id,body:'one'})).operations[0];
  await refusal(say(task,'dispatch',{task:task.taskId,status:'sent'}),'agent_claim_required');
  await say(task,'dispatch',{task:task.taskId,status:'rejected'});
  const kept=await seen(w.id);
  assert.deepEqual([kept.state,kept.declineReason],['idle','The guide allows no such call.']);
  // It is over: neither a late ACK nor a second report changes it.
  await refusal(mail('~agent/'+task.rootId,answer('ACK',task.controlId)),'agent_control_inactive');
  assert.equal((await lead('send',{worker:w.id,body:'two'})).operations[0].outcome,'queued');
});

test('a start that Madang could not carry to its end leaves no control and no worker',async t=>{
  const {admin,spawn,read,list}=await setup(t);
  for(const [principal,error] of [['cloud','quota_insufficient_for_reservation'],['pc','worker_limit']]){
    await admin('dev-carry',{principal,label:principal==='cloud'?dot:'pc',ageHours:2,bytes:20*1024*1024});
    await refusal(spawn(),error);
    assert.deepEqual((await list()).workers,[]);
    assert.deepEqual((await read()).messages,[]);
  }
});

test('managed Dot work stores an answer without waking, resumes once and needs evidence to accept',async t=>{
  const {f,cloud,admin,ready,dispatch,child,read}=await setup(t);
  await subscribeDot(t,f,cloud);
  const w=await ready();
  const input={job,request:request(),assigneeKind:'dot_worker',assigneeId:w.id,body:'review',readOnly:true,
    deadlineAt:Date.now()+3600000,maxExternalRuns:2};
  const first=await admin('work-assign',input),runId=first.runId;
  const op=r=>({...r,workerId:w.id,rootId:w.rootId,taskId:first.instructionId});
  assert.equal(first.attemptNo,1);
  assert.equal(first.remainingRuns,1);
  assert.equal((await admin('work-assign',input)).replayed,true);
  await refusal(admin('work-assign',{...input,body:'changed'}),'request_conflict');
  // Whoever sent a request can look up what became of it.
  const lookup=id=>admin('work-request',{job,request:id}),found=await lookup(input.request);
  assert.deepEqual([found.status,found.action,found.receipt.runId],['committed','work-assign',runId]);
  assert.equal((await lookup(request())).status,'absent');
  await dispatch(op(first));
  const q=await child(op(first),'QUESTION');
  const save={job,runId,request:request(),replyTo:q.id,body:'check the whole file'};
  const saved=await admin('work-answer',save);
  assert.equal(saved.woke,false);
  assert.equal(saved.budgetCharged,0);
  assert.equal((await admin('work-answer',save)).answerId,saved.answerId);
  assert.equal((await read(w.id,{job})).messages.some(m=>m.id===saved.answerId),false);
  const resume={job,runId,request:request(),expectedPrevAttemptId:first.attemptId,answerId:saved.answerId};
  await refusal(admin('work-resume',{...resume,mode:'confirmed'}),'resume_evidence_missing');
  const again={...resume,mode:'explicit',acknowledgeDuplicateRisk:true,reason:'read only, no effects'};
  const next=await admin('work-resume',again);
  assert.equal(next.attemptNo,2);
  assert.equal(next.remainingRuns,0);
  assert.equal((await admin('work-resume',again)).attemptId,next.attemptId);
  await refusal(admin('work-resume',{...again,request:request()}),'generation_conflict');
  await dispatch(op(next));
  assert.equal((await read(w.id,{job})).messages.filter(m=>m.id===saved.answerId).length,1);
  const done=await child(op(next));
  const accept={job,runId,request:request(),attemptId:next.attemptId,resultId:done.id};
  await refusal(admin('work-accept',accept),'attribution_confirmation_required');
  assert.equal((await admin('room-close',{job})).closed,false);
  const accepted=await admin('work-accept',{...accept,confirmIndependentEvidence:true});
  assert.equal(accepted.state,'accepted');
  assert.equal((await admin('work-summary',{job})).runs[0].acceptanceId,accepted.acceptanceId);
  assert.equal((await admin('room-close',{job})).closed,true);
});

test('strict phase contract and list_agents wire mapping',()=>{
  assert.deepEqual(DOT_WORKER_EFFORTS,['low','medium','high','xhigh','max','ultra']);
  assert.deepEqual(DOT_WORKER_MODELS,['gpt-6.2-astra','gpt-6.2-sol']);
  const base={v:1,phase:'check',root:'dr'+'0'.repeat(24),control:'m1'};
  const agents=[{agent_name:'/root',agent_status:'running'},{agent_name:'/root/worker',agent_status:{completed:'private'}},
    {agent_name:'/root/worker/child',agent_status:'other'},{agent_name:'/root/worker/child/deeper',agent_status:'running'}].map(({agent_name:path,agent_status:s})=>({
      path,status:s==='running'?s:s?.completed?'completed':'unknown'}));
  assert.deepEqual(parseAgentResult({...base,agents}),{ok:{...base,agents}});
  const worker='dw'+'0'.repeat(24);
  assert('ok' in parseAgentResult({...base,phase:'spawn',worker,status:'spawned',path:'/root/max_1_x'}));
  assert('ok' in parseAgentResult({...base,phase:'spawn',worker,status:'rejected'}));
  for(const item of [{agents,task:'m2'},{agents,extra:null},{agents,target:null},{agents:[...agents,...agents]},
      {agents:[{path:'/root/a-b',status:'running'}]},{agents:[{...agents[0],text:'secret'}]},
      {phase:'spawn',worker,status:'spawned'},{phase:'spawn',worker,status:'spawned',path:'/root'},
      {phase:'spawn',worker,status:'rejected',path:'/root/x'},{phase:'spawn',worker:'ds'+'0'.repeat(24),status:'rejected'},
      {phase:'wake',target:worker,status:'sent'}])
    assert('error' in parseAgentResult({...base,...item}));
});

const SCOPE='MADANG-SCOPE-V1: ';
test('a task scope is exactly one bounded, control-free first line',()=>{
  const ok=(body,scope)=>assert.equal(parseTaskScope(body),scope,JSON.stringify(body));
  ok(SCOPE+'folders: a/b; task: review; stop: any write\nsecret',
    'folders: a/b; task: review; stop: any write');
  ok(SCOPE+'  crlf scope  \r\nsecret','crlf scope');
  ok(SCOPE+'only line\n','only line');
  ok(SCOPE+'a'.repeat(512)+'\n','a'.repeat(512));
  ok(SCOPE+'가'.repeat(170)+'ab\n','가'.repeat(170)+'ab');
  for(const body of [undefined,'','plain task\nbody',SCOPE+'no newline',SCOPE+'\nbody',SCOPE+'   \r\nbody',
      'madang-scope-v1: lower\nbody','MADANG-SCOPE-V1:no space\nbody',' '+SCOPE+'lead space\nbody','intro\n'+SCOPE+'late\nbody',
      SCOPE+'a'.repeat(513)+'\n',SCOPE+'가'.repeat(171)+'\n',SCOPE+'tab\there\n',SCOPE+'bare\rcr\nbody',
      SCOPE+'cr\r\r\nbody',SCOPE+'line\u2028sep\n',SCOPE+'para\u2029sep\n',SCOPE+'c1\u0085x\n',SCOPE+'del\u007fx\n',
      SCOPE+'nul\u0000x\n',SCOPE+'lone\ud800x\n'])
    ok(body,null);
});

test('ordinary spawn and dispatch show the Dot the scope and a code, never the task, and keep the original scope',async t=>{
  const {lead,spawn,admit,control,child,read,opened}=await setup(t);
  const scope='folders: D:/work/"a" \\ only; task: review README; stop: any write elsewhere';
  const secret='SECRET-LINE do not leak';
  const brief=SCOPE+scope+'\r\n'+secret;
  const {workers:[w],operations:[o]}=await spawn({brief});
  const {d,confirm}=await admit(o);
  const quoted='Disclosed scope '+JSON.stringify(scope)+' (MADANG-SCOPE-V1)';
  // Everything the Dot reads about this control, and what it must not show.
  const hidden=(c,...texts)=>{
    const shown=JSON.stringify(c.d);
    for(const text of [w.job,'DONE-','mail_read','mail_send',...texts])assert(!shown.includes(text),text);
    assert(!c.d.args.message.includes(w.id));
  };
  assert(d.args.message.startsWith('Madang worker. '+'Disclosed scope '));
  assert(d.args.message.includes(quoted));
  for(const text of ['not a grant of authority','No further delegation or settings changes. Reading public web pages is allowed',
      'Replying with your Madang result and using tools you are already allowed remain permitted'])
    assert(d.args.message.includes(text),text);
  hidden({d},secret);
  assert.equal(d.args.message.split(o.taskId).length,1);
  // The child learns its task and procedure from Madang. The text itself stays in its inbox.
  const own=await opened(d);
  assert.deepEqual([own.for,own.job,own.control,own.task],[w.id,job,o.controlId,o.taskId]);
  // How to act on the scope is for the child alone.
  for(const text of ['Act only if the owner instruction you read yourself is valid','If it is missing or differs, do not act and send BLOCKED'])
    assert(own.brief.includes(text) && !d.args.message.includes(text),text);
  assert(own.brief.includes(quoted) && own.brief.includes('DONE-'+o.controlId) && !own.brief.includes(secret));
  await confirm();
  // The worker still reads the original, including the private lines, from its own inbox.
  assert.equal((await read(w.id,{job})).messages.find(m=>m.id===o.taskId).body,brief);
  // A scope in an answer never replaces the original one.
  const q=await child(o,'QUESTION');
  const tampered=SCOPE+'everything, all folders\nANSWER-SECRET';
  const next=(await lead('send',{worker:w.id,body:tampered,answerTo:q.id})).operations[0];
  const a=await control(next,'dispatch');
  assert(!('answer' in a.d));
  hidden(a,'ANSWER-SECRET','everything, all folders');
  assert(a.d.args.message.includes(next.answerId) && a.d.args.message.includes(quoted));
  assert.equal(a.d.args.message.split('Disclosed scope ').length,2);
  const resumed=await opened(a.d);
  assert(resumed.brief.includes(o.taskId+' and answer '+next.answerId) && resumed.brief.includes(quoted));
  assert(!resumed.brief.includes('ANSWER-SECRET'));
  assert(!a.d.args.message.includes('\n'));
  await a.report({worker:w.id,task:o.taskId,status:'sent'});
  await child(next);
  const cases=[
    [SCOPE+'crlf dispatch\r\nPRIVATE-A','crlf dispatch'],
    [SCOPE+'line\u2028break\nPRIVATE-B',null],
    ['no scope at all\nPRIVATE-C',null],
    [SCOPE+'missing newline PRIVATE-D',null],
    [SCOPE+'가'.repeat(171)+'\nPRIVATE-E',null],
    [SCOPE+'tab\tinside\nPRIVATE-F',null],
    ['first line\n'+SCOPE+'second line\nPRIVATE-G',null]];
  for(const [body,expected] of cases){
    // A Dot has to refuse a task that discloses nothing, so the server queues none.
    if(!expected){await refusal(lead('send',{worker:w.id,body,unscoped:true}),'task_scope_required');continue;}
    const op=(await lead('send',{worker:w.id,body})).operations[0];
    const c=await control(op,'dispatch');
    const message=c.d.args.message;
    assert(!message.includes('\n'));
    hidden(c,'PRIVATE-');
    assert(message.includes('Disclosed scope '+JSON.stringify(expected)+' '),body);
    await c.report({worker:w.id,task:op.taskId,status:'sent'});
    await child(op);
  }
});

test('managed Dot work discloses only the scope line of its instruction and a READY spawn its own fixed scope',async t=>{
  const {f,cloud,admin,ready:idle,claim,spawn,admit,opened}=await setup(t);
  await subscribeDot(t,f,cloud);
  const ready=await spawn();
  const r=await admit(ready.operations[0]);
  assert(r.d.args.message.startsWith('Madang worker, start only. '));
  const first=(await opened(r.d)).brief;
  assert(first.includes('READY-'+ready.operations[0].controlId));
  assert(r.d.args.message.includes('Disclosed scope "Start only. '));
  assert(!/MADANG-SCOPE-V1|Disclosed scope/.test(first));
  const w=await idle();
  await refusal(admin('work-assign',{job,request:request(),assigneeKind:'dot_worker',assigneeId:w.id,body:'MANAGED-SECRET',readOnly:true,
    deadlineAt:Date.now()+3600000,maxExternalRuns:1,unscoped:true}),'task_scope_required');
  const body=SCOPE+'managed scope\nMANAGED-SECRET';
  const work=await admin('work-assign',{job,request:request(),assigneeKind:'dot_worker',assigneeId:w.id,body,readOnly:true,
    deadlineAt:Date.now()+3600000,maxExternalRuns:1});
  const c=await claim('~agent/'+w.rootId,work.controlId,'dispatch');
  assert.equal(c.d.task,work.instructionId);
  for(const text of [c.d.args.message,(await opened(c.d)).brief]){
    assert(text.includes('Disclosed scope "managed scope" (MADANG-SCOPE-V1)'));
    assert(!text.includes('MANAGED-SECRET'));
  }
});

test('a first start: preview, explicit model, child task, early strict completion, isolation and history',async t=>{
  const {f,root,cloud,call,admin,status,mail,read,get,spawn,admit,child,login,list,opened}=await setup(t);
  assert.deepEqual((await status()).protocols,{dotWorkers:4,dotLook:1});
  assert.deepEqual((await call(cloud,'mail_status',{})).protocols,{dotWorkers:4});
  const {guide}=await call(cloud,'mail_status',{guide:'dot-workers'});
  assert.equal(guide,DIRECT_GUIDE);
  assert(guide.includes('direct mode'));
  assert.deepEqual((await list()).workers,[]);
  const args={brief:'private brief',request:request()};
  const preview=await spawn({...args,apply:false});
  assert.deepEqual(Object.keys(preview).sort(),['bindingHash','dot','liveCount','next','preview','request','room','workers']);
  assert.deepEqual([preview.room.job,preview.room.state,preview.room.lead],[preview.room.job,'open','you']);
  assert.equal(preview.liveCount,0);assert.equal(preview.next,'apply');
  assert.deepEqual(preview.workers,[{model:'gpt-6.2-astra',effort:'max',count:1}]);
  assert.deepEqual((await list()).workers,[]);
  await assert.rejects(spawn({...args,expectedBindingHash:'bad'}),/binding_drift/);
  const applied=await spawn({...args,expectedBindingHash:preview.bindingHash});
  const {workers:[w],operations:[o]}=applied;
  assert.deepEqual(applied.workers,[w]);assert.deepEqual(applied.operations,[o]);
  assert.equal((await spawn(args)).workers[0].id,w.id);
  await assert.rejects(spawn({...args,brief:'changed'}),/request_conflict/);
  assert.equal(w.state,'busy');
  assert.deepEqual(w.model,{requested:'gpt-6.2-astra'});
  assert.deepEqual(w.effort,{requested:'max'});
  assert.match(w.rootId,DOT_ROOT_ID);assert.equal(w.alias,'max-1');
  assert.match(w.path,/^\/root\/max_1_[0-9a-f]{24}$/);
  for(const field of ['seedPath','taskName','opId','inheritedFrom'])assert(!(field in w));
  assert.equal(o.rootId,w.rootId);assert(!('wakeId' in o));
  assert.equal((await admin('room-close',{job})).closed,false);
  const room='~agent/'+w.rootId;
  const [bell]=(await read(dot,{job:room})).messages;
  assert.deepEqual([bell.id,bell.body],[o.controlId,DIRECT_CONTROL]);
  await assert.rejects(read(w.rootId,{job:room}),/invalid job|agent_inactive/);
  const {d,confirm}=await admit(o);
  assert(!JSON.stringify(d).includes(args.brief));
  assert((await opened(d)).brief.includes('DONE-'+o.controlId));
  assert.equal(d.args.reasoning_effort,'max');
  await mail(job,{kind:'NOTICE',to:'all',clientRequestId:request(),body:'broadcast'},root);
  assert.deepEqual((await read(w.id,{job})).messages.map(m=>m.id),[o.taskId]);
  for(const fields of [{job,view:'room'},{job,view:'handover'},{job:room},{job:'other'},{}])await assert.rejects(read(w.id,fields));
  await assert.rejects(read(w.id,{job},await login('dot2')));
  await assert.rejects(child(o,'DONE',{strictDone:false}));
  const done=await child(o);
  assert.equal((await get(w.id)).state,'busy');
  assert(!(await read('pc',{job},root)).messages.some(m=>m.id===done.id));
  await confirm();
  // Carried out, the control leaves the Dot's view.
  assert.deepEqual((await read(dot,{job:room})).messages,[]);
  assert.equal((await get(w.id)).state,'idle');
  assert.equal((await status({job,instructions:[o.taskId]})).instructions[0].done.id,done.id);
  const h=await historySession(f),history=await h.call('history-room?job='+job);
  const hw=history.dotWorkers.find(x=>x.path===w.path);
  assert.equal(hw.tasksInRoom,1);assert.equal(hw.path,w.path);
  assert.deepEqual(hw.model,{requested:'gpt-6.2-astra'});
  assert.doesNotMatch(JSON.stringify(history.dotWorkers),/seed|inherited/i);
  assert.equal(history.messages.find(m=>m.id===done.id).dotWorker.envelopeVerified,true);
  assert.equal((await admin('room-close',{job})).closed,true);
  assert.equal((await get(w.id)).state,'retired');
});

async function restartMailbox(f,prepare){
  await f.stop();
  if(prepare){
    const storage=join(f.home,'storage');
    let found=false;
    for(const file of readdirSync(storage,{recursive:true}).filter(n=>n.endsWith('.sqlite'))){
      const db=new DatabaseSync(join(storage,file));
      try{
        if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='dot_agents'").get())continue;
        found=true;
        prepare(db);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      }finally{db.close();}
    }
    assert(found);
  }
  await f.start({test:true});
}

test('maintenance survives restart and an acknowledged control cannot be claimed twice',async t=>{
  const {f,admin,lead,ready,control,child,get,mail}=await setup(t);
  const w=await ready();
  const maintenance=paused=>admin('dot-worker-maintenance',{paused});
  await assert.rejects(lead('maintenance',{paused:true}),/root key/);
  const {operations:[o]}=await lead('send',{worker:w.id,body:'queued'});
  assert.equal((await maintenance(true)).controlsReady,false);
  await restartMailbox(f);
  const check=await maintenance();
  assert.deepEqual([check.paused,check.pending,check.controlsReady],[true,1,false]);
  await maintenance(false);
  const room='~agent/'+o.rootId;
  const {report}=await control(o,'dispatch');
  await restartMailbox(f);
  assert.equal((await mail(room,answer('ACK',o.controlId,{clientRequestId:'ACK-'+o.controlId}))).duplicate,true);
  await report({worker:w.id,task:o.taskId,status:'sent'});
  await child(o);
  assert.equal((await get(w.id)).state,'idle');
  assert.equal((await maintenance(true)).controlsReady,true);
  await assert.rejects(lead('send',{worker:w.id,body:'paused'}),/worker_controls_paused/);
  assert.equal((await admin('room-close',{job})).closed,true);
});

test('cloud reservations protect READY, checks and worker results across restarts',async t=>{
  const {f,admin,mail,spawn,lead,admit,control}=await setup(t);
  const carry=bytes=>admin('dev-carry',{principal:'cloud',label:dot,ageHours:2,bytes});
  // A busy worker holds 32 KiB for its own question and result. Its progress reports have no reservation.
  const {operations:[busy]}=await spawn({brief:'work'});
  await (await admit(busy)).confirm();
  let n=0;
  const report=(body='progress')=>mail(job,{kind:'REPORT',to:'pc',fromLabel:busy.workerId,replyTo:busy.taskId,body,
    clientRequestId:'REPORT-'+busy.controlId+'-'+ ++n});
  const {operations:[o]}=await spawn();
  const room='~agent/'+o.rootId;
  const {operations:[check]}=await admin('dot-worker-check',{job,worker:o.workerId,subject,request:request()});
  // Reserve exactly 7 KiB for spawn and 6 KiB for the independent probe.
  await carry(20*1024*1024-(32+13)*1024);
  await assert.rejects(report(),/quota_reserved_for_critical/);
  await assert.rejects(spawn(),/quota_insufficient_for_reservation/);
  const probe=await control(check,'check');
  await probe.report({agents:[]});
  await (await admit(o)).confirm();
  // Reboot with a delayed READY. The unused 6 KiB from the check and
  // unused spawn bytes are available, but the last KiB is protected.
  await restartMailbox(f);
  await assert.rejects(report('x'.repeat(12*1024)),/quota_reserved_for_critical/);
  await mail(room,answer('REPORT',o.controlId,{fromLabel:o.workerId,clientRequestId:'READY-'+o.controlId,
    body:'READY '+o.controlId+' '+o.workerId}));
  await report('x'.repeat(12*1024));
  await assert.rejects(lead('send',{worker:o.workerId,body:'over quota'}),/quota_insufficient_for_reservation/);
});

test('the hourly quota keeps the final slot after an answer rejection and restart',async t=>{
  const {f,admin,lead,ready,spawn,admit,child,dispatch,mail,control}=await setup(t);
  const {operations:[busy]}=await spawn({brief:'work'});
  await (await admit(busy)).confirm();
  const w=await ready();
  const {operations:[o]}=await lead('send',{worker:w.id,body:'review'});
  await dispatch(o);
  const question=await child(o,'QUESTION');
  const {operations:[next]}=await lead('send',{worker:w.id,answerTo:question.id,body:'yes'});
  const a=await control(next,'dispatch');
  await a.report({worker:w.id,task:o.taskId,status:'rejected'});
  await restartMailbox(f,db=>{
    const {n,bytes}=db.prepare("SELECT COUNT(*) n,SUM(bytes) bytes FROM messages WHERE principal='cloud'").get();
    const add=db.prepare("INSERT INTO sent_totals(who,at,sends,total,bytes) VALUES('cloud',?,?,?,1)");
    // The other worker holds two more slots, for its question and its result.
    for(let i=n;i<1497;i++)add.run(Date.now(),i,bytes+i-n);
  });
  await assert.rejects(mail(job,{kind:'REPORT',to:'pc',fromLabel:busy.workerId,replyTo:busy.taskId,body:'progress',
    clientRequestId:'REPORT-'+busy.controlId}),/quota_reserved_for_critical/);
  await assert.rejects(lead('send',{worker:w.id,answerTo:question.id,body:'yes'}),/quota_insufficient_for_reservation/);
  assert.equal((await admin('dot-worker-maintenance')).pending,0);
});

test('a question consumes one slot and the next answer reuses the existing final reservation',async t=>{
  const {f,admin,lead,ready,spawn,admit,child,dispatch,mail}=await setup(t);
  const {operations:[busy]}=await spawn({brief:'work'});
  await (await admit(busy)).confirm();
  const report=(n,size)=>mail(job,{kind:'REPORT',to:'pc',fromLabel:busy.workerId,replyTo:busy.taskId,
    clientRequestId:'REPORT-'+busy.controlId+'-'+n,body:'x'.repeat(size)});
  const w=await ready();
  let used;
  await restartMailbox(f,db=>{used=db.prepare("SELECT SUM(bytes) n FROM messages WHERE principal='cloud'").get().n;});
  // The other worker holds 32 KiB for its question and result.
  await admin('dev-carry',{principal:'cloud',label:dot,ageHours:2,bytes:20*1024*1024-(32+38)*1024-32-used});
  const {operations:[o]}=await lead('send',{worker:w.id,body:'work'});
  await dispatch(o);
  const q=await child(o,'QUESTION');
  const {operations:[next]}=await lead('send',{worker:w.id,body:'answer',answerTo:q.id});
  await assert.rejects(report(1,128),/quota_reserved_for_critical/);
  await dispatch(next);
  await child(next,'DONE',{body:'x'.repeat(16*1024)});
  await report(2,16*1024);
});

test('unknown dispatch settles a generation-pinned result in either arrival order',async t=>{
  const {root,spawn,admit,lead,control,child,get,list,read,status}=await setup(t);
  const {workers:[w],operations:[operation]}=await spawn({workers:[{model:'gpt-6.2-sol',effort:'high',count:1}]});
  assert.equal(w.model.requested,'gpt-6.2-sol');
  await (await admit(operation,'gpt-6.2-sol')).confirm();
  for(const early of [false,true]){
    const {operations:[o]}=await lead('send',{worker:w.id,body:'work'});
    const {report}=await control(o,'dispatch');
    let done;
    if(early){
      done=await child(o);
      assert(!(await read('pc',{job},root)).messages.some(m=>m.id===done.id));
    }
    await report({worker:w.id,task:o.taskId,status:'unknown'});
    if(!early){
      assert.equal((await get(w.id)).attention,'uncertain');
      await assert.rejects(child(o,'DONE',{clientRequestId:'DONE-'+operation.controlId}),/worker_generation_mismatch/);
      done=await child(o);
    }
    const snapshot=await list({worker:w.id});
    assert.equal(snapshot.workers[0].state,'idle');
    assert.equal(snapshot.workers[0].attention,null);
    const turn=snapshot.operations.find(t=>t.opId===o.opId);
    assert.equal(turn.outcome,'done');
    assert.equal(turn.resultId,done.id);
    assert((await read('pc',{job},root)).messages.some(m=>m.id===done.id));
    assert.equal((await status({job,instructions:[o.taskId]})).instructions[0].done.id,done.id);
  }
});

// Public progress reports from ordinary workers: pinned to the current control, visible to the lead and
// the Console, and never a result, a control, READY, attention or a change of assignment.
const PROGRESS_TEXT=['short public progress reports','Send one when you start the work',
  'meaningful finding or change direction, not on a timer',
  'at most 300 characters','without secrets, personal data, private reasoning or raw tool output',
  'A REPORT never ends the task','same clientRequestId and the same body',
  'If a REPORT is refused, continue without it'];
const progressPrompt=(message,o,taskId=o.taskId)=>{
  assert(!message.includes('\n'));
  for(const text of [...PROGRESS_TEXT,'kind:"REPORT", clientRequestId:"REPORT-'+o.controlId+'-N"',
      'fromLabel:"'+o.workerId+'", replyTo:"'+taskId+'", kind:"REPORT"','clientRequestId:"DONE-'+o.controlId+'"','strictDone:true'])
    assert(message.includes(text),text);
  // Progress guidance comes before, and stays separate from, the strict final DONE.
  assert(message.indexOf('kind:"REPORT"')<message.indexOf('kind:"DONE"'));
};

test('progress reports reach the lead and Console without changing the task',async t=>{
  const {f,root,call,mail,read,get,list,spawn,admit,lead,control,child,status,opened}=await setup(t);
  const {workers:[w],operations:[o]}=await spawn({brief:'review the docs'});
  const progress=(n,fields={})=>mail(job,{kind:'REPORT',to:'pc',fromLabel:w.id,replyTo:o.taskId,
    clientRequestId:'REPORT-'+o.controlId+'-'+n,body:'Started: reading the docs folder.',...fields});
  // Before the Dot claims the spawn the worker has no key, and so no way to report.
  await assert.rejects(progress(1),/agent_access_required/);
  const {d,confirm}=await admit(o);
  assert(!/progress reports|REPORT-m/.test(d.args.message));
  progressPrompt((await opened(d)).brief,o);
  const before=await get(w.id);
  const turnOf=async()=>(await list({worker:w.id})).operations.find(x=>x.opId===o.opId);
  const turnBefore=await turnOf();
  assert.equal(turnBefore.outcome,'claimed');
  // The lead is woken while it waits on its own inbox.
  const cursor=(await read('pc',{job},root)).nextSeq;
  const waiting=call(root,'mail_wait',{for:'pc',job,afterSeq:cursor,timeoutSeconds:10});
  const first=await progress(1);
  assert.equal(first.duplicate,false);
  const woke=await waiting;
  assert.deepEqual(woke.messages.map(m=>[m.id,m.kind,m.from,m.body]),[[first.id,'REPORT',w.id,'Started: reading the docs folder.']]);
  // Same ID and body is a duplicate. The same ID with other text is refused.
  assert.equal((await progress(1)).duplicate,true);
  assert.equal((await progress(1)).id,first.id);
  await assert.rejects(progress(1,{body:'Different text'}),/clientRequestId already used/);
  // The bare control form is accepted like managed work.
  const bare=await progress('',{clientRequestId:'REPORT-'+o.controlId,body:'Found two stale links in README.'});
  // Wrong ID shapes, targets, links or flags are refused.
  for(const fields of [{clientRequestId:'REPORT-'+o.controlId+'x'},{clientRequestId:'PROGRESS-'+o.controlId+'-9'},
      {clientRequestId:'REPORT-'+o.taskId+'-9'},{replyTo:o.controlId},{replyTo:first.id}])
    await assert.rejects(progress(9,fields),/worker_generation_mismatch|agent_reply_invalid|replyTo must name/,JSON.stringify(fields));
  await assert.rejects(progress(9,{to:dot}),/dot_takes_no_work/);
  await assert.rejects(progress(9,{to:'room'}));
  await assert.rejects(progress(9,{strictDone:true}),/strictDone/);
  await assert.rejects(progress(9,{replyTo:undefined}));
  // Nothing about the worker, the turn or completion changed.
  const after=await get(w.id);
  for(const key of ['state','attention','attentionMessageId','activeTaskId','activeOpId'])
    assert.deepEqual(after[key],before[key],key);
  assert.deepEqual(await turnOf(),turnBefore);
  assert.equal((await status({job,instructions:[o.taskId]})).instructions[0].done??null,null);
  assert.deepEqual((await status({job})).room.agents.find(x=>x.label===w.id).open,[o.taskId]);
  // The lead reads it in its inbox, the room and the handover (latest REPORT per sender).
  assert.deepEqual((await read('pc',{job},root)).messages.filter(m=>m.from===w.id).map(m=>m.id),[first.id,bare.id]);
  assert((await read('pc',{job,view:'room'},root)).messages.some(m=>m.id===first.id));
  const handover=(await read('pc',{job,view:'handover'},root)).messages.filter(m=>m.from===w.id);
  assert.deepEqual(handover.map(m=>m.id),[bare.id]);
  // The Console's room history shows it as plain room mail, never as a verified worker result.
  const h=await historySession(f);
  const shown=(await h.call('history-room?job='+job)).messages.find(m=>m.id===first.id);
  assert.equal(shown.kind,'REPORT');assert.equal(shown.from,w.id);assert.equal(shown.to,'pc');
  assert.equal(shown.body,'Started: reading the docs folder.');
  assert(!shown.dotWorker?.envelopeVerified);
  // The strict DONE still settles the task; afterwards progress is refused, a retry stays a duplicate.
  const done=await child(o);
  await assert.rejects(progress(2,{body:'late'}),/worker_generation_mismatch/);
  assert.equal((await progress(1)).duplicate,true);
  await confirm();
  assert.equal((await get(w.id)).state,'idle');
  assert.equal((await status({job,instructions:[o.taskId]})).instructions[0].done.id,done.id);
  assert.equal((await turnOf()).resultId,done.id);
  await assert.rejects(progress(3,{body:'idle'}),/worker_generation_mismatch/);
  // A new task gets a new control. The previous control's ID shape is refused, the new one accepted.
  const {operations:[next]}=await lead('send',{worker:w.id,body:'second task'});
  const c=await control(next,'dispatch');
  progressPrompt((await opened(c.d)).brief,next);
  await c.report({worker:w.id,task:next.taskId,status:'sent'});
  const again=(n,ctl,fields={})=>mail(job,{kind:'REPORT',to:'pc',fromLabel:w.id,replyTo:next.taskId,
    clientRequestId:'REPORT-'+ctl+'-'+n,body:'Second task started.',...fields});
  await assert.rejects(again(5,o.controlId),/worker_generation_mismatch/);
  await assert.rejects(mail(job,{kind:'REPORT',to:'pc',fromLabel:w.id,replyTo:o.taskId,
    clientRequestId:'REPORT-'+next.controlId+'-5',body:'old task'}),/worker_generation_mismatch/);
  await again(1,next.controlId);
  // A question ends progress for this generation; the answer turn reports under its own control only.
  const q=await child(next,'QUESTION');
  await assert.rejects(again(2,next.controlId),/worker_generation_mismatch/);
  assert.equal((await get(w.id)).attention,'question');
  const answered=(await lead('send',{worker:w.id,body:'use the main branch',answerTo:q.id})).operations[0];
  const a=await control(answered,'dispatch');
  progressPrompt((await opened(a.d)).brief,answered,next.taskId);
  await a.report({worker:w.id,task:next.taskId,status:'sent'});
  await assert.rejects(again(3,next.controlId),/worker_generation_mismatch/);
  const resumed=await again(1,answered.controlId,{body:'Resumed on main.'});
  assert.equal((await get(w.id)).attention,null);
  assert.equal((await get(w.id)).activeTaskId,next.taskId);
  const final=await child(answered);
  assert.equal((await status({job,instructions:[next.taskId]})).instructions[0].done.id,final.id);
  assert.notEqual(final.id,resumed.id);
});

test('progress is limited to the admitted current dispatch and fenced after rejection and retirement',async t=>{
  const {admin,ready,lead,control,child,get,mail,list,status,opened}=await setup(t);
  const w=await ready();
  const progress=(o,n,fields={})=>mail(job,{kind:'REPORT',to:'pc',fromLabel:w.id,replyTo:o.taskId,
    clientRequestId:'REPORT-'+o.controlId+'-'+n,body:'Started drafting.',...fields});
  // A dispatch the Dot rejects never admits progress.
  const {operations:[refused]}=await lead('send',{worker:w.id,body:'refused task'});
  await assert.rejects(progress(refused,1),/agent_access_required/);
  const r=await control(refused,'dispatch');
  const own=await opened(r.d);
  progressPrompt(own.brief,refused);
  await r.report({worker:w.id,task:refused.taskId,status:'rejected'});
  assert.equal((await get(w.id)).state,'idle');
  await assert.rejects(progress(refused,1,{access:own.access}),/worker_generation_mismatch/);
  // A sent dispatch admits progress until its strict DONE.
  const {operations:[o]}=await lead('send',{worker:w.id,body:'real task'});
  const c=await control(o,'dispatch');
  await c.report({worker:w.id,task:o.taskId,status:'sent'});
  const report=await progress(o,1);
  const turn=(await list({worker:w.id})).operations.find(x=>x.opId===o.opId);
  assert.equal(turn.outcome,'sent');assert.equal(turn.resultId,null);
  assert.equal((await get(w.id)).state,'busy');
  const done=await child(o);
  assert.notEqual(done.id,report.id);
  assert.equal((await status({job,instructions:[o.taskId]})).instructions[0].done.id,done.id);
  await assert.rejects(progress(o,2),/worker_generation_mismatch/);
  // Retirement fences a later task's progress.
  const {operations:[late]}=await lead('send',{worker:w.id,body:'third'});
  const l=await control(late,'dispatch');
  await l.report({worker:w.id,task:late.taskId,status:'sent'});
  await progress(late,1);
  await admin('dot-worker-retire',{worker:w.id,job,subject,force:true,expectedState:'busy',expectedOpId:late.opId});
  await assert.rejects(progress(late,2),/agent_reply_invalid|agent_inactive/);
});

test('worker pool, READY either order, answer generations and read-only checks',async t=>{
  const {admin,spawn,admit,get,mail,lead,dispatch,child,read,control,status,opened}=await setup(t);
  await assert.rejects(spawn({workers:[{effort:'persistent',count:1}]}));
  await assert.rejects(spawn({workers:[{model:'gpt-6.3-astra',effort:'max',count:1}]}));
  const workers=[{effort:'max',count:1},{model:'gpt-6.2-sol',effort:'ultra',count:1},{effort:'high',count:2}];
  await assert.rejects(spawn({workers,brief:'one'}),/invalid_brief/);
  const batch=await spawn({workers});
  assert.deepEqual(batch.workers.map(w=>w.alias),['max-1','ultra-1','high-1','high-2']);
  assert.deepEqual(batch.workers.map(w=>w.model.requested),['gpt-6.2-astra','gpt-6.2-sol','gpt-6.2-astra','gpt-6.2-astra']);
  assert.deepEqual(batch.operations.map(o=>o.ordinal),[0,1,2,3]);
  assert.equal(new Set(batch.workers.map(w=>w.path)).size,4);
  assert.equal(new Set(batch.workers.map(w=>w.rootId)).size,1);
  const room='~agent/'+batch.workers[0].rootId;
  for(const o of batch.operations){
    const w=batch.workers.find(x=>x.id===o.workerId);
    const {d,confirm}=await admit(o,w.model.requested);
    assert((await opened(d)).brief.includes('READY-'+o.controlId));
    if(o.ordinal%2)await confirm();
    await mail(room,answer('REPORT',o.controlId,{fromLabel:o.workerId,clientRequestId:'READY-'+o.controlId,
      body:'READY '+o.controlId+' '+o.workerId}));
    if(!(o.ordinal%2))await confirm();
    assert.equal((await get(o.workerId)).state,'idle');
  }
  const w=batch.workers[0],worker=w.id;
  const {operations:[o]}=await lead('send',{worker:w.alias,body:'work'});
  await dispatch(o);
  const check=await admin('dot-worker-check',{job,worker,subject,request:request()});
  const again=await admin('dot-worker-check',{job,worker,subject,request:request()});
  assert.equal(check.operations[0].controlId,again.operations[0].controlId,'one check for both');
  assert.equal(check.operations[0].kind,'check');
  const probe=await control(check.operations[0],'check');
  assert.deepEqual(probe.d.args,{});
  await probe.report({agents:[{path:w.path,status:'completed'},{path:'/root',status:'running'}]});
  const listed=await get(worker);
  assert.equal(listed.runtimeStatus,'completed');assert.equal(listed.state,'busy');assert(listed.lastSeenAt);
  assert.equal((await get(batch.workers[1].id)).runtimeStatus,'unknown');
  let turn=o;
  const allowed=[o.taskId];
  for(const kind of ['QUESTION','BLOCKED']){
    const question=await child(turn,kind);
    assert.equal((await get(worker)).attention,kind.toLowerCase());
    await assert.rejects(lead('send',{worker,body:'invalid',answerTo:o.taskId}),/worker_answer_invalid/);
    const next=(await lead('send',{worker,body:'answer',answerTo:question.id})).operations[0];
    allowed.push(next.answerId);
    assert.equal(next.taskId,o.taskId);
    await dispatch(next);
    await assert.rejects(child(turn));
    assert.deepEqual((await read(worker,{job})).messages.map(m=>m.id),allowed);
    turn=next;
  }
  const done=await child(turn);
  assert.equal((await status({job,instructions:[o.taskId]})).instructions[0].done.id,done.id);
  const next=(await lead('send',{worker,body:'new generation'})).operations[0];
  // The key of the finished turn is void as soon as the next one is queued. The new one comes with its control.
  await assert.rejects(read(worker,{job}),/agent_access_required/);
  await control(next,'dispatch');
  assert.deepEqual((await read(worker,{job})).messages.map(m=>m.id),[next.taskId]);
  await assert.rejects(admin('dot-worker-retire',{worker,job,subject}),/worker_busy/);
  await assert.rejects(admin('dot-worker-retire',{worker,job,subject,force:true}),/worker_expected_required/);
  await assert.rejects(admin('dot-worker-retire',{worker,job,subject,force:true,expectedState:'busy',expectedOpId:o.opId}),/worker_changed/);
  const retired=await admin('dot-worker-retire',{worker,job,subject,force:true,expectedState:'busy',expectedOpId:next.opId});
  assert.equal(retired.workers[0].retireReason,'forced');
  // The three idle ones.
  const bulk=await admin('dot-worker-retire',{all:true,job,subject});
  assert.equal(bulk.workers.length,3);
  assert(bulk.workers.every(w=>w.state==='retired' && w.retireReason==='retired'));
});

test('malformed reports denied, failed spawn retry, role and forced close invalidate authorization',async t=>{
  const {f,admin,role,spawn,admit,read,get,mail}=await setup(t);
  const {operations:[o]}=await spawn();
  const {report}=await admit(o);
  const fields={worker:o.workerId,status:'rejected'};
  await assert.rejects(report({...fields,extra:true}),/agent_report_invalid.*invalid_schema/);
  await assert.rejects(report({...fields,status:'spawned',path:'/root/wrong'}),/agent_report_invalid/);
  await assert.rejects(report({...fields,task:'m3'}),/agent_report_invalid/);
  assert.equal((await report({...fields,path:null})).duplicate,false);
  assert.equal((await report(fields)).duplicate,true);
  assert.equal((await get(o.workerId)).state,'retired');
  assert.equal((await get(o.workerId)).retireReason,'spawn_failed');
  const next=await spawn();
  assert.equal(next.workers[0].rootId,o.rootId);
  await role('off');
  assert.equal((await get(next.workers[0].id)).state,'retired');
  await assert.rejects(read(dot,{job:'~agent/'+o.rootId}));
  await assert.rejects(spawn(),/dot_role_incompatible/);
  await role('workers');
  const current=await spawn();
  assert.notEqual(current.workers[0].rootId,o.rootId,'a new connection generation gets a new root');
  assert.equal((await admin('room-close',{job,force:true})).closed,true);
  assert.equal((await get(current.workers[0].id)).state,'retired');
  await f.stop();
  const storage=join(f.home,'storage');
  let denied=0;
  for(const file of readdirSync(storage,{recursive:true}).filter(n=>n.endsWith('.sqlite'))){
    const db=new DatabaseSync(join(storage,file));
    try{
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='audit'").get())
        denied+=db.prepare("SELECT COUNT(*) n FROM audit WHERE result='denied'").get().n;
    }finally{db.close();}
  }
  assert(denied>=3);
});

test('webhooks ring the Dot for each control and for nothing else',async t=>{
  const {f,root,mail,cloud,spawn,admit,dispatch,lead,child}=await setup(t);
  const events=[];
  const receiver=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const event=JSON.parse(body);
    if(event.type==='verification')return res.end(JSON.stringify({challenge:event.challenge}));
    events.push(event.data);res.end();
  }).listen(0,'127.0.0.1');
  t.after(()=>{receiver.close();receiver.closeAllConnections();});
  await once(receiver,'listening');
  await api(f).rpc(cloud,'events/subscribe',{name:'mail.received',arguments:{to:dot},delivery:{
    mode:'webhook',url:'http://127.0.0.1:'+receiver.address().port+'/callback',secret:'whsec_'+randomBytes(32).toString('base64')}});
  const receive=async (id,room)=>{
    for(let i=0;i<160&&!events.length;i++)await new Promise(resolve=>setTimeout(resolve,25));
    const event=events.shift();
    assert.equal(event?.id,id);assert.equal(event.job,room);assert.equal(event.to,dot);
  };
  const quiet=async()=>{
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.deepEqual(events,[]);
  };
  const {operations:[o]}=await spawn();
  await receive(o.controlId,'~agent/'+o.rootId);
  await (await admit(o)).confirm();
  await mail('~agent/'+o.rootId,answer('REPORT',o.controlId,{fromLabel:o.workerId,clientRequestId:'READY-'+o.controlId,
    body:'READY '+o.controlId+' '+o.workerId}));
  await quiet();
  const {operations:[turn]}=await lead('send',{worker:o.workerId,body:'more'});
  await receive(turn.controlId,'~agent/'+o.rootId);
  await dispatch(turn);
  await child(turn);
  await quiet();
  // Mail to everyone in the room does not ring it either.
  await mail(job,{to:'all',kind:'NOTICE',body:'hello',clientRequestId:request()},root);
  await quiet();
});

test('Host loopback broker limits actions and computes the controller locally',async t=>{
  const {f,root,leaseAs}=await setup(t);
  const origin=f.base.replace('127.0.0.1','localhost'),session=hash('local'),dir=join(f.root,'host');
  const pc={origin,token:'x'.repeat(43),hostId:'pc_000000000001'};
  mkdirSync(dir,{recursive:true});
  saveJSON(join(dir,'servers.json'),[{...pc,key:root}]);
  saveJSON(join(dir,'host.json'),{...pc,name:'PC',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,userProviders:false});
  const network=globalThis.fetch;
  const forwarded=[];
  globalThis.fetch=(url,options)=>{
    if(String(url)===origin+'/mcp'){
      forwarded.push(JSON.parse(options.body).params.arguments);
      return network(f.base+'/mcp',options);
    }
    return network(url,options);
  };
  t.after(()=>{globalThis.fetch=network;});
  const host=await listen(dir,()=>{});
  try {
    const link=new URL(host.link()),{control}=JSON.parse(readFileSync(join(dir,'control.json')));
    const command=(payload={},headers={},action='dot-worker-list')=>fetch(link.origin+'/command/dot-worker',{
      method:'POST',headers:{Authorization:'Bearer '+control,'Content-Type':'application/json',...headers},
      body:JSON.stringify({origin,session,action,payload})});
    assert.equal((await command()).status,403);
    const owner=hash(JSON.stringify([origin,pc.hostId]));
    saveJSON(join(dir,'lead-trust.json'),{origin,owner,revision:hash('revision'),enabled:true});
    for(const payload of [{allControllers:true},{subject},{management:{}},{ownerOverride:true}])
      assert.equal((await command(payload)).status,403);
    assert.equal((await command({}, {'x-forwarded-for':'127.0.0.1'})).status,403);
    assert.equal((await command({}, {Origin:link.origin})).status,403);
    for(const action of ['dot-worker-send','dot-worker-spawn','session-list','dot-role','dot-worker-attach'])
      assert.equal((await command({dot}, {},action)).status,403);
    const room='host/room';
    const rpc=api(f).tool;
    await rpc(root,'mail_admin',{action:'room-register',job:room});
    const controller=hash(JSON.stringify(['madang-auto-lead-v1',owner,session]));
    const {workers:[worker]}=await (await leaseAs(room,controller))('spawn',{dot,workers:[{effort:'low',count:1}],apply:true});
    const listed=await (await command()).json();
    assert.equal(forwarded.at(-1).subject,controller);
    assert.deepEqual(listed.workers.map(w=>w.id),[worker.id]);
    const missing=await (await command({job:room,worker:'dw'+'0'.repeat(24),request:request()},{},'dot-worker-check')).json();
    assert.deepEqual(missing,{ok:false,error:'worker_not_found',message:'worker_not_found'});
    const {operations:[operation]}=await (await command({job:room,worker:worker.id,request:request()},{},'dot-worker-check')).json();
    assert.deepEqual([operation.kind,operation.outcome],['check','queued']);
    assert(!('roots' in listed) && !('discoveries' in listed));
    assert.doesNotMatch(JSON.stringify([operation,listed]),/controller|roleRevision|connectionId|sender_binding|keyId/);
  } finally {await host.stop();}
});

test('controller and room boundaries and reserved names',async t=>{
  const {admin,spawn,lead,get,read,mail,root,list}=await setup(t);
  await assert.rejects(admin('dot-worker-check',{job,subject,request:request()}),/worker_not_found/);
  const groups=[{effort:'ultra',count:1}];
  await assert.rejects(admin('dot-worker-spawn',{job,dot,workers:groups,request:request(),apply:true}),/worker_lease_required/);
  const preview=await admin('dot-worker-spawn',{job,dot,workers:groups,request:request()});
  assert.equal(preview.preview,true);
  await assert.rejects(lead('spawn',{job:'another',dot,workers:groups,apply:true}),/worker_lease_required/);
  await assert.rejects(lead('list',{}),/worker_lease_required/);
  const {workers:[w]}=await spawn();
  assert.equal((await list({subject:hash('different')})).workers.length,0);
  assert.equal((await get(w.id)).id,w.id);
  for(const prefix of ['dr','dw','ts']){
    const label=prefix+'f'.repeat(24);
    await assert.rejects(admin('key-issue',{label,rooms:[job],keyId:randomBytes(12).toString('hex'),tokenHash:hash('key')}));
    if(prefix!=='ts')await assert.rejects(mail(job,{to:label,body:'reserved',kind:'INSTRUCTION',clientRequestId:request()},root));
    await assert.rejects(mail(job,{to:'pc',fromLabel:label,body:'reserved',kind:'REPORT',clientRequestId:request()}));
    await assert.rejects(read(label,{job}));
  }
});

test('MCP tool discovery advertises only what there is',async t=>{
  const {f,root,cloud,call,mail,read,admin}=await setup(t);
  const {tools}=await api(f).rpc(root,'tools/list',{});
  const fields=name=>tools.find(tool=>tool.name===name).inputSchema.properties;
  const input=fields('mail_send');
  const schema=input.agentResult.anyOf?.find(s=>s.type==='object')??input.agentResult;
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(schema.required.sort(),['control','phase','root','v']);
  assert.equal(schema.properties.v.const,1);
  assert.deepEqual(schema.properties.phase.enum,['spawn','dispatch','check']);
  assert(!('target' in schema.properties));
  for(const field of ['thread','sessionTarget','reuse','dotRoute','dotConnectionId','cloudPair','threadResult'])
    assert(!Object.hasOwn(input,field),field);
  for(const key of [root,cloud])assert(!(await api(f).rpc(key,'tools/list',{})).tools.some(tool=>tool.name==='mail_workers'));
  for(const field of ['dotLead','serviceControl'])assert(!Object.hasOwn(input,field),field);
  const adminFields=fields('mail_admin');
  assert.deepEqual(adminFields.role.enum,['workers','off']);
  assert(!adminFields.action.enum.some(a=>a.startsWith('session-')||a.startsWith('dot-seed-')));
  for(const action of ['dot-worker-list','dot-worker-spawn','dot-worker-send','dot-worker-check','dot-worker-retire'])
    assert(adminFields.action.enum.includes(action));
  for(const action of ['dot-service-start','dot-worker-warm','dot-worker-off','dot-worker-dismiss','dot-worker-attach','dot-mode','dot-wake-prompt'])
    assert(!adminFields.action.enum.includes(action),action);
  for(const field of ['seedPath','modelClaim','taskName','expectedSeedPath','viaService','service','serviceScope','listenMinutes','maxControls','standbyOnly','newService','path','alias','model','effort'])assert(!(field in adminFields));
  assert.equal(adminFields.includeReasons.type,'boolean');
  assert('reason' in schema.properties);
  const group=adminFields.workers.items??adminFields.workers.anyOf?.find(s=>s.type==='array')?.items;
  assert.deepEqual(group.properties.model.enum,['gpt-6.2-astra','gpt-6.2-sol']);
  assert.deepEqual(group.properties.effort.enum,['low','medium','high','xhigh','max','ultra']);
  for(const action of ['dot-seed-set','dot-seed-check','dot-seed-clear','dot-seed-discover','dot-seed-create'])
    await assert.rejects(admin(action,{dot}));
  await assert.rejects(call(cloud,'mail_status',{guide:'nonsense'}),/invalid_guide/);
  assert.deepEqual((await read()).messages,[]);
});

test('archive keeps operation replay, withholds lost tasks and fences late reports',async t=>{
  const {admin,spawn,lead,admit,dispatch,child,get,control}=await setup(t);
  const {operations:[o]}=await spawn();
  await (await admit(o)).confirm();
  const worker=o.workerId;
  const input={request:request(),worker,body:'once'};
  const [a,b]=await Promise.all([lead('send',input),lead('send',input)]);
  assert.equal(a.operations[0].controlId,b.operations[0].controlId);
  await dispatch(a.operations[0]);
  const done=await child(a.operations[0]);
  const archive=async()=>{
    const page=await admin('archive-export');
    assert(page.messages.length && page.messages.every(m=>!m.job.startsWith('~')));
    await admin('archive-confirm',{count:page.messages.length,upToSeq:page.nextSeq});
  };
  await archive();
  const replay=await lead('send',input);
  assert.equal(replay.operations[0].resultId,done.id);assert.equal(replay.operations[0].outcome,'done');
  const {operations:[turn]}=await lead('send',{worker,body:'second'});
  await control(turn,'dispatch');
  await archive();
  assert.equal((await get(worker)).attention,'uncertain');
  assert.equal((await admin('room-close',{job})).closed,false);
  await assert.rejects(child(turn));
  await admin('revoke-dot',{dot});
  assert.equal((await get(worker)).state,'retired');
});

test('a room that stays open for a Dot worker names it, and the check of the room counts it',async t=>{
  const {admin,spawn,lead,call}=await setup(t);
  const outstanding=async()=>(await call(lead.token,'mail_status',{job,diagnose:true})).diagnosis.outstanding;
  assert.deepEqual(await outstanding(),{questions:0,instructions:0,waiters:0,workers:0});
  // Started without a task, so there is no mail that would show it.
  const {workers:[w]}=await spawn();
  assert.deepEqual(await admin('room-close',{job}),{job,state:'open',closed:false,questions:[],instructions:[],waiters:[],
    workers:[{id:w.id,alias:w.alias,dot,state:'spawning'}]});
  assert.deepEqual(await outstanding(),{questions:0,instructions:0,waiters:0,workers:1});
});

test('one job-wide check for each Dot',async t=>{
  const {admin,spawn,status,login,read,cloud,mail,list}=await setup(t);
  const creds=[cloud,await login('dot2')];
  const row=(await status()).dots.find(d=>d.label==='dot2');
  await admin('dot-role',{dot:'dot2',role:'workers',roleRevision:row.roleRevision});
  const one=await spawn({workers:[{effort:'max',count:2}]}),two=await spawn({dot:'dot2'});
  assert.notEqual(one.workers[0].rootId,two.workers[0].rootId);
  const other=one.workers[1];
  const args={job,subject,request:request()};
  const check=await admin('dot-worker-check',args);
  assert.equal(check.operations.length,2);
  assert.deepEqual(check.operations.map(o=>o.rootId).sort(),[one.workers[0].rootId,two.workers[0].rootId].sort());
  // One that its Dot does not list stays unknown.
  const probes=[[dot,one.workers[0].rootId,creds[0],[{path:'/root',status:'running'},{path:other.path,status:'running'}]],
    ['dot2',two.workers[0].rootId,creds[1],[]]];
  for(const [label,rootId,key,agents] of probes){
    const room='~agent/'+rootId;
    const controls=(await read(label,{job:room},key)).messages.filter(m=>m.dotAgent.phase==='check');
    assert.equal(controls.length,1,label);
    const control=controls[0].id;
    await mail(room,answer('ACK',control,{fromLabel:label}),key);
    await mail(room,answer('DONE',control,{fromLabel:label,agentResult:{v:1,root:rootId,phase:'check',control,agents}}),key);
  }
  const replay=await admin('dot-worker-check',args);
  assert.deepEqual(replay.operations.map(o=>o.outcome),['done','done']);
  const workers=(await list()).workers;
  const by=id=>workers.find(w=>w.id===id);
  assert.equal(by(other.id).runtimeStatus,'running');
  assert.equal(by(one.workers[0].id).runtimeStatus,'unknown');
  assert.equal(by(two.workers[0].id).runtimeStatus,'unknown');
  // A check never finishes a task or changes the worker state.
  assert.equal(by(one.workers[0].id).state,'spawning');
});

async function subscribeDot(t,f,cloud){
  const receiver=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const event=JSON.parse(body);
    res.end(event.type==='verification'?JSON.stringify({challenge:event.challenge}):undefined);
  }).listen(0,'127.0.0.1');
  t.after(()=>{receiver.close();receiver.closeAllConnections();});
  await once(receiver,'listening');
  await api(f).rpc(cloud,'events/subscribe',{name:'mail.received',arguments:{to:dot},delivery:{
    mode:'webhook',url:'http://127.0.0.1:'+receiver.address().port+'/callback',secret:'whsec_'+randomBytes(32).toString('base64')}});
}
// A worker that the owner starts in the Console, in a project's room.
async function ownerWorker(f,root){
  const {web,job:room}=await projectRoom(f,root);
  return {room,w:(await web('dot-worker',{op:'spawn',job:room,request:request(),dot,
    model:'gpt-6.2-astra',effort:'medium',brief:scoped('console brief')})).worker};
}

test('an expired lead lease cannot replay a check to read a worker of the owner',async t=>{
  const {f,cloud,root,admin}=await setup(t);
  const keyId=randomBytes(12).toString('hex'),token='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
  await subscribeDot(t,f,cloud);
  const {w,room}=await ownerWorker(f,root);
  await admin('lead-lease',{subject,job:room,keyId,tokenHash:hash(token)});
  const asR=(action,fields)=>admin('dot-worker-'+action,{subject,...fields});
  const checkArgs={job:room,worker:w.id,request:request()};
  const check=await asR('check',checkArgs);
  assert.deepEqual(check.workers.map(x=>x.id),[w.id]);
  assert.equal((await asR('check',checkArgs)).operations[0].opId,check.operations[0].opId);
  // The lease expires. Replaying the same accepted request must not return the current worker row.
  await admin('dev-age',{label:'auto_'+keyId,days:2});
  const refused=await refusal(asR('check',checkArgs),'worker_lease_required');
  assert.doesNotMatch(JSON.stringify(refused),new RegExp(w.id+'|'+w.path+'|'+w.alias));
  assert.deepEqual((await asR('list',{job:room})).workers,[]);
  await refusal(asR('check',{job:room,worker:w.id,request:request()}),'worker_not_found');
  // The root still sees the worker unchanged.
  assert.equal((await admin('dot-worker-list',{worker:w.id})).workers[0].state,'busy');
});

test('a worker ID never selects by alias',async t=>{
  const {f,admin,ready,list,lead}=await setup(t);
  const a=await ready(),b=await ready();
  // A row written before 0.7.0 may carry an alias equal to another worker's ID.
  await f.stop();
  const storage=join(f.home,'storage');
  let patched=0;
  for(const file of readdirSync(storage,{recursive:true}).filter(n=>n.endsWith('.sqlite'))){
    const db=new DatabaseSync(join(storage,file));
    try{
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='dot_agents'").get())
        patched+=Number(db.prepare('UPDATE dot_agents SET alias=? WHERE agent_id=?').run(a.id,b.id).changes);
    }finally{db.close();}
  }
  assert.equal(patched,1);
  await f.start({test:true});
  assert.deepEqual((await list({worker:a.id})).workers.map(x=>x.id),[a.id]);
  const {operations:[operation]}=await lead('send',{worker:a.id,body:'only the ID'});
  assert.equal(operation.workerId,a.id);
  assert.equal((await list({worker:b.id})).workers[0].state,'idle');
  await refusal(admin('dot-worker-retire',{job,subject,worker:'dw'+'f'.repeat(24)}),'worker_not_found');
});

test('a lead reaches Console-spawned owner workers only in its own live-leased room',async t=>{
  const {f,root,cloud,admin,claim,mail}=await setup(t);
  await subscribeDot(t,f,cloud);
  const {web,job:room,pc}=await projectRoom(f,root);
  const {job:other}=await web('project',{hostId:pc.hostId,projectId:'demo',roomName:'Other',requestId:request()});
  const leadAs=async(job,who)=>{
    const keyId=randomBytes(12).toString('hex'),token='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
    await admin('lead-lease',{subject:who,job,keyId,tokenHash:hash(token)});
    const rpc=api(f,{'Madang-Session':who}).requestRpc;
    return {keyId,act:async(action,fields)=>{
      const res=await rpc(token,'tools/call',{name:'mail_admin',arguments:{action:'dot-worker-'+action,job,request:request(),...fields}});
      if(res.status!==200)throw Error(JSON.stringify({error:'http_'+res.status,text:res.text}));
      const {result,error}=res.json();
      if(error)throw Error(error.message);
      if(result.isError)throw Error(result.content[0].text);
      return result.structuredContent;
    }};
  };
  const turn=async(job,worker)=>(await admin('dot-worker-list',{job,includeTurns:true})).operations.find(o=>o.workerId===worker);
  const admit=async(w)=>{
    const o=await turn(w.job,w.id);
    const {d,report}=await claim('~agent/'+w.rootId,o.controlId,'spawn');
    await report({worker:w.id,path:d.expectedPath,status:'spawned'});
    return o;
  };
  // The owner spawns from the Console.
  const spawned=await web('dot-worker',{op:'spawn',job:room,request:request(),dot,
    model:'gpt-6.2-astra',effort:'medium',brief:scoped('console brief')});
  const w=spawned.worker;
  assert.equal(w.controlledBy,'owner');
  const o=await admit(w);
  await mail(room,answer('DONE',o.taskId,{fromLabel:w.id,clientRequestId:'DONE-'+o.controlId}));
  const leadA=await leadAs(room,subject),leadOther=await leadAs(other,subject),leadB=await leadAs(room,hash('second lead'));
  // The lead with a live lease in this exact room dispatches to it, with an idempotent replay.
  const input={request:request(),worker:w.id,body:scoped('from the lead')};
  const sent=await leadA.act('send',input);
  assert.equal(sent.workers[0].id,w.id);assert.equal(sent.workers[0].controlledBy,'owner');
  assert.equal((await leadA.act('send',input)).operations[0].opId,sent.operations[0].opId);
  const {report}=await claim('~agent/'+sent.operations[0].rootId,sent.operations[0].controlId,'dispatch');
  await report({worker:w.id,task:sent.operations[0].taskId,status:'sent'});
  await mail(room,answer('DONE',sent.operations[0].taskId,{fromLabel:w.id,clientRequestId:'DONE-'+sent.operations[0].controlId}));
  assert.equal((await leadA.act('send',input)).operations[0].outcome,'done');
  // Another room's lease never reaches it, nor does a key used outside its room.
  await refusal(leadOther.act('send',{worker:w.id,body:'x'}),'worker_not_found');
  await refusal(leadOther.act('send',{job:room,worker:w.id,body:'x'}),'worker_lease_required');
  // A second lead in the same room keeps its own workers to itself, while both reach the owner's worker.
  const second=await leadB.act('spawn',{dot,workers:[{effort:'low',count:1}],apply:true});
  const {workers:[wb]}=second;
  assert.equal(wb.controlledBy,'lead');
  await admit(wb);
  await refusal(leadA.act('send',{worker:wb.id,body:'x'}),'worker_not_found');
  const views=(await web('room?job='+room)).participants.dotWorkers;
  assert.deepEqual(views.map(x=>[x.id,x.controlledBy]),[[w.id,'owner'],[wb.id,'lead']]);
  assert(!JSON.stringify(views).includes(subject));
  // The Host broker (root key plus the session subject) sees it too while the lease is live.
  const checkArgs={subject,job:room,worker:w.id,request:request()};
  assert.deepEqual((await admin('dot-worker-check',checkArgs)).workers.map(x=>x.id),[w.id]);
  // Once the lease expires, neither a new send nor a replay returns the worker: the expired lead key is refused.
  await admin('dev-age',{label:'auto_'+leadA.keyId,days:2});
  const replayed=await refusal(admin('dot-worker-check',checkArgs),'worker_lease_required');
  assert.doesNotMatch(JSON.stringify(replayed),new RegExp(w.id+'|'+w.path));
  await refusal(admin('dot-worker-check',{...checkArgs,request:request()}),'worker_not_found');
  const refused=await refusal(leadA.act('send',input),'http_401');
  assert.doesNotMatch(JSON.stringify(refused),new RegExp(w.id+'|'+sent.operations[0].taskId));
  await refusal(leadA.act('send',{worker:w.id,body:'again'}),'http_401');
  // The second lead's live lease still reaches the owner's worker.
  assert.equal((await leadB.act('send',{worker:w.id,body:scoped('from lead b')})).workers[0].id,w.id);
});

test('the Dot passes on a code and never sees the task, the answer or the inbox of its worker',async t=>{
  const {cloud,call,lead,spawn,claim,child,read,mail}=await setup(t);
  const task='PRIVATE_TASK count the pears',said='PRIVATE_ANSWER the green ones';
  const {workers:[w],operations:[o]}=await spawn({brief:task}),room='~agent/'+w.rootId;
  const visible=[];
  const look=async()=>{
    const {messages}=await read(dot,{job:room});
    visible.push(...messages);
    return messages;
  };
  assert.deepEqual((await look()).map(m=>m.id),[o.controlId]);
  const first=await claim(room,o.controlId,'spawn');
  await first.report({worker:w.id,path:first.d.expectedPath,status:'spawned'});
  // The Dot has no key and gets none that opens the inbox of its worker.
  for(const access of [undefined,'dk'+'0'.repeat(32)]){
    await refusal(call(cloud,'mail_read',{for:w.id,job,access}),'agent_access_required');
    await refusal(call(cloud,'mail_wait',{for:w.id,job,access,timeoutSeconds:0}),'agent_access_required');
    await refusal(mail(job,answer('DONE',o.taskId,{fromLabel:w.id,access})),'agent_access_required');
  }
  const question=await child(o,'QUESTION',{body:'PRIVATE_QUESTION which pears?'});
  const {operations:[reply]}=await lead('send',{worker:w.id,body:said,answerTo:question.id});
  assert.deepEqual((await look()).map(m=>m.id),[reply.controlId]);
  const second=await claim(room,reply.controlId,'dispatch');
  await second.report({worker:w.id,task:o.taskId,status:'sent'});
  assert.deepEqual((await read(w.id,{job})).messages.map(m=>m.body),[scoped(task),said]);
  assert.equal(visible.length,2);
  assert.doesNotMatch(JSON.stringify([visible,first.d,second.d]),/PRIVATE_/);
  assert.notEqual(codeOf(first.d),codeOf(second.d));
  await child(reply,'DONE',{body:'PRIVATE_RESULT eleven'});
  assert.deepEqual(await look(),[]);
});

test('a missing, wrong or outdated key is refused for read, wait and send',async t=>{
  const {cloud,call,lead,spawn,control,read,mail,child,opened}=await setup(t);
  const {workers:[w],operations:[o]}=await spawn({brief:'first'});
  const refusedWith=async(access,task)=>{
    await refusal(call(cloud,'mail_read',{for:w.id,job,access}),'agent_access_required');
    await refusal(call(cloud,'mail_wait',{for:w.id,job,timeoutSeconds:0,access}),'agent_access_required');
    for(const kind of ['REPORT','QUESTION','DONE'])
      await refusal(mail(job,answer(kind,task,{fromLabel:w.id,access})),'agent_access_required');
  };
  const wrong='dk'+'0'.repeat(32);
  const spawnTurn=await control(o,'spawn');
  // Before the trade there is no key at all, and the code itself is not one.
  for(const access of [undefined,wrong,codeOf(spawnTurn.d)])await refusedWith(access,o.taskId);
  await spawnTurn.report({worker:w.id,path:spawnTurn.d.expectedPath,status:'spawned'});
  const old=(await opened(spawnTurn.d)).access;
  await refusedWith(old.toUpperCase(),o.taskId);
  assert.deepEqual((await read(w.id,{job,access:old})).messages.map(m=>m.id),[o.taskId]);
  for(const access of [undefined,wrong])await refusedWith(access,o.taskId);
  const done=await child(o,'DONE',{access:old});
  // A new task voids the key of the one before as soon as it is queued.
  const {operations:[next]}=await lead('send',{worker:w.id,body:'next'});
  for(const access of [undefined,old])await refusedWith(access,next.taskId);
  // Only the retry of an answer already taken is still confirmed, with the same receipt.
  assert.deepEqual([(await child(o,'DONE',{access:old})).id,(await child(o,'DONE',{access:old})).duplicate],[done.id,true]);
  const turn=await control(next,'dispatch');
  await turn.report({worker:w.id,task:next.taskId,status:'sent'});
  const {access}=await opened(turn.d);
  assert.notEqual(access,old);
  await refusedWith(old,next.taskId);
  assert.deepEqual((await read(w.id,{job,access})).messages.map(m=>m.id),[next.taskId]);
  await child(next,'DONE',{access});
});

test('a code works for its own waiting agent only, and one offered after its key was used is reported to the owner',async t=>{
  const {root,cloud,call,admin,lead,spawn,control,read,any,child,opened}=await setup(t);
  const {workers:[w],operations:[o]}=await spawn({brief:'first'});
  const trade=(access,key=cloud)=>call(key,'mail_status',{access});
  for(const code of ['','dc','dc'+'0'.repeat(32),'x'.repeat(500)])
    await assert.rejects(trade(code),/access_code_invalid|invalid/i);
  // The Dot reads the code but has not taken the control up: nobody can use it yet.
  const room='~agent/'+w.rootId;
  const waiting=(await read(dot,{job:room})).messages.find(m=>m.id===o.controlId);
  await refusal(trade(codeOf(waiting.dotAgent)),'access_code_expired');
  const {d,report}=await control(o,'spawn');
  await report({worker:w.id,path:d.expectedPath,status:'spawned'});
  assert.equal(codeOf(d),codeOf(waiting.dotAgent));
  // Only the Dot connection it was made for trades it. The owner and lead keys are not agents.
  for(const key of [root,lead.token])await assert.rejects(trade(codeOf(d),key));
  // A lost answer costs nothing: a repeated trade gives a new key, and only the latest one works.
  const first=await opened(d),second=await opened(d);
  assert.deepEqual([first.for,first.job,first.control,first.task],[w.id,job,o.controlId,o.taskId]);
  assert.notEqual(second.access,first.access);
  assert.match(second.brief,new RegExp(second.access));
  // With a key a worker asks for its status: the answer is the same as without it and tells nothing about the key. A code comes alone.
  const status=async about=>{const {now,...rest}=await call(cloud,'mail_status',about);return rest;};
  for(const about of [{},{job},{job,instruction:o.taskId}])for(const access of [second.access,first.access,'dk'+'0'.repeat(32)])
    assert.deepEqual(await status({access,...about}),await status(about));
  await refusal(call(cloud,'mail_status',{access:codeOf(d),job}),'Use access alone on a Dot connection');
  await refusal(read(w.id,{job,access:first.access}),'agent_access_required');
  assert.equal((await any(w.id)).accessReused,undefined);
  await read(w.id,{job,access:second.access});
  assert.equal((await any(w.id)).accessReused,undefined);
  await refusal(trade(codeOf(d)),'access_code_used');
  assert.equal((await any(w.id)).accessReused,true);
  assert.equal((await admin('dot-worker-list',{subject,worker:w.id})).workers[0].accessReused,true);
  // The agent that holds the key goes on working.
  await child(o,'DONE',{access:second.access});
  // The mark belongs to that turn. A code of an earlier turn is expired, whoever offers it.
  const {operations:[next]}=await lead('send',{worker:w.id,body:'next'});
  assert.equal((await any(w.id)).accessReused,undefined);
  await refusal(trade(codeOf(d)),'access_code_expired');
  const turn=await control(next,'dispatch');
  await turn.report({worker:w.id,task:next.taskId,status:'sent'});
  await opened(turn.d);
  await admin('dot-worker-retire',{worker:w.id,job,subject,force:true,expectedState:'busy',expectedOpId:next.opId});
  await refusal(trade(codeOf(turn.d)),'access_code_expired');
});
