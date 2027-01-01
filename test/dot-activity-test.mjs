// What a worker at work did last on the PC, as its owner's Console shows it (src/dot/activity.mts). No live provider calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {scoped} from './dot-call-fixture.mjs';
import {setup} from './dot-fixture.mjs';
import {DotActivity,threadMark} from '../src/dot/activity.mts';

const markOf=windowId=>threadMark({params:{_meta:{windowId}}});

test('the PC is asked only about workers that a page shows at work, and once for all pages',t=>{
  t.mock.timers.enable({apis:['Date'],now:1_000_000});
  const hints=[],gone={send(){throw Error('closed');}},s={ctx:{getWebSockets:()=>[gone,{send:x=>hints.push(x)}]}};
  const mark=n=>n.toString(16).padStart(12,'0'),activity=new DotActivity();
  const page=(job,atWork)=>{const watched=new Set(),shown=activity.room(job,watched,atWork);activity.ask(s,watched);return shown;};
  assert.deepEqual(page('project/a',[]),{});
  assert.deepEqual(hints,[]);
  assert.deepEqual(page('project/a',[['w1',mark(1)],['w2',mark(2)]]),{});
  assert.deepEqual(page('project/a'),{},'another page, and nothing new since');
  assert.deepEqual(hints.splice(0),['activity:'+mark(1)+','+mark(2)]);
  t.mock.timers.tick(10_000);
  page('project/a');
  page('project/b',[['w3',mark(3)]]);
  assert.deepEqual(hints.splice(0),['activity:'+mark(1)+','+mark(2),'activity:'+mark(3)]);
  // The end of a worker's work is a write, so the room is read again and it is no longer in there.
  t.mock.timers.tick(10_000);
  page('project/a',[['w2',mark(2)]]);
  assert.deepEqual(hints.splice(0),['activity:'+mark(2)]);
  // One hint stays below the 256 bytes the PC app takes. The others get their turn with the next look.
  const many=Array.from({length:20},(_,i)=>['m'+i,mark(100+i)]);
  page('project/many',many);
  page('project/many');
  assert.deepEqual(hints.map(h=>h.slice('activity:'.length).split(',').length),[16,4]);
  assert(hints.every(h=>Buffer.byteLength(h)<=256));
});

test('an answer that comes late and a clock that was ahead do not change what a worker did last',t=>{
  t.mock.timers.enable({apis:['Date'],now:1_000_000});
  const mark='0'.repeat(12),activity=new DotActivity();
  const told=(at,what)=>{activity.take([{mark,at,calls:1,what}]);const {w}=activity.room('project/a',new Set(),[['w',mark]]).activity;return [Date.parse(w.at),w.what];};
  assert.deepEqual(told(999_000,'edit'),[999_000,'edit']);
  assert.deepEqual(told(995_000,'read'),[999_000,'edit'],'from another PC, or held up on the way');
  assert.deepEqual(told(1_120_000,'run'),[1_000_000,'run']);
  t.mock.timers.tick(10_000);
  assert.deepEqual(told(1_120_000,'run'),[1_000_000,'run'],'the same call is not newer for being told again');
  assert.deepEqual(told(1_009_000,'view'),[1_009_000,'view'],'the clock was put right');
});

test('the Console shows what a worker did last on the PC while it is at work',async t=>{
  const windows=new Map(),worker=args=>args.for??args.fromLabel;
  const x=await setup(t,{meta:(name,args)=>({'openai/session':'conversation',...(windows.has(worker(args)) && {windowId:windows.get(worker(args))})})});
  const {f,job,pc}=x;
  const report=async(workers,{token=pc.token,...extra}={})=>(await fetch(f.base+'/device/v1/activity',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({hostId:pc.hostId,workers,...extra})})).status;

  const brief=scoped('Check the parser.');
  const [a,b]=[(await x.spawn(brief)).worker.id,(await x.spawn(brief)).worker.id];
  windows.set(a,'thread-a:0');
  const mark=await markOf('thread-a:0'),other=await markOf('thread-b:0');
  for(const w of [a,b]){await x.deliver(w);await x.mail.read(w,job);}
  assert.deepEqual(await x.store(db=>db.prepare('SELECT agent_id AS id,thread FROM dot_agents WHERE agent_id IN (?,?) ORDER BY rowid').all(a,b).map(r=>[r.id,r.thread])),
    [[a,mark],[b,null]],'without a window there is nothing to look for');
  assert.equal((await x.room()).activity,undefined,'nothing is known yet');

  const at=Date.now()-12_000,did={mark,at,calls:61,what:'edit',name:'parser.ts'};
  assert.equal(await report([did,{...did,mark:other}]),200);
  const shown={[a]:{at:new Date(at).toISOString(),calls:61,what:'edit',name:'parser.ts'}},full=await x.room();
  assert.deepEqual(full.activity,shown,'a mark that no worker has shows nowhere');
  // A page that has the rest already gets this alone: nothing was stored for it.
  const next=()=>x.web('room?job='+job+'&since='+encodeURIComponent(full.mark));
  assert.deepEqual(await next(),{ok:true,same:true,activity:shown});
  assert.equal(await report([{mark,at:Date.now()+3600_000,calls:62,what:'run'}]),200);
  const later=await next();
  assert.equal(later.same,true);
  assert.deepEqual({...later.activity[a],at:0},{at:0,calls:62,what:'run'},'the name of an earlier call is gone with it');
  assert(Date.parse(later.activity[a].at)<=Date.now(),'the clock of a PC can be ahead');

  // Only the PC reports, only this much, and never a path.
  assert.equal(await report([did],{token:'A'.repeat(43)}),403);
  assert.equal(await report([did],{hostId:'laptop'}),403);
  for(const bad of [{...did,mark:'x'},{...did,name:'src/parser.ts'},{...did,name:'C:\\parser.ts'},{...did,name:'a\nb'},{...did,name:'x'.repeat(81)},
    {...did,what:'think'},{...did,calls:0},{...did,command:'node'}])assert.equal(await report([bad]),400,JSON.stringify(bad));
  assert.equal(await report([]),400);
  assert.equal(await report([did],{extra:1}),400);
  assert.deepEqual((await next()).activity,later.activity);

  // No agent hears of it, and it ends with the work.
  assert.doesNotMatch(JSON.stringify([await x.get(a),await x.mail.read(a,job)]),/activity|thread/);
  await x.finish(a);
  const done=await x.room();
  assert.equal(done.participants.dotWorkers.find(w=>w.id===a).state,'idle');
  assert.equal(done.activity,undefined);
});
