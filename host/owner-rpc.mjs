// How this PC asks its servers, and which one it may ask: the plain calls of a PC, the ones only the owner PC may make, and the
// tools of the server. Every answer is refused once the server it was asked for is no longer the one this PC uses.
import {mcpRequest} from '../mcp-call.mjs';
import {serverReply} from '../device/dispatcher.mjs';
import {z} from 'zod';
import {InputError, ensure, fault, told} from './platform.mjs';
import {managementProof} from './owner-key.mjs';

/** The server a request names; compared with a saved one, never used as an address. */
export const serverOrigin=z.string().max(2048);
const ownerRequest=z.strictObject({origin:serverOrigin});
export const ownerErrors={
  origin:'서버를 다시 선택하고 연결하세요.',
  changed:'서버 설정이 바뀌었습니다. 화면을 새로 고친 뒤 다시 시도하세요.',
};
export const dotStatusErrors={
  unavailable:'이 PC에서는 Dot 상태를 확인할 수 없습니다. 주인 계정을 설정한 HTTPS 서버를 저장하세요.',
  changed:'서버 설정이 바뀌었습니다. 화면을 새로 고친 뒤 다시 확인하세요.',
  unreachable:'마당 서버에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.',
  refused:'서버가 요청을 거절했습니다. 연결 권한을 확인하세요.',
  invalid:'Dot 상태 응답을 확인할 수 없습니다. 서버 버전을 확인하세요.',
};
const demand=(value,table,key)=>{if(!value)throw fault(table,key);};
const dotStatusTimeout=10000, dotStatusLimit=262144;

const notOwner='이 PC가 이 서버의 주인 PC로 등록되어 있지 않습니다. Cloudflare에 로그인해 다시 등록하세요.';
/** One call to a Madang server. Its own words never leave here; a refusal becomes one of these sentences. */
export async function post(origin,path,body,key) {
  const headers={'Content-Type':'application/json'}, security=body.op==='security';
  if (key) headers.Authorization='Bearer '+key;
  // A lost answer to a change of the security says so by its kind, as with rootTool: the server may have carried it out.
  const {kind,status,json}=await serverReply(await fetch(origin+path,{method:'POST',headers,redirect:'error',body:JSON.stringify(body),
    signal:AbortSignal.timeout(20000)}).catch(e=>{throw security?told(e) ?? fault(dotStatusErrors,'unreachable'):e;}));
  ensure(status!==429,'요청이 많습니다. 잠시 후 다시 시도하세요.');
  if (security && kind!=='retry') {
    ensure(json.error!=='no_owner_key',notOwner,'not_owner');
    ensure(json.error!=='dot_taken','그 사이 다른 연결이 이 이름을 썼습니다. 다른 이름을 고르세요.','taken');
    ensure(status!==403,'이 PC가 이 서버의 주인 PC로 등록되어 있지 않습니다. Cloudflare에 로그인해 다시 등록하세요. 이 PC의 시계가 맞는지도 확인하세요.','not_owner');
    ensure(status!==409,'보안 상태가 변경되었습니다. 새로 고침 후 다시 확인하세요.');
    ensure(status!==400 || body.action!=='recover','기존과 다른 비밀번호를 16~128자로 입력하고 다시 확인하세요.','password');
  }
  ensure(kind!=='auth', path==='/device/v1/sync'?'웹 콘솔에서 PC 연결을 승인한 뒤 다시 저장하세요.':'서버가 요청을 거절했습니다. 연결 권한을 확인하세요.');
  ensure(kind==='ok' && json.ok,'마당 서버 응답을 확인할 수 없습니다. 주소와 서버 버전을 확인하세요. 회사나 호텔의 네트워크라면 브라우저에서 서버 주소를 열어 로그인 페이지가 나오는지 보세요.',
    security && kind!=='refused'?'invalid':undefined);
  return json;
}

// Whether rootTool lost the answer to a request the server may have carried out.
export const lostAnswer=error=>error.kind==='unreachable' || error.kind==='invalid';

/** pc: what the controller keeps: dir, signal, local, managed, find, remember, and config() and closed() as they are now. */
export function ownerRpc(pc) {
  const {dir,local,managed,find,remember}=pc;
  const admin=(s,body)=>post(s.origin,'/console/admin',body,s.key);
  // ownerPending: the server has no master password yet, as far as this PC knows.
  function recordOwner(s,result) {
    if (!pc.closed() && find(s.origin)===s && result.configured===true && s.ownerPending) remember({...s,ownerPending:false});
  }
  async function ownerState(s) {
    const result=await admin(s,{op:'owner-state'});
    recordOwner(s,result);
    return result;
  }
  // What only the owner PC may ask of its server, signed with its key.
  async function signed(s,command) {
    const payload={op:'security',...command};
    const result=await admin(s,{...payload,management:managementProof(dir,s.origin,payload)});
    recordOwner(s,result);
    return result;
  }

  // The exact origin of this PC's saved owner server: the configured one, a
  // server saved before, or the provisioning server still waiting to be saved.
  // A paired server's owner is another PC. A local server is started again
  // when the page resumes after a restart.
  async function ownerServer(b) {
    const request=ownerRequest.safeParse(b);
    ensure(request.success,'지원하지 않는 요청입니다.','invalid_request');
    const {origin}=request.data;
    const pending=managed.findLast(s=>s.origin!==pc.config()?.origin && s.provisioning);
    const s=find(origin);
    ensure(!pc.closed() && s && !s.pending && (!s.provisioning || s===pending),ownerErrors.origin,'origin');
    ensure(typeof s.key==='string' && s.key.length>=32,'주인 계정을 설정한 PC에서 진행하세요.','not_owner');
    let url;
    try {url=new URL(origin);} catch {}
    ensure(url?.origin===origin && (url.protocol==='https:' || (url.protocol==='http:' && url.hostname==='localhost')),
      '현재 서버 주소를 확인하세요.','address');
    const key=s.key;
    const active=()=>ensure(!pc.closed() && find(origin)===s && s.key===key && !s.pending &&
      (!s.provisioning || s===managed.findLast(m=>m.origin!==pc.config()?.origin && m.provisioning)),ownerErrors.changed,'changed');
    if (url.protocol==='http:') {
      const running=await local.start();
      active();
      ensure(running.origin===origin && running.key===key,'이 PC의 로컬 서버 설정을 확인하세요.');
    }
    return {s,active};
  }
  // The configured server, as the owner PC of which this PC asks for its security.
  async function configuredOwner() {
    const current=pc.config(), server=find(current?.origin);
    ensure(current && typeof server?.key==='string' && server.key.length>=32 &&
      !server.pending && !server.provisioning && server.origin===current.origin,
      '주인 계정을 설정한 PC에서 진행하세요.');
    const {origin,key}=server;
    const url=new URL(origin);
    ensure(url.origin===origin && (url.protocol==='https:' || (url.protocol==='http:' && url.hostname==='localhost')),
      '현재 서버 주소를 확인하세요.');
    const active=()=>ensure(!pc.closed() && pc.config()===current && find(pc.config().origin)===server && server.key===key,
      '서버가 변경되었습니다. 보안 설정을 다시 여세요.');
    if (url.protocol==='http:') {
      const running=await local.start();
      active();
      ensure(running.origin===origin && running.key===key,'이 PC의 로컬 서버 설정을 확인하세요.');
    }
    return {server,active};
  }

  // The configured server qualifies only as the saved owner server of this PC:
  // an exact HTTPS origin, its own saved root key, the same PC ID, and neither a
  // pairing nor a deployment still in progress. Anything else has no Dot status.
  function dotServer(allowLocal=false) {
    const current=pc.config(), server=current && find(current.origin);
    if (pc.closed() || !server || server.origin!==current.origin || !current.hostId || server.hostId!==current.hostId ||
        server.pending || server.provisioning ||
        typeof server.key!=='string' || !/^[\x21-\x7e]{32,512}$/.test(server.key)) return null;
    let url;
    try {url=new URL(server.origin);} catch {return null;}
    if ((url.protocol!=='https:' && !(allowLocal && url.protocol==='http:' && url.hostname==='localhost')) ||
        url.origin!==server.origin || url.username || url.password) return null;
    return {current,server,key:server.key};
  }
  // Read the whole answer, refusing one larger than the limit.
  async function boundedText(r,signal,limit=dotStatusLimit) {
    const length=Number(r.headers.get('Content-Length') ?? 0);
    if (!r.body || !(length<=limit)) {await r.body?.cancel().catch(()=>{});return null;}
    const reader=r.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
    let text='',bytes=0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const {done,value}=await reader.read();
        if (done) break;
        bytes+=value.byteLength;
        if (bytes>limit) {await reader.cancel().catch(()=>{});return null;}
        text+=decoder.decode(value,{stream:true});
      }
      return text+decoder.decode();
    } catch {await reader.cancel().catch(()=>{});return null;}
  }
  let dotRpc=0;
  // The current owner server and a check that rejects an answer arriving after
  // a server switch, a settings change or a close.
  function dotTarget(changed,allowLocal=false) {
    const target=dotServer(allowLocal);
    demand(target,dotStatusErrors,'unavailable');
    const {current,server,key}=target, origin=server.origin;
    const active=()=>ensure(!pc.closed() && pc.config()===current && find(origin)===server && server.key===key &&
      !server.pending && !server.provisioning && dotServer(allowLocal)?.server===server,changed,'changed');
    return {...target,origin,active};
  }
  // One MCP tools/call to the target's /mcp with its saved root key. Every
  // failure is one of the fixed messages in `table`, and its kind is the key:
  // 'unreachable' and 'invalid' mean the answer was lost, so the server may have
  // acted; 'refused' and a busy server did nothing. `as` renames a key for one
  // caller and `codes` names a tool error by its numeric code. Nothing from the
  // answer other than the tool's data is returned, and no request is repeated.
  async function rootTool({origin,key,active},name,args,signal,{table=dotStatusErrors,as={},codes={}}={}) {
    const failed=what=>fault(table,as[what] ?? what);
    const pending=AbortSignal.any([pc.signal,AbortSignal.timeout(dotStatusTimeout),...(signal?[signal]:[])]);
    const id=++dotRpc,{headers,body}=mcpRequest('tools/call',{name,arguments:args},id);
    let r;
    try {
      r=await fetch(origin+'/mcp',{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
        headers:{...headers,Authorization:'Bearer '+key},body,signal:pending});
    } catch(e) {active();throw told(e) ?? failed('unreachable');}
    active();
    if (r.status===401 || r.status===403) {await r.body?.cancel().catch(()=>{});throw failed('refused');}
    if (r.status===429) {await r.body?.cancel().catch(()=>{});throw new InputError('요청이 많습니다. 잠시 후 다시 시도하세요.','busy');}
    const json=r.status===200 && /^application\/json\s*(;|$)/i.test(r.headers.get('Content-Type') || '');
    if (!json) {await r.body?.cancel().catch(()=>{});active();throw failed('invalid');}
    // MCP duplicates data as text and structuredContent. A lease list can
    // include up to 500 historical leases plus the session blocks.
    const text=await boundedText(r,pending,['dot-worker-list','key-list','subscriptions'].includes(args.action)?2097152:dotStatusLimit);
    active();
    if(text===null || pending.aborted)throw failed(text===null && pending.aborted?'unreachable':'invalid');
    let reply;
    try {reply=JSON.parse(text);} catch {}
    const result=reply?.jsonrpc==='2.0' && reply.id===id && reply.error===undefined ? reply.result : undefined;
    if(!result || typeof result!=='object' || Array.isArray(result))throw failed('invalid');
    if (result.isError===true) {
      if(/^(?:dot-worker-|lead-lease$)/.test(args.action)){
        let refusal;
        try {refusal=JSON.parse(result.content?.[0]?.text);} catch {}
        if(Number.isInteger(refusal?.code) && /^[a-z][a-z_]{0,63}$/.test(refusal.error))return {error:refusal.error,message:refusal.error};
      }
      // The server's own text never leaves here.
      let code;
      if (result.content?.[0]?.type==='text') {
        try {code=JSON.parse(result.content[0].text)?.code;} catch {}
      }
      throw Number.isInteger(code) && Object.hasOwn(codes,code)?fault(table,codes[code]):failed(as.tool?'tool':'invalid');
    }
    let data=result.structuredContent;
    if (data==null && result.content?.[0]?.type==='text') {
      try {data=JSON.parse(result.content[0].text);} catch {}
    }
    return data;
  }
  // Signed over the serialized field order, which the server keeps.
  const ownerProof=({origin},payload)=>managementProof(dir,origin,payload);
  return {admin,ownerState,recordOwner,signed,ownerServer,configuredOwner,dotServer,dotTarget,rootTool,ownerProof};
}
