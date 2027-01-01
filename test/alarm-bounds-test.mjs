// Whatever waits without an end must not wake the server every minute for ever.
import assert from 'node:assert/strict';
import test from 'node:test';
import {clocked,HOUR,MINUTE} from './clock-fixture.mjs';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {scoped} from './dot-call-fixture.mjs';

test('a result that waits for a new worker is the last word once none can come',async t=>{
  const x=await clocked(t);
  const d=x.dot.dot;
  d.mode='manual';
  x.ok(await x.box.admin('dot-look',{dot:'dot',look:'new'}));
  const w=await x.spawn('Repair the parser.');
  const op=x.service().currentOperation(w);
  const cjob='~agent/'+op.root_id;

  // 1. Carrier ACKs and worker sends early DONE before spawned report -> inserts dot_pending_looks.
  x.ok(await x.say(d,{job:cjob,kind:'ACK',replyTo:op.control_id,fromLabel:'dot',
    body:'ACK',clientRequestId:'ACK-'+op.control_id}));
  x.ok(await x.talk(w,'DONE',{body:'Written, not reviewed.'}));

  // 2. New work is held before the carrier confirms the spawn, and stays so.
  x.service().set('control_pause','1');
  const path=x.one('SELECT path FROM dot_agents WHERE agent_id=?',w).path;
  x.ok(await x.say(d,{job:cjob,kind:'DONE',strictDone:true,replyTo:op.control_id,fromLabel:'dot',
    body:'DONE',clientRequestId:'DONE-'+op.control_id,
    agentResult:{v:1,phase:'spawn',root:op.root_id,control:op.control_id,worker:w,path,status:'spawned'}}));

  // 3. Advance 24h, then count alarms during hours 24..48.
  await x.pass(24*HOUR);
  let alarmsInSecondDay=0;
  await x.pass(24*HOUR,()=>{alarmsInSecondDay++;});

  const pending=x.one('SELECT again FROM dot_pending_looks WHERE op_id=?',op.op_id);
  assert.equal(alarmsInSecondDay,0,
    `infinite 60s alarm loop: fired ${alarmsInSecondDay} times in hours 24..48; pending.again=${pending?.again}`);
});

test('an audit in which nothing is new any more is cleared as well',async t=>{
  const x=await clocked(t),kept=90*24*HOUR,now=x.now+2*HOUR,left=()=>x.one('SELECT COUNT(*) AS n FROM audit').n;
  x.db.exec('DELETE FROM audit');
  for(const at of [now-kept-2,now-kept-1,now-kept])x.db.prepare("INSERT INTO audit(at,principal,action,result) VALUES(?,'pc','test','ok')").run(at);
  x.service().maybeCleanup(now);
  assert.equal(left(),1);
  x.service().maybeCleanup(now+HOUR);
  assert.equal(left(),0);
});

test('a worker silent for more than four hours costs a look every few hours',async t=>{
  const x=await clocked(t);
  const d=x.dot.dot;
  x.ok(await x.box.admin('dot-look',{dot:'dot',look:'off'}));
  const w=await x.spawn('Long running task.');
  const op=x.service().currentOperation(w);
  const cjob='~agent/'+op.root_id;
  const auth={authenticatedDot:d.label,authenticatedBinding:d.binding};
  // Grab the one-time code before settle delivers the spawn, then let the worker read its inbox with its thread id.
  const dotInbox=x.ok(await x.box.read('cloud',{for:'dot',job:cjob,afterSeq:0,...auth},undefined,'dot'));
  const code=dotInbox.messages.find(m=>m.id===op.control_id).dotAgent.args.message.match(/dc[0-9a-f]{32}/)[0];
  await x.pass(1000); // Delivery fires and Dot delivers spawn -> worker is busy, op outcome='sent'.
  const acc=x.ok(await x.box.status('cloud',{access:code},undefined,[],{dot:'dot',binding:d.binding,grantId:d.grant}));
  x.ok(await x.box.read('cloud',{for:w,job:x.job,access:acc.agent.access,afterSeq:0,
    authenticatedThread:'thr_worker_1',...auth},undefined,'dot'));

  // Worker stays busy and silent past the 4-hour cutoff (ENOUGH = 4h); Dot still lists it as running.
  await x.pass(6*HOUR);
  const checksBefore=x.one("SELECT COUNT(*) AS n FROM dot_operations WHERE kind='check'").n;

  // Measure the next 24 hours (hours 6..30): per “A quiet worker” in docs/lead-stuck.md and src/dot/quiet.ts,
  // ordinary workers stop being checked after 4 hours, so alarms must stop repeating.
  let alarms=0;
  await x.pass(24*HOUR,()=>{alarms++;});

  const checksAfter=x.one("SELECT COUNT(*) AS n FROM dot_operations WHERE kind='check'").n;
  const quietKey=x.one("SELECT v FROM state WHERE k='quiet_check'")?.v??null;
  assert(alarms<=6 && checksAfter===checksBefore,`${alarms} alarms, ${checksAfter-checksBefore} checks; quiet_check=${quietKey}`);
});

const sha=s=>createHash('sha256').update(s).digest('hex');

test('a lead that may not go on is tried ever more rarely and noted once',async t=>{
  const x=await clocked(t);
  x.ok(await x.box.admin('dot-look',{dot:'dot',look:'off'}));
  const origin=x.service().env.PUBLIC_ORIGIN,PC_KEY=x.service().env.PC_KEY;
  const setupTok=randomBytes(32).toString('base64url'),password=randomBytes(24).toString('base64url');
  const post=async(path,body,headers={})=>{
    const r=await x.box.fetch(new Request(origin+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)}));
    return {status:r.status,json:await r.json().catch(()=>null),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  };
  assert.equal((await post('/console/admin',{op:'setup',hash:sha(setupTok)},{Authorization:'Bearer '+PC_KEY})).status,200);
  const auth=await post('/console/api/auth/master/setup',{mode:'manual',password,confirmation:password,token:setupTok,saved:false},{Origin:origin});
  assert.equal(auth.status,200);
  const web=async(path,body)=>{
    const r=await x.box.fetch(new Request(origin+'/console/api/'+path,{
      method:body?'POST':'GET',
      headers:{Origin:origin,Cookie:auth.cookie,'X-CSRF-Token':auth.json.csrf,...(body&&{'content-type':'application/json'})},
      body:body?JSON.stringify(body):undefined,
    }));
    assert.equal(r.status,200,path+' -> '+r.status);
    return r.json();
  };

  // Owner spawns a Dot lead in the console room.
  const spawned=await web('dot-worker',{op:'spawn',job:x.job,request:randomUUID(),
    dot:'dot',model:'gpt-6.2-sol',effort:'high',brief:scoped('Lead task.'),lead:{helpers:[]}});
  const leadId=spawned.worker.id;
  await x.pass(1000); // Deliver lead.
  const leadOp=x.service().currentOperation(leadId);

  // Lead asks for 1 read-only part on its own Dot.
  x.ok(await x.talk(leadId,'QUESTION',{body:JSON.stringify({
    parts:[{to:'dot',needs:'read',purpose:'Inspect module',material:'index.ts',task:'Read index.ts.'}],
  })}));
  await x.pass(1000); // Part worker spawns and is delivered.
  const partRow=x.one('SELECT * FROM dot_parts WHERE task_id=?',leadOp.task_id);
  assert(partRow?.agent_id,'part worker spawned');

  // Dot's subscription expires 5 minutes later while the part is running (before the part finishes).
  x.db.prepare("UPDATE subscriptions SET expires_at=? WHERE state='active'").run(x.now+5*60_000);
  await x.pass(6*60_000);
  // Part worker sends DONE; now all parts are closed and advanceTeams tries to resume leadId.
  x.ok(await x.talk(String(partRow.agent_id),'DONE',{body:'Inspected.'}));

  // Measure alarms and audit rows over 24 hours.
  await x.pass(HOUR);
  const auditsBefore=x.one("SELECT COUNT(*) AS n FROM audit WHERE action='dot-team'").n;
  let alarms=0;
  await x.pass(24*HOUR,()=>{alarms++;});
  const auditsAfter=x.one("SELECT COUNT(*) AS n FROM audit WHERE action='dot-team'").n;

  assert(alarms<=26 && auditsAfter===auditsBefore,`${alarms} alarms, ${auditsAfter-auditsBefore} audit rows`);
});

// The daily limit of the free plan refuses everything for hours. Cloudflare gives a failing alarm up after two minutes.
// A start waits a quarter of an hour for its Dot, so after a longer limit it has ended and the lead is told.
for(const [minutes,outcome] of [[10,'sent'],[120,'failed']])
test('what waited at the daily limit goes on by itself once the limit is over: after '+minutes+' minutes',async t=>{
  const x=await clocked(t),store=x.service().ctx.storage,w=await x.spawn('Repair the parser.');
  store.refuses=['read'];
  let runs=0;
  await x.pass(minutes*MINUTE,()=>{runs++;});
  assert.equal(x.op(w).outcome,'queued');
  assert(runs<=minutes,runs+' alarms in '+minutes+' minutes');
  store.refuses=[];
  await x.pass(5*MINUTE);
  assert.equal(x.op(w).outcome,outcome);
  assert.equal(x.signals.length,outcome==='sent'?1:0);
});

for(const again of ['the same','a new'])test('where no alarm can be set at the daily limit, the next request sets it: '+again+' object',async t=>{
  const x=await clocked(t),store=x.service().ctx.storage,w=await x.spawn('Repair the parser.');
  store.refuses=['read','written'];
  await x.pass(10*MINUTE);
  await assert.rejects(x.list(),/free tier/);
  store.refuses=[];
  if(again==='a new')x.restart();
  await x.pass(MINUTE);
  assert.equal(x.op(w).outcome,'queued','nothing wakes the server');
  assert.equal((await x.worker(w)).id,w);
  await x.pass(MINUTE);
  assert.equal(x.op(w).outcome,'sent');
  // It is known to be set now, so no other request asks for it.
  store.getAlarm=()=>assert.fail('asked again');
  await x.list();
});

for(const refuses of [['read'],['read','written']])
test('a start saved just before the daily limit is delivered once after it: '+refuses+' refused',async t=>{
  const x=await clocked(t),store=x.service().ctx.storage,{sql}=store,{exec}=sql,request=randomUUID();
  const start=()=>x.lead('spawn',{request,apply:true,workers:[{effort:'high',count:1}],brief:scoped('Repair the parser.'),dot:'dot'});
  sql.exec=(query,...args)=>{
    if(query.includes('MIN(next_at)'))store.refuses=refuses;
    return exec(query,...args);
  };
  await assert.rejects(start(),/free tier/);
  sql.exec=exec;
  await x.pass(5*MINUTE);
  store.refuses=[];
  // With nothing of its own to wake it, the server needs a request, here to an object that knows of no failure.
  if(refuses.includes('written')){x.restart();await x.list();}
  await x.pass(5*MINUTE);
  assert.equal(x.signals.length,1);
  const [worker]=(await start()).workers;
  await x.pass(MINUTE);
  assert.equal(x.op(worker.id).outcome,'sent');
  assert.deepEqual([x.signals.length,x.rows('SELECT 1 FROM dot_operations').length],[1,1]);
});
