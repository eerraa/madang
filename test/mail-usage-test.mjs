// The notes of what was sent (src/mail/usage.ts) against the plain sums over the stored mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';

const source=await build({stdin:{contents:`export * from './src/mail/usage'; export {CORE_SCHEMA} from './src/storage/schema';`,resolveDir:process.cwd()},
  bundle:true,format:'esm',platform:'node',external:['cloudflare:*'],write:false});
const {sentBy,noteSent,noteResized,noteEarlier,CORE_SCHEMA}=await import('data:text/javascript;base64,'+Buffer.from(source.outputFiles[0].contents).toString('base64'));

const HOUR=3600000,DAY=24*HOUR;
const principals=['pc','cloud','local'],labels=['one','two'];
function store(){
  const db=new DatabaseSync(':memory:'),sql={exec:(q,...p)=>{const all=db.prepare(q).all(...p);return {toArray:()=>all};}};
  db.exec(CORE_SCHEMA);
  const put=db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at)
    VALUES('x'||?1,?2,?3,?4,'pc','REPORT','x',?1,'h',?5,?6)`);
  // What was deleted still counts for its sender.
  db.exec('CREATE TABLE gone(principal,from_label,created_at,bytes)');
  let n=0;
  return {db,sql,send(now,job,principal,label,bytes){put.run(n++,job,principal,label,bytes,now);noteSent(sql,principal,label,now,bytes);}};
}
// Only a local agent has an allowance of its own.
const plain=(db,now,principal,label)=>{
  const where='principal=?'+(principal==='local'?' AND from_label=?':''),who=principal==='local'?[principal,label]:[principal];
  const sum=(what,since)=>['messages','gone'].reduce((n,t)=>n+db.prepare(`SELECT ${what} AS v FROM ${t} WHERE ${where} AND created_at>?`).get(...who,since).v,0);
  return {hour:sum('COUNT(*)',now-HOUR),bytes:sum('COALESCE(SUM(bytes),0)',now-DAY)};
};
function random(seed){return ()=>{seed=(seed*1664525+1013904223)>>>0;return seed/2**32;};}

test('the notes give the sums over the stored mail, whatever happened in between',()=>{
  for(let seed=1;seed<=12;seed++){
    const r=random(seed),pick=a=>a[Math.floor(r()*a.length)],{db,sql,send}=store();
    let now=Date.parse('2026-01-01');
    const some=()=>send(now,pick(['a','b','c']),pick(principals),pick(labels),Math.floor(r()*5000));
    const drop=(where,...p)=>{
      db.prepare(`INSERT INTO gone SELECT principal,from_label,created_at,bytes FROM messages WHERE ${where} AND created_at>?`).run(...p,now-DAY);
      db.prepare(`DELETE FROM messages WHERE ${where}`).run(...p);
    };
    const same=what=>{
      for(const principal of principals)for(const label of labels)
        assert.deepEqual(sentBy(sql,now,principal,label),plain(db,now,principal,label),`seed ${seed}, after ${what}, ${principal} ${label}`);
    };
    for(let step=0;step<400;step++){
      now+=Math.floor(r()**4*3*HOUR);
      const at=r();
      if(at<.7){for(let i=Math.floor(r()*4);i>=0;i--)some();same('sends');}
      else if(at<.8){db.exec('BEGIN');some();some();same('sends to undo');db.exec('ROLLBACK');same('undoing');}
      else if(at<.86){drop('job=?',pick(['a','b','c']));same('a room was deleted');}
      else if(at<.9){drop('seq<=(SELECT MIN(seq)+? FROM messages)',Math.floor(r()*20));same('the oldest mail was archived');}
      else if(at<.93){
        const last=db.prepare("SELECT seq,created_at FROM messages WHERE principal='pc' ORDER BY seq DESC LIMIT 1").get();
        if(last?.created_at>now-DAY && !db.prepare("SELECT 1 FROM gone WHERE principal='pc' AND created_at>=?").get(last.created_at)){db.prepare('UPDATE messages SET bytes=bytes+7 WHERE seq=?').run(last.seq);noteResized(sql,'pc','one',7);same('a message grew');}
      }
      else{
        const [principal,label,at,bytes]=[pick(principals),pick(labels),now-Math.floor(r()*DAY),Math.floor(r()*5000)];
        noteEarlier(sql,principal,label,at,bytes);
        db.prepare('INSERT INTO gone VALUES(?,?,?,?)').run(principal,label,at,bytes);
        same('an earlier send was noted');
      }
    }
    db.close();
  }
});

test('a clock that goes back loses no send',()=>{
  const {db,sql,send}=store(),now=Date.parse('2026-01-01');
  for(const at of [now,now-5,now-5,now+1])send(at,'a','cloud','one',10);
  assert.deepEqual(sentBy(sql,now+1,'cloud'),{hour:4,bytes:40});
  db.close();
});

test('a clock that was a day ahead for a while blocks nobody afterwards',()=>{
  const {db,sql,send}=store();
  let now=Date.parse('2026-01-01');
  send(now,'a','cloud','one',10);
  send(now+DAY,'a','cloud','one',10);
  for(let hour=0;hour<20;hour++)for(let n=0;n<20;n++)send(now+=3*60_000,'a','cloud','one',10);
  assert.equal(sentBy(sql,now,'cloud').hour,20);
  db.close();
});

test('the first note inside a rolling window excludes the exact hour and day cutoffs',()=>{
  const {db,sql,send}=store(),now=Date.parse('2026-01-02');
  for (const [at,bytes] of [[now-DAY,11],[now-DAY+1,13],[now-HOUR,17],[now-HOUR+1,19],[now,23]])
    send(at,'a','cloud','one',bytes);
  for (const at of [now,now+1,now+HOUR,now+DAY])
    assert.deepEqual(sentBy(sql,at,'cloud'),plain(db,at,'cloud','one'));
  db.close();
});

// Use real SqlStorage row counters, not elapsed time or a live server. Only the stopped disposable mailbox is seeded.
test('arming the next webhook does not scan the retry queue, and a finished worker holds no reservation',async t=>{
  const {setup,dot}=await import('./dot-fixture.mjs'),{kvFixture}=await import('./kv-fixture.mjs');
  const meter=kvFixture(),opts={preload:meter.preload},x=await setup(t,{...opts,events:[]});
  const lead=await x.lease(),{workers:[worker],operations:[operation]}=await lead('spawn',{dot,workers:[{count:1,effort:'low'}],brief:'MADANG-SCOPE-V1: Read a note.\nRead it.',apply:true});
  await x.store(db=>{
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM work_quota_reservations').get().n,4);
    const put=db.prepare("INSERT INTO deliveries(subscription_id,event_id,body,attempt,next_at,state) VALUES('fixture',?,'{}',0,?,'pending')");
    db.exec('BEGIN');
    for(let i=0;i<200;i++)put.run('later'+i,Date.now()+DAY);
    db.exec('COMMIT');
  },opts);
  await meter.counts(x.f,{trace:true});
  await x.deliver(worker.id);
  const r=await meter.counts(x.f);
  const alarm=Object.entries(r.queries).find(([q])=>q.includes('MIN(next_at)') && q.includes('delivery_deadlines'));
  assert(alarm && alarm[1][2]>0 && alarm[1][0]<=8*alarm[1][2],'next alarm must seek the due time, not scan 200 deliveries');
  const done=await x.finish(worker.id);
  assert.equal((await x.finish(worker.id)).id,done.id);
  assert.equal((await x.turn(worker.id)).taskId,operation.taskId);
  await x.store(db=>{
    assert.deepEqual(db.prepare('SELECT * FROM work_quota_reservations').all(),[]);
    const total=db.prepare("SELECT v FROM state WHERE k='total_bytes'").get().v;
    assert.equal(total,String(db.prepare('SELECT SUM(bytes) AS n FROM messages').get().n));
  },opts);
});

test('repeated runtime observations without a state write nothing for already unknown workers',async t=>{
  const {setup,dot}=await import('./dot-fixture.mjs'),{kvFixture}=await import('./kv-fixture.mjs');
  const meter=kvFixture(),opts={preload:meter.preload},x=await setup(t,{...opts,events:[]});
  const lead=await x.lease(),workers=[],{randomUUID}=await import('node:crypto');
  for(let i=0;i<3;i++){
    const {workers:[worker]}=await lead('spawn',{dot,workers:[{count:1,effort:'low'}],brief:'MADANG-SCOPE-V1: Read a note.\nRead it.',apply:true});
    await x.deliver(worker.id);
    workers.push(worker);
  }
  const root=workers[0].rootId,room='~agent/'+root;
  async function observe(agents){
    const {operations:[operation]}=await x.admin('dot-worker-check',{job:x.job,worker:workers[0].id,request:randomUUID()});
    const {report}=await x.mail.claim(room,operation.controlId,'check');
    await meter.counts(x.f,{trace:true});
    await report({agents});
    const r=await meter.counts(x.f);
    const written=Object.entries(r.queries).filter(([q])=>q.startsWith('UPDATE dot_agents SET runtime_status='))
      .reduce((n,[,v])=>n+v[1],0);
    return {written,total:r.rowsWritten};
  }
  const states=()=>Promise.all(workers.map(async w=>{
    const a=await x.get(w.id);
    return {state:a.state,runtimeStatus:a.runtimeStatus,lastSeenAt:a.lastSeenAt};
  }));
  const first=await observe([{path:'/root',status:'running'},...workers.map(w=>({path:w.path,status:'running'}))]);
  const seen=await states();
  assert(seen.every(w=>w.state==='busy' && w.runtimeStatus==='running' && w.lastSeenAt));
  const missing=await observe([]);
  const expected=seen.map(w=>({...w,runtimeStatus:'unknown'}));
  assert.deepEqual(await states(),expected);
  // Listed as 'unknown' says no more than not listed: it is no fresh contact either.
  const repeat=await observe([]),listed=await observe([{path:workers[0].path,status:'unknown'}]);
  assert.deepEqual(await states(),expected);
  t.diagnostic(JSON.stringify({first,missing,repeat,listed}));
  assert.deepEqual([first.written,missing.written,repeat.written,listed.written],[4,4,0,0]);
});
