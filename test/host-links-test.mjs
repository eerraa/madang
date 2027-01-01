import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {request as httpRequest} from 'node:http';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {runInNewContext} from 'node:vm';
import {listen, protocolCommand} from '../host/main.mjs';

const main=join(import.meta.dirname,'..','host','main.mjs');
const execute=promisify(execFile);
const sections=['home','providers','policy','roots','server','security','permissions','dots','automation'];
const scheme='madang://settings/';
const helper=await readFile(new URL('../host/ui/local.js',import.meta.url),'utf8');
const languageScript=await readFile(new URL('../src/console/language.js.txt',import.meta.url),'utf8');
const launcherSource=await readFile(new URL('../packaging/Tray.cs',import.meta.url),'utf8');
const navigationSource=await readFile(new URL('../src/console/navigation.js.txt',import.meta.url),'utf8');

test('language follows the PC or the browser and falls back to English',()=>{
  function load(language, preference, systemLanguage) {
    const local = systemLanguage !== undefined;
    const root = {
      dataset:{language:local ? preference : undefined,systemLanguage},
      hasAttribute:key=>key==='data-system-language' && local,
    };
    const window={};
    const document={documentElement:root,querySelectorAll:()=>[]};
    const localStorage={getItem:key=>{
      assert.equal(local,false);
      assert.equal(key,'madang.language');
      if(preference==='blocked') throw Error('storage blocked');
      return preference;
    }};
    runInNewContext(languageScript,{window,document,navigator:{language},localStorage});
    assert.equal(root.lang,window.madangEnglish?'en':'ko');
    return root.lang;
  }
  for(const [language,expected] of [['ko-KR','ko'],['KO','ko'],['en-GB','en'],['fr-FR','en'],['ja','en'],['','en']]) {
    assert.equal(load(language,'auto'),expected);
    assert.equal(load('ko-KR','auto',language),expected);
  }
  assert.equal(load('ja','ko'),'ko');
  assert.equal(load('ko','en','ko'),'en');
  assert.equal(load('ko','blocked'),'ko');
  assert.equal(load('fr','bad'),'en');
});

async function fixture(t, options={linkGap:0}) {
  const dir=await mkdtemp(join(tmpdir(),'madang-settings-'));
  const opened=[];
  const host=await listen(dir,url=>opened.push(url),options);
  t.after(async()=>{
    await host.stop();
    await rm(dir,{recursive:true,force:true,maxRetries:4});
  });
  const env={...process.env,MADANG_HOST_HOME:dir,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'};
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const cli=(...args)=>execute(process.execPath,['--',main,...args],{env,cwd:dir,windowsHide:true,timeout:6000});
  const {origin,control}=JSON.parse(await readFile(join(dir,'control.json'),'utf8'));
  return {host,opened,cli,origin,control,dir};
}

function loadHelper(url) {
  const location=new URL(url), window={};
  const history={replaceState(_,__,path){location.href=new URL(path,location).href;}};
  const localFetch=(path,init)=>fetch(location.origin+path,{
    ...init,headers:{...init.headers,Origin:location.origin,'Sec-Fetch-Site':'same-origin'},
  });
  runInNewContext(helper,{location,history,window,fetch:localFetch});
  assert.equal(location.href,location.origin+'/');
  return window;
}

test('PC language survives port changes, keeps the selected tab and requires local management access', async t=>{
  const {host,origin,dir}=await fixture(t);
  const page=loadHelper(host.link());
  const html=async()=> (await fetch(origin)).text();
  assert.match(await html(), /data-system-language="(en|ko)" data-language="auto"/);
  const res=await fetch(origin+'/local/language',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({language:'en',section:'security'})});
  assert.equal(res.status,403);
  for (const language of ['ja','',null,['ko']]) {
    await assert.rejects(page.madangLocal('language',{language,section:'security'}));
  }
  await assert.rejects(page.madangLocal('language',{language:'en',section:'other'}));
  for (const language of ['en','ko','auto']) {
    const {url}=await page.madangLocal('language',{language,section:'security'});
    const next=loadHelper(url);
    assert.equal(next.madangSection,'security');
    assert.equal((await next.madangLocal('status')).configured,false);
    const markup=await html();
    const system=markup.match(/data-system-language="(en|ko)"/)[1];
    assert.ok(markup.includes('<html lang="'+(language==='auto'?system:language)+'"'));
    assert.ok(markup.includes('data-language="'+language+'"'));
  }
  await page.madangLocal('language',{language:'en',section:'home'});
  await host.stop();
  const reopened=await listen(dir);
  try {
    const markup=await (await fetch(new URL(reopened.link()).origin)).text();
    assert.ok(markup.includes('data-language="en"'));
  } finally {await reopened.stop();}
});

test('a page tab changes language through an unsectioned link', async t=>{
  const {host,origin,opened,control}=await fixture(t);
  const page=loadHelper(host.link());
  // Exact 'ilson' only; near spellings stay refused.
  for (const section of ['Ilson','ilson ','ilson/','permissions/','ilson&section=home'])
    await assert.rejects(page.madangLocal('language',{language:'en',section}));
  for (const language of ['en','ko','auto']) {
    const {url}=await page.madangLocal('language',{language,section:'ilson'});
    assert.equal(new URL(url).origin,origin);
    assert.match(new URL(url).hash,/^#local=[A-Za-z0-9_-]{43}$/);
    // The fresh link is one use and carries no section.
    const next=loadHelper(url);
    assert.equal(next.madangSection,undefined);
    assert.equal((await next.madangLocal('status')).configured,false);
    await assert.rejects(loadHelper(url).madangLocal('status'),/만료/);
    assert.ok((await (await fetch(origin)).text()).includes('data-language="'+language+'"'));
  }
  // 'ilson' never became a link, launch or protocol section.
  assert.throws(()=>host.link('ilson'));
  const open=await fetch(origin+'/command/open/ilson',{method:'POST',headers:{Authorization:'Bearer '+control}});
  assert.equal(open.status,403);
  assert.equal(opened.length,0);
});

test('the language picker keeps a page tab across the reload, also without IndexedDB', async ()=>{
  async function change(tabId, url, pageTab=false) {
    let state=null, href='http://127.0.0.1:1/', reloaded=0, sent;
    let onChange;
    const select={options:[],add(o){this.options.push(o);},setAttribute(){},addEventListener(_,f){onChange=f;},value:'auto',disabled:false};
    const el=()=>({className:'',textContent:'',append(){},replaceChildren(){},closest:()=>null});
    const container={...el(),closest:()=>null,replaceChildren(){}};
    const root={dataset:{language:'auto',systemLanguage:'ko'},hasAttribute:k=>k==='data-system-language'};
    const document={documentElement:root,createElement:t=>t==='select'?select:el(),
      querySelector:sel=>sel==='#m-tabs [aria-selected=true]'?{id:'tab-'+tabId,hasAttribute:k=>pageTab&&k==='data-page-tab'}:(sel==='#savebar'||sel==='#working')?{hidden:true}:null,
      querySelectorAll:sel=>sel==='[data-language-picker]'?[container]:[]};
    // The page's own way to ask the Host (core/api.js); null: it was not saved.
    const window={madangSetLanguage:async(language,section)=>{sent={op:'language',body:{language,section}};return {url};}};
    const history={replaceState(s,_,u){state=s;href=new URL(u,href).href;}};
    function Option(text,value){return {text,value};}
    runInNewContext(languageScript,{window,document,navigator:{language:'ko'},history,location:{reload(){reloaded++;}},Option,
      alert(){throw Error('alert');},confirm:()=>true});
    select.value='en';
    await onChange();
    assert.equal(reloaded,1);
    return {sent,state,href};
  }
  // Objects made inside the VM context have its prototypes.
  const plain=value=>JSON.parse(JSON.stringify(value));
  const url='http://127.0.0.1:1/#local='+'a'.repeat(43);
  const other=await change('security',url+'&section=security');
  assert.deepEqual(plain(other.sent.body),{language:'en',section:'security'});
  assert.equal(other.state,null);
  // Automation is a page tab too: the Host gets the existing 'ilson' request, the history entry keeps the tab.
  const work=await change('automation',url,true);
  assert.deepEqual(plain(work.sent.body),{language:'en',section:'ilson'});
  assert.deepEqual(plain(work.state),{madangTab:'automation'});
  assert.equal(work.href,url);
  // The local bridge then consumes the one-use fragment and keeps only the allowlisted tab.
  let kept, path;
  const location=new URL(url), window={};
  runInNewContext(helper,{location,window,fetch:()=>Promise.reject(Error('offline')),
    history:{state:work.state,replaceState(s,_,p){kept=s;path=p;}}});
  assert.deepEqual(plain(kept),{madangTab:'automation'});
  assert.equal(path,'/');
  assert.equal(window.madangSection,undefined);
  runInNewContext(helper,{location:new URL(url),window:{},fetch:()=>Promise.reject(Error('offline')),
    history:{state:{madangTab:'other'},replaceState(s){kept=s;}}});
  assert.equal(kept,null);
});

test('registry command starts Madang.exe by quoted absolute path with exactly one literal URI argument',()=>{
  assert.equal(protocolCommand('C:\\앱 폴더\\Madang'),'"C:\\앱 폴더\\Madang\\Madang.exe" --settings "%1"');
  for (const bad of ['..\\app','C:folder','\\\\server\\folder','C:\\other\\..\\app','C:\\a" --quit','C:\\%1','C:\\a\nb']) {
    assert.throws(()=>protocolCommand(bad));
  }
});

test('Madang.exe and the host support all console settings destinations',()=>{
  const list=launcherSource.match(/SettingsSections = \{([^}]*)\}/)[1].match(/"[^"]*"/g).map(v=>v.slice(1,-1));
  assert.deepEqual([...list].sort(),[...sections].sort());
  assert.ok(launcherSource.includes('SettingsPrefix = "'+scheme+'"'));
  assert.ok(launcherSource.includes('"--settings"'));
  // An ordinal match of the whole argument: no Uri parsing, unescaping or case folding.
  assert.ok(launcherSource.includes('String.Equals(section, known, StringComparison.Ordinal)'));
  assert.doesNotMatch(launcherSource,/new Uri\(|Uri\.TryCreate|UnescapeDataString/);
  // Windows installation folder matching ignores case. Settings URIs never do.
  const parser=launcherSource.match(/private static string SettingsSection\([^]*?\n    \}/)?.[0];
  assert.ok(parser?.includes('StartsWith(SettingsPrefix, StringComparison.Ordinal)'));
  assert.doesNotMatch(parser,/OrdinalIgnoreCase|ToLower|ToUpper/);
  // The relay goes only to the recorded loopback origin, with no proxy and no redirect.
  assert.ok(launcherSource.includes('request.Proxy = null;'));
  assert.ok(launcherSource.includes('request.AllowAutoRedirect = false;'));
  assert.ok(launcherSource.includes(String.raw`"\"origin\"\\s*:\\s*\"(http://127\\.0\\.0\\.1:[0-9]{1,5})\""`));
  // The general settings menu retains its existing home and security destinations.
  const offered=[...navigationSource.matchAll(/\['(home|security)', t\(/g)].map(m=>m[1]);
  assert.deepEqual(offered.sort(),['home','security']);
  assert.ok(navigationSource.includes("href: 'madang://settings/' + v"));
});

const csc=join(process.env.WINDIR??'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
test('Madang.exe --settings relays exact section names and links to the host',{skip:!existsSync(csc)&&'csc not found'},async t=>{
  const {dir,opened}=await fixture(t);
  const exe=join(dir,'Madang.exe');
  const env={...process.env,MADANG_HOST_HOME:dir,DOTNET_CLI_HOME:dir,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'};
  const options={env,windowsHide:true,timeout:10000};
  await execute(csc,['/nologo','/target:winexe','/codepage:65001','/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll','/out:'+exe,join(import.meta.dirname,'..','packaging','Tray.cs')],options);
  for(const section of ['dots','automation']) {
    for(const arg of [section,scheme+section]) {
      await execute(exe,['--settings',arg],options);
      assert.equal(opened.length,1);
      assert.equal(new URLSearchParams(new URL(opened.pop()).hash.slice(1)).get('section'),section);
    }
  }
  for(const arg of ['Dots','automation/',scheme+'dots?x=1'])
    await assert.rejects(execute(exe,['--settings',arg],options),e=>e.code===2);
  assert.equal(opened.length,0);
  // A new connection: a proper name goes along, anything else is left out, and more arguments are refused.
  for(const [args,name] of [[[],''],[['dot2'],'dot2'],[['A_b-9'],'A_b-9'],[['x'.repeat(40)],'x'.repeat(40)],
    ...['x'.repeat(41),'a b','한글','a/b','../quit','a&section=home','a"b',''].map(bad=>[[bad],''])]) {
    await execute(exe,['--connect',...args],options);
    assert.equal(opened.length,1);
    assert.match(new URL(opened[0]).hash,/^#local=[A-Za-z0-9_-]{43}&section=dots&connect=[A-Za-z0-9_-]*$/);
    assert.equal(new URLSearchParams(new URL(opened.pop()).hash.slice(1)).get('connect'),name);
  }
  await assert.rejects(execute(exe,['--connect','dot','--quit'],options),e=>e.code===2);
  assert.equal(opened.length,0);
});

test('a new connection asked for by another program opens the Dot tab once, with the name as a suggestion',async t=>{
  const {opened,cli,origin,control}=await fixture(t);
  for (const [args,name] of [[[],''],[['dot2'],'dot2'],[['a b'],''],[['x'.repeat(41)],'']]) {
    await cli('--connect',...args);
    assert.equal(opened.length,1);
    const page=loadHelper(opened.pop());
    assert.equal(page.madangSection,'dots');
    assert.equal(page.madangConnect,name);
  }
  const plain=loadHelper((await cli('--open'),opened.pop()));
  assert.equal(plain.madangConnect,undefined);
  await assert.rejects(cli('--connect','dot','more'),e=>e.code===1);
  for (const headers of [{},{authorization:'Bearer '+control,origin},{authorization:'Bearer '+control,origin:'https://unrelated.example'}])
    assert.equal((await fetch(origin+'/command/connect/dot',{method:'POST',headers})).status,403);
  assert.equal(opened.length,0);
});

test('a settings link relays to the existing host and one-use fragments select the UI section',async t=>{
  const {opened,origin,control,host}=await fixture(t);
  for (const section of sections) {
    // The request Madang.exe makes for a madang: link.
    assert.equal((await fetch(origin+'/command/open/'+section,{method:'POST',headers:{Authorization:'Bearer '+control}})).status,200);
    assert.equal(opened.length,1);
    const url=opened.pop();
    assert.equal(new URL(url).origin,origin);
    assert.equal(new URL(url).search,'');
    assert.match(new URL(url).hash,/^#local=[A-Za-z0-9_-]{43}&section=[a-z]+$/);
    const page=loadHelper(url);
    assert.equal(page.madangSection,section);
    assert.equal((await page.madangLocal('status')).configured,false);
    assert.equal((await page.madangLocal('status')).configured,false);
    await assert.rejects(loadHelper(url).madangLocal('status'),/만료/);
  }
  const oldLink=host.link();
  assert.match(new URL(oldLink).hash,/^#local=[A-Za-z0-9_-]{43}$/);
  const old=loadHelper(oldLink);
  assert.equal(old.madangSection,undefined);
  assert.equal((await old.madangLocal('status')).configured,false);
  const invalid=host.link()+'&section=other';
  await assert.rejects(loadHelper(invalid).madangLocal('status'),/Madang\.exe를 두 번 클릭|double-click Madang\.exe/);
  assert.throws(()=>host.link('bad'));
});

test('settings links open at most one page per gap while Start menu opens are not limited',async t=>{
  const {opened,origin,control}=await fixture(t,{linkGap:400});
  // The request Madang.exe sends with HttpWebRequest: no Origin, an empty body and Connection: close.
  const post=path=>new Promise((resolve,reject)=>{
    const req=httpRequest(origin+'/command/'+path,{method:'POST',headers:{
      Authorization:'Bearer '+control,'Content-Length':'0',Connection:'close'}},res=>{res.resume();resolve(res.statusCode);});
    req.on('error',reject);
    req.end();
  });
  assert.equal(await post('open/home'),200);
  assert.equal(await post('open/policy'),200);
  assert.equal(await post('open/policy'),200);
  assert.equal(opened.length,1);
  assert.match(opened[0],/&section=home$/);
  assert.equal(await post('open'),200);
  assert.equal(await post('open'),200);
  assert.equal(opened.length,3);
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.equal(await post('open/security'),200);
  assert.equal(opened.length,4);
  assert.match(opened[3],/&section=security$/);
});

test('invalid arguments, missing control tokens and web origins cannot launch any settings page',async t=>{
  const {opened,cli,origin,control}=await fixture(t);
  for (const args of [['--protocol',scheme+'home'],['--open',scheme+'home']])
    await assert.rejects(cli(...args),e=>e.code===1);
  const authorization='Bearer '+control;
  const request=(path,headers)=>fetch(origin+'/command/open/'+path,{method:'POST',headers});
  for(const response of [
    await request('home',{}),
    await request('providers',{authorization,origin}),
    await request('roots',{authorization,origin:'https://unrelated.example'}),
    await request('server?other',{authorization}),
    await request('unknown',{authorization}),
  ]) assert.equal(response.status,403);
  assert.equal(opened.length,0);
  assert.equal(JSON.parse((await cli('--status')).stdout).running,true);
});
