// The settings page copies the Dot start and subscription instructions through a
// read-only local operation. It reads one fixed file on each request, takes no
// input and changes nothing. Everything runs in temporary folders.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const tmp=mkdtempSync(join(tmpdir(),'madang-instructions-'));
const home=join(tmp,'home user');
mkdirSync(home);
process.env.USERPROFILE=home;
process.env.HOME=home;
assert.equal(homedir(),home);

const {listen}=await import('../host/main.mjs');
const {controller}=await import('../host/control.mjs');
const REPO=resolve(import.meta.dirname,'..');
const KEYS=['dot/START.md','dot/SUBSCRIBE.md'];
// The keys of earlier releases (Duet retired in 0.3.0); a file that still has one is refused.
const RETIRED=['dot/START-ilson.md','dot/START-cloud.md','duet/BATCH.md','duet/START.md'];
const texts=Object.fromEntries(KEYS.map((k,i)=>[k,'# '+k+'\n\nStep '+i+': 마당 room job `console/x`.\n']));
const file=join(tmp,'files','instructions.json');
mkdirSync(join(tmp,'files'));
const put=data=>writeFileSync(file,typeof data==='string' || Buffer.isBuffer(data)?data:JSON.stringify(data));
const missing='지침 파일을 찾을 수 없습니다. 마당을 다시 설치하세요.';
const invalid='지침 파일이 올바르지 않습니다. 마당을 다시 설치하세요.';
const unsupported='지원하지 않는 요청입니다.';
// Bytes, size and modification time of every file in a folder.
const snapshot=dir=>readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>{
  const p=join(e.parentPath,e.name),s=statSync(p);
  return [p,s.size,s.mtimeMs,s.mode,readFileSync(p).toString('base64')].join(' ');
}).sort().join('\n');
const acl=p=>process.platform==='win32'?execFileSync(join(process.env.SystemRoot||'C:\\Windows','System32','icacls.exe'),[p],{encoding:'utf8',windowsHide:true}):'';

test.after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200}));

test('local instructions API: session, strict empty body, file validation, no changes', async t=>{
  const dir=join(tmp,'host');
  const host=await listen(dir,()=>{},{instructions:file});
  t.after(()=>host.stop());
  const {hash,origin}=new URL(host.link());
  let token=hash.split('=')[1];
  const raw=(op,body,init={})=>fetch(origin+'/local/'+op,{method:'POST',
    headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json',...init.headers},
    body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body),...init.extra});
  const call=async(body,status=200,init)=>{
    const res=await raw('instructions',body,init);
    const data=await res.json();
    assert.equal(res.status,status,JSON.stringify(body)+' '+(data.error||''));
    if (data.error) assert.ok(!data.error.includes(tmp) && !data.error.includes('instructions.json'),data.error);
    return data;
  };
  put(texts);

  // Only an exchanged local session may read.
  await call({},403);
  token=(await (await raw('exchange',{})).json()).session;
  assert.match(token,/^[A-Za-z0-9_-]{43}$/);
  const before=snapshot(join(tmp,'files')), beforeAcl=acl(file), hostBefore=readdirSync(dir).sort();

  assert.deepEqual(await call({}),{texts});
  assert.deepEqual(Object.keys((await call({})).texts),KEYS);
  // An empty request body is the same as {}.
  assert.deepEqual(await call(undefined),{texts});

  assert.equal(snapshot(join(tmp,'files')),before);
  assert.equal(acl(file),beforeAcl);

  // Same origin, JSON and POST only; a stale or foreign session is refused.
  await call({},403,{headers:{Origin:'http://evil.example'}});
  await call({},403,{headers:{'Content-Type':'text/plain'}});
  await call({},403,{headers:{'Sec-Fetch-Site':'cross-site'}});
  await call({},403,{headers:{Authorization:'Bearer '+'A'.repeat(43)}});
  assert.equal((await fetch(origin+'/local/instructions',{headers:{Authorization:'Bearer '+token}})).status,403);

  // The body must be exactly {}. Nothing chooses a path, key, target or permission.
  for (const bad of [{path:file},{file},{key:'dot/START.md'},{keys:KEYS},{target:home},{texts},{mode:'full'},
    {access:'approve'},{origin:'https://example.com'},{language:'en'},{op:'instructions'}])
    assert.equal((await call(bad,400)).error,unsupported,JSON.stringify(bad));
  assert.equal((await call('{"__proto__":{"x":1}}',400)).error,unsupported);
  for (const bad of ['[]','null','"text"','1','true']) await call(bad,403);
  await call('{not json',400);

  assert.equal(snapshot(join(tmp,'files')),before);
  assert.equal(acl(file),beforeAcl);

  // The file is read on each request, never cached.
  const changed={...texts,'dot/START.md':'changed\n'};
  put(changed);
  assert.deepEqual(await call({}),{texts:changed});
  put(texts);
  // A UTF-8 byte order mark is accepted; Korean text survives unchanged.
  put(Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(JSON.stringify(texts))]));
  assert.deepEqual(await call({}),{texts});

  // A damaged or unexpected file gives one safe message and no partial texts.
  const bads=[
    '', '{', 'null', '[]', '"x"', '{}', JSON.stringify([texts]),
    JSON.stringify({...texts,'dot/GUIDE.md':'extra'}),
    ...RETIRED.map(k=>JSON.stringify({[k]:'old',...texts})),
    JSON.stringify(Object.fromEntries([...RETIRED,...KEYS].map(k=>[k,'# '+k]))),
    JSON.stringify({...texts,extra:'x'}),
    JSON.stringify(texts).replace(/}$/,',"__proto__":"x"}'),
    JSON.stringify(Object.fromEntries(KEYS.slice(1).map(k=>[k,texts[k]]))),
    JSON.stringify({...texts,'dot/START.md':''}),
    JSON.stringify({...texts,'dot/START.md':' \n\t'}),
    JSON.stringify({...texts,'dot/START.md':null}),
    JSON.stringify({...texts,'dot/START.md':42}),
    JSON.stringify({...texts,'dot/START.md':['a']}),
    JSON.stringify({...texts,'dot/START.md':{text:'a'}}),
    JSON.stringify({...texts,'dot/START.md':'a\u0000b'}),
    JSON.stringify({...texts}).replace('"# dot/START.md','"\\ud800# dot/START.md'),
    JSON.stringify({...texts,'dot/START.md':'x'.repeat(262145)}),
    JSON.stringify({'DOT/START.md':'x',...Object.fromEntries(KEYS.slice(1).map(k=>[k,texts[k]]))}),
    JSON.stringify({texts}),
    Buffer.from([0x7b,0x22,0xff,0xfe,0x22,0x3a,0x22,0x61,0x22,0x7d]),
  ];
  for (const [i,bad] of bads.entries()) {
    put(bad);
    const data=await call({},400);
    assert.equal(data.error,invalid,'case '+i);
    assert.equal(data.texts,undefined);
  }
  // Too large as a whole, even if each value would pass.
  put(JSON.stringify(texts)+' '.repeat(2097152));
  assert.equal((await call({},400)).error,missing);

  // Missing, a folder in its place, or a link are treated as absent.
  rmSync(file);
  assert.equal((await call({},400)).error,missing);
  mkdirSync(file);
  assert.equal((await call({},400)).error,missing);
  rmSync(file,{recursive:true});
  const real=join(tmp,'elsewhere.json');
  writeFileSync(real,JSON.stringify(texts));
  let linked=true;
  try {symlinkSync(real,file,'file');} catch {linked=false;}
  if (linked) {
    assert.equal((await call({},400)).error,missing);
    rmSync(file);
  }
  put(texts);
  assert.deepEqual(await call({}),{texts});

  // Reading never touched the source files, their permissions or the host folder.
  const after=snapshot(join(tmp,'files')), afterAcl=acl(file);
  for (let i=0;i<5;i++) await call({});
  assert.equal(snapshot(join(tmp,'files')),after);
  assert.equal(acl(file),afterAcl);
  assert.equal(readFileSync(file,'utf8'),JSON.stringify(texts));
  assert.deepEqual(readdirSync(dir).sort(),hostBefore);
  assert.ok(!existsSync(join(dir,'host.json')) && !existsSync(join(dir,'servers.json')));
  assert.deepEqual(readdirSync(home),[]);
});

test('instructions are read while another setting change is running', async t=>{
  put(texts);
  const dir=join(tmp,'busy');
  const service=controller(dir,{instructions:file});
  t.after(()=>service.stop());
  // A local listener that accepts and never answers keeps "pair" running.
  const sockets=new Set();
  const stall=createServer(s=>{sockets.add(s);s.on('error',()=>{});});
  stall.listen(0,'127.0.0.1');
  await new Promise(r=>stall.once('listening',r));
  t.after(()=>{for (const s of sockets) s.destroy();stall.close();});
  const pending=service.handle('pair',{origin:'https://127.0.0.1:'+stall.address().port,name:'test'});
  pending.catch(()=>{});
  await new Promise(r=>setTimeout(r,100));
  await assert.rejects(service.handle('open',{}),{message:'진행 중인 설정이 끝난 뒤 다시 시도하세요.'});
  assert.deepEqual(await service.handle('instructions',{}),{texts});
  assert.deepEqual(await service.handle('instructions'),{texts});
  await assert.rejects(service.handle('instructions',{x:1}),{message:unsupported});
  await assert.rejects(service.handle('instructions',null),{message:unsupported});
  for (const s of sockets) s.destroy();
  await assert.rejects(pending);
  assert.ok(!existsSync(join(dir,'servers.json')));
});

test('the default source is host/instructions.json beside the module', async t=>{
  const shipped=join(REPO,'host','instructions.json');
  if (!existsSync(shipped)) return t.skip('host/instructions.json is not present in this checkout');
  const before=readFileSync(shipped), mtime=statSync(shipped).mtimeMs;
  const service=controller(join(tmp,'default'));
  t.after(()=>service.stop());
  const {texts:shippedTexts}=await service.handle('instructions',{});
  assert.deepEqual(Object.keys(shippedTexts),KEYS);
  const parsed=JSON.parse(before.toString('utf8').replace(/^\uFEFF/,''));
  for (const k of KEYS) assert.equal(shippedTexts[k],parsed[k]);
  assert.deepEqual(Object.keys(parsed),KEYS);
  for (const value of Object.values(parsed))
    assert.doesNotMatch(value,/GUIDE\.md|duetguide|Agent-Profiles|prompts[\\/]|spawn_agent|cloudPair/i);
  assert.deepEqual(readFileSync(shipped),before);
  assert.equal(statSync(shipped).mtimeMs,mtime);
});
