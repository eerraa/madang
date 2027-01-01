import { checks } from '../dot/chain';
import { passedOn } from '../dot/look';
import { DOT_WORKER_ID } from '../dot/workers.mts';
import type { Row } from '../mail/core';
import { ADDITION, AGENT_CONTROL, CURRENT_OPERATION, FINISHED_BY, TEAM_COPY, historyAllows } from '../mail/evidence';
import { UNRUN_TASKS } from '../storage/console-schema';
import { workClosed } from '../storage/work-schema';
import { DAY } from './context';
import { failedStarts, resultStatus } from './inbox';
import type { RoomPage } from './room-context';

// One message as the page shows it: how far it is and what the owner may do with it. runs: the managed work it belongs to.
function messageView(r: RoomPage, m: Row, runs: Row[] | undefined) {
  const { sql, session, viewOnly, catalog, blocked, workerDots, approverOnly, open, asking, pageProfile } = r;
  const actions: string[] = [];
  const handoff=m.kind==='INSTRUCTION'?passedOn(sql,String(m.id)):undefined;
  let state = '';
  if (m.phase) {
    if (m.replacement) state = m.replacement === 'NOTICE' ? 'withdrawn' : 'superseded';
    else if (m.accepted && m.accepted === m.done) state = 'accepted';
    else if (m.done) state = 'done';
    else {
      state = String(m.phase);
      if (['queued','claimed','pc_wait'].includes(state) && Number(m.expires) <= Date.now()) state = 'expired';
      if (state === 'sent')
        state = m.delivered_at
          ? 'delivered'
          : m.delivery === 'delivered'
            ? 'webhook'
            : String(m.delivery ?? state);
      if (m.kind === 'INSTRUCTION' && state !== 'cancelled') {
        if (!blocked(String(m.to))) actions.push('replace');
        actions.push('withdraw');
      }
    }
    if (m.done && m.kind === 'INSTRUCTION' && !m.replacement && m.phase === 'DONE' && catalog) {
      const binding = pageProfile(String(m.to));
      if (binding && !blocked(String(m.to))) {
        actions.push('resume');
        if (catalog.providers.find(p => p.id === binding.provider_id)?.fork) actions.push('fork');
      }
    }
  } else if (m.dotOpOutcome) {
    const outcome=String(m.dotOpOutcome);
    const attention=m.dotActiveTask===m.id ? m.dotAttention : null;
    if (m.replacement) state=m.replacement==='NOTICE'?'withdrawn':'superseded';
    else if (handoff?.deliveryConflict) state='uncertain';
    else if (['done','failed','rejected'].includes(outcome)) state=outcome;
    else if (outcome==='retired'||m.dotAgentRetired!=null) state='cancelled';
    else if (outcome==='uncertain'||attention==='uncertain') state='uncertain';
    else if ((attention==='question'||attention==='blocked') && open.has(m.dotAsked)) state=attention;
    else state=outcome==='claimed'?'sent':outcome==='queued'?'queued':'started';
  } else if (m.kind==='INSTRUCTION' && m.principal==='pc' && !m.dotControl && !runs && !/^(?:all|room)$|^dw[0-9a-f]{24}$/.test(String(m.to))) {
    // Told by mail alone: how far it is shows from the agent's own reading and its DONE.
    state = m.replacement ? m.replacement === 'NOTICE' ? 'withdrawn' : 'superseded' : m.finished ? 'done' :
      asking.has(m.id) ? 'question' : m.delivered_at ? 'delivered' : 'unread';
    if (!viewOnly && session.access !== 'read' && ['question','delivered','unread'].includes(state)) actions.push('withdraw');
  }
  if (open.get(m.id)?.mail ? !viewOnly && session.access !== 'read' : open.has(m.id) && !approverOnly.has(String(m.from)) &&
    !blocked(workerDots.get(String(m.from))??String(m.from))) actions.push('answer');
  if (m.resultStatus === 'accepted') state = 'accepted';
  else if (m.resultStatus === 'pending') actions.push('accept');
  const current=runs?.filter(r=>!workClosed(r.state));
  const work=current?.length===1?current[0]:runs?.length===1?runs[0]:undefined;
  if(runs){
    actions.length=0;
    if(work?.root_instruction_id===m.id && work.state==='withdrawn')state='withdrawn';
    if(!viewOnly && work && current?.length===1 && work.assignee_kind!=='local_agent'){
      if(work.root_instruction_id===m.id)actions.push('withdraw');
      if(!work.history_incomplete && work.state==='awaiting_answer' && !work.pending_answer_id &&
        work.latest_attention_message_id===m.id)actions.push('answer');
      if(m.resultStatus==='pending' && !work.event_gap && !work.event_conflict && !work.grant_ref &&
        work.result_format==='text' && ['dot_binding','verified_local'].includes(String(work.attribution)))actions.push('accept');
    }
  }
  if (m.aside) actions.length=0;
  // The Dot's plain summary explains a failed, refused or uncertain control.
  const reason=handoff?.deliveryConflict?.reason??m.dotReport;
  const dotReport = ['failed','rejected','uncertain'].includes(state) && typeof reason === 'string'
    ? Array.from(reason.trim()).slice(0, 300).join('') : '';
  return {
    id: m.id,
    from: m.from,
    to: m.to,
    body: m.body,
    kind: m.kind,
    at: m.at,
    replyTo: m.replyTo,
    ...(work && {work:{runId:work.run_id,attemptId:work.attempt_id,state:work.state}}),
    ...(m.dotControl ? {dotControl:true} : {}),
    // Added to a task at work: its worker gets it with the answer to a report, or finds it in its mail.
    ...(m.added && {addition: m.delivered_at == null ? 'waiting' : 'received'}),
    ...handoff, ...(m.dotReviewPending && {reviewPending:true}),
    ...(dotReport && {dotReport}),
    ...(m.aside && {disposition: 'historical'}),
    ...(m.counts && !m.phase && {usage:JSON.parse(String(m.counts))}),
    ...(m.forkOf && {forkOf:m.forkOf}),
    model: m.model,
    effort: m.effort,
    progress: m.phase === 'started' ? m.progress : null,
    state,
    actions,
  };
}

// ids: exactly these. before: the page of older messages that ends there.
export function history(r: RoomPage, id?: string | string[], limit = 200, before?: number) {
  const { historyRows, job } = r;
  const page=historyRows(
    `SELECT m.id,m.seq,m.principal,m.from_label AS "from",m.to_ AS "to",m.kind,m.body,
  m.created_at AS at,m.reply_to AS replyTo,m.delivered_at,t.state AS phase,t.expires,
  turn.model,turn.effort,turn.progress,
  ${AGENT_CONTROL} AS dotControl,op.outcome AS dotOpOutcome,a.state AS dotAgentState,
  EXISTS(SELECT 1 FROM dot_pending_looks p WHERE p.op_id=op.op_id) AS dotReviewPending,
  ${ADDITION} AS added,
  CASE WHEN op.outcome IN ('failed','rejected','uncertain') THEN
    CASE WHEN op.report_id IS NOT NULL THEN (SELECT body FROM messages rm WHERE rm.id=op.report_id LIMIT 1)
      ELSE (SELECT reason FROM dot_control_declines WHERE op_id=op.op_id) END END AS dotReport,
  a.retired_at AS dotAgentRetired,a.attention AS dotAttention,a.active_task_id AS dotActiveTask,a.attention_message_id AS dotAsked,
  (SELECT source FROM console_branches WHERE id=m.id) AS forkOf,
  (SELECT counts FROM console_usage WHERE id=turn.id) AS counts,
  (SELECT state FROM deliveries WHERE event_id='evt_'||m.id LIMIT 1) AS delivery,
  (SELECT kind FROM messages s WHERE s.job=m.job AND s.supersedes=m.id LIMIT 1) AS replacement,
  (SELECT d.id FROM messages d WHERE d.job=m.job AND d.kind='DONE' AND d.reply_to=m.id AND d.from_label=m.to_
    AND d.to_='pc' AND d.seq>last.seq AND NOT EXISTS(SELECT 1 FROM messages s WHERE s.supersedes=d.id)
    AND ${historyAllows('m','d')}
    ORDER BY d.seq DESC LIMIT 1) AS done,
  CASE WHEN own.id IS NULL AND op.op_id IS NULL AND m.principal='pc' AND m.kind='INSTRUCTION' THEN ${FINISHED_BY} END AS finished,
  own.accepted,${resultStatus} AS resultStatus,h.message_id AS aside
  FROM messages m LEFT JOIN console_tasks own ON own.id=m.id
  LEFT JOIN mail_set_aside h ON h.message_id=m.id
  LEFT JOIN console_tasks t ON t.id=CASE WHEN own.instruction=m.id THEN
    (SELECT id FROM console_tasks WHERE instruction=m.id ORDER BY rowid DESC LIMIT 1) ELSE own.id END
  LEFT JOIN dot_operations op ON op.rowid=CASE WHEN m.kind='INSTRUCTION' AND t.state IS NULL THEN
    (SELECT o.rowid FROM dot_operations o WHERE o.task_id=m.id
      AND ${CURRENT_OPERATION} ORDER BY o.rowid DESC LIMIT 1) END
  LEFT JOIN dot_agents a ON a.agent_id=op.agent_id
  LEFT JOIN messages last ON last.id=t.id
  LEFT JOIN console_turns turn ON turn.id=COALESCE(t.id,
    (SELECT prev.id FROM console_tasks prev JOIN messages pm ON pm.id=prev.id
     WHERE prev.instruction=m.reply_to AND prev.target=m.from_label AND pm.seq<m.seq ORDER BY pm.seq DESC LIMIT 1))
  LEFT JOIN console_tasks original ON original.id=m.reply_to AND original.job=m.job
  WHERE ${Array.isArray(id) ? '+' : ''}m.job=? AND NOT ${TEAM_COPY}
    AND NOT EXISTS(SELECT 1 FROM dot_operations held JOIN dot_pending_looks p USING(op_id) WHERE held.result_id=m.id) ${id === undefined ? '' : Array.isArray(id) ? 'AND m.id IN (SELECT value FROM json_each(?))' : 'AND m.id=?'} ${before === undefined ? '' : 'AND m.seq<?'}
  ORDER BY m.seq DESC LIMIT ?`,
    job,
    ...(id === undefined ? [] : [Array.isArray(id) ? JSON.stringify(id) : id]),
    ...(before === undefined ? [] : [before]), limit,
  );
  // One page can contain a root shared by multiple attempts and branches.
  // Never offer an action on that root or on an old result.
  const managed=new Map<string,Row[]>();
  const pageIds=JSON.stringify(page.map(m=>m.id));
  for(const run of historyRows(`WITH page AS (SELECT value FROM json_each(?)) SELECT r.run_id,r.assignee_kind,r.root_instruction_id,r.state,r.pending_answer_id,
      r.latest_attention_message_id,r.history_incomplete,r.event_gap,r.event_conflict,r.grant_ref,r.result_format,
      a.attempt_id,a.result_id,a.answer_id,a.dispatch_message_id,a.attribution,
      r.current_attempt_id=a.attempt_id AS current_attempt
      FROM work_runs r JOIN work_attempts a USING(run_id) WHERE r.job=? AND
      (r.root_instruction_id IN page OR r.latest_attention_message_id IN page OR r.pending_answer_id IN page
        OR a.result_id IN page OR a.answer_id IN page OR a.dispatch_message_id IN page)`,pageIds,job)){
    for(const id of new Set([run.root_instruction_id,run.latest_attention_message_id,run.pending_answer_id,
      run.result_id,run.answer_id,run.dispatch_message_id])){
      if(!id)continue;
      const list=managed.get(String(id))??[];
      if(run.current_attempt)list.push(run);
      managed.set(String(id),list);
    }
  }
  return page.map(m => messageView(r, m, managed.get(String(m.id))));
}

// The first instruction of the task this message belongs to: a new worker that took a result over goes on with the same task.
export const firstOf = ({ sql, one, job }: RoomPage, id: string) => {
  let m = one('SELECT id,kind,reply_to FROM messages WHERE id=? AND job=?', id, job);
  for (let i = 0; m && m.kind !== 'INSTRUCTION' && m.reply_to != null && i < 8; i++)
    m = one('SELECT id,kind,reply_to FROM messages WHERE id=? AND job=?', m.reply_to, job) ?? m;
  let first = m && String(m.id);
  for (let from = first && passedOn(sql, first).takesOver; from; from = passedOn(sql, first!).takesOver) first = String(from);
  return first;
};
// Everything said about a task, from its first instruction to the last worker that took it over. Of very much the newest, and always the
// instructions and the message that was asked for.
export const taskMail = ({ sql, historyRows, job }: RoomPage, first: string, asked: string) => {
  const turns = [first];
  for (let by = passedOn(sql, first).takenOverBy?.task; by && turns.length < 9; by = passedOn(sql, String(by)).takenOverBy?.task) turns.push(String(by));
  const said = historyRows(`WITH RECURSIVE said(id,depth) AS (SELECT value,0 FROM json_each(?) UNION
      SELECT m.id,depth+1 FROM said CROSS JOIN messages m INDEXED BY msg_reply ON m.reply_to=said.id WHERE m.job=? AND depth<8)
    SELECT DISTINCT id FROM said ORDER BY CAST(substr(id,2) AS INTEGER) DESC LIMIT 200`, JSON.stringify(turns), job).map(r => String(r.id));
  return [...new Set([...turns, asked, ...said])];
};
// Unfinished work: its instruction, the last word on it, and what it took over from.
export const underWay = ({ sql, one, historyRows, job }: RoomPage) => historyRows(`SELECT w.task,(SELECT m.id FROM messages m INDEXED BY msg_reply WHERE m.reply_to=w.task AND m.job=?1 AND m.to_='pc' ORDER BY m.seq DESC LIMIT 1) AS last
    FROM (SELECT active_task_id AS task FROM dot_agents WHERE job=?1 AND state='busy' AND retired_at IS NULL AND active_task_id IS NOT NULL
      UNION SELECT instruction FROM console_tasks WHERE job=?1 AND state IN ('awaiting','queued','claimed','pc_wait','sent','started','uncertain') LIMIT 100) w`, job)
  .flatMap(r => {
    const from = passedOn(sql, String(r.task)).takesOver;
    return [r.task, r.last, from, from && one("SELECT id FROM messages WHERE reply_to=? AND kind='DONE' ORDER BY seq DESC LIMIT 1", from)?.id];
  }).filter(id => id != null).map(String);
// What the page keeps in front of the owner however old it is: requests that did not start, and the owner's last instruction.
export const notStarted = (r: RoomPage) => {
  const { rows, historyRows, job } = r;
  const now = Date.now();
  return [...historyRows(`SELECT id FROM messages INDEXED BY msg_told WHERE job=? AND principal='pc' AND kind='INSTRUCTION' ORDER BY seq DESC LIMIT 1`, job),
    ...failedStarts(r, now).filter(o => o.job === job),
    ...rows(`SELECT task_id AS id FROM dot_descriptions WHERE job=? AND created_at>? AND state IN ('question','refused','failed') ORDER BY created_at DESC LIMIT 50`, job, now - 7 * DAY),
    ...rows(`SELECT id FROM console_tasks WHERE job=? AND id=instruction AND expires>? AND expires<=? AND ${UNRUN_TASKS} ORDER BY expires DESC LIMIT 50`, job, now - 7 * DAY, now)]
    .map(m => String(m.id));
};
// The names of the Dot workers in these messages, also of those that have ended since.
export const namesOf = ({ historyRows, sql }: RoomPage, list: { from: unknown; to: unknown }[]) => Object.fromEntries(historyRows(`SELECT a.agent_id,a.alias,a.checks,r.dot FROM dot_agents a JOIN dot_roots r USING(root_id)
  WHERE a.agent_id IN (SELECT value FROM json_each(?)) AND a.alias IS NOT NULL`,
  JSON.stringify([...new Set(list.flatMap(m => [String(m.from), String(m.to)]).filter(id => DOT_WORKER_ID.test(id)))])).map(a => [String(a.agent_id), { alias: a.alias, dot: a.dot, checks: checks(sql, a) }]));
