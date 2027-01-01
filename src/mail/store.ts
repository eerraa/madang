import type {MailService} from '../mailbox';
import {emergencyPrune} from '../rooms/archive';
import {keepInbox} from '../console-api/state.mts';
import {accessRefusal} from '../dot/access';
import {noteThread} from '../dot/activity.mts';
import {agentRow,currentOperation} from '../dot/agents';
import {LABEL} from '../dot/labels.mts';
import {confirming,addedMeanwhile} from '../dot/look';
import {cloudRevoked,savedRole} from '../dot/roles';
import {noteWord} from '../dot/silent';
import {DOT_AGENT_ID} from '../dot/workers.mts';
import {labelReserved} from '../access/keys';
import {actor,CONTROL_PREFIX,channel} from './channel';
import {bytesOf,conflict,MAX_BODY,forbidden,SENDS_PER_HOUR,KINDS,NEXT_MESSAGE_ID,Principal,wrongDot,BYTES_PER_DAY,STORE_CAP,AgentChange,ROOM_POST,inScope,Outcome,bad,PC_ONLY_KINDS, type Row} from './core';
import {SUPERSEDED} from './evidence';
import {threadAccess,cloudLabel,controlAccess,CLOUD_LABEL,publicJob,cloudRole,callerKey,DOT_WAKES_ONLY,DOT_TAKES_NO_WORK,CLOUD_ROOM_POST} from './policy';
import {addStoredBytes,sentBy,noteSent} from './usage';
import {consumeCloudSlot,cloudSlot,fitsCloudQuota} from '../work/quota';
import {sortOutAgain} from '../rooms/open-work';
import {recipientFields,noteContact} from '../rooms/presence';
import {roomOf} from '../rooms/rooms';
import {localWorkReply} from '../work/delivery';
import {managedReference} from '../work/store';

/** What the mail of a Dot or of one of its workers does to the control or the task it is about (dot/reply.ts). */
type AgentReply = (s: MailService, input: Record<string, unknown>, agent: Row | null, operation: Row | undefined, now: number) => Outcome<AgentChange>;

// An empty reference is no reference, both in storage and when recognizing a repeated send.
const messageRef = (v: unknown) => v == null || v === '' ? null : String(v);

/** What makes two sends with one request ID the same send. */
export function mailIdentityFields(input: Record<string, unknown>) {
  return {
    kind: String(input.kind ?? ''), to: String(input.to ?? ''), job: String(input.job ?? ''), body: input.body,
    supersedes: messageRef(input.supersedes), replyTo: messageRef(input.replyTo),
  };
}

// The console commits all recipients, delivery records and receipt in one synchronous transaction.
export function storeMessage(s: MailService, principal: Principal, input: Record<string, unknown>, keyId: string | undefined,
  dot: string, before: string | undefined, hash: string, reply?: AgentReply): Outcome<Record<string, unknown>> {
  const { kind, to, job, body, supersedes, replyTo } = mailIdentityFields(input);
  const now = Date.now();
  const senderBinding = principal === 'cloud' && typeof input.authenticatedBinding === 'string' ? input.authenticatedBinding : null;
  const senderDot = principal === 'cloud' && typeof input.authenticatedDot === 'string' ? input.authenticatedDot : null;
  if (principal === 'cloud' && (!senderBinding || senderDot !== dot)) return forbidden('thread_connection_mismatch');
  if (principal === 'cloud' && (cloudRevoked(s) || before !== s.versions.get(dot))) return forbidden('cloud access revoked by owner');
  // Checked before the idempotent retry: a Dot that does not receive work sends nothing, not even a retry.
  if (principal === 'cloud') {
    const denied = cloudRole(s, dot, senderBinding);
    if (denied) return denied;
  }
  const ck = callerKey(s, principal, keyId);
  if ('error' in ck) return ck;
  const key = ck.key;
  const agent = key?.kind === 'agent' ? key : null;
  if (agent && input.fromLabel != null && String(input.fromLabel) !== agent.label) return forbidden(`this key sends as ${agent.label}`);
  const fromLabel = agent ? agent.label : String(input.fromLabel ?? (principal === 'cloud' ? dot : 'pc'));
  const {done: crid, seen: seenAddition} = principal === 'cloud' && kind === 'DONE' && DOT_AGENT_ID.test(fromLabel)
    ? confirming(String(input.clientRequestId ?? '')) : {done: String(input.clientRequestId ?? ''), seen: undefined};
  if (principal === 'cloud' && s.dots.includes(fromLabel) && fromLabel !== dot) return wrongDot(dot);
  // A Dot speaks as its own label or as one of its workers, never as a label it chose, and never into the room history.
  if (principal === 'cloud' && !cloudLabel(dot, fromLabel)) return forbidden(CLOUD_LABEL);
  if (principal === 'cloud' && to === ROOM_POST) return forbidden(CLOUD_ROOM_POST);
  if (!(KINDS as readonly string[]).includes(kind)) return bad(`kind must be one of ${KINDS.join(', ')}`);
  if (principal !== 'pc' && PC_ONLY_KINDS.has(kind)) return forbidden(`${kind} can only be sent by the PC`);
  if (!LABEL.test(to)) return bad('to must be pc, a Dot label, all or an agentId (letters, digits, _ . -)');
  if (principal !== 'pc' && to === 'all') return forbidden('only the PC can send to all');
  const operation=replyTo && principal==='cloud' ?
    s.sql.exec('SELECT * FROM dot_operations WHERE control_id=?',replyTo).toArray()[0]:undefined;
  const control = !publicJob(job) ? controlAccess(s,job,actor(principal,keyId),fromLabel,dot,senderBinding) : null;
  if (!publicJob(job) && (!operation || channel(job,false)!=='agent-control' ||
      operation.root_id!==job.slice(CONTROL_PREFIX.length) || savedRole(s, dot)?.binding!==senderBinding))
    // A control that was taken back is linked to nothing any more: the Dot answers it too late.
    return control && !operation && fromLabel===dot ? conflict('agent_control_inactive') : bad('invalid job');
  if (!LABEL.test(fromLabel)) return bad('fromLabel must be 1-64 chars: letters, digits, _ . -');
  if (principal === 'cloud' && fromLabel === 'pc') return forbidden('fromLabel pc is reserved');
  if (typeof body !== 'string' || body.length === 0) return bad('body must be a non-empty string');
  const size = bytesOf(body);
  if (size > MAX_BODY) return bad(`body exceeds ${MAX_BODY} bytes`);
  if (crid.length < 1 || crid.length > 128) return bad('clientRequestId must be 1-128 chars');

  const room = roomOf(s, job);
  if (!room && s.sql.exec('SELECT 1 FROM deleted_jobs WHERE job=?',job).toArray().length)
    return conflict('This room was deleted.');
  if (agent && !room) return forbidden('an agent key works only in registered rooms');
  if (key && !inScope(key, job)) return forbidden(agent ? 'this key is not enrolled in that room' : 'this lead key does not cover that job');
  // Idempotent retry next: a send that was accepted answers the same way again, before any limit and
  // before rules that came later (a closed room, a label reserved since).
  // The key's scope is checked first, so a key learns nothing about a job it no longer covers.
  const prev = s.sql
    .exec(
      'SELECT seq,id,body_hash,sender_binding,sender_dot FROM messages WHERE principal=? AND from_label=? AND client_request_id=?',
      principal,
      fromLabel,
      crid,
    )
    .toArray()[0];
  if (prev) {
    if (principal === 'cloud' && (prev.sender_binding !== senderBinding || prev.sender_dot !== senderDot))
      return forbidden('thread_connection_mismatch');
    // The hash covers the job, so an id used in another job is a conflict, never that message's result.
    if (prev.body_hash !== hash)
      return conflict('clientRequestId already used with different content');
    // What came with the first answer goes only to the worker that is still at that task.
    const worker = principal === 'cloud' && kind === 'REPORT' && DOT_AGENT_ID.test(fromLabel) ? agentRow(s, fromLabel) : null;
    const op = worker?.state === 'busy' && worker.active_task_id === replyTo && !threadAccess(s, worker, senderDot, senderBinding) &&
      !accessRefusal(s, fromLabel, input.access, now) ? currentOperation(s, fromLabel) : undefined;
    return { ok: { seq: Number(prev.seq), id: String(prev.id), duplicate: true, ...recipientFields(s, room, to),
      ...(op?.task_id === replyTo && op?.result_id == null && op && addedMeanwhile(s, op, String(prev.id), now)) } };
  }
  // The Dot is told nothing but controls, and those only Madang writes.
  if (s.dots.includes(to)) return forbidden(DOT_TAKES_NO_WORK);
  if (principal === 'cloud' && fromLabel === dot && !operation) return forbidden(DOT_WAKES_ONLY);
  if(!publicJob(job) && !control)return forbidden('agent_inactive');
  if (fromLabel === ROOM_POST) return bad('fromLabel room is reserved');
  const member=DOT_AGENT_ID.test(fromLabel) ? agentRow(s, fromLabel) : null;
  if (member && principal === 'cloud') {
    const locked = threadAccess(s, member,senderDot,senderBinding) ?? accessRefusal(s,fromLabel,input.access,now);
    if (locked) return locked;
    noteThread(s,member,input.authenticatedThread);
  }
  if(supersedes && managedReference(s.sql,supersedes))return forbidden('managed_work_required');
  const managed=!member && !operation ? localWorkReply(s,principal,keyId,fromLabel,job,kind,to,replyTo,crid,input.strictDone,now) : undefined;
  if(managed && 'error' in managed)return managed;
  if(managed && supersedes)return forbidden('managed_work_required');
  if((DOT_AGENT_ID.test(fromLabel) && (!member || principal!=='cloud' || member.state==='retired')) || DOT_AGENT_ID.test(to) ||
      supersedes && s.sql.exec(`SELECT 1 FROM dot_operations WHERE ? IN (task_id,answer_id,control_id,claim_id,report_id,result_id)`,supersedes).toArray().length ||
      replyTo && !managed && !operation && !member && s.sql.exec(`SELECT 1 FROM dot_operations WHERE
        control_id=? OR task_id=? OR (result_id=? AND ?='ANSWER')`,replyTo,replyTo,replyTo,kind).toArray().length)
    return forbidden('agent_reply_invalid');
  if (principal !== 'local' && !member && labelReserved(s, fromLabel)) return forbidden('that label belongs to a local agent key');
  if (to === ROOM_POST) {
    if (!room) return bad('to=room needs a job the PC registered as a room');
    if (PC_ONLY_KINDS.has(kind)) return bad(`${kind} needs a named recipient, not room`);
  }
  if (room && room.state !== 'open') return forbidden(`this room is ${room.state}`);
  // A worker is told by agentReply what its mail has to name.
  if (room && replyTo && !(member && principal === 'cloud')) {
    const named = s.sql.exec('SELECT principal,from_label,kind FROM messages WHERE id=? AND job=?', replyTo, job).toArray()[0];
    if (!named) return bad('replyTo must name a message in this room');
    // Sent to somebody else, it would settle the question while the asker goes on waiting.
    if (kind === 'ANSWER' && named.principal !== 'pc' && ['QUESTION', 'BLOCKED'].includes(String(named.kind)) && ![named.from_label, 'all'].includes(to))
      return bad(`${replyTo} was asked by ${named.from_label}: send the answer to that label or to all`);
  }

  const change:Outcome<AgentChange> = operation || member || input.agentResult!=null
    ? !reply ? forbidden('agent_reply_invalid') : reply(s, {...input,fromLabel,clientRequestId:crid,seenAddition},member,operation,now) : managed??{ok:{}};
  if ('error' in change) return change;
  const effect = change.ok;
  // Most references have no history marker. Look for that first; do not fetch their mail again just to find out.
  const historical = (id:string|null) => id && s.sql.exec(
    'SELECT 1 FROM mail_set_aside h CROSS JOIN messages m ON m.id=h.message_id WHERE h.message_id=? AND m.job=?',id,job).toArray().length;
  if (historical(replyTo) || historical(supersedes)) return conflict('historical_message');
  if (input.strictDone === true && (kind !== 'DONE' || (!room && !operation) || !replyTo || !s.sql.exec(
    `SELECT 1 FROM messages m WHERE m.job=? AND m.id=? AND m.principal='pc' AND m.kind='INSTRUCTION'
      AND (m.to_ IN (?, 'all') OR EXISTS(SELECT 1 FROM work_runs wr JOIN work_attempts wa ON wa.attempt_id=wr.current_attempt_id
        WHERE wr.root_instruction_id=m.id AND wr.assignee_id=? AND wa.dispatch_message_id IS NOT NULL))
      AND NOT ${SUPERSEDED}`, job, replyTo, fromLabel,fromLabel,
  ).toArray().length)) return bad('strictDone requires DONE linked to a current instruction for this sender');
  if (effect.stored === false) return { ok: effect.answer! };
  const saved = { kind, crid, strict: typeof input.strictDone === 'boolean' ? Number(input.strictDone) : null, ...effect.as };

  const { hour: hourCount, bytes: dayBytes } = sentBy(s.sql, now, principal, fromLabel);
  const totalSize = size;
  if (hourCount + 1 > SENDS_PER_HOUR) return { error: { code: -32029, message: 'send rate limit reached (per hour)' } };
  // Leave room for a terminal reply even on a chatty device.
  if (principal === 'local' && kind === 'REPORT' && key &&
      (hourCount + 2 > SENDS_PER_HOUR || dayBytes + totalSize + MAX_BODY > BYTES_PER_DAY) &&
      s.sql.exec("SELECT 1 FROM agent_keys WHERE id=? AND hash='device-only'",key.id).toArray().length)
    return {error:{code:-32029,message:'quota_reserved_for_critical'}};
  if (dayBytes + totalSize > BYTES_PER_DAY) return { error: { code: -32029, message: 'daily byte limit reached' } };
  const slot=principal==='cloud' && (saved.kind!=='REPORT' || operation)?cloudSlot(saved.kind,operation,member):null;
  if(principal==='cloud' && !fitsCloudQuota(s.sql,hourCount,dayBytes,totalSize,slot))
    return {error:{code:-32029,message:'quota_reserved_for_critical'}};

  if (supersedes) {
    const target = s.sql
      .exec(
        "SELECT sender_binding,sender_dot FROM messages WHERE id=? AND principal=? AND job=? AND to_=? AND (principal='pc' OR from_label=?)",
        supersedes, principal, job, to, fromLabel,
      )
      .toArray()[0];
    if (!target) return forbidden('supersedes must name your own message with the same job and recipient');
    if (principal === 'cloud' && (target.sender_binding !== senderBinding || target.sender_dot !== senderDot))
      return forbidden('thread_connection_mismatch');
  }
  let seq = 0;
  let id = '';
  // Preserve only the Console's two inbox SELECTs across an unsuperseding REPORT insert and its accounting.
  // A managed report may also change other tables in effect.commit: those writes invalidate the cache normally.
  const passive = saved.kind === 'REPORT' && !supersedes;
  const record = <T>(fn:()=>T) => passive ? keepInbox(s.sql,fn) : fn();
  const stored=s.ctx.storage.transactionSync(() => {
    if(Number(s.get('total_bytes')??0)+totalSize>STORE_CAP && !emergencyPrune(s, totalSize,upTo=>{
      if((replyTo || supersedes) && s.sql.exec('SELECT 1 FROM messages WHERE job=? AND id IN (?,?) AND seq<=? LIMIT 1',
        job,replyTo,supersedes,upTo).toArray().length)return false;
      // Managed actions need complete room history as well as their explicit link. For a control the task lives in its public room.
      if(managed || effect.binding){
        const named=String(operation?.job??job), room=roomOf(s, named);
        // Unrelated old controls can share the private mailbox; only this control's link and its public room are dependencies.
        if(room && (room.lostUpTo!=null || s.sql.exec('SELECT 1 FROM messages WHERE job=? AND seq<=? LIMIT 1',named,upTo).toArray().length))return false;
      }
      return true;
    }))return false;
    const r = record(() => s.sql
      .exec(
        `INSERT INTO messages(id,job,principal,from_label,to_,kind,body,supersedes,reply_to,client_request_id,body_hash,bytes,created_at,key_id,sender_binding,wake_binding,sender_dot,strict_done)
         VALUES(${NEXT_MESSAGE_ID},?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING seq,id`,
        job,
        principal,
        fromLabel,
        to,
        saved.kind,
        body,
        supersedes,
        replyTo,
        saved.crid,
        hash,
        size,
        now,
        key?.id ?? null,
        senderBinding,
        effect.binding ?? null,
        senderDot,
        saved.strict,
      )
      .toArray()[0]);
    seq = Number(r.seq);
    id = `m${seq}`;
    if (r.id !== id) throw new Error('Unexpected mail sequence');
    record(() => noteSent(s.sql, principal, fromLabel, now, size));
    if (supersedes) sortOutAgain(s.sql, job, supersedes);
    effect.commit?.(id);
    if(slot)consumeCloudSlot(s.sql,slot,operation,member);
    if(principal==='cloud')noteWord(s,dot,fromLabel,now);
    if (room && fromLabel !== 'pc') noteContact(s, job, fromLabel, principal, key?.id ?? null, now, 'send');
    record(() => addStoredBytes(s.sql, totalSize));
    s.audit(principal, 'send', { id, job, kind: saved.kind, to, from: fromLabel, ...(key ? { keyId: key.id } : {}) }, 'ok');
    return true;
  });
  if(!stored)return conflict('incomplete_history');
  for (const w of s.waiters) {
    const reaches = to === 'all' ? !w.targets.includes('pc') && (!room || w.job === job) : w.targets.includes(to);
    if (reaches && (w.job === null || w.job === job)) w.wake();
  }
  return { ok: effect.answer ?? { seq, id, duplicate: false, ...recipientFields(s, room, to), ...effect.reply?.() } };
}
