// madang dot spawn and dot send with --tasks against Madang's real server code: one file, one request for each task, and whatever goes wrong on
// the way, no task is given out twice or to anybody else. The command runs in this process, with a way to the server that a test can break.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {clocked,HOUR} from './clock-fixture.mjs';
import {dotWorkerCommand} from '../cli/dot-worker.mjs';
import {OUTPUT_LINE as OUTPUT} from '../src/dot/task-output.mts';

for(const k of Object.keys(process.env))if(/^(MADANG_(?!TEST_)|ILSON_AGENT)/i.test(k))delete process.env[k];
const ORIGIN='https://mail.example.invalid',OWNER='a'.repeat(64),SESSION='5'.repeat(64);
const SUBJECT=createHash('sha256').update(JSON.stringify(['madang-auto-lead-v1',OWNER,SESSION])).digest('hex');
const NAMES=['docs','tests','parser','server'];
const task=(name,over={})=>({name,purpose:'Check the '+name,material:name+'/',needs:'read',brief:`Secret words for ${name}.`,...over});
const forWorker=(worker,over)=>{const {name,...rest}=task(worker,over);return {worker,...rest};};

async function world(t,options){
  const x=await clocked(t,options),root=mkdtempSync(join(tmpdir(),'madang-tasks-')),home=join(root,'client');
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));
  t.mock.method(performance,'now',()=>x.now);
  mkdirSync(home);
  process.env.MADANG_HOST_HOME=root;
  writeFileSync(join(root,'lead-trust.json'),JSON.stringify({origin:ORIGIN,owner:OWNER,enabled:true}));
  let files=0;
  const w=Object.assign(x,{home,asked:[],listed:0,
    // Every request of the command that changes or previews something, on its way to the server and back.
    way:(args,go)=>go(),
    // Its lease for the room, and its look at it.
    enter:go=>go(),
    look:go=>go(),
    file(tasks){const f=join(root,`tasks-${++files}.json`);writeFileSync(f,typeof tasks==='string'||Buffer.isBuffer(tasks)?tasks:JSON.stringify(tasks));return f;},
    async cli(args,exit=0){
      const r=await dotWorkerCommand(args,{home,leadSession:()=>SESSION,
        checkLead:job=>w.enter(async()=>({cred:{session:SUBJECT},status:{job,lead:{automatic:true}}})),
        broker:({action,payload})=>w.look(async()=>{w.listed++;return {ok:true,...await x.root(action.slice('dot-worker-'.length),{...payload,subject:x.subject})};}),
        call:async(name,args)=>{
          if(name==='mail_read')return x.ok(await x.box.read('pc',args));
          w.asked.push(args);
          return w.way(args,async()=>{
            const {action,...input}=args;
            try{return await x.lead(action.slice('dot-worker-'.length),input);}
            catch(e){throw Object.assign(e,{code:-32009,...(e.data?.dots&&{dots:e.data.dots})});}
          });
        },
        sleep:async ms=>{await x.pass(ms);}});
      assert.equal(r.exit,exit,args.join(' ')+' -> '+JSON.stringify(r.out));
      return r.out;
    },
    spawn4:(tasks,...more)=>['spawn','--job',x.job,'--dot','dot','--tasks',w.file(tasks),...more],
    send4:(tasks,...more)=>['send','--job',x.job,'--tasks',w.file(tasks),...more],
    // An idle worker of this name, and the one that has the name now.
    async idle(name){const [{id}]=(await x.lead('spawn',{apply:true,dot:'dot',workers:[{effort:'high',count:1,name}]})).workers;await x.pass(6000);return id;},
    async gone(id){await x.root('retire',{job:x.job,worker:id,subject:x.subject,request:randomUUID(),force:true,expectedState:(await x.worker(id)).state,expectedOpId:x.op(id).op_id});},
    // What this PC has noted, changed from outside.
    journal(sql){const db=new DatabaseSync(join(home,'dot-intents.sqlite'));db.exec(sql);db.close();},
    async done(id){await x.pass(6000);x.ok(await x.talk(id,'DONE',{body:'Done.'}));},
    // The tasks that were given out: whom to, and the last line of the text.
    given:()=>x.rows("SELECT o.agent_id,o.task_id,m.body FROM dot_operations o JOIN messages m ON m.id=o.task_id WHERE o.kind IN ('spawn','dispatch') ORDER BY o.rowid")
      .map(r=>[r.agent_id,r.body.split('\n').at(-1),r.task_id]),
  });
  return w;
}
const states=r=>r.tasks.map(t=>t.status);
const applied=w=>w.asked.filter(a=>a.apply!==false);
const secrets=names=>names.map(name=>`Secret words for ${name}.`);
const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};

test('a file with anything wrong in it is refused as a whole, with the place, before the server is asked',async t=>{
  const w=await world(t),four=NAMES.map(n=>task(n)),last=over=>[...four.slice(0,3),{...four[3],...over}];
  for(const [tasks,error,hint] of [
    ['[{"name":"docs",','invalid_tasks',/must hold JSON/],[Buffer.from([0x5b,0xff,0x5d]),'invalid_tasks',/UTF-8/],['x'.repeat(1024*1024+1),'invalid_tasks',/at most/],
    [{},'invalid_tasks',/array of 1 to 8/],[[],'invalid_tasks',/array of 1 to 8/],[Array.from({length:9},(_,i)=>task('w'+i)),'invalid_tasks',/array of 1 to 8/],
    [[...four.slice(0,3),'server'],'invalid_tasks',/Task 4: It must be an object/],
    [last({brief:undefined}),'invalid_tasks',/Task 4 \(server\): brief must be text/],[last({brief:' '}),'invalid_tasks',/brief must be text/],[last({needs:7}),'invalid_tasks',/needs must be text/],
    [last({scope:'x'}),'invalid_tasks',/unknown field scope\. The fields are name, purpose, material, needs, brief, model, effort\./],
    [last({needs:'write'}),'invalid_tasks',/^Nothing was sent\. Task 4 \(server\): needs must be read .*edit\.$/],
    [last({name:'Server'}),'invalid_tasks',/^Nothing was sent\. Task 4: name is 1 to 32/],[last({name:'docs'}),'invalid_tasks',/Task 4 \(docs\): An earlier task has the same name/],
    [last({model:'gpt-6.3-astra'}),'invalid_tasks',/6\.3-astra cannot be spawned/],[last({effort:'persistent'}),'invalid_tasks',/persistent is not available/],
    [last({purpose:'a\nb'}),'invalid_scope',/Task 4 \(server\): purpose must be one line/],[last({purpose:'가'.repeat(120)}),'invalid_scope',/too long together/],
    [last({brief:'a\0b'}),'invalid_brief',/Task 4/],[last({brief:'a'.repeat(16384)}),'invalid_brief',/The scope line and brief together/],
    [last({brief:'MADANG-SCOPE-V1: other\nbody'}),'invalid_brief',/already starts/],
    // The server would refuse these two only when the three before them had started.
    ...['purpose','brief'].map(k=>[last({[k]:'A \ud800 alone.'}),'invalid_tasks',new RegExp(`^Nothing was sent\\. Task 4 \\(server\\): ${k} has half a character`)]),
    [last({brief:'List them.\n\n'+OUTPUT+'\n{"type":"string"}'}),'invalid_tasks',/^Nothing was sent\. Task 4 \(server\): brief has a MADANG-OUTPUT-V1 line/]]){
    const r=await w.cli(w.spawn4(tasks),2);
    assert.equal(r.error,error,JSON.stringify(r));
    assert.match(r.hint,hint);
  }
  for(const [over,hint] of [[{model:'sol'},/unknown field model/],[{worker:'No one'},/worker must be the name or the ID/],[{worker:'docs'},/same worker/]])
    assert.match((await w.cli(w.send4([...NAMES.slice(0,3).map(n=>forWorker(n)),forWorker('server',over)].map((x,i)=>i===3?{...x,...over}:x)),2)).hint,hint);
  // What is about one task only does not go with a file of them.
  for(const more of [['--count','1'],['--pool','high:1'],['--wait','0'],['--name','docs'],['--brief','x'],['--brief-file','x'],['--purpose','x'],['--scope','x']]){
    const r=await w.cli(w.spawn4(four,...more),2);
    assert.deepEqual([r.error,r.hint.includes(more[0])],['usage',true]);
  }
  for(const more of [['--add'],['--answer','m5'],['--wait','5'],['--worker','docs'],['--brief-file','x']])
    assert.match((await w.cli(w.send4([forWorker('docs')],...more),2)).hint,/^--tasks does not go with --/);
  assert.equal((await w.cli(w.spawn4(four,'--effort','huge'),2)).error,'usage');
  assert.equal((await w.cli(['spawn','--job',w.job,'--dot','dot','--tasks',join(w.home,'none.json')],2)).error,'invalid_tasks');
  assert.deepEqual([w.asked,w.listed,readdirSync(w.home)],[[],0,[]]);
});

test('one preview and one --yes start four workers in order, and the same again only tells how it stands',async t=>{
  const w=await world(t),tasks=[task('docs'),task('tests',{effort:'high'}),task('parser',{model:'sol'}),task('server')],args=w.spawn4(tasks,'--effort','low','--no-recheck');
  const pv=await w.cli(args);
  assert.deepEqual({...pv,request:0,room:0},{preview:true,request:0,room:0,dot:'dot',liveCount:0,tasks:[{name:'docs',model:'gpt-6.2-astra',effort:'low'},
    {name:'tests',model:'gpt-6.2-astra',effort:'high'},{name:'parser',model:'gpt-6.2-sol',effort:'low'},{name:'server',model:'gpt-6.2-astra',effort:'low'}],next:'apply',job:w.job});
  assert.deepEqual([w.asked.length,w.given()],[4,[]],'the server has looked at each, and nothing has started');
  const out=await w.cli([...args,'--yes']),given=w.given();
  assert.deepEqual(out,{request:pv.request,tasks:NAMES.map((name,i)=>({name,status:'accepted',task:given[i][2]})),watch:`dot watch --job ${w.job} --after ${given[0][2]}`,next:'wait',job:w.job});
  assert.deepEqual(given.map(g=>g[1]),NAMES.map(n=>`Secret words for ${n}.`));
  const sent=applied(w);
  assert.deepEqual(sent.map(a=>[a.workers,a.recheck]),[['gpt-6.2-astra','low'],['gpt-6.2-astra','high'],['gpt-6.2-sol','low'],['gpt-6.2-astra','low']].map(([model,effort],i)=>
    [[{model,effort,count:1,name:NAMES[i]}],false]));
  assert.match(sent[0].brief,/^MADANG-SCOPE-V1: Purpose: Check the docs\. Material: docs\/\. Tools: .*\nSecret words for docs\.$/);
  // Each task has a number of its own, and the preview was asked under the same.
  assert.deepEqual([new Set(sent.map(a=>a.request)).size,sent.map(a=>a.request)],[4,w.asked.slice(0,4).map(a=>a.request)]);
  const full=await w.cli([...args,'--yes','--full']);
  assert.deepEqual(full.tasks.map(r=>[r.id,r.request]),given.map(([id],i)=>[id,sent[i].request]));
  assert.deepEqual(await w.cli([...args,'--yes','--request',pv.request]),out);
  assert.deepEqual([applied(w).length,w.given().length],[4,4],'what was accepted is not sent again');
  // This PC keeps the hash of the input, whom a task is for and its number. It keeps no text.
  for(const f of readdirSync(w.home))assert.doesNotMatch(readFileSync(join(w.home,f),'latin1'),/Secret|Check the|MADANG-SCOPE/,f);
});

test('nothing starts when the last task is wrong, or when the file has changed since the preview',async t=>{
  const w=await world(t),four=NAMES.map(n=>task(n));
  const taken=await w.idle('server');
  const r=await w.cli(w.spawn4(four),1);
  assert.deepEqual([r.error,r.hint],['worker_name_taken','Nothing was sent. Task 4 (server): A worker of this room has that name. Choose another name, or give that worker the task with dot send.']);
  const again=await w.cli([...w.spawn4(four),'--yes','--request',r.request],2);
  assert.deepEqual([again.error,again.next],['preview_required','preview']);
  await w.gone(taken);
  const args=w.spawn4(four),{request}=await w.cli(args);
  for(const other of [[...four.slice(0,3),task('server',{brief:'Other words.'})],[four[1],four[0],...four.slice(2)],four.slice(0,3)]){
    assert.equal((await w.cli([...w.spawn4(other),'--yes','--request',request],2)).error,'request_conflict');
    assert.equal((await w.cli([...w.spawn4(other),'--yes'],2)).error,'preview_required');
  }
  assert.deepEqual([applied(w),w.given()],[[],[]]);
  // dot send has no preview. It looks at all workers first.
  const ids=[];
  for(const n of NAMES.slice(0,3))ids.push(await w.idle(n));
  const missing=await w.cli(w.send4(NAMES.map(n=>forWorker(n))),1);
  assert.deepEqual([missing.error,missing.hint],['worker_not_found','Nothing was sent. Task 4 (server): No open worker of this room has this name or ID.']);
  await w.lead('send',{worker:await w.idle('server'),body:'MADANG-SCOPE-V1: x\nBefore.'});
  const busy=await w.cli(w.send4(NAMES.map(n=>forWorker(n)),'--request',request),2);
  assert.equal(busy.error,'request_conflict','a number stands for one input, whatever the command');
  const held=await w.cli(w.send4(NAMES.map(n=>forWorker(n))),1);
  assert.deepEqual([held.error,/^Nothing was sent\. Task 4 \(server\): That worker still has a task/.test(held.hint)],['worker_busy',true]);
  const twice=await w.cli(w.send4([...NAMES.slice(0,3).map(n=>forWorker(n)),forWorker(ids[0])]),2);
  assert.match(twice.hint,new RegExp(`^Nothing was sent\\. Task 4 \\(${ids[0]}\\): An earlier task is for the same worker`));
  assert.deepEqual([applied(w),w.given().length],[[],1]);
});

test('after a lost answer the same command goes on, each task is given out once, and a name used again gets nothing',async t=>{
  const w=await world(t),ids={};
  for(const n of NAMES)ids[n]=await w.idle(n);
  const tasks=NAMES.map(n=>forWorker(n)),request=randomUUID(),args=w.send4(tasks,'--request',request);
  let n=0;
  w.way=async(_,go)=>{const r=await go();if(++n===3)throw new Error('The answer did not come back.');return r;};
  const cut=await w.cli(args,4);
  assert.deepEqual([cut.error,cut.next,states(cut)],['outcome_unknown','check',['accepted','accepted','unknown','not_attempted']]);
  assert.match(cut.hint,/^Task 3 \(parser\) may have been accepted: there was no clear answer\. Those after it were not sent\. Run the same command again/);
  assert.equal(cut.watch,`dot watch --job ${w.job} --after ${cut.tasks[0].task}`);
  assert.equal(w.given().length,3);
  // Another order is another input, also now.
  assert.equal((await w.cli(w.send4([tasks[1],tasks[0],tasks[2],tasks[3]],'--request',request),2)).error,'request_conflict');
  // Meanwhile both names pass to new workers: the one whose task had arrived, and the one whose task had not been sent.
  for(const name of ['parser','server']){await w.gone(ids[name]);ids['new '+name]=await w.idle(name);}
  const on=await w.cli(args,1);
  assert.deepEqual([on.error,states(on)],['worker_not_found',['accepted','accepted','accepted','refused']]);
  assert.match(on.hint,/^Task 4 \(server\) was refused: The worker it was for has ended\. Another one of the same name does not get it\. Now put what is left in a new file and leave out --request\.$/);
  assert.equal(on.watch,cut.watch);
  assert.deepEqual(w.given().map(g=>g.slice(0,2)),NAMES.slice(0,3).map(name=>[ids[name],`Secret words for ${name}.`]));
  assert.deepEqual(applied(w).map(a=>a.worker),['docs','tests','parser','parser','server'].map(name=>ids[name]),'every request names the worker found at first');
  assert.equal((await w.cli(args,1)).error,'worker_not_found');
  assert.equal(w.given().length,3);
  // Nothing is lost for good: a new file with what is left goes to the new worker.
  const rest=await w.cli(w.send4([tasks[3]]));
  assert.deepEqual([states(rest),w.given().at(-1).slice(0,2)],[['accepted'],[ids['new server'],'Secret words for server.']]);
});

test('a start whose answer or request was lost happens once, and --yes finds its request by itself',async t=>{
  for(const arrives of [true,false]){
    const w=await world(t),args=w.spawn4(NAMES.map(n=>task(n)));
    await w.cli(args);
    let n=0;
    w.way=async(a,go)=>{const third=a.apply&&++n===3;if(third&&!arrives)throw new Error('gone');const r=await go();if(third)throw new Error('gone');return r;};
    assert.deepEqual(states(await w.cli([...args,'--yes'],4)),['accepted','accepted','unknown','not_attempted']);
    assert.equal(w.given().length,arrives?3:2);
    const conflict=await w.cli([...args,'--request',(await w.cli([...args,'--yes'])).request],2);
    assert.equal(conflict.error,'request_conflict','what may have been applied is not previewed again');
    assert.deepEqual(w.given().map(g=>g[1]),NAMES.map(name=>`Secret words for ${name}.`));
    assert.equal((await w.list()).workers.length,4);
  }
});

test('a lost task stays unknown while the server refuses to look, and is refused only when it did look',async t=>{
  const w=await world(t),ids=[];
  for(const n of NAMES)ids.push(await w.idle(n));
  const request=randomUUID(),args=w.send4(NAMES.map(n=>forWorker(n)),'--request',request);
  const fail=(code,message)=>()=>{throw Object.assign(new Error(message),{code});};
  w.way=(a,go)=>a.worker===ids[1]?fail(undefined,'gone')():go();
  assert.deepEqual(states(await w.cli(args,4)),['accepted','unknown','not_attempted','not_attempted']);
  for(const [code,message,error] of [[429,'HTTP 429','server_busy'],[401,'HTTP 401 (key missing)','dot_request_failed'],[-32012,'worker_lease_required','worker_lease_required'],
    [-32012,'worker_controller_refused','worker_controller_refused']]){
    w.way=fail(code,message);
    const r=await w.cli(args,4);
    assert.deepEqual([r.error,r.next,states(r)],[error,'check',['accepted','unknown','not_attempted','not_attempted']]);
  }
  // It had not arrived, and the worker has another task by now.
  w.way=(_,go)=>go();
  await w.lead('send',{worker:ids[1],body:'MADANG-SCOPE-V1: x\nSomething else.'});
  const busy=await w.cli(args,1);
  assert.deepEqual([busy.error,states(busy)],['worker_busy',['accepted','refused','not_attempted','not_attempted']]);
  assert.match(busy.hint,/^Task 2 \(tests\) was refused: That worker still has a task: wait for its DONE\. Those after it were not sent\. Once the reason is gone, the same command/);
  // A server that is busy at the first try has accepted nothing.
  await w.pass(6000);
  w.ok(await w.talk(ids[1],'DONE',{body:'Done.'}));
  w.way=(a,go)=>a.worker===ids[2]?fail(429,'HTTP 429')():go();
  const later=await w.cli(args,1);
  assert.deepEqual([later.error,states(later)],['server_busy',['accepted','accepted','refused','not_attempted']]);
  w.way=(_,go)=>go();
  assert.deepEqual(states(await w.cli(args)),Array(4).fill('accepted'));
  assert.deepEqual(w.given().map(g=>g[1]),['Secret words for docs.','Something else.','Secret words for tests.','Secret words for parser.','Secret words for server.']);
});

test('a command that was killed on the way goes on, and what it was sending stays unknown until the server has looked',async t=>{
  const w=await world(t),args=w.spawn4(NAMES.map(n=>task(n))),apply=[...args,'--yes'],{request}=await w.cli(args);
  let n=0;
  // The server acts on the second start, and nobody is there any more for its answer.
  await new Promise(killed=>{
    w.way=async(_,go)=>{const r=await go();if(++n<2)return r;killed();return new Promise(()=>{});};
    void w.cli(apply);
  });
  assert.equal((await w.cli([...args,'--request',request],2)).error,'request_conflict');
  w.way=()=>{throw Object.assign(new Error('HTTP 429'),{code:429});};
  assert.deepEqual(states(await w.cli(apply,4)),['accepted','unknown','not_attempted','not_attempted']);
  w.way=(_,go)=>go();
  assert.deepEqual(states(await w.cli(apply)),Array(4).fill('accepted'));
  assert.deepEqual(w.given().map(g=>g[1]),NAMES.map(name=>`Secret words for ${name}.`));
});

test('when the Dot is connected anew on the way, a new preview of the same request shows only what is left',async t=>{
  const w=await world(t),args=w.spawn4(NAMES.map(n=>task(n)));
  const role=JSON.parse(w.service().get('dot-role:dot')),anew=c=>w.service().set('dot-role:dot',JSON.stringify({...role,revision:c.repeat(64)}));
  // One preview holds all of them to one connection, and --yes holds the server to that of the preview.
  w.way=async(_,go)=>{const r=await go();anew('b');return r;};
  const {request,...between}=await w.cli(args,2),apply=[...args,'--yes','--request',request];
  assert.deepEqual([between.error,between.next,between.hint],['binding_drift','preview','Nothing was sent. Task 2 (tests): binding_drift.']);
  assert.equal((await w.cli(apply,2)).error,'preview_required');
  w.way=(_,go)=>go();
  await w.cli([...args,'--request',request]);
  anew('c');
  const first=await w.cli(apply,2);
  assert.deepEqual([first.error,first.next,first.watch,states(first)],['binding_drift','preview',undefined,['refused','not_attempted','not_attempted','not_attempted']]);
  assert.equal(w.given().length,0);
  await w.cli([...args,'--request',request]);
  let n=0;
  w.way=(a,go)=>{if(a.apply&&++n===3)throw Object.assign(new Error('binding_drift'),{code:-32009});return go();};
  const drift=await w.cli(apply,2);
  assert.deepEqual([drift.error,drift.next,states(drift)],['binding_drift','preview',['accepted','accepted','refused','not_attempted']]);
  assert.match(drift.hint,/^Task 3 \(parser\) was refused: The Dot was connected anew\. Those after it were not sent\. Make a new preview with this --request\./);
  const before=w.asked.length;
  assert.deepEqual([(await w.cli(apply,2)).error,w.asked.length],['binding_drift',before]);
  const pv=await w.cli([...args,'--request',request]);
  assert.deepEqual(pv.tasks.map(r=>[r.name,r.status,r.effort]),[['docs','accepted',undefined],['tests','accepted',undefined],['parser',undefined,'max'],['server',undefined,'max']]);
  assert.deepEqual(w.asked.slice(before).map(a=>[a.workers[0].name,a.apply]),[['parser',false],['server',false]]);
  assert.deepEqual(states(await w.cli(apply)),Array(4).fill('accepted'));
  assert.equal(w.given().length,4);
});

test('the same command twice at once gives each task out once',async t=>{
  const w=await world(t),ids=[];
  for(const n of NAMES)ids.push(await w.idle(n));
  const both=async args=>{
    const [a,b]=await Promise.all([w.cli(args),w.cli(args)]);
    assert.deepEqual(a,b);
    return a;
  };
  assert.deepEqual(states(await both(w.send4(NAMES.map(n=>forWorker(n)),'--request',randomUUID()))),Array(4).fill('accepted'));
  assert.deepEqual(w.given().map(g=>g[0]),ids);
  // Without a number both take the same. The first still waits for its lease when the worker has done what the second gave out.
  for(const id of ids)await w.done(id);
  const bare=w.send4([forWorker('docs')]);
  let calls=0,free;
  const held=new Promise(done=>{free=done;});
  w.enter=async go=>{if(!calls++)await held;return go();};
  const first=w.cli(bare),other=await w.cli(bare);
  await w.done(ids[0]);
  free();
  assert.deepEqual([(await first).tasks,w.given().length],[other.tasks,5]);
  // A preview takes no number that another run uses. --yes finds the same one for both.
  const args=w.spawn4(['a','b'].map(n=>task(n))),previews=await Promise.all([w.cli(args),w.cli(args)]);
  assert.notEqual(previews[0].request,previews[1].request);
  assert.deepEqual(states(await both([...args,'--yes'])),['accepted','accepted']);
  assert.equal(w.given().length,7);
});

test('a look at the room that ends after another run has given the tasks out does not take them for other work',async t=>{
  const w=await world(t);
  for(const n of NAMES)await w.idle(n);
  const args=w.send4(NAMES.map(n=>forWorker(n)),'--request',randomUUID());
  let other;
  w.look=async go=>{w.look=go=>go();other=await w.cli(args);return go();};
  assert.deepEqual([await w.cli(args),states(other),w.given().length],[other,Array(4).fill('accepted'),4]);
});

test('a run that is turned away while another one has the same number tells how the tasks stand by then',async t=>{
  const w=await world(t),ids=[];
  for(const n of NAMES)ids.push(await w.idle(n));
  const args=w.send4(NAMES.map(n=>forWorker(n)),'--request',randomUUID());
  // The first request of one run waits. Meanwhile the other run does this, and then the server is busy for the first.
  const meanwhile=async other=>{
    let first=true;
    w.way=async(_,go)=>{if(!first)return go();first=false;await other();fail(429,'HTTP 429');};
    return w.cli(args,4);
  };
  const open=['unknown','not_attempted','not_attempted','not_attempted'];
  // Its request arrives, and it ends before the answer does.
  assert.deepEqual(states(await meanwhile(()=>new Promise(killed=>{w.way=async(_,go)=>{await go();killed();return new Promise(()=>{});};void w.cli(args);}))),open);
  w.way=()=>fail(429,'HTTP 429');
  assert.deepEqual(states(await w.cli(args,4)),open);
  // It gets everything accepted: both say the same, and what was accepted stays so for the next one.
  let b,first=true;
  w.way=async(_,go)=>{if(!first)return go();first=false;b=await w.cli(args);fail(429,'HTTP 429');};
  const a=await w.cli(args);
  assert.deepEqual([a,states(a)],[b,Array(4).fill('accepted')]);
  w.way=()=>fail(429,'HTTP 429');
  // Of two runs the one that was refused may also be the last to write.
  w.journal("UPDATE dot_intents SET state='refused'");
  assert.deepEqual(await w.cli(args),a);
  assert.deepEqual(w.given().map(g=>g.slice(0,2)),NAMES.map((name,i)=>[ids[i],...secrets([name])]));
  // The other run loses the answer to the second task while this one still waits for the first.
  await w.pass(6000);
  for(const id of ids.slice(0,2))w.ok(await w.talk(id,'DONE',{body:'Done.'}));
  const two=w.send4(NAMES.slice(0,2).map(n=>forWorker(n)),'--request',randomUUID());
  let n=0;
  w.way=async(_,go)=>{
    const call=++n;
    if(call===1)await w.cli(two,4);
    if(call===4)fail(429,'HTTP 429');
    const r=await go();
    if(call===3)throw new Error('The answer did not come back.');
    return r;
  };
  assert.deepEqual([states(await w.cli(two,4)),n],[['accepted','unknown'],4]);
});

test('a task that this PC cannot note does not go out, and the answer still tells of those before it',async t=>{
  const w=await world(t);
  for(const n of NAMES)await w.idle(n);
  const args=w.send4(NAMES.map(n=>forWorker(n)),'--request',randomUUID());
  // The disk is full once the server has the second task: neither that it was accepted nor the third can be noted.
  let n=0;
  w.way=async(_,go)=>{const r=await go();if(++n===2)w.journal("CREATE TRIGGER disk BEFORE UPDATE ON dot_intents BEGIN SELECT RAISE(ABORT,'full'); END");return r;};
  const stuck=await w.cli(args,1);
  assert.deepEqual([stuck.error,states(stuck),n],['registry_failed',['accepted','accepted','refused','not_attempted'],2]);
  assert.match(stuck.hint,/^Task 3 \(parser\) was refused: This PC could not note it before it goes out\. Those after it were not sent\. Once the reason is gone, the same command/);
  // What was on its way at the time is not known any more, and it does not go out either.
  assert.deepEqual([states(await w.cli(args,4)),n],[['accepted','unknown','not_attempted','not_attempted'],2]);
  w.journal('DROP TRIGGER disk');
  assert.deepEqual(states(await w.cli(args)),Array(4).fill('accepted'));
  assert.deepEqual(w.given().map(g=>g[1]),secrets(NAMES));
});

test('only a receipt of this very task counts as accepted',async t=>{
  const w=await world(t),id=await w.idle('docs'),other=await w.idle('tests');
  const args=w.send4([forWorker('docs')],'--request',randomUUID());
  for(const damage of [r=>({...r,workers:{}}),r=>({...r,workers:[]}),r=>({...r,workers:[...r.workers,...r.workers]}),r=>({...r,workers:[{...r.workers[0],id:other}]}),
    r=>({...r,workers:[{...r.workers[0],id:other}],operations:[{...r.operations[0],workerId:other}]}),r=>({...r,operations:null}),r=>({...r,operations:[]}),
    r=>({...r,operations:[...r.operations,...r.operations]}),...['request','workerId','taskId'].flatMap(k=>[undefined,k==='workerId'?other:'x'].map(v=>r=>({...r,operations:[{...r.operations[0],[k]:v}]})))]){
    w.way=async(_,go)=>damage(await go());
    const r=await w.cli(args,4);
    assert.deepEqual([r.error,r.tasks],['outcome_unknown',[{worker:'docs',status:'unknown'}]],String(damage));
  }
  w.way=(_,go)=>go();
  assert.deepEqual(states(await w.cli(args)),['accepted']);
  assert.deepEqual(w.given().map(g=>g.slice(0,2)),[[id,...secrets(['docs'])]]);
});

test('dot send without a number goes on with a run that was cut off, and after an answer it begins anew',async t=>{
  const w=await world(t),ids=[];
  for(const n of NAMES)ids.push(await w.idle(n));
  const args=w.send4(NAMES.map(n=>forWorker(n))),nobody=()=>undefined;
  // It is cut off with the second task on its way, so nobody has heard its number. The first worker is even done by then.
  let n=0;
  await new Promise(killed=>{
    w.way=async(_,go)=>{const r=await go();if(++n<2)return r;killed();return new Promise(()=>{});};
    void w.cli(args);
  });
  w.way=(_,go)=>go();
  await w.done(ids[0]);
  // One that gets no lease says nothing of the tasks. The one after it still goes on.
  w.enter=nobody;
  assert.equal((await w.cli(args,1)).error,'lead_unavailable');
  w.enter=go=>go();
  const on=await w.cli(args);
  assert.deepEqual([states(on),w.given().map(g=>g[1])],[Array(4).fill('accepted'),secrets(NAMES)]);
  assert.match(on.hint,/^This went on with an earlier run of the same command .* use a --request of your own\.$/);
  await w.pass(6000);
  for(const id of ids.slice(1))w.ok(await w.talk(id,'DONE',{body:'Done.'}));
  // Before this one begins, one gets no lease. It has given nothing out, so the answer has nothing to say of it.
  w.enter=nobody;
  await w.cli(args,1);
  w.enter=go=>go();
  const anew=await w.cli(args);
  assert.deepEqual([anew.request===on.request,anew.hint],[false,undefined]);
  assert.deepEqual(w.given().map(g=>g[1]),secrets([...NAMES,...NAMES]));
});

test('what is left, in a new file and without a number, goes out also when the same was asked once before',async t=>{
  const w=await world(t),old=await w.idle('tests');
  // The answer to this one was lost, and its number was told.
  w.way=async(_,go)=>{await go();fail(undefined,'The answer did not come back.');};
  const lost=await w.cli(w.send4([forWorker('tests')]),4);
  await w.done(old);
  await w.idle('docs');
  w.way=(a,go)=>a.worker===old?fail(429,'HTTP 429'):go();
  const args=w.send4(['docs','tests'].map(n=>forWorker(n))),part=await w.cli(args,1);
  assert.deepEqual([part.error,states(part)],['server_busy',['accepted','refused']]);
  w.way=(_,go)=>go();
  await w.gone(old);
  const heir=await w.idle('tests');
  assert.match((await w.cli([...args,'--request',part.request],1)).hint,/Now put what is left in a new file and leave out --request\.$/);
  const rest=await w.cli(w.send4([forWorker('tests')]));
  assert.deepEqual([rest.request===lost.request,rest.hint,w.given().at(-1).slice(0,2)],[false,undefined,[heir,...secrets(['tests'])]]);
});

test('a first look that says no keeps the workers it found under its number',async t=>{
  const w=await world(t),docs=await w.idle('docs'),tests=await w.idle('tests'),request=randomUUID();
  await w.lead('send',{worker:tests,body:'MADANG-SCOPE-V1: x\nBefore.'});
  const tasks=[forWorker('docs'),forWorker('tests')],line=w.send4(tasks),args=[...line,'--request',request];
  assert.equal((await w.cli(args,1)).error,'worker_busy');
  await w.done(tests);
  await w.gone(docs);
  const heir=await w.idle('docs'),gone=await w.cli(args,1);
  assert.deepEqual([gone.error,gone.hint],['worker_not_found','Nothing was sent. Task 1 (docs): The worker it was for has ended. Another one of the same name does not get it. Leave out --request to look the names up anew.']);
  // The number has stood for these two since that first look, whatever came of it.
  for(const other of [tasks.slice(1),[...tasks].reverse()]){
    const r=await w.cli([...w.send4(other),'--request',request],2);
    assert.deepEqual([r.error,r.hint],['request_conflict','This --request stands for other tasks, or for these in another order. To change something, put what is left in a new file and leave out --request.']);
  }
  assert.equal(applied(w).length,0);
  assert.deepEqual(states(await w.cli(line)),['accepted','accepted']);
  assert.deepEqual(w.given().slice(1).map(g=>g.slice(0,2)),[[heir,...secrets(['docs'])],[tests,...secrets(['tests'])]]);
  // Also when it did not find everybody.
  const some=[...w.send4([forWorker('docs'),forWorker('parser')]),'--request',randomUUID()];
  await w.done(heir);
  assert.match((await w.cli(some,1)).hint,/^Nothing was sent\. Task 2 \(parser\): No open worker/);
  await w.gone(heir);
  await w.idle('docs');
  await w.idle('parser');
  assert.match((await w.cli(some,1)).hint,/^Nothing was sent\. Task 1 \(docs\): The worker it was for has ended\./);
});

test('a Dot that was switched off has no workers left, so nothing is sent, and dot send never advises a preview',async t=>{
  const w=await world(t,{dots:['dot','dot2']});
  await w.idle('docs');
  await w.lead('spawn',{apply:true,dot:'dot2',workers:[{effort:'high',count:1,name:'tests'}]});
  await w.pass(6000);
  const args=w.send4([forWorker('docs'),forWorker('tests')]);
  w.way=(a,go)=>a.worker===applied(w)[0].worker?go():fail(-32009,'binding_drift');
  const drift=await w.cli(args,2);
  assert.deepEqual([drift.error,drift.next,states(drift),/preview/.test(drift.hint)],['binding_drift',undefined,['accepted','refused'],false]);
  await w.done(applied(w)[0].worker);
  w.way=(_,go)=>go();
  w.ok(await w.box.admin('dot-role',{dot:'dot2',role:'off',roleRevision:JSON.parse(w.service().get('dot-role:dot2')).revision}));
  const before=w.asked.length,off=await w.cli([...args,'--request',randomUUID()],1);
  assert.deepEqual([off.error,w.asked.length],['worker_not_found',before]);
  assert.match(off.hint,/^Nothing was sent\. Task 2 \(tests\): No open worker/);
});

test('a preview after a part has started tells of that part, also when it fails, and of all once there is nothing left to start',async t=>{
  const w=await world(t),line=w.spawn4(NAMES.map(n=>task(n))),{request}=await w.cli(line),args=[...line,'--request',request];
  let n=0;
  w.way=(a,go)=>a.apply&&++n===3?fail(-32009,'worker_limit'):go();
  const part=await w.cli([...args,'--yes'],1),taken=await w.idle('server');
  assert.deepEqual(states(part),['accepted','accepted','refused','not_attempted']);
  assert.match(part.hint,/^Task 3 \(parser\) was refused: worker_limit\. Those after it were not sent\. Once the reason is gone, the same command with this --request goes on from here\./);
  const no=await w.cli(args,1);
  assert.deepEqual([no.error,no.tasks,no.watch],['worker_name_taken',part.tasks,part.watch]);
  assert.match(no.hint,/^Nothing more was sent\. Task 4 \(server\): A worker of this room has that name\. Choose/);
  await w.gone(taken);
  await w.cli(args);
  // This preview ends only after --yes has started the rest.
  let release,late;
  await new Promise(waits=>{
    w.way=async(a,go)=>{const r=await go();if(!a.apply&&a.workers[0].name==='server'){waits();await new Promise(go=>{release=go;});}return r;};
    late=w.cli(args);
  });
  const all=await w.cli([...args,'--yes']);
  release();
  await late;
  const asked=w.asked.length;
  assert.deepEqual([await w.cli(args),states(all),w.asked.length,w.given().filter(g=>g[1].startsWith('Secret')).length],[all,Array(4).fill('accepted'),asked,4]);
});

test('each task goes to the first named Dot that can take it, and the preview says where they differ',async t=>{
  const w=await world(t,{dots:['dot','dot2']}),spawn=tests=>['spawn','--job',w.job,'--dot','dot,dot2','--tasks',w.file([task('docs'),tests])];
  await w.idle('other');
  const same=await w.cli(spawn(task('tests')));
  assert.deepEqual([same.dot,same.dots,same.liveCount,same.tasks[0]],['dot',{dot:'ready',dot2:'ready'},1,{name:'docs',model:'gpt-6.2-astra',effort:'max'}]);
  // The first one is silent whenever the second task is asked about.
  w.way=(a,go)=>{
    w.db.exec('DELETE FROM dot_silent');
    if(a.workers?.[0].name==='tests')w.db.prepare("INSERT INTO dot_silent(dot,since,next) VALUES('dot',?,?)").run(w.now,w.now+HOUR);
    return go();
  };
  const args=spawn(task('tests',{needs:'edit'})),differ=await w.cli(args);
  assert.deepEqual([differ.dot,differ.dots,differ.liveCount,differ.tasks],[undefined,undefined,undefined,[
    {name:'docs',model:'gpt-6.2-astra',effort:'max',dot:'dot',dots:{dot:'ready',dot2:'ready'},liveCount:1},
    {name:'tests',model:'gpt-6.2-astra',effort:'max',dot:'dot2',dots:{dot:'silent',dot2:'ready'},liveCount:0}]]);
  assert.deepEqual(states(await w.cli([...args,'--yes'])),['accepted','accepted']);
  assert.deepEqual((await w.list()).workers.map(a=>[a.alias,a.dot]).sort(),[['docs','dot'],['other','dot'],['tests','dot2']]);
});

test('the example of the manual works, also with a byte order mark, and a result shape on the line is for every task',async t=>{
  const w=await world(t),[,example]=/```json\r?\n([^`]+)```/.exec(readFileSync(new URL('../docs/dot-commands.md',import.meta.url),'utf8')),file='\uFEFF'+example;
  const args=w.spawn4(file,'--output-file',w.file({type:'object',properties:{ok:{type:'boolean'}},required:['ok']}));
  assert.deepEqual((await w.cli(args)).tasks.map(r=>[r.name,r.effort]),[['parser','max'],['manual','high']]);
  assert.deepEqual(states(await w.cli([...args,'--yes'])),['accepted','accepted']);
  assert.deepEqual(applied(w).map(a=>a.brief.split('\n').slice(1)).map(([text,gap,line,shape])=>[text,gap,line.slice(0,18),JSON.parse(shape).required]),
    JSON.parse(example).map(({brief})=>[brief,'','MADANG-OUTPUT-V1: ',['ok']]));
  // A shape that cannot be read is not the fault of a task.
  assert.deepEqual(await w.cli(w.spawn4(file,'--output-file',w.file('{')),2),{ok:false,error:'invalid_output',hint:'--output-file must hold one JSON schema.'});
});

test('the watch of the answer and then its after tell every result of four workers once, also one that is published late',async t=>{
  const w=await world(t),args=w.spawn4(NAMES.map(n=>task(n)));
  // What was there before the batch is no news.
  const old=await w.idle('old');
  await w.lead('send',{worker:old,body:'MADANG-SCOPE-V1: x\nBefore.'});
  await w.pass(6000);
  w.ok(await w.talk(old,'DONE',{body:'An old result.'}));
  await w.cli(args);
  w.dot.dot.mode='down';
  const out=await w.cli([...args,'--yes']),[docs,tests,parser,server]=w.given().slice(1).map(g=>g[0]);
  // The Dot takes all four up. How the start of one went it does not say yet, so that one's result is held.
  await w.serve(w.dot.dot,{answer:a=>a.worker===tests?null:undefined});
  const done=async(id,name)=>w.ok(await w.talk(id,'DONE',{body:`Result of ${name}.`}));
  await done(tests,'tests');
  const told=[],look=async line=>{
    const r=await w.cli([...line.split(' ').slice(1),'--for','3']);
    told.push(...r.events.map(e=>[e.reason,e.alias,e.text]));
    return r;
  };
  assert.equal(out.watch,`dot watch --job ${w.job} --after ${out.tasks[0].task}`);
  await done(server,'server');
  let r=await look(out.watch);
  assert.deepEqual(told,[['done','server','Result of server.']],'of the held one nothing is known yet');
  const on=()=>look(`dot watch --job ${w.job} --after ${r.after}`);
  await done(docs,'docs');
  r=await on();
  await w.serve(w.dot.dot);
  await done(parser,'parser');
  r=await on();
  assert.deepEqual([(await on()).events,r.next],[[],'none']);
  assert.deepEqual(told.map(e=>e[2]).sort(),NAMES.map(n=>`Result of ${n}.`).sort(),'each once, none passed over');
  // Whoever starts over with the line of the answer hears of all four again, and of nothing older.
  told.length=0;
  await look((await w.cli([...args,'--yes'])).watch);
  assert.deepEqual(told.map(e=>e[1]).sort(),[...NAMES].sort());
});
