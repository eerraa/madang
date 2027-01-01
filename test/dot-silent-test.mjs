// A Dot that takes every signal and answers none, as one does that has reached ChatGPT's daily limit. Time is played.
import assert from 'node:assert/strict';
import test from 'node:test';
import {clocked,HOUR,MINUTE} from './clock-fixture.mjs';

const at=(x,s)=>Math.round((s.at-x.start)/MINUTE);
// A Dot with one worker at work, and down from then on.
async function down(t,options){
  const x=await clocked(t,options),d=x.dot.dot;
  const busy=await x.spawn('At work.');
  await x.pass(MINUTE);
  assert.equal(x.op(busy).outcome,'sent');
  d.mode='down';
  d.taken=[];
  x.signals.length=0;
  x.start=x.now;
  return Object.assign(x,{busy,d});
}
const waits=async(x,id)=>{const w=await x.worker(id);return [w.state,!!w.waitsForDot,x.op(id).control_id];};

test('nobody answers for five minutes after the first signal: the Dot is silent, and the start waits instead of failing',async t=>{
  const x=await down(t),b=await x.spawn('Two.'),task=x.op(b).task_id,first=x.op(b).control_id;
  await x.pass(5*MINUTE-1000);
  assert.equal(await x.note('dot'),undefined);
  assert.deepEqual(x.signals.map(s=>[at(x,s),s.id]),[[0,'evt_'+first],[2,'evt_'+first+'_2']]);
  await x.pass(2000);
  const note=await x.note('dot'),w=await x.worker(b);
  assert.deepEqual([note.state,note.since,note.waiting],['silent',new Date(x.start).toISOString(),1]);
  assert.deepEqual([w.waitsForDot.nextTryAt,w.waitsForDot.until,w.waitsForSeat],
    [new Date(x.start+15*MINUTE).toISOString(),new Date(x.start+24*HOUR).toISOString(),undefined]);
  // The owner's status, which the PC settings read, has it beside the connection.
  const shown=async()=>x.ok(await x.box.status('pc',{})).dots[0];
  assert.deepEqual([(await shown()).connections,(await shown()).subscriptions,(await shown()).note],[1,1,{state:'silent',since:note.since,waiting:1}]);
  // Long after a start used to fail it is still the same worker with the same task.
  await x.pass(3*HOUR);
  assert.deepEqual(await waits(x,b),['busy',true,null]);
  assert.equal(x.op(b).task_id,task);
  // The Dot is asked with one control only, every ten minutes.
  const asked=x.signals.slice(2);
  assert.deepEqual([...new Set(asked.map(s=>s.control))],[note.sign]);
  assert.deepEqual(asked.map(s=>at(x,s)).slice(0,4),[5,15,25,35]);
  assert.equal(new Set(asked.map(s=>s.id)).size,asked.length,'each signal has an id of its own');
  assert.equal(x.rows("SELECT 1 FROM dot_operations WHERE control_id IS NOT NULL AND outcome='queued'").length,1);
});

test('it is not silent while a worker speaks, nor while its own word is recent',async t=>{
  const x=await down(t),b=await x.spawn('Two.');
  // A word every four minutes.
  for(let i=0;i<3;i++){await x.pass(4*MINUTE);x.ok(await x.talk(x.busy));assert.equal(await x.note('dot'),undefined);}
  // Then it ends as before: the Dot runs, and does not take it up.
  await x.pass(3*MINUTE+1000);
  const w=await x.worker(b);
  assert.deepEqual([w.state,w.retireReason,w.declineReason],['retired','spawn_failed','dot_no_answer']);

  const y=await down(t),c=await y.spawn('Two.');
  await y.pass(3*MINUTE);
  y.ok(await y.talk(y.busy));
  await y.pass(5*MINUTE-1000);
  assert.equal(await y.note('dot'),undefined);
  await y.pass(2000);
  assert.equal((await y.note('dot')).state,'silent');
  assert.deepEqual(await waits(y,c),['busy',true,null]);
});

test('a refused signal is trouble with the connection, not silence',async t=>{
  for(const status of [503,410]){
    const x=await down(t);
    x.d.mode=status;
    const b=await x.spawn('Two.');
    await x.pass(6*MINUTE);
    const note=await x.note('dot');
    assert.deepEqual([note.state,note.sign],['unreachable',x.op(b).control_id],String(status));
    assert.equal(x.one('SELECT COUNT(*) AS n FROM dot_silent').n,0);
    await x.pass(10*MINUTE);
    assert.equal((await x.worker(b)).declineReason,'dot_unreachable');
    assert.equal(await x.note('dot'),undefined);
  }
  // Nothing is subscribed at all.
  const y=await down(t);
  y.service().sql.exec("UPDATE subscriptions SET state='stopped'");
  await y.spawn('Two.');
  assert.equal((await y.note('dot')).state,'unreachable');
  // And a silent Dot whose signals are refused later on.
  const z=await down(t);
  await z.spawn('Two.');
  await z.pass(6*MINUTE);
  z.d.mode=410;
  await z.pass(10*MINUTE);
  assert.equal((await z.note('dot')).state,'unreachable');
});

const retire=async(x,worker)=>x.root('retire',{job:x.job,worker,force:true,expectedState:'busy',expectedOpId:(await x.worker(worker)).activeOpId});
function probe(x){
  const checks=()=>x.rows("SELECT * FROM dot_operations WHERE agent_id=root_id AND kind='check' AND outcome IN ('queued','claimed')");
  const current=()=>{const rows=checks();assert.equal(rows.length,1);return rows[0];};
  const send=(kind,op,fields={})=>x.say(x.dot.dot,{job:'~agent/'+op.root_id,kind,body:kind,replyTo:op.control_id,
    fromLabel:'dot',clientRequestId:kind+'-'+op.control_id,...fields}).then(x.ok);
  const ack=(op=current())=>send('ACK',op);
  const done=(op=current(),agents=[])=>send('DONE',op,{strictDone:true,agentResult:{v:1,phase:'check',root:op.root_id,control:op.control_id,agents}});
  return {checks,current,ack,done};
}

test('a queued check collects ends up to its ACK, later ones go out together after DONE',async t=>{
  const x=await clocked(t),[a,b,c]=await Promise.all(['A.','B.','C.'].map(text=>x.spawn(text)));
  await x.pass(1000);
  const paths=await Promise.all([a,b,c].map(async id=>(await x.worker(id)).path));
  const {current,ack,done,checks}=probe(x);
  await x.root('check',{worker:c,job:x.job,request:crypto.randomUUID()});
  const first=current();
  await retire(x,a);
  assert.equal(current().op_id,first.op_id);
  assert.deepEqual((await ack()).args,{stop:paths.slice(0,1)});
  await retire(x,b);
  await retire(x,c);
  assert.equal(current().op_id,first.op_id);
  assert.equal((await ack(first)).args,undefined);
  assert.equal(x.one("SELECT count(*) AS n FROM dot_operations WHERE target_op_id IS NOT NULL AND stop IS NOT NULL").n,0);
  await done(first);
  const second=current();
  assert.notEqual(second.op_id,first.op_id);
  assert.equal((await done(first)).duplicate,true);
  assert.deepEqual((await ack()).args,{stop:paths.slice(1)});
  await done(second);
  assert.deepEqual(checks(),[]);
});

test('a lost stop stays unknown until a later list shows it running, then it is tried only once',async t=>{
  const x=await down(t),{current,ack,done,checks}=probe(x),path=(await x.worker(x.busy)).path;
  const other=await x.spawn('Other.');
  await x.serve(x.d);
  await retire(x,x.busy);
  assert.deepEqual((await ack()).args,{stop:[path]});
  await x.pass(11*MINUTE);
  assert.deepEqual(checks(),[]);
  const see=async()=>{
    await x.root('check',{worker:other,job:x.job,request:crypto.randomUUID()});
    assert.equal((await ack()).args,undefined);
    await done(current(),[{path,status:'running'}]);
  };
  await see();
  assert.deepEqual((await ack()).args,{stop:[path]});
  await x.pass(11*MINUTE);
  await see();
  assert.deepEqual(checks(),[]);
});

test('a silent Dot carries pending stops on its probe, never beside a claimed check',async t=>{
  const x=await down(t),{current,ack,done}=probe(x),path=(await x.worker(x.busy)).path;
  await x.root('check',{worker:x.busy,job:x.job,request:crypto.randomUUID()});
  const first=current();
  await ack();
  const waiting=await x.spawn('Waiting.');
  await x.pass(6*MINUTE);
  assert.equal((await x.note('dot')).state,'silent');
  await retire(x,waiting);
  await retire(x,x.busy);
  assert.equal(current().op_id,first.op_id);
  await x.pass(6*MINUTE);
  assert.equal(current().control_id,(await x.note('dot')).sign);
  assert.deepEqual((await ack()).args,{stop:[path]});
  await done();
  assert.equal((await x.note('dot')).state,'back');
});

test('a claim that expires passes on only later stops, and a pause keeps them pending',async t=>{
  const x=await down(t),{current,ack,done,checks}=probe(x),b=await x.spawn('Other.');
  await x.serve(x.d);
  const path=(await x.worker(b)).path;
  await retire(x,x.busy);
  await ack();
  await retire(x,b);
  x.service().set('control_pause','1');
  await x.pass(11*MINUTE);
  assert.deepEqual(checks(),[]);
  assert.deepEqual(JSON.parse(x.one('SELECT pending_stop FROM dot_roots').pending_stop).paths,[path]);
  x.service().set('control_pause','0');
  await x.spawn('Next.');
  await x.pass(1000);
  assert.equal(current().outcome,'queued');
  assert.deepEqual((await ack()).args,{stop:[path]});
  await done();
});

for(const [how,mode] of [['refuses every signal',410],['never answers','down']])
  test('a stop is asked for an hour at most: a Dot that '+how+' is not asked for ever',async t=>{
    const x=await clocked(t),a=await x.spawn('A.');
    await x.pass(1000);
    x.dot.dot.mode=mode;
    await retire(x,a);
    const count=()=>x.one("SELECT COUNT(*) AS n FROM dot_operations WHERE kind='check'").n,pending=()=>x.one('SELECT pending_stop FROM dot_roots').pending_stop;
    assert.equal(count(),1);
    assert(pending());
    await x.pass(26*60*MINUTE);
    assert.equal(pending(),null);
    const asked=count();
    assert(asked<=6,String(asked));
    await x.pass(26*60*MINUTE);
    assert.equal(count(),asked);
    assert.equal(x.rows("SELECT 1 FROM dot_operations WHERE outcome IN ('queued','claimed')").length,0);
  });

test('room close asks for all workers at work, excluding an unclaimed start and a worker with a result',async t=>{
  const x=await clocked(t),a=await x.spawn('A.'),b=await x.spawn('B.'),c=await x.spawn('C.');
  await x.pass(1000);
  x.ok(await x.talk(c,'QUESTION'));
  await x.spawn('Not taken up.');
  const paths=[(await x.worker(a)).path,(await x.worker(b)).path];
  assert(x.ok(await x.box.admin('room-close',{job:x.job,force:true})).closed);
  const {ack,done,checks}=probe(x);
  assert.deepEqual(new Set((await ack()).args.stop),new Set(paths));
  await done();
  assert.deepEqual(checks(),[]);
});

test('a Dot has one check open, and each request for it keeps its own receipt, which the list shows the same',async t=>{
  const x=await clocked(t),d=x.dot.dot,[a,b]=[await x.spawn('A.'),await x.spawn('B.')],checks=()=>d.taken.filter(c=>c.phase==='check').length;
  await x.pass(6000);
  const ask=async(worker,request=crypto.randomUUID())=>{
    const see=async()=>{
      const r=await x.root('check',{job:x.job,worker,request}),[o]=r.operations;
      assert.deepEqual([o.request,(await x.list({worker,includeTurns:true})).operations.find(l=>l.request===request)],[request,o]);
      return [o.outcome,r.next];
    };
    assert.deepEqual(await see(),['queued','wait']);
    return see;
  };
  const outcomes=(...seen)=>Promise.all(seen.map(async see=>(await see())[0]));
  // Asked for twice, also about the same worker: the Dot does it once, and a request that is repeated later asks for nothing new.
  const same=[await ask(a),await ask(a),await ask(b)];
  await x.pass(6000);
  assert.deepEqual([await outcomes(...same),checks()],[['done','done','done'],1]);
  await x.pass(6000);
  assert.equal(checks(),1);
  // Nobody takes it up. What Madang asks a silent Dot is that same check, whoever wants to know.
  d.mode='down';
  const lost=[await ask(a),await ask(b)];
  await x.pass(7*MINUTE);
  assert.equal((await x.note('dot')).state,'silent');
  assert.deepEqual(await outcomes(...lost),['queued','queued']);
  d.mode='up';
  await x.pass(20*MINUTE);
  assert.deepEqual([await outcomes(...lost),checks()],[['done','done'],2]);
  // The end of a worker ends its own requests and nobody else's.
  for(const [gone,left] of [[b,a],[a,await x.spawn('C.')]]){
    await x.pass(6000);
    const [mine,other]=[await ask(gone),await ask(left)];
    await x.root('retire',{job:x.job,worker:gone,force:true,expectedState:'busy',expectedOpId:(await x.worker(gone)).activeOpId});
    assert.deepEqual(await outcomes(mine,other,same[0]),['withdrawn','queued','done']);
    await x.pass(6000);
    assert.deepEqual(await outcomes(mine,other),['withdrawn','done']);
  }
});

test('back again: first the workers that were at work, then what waits, one at a time and in order',async t=>{
  const x=await down(t),ids=[];
  for(const text of ['Two.','Three.','Four.'])ids.push(await x.spawn(text));
  await x.pass(6*MINUTE);
  // One that comes later waits as well, without a signal of its own.
  const signals=x.signals.length;
  ids.push(await x.spawn('Five.'));
  assert.deepEqual(await waits(x,ids[3]),['busy',true,null]);
  // The owner of the busy worker asks how it is: that shares the one check.
  const asked=await x.root('check',{job:x.job,worker:x.busy,request:crypto.randomUUID()});
  assert.equal(asked.operations[0].controlId,(await x.note('dot')).sign);
  await x.pass(5*MINUTE);
  assert.equal(x.signals.length,signals);
  // The worker's turn has ended meanwhile, and nobody has said so.
  const path=(await x.worker(x.busy)).path;
  x.d.agents.set(path,'completed');
  x.d.mode='up';
  const seen=[];
  x.d.agents.set=function(key,value){seen.push([x.one('SELECT COUNT(*) AS n FROM dot_ended').n,x.rows("SELECT 1 FROM dot_operations WHERE outcome IN ('queued','claimed') AND control_id IS NOT NULL").length]);return Map.prototype.set.call(this,key,value);};
  await x.pass(11*MINUTE);
  assert.deepEqual(x.d.taken.map(c=>c.worker??c.phase),['check',...ids]);
  // As each was started the stopped worker was known, and no other start was under way.
  assert.deepEqual(seen,[[1,1],[1,1],[1,1],[1,1]]);
  assert((await x.worker(x.busy)).stoppedAt);
  assert.deepEqual(ids.map(id=>x.op(id).outcome),Array(4).fill('sent'));
  assert.equal(x.rows('SELECT 1 FROM dot_seats').length,0);
  const note=await x.note('dot');
  assert.deepEqual([note.state,note.waiting],['back',0]);
  assert.equal(x.one('SELECT kind FROM messages WHERE id=?',note.sign).kind,'DONE');
  // An hour later nobody is told any more.
  await x.pass(HOUR);
  assert.equal(await x.note('dot'),undefined);
  x.service().maybeCleanup(x.now);
  assert.equal(x.rows('SELECT 1 FROM dot_silent').length,0);
});

test('a worker that speaks again is shown, and only the Dot itself lets the line go on',async t=>{
  const x=await down(t),taken=await x.spawn('Taken up.');
  let finish;
  await x.serve(x.d,{answer:a=>{finish=()=>x.say(x.d,{job:'~agent/'+a.root,kind:'DONE',strictDone:true,replyTo:a.control,fromLabel:'dot',
    clientRequestId:'DONE-'+a.control,body:'DONE',agentResult:{v:1,phase:'spawn',root:a.root,control:a.control,worker:a.worker,path:a.expectedPath,status:'spawned'}});return null;}});
  const b=await x.spawn('Two.');
  await x.pass(6*MINUTE);
  assert.equal((await x.note('dot')).state,'silent');
  x.ok(await x.talk(x.busy));
  assert.equal((await x.note('dot')).state,'checking');
  assert.deepEqual(await waits(x,b),['busy',true,null]);
  // The Dot ends something it took up before: it runs, so it is asked at once and not at the next time.
  x.d.rung=[];
  x.d.mode='up';
  const before=x.signals.length;
  x.ok(await finish());
  assert.equal(x.op(taken).outcome,'sent');
  await x.pass(1000);
  assert.equal(x.signals.length,before+2);
  assert.deepEqual([(await x.note('dot')).state,x.op(b).outcome],['back','sent']);
});

test('what the Dot had taken up is not started again',async t=>{
  const x=await clocked(t);
  x.start=x.now;
  const d=x.dot.dot,real=x.serve;
  d.mode='down';
  const a=await x.spawn('One.');
  // It takes this one up and is heard of no more.
  await real(d,{answer:()=>null});
  const control=x.op(a).control_id;
  assert.equal(x.op(a).outcome,'claimed');
  const b=await x.spawn('Two.');
  await x.pass(9*MINUTE);
  assert.equal((await x.note('dot')).state,'silent');
  assert.deepEqual([x.op(a).outcome,x.op(a).control_id],['claimed',control]);
  await x.pass(2*MINUTE);
  assert.deepEqual([x.op(a).outcome,x.op(a).control_id],['uncertain',control]);
  d.mode='up';
  d.rung=[];
  await x.pass(15*MINUTE);
  assert.deepEqual(d.taken.map(c=>c.worker??c.phase),[a,'check',b]);
  assert.equal(x.op(a).outcome,'uncertain');
  assert.equal(x.op(b).outcome,'sent');
});

test('a task and an answer for a worker wait as a start does',async t=>{
  const x=await clocked(t);
  const [one,two]=[await x.spawn('One.'),await x.spawn('Two.')];
  await x.pass(MINUTE);
  x.ok(await x.talk(one,'DONE'));
  x.ok(await x.talk(two,'QUESTION'));
  const d=x.dot.dot,question=x.op(two).result_id;
  d.mode='down';
  d.taken=[];
  await x.lead('send',{worker:one,body:'MADANG-SCOPE-V1: Read the test notes and answer.\nAgain.'});
  await x.lead('send',{worker:two,body:'Yes.',answerTo:question});
  await x.pass(40*MINUTE);
  assert.deepEqual([await waits(x,one),await waits(x,two)],[['busy',true,null],['busy',true,null]]);
  d.mode='up';
  await x.pass(11*MINUTE);
  assert.deepEqual(d.taken.map(c=>c.worker??c.phase),['check',one,two]);
  assert.deepEqual([x.op(one),x.op(two)].map(o=>[o.kind,o.outcome]),[['dispatch','sent'],['answer','sent']]);
  // Its time over, an answer is taken back and the question stands again.
  x.ok(await x.talk(two,'QUESTION'));
  d.mode='down';
  await x.lead('send',{worker:two,body:'No.',answerTo:x.op(two).result_id});
  await x.pass(25*HOUR);
  const w=await x.worker(two);
  assert.deepEqual([w.state,w.attention,x.op(two).outcome],['busy','question','rejected']);
});

test('nothing waits for ever: a day for a start, an hour where somebody waits for it, and then the asking ends',async t=>{
  const x=await down(t),b=await x.spawn('Two.'),part=await x.spawn('Part.');
  // The second one looks at a finished result: the owner waits for that.
  x.service().sql.exec('INSERT INTO dot_takeovers VALUES(?,?)',x.op(x.busy).task_id,x.op(part).task_id);
  await x.pass(59*MINUTE);
  assert.deepEqual(await waits(x,part),['busy',true,null]);
  await x.pass(2*MINUTE);
  assert.deepEqual([(await x.worker(part)).retireReason,(await x.worker(part)).declineReason],['spawn_failed','dot_no_answer']);
  await x.pass(22*HOUR+58*MINUTE);
  assert.deepEqual(await waits(x,b),['busy',true,null]);
  await x.pass(2*MINUTE);
  assert.deepEqual([(await x.worker(b)).retireReason,(await x.worker(b)).declineReason],['spawn_failed','dot_no_answer']);
  await x.pass(20*MINUTE);
  const signals=x.signals.length;
  assert.equal(await x.note('dot'),undefined);
  await x.pass(5*HOUR);
  assert.equal(x.signals.length,signals,'nobody is asked any more');
  // The next start finds out for itself.
  await x.spawn('Three.');
  await x.pass(6*MINUTE);
  assert.equal((await x.note('dot')).state,'silent');
});

test('of several named Dots a start goes to the first that answers, and never to another',async t=>{
  const dots=['dot','dot2','dot3','dot4'],x=await clocked(t,{dots});
  x.start=x.now;
  const {dot,dot2,dot3,dot4}=x.dot;
  // One that nothing is wrong with gets it.
  const a=await x.spawn('One.',{dots:['dot2','dot']});
  await x.pass(MINUTE);
  assert.deepEqual([(await x.worker(a)).dot,(await x.worker(a)).choice],['dot2',{dots:['dot2','dot'],skipped:{}}]);
  dot.mode='down';dot2.mode='down';
  const b=await x.spawn('Two.',{dots:['dot','dot2','dot3']}),task=x.op(b).task_id,control=x.op(b).control_id,old=(await x.worker(b)).rootId;
  await x.pass(6*MINUTE);
  // dot is silent. Nothing is known of dot2, so it is next in line.
  assert.deepEqual([(await x.worker(b)).dot,x.op(b).outcome],['dot2','queued']);
  await x.pass(6*MINUTE);
  const w=await x.worker(b);
  assert.deepEqual([w.dot,w.choice.skipped,x.op(b).outcome,x.op(b).task_id],['dot3',{dot:'silent',dot2:'silent'},'sent',task]);
  assert.deepEqual(dot3.taken.map(c=>c.worker),[b]);
  // The first Dot takes it up too late.
  const late=await x.say(dot,{job:'~agent/'+old,kind:'ACK',replyTo:control,fromLabel:'dot',clientRequestId:'ACK-'+control,body:'ACK'});
  assert.equal(late.error.message,'agent_control_inactive');
  dot.mode='up';dot2.mode='up';
  await x.pass(15*MINUTE);
  assert.deepEqual([dot,dot2].map(d=>d.taken.map(c=>c.phase)),[['check'],['spawn','check']]);
  assert.equal(dot4.taken.length,0);
  // The next one goes where it was meant to go first.
  const c=await x.spawn('Three.',{dots:['dot','dot2','dot3']});
  assert.equal((await x.worker(c)).dot,'dot');
});

test('where all named Dots are silent the start waits, and goes to the one that is back first',async t=>{
  const x=await clocked(t,{dots:['dot','dot2','dot3','dot4']}),{dot,dot2,dot3}=x.dot;
  for(const d of Object.values(x.dot))d.mode='down';
  const a=await x.spawn('One.',{dots:['dot','dot2','dot3']});
  await x.pass(20*MINUTE);
  assert.deepEqual((await x.list()).dots.map(n=>[n.dot,n.state]),[['dot','silent'],['dot2','silent'],['dot3','silent']]);
  assert.deepEqual(await waits(x,a),['busy',true,null]);
  // A new one is told at once that it has to wait, and one Dot alone waits for that Dot.
  const b=await x.spawn('Two.',{dots:['dot2','dot3']}),c=await x.spawn('Three.',{dot:'dot'});
  dot2.mode='up';
  await x.pass(11*MINUTE);
  assert.deepEqual(dot2.taken.map(s=>s.worker??s.phase),['check',a,b]);
  assert.deepEqual([(await x.worker(a)).dot,(await x.worker(c)).dot],['dot2','dot']);
  assert.deepEqual(await waits(x,c),['busy',true,null]);
  assert.equal(dot.taken.length+dot3.taken.length,0);
});

test('a refused signal moves the start on, and the Dot that refused it does not get it back',async t=>{
  const x=await clocked(t,{dots:['dot','dot2']}),{dot,dot2}=x.dot;
  dot.mode=410;dot2.mode='down';
  const a=await x.spawn('One.',{dots:['dot','dot2']});
  await x.pass(10*MINUTE);
  const w=await x.worker(a);
  assert.deepEqual([w.dot,w.choice.skipped,!!w.waitsForDot],['dot2',{dot:'refused'},true]);
  dot.mode='up';
  await x.pass(HOUR);
  assert.equal((await x.worker(a)).dot,'dot2');
  assert.equal(dot.taken.length,0);
});

test('a start that goes to another Dot keeps what its task may do, and why a Dot was passed over is kept',async t=>{
  const x=await clocked(t,{dots:['dot','dot2','dot3','dot4'],connect:['dot','dot2']}),{dot,dot2}=x.dot,dots=['dot3','dot','dot2'];
  const brief="MADANG-SCOPE-V1: Purpose: Fix the typo. Material: notes.md. Tools: file read, edits and local checks in the whole project, also reading other paths the task names, and Ilson's skills and MCP tools with their files. Change all that the purpose needs, also beyond the material, and nothing else. Report in Madang, then end.\nDo it.";
  const spawn=args=>x.lead('spawn',{apply:true,workers:[{effort:'high',count:1}],brief,...args});
  const seen=await x.lead('spawn',{workers:[{effort:'high',count:1}],brief,dots});
  assert.deepEqual([seen.dot,seen.dots],['dot',{dot3:'not_connected',dot:'ready',dot2:'ready'}]);
  dot.mode='down';
  const start=async()=>(await spawn({dots,expectedBindingHash:seen.bindingHash})).workers[0];
  const edits=await start(),reads=await start(),task=x.op(edits.id).task_id;
  assert.deepEqual([edits.dot,edits.choice.skipped],['dot',{dot3:'not_connected'}]);
  // So it is where a device gave it that may not approve.
  x.db.prepare('DELETE FROM console_modes WHERE id=?').run(x.op(reads.id).task_id);
  await x.pass(16*MINUTE);
  for(const {id} of [edits,reads]){
    const w=await x.worker(id);
    assert.deepEqual([w.dot,w.choice.skipped,x.op(id).outcome],['dot2',{dot3:'not_connected',dot:'silent'},'sent']);
  }
  assert.deepEqual(x.rows('SELECT id,mode FROM console_modes'),[{id:task,mode:'dot'}]);
  assert.deepEqual([edits,reads].map(({id})=>/What this task may do: (read-only|read, edit and run)/.exec(dot2.taken.find(c=>c.worker===id).message)[1]),['read, edit and run','read-only']);
  // None that can: nothing starts, and each reason is told.
  await assert.rejects(spawn({dots:['dot3','dot4']}),e=>e.message==='no_dot_usable' && JSON.stringify(e.data.dots)==='{"dot3":"not_connected","dot4":"not_connected"}');
  await assert.rejects(spawn({dots:['dot']}),/invalid_dots/);
  await assert.rejects(spawn({dots,dot:'dot'}),/invalid_dots/);
});

test('a restart of the server changes nothing',async t=>{
  const x=await down(t),b=await x.spawn('Two.');
  await x.pass(6*MINUTE);
  x.restart();
  assert.equal((await x.note('dot')).state,'silent');
  await x.pass(HOUR);
  x.restart();
  assert.deepEqual(await waits(x,b),['busy',true,null]);
  x.d.mode='up';
  await x.pass(11*MINUTE);
  assert.deepEqual(x.d.taken.map(c=>c.worker??c.phase),['check',b]);
});

test('a waiting start can be ended, and a new connection of the Dot forgets the silence',async t=>{
  const x=await down(t),b=await x.spawn('Two.'),c=await x.spawn('Three.');
  await x.pass(6*MINUTE);
  await x.root('retire',{job:x.job,worker:b,force:true,expectedState:'busy',expectedOpId:x.op(b).op_id});
  assert.deepEqual([x.op(b).outcome,x.rows('SELECT agent_id FROM dot_seats').map(r=>r.agent_id)],['retired',[c]]);
  const role=x.service().savedRole('dot');
  x.ok(await x.box.admin('dot-role',{dot:'dot',role:'workers',roleRevision:role.revision}));
  assert.equal(await x.note('dot'),undefined);
  assert.deepEqual([(await x.worker(c)).retireReason,x.rows('SELECT 1 FROM dot_seats').length],['connection_changed',0]);
  await x.pass(HOUR);
});

test('while starts are paused nothing is sent, and the alarm does not go round',async t=>{
  const x=await down(t),b=await x.spawn('Two.');
  x.service().set('control_pause','1');
  await x.pass(20*MINUTE);
  assert.deepEqual(await waits(x,b),['busy',true,null]);
  assert.equal(x.signals.length,2);
  x.service().set('control_pause','0');
  x.d.mode='up';
  await x.pass(12*MINUTE);
  assert.equal(x.op(b).outcome,'sent');
});

test('a part of a lead waits an hour at most, and the lead reads why it was not started',async t=>{
  const x=await down(t),sql=x.service().sql,task=x.op(x.busy).task_id;
  sql.exec('INSERT OR REPLACE INTO console_rooms(job,device) VALUES(?,?)',x.job,'cli:'+x.job);
  sql.exec('INSERT INTO dot_teams(task_id,job,lead_id,helpers,created_at) VALUES(?,?,?,?,?)',task,x.job,x.busy,'["dot"]',x.now);
  const at0=x.now;
  x.ok(await x.talk(x.busy,'QUESTION',{body:JSON.stringify({parts:[{to:'dot',purpose:'Find wrong numbers',material:'parser.js',needs:'read',task:'Read parser.js.'}]})}));
  await x.pass(8*MINUTE);
  const part=()=>x.one('SELECT * FROM dot_parts');
  assert.deepEqual([part().refused,(await x.worker(part().agent_id)).waitsForDot?.until],[null,new Date(at0+HOUR).toISOString()]);
  await x.pass(53*MINUTE);
  assert.deepEqual([part().open,(await x.worker(part().agent_id)).retireReason],[0,'spawn_failed']);
  // The lead's own turn waits for the same Dot, and starts with this text once it is back.
  assert.deepEqual([x.op(x.busy).task_id,(await waits(x,x.busy)).slice(0,2)],[task,['busy',true]]);
  assert.match(x.one('SELECT m.body FROM dot_parts p JOIN messages m ON m.id=p.notice_id').body,
    /the Dot did not answer in time\. Nothing was done\./);
});
