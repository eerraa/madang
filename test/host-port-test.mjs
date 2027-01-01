// Isolated Host port preference checks. Every Host runs in a fresh temporary
// directory; fixed ports are borrowed from the OS so no running program loses
// its port, and the default 24024 is never required to be free.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {defaultSettingsPort, listen, validSettingsPort} from '../host/main.mjs';


// One cleanup per test: stop every Host first, then remove the directories.
const cleanups=new WeakMap();
function cleanup(t) {
  let state=cleanups.get(t);
  if (!state) {
    state={hosts:[],dirs:[]};
    cleanups.set(t,state);
    t.after(async()=>{
      for (const stop of state.hosts) await stop();
      for (const dir of state.dirs) await rm(dir,{recursive:true,force:true,maxRetries:4});
    });
  }
  return state;
}

async function home(t) {
  const dir=await mkdtemp(join(tmpdir(),'madang-port-'));
  cleanup(t).dirs.push(dir);
  return dir;
}

async function start(t, dir) {
  const host=await listen(dir,()=>{});
  let stopped;
  const stop=()=>stopped??=host.stop();
  cleanup(t).hosts.push(stop);
  return {host,stop,origin:new URL(host.link()).origin};
}

// A port that was free a moment ago, chosen by the OS.
async function freePort() {
  const probe=createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  probe.close();
  await once(probe,'close');
  return validSettingsPort(port)?port:freePort();
}

async function occupy(t) {
  const blocker=createServer((_,res)=>res.end('other program'));
  blocker.listen(0,'127.0.0.1');
  await once(blocker,'listening');
  t.after(()=>{const closed=once(blocker,'close');blocker.close();blocker.closeAllConnections();return closed;});
  const {port}=blocker.address();
  return validSettingsPort(port)?port:occupy(t);
}

async function client(host) {
  const origin=new URL(host.link()).origin;
  const ticket=new URL(host.link()).hash.match(/local=([^&]+)/)[1];
  const exchanged=await fetch(origin+'/local/exchange',{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json',Authorization:'Bearer '+ticket}});
  assert.equal(exchanged.status,200);
  const {session:token}=await exchanged.json(), own={Origin:origin,'Content-Type':'application/json',Authorization:'Bearer '+token};
  return {
    post:async(text, headers={})=>{
      const res=await fetch(origin+'/local/settings-port',{method:'POST',body:text,headers:{...own,...headers}});
      return {status:res.status,data:await res.json()};
    },
    // The page reads the ports with everything else it shows.
    ports:async()=>(await (await fetch(origin+'/local/status',{headers:own})).json()).settingsPort,
  };
}

test('port validation accepts 1024..65535 integers except browser-blocked ports',()=>{
  for (const port of [1024,24024,65535,8080]) assert.equal(validSettingsPort(port),true,String(port));
  for (const port of [0,80,1023,65536,-1,24024.5,NaN,Infinity,'24024',null,[24024],6000,6667,10080,5060])
    assert.equal(validSettingsPort(port),false,String(port));
  assert.equal(defaultSettingsPort,24024);
});

test('default preference is 24024 and a busy default falls back without changing it', async t=>{
  const dir=await home(t);
  const {host}=await start(t,dir);
  const data=await (await client(host)).ports();
  assert.equal(data.port,24024);
  assert.equal(data.attempted,24024);
  // Another program (or the owner's own Host) may hold 24024; either result is valid.
  assert.ok(Number.isInteger(data.active) && data.active>0);
  if (data.active!==24024) assert.equal(data.port,24024);
  const control=JSON.parse(await readFile(join(dir,'control.json'),'utf8'));
  assert.equal(control.origin,'http://127.0.0.1:'+data.active);
});

test('a saved port is told at once and used after a restart', async t=>{
  const dir=await home(t);
  const first=await start(t,dir);
  const {post,ports}=await client(first.host);
  const before=await ports();
  const port=await freePort();
  const saved=await post(JSON.stringify({port}));
  assert.equal(saved.status,200);
  assert.deepEqual(saved.data,{port,active:before.active,attempted:before.attempted});
  assert.equal(JSON.parse(await readFile(join(dir,'settings-port.json'),'utf8')),port);
  assert.deepEqual(await ports(),saved.data);
  await first.stop();

  const second=await start(t,dir);
  const read=await (await client(second.host)).ports();
  assert.equal(read.attempted,port);
  assert.equal(read.port,port);
  // The OS may have handed the port to someone else in between.
  if (read.active!==port) assert.notEqual(read.active,0);
  else assert.equal(second.origin,'http://127.0.0.1:'+port);
});

test('a preferred port held by another program falls back to a random port and keeps the preference', async t=>{
  const dir=await home(t);
  const busy=await occupy(t);
  await writeFile(join(dir,'settings-port.json'),JSON.stringify(busy));
  const {host,stop}=await start(t,dir);
  const data=await (await client(host)).ports();
  assert.equal(data.port,busy);
  assert.equal(data.attempted,busy);
  assert.notEqual(data.active,busy);
  assert.equal(JSON.parse(await readFile(join(dir,'settings-port.json'),'utf8')),busy);
  // The other program still answers on its port.
  assert.equal(await (await fetch('http://127.0.0.1:'+busy)).text(),'other program');
  // The instance lock was taken once and is released on stop.
  await assert.rejects(listen(dir,()=>{}));
  await stop();
  const reopened=await listen(dir,()=>{});
  await reopened.stop();
});

test('a damaged or invalid saved port falls back to the default', async t=>{
  for (const text of ['{broken','null','"24024"','80','6000','70000','1.5','[30000]']) {
    const dir=await home(t);
    await writeFile(join(dir,'settings-port.json'),text);
    const {host,stop}=await start(t,dir);
    const data=await (await client(host)).ports();
    assert.equal(data.port,24024,text);
    assert.equal(data.attempted,24024,text);
    await stop();
  }
});

test('invalid requests are rejected and change nothing', async t=>{
  const dir=await home(t);
  const {host,origin}=await start(t,dir);
  const {post,ports}=await client(host);
  const invalid='사용할 수 없는 포트입니다.', unknown='알 수 없는 항목이 있습니다.';
  for (const port of [undefined,null,[30000],'30000',30000.5,1023,65536,0,-1,6000,10080,true,{}]) {
    const res=await post(JSON.stringify({port}));
    assert.equal(res.status,400,JSON.stringify(port));
    assert.equal(res.data.error,invalid);
  }
  for (const body of [{port:30000,extra:1},{section:'home'},{Port:30000}]) {
    const res=await post(JSON.stringify(body));
    assert.equal(res.status,400,JSON.stringify(body));
    assert.equal(res.data.error,unknown);
  }
  assert.equal((await post('{"__proto__":{"port":30000}}')).status,400);
  // Non-object bodies hit the shared guard, as for language.
  for (const text of ['null','[]','[{"port":30000}]','30000']) assert.equal((await post(text)).status,403,text);
  assert.equal((await post('{bad')).status,400);
  assert.equal((await post('{}',{'Content-Type':'text/plain'})).status,403);
  assert.equal((await post('{}',{Authorization:'Bearer '+'a'.repeat(43)})).status,403);
  const anonymous=await fetch(origin+'/local/settings-port',{method:'POST',body:'{}',
    headers:{Origin:origin,'Content-Type':'application/json'}});
  assert.equal(anonymous.status,403);
  const get=await fetch(origin+'/local/settings-port',{headers:{Origin:origin}});
  assert.equal(get.status,403);
  assert.equal((await ports()).port,24024);
  await assert.rejects(readFile(join(dir,'settings-port.json')));
});
