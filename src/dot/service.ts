import {outputProblem} from './task-output.mts';
import {allowance} from '../mail/usage';
import {canReserve} from '../work/quota';
import {Outcome,DotGrant,MAX_BODY,LEASE_SUBJECT,bad,forbidden,conflict,canonical,bytesOf,Row} from '../mail/core';
import {DOT_SPAWN_MOST,DOT_WORKER_ALIAS,DOT_WORKER_EFFORTS,DOT_WORKER_MODELS,DOT_WORKER_DEFAULT_MODEL,DOT_WORKER_ID,parseTaskScope} from './workers.mts';
import type {MailService} from '../mailbox';
import {trustEnabled, verifyRoleManagement} from '../access/trust';
import {sha256Hex} from '../mail/webhook';
import {otherSeats} from './helpers';
import {checkedBy} from './chain';
import {aliasTaken,endsOf,endedBy,openWorkers,memberRows,agentRow,currentOperation} from './agents';
import {descriptionOf,roomBrief,roomLabel,saveDescription} from './describe';
import {DIRECT_CONTROL} from './direct.mts';
import {ADDED_MAX,addNote,addedBy,noAddition,skipLook} from './look';
import {stopOf} from './quiet';
import {dotNotes} from './silent';
import {chooseDot,dotsFor,openCheck,saveChoice,sendCheck} from './tend';
import {saveTeam} from './team';
import {pcAgent} from './pc';
import {ensureRoot,liveRoot,saveOperation,saveRequest,type Connection,type RequestContext,agentMail} from './queue';
import {callerKey} from '../mail/policy';
import {roomOf} from '../rooms/rooms';
import {armAlarm} from '../alarm';
import {retireWorker} from './end';
import {connections} from './roles';
import {createAgent,undescribed,REQUEST_MAX,dispatch} from './start';
import {workerView,operationView} from './views';
import {newsAfter,tookFrom} from './watch';
import {all,one} from '../storage/rows';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Ended workers stay for good, so a list shows the last ones only. An older one is found by its ID.
const RETIRED_SHOWN=50;

function workingAgent(s:MailService,a:Row,op?:Row){
  const next=a?.state==='idle' && checkedBy(s.sql,(op??currentOperation(s,a.agent_id))?.task_id);
  return next?agentRow(s,next.worker):a;
}
export function dotWorkerAnswer(s:MailService,job:string,worker:string,body:string,answerTo:string,hash:string,
    grants:DotGrant[],deadline:number,onTask?:RequestContext['onTask']):Outcome<string>{
  const a=workingAgent(s,agentRow(s,worker));
  if(!a || a.job!==job || a.kind!=='worker')return forbidden('worker_not_found');
  const grant=connections(s,grants).some(g=>g.label===a.dot) &&
    grants.find(g=>g.dot===a.dot && g.version===s.versions.get(g.dot) && !g.pending);
  return dispatch(s,{controller:String(a.controller),request:crypto.randomUUID(),hash,now:Date.now(),job,onTask},a,body,answerTo,
    grant?grant.id:null,deadline);
}

// The owner's Console spawns and sends as the owner. authGuard rechecks the room binding and device access
// as the first step of the transaction. guard rechecks room state and Dot reachability only for new work:
// an already-committed request replays its receipt even after these changed.
export type ConsoleVia={console:true;authGuard:()=>Outcome<never>|null;guard:()=>Outcome<never>|null;
  deadline:()=>number|null;readOnly:boolean;onTask?:(worker:string,task:string)=>void;
  /** Madang wants to know by itself, so nobody comes back for a receipt. */
  unasked?:true};

/** One command as its function sees it: who asks for what, and which workers it reaches. */
interface Call {
  s:MailService; action:string; input:Record<string,unknown>; via?:ConsoleVia; c:RequestContext; grants:DotGrant[];
  /** The worker and the Dot it names, empty for none. */
  name:string; label:string;
  /** The owner, or a list of everybody's workers. */
  all:boolean;
  /** The rooms this lead holds a live lease for right now. */
  leases:Set<string>;
  /** What was stored for this request before, if it comes again. */
  previous?:Row;
}

// A lead also reaches the owner's workers, spawned from the Console, but only in a room it holds
// a live lease for right now. Other leads' workers stay out of reach; operations still record the lead as controller.
const reachable=(q:Call,a:Row)=>q.all || a.controller===q.c.controller || a.controller==='owner' && q.leases.has(String(a.job));
const viewWorker=(q:Call,a:Row)=>workerView(q.s,a,q.input.includeReasons===true);
const viewOperation=(q:Call,o:Row)=>operationView(q.s.sql,o,q.input.includeReasons===true);

// retired: with the ended ones, the last of them only unless one is named.
function selected({s,c,input,action,name,label,all,leases}:Call,retired=false):Row[]{
  // A worker ID selects only by ID, without a look at the others. Aliases never take an ID's shape, so dw… is never read as an alias.
  const byId=DOT_WORKER_ID.test(name),state=action==='dot-worker-list'?input.state as string??null:null;
  const found=(index:string,end:string)=>s.sql.exec(memberRows(index,action==='dot-worker-list' && input.afterSeq===undefined)+` WHERE a.kind='worker' AND (? OR a.controller=? OR a.controller='owner')
    AND ${byId?'a.agent_id=?':"(?='' OR a.alias=?)"} AND (?='' OR a.job=?) AND (?='' OR r.dot=?) AND (? IS NULL OR a.state=?) ${end}`,
    Number(all),c.controller,...(byId?[name]:[name,name]),c.job,c.job,label,label,state,state).toArray()
    .filter(a=>all||a.controller===c.controller||leases.has(String(a.job)));
  if(byId)return found('',retired?'':'AND a.retired_at IS NULL');
  const rows=found('da_path_active','AND a.retired_at IS NULL ORDER BY a.rowid');
  return retired?[...found('da_retired','AND a.retired_at IS NOT NULL ORDER BY a.retired_at DESC LIMIT '+RETIRED_SHOWN).reverse(),...rows]:rows;
}

// A receipt shows current worker rows. A lead sees its own workers, and the owner's workers only while it
// holds a live lease in their room right now, also when it replays an earlier request.
function receipt(q:Call):Outcome<Record<string,unknown>>{
  const {s,c,via,action,previous}=q;
  const ops=all(s.sql,'SELECT * FROM dot_operations WHERE controller=? AND request=? ORDER BY ordinal',c.controller,c.request);
  const rows=ops.map(o=>agentRow(s,o.agent_id)).filter(a=>a.kind==='worker');
  if(!rows.every(a=>reachable(q,a)))return forbidden('worker_lease_required');
  if(previous && via?.onTask && ops.length===1 && ops[0].task_id!=null)via.onTask(String(ops[0].agent_id),String(ops[0].answer_id??ops[0].task_id));
  const operations=ops.map(o=>viewOperation(q,o));
  const workers=rows.map(a=>viewWorker(q,a));
  return {ok:{request:c.request,workers,operations,
    ...(ops.some(o=>descriptionOf(s,o.task_id)?.state==='describing')&&{describing:true}),
    ...(action==='dot-worker-spawn'&&{preview:false}),
    ...(via&&action==='dot-worker-retire'&&{ended:ops.flatMap(o=>endedBy(s,o))}),
    next:workers.some(w=>w.attention==='question'||w.attention==='blocked')?'answer':
      operations.some(o=>['queued','claimed','sent'].includes(String(o.outcome)))?'wait':'none'}};
}

// What a watch asks for once a minute: what came after a number, and who is at work now. What lies behind them costs nothing.
// Of a worker named without a number it is what came since its last task was given, so that a result that is there comes at once.
function watchWorkers(q:Call,number:number):Outcome<Record<string,unknown>>{
  const {s,c}=q;
  if(!c.job)return bad('invalid_request');
  const task=number===0 && q.name?currentOperation(s,q.name)?.task_id:null,after=task==null?number:Number(String(task).slice(1));
  const atWork=selected({...q,name:''}).filter(a=>a.state!=='idle').map(a=>({a,view:viewWorker(q,a)})).filter(({view})=>view.partOf===undefined);
  const {events,...news}=newsAfter(s,c.job,after,atWork.map(w=>w.a),a=>reachable(q,a)),dots=dotNotes(s,c.now);
  return {ok:{...news,
    // The one who ended a worker has been told so in the answer to that.
    events:events.map(e=>e.reason==='ended' && one(s.sql,"SELECT 1 FROM dot_operations WHERE agent_id=? AND kind='retire' AND controller=?",e.worker,c.controller)?{...e,own:true}:e),
    working:atWork.map(({a,view})=>view.rechecks===undefined?view:{...view,took:tookFrom(s.sql,a.active_task_id)}),...(dots.length&&{dots})}};
}

function listWorkers(q:Call):Outcome<Record<string,unknown>>{
  const {s,input,c,all:everyone}=q,{job}=c,byId=DOT_WORKER_ID.test(q.name);
  if(input.afterSeq!==undefined)return watchWorkers(q,Number(input.afterSeq));
  const rows=selected(q,input.includeRetired===true||input.state==='retired');
  const operations=input.includeTurns===true?rows.flatMap(a=>all(s.sql,'SELECT * FROM dot_operations WHERE agent_id=? ORDER BY rowid DESC LIMIT 50',
    a.agent_id).map(o=>viewOperation(q,o))):undefined;
  // Who asks for one worker looks again and again, and is told by the worker's own row that it waits for its Dot.
  const dots=byId?[]:dotNotes(s,c.now);
  // Only the owner's list of all workers shows what each room is called.
  const rooms=new Map(everyone&&!byId?rows.map(a=>[a.job,null as ReturnType<typeof roomLabel>]):[]);
  for(const room of rooms.keys())rooms.set(room,roomLabel(s,room));
  // Whoever is about to end a lead is told who ends with it.
  const ends=(a:Row)=>{const all=a.state==='busy' && a.active_task_id!=null?endsOf(s,a.active_task_id):null;return all?.workers?{ends:all}:{};};
  const seats=new Map<string,ReturnType<typeof otherSeats>>();
  let counts:ReturnType<typeof openWorkers>|undefined;
  const workers=rows.map(a=>{
    const view=viewWorker(q,a),dot=String(a.dot);
    if(view.waitsForSeat && ((counts??=openWorkers(s.sql)).get(dot)?.busy??0)<6 && !seats.has(dot))
      seats.set(dot,otherSeats(s.sql,a.root_id,a.agent_list,w=>(!job || w.job===job) && reachable(q,w)));
    return {...view,...ends(a),...(rooms.has(a.job)&&{room:rooms.get(a.job)}),...(view.waitsForSeat && {others:seats.get(dot)})};
  });
  return {ok:{workers,...(dots.length&&{dots}),
    ...(input.includeDots===true&&roomOf(s,job)?.state==='open'&&{available:dotsFor(s)}),...(operations&&{operations})}};
}

function retireWorkers(q:Call,rows:Row[]):Outcome<Record<string,unknown>>{
  const {s,c,input,via,name}=q;
  if(input.all===true ? !c.job || name : !name || rows.length>1)return bad('worker_selector_required');
  if(!rows.length && !input.all)return forbidden('worker_not_found');
  for(const a of rows){
    if(input.expectedState!==undefined && input.expectedState!==a.state ||
       input.expectedOpId!==undefined && input.expectedOpId!==currentOperation(s,a.agent_id)?.op_id)return conflict('worker_changed');
    // Those the owner agreed to end with it. A lead gives its parts away without a new operation of its own.
    if(input.expectedEnds!==undefined){
      const ends=endsOf(s,a.active_task_id);
      if(ends.mark!==input.expectedEnds)return conflict('worker_changed',{ends});
    }
    if(a.state==='busy'||a.state==='spawning'||checkedBy(s.sql,currentOperation(s,a.agent_id)?.task_id)){
      if(input.force!==true)return conflict('worker_busy');
      if(!via && (!input.expectedState||!input.expectedOpId))return bad('worker_expected_required');
    }
  }
  saveRequest(s,c,q.action);
  // Detaching frees the alias. Late mail from this worker ID stays refused.
  for(const [ordinal,a] of rows.entries()){
    retireWorker(s,a,via?'owner_ended':input.force?'forced':'retired',c.now);
    saveOperation(s,c,a,'retire',{ordinal,outcome:'retired'});
  }
  return receipt(q);
}

function additionReceipt(q:Call):Outcome<Record<string,unknown>>{
  const {s,c}=q,kept=addedBy(s,c),a=kept && agentRow(s,kept.to_);
  return a && reachable(q,a)?{ok:{request:c.request,workers:[viewWorker(q,a)],taskId:kept.task_id,addedId:kept.message_id,next:'wait'}}:conflict('worker_not_at_work');
}
// Something more for a worker at work. It wakes nobody (dot/look.ts).
function addToTask(q:Call,a:Row):Outcome<Record<string,unknown>>{
  const {s,c,input}=q,{job,now}=c,asked=currentOperation(s,a.agent_id);
  if(input.expectedOpId!==undefined && input.expectedOpId!==asked?.op_id)return conflict('worker_changed');
  a=workingAgent(s,a,asked);
  const op=a.agent_id===asked?.agent_id?asked:currentOperation(s,a.agent_id),task=a.active_task_id;
  const reason=noAddition(s,a,op,!!stopOf(s,a));
  if(reason)return conflict(reason==='managed'?'managed_work_required':'worker_not_at_work',{reason});
  if(roomOf(s,job)?.state!=='open')return forbidden('outside_scope');
  if(typeof input.body!=='string' || !input.body.trim() || bytesOf(input.body)>ADDED_MAX)return bad('invalid_body');
  if(!allowance(s.sql,now,bytesOf(input.body),1))return conflict('worker_limit');
  saveRequest(s,c,q.action);
  addNote(s,task,agentMail(s,job,String(a.agent_id),input.body,null,c.hash,now,c.keyId,String(task),undefined,true),c);
  return additionReceipt(q);
}

// A room may contain workers from several Dots. Validate the entire set before writing any controls. A Dot does one check for
// everybody who asks meanwhile, and each request keeps a receipt of its own.
function checkWorkers(q:Call,rows:Row[]):Outcome<Record<string,unknown>>{
  const {s,c,grants}=q,{sql}=s,{now}=c;
  if(!rows.length)return forbidden('worker_not_found');
  const live=connections(s,grants);
  const plans:{agent:Row;grant:string;open?:Row}[]=[];
  for(const [dot,agent] of new Map(rows.map(a=>[String(a.dot),a]))){
    const root=liveRoot(s,dot);
    if(!root)return forbidden('worker_not_found');
    const connection=live.find(g=>g.label===dot),grant=grantOf(q,dot);
    if(!connection||!grant)return forbidden('dot_not_single');
    if(connection.role!=='workers' || root.connection_id!==connection.connectionId ||
       root.role_revision!==connection.roleRevision)return conflict('binding_drift');
    plans.push({agent,grant:grant.id,open:openCheck(s,root.root_id)});
  }
  const count=plans.filter(p=>!p.open).length;
  if(count && !allowance(sql,now,count*bytesOf(DIRECT_CONTROL),count))return conflict('worker_limit');
  if(count && !canReserve(sql,now,'check',count))return conflict('quota_insufficient_for_reservation');
  const targets=plans.map(({agent,grant,open})=>String(open?.op_id??sendCheck(s,agent.root_id,grant,now).op));
  if(q.via?.unasked)return {ok:{}};
  saveRequest(s,c,q.action);
  plans.forEach(({agent},ordinal)=>saveOperation(s,c,agent,'check',{ordinal,target:targets[ordinal],outcome:'sent'}));
  return receipt(q);
}

const grantOf=({s,grants}:Call,dot:string)=>grants.find(g=>g.dot===dot && g.version===s.versions.get(dot) && !g.pending);
/** The Dot a start or a message goes to, with the connection that carries it. */
type Place={dot:string;connection:Connection;grant:string;connected:ReturnType<typeof connections>;pick?:ReturnType<typeof chooseDot>};
function placeFor(q:Call,named:string[],usable:Connection[],worker?:Row):Outcome<Place>{
  const {s}=q,pick=named.length?chooseDot(s,named,new Set(usable.filter(g=>g.role==='workers').map(g=>g.label))):undefined;
  if(pick && !pick.dot)return forbidden('no_dot_usable',{dots:pick.places});
  const dot=pick?.dot || q.label || String(worker?.dot??'');
  if(!dot || worker && worker.dot!==dot)return bad('dot_required');
  const connected=connections(s,q.grants),connection=connected.find(g=>g.label===dot) as Connection|undefined,grant=grantOf(q,dot);
  if(connection && connection.role!=='workers')return forbidden('dot_role_incompatible');
  if(!connection || !grant)return forbidden('dot_not_single');
  const root=liveRoot(s,dot);
  if(root && (root.connection_id!==connection.connectionId || root.role_revision!==connection.roleRevision))return conflict('binding_drift');
  return {ok:{dot,connection,grant:grant.id,connected,pick}};
}

function sendToWorker(q:Call,a:Row,grant:string):Outcome<Record<string,unknown>>{
  const {s,c,input,via}=q;
  if(via && input.answerTo!==undefined)return bad('invalid_body');
  const sent=dispatch(s,c,a,input.body,input.answerTo,grant,via?.deadline(),via?.readOnly,!!via);
  if('error' in sent)return sent;
  if(input.recheck===false)skipLook(s,input.answerTo===undefined?sent.ok:a.active_task_id);
  return receipt(q);
}

type Group={model:string;effort:string;count:number;name?:string};
// What a start asks for, checked: how many workers of which kind.
function groupsOf({s,input,c:{job}}:Call):Outcome<Group[]>{
  const groups=input.workers as (Omit<Group,'model'>&{model?:string})[];
  if(!Array.isArray(groups)||!groups.length || groups.some(g=>!g || !DOT_WORKER_EFFORTS.some(e=>e===g.effort) ||
     g.model!==undefined && !DOT_WORKER_MODELS.some(m=>m===g.model) || !Number.isSafeInteger(g.count)||g.count<1 ||
     g.name!==undefined && (g.count!==1 || !DOT_WORKER_ALIAS.test(g.name) || DOT_WORKER_ID.test(g.name) || s.dots.includes(g.name))))return bad('invalid_workers');
  const names=groups.flatMap(g=>g.name??[]);
  if(new Set(names).size!==names.length || names.some(name=>aliasTaken(s.sql,name,job)))return conflict('worker_name_taken');
  if(groups.reduce((n,g)=>n+g.count,0)>DOT_SPAWN_MOST)return bad('invalid_workers');
  return {ok:groups.map(g=>({model:g.model??DOT_WORKER_DEFAULT_MODEL,effort:g.effort,count:g.count,...(g.name!==undefined && {name:g.name})}))};
}
// bindingHash: what the preview showed. The start goes ahead only while it still holds.
function startWorkers(q:Call,{dot,connection,grant,connected,pick}:Place,named:string[],seen:Connection|undefined,bindingHash:string|null):Outcome<Record<string,unknown>>{
  const {s,c,input,via}=q,{sql}=s,{job,now,controller}=c,binding=connection.connectionId;
  // The previewed binding must still be the one this transaction sees.
  if(!seen || seen.connectionId!==binding || seen.roleRevision!==connection.roleRevision ||
     input.expectedBindingHash!==undefined && bindingHash!==input.expectedBindingHash)return conflict('binding_drift');
  const liveCount=openWorkers(sql).get(dot)?.open??0;
  if(roomOf(s,job)?.state!=='open')return forbidden('outside_scope');
  const groups=groupsOf(q);
  if('error' in groups)return groups;
  const workers=groups.ok,total=workers.reduce((n,g)=>n+g.count,0);
  const brief=input.brief,lead=input.lead as {helpers:string[]}|undefined;
  if(lead && (!via || brief===undefined ||
    !lead.helpers.every(h=>connected.some(g=>g.label===h && g.role==='workers' && g.activeSubscriptions>0) || pcAgent(s,job,h))))return bad('invalid_lead');
  if(brief!==undefined && (total!==1||typeof brief!=='string'||!brief.trim()||bytesOf(brief)>MAX_BODY))return bad('invalid_brief');
  // A lead states the scope itself. What the owner writes in the Console is described first.
  const describes=!!via && typeof brief==='string' && undescribed(brief);
  if(brief!==undefined && !describes && !parseTaskScope(brief))return bad('task_scope_required');
  const shape=brief===undefined?undefined:outputProblem(brief);
  if(shape)return bad('output_refused',{reason:shape});
  if(describes && bytesOf(brief as string)>REQUEST_MAX)return bad('invalid_brief');
  if(input.apply!==true)return {ok:{preview:true,request:c.request,room:roomBrief(s,job,controller,now),dot,...(pick&&{dots:pick.places}),bindingHash,workers,liveCount,next:'apply'}};
  if(!allowance(sql,now,total*bytesOf(DIRECT_CONTROL)+(brief?bytesOf(brief):0),total+Number(!!brief)))return conflict('worker_limit');
  if(!canReserve(sql,now,brief?'task':'spawn',total))return conflict('quota_insufficient_for_reservation');
  saveRequest(s,c,q.action);
  const r=ensureRoot(s,dot,connection,now);
  let ordinal=0;
  for(const {model,effort,count,name} of workers)for(let i=0;i<count;i++){
    const a=createAgent(s,c,{root:String(r.root_id),dot,binding,keeper:controller,alias:name,model,effort,ordinal:ordinal++,grant,
      deadline:via?.deadline(),brief,readOnly:via?.readOnly}),task=String(a.active_task_id);
    if(input.recheck===false && brief!==undefined)skipLook(s,task);
    if(pick)saveChoice(s,String(a.agent_id),named,Object.fromEntries(Object.entries(pick.places).filter(([d,place])=>d!==dot && place!=='ready')));
    if(lead)saveTeam(s,task,job,String(a.agent_id),[...new Set([dot,...lead.helpers])],now);
    if(describes)saveDescription(s,task,job,String(a.agent_id),now);
  }
  return receipt(q);
}

// Whose workers these are: a lead with a lease speaks for its own subject, everyone else for the owner or the subject named.
function controllerOf(s:MailService,input:Record<string,unknown>,job:string,keyId:string|undefined,now:number):Outcome<string>{
  let controller=String(input.subject??'owner');
  if(keyId){
    const caller=callerKey(s,'pc',keyId);
    if('error' in caller)return caller;
    const lease=one(s.sql,'SELECT subject FROM lead_leases WHERE key_id=? AND job=? AND ended_at IS NULL AND expires_at>?',keyId,job,now);
    if(!lease||caller.key?.rooms.length!==1||caller.key.rooms[0]!==job)return forbidden('worker_lease_required');
    controller=String(lease.subject);
  }
  if((input.subject!==undefined || keyId) && (!LEASE_SUBJECT.test(controller)||one(s.sql,'SELECT 1 FROM lead_blocks WHERE subject=?',controller)))
    return forbidden('worker_controller_refused');
  return {ok:controller};
}

// Every command keeps this order: who may ask, an earlier request answered again, what holds for new work only, the change.
export async function dotWorkerAdmin(s:MailService,action:string,input:Record<string,unknown>,keyId?:string,
    via?:ConsoleVia):Promise<Outcome<Record<string,unknown>>>{
  const spawn=action==='dot-worker-spawn',send=action==='dot-worker-send';
  const retire=action==='dot-worker-retire',list=action==='dot-worker-list',check=action==='dot-worker-check';
  if(![spawn,send,retire,list,check].some(Boolean))return bad('unknown admin action');
  const preview=spawn && input.apply!==true,owner=retire && input.ownerOverride===true;
  const job=String(input.job??''),name=String(input.worker??''),label=String(input.dot??'');
  if(via){
    if(keyId || !(spawn && input.apply===true || send || retire || check) || input.subject!==undefined)return forbidden('worker_lease_required');
    if(!spawn && !DOT_WORKER_ID.test(name))return bad('worker_id_required');
  // A lead lease spawns and sends in its own room. The root lists, checks, retires and previews spawns.
  }else if(keyId ? !spawn && !send : send || spawn && !preview)
    return forbidden('worker_lease_required');
  const request=String(input.request??(send||spawn||check?'':crypto.randomUUID()));
  if(!UUID.test(request))return bad('invalid_request');
  const grants=input.grants as DotGrant[]??[];
  // A start may name several Dots. It goes to the first that can take it (dot/tend.ts).
  const named=spawn && Array.isArray(input.dots)?[...new Set(input.dots.map(String))]:[];
  if(input.dots!==undefined && (named.length<2 || label || via))return bad('invalid_dots');
  if(input.recheck!==undefined && !(input.recheck===false && (spawn||send)))return bad('invalid_request');
  const add=input.addition===true;
  if(input.addition!==undefined && !(add && send && input.recheck===undefined && input.answerTo===undefined))return bad('invalid_request');
  // The confirmed binding: Dot, connection, role revision and room.
  const usable=(spawn?connections(s,grants):[]) as Connection[],bound=(dot:string)=>usable.find(g=>g.label===dot);
  const only=bound(label),bindingHash=named.length?await sha256Hex(canonical([named.map(dot=>[dot,bound(dot)?.connectionId??null,bound(dot)?.roleRevision??null]),job])):
    only?await sha256Hex(canonical([label,only.connectionId,only.roleRevision,job])):null;
  const {grants:ignored,management,subject,expectedBindingHash,apply,includeReasons,...intent}=input;
  const hash=await sha256Hex(canonical({...intent,action}));
  if(owner && trustEnabled(s.sql)){
    try{
      const recheck=await verifyRoleManagement(s.sql,s.env.PUBLIC_ORIGIN.replace(/\/$/,''),
        {op:action,worker:name,expectedState:input.expectedState,expectedOpId:input.expectedOpId,force:input.force===true},management);
      recheck();
    }catch{return forbidden('owner_proof_required');}
  }
  const result=s.ctx.storage.transactionSync(():Outcome<Record<string,unknown>>=>{
    const denied=via?.authGuard();
    if(denied)return denied;
    const now=Date.now(),controller=controllerOf(s,input,job,keyId,now);
    if('error' in controller)return controller;
    if(owner && (!DOT_WORKER_ID.test(name)||input.all))return bad('worker_id_required');
    const c:RequestContext={controller:controller.ok,request,hash,now,job,keyId,onTask:via?.onTask};
    const q:Call={s,action,input,via,c,grants,name,label,all:owner || !keyId && (subject===undefined || list && input.allControllers===true),
      leases:new Set(c.controller==='owner'?[]:all(s.sql,'SELECT job FROM lead_leases WHERE subject=? AND ended_at IS NULL AND expires_at>?',
        c.controller,now).map(l=>String(l.job)))};
    if(list)return listWorkers(q);
    q.previous=one(s.sql,'SELECT * FROM dot_requests WHERE controller=? AND request=?',c.controller,request);
    if(q.previous && !preview){
      if(q.previous.input_hash!==hash)return conflict('request_conflict');
      const replay=add?additionReceipt(q):receipt(q);
      return via && 'ok' in replay?{ok:{...replay.ok,replayed:true}}:replay;
    }
    const refused=via?.guard();
    if(refused)return refused;
    if(!retire && !preview && s.get('control_pause')==='1')return conflict('worker_controls_paused');
    // Deleting a whole room takes only the caller's own workers: a lead does not delete the owner's by the way.
    const rows=(spawn?[]:selected(q)).filter(a=>!(retire && input.all===true) || q.all || a.controller===c.controller);
    if(retire)return retireWorkers(q,rows);
    if(send && !name || name && rows.length!==1)return forbidden('worker_not_found');
    if(add)return addToTask(q,rows[0]);
    if(check)return checkWorkers(q,rows.map(a=>workingAgent(s,a)));
    if(send && input.answerTo!==undefined)rows[0]=workingAgent(s,rows[0]);
    const place=placeFor(q,named,usable,rows[0]);
    if('error' in place)return place;
    return send?sendToWorker(q,rows[0],place.ok.grant):startWorkers(q,place.ok,named,bound(place.ok.dot),bindingHash);
  });
  if('ok' in result && !list && !preview){
    for(const w of s.waiters)if(w.dot)w.wake();
    await armAlarm(s);
  }
  return result;
}
