// Connecting this PC to a server of another PC: the code, its approval there, and what an earlier code still counts for.
import {randomBytes, randomInt} from 'node:crypto';
import {serverReply} from '../device/dispatcher.mjs';
import {InputError, ensure, fault, random, shownName, told} from './platform.mjs';
import {sha256} from './work-contract.mjs';
import {post} from './owner-rpc.mjs';

// Pairing outcomes the page shows as they are.
export const pairErrors={
  missing:'이 서버에 진행 중인 PC 연결 요청이 없습니다. 연결 코드를 다시 받으세요.',
  stale:'이 PC의 현재 연결 요청과 PC ID가 맞지 않습니다. 화면을 새로 고친 뒤 다시 확인하세요.',
  waiting:'아직 서버에서 이 PC 연결이 승인되지 않았습니다. 기존 작업 콘솔에서 PC ID와 연결 코드로 승인한 뒤 다시 확인하세요.',
  expired:'연결 코드가 승인되지 않은 채 만료되었습니다. 새 연결 코드를 받으세요.',
};
// A code the server issued slightly after the local deadline can still be
// approved for a moment; only past this margin is an unapproved code dead.
const pairGrace=60000;
// How long the server accepts approval of an eight-digit pairing code.
export const pairCodeTtl=15*60000;
// Earlier unapproved codes for the same server, kept until they are surely dead,
// so an approval of an older code is adopted instead of registering twice.
const supersededLimit=4;

export const hostId = () => 'pc_' + randomBytes(6).toString('hex');
/** The name of this PC as it is shown. */
export function display(s) {
  ensure(shownName(s),'PC 이름을 확인하세요.');
  return s.trim();
}
/** The origin of a server address the owner typed or Cloudflare gave. */
export function originOf(value) {
  let u;
  try { u=new URL(value); } catch {}
  ensure(u?.protocol==='https:' && !u.username && !u.password && !u.hash && !u.search &&
    ['/','/console','/console/'].includes(u.pathname),'마당 서버의 HTTPS 주소를 입력하세요.');
  return u.origin;
}

export function pairings(pc) {
  const {find,remember}=pc;
  // The last code, for a page that is loaded again while it waits for its approval (another language). In memory only.
  let last=null;
  const codeOf=s=>last?.hostId===s.hostId && !s.approved && s.pending>Date.now()?last.code:'';
  // One authenticated heartbeat carrying only the PC ID. The server answers
  // 401/403 until the owner approves the code, and a sync without a catalog
  // changes nothing on this PC: the reply (rooms, pending work, folder
  // requests) is discarded, and claims and folder replies need their own
  // calls, so no task or command is taken from the runtime.
  async function approvedOn(origin,identity) {
    let reply;
    try {
      reply=await serverReply(await fetch(origin+'/device/v1/sync',{method:'POST',redirect:'error',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+identity.token},
        body:JSON.stringify({hostId:identity.hostId}),signal:AbortSignal.any([pc.signal,AbortSignal.timeout(20000)])}));
    } catch(e) {throw told(e) ?? new InputError('마당 서버에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.');}
    if (reply.kind==='auth') return false;
    ensure(reply.status!==429,'요청이 많습니다. 잠시 후 다시 시도하세요.');
    ensure(reply.kind==='ok' && reply.json.ok,'마당 서버 응답을 확인할 수 없습니다. 주소와 서버 버전을 확인하세요. 회사나 호텔의 네트워크라면 브라우저에서 서버 주소를 열어 로그인 페이지가 나오는지 보세요.');
    return true;
  }
  // Settle a pending pairing with the server, whatever the local deadline says.
  // An approval of the current code, or of an earlier code from this PC that
  // a retry replaced, is stored in servers.json and survives restarts. Without
  // one, the answer is 'waiting' before the deadline and 'expired' after it.
  async function verifyPair(s) {
    const current={hostId:s.hostId,token:s.token,pending:s.pending};
    const candidates=[current,...(Array.isArray(s.superseded)?s.superseded:[])];
    const live=[];
    for (const c of candidates) {
      const approved=await approvedOn(s.origin,c);
      ensure(!pc.closed() && find(s.origin)===s && s.pending && s.hostId===current.hostId,pairErrors.stale,'stale');
      if (approved) return remember({origin:s.origin,hostId:c.hostId,token:c.token,pending:s.pending,approved:true,superseded:undefined});
      if (c!==current && c.pending+pairGrace>Date.now()) live.push(c);
    }
    remember({origin:s.origin,approved:undefined,superseded:live.length?live:undefined});
    throw fault(pairErrors,Date.now()<s.pending?'waiting':'expired');
  }
  async function pair(b) {
    const origin=originOf(b.origin),name=display(b.name);
    const old=find(origin);
    ensure(!old?.key && origin!==pc.config()?.origin,'이미 연결된 서버입니다. 저장한 서버를 선택하세요.');
    // A retry must not register this PC twice. An identity the server
    // already accepts is reused and no new code is issued.
    if (old?.pending) {
      try {
        const done=await verifyPair(old);
        return {hostId:done.hostId,approved:true};
      } catch (e) {if (!['waiting','expired'].includes(e.kind)) throw e;}
    } else if (old && await approvedOn(origin,old)) {
      // A server this PC saved before; it stays selectable and saves as is.
      ensure(!pc.closed() && find(origin)===old,pairErrors.stale,'stale');
      return {hostId:old.hostId,approved:true};
    }
    const now=Date.now();
    const superseded=old?.pending?[{hostId:old.hostId,token:old.token,pending:old.pending},...(old.superseded ?? [])]
      .filter(c=>c.pending+pairGrace>now).slice(0,supersededLimit):[];
    const code=String(randomInt(100000000)).padStart(8,'0'),s={origin,hostId:hostId(),token:random(),pending:now+pairCodeTtl};
    await post(origin,'/device/v1/pair',{hostId:s.hostId,name,hash:sha256(s.token),code});
    remember({...s,approved:undefined,superseded:superseded.length?superseded:undefined});
    last={hostId:s.hostId,code};
    return {hostId:s.hostId,code};
  }
  async function confirm(b) {
    ensure(b && typeof b.origin==='string' && typeof b.hostId==='string' &&
      Object.keys(b).every(k=>k==='origin' || k==='hostId'),'지원하지 않는 요청입니다.','invalid_request');
    const origin=originOf(b.origin), s=find(origin);
    ensure(s?.pending && !s.key && origin!==pc.config()?.origin,pairErrors.missing,'missing');
    ensure(b.hostId===s.hostId,pairErrors.stale,'stale');
    const done=await verifyPair(s);
    return {ok:true,origin,hostId:done.hostId};
  }
  return {verify:verifyPair,pair,confirm,codeOf};
}
