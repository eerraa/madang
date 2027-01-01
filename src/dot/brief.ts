import type {MailService} from '../mailbox';
import {accessCode} from './access';
import {currentOperation,teamOf,agentRow} from './agents';
import {descriptionOf,ownerRequest,describedByDot} from './describe';
import {LEAD_LIMITS} from './lead.mts';
import {dotReads} from './permission';
import {taskScope} from './queue';
import {leadTexts} from './team';
import {type WorkerTurn,workerBrief,workerHandover} from './workers.mts';
import {controlJob} from '../mail/channel';
import {checkedReport} from './look';
import {originalTask} from './chain';
import {editsNothing} from './direct.mts';
import {one} from '../storage/rows';
import {Row,MAX_BODY,bytesOf} from '../mail/core';
import {managedDot} from '../work/delivery';

// The task a control starts or resumes, as its worker may do it. undefined: a start without a task. null: no longer current.
function turnOf(s:MailService,a:Row,o:Row):WorkerTurn|undefined|null{
  if(!o.task_id)return undefined;
  const work=managedDot(s.sql,o);
  if(work===null || work && (a.active_task_id!==o.task_id || currentOperation(s,a.agent_id)?.op_id!==o.op_id ||
    Number(work.deadline_at)<=Date.now() || work.history_incomplete))return null;
  const answer=work?work.answer_id:o.answer_id;
  return {task:String(o.task_id),effort:String(a.requested_effort),readOnly:dotReads(s,o.task_id),scope:taskScope(s,o),...(answer!=null&&{answer:String(answer)})};
}

// The brief a worker gets for its code.
export function agentBrief(s:MailService,a:Row,control:string,key:string){
  const worker=String(a.agent_id),o=currentOperation(s,worker)!,turn=turnOf(s,a,o);
  if(turn===null)return null;
  const lead=leadTexts(s,a);
  let brief=workerBrief({worker,dot:String(a.dot),control,room:controlJob(a.root_id),job:String(a.job),key,turn,lead,
    described:descriptionOf(s,o.task_id)?.state==='described'})+(lead?.plan??'');
  if(!turn)return brief;
  const folder=one(s.sql,`SELECT folder FROM dot_operations WHERE task_id=? AND kind IN ('spawn','dispatch')
    ORDER BY rowid LIMIT 1`,originalTask(s.sql,turn.task))?.folder;
  if(typeof folder==='string'){
    const name=folder.split(/[\\/]/).filter(Boolean).at(-1)??folder;
    brief+=`\n\nThe project folder '${name}' is "${folder}" on the owner's PC.`;
    if(!turn.readOnly && !editsNothing(turn.scope??null))
      brief+=' Files meant for the owner go into the project folder. If that fails, the first sentence of your result says so and where they are.';
  }
  return brief+checkedReport(s.sql,o,MAX_BODY-bytesOf(brief));
}

export function agentArgs(s:MailService,r:Row,described=false){
  const o=s.sql.exec('SELECT * FROM dot_operations WHERE control_id=?',r.id).toArray()[0];
  if(!o || !['queued','claimed'].includes(String(o.outcome)))return null;
  const a=agentRow(s,o.agent_id),worker=String(o.agent_id),control=String(r.id);
  const base={v:1,root:o.root_id,control};
  if(o.kind==='check')return {dotAgent:{...base,phase:'check',args:{}}};
  const code=accessCode(s,control);
  if(!code)return null;
  // Its args and code go out once, with the answer to its description. Read again, the control shows neither.
  // A start that is asked for again has been described already and carries them itself.
  const request=described?undefined:describedByDot(s,o);
  if(request && !(o.outcome==='queued' && request.state==='described'))return {dotAgent:{...base,phase:o.kind==='spawn'?'spawn':'dispatch',worker,
    ...(o.kind==='spawn'?{expectedPath:a.path}:{task:o.task_id}),...(o.outcome==='queued'&&{request:ownerRequest(s,worker,String(o.task_id))})}};
  const turn=turnOf(s,a,o);
  if(turn===null)return null;
  const message=workerHandover(code,turn,teamOf(s,o.task_id)?LEAD_LIMITS:undefined);
  if(o.kind==='spawn')return {dotAgent:{...base,phase:'spawn',worker,expectedPath:a.path,
    args:{task_name:a.task_name,model:a.requested_model,reasoning_effort:a.requested_effort,fork_turns:'none',message}}};
  return {dotAgent:{...base,phase:'dispatch',worker,task:o.task_id,args:{target:a.path,message}}};
}
