import type {MailService} from '../mailbox';
import {taskOpened} from './access';
import {agentRow,currentOperation} from './agents';
import {descriptionOf,endDescription,describedByDot} from './describe';
import {DIRECT_CONTROL} from './direct.mts';
import {retireWorker,endTeam} from './end';
import {takeoverTask,saveTakeover,takenFrom} from './look';
import {ownerStarts,dotReads} from './permission';
import {saveRequest,type RequestContext} from './queue';
import {seatFree,leaveSeat} from './seat';
import {createAgent,inputHash} from './start';
import {refuseUnstartedBatch} from './team';
import {endCheck} from './tend';
import {placeOf} from './views';
import {nextPlace,tell} from './watch';
import {parseTaskScope,DOT_WORKER_DEFAULT_MODEL} from './workers.mts';
import {Row,bytesOf} from '../mail/core';
import {turnReport} from '../mail/evidence';
import {allowance} from '../mail/usage';
import {roomOf} from '../rooms/rooms';
import {canReserve} from '../work/quota';
import {settleWork,managedDot,workPhase,answerQuestion,rejectWork} from '../work/delivery';
import {taskHeardAt,openPart,stoppedAt,QUIET,SETTLED} from './quiet';

// Nobody took it up in time. Where the owner wrote the request it says so there, else with the operation.
export function noteUnstarted(s:MailService,op:Row,code:'dot_no_answer'|'dot_unreachable',now:number){
  if(op.kind!=='answer' && descriptionOf(s,op.task_id))endDescription(s,op.task_id,'failed',now,{code});
  else s.sql.exec('INSERT OR REPLACE INTO dot_control_declines(op_id,reason) VALUES(?,?)',op.op_id,code);
}

// A new worker for a finished result (dot/look.ts). It gets the original model and effort,
// and it may do as much. Undefined when nobody new is to look at it, or when a start could not be sent now.
type ReviewStart={brief:string;deadline:number};

export function successor(s:MailService,o:Row,report:unknown,now:number):ReviewStart|undefined{
  if(s.get('control_pause')==='1' || roomOf(s,String(o.job))?.state!=='open')return;
  const task=takeoverTask(s,o.task_id,String(report));
  if(task===undefined || parseTaskScope(task)===null ||
    !allowance(s.sql,now,bytesOf(task)+bytesOf(DIRECT_CONTROL),2) || !canReserve(s.sql,now,'task',1))return;
  return {brief:task,deadline:ownerStarts(s).deadline()};
}

function passOn(s:MailService,a:Row,o:Row,{brief,deadline}:ReviewStart,now:number){
  const c:RequestContext={controller:String(o.controller),request:crypto.randomUUID(),hash:inputHash(s,o),now,job:String(o.job),
    onTask:(_,task)=>saveTakeover(s,o.task_id,task)};
  saveRequest(s,c,'dot-worker-takeover');
  createAgent(s,c,{root:String(a.root_id),dot:String(a.dot),binding:String(a.connection_id),keeper:String(a.controller),checks:String(a.checks??a.agent_id),
    model:String(a.requested_model??DOT_WORKER_DEFAULT_MODEL),effort:String(a.requested_effort??'high'),ordinal:0,grant:null,deadline,brief,
    readOnly:dotReads(s,o.task_id)});
}

const LOOK_WAIT=60*60_000;

// Arrival order is unconstrained. Admission and the single generation-pinned child reply
// must both exist before a task can affect the room's completion or attention state.
export function settle(service:MailService,o:Row,now:number,review?:ReviewStart){
  if(!o.result_id || !o.task_id || o.outcome!=='sent' || currentOperation(service,o.agent_id)?.op_id!==o.op_id)return;
  const work=managedDot(service.sql,o);
  if(work===null)return;
  const result=service.sql.exec('SELECT kind,body,created_at FROM messages WHERE id=?',o.result_id).toArray()[0];
  const held=result?.kind==='DONE' && review===undefined ? service.sql.exec('SELECT again FROM dot_pending_looks WHERE op_id=?',o.op_id).toArray()[0] : undefined;
  if(held){
    review=successor(service,o,result.body,now);
    // The worker has ended, so its DONE waits for a real handoff. When there can be none within the hour, it is the last word, as
    // after a new worker that did not start.
    if(review===undefined && now<Number(result.created_at)+LOOK_WAIT){
      service.sql.exec('UPDATE dot_pending_looks SET again=? WHERE op_id=?',now+60_000,o.op_id);
      return;
    }
    service.sql.exec('DELETE FROM dot_pending_looks WHERE op_id=?',o.op_id);
    if(held.again!=null)publish(service,o,null);
  }
  if(work && result)settleWork(service.sql,work,String(o.result_id),now);
  if(result?.kind==='DONE'){
    service.sql.exec("UPDATE dot_operations SET outcome='done',updated_at=? WHERE op_id=?",now,o.op_id);
    service.sql.exec(`UPDATE dot_agents SET state='idle',active_task_id=NULL,attention=NULL,attention_message_id=NULL
      WHERE agent_id=? AND active_task_id=?`,o.agent_id,o.task_id);
    endTeam(service,o.task_id,now);
  }
  const agent=agentRow(service,o.agent_id);
  if(result)seatFree(service,agent.dot,now);
  if(review!==undefined)passOn(service,agent,o,review,now);
  else if(result){
    const kind=String(result.kind).toLowerCase();
    if(kind!=='done')service.sql.exec('UPDATE dot_agents SET attention=?,attention_message_id=? WHERE agent_id=? AND active_task_id=?',
      kind,o.result_id,o.agent_id,o.task_id);
    tell(service,kind,agent,o,o.result_id,placeOf(service.sql,o.result_id));
  }
  if(result?.kind==='DONE' && takenFrom(service.sql,o.task_id)!==undefined)retireWorker(service,agent,'checked',now);
}

// A held result is seen from here on: it takes a later position, so that a reader who is past its first one still meets it.
// A controller reply already has a fresh private sequence. Neither a deadline nor a later handoff has one.
function publish(service:MailService,o:Row,id:string|null){
  const position=id?Number(id.slice(1)):nextPlace(service.sql);
  service.sql.exec(`INSERT INTO mail_publications(seq,message_id,job) SELECT ?,id,job FROM messages WHERE id=?
    ON CONFLICT(message_id) DO UPDATE SET seq=excluded.seq`,position,o.result_id);
  for(const w of service.waiters)if(w.targets.includes('pc') && (w.job===null || w.job===o.job))w.wake();
}

// A timeout before ACK is a definite non-delivery. Once admitted,
// only a pinned child reply can turn an ambiguous launch into a sent task.
export function finishDelivery(service:MailService,a:Row,o:Row,work:Row|undefined,status:string,now:number,id:string|null,reason:string|null=null){
    const sql=service.sql;
    // The caller's rows may be older than what ending another control has already settled.
    if(!['queued','claimed'].includes(String(sql.exec('SELECT outcome FROM dot_operations WHERE op_id=?',o.op_id).toArray()[0].outcome)))return;
    // A worker that has sent a result was reached, whatever the Dot says of it, also when that result went back to it.
    const answered=o.result_id??o.look_id;
    const reached=status==='rejected' && (answered!=null || turnReport(sql,o)!==undefined || taskOpened(service,o.control_id));
    if(status==='rejected' && o.kind!=='answer' && !reached)endDescription(service,o.task_id,'failed',now,{reason});
    leaveSeat(service,a.agent_id,now);
    const record=(outcome:string)=>sql.exec('UPDATE dot_operations SET report_id=?,outcome=?,updated_at=? WHERE op_id=?',id,outcome,now,o.op_id);
    if(status==='spawned'||status==='sent'||(status==='unknown' && answered)){
      record(o.task_id?'sent':'done');
      if(o.result_id && o.task_id)publish(service,o,id);
      if(work)workPhase(sql,work,'running',now);
      sql.exec("UPDATE dot_agents SET state=?1,attention=NULL WHERE agent_id=?2 AND (state<>?1 OR attention IS NOT NULL)",o.task_id?'busy':'idle',a.agent_id);
      settle(service,{...o,outcome:'sent'},now);
    // One that is still at it stays uncertain, so that its result settles the task. A result that is there is shown at once.
    }else if(status==='rejected' && o.kind==='spawn' && (!reached || !work && (answered || takenFrom(sql,o.task_id)!==undefined))){
      if(reached){
        record('rejected'); // The carrier refused; the generation-pinned worker evidence still stands.
        sql.exec('DELETE FROM dot_pending_looks WHERE op_id=?',o.op_id);
        if(o.result_id)publish(service,o,id);
        sql.exec("UPDATE dot_agents SET attention='uncertain' WHERE agent_id=?",a.agent_id);
        if(takenFrom(sql,o.task_id)!==undefined && o.result_id)retireWorker(service,a,'check_refused',now);
        else tell(service,'uncertain',a,o);
        return;
      }
      record('failed');
      retireWorker(service,a,'spawn_failed',now);
      if(takenFrom(sql,o.task_id)===undefined)tell(service,'not_started',a,o);
    }else if(status==='rejected' && o.kind==='dispatch' && !reached){
      record('rejected');
      if(work)rejectWork(sql,work,now);
      sql.exec("UPDATE dot_agents SET state='idle',active_task_id=NULL WHERE agent_id=?",a.agent_id);
      tell(service,'not_started',a,o);
    }else{
      if(status==='rejected' && o.kind==='answer'){
        const answer=work?.answer_id??o.answer_id;
        const q=answerQuestion(sql,answer,o.job,o.task_id,o.agent_id,work?.run_id);
        if(q && (!reached || !work && refuseUnstartedBatch(service,a,o,now))){
          if(answered)sql.exec("INSERT OR IGNORE INTO mail_set_aside(message_id) VALUES(?)",o.result_id);
          record('rejected');
          if(work)rejectWork(sql,work,now,q);
          else sql.exec("INSERT OR IGNORE INTO mail_set_aside(message_id) VALUES(?)",answer);
          const kind=String(q.kind).toLowerCase();
          sql.exec("UPDATE dot_agents SET state='busy',attention=?,attention_message_id=? WHERE agent_id=?",kind,q.id,a.agent_id);
          tell(service,kind,a,o,q.id);
          return;
        }
      }
      record('uncertain');
      if(work)workPhase(sql,work,'uncertain',now);
      sql.exec("UPDATE dot_agents SET attention='uncertain' WHERE agent_id=?",a.agent_id);
      tell(service,'uncertain',a,o);
    }
}

// Ends one open control. A queued one was never handed out, so it is rejected for certain. One that was taken up may have been
// carried out: its outcome is unknown.
export function endControl(service:MailService,op:Row,now:number){
  const sql=service.sql;
  if(op.kind==='check')return endCheck(service,op,now);
  const work=managedDot(sql,op,true);
  if(work===null)return;
  // Nothing to start was handed out for a request that was never described.
  const handed=op.claim_id && describedByDot(service,op)?.state!=='describing';
  finishDelivery(service,agentRow(service,op.agent_id),op,work,handed?'unknown':'rejected',now,null);
}

// Ends one of them. Nobody has taken it up, so it is withdrawn for certain.
export function withdrawControl(service:MailService,a:Row,op:Row,now:number,code:string|null=null,work?:Row){
  if(code!==null && op.kind!=='answer')endDescription(service,op.task_id,'failed',now,{code});
  finishDelivery(service,a,op,work,'rejected',now,null);
  service.sql.exec("UPDATE dot_operations SET outcome='withdrawn' WHERE op_id=? AND outcome IN ('rejected','failed')",op.op_id);
  service.sql.exec("UPDATE deliveries SET state='cancelled' WHERE event_id=? AND state IN ('pending','pc_wait')",'evt_'+op.control_id);
}

// ended: the Dot says that the turn is over. If not, it does not know (dot/quiet.ts).
// taken: when the Dot took the question up. What the worker was given or said since is not in its answer.
export function noteStopped(s:MailService,id:SqlStorageValue,ended:boolean,now:number,sign:string,taken:number){
  const a=agentRow(s,id),op=currentOperation(s,id);
  if(a.state!=='busy' || a.attention!=null || op?.outcome!=='sent' || op.result_id!=null)return;
  const heard=taskHeardAt(s,a,op.claim_id);
  if(heard===null || taken<heard || now-heard<(ended?SETTLED:QUIET) || stoppedAt(s,a,heard)!==null)return;
  if(openPart(s,op))return retireWorker(s,a,'stopped',now);
  s.sql.exec('INSERT OR REPLACE INTO dot_ended(agent_id,at,heard,sign) VALUES(?,?,?,?)',id,now,heard,sign);
  tell(s,'stopped',a,op,sign);
}
