// Session-scoped acquisition from a trusted *local* owner Host. Nothing in
// this module reads pc-key, servers.json, raw room mail or a management key.
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {hostHome} from '../data-home.mjs';

const UNAVAILABLE='This session gets no lead key now. Check that the Madang app runs on this PC and serves the same server as this command. '+
  'If it does, the owner may have blocked this session: ask them.';
const unavailable=()=>{throw Object.assign(new Error(UNAVAILABLE),{bindingError:'lead_unavailable'});};
const exactJob=/^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,95}$/;
const SESSION=/^[0-9a-f]{64}$/;
const guarded=()=>['ILSON_AGENT','MADANG_AGENT','MADANG_REMOTE_WORKER'].some(k=>k in process.env);

// Whether this is the owner's PC and local lead keys are switched off there, so only the owner's switch is missing.
export function leadKeysOff(home) {
  if(guarded())return false;
  try {
    const file=join(hostHome(),'lead-trust.json'),saved=join(home,'url');
    const used=process.env.MADANG_URL||(existsSync(saved)?readFileSync(saved,'utf8').trim():undefined);
    if(!existsSync(file))return process.env.MADANG_URL===undefined&&existsSync(join(hostHome(),'owner.pk8'));
    const {enabled,origin}=JSON.parse(readFileSync(file,'utf8'));
    return enabled!==true&&(used===undefined||used===origin+'/mcp');
  } catch { return false; }
}
export const KEYS_OFF='Local lead keys are switched off on this PC, so this session gets no key. If you lead this room, ask the owner now, directly, to turn on '+
  '“Allow local lead keys” in Madang: This PC settings > Automation and keys. Then run the same command again. If a lead gave you this work, ask that lead to enroll this session instead.';
const keysOff=()=>Object.assign(new Error(KEYS_OFF),{bindingError:'lead_keys_off'});
const ROOM_CLOSED='This room is closed, so no session gets a key for it. Go on in a new room with madang room register <new job> --continues <this job>, '+
  'or ask the owner to reopen this one in the Work Console.';

const SERVER_BUSY='The server refuses requests for now (HTTP 429), so nothing was done. Run the same command again in a few minutes. '+
  'If this goes on, the daily limit of its Cloudflare plan may be used up; it starts anew at 00:00 UTC.';
const serverBusy=()=>Object.assign(new Error(SERVER_BUSY),{bindingError:'server_busy'});
/** What to do about each of these, in the same words from every command. */
export const LEAD_HINT={lead_keys_off:KEYS_OFF,room_closed:ROOM_CLOSED,server_busy:SERVER_BUSY,lead_unavailable:UNAVAILABLE,
  not_enrolled:'This session has no lead key. On the PC of the owner a T3 Code, Paseo or Codex session gets one by itself. Elsewhere ask the lead or the owner to enroll this session.',
  binding_required:'Only a lead can do this, in a T3 Code, Paseo or Codex session of its own. A worker asks its lead to do it.',
  expired:'The key of this session has ended. Ask the lead or the owner for a new one.',
  missing_key:'The key of this session is no longer on this PC. Ask the lead or the owner for a new one.',
  invalid_binding:'The key saved for this session cannot be used. Ask the lead or the owner to enroll this session again.',
  lead_required:'This session has no automatic lead key. A worker asks its lead to do this. A lead whose key the owner made by hand asks the owner to end that key, then runs the same command again.',
  outside_scope:'This room is not open, or the key of this session is for another one. Check the name after --job. If it is right, ask the lead or the owner.',
  access_refused:'The server refuses the key of this session, which may have been revoked. Ask the lead or the owner for a new one.'};

// The owner Host's lead policy for this CLI profile, checked without any network request. Throws lead_unavailable
// when the policy does not match this profile's endpoint; returns undefined when there is no policy file or the
// policy is disabled (unless allowDisabled).
function trustedPolicy(home,session,allowDisabled=false) {
  const file=join(hostHome(),'lead-trust.json');
  if(!existsSync(file))return;
  const policy=JSON.parse(readFileSync(file,'utf8'));
  if(policy.enabled!==true && !allowDisabled)return;
  const {origin}=policy;
  const url=new URL(origin);
  if(url.origin!==origin||!(url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='localhost'))unavailable();
  const endpoint=origin+'/mcp';
  const saved=join(home,'url');
  if((process.env.MADANG_URL && process.env.MADANG_URL!==endpoint) ||
     (existsSync(saved) && readFileSync(saved,'utf8').trim()!==endpoint))unavailable();
  if(!/^[a-f0-9]{64}$/.test(policy.owner))unavailable();
  const subject=createHash('sha256').update(JSON.stringify(['madang-auto-lead-v1',policy.owner,session])).digest('hex');
  return {policy,origin,endpoint,subject};
}

function localControl() {
  const local=JSON.parse(readFileSync(join(hostHome(),'control.json'),'utf8'));
  if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(local.origin)||!/^[a-zA-Z0-9_-]{43}$/.test(local.control))unavailable();
  return local;
}

export async function automaticLead({home,job,session,priorKeyId,localOnly=false}) {
  if(!session||typeof job!=='string'||!exactJob.test(job)||!SESSION.test(session)) return;
  if(guarded()) return;
  try {
    const trusted=trustedPolicy(home,session,localOnly);
    // A session with an ended key of its own hears about that key first.
    if(!trusted&&!priorKeyId&&leadKeysOff(home))throw keysOff();
    if(!trusted)return;
    const {origin,endpoint,subject}=trusted;
    if(localOnly)return {kind:'lead',label:'offline',subject,endpoint,rooms:[job]};
    const local=localControl();
    const response=await fetch(local.origin+'/command/lead-lease',{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+local.control,'Content-Type':'application/json'},
      body:JSON.stringify({origin,job,session,...(priorKeyId&&{priorKeyId})})});
    if(response.status===429)throw serverBusy();
    if(response.status!==200)unavailable();
    const k=await response.json();
    if(priorKeyId&&k?.error==='binding_refused')return;
    if(k?.error==='room_closed')throw Object.assign(new Error(ROOM_CLOSED),{bindingError:'room_closed'});
    if(k.subject!==subject||k.origin!==origin||k.kind!=='lead'||!Array.isArray(k.rooms)||k.rooms.length!==1||k.rooms[0]!==job||
       !/^[a-f0-9]{64}$/.test(k.subject)||!/^([a-f0-9]{24})$/.test(k.keyId)||k.label!=='auto_'+k.keyId||
       !new RegExp('^mdg_'+k.keyId+'_[a-f0-9]{64}$').test(k.token)||!(Date.parse(k.expiresAt)>Date.now()))unavailable();
    return {kind:'lead',label:k.label,keyId:k.keyId,token:k.token,rooms:[job],expiresAt:k.expiresAt,subject:k.subject,endpoint};
  } catch(e) {
    if(['lead_keys_off','room_closed','server_busy'].includes(e.bindingError))throw e;
    unavailable();
  }
}

// The controller (lead subject), origin and endpoint a Dot worker command will run as, derived locally with no
// network request, so the CLI can journal an intent before it calls the Host. Throws lead_unavailable.
export function threadController({home,session}) {
  if(!SESSION.test(session ?? '')||guarded())unavailable();
  let trusted;
  try { trusted=trustedPolicy(home,session); } catch { unavailable(); }
  if(!trusted&&leadKeysOff(home))throw keysOff();
  if(!trusted)unavailable();
  return {subject:trusted.subject,origin:trusted.origin,endpoint:trusted.endpoint};
}

// List, check and retire commands go through the owner Host's loopback broker,
// which derives the controller itself and calls the server for this PC. No root key ever reaches the CLI.
// A failure before the request is sent throws lead_unavailable, a server that refuses requests for now server_busy;
// a lost reply throws {transport:true}, because the Host may already have acted on it.
export async function brokerDotWorker({home,session,priorKeyId,action,payload}) {
  const {subject,origin,endpoint}=threadController({home,session});
  let local;
  try { local=localControl(); } catch { unavailable(); }
  let response,body;
  try {
    response=await fetch(local.origin+'/command/dot-worker',{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+local.control,'Content-Type':'application/json'},
      body:JSON.stringify({origin,session,...(priorKeyId&&{priorKeyId}),action,payload})});
  } catch {
    throw Object.assign(new Error('The local Host did not answer. The outcome is unknown.'),{transport:true});
  }
  if(response.status===403)unavailable();
  if(response.status===429)throw serverBusy();
  if(response.status!==200)
    throw Object.assign(new Error('The local Host failed. The outcome is unknown.'),{transport:true,status:response.status});
  try { body=await response.json(); } catch {
    throw Object.assign(new Error('The local Host answered without JSON. The outcome is unknown.'),{transport:true});
  }
  if(!body||typeof body!=='object'||Array.isArray(body))
    throw Object.assign(new Error('The local Host answered without a result. The outcome is unknown.'),{transport:true});
  if(body.error==='binding_refused')
    throw Object.assign(new Error('The local Host refused this session binding.'),{bindingError:'binding_refused'});
  const {ok,error,message,...rest}=body;
  if(ok===true)return {...rest,ok:true,subject,origin,endpoint};
  return {...rest,ok:false,subject,origin,endpoint,error:typeof error==='string'?error:'dot_request_failed',
    ...(typeof message==='string'&&{message})};
}
