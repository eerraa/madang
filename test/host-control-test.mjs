import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer as tcpServer} from 'node:net';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {Worker} from 'node:worker_threads';
import {controller} from '../host/control.mjs';
import {listen} from '../host/main.mjs';
import {PlaceError, hostLog, random, getJSON, saveJSON} from '../host/platform.mjs';
import {trustedBrowser} from './trust-fixture.mjs';

test('the local wizard sets the password and resumes before registering the first PC', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-first-'));
  let host;
  t.after(async()=>{await host?.stop();rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:200});});
  async function connect(){
    host=await listen(dir,()=>assert.fail('nothing opens by itself'));
    const link=new URL(host.link());
    let token=link.hash.slice('#local='.length);
    const call=async(op,body,status=200)=>{
      const r=await fetch(link.origin+'/local/'+op,{method:body?'POST':'GET',
        headers:{Origin:link.origin,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.equal(r.status,status,op);
      return r.json();
    };
    token=(await call('exchange',{})).session;
    return call;
  }
  let call=await connect();
  let {origin}=await call('local',{});
  const password=random();
  assert.deepEqual(await call('owner-status',{origin}),{configured:false,locked:false});
  await call('owner-setup',{origin,password:'short',confirmation:'short'},400);
  await call('owner-setup',{origin,password,confirmation:random()},400);
  assert.equal((await call('owner-status',{origin})).configured,false);
  assert.deepEqual(await call('owner-setup',{origin,password,confirmation:password}),{configured:true,set:true});
  await host.stop();
  // Nothing uses its address yet, so it moves by itself from a port that another program has taken.
  const other=tcpServer().listen(+new URL(origin).port,'127.0.0.1');
  await once(other,'listening');
  t.after(()=>other.close());
  call=await connect();
  await call('owner-status',{origin},400);
  const first=origin;
  origin=(await call('status')).pendingOrigin;
  assert.notEqual(origin,first);
  assert.equal((await call('owner-status',{origin})).configured,true);
  await call('save',{origin,name:'First',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,autoStart:false});
  assert.equal((await call('status')).online,true);
  // What happened is in one file of the data folder: here the two starts, a stop, and the first answer of the server.
  assert.deepEqual(readFileSync(join(dir,'host.log'),'utf8').trimEnd().split('\n').map(line=>JSON.parse(line).event.split(' ')[0]),
    ['host-started','host-stopped','host-started','host-online']);
  // The browser that opens from here is registered by its link; another one waits for six digits.
  const {hash}=new URL((await call('open',{})).consoleUrl);
  const invite=hash.match(/^#enroll=([A-Za-z0-9_-]{43})$/)[1];
  const f={base:origin}, here=trustedBrowser(f), phone=trustedBrowser(f);
  for (const b of [here,phone]) await b.call('auth/password',{password});
  assert.deepEqual(await here.call('auth/trust',{action:'request',name:'This PC',invite}),{state:'approved'});
  assert.equal((await phone.call('auth/trust',{action:'request',name:'Phone'})).state,'pending');
  const {devices,requests}=await call('security',{});
  assert.deepEqual([devices.map(d=>[d.name,d.access]),requests.map(r=>r.name)],[[['This PC','approve']],['Phone']]);
});

test('settings links, private settings, local server, initial owner and restart', async t=>{
  const tmp=mkdtempSync(join(tmpdir(),'madang-pc-')), dir=join(tmp,'host');
  const project=join(tmp,'project');
  mkdirSync(project);
  let host;
  t.after(async()=>{await host?.stop();rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200});});
  async function connect(){
    host=await listen(dir);
    const {hash,origin}=new URL(host.link()), ticket=hash.split('=')[1];
    const r=await fetch(origin+'/');
    assert.equal(r.status,200);
    assert.ok(r.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
    assert.ok(!(await r.text()).includes(ticket));
    let token=ticket;
    const call=async(op,body,status=200,from=origin)=>{
      const res=await fetch(origin+'/local/'+op,{method:body?'POST':'GET',
        headers:{Origin:from,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
      const data=await res.json();
      assert.equal(res.status,status,op+' '+(data.error||''));
      return data;
    };
    await call('status',null,403);
    await call('exchange',{},403,'https://unrelated.invalid');
    const result=await call('exchange',{});
    await call('exchange',{},403);
    token=result.session;
    await call('detect',{},403,'https://unrelated.invalid');
    return call;
  }
  let call=await connect();
  await assert.rejects(listen(dir));
  const fresh=await call('status');
  assert.equal(fresh.configured,false);
  // With no configuration yet the wizard starts from the fresh defaults.
  assert.deepEqual([fresh.pcWorkspace,fresh.discoverGit],[true,false]);
  assert.equal(fresh.permission,'read');
  const providers=(await call('detect',{})).providers.map(p=>({...p,enabled:false}));
  assert.deepEqual(providers.map(p=>p.host),['codex','claude','agy','pi']);
  const localSettings=await call('status');
  for(const {host} of providers) {
    assert.ok(localSettings.defaultHomes[host]);
    assert.equal(localSettings.providerLevels[host].includes('persistent'),host==='codex');
  }
  Object.assign(providers[0],{manualOnly:true,models:['astra','basic'],modelEfforts:{astra:['persistent','low'],basic:[]}});
  const manual=await call('models',{provider:providers[0]});
  assert.equal(manual.discovered,false);
  assert.deepEqual(manual.modelEfforts,{astra:['low','persistent'],basic:[]});
  await call('draft',{wizard:{step:1}});
  assert.equal((await call('status')).wizard.step,1);
  // A damaged draft is dropped instead of barring the page.
  writeFileSync(join(dir,'draft.json'),'{"st');
  const lost=await call('status');
  assert.deepEqual([lost.wizard,lost.wizardLost],[null,true]);
  assert.equal((await call('status')).wizardLost,undefined);
  await call('pair',{origin:'http://example.org',name:'PC'},400);
  const {origin}=await call('local',{});
  assert.match(origin,/^http:\/\/localhost:\d+$/);
  const settings={origin,providers,roots:[project],name:'My PC',permission:'ask-write',pcWorkspace:false,discoverGit:false,userProviders:false,autoStart:false};
  await call('save',{...settings,origin:'https://another.invalid'},400);
  await call('save',{...settings,roots:[dir]},400);
  await call('save',{...settings,providers:[providers[0],providers[0]]},400);
  assert.deepEqual(await call('save',settings),{ok:true,consoleUrl:origin+'/console'});
  assert.equal((await call('status')).ownerPending,true);
  const password=random();
  await call('owner-setup',{origin,password,confirmation:password});
  const {checks:[workspace]}=await call('check',{});
  assert.deepEqual([workspace.name,workspace.ok,(await call('status')).online],['작업 공간',true,true]);
  await host.stop();
  call=await connect();
  assert.ok((await call('open',{})).consoleUrl.startsWith(origin+'/console#enroll='));
  const status=await call('status');
  assert.ok(status.online && status.configured && !status.wizard && status.canReset && !status.ownerPending);
  assert.equal(status.projects,1);
  assert.equal(status.providers[0].manualOnly,true);
  assert.deepEqual(status.providers[0].modelEfforts,manual.modelEfforts);
  for (const value of [password,getJSON(join(dir,'host.json')).token,getJSON(join(dir,'servers.json'))[0].key])
    assert.ok(!JSON.stringify(status).includes(value));
  await call('save',settings);
  // Madang.exe shows only this kind of error by its own words, so a damaged file has to be named in one.
  writeFileSync(join(dir,'cut.json'),'{"a');
  assert.throws(()=>getJSON(join(dir,'cut.json')),e=>e instanceof PlaceError && [e.message,e.en].every(s=>s.includes(join(dir,'cut.json'))));
  // Windows PowerShell 5.1 saves UTF-8 with a mark in front.
  writeFileSync(join(dir,'marked.json'),'\uFEFF{"a":1}');
  assert.deepEqual(getJSON(join(dir,'marked.json')),{a:1});
  // Each flag is required and strictly boolean.
  for(const key of ['pcWorkspace','discoverGit','permission'])await call('save',{...settings,[key]:undefined},400);
  await call('save',{...settings,pcWorkspace:'yes'},400);
  await call('save',{...settings,discoverGit:1},400);
  // The chosen flags are saved verbatim. pcWorkspace stays off here so the test
  // never creates a workspace directory on the real machine.
  await call('save',{...settings,discoverGit:true});
  const saved=getJSON(join(dir,'host.json')),chosen=await call('status');
  assert.deepEqual([saved.pcWorkspace,saved.discoverGit,chosen.pcWorkspace,chosen.discoverGit],[false,true,false,true]);
  await call('save',settings);
  const security=await call('security',{});
  assert.deepEqual([security.configured,security.locked,security.devices],[true,false,[]]);
  // A change names the server it was made for. For another one, or for none, nothing is sent.
  for (const wrong of [undefined,'https://another.invalid',origin+'/'])
    assert.equal((await call('security',{action:'lock',origin:wrong},400)).kind,'changed');
  assert.equal((await call('security',{})).locked,false);
  assert.equal((await call('security',{origin,action:'lock'})).locked,true);
  await host.stop();
  call=await connect();
  assert.equal((await call('security',{})).locked,true);
  assert.equal((await call('security',{origin,action:'unlock'})).locked,false);
  const next=random();
  assert.equal((await call('security',{origin,action:'recover',password:next,confirmation:next})).configured,true);
  assert.ok(!JSON.stringify(await call('status')).includes(next));

  // Why the PC is offline is said with the port or the file, and what this PC can make again it makes again.
  const settled=async()=>{
    for (let i=0;i<200;i++) { const s=await call('status'); if (s.online || s.error) return s; await delay(100); }
    assert.fail('neither online nor a reason');
  };
  await host.stop();
  const port=+new URL(origin).port, other=tcpServer().listen(port,'127.0.0.1');
  await once(other,'listening');
  t.after(()=>other.close());
  const rooms=readdirSync(join(dir,'rooms'));
  call=await connect();
  const taken=await settled();
  assert.deepEqual([taken.online,taken.errorKind],[false,'local_port']);
  for (const text of [taken.error,taken.errorEn]) assert.ok(text.includes(String(port)),text);
  const moved=(await call('local-port',{})).origin, after=await settled();
  assert.notEqual(moved,origin);
  assert.deepEqual([after.online,after.origin,after.roots],[true,moved,[project]]);
  // The rooms of this server and its rights go along.
  assert.ok(readdirSync(join(dir,'rooms')).length===1 && !existsSync(join(dir,'rooms',rooms[0])));
  assert.equal((await call('security',{})).configured,true);
  await host.stop();
  for (const name of ['settings.json','secrets.json']) rmSync(join(dir,'local',name));
  call=await connect();
  const again=await settled();
  assert.deepEqual([again.online,again.origin],[true,moved]);
  assert.equal((await call('security',{})).configured,true);
  await host.stop();
  renameSync(join(dir,'owner.pk8'),join(dir,'kept.pk8'));
  writeFileSync(join(dir,'owner.pk8'),Buffer.alloc(48));
  call=await connect();
  const damaged=await settled();
  assert.equal(damaged.online,false);
  for (const text of [damaged.error,damaged.errorEn]) assert.ok(text.includes(join(dir,'owner.pk8')),text);
});

test('a file that another program holds is saved once it lets go, or named', {skip:process.platform!=='win32'}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-held-')), file=join(dir,'host.json');
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  saveJSON(file,{a:1});
  // Opened without sharing, as a backup program does.
  const hold=async ms=>{
    const holder=new Worker(`const {parentPort,workerData:{file,ms}}=require('node:worker_threads'),fs=require('node:fs');
      const fd=fs.openSync(file,fs.constants.O_RDWR|0x10000000);parentPort.postMessage(1);setTimeout(()=>fs.closeSync(fd),ms);`,{eval:true,workerData:{file,ms}});
    const ended=once(holder,'exit');
    await once(holder,'message');
    return {ended};
  };
  let held=await hold(300);
  saveJSON(file,{a:2});
  await held.ended;
  assert.deepEqual(getJSON(file),{a:2});
  held=await hold(2500);
  assert.throws(()=>saveJSON(file,{a:3}),e=>[e.message,e.en].every(s=>s.includes(file)));
  await held.ended;
  assert.deepEqual([getJSON(file),readdirSync(dir)],[{a:2},['host.json']]);
});

// Madang 0.3 retired the local worker registry and sub-agent reuse: their ops are refused before any server call.
test('the log of this PC stays small and holds nothing that anybody wrote', t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-log-')), file=join(dir,'host.log'), log=hostLog(dir), key=random();
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const lines=()=>readFileSync(file,'utf8').trimEnd().split('\n').map(line=>JSON.parse(line));
  log('task-final',{id:'m12',state:'BLOCKED',status:409,resume:false});
  log('model-error',{error:`ENOENT: no such file or directory, open 'C:\\Users\\someone\\notes.txt'`,reason:key,a:'https://example.com/?key=1',b:{body:'Tidy the docs.'}});
  const [first,second]=lines();
  assert.ok(Math.abs(Date.parse(first.at)-Date.now())<60000);
  assert.deepEqual({...first,at:0},{at:0,event:'task-final',id:'m12',state:'BLOCKED',status:409,resume:false});
  assert.deepEqual({...second,at:0},{at:0,event:'model-error',error:'ENOENT: no such file or directory, open ',reason:'',a:'https:'});
  for (const event of ['one','two','three']) {
    appendFileSync(file,'x'.repeat(1<<20));
    log(event);
  }
  assert.deepEqual([readdirSync(dir).sort(),lines().map(x=>x.event)],[['host.log','host.old.log'],['three']]);
  // Madang goes on where it cannot be written.
  rmSync(file);
  mkdirSync(file);
  log('four');
});

test('settings that could not be saved do not come into force with the next start', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-save-')), file=join(dir,'host.json'), records=join(dir,'servers.json');
  const origin='https://fixture.invalid', real=globalThis.fetch;
  saveJSON(records,[{origin,hostId:'pc',token:'x',provisioning:true}]);
  globalThis.fetch=async()=>Response.json({ok:true});
  let pc;
  const start=()=>{pc=controller(dir,{local:()=>({running:()=>false,stop:async()=>{}}),opener:()=>assert.fail('no window'),
    begin:async()=>({status:()=>({online:true}),requests:()=>[],stop:async()=>{}})});};
  t.after(async()=>{globalThis.fetch=real;await pc.stop();rmSync(dir,{recursive:true,force:true});});
  const save=name=>pc.handle('save',{origin,name,roots:[],providers:[],permission:'read',userProviders:false,pcWorkspace:false,discoverGit:false,autoStart:false});
  // A folder in its place keeps one of the two files from being written. Told right after it and after a new start.
  const refused=async path=>{
    if (existsSync(path)) renameSync(path,path+'.kept');
    mkdirSync(path);
    await assert.rejects(save('New'),PlaceError);
    rmdirSync(path);
    if (existsSync(path+'.kept')) renameSync(path+'.kept',path);
    const now=await pc.handle('status');
    await pc.stop();
    start();
    return [now,await pc.handle('status')];
  };
  start();
  for (const s of await refused(file)) assert.deepEqual([s.configured,s.pendingOrigin],[false,origin],'the first setup can go on');
  await save('Old');
  for (const s of await refused(records)) assert.deepEqual([s.configured,s.name],[true,'Old']);
});

test('a folder that is saved already never keeps the settings from being saved', async t=>{
  const tmp=mkdtempSync(join(tmpdir(),'madang-folders-')), dir=join(tmp,'host'), file=join(dir,'host.json');
  const origin='https://fixture.invalid', real=globalThis.fetch;
  // As a folder of a mapped drive is saved: under the name of its server, which is away now.
  const network='\\\\198.51.100.9\\share\\project', here=join(tmp,'here'), away=join(tmp,'away'), gone=join(tmp,'gone');
  for (const made of [dir,here]) mkdirSync(made);
  saveJSON(join(dir,'servers.json'),[{origin,hostId:'pc',token:'x'}]);
  saveJSON(file,{origin,hostId:'pc',token:'x',name:'PC',roots:[network,here,away,join(dir,'rooms')],providers:[]});
  globalThis.fetch=async()=>Response.json({ok:true});
  const pc=controller(dir,{local:()=>({running:()=>false,stop:async()=>{}}),
    begin:async()=>({status:()=>({online:true}),requests:()=>[],stop:async()=>{}})});
  t.after(async()=>{globalThis.fetch=real;await pc.stop();rmSync(tmp,{recursive:true,force:true});});
  const save=(...roots)=>pc.handle('save',{origin,name:'New',roots,providers:[],permission:'read',userProviders:false,pcWorkspace:false,discoverGit:false,autoStart:false});
  await assert.rejects(save(join(dir,'rooms')),/설정 폴더/);
  const began=performance.now();
  await save(network,here,away);
  assert.ok(performance.now()-began<5000,'the network is not waited for');
  assert.deepEqual([getJSON(file).name,getJSON(file).roots],['New',[network,here,away]]);
  // A new one has to be there, and the answer names it.
  for (const path of [gone,'\\\\198.51.100.9\\share\\other'])
    await assert.rejects(save(network,path),e=>e instanceof PlaceError && [e.message,e.en].every(s=>s.includes(path)));
});

// A configured PC whose server and runtime are not there: for what is decided and kept on this PC alone.
function offline(t) {
  const tmp=mkdtempSync(join(tmpdir(),'madang-offline-')), dir=join(tmp,'host'), origin='https://fixture.invalid', real=globalThis.fetch;
  mkdirSync(dir);
  saveJSON(join(dir,'servers.json'),[{origin,hostId:'pc',token:'x'}]);
  saveJSON(join(dir,'host.json'),{origin,hostId:'pc',token:'x',name:'PC',roots:[],providers:[]});
  globalThis.fetch=async()=>Response.json({ok:true});
  const pc=controller(dir,{local:()=>({running:()=>false,stop:async()=>{}}),
    begin:async()=>({status:()=>({online:true}),requests:()=>[],stop:async()=>{}})});
  t.after(async()=>{globalThis.fetch=real;await pc.stop();rmSync(tmp,{recursive:true,force:true});});
  return {tmp,dir,origin,pc};
}

test('a folder is one folder however it was typed or picked, and one that cannot be a project is refused when it is chosen', async t=>{
  const {tmp,dir,origin,pc}=offline(t), folder=path=>pc.handle('folder',{path});
  const made=join(tmp,'Real Project'), file=join(tmp,'file.txt'), link=join(tmp,'link');
  mkdirSync(made);
  writeFileSync(file,'');
  symlinkSync(made,link,process.platform==='win32'?'junction':'dir');
  const path=realpathSync.native(made);
  for (const written of [made,made+'/',made.replaceAll('\\','/'),tmp+'/x/../Real Project',...(process.platform==='win32'?[made.toUpperCase()]:[])])
    assert.deepEqual(await folder(written),{path},written);
  for (const refused of [join(tmp,'not-there'),file,link,'\\\\198.51.100.9\\share\\project','Real Project',undefined])
    await assert.rejects(folder(refused),e=>e instanceof PlaceError && [e.message,e.en].every(s=>s.includes(String(refused))),String(refused));
  await assert.rejects(folder(dir),/설정 폴더/);
  // What was chosen can be saved, also when its drive has gone away since.
  rmdirSync(made);
  await pc.handle('save',{origin,name:'PC',roots:[path],providers:[],permission:'read',userProviders:false,pcWorkspace:false,discoverGit:false,autoStart:false});
  assert.deepEqual(getJSON(join(dir,'host.json')).roots,[path]);
});

test('a memo is not written over one that another window has saved meanwhile', async t=>{
  const {origin,pc}=offline(t), memo=(memo,was)=>pc.handle('dot-memo',{origin,label:'dot4',memo,was});
  assert.deepEqual(await memo(' my  account ',''),{memos:{dot4:'my account'}});
  assert.deepEqual(await memo('theirs','my account'),{memos:{dot4:'theirs'}});
  assert.deepEqual(await memo('late','my account'),{memos:{dot4:'theirs'},changed:true});
  assert.deepEqual(await memo('','my account'),{memos:{dot4:'theirs'},changed:true});
  assert.deepEqual((await pc.handle('status')).dotMemos,{dot4:'theirs'});
  // The same text twice is no clash.
  assert.deepEqual(await memo('theirs','my account'),{memos:{dot4:'theirs'}});
  assert.deepEqual(await memo('late','theirs'),{memos:{dot4:'late'}});
  assert.deepEqual(await memo('','late'),{memos:{}});
  await assert.rejects(memo('x'.repeat(61),''),/60자/);
});

test('owner actions use strict, origin-bound MCP requests and retired operations send nothing', async t=>{
  const {createServer}=await import('node:http');
  const {saveJSON}=await import('../host/platform.mjs');
  const root=mkdtempSync(join(tmpdir(),'madang-retired-ops-')), dir=join(root,'host');
  const KEY='k'.repeat(40);
  const asked=[];
  const adminCalls=[];
  const id='sub_'+'a'.repeat(32),keyId='agent001',label='alice',job='console/test',worker='dw'+'a'.repeat(24);
  const key={id:keyId,kind:'agent',label,rooms:[job],bound:true,createdAt:new Date().toISOString(),
    lastUsedAt:null,expiresAt:new Date().toISOString(),state:'active'};
  // Shaped like src/access/keys.ts key-list: states, and a Console PC profile key the Key Manager must not offer.
  const revokedKey={...key,id:'agent002',label:'bob',state:'revoked'};
  const consoleKey={...key,id:'console01',label:'pc0123456789abcdef',state:'active',managedBy:'console'};
  const archive={totalBytes:1,softCapBytes:2,capBytes:3,keepDays:30,minSeqKept:1,archivedUpTo:0,
    prunedUnarchivedUpTo:0,dueUpToSeq:0,dueCount:0,dueBytes:0};
  const replies={
    'dot-worker-check':{workers:[]},'dot-worker-retire':{workers:[]},
    'room-list':{rooms:[{job,state:'open',note:null,createdAt:new Date(3).toISOString(),secret:KEY}]},
    'revoke-cloud':{cloudRevoked:true},'key-revoke':{revoked:[keyId]},'label-release':{label,released:true},
    'archive-status':archive,
  };
  const server=createServer(async(req,res)=>{
    asked.push(req.url);
    if(req.url==='/mcp'){
      let body='';
      for await(const chunk of req)body+=chunk;
      const rpc=JSON.parse(body);
      const args=rpc.params.arguments;
      if(args.action==='key-list'||Object.hasOwn(replies,args.action)){
        assert.equal(req.headers.authorization,'Bearer '+KEY);
        assert.equal(rpc.params.name,'mail_admin');
        adminCalls.push(args);
        const reply=args.action!=='key-list'?replies[args.action]:args.afterKey?
          {keys:[revokedKey,consoleKey],hasMore:false}:{keys:[{...key,hash:KEY,token:KEY,note:KEY}],hasMore:true,nextKey:keyId};
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:rpc.id,
          result:{structuredContent:{...reply,secret:KEY}}}));
        return;
      }
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,'localhost',resolve));
  const origin='http://localhost:'+server.address().port;
  let host;
  t.after(async()=>{
    await host?.stop();
    await new Promise(resolve=>server.close(resolve));
    rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:200});
  });
  const pc={origin,token:'x'.repeat(43),hostId:'pc_000000000001'};
  mkdirSync(dir,{recursive:true});
  saveJSON(join(dir,'servers.json'),[{...pc,key:KEY}]);
  saveJSON(join(dir,'host.json'),{...pc,name:'PC',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,userProviders:false});
  host=await listen(dir,()=>{});
  const link=new URL(host.link());
  let token=new URLSearchParams(link.hash.slice(1)).get('local');
  const call=async(op,body,status=200)=>{
    const r=await fetch(link.origin+'/local/'+op,{method:'POST',headers:{Origin:link.origin,'Content-Type':'application/json',
      Authorization:'Bearer '+token},body:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,status,op+' '+(data.error||''));
    return data;
  };
  token=(await call('exchange',{})).session;
  const status=await (await fetch(link.origin+'/local/status',{headers:{Origin:link.origin,Authorization:'Bearer '+token}})).json();
  assert.equal(typeof status.localOperationsAvailable,'boolean');
  assert.equal('sessionReuseAvailable' in status,false);
  const before=asked.length; // status may probe the server's capabilities
  for (const op of ['dot-sessions','dot-reuse','dot-session-import','dot-rooms','dot-worker-attach','dot-mode','dot-wake-prompt','dot-service-start'])
    assert.equal((await call(op,{origin,job:'job1'},400)).error,'지원하지 않는 요청입니다.');
  assert.equal(asked.length,before,'a retired op reaches no server');
  for (const op of ['dot-seed-set','dot-seed-discover','dot-seed-create'])
    await call(op,{origin,dot:'dot',seedPath:'/root'},400);
  assert.equal(asked.length,before,'a removed seed op reaches no server');
  const requests=[
    ['dot-worker-check',{worker,job,dot:'dot'},{ok:true,origin,workers:[]}],
    ['dot-worker-retire',{job,all:true},{ok:true,origin,workers:[]}],
    ['dot-worker-retire',{job,dot:'dot',all:true},{ok:true,origin,workers:[]}],
    ['dot-revoke-all',{},{ok:true,cloudRevoked:true}],
    ['keys-list',{},{ok:true,keys:[key,revokedKey]}],
    ['key-revoke',{keyId},{ok:true,keyId,revoked:true}],
    ['label-release',{label},{ok:true,label,released:true}],
    ['archive-status',{},{ok:true,status:archive}],
  ];
  for(const [op,fields,expected] of requests){
    const n=adminCalls.length;
    await call(op,{...fields,origin,extra:true},400);
    await call(op,{...fields,origin:'https://other.invalid'},400);
    assert.equal(adminCalls.length,n);
    assert.deepEqual(await call(op,{origin,...fields}),expected);
  }
  await call('dot-worker-retire',{origin,job,all:true,force:true},400);
  await call('dot-worker-retire',{origin,job,dot:'dot',all:true,force:true},400);
  await call('dot-worker-retire',{origin,job,dot:'pc',all:true},400);
  const n=adminCalls.length;
  // A Console PC profile key is refused after the lookup, before any revoke reaches the server.
  assert.match((await call('key-revoke',{origin,keyId:consoleKey.id},400)).error,/콘솔/);
  assert.deepEqual(adminCalls.splice(n).map(c=>c.action),['key-list','key-list']);
  // An unreserved label is a successful no-op.
  replies['label-release']={label,released:false};
  assert.deepEqual(await call('label-release',{origin,label}),{ok:true,label,released:false});
  adminCalls.splice(n);
  await call('dot-worker-retire',{origin,job,all:true,worker},400);
  await call('dot-worker-check',{origin,job:''},400);
  await call('key-revoke',{origin,keyId:'?'},400);
  await call('label-release',{origin,label:''},400);
  for(const request of adminCalls.slice(0,3)){
    assert.match(request.request,/^[a-f0-9-]{36}$/);
    delete request.request;
  }
  assert.deepEqual(adminCalls,[
    {action:'dot-worker-check',worker,job,dot:'dot'},{action:'dot-worker-retire',job,all:true},
    {action:'dot-worker-retire',job,dot:'dot',all:true},
    {action:'revoke-cloud'},{action:'key-list'},{action:'key-list',afterKey:keyId},
    {action:'key-list'},{action:'key-list',afterKey:keyId},{action:'key-revoke',keyId},{action:'label-release',label},{action:'archive-status'},
  ]);
});

test('the worker list is a strict owner route with an allowlisted reply', async t=>{
  const {createServer}=await import('node:http');
  const {saveJSON}=await import('../host/platform.mjs');
  const root=mkdtempSync(join(tmpdir(),'madang-attach-ops-')), dir=join(root,'host');
  const KEY='k'.repeat(40),calls=[];
  const rootId='dr'+'a'.repeat(24),workerId='dw'+'b'.repeat(24),other='dw'+'c'.repeat(24);
  const at=new Date(5).toISOString(),job='project/alpha';
  const plain={id:workerId,rootId,dot:'dot',job,alias:'reviewer',path:'/root/reviewer',
    model:{requested:null},effort:{requested:null},
    state:'idle',attention:null,attentionMessageId:null,activeTaskId:null,activeOpId:null,runtimeStatus:null,lastSeenAt:null,
    createdAt:at,retiredAt:null,retireReason:null,controlledBy:'owner'};
  const spawned={...plain,id:other,alias:'max-1',path:'/root/max_1_'+'c'.repeat(24),
    model:{requested:'gpt-6.2-sol'},effort:{requested:'max'}};
  const replies={
    'dot-worker-list':{workers:[plain,spawned],roots:[{id:rootId,secret:KEY}]},
  };
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const rpc=req.url==='/mcp'?JSON.parse(body):null;
    const args=rpc?.params?.arguments;
    if(!args||!Object.hasOwn(replies,args.action))return res.writeHead(404).end();
    assert.equal(req.headers.authorization,'Bearer '+KEY);
    calls.push(args);
    const reply=replies[args.action];
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:rpc.id,
      result:reply.refuse?{isError:true,content:[{type:'text',text:JSON.stringify(reply.refuse)}]}:{structuredContent:reply}}));
  });
  await new Promise(resolve=>server.listen(0,'localhost',resolve));
  const origin='http://localhost:'+server.address().port;
  let host;
  t.after(async()=>{
    await host?.stop();
    await new Promise(resolve=>server.close(resolve));
    rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:200});
  });
  const pc={origin,token:'x'.repeat(43),hostId:'pc_000000000001'};
  mkdirSync(dir,{recursive:true});
  saveJSON(join(dir,'servers.json'),[{...pc,key:KEY}]);
  saveJSON(join(dir,'host.json'),{...pc,name:'PC',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,userProviders:false});
  host=await listen(dir,()=>{});
  const link=new URL(host.link());
  let token=new URLSearchParams(link.hash.slice(1)).get('local');
  const call=async(op,body,status=200)=>{
    const r=await fetch(link.origin+'/local/'+op,{method:'POST',headers:{Origin:link.origin,'Content-Type':'application/json',
      Authorization:'Bearer '+token},body:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,status,op+' '+(data.error||''));
    return data;
  };
  token=(await call('exchange',{})).session;
  for(const op of ['dot-seed-set','dot-seed-check','dot-seed-clear','dot-seed-discover','dot-seed-create'])
    await call(op,{origin,dot:'dot'},400);
  await call('dot-workers',{origin,extra:true},400);
  await call('dot-workers',{origin:'https://other.invalid'},400);
  assert.deepEqual(calls,[]);
  const listed=await call('dot-workers',{origin});
  assert.deepEqual(listed,{ok:true,origin,workers:[plain,spawned]});
  assert.doesNotMatch(JSON.stringify(listed),new RegExp(KEY));
  assert.deepEqual(calls,[{action:'dot-worker-list',allControllers:true,includeReasons:true}]);
  // The Dot's own words on why it declined a start come along. Who started it reaches the page as owner or lead only. A code offered twice is passed on as a plain flag.
  replies['dot-worker-list']={workers:[{...spawned,controlledBy:'lead',declineReason:'Not allowed here.',accessReused:true,controller:KEY,connection_id:KEY}]};
  assert.deepEqual(await call('dot-workers',{origin}),{ok:true,origin,workers:[{...spawned,controlledBy:'lead',declineReason:'Not allowed here.',accessReused:true}]});
  for(const bad of [{...spawned,accessReused:KEY},{...spawned,accessReused:false},{...spawned,controlledBy:KEY}]){
    replies['dot-worker-list']={workers:[bad]};
    await call('dot-workers',{origin},400);
  }
  // One idle for too long ended by itself.
  const childId='dw'+'e'.repeat(24),expired={...spawned,id:childId,alias:'max-2',path:'/root/max_2_'+'e'.repeat(24),
    state:'retired',retiredAt:at,retireReason:'worker_expired'};
  replies['dot-worker-list']={workers:[spawned,expired]};
  assert.deepEqual(await call('dot-workers',{origin,includeRetired:true}),{ok:true,origin,workers:[spawned,expired]});
  // Which models and levels there are to choose from changes. A worker of before keeps the one it was started with, which is only
  // shown, so it never hides the list. What cannot be shown is left out.
  const past={...expired,model:{requested:'gpt-6.3-astra'},effort:{requested:'persistent'},runtimeStatus:'paused'};
  replies['dot-worker-list']={workers:[spawned,past,plain]};
  assert.deepEqual((await call('dot-workers',{origin,includeRetired:true})).workers,[spawned,past,plain]);
  for(const odd of [{model:{requested:'x'.repeat(65)}},{model:{inheritedFrom:'/root',seedClaim:null}},{model:{requested:7}}]){
    replies['dot-worker-list']={workers:[{...past,...odd},plain]};
    assert.deepEqual((await call('dot-workers',{origin})).workers,[{...past,model:{requested:null}},plain]);
  }
  // What decides on what can be done with it has to be known.
  for(const bad of [{controlledBy:undefined},{state:'paused'}]){
    replies['dot-worker-list']={workers:[{...spawned,...bad},plain]};
    await call('dot-workers',{origin},400);
  }
  replies['dot-worker-list']={workers:[{...plain,id:'dw'}]};
  await call('dot-workers',{origin},400);
});

// The page's native ES modules are served by exact name only, as JavaScript, under the same CSP.
test('host/ui modules and stylesheets are served by an exact allowlist', async t=>{
  const {existsSync}=await import('node:fs');
  const ui=join(import.meta.dirname,'..','host','ui');
  const probe='zz-probe-'+random().slice(0,8).toLowerCase().replace(/[^a-z0-9]/g,'x');
  const made=[];
  for (const folder of ['core','tabs']) if (!existsSync(join(ui,folder))) {mkdirSync(join(ui,folder));made.push(join(ui,folder));}
  const files=[join(ui,'core',probe+'.js'),join(ui,'tabs',probe+'.js'),join(ui,probe+'.css')];
  for (const f of files) writeFileSync(f,'/* probe */\n');
  const tmp=mkdtempSync(join(tmpdir(),'madang-assets-'));
  let host;
  t.after(async()=>{
    await host?.stop();
    for (const f of files) rmSync(f,{force:true});
    for (const d of made) rmSync(d,{recursive:true,force:true});
    rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200});
  });
  host=await listen(join(tmp,'host'));
  const {origin}=new URL(host.link());
  // A raw request path: fetch would normalize "..", but a client may send it as is.
  const {request}=await import('node:http');
  const get=path=>new Promise((resolve,reject)=>{
    const u=new URL(origin);
    request({host:u.hostname,port:u.port,path,headers:{host:u.host}},res=>{
      let body='';res.setEncoding('utf8');res.on('data',c=>{body+=c;});
      res.on('end',()=>resolve({status:res.statusCode,headers:{get:k=>res.headers[k]},text:async()=>body}));
    }).on('error',reject).end();
  });
  for (const [path,type] of [['/core/'+probe+'.js','application/javascript; charset=utf-8'],['/tabs/'+probe+'.js','application/javascript; charset=utf-8'],
    ['/'+probe+'.css','text/css; charset=utf-8'],['/shell.js','application/javascript; charset=utf-8'],['/setup.css','text/css; charset=utf-8']]) {
    const r=await get(path);
    assert.equal(r.status,200,path);
    assert.equal(r.headers.get('content-type'),type,path);
    assert.ok(r.headers.get('content-security-policy').includes("script-src 'self'"),path);
    await r.text();
  }
  for (const path of ['/core/missing.js','/core/../shell.js','/core/%2e%2e/shell.js','/tabs/'+probe+'.js?x=1','/core/'+probe+'.JS',
    '/core/sub/'+probe+'.js','/other/'+probe+'.js','/core\\'+probe+'.js','/'+probe+'.js','/setup.js','/index.html','/'+probe+'.css.map']) {
    const r=await get(path);
    assert.notEqual(r.status,200,path);
    await r.text();
  }
});
