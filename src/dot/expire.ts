import type {MailService} from '../mailbox';
import {agentRow,currentOperation} from './agents';
import {describedByDot} from './describe';
import {DIRECT_CONTROL} from './direct.mts';
import {dueLooks} from './look';
import {leaveSeat,dueSeats} from './seat';
import {noteUnstarted,withdrawControl,finishDelivery,endControl,settle} from './settle';
import {signalOf,eventOf,openControls} from './silent';
import {queueStart} from './start';
import {tendDots} from './tend';
import {bytesOf} from '../mail/core';
import {allowance} from '../mail/usage';
import {canReserve,reconcileQuota} from '../work/quota';
import {managedDot} from '../work/delivery';
import {pendingConsoleControls} from './queue';

// What waits in a Dot's line, for a place in ChatGPT or for the Dot. What stands in the way for now only puts it off. One that has
// waited long enough ends with what the Dot said, or with that it did not answer.
export function retrySeats(s:MailService,now:number){
  const due=dueSeats(s,now);
  if(due.length)s.ctx.storage.transactionSync(()=>{for(const row of due){
    const a=agentRow(s,row.agent_id),op=currentOperation(s,row.agent_id),work=op && managedDot(s.sql,op,true);
    // Withdrawn on another way meanwhile.
    if(!op || op.op_id!==row.op_id || op.outcome!=='queued' || op.control_id!=null || work===null){
      leaveSeat(s,row.agent_id,now);
      continue;
    }
    if(Number(row.until)<=now){
      if(row.reason!==null)s.sql.exec('INSERT OR REPLACE INTO dot_control_declines(op_id,reason) VALUES(?,?)',op.op_id,row.reason);
      else noteUnstarted(s,op,'dot_no_answer',now);
      finishDelivery(s,a,op,work,'rejected',now,row.report_id as string|null,row.reason as string|null);
      continue;
    }
    // An offered seat is not an admitted start. Its new wake still ends at the original cutoff.
    const deadline=row.deadline==null?null:Math.min(Number(row.deadline),Number(row.until));
    const refused=!allowance(s.sql,now,bytesOf(DIRECT_CONTROL),1) || !canReserve(s.sql,now,op.task_id==null?'spawn':'task',1)?
      'worker_limit':queueStart(s,a,op,work,now,deadline);
    if(refused==='room_closed')withdrawControl(s,a,op,now,refused,work);
    else s.sql.exec('UPDATE dot_seats SET again=? WHERE agent_id=?',refused?Math.min(Number(row.until),now+60_000):null,row.agent_id);
  }});
}

function endOverdue(s:MailService,now:number){
  let ended=0;
  for(const {op,due} of openControls(s))if(due<=now){
    if(agentRow(s,op.agent_id).retired_at!=null)continue;
    ended++;
    // A request that nobody took up, or that was never described, ends with that reason.
    if(op.kind!=='check' && (op.outcome==='queued' || describedByDot(s,op)?.state==='describing'))
      noteUnstarted(s,op,op.outcome==='queued' && signalOf(s,op.dot,eventOf(op.control_id)).state==='refused'?'dot_unreachable':'dot_no_answer',now);
    endControl(s,op,now);
    s.sql.exec("UPDATE deliveries SET state='cancelled' WHERE event_id=? AND state IN ('pending','pc_wait')",'evt_'+op.control_id);
  }
  return ended;
}

// An ACK can win the race, in which case the native call may have started and must still be allowed to report.
function endExpired(service:MailService,now:number){
  const rows=service.sql.exec(`SELECT o.* ${pendingConsoleControls} AND d.expires<=? ORDER BY o.ordinal DESC`,now).toArray();
  for(const op of rows){
    const a=agentRow(service,op.agent_id);
    if(a && a.retired_at==null)withdrawControl(service,a,op,now,'request_expired');
  }
  if(rows.length)reconcileQuota(service.sql,now);
}

export function expireControls(service:MailService,now:number){
  service.ctx.storage.transactionSync(()=>{
    endExpired(service,now);
    if(service.get('control_pause')!=='1'){
      for(const o of service.sql.exec(`SELECT o.* ${dueLooks} AND p.again<=?`,now).toArray())settle(service,o,now);
    }
    const waits=tendDots(service,now);
    if(endOverdue(service,now) || waits)reconcileQuota(service.sql,now);
  });
}
