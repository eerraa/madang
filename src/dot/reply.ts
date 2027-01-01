import type {MailService} from '../mailbox';
import {agentRow,currentOperation,mailCounts,openWorkers} from './agents';
import {agentArgs} from './brief';
import {acceptDescription,endDescription,describedByDot} from './describe';
import {QUESTION_MAX} from './direct.mts';
import {takenFrom,lookAgain,looker,toldAddition,addedMeanwhile} from './look';
import {retireWorker} from './end';
import {watchQuiet} from './quiet';
import {mismatch} from './refusal';
import {takeSeat} from './seat';
import {settle,successor,finishDelivery,noteStopped} from './settle';
import {latePart,leadAsks} from './team';
import {probeEnded,askForList} from './tend';
import {afterCheck,claimStops} from './stop';
import {fresh,listOf} from './helpers';
import {REASON_MAX,oneLine,parseAgentResult} from './workers.mts';
import {controlJob} from '../mail/channel';
import {conflict,forbidden,Row,AgentChange,Outcome,bad} from '../mail/core';
import {SUPERSEDED} from '../mail/evidence';
import {threadAccess} from '../mail/policy';
import {reconcileQuota,releaseWorker} from '../work/quota';
import {roomOf} from '../rooms/rooms';
import {resultProblem} from './task-output.mts';
import {managedDot,workPhase,reportWork} from '../work/delivery';

// ChatGPT keeps the tool schema a connector was approved with, so a Dot approved before agentResult.reason existed
// cannot send that field. Its DONE body then carries the reason: made one line, at most 300 characters.
function statedReason(reason:string|undefined,body:unknown){
  if(reason!==undefined)return reason;
  return oneLine(String(body??''),REASON_MAX)||null;
}

const taskText=(sql:SqlStorage,task:SqlStorageValue):string=>{
  for(let from;(from=takenFrom(sql,task))!==undefined;)task=from;
  return String(sql.exec('SELECT body FROM messages WHERE id=?',task).toArray()[0]?.body??'');
};

// A list_agents result updates the live agents of the root it was taken under. It never finishes a task.
function observe(service:MailService,rootId:SqlStorageValue,agents:{path:string;status:string}[],now:number,report:string,taken:number){
  service.sql.exec('UPDATE dot_roots SET agent_list=? WHERE root_id=?',JSON.stringify({at:now,agents:agents.filter(a=>a.path!=='/root')}),rootId);
  const seen=new Map(agents.map(x=>[x.path,x.status]));
  for(const row of service.sql.exec(`SELECT agent_id,path,runtime_status FROM dot_agents WHERE root_id=? AND retired_at IS NULL`,rootId).toArray()){
    if(agents.length===64 && !seen.has(String(row.path)))continue;
    // Listed without a state says as little as not listed. Neither is a contact, which would put off Madang's next question about it
    // (dot/quiet-ask.ts), and neither is saved twice.
    const status=seen.get(String(row.path))??'unknown',known=status!=='unknown';
    if(known || row.runtime_status!=='unknown')
      service.sql.exec('UPDATE dot_agents SET runtime_status=?,last_seen_at=COALESCE(?,last_seen_at) WHERE agent_id=?',
        status,known?now:null,row.agent_id);
    if(status!=='running')noteStopped(service,row.agent_id,known,now,report,taken);
    // It is at work after all.
    else service.sql.exec('DELETE FROM dot_ended WHERE agent_id=?',row.agent_id);
  }
}

const invalid=(s:MailService,{job,replyTo}:Record<string,unknown>,reason:string)=>{
  s.audit('cloud','send',{job,replyTo,error:'agent_report_invalid',reason},'denied');
  return bad('agent_report_invalid',{reason});
};

/** What the mail of a Dot or of one of its workers does: to the control the Dot took up, or to the task of the worker. */
export function agentReply(s:MailService,input:Record<string,unknown>,member:Row|null,operation:Row|undefined,now:number):Outcome<AgentChange>{
  const {job,kind,replyTo,agentResult}=input;
  if(!operation && !member)return invalid(s,input,'unexpected_agent_result');
  const o=operation??currentOperation(s,member!.agent_id);
  if(!o)return forbidden('agent_reply_invalid');
  const a=agentRow(s,o.agent_id),sql=s.sql;
  const denied=threadAccess(s,a,input.authenticatedDot,input.authenticatedBinding);
  if(denied)return denied;
  const work=managedDot(sql,o,!!operation && (agentResult as {status?:string}|undefined)?.status==='rejected');
  if(work?.history_incomplete && work.result_format==='files')return conflict('incomplete_history');
  if(work===null || work && (currentOperation(s,a.agent_id)?.op_id!==o.op_id ||
    !['queued','claimed','running','uncertain'].includes(String(work.outcome)))){
    if(member?.kind==='worker')return mismatch(s,member,currentOperation(s,member.agent_id)??o,input,true);
    s.audit('cloud','send',{job,replyTo,error:'worker_generation_mismatch',reasons:['turn_over']},'denied');
    return forbidden('worker_generation_mismatch',{reasons:['turn_over'],message:'Nothing was stored: this control is over. Sending it again will not help. End here.'});
  }
  if(a.retired_at!=null || input.to!=='pc' || input.supersedes || (kind==='DONE' && input.strictDone!==true))
    return forbidden('agent_reply_invalid');
  return member?.kind==='worker'?workerReply(s,input,member,operation,o,a,work,now):carrierReply(s,input,operation,o,a,work,now);
}

// READY, a REPORT on the way, or the result of its task. o: the control its turn came with.
function workerReply(s:MailService,input:Record<string,unknown>,member:Row,operation:Row|undefined,o:Row,a:Row,work:Row|undefined,now:number):Outcome<AgentChange>{
  const {job,kind,replyTo,agentResult}=input,{sql}=s,binding=String(a.connection_id);
  if(agentResult!=null)return invalid(s,input,'unexpected_agent_result');
  const mine=operation ? currentOperation(s,member.agent_id)??o : o;
  // A worker with a task answers that task, never the control that brought it.
  if(member.agent_id!==o.agent_id || !o.claim_id || operation && mine.op_id===o.op_id && o.task_id!=null)return mismatch(s,member,mine,input);
  if(operation){
    if(kind!=='REPORT'||o.kind!=='spawn'||o.task_id||job!==controlJob(o.root_id)||replyTo!==o.control_id||
      input.clientRequestId!=='READY-'+o.control_id || input.body!=='READY '+o.control_id+' '+a.agent_id ||
      !['claimed','done','uncertain'].includes(String(o.outcome)))return forbidden('worker_ready_invalid');
    return {ok:{binding,commit:id=>{
      sql.exec('UPDATE dot_operations SET result_id=?,updated_at=? WHERE op_id=?',id,now,o.op_id);
      // It answers after all, so the start whose outcome was unknown has succeeded.
      if(o.outcome==='uncertain'){
        sql.exec("UPDATE dot_operations SET outcome='done' WHERE op_id=?",o.op_id);
        sql.exec("UPDATE dot_agents SET state='idle',attention=NULL WHERE agent_id=?",a.agent_id);
      }
    }}};
  }
  // A takeover can have work evidence before its carrier contradicts it. A later result remains evidence, not admission.
  const conflicted=o.kind==='spawn' && o.outcome==='rejected' && takenFrom(sql,o.task_id)!==undefined;
  // A progress REPORT, managed or ordinary, is accepted only for this generation's claimed task and
  // before its result. It never settles the task or changes the operation, attention, READY or quotas.
  if(kind==='REPORT' && a.state==='busy' && a.active_task_id===replyTo && o.task_id===replyTo &&
    job===o.job && !o.result_id && (conflicted || mailCounts(o)) &&
    (input.clientRequestId==='REPORT-'+o.control_id || String(input.clientRequestId).startsWith('REPORT-'+o.control_id+'-'))){
    let added={};
    return {ok:{binding,commit:id=>{
      if(work)reportWork(sql,work,id,now);
      else if(!conflicted)added=addedMeanwhile(s,o,id,now);
    },reply:()=>added}};
  }
  if(a.state!=='busy'||a.active_task_id!==replyTo||o.task_id!==replyTo||job!==o.job||o.result_id||
    !conflicted && !mailCounts(o)||!['DONE','QUESTION','BLOCKED'].includes(String(kind))||
    input.clientRequestId!==kind+'-'+o.control_id)return mismatch(s,a,o,input);
  // One that does not fit is not stored: the worker puts it right and sends it once more.
  const unfit=!conflicted && kind==='DONE'?resultProblem(taskText(sql,o.task_id),String(input.body),takenFrom(sql,o.task_id)!==undefined):undefined;
  const added=!conflicted && kind==='DONE'?toldAddition(s,o,input.body,input.seenAddition,now):undefined;
  if(added)return {ok:{binding,...added}};
  if(unfit)return bad('output_invalid',{reason:unfit,message:`Nothing was stored: ${unfit}. Send the DONE once more with the same clientRequestId and a body as the end of the task asks for.`});
  const review=!conflicted && kind==='DONE'?looker(s,a,o,input.body):undefined;
  const fresh=review==='new'?successor(s,o,input.body,now):undefined;
  // An old first DONE still gets its receipt even after review was switched off. Otherwise skip
  // an already-negative decision.
  const again=review!==undefined && fresh===undefined && (review!=='off' || o.look_id!=null)
    ?lookAgain(s,a,o,input.body,now):undefined;
  if(again)return {ok:{binding,...again}};
  const asks=kind==='QUESTION'?leadAsks(s,o,String(input.body)):undefined;
  if(asks && 'error' in asks)return asks;
  if(asks && 'kept' in asks.ok)return {ok:{binding,stored:false,answer:asks.ok.kept}};
  const save=asks && 'save' in asks.ok?asks.ok.save:undefined;
  return {ok:{binding,commit:id=>{
    const outcome=o.outcome==='uncertain'?'sent':o.outcome;
    sql.exec('UPDATE dot_operations SET result_id=?,outcome=?,updated_at=? WHERE op_id=?',id,outcome,now,o.op_id);
    if(o.outcome==='uncertain')sql.exec('UPDATE dot_agents SET attention=NULL WHERE agent_id=?',a.agent_id);
    if(fresh!==undefined && outcome==='claimed')sql.exec('INSERT INTO dot_pending_looks(op_id) VALUES(?)',o.op_id);
    if(conflicted)retireWorker(s,a,'check_refused',now);
    else settle(s,{...o,outcome,result_id:id},now,fresh);
    if(o.outcome==='uncertain')latePart(s,o,now);
    save?.(id);
  }}};
}

// The Dot itself: that it took a control up, and what came of it.
function carrierReply(s:MailService,input:Record<string,unknown>,operation:Row|undefined,o:Row,a:Row,work:Row|undefined,now:number):Outcome<AgentChange>{
  const {job,kind,replyTo,fromLabel,agentResult}=input,{sql}=s,binding=String(a.connection_id),to=String(a.dot);
  const reject=(reason:string)=>invalid(s,input,reason);
  const phase=o.kind==='spawn'?'spawn':o.kind==='dispatch'||o.kind==='answer'?'dispatch':'check';
  if(!operation || fromLabel!==to || job!==controlJob(o.root_id) ||
    !sql.exec(`SELECT 1 FROM messages m WHERE m.id=? AND m.job=? AND m.to_=? AND m.principal='pc'
      AND m.kind='INSTRUCTION' AND NOT ${SUPERSEDED}`,String(replyTo),String(job),to).toArray().length)
    return forbidden('agent_control_invalid');
  if(o.report_id || !['queued','claimed'].includes(String(o.outcome)))return conflict('agent_control_inactive');
  if(kind==='ACK' && sql.exec('SELECT 1 FROM delivery_deadlines WHERE event_id=? AND expires<=?','evt_'+o.control_id,now).toArray().length)
    return conflict('agent_control_inactive');
  if(work && kind==='ACK' && (Number(work.deadline_at)<=now || work.history_incomplete ||
      roomOf(s,String(work.job))?.state!=='open'))return conflict('agent_control_inactive');
  const asked=describedByDot(s,o)?.state==='describing';
  let handed:unknown;
  if(kind==='ACK' && !o.claim_id && agentResult==null)return {ok:{binding,commit:id=>{
    sql.exec("UPDATE dot_operations SET claim_id=?,outcome='claimed',updated_at=? WHERE op_id=?",id,now,o.op_id);
    if(work)workPhase(sql,work,'claimed',now);
    if(phase==='check'){handed=claimStops(sql,o);return;}
    watchQuiet(s,now);
    // A plain ACK is followed by a question to the owner. Any other body describes the request.
    if(!asked || /^\W*ACK\W*$/i.test(String(input.body)))return;
    const claimed={...o,claim_id:id,outcome:'claimed'};
    if(acceptDescription(s,claimed,String(input.body),now))handed=(agentArgs(s,{id:String(o.control_id)},true) as {dotAgent:{args:unknown}}|null)?.dotAgent.args;
    else{
      finishDelivery(s,a,claimed,undefined,'rejected',now,null);
      reconcileQuota(sql,now);
    }
  },reply:()=>handed===undefined?{}:{args:handed}}};
  const parsed=kind==='DONE'?parseAgentResult(agentResult):undefined;
  // Declining needs no ACK first: nothing was called, and the owner hears of it at once instead of at the deadline.
  if(!parsed || !o.claim_id && !('ok' in parsed && parsed.ok.status==='rejected'))return conflict('agent_claim_required');
  if('error' in parsed)return reject(parsed.error);
  const r=parsed.ok;
  // Without args nothing can have been started.
  if(asked && r.status!=='rejected' && r.status!=='unknown')return reject('unexpected_agent_result');
  if(r.root!==o.root_id || r.control!==replyTo || r.phase!==phase)return reject('control_mismatch');
  if((phase==='dispatch'||phase==='spawn') && r.worker!==o.agent_id)return reject('target_mismatch');
  if(phase==='spawn' && r.status==='spawned' && r.path!==a.path)return reject('path_mismatch');
  if(phase==='dispatch' && (r.task!==o.task_id || a.active_task_id!==o.task_id))return reject('task_mismatch');
  return {ok:{binding,commit:id=>{
    if(phase==='check'){
      sql.exec("UPDATE dot_operations SET report_id=?,outcome='done',updated_at=? WHERE op_id=?",id,now,o.op_id);
      observe(s,a.root_id,r.agents!,now,id,Number(sql.exec('SELECT created_at FROM messages WHERE id=?',o.claim_id).one().created_at));
      probeEnded(s,o,id,now);
      afterCheck(s,o,now,r.agents!);
      return;
    }
    const reason=r.status==='rejected'||r.status==='unknown'?statedReason(r.reason,input.body):null;
    if(r.status==='rejected' && !asked && !work && takeSeat(s,a,o,id,reason,now)){
      sql.exec("UPDATE dot_operations SET outcome='queued',control_id=NULL,claim_id=NULL,updated_at=? WHERE op_id=?",now,o.op_id);
      releaseWorker(sql,a.agent_id);
      if((openWorkers(sql).get(to)?.busy??0)<6 && !fresh(listOf(sql.exec('SELECT agent_list FROM dot_roots WHERE root_id=?',o.root_id).one().agent_list),now))
        askForList(s,o.root_id,to,now);
      return;
    }
    if(reason!==null)sql.exec('INSERT OR REPLACE INTO dot_control_declines(op_id,reason) VALUES(?,?)',o.op_id,reason);
    if(asked)endDescription(s,o.task_id,'question',now,{question:Array.from(String(input.body).trim()).slice(0,QUESTION_MAX).join('')});
    finishDelivery(s,a,o,work,asked?'rejected':r.status!,now,id,reason);
  }}};
}
