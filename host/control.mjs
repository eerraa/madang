import {existsSync, renameSync, lstatSync, rmSync, mkdirSync, openSync, fstatSync, readSync, closeSync} from 'node:fs';
import {lstat, realpath} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {homedir, hostname} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {modes} from '../device/task.mjs';
import {leadBroker,moveLeads} from './lead-broker.mjs';
import {InputError, PlaceError, ensure, root, autoStart, autoStartEnabled, hostLog, localServer, random, getJSON, saveJSON, browse, openBrowser, shownError, told} from './platform.mjs';
import {detectProviders, validateProvider, providerAvailable, loginProvider, listModels, defaultHomes, providerEfforts} from './providers.mjs';
import {startHost} from './runtime.mjs';
import {serverFolder} from './folders.mjs';
import {inside} from './work-copy.mjs';
import {cloudLogin, cloudWorkers, deployCloud, recoverCloud} from './cloud.mjs';
import {ownerKey} from './owner-key.mjs';
import {dotStatusErrors, lostAnswer, ownerRpc, post} from './owner-rpc.mjs';
import {display, hostId, originOf, pairErrors, pairings} from './pairing.mjs';
import {ownerCommands} from './owner-admin.mjs';
import {dotCommands} from './dots.mjs';
import {sha256} from './work-contract.mjs';
import {checkClient, installSkill, refreshSkill, skillFiles, skillState} from '../install-skill.mjs';

// The usage skill goes only to these fixed folders under the user's home.
// No request supplies a path, and nothing is installed through a link.
// 'skill-copy' replaces only a Madang skill link itself with a copy.
// Pi reads the same shared folder as Codex, so both report one installation.
const skillHosts={codex:['.agents','skills'],claude:['.claude','skills'],
  agy:['.gemini','antigravity-cli','skills'],pi:['.agents','skills']};
const skillsRequest=z.strictObject({});
const skillInstallRequest=z.strictObject({host:z.enum(['codex','claude','agy','pi'])});
function skillSource() {
  const base=homedir();
  ensure(isAbsolute(base),'홈 폴더를 확인하세요.');
  // The Windows bundle runs its own node.exe, which is not on PATH.
  const bundled=process.platform==='win32' && process.execPath.toLowerCase()===join(root,'node.exe').toLowerCase();
  return {base,client:root,node:bundled?process.execPath:undefined};
}
function skillStates() {
  let source, files;
  try {
    source=skillSource();
    checkClient(source.client);
    files=skillFiles(source.client,{node:source.node});
  } catch {}
  return {skills:Object.entries(skillHosts).map(([host,parts])=>({host,
    state:files?skillState(join(source.base,...parts,'madang'),files,{base:source.base}):'unavailable'}))};
}
// At installed Host startup, bring this installation's own outdated copies up
// to date. Every other state, and copies of another installation, stay as they
// are; refreshSkill decides. A failure skips that folder and never blocks startup.
export function refreshInstalledSkills() {
  let source;
  try {source=skillSource();} catch {return 0;}
  let updated=0;
  for (const target of new Set(Object.values(skillHosts).map(parts=>join(source.base,...parts)))) {
    try {if (refreshSkill({target,client:source.client,node:source.node,base:source.base})===true) updated++;}
    catch {}
  }
  return updated;
}
// Copyable start instructions are read from one fixed file next to this module,
// only when asked. The request carries nothing: no path, target or permission.
const instructionKeys=['dot/START.md','dot/SUBSCRIBE.md'];
const instructionsRequest=z.strictObject({});
const instructionText=z.string().max(262144).refine(s=>s.trim().length>0 && !s.includes('\0') && s.isWellFormed());
const instructionsFile=z.strictObject(Object.fromEntries(instructionKeys.map(k=>[k,instructionText])));
const instructionsLimit=2097152;
function readInstructions(path) {
  const missing='지침 파일을 찾을 수 없습니다. 마당을 다시 설치하세요.';
  const invalid='지침 파일이 올바르지 않습니다. 마당을 다시 설치하세요.';
  let data;
  try {
    const file=lstatSync(path);
    if (file.isFile() && file.size<=instructionsLimit) {
      const fd=openSync(path,'r');
      try {
        const {size}=fstatSync(fd);
        if (size<=instructionsLimit) {
          const buffer=Buffer.alloc(size);
          if (readSync(fd,buffer,0,size,0)===size) data=buffer;
        }
      } finally {closeSync(fd);}
    }
  } catch {}
  ensure(data,missing);
  let parsed;
  try {parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(data));} catch {}
  ensure(parsed && typeof parsed==='object' && !Array.isArray(parsed) &&
    Object.getPrototypeOf(parsed)===Object.prototype,invalid);
  const result=instructionsFile.safeParse(parsed);
  ensure(result.success && Object.keys(parsed).length===instructionKeys.length,invalid);
  return {texts:Object.fromEntries(instructionKeys.map(k=>[k,result.data[k]]))};
}

// A project folder the way this PC writes it, so that it is one folder however it was typed or picked. One that is known already (saved,
// or chosen in a page) stays while it cannot be opened, or a drive that is away would bar every other setting. One of a mapped drive goes
// by the name of its server and is not even looked at: with the server away that takes some 20 seconds. The agents look at each of them
// again at every use.
async function directory(p,dir,known) {
  let path=known.includes(p)?p:undefined;
  if (typeof p==='string' && isAbsolute(p) && !/^[/\\]{2}/.test(p)) try {
    if ((await lstat(p)).isDirectory()) path=await realpath(p);
  } catch {}
  if (!path) throw new PlaceError(
    `이 폴더는 프로젝트로 쓸 수 없습니다: ${p}\n경로를 확인하세요. 네트워크 폴더는 드라이브로 연결한 뒤 그 드라이브에서 고르세요.`,
    `This folder cannot be a project: ${p}\nCheck the path. Connect a network folder as a drive first, then choose it on that drive.`);
  ensure(!inside(dir,path),'마당 설정 폴더는 프로젝트로 쓸 수 없습니다.');
  return path;
}

// Every operation the settings page can ask of handle(), with its rules in
// one place. beside: it may run while a settings change does; anything else runs
// alone, so a second click or tab cannot start another change. cancel: main.mjs
// ends it when the page that asked goes away; anything else runs to its end, so
// a closed tab never leaves a change half done. dots: it changes how the Dots
// stand, so nothing read of them before is given out after it (host/dots.mjs).
const besideAll={beside:true}, read={beside:true,cancel:true}, change={}, dotChange={dots:true};
export const OPERATIONS={
  status:read, 'dot-status':read, 'dot-workers':read,
  models:besideAll, detect:besideAll, folder:besideAll, draft:besideAll, skills:besideAll, instructions:besideAll, 'owner-status':besideAll,
  'dot-memo':change,
  // These two only read the current state.
  security:{beside:b=>!!b && (Object.keys(b).length===0 || b.action==='accept-status'),dots:true},
  // They wait for the owner in a window of their own.
  browse:{cancel:true}, 'cloud-login':{cancel:true}, 'cloud-workers':{cancel:true},
  save:change, deploy:change, 'cloud-recover':change, local:change, 'local-port':change, 'owner-setup':change, pair:change, 'pair-confirm':change, dismiss:change, open:change, check:change,
  login:change, 'skill-install':change, 'skill-copy':change,
  'dot-role':dotChange, 'dot-disconnect':dotChange, 'dot-revoke-all':dotChange, 'dot-worker-check':change, 'dot-worker-retire':change,
  // Without a value it only reads what is saved.
  'dot-look':{beside:b=>b?.look===undefined,dots:true},
  'lead-policy':{beside:b=>b?.revision===undefined},
  'keys-list':read, 'archive-status':read,
  'key-revoke':change, 'label-release':change,
};

// Provisioning authority stays separate from the agent configuration. Pairing
// a second PC never gives it a root credential, even after a restart.
// opener, local and begin replace the browser, the local server and the
// runtime in tests, and settle the pause until a server knows its new keys;
// the Host always uses the defaults.
const takeOverTries=40;
export function controller(dir,{instructions=join(import.meta.dirname,'instructions.json'),picker=browse,
  opener=openBrowser,local:localFactory=localServer,begin=startHost,login=cloudLogin,settle=1000}={}) {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const file=join(dir,'host.json'), records=join(dir,'servers.json'), cloudFile=join(dir,'deployment.json');
  const draft=join(dir,'draft.json');
  const managed=getJSON(records,[]), abort=new AbortController(), log=hostLog(dir);
  let config=getJSON(file,null), runtime, loading, failure, closed=false, accounts=[], busy=false;
  const find=origin=>managed.find(s=>s.origin===origin);
  const local=localFactory(dir,{ownerKey:()=>ownerKey(dir),
    saved:()=>[find(config?.origin),...managed].find(s=>s?.key && s.origin.startsWith('http:'))});
  const remember=s=>{
    const old=find(s.origin);
    if (old) Object.assign(old,s);
    else managed.push(s);
    saveJSON(records,managed);
    return old || s;
  };
  const consoleUrl=s=>s.origin+'/console';
  const chosen=new Set(), folder=p=>directory(p,dir,[...(config?.roots ?? []),...chosen]);
  // What was typed into the first setup. A damaged one is not worth the whole page: it is dropped, and the page says so once.
  function unfinished() {
    try {return {wizard:getJSON(draft,null)};}
    catch(e) {
      if (e.kind!=='damaged') throw e;
      rmSync(draft,{force:true});
      return {wizard:null,wizardLost:true};
    }
  }
  // What the other modules need of what is kept here; config and closed change, so they are asked for each time.
  const pc={dir,signal:abort.signal,local:{start:startLocal},managed,find,remember,config:()=>config,closed:()=>closed};
  const rpc=ownerRpc(pc), {admin,ownerState,signed,dotServer,dotTarget,rootTool}=rpc;
  const pairs=pairings(pc), owner=ownerCommands(rpc), dots=dotCommands(pc,rpc);
  // A server this PC has just made, or taken over with the owner's Cloudflare account. What it had here before stays.
  const adopt=(origin,key)=>{
    const old=find(origin);
    remember({origin,key,pending:undefined,approved:undefined,superseded:undefined,ownerPending:true,
      ...(!old && {token:random(),hostId:hostId()}),...(origin!==config?.origin && {provisioning:true})});
  };
  // failure: why the PC could not start with this configuration. It says more than what the runtime sees of it.
  const state=()=>({configured:!!config,online:false,active:0,...runtime?.status(),...shownError(failure)});
  // The local server. With another port it has another address, and what this PC keeps for it goes along.
  async function startLocal() {
    let s;
    try {s=await local.start();} catch(e) {
      // Where nothing uses its address, a port that is taken is no question for the owner.
      if (e.kind!=='local_port' || config?.origin.startsWith('http:')) throw e;
      await local.move();
      s=await local.start();
    }
    const server=managed.find(m=>m.key===s.key && m.origin.startsWith('http:') && m.origin!==s.origin);
    if (server) {
      for (const parent of [join(dir,'rooms'),join(homedir(),'Madang')]) {
        const [from,to]=[server,s].map(({origin})=>join(parent,serverFolder(origin,server.hostId)));
        if (existsSync(from) && !existsSync(to)) renameSync(from,to);
      }
      if (config?.origin===server.origin) {
        config={...config,origin:s.origin};
        saveJSON(file,config);
      }
      moveLeads(dir,server.origin,s.origin);
      // Last: an address that is not the server's own brings a start that was cut off back here.
      // Who its local leads are is told from its first address.
      server.first??=server.origin;
      server.origin=s.origin;
      saveJSON(records,managed);
    }
    return s;
  }
  async function start() {
    if (!config || closed) return;
    if (config.origin.startsWith('http:')) {
      const s=await startLocal(), known=find(config.origin)?.key;
      ensure(s.origin===config.origin && (!known || known===s.key),'이 PC의 로컬 서버 설정을 확인하세요.');
    }
    const server=find(config.origin);
    if (!runtime && !closed) {
      if (server?.key) void ownerState(server).catch(()=>{});
      runtime=await begin(config,join(dir,'rooms'),log);
    }
  }
  const ready=()=>loading ??= start().then(()=>{failure=undefined;},e=>{
    // It is tried again every half a minute.
    if (!failure) log('host-start-failed',{reason:e.message});
    failure=told(e) ?? new InputError('마당 호스트를 시작하지 못했습니다.');
    throw e;
  }).finally(()=>{loading=null;});
  const retry=setInterval(()=>{
    if (!busy && config && (!runtime || (config.origin.startsWith('http:') && !local.running()))) ready().catch(()=>{});
  },30000);
  retry.unref();
  log('host-started '+getJSON(join(root,'package.json')).version);
  ready().catch(()=>{});

  function broker() {
    const target=dotTarget(dotStatusErrors.changed,true);
    return leadBroker(dir,target,async(action,fields)=>{
      try {
        return await rootTool(target,'mail_admin',{action,...fields});
      } catch(error) {
        // A lost server response can follow a committed mutation. Let the
        // caller retry its original request instead of treating it as denied.
        if(/^dot-worker-|^room-(?:register|plan)$/.test(action) && lostAnswer(error))
          throw Object.assign(error,{uncertain:true});
        throw error;
      }
    },folder=>runtime?.place?.(folder));
  }

  // What a page has read of the settings that it saves. Another tab can have saved since.
  const revision=autoStart=>sha256(JSON.stringify([config,autoStart]));
  async function save(b) {
    ensure(b.revision===undefined || b.revision===revision(await autoStartEnabled()),
      '설정이 다른 창에서 바뀌었습니다. 화면을 새로 고친 뒤 다시 저장하세요.','settings_changed');
    const s=find(b.origin);
    ensure(s,'서버를 다시 선택하고 연결하세요.');
    ensure(b.hostId===undefined || b.hostId===s.hostId,pairErrors.stale,'stale');
    // The engine enforces what each tool may read; an omitted choice is true.
    const userProviders=b.userProviders===undefined?true:b.userProviders;
    ensure(Array.isArray(b.roots) && b.roots.length<=200 && Array.isArray(b.providers) && b.providers.length<=16 &&
      [userProviders,b.autoStart].every(v=>typeof v==='boolean'),'도구와 프로젝트를 확인하세요.');
    // Only the owner sets it, here. The server is told and cannot raise it.
    ensure(modes.includes(b.permission),'이 PC 권한을 확인하세요.');
    const roots=[...new Set(await Promise.all(b.roots.map(folder)))];
    const providers=b.providers.map(validateProvider);
    ensure(new Set(providers.map(p=>p.id)).size===providers.length && providers.every(p=>!/\p{Cf}/u.test(p.name)),'도구 이름 또는 중복된 ID를 확인하세요.');
    const name=display(b.name);
    const {pcWorkspace,discoverGit}=b;
    ensure([pcWorkspace,discoverGit].every(v=>typeof v==='boolean'),'프로젝트 검색 설정을 확인하세요.');
    await loading;
    const idle=()=>ensure(!state().active,'실행 중인 작업이 끝난 뒤 설정을 저장하세요.');
    idle();
    // A pending pairing is settled by the server, not by the code's deadline.
    // It can adopt an earlier code of this PC, so read the identity after it.
    const paired=!!s.pending;
    if (paired) await pairs.verify(s);
    if (s.origin.startsWith('http:')) {
      const running=await startLocal();
      ensure(running.origin===s.origin && running.key===s.key,'이 PC의 로컬 서버 설정을 확인하세요.');
    }
    const next={origin:s.origin,token:s.token,hostId:s.hostId,name,roots,providers,permission:b.permission,userProviders,pcWorkspace,discoverGit};
    if (config?.origin===s.origin && config.deploy) next.deploy=config.deploy;
    if (s.key && !(await admin(s,{op:'host-status',hostId:s.hostId})).exists)
      await admin(s,{op:'host',hostId:s.hostId,name,hash:sha256(s.token)});
    if (!paired) await post(s.origin,'/device/v1/sync',{hostId:s.hostId},s.token);
    if (s.key) await ownerState(s);
    const previous=config, atStart=await autoStartEnabled(), {pending,provisioning,approved,superseded}=s;
    try {
      await autoStart(b.autoStart);
      idle();
      await runtime?.stop();
      runtime=null;
      config=next;
      await ready();
      ensure(runtime?.status().online,'PC 연결에 실패했습니다. 서버와 도구 설정을 확인하세요.');
      remember({...s,pending:undefined,provisioning:undefined,approved:undefined,superseded:undefined});
      // Last of what can fail: settings that are refused must not come into force with the next start.
      saveJSON(file,next);
    } catch (error) {
      await autoStart(atStart).catch(()=>{});
      if (config===next) {
        await runtime?.stop();
        runtime=null;
        config=previous;
        try { remember({origin:s.origin,pending,provisioning,approved,superseded}); } catch { /* It could not be written before either. */ }
        await ready().catch(()=>{});
      }
      throw error;
    }
    try { rmSync(draft,{force:true}); } catch { /* It is offered once more. */ }
    if (s.origin.startsWith('https:')) await local.stop().catch(()=>{});
    return {ok:true,consoleUrl:consoleUrl(s)};
  }

  // Carries out one of the OPERATIONS above.
  async function action(op,b,signal) {
    switch(op) {
    case 'status': {
      const dotWorkersAvailable=await dots.workerCapability(signal);
      const auto=await autoStartEnabled();
      const pending=managed.findLast(s=>s.origin!==config?.origin && s.provisioning);
      const pairing=managed.findLast(s=>s.origin!==config?.origin && s.pending && !s.key);
      return {...state(),origin:config?.origin || '',hostId:config?.hostId || '',name:config?.name || hostname(),
        requests:runtime?.requests() ?? [],roots:config?.roots || [],providers:config?.providers || [],permission:config?.permission ?? 'read',
        userProviders:config?.userProviders ?? true,pcWorkspace:config?.pcWorkspace ?? true,discoverGit:config?.discoverGit ?? false,
        // Reflect Setup's choice even before the first configuration is saved.
        autoStart:auto,revision:revision(auto),
        defaultHomes:defaultHomes(),
        providerLevels:Object.fromEntries(['codex','claude','agy','pi'].map(host=>[host,providerEfforts(host)])),
        ...unfinished(),ownerPending:!!find(config?.origin)?.ownerPending,
        servers:managed.filter(s=>!s.pending && !s.provisioning).map(s=>({origin:s.origin,kind:!s.key?'pair':s.origin.startsWith('http:')?'local':'cloud'})),
        canReset:!!find(config?.origin)?.key,
        // Whether 'dot-status' can read this configuration's Dot connections.
        dotWorkersAvailable,dotStatusAvailable:!!dotServer(),localOperationsAvailable:!!dotServer(true),
        // Counts only, from the same cached read as dotWorkersAvailable; null when unknown.
        dotCounts:dots.dotCounts(),
        dotMemos:dots.memos(config?.origin),
        pendingOrigin:pending?.origin || '',cloud:{accounts},
        // The latest pairing still waiting to be saved; 'approved' is the
        // server's verified answer and outlives the code's deadline.
        pairing:pairing?{origin:pairing.origin,hostId:pairing.hostId,approved:!!pairing.approved,expiresAt:pairing.pending,code:pairs.codeOf(pairing)}:null};
    }
    case 'security': return owner.security(b);
    case 'owner-status': return owner.ownerStatus(b);
    case 'owner-setup': return owner.ownerSetup(b);
    case 'dot-status': return dots.dotStatus(b,signal);
    case 'dot-revoke-all':
    case 'keys-list':
    case 'key-revoke':
    case 'label-release':
    case 'archive-status': return owner.ownerAdmin(op,b,signal);
    case 'dot-worker-check':
    case 'dot-workers':
    case 'dot-worker-retire': return dots.ownerWorkers(op,b,signal);
    // Exclusive, and never tied to the page: a closed tab cannot leave it half sent.
    case 'dot-look': return dots.ownerLook(b);
    case 'dot-memo': return dots.memo(b);
    case 'lead-policy': return broker().manage(b);
    // Exclusive like every settings change, so a second click cannot send twice.
    case 'dot-role': return dots.dotRole(b);
    case 'dot-disconnect': return dots.dotDisconnect(b);
    case 'draft':
      if (b.wizard===null) rmSync(draft,{force:true});
      else {
        ensure(b.wizard && typeof b.wizard==='object' && !Array.isArray(b.wizard),'설정 내용을 확인하세요.');
        saveJSON(draft,b.wizard);
      }
      return {ok:true};
    case 'detect': return {providers:await detectProviders()};
    case 'skills':
      ensure(skillsRequest.safeParse(b).success,'지원하지 않는 요청입니다.','invalid_request');
      return skillStates();
    case 'instructions':
      ensure(instructionsRequest.safeParse(b).success,'지원하지 않는 요청입니다.','invalid_request');
      return readInstructions(instructions);
    case 'skill-install':
    case 'skill-copy': {
      const request=skillInstallRequest.safeParse(b);
      ensure(request.success,'지원하지 않는 요청입니다.','invalid_request');
      const {host}=request.data;
      const {state}=skillStates().skills.find(s=>s.host===host);
      const replaceLink=op==='skill-copy';
      if (replaceLink) ensure(state==='linked','마당 스킬 링크가 아닙니다. 상태를 새로 고친 뒤 다시 확인하세요.');
      else {
        ensure(state!=='installed','마당 스킬이 이미 최신입니다.');
        ensure(state==='missing' || state==='update','이 스킬 폴더는 마당이 관리하지 않습니다. 상태를 새로 고친 뒤 다시 확인하세요.');
      }
      const {base,client,node}=skillSource();
      try {installSkill({target:join(base,...skillHosts[host]),client,node,base,replaceLink});}
      catch {
        const error=replaceLink?'마당 스킬을 복사하지 못했습니다. 스킬 폴더를 확인하세요.':'마당 스킬을 설치하지 못했습니다. 스킬 폴더를 확인하세요.';
        throw new InputError(error);
      }
      return skillStates();
    }
    case 'models': {
      // An omitted choice follows the saved configuration, and is true before one.
      ensure(b.userProviders===undefined || typeof b.userProviders==='boolean','도구 설정을 확인하세요.');
      const provider=validateProvider(b.provider);
      const userProviders=b.userProviders ?? config?.userProviders ?? true;
      const active=runtime;
      const result=await listModels(provider,{signal:abort.signal,userProviders});
      if (active===runtime) active?.discovered(provider,userProviders,result);
      return result;
    }
    case 'login': return loginProvider(validateProvider(b.provider));
    case 'browse': {
      ensure(['file','folder'].includes(b.kind),'파일 또는 폴더를 선택하세요.');
      ensure([b.multi,b.multiple].every(v=>v===undefined || typeof v==='boolean'),'파일 또는 폴더를 선택하세요.');
      const multi=b.kind==='folder' && (b.multi===true || b.multiple===true);
      const picked=await picker(b.kind,b.language,signal ? AbortSignal.any([abort.signal,signal]) : abort.signal,{multi});
      if (!multi) return {path:typeof picked==='string'?picked:''};
      const paths=(Array.isArray(picked)?picked:[picked]).filter(p=>typeof p==='string' && p);
      return {path:paths[0] || '',paths};
    }
    case 'folder': {
      const path=await folder(b.path);
      chosen.add(path);
      return {path};
    }
    case 'cloud-login': {
      ensure(Object.keys(b).every(k=>k==='windowId') && (b.windowId===undefined ||
        typeof b.windowId==='string' && /^[a-f0-9]{32}$/.test(b.windowId)),'지원하지 않는 요청입니다.','invalid_request');
      ({accounts}=await login(dir,{signal:signal ? AbortSignal.any([abort.signal,signal]) : abort.signal,opener,windowId:b.windowId}));
      return {accounts};
    }
    case 'deploy': {
      const {accountId,name}=b;
      ensure(accounts.some(a=>a.id===accountId),'먼저 Cloudflare에 로그인하세요.','login');
      let keys=getJSON(cloudFile,null);
      if (keys?.accountId!==accountId || keys?.name!==name) {
        keys={accountId,name,pcKey:random(),ownerPassphrase:random()};
        saveJSON(cloudFile,keys);
      }
      const {origin}=await deployCloud(dir,{...keys,ownerKey:ownerKey(dir),signal:abort.signal});
      adopt(originOf(origin),keys.pcKey);
      rmSync(cloudFile,{force:true});
      return {origin};
    }
    case 'cloud-workers':
      ensure(accounts.some(a=>a.id===b.accountId),'먼저 Cloudflare에 로그인하세요.','login');
      return {workers:await cloudWorkers(dir,{accountId:b.accountId,signal:signal ? AbortSignal.any([abort.signal,signal]) : abort.signal})};
    // The way back for a PC that lost its keys, and the way to another PC: whoever holds the Cloudflare account owns the server.
    case 'cloud-recover': {
      ensure(accounts.some(a=>a.id===b.accountId),'먼저 Cloudflare에 로그인하세요.','login');
      const key=random();
      const {origin}=await recoverCloud(dir,{accountId:b.accountId,name:b.name,pcKey:key,ownerKey:ownerKey(dir),signal:abort.signal});
      adopt(originOf(origin),key);
      // Cloudflare needs a moment until every request meets the new keys.
      for (let n=0;;n++) {
        const state=await ownerState(find(origin)).catch(()=>null);
        if (state?.owned===true) return {origin,configured:state.configured===true};
        ensure(n<takeOverTries && !closed,'서버가 새 키를 아직 받지 못했습니다. 잠시 뒤 다시 시도하세요.');
        await delay(settle,undefined,{signal:abort.signal});
      }
    }
    case 'local': {
      const s=await startLocal();
      if (!find(s.origin)) adopt(s.origin,s.key);
      return {origin:s.origin};
    }
    case 'local-port': {
      ensure(config?.origin.startsWith('http:'),'이 PC의 로컬 서버 설정을 확인하세요.');
      await loading?.catch(()=>{});
      ensure(!state().active,'실행 중인 작업이 끝난 뒤 설정을 저장하세요.');
      await runtime?.stop();
      runtime=null;
      await local.stop();
      await local.move();
      await ready();
      return {origin:config.origin};
    }
    case 'pair': return pairs.pair(b);
    case 'pair-confirm': return pairs.confirm(b);
    case 'dismiss': {
      ensure(runtime && config && runtime.requests().some(r=>r.id===b.id),'이미 처리됐거나 만료된 요청입니다.');
      await post(config.origin,'/device/v1/dismiss',{hostId:config.hostId,id:b.id},config.token);
      await runtime.refresh();
      return {ok:true};
    }
    case 'save': return save(b);
    // On the owner PC the link lets the browser it opens in register itself after signing in, once.
    case 'open': {
      ensure(config,'먼저 서버를 선택하세요.');
      await ready();
      const s=find(config.origin), token=random();
      const invited=!!s?.key && await signed(s,{action:'invite',hash:sha256(token)}).then(()=>true,()=>false);
      return {consoleUrl:consoleUrl(config)+(invited?'#enroll='+token:'')};
    }
    case 'check': {
      ensure(config,'먼저 PC 설정을 저장하세요.');
      await ready();
      await runtime.refresh();
      const {online,projects}=state();
      const server=find(config.origin);
      if (online && server?.key && server.ownerPending) await ownerState(server);
      const checks=[{name:'작업 공간',ok:!!projects,message:projects ? '작업 공간을 사용할 수 있습니다.':'‘프로젝트 없음’을 켜거나 프로젝트 폴더를 추가하세요.'}];
      for (const p of config.providers.filter(p=>p.enabled)) {
        const ok=providerAvailable(p);
        checks.push({name:p.name,tool:true,ok,message:ok?'실행 파일을 찾았습니다. 로그인은 첫 작업에서 확인됩니다.':'실행 파일과 홈 폴더를 확인하세요.'});
      }
      // A ChatGPT Dot does the work on a PC without agents of its own.
      if (!config.providers.some(p=>p.enabled) && !(dots.dotCounts()?.enabled>0)) checks.push({name:'에이전트',ok:false,message:local.running()
        ?'이 PC에서 일할 에이전트가 없습니다. ‘이 PC 에이전트’에서 추가하고 켜세요.'
        :'일할 에이전트가 없습니다. ‘이 PC 에이전트’에서 추가하거나 ChatGPT Dot을 연결하세요.'});
      return {checks};
    }
    default: throw new InputError('지원하지 않는 요청입니다.','unknown_operation');
    }
  }
  return {state,lease:input=>broker().lease(input),dotWorker:input=>broker().dotWorker(input),
  // True while a settings change runs; nothing stops this Host then unless the owner was told of it.
  busy:()=>busy,
  async handle(op,b={},signal) {
    if (!Object.hasOwn(OPERATIONS,op)) throw new InputError('지원하지 않는 요청입니다.','unknown_operation');
    const {beside,dots:changesDots}=OPERATIONS[op];
    const exclusive=!(typeof beside==='function'?beside(b):beside);
    if (exclusive && busy) throw new InputError('진행 중인 설정이 끝난 뒤 다시 시도하세요.');
    if (exclusive) busy=true;
    try {return await action(op,b,signal);}
    catch(e) {
      const known=told(e);
      if (!known) log('settings-failed',{op,reason:e.message});
      throw known ?? new InputError('설정을 처리하지 못했습니다. 서버 연결과 입력한 값을 확인하세요.');
    } finally {
      if(exclusive) busy=false;
      if(exclusive && changesDots) dots.outdated();
    }
  },async stop() {
    closed=true;
    abort.abort();
    clearInterval(retry);
    await loading?.catch(()=>{});
    await runtime?.stop();
    await local.stop();
    log('host-stopped');
  }};
}
