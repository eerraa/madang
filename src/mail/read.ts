import { OPEN_CONTROLS } from '../storage/dot-schema';
import { WORK_CLOSED_SQL } from '../storage/work-schema';
import { DOT_AGENT_ID } from '../dot/workers.mts';
import { heartbeat } from '../console-api/state.mts';
import { Principal, Outcome, ROOM_POST, singleAgent, VIEWS, ALL_ROOMS, inScope, provenance, READ_BUDGET, bad, wrongDot, forbidden, iso, bytesOf, Row } from './core';
import { ADDITION, SUPERSEDED, HISTORY_EXCLUDED, OPEN_QUESTION, WORKER_HELD, TEAM_COPY, TEAM_QUESTION, WORKER_WITHDRAWN } from './evidence';
import { actor } from './channel';
import { PUBLIC_JOB, publicJob, controlAccess, LIVE_CONTROL, NON_CONTROL, CLOUD_LABEL, CLOUD_ROOM_VIEW, cloudLabel, callerKey, cloudRole, threadAccess } from './policy';
import type { MailService } from '../mailbox';
import { LABEL } from '../dot/labels.mts';
import { managedDot } from '../work/delivery';
import { accessRefusal } from '../dot/access';
import { noteThread } from '../dot/activity.mts';
import { passedOn, readAddition } from '../dot/look';
import {settled} from '../rooms/open-work';
import {roomOf} from '../rooms/rooms';
import {labelReserved} from '../access/keys';
import { agentRow, currentOperation } from '../dot/agents';
import { agentArgs } from '../dot/brief';
import { cloudRevoked, savedRole } from '../dot/roles';
import { noteContact, keepFinishMark } from '../rooms/presence';

export async function readMail(s: MailService, principal: Principal, input: Record<string, unknown>, keyId?: string, dot = 'dot'): Promise<Outcome<Record<string, unknown>>> {
  return readPage(s, principal, input, dot, keyId, 'read', Date.now());
}

export function readPage(s: MailService, principal: Principal, input: Record<string, unknown>, dot: string, keyId: string | undefined, action: 'read' | 'wait' | 'recheck', now: number): Outcome<Record<string, unknown>> {
  if (principal === 'cloud' && cloudRevoked(s)) return forbidden('cloud access revoked by owner');
  // A Dot reads only the controls of its workers. Each of its workers reads its own mail.
  if (principal === 'cloud') {
    const denied = cloudRole(s, dot, input.authenticatedBinding);
    if (denied) return denied;
    if (input.view != null && input.view !== 'inbox') return forbidden(CLOUD_ROOM_VIEW);
  }
  const ck = callerKey(s, principal, keyId);
  if ('error' in ck) return ck;
  const key = ck.key;
  const agent = key?.kind === 'agent' ? key : null;
  const forLabel = String(input.for ?? agent?.label ?? '');
  if (agent && forLabel !== agent.label) return forbidden(`this key reads for ${agent.label}`);
  if (principal === 'cloud' && s.dots.includes(forLabel) && forLabel !== dot) return wrongDot(dot);
  if (principal === 'cloud' && !cloudLabel(dot, forLabel)) return forbidden(CLOUD_LABEL);
  const member=DOT_AGENT_ID.test(forLabel) ? agentRow(s, forLabel) : null;
  if(principal!=='pc' && DOT_AGENT_ID.test(forLabel) && (!member || principal!=='cloud' || member.state==='retired'))
    return forbidden('agent_inactive');
  if (principal === 'cloud' && !member && labelReserved(s, forLabel)) return forbidden('that inbox belongs to a local agent key');
  if (!LABEL.test(forLabel)) return bad('for must be pc, a Dot label or an agentId');
  if (forLabel === 'pc' && principal !== 'pc') return forbidden('only the PC can read mail for pc');
  if (forLabel === 'all') return bad('read for your own label; messages to all are included');
  const view = String(input.view ?? 'inbox');
  if (!(VIEWS as readonly string[]).includes(view)) return bad(`view must be one of ${VIEWS.join(', ')}`);
  let after = Math.max(0, Math.floor(Number(input.afterSeq ?? 0)) || 0);
  const limit = Math.min(50, Math.max(1, Math.floor(Number(input.limit ?? 20)) || 20));
  const job = input.job == null ? null : String(input.job);
  const dotRole = principal === 'cloud' && input.authenticatedDot === dot && typeof input.authenticatedBinding === 'string'
    ? savedRole(s, dot) : null;
  const agentRevision = dotRole && dotRole.binding === input.authenticatedBinding && dotRole.role==='workers'
    ? dotRole.revision : '';
  const controlRoot = job && agentRevision && view==='inbox' && controlAccess(s,job,actor(principal,keyId),
    forLabel,dot,input.authenticatedBinding);
  if (job !== null && !publicJob(job) && !controlRoot) return bad('invalid job');
  const worker=principal==='cloud' && member?.kind==='worker' ? member : null;
  if(member && principal==='cloud'){
    const denied=threadAccess(s, member,input.authenticatedDot,input.authenticatedBinding);
    if(denied)return denied;
    if(!worker || worker.retired_at!=null)return forbidden('agent_inactive');
    const locked=accessRefusal(s,forLabel,input.access,now);
    if(locked)return locked;
    noteThread(s,worker,input.authenticatedThread);
    if(view!=='inbox' || !job || job!==worker.job)return forbidden('agent_inactive');
  }
  const room = job === null ? null : roomOf(s, job);
  if (forLabel === ROOM_POST)
    return bad('room is not a label; read a room with your own label and view=room');
  if (agent) {
    if (job === null) return bad('job is required with an agent key');
    if (!room) return forbidden('an agent key works only in registered rooms');
    if (!inScope(agent, job)) return forbidden('this key is not enrolled in that room');
    // Without a position the inbox resumes after the last one this label confirmed, so mail that was
    // returned but never seen (a lost response, a wait that was killed) is returned again.
    if (view === 'inbox' && input.afterSeq === undefined)
      after = Number(s.sql.exec('SELECT confirmed_seq FROM presence WHERE job=? AND label=?', job, forLabel).toArray()[0]?.confirmed_seq ?? 0);
  } else if (key) {
    // A lead key reads only inside its rooms; reading across every job needs the "*" scope.
    if (job === null ? !key.rooms.includes(ALL_ROOMS) : !inScope(key, job))
      return forbidden(job === null ? 'a lead key without the "*" scope must name a job' : 'this lead key does not cover that job');
  }
  let where: string;
  let params: (string | number)[];
  let authorizedWork=false;
  let op:Row|undefined;
  let incompleteWork=false;
  const managedLocal=agent && s.sql.exec(`SELECT 1 FROM work_runs
    WHERE job=? AND assignee_kind='local_agent' AND assignee_id=? AND state NOT IN ${WORK_CLOSED_SQL} LIMIT 1`,
    job,forLabel).toArray().length;
  if (view === 'inbox') {
    // Addressed mail only: a room post (to=room) is never in an inbox, and "all" sent in a room
    // reaches only a reader who names that room's job.
    if (forLabel === 'pc') {
      where = `m.to_=? ${job !== null ? 'AND m.job=?' : ''}`;
      params = [forLabel, ...(job !== null ? [job] : [])];
    } else if (worker) {
      op=currentOperation(s, forLabel);
      const work=op && managedDot(s.sql,op);
      incompleteWork=!!work?.history_incomplete || (work===null && !!op && !!s.sql.exec(`SELECT 1 FROM work_attempts a
        JOIN work_runs r USING(run_id) WHERE a.dot_op_id=? AND r.history_incomplete=1`,op.op_id).toArray().length);
      if(work && worker.active_task_id===work.root_instruction_id && !work.history_incomplete && Number(work.deadline_at)>now){
        authorizedWork=true;
        // A replacement assignee receives the same immutable root. The current
        // op and connection, not the old address, authorize this narrow read.
        where=`m.job=? AND ((m.principal='pc' AND m.id IN (?,?))
          OR (NOT ${SUPERSEDED} AND EXISTS(SELECT 1 FROM work_materials w
            WHERE w.run_id=? AND w.message_id=m.id AND w.role='material')))`;
        params=[job!,String(work.root_instruction_id),String(work.answer_id??''),String(work.run_id)];
      }else{
        // A worker has few messages of its own and its room has many, so +job keeps the search with the former.
        where = `m.to_=? AND +m.job=? AND m.principal='pc' AND
          (m.id=? OR EXISTS(SELECT 1 FROM dot_operations o WHERE o.answer_id=m.id
            AND o.task_id=? AND o.agent_id=? AND o.kind='answer' AND o.outcome NOT IN ('withdrawn','rejected')
            AND NOT EXISTS(SELECT 1 FROM work_attempts a WHERE a.dot_op_id=o.op_id))
          OR m.kind='NOTICE' AND EXISTS(SELECT 1 FROM dot_parts p WHERE p.notice_id=m.id AND p.task_id=?)
          OR m.kind='NOTICE' AND EXISTS(SELECT 1 FROM dot_added d WHERE d.task_id=? AND d.message_id=m.id))`;
        params=[forLabel,job!,String(worker.active_task_id??''),String(worker.active_task_id??''),forLabel,String(worker.active_task_id??''),String(worker.active_task_id??'')];
      }
    } else if (principal==='cloud') {
      // Only an open control can be live, and those are few among all the Dot ever got. The + keeps the search with them.
      where = `m.id IN (SELECT control_id FROM dot_operations INDEXED BY do_pending WHERE ${OPEN_CONTROLS})
        AND +m.to_=?${job!==null ? ' AND +m.job=?' : ''} AND ${LIVE_CONTROL}`;
      params = [forLabel, ...(job!==null ? [job] : []), dot, String(input.authenticatedBinding), agentRevision];
    } else if (job !== null) {
      where = "m.to_ IN (?,'all') AND m.job=?";
      params = [forLabel, job];
    } else {
      where = "(m.to_=? OR (m.to_='all' AND NOT EXISTS(SELECT 1 FROM rooms r WHERE r.job=m.job)))";
      params = [forLabel];
    }
  } else {
    if (job === null) return bad(`view=${view} needs job`);
    if (!room) return bad(`job ${job} is not a registered room`);
    where = 'm.job=?';
    params = [job];
    if (view === 'handover') {
      where += ` AND NOT ${SUPERSEDED} AND ((m.principal='pc' AND m.kind IN ('INSTRUCTION','ANSWER'))
        OR (m.kind='DONE'
          AND NOT EXISTS(SELECT 1 FROM dot_operations so WHERE so.control_id=m.reply_to)) OR (${OPEN_QUESTION} AND NOT ${TEAM_QUESTION})
        OR ${ADDITION}
        OR (m.kind='BLOCKED' AND EXISTS(SELECT 1 FROM dot_operations o JOIN dot_takeovers t ON t.by_task_id=o.task_id
           WHERE o.result_id=m.id AND o.kind='spawn' AND o.outcome='rejected'))
        OR m.seq IN (SELECT MAX(m.seq) FROM messages m WHERE m.job=? AND m.kind='REPORT' AND NOT ${HISTORY_EXCLUDED} AND NOT ${SUPERSEDED} GROUP BY m.from_label))`;
      params.push(job);
    }
  }
  // What Madang repeats to a lead is between it and the lead.
  if(principal!=='cloud')where+=` AND NOT ${TEAM_COPY}`;
  if(managedLocal){
    // While assigned, a room-scoped key sees only this key's current
    // dispatch, selected material and its own reports. A fresh key with
    // the same label must not inherit an earlier session's assignment.
    where=`m.job=? AND NOT ${SUPERSEDED} AND EXISTS(
      SELECT 1 FROM work_runs r JOIN work_attempts a ON a.attempt_id=r.current_attempt_id
      JOIN messages d ON d.id=a.dispatch_message_id JOIN agent_keys k ON d.wake_binding='work-key:'||k.id
      WHERE r.job=m.job AND r.assignee_kind='local_agent' AND r.assignee_id=k.label AND k.id=?
        AND k.first_use=1 AND length(k.session_hash)=64 AND r.deadline_at>? AND r.history_incomplete=0
        AND r.state IN ('assigned','running','awaiting_answer','uncertain','pending_review') AND a.outcome<>'rejected'
        AND (m.id=d.id OR ${view==='inbox'?'':'m.id=r.root_instruction_id OR '}EXISTS(SELECT 1 FROM work_materials w
          WHERE w.run_id=r.run_id AND w.message_id=m.id AND w.role IN
          ${view==='inbox'?"('material')":"('material','report','attention','ack')"})))`;
    params=[job!,agent!.id,now];
  }
  // Withhold provisional worker mail from ordinary consumers until admission.
  where+=` AND NOT ${WORKER_HELD}`;
  if (view!=='room' || managedLocal) where+=` AND NOT ${HISTORY_EXCLUDED}`;
  if(!(principal==='cloud' && forLabel===dot)) {
    if(view==='inbox' && principal!=='pc') where+=` AND (${NON_CONTROL})`;
    else where+=` AND m.${PUBLIC_JOB}`;
  }
  if(principal==='local' && !managedLocal){
    // Also fence room/handover views. A saved answer or pending binding is
    // not a dispatch, even when addressed to this key's own label.
    where+=` AND NOT EXISTS(SELECT 1 FROM work_runs r WHERE r.root_instruction_id=m.id)
      AND NOT EXISTS(SELECT 1 FROM work_materials w WHERE w.message_id=m.id AND w.role<>'material')
      AND NOT EXISTS(SELECT 1 FROM work_attempts a WHERE a.result_id=m.id)
      AND COALESCE(m.wake_binding,'') NOT LIKE 'work-key:%'
      AND (m.kind<>'NOTICE' OR NOT EXISTS(SELECT 1 FROM work_runs r WHERE r.root_instruction_id=m.reply_to))`;
  }
  if(principal==='cloud' && !authorizedWork){
    where+=` AND (m.wake_binding IS NULL OR m.wake_binding=?)
      AND NOT EXISTS(SELECT 1 FROM work_materials w WHERE w.message_id=m.id AND w.role IN ('instruction','answer'))
      AND NOT EXISTS(SELECT 1 FROM work_runs r WHERE r.root_instruction_id=m.id)`;
    params.push(String(input.authenticatedBinding??''));
  }
  // A public reader advances by visibility, not by the insertion time of a still-held result.
  // Keep both halves as indexed forward scans, including the room-specific publication seek.
  const published=!managedLocal && principal!=='cloud' && (view!=='inbox' || forLabel==='pc');
  const fields=`m.seq,m.id,m.job,m.principal,m.from_label,m.to_,m.kind,m.bytes,m.supersedes,m.reply_to,m.created_at,
    m.key_id,m.sender_binding,m.sender_dot,m.delivered_at,m.wake_binding,
    (${SUPERSEDED} OR ${WORKER_WITHDRAWN}) AS superseded, EXISTS(SELECT 1 FROM rooms r WHERE r.job=m.job) AS in_room,h.message_id AS aside`;
  const historyJoin='LEFT JOIN mail_set_aside h ON h.message_id=m.id';
  const ordinary=`SELECT m.seq AS position,${fields} FROM messages m ${historyJoin} WHERE m.seq>? AND ${where}`;
  const query=published?`${ordinary} AND NOT EXISTS(SELECT 1 FROM mail_publications pub WHERE pub.message_id=m.id)
    UNION ALL SELECT pub.seq AS position,${fields} FROM mail_publications pub CROSS JOIN messages m ON m.id=pub.message_id
      ${historyJoin} WHERE pub.seq>? AND ${where}${job===null?'':' AND pub.job=?'}`:ordinary;
  const rows=s.sql.exec(`${query} ORDER BY position LIMIT ?`,after,...params,
    ...(published?[after,...params,...(job===null?[]:[job])]:[]),limit+1).toArray();
  const bodySeqs:number[]=[];
  const out: Record<string, unknown>[] = [];
  const inbox = view === 'inbox' && principal !== 'pc';
  // A position the caller passed confirms what it has. The position a parked wait rechecks with is the server's own.
  const confirmed = agent && input.afterSeq !== undefined && action !== 'recheck' ? after : 0;
  const delivered = new Map<string, number>();
  const mark: number[] = [];
  let budget = READ_BUDGET;
  let more = rows.length > limit;
  for (const r of rows.slice(0, limit)) {
    const control = inbox && principal === 'cloud' && forLabel === dot && r.to_ === forLabel && !r.superseded ?
      agentRevision ? agentArgs(s, r) : null : null;
    const work=agent && r.wake_binding==='work-key:'+agent.id ? s.sql.exec(`SELECT wr.run_id,wa.attempt_id,wa.generation,
      wr.root_instruction_id,wa.answer_id,src.kind,src.seq AS body_seq,src.bytes,src.reply_to FROM work_attempts wa
      JOIN work_runs wr ON wr.current_attempt_id=wa.attempt_id
      JOIN messages src ON src.id=COALESCE(wa.answer_id,wr.root_instruction_id)
      WHERE wa.dispatch_message_id=? AND wr.assignee_id=?`,r.id,forLabel).toArray()[0] : undefined;
    // The reference is reachable with this same scoped inbox, afterSeq and limit:1. Never embed material
    // bodies in a dispatch or rely on the old source being beyond the reader's last confirmed position.
    const materials=work?s.sql.exec(`SELECT m.id,m.seq-1 AS afterSeq FROM work_materials w
      JOIN messages m ON m.id=w.message_id WHERE w.run_id=? AND w.role='material' AND m.job=?
        AND NOT ${SUPERSEDED} AND NOT ${HISTORY_EXCLUDED} AND NOT ${WORKER_HELD} AND NOT ${WORKER_WITHDRAWN}
      ORDER BY m.seq`,work.run_id,job).toArray().map(m=>({id:String(m.id),afterSeq:Number(m.afterSeq)})):[];
    if(work){
      r.kind=work.kind;
      r.reply_to=work.reply_to;
    }
    const cost = Number(work?.bytes??r.bytes) + (work?640:400) + (control ? bytesOf(JSON.stringify(control)) : 0)
      + (materials.length?bytesOf(JSON.stringify(materials)):0);
    if (out.length > 0 && cost > budget) {
      more = true;
      break;
    }
    budget -= cost;
    bodySeqs.push(Number(work?.body_seq??r.seq));
    if (inbox && Number(r.in_room) === 1) delivered.set(String(r.job), Number(r.position));
    if (inbox && r.to_ === forLabel && singleAgent(forLabel) && r.delivered_at === null) {
      mark.push(Number(r.seq));
      r.delivered_at = now;
    }
    out.push({
      seq: Number(r.position),
      id: r.id,
      job: r.job,
      principal: r.principal,
      from: r.from_label,
      to: r.to_,
      ...(singleAgent(String(r.to_)) ? { deliveredAt: iso(r.delivered_at) } : {}),
      kind: r.kind,
      ...(Number(r.in_room) === 1 || control ? { provenance: provenance(r.principal, r.kind) } : {}),
      ...(r.key_id !== null ? { keyId: r.key_id } : {}),
      ...(principal==='pc' && r.principal==='cloud' ? {connectionId:r.sender_binding,senderDot:r.sender_dot} : {}),
      ...(principal==='pc' && passedOn(s.sql,r.reply_to??r.id)),
      ...(worker && op && r.kind==='NOTICE' && r.to_===forLabel && readAddition(s,op,r.id as string)),
      ...control, ...(r.aside && {disposition:'historical'}),
      ...(work && {managedWork:{runId:work.run_id,attemptId:work.attempt_id,attemptNo:Number(work.generation),
        rootInstructionId:work.root_instruction_id,answerId:work.answer_id,replyTo:work.root_instruction_id,
        clientRequestIdSuffix:'-'+work.attempt_id,...(materials.length>0&&{materials})}}),
      supersedes: r.supersedes,
      replyTo: r.reply_to,
      superseded: Number(r.superseded) === 1,
      ...(principal==='pc' && !r.superseded && ['QUESTION','BLOCKED'].includes(String(r.kind)) && settled(s,r) && {settled:true}),
      at: new Date(Number(r.created_at)).toISOString(),
    });
  }
  // One indexed body fetch, only for admitted rows. A projected dispatch may use its original answer's body.
  if(bodySeqs.length){
    const bodies=new Map(s.sql.exec('SELECT seq,body FROM messages WHERE seq IN (SELECT value FROM json_each(?))',
      JSON.stringify(bodySeqs)).toArray().map(r=>[Number(r.seq),r.body]));
    for(let i=0;i<out.length;i++)out[i].body=bodies.get(bodySeqs[i]);
  }
  if (mark.length) s.sql.exec(`UPDATE messages SET delivered_at=? WHERE seq IN (${mark.map(() => '?').join(',')}) AND delivered_at IS NULL`, now, ...mark);
  if (inbox && room && room.state !== 'archived' && action !== 'recheck' && !delivered.size) delivered.set(room.job, 0);
  for (const [roomJob, seq] of delivered) {
    // A parked wait was counted on entry. An unscoped wait first names a room when it returns mail.
    if (action === 'recheck' && job !== null) {
      const updated = heartbeat(s.sql, () => s.sql.exec('UPDATE presence SET delivered_seq=MAX(delivered_seq,?) WHERE job=? AND label=?', seq, roomJob, forLabel));
      if (updated.rowsWritten) continue;
    }
    noteContact(s, roomJob, forLabel, principal, key?.id ?? null, now, action === 'read' ? 'read' : 'wait', seq, confirmed, action !== 'read' && input.busy === true);
  }
  if (inbox) for (const roomJob of delivered.keys()) keepFinishMark(s, roomJob, forLabel, now);
  const watermark = Number(s.get('min_seq_kept') ?? '0');
  const gap = after > 0 && watermark > 0 && after < watermark - 1;
  const nextSeq = out.length ? Number(out[out.length - 1].seq) : after;
  if (out.length) s.audit(principal, 'read', { for: forLabel, job, n: out.length, nextSeq, ...(view === 'inbox' ? {} : { view }), ...(key ? { keyId: key.id } : {}) }, 'ok');
  else {
    const hourKey = `empty_reads:${new Date().toISOString().slice(0, 13)}`;
    s.note(hourKey, Number(s.get(hourKey) ?? '0') + 1);
  }
  // incomplete: the global archive or the emergency prune removed part of this room's history.
  const roomFields = view !== 'inbox' && room ? { incomplete: room.lostUpTo !== null, ...(room.continues ? { continues: room.continues } : {}) } : {};
  return { ok: { messages: out, nextSeq, more, gap, ...(view === 'inbox' ? {} : { view }), ...roomFields,
    ...(incompleteWork && {incomplete:true}) } };
}
