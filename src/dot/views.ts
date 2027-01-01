import type {MailService} from '../mailbox';
import {checkedBy,checks} from './chain';
import {accessReused} from './access';
import {helpersOf} from './helpers';
import {currentOperation,unusedUntil} from './agents';
import {takenFrom,passedOn,keptResult} from './look';
import {endOf,stopOf,taskHeardAt} from './quiet';
import {seatView} from './seat';
import {teamPlace} from './team';
import {choiceView} from './tend';
import {iso,Row} from '../mail/core';
import {managedDot} from '../work/delivery';

function declineReason(sql:SqlStorage,opId:SqlStorageValue){
  return sql.exec('SELECT reason FROM dot_control_declines WHERE op_id=?',opId).toArray()[0]?.reason??null;
}

export function workerView(service:MailService,a:Row,includeReasons:boolean){
  const op=currentOperation(service,a.agent_id),heard=taskHeardAt(service,a,a.state==='busy'?op?.claim_id:null),stopped=stopOf(service,a,heard),choice=choiceView(service,a.agent_id);
  // The finished task whose result this worker looks at now.
  const from=a.active_task_id==null?undefined:takenFrom(service.sql,a.active_task_id);
  const checker=a.state==='idle'?checkedBy(service.sql,op?.task_id):undefined;
  return {id:a.agent_id,rootId:a.root_id,dot:a.dot,job:a.job,alias:a.alias,
    // A rejected answer restores the previous active task. Show the latest control's
    // statement even then, but never carry an old reason into a new control.
    ...(includeReasons&&{declineReason:service.sql.exec(`SELECT reason FROM dot_control_declines WHERE op_id=(
      SELECT op_id FROM dot_operations WHERE agent_id=? AND kind IN ('spawn','dispatch','answer')
      ORDER BY rowid DESC LIMIT 1)`,a.agent_id).toArray()[0]?.reason??null}),
    path:a.path,controlledBy:a.controller==='owner'?'owner':'lead',
    model:{requested:a.requested_model??null},
    effort:{requested:a.requested_effort??null},
    state:a.state,attention:a.attention,attentionMessageId:a.attention_message_id,activeTaskId:a.active_task_id,
    activeOpId:op?.op_id??null,runtimeStatus:a.runtime_status,lastSeenAt:iso(a.last_seen_at),
    checks:checks(service.sql,a),checkedBy:checker,helpers:helpersOf(a),
    ...(!checker&&a.state==='idle'&&{endsAt:unusedUntil(a.created_at,op?.updated_at??null)}),
    // For how long, too: the clock of whoever asks may be wrong.
    ...(heard!==null&&{taskHeardAt:iso(heard),quietMinutes:Math.floor((Date.now()-heard)/60000)}),...(stopped&&{stoppedAt:iso(stopped.at),stopSign:stopped.sign,...endOf(service,a,stopped.sign)}),
    ...(accessReused(service,op?.control_id??null)&&{accessReused:true}),
    ...seatView(service,a.agent_id),...(choice&&{choice}),...teamPlace(service,a),...(from!==undefined&&{rechecks:from}),
    createdAt:iso(a.created_at),retiredAt:iso(a.retired_at),retireReason:a.retire_reason};
}

// Where a reader of the room meets this mail: one that was held at first has a later place than its number.
export const placeOf=(sql:SqlStorage,id:SqlStorageValue)=>Number(sql.exec('SELECT seq FROM mail_publications WHERE message_id=?',id).toArray()[0]?.seq??String(id).slice(1));

const REPORT_SUMMARY_MAX=500;

// The Dot's plain summary body explains a failed, refused or uncertain control.
function reportSummary(sql:SqlStorage,o:Row){
  if(!o.report_id || !['failed','rejected','uncertain'].includes(String(o.outcome)))return null;
  const body=sql.exec('SELECT body FROM messages WHERE id=?',o.report_id).toArray()[0]?.body;
  const text=typeof body==='string'?Array.from(body.trim()).slice(0,REPORT_SUMMARY_MAX).join(''):'';
  return text||null;
}

// A request for a check was passed on to the Dot's own one and stands as that does, unless its worker ended first (dot/end.ts).
const standing=(sql:SqlStorage,o:Row):Row=>o.kind==='check' && o.outcome==='sent'?
  {...o,...sql.exec('SELECT control_id,claim_id,report_id,outcome,updated_at FROM dot_operations WHERE op_id=?',o.target_op_id).toArray()[0]}:o;

export function operationView(sql:SqlStorage,row:Row,includeReasons:boolean){
  const o=standing(sql,row);
  const summary=reportSummary(sql,o);
  const managed=managedDot(sql,o),link=passedOn(sql,o.task_id);
  const pending=o.result_id!=null && sql.exec('SELECT 1 FROM dot_pending_looks WHERE op_id=?',o.op_id).toArray().length>0;
  const resultId=!pending && (['sent','done'].includes(String(o.outcome)) || link.deliveryConflict)?o.result_id:null;
  // Where a reader of the room meets a result that was held at first.
  const shownAt=resultId==null?undefined:sql.exec('SELECT seq FROM mail_publications WHERE message_id=?',resultId).toArray()[0]?.seq;
  const kept=resultId!=null && link.takesOver!==undefined?keptResult(sql,o.task_id):undefined;
  return {opId:o.op_id,kind:o.kind,rootId:o.root_id,workerId:o.agent_id,request:o.request,ordinal:o.ordinal,
    ...(includeReasons&&{declineReason:declineReason(sql,o.op_id)}),
    job:o.job,controlId:o.control_id,claimId:o.claim_id,reportId:o.report_id,taskId:o.task_id,
    answerId:managed===undefined?o.answer_id:managed?.answer_id??null,resultId,...(shownAt!==undefined&&{resultSeq:shownAt}),...(kept&&{keepsResult:{id:kept.id,seq:placeOf(sql,kept.id)}}),
    outcome:o.outcome,...(o.look_id!=null&&{firstReportId:o.look_id}),...link,...(pending&&{reviewPending:true}),...(summary&&{reportSummary:summary}),createdAt:iso(o.created_at),updatedAt:iso(o.updated_at)};
}
