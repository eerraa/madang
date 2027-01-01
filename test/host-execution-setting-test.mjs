// The permission of this PC is set here alone: "save" needs it, "status" reads it back, and the server hears of it in the catalog,
// never in the registration of this PC. Everything runs in a temporary home with a fake network; no server or browser is started.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {pageModules} from './page-modules.mjs';

const tmp=mkdtempSync(join(tmpdir(),'madang-permission-'));
const home=join(tmp,'home');
mkdirSync(join(home,'AppData','Roaming'),{recursive:true});
mkdirSync(join(home,'AppData','Local'),{recursive:true});
process.env.USERPROFILE=home;
process.env.HOME=home;
process.env.APPDATA=join(home,'AppData','Roaming');
process.env.LOCALAPPDATA=join(home,'AppData','Local');
assert.equal(homedir(),home);

const {controller}=await import('../host/control.mjs');
const {random, getJSON, saveJSON}=await import('../host/platform.mjs');
const {modes}=await import('../device/task.mjs');

// Loopback addresses with nothing listening: fetch is faked and the wake
// socket is refused locally, so nothing leaves this PC.
const paired={origin:'https://127.0.0.1:9',token:random(),hostId:'pc_aaaaaaaaaaaa'};
const owned={origin:'https://127.0.0.1:10',token:random(),hostId:'pc_bbbbbbbbbbbb',key:random()};
const requests=[];
const network=globalThis.fetch;
globalThis.fetch=async (url,init={})=>{
  const u=new URL(url), body=init.body?JSON.parse(init.body):{};
  assert.ok([paired.origin,owned.origin].includes(u.origin),'unexpected request to '+u.origin);
  requests.push({origin:u.origin,path:u.pathname,body,raw:String(init.body ?? '')});
  if (u.pathname==='/device/v1/sync') return Response.json({ok:true,rooms:[],pending:[],cancelled:[]});
  assert.equal(u.pathname,'/console/admin');
  if (body.op==='host-status') return Response.json({ok:true,exists:false});
  if (body.op==='owner-state') return Response.json({ok:true,configured:true,enabled:false});
  if (body.op==='host') return Response.json({ok:true});
  throw new Error('unexpected admin operation '+body.op);
};
test.after(()=>{globalThis.fetch=network;rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200});});

let count=0;
// A host folder holding an existing installation's host.json.
function install(t,extra={}) {
  const dir=join(tmp,'host'+(++count));
  mkdirSync(dir,{recursive:true});
  saveJSON(join(dir,'servers.json'),[paired,owned]);
  saveJSON(join(dir,'host.json'),{origin:paired.origin,token:paired.token,hostId:paired.hostId,name:'PC',
    roots:[],providers:[],permission:'full',pcWorkspace:false,discoverGit:false,userProviders:false,...extra});
  const service=controller(dir);
  t.after(()=>service.stop());
  const stored=()=>getJSON(join(dir,'host.json'));
  const raw=()=>readFileSync(join(dir,'host.json'),'utf8');
  return {dir,service,stored,raw};
}
const settings=(extra={})=>({origin:paired.origin,roots:[],providers:[],name:'PC',permission:'ask-write',pcWorkspace:false,discoverGit:false,
  userProviders:false,autoStart:false,...extra});

test('a new PC only reads, and each permission is stored, read back and told to the server in the catalog alone',async t=>{
  const fresh=controller(join(tmp,'fresh'));
  t.after(()=>fresh.stop());
  assert.equal((await fresh.handle('status')).permission,'read');
  const {dir,service,stored}=install(t);
  assert.equal((await service.handle('status')).permission,'full');
  const before=requests.length;
  for (const origin of [paired.origin,owned.origin]) for (const permission of modes) {
    await service.handle('save',settings({origin,permission}));
    assert.deepEqual([stored().permission,(await service.handle('status')).permission],[permission,permission]);
    assert.equal(requests.findLast(r=>r.body.catalog).body.catalog.permission,permission);
  }
  const others=requests.slice(before).filter(r=>r.path!=='/device/v1/sync');
  assert.ok(others.some(r=>r.body.op==='host'));
  assert.ok(!others.some(r=>r.raw.includes('permission')));
  assert.ok(!readFileSync(join(dir,'servers.json'),'utf8').includes('permission'));
});

test('an invalid permission is refused before anything changes',async t=>{
  const {service,raw}=install(t,{permission:'agent'});
  await service.handle('status');
  const before=raw(),sent=requests.length;
  for (const permission of ['checked','blocked','full ','Agent','',undefined,null,false,true,0,['agent'],{value:'agent'}])
    await assert.rejects(service.handle('save',settings({permission})),{message:'이 PC 권한을 확인하세요.'},String(permission));
  assert.deepEqual([raw(),requests.slice(sent).filter(r=>r.path!=='/device/v1/sync')],[before,[]]);
  assert.equal((await service.handle('status')).permission,'agent');
});

test('two tabs that change different fields both keep theirs, also when they save at the same time', async t=>{
  const {service,stored}=install(t,{providers:[{id:'tool',name:'Tool',host:'codex',args:[],models:[],enabled:false,manualOnly:true}]});
  let meanwhile,running=0;
  const page=pageModules(t,async(op,body)=>{
    running++;
    try {
      const answer=await service.handle(op,body);
      if (op==='status' && meanwhile) {const other=meanwhile; meanwhile=undefined; await other();}
      return answer;
    } finally {running--;}
  });
  // A save that went through reads once more what is saved, and that one is over, too.
  const saved=async tab=>{const r=await tab.save(); while(running) await new Promise(setImmediate); return r;};
  const [a,b]=await Promise.all(['a','b'].map(async name=>{
    const {S,page:shown,draftFrom,snapshot,rebaseDraft}=await page('core/store.js',name);
    const {know,save}=await page('core/api.js',name);
    S.draft=draftFrom(S.status=await service.handle('status'));
    S.saved=snapshot();
    // What a status that was read does to the draft (shell.js).
    shown.takeStatus=st=>{S.status=st;rebaseDraft(st);};
    const at={};
    return {at,draft:S.draft,save:()=>save(S.draft,S.saved,{at,draw(){},apply(values){S.saved=JSON.stringify(values);know(values);}})};
  }));
  a.draft.providers[0].name='Renamed';
  b.draft.providers[0].manualOnly=false;
  await saved(a);
  await saved(b);
  assert.deepEqual([stored().providers[0].name,stored().providers[0].manualOnly],['Renamed',false]);
  // The other tab saves between this one's look at what is saved and its own save.
  a.draft.name='Renamed PC';
  b.draft.discoverGit=true;
  meanwhile=a.save;
  await saved(b);
  assert.deepEqual([stored().name,stored().discoverGit,stored().providers[0].name],['Renamed PC',true,'Renamed']);
  // Both the same one in that moment: the later of the two is told, and nothing of the other's is overwritten.
  a.draft.name='Name of a';
  b.draft.name='Name of b';
  meanwhile=a.save;
  assert.equal(await saved(b),null);
  assert.deepEqual([stored().name,b.at.note.tone],['Name of a','warn']);
  assert.match(b.at.note.text,/다른 창에서 같은 설정을 바꿔 저장하지 않았습니다/);
  assert.equal(b.draft.name,'Name of b','what was typed stays');
  await saved(b);
  assert.equal(stored().name,'Name of b','once it has been seen it may be saved over it');
  await assert.rejects(service.handle('save',settings({revision:'old'})),{kind:'settings_changed'});
});
