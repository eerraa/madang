// The Dots of this PC's owner server: how they stand, their switch, deleting one, who looks at a result, their workers, and
// the owner's memos. Read and changed with this PC's root key.
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {z} from 'zod';
import {DOT_ROOT_ID,DOT_WORKER_ID,DOT_WORKER_STATES,DOT_WORKER_ATTENTIONS,DOT_SESSION_PATH} from '../src/dot/workers.mts';
import {LABEL, RESERVED_LABELS} from '../src/dot/labels.mts';
import {ensure, fault, getJSON, saveJSON} from './platform.mjs';
import {dotStatusErrors, serverOrigin} from './owner-rpc.mjs';
import {sha256} from './work-contract.mjs';

export const dotLabel=z.string().regex(LABEL).refine(s=>!RESERVED_LABELS.has(s));
// Dot connection status of the configured HTTPS server, read with this PC's
// saved root key through the server's own mail_status({}). The page sends an
// empty request: it never picks a server, URL, credential or tool argument.
// Only public labels and counts reach the page; grant and subscription
// identifiers, server errors and every other field of the answer stay here.
const dotStatusRequest=z.strictObject({});
const dotCount=z.int().nonnegative().max(1000000);
// roleRevision says which Dot of that name it is. Every Dot that was allowed has one until it is deleted, in whatever
// state its connection is, and a change must name it. role comes with exactly one active connection and none pending:
// only such a Dot can be switched on and off.
const dotRoles=['workers','off'];
const dotRoleRevision=z.string().regex(/^[0-9a-f]{64}$/);
// dotLook: who looks at the result of a Dot's worker before it counts: a new worker that takes it over, new ones until one
// changes nothing ('until'), the same one once more ('again') or nobody ('off').
const lookers=['new','until','again','off'];
const dotRow=z.object({label:dotLabel,connections:dotCount,subscriptions:dotCount,pending:dotCount,
  role:z.enum(dotRoles).optional(),roleRevision:dotRoleRevision.optional(),dotLook:z.enum(lookers),
  // How the Dot answers (dotNotes in src/dot/silent.ts), only while there is something to say.
  note:z.object({state:z.enum(['silent','checking','unreachable','back']),since:z.iso.datetime(),waiting:dotCount}).optional().catch(undefined)})
  .refine(d=>d.role===undefined || d.roleRevision!==undefined && d.connections===1 && d.pending===0);
// cloudRevoked: the server is locked. No Dot works then, and all are as before once it is unlocked.
const dotStatusAnswer=z.object({principal:z.literal('pc'),cloudRevoked:z.boolean().default(false),dots:z.array(dotRow).max(100)})
  .refine(v=>new Set(v.dots.map(d=>d.label)).size===v.dots.length);
// What the owner notes about a Dot, such as the account behind it: one line, kept in a file on this PC for this server and label.
// It goes to no server and into no log. An empty one removes it. was: the memo it is written over.
const memoRequest=z.strictObject({origin:serverOrigin,label:dotLabel,was:z.string().max(60),memo:z.string().max(200)
  .transform(v=>v.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu,' ').trim()).pipe(z.string().max(60))});
// Changes when anything the Dot cards show changes, so an open page knows when to read them again.
const dotMark=({cloudRevoked,dots})=>sha256(JSON.stringify([cloudRevoked,dots])).slice(0,12);
// A sign-in or a subscription is still missing: someone is probably setting this Dot up right now.
const settingUp=dots=>dots?.some(d=>(d.connections>0 || d.pending>0) && !(d.connections===1 && d.subscriptions===1));
// The status bar summary of Dots on this PC's owner server, derived only from
// the cached capability read. null when unknown.
function dotSummary(data,checkedAt){
  const parsed=dotStatusAnswer.safeParse(data);
  if(!parsed.success || !Number.isFinite(checkedAt))return null;
  const {dots}=parsed.data;
  return {mark:dotMark(parsed.data),connected:dots.filter(d=>d.connections>0).length,enabled:dots.filter(d=>d.connections===1 && d.role==='workers').length,
    checkedAt:new Date(checkedAt).toISOString()};
}
// The page names the server it read, the Dot, the role it wants and the
// revision it saw.
const dotRoleRequest=z.strictObject({origin:serverOrigin,label:dotLabel,
  role:z.enum(dotRoles),roleRevision:dotRoleRevision});
const dotRoleAnswer=z.object({dot:dotLabel,role:z.enum(dotRoles),roleRevision:dotRoleRevision});
// Outcomes of a role change. After 'unreachable' and 'invalid' the server may have
// acted: the page reads the status again and never resends by itself.
export const dotRoleErrors={
  ...dotStatusErrors,
  request:'지원하지 않는 요청입니다.',
  rejected:'Dot 역할을 바꾸지 못했습니다. 상태를 새로 고친 뒤 다시 시도하세요.',
};
// Deleting one Dot names the server, the Dot and the role revision the
// page read. It never falls back to revoke-dot or revoke-cloud.
const dotDisconnectRequest=z.strictObject({origin:serverOrigin,label:dotLabel,roleRevision:dotRoleRevision});
const dotDisconnectAnswer=z.object({dot:dotLabel,disconnected:z.literal(true)});
export const dotDisconnectErrors={
  ...dotStatusErrors,
  request:'지원하지 않는 요청입니다.',
  stale:'Dot 연결이나 역할이 바뀌었습니다. 상태를 새로 고친 뒤 다시 확인하세요.',
  forbidden:'서버가 Dot 연결 삭제를 거절했습니다. 주인 PC 보안 키를 확인하세요.',
  rejected:'Dot 연결을 삭제하지 못했습니다. 상태를 새로 고친 뒤 다시 시도하세요.',
  partial:'Dot 연결 삭제가 일부만 처리됐을 수 있습니다. 상태를 새로 고쳐 확인하세요.',
};

// What is only shown as text never hides the list: which models and levels there are to choose from changes, and the workers of
// before keep what they were started with.
const shownText=z.string().max(64).nullable().catch(null);
// Only validated fields. The Dot's response text never reaches the Host.
const ownerWorker=z.object({
  id:z.string().regex(DOT_WORKER_ID),rootId:z.string().regex(DOT_ROOT_ID),
  // null on a worker that belongs to no room.
  dot:z.string(),job:z.string().nullable(),alias:z.string(),
  path:z.string().regex(DOT_SESSION_PATH),
  model:z.object({requested:shownText}),effort:z.object({requested:shownText}),
  state:z.enum(DOT_WORKER_STATES),attention:z.enum(DOT_WORKER_ATTENTIONS).nullable(),attentionMessageId:z.string().nullable(),
  activeTaskId:z.string().nullable(),activeOpId:z.string().nullable(),
  runtimeStatus:shownText,lastSeenAt:z.string().nullable(),createdAt:z.string(),
  retiredAt:z.string().nullable(),retireReason:z.string().nullable(),
  checkedBy:z.object({worker:z.string().regex(DOT_WORKER_ID),task:z.string().regex(/^m\d+$/)}).optional(),
  checks:z.object({worker:z.string().regex(DOT_WORKER_ID),alias:z.string().max(32)}).optional(),
  // Who started it: the owner (the Work Console) or a lead.
  controlledBy:z.enum(['owner','lead']),
  // What the owner calls the room; only in the list.
  room:z.object({project:z.string().nullable(),workspace:z.boolean(),unlisted:z.boolean().optional(),name:z.string().nullable()}).nullable().optional().catch(null),
  // The Dot's own words on why it declined a start or a task. Text only; anything odd is dropped.
  declineReason:z.string().max(300).nullable().optional().catch(null),
  // Its one-time code was offered again after the worker had used it.
  accessReused:z.literal(true).optional(),
  // How many workers end with this lead, and how many of them are at work. Only in the list, and only when there are any. mark stands for
  // them: whoever ends the lead hands it back (expectedEnds), and nobody ends when it is another one by then.
  ends:z.object({workers:dotCount,busy:dotCount,mark:z.string().max(64)}).optional().catch(undefined),
});
const ownerJob=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,95}$/);

export function dotCommands(pc,{dotServer,dotTarget,rootTool,ownerProof}) {
  const memoFile=join(pc.dir,'dot-memos.json');
  async function ownerWorkers(op,b,signal){
    const target=dotTarget(dotStatusErrors.changed,true);
    ensure(b.origin===target.origin,dotStatusErrors.changed,'changed');
    const origin=serverOrigin,force=z.boolean().default(false);
    const schemas={
      'dot-workers':{origin,includeRetired:z.boolean().optional()},
      'dot-worker-check':{origin,worker:z.string().regex(DOT_WORKER_ID).optional(),job:ownerJob.optional(),dot:dotLabel.optional()},
      'dot-worker-retire':b.all===true?{origin,job:ownerJob,dot:dotLabel.optional(),all:z.literal(true)}:{origin,worker:z.string().regex(DOT_WORKER_ID),force,
        expectedState:z.enum(DOT_WORKER_STATES).optional(),expectedOpId:z.string().min(1).optional(),expectedEnds:z.string().max(64).optional()},
    };
    const input=z.strictObject(schemas[op]).safeParse(b);
    ensure(input.success,dotRoleErrors.request,'invalid_request');
    const {origin:server,...fields}=input.data;
    const list=op==='dot-workers',retire=op==='dot-worker-retire',single=retire&&!fields.all;
    // Management signatures cover the serialized field order used by the server.
    const management=single?ownerProof(target,{op,worker:fields.worker,expectedState:fields.expectedState,
      expectedOpId:fields.expectedOpId,force:fields.force}):null;
    const out=await rootTool(target,'mail_admin',{action:list?'dot-worker-list':op,...fields,
      ...(list&&{allControllers:true,includeReasons:true}),...(single&&{ownerOverride:true}),
      ...((fields.all||op==='dot-worker-check')&&{request:randomUUID()}),...(management&&{management})},signal);
    if(out?.error)return {ok:false,error:out.error};
    const data=z.object({workers:z.array(ownerWorker)}).safeParse(out);
    ensure(data.success,dotStatusErrors.invalid,'invalid');
    const {workers}=data.data;
    if(fields.all)ensure(workers.every(w=>w.job===fields.job && (!fields.dot||w.dot===fields.dot) && w.state==='retired'),dotStatusErrors.invalid,'invalid');
    if(single)ensure(workers.length===1 && workers[0].id===fields.worker && workers[0].state==='retired',dotStatusErrors.invalid,'invalid');
    return {ok:true,origin:server,workers};
  }

  // dot-look: who looks at the result of a worker before it counts, read without the value and saved with it. The signature
  // covers the operation and the fields in this order.
  async function ownerLook(b){
    const target=dotTarget(dotStatusErrors.changed,true);
    const input=z.strictObject({origin:serverOrigin,dot:dotLabel,look:z.enum(lookers).optional()}).safeParse(b);
    ensure(input.success,dotRoleErrors.request,'invalid_request');
    const {origin,...f}=input.data;
    ensure(origin===target.origin,dotStatusErrors.changed,'changed');
    const management=f.look!==undefined && ownerProof(target,{op:'dot-look',...f});
    const data=z.object({dot:z.literal(f.dot),look:z.enum(lookers)})
      .safeParse(await rootTool(target,'mail_admin',{action:'dot-look',...f,...(management&&{management})}));
    ensure(data.success,dotStatusErrors.invalid,'invalid');
    return {ok:true,...data.data};
  }

  // Settings polls status frequently. Reuse a short-lived capability result
  // for this registration only. Cache only the allowlisted Dot projection.
  let capabilities, changes=0;
  // The Dots were changed, or may have been. What was read before is not given out any more, nor is what only arrives now.
  function outdated(){
    changes++;
    if(capabilities)capabilities={...capabilities,until:0,dots:null,summary:null};
  }
  async function workerCapability(signal){
    if(!dotServer(true))return false;
    const target=dotTarget(dotStatusErrors.changed,true);
    if(capabilities?.server===target.server && capabilities.key===target.key && capabilities.until>Date.now())
      return true;
    const timeout=AbortSignal.timeout(2000),limit=signal?AbortSignal.any([signal,timeout]):timeout,asked=changes;
    const data=await rootTool(target,'mail_status',{},limit).catch(()=>null);
    // One answer that did not come in time takes nothing back: null only means that the server never answered yet.
    // The summary above keeps its own expiry, so no state is shown longer for it.
    if(!data)return capabilities?.server===target.server && capabilities.key===target.key ? true : null;
    const dots=dotStatusAnswer.safeParse(data);
    capabilities={server:target.server,key:target.key,until:Date.now()+(dots.success && settingUp(dots.data.dots) ? 10000 : 30000),
      dots:dots.success?dots.data:null,fresh:Date.now()+2000,summary:dotSummary(data,Date.now())};
    if(asked!==changes)outdated();
    return true;
  }
  // The status bar's Dot summary from the capability cache only: it never
  // sends a request. Unknown unless the cache belongs to the current owner
  // server and key and has not expired.
  function dotCounts(){
    const target=dotServer(true);
    if(!target || !capabilities || capabilities.server!==target.server || capabilities.key!==target.key ||
       !(capabilities.until>Date.now()))return null;
    return capabilities.summary ?? null;
  }
  async function readDots(target,signal) {
    // A fresh read replaces the cached summary; until it lands the summary is unknown.
    const cached=capabilities?.server===target.server && capabilities.key===target.key ? capabilities : null;
    if(cached)cached.dots=cached.summary=null;
    const data=await rootTool(target,'mail_status',{},signal);
    const projected=projectDots(target,data);
    if(cached && capabilities===cached)cached.summary=dotSummary(data,Date.now());
    return projected;
  }
  function projectDots(target,data){
    const parsed=dotStatusAnswer.safeParse(data);
    ensure(parsed.success,dotStatusErrors.invalid,'invalid');
    // Project field by field: nothing else from the answer reaches the page.
    return {origin:target.origin,mark:dotMark(parsed.data),...(parsed.data.cloudRevoked && {locked:true}),
      dots:parsed.data.dots.map(({label,connections,subscriptions,pending,role,roleRevision,dotLook,note})=>
        ({label,connections,subscriptions,pending,...(role && {role}),...(roleRevision && {roleRevision}),dotLook,...(note && {note})}))};
  }
  async function dotStatus(b,signal) {
    ensure(dotStatusRequest.safeParse(b).success,'지원하지 않는 요청입니다.','invalid_request');
    const target=dotTarget(dotStatusErrors.changed);
    if(capabilities?.server===target.server && capabilities.key===target.key && capabilities.fresh>Date.now() && capabilities.dots){
      const dots=capabilities.dots;
      capabilities.dots=null;
      return projectDots(target,dots);
    }
    return readDots(target,signal);
  }
  // Change one Dot's role on the configured owner server with its saved root
  // key, signed by this PC. The request is sent at most once and is never tied
  // to the page, so a closed tab cannot leave its outcome half known. Its success is
  // told at once: the page reads the list by itself, and a read that fails takes nothing back.
  async function dotRole(b) {
    const request=dotRoleRequest.safeParse(b);
    ensure(request.success,dotRoleErrors.request,'invalid_request');
    const {origin:asked,label,role,roleRevision}=request.data;
    const target=dotTarget(dotRoleErrors.changed);
    ensure(asked===target.origin,dotRoleErrors.changed,'changed');
    const management=ownerProof(target,{op:'dot-role',dot:label,role,roleRevision});
    const data=await rootTool(target,'mail_admin',{action:'dot-role',dot:label,role,roleRevision,management},
      undefined,{table:dotRoleErrors,as:{tool:'rejected'}});
    const answer=dotRoleAnswer.safeParse(data);
    ensure(answer.success && answer.data.dot===label && answer.data.role===role,dotRoleErrors.invalid,'invalid');
    return {origin:target.origin,label,role,roleRevision:answer.data.roleRevision};
  }
  // Delete one Dot, whatever state its connection is in, signed and told like a role change.
  // Sent at most once and never followed by revoke-dot or revoke-cloud.
  async function dotDisconnect(b) {
    const request=dotDisconnectRequest.safeParse(b);
    ensure(request.success,dotDisconnectErrors.request,'invalid_request');
    const {origin:asked,label,roleRevision}=request.data;
    const target=dotTarget(dotDisconnectErrors.changed);
    ensure(asked===target.origin,dotDisconnectErrors.changed,'changed');
    const management=ownerProof(target,{op:'dot-disconnect',dot:label,roleRevision});
    const data=await rootTool(target,'mail_admin',{action:'dot-disconnect',dot:label,roleRevision,management},
      undefined,{table:dotDisconnectErrors,as:{tool:'rejected'},codes:{[-32009]:'stale',[-32012]:'forbidden',[-32603]:'partial'}});
    const answer=dotDisconnectAnswer.safeParse(data);
    ensure(answer.success && answer.data.dot===label,dotDisconnectErrors.invalid,'invalid');
    return {origin:target.origin,label,disconnected:true};
  }
  const memos=origin=>getJSON(memoFile,{})[origin] ?? {};
  function memo(b) {
    const request=memoRequest.safeParse(b);
    ensure(request.success,'메모는 60자까지 넣을 수 있습니다.','invalid_request');
    const {origin,label,memo,was}=request.data;
    ensure(pc.config()?.origin===origin,dotStatusErrors.changed);
    const all=getJSON(memoFile,{}), old=all[origin] ?? {}, {[label]:now='',...rest}=old;
    // Another window has saved one over the memo this was written for: the owner chooses, nobody's text is lost unseen.
    if(now!==was && now!==memo)return {memos:old,changed:true};
    const memos=memo?{...rest,[label]:memo}:rest;
    saveJSON(memoFile,{...all,[origin]:memos});
    return {memos};
  }
  return {ownerWorkers,ownerLook,workerCapability,outdated,dotCounts,dotStatus,dotRole,dotDisconnect,memos,memo};
}
