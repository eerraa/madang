import {hintHosts} from '../console-api/host';
import { workClosed, WORK_CLOSED_SQL } from '../storage/work-schema';
import { bad, bytesOf, conflict, forbidden, inScope, MAX_BODY, type DotGrant, type Outcome, type Row } from '../mail/core';
import { publicJob,callerKey } from '../mail/policy';
import { OPEN_AGENT_QUESTION, SUPERSEDED, HISTORY_EXCLUDED, WORKER_HELD, WORKER_WITHDRAWN } from '../mail/evidence';
import type { MailService } from '../mailbox';
import { workInput, type WorkInput } from './input';
import { beginAttempt, newWorkId, remainingRuns, rollback, workInputHash, workRequest,
  type NewAttempt, type WorkReceipt } from './store';
import { deliverWork, withdrawDelivery } from './delivery';
import { liveHost, runAttempt, validateWorkRegistration } from './interop-common';
import { workBodyHash } from './proof-hash';
import { authorizeWork, prepareWorkResume } from './proof-state';
import { acceptWork, queueWorkBinding, requestWorkResult, revokeWork } from './interop';
import {allowance} from '../mail/usage';
import {agentMail} from '../dot/queue';
import {one} from '../storage/rows';
import { armAlarm } from '../alarm';
import { agentRow } from '../dot/agents';

type Context = { service:MailService; sql:SqlStorage; now:number; controllerId:string;
  keyId?:string; input:WorkInput; grants:DotGrant[] };
type Result = Outcome<WorkReceipt>;
const closed = (r:Row) => workClosed(r.state);

function controlled(c:Context,id?:string) {
  const r=one(c.sql,'SELECT * FROM work_runs WHERE job=? AND run_id=?',c.input.job,id??null);
  if(!r)return rollback(bad('unknown runId'));
  if(c.controllerId!=='owner' && r.controller_id!=='owner' && r.controller_id!==c.controllerId)
    return rollback(forbidden('work_run_forbidden'));
  return r;
}

function storeMail(c:Context,recipient:string,binding:string|null,replyTo?:string) {
  const {body,job}=c.input;
  if(!body?.trim() || bytesOf(body)>MAX_BODY)return rollback(bad('invalid_body'));
  if(!allowance(c.service.sql,c.now,bytesOf(body),1))return rollback(conflict('worker_limit'));
  return agentMail(c.service, job,recipient,body,binding,workBodyHash(body),c.now,c.keyId,replyTo);
}

function start(c:Context,attempt:Omit<NewAttempt,'controllerId'|'requestId'>):Result {
  const {service,sql,now,input,controllerId}=c;
  if(service.get('control_pause')==='1')return conflict('worker_controls_paused');
  const next=beginAttempt(sql,now,{...attempt,controllerId,requestId:input.request});
  const {runId,attemptId}=next;
  const r=controlled(c,runId);
  const receipt={...next,instructionId:r.root_instruction_id,state:r.state,
    disclosures:[...(r.session_reuse?['session_history_retained']:[]),
      ...(attempt.cause==='explicit_resume'?['previous_execution_unconfirmed']:[])]};
  queueWorkBinding(sql,runId,attemptId,now);
  if(r.grant_ref)return {ok:receipt};
  const delivery=deliverWork(service,runId,attemptId,now,c.grants);
  if('error' in delivery)return delivery;
  return {ok:{...receipt,...delivery.ok}};
}

function assign(c:Context):Result {
  const {sql,input,controllerId,now,service}=c;
  const {job,assigneeKind,assigneeId,deadlineAt,maxExternalRuns,relationKind='root',parentRunId}=input;
  if(!assigneeKind || !assigneeId || !deadlineAt || deadlineAt<=now || !maxExternalRuns ||
    (parentRunId===undefined)!==(relationKind==='root'))return bad('invalid_assignment');
  const registration=validateWorkRegistration(sql,input,now);
  const {hostId,grantRef,specRef,specJson,specHash,verifyMode,resultFormat,limits}=registration;
  const dot=assigneeKind==='dot_worker'?agentRow(service, assigneeId):undefined;
  if(assigneeKind==='dot_worker' && (!dot || dot.kind!=='worker' ||
    dot.job!==job || dot.retired_at!=null || (controllerId!=='owner' && dot.controller!=='owner' && dot.controller!==controllerId)))
    return forbidden('worker_not_found');
  const parent=parentRunId!==undefined?controlled(c,parentRunId):null;
  if(parent){
    if(parent.grant_ref && relationKind!=='replacement')return conflict('unsupported_relation');
    if(parent.history_incomplete || parent.event_gap || parent.event_conflict)return conflict('incomplete_history');
    if(deadlineAt>Number(parent.deadline_at) || remainingRuns(sql,String(parent.run_id))<1)
      return conflict('budget_exhausted');
    if(relationKind==='replacement'){
      if(!['withdrawn','failed'].includes(String(parent.state)) || !!parent.grant_ref!==!!grantRef ||
        one(sql,"SELECT 1 FROM work_runs WHERE parent_run_id=? AND relation_kind='replacement'",parent.run_id))
        return conflict('replacement_unavailable');
      if(parent.verify_mode==='required' && (verifyMode!=='required' || specHash!==parent.spec_hash))
        return conflict('verification_mismatch');
    } else if(closed(parent))return conflict('run_closed');
  }
  // A shared instruction is inherited only through an authorized parent.
  // Arbitrary message IDs must never create another root budget.
  if(input.rootInstructionId!==undefined && input.rootInstructionId!==parent?.root_instruction_id)
    return bad('invalid_root_instruction');
  const instructionId=parent?String(parent.root_instruction_id):
    storeMail(c,assigneeId,dot?String(dot.connection_id):null);
  const original=one(sql,`SELECT m.seq,m.body FROM messages m WHERE m.id=? AND m.job=? AND m.principal='pc'
    AND m.kind='INSTRUCTION' AND NOT ${SUPERSEDED} AND NOT ${HISTORY_EXCLUDED}`,instructionId,job);
  if(!original)return conflict('incomplete_history');
  if(parent && input.body!==undefined && input.body!==original.body)return bad('instruction_mismatch');
  const runId=newWorkId('wr_');
  sql.exec(`INSERT INTO work_runs(run_id,job,root_instruction_id,root_instruction_seq,root_instruction_hash,
    parent_run_id,relation_kind,inherited_history,controller_kind,controller_id,assignee_kind,assignee_id,
    dot_root_id,session_reuse,read_only,result_format,host_id,grant_ref,limit_follow_ups,limit_checks,limit_reviews,
    verify_mode,spec_ref,spec_json,spec_hash,max_external_runs,deadline_at,state,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'assigned',?,?)`,
    runId,job,instructionId,original.seq,workBodyHash(String(original.body)),parentRunId??null,relationKind,
    Number(relationKind==='fork' && (assigneeKind==='console_pc' || dot && parent?.assignee_id===assigneeId)),
    controllerId==='owner'?'owner':'lead',controllerId,assigneeKind,assigneeId,
    dot?.root_id??null,Number(!!dot || !!input.sessionReuse),Number(!!input.readOnly),resultFormat,hostId,grantRef,
    limits?.followUps??null,limits?.checks??null,limits?.reviews??null,verifyMode,specRef,specJson,specHash,
    maxExternalRuns,deadlineAt,now,now);
  sql.exec("INSERT INTO work_materials(run_id,message_id,role,added_at) VALUES(?,?,'instruction',?)",runId,instructionId,now);
  for(const id of new Set(input.materialIds)){
    if(id===instructionId || !one(sql,`SELECT 1 FROM messages m WHERE m.job=? AND m.id=?
      AND m.kind IN ('NOTICE','REPORT','QUESTION','BLOCKED','DONE')
      AND NOT ${HISTORY_EXCLUDED} AND NOT ${SUPERSEDED} AND NOT ${WORKER_HELD} AND NOT ${WORKER_WITHDRAWN}
      AND NOT EXISTS(SELECT 1 FROM dot_operations o WHERE o.control_id=m.reply_to)
      AND NOT EXISTS(SELECT 1 FROM work_attempts a WHERE a.dispatch_message_id=m.id)
      AND NOT EXISTS(SELECT 1 FROM work_materials w JOIN work_runs r USING(run_id)
        WHERE w.message_id=m.id AND r.controller_id NOT IN ('owner',?) AND ?<>'owner')
      AND NOT EXISTS(SELECT 1 FROM work_attempts a JOIN work_runs r USING(run_id)
        WHERE a.result_id=m.id AND r.controller_id NOT IN ('owner',?) AND ?<>'owner')`,
      job,id,controllerId,controllerId,controllerId,controllerId))return bad('invalid_material');
    sql.exec("INSERT INTO work_materials(run_id,message_id,role,added_at) VALUES(?,?,'material',?)",runId,id,now);
  }
  return start(c,{runId,expectedPrevAttemptId:null,cause:'initial'});
}

function answer(c:Context,r:Row):Result {
  const {input,sql,service,now}=c;
  if(r.state!=='awaiting_answer' || r.pending_answer_id || !input.replyTo || input.replyTo!==r.latest_attention_message_id ||
    !one(sql,`SELECT 1 FROM messages m WHERE m.job=? AND m.id=? AND m.reply_to=? AND m.from_label=?
      AND m.to_='pc' AND NOT ${HISTORY_EXCLUDED} AND ${OPEN_AGENT_QUESTION}`,
      r.job,input.replyTo,r.root_instruction_id,r.assignee_id))return conflict('not_awaiting_answer');
  const dot=r.assignee_kind==='dot_worker'?agentRow(service, r.assignee_id):undefined;
  const answerId=storeMail(c,String(r.assignee_id),dot?String(dot.connection_id):null,input.replyTo);
  sql.exec("INSERT INTO work_materials(run_id,message_id,role,added_at) VALUES(?,?,'answer',?)",r.run_id,answerId,now);
  sql.exec('UPDATE work_runs SET pending_answer_id=?,updated_at=? WHERE run_id=?',answerId,now,r.run_id);
  return {ok:{runId:r.run_id,attemptId:r.current_attempt_id,answerId,woke:false,budgetCharged:0}};
}

function resume(c:Context,r:Row):Result {
  const {input,sql,controllerId,now}=c;
  const {mode,expectedPrevAttemptId}=input;
  if(!mode || !expectedPrevAttemptId)return bad('invalid_resume');
  if(r.current_attempt_id!==expectedPrevAttemptId)return conflict('generation_conflict');
  const prev=one(sql,'SELECT * FROM work_attempts WHERE attempt_id=? AND run_id=?',expectedPrevAttemptId,r.run_id);
  if(!prev || !['awaiting_answer','uncertain','pending_review'].includes(String(r.state)))
    return conflict('execution_still_running');
  const answerId=input.answerId??(r.pending_answer_id as string|null)??
    (r.state==='uncertain'?prev.answer_id as string|null:null);
  if((r.pending_answer_id && r.pending_answer_id!==answerId) || (r.state==='awaiting_answer' && !answerId) ||
     (answerId && answerId!==r.pending_answer_id && answerId!==prev.answer_id))return conflict('answer_required');
  const explicit=mode==='explicit';
  if(explicit){
    if(!input.acknowledgeDuplicateRisk || !input.reason || prev.external_stop_state==='confirmed_stopped')
      return conflict('resume_evidence_missing');
    if(!r.read_only || r.grant_ref)return conflict('prior_privilege_active');
  } else if(prev.external_stop_state!=='confirmed_stopped')return conflict('resume_evidence_missing');
  if(remainingRuns(sql,String(r.run_id))<1)return conflict('budget_exhausted');
  const ready=prepareWorkResume(sql,input,controllerId,now);
  if(!('decisionRef' in ready))return {ok:ready};
  const reason=explicit?'explicit_uncertain_resume':answerId?'decision_resolved':
    r.state==='pending_review'?'follow_up_approved':'interruption_cleared';
  return start(c,{runId:String(r.run_id),expectedPrevAttemptId,answerId,
    cause:explicit?'explicit_resume':'confirmed_resume',resume:{explicitAck:explicit,reason,
      decisionRef:ready.decisionRef,riskAck:explicit?{reason:input.reason,controllerId,at:now}:undefined}});
}

export function withdrawRun(service:MailService,r:Row,now:number) {
  if(closed(r))return;
  const sql=service.sql;
  withdrawDelivery(service,String(r.run_id),now);
  revokeWork(sql,String(r.run_id),String(r.current_attempt_id),now);
  sql.exec(`UPDATE work_attempts SET outcome='withdrawn',updated_at=?,
    external_stop_state=CASE WHEN external_stop_state='confirmed_stopped' THEN external_stop_state ELSE 'unknown' END
    WHERE attempt_id=?`,now,r.current_attempt_id);
  sql.exec("UPDATE work_runs SET state='withdrawn',closed_at=?,updated_at=? WHERE run_id=?",now,now,r.run_id);
}

function mutate(c:Context):Result {
  const {input,sql,now,controllerId}=c;
  if(input.action==='work-record-loss'){
    if(controllerId!=='owner')return forbidden('root key required');
    const r=controlled(c,input.runId);
    const {attemptId,firstSeq,lastSeq}=input;
    if(!firstSeq || !lastSeq || firstSeq>lastSeq || !attemptId || !r.grant_ref ||
       !one(sql,'SELECT 1 FROM work_attempts WHERE run_id=? AND attempt_id=?',r.run_id,attemptId))
      return bad('invalid_loss_range');
    if(!closed(r))return conflict('withdraw_first');
    // The immutable work_requests receipt is also the record of the lost
    // range. Never fabricate an event, advance an ACK or undo an acceptance.
    const lossId=crypto.randomUUID();
    sql.exec('UPDATE work_runs SET history_incomplete=1,updated_at=? WHERE run_id=?',now,r.run_id);
    return {ok:{runId:r.run_id,attemptId,firstSeq,lastSeq,lossId,historyIncomplete:true}};
  }
  if(input.action!=='work-withdraw' && !one(sql,"SELECT 1 FROM rooms WHERE job=? AND state='open'",input.job))
    return conflict('room_unavailable');
  if(input.action==='work-assign')return assign(c);
  const r=controlled(c,input.runId);
  if(closed(r))return conflict('run_closed');
  if(input.action==='work-withdraw'){
    const runs=input.cascade?sql.exec(`WITH RECURSIVE tree(id) AS (SELECT ? UNION ALL
      SELECT run_id FROM work_runs JOIN tree ON parent_run_id=tree.id)
      SELECT run_id FROM work_runs WHERE run_id IN tree AND state NOT IN ${WORK_CLOSED_SQL}`,
      r.run_id).toArray().map(row=>controlled(c,String(row.run_id))):[r];
    for(const run of runs)withdrawRun(c.service,run,now);
    return {ok:{runId:r.run_id,withdrawnRuns:runs.map(row=>row.run_id),externalStopState:'unknown'}};
  }
  if(r.history_incomplete)return conflict('incomplete_history');
  if(input.action==='work-accept')return acceptWork(sql,input,controllerId,now);
  if(Number(r.deadline_at)<=now)return conflict('deadline_passed');
  if(input.action==='work-replace-submission'){
    const {attemptId,resultId,expectedSubmissionId}=input;
    if(!attemptId || !resultId || !expectedSubmissionId || r.result_format!=='files')return bad('invalid_work_target');
    const runId=String(r.run_id),target=runAttempt(sql,runId,attemptId);
    if(!target || target.current_attempt_id!==attemptId || target.result_id!==resultId)return conflict('stale_result');
    authorizeWork(sql,target,controllerId,now);
    if(!liveHost(sql,target))return forbidden('host_not_registered');
    requestWorkResult(sql,runId,attemptId,now,expectedSubmissionId);
    return {ok:{runId,attemptId,resultId,expectedSubmissionId,state:'submission_pending'}};
  }
  if(input.action==='work-answer')return answer(c,r);
  return resume(c,r);
}

export async function wakeWork(service:MailService,runId:string){
  const r=one(service.sql,'SELECT job,assignee_id,assignee_kind FROM work_runs WHERE run_id=?',runId);
  if(!r)return;
  for(const w of service.waiters)
    if((w.dot && r.assignee_kind==='dot_worker') || (w.job===r.job && w.targets.includes(String(r.assignee_id))))w.wake();
  await armAlarm(service);
}

// The console already owns a synchronous transaction covering its action
// receipt. The caller throws on any refusal, rolling back both receipts.
export function consoleWorkAction(service:MailService,input:WorkInput,inputHash:string,grants:DotGrant[]):Result {
  return workRequest<WorkReceipt>({transactionSync:fn=>fn()},service.sql,{controllerId:'owner',
    requestId:input.request,action:input.action,inputHash},now=>mutate({
      service,sql:service.sql,now,input,controllerId:'owner',grants}));
}

export async function writeWork(service:MailService,raw:Record<string,unknown>,keyId?:string):Promise<Result>{
  const {grants,...data}=raw;
  const parsed=workInput.safeParse(data);
  if(!parsed.success || !publicJob(parsed.data.job))return bad('invalid_work_request');
  const input=parsed.data, inputHash=await workInputHash(input);
  const caller=callerKey(service, 'pc',keyId);
  if('error' in caller)return caller;
  const {sql}=service, now=Date.now();
  let controllerId='owner';
  if(caller.key){
    if(!inScope(caller.key,input.job))return forbidden('outside_scope');
    const lease=one(sql,`SELECT subject FROM lead_leases WHERE key_id=? AND job=? AND ended_at IS NULL
      AND expires_at>? AND NOT EXISTS(SELECT 1 FROM lead_blocks b WHERE b.subject=lead_leases.subject)`,keyId!,input.job,now);
    if(!lease || caller.key.rooms.length!==1 || caller.key.rooms[0]!==input.job)return forbidden('worker_lease_required');
    controllerId=String(lease.subject);
  }
  const result=workRequest<WorkReceipt>(service.ctx.storage,sql,{controllerId,requestId:input.request,
    action:input.action,inputHash},at=>mutate({service,sql,now:at,controllerId,input,keyId,
      grants:Array.isArray(grants)?grants:[]}),now);
  if('ok' in result && !result.ok.replayed && input.action!=='work-answer'){
    if(result.ok.state==='assigned')await wakeWork(service,String(result.ok.runId));
    hintHosts(service.ctx);
  }
  return result;
}
