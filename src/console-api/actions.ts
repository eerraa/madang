import { startTurn } from './agent';
import { Problem, cancelTasks, check, nativeMode } from './policy';
import { WORK_CLOSED_SQL } from '../storage/work-schema';
import { workInput } from '../work/input';
import { managedReference } from '../work/store';
import { z } from 'zod';
import { DAY } from './context';
import { workerDot } from './dot-workers';
import { history } from './messages';
import type { RoomPage } from './room-context';
import { action, ok, outcomeStatus, parse } from './schemas';

type Action = z.infer<typeof action>;
const receiptOf = ({ one, job }: RoomPage, id: string) => one('SELECT * FROM console_receipts WHERE job=? AND id=?', job, id);
export function oldReceipt(r: RoomPage, id: string) {
  const found = receiptOf(r, id);
  check(found, 'No receipt', 404);
  return ok({ receipt: JSON.parse(String(found.receipt)) });
}

// The same for managed work, whose state the page never changes directly.
function managedChange(r: RoomPage, a: Action, relatedId: string, now: number, wake: (runId: string) => void) {
  const { sql, hooks, rows, digest, actor, viewOnly, grants, job, permission, blocked } = r;
  const { op, targetIds } = a;
  check(!viewOnly,'device_access',403);
  check(!targetIds.length && !a.selections?.length && ['answer','resume','accept','fork','withdraw'].includes(op),
    'managed_work_required');
  const candidates=rows(`SELECT r.*,w.result_id FROM work_runs r JOIN work_attempts w
    ON w.attempt_id=r.current_attempt_id WHERE r.job=? AND (? IS NULL OR r.run_id=?)
    AND r.state NOT IN ${WORK_CLOSED_SQL} AND ? IN
      (r.root_instruction_id,r.latest_attention_message_id,w.result_id,w.dispatch_message_id)`,
    job,a.work?.runId??null,a.work?.runId??null,relatedId);
  check(candidates.length===1,'ambiguous_or_stale_work');
  const run=candidates[0],runId=String(run.run_id);
  check(run.assignee_kind!=='local_agent','device_access',403);
  const base={job,request:a.requestId,runId};
  const extra=a.work;
  check(run.assignee_kind!=='console_pc' || op==='accept' || op==='withdraw' || a.permission===permission,'policy_changed');
  if(op==='resume' || op==='fork'){
    check(!blocked(workerDot(r,job,String(run.assignee_id))??String(run.assignee_id)),
      'target_unavailable',403);
    check(!a.body.trim(),'managed_instruction_is_immutable',400);
  }
  if(op==='accept')check(run.result_id===relatedId && !a.body,'stale_result');
  if(op==='withdraw')check(!a.body,'unexpected_body',400);
  const command=parse(workInput,op==='fork'?{
    action:'work-assign',job,request:a.requestId,relationKind:'fork',parentRunId:runId,
    assigneeKind:run.assignee_kind,assigneeId:run.assignee_id,readOnly:!!run.read_only,
    deadlineAt:run.deadline_at,maxExternalRuns:run.max_external_runs,
  }:op==='answer'?{...base,action:'work-answer',replyTo:relatedId,body:a.body}:
    op==='resume'?{...base,action:'work-resume',mode:extra?.mode??'confirmed',
      expectedPrevAttemptId:extra?.expectedPrevAttemptId,reason:extra?.reason,answerId:extra?.answerId,
      acknowledgeDuplicateRisk:extra?.acknowledgeDuplicateRisk,queryId:extra?.queryId}:
    op==='accept'?{...base,action:'work-accept',resultId:relatedId,attemptId:run.current_attempt_id,
      confirmIndependentEvidence:extra?.confirmIndependentEvidence,queryId:extra?.queryId,
      submissionId:extra?.submissionId,snapshotHash:extra?.snapshotHash}:
    {...base,action:'work-withdraw'});
  const changed=hooks.managedAction(command,digest,grants);
  if('error' in changed)throw new Problem(outcomeStatus(changed.error.code),changed.error.message);
  const work=changed.ok;
  if(work.state==='assigned' && !work.replayed)wake(String(work.runId));
  const sent=[work.answerId??work.dispatchMessageId].filter(Boolean);
  const receipt={requestId:a.requestId,job,op,sent,work,at:now};
  sql.exec('INSERT INTO console_receipts(id,job,actor,digest,receipt,at) VALUES(?,?,?,?,?,?)',a.requestId,job,actor,digest,JSON.stringify(receipt),now);
  hooks.audit('console-action',{job,op,actor,runId,relatedId});
  return ok({receipt});
}

function apply(r: RoomPage, a: Action, wake: (runId: string) => void) {
  const { sql, dots, hooks, one, revision, active, profile, digest, send, policy, session, actor, grants, job, catalog, permission, blocked, workerDots, approverOnly, open } = r;
  const previous = receiptOf(r, a.requestId);
  if (previous) {
    check(previous.digest === digest, '요청 번호가 이미 사용되었습니다.');
    return ok({ receipt: JSON.parse(String(previous.receipt)) });
  }
  check(!one('SELECT 1 FROM console_receipts WHERE id=?', a.requestId), 'Request ID conflict');
  check(a.expectedRevision === revision(job), '방 기록이 변경되었습니다.');
  const now = Date.now();
  const expires = now + DAY;
  const { op, targetIds, relatedId } = a;
  if (relatedId && managedReference(sql,relatedId)) return managedChange(r, a, relatedId, now, wake);
  check(!a.work,'unexpected_work',400);
  const related = relatedId ? history(r, relatedId)[0] : undefined;
  check(op !== 'answer' || !approverOnly.has(String(related?.from)), 'device_access', 403);
  if (op === 'send' || op === 'note') check(!relatedId, 'Unexpected relation', 400);
  else check(related?.actions.includes(op), '이미 처리됐거나 유효하지 않은 대상입니다.');
  const ids = new Set(targetIds);
  const choices = new Map(a.selections?.map(s => [s.target, s]));
  check(!choices.size || ((op === 'send' || op === 'replace') && choices.size === a.selections?.length &&
    [...choices.keys()].every(id => (op === 'send' ? ids.has(id) : id === related?.to) && profile(job, id)?.provider_id)),
    '모델을 선택할 대상을 확인하세요.', 400);
  check(op === 'send' ? ids.size > 0 && ids.size === targetIds.length : ids.size === 0, '대상을 확인하세요.', 400);
  check(op === 'accept' || op === 'withdraw' ? a.body === '' : a.body.trim().length > 0, '내용을 확인하세요.', 400);
  const sent: string[] = [];
  if (op === 'accept') {
    sql.exec('UPDATE console_tasks SET accepted=? WHERE id=?', relatedId!, related!.replyTo);
  } else if (op === 'note') {
    sent.push(send({ job, to: 'room', kind: 'REPORT', body: a.body }));
  } else if (op === 'answer' && open.get(relatedId!)?.mail) {
    sent.push(send({ job, to: related!.from, kind: 'ANSWER', body: a.body, replyTo: relatedId }));
  } else {
    if (related) ids.add(String(op === 'answer' ? related.from : related.to));
    if (op !== 'withdraw') for (const id of ids) {
      check(!blocked(workerDots.get(id)??id), '대상 연결을 확인하세요.');
      // The Dot takes no work itself. Work goes to a worker.
      check(!dots.includes(id), 'dot_takes_no_work', 403);
    }
    for (const to of ids) {
      const workerDot=workerDots.get(to);
      if(op==='answer' && workerDot){
        check(session.access!=='read' && active(workerDot) && hooks.dotRole(workerDot)==='workers','대상 연결을 확인하세요.',403);
        const result=hooks.dotWorkerAnswer(job,to,a.body,relatedId!,digest,grants,expires);
        check('ok' in result,'error' in result?result.error.message:'worker_answer_invalid');
        sent.push(result.ok);
        continue;
      }
      const kind = op === 'answer' || op === 'resume' ? 'ANSWER' : op === 'withdraw' ? 'NOTICE' : 'INSTRUCTION';
      if (op !== 'withdraw') {
        check(!!profile(job, to), '대상 연결을 확인하세요.');
        check(a.permission === permission, 'policy_changed');
      }
      if (op === 'replace' || op === 'withdraw')
        cancelTasks(sql, now, {instruction:relatedId!,started:!!catalog});
      const text =
        op === 'withdraw'
          ? 'Withdrawn by the owner. Stop at a safe boundary.'
          : a.body;
      const id = send({
        job,
        to,
        kind,
        body: text,
        replyTo: kind === 'ANSWER' ? relatedId : null,
        supersedes: op === 'withdraw' || op === 'replace' ? relatedId : null,
      });
      sent.push(id);
      if (op === 'withdraw') continue;
      const instruction = op === 'answer' ? related!.replyTo : op === 'resume' ? relatedId! : id;
      if (op === 'resume') sql.exec('UPDATE console_tasks SET accepted=NULL WHERE id=?', instruction);
      const readOnly = session.access === 'read';
      if (nativeMode(permission) && !readOnly) check(session.access === 'approve' && session.hash, 'device_access', 403);
      if (op === 'fork') sql.exec('INSERT INTO console_branches(id,source) VALUES(?,?)',id,relatedId!);
      const first = kind === 'ANSWER' ? String(instruction) : null;
      startTurn(sql, policy, catalog, { job, to, id, digest, instruction: String(instruction), now, expires,
        providerId: profile(job, to).provider_id, choice: choices.get(to), base: op === 'replace' || op === 'fork' ? relatedId! : first,
        source: op === 'fork' ? relatedId! : first, resume: op === 'resume', readOnly });
    }
  }
  const receipt = { requestId: a.requestId, job, op, sent, at: now };
  sql.exec(
    'INSERT INTO console_receipts(id,job,actor,digest,receipt,at) VALUES(?,?,?,?,?,?)',
    a.requestId,
    job,
    actor,
    digest,
    JSON.stringify(receipt),
    now,
  );
  hooks.audit('console-action', { ...receipt, relatedId, actor });
  return ok({ receipt });
}

/** What the owner says or decides in a room. The same request again gets the same receipt. */
export async function ownerAction(r: RoomPage, a: Action) {
  let dispatched: string | undefined;
  const result = r.storage.transactionSync(() => apply(r, a, runId => { dispatched = runId; }));
  if (dispatched) await r.hooks.wakeWork(dispatched);
  else await r.hooks.arm();
  return result;
}
