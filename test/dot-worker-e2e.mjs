// Full CLI <-> Host broker <-> Worker end-to-end integration for Dot workers and self-driving agents.
// The test plays the ChatGPT side: the Dot itself starts clean workers and passes them their next turns, and each worker
// trades the one-time code of its turn for its own key, then reads and answers Madang directly. No live provider call.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './server-fixture.mjs';
import {api,authorizeAt} from './server-client.mjs';
import {listen} from '../host/main.mjs';
import {saveJSON} from '../host/platform.mjs';
import {codeOf,withAccess} from './dot-call-fixture.mjs';
import {projectRoom} from './dot-fixture.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const DW=/^dw[0-9a-f]{24}$/, UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DOT='dot', JOB='project/alpha', BETA='project/beta';

test('real CLI <-> Host broker <-> Worker: Dot workers and agent lifecycle',async t=>{
  const f=await fixture();
  f.initDisposable();
  await f.start({test:true});
  const {PC_KEY:root,OWNER_PASSPHRASE:pass}=JSON.parse(readFileSync(join(f.home,'secrets.json')));
  const {send,requestRpc}=api(f);
  const uri='http://127.0.0.1:9999/cb';
  const {client_id}=(await send('/oauth/register',JSON.stringify({client_name:'e2e',redirect_uris:[uri],
    token_endpoint_auth_method:'none'}),{'Content-Type':'application/json'})).json();
  const cloud=await authorizeAt(f.base)(send,client_id,uri,pass,DOT);
  // Each agent of the Dot trades its own code before its first call (withAccess).
  const call=withAccess(async(key,name,args)=>{
    const res=await requestRpc(key,'tools/call',{name,arguments:args});
    assert.equal(res.status,200,name);
    const {result,error}=res.json();
    if(error)throw Error(error.message);
    if(result.isError)throw Error(result.content[0].text);
    return result.structuredContent;
  });
  const admin=(action,args={})=>call(root,'mail_admin',{action,...args});
  const status=(args={})=>call(root,'mail_status',args);
  await admin('room-register',{job:JOB});
  await admin('room-register',{job:BETA});

  // Forward http://localhost:<p> -> disposable Worker (127.0.0.1) so lead-auto's localhost guard and Worker's PUBLIC_ORIGIN both match.
  const targetHost=new URL(f.base).host;
  let cut=()=>false; // Whether the answer to a request with this body gets lost on its way back.
  const proxy=createServer(async(req,res)=>{
    const chunks=[];
    for await(const c of req)chunks.push(c);
    const headers={...req.headers,host:targetHost};
    const r=await fetch(f.base+req.url,{method:req.method,headers,body:chunks.length?Buffer.concat(chunks):undefined,redirect:'manual'});
    const out=Buffer.from(await r.arrayBuffer());
    if(cut(Buffer.concat(chunks).toString()))return res.destroy();
    res.writeHead(r.status,Object.fromEntries([...r.headers.entries()].filter(([k])=>!['content-encoding','transfer-encoding'].includes(k.toLowerCase()))));
    res.end(out);
  }).listen(0,'localhost');
  await once(proxy,'listening');
  const workerOrigin='http://localhost:'+proxy.address().port;
  const hostDir=join(f.root,'host'), clientDir=join(f.root,'cli-home');
  mkdirSync(hostDir,{recursive:true}); mkdirSync(clientDir,{recursive:true});
  const pc={origin:workerOrigin,token:'x'.repeat(43),hostId:'pc_000000000001'};
  saveJSON(join(hostDir,'servers.json'),[{...pc,key:root}]);
  saveJSON(join(hostDir,'host.json'),{...pc,name:'PC',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,userProviders:false});
  const owner=hash(JSON.stringify([workerOrigin,pc.hostId]));
  saveJSON(join(hostDir,'lead-trust.json'),{origin:workerOrigin,owner,revision:hash('rev'),enabled:true});
  const rootKeyFile=join(f.root,'root-key');
  writeFileSync(rootKeyFile,root);
  const prevHostHome=process.env.MADANG_HOST_HOME, prevHome=process.env.MADANG_HOME;
  process.env.MADANG_HOST_HOME=hostDir; process.env.MADANG_HOME=clientDir;
  const host=await listen(hostDir,()=>{});
  t.after(async()=>{
    await host.stop();
    proxy.close(); proxy.closeAllConnections();
    if(prevHostHome===undefined)delete process.env.MADANG_HOST_HOME;else process.env.MADANG_HOST_HOME=prevHostHome;
    if(prevHome===undefined)delete process.env.MADANG_HOME;else process.env.MADANG_HOME=prevHome;
    await f.cleanup();
  });

  const env={...process.env,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false',MADANG_HOME:clientDir,MADANG_HOST_HOME:hostDir,
    MADANG_URL:workerOrigin+'/mcp',CODEX_THREAD_ID:'e2e-dot-workers'};
  // Each CLI run is exactly the session its CODEX_THREAD_ID names: drop host session ids inherited from the runner.
  for(const k of ['ILSON_AGENT','MADANG_AGENT','MADANG_REMOTE_WORKER','MADANG_KEY','MADANG_KEY_FILE','T3CODE_THREAD_ID','PASEO_AGENT_ID'])delete env[k];
  const raw=(args,extra={},input)=>new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,['madang.mjs',...args],{cwd:process.cwd(),env:{...env,...extra},stdio:[input?'pipe':'ignore','pipe','pipe']});
    if(input)p.stdin.end(JSON.stringify(input));
    let stdout='',stderr='';
    p.stdout.on('data',d=>stdout+=d);
    p.stderr.on('data',d=>stderr+=d);
    p.on('error',reject);
    p.on('close',code=>resolve({code,stdout,stderr}));
  });
  const cliAs=async(extra,...args)=>{
    // This protocol fixture plays the Dot and needs the control IDs, paths and roots from full receipts.
    const full=args[0]==='dot'&&['list','spawn','send','check','retire','watch'].includes(args[1]);
    const r=await raw(full?[...args,'--full']:args,extra);
    assert.notEqual(r.stdout,'',`empty stdout for ${args.join(' ')}: ${r.stderr}`);
    const out=JSON.parse(r.stdout);
    // The CLI never prints a secret, a binding or the Dot's internal bookkeeping.
    assert.doesNotMatch(r.stdout,/mdg_|"(?:connectionId|roleRevision|keyId|controller|subject|bindingHash|expectedPath|body|message)"/,args.join(' '));
    return {code:r.code,out,stderr:r.stderr};
  };
  const cli=(...args)=>cliAs({},...args);
  const ok=(r,what)=>assert.equal(r.code,0,what+': '+JSON.stringify(r.out)+' | '+r.stderr);
  const brief=(name,text)=>{const p=join(f.root,name);writeFileSync(p,text);return p;};
  const SCOPE='Read the alpha notes and report. No edits or commands.';

  // The ChatGPT side. One OAuth connection; the Dot root and every worker speak as their own Madang label.
  const read=async(label,job)=>(await call(cloud,'mail_read',{for:label,job})).messages;
  const mail=(job,fields)=>call(cloud,'mail_send',{job,to:'pc',...fields});
  // Claim one control (ACK), then report its agentResult in one strict DONE, as the guide prescribes.
  const claim=async(job,id,phase,label=DOT)=>{
    const msg=(await read(label,job)).find(m=>m.id===id);
    assert.equal(msg?.provenance,'owner_instruction',phase+' control reaches '+label);
    const d=msg.dotAgent;
    assert.equal(d.v,1);assert.equal(d.phase,phase);assert.equal(d.control,id);
    assert.equal((await mail(job,{kind:'ACK',replyTo:id,fromLabel:label,clientRequestId:'ACK-'+id,body:'claim'})).duplicate,false);
    const report=fields=>mail(job,{kind:'DONE',replyTo:id,fromLabel:label,strictDone:true,clientRequestId:'DONE-'+id,
      body:phase,agentResult:{v:1,phase,root:d.root,control:id,...fields}});
    return {d,report};
  };
  // What an agent gets for the code in its message: its own ID, key and brief.
  const admitted=async d=>(await call(cloud,'mail_status',{access:codeOf(d)})).agent;
  // The Dot passes a turn to the worker's own path with followup_task, a one-line doorbell. It is not shown the task.
  const dispatch=async(op,w)=>{
    const {d,report}=await claim('~agent/'+op.rootId,op.controlId,'dispatch');
    assert.deepEqual(Object.keys(d.args).sort(),['message','target']);
    assert.equal(d.args.target,w.path);
    assert.equal(d.worker,w.id);
    assert.equal(d.task,op.taskId);
    assert.ok(!d.args.message.includes('\n') && !d.args.message.includes(op.taskId) && !d.args.message.includes(w.id));
    await report({worker:w.id,task:op.taskId,status:'sent'});
  };
  const done=(w,turn,body='ok',job=JOB)=>mail(job,{kind:'DONE',replyTo:turn.taskId,fromLabel:w.id,strictDone:true,
    clientRequestId:'DONE-'+turn.controlId,body});
  const listOne=async(alias,job=JOB)=>{
    const r=await cli('dot','list','--job',job,'--worker',alias);
    ok(r,'dot list --worker '+alias);
    assert.equal(r.out.workers.length,1);
    return r.out.workers[0];
  };

  // 1. The binary Dot switch and the one guide. There is no seed step.
  const guide=topic=>call(cloud,'mail_status',{guide:topic});
  assert.equal((await status()).dots.find(d=>d.label===DOT).role,'workers','a new connection starts on');
  const disabled=await raw(['dot','disable',DOT,'--root'],{MADANG_KEY_FILE:rootKeyFile});
  assert.equal(disabled.code,0,disabled.stderr);
  await assert.rejects(guide('dot-workers'),/dot_role_off/);
  const enabled=await raw(['dot','enable',DOT,'--root'],{MADANG_KEY_FILE:rootKeyFile});
  assert.equal(enabled.code,0,enabled.stderr);
  assert.deepEqual(JSON.parse(enabled.stdout),{dot:DOT,role:'workers'});
  assert.equal((await status()).dots.find(d=>d.label===DOT).role,'workers');
  // One DONE ends each task here. Who looks at a result first has its own part in 6.
  await admin('dot-look',{dot:DOT,look:'off'});
  assert.deepEqual((await status()).protocols,{dotWorkers:4,dotLook:1});
  const g=await guide('dot-workers');
  assert.equal(g.role,'workers');
  assert.equal(g.topic,'dot-workers');
  const workerGuide=g.guide;
  assert.match(workerGuide,/collaboration\.spawn_agent/);
  assert.match(workerGuide,/direct mode/);
  assert.doesNotMatch(workerGuide,/seed/i);
  await assert.rejects(guide('nonsense'),/invalid_guide/);
  assert.deepEqual((await cli('dot','list','--dot',DOT)).out.workers,[]);

  // 2. An unknown verb, such as one that was removed: exit 2 before any request.
  for(const args of [['dot','attach','--dot',DOT,'--job',JOB,'--path','/root/late'],['dot','warm','--job',JOB,'--worker','a'],['dot','off','--job',JOB,'--worker','a'],['dot','seed','create',DOT]]){
    const res=await raw(args);
    assert.equal(res.code,2,args.join(' ')+': '+res.stderr);
    assert.match(res.stdout+res.stderr,/madang dot list/);
  }

  // 3. A new clean worker: preview, approve, then the Dot starts it.
  const spawnArgs=['dot','spawn','--job',JOB,'--dot',DOT,'--model','gpt-6.2-astra','--effort','high'];
  const blocked=await cli('dot','spawn','--job',JOB,'--dot',DOT,'--model','gpt-6.3-astra','--effort','high');
  assert.equal(blocked.code,2,'gpt-6.3-astra cannot be newly spawned');
  assert.match(blocked.out.reason,/cannot be spawned; use gpt-6\.2-astra or gpt-6\.2-sol/);
  assert.equal((await cli(...spawnArgs.slice(0,-2),'--effort','persistent')).code,2,'persistent was removed');
  for(const flag of ['--service','--new-service'])assert.equal((await cli(...spawnArgs,flag)).code,2,flag+' was removed');
  const preview=await cli(...spawnArgs);
  ok(preview,'spawn preview');
  assert.equal(preview.out.preview,true);
  assert.equal(preview.out.next,'apply');
  assert.match(preview.out.request,UUID);
  assert.deepEqual(preview.out.workers,[{model:'gpt-6.2-astra',effort:'high',count:1}]);
  assert.equal(preview.out.liveCount,0);
  assert.equal((await cli('dot','list','--job',JOB)).out.workers.length,0,'a preview spawns nothing');
  const applied=await cli(...spawnArgs,'--yes','--request',preview.out.request);
  ok(applied,'spawn apply');
  assert.equal(applied.out.request,preview.out.request,'apply reuses the preview request');
  const [wS]=applied.out.workers;
  assert.match(wS.id,DW);
  assert.equal(wS.alias,'high-1');
  assert.equal(wS.state,'spawning');
  assert.deepEqual(wS.model,{requested:'gpt-6.2-astra'});
  assert.deepEqual(wS.effort,{requested:'high'});
  const [oS]=applied.out.operations;
  assert.ok(oS.controlId);
  const replay=await cli(...spawnArgs,'--yes','--request',preview.out.request);
  ok(replay,'lost apply receipt');
  assert.equal(replay.out.workers[0].id,wS.id);
  assert.equal(replay.out.operations[0].controlId,oS.controlId);
  const control='~agent/'+wS.rootId;
  assert.deepEqual((await read(DOT,control)).map(m=>m.id),[oS.controlId]);
  const spawned=await claim(control,oS.controlId,'spawn');
  const {d:dS}=spawned;
  assert.deepEqual(Object.keys(dS.args).sort(),['fork_turns','message','model','reasoning_effort','task_name']);
  assert.equal(dS.args.model,'gpt-6.2-astra');
  assert.equal(dS.args.fork_turns,'none');
  assert.equal(dS.args.reasoning_effort,'high');
  assert.equal(dS.worker,wS.id);
  assert.equal(dS.expectedPath,'/root/'+dS.args.task_name);
  assert.equal(dS.expectedPath,wS.path);
  assert.match(dS.args.message,/^Madang worker, start only\. /);
  assert.ok(!dS.args.message.includes('\n') && !dS.args.message.includes(wS.id));
  const startS=await admitted(dS);
  assert.deepEqual([startS.for,startS.job,startS.control,startS.task],[wS.id,JOB,oS.controlId,undefined]);
  assert.ok(startS.brief.includes('READY-'+oS.controlId));
  await spawned.report({worker:wS.id,path:dS.expectedPath,status:'spawned'});
  // An empty worker checks in and ends its turn.
  await mail(control,{kind:'REPORT',replyTo:oS.controlId,fromLabel:wS.id,clientRequestId:'READY-'+oS.controlId,
    body:'READY '+oS.controlId+' '+wS.id});
  assert.equal((await listOne('high-1')).state,'idle');

  const turnS=await cli('dot','send','--job',JOB,'--worker','high-1','--scope',SCOPE,'--brief-file',brief('s1.md','Analyze alpha and report one strict DONE.'));
  ok(turnS,'dot send');
  const tS=turnS.out.operations[0];
  assert.equal(turnS.out.workers[0].state,'busy');
  await dispatch(tS,wS);
  assert.deepEqual((await read(wS.id,JOB)).map(m=>m.id),[tS.taskId]);
  await assert.rejects(call(cloud,'mail_read',{for:wS.id,job:JOB,view:'room'}));
  const doneS=await done(wS,tS,'Alpha complete');
  assert.equal((await status({job:JOB,instructions:[tS.taskId]})).instructions[0].done.id,doneS.id);
  assert.equal((await listOne('high-1')).state,'idle');

  // A worker started with its task, a question of it and the answer.
  const tasked=[...spawnArgs,'--scope',SCOPE,'--brief-file',brief('b1.md','Direct alpha.')];
  const shown=await cli(...tasked);
  ok(shown,'preview with a task');
  const given=await cli(...tasked,'--yes','--request',shown.out.request);
  ok(given,'apply with a task');
  const wB=given.out.workers[0],oB=given.out.operations[0];
  assert.equal(wB.alias,'high-2');
  assert.equal(wB.rootId,wS.rootId);
  const startB=await claim(control,oB.controlId,'spawn');
  await startB.report({worker:wB.id,path:startB.d.expectedPath,status:'spawned'});
  assert.deepEqual((await read(wB.id,JOB)).map(m=>m.id),[oB.taskId]);
  await done(wB,oB);
  const sent=await cli('dot','send','--job',JOB,'--worker','high-2','--scope',SCOPE,'--brief-file',brief('b2.md','Ask me.'));
  ok(sent,'the next task');
  await dispatch(sent.out.operations[0],wB);
  assert.equal((await read(wB.id,JOB)).at(-1).id,sent.out.operations[0].taskId);
  const which=await mail(JOB,{kind:'QUESTION',replyTo:sent.out.operations[0].taskId,fromLabel:wB.id,
    clientRequestId:'QUESTION-'+sent.out.operations[0].controlId,body:'Which?'});
  const said=await cli('dot','send','--job',JOB,'--worker','high-2','--answer',which.id,'--brief-file',brief('b3.md','This.'));
  ok(said,'answer');
  await dispatch(said.out.operations[0],wB);
  await read(wB.id,JOB);
  await done(wB,{taskId:sent.out.operations[0].taskId,controlId:said.out.operations[0].controlId});
  assert.equal((await listOne('high-2')).state,'idle');

  // 4. A read-only list_agents check covers every worker of the Dot and never completes work.
  const checked=await cli('dot','check','--job',JOB,'--worker','high-2');
  ok(checked,'dot check');
  assert.equal(checked.out.operations[0].kind,'check');
  const look=await claim(control,checked.out.operations[0].controlId,'check');
  assert.deepEqual(look.d.args,{});
  await look.report({agents:[{path:'/root',status:'running'},{path:wS.path,status:'completed'},{path:wB.path,status:'completed'}]});
  for(const alias of ['high-1','high-2']){
    const seen=await listOne(alias);
    assert.deepEqual([seen.runtimeStatus,seen.state],['completed','idle']);
  }

  // 5. Retire with a turn in flight: --force, and late mail is refused. Runtime termination is never claimed.
  const late=await cli('dot','send','--job',JOB,'--worker','high-2','--scope',SCOPE,'--brief-file',brief('b4.md','One more pass.'));
  ok(late,'dot send before the retire');
  const tL=late.out.operations[0];
  await dispatch(tL,wB);
  assert.equal((await read(wB.id,JOB)).at(-1).id,tL.taskId,'the worker holds the key of this turn when it is retired');
  const busy=await cli('dot','retire','--job',JOB,'--worker','high-2');
  assert.equal(busy.code,1);
  assert.equal(busy.out.error,'worker_busy');
  const ended=await cli('dot','retire','--job',JOB,'--worker','high-2','--force');
  ok(ended,'dot retire --force');
  assert.equal(ended.out.workers[0].state,'retired');
  await assert.rejects(read(wB.id,JOB),undefined,'a retired worker loses Madang access');
  await assert.rejects(done(wB,tL,'late'),/agent_reply_invalid|agent_inactive/,'late mail from the old ID is refused');
  await assert.rejects(read(wB.id,BETA),undefined,'nor does it reach another room');

  // The same session in another room has its own workers there, and ends only those.
  const other=['dot','spawn','--job',BETA,'--dot',DOT,'--model','gpt-6.2-astra','--effort','high'];
  const pO=await cli(...other);
  ok(pO,'preview in the other room');
  const aO=await cli(...other,'--yes','--request',pO.out.request);
  ok(aO,'apply in the other room');
  const wO=aO.out.workers[0];
  await (await claim('~agent/'+wO.rootId,aO.out.operations[0].controlId,'spawn')).report({worker:wO.id,path:wO.path,status:'spawned'});
  assert.deepEqual((await cli('dot','list','--job',BETA)).out.workers.map(w=>w.id),[wO.id]);
  const allAlpha=await cli('dot','retire','--job',JOB,'--all');
  ok(allAlpha,'dot retire --all alpha');
  assert.deepEqual((await cli('dot','list','--job',JOB)).out.workers,[]);
  assert.deepEqual((await cli('dot','list','--job',BETA)).out.workers.map(w=>w.id),[wO.id]);
  ok(await cli('dot','retire','--job',BETA,'--worker',wO.id,'--force'),'retire beta');
  assert.deepEqual((await cli('dot','list','--job',BETA)).out.workers,[]);

  // A brand-new local lead session, with no doctor before it, starts its own worker at once.
  const fresh={CODEX_THREAD_ID:'e2e-fresh-lead'};
  const pF=await cliAs(fresh,...tasked);
  ok(pF,'preview of a fresh lead');
  const aF=await cliAs(fresh,...tasked,'--yes','--request',pF.out.request);
  ok(aF,'apply of a fresh lead');
  const wF=aF.out.workers[0],oF=aF.out.operations[0];
  await (await claim('~agent/'+wF.rootId,oF.controlId,'spawn')).report({worker:wF.id,path:wF.path,status:'spawned'});
  await read(wF.id,JOB);
  await done(wF,oF);
  ok(await cliAs(fresh,'dot','retire','--job',JOB,'--worker',wF.id),'retire of a fresh lead');

  // A refused start ends the worker it was for and leaves the other of the same request.
  {
    const args=[...spawnArgs,'--count','2'],pv=await cli(...args);
    ok(pv,'refusal preview');
    const apply=[...args,'--yes','--request',pv.out.request],a=await cli(...apply);
    ok(a,'two at once');
    const [one,two]=a.out.operations;
    await (await claim(control,one.controlId,'spawn')).report({worker:a.out.workers[0].id,status:'rejected',reason:'The guide allows no such call.'});
    await (await claim(control,two.controlId,'spawn')).report({worker:a.out.workers[1].id,path:a.out.workers[1].path,status:'spawned'});
    const seen=await cli(...apply);
    assert.equal(seen.code,1,JSON.stringify(seen.out));
    assert.equal(seen.out.operations[0].outcome,'failed');
    assert.deepEqual((await cli('dot','list','--job',JOB)).out.workers.map(w=>w.id),[a.out.workers[1].id]);
    // The lead reads why, although that worker is gone.
    const gone=await cli('dot','list','--job',JOB,'--worker',a.out.workers[0].id,'--include-retired');
    assert.deepEqual([gone.out.workers[0].retireReason,gone.out.workers[0].declineReason],['spawn_failed','The guide allows no such call.']);
    ok(await cli('dot','retire','--job',JOB,'--worker',a.out.workers[1].id,'--force'),'retire the other');
  }

  // Several tasks from one file. The answer to the second is lost, and the same line again gives nothing out twice.
  {
    const task=(who,name,words)=>({[who]:name,purpose:'Check the '+name,material:'the alpha notes',needs:'read',brief:words});
    const file=(name,...tasks)=>brief(name,JSON.stringify(tasks));
    const turns=async()=>(await admin('dot-worker-list',{job:JOB,includeTurns:true})).operations;
    const args=['dot','spawn','--job',JOB,'--dot',DOT,'--tasks',file('t1.json',task('name','notes','One.'),task('name','plan','Two.'),task('name','index','Three.'))];
    const pv=await cli(...args);
    ok(pv,'preview of a file of tasks');
    assert.deepEqual([pv.out.tasks.map(r=>r.name),pv.out.next],[['notes','plan','index'],'apply']);
    let n=0;
    cut=body=>body.includes('"dot-worker-spawn"') && ++n===2;
    const broken=await cli(...args,'--yes');
    cut=()=>false;
    assert.deepEqual([broken.code,broken.out.error,broken.out.tasks.map(r=>r.status)],[4,'outcome_unknown',['accepted','unknown','not_attempted']]);
    const all=await cli(...args,'--yes');
    ok(all,'the same line again');
    assert.deepEqual([all.out.request,all.out.tasks.map(r=>r.status)],[pv.out.request,['accepted','accepted','accepted']]);
    const starts=await turns();
    assert.deepEqual(starts.map(o=>o.taskId).sort(),all.out.tasks.map(r=>r.task).sort(),'each was started once');
    for(const [i,{id,task:given}] of all.out.tasks.entries()){
      const op=starts.find(o=>o.taskId===given),{d,report}=await claim(control,op.controlId,'spawn');
      await report({worker:id,path:d.expectedPath,status:'spawned'});
      assert.deepEqual((await read(id,JOB)).map(m=>[m.id,m.body.split('\n').at(-1)]),[[given,['One.','Two.','Three.'][i]]]);
      await done({id},op,'Result '+(i+1));
    }
    const seen=await cli(...all.out.watch.split(' '));
    ok(seen,'the watch of the answer');
    assert.deepEqual(seen.out.events.map(e=>[e.alias,e.text]),[['notes','Result 1'],['plan','Result 2'],['index','Result 3']]);
    const next=await cli('dot','send','--job',JOB,'--tasks',file('t2.json',task('worker','index','Four.'),task('worker','notes','Five.')));
    ok(next,'the next tasks of two of them');
    const [index,,notes]=[...all.out.tasks].reverse();
    assert.deepEqual(next.out.tasks.map(r=>[r.worker,r.id,r.status]),[['index',index.id,'accepted'],['notes',notes.id,'accepted']]);
    for(const {id,task:given} of next.out.tasks){
      const op=(await turns()).find(o=>o.taskId===given);
      await dispatch(op,(await admin('dot-worker-list',{worker:id})).workers[0]);
      await read(id,JOB);
      await done({id},op);
    }
    ok(await cli('dot','retire','--job',JOB,'--all'),'retire all three');
  }

  // 6. In a project room where the Dot may edit, a new worker takes a result over, and the command that waits goes on to it.
  {
    const {job:project}=await projectRoom(f,root);
    await admin('dot-look',{dot:DOT,look:'until'});
    const over=['dot','spawn','--job',project,'--dot',DOT,'--model','gpt-6.2-astra','--effort','high','--scope',SCOPE,'--brief-file',brief('over.md','Write alpha.')];
    const pv=await cli(...over);
    ok(pv,'preview in a project room');
    const apply=[...over,'--yes','--request',pv.out.request],given=await cli(...apply);
    ok(given,'apply in a project room');
    const work=async(worker,turn,text)=>{
      const {d,report}=await claim(control,turn.controlId,'spawn');
      await report({worker,path:d.expectedPath,status:'spawned'});
      const task=(await read(worker,project)).at(-1);
      assert.equal(task.id,turn.taskId);
      const done=await mail(project,{kind:'DONE',replyTo:task.id,fromLabel:worker,strictDone:true,clientRequestId:'DONE-'+turn.controlId,body:text});
      assert.equal(done.message,undefined);
      return task.body;
    };
    const first=given.out.workers[0].id,asked=given.out.operations[0];
    const waiting=cli(...apply,'--wait','90');
    await work(first,asked,'First.');
    const {takenOverBy}=(await status({job:project,instructions:[asked.taskId]})).instructions[0];
    assert.notEqual(takenOverBy.worker,first);
    // A wait for the instruction alone ends at the first result and names the task that goes on from it.
    const plain=JSON.parse((await raw(['wait','--job',project,'--instruction',asked.taskId,'--timeout','20'])).stdout);
    assert.deepEqual([plain.reason,plain.instructions[0].takenOverBy],['done',takenOverBy]);
    const turnOf=async id=>(await admin('dot-worker-list',{job:project,includeTurns:true})).operations.find(o=>o.taskId===id);
    const task=await work(takenOverBy.worker,await turnOf(takenOverBy.task),'CHANGED\n\nSecond.');
    assert.match(task,/<task>\nWrite alpha\.\n<\/task>/);
    assert.match(task,/<report>\nFirst\.\n<\/report>/);
    // It changed something, so another new worker goes on from that. The one that changes nothing is the last.
    const {takenOverBy:then}=(await status({job:project,instructions:[takenOverBy.task]})).instructions[0];
    assert.equal(new Set([first,takenOverBy.worker,then.worker]).size,3);
    assert.match(await work(then.worker,await turnOf(then.task),'UNCHANGED\n\nThird.'),/<task>\nWrite alpha\.\n<\/task>[^]*<report>\nCHANGED\n\nSecond\.\n<\/report>/);
    const end=await waiting;
    ok(end,'the wait goes on to the last new worker');
    const last=(await cli('dot','list','--job',project,'--turns')).out;
    assert.deepEqual([end.out.next,end.out.workers[0].id,end.out.operations[0].taskId,end.out.operations[0].outcome],['none',first,then.task,'done']);
    assert.deepEqual(last.workers.map(w=>[w.id,w.alias,w.state]),[[first,given.out.workers[0].alias,'idle']]);
    ok(await cli('dot','retire','--job',project,'--all'),'retire in the project room');
  }
  // 7. Self-driving agent in the same room: add (--bind first by default), list, brief, remove; never a token.
  const added=await raw(['agent','add','rev1','--job',JOB,'--ttl','2','--note','e2e']);
  assert.equal(added.code,0,added.stderr);
  const receipt=JSON.parse(added.stdout);
  assert.equal(receipt.kind,'agent');
  assert.equal(receipt.label,'rev1');
  assert.deepEqual(receipt.rooms,[JOB]);
  assert.equal(receipt.firstUse,true);
  assert.equal(receipt.token,undefined);
  assert.doesNotMatch(added.stdout,/mdg_[a-z0-9]{8,32}_/);
  const agents=await raw(['agent','list','--job',JOB]);
  assert.equal(agents.code,0,agents.stderr);
  const row=JSON.parse(agents.stdout).agents.find(a=>a.label==='rev1');
  assert.equal(row?.keyId,receipt.keyId);
  assert.equal(row.firstUse,true);
  const briefed=await raw(['agent','brief','rev1','--job',JOB]);
  assert.equal(briefed.code,0,briefed.stderr);
  assert.match(briefed.stdout,/Madang worker "rev1" in room project\/alpha/);
  assert.doesNotMatch(briefed.stdout,/mdg_[a-z0-9]{8,32}_/);
  const ilsonBrief=await raw(['agent','brief','rev1','--job',JOB,'--via','ilson']);
  assert.equal(ilsonBrief.code,0,ilsonBrief.stderr);
  assert.match(ilsonBrief.stdout,/fixed argument is mail[^\n]*\n\s*read --job project\/alpha/);
  const removed=await raw(['agent','remove','--job',JOB,'--key',receipt.keyId]);
  assert.equal(removed.code,0,removed.stderr);
  assert.equal(JSON.parse(removed.stdout).revoked,true);
  assert.equal(JSON.parse((await raw(['agent','list','--job',JOB])).stdout).agents.some(a=>a.keyId===receipt.keyId),false);
});
