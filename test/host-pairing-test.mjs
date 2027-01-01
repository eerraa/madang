// Pairing an existing server is settled by the server's answer, never by the
// local code deadline: an approved code saves after its deadline and after a
// restart, an unapproved one is refused as waiting or expired, a stale or
// foreign request is refused, and a retry never registers the PC twice. The
// check is one authenticated sync carrying only the PC ID, and nothing it
// returns is acted on. Everything runs in a temporary home with a fake network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';

const tmp=mkdtempSync(join(tmpdir(),'madang-pairing-'));
const home=join(tmp,'home');
mkdirSync(join(home,'AppData','Roaming'),{recursive:true});
mkdirSync(join(home,'AppData','Local'),{recursive:true});
process.env.USERPROFILE=home;
process.env.HOME=home;
process.env.APPDATA=join(home,'AppData','Roaming');
process.env.LOCALAPPDATA=join(home,'AppData','Local');
assert.equal(homedir(),home);

const {controller}=await import('../host/control.mjs');
const {pairErrors, pairCodeTtl}=await import('../host/pairing.mjs');
const {getJSON, saveJSON}=await import('../host/platform.mjs');

// The exact strings the page shows, kept here so a change is deliberate.
assert.deepEqual(pairErrors,{
  missing:'이 서버에 진행 중인 PC 연결 요청이 없습니다. 연결 코드를 다시 받으세요.',
  stale:'이 PC의 현재 연결 요청과 PC ID가 맞지 않습니다. 화면을 새로 고친 뒤 다시 확인하세요.',
  waiting:'아직 서버에서 이 PC 연결이 승인되지 않았습니다. 기존 작업 콘솔에서 PC ID와 연결 코드로 승인한 뒤 다시 확인하세요.',
  expired:'연결 코드가 승인되지 않은 채 만료되었습니다. 새 연결 코드를 받으세요.',
});

// Loopback addresses with nothing listening: fetch is faked and the wake
// socket is refused locally, so nothing leaves this PC.
const A='https://127.0.0.1:9', B='https://127.0.0.1:10';
const sha=s=>createHash('sha256').update(s).digest('hex');
const server={pairs:new Map(),hosts:new Map(),noisy:false,proxy:false};
const requests=[];
const network=globalThis.fetch;
globalThis.fetch=async (url,init={})=>{
  const u=new URL(url), body=init.body?JSON.parse(init.body):{};
  assert.ok([A,B].includes(u.origin),'unexpected request to '+u.origin);
  const bearer=String(new Headers(init.headers).get('authorization') ?? '').replace(/^Bearer /,'');
  requests.push({origin:u.origin,path:u.pathname,body,bearer});
  if (u.pathname==='/device/v1/pair') {
    server.pairs.set(body.hostId,{origin:u.origin,hash:body.hash,code:body.code});
    return Response.json({ok:true});
  }
  if (u.pathname==='/device/v1/sync') {
    // Something in between that wants a sign-in of its own.
    if (server.proxy) return new Response('<html>Sign in</html>',{status:403});
    const registered=server.hosts.get(body.hostId);
    if (!registered || registered.hash!==sha(bearer) || registered.origin!==u.origin)
      return Response.json({error:'Device unavailable'},{status:403});
    // Work a heartbeat could carry. The pairing check must ignore all of it.
    if (server.noisy) return Response.json({ok:true,rooms:[],pending:['console/p'+'a'.repeat(32)],cancelled:[],
      folderRequest:{requestId:crypto.randomUUID()},
      createFolder:{requestId:crypto.randomUUID(),parentId:'x',name:'n',expiresAt:Date.now()+60000}});
    return Response.json({ok:true,rooms:[],pending:[],cancelled:[]});
  }
  throw new Error('unexpected request '+u.pathname);
};
test.after(()=>{globalThis.fetch=network;rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200});});

// The owner enters the code in the other PC's console.
function approve(hostId) {
  const p=server.pairs.get(hostId);
  assert.ok(p,'no pairing for '+hostId);
  server.hosts.set(hostId,{origin:p.origin,hash:p.hash});
}
let count=0;
function install(t) {
  const dir=join(tmp,'host'+(++count));
  mkdirSync(dir,{recursive:true});
  const services=[];
  const open=()=>{const s=controller(dir);services.push(s);return s;};
  t.after(()=>Promise.all(services.map(s=>s.stop())));
  const servers=()=>getJSON(join(dir,'servers.json'),[]);
  const entry=origin=>servers().find(s=>s.origin===origin);
  // Move the stored deadline as if the code had been issued long ago.
  const age=(origin,ms)=>saveJSON(join(dir,'servers.json'),servers().map(s=>s.origin===origin?{...s,pending:Date.now()-ms}:s));
  const config=()=>getJSON(join(dir,'host.json'),null);
  return {dir,open,servers,entry,age,config};
}
const settings=(origin,extra={})=>({origin,roots:[],providers:[],name:'PC',permission:'read',pcWorkspace:false,discoverGit:false,autoStart:false,...extra});
const since=mark=>requests.slice(mark);

test('an approved code is confirmed, survives a restart and saves after its deadline', async t=>{
  const {open,entry,age,config,servers}=install(t);
  let service=open();
  const {hostId,code,approved}=await service.handle('pair',{origin:A,name:'PC'});
  assert.match(code,/^\d{8}$/);
  assert.equal(approved,undefined);
  // A page that is loaded again (another language) shows the same code. It is in memory only.
  assert.deepEqual((await service.handle('status')).pairing,
    {origin:A,hostId,approved:false,expiresAt:entry(A).pending,code});
  assert.ok(!JSON.stringify(servers()).includes(code));
  await assert.rejects(service.handle('pair-confirm',{origin:A,hostId}),{message:pairErrors.waiting});
  assert.equal(entry(A).approved,undefined);

  approve(hostId);
  // What the server did not say itself decides nothing about the approval.
  server.proxy=true;
  await assert.rejects(service.handle('pair-confirm',{origin:A,hostId}),e=>!e.kind && /응답을 확인할 수 없습니다/.test(e.message));
  server.proxy=false;
  server.noisy=true;
  const mark=requests.length;
  assert.deepEqual(await service.handle('pair-confirm',{origin:A,hostId}),{ok:true,origin:A,hostId});
  server.noisy=false;
  // One sync with only the PC ID and its own token; nothing was claimed,
  // answered or created from what the server returned.
  assert.deepEqual(since(mark).map(r=>[r.path,r.body]),[['/device/v1/sync',{hostId}]]);
  assert.equal(sha(since(mark)[0].bearer),server.pairs.get(hostId).hash);
  assert.equal(entry(A).approved,true);
  assert.equal((await service.handle('status')).pairing.code,'','nothing to type any more');
  assert.equal(config(),null);

  await service.stop();
  age(A,3600000);
  service=open();
  const status=await service.handle('status');
  assert.equal(status.pairing.approved,true);
  assert.ok(status.pairing.expiresAt<Date.now());
  assert.equal(status.configured,false);

  const saved=since(requests.length);
  const result=await service.handle('save',settings(A));
  assert.equal(result.ok,true);
  assert.equal(config().hostId,hostId);
  assert.equal(config().origin,A);
  assert.equal(config().userProviders,true);
  assert.equal(entry(A).pending,undefined);
  assert.equal(entry(A).approved,undefined);
  assert.equal([...server.hosts.keys()].filter(id=>server.pairs.get(id)?.origin===A).length,1);
  assert.equal(saved.filter(r=>r.path==='/device/v1/pair').length,0);
  const after=await service.handle('status');
  assert.equal(after.pairing,null);
  assert.equal(after.userProviders,true);
  assert.deepEqual(after.servers,[{origin:A,kind:'pair'}]);
});

test('an approved code saves past its deadline without a confirm, even after a restart', async t=>{
  const {open,age,config}=install(t);
  let service=open();
  const {hostId}=await service.handle('pair',{origin:A,name:'PC'});
  approve(hostId);
  await service.stop();
  age(A,3600000);
  service=open();
  assert.equal((await service.handle('status')).pairing.approved,false);
  await service.handle('save',settings(A,{userProviders:false}));
  assert.equal(config().hostId,hostId);
  assert.equal(config().userProviders,false);
});

test('a pairing code can be approved for 15 minutes and an approval outlives it', async t=>{
  const {dir,open,entry,config}=install(t);
  assert.equal(pairCodeTtl,15*60*1000);
  let service=open();
  const before=Date.now();
  const {hostId}=await service.handle('pair',{origin:A,name:'PC'});
  const after=Date.now();
  // The local deadline is 15 minutes from issue, as the server keeps the code.
  assert.ok(entry(A).pending>=before+15*60000 && entry(A).pending<=after+15*60000);
  assert.equal((await service.handle('status')).pairing.expiresAt,entry(A).pending);
  // Six minutes in, past the old five-minute limit, the code is still only waiting.
  const file=join(dir,'servers.json');
  const deadline=ms=>saveJSON(file,getJSON(file,[]).map(s=>s.origin===A?{...s,pending:Date.now()+ms}:s));
  await service.stop();
  deadline(9*60000);
  service=open();
  await assert.rejects(service.handle('pair-confirm',{origin:A,hostId}),{message:pairErrors.waiting});
  approve(hostId);
  assert.deepEqual(await service.handle('pair-confirm',{origin:A,hostId}),{ok:true,origin:A,hostId});
  // Past the 15-minute deadline the approval still saves.
  await service.stop();
  deadline(-60000);
  service=open();
  assert.equal((await service.handle('save',settings(A))).ok,true);
  assert.equal(config().hostId,hostId);
});

test('an unapproved code is waiting before its deadline and expired after it', async t=>{
  const {open,age,entry,config}=install(t);
  let service=open();
  const {hostId}=await service.handle('pair',{origin:A,name:'PC'});
  await assert.rejects(service.handle('save',settings(A)),{message:pairErrors.waiting});
  await service.stop();
  age(A,1000);
  service=open();
  await assert.rejects(service.handle('pair-confirm',{origin:A,hostId}),{message:pairErrors.expired});
  await assert.rejects(service.handle('save',settings(A)),{message:pairErrors.expired});
  assert.equal(config(),null);
  assert.equal(entry(A).hostId,hostId);
  assert.equal((await service.handle('status')).pairing.approved,false);
});

test('a confirmation is withdrawn when the server no longer accepts the PC', async t=>{
  const {open,entry}=install(t);
  const service=open();
  const {hostId}=await service.handle('pair',{origin:A,name:'PC'});
  approve(hostId);
  await service.handle('pair-confirm',{origin:A,hostId});
  assert.equal(entry(A).approved,true);
  server.hosts.delete(hostId);
  await assert.rejects(service.handle('pair-confirm',{origin:A,hostId}),{message:pairErrors.waiting});
  assert.equal(entry(A).approved,undefined);
  assert.equal((await service.handle('status')).pairing.approved,false);
});

test('a wrong, stale or malformed confirmation is refused without a request', async t=>{
  const {open,config}=install(t);
  const service=open();
  const {hostId}=await service.handle('pair',{origin:A,name:'PC'});
  approve(hostId);
  const mark=requests.length;
  await assert.rejects(service.handle('pair-confirm',{origin:A,hostId:'pc_000000000000'}),{message:pairErrors.stale});
  await assert.rejects(service.handle('pair-confirm',{origin:B,hostId}),{message:pairErrors.missing});
  await assert.rejects(service.handle('pair-confirm',{origin:'http://127.0.0.1:9',hostId}),{message:/HTTPS/});
  for (const body of [{origin:A},{hostId},{origin:A,hostId,token:'x'},{origin:A,hostId:1}])
    await assert.rejects(service.handle('pair-confirm',body),{message:'지원하지 않는 요청입니다.'});
  await assert.rejects(service.handle('save',settings(A,{hostId:'pc_000000000000'})),{message:pairErrors.stale});
  await assert.rejects(service.handle('save',settings(A,{userProviders:'yes'})),{message:'도구와 프로젝트를 확인하세요.'});
  assert.deepEqual(since(mark),[]);
  assert.equal(config(),null);
  // A code approved on another server does not confirm this one.
  server.hosts.set(hostId,{...server.hosts.get(hostId),origin:B});
  await assert.rejects(service.handle('pair-confirm',{origin:A,hostId}),{message:pairErrors.waiting});
});

test('a retry reuses an approved code instead of registering the PC twice', async t=>{
  const {open,age,entry,config}=install(t);
  let service=open();
  const first=await service.handle('pair',{origin:A,name:'PC'});
  approve(first.hostId);
  await service.stop();
  age(A,3600000);
  service=open();
  const mark=requests.length;
  assert.deepEqual(await service.handle('pair',{origin:A,name:'PC'}),{hostId:first.hostId,approved:true});
  assert.deepEqual(since(mark).map(r=>r.path),['/device/v1/sync']);
  assert.equal(entry(A).approved,true);
  await service.handle('save',settings(A));
  assert.equal(config().hostId,first.hostId);
});

test('an earlier code approved after a retry is adopted, never registered twice', async t=>{
  const {open,entry,config}=install(t);
  const service=open();
  const first=await service.handle('pair',{origin:A,name:'PC'});
  const second=await service.handle('pair',{origin:A,name:'PC'});
  assert.notEqual(second.hostId,first.hostId);
  assert.deepEqual(entry(A).superseded.map(c=>c.hostId),[first.hostId]);
  // The owner typed the first code before the page showed the second.
  approve(first.hostId);
  assert.deepEqual(await service.handle('pair-confirm',{origin:A,hostId:second.hostId}),
    {ok:true,origin:A,hostId:first.hostId});
  assert.equal(entry(A).hostId,first.hostId);
  assert.equal(entry(A).superseded,undefined);
  assert.equal((await service.handle('status')).pairing.hostId,first.hostId);
  await service.handle('save',settings(A));
  assert.equal(config().hostId,first.hostId);
  assert.equal(sha(config().token),server.pairs.get(first.hostId).hash);
});

test('a dead earlier code is dropped and a fresh code is issued', async t=>{
  const {open,age,entry}=install(t);
  let service=open();
  const first=await service.handle('pair',{origin:A,name:'PC'});
  await service.stop();
  age(A,3600000);
  service=open();
  const second=await service.handle('pair',{origin:A,name:'PC'});
  assert.notEqual(second.hostId,first.hostId);
  assert.match(second.code,/^\d{8}$/);
  assert.equal(entry(A).superseded,undefined);
});

test('pairing again with a server saved before reuses its accepted identity', async t=>{
  const {open,config,entry}=install(t);
  const service=open();
  const a=await service.handle('pair',{origin:A,name:'PC'});
  approve(a.hostId);
  await service.handle('save',settings(A));
  const b=await service.handle('pair',{origin:B,name:'PC'});
  approve(b.hostId);
  await service.handle('save',settings(B));
  assert.equal(config().origin,B);
  const mark=requests.length;
  assert.deepEqual(await service.handle('pair',{origin:A,name:'PC'}),{hostId:a.hostId,approved:true});
  assert.deepEqual(since(mark).map(r=>r.path),['/device/v1/sync']);
  assert.equal(entry(A).pending,undefined);
  await service.handle('save',settings(A));
  assert.equal(config().hostId,a.hostId);
});

test('model lookup accepts only a boolean or no userProviders', async t=>{
  const {open}=install(t);
  const service=open();
  for (const userProviders of ['yes',1,null])
    await assert.rejects(service.handle('models',{provider:{},userProviders}),{message:'도구 설정을 확인하세요.'});
  assert.equal((await service.handle('status')).userProviders,true);
});
