// The permission of a PC: what a task of its agents starts with, what it then has to ask for, and what ends when it is narrowed.
// Against a disposable Worker. No model or external service is used.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {build} from 'esbuild';
import {scoped} from './dot-call-fixture.mjs';
import {addPc,dot,setup as setupDot} from './dot-fixture.mjs';

const digest=()=>createHash('sha256').update(randomUUID()).digest('hex');
const plan=(id,kind)=>({id,digest:digest(),kind,summary:'Immutable operation description'});

// One room, as the owner's page and the agent of the PC use it.
async function roomOf(x,pc,job){
  const room=()=>x.web('room?job='+job),agent=(await room()).targets.find(v=>v.kind==='pc').id;
  const device=(path,body,status)=>pc.device(path,{job,...body},status);
  const action=async(op,body,relatedId)=>{
    const {revision,permission}=await room();
    return {job,requestId:randomUUID(),expectedRevision:revision,permission,op,body,relatedId,targetIds:op==='send'?[agent]:[]};
  };
  const act=async(...args)=>(await x.web('actions',await action(...args))).receipt.sent[0];
  const claim=async()=>(await device('claim',{labels:[agent]})).tasks;
  const report=(id,state,status)=>device('events',{id,state,...(state!=='started'&&{body:'Report.'})},status);
  const start=async(id,mode='develop')=>{
    const [task]=await claim();
    assert.deepEqual([task?.id,task?.mode],[id,mode]);
    await report(id,'started');
  };
  return {job,room,device,action,act,claim,report,start,
    send:(body='Check the docs')=>act('send',body),
    // A task that is done, with this permission of the PC.
    done:async mode=>{const id=await act('send','Done');await start(id,mode);await report(id,'DONE');return id;},
    propose:(p,status)=>device('propose',p,status),
    consume:({id,digest},status)=>device('decision',{id,digest},status),
    decide:({id,digest},decision='approve',status)=>x.web('approval',{job,id,digest,decision},status),
    state:async id=>(await room()).messages.find(m=>m.id===id).state};
}
async function setup(t){const x=await setupDot(t,{events:[]});return {...x,permit:x.pc.permit,...await roomOf(x,x.pc,x.job)};}

test('a PC without a list, or with one that gives no permission, counts as read-only and is asked for its list',async t=>{
  const x=await setup(t),{hostId,device}=x.pc,sync=()=>device('sync',{hostId});
  const seen=async()=>[(await x.web('hosts')).hosts[0].permission,(await x.room()).permission,(await sync()).needCatalog];
  await x.permit('develop');
  assert.deepEqual(await seen(),['develop','develop',false]);
  for(const catalog of ['NULL',"json_set(catalog,'$.permission','all')","json_remove(catalog,'$.permission')"]){
    await x.store(db=>db.exec('UPDATE console_hosts SET catalog='+catalog));
    assert.deepEqual(await seen(),['read','read',true],catalog);
    if(catalog!=='NULL')await x.done('read');
    assert.equal((await x.permit('develop')).needCatalog,false);
  }
  assert.deepEqual(await seen(),['develop','develop',false]);
});

test('a task keeps what it started with, and a page that shows another permission has to look again',async t=>{
  const x=await setup(t),early=await x.send();
  const changes=async permission=>{
    const stale=await x.action('send','Too late');
    await x.permit(permission);
    assert.equal((await x.web('actions',stale,409)).error,'policy_changed');
  };
  await changes('develop');
  await x.web('actions',{...await x.action('send','No permission named'),permission:undefined},400);
  await x.start(early,'read');
  await x.propose(plan(early,'edit'),409);
  await x.report(early,'DONE');
  await x.done('develop');
  await changes('ask-write');
});

test('the permission decides what an agent asks for, and an approval is good for one plan, once',async t=>{
  const x=await setup(t),far=await addPc(x.f,x.root,x.web,'laptop',{id:'docs',name:'Docs'});
  for(const [permission,kind,auto] of [
    ['full','push',true],['full','delete',true],['full','deploy',true],
    ['develop','edit',true],['develop','push',false],['develop','delete',false],
    ['develop','deploy',false],['ask-write','edit',false],
  ]){
    await x.permit(permission);
    const id=await x.send(),p=plan(id,kind);
    await x.propose(p,409);
    await x.start(id);
    const result=await x.propose(p);
    assert.equal(result.state,auto?'approved':'pending',permission+' '+kind);
    assert.deepEqual(await x.propose(p),result);
    await x.propose({...p,summary:'changed'},409);
    await x.propose(plan(id,'edit'),409);
    await x.consume(plan(id,'push'),409);
    await far.device('decision',{job:x.job,id,digest:p.digest},403);
    if(!auto){
      assert.equal((await x.consume(p)).state,'pending');
      await x.decide(plan(id,kind),'approve',409);
      await x.decide(p);
    }
    await x.decide(p,'approve',409);
    assert.deepEqual((await Promise.all([x.consume(p),x.consume(p)])).map(r=>r.state).sort(),['approved','cancelled']);
    assert.equal((await x.room()).approvals.find(a=>a.id===id).state,'consumed');
    await x.report(id,'DONE');
  }
});

test('a PC that asks before each start: what is denied never reaches it, and edits are asked for again',async t=>{
  const x=await setup(t);
  await x.permit('ask-read');
  const denied=await x.send();
  assert.deepEqual(await x.claim(),[]);
  const pending=(await x.room()).approvals[0];
  assert.equal(pending.kind,'read');
  await x.decide(pending,'deny');
  await x.decide(pending,'approve',409);
  assert.deepEqual(await x.claim(),[]);
  await x.report(denied,'started',409);
  const id=await x.send('Read this instruction'),gate=(await x.room()).approvals[0];
  assert.equal(gate.summary,'Read this instruction');
  await x.decide(gate);
  await x.consume(gate,409);
  await x.start(id);
  const p=plan(id,'edit');
  assert.equal((await x.propose(p)).state,'pending');
  await x.decide(gate,'approve',409);
  assert.deepEqual((await x.room()).approvals.filter(a=>a.id===id).map(a=>a.state),['pending','consumed']);
  await x.decide(p,'deny');
  assert.equal((await x.consume(p)).state,'denied');
  await x.report(id,'BLOCKED');
});

test('what goes on from an earlier task never gets more than that one had',async t=>{
  const x=await setup(t),read=await x.done('read');
  await x.permit('full');
  const fork=await x.act('fork','Go on from there.',read);
  await x.start(fork,'read');
  await x.propose(plan(fork,'edit'),409);
  await x.report(fork,'DONE');
  const again=await x.act('resume','Once more.',read);
  await x.start(again,'read');
  await x.report(again,'DONE');
});

test('a withdrawal and a narrower permission end approvals that were not used, and what was taken up but not started',async t=>{
  const x=await setup(t);
  await x.permit('develop');
  const withdrawn=await x.send(),queued=plan(withdrawn,'delete');
  await x.start(withdrawn);
  await x.propose(queued);
  await x.decide(queued);
  await x.act('withdraw','',withdrawn);
  assert.equal((await x.consume(queued)).state,'cancelled');
  await x.report(withdrawn,'DONE',409);
  const running=await x.send(),granted=plan(running,'push');
  await x.start(running);
  await x.propose(granted);
  await x.decide(granted);
  await x.permit('ask-write');
  await x.permit('full');
  assert.equal((await x.consume(granted)).state,'cancelled');
  await x.propose(granted,409);
  await x.report(running,'BLOCKED');
  const claimed=await x.send();
  assert.equal((await x.claim())[0].id,claimed);
  await x.permit('ask-write');
  await x.report(claimed,'started',409);
});

test('a narrower permission reaches every room of that PC, and neither another PC nor the work of Dots',async t=>{
  const x=await setup(t),far=await addPc(x.f,x.root,x.web,'laptop',{id:'docs',name:'Docs'});
  const {job}=await x.web('project',{hostId:x.pc.hostId,projectId:'demo',roomName:'Second',requestId:randomUUID()});
  const second=await roomOf(x,x.pc,job),other=await roomOf(x,far,far.job),rooms=[x,second,other];
  for(const pc of [x.pc,far])await pc.permit('full');
  const lead=await x.lease(),worker=(await lead('spawn',{dot,workers:[{effort:'high',count:1}],brief:scoped('Repair it.'),apply:true})).workers[0].id;
  const all=async send=>{const ids=[];for(const r of rooms)ids.push(await send(r));return ids;};
  const running=await all(async r=>{const id=await r.send();await r.start(id);return id;});
  const approvals=running.map(id=>plan(id,'push'));
  for(const [i,r] of rooms.entries())assert.equal((await r.propose(approvals[i])).state,'approved');
  const waiting=await all(r=>r.send('Next'));
  await x.permit('develop');
  assert.deepEqual(await Promise.all(rooms.map((r,i)=>r.state(waiting[i]))),['cancelled','cancelled','queued']);
  assert.deepEqual((await Promise.all(rooms.map((r,i)=>r.consume(approvals[i])))).map(a=>a.state),['cancelled','cancelled','approved']);
  // What runs goes on with less: a push now needs the owner.
  for(const [i,r] of rooms.entries())await r.report(running[i],'DONE');
  await other.start(waiting[2]);
  // Asking before each start is narrower than reading, too.
  await x.permit('read');
  const read=await x.send();
  await x.permit('ask-read');
  assert.equal(await x.state(read),'cancelled');
  const {pinned,signals}=await x.store(db=>({pinned:db.prepare("SELECT id FROM console_modes WHERE mode='dot'").all().length,
    signals:db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE state='cancelled'").get().n}));
  assert.deepEqual([(await x.turn(worker)).outcome,pinned,signals],['queued',1,0]);
  assert.match((await x.deliver(worker)).args.message,/What this task may do: read, edit and run/);
});

// The rules alone, over a small store: what the PC allows can be changed here without anything else that happens then.
const job='console/alpha';
async function rules(t){
  const {outputFiles:[{contents}]}=await build({stdin:{contents:
    "export {MODES,consolePolicy} from './console-api/policy'; export {POLICY_SCHEMA} from './storage/console-schema';",
    resolveDir:fileURLToPath(new URL('../src/',import.meta.url))},bundle:true,write:false,format:'esm'});
  const {MODES,POLICY_SCHEMA,consolePolicy}=await import('data:text/javascript;base64,'+Buffer.from(contents).toString('base64'));
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE console_rooms(job TEXT,device TEXT); CREATE TABLE console_room_projects(job TEXT,host_id TEXT); CREATE TABLE console_hosts(host_id TEXT,catalog TEXT);
    CREATE TABLE messages(id TEXT PRIMARY KEY,job TEXT,body TEXT); CREATE TABLE console_tasks(id TEXT PRIMARY KEY,job TEXT,state TEXT,expires INTEGER,target TEXT,instruction TEXT);
    INSERT INTO console_rooms VALUES('${job}','host:${job}'); INSERT INTO console_room_projects VALUES('${job}','pc'); INSERT INTO console_hosts VALUES('pc','{}'); ${POLICY_SCHEMA}`);
  const sql={exec:(query,...args)=>{const rows=db.prepare(query).all(...args);return {toArray:()=>rows};}};
  const policy=consolePolicy(sql,{audit(){},isLive:()=>true,enabled:()=>true}),expires=Date.now()+3600_000;
  let n=0;
  return {MODES,policy,sql,expires,
    permit:permission=>sql.exec('UPDATE console_hosts SET catalog=?',JSON.stringify({permission})),
    /** Queued with what the PC allows now. source: it goes on with that one's conversation. */
    task(source){
      const id='m'+ ++n;
      sql.exec('INSERT INTO messages VALUES(?,?,?)',id,job,'Read this');
      sql.exec('INSERT INTO console_tasks VALUES(?,?,?,?,?,?)',id,job,'queued',expires,'alpha',id);
      policy.pin({job,id,digest:digest()},source??id,expires,false);
      return id;
    },
    state:id=>sql.exec('SELECT state FROM console_tasks WHERE id=?',id).toArray()[0].state};
}

test('a running task is judged by the narrower of what it started with and what the PC allows now',async t=>{
  const {policy,sql,permit,task}=await rules(t);
  for(const [had,now,edit,push] of [
    ['full','full','approved','approved'],['full','access','approved','approved'],['full','develop','approved','pending'],['full','ask-write','pending','pending'],
    ['develop','full','approved','pending'],['ask-write','full','pending','pending'],['ask-read','full','pending','pending'],['ask-read','ask-read','pending','pending'],
    ['full','ask-read'],['ask-write','ask-read'],['full','read'],['ask-read','read'],['read','full'],['read','ask-read'],['agent','full','approved','approved'],
  ])for(const [kind,want] of [['edit',edit],['push',push]]){
    permit(had);
    const id=task();
    sql.exec("UPDATE console_tasks SET state='started' WHERE id=?",id);
    permit(now);
    const ask=()=>policy.propose({job,...plan(id,kind)}).state,name=had+', now '+now+': '+kind;
    if(want)assert.equal(ask(),want,name);
    else assert.throws(ask,{status:409},name);
  }
});

test('a fork gets the narrower of what its source had and what the PC allows now, with every permission',async t=>{
  const {MODES,policy,permit,task,state}=await rules(t);
  for(const had of MODES)for(const now of MODES){
    permit(had);
    const source=task();
    permit(now);
    const id=task(source);
    assert.equal(policy.mode(job,id),MODES[Math.min(MODES.indexOf(had),MODES.indexOf(now))],had+', now '+now);
    assert.equal(state(id),[had,now].includes('ask-read')?'awaiting':'queued');
  }
});

test('an approved start has to begin in time, and nothing of a task outlives its mail',async t=>{
  const {policy,sql,expires,permit,task,state}=await rules(t);
  permit('ask-read');
  const id=task(),gate=()=>sql.exec('SELECT * FROM console_approvals').toArray()[0],{digest,expires:end}=gate(),ref={job,id,digest};
  assert(end<expires);
  policy.decide({...ref,decision:'approve'},'owner');
  sql.exec("UPDATE console_tasks SET state='claimed'");
  assert.throws(()=>policy.start(job,id,end),{status:409});
  policy.refresh(job,end);
  assert.deepEqual([gate().state,state(id)],['expired','expired']);
  assert.throws(()=>policy.decide({...ref,decision:'approve'},'owner'),{status:409});
  sql.exec('DELETE FROM messages');
  for(const table of ['console_modes','console_approvals'])assert.equal(sql.exec('SELECT COUNT(*) AS n FROM '+table).toArray()[0].n,0);
});
