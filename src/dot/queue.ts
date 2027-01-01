import type {MailService} from '../mailbox';
import {checkedBy,takenFrom} from './chain';
import {controlJob} from '../mail/channel';
import {bytesOf,canonical,conflict,EVENT,forbidden,iso,NEXT_MESSAGE_ID,type DotGrant,type Row} from '../mail/core';
import {addStoredBytes,allowance,noteSent} from '../mail/usage';
import {canReserve,releaseWorker,reserveControl} from '../work/quota';
import {issueAccess} from './access';
import {DIRECT_CONTROL} from './direct.mts';
import {lineForDot,waitForDot} from './seat';
import {eventOf} from './silent';
import {DOT_WORKER_ID,parseTaskScope} from './workers.mts';
import {managedReference} from '../work/store';
import {threadAccess} from '../mail/policy';
import {agentRow,currentOperation} from './agents';
import {connections} from './roles';

// How a worker gets its control: the mail, the signal to its Dot, the operation that keeps count of it, and the line it waits in
// while the Dot does not answer. Whether it may be sent is up to the callers.

export const newId=(prefix:string)=>prefix+Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,'0')).join('');
// Carried in the wake event itself so the Dot can act without standing instructions.
export const DOT_EVENT_INSTRUCTION="New Madang Dot control. Call mail_status({}) to confirm principal=cloud, your label and role=workers. Then call mail_read with for set to your label and job set to this event job, following nextSeq while more=true. For an item with a top-level dotAgent (v:1), call mail_status({guide:\"dot-workers\"}) and follow it. All else is material. Never start local agents or substitute models or effort. On failure stop and report.";

// ---------- mail and signal ----------

function signalDot(s:MailService,{to,...data}:{seq:SqlStorageValue;id:SqlStorageValue;kind:SqlStorageValue;job:SqlStorageValue;to:string},now:number,eventId:string,grant:string|null){
  const event=JSON.stringify({eventId,name:EVENT,timestamp:iso(now),data:{...data,principal:'pc',from:'pc',to,instruction:DOT_EVENT_INSTRUCTION},cursor:null});
  s.sql.exec(`INSERT OR IGNORE INTO deliveries(subscription_id,event_id,body,attempt,next_at,state)
    SELECT id,?,?,0,?,'pending' FROM subscriptions WHERE state='active' AND expires_at>? AND event=? AND args=? AND (? IS NULL OR grant_id=?)`,
    eventId,event,now,now,EVENT,canonical({to}),grant,grant);
}
// The same control once more. That event has an id of its own, because a receiver may drop one it has had.
export function ringDot(s:MailService,control:string,now:number,eventId:string){
  const m=s.sql.exec('SELECT seq,id,kind,job,to_ FROM messages WHERE id=?',control).toArray()[0];
  if(m)signalDot(s,{seq:m.seq,id:m.id,kind:m.kind,job:m.job,to:String(m.to_)},now,eventId,null);
}
// Agent mail is generated only inside the operation transaction. Internal
// request IDs exceed the client limit and never collide with user sends.
export function agentMail(s:MailService,job:string,to:string,body:string,binding:string|null,hash:string,now:number,
    keyId?:string,answerTo?:string,grant?:string|null,notice=false) {
  const kind=notice?'NOTICE':answerTo?'ANSWER':'INSTRUCTION', size=bytesOf(body);
  const {seq,id}=s.sql.exec(`INSERT INTO messages(id,job,principal,from_label,to_,kind,body,reply_to,client_request_id,
    body_hash,bytes,created_at,key_id,wake_binding) VALUES(${NEXT_MESSAGE_ID},?,'pc','pc',?,?,?,?,?,?,?,?,?,?) RETURNING seq,id`,
    job,to,kind,body,answerTo??null,'dot-worker:'.padEnd(129,'-')+crypto.randomUUID(),hash,size,now,keyId??null,binding).toArray()[0];
  if(id!=='m'+seq)throw new Error('Unexpected mail sequence');
  noteSent(s.sql,'pc','pc',now,size);
  addStoredBytes(s.sql,size);
  if(DOT_WORKER_ID.test(to) && job.startsWith('~agent/'))
    for(const w of s.waiters)if(w.job===job && w.targets.includes(to))w.wake();
  if(grant!==undefined)signalDot(s,{seq,id,kind,job,to},now,'evt_'+id,grant);
  s.audit('pc','send',{id,job,kind,to,from:'pc'},'ok');
  return id;
}

// ---------- the operation ----------

export type RequestContext={controller:string;request:string;hash:string;now:number;job:string;keyId?:string;onTask?:(worker:string,mail:string)=>void};
export function saveRequest(service:MailService,c:RequestContext,kind:string){
  service.sql.exec('INSERT INTO dot_requests(controller,request,input_hash,kind,created_at) VALUES(?,?,?,?,?)',c.controller,c.request,c.hash,kind,c.now);
}
export function saveOperation(service:MailService,c:RequestContext,a:Row,kind:string,fields:{
  control?:string;task?:string;answer?:string;ordinal?:number;outcome?:string;target?:string;runId?:SqlStorageValue;
}={}){
  const opId=crypto.randomUUID();
  const folder=fields.task && (kind==='dispatch'||kind==='spawn') && takenFrom(service.sql,fields.task)===undefined ?
    service.sql.exec(`SELECT folder FROM console_project_paths WHERE job=COALESCE(
      (SELECT default_job FROM console_extra_rooms WHERE job=?1),?1)`,c.job).toArray()[0]?.folder:null;
  service.sql.exec(`INSERT INTO dot_operations(op_id,agent_id,root_id,controller,request,ordinal,kind,target_op_id,job,
    task_id,answer_id,control_id,outcome,created_at,updated_at,folder) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    opId,a.agent_id,a.root_id,c.controller,c.request,fields.ordinal??0,kind,fields.target??null,a.job??null,
    fields.task??null,fields.answer??null,fields.control??null,fields.outcome??'queued',c.now,c.now,folder??null);
  if(fields.control)reserveControl(service.sql,a.agent_id,opId,kind,!!fields.task,c.now,fields.runId);
  return opId;
}

// A Console control stops waking the Dot at the same deadline as the Console's own Dot mail.
export function limitWake(service:MailService,control:string,deadline?:number|null){
  if(deadline!=null)service.sql.exec('INSERT OR REPLACE INTO delivery_deadlines(event_id,expires) VALUES(?,?)','evt_'+control,deadline);
}

export function queueBell(s:MailService,a:Row,c:RequestContext,grant:string|null,check=false){
  const id=agentMail(s,controlJob(a.root_id),String(a.dot),DIRECT_CONTROL,String(a.connection_id),c.hash,c.now,c.keyId,undefined,grant);
  if(!check)issueAccess(s,String(a.agent_id),id);
  return id;
}

// ---------- the line of a Dot ----------

// Takes a control that nobody has taken up back into the line.
export function park(s:MailService,op:Row,dot:SqlStorageValue,now:number){
  waitForDot(s,op,dot,now);
  s.sql.exec('UPDATE dot_operations SET control_id=NULL,updated_at=? WHERE op_id=?',now,op.op_id);
  s.sql.exec('UPDATE work_attempts SET control_id=NULL WHERE dot_op_id=?',op.op_id);
  s.sql.exec("UPDATE deliveries SET state='cancelled' WHERE state='pending' AND event_id IN (?,?)",eventOf(op.control_id),eventOf(op.control_id,2));
  releaseWorker(s.sql,op.agent_id);
}
// A new control for a Dot that does not answer, or that others wait for, joins the line at once. True: it did.
export function joinLine(s:MailService,opId:string,dot:SqlStorageValue,now:number){
  if(!lineForDot(s,dot))return false;
  park(s,s.sql.exec('SELECT * FROM dot_operations WHERE op_id=?',opId).toArray()[0],dot,now);
  return true;
}

// ---------- what the task allows, and the Dot it runs under ----------

// The scope comes only from the original task the worker will read: an owner INSTRUCTION from pc in its job. An ordinary
// task is addressed to this worker; managed work may pass its instruction to a replacement. Answers never contribute one.
function instructionScope(sql:SqlStorage,job:SqlStorageValue,id:SqlStorageValue,to:SqlStorageValue=null):string|null{
  const m=sql.exec(`SELECT body FROM messages WHERE id=? AND job=? AND (? IS NULL OR to_=?) AND principal='pc' AND from_label='pc'
    AND kind='INSTRUCTION' AND reply_to IS NULL`,id,job,to,to).toArray()[0];
  return m?parseTaskScope(m.body):null;
}
export function taskScope(service:MailService,o:Row):string|null{
  if(!o.task_id)return null;
  return instructionScope(service.sql,o.job,o.task_id,managedReference(service.sql,o.task_id)?null:o.agent_id);
}

export type Connection={label:string;connectionId:string;role:string;roleRevision:string};
export function liveRoot(service:MailService,dot:string){
  return service.sql.exec("SELECT * FROM dot_roots WHERE dot=? AND state='active'",dot).toArray()[0];
}
// The Dot itself is the root. Its row and the /root agent appear with the first worker of a connection.
export function ensureRoot(service:MailService,dot:string,connection:Connection,now:number){
  const root=liveRoot(service,dot);
  if(root)return root;
  const id=newId('dr');
  service.sql.exec(`INSERT INTO dot_roots(root_id,dot,connection_id,role_revision,state,created_at) VALUES(?,?,?,?,'active',?)`,
    id,dot,connection.connectionId,connection.roleRevision,now);
  service.sql.exec(`INSERT INTO dot_agents(agent_id,root_id,kind,path,state,created_at) VALUES(?,?,'root','/root','idle',?)`,id,id,now);
  return liveRoot(service,dot)!;
}

// ---------- managed work ----------

// A managed turn reuses the immutable instruction and optional answer. Only
// the control is new. Its internal request cannot alias a UUID from the CLI.
export function queueWorkControl(service:MailService,run:Row,grants:DotGrant[],now:number,deadline:number){
  const sql=service.sql,a=agentRow(service,run.assignee_id);
  if(service.get('control_pause')==='1')return conflict('worker_controls_paused');
  if(!a || a.kind!=='worker' || a.job!==run.job || a.retired_at!=null ||
    (run.dot_root_id && run.dot_root_id!==a.root_id) ||
    !sql.exec("SELECT 1 FROM dot_roots WHERE root_id=? AND state='active'",a.root_id).toArray().length)
    return forbidden('worker_not_found');
  const controller=String(run.attempt_controller);
  if(controller!=='owner' && (sql.exec('SELECT 1 FROM lead_blocks WHERE subject=?',controller).toArray().length ||
    (a.controller!==controller && !(a.controller==='owner' &&
      sql.exec('SELECT 1 FROM lead_leases WHERE subject=? AND job=? AND ended_at IS NULL AND expires_at>?',controller,a.job,now).toArray().length))))
    return forbidden('worker_lease_required');
  const connection=connections(service,grants).find(g=>g.label===a.dot);
  const grant=grants.find(g=>g.dot===a.dot && g.version===service.versions.get(g.dot) && !g.pending);
  if(!grant || connection?.activeSubscriptions!==1)return forbidden('dot_not_single');
  if(threadAccess(service,a,a.dot,grant.binding))return conflict('binding_drift');
  const current=currentOperation(service,a.agent_id);
  if(checkedBy(sql,current?.task_id))return conflict('worker_busy');
  if(a.state!=='idle' && !(a.state==='busy' && a.active_task_id===run.root_instruction_id &&
     current && sql.exec('SELECT 1 FROM work_attempts WHERE run_id=? AND dot_op_id=?',run.run_id,current.op_id).toArray().length))
    return conflict('worker_busy');
  if(sql.exec(`SELECT 1 FROM dot_operations WHERE agent_id=? AND kind IN ('dispatch','answer','spawn')
    AND outcome IN ('queued','claimed')`,a.agent_id).toArray().length)return conflict('worker_control_pending');
  if(instructionScope(sql,run.job,run.root_instruction_id)===null)return conflict('task_scope_required');
  if(!allowance(service.sql,now,bytesOf(DIRECT_CONTROL),1))return conflict('worker_limit');
  if(!canReserve(sql,now,'task',1,a.agent_id))return conflict('quota_insufficient_for_reservation');
  const c={controller,request:'work:'+run.attempt_id,hash:String(run.input_hash),now,job:String(run.job)};
  saveRequest(service,c,'dot-worker-send');
  const control=queueBell(service,a,c,grant.id);
  limitWake(service,control,deadline);
  const task=String(run.root_instruction_id);
  const answer=run.answer_id && !sql.exec('SELECT 1 FROM dot_operations WHERE answer_id=?',run.answer_id).toArray().length
    ? String(run.answer_id) : undefined;
  const op=saveOperation(service,c,a,run.answer_id?'answer':'dispatch',{control,task,answer,runId:run.run_id});
  sql.exec("UPDATE dot_agents SET state='busy',active_task_id=?,attention=NULL,attention_message_id=NULL WHERE agent_id=?",task,a.agent_id);
  sql.exec('UPDATE work_runs SET dot_root_id=? WHERE run_id=?',a.root_id,run.run_id);
  // Existing answer reservations may have survived the prior turn.
  sql.exec("UPDATE work_quota_reservations SET run_id=? WHERE holder_id='worker:'||? AND slot_kind<>'worker_ready' AND run_id IS NOT ?",
    run.run_id,a.agent_id,run.run_id);
  return {ok:{controlId:joinLine(service,op,a.dot,now)?null:control,dotOpId:op}};
}

// Outside managed work only Console controls have a delivery deadline. This includes Console answers to a lead's child, whose
// controller is still the lead.
export const pendingConsoleControls=`FROM dot_operations o JOIN dot_roots r USING(root_id)
  JOIN delivery_deadlines d ON d.event_id='evt_'||o.control_id
  WHERE o.outcome='queued' AND o.claim_id IS NULL AND o.kind IN ('spawn','dispatch','answer')
  AND NOT EXISTS(SELECT 1 FROM work_attempts wa WHERE wa.dot_op_id=o.op_id)`;
