// The PC ends between a result and its sending, and comes back with that agent switched off.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {clocked} from './clock-fixture.mjs';

const repo=new URL('../',import.meta.url);
const moduleURL=name=>new URL(name,repo).href;
const sha=s=>createHash('sha256').update(s).digest('hex');

test('an agent that is switched off with a result still to send stops nobody else, and its result arrives',async t=>{
  const realNow=Date.now();
  const x=await clocked(t,{connect:[]});
  await x.pass(realNow-x.now);
  const dir=mkdtempSync(join(tmpdir(),'madang-defect3-'));
  const root=join(dir,'workspace'),state=join(dir,'state'),crashFile=join(dir,'crashed.txt');
  mkdirSync(join(root,'proj','.git'),{recursive:true});

  const hostId='pc1',token=randomBytes(32).toString('base64url').slice(0,43);
  const setupTok=randomBytes(32).toString('base64url'),password=randomBytes(24).toString('base64url');
  const pubOrigin=x.service().env.PUBLIC_ORIGIN;
  const events=[];
  const httpServer=createServer(async(req,res)=>{
    const chunks=[];
    for await(const c of req)chunks.push(c);
    const body=Buffer.concat(chunks);
    const headers=new Headers();
    for(const [k,v] of Object.entries(req.headers)){
      if(k.toLowerCase()==='host')continue;
      if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(', '):v);
    }
    if(headers.has('origin'))headers.set('origin',pubOrigin);
    const r=await x.box.fetch(new Request(pubOrigin+req.url,{
      method:req.method,headers,body:req.method==='POST'?body:undefined,
    }));
    const text=await r.text();
    if(req.url==='/device/v1/events'){
      const q=JSON.parse(body.toString('utf8')||'{}'),a=JSON.parse(text||'{}');
      events.push({id:q.id,state:q.state,status:r.status,error:a.error});
    }
    res.writeHead(r.status,Object.fromEntries([...r.headers.entries()].filter(([k])=>!['content-encoding','transfer-encoding'].includes(k.toLowerCase()))));
    res.end(text);
  }).listen(0,'127.0.0.1');
  await once(httpServer,'listening');
  const base='http://127.0.0.1:'+httpServer.address().port;
  t.after(()=>{httpServer.close();httpServer.closeAllConnections();rmSync(dir,{recursive:true,force:true,maxRetries:5});});

  const post=async(path,body,headers={})=>{
    const r=await x.box.fetch(new Request(pubOrigin+path,{
      method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
    }));
    return {status:r.status,json:await r.json().catch(()=>null),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  };
  const PC_KEY=x.service().env.PC_KEY;
  assert.equal((await post('/console/admin',{op:'host',hostId,name:'PC',hash:sha(token)},{Authorization:'Bearer '+PC_KEY})).status,200);
  assert.equal((await post('/console/admin',{op:'setup',hash:sha(setupTok)},{Authorization:'Bearer '+PC_KEY})).status,200);
  const setupRes=await post('/console/api/auth/master/setup',{mode:'manual',password,confirmation:password,token:setupTok,saved:false},{Origin:pubOrigin});
  assert.equal(setupRes.status,200);
  const web=async(path,body)=>{
    const r=await x.box.fetch(new Request(pubOrigin+'/console/api/'+path,{
      method:body?'POST':'GET',
      headers:{Origin:pubOrigin,Cookie:setupRes.cookie,'X-CSRF-Token':setupRes.json.csrf,...(body&&{'content-type':'application/json'})},
      body:body?JSON.stringify(body):undefined,
    }));
    assert.equal(r.status,200,path);
    return r.json();
  };

  const baseProviders=[
    {id:'codex',name:'Codex',host:'codex',home:join(dir,'p-home'),executable:join(dir,'tool.exe'),
      args:[],models:['m1'],model:'m1',effort:'high',efforts:['high'],enabled:true},
    {id:'claude',name:'Claude',host:'claude',home:join(dir,'c-home'),executable:join(dir,'claude.exe'),
      args:[],models:['c1'],model:'c1',effort:'high',efforts:['high'],enabled:true},
  ];
  const runHost=(providers,crashAfterFinal,waitMs)=>{
    rmSync(crashFile,{force:true});
    const cfg={origin:base,token,hostId,name:'PC',roots:[root],permission:'read',pcWorkspace:false,discoverGit:true,userProviders:false,providers};
    const code=`
      import {writeFileSync} from 'node:fs';
      import {DatabaseSync} from 'node:sqlite';
      const {startHost}=await import(${JSON.stringify(moduleURL('host/runtime.mjs'))});
      const cfg=JSON.parse(process.argv[1]),stateDir=process.argv[2],crashFile=process.argv[3];
      const crash=process.argv[4]==='1',waitMs=Number(process.argv[5]);
      if(crash){
        const origPrepare=DatabaseSync.prototype.prepare;
        DatabaseSync.prototype.prepare=function(sql){
          const stmt=origPrepare.call(this,sql),origRun=stmt.run.bind(stmt);
          stmt.run=(...args)=>{
            const r=origRun(...args);
            if(sql.startsWith('UPDATE tasks SET state=?') && args[0]==='final')globalThis.__crashOnCommit=true;
            return r;
          };
          return stmt;
        };
        const origExec=DatabaseSync.prototype.exec;
        DatabaseSync.prototype.exec=function(sql){
          const r=origExec.call(this,sql);
          if(sql==='COMMIT' && globalThis.__crashOnCommit){writeFileSync(crashFile,'1');process.kill(process.pid,'SIGKILL');}
          return r;
        };
      }
      const api={
        validateProvider:p=>p,providerAvailable:p=>p.enabled!==false,providerEfforts:()=>['high'],
        listModels:async p=>({models:p.models,efforts:['high']}),
        runProvider:async()=>({state:'DONE',body:'Completed.',sessionId:'11111111-1111-4111-8111-111111111111'}),
      };
      const h=await startHost(cfg,stateDir,()=>{},{providers:api,disableWake:true});
      const end=Date.now()+waitMs;
      while(Date.now()<end){await h.refresh();await new Promise(r=>setTimeout(r,40));}
      await h.stop();
    `;
    return new Promise((resolve,reject)=>{
      const p=spawn(process.execPath,['--input-type=module','-e',code,JSON.stringify(cfg),state,crashFile,crashAfterFinal?'1':'0',String(waitMs)],
        {windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'}});
      let stderr='';p.stderr.on('data',d=>stderr+=d);
      p.on('error',reject);
      p.on('close',status=>resolve({status,crashed:existsSync(crashFile),stderr}));
    });
  };

  assert.equal((await runHost(baseProviders,false,250)).status,0);
  const hostObj=(await web('hosts')).hosts.find(h=>h.hostId===hostId);
  const {job}=await web('project',{hostId,projectId:hostObj.projects.find(p=>p.name==='proj').id});
  const sendTask=async(who,model,body)=>{
    const r=await web('room?job='+job);
    const res=await web('actions',{job,requestId:randomUUID(),op:'send',body,targetIds:[who],
      expectedRevision:r.revision,permission:r.permission,selections:[{target:who,model,effort:'high'}]});
    return res.receipt.sent[0];
  };
  const targets=(await web('room?job='+job)).targets;
  const codexTarget=targets.find(v=>v.providerId==='codex').id;
  const claudeTarget=targets.find(v=>v.providerId==='claude').id;

  // 1. Codex finishes m1 and commits state='final' to journal.sqlite, then PC crashes before sending DONE.
  const id1=await sendTask(codexTarget,'m1','Codex task');
  assert.equal((await runHost(baseProviders,true,2000)).crashed,true);

  // 2. Host restarts with codex disabled while claude stays enabled and healthy.
  const withoutCodex=baseProviders.map(p=>p.id==='codex'?{...p,enabled:false}:p);
  assert.equal((await runHost(withoutCodex,false,400)).status,0);

  // 3. Owner sends m2 to healthy claude in the same room.
  const id2=await sendTask(claudeTarget,'c1','Healthy claude task');
  assert.equal((await runHost(withoutCodex,false,1200)).status,0);

  const row2=x.one('SELECT state FROM console_tasks WHERE id=?',id2);
  const disabled403s=events.filter(e=>e.id===id1 && e.status===403 && e.error==='Profile disabled').length;
  assert.equal(row2.state,'DONE',
    `healthy claude task ${id2} stuck in '${row2.state}' while ${id1} looped 403 'Profile disabled' ${disabled403s} times`);
});
