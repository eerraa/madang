// Measured at the public Worker HTTP boundary and at real SqlStorage cursors, not inferred from calls or result sizes.
// Node only: no browser, provider, external service or live room. Run: node --test test/workflow-rows-test.mjs
// MADANG_TEST_WORKFLOW_ROWS_LONG=1 adds a real quiet interval of 40 s: the page marks expire and the heartbeat falls due.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startHost} from '../host/runtime.mjs';
import {nextSync} from '../host/wake.mjs';
import {dot,setup} from './dot-fixture.mjs';
import {kvFixture} from './kv-fixture.mjs';
import {creator} from './console-source.mjs';
import {scoped,codeOf} from './dot-call-fixture.mjs';
import {manager,takeOver,trustedBrowser} from './trust-fixture.mjs';
import {PATIENCE} from './patience.mjs';

const remove=dir=>rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:200});
// Representative R/W/inbound-HTTP as first measured. The same public messages, including retries,
// must still arrive exactly once; smaller numbers are welcome. B-tree key order can move a few reads.
// An idle cycle is ONE unchanged screen refresh plus ONE actual scheduled PC sync, not a day or a rate.
const reference={
  start:[277,98,6],firstInbox:[52,6,2],REPORT:[45,11,1],lostReportRetry:[25,0,1],
  screenChanged:[165,2,2],busyScreen:[22,2,2],DONE:[74,18,1],reuse:[287,85,6],
  reuseInbox:[56,5,2],reviewDONE:[76,18,1],runtimeCheck:[243,76,6],lostReplyRetry:[16,0,1],
  screenFinal:[180,2,2],idleScreen:[22,2,2],pcConnect:[64,3,2],pcSync:[21,0,1],idlePC:[21,0,1],
};
function budgets(stats){
  assert.deepEqual(Object.keys(stats).sort(),Object.keys(reference).sort());
  for(const [name,[r,w,http]] of Object.entries(reference)){
    const [read,write,inbound]=stats[name];
    // One host heartbeat may fall on the edge of a long, loaded run; duplicates do not write.
    const rw=(name==='pcSync'||name==='idlePC')?1:w===0?0:w+Math.max(2,Math.ceil(w/20));
    assert(read<=r+Math.max(4,Math.ceil(r/20)) && write<=rw && inbound<=http,
      name+': '+[read,write,inbound]+' exceeds the baseline allowance for '+[r,w,http]);
  }
  // The quiet page now validates the room in its list request. The busy-page test above still
  // requires the room request so it cannot lose a worker's out-of-band activity.
  const [r,w,http]=stats.idleScreen;
  assert(r<=14 && w<=1 && http===1,'idle screen regressed: '+[r,w,http]);
}

const sum=(...rows)=>rows[0].map((_,i)=>rows.reduce((n,row)=>n+row[i],0));
async function until(check,what,waitMs=5000*PATIENCE){
  for(const end=Date.now()+waitMs;Date.now()<end;){const got=check();if(got)return got;await delay(25);}
  assert.fail('No '+what+' at the loopback receiver');
}

// The page's own reader, which chooses the requests and keeps the answers.
// Only rendering, selection of the open room and the pace are stubbed. No DOM, browser or live account.
const createReader=creator('app/reader');
function screenReader(job,page){
  let calls,list,room=null,problem;
  const {refresh}=createReader({
    getSelection:()=>({signedIn:true,busy:false,list:'rooms',job,path:'room?job='+encodeURIComponent(job)+'&limit=20',revision:room?room.revision:null,gone:false}),
    isHidden:()=>false,begin(){},lacks:()=>false,changeable:()=>[],noteProject(){},setTimer:()=>0,clearTimer(){},
    renderRooms(result){list=result.rooms;},renderRoom(snapshot){room=snapshot;},failed(error){problem??=error;},
    async request(path){
      const reply=await page.call(path);calls.push({path:path.split('?')[0],same:reply.same===true,roomSame:reply.roomSame===true});return reply;
    }});
  return async()=>{calls=[];list=null;problem=null;await refresh();if(problem)throw problem;assert(list && room);return {calls,list,room};};
}

function flowMeter(t,m,events,dot,meter){
  const stats={},count=()=>meter.counts(m.f,{trace:true});
  const stage=async(name,fn)=>{
    const bells=events.length,result=await fn(),c=await count();
    // These counts overlap different layers: never add DO calls to HTTP. The outbound hook is separate too.
    stats[name]=[c.rowsRead,c.rowsWritten,c.httpRequests,c.requests,events.length-bells];
    assert(Number.isSafeInteger(c.httpRequests) && c.httpRequests>0,name+': no Worker request observed');
    const cursorRows=Object.values(c.queries).reduce(([r,w],[read,written])=>[r+read,w+written],[0,0]);
    assert.deepEqual(cursorRows,[c.rowsRead,c.rowsWritten],name+': mismatch at the cursor boundary');
    if(process.env.MADANG_TEST_TRACE_ROWS==='1')t.diagnostic(name+' top cursors '+JSON.stringify(
      Object.entries(c.queries).sort((a,b)=>b[1][0]-a[1][0]).slice(0,3).map(([q,n])=>[q.slice(0,120),n])));
    return result;
  };
  const ask=(name,args)=>m.call(m.cloud,name,args);
  // Use the real control receipt and only the Dot's own inbox. No fixture admin lookups inside the measured flow.
  let controlAfter=0;
  async function take(receipt,phase,eventIndex){
    // A reviewer is created by its author's DONE. Learn its control from the real event, without a PC list call.
    const event=await until(()=>receipt ? events.find(e=>e.data?.id===receipt.operations[0].controlId) : events[eventIndex],phase+' webhook');
    const op=receipt?.operations[0] ?? {controlId:event.data.id};
    const job=event.data.job;
    const status=await ask('mail_status',{});
    assert.equal(status.role,'workers');assert.equal(status.label,dot);
    const box=await ask('mail_read',{for:status.label,job,afterSeq:controlAfter});assert(!box.more && !box.gap);controlAfter=box.nextSeq;
    const controls=box.messages.filter(m=>m.dotAgent).map(m=>m.dotAgent);
    assert.deepEqual(controls.map(d=>d.control),[op.controlId]);
    const [d]=controls,worker=receipt?.workers[0] ?? {id:d.worker,rootId:d.root,path:d.expectedPath};
    assert.equal(d.phase,phase);assert.equal(d.root,worker.rootId);
    if(phase!=='check')assert.equal(d.worker,worker.id);
    assert((await ask('mail_status',{guide:'dot-workers'})).guide);
    await m.mail.send(job,{fromLabel:dot,kind:'ACK',replyTo:d.control,clientRequestId:'ACK-'+d.control,body:'ACK'});
    const result=phase==='check'?{agents:[{path:worker.path,status:'completed'}]}:
      {worker:worker.id,...(phase==='spawn'?{path:d.expectedPath,status:'spawned'}:{task:op.taskId,status:'sent'})};
    await m.mail.send(job,{fromLabel:dot,kind:'DONE',strictDone:true,replyTo:d.control,clientRequestId:'DONE-'+d.control,
      body:'DONE',agentResult:{v:1,phase,root:d.root,control:d.control,...result}});
    return {d,worker,op};
  }
  async function receive({d,worker,op},expected){
    const {agent}=await ask('mail_status',{access:codeOf(d)});
    assert.equal(agent.for,worker.id);
    const task=agent.task;assert.match(task,/^m\d+$/);if(op.taskId)assert.equal(task,op.taskId);
    const inbox=await ask('mail_read',{for:worker.id,job:m.job,access:agent.access,afterSeq:0});
    assert(!inbox.more && !inbox.gap);
    const rows=inbox.messages.filter(row=>row.id===task);
    assert.deepEqual(rows.map(r=>[r.provenance,r.kind,r.from,r.to]),[['owner_instruction','INSTRUCTION','pc',worker.id]]);
    if(typeof expected==='function')expected(rows[0].body);else assert.equal(rows[0].body,expected);
    const send=(kind,body,no=0)=>ask('mail_send',{fromLabel:worker.id,to:'pc',job:m.job,access:agent.access,replyTo:task,
      kind,body,clientRequestId:kind+'-'+d.control+(kind==='REPORT'?'-'+no:''),...(kind==='DONE'&&{strictDone:true})});
    return Object.assign(send,{task});
  }
  return {stats,stage,count,take,receive};
}

async function scenario(t){
  const idleDelay=(local,hints)=>nextSync({local,hints,online:true,active:0});
  const cadenceMs={loopback:idleDelay(true,false),cloudWithHints:idleDelay(false,true),cloudWithoutHints:idleDelay(false,false)};
  const temp=mkdtempSync(join(tmpdir(),'madang-row-')),folder=join(temp,'Demo');
  t.after(()=>remove(temp));
  mkdirSync(folder);
  const notes=join(folder,'notes.txt');
  writeFileSync(notes,'one\ntwo\n');
  const cwd=realpathSync.native(folder), projectId='p'+createHash('sha256').update(process.platform==='win32'?cwd.toLowerCase():cwd).digest('hex').slice(0,24);
  const meter=kvFixture(undefined,{startup:true}), events=[],password=randomBytes(24).toString('base64url');
  const m=await setup(t,{events,password,preload:meter.preload,project:{id:projectId,name:'Demo'}});
  const lead=await m.lease();
  // A paired browser's signed HTTP requests, without starting a browser or exercising the UI.
  const keys=await takeOver(m.f,{preload:meter.preload}),security=manager(m.f.base,m.f.base,m.root,keys),page=trustedBrowser(m.f);
  await page.call('auth/password',{password});
  const requested=await page.call('auth/trust',{action:'request',name:'meter'});
  const asked=(await security()).requests.find(r=>r.code===requested.code);
  await security({action:'approve',id:asked.id,access:'approve'});
  await page.call('auth/trust',{action:'status'});await page.call('session');

  const {stats,stage,count,take,receive}=flowMeter(t,m,events,dot,meter);
  const screen=screenReader(m.job,page);
  // Pre-open this screen; the workload starts from an established connection and an open project room.
  const initial=await screen();assert(initial.list.some(r=>r.job===m.job));await count();
  const body=scoped('Count the lines in notes.txt.'),again=scoped('Reopen notes.txt and independently check the previous count.');
  const first=await stage('start',async()=>take(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:body,apply:true}),'spawn'));
  const firstSend=await stage('firstInbox',()=>receive(first,body));
  const report=await stage('REPORT',()=>firstSend('REPORT','Reading the two lines.',1));
  const reportRetry=await stage('lostReportRetry',()=>firstSend('REPORT','Reading the two lines.',1));
  assert.deepEqual([reportRetry.id,reportRetry.duplicate],[report.id,true]);
  const busy=await stage('screenChanged',screen);
  assert(busy.room.messages.some(r=>r.id===report.id));assert(busy.calls.some(r=>r.path==='room' && !r.same));
  assert(busy.room.participants.dotWorkers.some(w=>w.state==='busy'));
  const busyStill=await stage('busyScreen',screen);
  assert.deepEqual(busyStill.calls.map(r=>r.path),['rooms','room'],'a busy room still fetches worker activity');
  assert.deepEqual(busyStill.room.messages,busy.room.messages);
  const lines=readFileSync(notes,'utf8').trim().split('\n').length;
  const result='Count: '+lines+'.';
  const done=await stage('DONE',()=>firstSend('DONE',result));
  const second=await stage('reuse',async()=>take(await lead('send',{worker:first.worker.id,body:again}),'dispatch'));
  assert.equal(second.worker.id,first.worker.id);assert.notEqual(second.op.taskId,first.op.taskId);
  const againSend=await stage('reuseInbox',()=>receive(second,again));
  // This is a new assigned turn with a real instruction, not another read of a status page.
  const reread=readFileSync(notes,'utf8').trimEnd().split(/\r?\n/);
  assert.equal(result,'Count: '+reread.length+'.');
  const checked='Checked the two rows: '+reread.join(', ')+'.';
  const reviewed=await stage('reviewDONE',()=>againSend('DONE',checked));
  // A separate real check control goes out and its typed result comes back, not just a list of workers.
  await stage('runtimeCheck',async()=>take(await m.admin('dot-worker-check',{job:m.job,worker:first.worker.id,request:randomUUID()}),'check'));
  const receipt=await stage('lostReplyRetry',()=>againSend('DONE',checked));
  assert.deepEqual([receipt.id,receipt.duplicate],[reviewed.id,true]);
  const final=await stage('screenFinal',screen);
  const replies=final.room.messages.filter(r=>r.from===first.worker.id);
  const expected=[[report.id,'REPORT',first.op.taskId],[done.id,'DONE',first.op.taskId],[reviewed.id,'DONE',second.op.taskId]];
  assert.deepEqual(replies.map(r=>[r.id,r.kind,r.replyTo]),expected);
  assert.deepEqual(final.room.messages.filter(r=>r.to===first.worker.id && r.kind==='INSTRUCTION').map(r=>r.id),[first.op.taskId,second.op.taskId]);

  const quiet=await stage('idleScreen',screen);
  assert(quiet.calls.every(r=>r.same));
  assert.deepEqual(quiet.calls.map(r=>r.path),quiet.calls[0].roomSame?['rooms']:['rooms','room']);
  assert.deepEqual(quiet.room.messages,final.room.messages);

  // Start the real Host against the same disposable Worker. It has no providers, cannot start an agent, and is
  // allowed to send only sync requests to this loopback fixture. Initial catalog negotiation is not an idle poll.
  const syncs=[];
  let host,idleBody;
  try{
    host=await stage('pcConnect',()=>startHost({origin:m.f.base,token:m.pc.token,hostId:m.pc.hostId,name:'PC',
      roots:[cwd],providers:[],permission:'read',pcWorkspace:false,userProviders:false,discoverGit:false},
      join(temp,'host'),()=>{},{providers:{},disableWake:true,fetch:async(url,init)=>{
        assert.equal(url.origin,m.f.base);assert.equal(url.pathname,'/device/v1/sync');
        idleBody=JSON.parse(init.body);
        const response=await fetch(url,init),answer=await response.clone().json();
        assert(response.ok && answer.ok);assert.deepEqual(answer.pending,[]);syncs.push(answer);return response;
      }}));
    assert.equal(host.status().online,true);
    await stage('pcSync',()=>host.refresh());
    const seen=syncs.length;
    // No synthetic sync call here. Wait for the Host's own no-work timer to reach the Worker.
    await stage('idlePC',()=>until(()=>syncs.length>seen,'scheduled idle PC sync',cadenceMs.loopback+5000*PATIENCE));
    assert.equal(host.status().active,0);
  }finally{await host?.stop();}
  const work=['start','firstInbox','REPORT','DONE','reuse','reuseInbox','reviewDONE','runtimeCheck'];
  const totals={firstWork:sum(...work.slice(0,4).map(k=>stats[k])),work:sum(...work.map(k=>stats[k])),
    idle:sum(stats.idleScreen,stats.idlePC),core17:sum(...Object.values(stats))};
  // Ten of the rows written are the receipt of the check: each request for one keeps its own. Six say that the two tasks may do more than read.
  assert(totals.work[0]<=1085 && totals.work[1]<=316,'two-turn work budget: '+totals.work);
  t.diagnostic(JSON.stringify({cadenceMs,columns:['rowsRead','rowsWritten','inboundHTTP','mailboxCalls','outboundWebhook'],stages:stats,totals}));
  assert([report,done,reviewed].every(r=>r.duplicate===false));
  budgets(stats);
  const pcbox=await lead.tool('mail_read',{for:'pc',job:m.job,afterSeq:0});
  assert(!pcbox.more && !pcbox.gap);
  assert.deepEqual(pcbox.messages.filter(r=>r.from===first.worker.id).map(r=>[r.id,r.kind,r.replyTo]),expected);
  assert.deepEqual((await lead.tool('mail_read',{for:'pc',job:m.job,afterSeq:pcbox.nextSeq})).messages,[]);
  const state=await m.get(first.worker.id);
  assert.equal(state.state,'idle');assert.equal(state.runtimeStatus,'completed');
  assert.equal(events.length,3);assert.equal(new Set(events.map(e=>e.eventId)).size,3);
  assert.equal(stats.REPORT[2],1);assert.equal(stats.DONE[2],1);assert.equal(stats.lostReplyRetry[2],1);
  assert.equal(totals.idle[4],0);
  assert(stats.pcSync[2]>=1 && stats.idlePC[2]>=1 && totals.work[0]>0 && totals.work[1]>0);
  // Fleet's independent signed GET is not a room refresh. It still fires every 30 s on a visible Work Console.
  const settled=await screen(); // Cache the final state after PC catalog negotiation and owner verification.
  await count(); // Neither the priming read nor the verification queries are part of an idle poll.
  const fleet=await stage('hosts',()=>page.call('hosts'));
  assert(fleet.hosts.some(h=>h.hostId===m.pc.hostId && h.online));
  // An immediate loopback tick is not a remote idle heartbeat. When asked to,
  // allow the real marks to expire and the actual heartbeat write to become due, without changing any clocks.
  if(process.env.MADANG_TEST_WORKFLOW_ROWS_LONG==='1'){
    assert(cadenceMs.cloudWithHints>30_000);
    await delay(cadenceMs.cloudWithHints+30);
    const stale=await stage('expiredScreen',screen);
    assert.deepEqual(stale.calls.map(r=>[r.path,r.same]),[['rooms',false],['room',false]]);
    assert.deepEqual(stale.room.messages,settled.room.messages);
    const remote=await stage('remoteIdlePC',()=>m.pc.device('sync',idleBody));
    assert.deepEqual(remote.pending,[]);assert(stats.remoteIdlePC[1]>=1,'the remote heartbeat write must be included');
  }
  // Polling a folder result affects no work or delivery deadline. Feed the PC's result only between measured polls.
  const pollFolder=()=>page.call('folders',{hostId:m.pc.hostId});
  assert.equal((await stage('folderPending',pollFolder)).pending,true);
  const {folderRequest}=await m.pc.device('sync',idleBody);
  assert(folderRequest?.requestId);
  await m.pc.device('sync',{...idleBody,folderReply:{requestId:folderRequest.requestId,folders:[],truncated:false}});
  await count();
  assert.deepEqual((await stage('folderReady',pollFolder)).folders,[]);
  t.diagnostic('additional stages '+JSON.stringify(Object.fromEntries(
    ['hosts','expiredScreen','remoteIdlePC','folderPending','folderReady'].filter(k=>stats[k]).map(k=>[k,stats[k]]))));
  return {stats,totals};
}

// Default review of editable work: a different worker is created by DONE itself, not by a second lead instruction.
async function automaticReview(t){
  const events=[],meter=kvFixture(undefined,{startup:true}),opts={preload:meter.preload};
  const m=await setup(t,{...opts,look:null,events}),lead=await m.lease();
  assert.equal((await m.admin('dot-look',{dot})).look,'new');
  const {stats,stage,count,take,receive}=flowMeter(t,m,events,dot,meter);
  const file=join(m.f.root,'count.txt'),task='MADANG-SCOPE-V1: Edit count.txt in the disposable fixture.\nWrite the line count.';
  const doneBody='CHANGED\nSaved the count.',checkBody='UNCHANGED\nChecked the saved count.';
  await count();
  const a=await stage('authorStart',async()=>take(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:task,apply:true}),'spawn'));
  const send=await stage('authorInbox',()=>receive(a,task));
  const progress=await stage('authorREPORT',()=>send('REPORT','Counting lines.',1));
  writeFileSync(file,'2\n');
  const done=await stage('authorDONEandQueueReviewer',()=>send('DONE',doneBody));
  const b=await stage('reviewerControl',()=>take(null,'spawn',1));
  assert.notEqual(b.worker.id,a.worker.id);assert.equal(b.worker.rootId,a.worker.rootId);
  const review=await stage('reviewerInbox',()=>receive(b,body=>{
    assert(body.startsWith(task.split('\n')[0]+'\nAnother worker has done the task'));
    assert(body.includes('<task>\nWrite the line count.\n</task>'));
    assert(body.includes('<report>\n'+doneBody+'\n</report>'));
  }));
  assert.equal(readFileSync(file,'utf8'),'2\n');
  const checked=await stage('reviewerDONE',()=>review('DONE',checkBody));
  const total=sum(...Object.values(stats));
  assert.equal(total[2],18);assert.equal(events.length,2);
  assert(total[0]<=854 && total[1]<=253,'default review budget: '+total);
  // Lost answers never create another successor or another result. Do not count verification as work.
  for(const [retry,body,id] of [[send,doneBody,done.id],[review,checkBody,checked.id]]){
    const r=await retry('DONE',body);assert.deepEqual([r.id,r.duplicate],[id,true]);
  }
  const {messages,nextSeq}=await lead.tool('mail_read',{for:'pc',job:m.job,afterSeq:0});
  const reports=messages.filter(r=>r.from===a.worker.id || r.from===b.worker.id);
  assert.deepEqual(reports.map(r=>[r.id,r.kind,r.replyTo]),
    [[progress.id,'REPORT',send.task],[done.id,'DONE',send.task],[checked.id,'DONE',review.task]]);
  assert.deepEqual(reports[1].takenOverBy,{worker:b.worker.id,task:review.task});assert.equal(reports[2].takesOver,send.task);
  assert.deepEqual((await lead.tool('mail_read',{for:'pc',job:m.job,afterSeq:nextSeq})).messages,[]);
  assert.equal((await m.get(a.worker.id)).state,'idle');assert.equal((await m.get(b.worker.id)).retireReason,'checked');
  assert.equal(events.length,2);assert.equal(new Set(events.map(e=>e.eventId)).size,2);
  t.diagnostic('automatic review '+JSON.stringify({stages:stats,total}));
}

test('a job, its follow-up and a check stay within their row and request budgets',scenario);
test('an automatic second look stays within its row and request budget',automaticReview);
