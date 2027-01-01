// Dot status of the configured server: the Host reads mail_status({}) with this
// PC's saved root key and hands the page only labels and counts. The page sends
// an empty request and never picks a server, URL, credential or argument. Each
// test runs in a temporary home with a fake network; nothing leaves this PC.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createHash, createPublicKey, verify} from 'node:crypto';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';

const tmp=mkdtempSync(join(tmpdir(),'madang-dots-'));
const home=join(tmp,'home');
mkdirSync(join(home,'AppData','Roaming'),{recursive:true});
mkdirSync(join(home,'AppData','Local'),{recursive:true});
process.env.USERPROFILE=home;
process.env.HOME=home;
process.env.APPDATA=join(home,'AppData','Roaming');
process.env.LOCALAPPDATA=join(home,'AppData','Local');
assert.equal(homedir(),home);

const {controller} = await import('../host/control.mjs');
const {dotStatusErrors} = await import('../host/owner-rpc.mjs');
const {dotRoleErrors, dotDisconnectErrors} = await import('../host/dots.mjs');
const {ownerKey} = await import('../host/owner-key.mjs');
const {listen}=await import('../host/main.mjs');
const {saveJSON}=await import('../host/platform.mjs');

// The exact strings the page shows, kept here so a change is deliberate.
assert.deepEqual(dotStatusErrors,{
  unavailable:'이 PC에서는 Dot 상태를 확인할 수 없습니다. 주인 계정을 설정한 HTTPS 서버를 저장하세요.',
  changed:'서버 설정이 바뀌었습니다. 화면을 새로 고친 뒤 다시 확인하세요.',
  unreachable:'마당 서버에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.',
  refused:'서버가 요청을 거절했습니다. 연결 권한을 확인하세요.',
  invalid:'Dot 상태 응답을 확인할 수 없습니다. 서버 버전을 확인하세요.',
});

const C='https://owner.invalid', O='https://other.invalid', L='http://localhost:48123';
const key=n=>n.repeat(43);
const SECRET='SECRET-do-not-leak';
// What the Worker answers for root mail_status({}), with the private fields a
// projection must drop: subscription and grant identifiers, delivery details.
const dots=[{label:'dot',connections:1,subscriptions:1,pending:0,dotLook:'new'},{label:'dot1',connections:0,subscriptions:0,pending:2,dotLook:'off'}];
const leaky=(over={})=>({now:'2026-12-17T00:00:00.000Z',principal:'pc',cloudRevoked:false,
  subscriptions:[{id:'sub_'+SECRET,event:'mail.received',args:{to:'dot'},expiresAt:'2026-12-18T00:00:00.000Z',state:'active'}],
  lastDelivery:{state:'failed',status:SECRET,at:'2026-12-17T00:00:00.000Z'},pendingDeliveries:3,
  dots:dots.map(d=>({...d,grantId:'grant_'+SECRET,keyId:SECRET})),...over});
const rpc=(body,init={})=>new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'},...init});
const reply=(id,data)=>rpc({jsonrpc:'2.0',id,result:{content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data}});

// One fake network. Each test sets the /mcp answer; everything else a saved
// server needs during save and startup answers as a healthy server would.
const requests=[];
let mcp=null, syncOk=true;
const network=globalThis.fetch;
globalThis.fetch=async (url,init={})=>{
  const u=new URL(url);
  if (u.hostname==='127.0.0.1') return network(url,init);
  assert.ok([C,O].includes(u.origin),'unexpected request to '+u.origin);
  assert.equal(init.redirect,'error','requests never follow redirects');
  const body=init.body?JSON.parse(init.body):{};
  requests.push({origin:u.origin,path:u.pathname,search:u.search,init,body});
  if (u.pathname==='/mcp') {
    assert.ok(mcp,'unexpected /mcp request');
    return mcp(body,init);
  }
  if (u.pathname==='/console/admin') {
    if (body.op==='owner-state') return Response.json({ok:true,configured:true,owned:true,locked:false});
    if (body.op==='host-status') return Response.json({ok:true,exists:true});
    if (body.op==='security') return Response.json({ok:true,configured:true,locked:true});
  }
  // The real runtime of the local API test gets no server, so it opens no socket.
  if (u.pathname==='/device/v1/sync') return syncOk?Response.json({ok:true,rooms:[],pending:[],cancelled:[]}):Response.json({},{status:503});
  throw new Error('unexpected request '+u.pathname);
};
test.after(()=>{globalThis.fetch=network;rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200});});
const calls=()=>requests.filter(r=>r.path==='/mcp');

const owner=(origin=C,extra={})=>({origin,key:key('k'),token:key('t'),hostId:'pc_000000000001',...extra});
const configOf=s=>({origin:s.origin,token:s.token,hostId:s.hostId,name:'PC',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,
  userProviders:false});
let count=0;
function install(t,records,config) {
  requests.length=0;
  mcp=null;
  syncOk=true;
  const dir=join(tmp,'host'+(++count));
  mkdirSync(dir,{recursive:true});
  saveJSON(join(dir,'servers.json'),records);
  if (config) saveJSON(join(dir,'host.json'),config);
  const services=[];
  const fakeLocal=()=>({async start(){return {origin:L,key:key('l')};},running:()=>true,async stop(){}});
  const begin=async()=>({status:()=>({online:true,active:0,projects:0}),stop:async()=>{},requests:()=>[],refresh:async()=>{},discovered(){}});
  const open=()=>{
    const s=controller(dir,{local:fakeLocal,begin,opener:()=>{}});
    services.push(s);
    return s;
  };
  t.after(()=>Promise.all(services.map(s=>s.stop())));
  return {dir,open};
}
const refused=(promise,message,kind)=>assert.rejects(promise,e=>{
  assert.equal(e.message,message);
  if (kind) assert.equal(e.kind,kind);
  assert.ok(!e.message.includes(SECRET) && !e.message.includes(key('k')));
  return true;
});
// Nothing from the answer or the key is written to the console.
function quiet(t) {
  const lines=[];
  for (const m of ['log','info','warn','error','debug']) t.mock.method(console,m,(...a)=>lines.push(a.map(String).join(' ')));
  return ()=>assert.ok(!lines.some(l=>l.includes(SECRET) || l.includes(key('k'))),'console output leaked');
}

// The mark beside the rows only says whether anything in them changed.
const shown=({mark,...rest},expected)=>{assert.match(mark,/^[0-9a-f]{12}$/);assert.deepEqual(rest,expected);};

test('the local API reads Dot status through the saved root key and returns only labels and counts', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const {dir}=install(t,[s,owner(O,{key:key('o')})],configOf(s));
  syncOk=false;
  mcp=(body,init)=>reply(body.id,leaky());
  const host=await listen(dir);
  t.after(()=>host.stop());
  const link=new URL(host.link());
  let session=new URLSearchParams(link.hash.slice(1)).get('local');
  const api=async(op,body,status=200)=>{
    const r=await network(link.origin+'/local/'+op,{method:op==='status'?'GET':'POST',
      headers:{Origin:link.origin,Authorization:'Bearer '+session,'Content-Type':'application/json'},
      body:op==='status'?undefined:JSON.stringify(body)});
    const json=await r.json();
    assert.equal(r.status,status,op+' '+(json.error || ''));
    return json;
  };
  session=(await api('exchange',{})).session;
  assert.equal((await api('status')).dotStatusAvailable,true);

  const result=await api('dot-status',{});
  shown(result,{origin:C,dots});
  const text=JSON.stringify(result);
  for (const hidden of [SECRET,key('k'),key('o'),key('t'),'sub_','grant','keyId','now','principal','lastDelivery','subscriptions":['])
    assert.ok(!text.includes(hidden),'leaked '+hidden);

  // Exactly one request: the configured origin's /mcp, the saved root key,
  // mail_status with no arguments, no redirects, no cookies, a deadline.
  assert.equal(calls().length,1);
  const [{origin,search,init,body}]=calls();
  assert.equal(origin,C);
  assert.equal(search,'');
  assert.equal(init.method,'POST');
  assert.equal(init.credentials,'omit');
  assert.equal(init.cache,'no-store');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers.Authorization,'Bearer '+key('k'));
  assert.deepEqual(Object.keys(init.headers).sort(),['Accept','Authorization','Content-Type','MCP-Protocol-Version','Mcp-Method','Mcp-Name']);
  const {_meta,...params}=body.params;
  assert.deepEqual({...body,params},{jsonrpc:'2.0',id:body.id,method:'tools/call',params:{name:'mail_status',arguments:{}}});

  // The page cannot choose a server, URL, credential, tool or argument.
  for (const extra of [{origin:O},{origin:C},{url:O+'/mcp'},{key:key('x')},{token:key('x')},{credential:'root'},
    {name:'mail_admin'},{arguments:{job:'x'}},{job:'console/x'},{dot:'dot'},{redirect:'follow'},{headers:{}}]) {
    const failure=await api('dot-status',extra,400);
    assert.equal(failure.error,'지원하지 않는 요청입니다.');
  }
  assert.equal(calls().length,1);
  // An abandoned page must stop the outgoing request through the real HTTP handler.
  const started=Promise.withResolvers(), cancelled=Promise.withResolvers();
  mcp=(_body,init)=>new Promise((_resolve,reject)=>{
    init.signal.addEventListener('abort',()=>{cancelled.resolve();reject(init.signal.reason);},{once:true});
    started.resolve();
  });
  const page=new AbortController();
  const lookup=network(link.origin+'/local/dot-status',{method:'POST',signal:page.signal,
    headers:{Origin:link.origin,Authorization:'Bearer '+session,'Content-Type':'application/json'},body:'{}'});
  await started.promise;
  page.abort();
  await assert.rejects(lookup,{name:'AbortError'});
  await cancelled.promise;
  checkQuiet();
});

test('dot-status is unavailable unless the configured server is this PC\'s saved HTTPS owner server', async t=>{
  const cases=[
    ['no configuration',[owner()],null],
    ['a paired server without a root key',[{...owner(),key:undefined}],configOf(owner())],
    ['a pairing still pending',[owner(C,{pending:Date.now()+60000})],configOf(owner())],
    ['a deployment still provisioning',[owner(C,{provisioning:true})],configOf(owner())],
    ['a short root key',[owner(C,{key:'short'})],configOf(owner())],
    ['a root key with whitespace',[owner(C,{key:key('k')+' \n'})],configOf(owner())],
    ['another PC ID',[owner(C,{hostId:'pc_000000000002'})],configOf(owner())],
    ['missing PC ID',[owner(C,{hostId:undefined})],configOf(owner(C,{hostId:undefined}))],
    ['a saved server for another origin',[owner(O)],configOf(owner())],
    ['a local server',[owner(L,{key:key('l')})],configOf(owner(L))],
    ['a plain HTTP origin',[owner('http://owner.example.org')],configOf(owner('http://owner.example.org'))],
    ['an origin with a path',[owner(C+'/console')],configOf(owner(C+'/console'))],
  ];
  for (const [name,records,config] of cases) {
    const {open}=install(t,records,config);
    const service=open();
    const status=await service.handle('status');
    assert.equal(status.dotStatusAvailable,false,name);
    await refused(service.handle('dot-status',{}),dotStatusErrors.unavailable);
    assert.equal(calls().length,0,name);
  }
});

test('malformed, refused or unsupported answers fail with fixed messages and reveal nothing', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  assert.equal((await service.handle('status')).dotStatusAvailable,true);
  const big='x'.repeat(300000);
  const cases=[
    ['network failure or redirect refused',()=>{throw new TypeError('fetch failed '+SECRET);},'unreachable'],
    ['unauthorized',()=>new Response(SECRET,{status:401}),'refused'],
    ['forbidden',()=>rpc({error:SECRET},{status:403}),'refused'],
    ['redirect status',()=>new Response(null,{status:302,headers:{Location:O+'/mcp'}}),'invalid'],
    ['server error',()=>rpc({error:SECRET},{status:500}),'invalid'],
    ['html page',()=>new Response('<html>'+SECRET,{status:200,headers:{'Content-Type':'text/html'}}),'invalid'],
    ['event stream',()=>new Response('data: '+SECRET,{status:200,headers:{'Content-Type':'text/event-stream'}}),'invalid'],
    ['not JSON',()=>new Response(SECRET,{status:200,headers:{'Content-Type':'application/json'}}),'invalid'],
    ['oversized',b=>reply(b.id,leaky({padding:big})),'invalid'],
    ['oversized by length',b=>new Response(JSON.stringify({jsonrpc:'2.0',id:b.id}),{status:200,
      headers:{'Content-Type':'application/json','Content-Length':'99999999'}}),'invalid'],
    ['JSON-RPC error',b=>rpc({jsonrpc:'2.0',id:b.id,error:{code:-32603,message:SECRET}}),'invalid'],
    ['tool error',b=>rpc({jsonrpc:'2.0',id:b.id,result:{isError:true,content:[{type:'text',text:JSON.stringify({error:SECRET})}]}}),'invalid'],
    ['another id',b=>reply(b.id+1,leaky()),'invalid'],
    ['no jsonrpc version',b=>rpc({id:b.id,result:{structuredContent:leaky()}}),'invalid'],
    ['array result',b=>rpc({jsonrpc:'2.0',id:b.id,result:[]}),'invalid'],
    ['a key principal',b=>reply(b.id,leaky({principal:'local'})),'invalid'],
    ['a lead answer',b=>reply(b.id,{now:'x',principal:'pc',kind:'lead',label:'lead',keyId:SECRET,rooms:[]}),'invalid'],
    ['a cloud answer',b=>reply(b.id,leaky({principal:'cloud'})),'invalid'],
    ['no dots',b=>reply(b.id,leaky({dots:undefined})),'invalid'],
    ['dots not a list',b=>reply(b.id,leaky({dots:{dot:1}})),'invalid'],
    ['too many dots',b=>reply(b.id,leaky({dots:Array.from({length:101},(_,i)=>({label:'d'+i,connections:0,subscriptions:0,pending:0,dotLook:'off'}))})),'invalid'],
    ['reserved label',b=>reply(b.id,leaky({dots:[{...dots[0],label:'pc'}]})),'invalid'],
    ['label with markup',b=>reply(b.id,leaky({dots:[{...dots[0],label:'<b>dot</b>'}]})),'invalid'],
    ['label with control character',b=>reply(b.id,leaky({dots:[{...dots[0],label:'dot\u0007'}]})),'invalid'],
    ['duplicate labels',b=>reply(b.id,leaky({dots:[dots[0],dots[0]]})),'invalid'],
    ['negative count',b=>reply(b.id,leaky({dots:[{...dots[0],connections:-1}]})),'invalid'],
    ['fractional count',b=>reply(b.id,leaky({dots:[{...dots[0],pending:0.5}]})),'invalid'],
    ['text count',b=>reply(b.id,leaky({dots:[{...dots[0],subscriptions:'1'}]})),'invalid'],
    ['missing count',b=>reply(b.id,leaky({dots:[{label:'dot',connections:1,subscriptions:1,dotLook:'off'}]})),'invalid'],
  ];
  for (const [name,answer,error] of cases) {
    mcp=answer;
    await refused(service.handle('dot-status',{}),dotStatusErrors[error] ?? error);
    assert.ok(calls().every(r=>r.origin===C),name);
  }
  // A 429 keeps the shared rate-limit message.
  mcp=()=>new Response(SECRET,{status:429});
  await refused(service.handle('dot-status',{}),'요청이 많습니다. 잠시 후 다시 시도하세요.');
  // The MCP text form of the same answer is accepted, and still projected.
  mcp=b=>rpc({jsonrpc:'2.0',id:b.id,result:{content:[{type:'text',text:JSON.stringify(leaky())}]}});
  shown(await service.handle('dot-status',{}),{origin:C,dots});
  // An empty Dot list is a valid answer.
  mcp=b=>reply(b.id,leaky({dots:[]}));
  shown(await service.handle('dot-status',{}),{origin:C,dots:[]});
  checkQuiet();
});

test('an answer that arrives after a settings change or close is discarded', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  let service=open();
  let release;
  mcp=b=>new Promise(resolve=>{release=()=>resolve(reply(b.id,leaky()));});

  // Saving the settings again replaces the configuration while the read runs;
  // the read is not exclusive, so the save proceeds.
  const late=service.handle('dot-status',{});
  while (!release) await new Promise(r=>setImmediate(r));
  await service.handle('save',{origin:C,name:'Renamed',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,autoStart:false});
  release();
  await refused(late,dotStatusErrors.changed);
  // A fresh read after the change works.
  mcp=b=>reply(b.id,leaky());
  shown(await service.handle('dot-status',{}),{origin:C,dots});

  // The same while the headers have arrived and the body is still coming.
  release=null;
  let headers=false;
  mcp=b=>{
    headers=true;
    return new Response(new ReadableStream({start(c){
      release=()=>{c.enqueue(new TextEncoder().encode(JSON.stringify({jsonrpc:'2.0',id:b.id,result:{structuredContent:leaky()}})));c.close();};
    }}),{status:200,headers:{'Content-Type':'application/json'}});
  };
  const streaming=service.handle('dot-status',{});
  while (!headers || !release) await new Promise(r=>setImmediate(r));
  for (let i=0;i<5;i++) await new Promise(r=>setImmediate(r));
  await service.handle('save',{origin:C,name:'Again',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,autoStart:false});
  release();
  await refused(streaming,dotStatusErrors.changed);

  // Closing the Host while a read waits ends it without an answer.
  release=null;
  mcp=(b,init)=>new Promise((resolve,reject)=>{
    release=()=>resolve(reply(b.id,leaky()));
    init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
  });
  const closing=service.handle('dot-status',{});
  while (!release) await new Promise(r=>setImmediate(r));
  await service.stop();
  await refused(closing,dotStatusErrors.changed);
  service=open();
  assert.equal((await service.handle('status')).dotStatusAvailable,true);
});

test('a read ends when the page goes away and never holds the settings lock', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  let started=false;
  mcp=(b,init)=>new Promise((resolve,reject)=>{
    started=true;
    init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
  });
  const page=new AbortController();
  const pending=service.handle('dot-status',{},page.signal);
  while (!started) await new Promise(r=>setImmediate(r));
  assert.equal(service.busy(),false);
  page.abort();
  await refused(pending,dotStatusErrors.unreachable);
  assert.equal(service.busy(),false);
});

// ---------- Dot roles ----------

const REV='a'.repeat(64), NEXT='b'.repeat(64);
const roled=[{label:'dot',connections:1,subscriptions:1,pending:0,role:'workers',roleRevision:REV,dotLook:'new'},
  {label:'dot1',connections:0,subscriptions:0,pending:2,roleRevision:'d'.repeat(64),dotLook:'new'},{label:'dot2',connections:1,subscriptions:0,pending:0,role:'off',roleRevision:'c'.repeat(64),dotLook:'new'}];
const mcpName=body=>body.params?.name;
// The fake Worker for a change of one Dot: mail_status answers with `now`, mail_admin with `admin`.
const roleServer=({now=roled,admin=a=>({dot:a.dot,role:a.role,roleRevision:NEXT,grantId:'grant_'+SECRET})}={})=>(body,init)=>{
  if (mcpName(body)==='mail_status') return reply(body.id,leaky({dots:now.map(d=>({...d,grantId:'grant_'+SECRET}))}));
  assert.equal(mcpName(body),'mail_admin');
  const answer=admin(body.params.arguments,body,init);
  return answer instanceof Response || answer instanceof Promise ? answer : reply(body.id,answer);
};
const admins=()=>calls().filter(r=>mcpName(r.body)==='mail_admin');
const statuses=()=>calls().filter(r=>mcpName(r.body)==='mail_status');
const change=(over={})=>({origin:C,label:'dot',role:'off',roleRevision:REV,...over});
// A call without its proof, whose key is the one of this PC.
const unsigned=(dir,{name,arguments:{management,...args}})=>{assert.equal(management.key,ownerKey(dir));return {name,arguments:args};};

test('dot-status passes the revision of every Dot, and a role only with one active connection', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  mcp=b=>reply(b.id,leaky({dots:roled.map(d=>({...d,grantId:'grant_'+SECRET,keyId:SECRET}))}));
  const result=await service.handle('dot-status',{});
  shown(result,{origin:C,dots:roled});
  assert.deepEqual(Object.keys(result.dots[0]),['label','connections','subscriptions','pending','role','roleRevision','dotLook']);
  assert.deepEqual(Object.keys(result.dots[1]),['label','connections','subscriptions','pending','roleRevision','dotLook']);
  assert.ok(!JSON.stringify(result).includes(SECRET));
  for (const role of ['workers','off']) {
    mcp=b=>reply(b.id,leaky({dots:[{...roled[0],role}]}));
    assert.equal((await service.handle('dot-status',{})).dots[0].role,role);
  }
  // One whose connection is gone, or of which there are two, is still there to be deleted.
  for (const connections of [0,2]) {
    const row={...roled[0],connections,role:undefined};
    mcp=b=>reply(b.id,leaky({dots:[row]}));
    const [only]=(await service.handle('dot-status',{})).dots;
    assert.deepEqual([only.connections,only.roleRevision,'role' in only],[connections,REV,false]);
  }
  // A locked server says so, and an open page has something to read again then, even where no count has changed.
  const marks=[];
  for (const cloudRevoked of [false,true]) {
    mcp=b=>reply(b.id,leaky({cloudRevoked,dots:[roled[1]]}));
    const {mark,...rest}=await service.handle('dot-status',{});
    marks.push(mark);
    assert.deepEqual(rest,{origin:C,...(cloudRevoked && {locked:true}),dots:[roled[1]]});
  }
  assert.notEqual(marks[0],marks[1]);
  const bad=[
    ['role without revision',{...roled[0],roleRevision:undefined}],
    ['role with no connection',{...roled[0],connections:0}],
    ['role with a pending connection',{...roled[0],pending:1}],
    ['role with two connections',{...roled[0],connections:2}],
    ['unknown role',{...roled[0],role:'admin'}],
    ['unknown look',{...roled[0],dotLook:SECRET}],
    ['no look',{...roled[0],dotLook:undefined}],
    ['null role',{...roled[0],role:null}],
    ['upper-case revision',{...roled[0],roleRevision:'A'.repeat(64)}],
    ['short revision',{...roled[0],roleRevision:'a'.repeat(63)}],
    ['long revision',{...roled[0],roleRevision:'a'.repeat(65)}],
    ['revision as a number',{...roled[0],roleRevision:1}],
  ];
  for (const [name,row] of bad) {
    mcp=b=>reply(b.id,leaky({dots:[row]}));
    await refused(service.handle('dot-status',{}),dotStatusErrors.invalid);
    assert.ok(name);
  }
  checkQuiet();
});

test('dot-role changes one Dot with the root key and tells what the server confirmed', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const {dir}=install(t,[s,owner(O,{key:key('o')})],configOf(s));
  mcp=roleServer();
  const host=await listen(dir);
  t.after(()=>host.stop());
  const link=new URL(host.link());
  let session=new URLSearchParams(link.hash.slice(1)).get('local');
  const api=async(op,body,status=200)=>{
    const r=await network(link.origin+'/local/'+op,{method:'POST',
      headers:{Origin:link.origin,Authorization:'Bearer '+session,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const json=await r.json();
    assert.equal(r.status,status,op+' '+(json.error || ''));
    return json;
  };
  session=(await api('exchange',{})).session;
  requests.length=0;
  assert.deepEqual(await api('dot-role',change()),{origin:C,label:'dot',role:'off',roleRevision:NEXT});
  // One mail_admin to the configured origin. The list is another request: one that fails takes nothing back.
  assert.deepEqual(requests.map(r=>[r.origin,r.path,mcpName(r.body)]),[[C,'/mcp','mail_admin']]);
  const [{init,body}]=admins();
  assert.equal(init.headers.Authorization,'Bearer '+key('k'));
  assert.equal(init.credentials,'omit');
  assert.deepEqual(unsigned(dir,body.params),{name:'mail_admin',arguments:{action:'dot-role',dot:'dot',role:'off',roleRevision:REV}});
  checkQuiet();
});

// The polled status keeps the list it read for the page's own read of it, a moment later.
test('what was read of the Dots before a change is not handed out after it, also when the answer to the change was lost', async t=>{
  const s=owner(),{open}=install(t,[s],configOf(s)),service=open(),now=[{...roled[0],role:'off',roleRevision:NEXT}];
  let clock=Date.now();
  t.mock.method(Date,'now',()=>clock);
  for (const [op,body,done] of [
    ['dot-role',change(),a=>({dot:a.dot,role:a.role,roleRevision:NEXT})],
    ['dot-disconnect',{origin:C,label:'dot',roleRevision:REV},a=>({dot:a.dot,disconnected:true})],
    ['dot-look',{origin:C,dot:'dot',look:'off'},a=>({dot:a.dot,look:a.look})],
    ['dot-revoke-all',{origin:C},()=>({cloudRevoked:true})],
    ['security',{origin:C,action:'lock'}],
  ]) for (const [name,admin] of [['done',done],...(done?[['lost',()=>new Response(SECRET,{status:502})]]:[])]) {
    const run=()=>name==='done'?service.handle(op,body):assert.rejects(service.handle(op,body));
    mcp=roleServer({admin});
    clock+=60000;
    assert.equal((await service.handle('status')).dotCounts.connected,2);
    await run();
    mcp=roleServer({now});
    shown(await service.handle('dot-status',{}),{origin:C,dots:now});
    assert.equal((await service.handle('status')).dotCounts.connected,1,op+' '+name);
    // A poll that has asked before the change is answered after it.
    clock+=60000;
    const poll=Promise.withResolvers(), asked=Promise.withResolvers();
    mcp=(body,init)=>mcpName(body)==='mail_admin'?roleServer({admin})(body,init):(asked.resolve(),poll.promise.then(()=>roleServer()(body,init)));
    const late=service.handle('status');
    await asked.promise;
    await run();
    poll.resolve();
    assert.equal((await late).dotCounts,null,op+' '+name);
    mcp=roleServer({now});
    shown(await service.handle('dot-status',{}),{origin:C,dots:now});
  }
});

test('the change carries a management proof over the exact payload', async t=>{
  const s=owner();
  const {dir,open}=install(t,[s],configOf(s));
  const pub=ownerKey(dir);
  const service=open();
  mcp=roleServer();
  for (const role of ['workers','off']) {
    requests.length=0;
    const before=Date.now();
    await service.handle('dot-role',change({role}));
    assert.ok(requests.every(r=>r.path==='/mcp'));
    assert.equal(admins().length,1);
    const args=admins()[0].body.params.arguments;
    assert.deepEqual(Object.keys(args),['action','dot','role','roleRevision','management']);
    assert.deepEqual(Object.keys(args.management),['key','time','nonce','signature']);
    const {key:k,time,nonce,signature}=args.management;
    assert.equal(k,pub);
    assert.ok(time>=before && time<=Date.now());
    assert.match(nonce,/^[A-Za-z0-9_-]{43}$/);
    assert.match(signature,/^[A-Za-z0-9_-]{86}$/);
    const publicKey=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:k},format:'jwk'});
    const signed=JSON.stringify([C,time,nonce,{op:'dot-role',dot:'dot',role,roleRevision:REV}]);
    assert.ok(verify(null,Buffer.from(signed),publicKey,Buffer.from(signature,'base64url')));
    // Any other property order or value does not verify.
    for (const other of [[C,time,nonce,{dot:'dot',op:'dot-role',role,roleRevision:REV}],
      [O,time,nonce,{op:'dot-role',dot:'dot',role,roleRevision:REV}],[C,time,nonce,{op:'dot-role',dot:'dot1',role,roleRevision:REV}]])
      assert.ok(!verify(null,Buffer.from(JSON.stringify(other)),publicKey,Buffer.from(signature,'base64url')));
  }
});

test('who looks at a result before it counts is read and changed for the owner', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open(),op='dot-look',read={origin:C,dot:'dot'};
  let kept='new',admin;
  const works=b=>{
    const {dot,look}=b.params.arguments;
    if(look!==undefined)kept=look;
    return reply(b.id,{dot,look:kept,secret:SECRET});
  };
  admin=works;
  mcp=b=>mcpName(b)==='mail_status'?reply(b.id,leaky({dots:[{...dots[0],dotLook:kept},dots[1]]})):admin(b);
  assert.deepEqual((await service.handle('dot-status',{})).dots.map(d=>d.dotLook),['new','off'],'the list of Dots carries it');
  requests.length=0;
  assert.deepEqual(await service.handle(op,read),{ok:true,dot:'dot',look:'new'});
  assert.deepEqual(admins().map(r=>r.body.params.arguments),[{action:op,dot:'dot'}],'reading needs no proof');
  requests.length=0;
  assert.deepEqual(await service.handle(op,{...read,look:'off'}),{ok:true,dot:'dot',look:'off'});
  const {management,...args}=admins()[0].body.params.arguments;
  assert.deepEqual([admins().length,args],[1,{action:op,dot:'dot',look:'off'}]);
  const publicKey=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:management.key},format:'jwk'});
  assert.ok(verify(null,Buffer.from(JSON.stringify([C,management.time,management.nonce,{op,dot:'dot',look:'off'}])),publicKey,Buffer.from(management.signature,'base64url')));
  assert.equal((await service.handle('dot-status',{})).dots[0].dotLook,'off','the next list has it');
  requests.length=0;
  for(const bad of [{...read,look:'no'},{...read,look:true},{...read,look:null},{origin:C,look:'again'},{...read,mode:'direct'}])await assert.rejects(service.handle(op,bad),undefined,JSON.stringify(bad));
  assert.equal(admins().length,0);
  admin=b=>reply(b.id,{dot:'dot',look:SECRET});
  await refused(service.handle(op,{...read,look:'until'}),dotStatusErrors.invalid,'invalid');
});

test('dot-role takes exactly origin, label, role and revision for the current owner server', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  mcp=roleServer();
  const bad=[undefined,null,{},change({role:'legacy'}),change({role:'admin'}),change({role:'SESSIONS'}),
    ...['ilson','shell','review','unset'].map(role=>change({role})),
    change({roleRevision:'A'.repeat(64)}),change({roleRevision:'a'.repeat(63)}),change({roleRevision:undefined}),
    change({label:'pc'}),change({label:'<b>dot</b>'}),change({label:undefined}),change({origin:undefined}),change({origin:1}),
    {...change(),key:key('x')},{...change(),management:{}},{...change(),dot:'dot'},{...change(),action:'dot-role'},{...change(),url:O+'/mcp'}];
  for (const body of bad) await refused(service.handle('dot-role',body),dotRoleErrors.request);
  // Another, a differently written or a stale origin is a changed server.
  for (const origin of [O,C+'/',C.toUpperCase(),'https://owner.invalid:443/x'])
    await refused(service.handle('dot-role',change({origin})),dotRoleErrors.changed);
  assert.equal(calls().length,0);
  // Without an owner server there is nothing to change.
  for (const [records,config] of [[[owner()],null],[[{...owner(),key:undefined}],configOf(owner())],
    [[owner(L,{key:key('l')})],configOf(owner(L))]]) {
    const {open:other}=install(t,records,config);
    await refused(other().handle('dot-role',change({origin:config?.origin ?? C})),dotRoleErrors.unavailable);
    assert.equal(calls().length,0);
  }
});

test('a refused, failed or doubtful change is reported once and never resent', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  const cases=[
    ['tool refusal (a stale revision)',(a,b)=>rpc({jsonrpc:'2.0',id:b.id,result:{isError:true,content:[{type:'text',text:JSON.stringify({error:SECRET})}]}}),'rejected'],
    ['unauthorized',()=>new Response(SECRET,{status:401}),'refused'],
    ['forbidden',()=>new Response(SECRET,{status:403}),'refused'],
    ['network failure',()=>{throw new TypeError(SECRET);},'unreachable'],
    ['server error',()=>rpc({error:SECRET},{status:500}),'invalid'],
    ['JSON-RPC error',(a,b)=>rpc({jsonrpc:'2.0',id:b.id,error:{code:-32603,message:SECRET}}),'invalid'],
    ['html',()=>new Response(SECRET,{status:200,headers:{'Content-Type':'text/html'}}),'invalid'],
    ['another Dot',a=>({dot:'dot1',role:a.role,roleRevision:NEXT}),'invalid'],
    ['another role',()=>({dot:'dot',role:'workers',roleRevision:NEXT}),'invalid'],
    ['bad revision',a=>({dot:a.dot,role:a.role,roleRevision:'x'}),'invalid'],
    ['no revision',a=>({dot:a.dot,role:a.role}),'invalid'],
  ];
  for (const [name,admin,error] of cases) {
    requests.length=0;
    mcp=roleServer({admin});
    await refused(service.handle('dot-role',change()),dotRoleErrors[error],error);
    assert.equal(admins().length,1,name);
    assert.equal(statuses().length,0,name);
    assert.equal(service.busy(),false,name);
  }
  // 429: the shared rate-limit message.
  mcp=roleServer({admin:()=>new Response(SECRET,{status:429})});
  await refused(service.handle('dot-role',change()),'요청이 많습니다. 잠시 후 다시 시도하세요.');
  checkQuiet();
});

test('a second change while one is running is refused, and a close discards the answer', async t=>{
  const s=owner();
  const {dir,open}=install(t,[s],configOf(s));
  let service=open();
  let release;
  mcp=roleServer({admin:(a,body,init)=>new Promise((resolve,reject)=>{
    release=()=>resolve(reply(body.id,{dot:a.dot,role:a.role,roleRevision:NEXT}));
    init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
  })});
  const first=service.handle('dot-role',change());
  while (!release) await new Promise(r=>setImmediate(r));
  assert.equal(service.busy(),true);
  await assert.rejects(service.handle('dot-role',change({role:'workers'})),{message:'진행 중인 설정이 끝난 뒤 다시 시도하세요.'});
  await assert.rejects(service.handle('save',{origin:C,name:'X',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,autoStart:false}),
    {message:'진행 중인 설정이 끝난 뒤 다시 시도하세요.'});
  // Reads still run meanwhile.
  assert.equal((await service.handle('status')).dotStatusAvailable,true);
  release();
  assert.equal((await first).roleRevision,NEXT);
  assert.equal(admins().length,1);
  assert.equal(service.busy(),false);

  // Closing the Host while the change waits ends it as a changed server.
  release=null;
  requests.length=0;
  const closing=service.handle('dot-role',change());
  while (!release) await new Promise(r=>setImmediate(r));
  await service.stop();
  await refused(closing,dotRoleErrors.changed);
  assert.equal(admins().length,1);
  assert.equal(statuses().length,0);
  service=open();
});

// ---------- deleting a Dot ----------

assert.deepEqual(dotDisconnectErrors,{
  ...dotStatusErrors,
  request:'지원하지 않는 요청입니다.',
  stale:'Dot 연결이나 역할이 바뀌었습니다. 상태를 새로 고친 뒤 다시 확인하세요.',
  forbidden:'서버가 Dot 연결 삭제를 거절했습니다. 주인 PC 보안 키를 확인하세요.',
  rejected:'Dot 연결을 삭제하지 못했습니다. 상태를 새로 고친 뒤 다시 시도하세요.',
  partial:'Dot 연결 삭제가 일부만 처리됐을 수 있습니다. 상태를 새로 고쳐 확인하세요.',
});

const disconnectServer=({admin=a=>({dot:a.dot,disconnected:true,grantId:'grant_'+SECRET})}={})=>roleServer({admin:(a,...rest)=>{
  assert.equal(a.action,'dot-disconnect','never another admin action');
  return admin(a,...rest);
}});
const unplug=(over={})=>({origin:C,label:'dot',roleRevision:REV,...over});
const toolError=(code,message=SECRET)=>(a,b)=>rpc({jsonrpc:'2.0',id:b.id,result:{isError:true,
  content:[{type:'text',text:JSON.stringify({error:message,code})}]}});
const noRevoke=()=>assert.ok(admins().every(r=>r.body.params.arguments.action==='dot-disconnect'),'no revoke-dot or revoke-cloud');

test('dot-disconnect deletes one Dot with the root key and tells what the server confirmed', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const {dir}=install(t,[s,owner(O,{key:key('o')})],configOf(s));
  mcp=disconnectServer();
  const host=await listen(dir);
  t.after(()=>host.stop());
  const link=new URL(host.link());
  let session=new URLSearchParams(link.hash.slice(1)).get('local');
  const api=async(op,body,status=200)=>{
    const r=await network(link.origin+'/local/'+op,{method:'POST',
      headers:{Origin:link.origin,Authorization:'Bearer '+session,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const json=await r.json();
    assert.equal(r.status,status,op+' '+(json.error || ''));
    return json;
  };
  session=(await api('exchange',{})).session;
  requests.length=0;
  assert.deepEqual(await api('dot-disconnect',unplug()),{origin:C,label:'dot',disconnected:true});
  assert.deepEqual(requests.map(r=>[r.origin,r.path,mcpName(r.body)]),[[C,'/mcp','mail_admin']]);
  const [{init,body}]=admins();
  assert.equal(init.headers.Authorization,'Bearer '+key('k'));
  assert.equal(init.credentials,'omit');
  assert.deepEqual(unsigned(dir,body.params),{name:'mail_admin',arguments:{action:'dot-disconnect',dot:'dot',roleRevision:REV}});
  // A malformed request through the real handler.
  const failure=await api('dot-disconnect',{...unplug(),role:'off'},400);
  assert.equal(failure.error,dotDisconnectErrors.request);
  checkQuiet();
});

test('the disconnect carries a management proof over the exact payload', async t=>{
  const s=owner();
  const {dir,open}=install(t,[s],configOf(s));
  const pub=ownerKey(dir);
  const service=open();
  mcp=disconnectServer();
  await service.handle('status');
  requests.length=0;
  const before=Date.now();
  await service.handle('dot-disconnect',unplug());
  assert.ok(requests.every(r=>r.path==='/mcp'));
  assert.equal(admins().length,1);
  const args=admins()[0].body.params.arguments;
  assert.deepEqual(Object.keys(args),['action','dot','roleRevision','management']);
  assert.deepEqual(Object.keys(args.management),['key','time','nonce','signature']);
  const {key:k,time,nonce,signature}=args.management;
  assert.equal(k,pub);
  assert.ok(time>=before && time<=Date.now());
  const publicKey=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:k},format:'jwk'});
  const sig=Buffer.from(signature,'base64url');
  assert.ok(verify(null,Buffer.from(JSON.stringify([C,time,nonce,{op:'dot-disconnect',dot:'dot',roleRevision:REV}])),publicKey,sig));
  for (const other of [[C,time,nonce,{dot:'dot',op:'dot-disconnect',roleRevision:REV}],
    [C,time,nonce,{op:'dot-role',dot:'dot',roleRevision:REV}],[O,time,nonce,{op:'dot-disconnect',dot:'dot',roleRevision:REV}],
    [C,time,nonce,{op:'dot-disconnect',dot:'dot1',roleRevision:REV}],[C,time,nonce,{op:'dot-disconnect',dot:'dot',roleRevision:NEXT}]])
    assert.ok(!verify(null,Buffer.from(JSON.stringify(other)),publicKey,sig));
});

test('dot-disconnect takes exactly origin, label and revision for the current owner server', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  mcp=disconnectServer();
  const bad=[undefined,null,{},unplug({roleRevision:'A'.repeat(64)}),unplug({roleRevision:'a'.repeat(63)}),unplug({roleRevision:undefined}),
    unplug({label:'pc'}),unplug({label:'<b>dot</b>'}),unplug({label:undefined}),unplug({origin:undefined}),unplug({origin:1}),
    {...unplug(),role:'off'},{...unplug(),key:key('x')},{...unplug(),management:{}},{...unplug(),dot:'dot'},
    {...unplug(),action:'revoke-dot'},{...unplug(),all:true},{...unplug(),url:O+'/mcp'}];
  for (const body of bad) await refused(service.handle('dot-disconnect',body),dotDisconnectErrors.request);
  for (const origin of [O,C+'/',C.toUpperCase(),'https://owner.invalid:443/x'])
    await refused(service.handle('dot-disconnect',unplug({origin})),dotDisconnectErrors.changed);
  assert.equal(calls().length,0);
  for (const [records,config] of [[[owner()],null],[[{...owner(),key:undefined}],configOf(owner())],
    [[owner(L,{key:key('l')})],configOf(owner(L))],[[owner(C,{provisioning:true})],configOf(owner())]]) {
    const {open:other}=install(t,records,config);
    await refused(other().handle('dot-disconnect',unplug({origin:config?.origin ?? C})),dotDisconnectErrors.unavailable);
    assert.equal(calls().length,0);
  }
});

test('a stale, refused, partial or doubtful disconnect is reported once and never resent or widened', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  const cases=[
    ['stale revision or connection',toolError(-32009),'stale'],
    ['forbidden',toolError(-32012),'forbidden'],
    ['partly done',toolError(-32603),'partial'],
    ['bad arguments',toolError(-32602),'rejected'],
    ['unknown code',toolError(-1),'rejected'],
    ['text code',toolError('-32009'),'rejected'],
    ['inherited name as code',toolError('constructor'),'rejected'],
    ['a tool error in plain text',(a,b)=>rpc({jsonrpc:'2.0',id:b.id,result:{isError:true,content:[{type:'text',text:'MCP error -32602: '+SECRET}]}}),'rejected'],
    ['unauthorized',()=>new Response(SECRET,{status:401}),'refused'],
    ['forbidden status',()=>new Response(SECRET,{status:403}),'refused'],
    ['network failure',()=>{throw new TypeError(SECRET);},'unreachable'],
    ['server error',()=>rpc({error:SECRET},{status:500}),'invalid'],
    ['JSON-RPC error',(a,b)=>rpc({jsonrpc:'2.0',id:b.id,error:{code:-32009,message:SECRET}}),'invalid'],
    ['html',()=>new Response(SECRET,{status:200,headers:{'Content-Type':'text/html'}}),'invalid'],
    ['another Dot',()=>({dot:'dot1',disconnected:true}),'invalid'],
    ['not disconnected',a=>({dot:a.dot,disconnected:false}),'invalid'],
    ['disconnected as text',a=>({dot:a.dot,disconnected:'true'}),'invalid'],
    ['no flag',a=>({dot:a.dot}),'invalid'],
    ['empty answer',()=>({}),'invalid'],
  ];
  for (const [name,admin,error] of cases) {
    requests.length=0;
    mcp=disconnectServer({admin});
    await refused(service.handle('dot-disconnect',unplug()),dotDisconnectErrors[error],error);
    assert.equal(admins().length,1,name);
    assert.equal(statuses().length,0,name);
    noRevoke();
    assert.equal(service.busy(),false,name);
  }
  mcp=disconnectServer({admin:()=>new Response(SECRET,{status:429})});
  await refused(service.handle('dot-disconnect',unplug()),'요청이 많습니다. 잠시 후 다시 시도하세요.');
  // Role changes keep their single generic tool message.
  mcp=roleServer({admin:toolError(-32009)});
  await refused(service.handle('dot-role',change()),dotRoleErrors.rejected);
  checkQuiet();
});

test('a disconnect holds the settings lock, and a close discards its answer', async t=>{
  const s=owner();
  const {dir,open}=install(t,[s],configOf(s));
  let service=open();
  let release;
  mcp=disconnectServer({admin:(a,body,init)=>new Promise((resolve,reject)=>{
    release=()=>resolve(reply(body.id,{dot:a.dot,disconnected:true}));
    init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
  })});
  const first=service.handle('dot-disconnect',unplug());
  while (!release) await new Promise(r=>setImmediate(r));
  assert.equal(service.busy(),true);
  for (const [op,body] of [['dot-disconnect',unplug()],['dot-role',change()]])
    await assert.rejects(service.handle(op,body),{message:'진행 중인 설정이 끝난 뒤 다시 시도하세요.'});
  assert.equal((await service.handle('status')).dotStatusAvailable,true);
  release();
  assert.deepEqual(await first,{origin:C,label:'dot',disconnected:true});
  assert.equal(admins().length,1);
  assert.equal(service.busy(),false);

  release=null;
  requests.length=0;
  const closing=service.handle('dot-disconnect',unplug());
  while (!release) await new Promise(r=>setImmediate(r));
  await service.stop();
  await refused(closing,dotDisconnectErrors.changed);
  assert.equal(admins().length,1);
  assert.equal(statuses().length,0);
  service=open();
});

test('a Dot that does not answer is passed on with its row, and changes the mark an open page looks at', async t=>{
  const s=owner(),{open}=install(t,[s],configOf(s)),service=open();
  const note={state:'silent',since:'2026-12-27T14:03:35.000Z',waiting:2};
  let now=Date.now(),row={};
  t.mock.method(Date,'now',()=>now);
  mcp=b=>reply(b.id,answerOf({dots:[{...countedDots[0],...row}]}));
  const read=async value=>{
    row=value===undefined?{}:{note:value};
    now+=31000;
    const {mark}=(await service.handle('status')).dotCounts,answer=await service.handle('dot-status',{});
    assert.equal(answer.mark,mark);
    return [mark,answer.dots[0].note];
  };
  const [usual,none]=await read();
  assert.equal(none,undefined);
  const [silent,passed]=await read({...note,sign:'m12',extra:SECRET});
  assert.deepEqual(passed,note,'only what the page shows');
  assert.notEqual(silent,usual);
  assert.equal((await read(note))[0],silent,'the same again changes nothing');
  assert.notEqual((await read({...note,state:'back'}))[0],silent);
  // One that cannot be read is no reason to hide the Dot.
  for(const bad of [{...note,state:SECRET},{...note,since:null},{...note,waiting:-1},'silent'])assert.deepEqual(await read(bad),[usual,undefined]);
});

// ----- How many Dots are connected: dotCounts in 'status' -----
// It comes from the ~30s capability read of mail_status({}) that 'status' already makes. Unknown is null.
const countedDots=[{label:'dot',connections:1,subscriptions:1,pending:0,role:'workers',roleRevision:REV},
  {label:'dot1',connections:2,subscriptions:0,pending:0},
  {label:'dot2',connections:1,subscriptions:0,pending:0,role:'off',roleRevision:NEXT},
  {label:'dot3',connections:0,subscriptions:0,pending:1}].map(d=>({...d,dotLook:'off'}));
const answerOf=(over={})=>leaky({dots:countedDots.map(d=>({...d,grantId:'grant_'+SECRET})),...over});

test('status counts the connected Dots from the cached capability read', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  mcp=b=>reply(b.id,answerOf());
  const before=Date.now();
  const status=await service.handle('status');
  const {checkedAt,mark,...counts}=status.dotCounts;
  // connected: Dots with a live connection; enabled: exactly one connection and role workers.
  assert.deepEqual(counts,{connected:3,enabled:1});
  assert.ok(Date.parse(checkedAt)>=before && Date.parse(checkedAt)<=Date.now());
  const text=JSON.stringify(status);
  for (const hidden of [SECRET,'grant']) assert.ok(!text.includes(hidden),'leaked '+hidden);
  assert.deepEqual(calls().map(({body:{params:{_meta,...params}}})=>params),[{name:'mail_status',arguments:{}}]);

  // Polling within the cache window sends nothing and repeats the same counts.
  for (let i=0;i<3;i++) assert.deepEqual((await service.handle('status')).dotCounts,status.dotCounts);
  assert.equal(calls().length,1);
  // The answer for the cards carries the same mark, so an open page has nothing to read again.
  assert.equal((await service.handle('dot-status',{})).mark,mark);
  assert.equal(calls().length,1);

  // Once the cache expires the next status reads again; a failed read is unknown, never the old counts.
  const now=Date.now();
  t.mock.method(Date,'now',()=>now+31000);
  mcp=()=>{throw new TypeError('offline '+SECRET);};
  assert.equal((await service.handle('status')).dotCounts,null);
  assert.equal(calls().length,2);
  // No Dot connected at all is a real zero.
  mcp=b=>reply(b.id,leaky({dots:[{label:'dot',connections:0,subscriptions:0,pending:0,dotLook:'off'}]}));
  const {mark:other,...zero}=(await service.handle('status')).dotCounts;
  assert.deepEqual(zero,{connected:0,enabled:0,checkedAt:new Date(now+31000).toISOString()});
  assert.notEqual(other,mark,'a change in the rows changes the mark');
  checkQuiet();
});

test('a malformed, refused or foreign answer makes the counts unknown', async t=>{
  const checkQuiet=quiet(t);
  const s=owner();
  const cases=[
    ['duplicate Dot labels',b=>reply(b.id,answerOf({dots:[countedDots[1],countedDots[1]]}))],
    ['a role on a Dot with two connections',b=>reply(b.id,answerOf({dots:[{...countedDots[1],role:'workers',roleRevision:REV}]}))],
    ['an agent key answer',b=>reply(b.id,{principal:'pc',kind:'agent',label:'x'})],
    ['a Dot answer',b=>reply(b.id,answerOf({principal:'cloud'}))],
    ['no dots',b=>reply(b.id,answerOf({dots:undefined}))],
    ['refused',()=>new Response(SECRET,{status:403})],
    ['tool error',b=>rpc({jsonrpc:'2.0',id:b.id,result:{isError:true,content:[{type:'text',text:SECRET}]}})],
    ['not JSON',()=>new Response(SECRET,{status:200,headers:{'Content-Type':'application/json'}})],
    ['unreachable',()=>{throw new TypeError('fetch failed '+SECRET);}],
  ];
  for (const [name,answer] of cases) {
    const {open}=install(t,[s],configOf(s));
    mcp=answer;
    const status=await open().handle('status');
    assert.equal(status.dotCounts,null,name);
    assert.ok(!JSON.stringify(status).includes(SECRET),name);
    assert.equal(calls().length,1,name);
  }
  checkQuiet();
});

test('no counts and no request without this PC\'s saved owner server', async t=>{
  for (const [name,records,config] of [
    ['no configuration',[owner()],null],
    ['a paired server without a root key',[{...owner(),key:undefined}],configOf(owner())],
    ['a pairing still pending',[owner(C,{pending:Date.now()+60000})],configOf(owner())],
    ['another PC ID',[owner(C,{hostId:'pc_000000000002'})],configOf(owner())],
    ['a saved server for another origin',[owner(O)],configOf(owner())],
  ]) {
    const {open}=install(t,records,config);
    mcp=b=>reply(b.id,answerOf());
    assert.equal((await open().handle('status')).dotCounts,null,name);
    assert.equal(calls().length,0,name);
  }
});

test('one missed answer keeps what the server can do, and null means it was never asked', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  const fail=()=>{throw new TypeError('offline');};
  mcp=fail;
  // Never answered: not known.
  assert.equal((await service.handle('status')).dotWorkersAvailable,null);
  mcp=b=>reply(b.id,answerOf());
  assert.equal((await service.handle('status')).dotWorkersAvailable,true);
  const now=Date.now();
  t.mock.method(Date,'now',()=>now+31000);
  mcp=fail;
  const missed=await service.handle('status');
  assert.equal(missed.dotWorkersAvailable,true);
  // The state itself is not kept: what is running is unknown until the next answer.
  assert.equal(missed.dotCounts,null);
});

test('the counts follow the server identity: a late answer after a change, a failed refresh and a close are unknown', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  let service=open();
  const base=Date.now();
  // An answer that lands after a settings change is dropped, not cached.
  let release;
  mcp=b=>new Promise(resolve=>{release=()=>resolve(reply(b.id,answerOf()));});
  const late=service.handle('status');
  while (!release) await new Promise(r=>setImmediate(r));
  await service.handle('save',{origin:C,name:'Renamed',roots:[],providers:[],permission:'read',pcWorkspace:false,discoverGit:false,autoStart:false});
  release();
  assert.equal((await late).dotCounts,null);
  assert.equal(calls().length,1);
  mcp=b=>reply(b.id,answerOf());
  const fresh=(await service.handle('status')).dotCounts;
  assert.deepEqual([fresh.connected,fresh.enabled],[3,1]);
  assert.equal(calls().length,2);
  // A Dot status read past the short reuse window refreshes the counts from that same answer.
  const now=base;
  t.mock.method(Date,'now',()=>now+5000);
  mcp=b=>reply(b.id,answerOf({dots:[countedDots[0]]}));
  await service.handle('dot-status',{});
  assert.equal(calls().length,3);
  const refreshed=(await service.handle('status')).dotCounts;
  assert.deepEqual([refreshed.connected,refreshed.enabled,refreshed.checkedAt],[1,1,new Date(now+5000).toISOString()]);
  assert.equal(calls().length,3);
  // A refresh that fails leaves the counts unknown until the next capability read.
  mcp=()=>new Response(SECRET,{status:401});
  await refused(service.handle('dot-status',{}),dotStatusErrors.refused);
  assert.equal(calls().length,4);
  assert.equal((await service.handle('status')).dotCounts,null);
  assert.equal(calls().length,4);
  // A closed Host reports nothing.
  await service.stop();
  assert.equal((await service.handle('status')).dotCounts,null);
  assert.equal(calls().length,4);
  service=open();
});

// Whether a lost answer may stand for work the server already did is decided in the lead's Host broker
// (error.uncertain, which the CLI reads as outcome_unknown). Every way an answer can fail, with what it must conclude. 'refused' means the request surely did nothing.
const TOOL=(error,code)=>b=>rpc({jsonrpc:'2.0',id:b.id,result:{isError:true,content:[{type:'text',text:JSON.stringify({error,code})}]}});
const FAILURES=[
  ['no connection',()=>{throw new TypeError('offline');},'uncertain'],
  ['a gateway error',()=>new Response('x',{status:502}),'uncertain'],
  ['a page instead of JSON',()=>new Response('<html>',{status:200,headers:{'Content-Type':'text/html'}}),'uncertain'],
  ['broken JSON',()=>new Response('{',{status:200,headers:{'Content-Type':'application/json'}}),'uncertain'],
  ['an answer over the limit',()=>new Response('x',{status:200,headers:{'Content-Type':'application/json','Content-Length':'9999999'}}),'uncertain'],
  ['the answer to another request',b=>reply(b.id+1,{ok:true}),'uncertain'],
  ['a protocol error',b=>rpc({jsonrpc:'2.0',id:b.id,error:{code:-32603,message:SECRET}}),'uncertain'],
  ['a tool error without a code',b=>rpc({jsonrpc:'2.0',id:b.id,result:{isError:true,content:[{type:'text',text:SECRET}]}}),'uncertain'],
  ['a refused key',()=>new Response('{}',{status:401}),'refused'],
  ['a forbidden key',()=>new Response('{}',{status:403}),'refused'],
  ['too many requests',()=>new Response('{}',{status:429}),'refused'],
  ['a refusal with a code',TOOL('worker_busy',-32009),'answer'],
];
test('the lead broker calls an outcome unknown for a lost answer only', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open();
  const leases=b=>reply(b.id,{leases:[]});
  mcp=leases;
  const {revision}=await service.handle('lead-policy',{origin:C});
  await service.handle('lead-policy',{origin:C,revision,enabled:true});
  const retire={origin:C,session:'a'.repeat(64),action:'dot-worker-retire',payload:{job:'console/web',worker:'dw'+'a'.repeat(24),request:'r1'}};
  for(const [name,answer,want] of FAILURES){
    mcp=answer;
    const got=await service.dotWorker(retire).then(r=>r.ok===false?'answer':'done',e=>e.uncertain===true?'uncertain':'refused');
    assert.equal(got,want,name);
  }
  // The same request with a proper answer goes through.
  mcp=b=>reply(b.id,{workers:[]});
  assert.equal((await service.dotWorker(retire)).ok,true);
});

test('a busy server is told to the CLI as that, not as a lead without access', async t=>{
  const s=owner(),{dir}=install(t,[s],configOf(s));
  syncOk=false;
  const host=await listen(dir);
  t.after(()=>host.stop());
  const revision=createHash('sha256').update(JSON.stringify([C,configOf(s).hostId])).digest('hex');
  saveJSON(join(dir,'lead-trust.json'),{origin:C,owner:revision,revision,enabled:true});
  mcp=()=>new Response('{}',{status:429});
  const {origin,control}=JSON.parse(readFileSync(join(dir,'control.json'),'utf8'));
  for(const [command,fields] of [['dot-worker',{action:'dot-worker-list',payload:{}}],['lead-lease',{job:'console/web'}]]){
    const r=await network(origin+'/command/'+command,{method:'POST',headers:{Authorization:'Bearer '+control,'Content-Type':'application/json'},
      body:JSON.stringify({origin:C,session:'a'.repeat(64),...fields})});
    assert.deepEqual([r.status,await r.json()],[429,{error:'server_busy'}],command);
  }
});

test('the list of workers carries the reason of a Dot that declined and how many end with a lead, and nothing the page does not know', async t=>{
  const s=owner();
  const {open}=install(t,[s],configOf(s));
  const service=open(),id='dw'+'a'.repeat(24);
  const row={id,rootId:'dr'+'b'.repeat(24),dot:'dot',job:'console/web',alias:'terra1',path:'/root/terra1_'+'a'.repeat(24),
    model:{requested:'gpt-6.2-sol'},effort:{requested:'high'},state:'idle',attention:null,
    attentionMessageId:null,activeTaskId:null,activeOpId:'op-1',runtimeStatus:null,lastSeenAt:null,createdAt:'2026-12-17T00:00:00.000Z',retiredAt:null,retireReason:null,controlledBy:'owner'};
  mcp=b=>reply(b.id,{workers:[{...row,declineReason:'Not now.',dotThread:SECRET},{...row,declineReason:'x'.repeat(301)},
    {...row,ends:{workers:2,busy:1,mark:'a1',task:SECRET}},{...row,ends:SECRET}]});
  assert.deepEqual(await service.handle('dot-workers',{origin:C}),{ok:true,origin:C,workers:[{...row,declineReason:'Not now.'},{...row,declineReason:null},
    {...row,ends:{workers:2,busy:1,mark:'a1'}},{...row,ends:undefined}]});
  assert.deepEqual(calls()[0].body.params.arguments,{action:'dot-worker-list',allControllers:true,includeReasons:true});
});
