// All measurements are real SqlStorage cursors from disposable Workers. Seed
// only the stopped fixture, never the user's store. Keep live work constant
// and grow the number of finished records behind it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {scoped,codeOf} from './dot-call-fixture.mjs';
import {dot,setup} from './dot-fixture.mjs';
import {kvFixture} from './kv-fixture.mjs';
import {manager,takeOver,trustedBrowser} from './trust-fixture.mjs';

// A PC with one project room and one Dot, and what its PC and a lead there do.
async function server(t,options) {
  const x=await setup(t,options),{hostId}=x.pc,lead=await x.lease();
  const sync=(fields={})=>x.pc.device('sync',{hostId,...fields});
  const register=()=>sync({workRegistration:{v:1,grants:[{grantRef:'reader',label:'Reader'}],specs:[]}});
  // Started by the Dot, done with its first task and ready for another.
  const ready=async()=>{
    const {id}=(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped('a'),apply:true})).workers[0];
    await x.work(id);
    return x.get(id);
  };
  return {...x,hostId,lead,sync,register,ready};
}
async function signInPage(m){
  const verifier=randomBytes(32).toString('base64url'), params={client_id:m.client_id,redirect_uri:m.uri,resource:m.f.base+'/mcp'};
  const page=await fetch(m.f.base+'/authorize?'+new URLSearchParams({...params,scope:'mail',state:'s',response_type:'code',
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}));
  const handle=(await page.text()).match(/name="handle" value="([^"]+)"/)[1],headers={Origin:m.f.base,Cookie:page.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};
  return {
    ask:async()=>(await (await fetch(m.f.base+'/authorize/status',{method:'POST',headers,body:new URLSearchParams({handle})})).json()).state,
    async finish(){
      const consent=await fetch(m.f.base+'/authorize',{method:'POST',redirect:'manual',headers,body:new URLSearchParams({handle,scope:'mail',decision:'check'})});
      assert.equal(consent.status,302);
      const code=new URL(consent.headers.get('location')).searchParams.get('code');
      const token=await fetch(m.f.base+'/oauth/token',{method:'POST',body:new URLSearchParams({...params,grant_type:'authorization_code',code,code_verifier:verifier})});
      assert.equal(token.status,200);
      return (await token.json()).access_token;
    },
  };
}
function mailbox(m) {
  const root=join(m.f.home,'storage');
  for(const path of readdirSync(root,{recursive:true}).filter(p=>p.endsWith('.sqlite'))){
    const db=new DatabaseSync(join(root,path));
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_runs'").get())return db;
    db.close();
  }
  throw Error('No fixture mailbox');
}

function seed(m,scale) {
  const db=mailbox(m);
  const then=Date.now()-2*86400000, n=100*scale;
  const base=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='messages'").get().seq;
  try {
    db.exec('BEGIN');
    db.prepare('UPDATE console_hosts SET seen=? WHERE host_id=?').run(then,m.hostId);
    db.prepare("INSERT INTO console_hosts VALUES('other','PC 2','unrelated',NULL,?)").run(then);
    db.exec(`CREATE TEMP TABLE history(i INTEGER PRIMARY KEY,job TEXT,host TEXT,root TEXT,at INTEGER);
      CREATE TEMP TABLE seqs(i INTEGER PRIMARY KEY);
      WITH RECURSIVE nums(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM nums WHERE i<${50*n})
        INSERT INTO seqs SELECT i FROM nums;`);
    db.prepare(`INSERT INTO history SELECT i,
      CASE WHEN i=1 THEN ? ELSE 'console/p'||printf('%032x',i) END,
      CASE WHEN i%2=1 THEN ? ELSE 'other' END, 'dr'||printf('%024x',i), ?+i FROM seqs WHERE i<=?`).run(m.job,m.hostId,then,n);
    db.exec(`INSERT INTO rooms(job,state,created_at,closed_at) SELECT job,CASE WHEN i=2 THEN 'open' ELSE 'closed' END,at,
        CASE WHEN i>2 THEN at END FROM history WHERE i>1;
      INSERT INTO console_rooms SELECT job,'host:'||job FROM history WHERE i>1;
      INSERT INTO console_projects SELECT job,host,'p'||i,1 FROM history WHERE i BETWEEN 2 AND 4;
      INSERT INTO console_extra_rooms SELECT job,'console/p'||printf('%032x',3+(i+1)%2),'Room '||i,'req'||i
        FROM history WHERE i>4;
      INSERT INTO agent_keys(id,label,rooms,hash,created_at,expires_at)
        SELECT 'profile'||i,'local'||i,json_array(job),'device-only',at,253402300799000 FROM history WHERE i>2;
      INSERT INTO console_profiles SELECT job,'local'||i,'profile'||i,'codex' FROM history WHERE i>2;
      INSERT INTO subscriptions(id,grant_id,event,args,url,secret,expires_at,state,created_at,updated_at)
        SELECT 'old'||i,'unused'||i,'mail.received','{}','unused','fixture',at,
          CASE WHEN i%2=0 THEN 'active' ELSE 'stopped' END,at,at FROM history;
      INSERT INTO dot_roots(root_id,dot,connection_id,role_revision,state,created_at,retired_at)
        SELECT root,'dot','old'||i,'rev'||i,'retired',at,at FROM history;
      INSERT INTO dot_agents(agent_id,root_id,kind,controller,job,path,state,created_at,retired_at)
        SELECT 'dw'||printf('%024x',s.i),h.root,'worker','owner',h.job,'/root/w'||s.i,'retired',h.at,h.at
        FROM seqs s JOIN history h ON h.i=(s.i-1)%${n}+1 WHERE s.i<=${3*n};
      INSERT INTO dot_requests SELECT 'owner','old'||i,printf('%064x',i),'spawn',${then} FROM seqs WHERE i<=${3*n};
      INSERT INTO dot_operations(op_id,agent_id,root_id,controller,request,ordinal,kind,job,control_id,outcome,created_at,updated_at)
        SELECT 'op'||s.i,'dw'||printf('%024x',s.i),h.root,'owner','old'||s.i,0,'spawn',h.job,'oldcontrol'||s.i,'done',h.at,h.at
        FROM seqs s JOIN history h ON h.i=(s.i-1)%${n}+1 WHERE s.i<=${3*n};
      INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at,reply_to)
        SELECT 'm'||(s.i+${base}),h.job,CASE WHEN s.i<=${30*n} THEN 'pc' ELSE 'local' END,
          CASE WHEN s.i<=${30*n} THEN 'pc' ELSE 'desk' END,CASE WHEN s.i<=${30*n} THEN 'desk' ELSE 'pc' END,
          CASE WHEN s.i<=${30*n} THEN 'INSTRUCTION' ELSE 'DONE' END,'x','old'||s.i,'h',1,h.at,
          CASE WHEN s.i>${30*n} THEN 'm'||(s.i+${base}-${30*n}) END
        FROM seqs s JOIN history h ON h.i=(s.i-1)%${n}+1;
      INSERT INTO console_tasks(id,job,target,instruction,state,expires,updated,accepted)
        SELECT 'm'||(s.i+${base}),h.job,'desk','m'||(s.i+${base}),CASE WHEN s.i<=${20*n} THEN 'DONE' ELSE 'cancelled' END,
          h.at,h.at,CASE WHEN s.i<=${20*n} THEN 'm'||(s.i+${base}+${30*n}) END
        FROM seqs s JOIN history h ON h.i=(s.i-1)%${n}+1 WHERE s.i<=${30*n};
      INSERT INTO console_approvals SELECT id,job,id,'read','x','consumed',expires FROM console_tasks;
      INSERT INTO deliveries(subscription_id,event_id,body,attempt,next_at,state,last_status,last_at)
        SELECT 'old','evt_m'||(i+${base}),'{}',1,${then}+i,'delivered',200,${then}+i FROM seqs;
      INSERT INTO work_requests(controller_id,request_id,action,input_hash,status,receipt_json,created_at,committed_at)
        SELECT 'owner','old'||i,'assign',printf('%064x',i),'committed','{}',${then},${then} FROM seqs WHERE i<=${2*n};
      INSERT INTO work_runs(run_id,job,root_instruction_id,controller_kind,controller_id,assignee_kind,assignee_id,
          host_id,verify_mode,max_external_runs,deadline_at,state,current_attempt_id,current_generation,created_at,updated_at,closed_at)
        SELECT 'wr_'||printf('%024x',s.i),h.job,'m'||(s.i+${base}),'owner','owner','console_pc','desk',h.host,'none',1,h.at,
          'failed','wa_'||printf('%024x',s.i),1,h.at,h.at,h.at
        FROM seqs s JOIN history h ON h.i=(s.i-1)%${n}+1 WHERE s.i<=${2*n};
      INSERT INTO work_attempts(attempt_id,run_id,generation,controller_id,request_id,cause,outcome,created_at,updated_at)
        SELECT 'wa_'||printf('%024x',i),'wr_'||printf('%024x',i),1,'owner','old'||i,'initial','failed',${then},${then}
        FROM seqs WHERE i<=${2*n};
      INSERT INTO work_bindings(request_id,op,run_id,attempt_id,host_id,request_json,request_digest,status,created_at,updated_at)
        SELECT 'b'||run_id,'bind',run_id,current_attempt_id,host_id,'{}',printf('%064x',1),'superseded',created_at,updated_at FROM work_runs;
      INSERT INTO work_result_requests(run_id,attempt_id,result_id,host_id,state,created_at,updated_at)
        SELECT run_id,current_attempt_id,'result'||run_id,host_id,'superseded',created_at,updated_at FROM work_runs;
      INSERT INTO work_state_queries(query_id,purpose,run_id,attempt_id,host_id,expires_at,status,created_at)
        SELECT 'q'||run_id,'resume',run_id,current_attempt_id,host_id,updated_at,'completed',created_at FROM work_runs;
      INSERT INTO work_decisions(decision_ref,run_id,attempt_id,host_id,action,actor_kind,actor_id,acknowledged_at,created_at)
        SELECT 'd'||run_id,run_id,current_attempt_id,host_id,'resume','owner','owner',updated_at,created_at FROM work_runs;`);
    // Earlier events of a Dot that stays connected are never deliverable again.
    db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at)
      SELECT 'oldcontrol'||i,?,'pc','pc',?,'INSTRUCTION','x','bell'||i,'h',4,at FROM history`).run('~agent/'+m.worker.rootId,dot);
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally { db.close(); }
}

// A real eviction between polls is different from an empty projection cache.
// Include a day of cloud mail, some of it already archived: only its notes stay (mail/usage.ts).
// Keep it in a control room, outside the Console projection.
const CONTROL='~agent/dr'+'0'.repeat(24);
function recentMail(m,n) {
  const db=mailbox(m), then=Date.now()-2*3600000;
  try {
    db.exec('BEGIN');
    db.prepare('UPDATE console_hosts SET seen=? WHERE host_id=?').run(then,m.hostId);
    db.prepare(`WITH RECURSIVE nums(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM nums WHERE i<?)
      INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at)
      SELECT 'recent'||i,?,'cloud','dot','pc','REPORT','a','report'||i,'h',1,? FROM nums`)
      .run(n*3/4,CONTROL,then);
    db.prepare(`WITH RECURSIVE nums(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM nums WHERE i<?)
      INSERT INTO sent_totals SELECT 'cloud',?,i-1,i-1,1 FROM nums`).run(n,then);
    // Agents this PC knows but has not installed. A sync reads only those the room can use.
    db.prepare(`WITH RECURSIVE nums(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM nums WHERE i<?)
      INSERT INTO console_bindings SELECT ?,'absent'||i,'absent'||i,0 FROM nums`).run(n/10,m.job);
    db.exec('COMMIT');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM dot_agents WHERE kind='worker' AND retired_at IS NULL").get().n,0);
  } finally {db.close();}
}

for(const n of [200,600])
test('SQL rows after real Mailbox eviction with '+n+' recent sends',async t=>{
  const meter=kvFixture({startup:true});
  const m=await server(t,{preload:meter.preload});
  await m.f.stop();
  recentMail(m,n);
  await m.f.start({test:true,preload:meter.preload});
  await meter.counts(m.f);
  const stats={};
  async function cold(name,fn,options) {
    await meter.evict(m.f);
    const result=await fn();
    const r=await meter.counts(m.f,options);
    assert.equal(r.queries['PRAGMA table_info(state)']?.[2],1,'one new constructor for '+name);
    stats[name]=[r.rowsRead,r.rowsWritten];
    assert.equal(r.list,0);
    for(const q of Object.keys(r.queries)) {
      assert.doesNotMatch(q,/\b(?:CREATE|ALTER) (?:UNIQUE )?(?:TABLE|VIEW|INDEX|TRIGGER)\b/i);
      assert.doesNotMatch(q,/SUM\(created_at>\?\)/);
    }
    return result;
  }
  await cold('constructor',()=>{});
  assert.equal((await cold('sync',()=>m.sync())).rooms.length,1);
  assert.equal((await cold('immediate',()=>m.sync())).rooms.length,1);
  assert((await cold('console',()=>m.web('rooms'))).rooms.some(r=>r.job===m.job));
  assert((await cold('room',()=>m.web('room?job='+encodeURIComponent(m.job)))).targets.some(d=>d.dotConnected));
  assert.equal((await cold('root',()=>m.call(m.root,'mail_status',{}))).dots.find(d=>d.label===dot).connections,1);
  assert.equal((await cold('dot',()=>m.call(m.cloud,'mail_status',{}))).role,'workers');
  await cold('alarm',()=>{},{alarm:true});
  t.diagnostic(JSON.stringify(stats));
  const limits={constructor:[12,0],sync:[33,1],immediate:[32,0],console:[41,0],room:[135,0],
    root:[45,0],dot:[23,0],alarm:[23,0]};
  for(const [op,[read,write]] of Object.entries(limits)) {
    assert(stats[op][0]<=read && stats[op][1]<=write,`${op}: ${stats[op]} exceeds ${read},${write}`);
  }
  assert.equal(stats.sync[1],1,'only the due host heartbeat writes');
});

test('a cold open reads outstanding controls without scanning an idle worker’s completed turns',async t=>{
  const meter=kvFixture({startup:true}),m=await server(t,{preload:meter.preload});
  const worker=await m.ready();
  await meter.evict(m.f);
  const before=await meter.counts(m.f);
  await m.f.stop();
  const db=mailbox(m);
  try {
    db.exec(`BEGIN;
      CREATE TEMP TABLE turns(i INTEGER PRIMARY KEY);
      WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<600)
        INSERT INTO turns SELECT i FROM ids;
      INSERT INTO dot_requests SELECT 'owner','past'||i,'h','dispatch',1 FROM turns`);
    db.prepare(`INSERT INTO dot_operations(op_id,agent_id,root_id,controller,request,ordinal,kind,job,task_id,control_id,
        result_id,outcome,created_at,updated_at)
      SELECT 'op'||i,?,?,'owner','past'||i,0,'dispatch',?,'task'||i,'control'||i,'result'||i,'done',1,1 FROM turns`)
      .run(worker.id,worker.rootId,m.job);
    db.exec('COMMIT');
  } finally {db.close();}
  await m.f.start({test:true,preload:meter.preload});
  const r=await meter.counts(m.f);
  t.diagnostic(JSON.stringify({empty:before.rowsRead,withHistory:r.rowsRead}));
  assert.deepEqual([r.rowsRead,r.rowsWritten],[before.rowsRead,0]);
  assert(r.rowsRead<=12);
  assert.equal((await m.get(worker.id)).state,'idle');
});

async function run(t,scale) {
  const meter=kvFixture();
  const consolePassword=randomBytes(24).toString('base64url');
  const m=await server(t,{preload:meter.preload,password:consolePassword});
  await m.register();
  m.worker=await m.ready();
  await m.f.stop();
  seed(m,scale);
  await m.f.start({test:true,preload:meter.preload});
  const options={trace:true,listDown:true}, stats={};
  const count=extra=>meter.counts(m.f,{...options,...extra});
  const measure=async(name,fn,extra)=>{
    await count();
    const result=await fn();
    const r=await count(extra);
    stats[name]=[r.rowsRead,r.rowsWritten];
    assert.equal(r.list,0);
    if(process.env.MADANG_TEST_TRACE_ROWS) {
      const hot=Object.entries(r.queries).sort((a,b)=>b[1][0]-a[1][0]).slice(0,10);
      for(const [q,[n,w,c]] of hot)if(n>=5)console.log(name,n,w,c,q.slice(0,180));
    }
    return result;
  };
  await m.web('hosts');
  const room=()=>m.web('room?job='+encodeURIComponent(m.job));
  await measure('coldRooms',()=>m.web('rooms'));
  const before=await measure('coldRoom',room);
  assert.equal((await measure('idle',()=>m.sync())).rooms.length,1);
  assert.equal((await measure('immediate',()=>m.sync())).rooms.length,1);
  assert.equal((await measure('registered',()=>m.register())).rooms.length,1);
  // The PC was away for days. That it is back is news for an open page. Its regular words are not.
  await m.web('rooms');await room();
  await measure('rooms',()=>m.web('rooms'));
  assert.deepEqual((await measure('room',room)).messages,before.messages);
  const small=await measure('room20',()=>m.web('room?job='+encodeURIComponent(m.job)+'&limit=20'));
  assert(small.more && small.messages.length<before.messages.length);
  await measure('older20',()=>m.web('room-older?job='+encodeURIComponent(m.job)+'&before='+small.oldest+'&limit=20'));
  await measure('hosts',()=>m.web('hosts'));
  await measure('status',()=>m.call(m.root,'mail_status',{}));
  const {lastSeq}=(await m.lead.tool('mail_status',{job:m.job})).room;
  const wait=()=>m.lead.tool('mail_wait',{for:'pc',job:m.job,afterSeq:lastSeq,timeoutSeconds:1});
  await wait();
  await measure('wait',wait);
  await measure('afterWait',room);
  await measure('list',()=>m.admin('dot-worker-list',{allControllers:true}));
  await measure('summary',()=>m.lead.tool('mail_admin',{action:'work-summary',job:m.job}));
  await measure('alarm',()=>{}, {alarm:true});
  const sent=await measure('send',()=>m.call(m.root,'mail_send',{job:m.job,to:'desk',kind:'NOTICE',body:'x',clientRequestId:randomUUID()}));
  assert((await measure('changedRoom',room)).messages.some(r=>r.id===sent.id));
  // A lead starts a worker, looks at it ten times while it works, and has its result.
  const id=await measure('start',async()=>{
    const {id}=(await m.lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped('b'),apply:true})).workers[0];
    const d=await m.deliver(id);
    assert.match(codeOf(d),/^dc/);
    assert.equal((await m.mail.read(id,m.job)).messages.length,1);
    return id;
  });
  const lookup=()=>m.get(id);
  assert.equal((await measure('lookup',lookup)).state,'busy');
  await measure('finish',async()=>{
    for(let i=1;i<10;i++)assert.equal((await lookup()).state,'busy');
    await m.finish(id);
    assert.equal((await lookup()).state,'idle');
  });
  stats.task=[0,1].map(i=>stats.start[i]+stats.lookup[i]+stats.finish[i]);
  const keys=await takeOver(m.f,{preload:meter.preload});
  const security=manager(m.f.base,m.f.base,m.root,keys), browser=trustedBrowser(m.f);
  await browser.call('auth/password',{password:consolePassword});
  const request=await browser.call('auth/trust',{action:'request',name:'test browser'});
  const row=(await security()).requests.find(r=>r.code===request.code);
  await security({action:'approve',id:row.id,access:'approve'});
  await browser.call('auth/trust',{action:'status'});
  await browser.call('session');
  const signedRoom=()=>browser.call('room?job='+encodeURIComponent(m.job));
  const signedRooms=()=>browser.call('rooms');
  await signedRooms();
  await signedRoom();
  await measure('signedHosts',()=>browser.call('hosts'));
  // The page sends the mark of its last answer. For half a minute it hears that nothing is new.
  const marks=[(await measure('signedRooms',signedRooms)).mark,(await measure('signedRoom',signedRoom)).mark];
  const same=[await measure('sameRooms',()=>browser.call('rooms?since='+marks[0])),
    await measure('sameRoom',()=>browser.call('room?job='+encodeURIComponent(m.job)+'&since='+marks[1]))];
  assert.deepEqual(same.map(r=>r.same),[true,true]);
  // The connection window and the sign-in page both ask every two seconds: neither may write.
  await security({action:'accept'});
  const page=await signInPage(m);
  const [asked]=(await measure('windowPoll',()=>security({action:'accept-status'}))).accept.requests;
  assert.equal(await measure('pagePoll',page.ask),'pending');
  await security({action:'approve',id:asked.id,dot:'dot5'});
  const poll=async()=>(await security({action:'accept-status',request:asked.id})).dot;
  assert.deepEqual(await poll(),{label:'dot5',connected:false,subscribed:false});
  await count({listDown:false}); // Normal OAuth setup, outside the measured read-only status poll.
  await m.subscribe(await page.finish(),'dot5');
  assert.deepEqual(await measure('dotPoll',poll),{label:'dot5',connected:true,subscribed:true});
  await measure('cleanup',()=>{},{cleanup:true});
  t.diagnostic(JSON.stringify(stats));
  return stats;
}

// Upper bounds apply unchanged with 3x more completed work. Two open rooms,
// one Dot worker and one registration of the PC stay live at both volumes.
const limits={
  idle:[32,1], immediate:[32,0], registered:[33,0],
  coldRooms:[200,0],coldRoom:[990,0],changedRoom:[940,0],
  rooms:[17,0],room:[84,0],room20:[480,0],older20:[310,0],hosts:[15,0],afterWait:[84,0],
  signedRooms:[26,1],signedRoom:[101,1],signedHosts:[24,1],sameRooms:[14,1],sameRoom:[14,1],
  // Which of the hundred labels have a connection takes two rows for each that has, and two more.
  status:[26,0],wait:[23,3],list:[11,0],summary:[32,0],
  // The alarm also asks whether a lead has a part to start or can go on: once when it runs, once for its next time.
  // And so it does for starts that wait for a place at ChatGPT.
  // And whether a worker has been silent for long: one row each time.
  alarm:[16,0],send:[20,16],lookup:[11,0],task:[570,155],cleanup:[380,3],
  windowPoll:[12,0],pagePoll:[6,0],dotPoll:[12,0],
};
// Steady state on a day with two 15 s PCs, a signed 6 s foreground
// Console with its 30 s host list, one lead that waits 40 s at a time, and 100 short tasks.
// Every fifth answer of the Console is a full one. Allow two projection rebuilds per task, hourly cleanup, both browser
// timestamps once a minute, and two deadline deletion writes per task.
function daily(stats) {
  const projected=[0,1].map(i=>11520*stats.idle[i]+2880*(stats.signedRoom[i]+stats.signedRooms[i])+11520*(stats.sameRoom[i]+stats.sameRooms[i])+
    2880*stats.signedHosts[i]+2160*stats.wait[i]+100*stats.task[i]+24*stats.cleanup[i]);
  projected[0]+=200*(stats.coldRoom[0]+stats.coldRooms[0]-stats.room[0]-stats.rooms[0]);
  projected[1]+=2*1440+2*100;
  return projected;
}
const current={};
for(const scale of [1,3]){
  test('SQL rows '+scale+'x',async t=>{
    const stats=await run(t,scale);
    assert(stats.idle[0]>0 && stats.task[1]>0);
    for(const [op,[read,write]] of Object.entries(limits)){
      assert(stats[op][0]<=read && stats[op][1]<=write,`${op}: ${stats[op]} exceeds ${read},${write}`);
    }
    const projected=daily(stats);
    t.diagnostic(JSON.stringify({projected}));
    assert(projected[0]<4000000 && projected[1]<95000);
    for(const name of ['idle','immediate','registered']){
      if(current[name])assert.deepEqual(stats[name],current[name],name+' grew with history');
      current[name]=stats[name];
    }
  });
}

test('sync keeps eligible pending work, wakes cloud mail and cancels even after closing a named room',async t=>{
  const m=await server(t);
  m.worker=await m.ready();
  await m.f.stop();
  seed(m,1);
  const db=mailbox(m),now=Date.now();
  const job=i=>'console/p'+i.toString(16).padStart(32,'0');
  try {
    db.exec('BEGIN');
    for(const i of [5,7]) {
      db.prepare("UPDATE rooms SET state='open',closed_at=NULL WHERE job=?").run(job(i));
      db.prepare('UPDATE console_extra_rooms SET default_job=? WHERE job=?').run(m.job,job(i));
    }
    const instruction=db.prepare('SELECT id FROM console_tasks WHERE job=? LIMIT 1').get(m.job).id;
    const insert=db.prepare('INSERT INTO console_tasks(id,job,target,instruction,state,expires,updated) VALUES(?,?,?,?,?,?,?)');
    for(const [id,room,state,ago] of [
      ['queue1',m.job,'queued',0],['queue2',m.job,'queued',0],['cloud',m.job,'pc_wait',0],
      ['old-claim',job(5),'claimed',31000],['fresh-claim',job(7),'claimed',0],
      ['closed',job(9),'queued',0],['other',job(2),'queued',0],
      ['closed-stop',job(9),'cancelled',1000],['old-stop',job(9),'cancelled',86400001],
      ['other-stop',job(2),'cancelled',1000],['default-stop',m.job,'cancelled',1000],
    ])insert.run(id,room,dot,instruction,state,now+100000,now-ago);
    db.exec('COMMIT');
  } finally {db.close();}
  await m.f.start({test:true});
  const reply=await m.sync();
  assert.deepEqual(reply.rooms.map(r=>r.job).sort(),[m.job,job(5),job(7)].sort());
  assert.deepEqual(reply.pending.sort(),[m.job,job(5)].sort());
  assert.deepEqual(reply.cancelled.sort(),['closed-stop','default-stop']);
  await m.f.stop();
  const saved=mailbox(m);
  try {assert.equal(saved.prepare("SELECT state FROM console_tasks WHERE id='cloud'").get().state,'sent');}
  finally {saved.close();}
});

test('a busy room with 5,000 messages and 3,000 finished tasks has bounded repeat polls',async t=>{
  const meter=kvFixture(),m=await server(t,{preload:meter.preload});
  m.worker=await m.ready();
  await m.f.stop();
  seed(m,1);
  const db=mailbox(m);
  try {
    db.exec('BEGIN');
    db.prepare("UPDATE messages SET job=? WHERE job GLOB 'console/*'").run(m.job);
    for(const table of ['console_tasks','console_approvals'])db.prepare('UPDATE '+table+' SET job=?').run(m.job);
    db.exec('COMMIT');
  } finally {db.close();}
  await m.f.start({test:true,preload:meter.preload});
  const open=async()=>{
    const rooms=await m.web('rooms');
    const room=await m.web('room?job='+encodeURIComponent(m.job));
    // The last 200 are results. What the owner asked for last is older and stays in front of them.
    assert.deepEqual([room.messages.length,room.messages.filter(m=>m.kind==='INSTRUCTION').length,room.messages[0].kind,room.more],
      [201,1,'INSTRUCTION',true]);
    return {rooms,room};
  };
  await m.sync();
  await meter.counts(m.f,{trace:true});
  const before=await open();
  const cold=await meter.counts(m.f);
  if(process.env.MADANG_TEST_TRACE_ROWS)for(const [q,[n]] of Object.entries(cold.queries))
    if(n>100)console.log('dense',n,q.slice(0,140));
  const again=await open();
  const warm=await meter.counts(m.f);
  if(process.env.MADANG_TEST_TRACE_ROWS)for(const [q,[n,,c]] of Object.entries(warm.queries))
    if(n>3)console.log('dense warm',n,c,q.replace(/\s+/g,' ').slice(0,140));
  assert.deepEqual(again.room.messages,before.room.messages);
  assert.deepEqual(again.rooms.rooms,before.rooms.rooms);
  t.diagnostic(JSON.stringify({cold:[cold.rowsRead,cold.rowsWritten],warm:[warm.rowsRead,warm.rowsWritten]}));
  // The first look at a long room saves who wrote to whom and which questions are open, each a row and its key.
  assert(cold.rowsRead<35000 && cold.rowsWritten<=4);

  // What a page size costs. Each look at the room follows a change in it, as it does for an open page: nothing saved answers it.
  const stats={},at='room?job='+encodeURIComponent(m.job);
  const cost=async(name,fn)=>{
    await meter.counts(m.f,{trace:true});
    const result=await fn(),r=await meter.counts(m.f);
    if(process.env.MADANG_TEST_TRACE_ROWS)for(const [q,[n,,c]] of Object.entries(r.queries).sort((a,b)=>b[1][0]-a[1][0]).slice(0,8))
      if(n>20)console.log(name,n,c,q.replace(/\s+/g,' ').slice(0,140));
    stats[name]=[r.rowsRead,r.rowsWritten];
    return result;
  };
  const change=()=>m.call(m.root,'mail_send',{job:m.job,to:'desk',kind:'NOTICE',body:'x',clientRequestId:randomUUID()});
  const told=before.room.messages.at(-1).replyTo;
  let page;
  for(const n of [20,50,100,200]){
    await change();
    page=await cost('room'+n,()=>m.web(at+'&limit='+n));
    assert.deepEqual([page.messages.length>=n,page.messages.length<=n+3,page.more],[true,true,true]);
    await cost('same'+n,()=>m.web(at+'&limit='+n));
    if(n===200)continue;
    // One page further back, among results and among instructions, and with nothing new since. The page keeps what it got.
    for(const [kind,id] of [['results',page.oldest],['instructions',told]]){
      const older=await cost('older'+n+' '+kind,()=>m.web('room-older?job='+encodeURIComponent(m.job)+'&before='+id+'&limit='+n));
      assert.deepEqual([older.messages.length,older.more],[n,true]);
    }
  }
  await change();
  const task=await cost('room20 with a task',()=>m.web(at+'&limit=20&task='+told));
  assert.deepEqual(task.task.ids.length,2);
  await change();
  await cost('rooms',()=>m.web('rooms'));
  await cost('sameRooms',()=>m.web('rooms'));
  t.diagnostic(JSON.stringify(stats));
  assert(warm.rowsRead<120 && warm.rowsWritten===0);
  // 7,000 of each look after a change find the results to accept among the 3,000 tasks, whatever the page size.
  const most={room20:8500,room50:9200,room100:10400,room200:12600,'room20 with a task':8500,rooms:7300,sameRooms:20,
    'older20 results':500,'older20 instructions':500,'older50 results':1150,'older50 instructions':1150,'older100 results':2200,'older100 instructions':2200};
  for(const [name,[read,written]] of Object.entries(stats))
    assert(read<(most[name]??120) && written===0,`${name}: ${read},${written}`);
});

test('the rooms a lead made cost the open list a few rows each, and none while nothing changes',async t=>{
  const meter=kvFixture(),m=await server(t,{preload:meter.preload}),cost=[],again=[];
  for(const n of [10,60]){
    await m.f.stop();
    const db=mailbox(m);
    try{
      db.exec(`WITH RECURSIVE nums(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM nums WHERE i<${n})
        INSERT OR IGNORE INTO rooms(job,state,created_at) SELECT 'lead/r'||i,'open',${Date.now()} FROM nums;
        INSERT OR IGNORE INTO console_rooms(job,device) SELECT job,'cli:'||job FROM rooms WHERE job GLOB 'lead/r*'`);
    }finally{db.close();}
    await m.f.start({test:true,preload:meter.preload});
    await m.web('rooms');
    await m.call(m.root,'mail_send',{job:m.job,to:'desk',kind:'NOTICE',body:'x',clientRequestId:randomUUID()});
    await meter.counts(m.f,{trace:true});
    assert.equal((await m.web('rooms')).rooms.filter(r=>r.cli).length,n);
    cost.push((await meter.counts(m.f)).rowsRead);
    await m.web('rooms');
    again.push((await meter.counts(m.f)).rowsRead);
  }
  t.diagnostic(cost.join(' ')+' · '+again.join(' '));
  assert((again[1]-again[0])/50<=2);
  assert((cost[1]-cost[0])/50<=10,'rows for each room: '+(cost[1]-cost[0])/50);
});

test('Console refresh reflects a task state change without a new message or a new revision',async t=>{
  const m=await server(t);
  const assigneeId=(await m.sync()).rooms[0].bindings[0].id;
  await m.admin('work-assign',{job:m.job,request:randomUUID(),assigneeKind:'console_pc',assigneeId,readOnly:true,body:'Read.',
    maxExternalRuns:2,deadlineAt:Date.now()+3600000});
  const room=()=>m.web('room?job='+encodeURIComponent(m.job));
  const queued=await room();
  assert.deepEqual((await room()).messages,queued.messages);
  const [task]=(await m.pc.device('claim',{job:m.job,labels:[assigneeId]})).tasks;
  assert.equal(queued.messages.find(r=>r.id===task.id).state,'queued');
  await m.pc.device('events',{job:m.job,id:task.id,state:'started'});
  const started=await room();
  assert.equal(started.revision,queued.revision);
  assert.equal(started.messages.find(r=>r.id===task.id).state,'started');
});
