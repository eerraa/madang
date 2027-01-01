// A real disposable loopback Worker, owner Host and separate CLI processes.
// No current profile, remote OAuth, browser launch or live client credentials.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import { mcpRequest } from '../mcp-call.mjs';

test('automatic lead from a trusted Host only, exact job, restart, concurrent CLI and explicit block',async t=>{
  const root=mkdtempSync(join(tmpdir(),'madang-auto-'));
  const dir=join(root,'host'),client=join(root,'client');
  assert(!existsSync(client));
  for(const k of Object.keys(process.env))if(/^(MADANG_|ILSON_|T3CODE_|PASEO_|CODEX_THREAD_ID|CLOUDFLARE_)/i.test(k))delete process.env[k];
  Object.assign(process.env,{HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,DOTNET_CLI_HOME:root,
    DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false',MADANG_HOST_HOME:dir,MADANG_HOME:client});
  const {localServer,saveJSON}=await import('../host/platform.mjs');
  const {listen}=await import('../host/main.mjs');
  const local=localServer(dir);
  let host,settings;
  t.after(async()=>{await host?.stop();await local.stop();rmSync(root,{recursive:true,force:true,maxRetries:5});});
  const {origin,key}=await local.start();
  await local.stop();
  const pc={origin,token:'x'.repeat(43),hostId:'pc_000000000001'};
  saveJSON(join(dir,'servers.json'),[{...pc,key}]);
  saveJSON(join(dir,'host.json'),{...pc,name:'PC',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,userProviders:false});
  const boot=async()=>{
    host=await listen(dir,()=>assert.fail('browser'));
    const link=new URL(host.link());
    let ticket=new URLSearchParams(link.hash.slice(1)).get('local');
    settings=async(op,body,status=200)=>{
      const r=await fetch(link.origin+'/local/'+op,{method:'POST',headers:{Origin:link.origin,
        'Content-Type':'application/json',Authorization:'Bearer '+ticket},body:JSON.stringify(body)});
      const data=await r.json();
      assert.equal(r.status,status,op+' '+data.error);
      assert(!JSON.stringify(data).includes(key));
      return data;
    };
    ticket=(await settings('exchange',{})).session;
    const end=Date.now()+25000;
    while(true){
      try{if((await fetch(origin+'/.well-known/oauth-authorization-server')).ok)break;}catch{}
      if(Date.now()>end)assert.fail('local fixture unavailable');
      await sleep(150);
    }
  };
  const cli=async(args,code=0,extra={})=>{
    const result=await promisify(execFile)(process.execPath,[join(import.meta.dirname,'..','madang.mjs'),...args],
      {env:{...process.env,T3CODE_THREAD_ID:'synthetic-lead',...extra},windowsHide:true,timeout:30000}).catch(e=>e);
    assert(!result.stdout.includes(key));
    assert.doesNotMatch(result.stdout+result.stderr,/mdg_|synthetic-lead/);
    assert.equal(result.code??0,code,args[0]+' '+result.stdout+' '+result.stderr);
    return JSON.parse(result.stdout);
  };
  await boot();
  const job='example/one', doctor=['doctor','--job',job];
  const policy=()=>settings('lead-policy',{origin});
  const change=(revision,fields,code)=>settings('lead-policy',{origin,revision,...fields},code);
  const leaseList=async()=>{
    const {headers,body}=mcpRequest('tools/call',{name:'mail_admin',arguments:{action:'lead-leases'}});
    const r=await fetch(origin+'/mcp',{method:'POST',headers:{...headers,Authorization:'Bearer '+key},body});
    // One more lead below makes a room of its own, to see that the leads tell each other's rooms.
    return (await r.json()).result.structuredContent.leases.filter(l=>l.job!=='example/next');
  };
  // The page's Revoke in the key list: it also bars the session from another lease.
  const revokeLease=({keyId})=>settings('key-revoke',{origin,keyId});
  // The owner's switch is all that is missing, and every way in says so with where to find it.
  const off0=await cli(doctor,1);
  assert.deepEqual([off0.error,off0.next],['lead_keys_off','ask_owner']);
  assert.match(off0.hint,/This PC settings > Automation and keys/);
  const offList=await cli(['dot','list','--job',job],1);
  assert.deepEqual([offList.ok,offList.error,offList.hint],[false,'lead_keys_off',off0.hint]);
  const before=await policy();
  assert.deepEqual(Object.keys(before).sort(),['enabled','origin','revision']);
  assert.equal(before.enabled,false);
  const enabled=await change(before.revision,{enabled:true});
  await change(before.revision,{enabled:false},400);
  const control=JSON.parse(readFileSync(join(dir,'control.json')));
  for(const headers of [{},{'X-Forwarded-For':'192.0.2.2',Authorization:'Bearer '+control.control},{Origin:control.origin,Authorization:'Bearer '+control.control},{'Sec-Fetch-Site':'same-origin',Authorization:'Bearer '+control.control}]){
    const r=await fetch(control.origin+'/command/lead-lease',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify({job,origin,session:'2'.repeat(64)})});
    assert.equal(r.status,403);
  }
  await settings('lead-lease',{job},400);
  for(const env of [{ILSON_AGENT:'synthetic'},{MADANG_REMOTE_WORKER:'1'},{MADANG_AGENT:'agent'},{T3CODE_THREAD_ID:''},{MADANG_URL:'https://other.invalid/mcp'}])
    await cli(doctor,1,env);
  const remote=await promisify(execFile)(process.execPath,[join(import.meta.dirname,'..','madang.mjs'),'status','--root'],{
    env:{...process.env,MADANG_REMOTE_WORKER:'1',MADANG_KEY_FILE:join(root,'missing')},windowsHide:true}).catch(e=>e);
  assert.equal(remote.code,1);
  assert.match(remote.stderr,/Remote workers cannot administer/);
  assert.deepEqual(await leaseList(),[]);
  const results=await Promise.all(Array.from({length:4},()=>cli(doctor)));
  assert(results.every(r=>r.lead.automatic && r.state==='unregistered' && r.lead.label===results[0].lead.label));
  assert.equal((await leaseList()).length,1);
  const opened=await cli(['room','register',job,'--note','Build the parser']);
  assert.deepEqual([opened.existing,opened.project],[false,null]);
  assert.match(opened.hint,/connect the room to a project/);
  assert.equal((await cli(['room','register',job])).existing,true);
  // Its key opens this one room, but it sees which rooms there are, and goes on from an earlier one.
  assert.equal((await cli(['room','register','example/next','--continues',job],0,{T3CODE_THREAD_ID:'synthetic-lead-2'})).continues,job);
  const compactRooms=await cli(['room','list']),fullRooms=await cli(['room','list','--full']);
  for(const result of [compactRooms,fullRooms]) assert(['subject','origin','endpoint'].every(k=>!(k in result)),'never show local broker routing');
  // A broker version may send an explicit negative page flag. --full must distinguish it from absence.
  const withMore = `const fetch0=globalThis.fetch;globalThis.fetch=async (...args)=>{
    const r=await fetch0(...args);if(!r.ok||!String(args[0]).endsWith('/command/dot-worker'))return r;
    return Response.json({...await r.json(),more:false,pageExtension:{count:0}});
  };`;
  const brokerEnv={NODE_OPTIONS:'--import=data:text/javascript;base64,'+Buffer.from(withMore).toString('base64')};
  const explicit=await cli(['room','list','--full'],0,brokerEnv);
  assert.deepEqual([explicit.more,explicit.pageExtension],[false,{count:0}]);
  assert.equal(fullRooms.rooms[0].project,null);
  assert(Object.hasOwn(fullRooms.rooms[0],'createdAt')&&!Object.hasOwn(compactRooms.rooms[0],'createdAt'));
  const {rooms}=compactRooms;
  assert.deepEqual(rooms.map(r=>[r.job,r.state,r.note,r.continues,r.project,r.lead]),[['example/next','open',null,job,undefined,'another'],[job,'open','Build the parser',undefined,undefined,'you']]);
  assert.deepEqual((await cli(['room','list','--state','closed'])).rooms,[]);
  // Another lead in it counts, also for one that holds a key of its own there.
  assert.equal((await cli(['room','list'],0,{T3CODE_THREAD_ID:'synthetic-lead-2'})).rooms.find(r=>r.job===job).lead,'another');
  await cli(['doctor','--job','example/next']);
  assert.equal((await cli(['room','list'])).rooms.find(r=>r.job==='example/next').lead,'another');
  assert.equal((await cli(doctor)).state,'open');
  assert.equal((await cli(doctor)).protocols.dotWorkers,4);
  assert.deepEqual((await cli(['work','summary','--job',job])).runs,[]);
  assert(!existsSync(join(client,'pc-key'))&&!existsSync(join(client,'keys'))&&!existsSync(join(client,'bindings')));
  assert(!readFileSync(join(dir,'lead-trust.json'),'utf8').includes(key));
  await host.stop();
  await cli(doctor,1);
  await boot();
  assert.equal((await cli(doctor)).lead.label,results[0].lead.label);
  await cli(['doctor','--job','example/two']);
  const leases=await leaseList();
  assert.equal(leases.length,2);
  assert.equal(leases[0].subject,leases[1].subject);
  const off=await change(enabled.revision,{enabled:false});
  await cli(doctor,1);
  const on=await change(off.revision,{enabled:true});
  await change(on.revision,{block:leases[0].subject},400);
  assert.equal((await settings('keys-list',{origin})).keys.filter(k=>k.state==='active').length,4);
  await revokeLease(leases.find(l=>l.job===job));
  await cli(doctor,1);
  await cli(['doctor','--job','example/three'],1);
  await host.stop();
  await boot();
  await cli(doctor,1);
  const independent={T3CODE_THREAD_ID:'independent'};
  assert.equal((await cli(doctor,0,independent)).state,'open');
  const agent=await cli(['agent','add','reader','--job',job,'--bind','t3:reader'],0,independent);
  const worker={T3CODE_THREAD_ID:'reader'};
  assert.equal((await cli(['status','--job',job,'--full'],0,worker)).kind,'agent');
  assert.equal((await cli(doctor,1,worker)).error,'lead_required');
  assert.equal((await cli(['agent','remove','--key',agent.keyId,'--job',job],0,independent)).revoked,true);
  const closed=await cli(['room','close',job],0,independent);
  assert.equal(closed.closed,true);
  assert.equal((await cli(['doctor','--job','example/free'],1,worker)).error,'missing_key');
  // A closed room is told as such: no setting on this PC is at fault.
  const shut=await cli(doctor,1,independent);
  assert.deepEqual([shut.ok,shut.error],[false,'room_closed']);
  assert.match(shut.hint,/room register <new job> --continues/);
  assert.equal((await cli(['work','summary','--job',job],1,independent)).error,'room_closed');
  assert(!(await leaseList()).some(row=>row.job===job&&row.state==='active'));

  // An owner can return a manual lead without unbinding the shell. No
  // operation on the automatic path has access to this fixture's root file.
  const ownerFile=join(root,'fixture-owner');
  writeFileSync(ownerFile,key);
  const owner={MADANG_KEY_FILE:ownerFile,MADANG_URL:origin+'/mcp'};
  const manual=async label=>{
    const {keyId}=await cli(['lead','issue','--label',label,'--rooms','harness49/*','--bind','t3:'+label,'--root'],0,owner);
    const file=join(client,'keys',keyId+'.json');
    const session=createHash('sha256').update('t3:'+label).digest('hex');
    const binding=join(client,'bindings',session+'.json');
    return {keyId,file,session,binding,env:{T3CODE_THREAD_ID:label,MADANG_URL:origin+'/mcp'}};
  };
  const next=['doctor','--job','harness52/check'];
  const rejectLease=async(session,extra={})=>{
    const local=JSON.parse(readFileSync(join(dir,'control.json')));
    const res=await fetch(local.origin+'/command/lead-lease',{method:'POST',
      headers:{Authorization:'Bearer '+local.control,'Content-Type':'application/json'},
      body:JSON.stringify({job:next[2],origin,session,...extra})});
    assert.equal(res.status,403);
    assert.deepEqual(await res.json(),{error:'lead_unavailable'});
  };
  const done=await manual('normal');
  const original=readFileSync(done.binding,'utf8');
  await rejectLease(done.session);
  await rejectLease(done.session,{priorKeyId:done.keyId});
  for(const args of [[],['--root','--as','other'],['--root','--rooms',next[2]]]){
    const denied=await promisify(execFile)(process.execPath,[join(import.meta.dirname,'..','madang.mjs'),
      'lead','return','--label','normal',...args],{env:{...process.env,...owner},windowsHide:true}).catch(e=>e);
    assert.equal(denied.code,1);
    assert(existsSync(done.file));
  }
  assert.equal((await cli(next,1,done.env)).error,'outside_scope');
  assert.equal((await cli(['doctor','--job','harness49/relay'],0,done.env)).lead.label,'normal');
  const returned=await cli(['lead','return','--label','normal','--root'],0,owner);
  assert.deepEqual(returned,{keyId:done.keyId,returned:true,removedKeys:[done.keyId]});
  assert(!existsSync(done.file));
  const disabled=await change((await policy()).revision,{enabled:false});
  assert.equal((await cli(next,1,done.env)).error,'missing_key');
  await change(disabled.revision,{enabled:true});
  await rejectLease(done.session);
  await rejectLease(done.session,{priorKeyId:'1234567890abcdef'});
  await rejectLease('a'.repeat(64),{priorKeyId:done.keyId});
  const mixed=join(client,'bindings',createHash('sha256').update('codex:secondary').digest('hex')+'.json');
  saveJSON(mixed,{host:'codex',id:'secondary',keyId:agent.keyId});
  assert.equal((await cli(next,1,{...done.env,CODEX_THREAD_ID:'secondary'})).error,'missing_key');
  for(const extra of [{ILSON_AGENT:'someone'},{MADANG_REMOTE_WORKER:'1'},{MADANG_AGENT:'one'},
    {T3CODE_THREAD_ID:'reader',PASEO_AGENT_ID:'other'},{MADANG_URL:'https://other.invalid/mcp'}])
    await cli(next,1,{...done.env,...extra});
  const concurrent=await Promise.all(Array.from({length:3},()=>cli(next,0,done.env)));
  assert(concurrent.every(r=>r.lead.automatic&&r.lead.label===concurrent[0].lead.label));
  assert.equal((await leaseList()).filter(l=>l.job===next[2]).length,1);
  assert.equal((await cli(['room','register',next[2]],0,done.env)).existing,false);
  assert.equal((await cli(['status','--job',next[2],'--full'],0,done.env)).label,concurrent[0].lead.label);
  assert.equal(readFileSync(done.binding,'utf8'),original);

  const expired=await manual('expiredmanual');
  const past=new Date(Date.now()-60000).toISOString();
  saveJSON(expired.file,{...JSON.parse(readFileSync(expired.file)),expiresAt:past});
  // A local timestamp is insufficient while the server says the key is active.
  assert.equal((await cli(next,1,expired.env)).error,'expired');
  const revoke=async label=>cli(['lead','revoke','--label',label,'--root'],0,owner);
  await host.stop();
  // The server's own clock decides, so the expiry is moved in its store.
  const storage=join(dir,'local','storage');
  let moved=false;
  for(const name of readdirSync(storage,{recursive:true}).filter(n=>n.endsWith('.sqlite'))){
    const db=new DatabaseSync(join(storage,name));
    try {
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='lead_manual'").get())continue;
      for(const table of ['agent_keys','lead_manual'])
        db.prepare('UPDATE '+table+' SET expires_at=? WHERE '+(table==='agent_keys'?'id':'key_id')+'=?').run(Date.parse(past),expired.keyId);
      moved=true;
    }finally{db.close();}
  }
  assert(moved);
  await boot();
  assert((await cli(next,0,expired.env)).lead.automatic);
  assert.equal((await cli(next,0,done.env)).lead.label,concurrent[0].lead.label);
  const security=await manual('security');
  await revoke('security');
  assert.equal((await cli(next,1,security.env)).error,'missing_key');
  await host.stop();
  await boot();
  assert.equal((await cli(next,1,security.env)).error,'missing_key');
  assert.equal((await cli(next,0,done.env)).lead.label,concurrent[0].lead.label);
  assert.deepEqual((await cli(['dot','list','--job',next[2]],0,done.env)).workers,[]);

  // The local server moves to another port, and again: its leads and agents stay who they are and find it there.
  const mover={T3CODE_THREAD_ID:'mover'}, helper={T3CODE_THREAD_ID:'helper'}, moving='example/moving';
  await cli(['room','register',moving],0,mover);
  await cli(['agent','add','helper','--job',moving,'--bind','t3:helper'],0,mover);
  const {label}=(await cli(['doctor','--job',moving],0,mover)).lead;
  writeFileSync(join(client,'url'),origin+'/mcp\n');
  let address=origin;
  for(let i=0;i<2;i++){
    const at=(await settings('local-port',{})).origin;
    assert.notEqual(at,address);
    address=at;
    assert.equal((await settings('lead-policy',{origin:at})).enabled,true);
    assert.equal((await cli(['doctor','--job',moving],0,mover)).lead.label,label);
    assert.equal((await cli(['room','list'],0,mover)).rooms.find(r=>r.job===moving).lead,'you');
    assert.equal((await cli(['status','--job',moving,'--full'],0,helper)).kind,'agent');
  }
});
