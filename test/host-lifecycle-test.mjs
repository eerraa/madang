// The background host's lifecycle: the Start menu open (always settings), stop and restart from
// the authenticated settings page, --quit-idle for Setup, and the launcher
// contract in packaging/Tray.cs. Temporary folders only; no browser opens.
import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {randomBytes} from 'node:crypto';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listen, released, restartExitCode, refusedExitCode} from '../host/main.mjs';
import {controller} from '../host/control.mjs';

const main=join(import.meta.dirname,'..','host','main.mjs');
const launcherSource=readFileSync(new URL('../packaging/Tray.cs',import.meta.url),'utf8');
const setupSource=readFileSync(new URL('../packaging/Setup.cs',import.meta.url),'utf8');

function cli(dir,...args) {
  const node=args.at(-1)?.node ? args.pop().node : [];
  const env={...process.env,MADANG_HOST_HOME:dir,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'};
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  delete env.MADANG_HOST_SUPERVISOR;
  return new Promise(resolve=>execFile(process.execPath,[...node,'--',main,...args],{env,cwd:dir,windowsHide:true,timeout:45000},
    (error,stdout,stderr)=>resolve({code:error?(error.code??1):0,stdout:stdout.trim(),stderr})));
}

async function fixture(t,options={}) {
  const dir=mkdtempSync(join(tmpdir(),'madang-lifecycle-'));
  if (options.configured) writeFileSync(join(dir,'host.json'),JSON.stringify({origin:'https://127.0.0.1:1',hostId:'offline',
    name:'Fixture',providers:[],roots:[]}));
  const opened=[];
  const host=await listen(dir,url=>opened.push(url),{linkGap:0, ...options});
  t.after(async()=>{
    await host.stop();
    rmSync(dir,{recursive:true,force:true,maxRetries:4});
  });
  const {origin,control}=JSON.parse(readFileSync(join(dir,'control.json'),'utf8'));
  const command=path=>fetch(origin+'/command/'+path,{method:'POST',headers:{authorization:'Bearer '+control}});
  async function session() {
    const ticket=new URL(host.link()).hash.slice('#local='.length);
    const headers={Origin:origin,'Content-Type':'application/json'};
    const exchange=await fetch(origin+'/local/exchange',{method:'POST',headers:{...headers,Authorization:'Bearer '+ticket},body:'{}'});
    const token=(await exchange.json()).session;
    return (op,body)=>fetch(origin+'/local/'+op,{method:body===undefined?'GET':'POST',
      headers:{...headers,Authorization:'Bearer '+token},body:body===undefined?undefined:JSON.stringify(body)});
  }
  return {dir,host,opened,origin,command,session};
}

const settle=()=>new Promise(resolve=>setTimeout(resolve,50));

test('only the local login popup gets the one-shot redirect, regardless of navigation order',async t=>{
  const loginURL='https://dash.cloudflare.com/oauth2/auth?state=fixture';
  const accounts=[{id:'a'.repeat(32),name:'Example'}];
  let complete,started;
  const {session,origin,opened}=await fixture(t,{signIn:async(_dir,{opener})=>{
    started.resolve();
    await settle();
    opener(loginURL);
    await complete.promise;
    return {accounts};
  }});
  const api=await session();
  const headers={'sec-fetch-site':'same-origin','sec-fetch-dest':'document'};
  // Undici supplies its own Sec-Fetch-Mode. Use the Node HTTP client for a real navigation header.
  const navigate=async(id,extra={})=>{
    const {get}=await import('node:http');
    return new Promise((resolve,reject)=>{
      get(origin+'/cloud-login/'+id,{headers:{...headers,'sec-fetch-mode':'navigate',...extra}},
        res=>{res.resume();resolve(res);}).on('error',reject);
    });
  };
  assert.equal((await api('cloud-login',{windowId:'not-a-window'})).status,400);
  assert.equal((await api('cloud-login',{url:loginURL})).status,400);
  for(const first of [true,false]){
    started=Promise.withResolvers();
    complete=Promise.withResolvers();
    const windowId=randomBytes(16).toString('hex');
    const early=first?navigate(windowId):null;
    if(first) await settle();
    const post=api('cloud-login',{windowId});
    await started.promise;
    try {
      assert.equal((await navigate(windowId,{'sec-fetch-site':'cross-site'})).statusCode,403);
      assert.equal((await navigate(windowId,{'sec-fetch-mode':'cors'})).statusCode,403);
      assert.equal((await navigate(windowId,{'sec-fetch-dest':'iframe'})).statusCode,403);
      assert.equal((await navigate('b'.repeat(32))).statusCode,403);
      const popup=await (early??navigate(windowId));
      assert.equal(popup.statusCode,302);
      assert.equal(popup.headers.location,loginURL);
      assert.equal(popup.headers['cache-control'],'no-store');
      assert.equal(popup.headers['referrer-policy'],'no-referrer');
      assert.equal((await navigate(windowId)).statusCode,403);
    } finally {complete.resolve();}
    assert.deepEqual(await (await post).json(),{accounts});
    assert.deepEqual(opened,[]);
  }
  assert.deepEqual(await (await api('cloud-login',{})).json(),{accounts});
  assert.deepEqual(opened,[loginURL]);
});

test('Madang.exe is a windowless launcher that keeps the mutexes, commands and restart contract',()=>{
  for (const ui of ['NotifyIcon','ContextMenuStrip','ShowBalloonTip','Application.Run','ToolStrip']) assert.ok(!launcherSource.includes(ui),ui);
  assert.doesNotMatch(launcherSource,/tray|트레이/i);
  // Setup.cs derives the same names; Madang.exe from either version sees the other's host.
  assert.ok(launcherSource.includes('@"Local\\Madang-" + BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(Root.ToUpperInvariant())))'));
  assert.ok(launcherSource.includes('new Mutex(false, id + "-start")'));
  assert.ok(launcherSource.includes('new Mutex(false, id)'));
  assert.ok(setupSource.includes('id + "-start"'));
  for (const command of ['--open','--background','--status','--quit','--quit-idle','--settings','--connect']) assert.ok(launcherSource.includes('"'+command+'"'),command);
  assert.ok(launcherSource.includes('RestartRequested = '+restartExitCode+';'));
  assert.ok(launcherSource.includes('const string AfterRestart = "open/server";'));
  // Only the supervised host learns it may restart; any inherited value is removed first.
  assert.match(launcherSource,/Remove\("MADANG_HOST_SUPERVISOR"\);\s*if \(supervised\)\s*(?:\{\s*)?info\.EnvironmentVariables\["MADANG_HOST_SUPERVISOR"\] = "1";/);
  assert.ok(launcherSource.includes('Start("--background", true)'));
  assert.ok(launcherSource.includes('Start(command, false)'));
  assert.ok(launcherSource.includes('info.EnvironmentVariables["DOTNET_ADD_GLOBAL_TOOLS_TO_PATH"] = "false";'));
});

const csc=join(process.env.WINDIR??'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
test('Madang.exe starts a host again that ended unexpectedly, and ends with one that was stopped',{skip:!existsSync(csc)&&'csc not found'},t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-lifecycle-launcher-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  const options={cwd:dir,windowsHide:true,timeout:30000,env:{...process.env,MADANG_HOST_HOME:join(dir,'home'),DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'}};
  const build=(name,source,...more)=>execFileSync(csc,['/nologo','/codepage:65001','/out:'+join(dir,name),...more,source],options);
  build('Madang.exe',join(import.meta.dirname,'..','packaging','Tray.cs'),'/target:winexe','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll');
  // Stands in for the host: it is up at once and ends with the next code of the plan.
  writeFileSync(join(dir,'host.cs'),`using System; using System.IO;
    class Host { static int Main() {
      int n=File.Exists("starts") ? File.ReadAllText("starts").Length : 0;
      File.AppendAllText("starts","x");
      Console.WriteLine("ready");
      return Int32.Parse(File.ReadAllText("plan").Split(' ')[n]);
    } }`);
  build('node.exe',join(dir,'host.cs'));
  for (const plan of ['0','1 0','-1073741819 0']) {
    writeFileSync(join(dir,'plan'),plan);
    rmSync(join(dir,'starts'),{force:true});
    assert.equal(spawnSync(join(dir,'Madang.exe'),['--background'],{...options,stdio:'ignore'}).status,0,plan);
    assert.equal(readFileSync(join(dir,'starts'),'utf8').length,plan.split(' ').length,plan);
  }
});

test('the Start menu entry always opens this PC\'s settings, configured or not, cold or warm',async t=>{
  const settings=/^http:\/\/127\.0\.0\.1:\d+\/#local=([A-Za-z0-9_-]{43})$/;
  for (const configured of [false,true]) {
    const f=await fixture(t,{configured});
    // Cold launch (--open starting the host) calls host.open(); a warm launch
    // (--open or no argument while it runs) posts /command/open. Repeat both.
    f.host.open();
    for (let i=0;i<3;i++) assert.equal((await f.command('open')).status,200);
    f.host.open();
    await settle();
    assert.equal(f.opened.length,5,String(configured));
    for (const url of f.opened) assert.match(url,settings,String(configured));
    assert.ok(!f.opened.some(url=>url.includes('/console')),String(configured));
    // Every open carries its own one-shot ticket, and each one signs in.
    const tickets=f.opened.map(url=>url.match(settings)[1]);
    assert.equal(new Set(tickets).size,tickets.length);
    for (const ticket of tickets) {
      const exchange=await fetch(f.origin+'/local/exchange',{method:'POST',
        headers:{Origin:f.origin,'Content-Type':'application/json',Authorization:'Bearer '+ticket},body:'{}'});
      assert.equal(exchange.status,200,String(configured));
    }
    // A settings deep link still opens its section.
    assert.equal((await f.command('open/home')).status,200);
    await settle();
    assert.match(f.opened.at(-1),/#local=[A-Za-z0-9_-]{43}&section=home$/);
    assert.equal(f.opened.length,6);
  }
});

test('opening settings neither starts nor probes the work console; its button still does',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-lifecycle-'));
  const origin='http://127.0.0.1:1';
  writeFileSync(join(dir,'host.json'),JSON.stringify({origin,hostId:'pc_000000000001',token:'t',name:'Fixture',providers:[],roots:[]}));
  let starts=0;
  const local=()=>({async start(){starts++;return {origin};},running:()=>true,async stop(){}});
  const begin=async()=>({status:()=>({online:true,active:0,projects:0}),stop:async()=>{},requests:()=>[],refresh:async()=>{},discovered(){}});
  const opened=[];
  const service=controller(dir,{local,begin,opener:url=>opened.push(url)});
  t.after(async()=>{await service.stop();rmSync(dir,{recursive:true,force:true,maxRetries:4});});
  // The Start menu path has no console hook into the settings service any more.
  assert.equal(service.consoleLink,undefined);
  // The explicit console action in settings still answers with the console.
  for (let i=0;i<2;i++) assert.deepEqual(await service.handle('open'),{consoleUrl:origin+'/console'});
  assert.ok(starts>=1);
  assert.deepEqual(opened,[]);
});

test('the settings page learns what it may offer and rejects malformed stop requests',async t=>{
  const plain=await fixture(t);
  const call=await plain.session();
  const local=await (await call('status')).json();
  assert.deepEqual(local.hostControl,{stop:true,restart:false});
  assert.equal(local.programDir,join(import.meta.dirname,'..'));
  assert.equal(local.hostDataDir,plain.dir);
  const command=await (await plain.command('status')).json();
  assert.equal(command.hostControl,undefined);
  assert.equal(command.programDir,undefined);
  assert.equal(command.hostDataDir,undefined);
  assert.equal(command.active,0);
  for (const body of [{},{action:'quit'},{action:'stop',force:true},{action:'stop',active:-1},{action:'stop',active:'1'},{action:'stop',busy:1},{action:'Stop'}])
    assert.equal((await call('host',body)).status,400,JSON.stringify(body));
  const refused=await call('host',{action:'restart'});
  assert.equal(refused.status,409);
  assert.equal((await refused.json()).reason,'unsupported');
  // A web page cannot reach it: no session, or a foreign origin.
  const anonymous=await fetch(plain.origin+'/local/host',{method:'POST',headers:{Origin:plain.origin,'Content-Type':'application/json'},
    body:JSON.stringify({action:'stop',active:9,busy:true})});
  assert.equal(anonymous.status,403);
  const supervised=await fixture(t,{restart:true});
  assert.deepEqual((await (await (await supervised.session())('status')).json()).hostControl,{stop:true,restart:true});
});

test('stop from the page answers first, then closes the listener and releases the folder',async t=>{
  const {dir,host,origin,session}=await fixture(t);
  const call=await session();
  const response=await call('host',{action:'stop'});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{stopping:true});
  assert.equal(await host.closed,'stop');
  assert.ok(!existsSync(join(dir,'control.json')));
  assert.equal(await released(dir,0),true);
  await assert.rejects(fetch(origin+'/local/status'));
});

test('restart from the page ends with the restart code reason, and a new host can take the folder at once',async t=>{
  const {dir,host,session}=await fixture(t,{restart:true});
  const response=await (await session())('host',{action:'restart'});
  assert.deepEqual(await response.json(),{restarting:true});
  assert.equal(await host.closed,'restart');
  assert.equal(restartExitCode,75);
  const next=await listen(dir,()=>{});
  try {assert.ok(existsSync(join(dir,'control.json')));}
  finally {await next.stop();}
});

test('a running settings operation blocks stop and --quit-idle until the owner was told of it',async t=>{
  let aborted, entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const picker=(kind,language,signal)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{aborted=true;resolve('');});
    entered();
  });
  const {dir,host,command,session}=await fixture(t,{picker});
  const call=await session();
  const browsing=call('browse',{kind:'folder'}).catch(()=>null);
  await started;
  const refused=await call('host',{action:'stop'});
  assert.equal(refused.status,409);
  assert.equal((await refused.json()).reason,'busy');
  const idle=await command('quit-idle');
  assert.equal(idle.status,409);
  assert.equal((await idle.json()).refused,'busy');
  const viaCli=await cli(dir,'--quit-idle');
  assert.equal(viaCli.code,refusedExitCode);
  assert.equal(JSON.parse(viaCli.stdout).refused,'busy');
  assert.equal(JSON.parse(viaCli.stdout).running,true);
  assert.ok(existsSync(join(dir,'control.json')));
  const agreed=await call('host',{action:'stop',busy:true});
  assert.equal(agreed.status,200);
  assert.equal(await host.closed,'stop');
  assert.equal(aborted,true);
  await browsing;
});

test('--quit-idle stops an idle host and waits until it lets go of the folder',async t=>{
  const {dir,host}=await fixture(t);
  const result=await cli(dir,'--quit-idle');
  assert.equal(result.code,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{running:false,stopped:true});
  assert.equal(await host.closed,'stop');
  assert.equal(await released(dir,0),true);
  const again=await cli(dir,'--quit-idle');
  assert.equal(again.code,0);
  assert.deepEqual(JSON.parse(again.stdout),{running:false});
  const status=await cli(dir,'--status');
  assert.equal(status.code,1);
  assert.deepEqual(JSON.parse(status.stdout),{running:false});
});

test('--quit keeps its protocol and returns once the host is gone',async t=>{
  const {dir,host}=await fixture(t);
  const result=await cli(dir,'--quit');
  assert.equal(result.code,0,result.stderr);
  assert.equal(result.stdout,'');
  assert.equal(await released(dir,0),true);
  assert.equal(await host.closed,'stop');
  assert.equal((await cli(dir,'--quit')).code,1);
});

test('a host that holds the folder but does not answer is reported, not taken for stopped',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-lifecycle-hung-'));
  const host=await listen(dir,()=>{});
  t.after(async()=>{await host.stop();rmSync(dir,{recursive:true,force:true,maxRetries:4});});
  // The recorded port no longer answers, as after a crash of the listener alone.
  writeFileSync(join(dir,'control.json'),JSON.stringify({origin:'http://127.0.0.1:1',control:randomBytes(32).toString('base64url')}));
  for (const command of ['--quit-idle','--quit','--status']) {
    const result=await cli(dir,command);
    assert.equal(result.code,1,command);
    assert.deepEqual(JSON.parse(result.stdout),{running:true,error:'unresponsive'},command);
  }
  // The clock of this PC goes back while it waits for the host to let go.
  const real=Date.now();
  let asked=0;
  t.mock.method(Date,'now',()=>real-(asked++&&3600000));
  assert.equal(await Promise.race([released(dir,100),delay(3000,'still waiting')]),false);
});

test('a second host does not start on a lock file that may only be read',async t=>{
  const {dir,host}=await fixture(t),file=join(dir,'instance.sqlite');
  chmodSync(file,0o444);
  await host.stop();
  const second=await listen(dir,()=>{}).catch(e=>e);
  await second.stop?.();
  assert.ok([second.message,second.en].every(text=>text?.includes(file)));
});

test('a damaged lock file is named with what to do, and the host starts once it is gone',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-lifecycle-')),file=join(dir,'instance.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  writeFileSync(file,Buffer.alloc(8192));
  const refused=await listen(dir,()=>{}).then(host=>host.stop(),e=>e);
  assert.ok(refused?.message.includes(file) && /지우/.test(refused.message),refused?.message);
  assert.ok(refused.en?.includes(file) && /Delete it/.test(refused.en),refused.en);
  rmSync(file);
  await (await listen(dir,()=>{})).stop();
});

test('a host that ends by itself leaves the reason in the log of its data folder',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-lifecycle-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  // As soon as it is up.
  const crash=`import {existsSync} from 'node:fs';
    const wait=setInterval(()=>{if (existsSync(process.env.MADANG_HOST_HOME+'/control.json')) {clearInterval(wait);null.gone;}},20);`;
  const {code}=await cli(dir,'--background',{node:['--import','data:text/javascript,'+encodeURIComponent(crash)]});
  assert.notEqual(code,0);
  const {event,reason}=JSON.parse(readFileSync(join(dir,'host.log'),'utf8').trimEnd().split('\n').at(-1));
  assert.deepEqual([event.split(' ')[0],reason],['host-crashed','Cannot read properties of null ']);
});

test('a data folder that cannot be written is named on lines that Madang.exe shows; a damaged control file tells of no host',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'madang-lifecycle-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  writeFileSync(join(dir,'control.json'),'{"or');
  mkdirSync(join(dir,'instance.sqlite'));
  const status=await cli(dir,'--status');
  assert.deepEqual([status.code,status.stdout],[1,'{"running":false}']);
  const {code,stderr}=await cli(dir,'--background');
  const told=stderr.split(/\r?\n/).filter(line=>line.startsWith('MADANG_DATA: '));
  assert.deepEqual([code,told.length,told[0]?.endsWith(dir)],[1,2,true],stderr);
});

test('a host that hung makes up for no stop that was asked for meanwhile',async t=>{
  const {dir,host,origin,command}=await fixture(t);
  const {control}=JSON.parse(readFileSync(join(dir,'control.json'),'utf8'));
  for (const path of ['quit','quit-idle']) {
    const asked=connect(new URL(origin).port,'127.0.0.1');
    asked.end('POST /command/'+path+' HTTP/1.1\r\nHost: '+new URL(origin).host+'\r\nAuthorization: Bearer '+control+'\r\nContent-Length: 0\r\n\r\n');
    asked.on('connect',()=>setTimeout(()=>asked.destroy(),10));
    await new Promise(resolve=>asked.on('close',resolve));
  }
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal((await command('status')).status,200);
  assert.equal(await released(dir,0),false);
  await host.stop();
});
