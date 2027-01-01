import type { MailService } from '../mailbox';
import { bad, bytesOf, conflict, covers, DAY, forbidden, type AgentChange, type DotGrant, type Outcome, type Row } from '../mail/core';
import { HISTORY_EXCLUDED, SUPERSEDED } from '../mail/evidence';
import { leaveSeat } from '../dot/seat';
import { supportsEffort } from '../console-api/model-choice';
import { cancelTasks, check, nativeMode } from '../console-api/policy';
import { requestWorkResult, workBodyHash } from './interop';
import { controllerLive } from './interop-common';
import {queueWorkControl,agentMail} from '../dot/queue';
import {allowance} from '../mail/usage';
import {managedReference} from './store';
import {roomOf} from '../rooms/rooms';
import {one} from '../storage/rows';
import {ownerRules} from '../dot/permission';

const ATTEMPT = `SELECT r.*,a.attempt_id,a.generation,a.cause,a.prev_attempt_id,a.answer_id,a.dispatch_message_id,
    a.control_id,a.dot_op_id,a.console_task_id,a.outcome,a.result_id,a.attribution,a.controller_id AS attempt_controller,
    q.input_hash FROM work_attempts a JOIN work_runs r USING(run_id)
    JOIN work_requests q ON q.controller_id=a.controller_id AND q.request_id=a.request_id`;
const current = (r:Row) => r.current_attempt_id===r.attempt_id && r.current_generation===r.generation;
const active = (r:Row) => current(r) && !!r.dispatch_message_id && !r.room_deleted &&
  ['assigned','running','uncertain'].includes(String(r.state)) && ['queued','claimed','running','uncertain'].includes(String(r.outcome));
const live = (sql:SqlStorage,r:Row,id:SqlStorageValue) => one(sql,
  `SELECT m.* FROM messages m WHERE m.id=? AND m.job=? AND NOT ${SUPERSEDED} AND NOT ${HISTORY_EXCLUDED}`,id,r.job);

// Confirm a saved answer against its original question, even on a second
// delivery. The question is already answered, so an "open" test is wrong.
export function answerQuestion(sql:SqlStorage,answerId:SqlStorageValue,job:SqlStorageValue,task:SqlStorageValue,
  worker:SqlStorageValue,runId:SqlStorageValue=null) {
  return one(sql,`SELECT q.id,q.kind FROM messages m JOIN messages q ON q.id=m.reply_to AND q.job=m.job
    WHERE m.id=? AND m.job=? AND m.principal='pc' AND m.kind='ANSWER' AND m.to_=?
    AND q.kind IN ('QUESTION','BLOCKED') AND q.reply_to=? AND q.from_label=m.to_ AND q.to_='pc' AND q.seq<m.seq
    AND NOT ${SUPERSEDED} AND NOT ${HISTORY_EXCLUDED}
    AND NOT EXISTS(SELECT 1 FROM mail_set_aside h WHERE h.message_id=q.id)
    AND NOT EXISTS(SELECT 1 FROM messages s WHERE s.supersedes=q.id)
    AND (? IS NULL OR (EXISTS(SELECT 1 FROM work_materials WHERE run_id=? AND role='answer' AND message_id=m.id)
      AND EXISTS(SELECT 1 FROM work_attempts a WHERE a.run_id=? AND q.client_request_id=q.kind||'-'||COALESCE(a.control_id,a.attempt_id)
        AND ((a.control_id IS NULL AND q.principal='local') OR (q.principal='cloud' AND EXISTS(
          SELECT 1 FROM dot_operations o JOIN dot_roots r USING(root_id) WHERE o.op_id=a.dot_op_id
            AND o.result_id=q.id AND q.sender_dot=r.dot AND q.sender_binding=r.connection_id))))))`,
    answerId,job,worker,task,runId,runId,runId);
}

// undefined = ordinary Dot operation, null = managed but fenced. Never fall
// back to o.answer_id after a managed operation has lost its authority.
export function managedDot(sql:SqlStorage,o:Row,checkingRefusal=false):Row|null|undefined {
  if(o.kind!=='answer' && o.kind!=='dispatch')return undefined;
  const r=one(sql,ATTEMPT+' WHERE a.dot_op_id=?',o.op_id);
  if(!r)return managedReference(sql,o.task_id)?null:undefined;
  if(!current(r) || !r.dispatch_message_id || r.assignee_kind!=='dot_worker' || r.assignee_id!==o.agent_id ||
    r.dot_root_id!==o.root_id || r.root_instruction_id!==o.task_id || r.job!==o.job || r.control_id!==o.control_id ||
    ['withdrawn','failed','binding_pending'].includes(String(r.state)) || ['withdrawn','failed','rejected'].includes(String(o.outcome)) ||
    (o.kind==='answer')!==!!r.answer_id || o.answer_id && o.answer_id!==r.answer_id ||
    !live(sql,r,r.root_instruction_id) || (!checkingRefusal && r.answer_id &&
      !answerQuestion(sql,r.answer_id,r.job,o.task_id,o.agent_id,r.run_id)))return null;
  return r;
}

export function withdrawDelivery(service:MailService,runId:string,now:number):void {
  const sql=service.sql;
  for(const r of sql.exec(ATTEMPT+' WHERE a.run_id=?',runId).toArray()){
    if(r.console_task_id)cancelTasks(sql,now,{id:r.console_task_id});
    if(!r.dot_op_id)continue;
    sql.exec(`UPDATE deliveries SET state='cancelled' WHERE event_id='evt_'||? AND state IN ('pending','pc_wait')`,r.control_id);
    sql.exec(`UPDATE dot_operations SET outcome='withdrawn',updated_at=? WHERE op_id=?
      AND outcome IN ('queued','claimed','uncertain','sent')`,now,r.dot_op_id);
    // A worker may already have picked up another run, even on the same root.
    const last=one(sql,`SELECT op_id FROM dot_operations WHERE agent_id=? AND kind IN ('spawn','dispatch','answer')
      ORDER BY rowid DESC LIMIT 1`,r.assignee_id);
    if(last?.op_id===r.dot_op_id){
      leaveSeat(service,r.assignee_id,now);
      sql.exec(`UPDATE dot_agents SET state='idle',active_task_id=NULL,attention=NULL,attention_message_id=NULL
        WHERE agent_id=? AND active_task_id=? AND state='busy'`,r.assignee_id,r.root_instruction_id);
      sql.exec("DELETE FROM work_quota_reservations WHERE holder_id='worker:'||? AND slot_kind<>'worker_ready'",r.assignee_id);
    }
  }
  sql.exec("UPDATE work_result_requests SET state='superseded',updated_at=? WHERE run_id=? AND state='open'",now,runId);
}

function consoleDelivery(service:MailService,r:Row,id:string,now:number) {
  const sql=service.sql, job=String(r.job),target=String(r.assignee_id);
  const p=one(sql,`SELECT p.host_id,b.provider_id,k.expires_at FROM console_room_projects p
    JOIN console_rooms c USING(job) JOIN console_hosts h ON h.host_id=p.host_id
    JOIN console_bindings b USING(job) JOIN console_profiles f USING(job,label)
    JOIN agent_keys k ON k.id=f.key_id AND k.label=f.label
    WHERE p.job=? AND b.label=? AND p.active=1 AND b.enabled=1 AND h.hash IS NOT NULL
    AND k.hash='device-only' AND k.kind='agent' AND k.revoked_at IS NULL AND k.rooms=?`,job,target,JSON.stringify([job]));
  if(!p || r.host_id && r.host_id!==p.host_id)return forbidden('console_profile_unavailable');
  const {hosts,policy}=ownerRules(service),provider=hosts.catalog(String(p.host_id))?.providers.find(v=>v.id===p.provider_id);
  if(!provider?.available)return forbidden('console_profile_unavailable');
  const expires=Math.min(Number(p.expires_at),Number(r.deadline_at),now+DAY);
  if(expires<=now)return forbidden('console_profile_expired');
  const readOnly=!!r.read_only;
  // Native modes require a trusted approving browser. An admin request
  // carries no such session and cannot opt into either mode.
  if(!readOnly && nativeMode(policy.permission(job)))return forbidden('device_access');
  const first=one(sql,`SELECT t.* FROM work_attempts a JOIN console_turns t ON t.id=a.console_task_id
    WHERE a.run_id=? AND a.generation=1`,r.run_id);
  if(r.prev_attempt_id && !first)return conflict('incomplete_history');
  // Match the host's fork contract. Only the same PC profile can branch a
  // completed conversation, and the source policy remains a ceiling.
  const fork=!first && r.relation_kind==='fork';
  const source=fork ? one(sql,`SELECT t.* FROM work_runs w
    JOIN work_attempts a ON a.run_id=w.run_id AND a.generation=1
    JOIN console_turns t ON t.id=a.console_task_id
    JOIN work_attempts current ON current.attempt_id=w.current_attempt_id
    JOIN console_tasks last ON last.id=current.console_task_id
    WHERE w.run_id=? AND w.job=? AND w.assignee_kind='console_pc' AND w.assignee_id=? AND w.host_id=?
      AND w.state='pending_review' AND current.outcome='submitted' AND last.state='DONE'`,
    r.parent_run_id,job,target,p.host_id) : first;
  if(fork && (!provider.fork || !source))return conflict('console_fork_unavailable');
  const model=String(source?.model??provider.model),effort=String(source?.effort??provider.effort);
  if(!supportsEffort(provider,model,effort))return conflict('console_model_unavailable');
  sql.exec(`INSERT INTO console_tasks(id,job,target,instruction,state,updated,expires) VALUES(?,?,?,?,'queued',?,?)`,
    id,job,target,r.root_instruction_id,now,expires);
  sql.exec('INSERT INTO console_turns(id,model,effort,resume) VALUES(?,?,?,?)',id,model,effort,Number(!!first && !r.answer_id));
  if(fork)sql.exec('INSERT INTO console_branches(id,source) VALUES(?,?)',id,source!.id);
  policy.pin({job,id,digest:String(r.input_hash)},String(source?.id??id),expires,readOnly);
  if(r.host_id!==p.host_id)sql.exec('UPDATE work_runs SET host_id=? WHERE run_id=?',p.host_id,r.run_id);
  return {ok:{consoleTaskId:id}};
}

const localKey = (sql:SqlStorage,job:string,target:string,now:number) => sql.exec(`SELECT id,rooms FROM agent_keys
  WHERE label=? AND kind='agent' AND first_use=1 AND hash<>'device-only' AND revoked_at IS NULL AND expires_at>?`,
  target,now).toArray().filter(k=>covers(JSON.parse(String(k.rooms)),job));

/** Inside workRequest or the first successful ready transaction. All
 * failures must roll back the enclosing transaction, including the claim. */
export function deliverWork(service:MailService,runId:string,attemptId:string,now:number,grants:DotGrant[]=[]):Outcome<Record<string,unknown>> {
  const sql=service.sql,r=one(sql,ATTEMPT+' WHERE a.run_id=? AND a.attempt_id=?',runId,attemptId);
  if(!r || !current(r) || !['assigned','binding_pending'].includes(String(r.state)) ||
    !['queued','binding_pending'].includes(String(r.outcome)) || r.dispatch_message_id)return conflict('stale_attempt');
  if(r.history_incomplete || r.room_deleted || r.event_gap || r.event_conflict)return conflict('incomplete_history');
  if(r.grant_ref && (!r.grant_generation_digest || !one(sql,`SELECT 1 FROM work_bindings WHERE run_id=? AND attempt_id=?
      AND host_id=? AND op IN ('bind','rebind') AND status='pending' AND delivery_blocked=0`,runId,attemptId,r.host_id)))
    return conflict('binding_unavailable');
  const job=String(r.job),target=String(r.assignee_id);
  if(roomOf(service, job)?.state!=='open')return forbidden('outside_scope');
  // A host can acknowledge long after the lead's initial reservation.
  if(!controllerLive(sql,r,String(r.attempt_controller),now))return forbidden('worker_lease_required');
  if((r.assignee_kind==='console_pc' || job.startsWith('console/') && r.assignee_kind==='dot_worker') &&
      (service.env.CONSOLE_ENABLED!=='1' ||
        !one(sql,'PRAGMA table_info(console_room_projects)')))return forbidden('console_profile_unavailable');
  if(Number(r.deadline_at)<=now)return conflict('deadline_passed');
  const root=live(sql,r,r.root_instruction_id);
  if(!root || root.principal!=='pc' || root.kind!=='INSTRUCTION' || (!r.parent_run_id && root.to_!==target) ||
    r.root_instruction_hash && workBodyHash(String(root.body))!==r.root_instruction_hash)return conflict('incomplete_history');
  if(r.answer_id && !answerQuestion(sql,r.answer_id,job,r.root_instruction_id,target,runId))return conflict('invalid_work_answer');
  const previous=one(sql,'SELECT * FROM work_attempts WHERE run_id=? AND attempt_id=?',runId,r.prev_attempt_id);
  if(r.prev_attempt_id && !previous)return conflict('stale_attempt');
  const overlap=r.assignee_kind!=='console_pc' && (r.cause==='explicit_resume' || !!one(sql,`SELECT 1 FROM work_attempts a
    JOIN work_runs w USING(run_id) WHERE w.root_instruction_id=? AND w.assignee_kind=? AND w.assignee_id=?
      AND a.attempt_id<>? AND (a.external_stop_state='unknown' OR a.attribution='unknown')`,
    r.root_instruction_id,r.assignee_kind,target,attemptId));
  if(overlap && (!r.read_only || r.grant_ref))return conflict('prior_privilege_active');
  if(previous?.console_task_id)cancelTasks(sql,now,{id:previous.console_task_id});
  if(previous?.control_id)sql.exec("UPDATE deliveries SET state='cancelled' WHERE event_id='evt_'||? AND state IN ('pending','pc_wait')",previous.control_id);
  if(previous)sql.exec("UPDATE work_result_requests SET state='superseded',updated_at=? WHERE run_id=? AND state='open'",now,runId);
  let dispatch=String(root.id),consoleTask:string|null=null,control:string|null=null,op:string|null=null;
  if(r.assignee_kind==='dot_worker'){
    let deadline=Number(r.deadline_at);
    if(job.startsWith('console/')){
      if(!one(sql,'SELECT 1 FROM console_rooms WHERE job=?',job))return forbidden('room_closed');
      if(!r.read_only)return forbidden('needs_permission');
      deadline=Math.min(deadline,now+DAY);
    }
    const result=queueWorkControl(service,r,grants,now,deadline);
    if('error' in result)return result;
    control=result.ok.controlId;
    op=result.ok.dotOpId;
  }else{
    const local=r.assignee_kind==='local_agent';
    const keys=local?localKey(sql,job,target,now):[];
    if(local && keys.length!==1)return forbidden('session_key_required');
    const pin=local?'work-key:'+keys[0].id:null;
    // A fresh reference gets a fresh cursor, even if the real answer
    // predates a binding or has already been delivered. Never copy its body.
    if(!local && r.answer_id && !one(sql,'SELECT 1 FROM work_attempts WHERE dispatch_message_id=?',r.answer_id))
      dispatch=String(r.answer_id);
    else if(previous || r.parent_run_id || local && r.grant_ref){
      const notice='Managed work '+attemptId+' for instruction '+root.id+(r.answer_id?', answer '+r.answer_id:'');
      if(!allowance(service.sql,now,bytesOf(notice),1))return conflict('worker_limit');
      dispatch=agentMail(service, job,target,notice,pin,workBodyHash(notice),now,undefined,String(root.id),undefined,true);
    }
    if(local)sql.exec('UPDATE messages SET wake_binding=? WHERE id=?',pin,dispatch);
    else{
      const result=consoleDelivery(service,r,dispatch,now);
      if('error' in result)return result;
      consoleTask=dispatch;
    }
  }
  sql.exec(`UPDATE work_attempts SET dispatch_message_id=?,control_id=?,dot_op_id=?,console_task_id=?,outcome='queued',
    attribution=?,external_stop_state='unknown',updated_at=? WHERE attempt_id=?`,
    dispatch,control,op,consoleTask,overlap?'unknown':'unverified',now,attemptId);
  sql.exec("UPDATE work_runs SET state='assigned',updated_at=? WHERE run_id=?",now,runId);
  return {ok:{deliveryOpId:op??consoleTask??attemptId,dispatchMessageId:dispatch,controlId:control,dotOpId:op,consoleTaskId:consoleTask}};
}

export function workPhase(sql:SqlStorage,r:Row,phase:'running'|'claimed'|'uncertain',now:number) {
  sql.exec('UPDATE work_attempts SET outcome=?,updated_at=? WHERE attempt_id=?',phase,now,r.attempt_id);
  sql.exec(`UPDATE work_runs SET state=?,updated_at=?,latest_attention=CASE WHEN ?='uncertain' THEN 'uncertain'
    WHEN latest_attention='uncertain' THEN NULL ELSE latest_attention END WHERE run_id=? AND current_attempt_id=?`,
    phase==='claimed'?(r.assignee_kind==='dot_worker'?'running':'assigned'):phase,now,phase,r.run_id,r.attempt_id);
}

export function rejectWork(sql:SqlStorage,r:Row,now:number,question?:Row) {
  sql.exec(`UPDATE work_attempts SET outcome='rejected',external_stop_state='confirmed_stopped',updated_at=? WHERE attempt_id=?`,
    now,r.attempt_id);
  sql.exec(`UPDATE work_runs SET state=?,latest_attention=?,latest_attention_message_id=?,pending_answer_id=?,updated_at=?,
    closed_at=? WHERE run_id=? AND current_attempt_id=?`,question?'awaiting_answer':'failed',
    question?String(question.kind).toLowerCase():null,question?.id??null,question?r.answer_id:null,now,question?null:now,r.run_id,r.attempt_id);
}

export function reportWork(sql:SqlStorage,r:Row,id:string,now:number) {
  if(r.assignee_kind==='local_agent' && r.outcome==='queued')workPhase(sql,r,'running',now);
  sql.exec(`INSERT OR IGNORE INTO work_materials(run_id,message_id,role,added_at) VALUES(?,?,'report',?)`,r.run_id,id,now);
  sql.exec(`UPDATE work_runs SET latest_report_id=?,latest_report_preview=(SELECT substr(body,1,500) FROM messages WHERE id=?),
    updated_at=? WHERE run_id=? AND current_attempt_id=?`,id,id,now,r.run_id,r.attempt_id);
}

export function settleWork(sql:SqlStorage,r:Row,id:string,now:number) {
  const m=one(sql,'SELECT kind,body FROM messages WHERE id=?',id)!;
  if(m.kind==='REPORT')return reportWork(sql,r,id,now);
  const done=m.kind==='DONE',dot=r.assignee_kind==='dot_worker',pc=r.assignee_kind==='console_pc';
  const attribution=r.attribution==='unknown'?'unknown':dot?'dot_binding':'verified_local';
  sql.exec(`UPDATE work_attempts SET outcome=?,result_id=?,result_body_hash=?,attribution=?,updated_at=?,
    external_stop_state=? WHERE attempt_id=?`,done?'submitted':'awaiting_answer',done?id:null,
    done?workBodyHash(String(m.body)):null,attribution,now,pc?'confirmed_stopped':'unknown',r.attempt_id);
  sql.exec(`UPDATE work_runs SET state=?,latest_attention=?,latest_attention_message_id=?,updated_at=?
    WHERE run_id=? AND current_attempt_id=?`,done?'pending_review':'awaiting_answer',
    done?null:String(m.kind).toLowerCase(),done?null:id,now,r.run_id,r.attempt_id);
  if(!done)sql.exec("INSERT OR IGNORE INTO work_materials(run_id,message_id,role,added_at) VALUES(?,?,'attention',?)",r.run_id,id,now);
  if(done && r.result_format==='files')requestWorkResult(sql,String(r.run_id),String(r.attempt_id),now,null);
}

// Local key authentication checks the session on every RPC. Bind the
// dispatch to this exact key too, so a reissued label cannot take it over.
export function localWorkReply(service:MailService,principal:string,keyId:string|undefined,from:string,job:string,
  kind:string,to:string,reply:string|null,crid:string,strict:unknown,now:number):Outcome<AgentChange>|undefined {
  const sql=service.sql;
  if(!reply || !managedReference(sql,reply))return undefined;
  if(principal!=='local' || !keyId || to!=='pc' || !['ACK','REPORT','QUESTION','BLOCKED','DONE'].includes(kind))
    return forbidden('managed_work_required');
  const attemptId=crid.slice(kind.length+1,kind.length+28);
  if(!crid.startsWith(kind+'-wa_') || !/^wa_[a-f0-9]{24}$/.test(attemptId) ||
    (crid!==kind+'-'+attemptId && !(kind==='REPORT' && crid.startsWith('REPORT-'+attemptId+'-'))))
    return bad('attempt_id_required: clientRequestId must be <kind>-<attemptId>. A further REPORT adds an ending of its own, such as REPORT-<attemptId>-2.');
  const r=one(sql,ATTEMPT+' WHERE a.attempt_id=?',attemptId);
  if(r && r.job===job && r.assignee_id===from && r.history_incomplete && r.result_format==='files')
    return conflict('incomplete_history');
  if(!r || !active(r) || r.job!==job || r.assignee_id!==from || r.root_instruction_id!==reply ||
    (kind==='DONE' && strict!==true) || !live(sql,r,reply)){
    service.audit('local','send',{job,replyTo:reply,attemptId,error:'stale_generation'},'denied');
    return conflict('stale_generation');
  }
  if(r.assignee_kind==='local_agent'){
    if(!one(sql,`SELECT 1 FROM agent_keys k JOIN messages m ON m.wake_binding='work-key:'||k.id
      WHERE m.id=? AND k.id=? AND k.label=? AND k.first_use=1 AND length(k.session_hash)=64
      AND k.hash<>'device-only' AND k.revoked_at IS NULL AND k.expires_at>?`,
      r.dispatch_message_id,keyId,from,now))return forbidden('session_key_required');
    if(kind==='ACK')return {ok:{commit:id=>{
      sql.exec("INSERT OR IGNORE INTO work_materials(run_id,message_id,role,added_at) VALUES(?,?,'ack',?)",r.run_id,id,now);
    }}};
  }else {
    const task=r.assignee_kind==='console_pc' && one(sql,`SELECT t.state FROM console_tasks t JOIN console_profiles f
      ON f.job=t.job AND f.label=t.target JOIN agent_keys k ON k.id=f.key_id JOIN console_room_projects p ON p.job=t.job
      WHERE t.id=? AND t.job=? AND t.target=? AND t.instruction=? AND k.id=? AND k.hash='device-only' AND p.host_id=?
      AND (t.state IN ('started','uncertain') OR (t.state='claimed' AND ?='BLOCKED'))`,
      r.console_task_id,job,from,reply,keyId,r.host_id,kind);
    if(!task)return forbidden('managed_work_required');
    // The device can decline a claim before start. Its BLOCKED is a
    // refusal, not a new question from a model that never ran.
    if(task.state==='claimed')return {ok:{commit:id=>{
      reportWork(sql,r,id,now);
      refuseConsole(sql,r,now);
    }}};
  }
  return {ok:{commit:id=>settleWork(sql,r,id,now)}};
}

// Called only after the device token and room profile checks. Any later
// failure (transition, policy, mail, receipt) rolls back these effects too.
export function consoleWork(sql:SqlStorage,t:Row,host:SqlStorageValue,event:string,now:number,body?:string) {
  const r=one(sql,ATTEMPT+' WHERE a.console_task_id=?',t.id);
  if(!r){
    check(!managedReference(sql,t.instruction) && !managedReference(sql,t.id),'managed_work_required');
    return undefined;
  }
  check(host && host===r.host_id && r.job===t.job && r.assignee_kind==='console_pc' && r.assignee_id===t.target &&
    r.root_instruction_id===t.instruction && r.dispatch_message_id===t.id && current(r),'stale_generation');
  const info={runId:r.run_id,attemptId:r.attempt_id,attemptNo:Number(r.generation)};
  if(t.state===event && ['DONE','QUESTION','BLOCKED'].includes(event))return info;
  check(active(r) && !['cancelled','expired','denied'].includes(String(t.state)),'stale_generation');
  if(event==='claimed' || event==='started'){
    check(now<Number(r.deadline_at) && !r.history_incomplete && live(sql,r,r.root_instruction_id),'incomplete_history');
    workPhase(sql,r,event==='claimed'?'claimed':'running',now);
    if(event==='claimed'){
      const first=one(sql,'SELECT console_task_id FROM work_attempts WHERE run_id=? AND generation=1',r.run_id);
      const source=live(sql,r,r.answer_id??r.root_instruction_id);
      check(source && first?.console_task_id,'incomplete_history');
      return {...info,...(r.grant_ref && {grantRef:r.grant_ref}),kind:r.prev_attempt_id?'ANSWER':'INSTRUCTION',instruction:first.console_task_id,body:source.body};
    }
  }else if(event==='uncertain')workPhase(sql,r,'uncertain',now);
  else if(event==='progress' && body)sql.exec(`UPDATE work_runs SET latest_report_preview=substr(?,1,500),latest_report_id=NULL,
    updated_at=? WHERE run_id=? AND latest_report_id IS NULL`,body,now,r.run_id);
  return info;
}

function refuseConsole(sql:SqlStorage,r:Row,now:number) {
  const q=r.answer_id?answerQuestion(sql,r.answer_id,r.job,r.root_instruction_id,r.assignee_id,r.run_id):undefined;
  if(r.answer_id && !q)workPhase(sql,r,'uncertain',now);
  else rejectWork(sql,r,now,q);
}

export function reconcileConsoleWork(sql:SqlStorage,job:string,now:number) {
  for(const r of sql.exec(ATTEMPT+` JOIN console_tasks t ON t.id=a.console_task_id
    WHERE r.job=? AND a.attempt_id=r.current_attempt_id AND r.state IN ('assigned','running','uncertain')
    AND t.state IN ('cancelled','denied','expired','uncertain')`,job).toArray()){
    const t=one(sql,'SELECT state,report FROM console_tasks WHERE id=?',r.console_task_id)!;
    if(!t.report && t.state!=='uncertain' && ['queued','claimed'].includes(String(r.outcome))){
      refuseConsole(sql,r,now);
    }else if(r.outcome!=='uncertain')workPhase(sql,r,'uncertain',now);
  }
}
