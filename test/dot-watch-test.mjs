// madang dot watch against Madang's real server code: whatever becomes of a worker is told once, and none of it is passed over.
// Time is played, for the server and for the command.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import test from 'node:test';
import {clocked,MINUTE} from './clock-fixture.mjs';
import {scoped} from './dot-call-fixture.mjs';
import {command} from '../cli/dot-args.mjs';
import {watch} from '../cli/dot-watch.mjs';
import {sayDot} from '../cli/dot-view.mjs';

const sha=s=>createHash('sha256').update(s).digest('hex');
async function world(t,options){
  const x=await clocked(t,options);
  t.mock.method(performance,'now',()=>x.now);
  // step: what happens before the second look. looks: how often the server was asked.
  const look=async(args=[],step)=>{
    const from=x.now;
    let looks=0;
    const r=await watch({...command(['watch','--job',x.job,...(args.includes('--for')?[]:['--for','3']),...args]),api:{checkLead:async()=>({cred:{}}),
      broker:async({payload})=>{looks++;return {ok:true,...await x.root('list',{...payload,subject:x.subject,includeReasons:true})};},
      call:async(_,q)=>x.ok(await x.box.read('pc',q)),
      sleep:async ms=>{const until=x.now+ms;await step?.();step=undefined;await x.pass(Math.max(0,until-x.now));}}});
    return {...r,looks,minutes:(x.now-from)/MINUTE};
  };
  const start=async(brief,args)=>{const id=await x.spawn(brief,args);await x.pass(6000);return id;};
  const done=async(id,body='Done.')=>x.ok(await x.talk(id,'DONE',{body})).id;
  return Object.assign(x,{watch:look,start,done,own:(action,args)=>x.root(action,{job:x.job,subject:x.subject,request:randomUUID(),...args}),
    owner:(action,args)=>x.root(action,{job:x.job,request:randomUUID(),...args}),
    task:id=>x.op(id).task_id,retire:async(by,id)=>by('retire',{worker:id,force:true,expectedState:(await x.worker(id)).state,expectedOpId:x.op(id).op_id})});
}
const told=r=>r.events.map(e=>[e.reason,e.text??e.why??e.answerTo]);

test('a result is told although nobody saw its worker at work, and never again',async t=>{
  for(const idle of [false,true]){
    const x=await world(t),b0=idle&&await x.start(),a=await x.start('A.'),after=x.task(a);
    const first=await x.watch(['--after',after],async()=>{
      let b=b0;
      if(idle)await x.lead('send',{worker:b,body:scoped('B.')});else b=await x.spawn('B.');
      await x.pass(6000);
      await x.done(b,'B first.');
      await x.done(a,'A second.');
    });
    assert.deepEqual([told(first),first.minutes,first.next],[[['done','B first.'],['done','A second.']],1,'none']);
    const next=await x.watch(['--after',first.after]);
    assert.deepEqual([next.events,next.working,next.next,next.looks,next.after],[[],[],'none',1,first.after]);
    // Whoever goes back hears of both again.
    assert.deepEqual(told(await x.watch(['--after',after])),told(first));
  }
});

test('a result stays to be told however much is checked and ends after it',async t=>{
  const x=await world(t),a=await x.start('A.'),after=x.task(a);
  await x.done(a,'The only result.');
  for(let i=0;i<50;i++){await x.own('check',{worker:a});await x.pass(6000);}
  assert.equal(x.one("SELECT COUNT(*) AS n FROM dot_operations WHERE agent_id=? AND kind='check'",a).n,50);
  assert.deepEqual(told(await x.watch(['--after',after])),[['done','The only result.']]);
  assert.deepEqual(told(await x.watch(['--worker',a])),[['done','The only result.']],'also without a mark, when it is named');
  await x.own('retire',{worker:a});
  for(let i=0;i<50;i++){await x.own('retire',{worker:await x.start()});await x.pass(1000);}
  assert.deepEqual(told(await x.watch(['--after',after])),[['done','The only result.']]);
});

test('a worker that is gone without a result is told once, and not to the one who ended it',async t=>{
  const x=await world(t),[a,b,c]=[await x.start('A.'),await x.start('B.'),await x.start('C.')],after=x.task(a);
  // The lead ends it while a watch waits for it, as in another window. That watch has to end.
  const own=await x.watch(['--worker',a,'--after',after],()=>x.retire(x.own,a));
  assert.deepEqual([told(own),own.working,own.next],[[['ended','forced']],[],'none']);
  for(const args of [['--worker',a,'--after',own.after],['--worker',a,'--after',after]])assert.deepEqual((await x.watch(args)).events,[]);
  const owner=await x.watch(['--after',own.after],()=>x.retire(x.owner,b));
  assert.deepEqual([told(owner),owner.working.map(w=>w.worker),owner.next],[[['ended','forced']],[c],'watch']);
  const next=await x.watch(['--after',owner.after]);
  assert.deepEqual([next.events,next.minutes,next.next],[[],3,'watch']);
});

test('a start or a task that the Dot refuses is told once, with the reason',async t=>{
  const x=await world(t),a=await x.spawn('A.'),after=x.task(a);
  const refuse=phase=>x.serve(x.dot.dot,{answer:d=>d.phase===phase?{worker:d.worker,...(d.task&&{task:d.task}),status:'rejected',reason:'Not allowed here.'}:undefined});
  await refuse('spawn');
  const start=await x.watch(['--after',after]);
  assert.deepEqual([told(start),start.next],[[['not_started','Not allowed here.']],'none']);
  for(const named of [[],['--worker',a]])assert.deepEqual((await x.watch([...named,'--after',start.after])).events,[]);
  const b=await x.start();
  await x.lead('send',{worker:b,body:scoped('B.')});
  await refuse('dispatch');
  const task=await x.watch(['--after',start.after]);
  assert.deepEqual([told(task),task.events[0].worker,x.one('SELECT state FROM dot_agents WHERE agent_id=?',b).state],[[['not_started','Not allowed here.']],b,'idle']);
});

test('a result is told when it can be seen: after the Dot has confirmed the start, and again as the last word when nobody could take it over',async t=>{
  const x=await world(t),slow=await x.start('Slow.'),after=x.task(slow);
  // The Dot takes a start up and does not say yet how it went.
  x.dot.dot.mode='down';
  const fast=await x.start('Fast.');
  await x.serve(x.dot.dot,{answer:()=>null});
  await x.done(fast,'Fast one.');
  const hidden=await x.watch(['--after',after,'--for','1']);
  assert.deepEqual(hidden.events,[]);
  await x.done(slow,'Slow one.');
  const first=await x.watch(['--after',hidden.after]);
  assert.deepEqual(told(first),[['done','Slow one.']]);
  x.dot.dot.mode='up';
  await x.serve(x.dot.dot);
  const next=await x.watch(['--after',first.after]);
  assert.deepEqual([told(next),(await x.watch(['--after',next.after])).events],[[['done','Fast one.']],[]]);

  await x.box.admin('dot-look',{dot:'dot',look:'new'});
  const author=await x.start('Write it.');
  x.dot.dot.mode='down';
  await x.done(author,'Written.');
  const taken=await x.watch(['--after',next.after,'--for','1']);
  assert.deepEqual([taken.events,taken.working.map(w=>!!w.rechecks)],[[],[true]],'the new worker is waited for');
  await x.serve(x.dot.dot,{answer:d=>({worker:d.worker,status:'rejected',reason:'No.'})});
  const last=await x.watch(['--after',taken.after]);
  assert.deepEqual([told(last),last.events[0].worker,(await x.watch(['--after',last.after])).events],[[['done','Written.']],author,[]]);
});

test('watch follows the check and names the original worker',async t=>{
  const x=await world(t);
  await x.box.admin('dot-look',{dot:'dot',look:'new'});
  const author=await x.start('Write it.'),after=x.task(author);
  await x.start('Other.');
  await x.done(author,'Written.');
  await x.pass(6000);
  const next=x.one("SELECT agent_id FROM dot_agents WHERE retired_at IS NULL AND active_task_id=(SELECT by_task_id FROM dot_takeovers WHERE task_id=?)",after).agent_id;
  await x.done(next,'UNCHANGED\nIt holds.');
  for(const args of [['--after',after],['--worker',author,'--after',after],['--worker',author],['--worker',next]]){
    const r=await x.watch(args);
    assert.deepEqual([r.events.map(e=>[e.reason,e.worker,e.text,e.result]),r.working.length],[[['done',author,'UNCHANGED\nIt holds.','Written.']],args.includes('--worker')?0:1],args.join(' '));
  }
});

test('a question is told once, waits in working, and is told again when the Dot will not take the answer',async t=>{
  const x=await world(t),a=await x.start('A.'),after=x.task(a),q=x.ok(await x.talk(a,'QUESTION',{body:'Which branch?'})).id;
  const ask=await x.watch(['--after',after]);
  assert.deepEqual([told(ask),ask.events[0].answerTo,ask.working,ask.next],[[['question','Which branch?']],q,[],'answer']);
  assert.deepEqual(told(await x.watch()),told(ask),'without a mark it is how things stand');
  const again=await x.watch(['--after',ask.after]);
  assert.deepEqual([again.events,again.working.map(w=>w.answerTo),again.next,again.looks],[[],[q],'answer',1]);
  assert.match(again.hint,/waits for your answer/);
  const b=await x.start('B.'),other=await x.watch(['--after',again.after]);
  assert.deepEqual([other.events,other.working.map(w=>w.answerTo),other.next,other.minutes],[[],[q,undefined],'watch',3]);
  await x.lead('send',{worker:a,answerTo:q,body:'main'});
  await x.serve(x.dot.dot,{answer:d=>({worker:d.worker,task:d.task,status:'rejected',reason:'No.'})});
  const back=await x.watch(['--after',other.after]);
  assert.deepEqual([back.events.map(e=>[e.reason,e.answerTo]),back.working.map(w=>w.worker)],[[['question',q]],[b]]);
});

test('a stop is told with what it means and the last report, once',async t=>{
  const x=await world(t),a=await x.start('A.'),after=x.task(a);
  x.ok(await x.talk(a,'REPORT',{body:'Half of it is there.'}));
  const heard=new Date(x.now).toISOString();
  await x.pass(3*MINUTE);
  for(const path of x.dot.dot.agents.keys())x.dot.dot.agents.set(path,'completed');
  const stopped=await x.watch(['--after',after],()=>x.own('check',{worker:a}));
  assert.deepEqual([told(stopped),stopped.events[0].lastHeardAt,stopped.next],[[['stopped','Half of it is there.']],heard,'retire']);
  const alone=await x.watch(['--after',stopped.after]);
  assert.deepEqual([alone.events,alone.working,alone.next,alone.looks],[[],[],'none',1]);
  assert.deepEqual(told(await x.watch()),told(stopped));
  // It speaks after all, so it has not stopped.
  x.ok(await x.talk(a,'REPORT',{body:'On it again.'}));
  const on=await x.watch(['--after',after]);
  assert.deepEqual([on.events,on.working.length,on.next],[[],1,'watch']);
});

test('a start that ended at once is told within minutes, with the error word for word',async t=>{
  const x=await world(t),d=x.dot.dot,error='The model `gpt-9` is not supported when using Codex with a ChatGPT account.';
  d.stillborn=true;
  const a=await x.start('A.'),{path}=await x.worker(a);
  d.agents.set(path,'completed');
  d.says=`ERROR ${path}: ${error}`;
  const {events:[dead],next,minutes}=await x.watch(['--after',x.task(a),'--for','10']);
  assert.deepEqual([dead.reason,dead.neverStarted,dead.stopReason,next],['stopped',true,error,'retire']);
  sayDot(dead);
  assert.match(dead.meaning,/before it opened the task/);
  assert(minutes<=4,'after '+minutes+' minutes');
});

test('that it is not known whether a worker has its task is told once, and others are waited for',async t=>{
  const x=await world(t),a=await x.spawn('A.'),after=x.task(a);
  await x.serve(x.dot.dot,{answer:d=>({worker:d.worker,status:'unknown'})});
  const first=await x.watch(['--after',after]);
  assert.deepEqual([first.events.map(e=>[e.reason,e.worker]),first.next],[[['uncertain',a]],'check']);
  const alone=await x.watch(['--after',first.after]);
  assert.deepEqual([alone.events,alone.working.map(w=>w.attention),alone.next,alone.looks],[[],['uncertain'],'check',1]);
  const b=await x.start('B.'),both=await x.watch(['--after',first.after],()=>x.done(b,'B.'));
  assert.deepEqual([told(both),both.minutes],[[['done','B.']],1]);
  await x.done(a,'It had it.');
  assert.deepEqual(told(await x.watch(['--after',both.after])),[['done','It had it.']]);
});

test('a silent worker ends it after --quiet minutes, and nobody at work at once',async t=>{
  const x=await world(t),idle=await x.watch();
  assert.deepEqual([idle.events,idle.working,idle.next,idle.looks],[[],[],'none',1]);
  const a=await x.start('A.'),quiet=await x.watch(['--after',x.task(a),'--quiet','10','--for','60']);
  assert.deepEqual([quiet.events.map(e=>[e.reason,e.worker]),quiet.minutes,quiet.working,quiet.next],[[['quiet',a]],10,[],'check']);
  assert.match(quiet.hint,/longer --quiet/);
});

test('what --only and --worker leave out is named, because --after goes past it',async t=>{
  const x=await world(t),a=await x.start('A.'),b=await x.start('B.'),after=x.task(a),result=await x.done(a,'A.'),q=x.ok(await x.talk(b,'QUESTION',{body:'Which?'})).id;
  const only=await x.watch(['--only','question,blocked','--after',after]);
  assert.deepEqual([told(only),only.leftOut.map(e=>[e.reason,e.worker,e.resultId])],[[['question','Which?']],[['done',a,result]]]);
  const named=await x.watch(['--worker',a,'--after',after]);
  assert.deepEqual([told(named),named.leftOut.map(e=>[e.reason,e.worker,e.answerTo])],[[['done','A.']],[['question',b,q]]]);
  assert.equal((await x.watch(['--after',after])).leftOut,undefined);
  // Nobody else goes on by itself, so a question that was not asked for ends it as well.
  const left=await x.watch(['--only','done','--after',only.after]);
  assert.deepEqual([left.events,left.working.map(w=>w.answerTo),left.next,left.looks],[[],[q],'answer',1]);
});

test('only what the lead may see is told, page after page, and the parts of a Dot lead are not',async t=>{
  const x=await world(t),a=await x.start('A.'),after=x.task(a);
  const keyId=randomBytes(12).toString('hex'),other=sha('other');
  x.ok(await x.box.admin('lead-lease',{subject:other,job:x.job,keyId,tokenHash:sha(keyId)}));
  const theirs=x.ok(await x.box.admin('dot-worker-spawn',{job:x.job,request:randomUUID(),apply:true,dot:'dot',workers:[{effort:'high',count:1}],brief:scoped('Theirs.')},keyId)).workers[0].id;
  await x.pass(6000);
  await x.done(theirs,'Theirs.');
  // 120 more of that kind in between, so that the first two pages hold nothing for this lead.
  const {seq,op_id,ref}=x.one('SELECT * FROM dot_watch WHERE agent_id=?',theirs);
  for(let i=1;i<=120;i++)x.db.prepare('INSERT INTO dot_watch VALUES(?,?,?,?,?,?)').run(x.job,seq+i,'done',theirs,op_id,ref);
  x.db.exec("UPDATE sqlite_sequence SET seq=seq+120 WHERE name='messages'");
  await x.done(a,'Mine.');
  const r=await x.watch(['--after',after]);
  assert.deepEqual([told(r),r.looks],[[['done','Mine.']],3]);
  // The owner's workers are there for every lead of the room.
  const lead=await x.start('Lead.'),part=await x.start('Part.'),task=x.task(lead),ask=x.ok(await x.talk(lead,'QUESTION',{body:'Parts.'})).id;
  x.db.prepare("INSERT INTO dot_teams(task_id,job,lead_id,helpers,created_at) VALUES(?,?,?,'[]',?)").run(task,x.job,lead,x.now);
  x.db.prepare("INSERT INTO dot_parts(ask_id,n,task_id,request,agent_id,mail_id) VALUES(?,1,?,'r',?,?)").run(ask,task,part,x.task(part));
  const team=await x.watch(['--after',r.after,'--for','1'],()=>x.done(part,'Part.'));
  assert.deepEqual([team.events,team.working.map(w=>[w.worker,w.answerTo]),team.next],[[],[[lead,undefined]],'watch']);
});

test('a silent Dot is told once, not with each of its workers, and that it is back only to whoever knew',async t=>{
  const x=await world(t),a=await x.start('A.'),after=x.task(a);
  await x.start('B.');
  x.dot.dot.mode='down';
  await x.own('check',{worker:a});
  await x.pass(20*MINUTE);
  const silent=await x.watch(['--after',after,'--quiet','10']);
  assert.deepEqual([silent.events.map(e=>[e.reason,e.dot]),silent.working.length,silent.next],[[['dot_silent','dot']],2,'watch']);
  assert.deepEqual((await x.watch()).events.map(e=>e.reason),['dot_silent']);
  const back=await x.watch(['--after',silent.after,'--quiet','90','--for','60'],()=>{x.dot.dot.mode='up';});
  assert.deepEqual(back.events.map(e=>[e.reason,!!e.backAt]),[['dot_back',true]]);
  assert(back.minutes>1);
  for(const args of [['--after',back.after],[]])assert.deepEqual((await x.watch([...args,'--quiet','90'])).events,[]);
});

test('what became of another Dot is named by a watch for one worker, because --after goes past it',async t=>{
  const x=await world(t,{dots:['dot','dot2']}),a=await x.start('A.',{dot:'dot'}),after=x.task(a),b=await x.start('B.',{dot:'dot2'});
  x.dot.dot2.mode='down';
  await x.own('check',{worker:b});
  await x.pass(20*MINUTE);
  const named=await x.watch(['--worker',a,'--after',after,'--quiet','90']);
  assert.deepEqual([named.events,named.leftOut.map(e=>[e.reason,e.dot]),named.working.map(w=>w.worker)],[[],[['dot_silent','dot2']],[a]]);
  x.dot.dot2.mode='up';
  await x.pass(20*MINUTE);
  const back=await x.watch(['--worker',a,'--after',named.after,'--quiet','90']);
  assert.deepEqual([back.events,back.leftOut.map(e=>[e.reason,e.dot])],[[],[['dot_back','dot2']]]);
});

test('a mark from before the archive says that something may be missing, and goes on from there',async t=>{
  const x=await world(t),a=await x.start('A.'),after=x.task(a);
  await x.done(a,'Old.');
  const b=await x.start('B.'),upTo=Number(x.task(b).slice(1))-1;
  x.ok(await x.box.admin('archive-confirm',{upToSeq:upTo,count:x.one("SELECT COUNT(*) AS n FROM messages WHERE seq<=? AND job NOT LIKE '~%'",upTo).n}));
  assert.equal(x.one('SELECT COUNT(*) AS n FROM dot_watch').n,0);
  const gap=await x.watch(['--after',after]);
  assert.deepEqual([gap.gap,gap.events,gap.working.map(w=>w.worker),gap.looks],[true,[],[b],1]);
  assert.match(gap.hint,/may be missing/);
  const next=await x.watch(['--after',gap.after],()=>x.done(b,'New.'));
  assert.deepEqual([told(next),next.gap],[[['done','New.']],undefined]);
});
