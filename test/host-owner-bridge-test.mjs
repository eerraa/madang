// The owner side of a new server: owner-status only reads whether it has its master password, owner-setup sets the first one,
// signed by this PC, and "open" gives the work console a link that registers the browser it opens in. Only the exact origin of
// this PC's saved owner server is accepted, and nothing the page receives holds a key. Everything runs in a temporary home with a
// fake network, a fake local server and a fake runtime, so nothing leaves this PC.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, createPublicKey, verify} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';

const tmp=mkdtempSync(join(tmpdir(),'madang-owner-'));
const home=join(tmp,'home');
mkdirSync(join(home,'AppData','Roaming'),{recursive:true});
mkdirSync(join(home,'AppData','Local'),{recursive:true});
process.env.USERPROFILE=home;
process.env.HOME=home;
process.env.APPDATA=join(home,'AppData','Roaming');
process.env.LOCALAPPDATA=join(home,'AppData','Local');
assert.equal(homedir(),home);

const {controller}=await import('../host/control.mjs');
const {ownerErrors}=await import('../host/owner-rpc.mjs');
const {ownerKey}=await import('../host/owner-key.mjs');
const {getJSON,saveJSON}=await import('../host/platform.mjs');

// The exact strings the page shows, kept here so a change is deliberate.
assert.deepEqual(ownerErrors,{
  origin:'서버를 다시 선택하고 연결하세요.',
  changed:'서버 설정이 바뀌었습니다. 화면을 새로 고친 뒤 다시 시도하세요.',
});

const C='https://owner.example.workers.dev', D='https://older.example.workers.dev', P='https://paired.example.org';
const L='http://localhost:48123';
const sha=s=>createHash('sha256').update(s).digest('hex');
const key=n=>n.repeat(43);
// One fake server state per origin.
const servers=new Map();
const reset=()=>{
  servers.clear();
  for (const o of [C,D,P,L]) servers.set(o,{configured:false,locked:false,hosts:new Set(),answer:null,refuse:null,signed:[]});
};
reset();
const requests=[];
const network=globalThis.fetch;
globalThis.fetch=async (url,init={})=>{
  const u=new URL(url), body=init.body?JSON.parse(init.body):{};
  assert.ok(servers.has(u.origin),'unexpected request to '+u.origin);
  assert.equal(init.redirect,'error','requests never follow redirects');
  const s=servers.get(u.origin);
  requests.push({origin:u.origin,path:u.pathname,op:body.action ?? body.op});
  if (u.pathname==='/console/admin') {
    if (body.op==='owner-state') return Response.json(s.answer ?? {ok:true,configured:s.configured,owned:true,locked:s.locked});
    if (body.op==='security') {
      if (s.refuse) return s.refuse();
      const {management:{key:x,time,nonce,signature},...payload}=body;
      assert.ok(verify(null,Buffer.from(JSON.stringify([u.origin,time,nonce,payload])),
        createPublicKey({key:{kty:'OKP',crv:'Ed25519',x},format:'jwk'}),Buffer.from(signature,'base64url')));
      s.signed.push({x,...payload});
      if (payload.action==='recover') s.configured=true;
      return Response.json({ok:true,configured:s.configured,locked:s.locked});
    }
    if (body.op==='host-status') return Response.json({ok:true,exists:s.hosts.has(body.hostId)});
    if (body.op==='host') {s.hosts.add(body.hostId);return Response.json({ok:true});}
  }
  if (u.pathname==='/device/v1/sync') return Response.json({ok:true,rooms:[],pending:[],cancelled:[]});
  throw new Error('unexpected request '+u.pathname);
};
test.after(()=>{globalThis.fetch=network;rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200});});

let count=0;
function install(t,records=[],{localKey=key('l')}={}) {
  reset();
  requests.length=0;
  const dir=join(tmp,'host'+(++count));
  mkdirSync(dir,{recursive:true});
  saveJSON(join(dir,'servers.json'),records);
  const services=[], local={starts:0,running:false};
  const fakeLocal=(at,{ownerKey:give})=>{
    assert.equal(at,dir);
    return {
      async start() {local.starts++;local.running=true;local.owner=give();return {origin:L,key:localKey};},
      running:()=>local.running,
      async stop() {local.running=false;},
    };
  };
  const begin=async()=>({status:()=>({online:true,active:0,projects:0}),stop:async()=>{},requests:()=>[],refresh:async()=>{},discovered(){}});
  const open=()=>{
    const s=controller(dir,{opener:()=>assert.fail('nothing opens by itself'),local:fakeLocal,begin});
    services.push(s);
    return s;
  };
  t.after(()=>Promise.all(services.map(s=>s.stop())));
  const stored=()=>readFileSync(join(dir,'servers.json'),'utf8');
  const entry=origin=>getJSON(join(dir,'servers.json'),[]).find(s=>s.origin===origin);
  return {dir,open,local,stored,entry};
}
const cloud=(origin,extra={})=>({origin,key:key('k'),token:key('t'),hostId:'pc_000000000001',provisioning:true,ownerPending:true,...extra});
const signed=origin=>servers.get(origin).signed;
const call=async(service,op,body)=>service.handle(op,body);
const refused=(service,op,body,message)=>assert.rejects(service.handle(op,body),e=>{
  assert.equal(e.message,message);
  return true;
});
const password='a long enough password', choice={password,confirmation:password};

test('only the exact origin of a saved owner server is accepted', async t=>{
  const {open}=install(t,[
    cloud(D),
    cloud(C),
    {origin:P,token:key('p'),hostId:'pc_000000000002'},
    {origin:'https://waiting.example.org',hostId:'pc_000000000003',token:key('w'),pending:Date.now()+60000},
  ]);
  const service=open();
  for (const [op,more] of [['owner-status',{}],['owner-setup',choice]]) {
    for (const body of [{},{origin:C,...more,extra:true},{origin:1,...more}]) await refused(service,op,body,'지원하지 않는 요청입니다.');
    for (const origin of [C+'/',C+'/console',C.toUpperCase(),'https://evil.example',C.replace('https:','http:'),
      'https://waiting.example.org',D])
      await refused(service,op,{origin,...more},ownerErrors.origin);
    // A paired server's owner is another PC.
    await refused(service,op,{origin:P,...more},'주인 계정을 설정한 PC에서 진행하세요.');
  }
  await refused(service,'owner-setup',{origin:C},'지원하지 않는 요청입니다.');
  assert.deepEqual(requests,[]);
  // The latest provisioning server is the pending origin and is accepted.
  assert.equal((await call(service,'status')).pendingOrigin,C);
  assert.deepEqual(await call(service,'owner-status',{origin:C}),{configured:false,locked:false});
});

test('polls only read the owner state', async t=>{
  const {open}=install(t,[cloud(C)]);
  const service=open();
  for (let i=0;i<5;i++) assert.deepEqual(await call(service,'owner-status',{origin:C}),{configured:false,locked:false});
  assert.deepEqual(requests.map(r=>r.op),Array(5).fill('owner-state'));
  servers.get(C).locked=true;
  servers.get(C).configured=true;
  assert.deepEqual(await call(service,'owner-status',{origin:C}),{configured:true,locked:true});
});

test('the first password is set from this PC, signed, once', async t=>{
  const {dir,open,stored,entry}=install(t,[cloud(C)]);
  const service=open();
  assert.deepEqual(await call(service,'owner-setup',{origin:C,...choice}),{configured:true,set:true});
  assert.deepEqual(signed(C),[{x:ownerKey(dir),op:'security',action:'recover',...choice}]);
  assert.ok(!stored().includes(password));
  assert.equal(entry(C).ownerPending,false);
  const status=JSON.stringify(await call(service,'status'));
  for (const value of [password,key('k'),key('t')]) assert.ok(!status.includes(value));
  // A password that is there already is not replaced here.
  assert.deepEqual(await call(service,'owner-setup',{origin:C,...choice}),{configured:true,set:false});
  assert.equal(signed(C).length,1);
});

test('what the server refuses is said, and changes nothing here', async t=>{
  const {open,entry}=install(t,[cloud(C)]);
  const service=open(), body={origin:C,...choice};
  const kind=(answer,expected)=>{
    servers.get(C).refuse=()=>Response.json({error:answer[1]},{status:answer[0]});
    return assert.rejects(service.handle('owner-setup',body),e=>{assert.equal(e.kind,expected);return true;});
  };
  await kind([400,'x'],'password');
  await kind([403,'x'],'not_owner');
  await kind([409,'no_owner_key'],'not_owner');
  // A refusal without a name comes from something in between, not from the server. It tells as little as no answer at all: the server may
  // have done it.
  await kind([403],'invalid');
  await kind([500,'x'],'invalid');
  servers.get(C).refuse=()=>{throw new TypeError('fetch failed');};
  await assert.rejects(service.handle('owner-setup',body),{kind:'unreachable'});
  // One that the server means says no such thing.
  await kind([409,'changed'],undefined);
  assert.equal(entry(C).ownerPending,true);
  const invalid='마당 서버 응답을 확인할 수 없습니다. 주소와 서버 버전을 확인하세요. 회사나 호텔의 네트워크라면 브라우저에서 서버 주소를 열어 로그인 페이지가 나오는지 보세요.';
  for (const answer of [{ok:true,configured:false},{ok:true,configured:'no',locked:false},{configured:false,locked:false}]) {
    servers.get(C).answer=answer;
    await refused(service,'owner-status',{origin:C},invalid);
    await refused(service,'owner-setup',body,invalid);
  }
  assert.deepEqual(signed(C),[]);
});

test('a local owner server is started again after a restart, knows this PC and must match', async t=>{
  const records=[{origin:L,key:key('l'),token:key('t'),hostId:'pc_000000000004',provisioning:true,ownerPending:true}];
  const {dir,open,local}=install(t,records);
  // A restarted Host has no running local server until the page asks.
  const service=open();
  assert.equal(local.running,false);
  assert.deepEqual(await call(service,'owner-status',{origin:L}),{configured:false,locked:false});
  assert.equal(local.running,true);
  assert.equal(local.owner,ownerKey(dir));
  assert.deepEqual(await call(service,'owner-setup',{origin:L,...choice}),{configured:true,set:true});
  const other=install(t,records,{localKey:key('x')}).open();
  for (const [op,more] of [['owner-status',{}],['owner-setup',choice]])
    await refused(other,op,{origin:L,...more},'이 PC의 로컬 서버 설정을 확인하세요.');
  assert.deepEqual(requests,[]);
});

const settings=origin=>({origin,roots:[],providers:[],name:'PC',permission:'read',pcWorkspace:false,discoverGit:false,autoStart:false});

test('a server can be saved before its password; the status says what is missing', async t=>{
  const {open}=install(t,[cloud(C)]);
  const service=open();
  assert.deepEqual(await call(service,'save',settings(C)),{ok:true,consoleUrl:C+'/console'});
  let status=await call(service,'status');
  assert.ok(status.configured && status.canReset && status.ownerPending);
  assert.equal(status.pendingOrigin,'');
  // The saved server stays the exact owner origin.
  await call(service,'owner-setup',{origin:C,...choice});
  status=await call(service,'status');
  assert.equal(status.ownerPending,false);
});

test('opening the work console on the owner PC lets that browser register itself, once', async t=>{
  const {open}=install(t,[cloud(C)]);
  const service=open();
  await call(service,'save',settings(C));
  const links=[];
  for (let i=0;i<2;i++) links.push((await call(service,'open',{})).consoleUrl);
  const tokens=links.map(link=>link.match(new RegExp('^'+C+'/console#enroll=([A-Za-z0-9_-]{43})$'))[1]);
  assert.notEqual(tokens[0],tokens[1]);
  assert.deepEqual(signed(C).map(({x,...rest})=>rest),tokens.map(token=>({op:'security',action:'invite',hash:sha(token)})));
  // A server that does not take it still opens; the browser is then allowed with six digits.
  servers.get(C).refuse=()=>Response.json({error:'x'},{status:403});
  assert.equal((await call(service,'open',{})).consoleUrl,C+'/console');
  // The page cannot ask for one itself.
  await assert.rejects(service.handle('security',{action:'invite',hash:sha('x')}));
});
