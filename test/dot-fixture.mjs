// One Dot in the workers role and one project room of the owner, for tests of how its workers are started. No live provider calls.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {fixture} from './server-fixture.mjs';
import {api,authorizeAt} from './server-client.mjs';
import {historySession} from './history-fixture.mjs';
import {dotCalls,withAccess} from './dot-call-fixture.mjs';
import {manager,takeOver,trustedBrowser} from './trust-fixture.mjs';

export const dot='dot';
const hash=s=>createHash('sha256').update(s).digest('hex');
// events: where it notes the events it takes. Without it none is taken, and Madang goes on trying.
async function receiver(t,events){
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const event=JSON.parse(body);
    if(event.type==='verification')return res.end(JSON.stringify({challenge:event.challenge}));
    events?.push(event);
    res.statusCode=events?200:503;res.end();
  }).listen(0,'127.0.0.1');
  t.after(()=>{server.close();server.closeAllConnections();});
  await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port+'/mail';
}

// A PC with one project and one agent, and the owner's room for it. permit: the owner sets another permission at the PC.
const AGENT={id:'agent',name:'Agent',host:'codex',available:true,fork:true,model:'m',models:['m'],effort:'high',efforts:['high']};
export async function addPc(f,root,web,hostId,project,providers=[AGENT]){
  const token=randomBytes(32).toString('base64url'),name=hostId==='desktop'?'PC':hostId;
  const post=async(path,key,body,status=200)=>{
    const res=await fetch(f.base+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(body)});
    assert.equal(res.status,status,path);
    return res.json();
  };
  await post('/console/admin',root,{op:'host',hostId,name,hash:hash(token)});
  const device=(path,body,status)=>post('/device/v1/'+path,token,body,status);
  const permit=permission=>device('sync',{hostId,catalog:{hostId,name,permission,projects:[project],providers}});
  await permit('read');
  return {hostId,token,device,permit,job:(await web('project',{hostId,projectId:project.id})).job};
}
export async function projectRoom(f,root,project={id:'demo',name:'Demo'},password){
  const {call:web,session}=await historySession(f,password),{job,...pc}=await addPc(f,root,web,'desktop',project);
  return {web,session,job,pc};
}
// What a test does where Madang keeps its data. The server stands still meanwhile.
export async function inStore(f,use,options){
  await f.stop();
  let found;
  const storage=join(f.home,'storage');
  for(const file of readdirSync(storage,{recursive:true}).filter(n=>n.endsWith('.sqlite'))){
    const db=new DatabaseSync(join(storage,file));
    try{if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='dot_agents'").get())found={is:use(db)};}finally{db.close();}
  }
  assert(found);
  await f.start({test:true,...options});
  return found.is;
}
// Later mail of the room that nobody has to do anything about.
export const chatter=(f,job,n)=>inStore(f,db=>{
  const add=db.prepare(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,client_request_id,body_hash,bytes,created_at)
    SELECT 'm'||(seq+1),?,'pc','pc','room','NOTICE','x','chatter'||seq,'h',1,? FROM sqlite_sequence WHERE name='messages'`);
  for(let i=0;i<n;i++)add.run(job,Date.now());
});

// What the page sends for a worker that takes no other along.
export const alone='';

// A Dot in the workers role and one project room of the owner. look: who looks at a result before it counts (dot/look.ts); null leaves it as it comes.
// meta: what ChatGPT adds to a call besides its arguments.
// labels: the Dot labels of the server. also: further Dots of the owner, connected and nothing more. preload: what the server loads first. password: the owner's for the Console.
export async function setup(t,{look:looker='off',events,meta=()=>undefined,labels,also=[],project,preload,password}={}){
  const f=await fixture();
  t.after(()=>f.cleanup());
  f.initDisposable();
  if(labels){
    const file=join(f.home,'settings.json');
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,'utf8')),DOT_LABELS:labels.join(',')}));
  }
  await f.start({test:true,preload});
  const {PC_KEY:root,OWNER_PASSPHRASE:pass}=JSON.parse(readFileSync(join(f.home,'secrets.json')));
  const {send,requestRpc,rpc}=api(f);
  const uri='http://127.0.0.1:9999/cb';
  const {client_id}=(await send('/oauth/register',JSON.stringify({client_name:'test',redirect_uris:[uri],
    token_endpoint_auth_method:'none'}),{'Content-Type':'application/json'})).json();
  // pending: approved, and its key not fetched yet. It gives the function that does so.
  const approve=(label,pending)=>authorizeAt(f.base)(send,client_id,uri,secret,label,undefined,pending);
  let secret=pass;
  const cloud=await approve(dot),clouds={};
  for(const label of also)clouds[label]=await approve(label);
  const result=res=>{
    const {result,error}=res.json();
    if(error)throw Error(error.message);
    if(result.isError)throw Error(result.content[0].text);
    return result.structuredContent;
  };
  const call=withAccess(async(key,name,args)=>result(await requestRpc(key,'tools/call',{name,arguments:args,_meta:meta(name,args)})));
  const admin=(action,args={},key=root)=>call(key,'mail_admin',{action,...args});
  const status=()=>call(root,'mail_status',{});
  const roleRevision=async()=>(await status()).dots.find(d=>d.label===dot).roleRevision;
  if(looker!==null)await admin('dot-look',{dot,look:looker});
  const hook=await receiver(t,events);
  const subscribe=(key,label)=>rpc(key,'events/subscribe',{name:'mail.received',arguments:{to:label},
    delivery:{mode:'webhook',url:hook,secret:'whsec_'+randomBytes(32).toString('base64')}});
  await subscribe(cloud,dot);
  const mail=dotCalls((name,args)=>call(cloud,name,args),dot);
  secret=password??randomBytes(24).toString('base64url');
  const {web,session,job,pc}=await projectRoom(f,root,project,secret);
  const room=()=>web('room?job='+job);
  const target=async()=>(await room()).targets.find(x=>x.id===dot);
  const shown=async id=>(await room()).participants.dotWorkers.find(w=>w.id===id);
  const act=async(op,extra={},status=200)=>{
    const r=await room(),lead=op==='retire' && r.dotTeams.find(t=>t.active && t.lead===extra.worker);
    return web('dot-worker',{op,job,request:randomUUID(),...(op==='retire'&&{expectedEnds:lead?.ends.mark??alone}),...extra},status);
  };
  const spawn=(brief,extra={},status)=>act('spawn',{dot,model:'gpt-6.2-sol',effort:'high',brief,...extra},status);
  const task=(worker,body,status)=>act('send',{worker,body},status);
  const list=(extra={})=>admin('dot-worker-list',{includeRetired:true,includeTurns:true,...extra});
  const get=async worker=>(await list({worker})).workers[0];
  const turn=async worker=>(await list({worker})).operations.find(o=>o.workerId===worker);
  const requests=async()=>(await room()).dotRequests;
  const lease=async(who=hash('lead'),room=job)=>{
    const keyId=randomBytes(12).toString('hex'),token='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
    await admin('lead-lease',{subject:who,job:room,keyId,tokenHash:hash(token)});
    const lead=api(f,{'Madang-Session':who});
    return Object.assign(async(action,extra={})=>result(await lead.requestRpc(token,'tools/call',{name:'mail_admin',
      arguments:{action:'dot-worker-'+action,job:room,request:randomUUID(),...extra}})),
      {tool:async(name,args)=>result(await lead.requestRpc(token,'tools/call',{name,arguments:args}))});
  };
  const control=async worker=>'~agent/'+(await get(worker)).rootId;
  // The one message of a control, as the Dot reads it.
  const look=async worker=>{
    const o=await turn(worker),message=(await mail.read(dot,await control(worker))).messages.find(m=>m.id===o.controlId);
    return {o,message,d:message?.dotAgent};
  };
  const ack=async(worker,body='ACK')=>{
    // It describes a request that it has read.
    const o=body==='ACK'?await turn(worker):(await look(worker)).o;
    return mail.send(await control(worker),{kind:'ACK',replyTo:o.controlId,body,fromLabel:dot,clientRequestId:'ACK-'+o.controlId});
  };
  const report=async(worker,fields,{body='DONE'}={})=>{
    const o=await turn(worker),w=await get(worker);
    return mail.send(await control(worker),{kind:'DONE',strictDone:true,replyTo:o.controlId,body,fromLabel:dot,clientRequestId:'DONE-'+o.controlId,
      agentResult:{v:1,phase:o.kind==='spawn'?'spawn':'dispatch',root:w.rootId,control:o.controlId,worker,...(o.kind!=='spawn'&&{task:o.taskId}),...fields}});
  };
  // The Dot starts or continues the worker as the control says.
  const deliver=async worker=>{
    const {d}=await look(worker);
    await ack(worker);
    await report(worker,d.phase==='spawn'?{path:d.expectedPath,status:'spawned'}:{status:'sent'});
    return d;
  };
  const finish=async(worker,kind='DONE',body='Done.')=>{
    const o=await turn(worker);
    return mail.send(job,{kind,...(kind==='DONE'&&{strictDone:true}),replyTo:o.taskId,fromLabel:worker,clientRequestId:kind+'-'+o.controlId,body});
  };
  const work=async worker=>{const d=await deliver(worker);await finish(worker);return d;};
  const store=(use,options)=>inStore(f,use,options);
  // A device of the owner with its own key. The first one ends the sign-in that web has.
  let security;
  const enroll=async access=>{
    if(!security){const keys=await takeOver(f);security=manager(f.base,f.base,root,keys);}
    const client=trustedBrowser(f);
    await client.call('auth/password',{password:secret});
    const {code}=await client.call('auth/trust',{action:'request',name:'test browser'});
    await security({action:'approve',id:(await security()).requests.find(r=>r.code===code).id,access});
    await client.call('auth/trust',{action:'status'});
    assert.equal((await client.call('session')).access,access);
    return client;
  };
  return {f,uri,root,cloud,clouds,client_id,approve,subscribe,pc,rpc,call,admin,status,roleRevision,mail,web,session,job,room,target,shown,act,spawn,task,list,get,turn,requests,lease,control,
    look,ack,report,deliver,finish,work,store,enroll};
}
