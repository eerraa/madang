// This file runs only in the owner Host. Its root credential never crosses the
// loopback boundary. Trust is a choice for this OS account on this server.
import {createHmac,randomBytes,createHash} from 'node:crypto';
import {join} from 'node:path';
import {existsSync,lstatSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {clientHome} from '../data-home.mjs';
import {InputError, saveJSON} from './platform.mjs';

const hex=/^[a-f0-9]{64}$/;
const jobName=/^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,95}$/;
const exact=(o,names)=>o && Object.keys(o).sort().join(',')===names;
const hash=s=>createHash('sha256').update(s).digest('hex');
const fail=()=>{throw new InputError('로컬 리드 설정 또는 접근 권한을 확인하세요.');};
const manualId=/^[a-z0-9]{8,32}$/;

// Resolve only the Host's own client profile. Neither the control caller nor
// the settings page may supply a path, a role, or the reason a key ended.
function priorBinding(home,session) {
  const path=join(home,'bindings',session+'.json');
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat)return null;
  if(!stat.isFile()||stat.size>8192)fail();
  const {host,id,keyId}=JSON.parse(readFileSync(path,'utf8'));
  if(!['t3','paseo','codex'].includes(host)||typeof id!=='string'||!id||id.length>512||
      hash(host+':'+id)!==session||typeof keyId!=='string'||!manualId.test(keyId))fail();
  const file=join(home,'keys',keyId+'.json');
  const key=lstatSync(file,{throwIfNoEntry:false});
  if(key){
    if(!key.isFile())fail();
    const k=JSON.parse(readFileSync(file,'utf8'));
    if(k.keyId!==keyId||k.kind!=='lead'||k.firstUse||!(Date.parse(k.expiresAt)<=Date.now()))fail();
  }
  return {keyId};
}

/** The local server has moved to another port: the leads and agents of this PC find it at its new address. */
export function moveLeads(dir,from,to) {
  const home=clientHome(), keys=join(home,'keys'), url=join(home,'url');
  const names=existsSync(keys)?readdirSync(keys).filter(name=>name.endsWith('.json')):[];
  for(const file of [join(dir,'lead-trust.json'),...names.map(name=>join(keys,name))]){
    let saved;
    try{saved=JSON.parse(readFileSync(file,'utf8'));}catch{continue;}
    if(saved?.origin===from)saveJSON(file,{...saved,origin:to});
    if(saved?.endpoint===from+'/mcp')saveJSON(file,{...saved,endpoint:to+'/mcp'});
  }
  if(existsSync(url)&&readFileSync(url,'utf8').trim()===from+'/mcp')writeFileSync(url,to+'/mcp\n');
}

// place: names the folder a lead works in as a project of this PC, or nothing when it can be none.
export function leadBroker(dir,target,admin,place=()=>undefined) {
  const path=join(dir,'lead-trust.json');
  const {origin,current:{hostId},server:{first=origin},active}=target;
  // A different Host registration or server never inherits opt-in. The local server stays the same one at another port.
  const owner=hash(JSON.stringify([first,hostId]));
  const read=()=>{
    if(!existsSync(path)) return {enabled:false,revision:owner};
    const saved=JSON.parse(readFileSync(path,'utf8'));
    if(!hex.test(saved.revision)||typeof saved.enabled!=='boolean') fail();
    if(saved.owner!==owner) return {enabled:false,revision:owner};
    return saved;
  };
  const check=p=>{active();if(read().revision!==p.revision)fail();};
  const identity=session=>hash(JSON.stringify(['madang-auto-lead-v1',owner,session]));
  return {
    // Reading and changing the setting needs no server, so turning off also works during a network outage.
    manage(input) {
      if(input.origin!==origin) fail();
      let policy=read();
      if(!exact(input,'origin')){
        if(!exact(input,'enabled,origin,revision')||typeof input.enabled!=='boolean'||input.revision!==policy.revision)fail();
        active();
        policy={owner,origin,enabled:input.enabled,revision:randomBytes(32).toString('hex')};
        saveJSON(path,policy);
      }
      return {origin,enabled:policy.enabled,revision:policy.revision};
    },
    async dotWorker(input) {
      const p=read();
      const {session,priorKeyId,action,payload}=input;
      const allowed={
        'room-list':['state','cursor'],
        'room-register':['job','note','continues','folder'],
        'room-plan':['folder','body','revision'],
        'dot-worker-list':['dot','job','state','worker','includeRetired','includeTurns','includeDots','afterSeq'],
        'dot-worker-check':['dot','job','worker','request'],
        'dot-worker-retire':['job','worker','all','request','force','expectedOpId','expectedState'],
      };
      if(!(exact(input,'action,origin,payload,session')||exact(input,'action,origin,payload,priorKeyId,session'))||
         !p.enabled||p.origin!==origin||input.origin!==origin||typeof session!=='string'||!hex.test(session)||
         typeof action!=='string'||!Object.hasOwn(allowed,action)||!payload||typeof payload!=='object'||
         Array.isArray(payload)||payload.force!==undefined && typeof payload.force!=='boolean'||Object.keys(payload).some(k=>!allowed[action].includes(k))||
         priorKeyId!==undefined && (typeof priorKeyId!=='string'||!manualId.test(priorKeyId)))fail();
      const subject=identity(session);
      const verify=()=>{
        check(p);
        if(priorBinding(clientHome(),session)?.keyId!==priorKeyId)fail();
      };
      verify();
      if(priorKeyId){
        const result=await admin('lead-transition',{keyId:priorKeyId,subject});
        verify();
        if(!['returned','expired'].includes(result?.state))fail();
      }
      const mutating=action!=='dot-worker-list'&&action!=='room-list'&&(action!=='room-plan'||payload.body!==undefined);
      const {folder,...fields}=payload,at=folder===undefined?undefined:place(folder);
      // Why a start or a task came to nothing is for the lead to know as well.
      const reasons=action==='dot-worker-list' && {includeReasons:true};
      const out=await admin(action,{...fields,...reasons,subject,...(at && {project:{hostId,...at}})});
      try {
        verify();
        if(!out || typeof out!=='object' || Array.isArray(out) || out.error==='worker_controller_refused')fail();
      } catch(error) {
        if(mutating && out?.error!=='worker_controller_refused')throw Object.assign(error,{uncertain:true});
        throw error;
      }
      if(out.error)return {ok:false,...out,message:out.message??out.error};
      if(folder!==undefined && !at && !out.existing)return {ok:true,...out,project:null,projectReason:'folder'};
      return {ok:true,...out};
    },
    async lease(input) {
      const p=read();
      if(!(exact(input,'job,origin,session')||exact(input,'job,origin,priorKeyId,session'))||
          !p.enabled||p.origin!==origin||input.origin!==origin||
          typeof input.job!=='string'||!jobName.test(input.job)||typeof input.session!=='string'||!hex.test(input.session)) fail();
      const {job}=input;
      // Stable across restarts and opt-out/in. The token is only held in
      // memory. Neither a host session ID nor the root key is sent as input.
      const digest=(...parts)=>createHmac('sha256',target.key).update(JSON.stringify(['madang-auto-lead-v1',owner,...parts])).digest('hex');
      // Session identity survives root rotation. It can also be recomputed
      // offline to fence the same workflow without deriving a credential.
      const subject=identity(input.session);
      const {priorKeyId,session}=input;
      const checkBinding=()=>{
        if(priorBinding(clientHome(),session)?.keyId!==priorKeyId)fail();
      };
      checkBinding();
      if(priorKeyId){
        const result=await admin('lead-transition',{keyId:priorKeyId,subject});
        check(p);
        checkBinding();
        if(!['returned','expired'].includes(result?.state))return {error:'binding_refused'};
      }
      const keyId=digest('key',subject,job,Math.floor(Date.now()/86400000)).slice(0,24);
      const token=id=>'mdg_'+id+'_'+digest('token',subject,job,id);
      const out=await admin('lead-lease',{job,subject,keyId,tokenHash:hash(token(keyId)),...(priorKeyId&&{priorKeyId})});
      check(p);
      checkBinding();
      if(out?.error==='room_closed')return {error:'room_closed'};
      if(out?.kind!=='lead'||!/^[a-f0-9]{24}$/.test(out.keyId)||out.label!=='auto_'+out.keyId||
          out.rooms?.length!==1||out.rooms[0]!==job||!(Date.parse(out.expiresAt)>Date.now()))fail();
      return {origin,subject,keyId:out.keyId,label:out.label,kind:'lead',rooms:[job],expiresAt:out.expiresAt,token:token(out.keyId)};
    },
  };
}
