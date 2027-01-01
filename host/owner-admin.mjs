// What the owner PC manages on its server for the settings page: security and devices, the master password, keys, labels and
// the archive status. The Dots have their own module (dots.mjs).
import {z} from 'zod';
import {ensure} from './platform.mjs';
import {dotStatusErrors, serverOrigin} from './owner-rpc.mjs';
import {dotLabel, dotRoleErrors} from './dots.mjs';

const securityId=z.string().regex(/^[A-Za-z0-9_.@+-]{1,2048}$/);
const securityRequest=z.union([
  z.strictObject({}),
  z.strictObject({action:z.literal('approve'),id:securityId,access:z.enum(['view','read','work','approve']).optional()}),
  // The connection window: open or renew, close, how it stands, and a request allowed under a Dot label.
  z.strictObject({action:z.enum(['accept','accept-close'])}),
  z.strictObject({action:z.literal('accept-status'),request:z.uuid().optional()}),
  z.strictObject({action:z.literal('approve'),id:securityId,dot:dotLabel}),
  z.strictObject({action:z.enum(['deny','remove','disconnect','remove-passkey']),id:securityId}),
  z.strictObject({action:z.enum(['lock','unlock','logout-all','require-passkey','optional-passkey'])}),
  z.strictObject({action:z.literal('recover'),password:z.string().max(256),confirmation:z.string().max(256)}),
]);
// Whether the server of this PC has its master password yet, and the first one. Both name one saved server by its exact origin.
const ownerSetupRequest=z.strictObject({origin:serverOrigin,password:z.string().max(256),confirmation:z.string().max(256)});
const ownerAnswer=z.object({configured:z.boolean(),locked:z.boolean()});
const keyId=z.string().regex(/^[a-z0-9]{8,32}$/);
const keyPage=z.object({
  keys:z.array(z.object({id:keyId,label:z.string(),kind:z.enum(['agent','lead']),rooms:z.array(z.string()),
    bound:z.boolean().default(false),createdAt:z.string(),lastUsedAt:z.string().nullable(),expiresAt:z.string(),
    state:z.enum(['active','revoked','expired']),managedBy:z.literal('console').optional()})),
  hasMore:z.boolean().default(false),nextKey:keyId.optional(),
});
const count=z.int().nonnegative();
const archiveSummary=z.object({totalBytes:count,softCapBytes:count,capBytes:count,keepDays:count,
  minSeqKept:count,archivedUpTo:count,prunedUnarchivedUpTo:count,dueUpToSeq:count,dueCount:count,dueBytes:count});

export function ownerCommands({admin,recordOwner,signed,ownerServer,configuredOwner,dotTarget,rootTool}) {
  async function ownerAnswerOf(s,active) {
    const result=ownerAnswer.safeParse(await admin(s,{op:'owner-state'}));
    active();
    ensure(result.success,'마당 서버 응답을 확인할 수 없습니다. 주소와 서버 버전을 확인하세요. 회사나 호텔의 네트워크라면 브라우저에서 서버 주소를 열어 로그인 페이지가 나오는지 보세요.');
    recordOwner(s,result.data);
    return result.data;
  }
  // Polls only read the server's answer; nothing is changed.
  async function ownerStatus(b) {
    const {s,active}=await ownerServer(b);
    return ownerAnswerOf(s,active);
  }
  // The first master password, typed on this PC. A later one is set in the security tab, which ends every sign-in.
  async function ownerSetup(b) {
    const request=ownerSetupRequest.safeParse(b);
    ensure(request.success,'지원하지 않는 요청입니다.','invalid_request');
    const {origin,password,confirmation}=request.data;
    const {s,active}=await ownerServer({origin});
    if ((await ownerAnswerOf(s,active)).configured) return {configured:true,set:false};
    await signed(s,{action:'recover',password,confirmation});
    active();
    return {configured:true,set:true};
  }

  // A change names the server it was read from: the owner may have moved to another one since.
  async function security({origin,...b}) {
    const request=securityRequest.safeParse(b);
    ensure(request.success,'보안 요청을 확인하세요.');
    const {server,active}=await configuredOwner(), reads=[undefined,'accept-status'].includes(request.data.action);
    ensure(origin===server.origin || reads && origin===undefined,dotStatusErrors.changed,'changed');
    const result=await signed(server,request.data);
    active();
    return result;
  }

  const listKeys=async call=>{
    const keys=[],seen=new Set();
    let afterKey;
    for(;;){
      const page=await call({action:'key-list',...(afterKey&&{afterKey})},keyPage);
      keys.push(...page.keys);
      if(!page.hasMore)return keys;
      ensure(page.nextKey && page.nextKey===page.keys.at(-1)?.id && !seen.has(page.nextKey),dotStatusErrors.invalid,'invalid');
      seen.add(page.nextKey);
      afterKey=page.nextKey;
    }
  };
  async function ownerAdmin(op,b,signal){
    const target=dotTarget(dotStatusErrors.changed,true);
    const schemas={
      'dot-revoke-all':{},'keys-list':{},'key-revoke':{keyId},'label-release':{label:dotLabel},
      'archive-status':{},
    };
    const input=z.strictObject({origin:serverOrigin,...schemas[op]}).safeParse(b);
    ensure(input.success,dotRoleErrors.request,'invalid_request');
    const data=input.data;
    ensure(data.origin===target.origin,dotStatusErrors.changed,'changed');
    const call=async(args,schema)=>{
      const result=schema.safeParse(await rootTool(target,'mail_admin',args,signal));
      ensure(result.success,dotStatusErrors.invalid,'invalid');
      return result.data;
    };
    switch(op){
      case 'dot-revoke-all':
        await call({action:'revoke-cloud'},z.object({cloudRevoked:z.literal(true)}));
        return {ok:true,cloudRevoked:true};
      // Console PC profile keys belong to the Console; the Key Manager neither shows nor revokes them.
      case 'keys-list':
        return {ok:true,keys:(await listKeys(call)).filter(k=>k.managedBy!=='console').map(({managedBy,...k})=>k)};
      case 'key-revoke': {
        ensure(!(await listKeys(call)).some(k=>k.id===data.keyId&&k.managedBy==='console'),
          '마당 콘솔이 관리하는 PC 에이전트 키는 키 관리에서 취소할 수 없습니다.');
        const result=await call({action:op,keyId:data.keyId},z.object({revoked:z.array(keyId),tightened:z.array(keyId).optional()}));
        ensure(result.revoked.includes(data.keyId)||result.tightened?.includes(data.keyId),dotStatusErrors.invalid,'invalid');
        return {ok:true,keyId:data.keyId,revoked:true};
      }
      case 'label-release':
      {
        const {released}=await call({action:op,label:data.label},z.object({label:z.literal(data.label),released:z.boolean()}));
        return {ok:true,label:data.label,released};
      }
      case 'archive-status':
        return {ok:true,status:await call({action:op},archiveSummary)};
    }
  }
  return {ownerStatus,ownerSetup,security,ownerAdmin};
}
