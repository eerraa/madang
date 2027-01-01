import type {MailService} from '../mailbox';
import {checkedBy} from './chain';
import {agentRow,currentOperation} from './agents';
import {describedByDot,saveDescription} from './describe';
import {DIRECT_CONTROL} from './direct.mts';
import {pinDotTask} from './permission';
import {queueBell,limitWake,joinLine,agentMail,newId,type RequestContext,saveOperation,taskScope,saveRequest} from './queue';
import {DOT_SCOPE_PREFIX,parseTaskScope} from './workers.mts';
import {Row,MAX_BODY,bytesOf,Outcome,conflict,bad,forbidden} from '../mail/core';
import {OPEN_AGENT_QUESTION} from '../mail/evidence';
import {threadAccess} from '../mail/policy';
import {allowance} from '../mail/usage';
import {reserveControl,canReserve} from '../work/quota';
import {roomOf} from '../rooms/rooms';
import {outputProblem} from './task-output.mts';
import {managedReference} from '../work/store';

// Automatic names are never recycled, even after a check ends.
type NewAgent={root:string;dot:string;binding:string;keeper:string;model:string;effort:string;ordinal:number;grant:string|null;deadline?:number|null;
  brief?:string;readOnly?:boolean;alias?:string;checks?:string};

export function createAgent(s:MailService,c:RequestContext,o:NewAgent):Row{
  const sql=s.sql;
  let n=1;
  while(!o.alias && sql.exec('SELECT 1 FROM dot_agents WHERE job=? AND alias=? LIMIT 1',c.job,o.effort+'-'+n).toArray().length)n++;
  const id=newId('dw'),alias=o.alias??o.effort+'-'+n,taskName=o.effort+'_'+n+'_'+id.slice(2);
  const task=o.brief!==undefined?agentMail(s,c.job,id,o.brief,o.binding,c.hash,c.now,c.keyId):undefined;
  if(task)pinDotTask(s,c.job,task,o.readOnly);
  sql.exec(`INSERT INTO dot_agents(agent_id,root_id,kind,controller,job,alias,task_name,path,requested_model,
    requested_effort,state,active_task_id,created_at,checks) VALUES(?,?,'worker',?,?,?,?,?,?,?,?,?,?,?)`,
    id,o.root,o.keeper,c.job,alias,taskName,'/root/'+taskName,o.model,o.effort,task?'busy':'spawning',task??null,c.now,o.checks??null);
  const agent=agentRow(s,id),control=queueBell(s,agent,c,o.grant);
  limitWake(s,control,o.deadline);
  if(task)c.onTask?.(id,task); // The first seat calculation must see the part or takeover it is for.
  joinLine(s,saveOperation(s,c,agent,'spawn',{ordinal:o.ordinal,control,task}),o.dot,c.now);
  return agent;
}

// A plain text from the Console, to be described first. A text that tries to state a scope is never taken for one.
export const undescribed=(body:string)=>!body.startsWith(DOT_SCOPE_PREFIX);

export const REQUEST_MAX=MAX_BODY-1024;

export const inputHash=(s:MailService,op:Row)=>String(s.sql.exec('SELECT input_hash FROM dot_requests WHERE controller=? AND request=?',op.controller,op.request).toArray()[0].input_hash);

// The control of what has waited in the line. work: the managed run it belongs to, if any.
export function queueStart(s:MailService,a:Row,op:Row,work:Row|undefined,now:number,deadline:number|null):string|null{
  const job=String(op.job),c={controller:String(op.controller),request:String(op.request),hash:inputHash(s,op),now,job};
  if(roomOf(s,job)?.state!=='open')return 'room_closed';
  if(deadline!==null && deadline<=now)return 'request_expired';
  if(s.get('control_pause')==='1')return 'worker_controls_paused';
  if(op.task_id!=null && taskScope(s,op)===null && describedByDot(s,op)?.state!=='describing')return 'task_scope_required';
  const control=queueBell(s,a,c,null);
  limitWake(s,control,deadline);
  s.sql.exec('UPDATE dot_operations SET control_id=?,updated_at=? WHERE op_id=?',control,now,op.op_id);
  if(work)s.sql.exec('UPDATE work_attempts SET control_id=? WHERE dot_op_id=?',control,op.op_id);
  reserveControl(s.sql,a.agent_id,String(op.op_id),String(op.kind),op.task_id!=null,now,work?.run_id);
  return null;
}

// Console and lease callers share exactly the same answer validation and generation transition.
// The enclosing transaction owns both messages, the operation and the receipt.
export function dispatch(service:MailService,c:RequestContext,a:Row,body:unknown,answerTo:unknown,grant:string|null,
    deadline?:number|null,readOnly?:boolean,describes=false):Outcome<string>{
  const job=String(a.job),id=String(a.agent_id),binding=String(a.connection_id);
  if(service.get('control_pause')==='1')return conflict('worker_controls_paused');
  if(roomOf(service,job)?.state!=='open' || threadAccess(service,a,a.dot,binding))return forbidden('outside_scope');
  if(typeof body!=='string'||!body.trim()||bytesOf(body)>MAX_BODY)return bad('invalid_body');
  const current=currentOperation(service,id);
  if(answerTo!==undefined){
    if(managedReference(service.sql,a.active_task_id))return conflict('managed_work_required');
    if(a.state!=='busy'||current?.outcome!=='sent'||current.result_id!==answerTo||a.attention_message_id!==answerTo ||
      !service.sql.exec(`SELECT 1 FROM messages m WHERE m.id=? AND m.job=? AND m.reply_to=? AND m.from_label=?
        AND ${OPEN_AGENT_QUESTION}`,String(answerTo),job,a.active_task_id,id).toArray().length)return conflict('worker_answer_invalid');
  }else if(a.state!=='idle' || checkedBy(service.sql,current?.task_id))return conflict('worker_busy');
  if(grant===null)return forbidden('dot_not_single');
  describes&&=answerTo===undefined && undescribed(body);
  if(describes && bytesOf(body)>REQUEST_MAX)return bad('invalid_body');
  if(!describes && (answerTo?taskScope(service,current!):parseTaskScope(body))===null)return conflict('task_scope_required');
  const shape=answerTo?undefined:outputProblem(body);
  if(shape)return bad('output_refused',{reason:shape});
  if(!allowance(service.sql,c.now,bytesOf(body)+bytesOf(DIRECT_CONTROL),2))return conflict('worker_limit');
  if(!canReserve(service.sql,c.now,'task',1,id))return conflict('quota_insufficient_for_reservation');
  saveRequest(service,c,'dot-worker-send');
  const mail=agentMail(service,job,id,body,binding,c.hash,c.now,c.keyId,answerTo as string|undefined);
  const task=answerTo?String(a.active_task_id):mail;
  if(!answerTo)pinDotTask(service,job,mail,readOnly);
  const control=queueBell(service,a,c,grant);
  limitWake(service,control,deadline);
  service.sql.exec("UPDATE dot_agents SET state='busy',active_task_id=?,attention=NULL,attention_message_id=NULL WHERE agent_id=?",task,id);
  c.onTask?.(id,mail);
  joinLine(service,saveOperation(service,c,a,answerTo?'answer':'dispatch',{control,task,answer:answerTo?mail:undefined}),a.dot,c.now);
  if(describes)saveDescription(service,task,job,id,c.now);
  return {ok:mail};
}
