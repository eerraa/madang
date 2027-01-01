import type {MailService} from '../mailbox';
import {checkedBy,originalTask,takenFrom} from './chain';
import {members,teamOf,agentRow,currentOperation,endWith,UNUSED_MS} from './agents';
import {endDescription,openDescription} from './describe';
import {withdrawPcPart} from './pc';
import {leaveSeat,seatFree} from './seat';
import {tell} from './watch';
import {requestStop} from './stop';
import {controlJob} from '../mail/channel';
import type {Row} from '../mail/core';
import {OPEN_CONTROLS} from '../storage/dot-schema';
import {all,one} from '../storage/rows';
import {withdrawRun} from '../work/actions';

export function retireWorker(s:MailService,a:Row,reason:string,now:number){
  if(!one(s.sql,'SELECT 1 FROM dot_agents WHERE agent_id=? AND retired_at IS NULL',a.agent_id))return;
  const op=a.kind==='worker'?currentOperation(s,a.agent_id):undefined;
  requestStop(s,a,op,reason,now);
  const from=op && takenFrom(s.sql,op.task_id);
  if(op && from!==undefined){
    // Only the last checker releases the conversation. Its owner may already have ended with the room.
    if(!checkedBy(s.sql,op.task_id)){
      const first=originalTask(s.sql,from);
      s.sql.exec("UPDATE dot_operations SET updated_at=? WHERE task_id=? AND outcome='done'",now,first);
      if(reason!=='checked'){
        const last=one(s.sql,"SELECT * FROM dot_operations WHERE task_id=? AND outcome='done' ORDER BY rowid DESC LIMIT 1",from);
        if(last)tell(s,'done',agentRow(s,last.agent_id),last,last.result_id);
      }
    }
  }else{
    const checker=a.state==='idle' && checkedBy(s.sql,op?.task_id);
    if(checker)retireWorker(s,agentRow(s,checker.worker),reason,now);
    if((a.state==='busy' || a.state==='spawning') && reason!=='spawn_failed')tell(s,'ended',a,op);
  }
  endTeam(s,a.active_task_id,now);
  if(a.kind==='worker')for(const run of s.sql.exec(`SELECT * FROM work_runs WHERE job=? AND assignee_kind='dot_worker'
    AND assignee_id=? AND state IN ('binding_pending','assigned','running','awaiting_answer','uncertain')`,a.job,a.agent_id).toArray())
    withdrawRun(s,run,now);
  leaveSeat(s,a.agent_id,now);
  s.sql.exec('DELETE FROM dot_pending_looks WHERE op_id IN (SELECT op_id FROM dot_operations WHERE agent_id=?)',a.agent_id);
  s.sql.exec('DELETE FROM dot_ended WHERE agent_id=?',a.agent_id);
  if(a.active_task_id!=null)seatFree(s,a.dot,now);
  s.sql.exec('DELETE FROM work_quota_reservations WHERE agent_id=?',a.agent_id);
  s.sql.exec(`UPDATE dot_agents SET state='retired',active_task_id=NULL,attention=NULL,attention_message_id=NULL,
    retired_at=?,retire_reason=? WHERE agent_id=? AND retired_at IS NULL`,now,reason,a.agent_id);
  // Requests for a check that is still open end with it as well. The check is the Dot's and goes on for the others.
  s.sql.exec(`UPDATE dot_operations SET outcome='withdrawn',updated_at=? WHERE agent_id=? AND (outcome IN ('queued','claimed','uncertain')
    OR outcome='sent' AND (task_id=? OR target_op_id IN (SELECT op_id FROM dot_operations INDEXED BY do_pending WHERE ${OPEN_CONTROLS})))`,
    now,a.agent_id,a.active_task_id);
  s.sql.exec(`UPDATE deliveries SET state='cancelled' WHERE state IN ('pending','pc_wait')
    AND event_id IN (SELECT 'evt_'||control_id FROM dot_operations WHERE agent_id=? AND control_id IS NOT NULL)`,a.agent_id);
  const asked=openDescription(s,a.agent_id);
  if(asked)endDescription(s,asked.task_id,'failed',now);
  for(const w of s.waiters)if(w.targets.includes(String(a.agent_id))||w.job===controlJob(a.root_id))w.wake();
}

// Disconnects and role changes end every root of the Dot with all its workers.
export function invalidateDotWorkers(s:MailService,reason:string,dot?:string){
  const now=Date.now();
  s.sql.exec('DELETE FROM dot_silent WHERE ? IS NULL OR dot=?',dot??null,dot??null);
  s.sql.exec("UPDATE dot_roots SET state='retired',pending_stop=NULL,retired_at=?,retire_reason=? WHERE state='active' AND (? IS NULL OR dot=?)",
    now,reason,dot??null,dot??null);
  for(const a of s.sql.exec(members+' WHERE a.retired_at IS NULL AND (? IS NULL OR r.dot=?)',dot??null,dot??null).toArray())
    retireWorker(s,a,reason,now);
}

export function endRoomWorkers(service:MailService,job:string,reason:string,now:number){
  for(const a of service.sql.exec(members+' WHERE a.job=? AND a.retired_at IS NULL',job).toArray())retireWorker(service,a,reason,now);
}

// Unused for a week with nothing under way: deleted, so that forgotten ones do not pile up.
export function tidyWorkers(s:MailService,now:number){
  for(const a of s.sql.exec(`SELECT a.* FROM dot_agents a INDEXED BY da_path_active WHERE a.kind='worker' AND a.state='idle' AND a.retired_at IS NULL
      AND a.created_at<=?1 AND NOT EXISTS(SELECT 1 FROM dot_operations o WHERE o.agent_id=a.agent_id AND o.updated_at>?1)`,now-UNUSED_MS).toArray())
    if(!checkedBy(s.sql,currentOperation(s,a.agent_id)?.task_id))retireWorker(s,a,'worker_expired',now);
}

// The lead's task is over, or the lead is: nobody would read what its parts still find.
export function endTeam(s:MailService,task:SqlStorageValue,now:number){
  if(!teamOf(s,task))return;
  s.sql.exec('UPDATE dot_parts SET open=0 WHERE task_id=? AND open=1',task);
  for(const {agent_id} of endWith(s,task))retireWorker(s,agentRow(s,agent_id),'lead_ended',now);
  for(const {mail_id} of all(s.sql,'SELECT mail_id FROM dot_parts WHERE task_id=? AND agent_id IS NULL AND mail_id IS NOT NULL',task))withdrawPcPart(s,mail_id,now);
}
