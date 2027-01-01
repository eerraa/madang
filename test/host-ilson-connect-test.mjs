// The way to Ilson: which one this PC has, and how its manager or its window for a new connection is opened. No real Ilson is looked for or started.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ilsonLink} from '../host/ilson.mjs';
import {listen} from '../host/main.mjs';

function fixture(t) {
  const base=mkdtempSync(join(tmpdir(),'madang-ilson-')), profile=join(base,'home'), data=join(profile,'.ilson'), started=[];
  t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:4}));
  mkdirSync(data,{recursive:true});
  const install=(name,manifest={name:'ilson'},exe=true)=>{
    const folder=join(base,name);
    mkdirSync(folder);
    if (manifest) writeFileSync(join(folder,'package.json'),JSON.stringify(manifest));
    if (exe) writeFileSync(join(folder,'Ilson.exe'),'');
    return folder;
  };
  const spawn=(...args)=>{
    const child=new EventEmitter();
    child.unref=()=>{};
    started.push(args);
    queueMicrotask(()=>child.emit('spawn'));
    return child;
  };
  const link=(discover=async()=>'',env={})=>ilsonLink({env:{USERPROFILE:profile,MADANG_HOST_HOME:'secret',NODE_OPTIONS:'--x',KEEP:'1',...env},discover,spawn});
  const record=(folder,at=data)=>writeFileSync(join(at,'app.json'),JSON.stringify({folder}));
  return {base,data,install,link,record,started};
}

test('Ilson is found by its running program, else by the record in its data folder',async t=>{
  const {base,install,link,record}=fixture(t), running=install('running'), kept=install('kept');
  assert.deepEqual(await link()({}),{found:false});
  assert.deepEqual(await link(async()=>running)({}),{found:true});
  assert.deepEqual(await link(async()=>{throw Error('no answer');})({}),{found:false});
  record(kept);
  assert.deepEqual(await link()({}),{found:true});
  const other=join(base,'other');
  mkdirSync(other);
  assert.deepEqual(await link(undefined,{ILSON_HOME:other})({}),{found:false},'its own data folder counts, not the usual one');
  record(kept,other);
  assert.deepEqual(await link(undefined,{ILSON_HOME:other})({}),{found:true});
});

test('a stopped Ilson is found and opened the same way, whatever its public address',async t=>{
  const {data,install,link,record,started}=fixture(t), folder=install('app');
  record(folder);
  for (const publicUrl of ['https://pc.example.ts.net','https://ilson.example.com','']) {
    writeFileSync(join(data,'config.json'),JSON.stringify({publicUrl}));
    assert.deepEqual(await link()({}),{found:true});
    assert.deepEqual(await link()({connect:'dot1'}),{opened:true});
    assert.deepEqual(started.pop().slice(0,2),[join(folder,'Ilson.exe'),['--connect','dot1']]);
  }
});

test('a folder that is not an installed Ilson counts as none',async t=>{
  const {base,data,install,link,record}=fixture(t);
  for (const folder of [install('foreign',{name:'other'}),install('bare',null),install('no-program',{name:'ilson'},false),join(base,'missing'),
    'relative','\\\\server\\share\\ilson',install('dots')+'\\..\\dots',7,null]) {
    record(folder);
    assert.deepEqual(await link()({}),{found:false},String(folder));
    await assert.rejects(link()({connect:'dot'}),/일손을 열지 못했습니다/);
  }
  writeFileSync(join(data,'app.json'),'{');
  assert.deepEqual(await link()({}),{found:false});
});

test('it is started without a shell, with one fixed argument and at most a proper name',async t=>{
  const {install,link,started}=fixture(t), folder=install('app'), open=link(async()=>folder);
  for (const [name,args] of [['dot2',['--connect','dot2']],['',['--connect']],['a b',['--connect']],['x'.repeat(41),['--connect']],['--quit',['--connect','--quit']]]) {
    assert.deepEqual(await open({connect:name}),{opened:true});
    const [exe,given,options]=started.pop();
    assert.equal(exe,join(folder,'Ilson.exe'));
    assert.deepEqual(given,args);
    assert.deepEqual([options.shell,options.detached,options.stdio,options.windowsHide,options.cwd],[false,true,'ignore',true,folder]);
    assert.equal(options.env.KEEP,'1');
    assert.ok(!Object.keys(options.env).some(k=>/^(MADANG_|NODE_)/.test(k)));
    assert.equal(options.env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH,'false');
  }
  assert.deepEqual(await open({open:true}),{opened:true});
  assert.deepEqual(started.pop().slice(0,2),[join(folder,'Ilson.exe'),[]]);
  for (const body of [{path:folder},{open:false},{open:true,connect:'dot1'},{connect:1},{connect:'dot',exe:'x'}]) await assert.rejects(open(body),/지원하지 않는 요청/);
  assert.equal(started.length,0);
});

test('only this PC’s settings page reaches it',async t=>{
  const {base}=fixture(t), asked=[], dir=join(base,'host');
  const host=await listen(dir,()=>{},{ilsonApp:async body=>{asked.push(body);return {found:true};}});
  try {
    const link=new URL(host.link('dots')), origin=link.origin;
    const post=(op,body,token,from=origin)=>fetch(origin+'/local/'+op,{method:'POST',
      headers:{Origin:from,'Content-Type':'application/json',...(token && {Authorization:'Bearer '+token})},body:JSON.stringify(body)});
    const {session}=await (await post('exchange',{},new URLSearchParams(link.hash.slice(1)).get('local'))).json();
    assert.equal((await post('ilson-connect',{})).status,403);
    assert.equal((await post('ilson-connect',{},session,'https://other.invalid')).status,403);
    assert.equal(asked.length,0);
    assert.deepEqual(await (await post('ilson-connect',{},session)).json(),{found:true});
    assert.deepEqual(asked,[{}]);
  } finally {await host.stop();}
});
