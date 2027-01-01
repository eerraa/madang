import { WORKER_FINISHES } from '../dot/workers.mts';
import type { Row } from './core';
// Both inbox delivery and browser history must agree on replacements.
export const replacement = (original: 'm' | 'a' | 'd') => `FROM messages s
  WHERE s.supersedes=${original}.id AND s.job=${original}.job AND s.to_=${original}.to_
    AND s.principal=${original}.principal AND (s.principal='pc' OR s.from_label=${original}.from_label)`;
export const superseded = (original: 'm' | 'a' | 'd') => `EXISTS(SELECT 1 ${replacement(original)})`;
export const SUPERSEDED = superseded('m');

export const historical = (alias:'m'|'a'|'d') => `EXISTS(SELECT 1 FROM mail_set_aside h WHERE h.message_id=${alias}.id)`;
export const HISTORY_EXCLUDED = historical('m');
export function historyAllows(instruction:'m'|'a',reply:'d'|'m') {
  return `(NOT ${historical(instruction)} AND NOT ${historical(reply)})`;
}
// A question is settled only by the one it was asked of: a question to pc by a pc ANSWER replying to it,
// a question to a label by a reply that label wrote, a question to the room (or all) by anyone else's reply.
// A reply that was superseded settles nothing: its replacement must name the question again.
export const CURRENT_REPLY = `NOT ${superseded('a')} AND NOT ${historical('a')}
  AND NOT EXISTS(SELECT 1 FROM dot_operations ao WHERE ao.answer_id=a.id AND ao.outcome='withdrawn')`;
export const OPEN_QUESTION = `m.kind='QUESTION'
  AND (NOT EXISTS(SELECT 1 FROM work_runs wr WHERE wr.root_instruction_id=m.reply_to)
    OR EXISTS(SELECT 1 FROM work_runs wr WHERE wr.root_instruction_id=m.reply_to AND wr.state='awaiting_answer'
      AND wr.latest_attention_message_id=m.id))
  AND NOT EXISTS(SELECT 1 FROM messages a WHERE a.reply_to=m.id AND a.job=m.job
  AND ${CURRENT_REPLY}
  AND ((m.to_='pc' AND a.principal='pc' AND a.kind='ANSWER') OR (m.to_ IN ('room','all') AND a.from_label<>m.from_label)
    OR (m.to_ NOT IN ('pc','room','all') AND a.from_label=m.to_)))`;
export const OPEN_AGENT_QUESTION = `m.kind IN ('QUESTION','BLOCKED') AND NOT ${SUPERSEDED}
  AND NOT EXISTS(SELECT 1 FROM messages a WHERE a.job=m.job AND a.principal='pc'
    AND a.kind='ANSWER' AND a.reply_to=m.id AND a.to_=m.from_label AND ${CURRENT_REPLY})`;
// Madang and the lead settle these questions, not the owner: a request for parts while Madang is at work on it, and what a part
// asks as long as its lead is on the task. When the Dot would not go on with the lead, the request becomes the owner's question.
const LEAD_AT_WORK = 'JOIN dot_teams t USING(task_id) JOIN dot_agents l ON l.agent_id=t.lead_id WHERE l.retired_at IS NULL AND l.active_task_id=t.task_id';
export const TEAM_QUESTION = `(EXISTS(SELECT 1 FROM dot_parts k WHERE k.ask_id=m.id AND k.open=1)
  OR EXISTS(SELECT 1 FROM dot_parts k ${LEAD_AT_WORK} AND k.mail_id=m.reply_to))`;
// The kinds come first and alone, so that the index msg_asked finds these few without reading the rest of the room.
export const UNRESOLVED = `m.kind IN ('QUESTION','BLOCKED') AND NOT ${HISTORY_EXCLUDED} AND NOT ${TEAM_QUESTION} AND ((${OPEN_QUESTION}) OR (m.kind='BLOCKED' AND ${OPEN_AGENT_QUESTION}
  AND EXISTS(SELECT 1 FROM dot_agents s WHERE s.agent_id=m.from_label AND s.attention_message_id=m.id)))`;
// An owner instruction m is finished by a DONE d that replies to it, or by a later DONE that replies to
// nothing. A DONE that names another message finishes only that one, and a DONE that was superseded
// finishes nothing. The sender must be the instructed label; for an instruction to all, anyone.
const finishes = (link: string) => `d.job=m.job AND d.kind='DONE' AND ${link} AND (m.to_='all' OR d.from_label=m.to_
    OR EXISTS(SELECT 1 FROM work_runs wr WHERE wr.root_instruction_id=m.id AND wr.assignee_id=d.from_label))
  AND NOT ${superseded('d')} AND ${historyAllows('m','d')} AND ${WORKER_FINISHES}`;
// The id of that DONE, a reply before one that names nothing, or NULL. The two ways are asked apart, each by its own index:
// with both in one OR, every instruction read the whole room again.
export const FINISHED_BY = `COALESCE(
  (SELECT d.id FROM messages d INDEXED BY msg_linked_done WHERE ${finishes('d.reply_to=m.id')} ORDER BY d.seq LIMIT 1),
  (SELECT d.id FROM messages d INDEXED BY msg_lone_done WHERE ${finishes('d.reply_to IS NULL AND d.seq>m.seq')} ORDER BY d.seq LIMIT 1))`;
export const WORKER_HELD = `EXISTS(SELECT 1 FROM dot_operations so WHERE so.result_id=m.id
  AND (so.outcome IN ('queued','claimed','uncertain','withdrawn','failed')
    OR EXISTS(SELECT 1 FROM dot_pending_looks p WHERE p.op_id=so.op_id)))`;
export const WORKER_WITHDRAWN = `(EXISTS(SELECT 1 FROM dot_operations so WHERE
  (so.control_id=m.id OR (so.task_id=m.id AND so.kind IN ('spawn','dispatch')
    AND NOT EXISTS(SELECT 1 FROM work_attempts wa WHERE wa.dot_op_id=so.op_id)) OR so.answer_id=m.id OR so.result_id=m.id)
  AND (so.outcome IN ('withdrawn','failed') OR (so.outcome='rejected' AND (so.kind='dispatch' OR so.control_id=m.id))))
  OR (EXISTS(SELECT 1 FROM work_runs wr WHERE wr.root_instruction_id=m.id AND wr.state IN ('withdrawn','failed'))
    AND NOT EXISTS(SELECT 1 FROM work_runs wr WHERE wr.root_instruction_id=m.id AND wr.state NOT IN ('withdrawn','failed'))))`;
// A generated answer is identified by the request it closes and the server's digest, never its wording.
export const teamAnswer = (a:'m'|'a') => `(${a}.kind='ANSWER' AND ${a}.principal='pc' AND ${a}.body_hash='team:'||${a}.reply_to
  AND EXISTS(SELECT 1 FROM dot_parts k WHERE k.ask_id=${a}.reply_to))`;
export const TEAM_COPY = `(m.kind='NOTICE' AND EXISTS(SELECT 1 FROM dot_parts k WHERE k.notice_id=m.id) OR ${teamAnswer('m')})`;
// Something more for a task at work (dot/look.ts), beside the other notices Madang keeps.
export const ADDITION = `(m.kind='NOTICE' AND EXISTS(SELECT 1 FROM dot_added d WHERE d.task_id=m.reply_to AND d.message_id=m.id))`;

// A report on an earlier turn of the same instruction says nothing about this delivery.
export function turnReport(sql:SqlStorage,o:Row){
  const key='REPORT-'+o.control_id;
  return sql.exec(`SELECT id FROM messages INDEXED BY msg_reply WHERE reply_to=? AND job=? AND from_label=?
    AND principal='cloud' AND kind='REPORT' AND (client_request_id=? OR client_request_id GLOB ?) ORDER BY seq DESC LIMIT 1`,
    o.task_id,o.job,o.agent_id,key,key+'-*').toArray()[0]?.id;
}
export const AGENT_CONTROL = 'EXISTS(SELECT 1 FROM dot_operations so WHERE so.control_id=m.id)';
export const OPEN_INSTRUCTION = `m.principal='pc' AND m.kind='INSTRUCTION' AND NOT ${SUPERSEDED}
  AND NOT ${HISTORY_EXCLUDED} AND NOT ${WORKER_WITHDRAWN}
  AND NOT EXISTS(SELECT 1 FROM dot_operations so WHERE so.control_id=m.id AND so.outcome IN ('sent','done'))
  AND ${FINISHED_BY} IS NULL`;
// Current task for an agent or instruction. A declined ordinary answer
// restores the prior turn. Managed attempts retain their own delivery state.
export const CURRENT_OPERATION = `o.kind IN ('spawn','dispatch','answer')
  AND NOT (o.kind='answer' AND (o.outcome='withdrawn' OR (o.outcome='rejected'
    AND NOT EXISTS(SELECT 1 FROM work_attempts wa WHERE wa.dot_op_id=o.op_id))))`;
// The answer that resumes an already completed instruction is a separate task.
// Include the instruction while that turn is queued, at most once.
export const PROJECT_INSTRUCTIONS = `SELECT m.id FROM messages m WHERE m.job=? AND ${OPEN_INSTRUCTION}
  AND NOT EXISTS(SELECT 1 FROM console_tasks t WHERE t.id=m.id AND t.state IN ('cancelled','expired','denied'))
  UNION SELECT instruction FROM console_tasks WHERE job=? AND state IN ('awaiting','queued','claimed','pc_wait') AND expires>?`;
