import type {MailService} from '../mailbox';
import {CONTACTS} from '../console-api/state.mts';
import {memberRows} from '../dot/agents';
import type {Row} from '../mail/core';
import {UNRESOLVED,SUPERSEDED,HISTORY_EXCLUDED,OPEN_AGENT_QUESTION,OPEN_INSTRUCTION,WORKER_HELD,WORKER_WITHDRAWN,PROJECT_INSTRUCTIONS} from '../mail/evidence';
import {WORK_ACTIVE_SQL} from '../storage/work-schema';

// Every command of a lead and every look at the room asks what it still has to do, and a busy room has hundreds of instructions and
// questions that were settled long ago. `state` keeps how far a room has been sorted out for each of the two: up to which mail,
// and which before it are not settled. Those and the newer ones are all that has to be looked at again. What is not open any more
// stays so when its worker has gone and no managed run goes on with another one, unless the reply that settled it is replaced
// (`sortOutAgain`).
export const OPEN = {
  instructions: { key: 'sorted_out:', which: "m.principal='pc' AND m.kind='INSTRUCTION'", open: OPEN_INSTRUCTION, worker: 'm.to_', instruction: 'm.id' },
  questions: { key: 'sorted_asked:', which: "m.kind IN ('QUESTION','BLOCKED')", worker: 'm.from_label', instruction: 'm.reply_to',
    open: `NOT ${SUPERSEDED} AND NOT ${WORKER_WITHDRAWN} AND NOT ${WORKER_HELD} AND ${UNRESOLVED}` },
};

const SORTED_KEPT = 200;

const forgetOpen = (sql: SqlStorage, job: string, all = Object.values(OPEN)) => {
  for (const { key } of all) sql.exec('DELETE FROM state WHERE k=?', key + job);
};

export const forgetRoom = (sql: SqlStorage, job: string) => {
  forgetOpen(sql, job);
  sql.exec('DELETE FROM state WHERE k=?', CONTACTS + job);
};

/** For a mail that replaces another. What that one had settled may be open again: sort the room out from the beginning. */
export function sortOutAgain(sql: SqlStorage, job: string, replaced: string): void {
  const reply = sql.exec('SELECT a.kind,q.kind AS asked FROM messages a LEFT JOIN messages q ON q.id=a.reply_to WHERE a.id=?', replaced).toArray()[0];
  if (reply?.kind === 'DONE') forgetOpen(sql, job, [OPEN.instructions]);
  if (reply?.asked === 'QUESTION' || reply?.asked === 'BLOCKED') forgetOpen(sql, job, [OPEN.questions]);
}

export function openMail(s: MailService, job: string, what: keyof typeof OPEN) {
  const { key, which, open, worker, instruction } = OPEN[what], saved = s.get(key + job);
  const known: { upTo: number; kept: number[] } = saved ? JSON.parse(saved) : { upTo: 0, kept: [] };
  const runs=`FROM work_runs wr WHERE wr.root_instruction_id=${instruction}`;
  const look = `SELECT m.seq,m.id,m.from_label,m.to_,m.delivered_at,(${open}) AS open,
    (EXISTS(SELECT 1 ${runs} AND (wr.closed_at IS NULL OR wr.state IN ${WORK_ACTIVE_SQL})) OR
      (EXISTS(SELECT 1 FROM dot_agents w WHERE w.agent_id=${worker} AND w.kind='worker' AND w.retired_at IS NULL)
       AND NOT EXISTS(SELECT 1 ${runs}))) AS live FROM messages m`;
  // An old root can get a replacement run. Revisit only the root or question of a currently active run,
  // not every settled run since the room started. wr_job_state serves the active states directly.
  const activeMail=what==='instructions'?'wr.root_instruction_id':'wr.latest_attention_message_id';
  const rows = s.sql.exec(`${look} WHERE m.seq IN (SELECT value FROM json_each(?) UNION
        SELECT old.seq FROM work_runs wr JOIN messages old ON old.id=${activeMail}
          WHERE wr.job=? AND wr.state IN ${WORK_ACTIVE_SQL} AND old.seq<=?) AND m.job=?
      UNION ALL ${look} WHERE m.job=? AND m.seq>? AND ${which} ORDER BY 1`,
    JSON.stringify(known.kept),job,known.upTo,job,job,known.upTo).toArray();
  const next = { upTo: known.upTo, kept: [] as number[] };
  for (const r of rows) {
    const seq = Number(r.seq), settled = !r.open && !r.live;
    // A reopened old root can fill the list before the previous watermark. Leave the overflow in the next scan.
    if (!settled && next.kept.length === SORTED_KEPT) {
      next.upTo = Math.min(next.upTo, seq - 1);
      break;
    }
    if (!settled) next.kept.push(seq);
    next.upTo = Math.max(next.upTo, seq);
  }
  const text = JSON.stringify(next);
  if (text !== saved) s.note(key + job, text);
  return rows.filter((r) => r.open);
}

// The questions that can still be open, for a page that asks after every change: those kept from before upTo and all after it.
// The room is sorted out further only once it has moved on by ASKED_STEP mails.
const ASKED_STEP = 256;

export function askedSince(s: MailService, job: string): { upTo: number; kept: string } {
  const read = () => { const saved = s.get(OPEN.questions.key + job); return saved ? JSON.parse(saved) : { upTo: 0, kept: [] }; };
  let known = read();
  const last = Number(s.sql.exec(`SELECT MAX(seq) AS s FROM messages m WHERE job=? AND ${OPEN.questions.which}`, job).one().s ?? 0);
  if (last - known.upTo >= ASKED_STEP) { openMail(s, job, 'questions'); known = read(); }
  return { upTo: known.upTo, kept: JSON.stringify(known.kept) };
}

/** Whether nothing waits for an answer to this question or BLOCKED any more. What a local agent could not go on with is over once it
 *  is answered or its instruction has ended, and when it names none, once the agent has sent a DONE. */
export function settled(s: MailService, m: Row): boolean {
  const { sql } = s, now = sql.exec(`SELECT ${OPEN.questions.open} AS open,(m.kind='BLOCKED' AND m.principal='local' AND NOT ${HISTORY_EXCLUDED}
    AND ${OPEN_AGENT_QUESTION}) AS stuck FROM messages m WHERE m.id=?`, m.id).toArray()[0];
  if (now.open || !now.stuck) return !now.open;
  const task = sql.exec(`SELECT ${OPEN_INSTRUCTION} AS open FROM messages m WHERE m.id=? AND m.principal='pc' AND m.kind='INSTRUCTION'`, m.reply_to).toArray()[0];
  if (task) return !task.open;
  return !!sql.exec(`SELECT 1 FROM messages INDEXED BY msg_idem WHERE principal='local' AND from_label=? AND job=? AND kind='DONE' AND seq>? LIMIT 1`,
    m.from_label, m.job, m.seq).toArray().length;
}

/** The Dot workers of a room that are starting or at work. One that was started without a task has no open mail. */
export const atWork = (s: MailService, job: string) => s.sql.exec(`${memberRows('da_name_active')} WHERE a.job=? AND a.alias IS NOT NULL
  AND a.retired_at IS NULL AND a.state IN ('busy','spawning')`, job).toArray().map((a) => ({ id: a.agent_id, alias: a.alias, dot: a.dot, state: a.state }));

export function openWork(s: MailService, job: string, project = false): { questions: Record<string, unknown>[]; instructions: Record<string, unknown>[]; waiters: string[] } {
  const questions = openMail(s, job, 'questions').slice(0, 50).map((r) => ({ id: r.id, from: r.from_label, to: r.to_ }));
  const now = Date.now();
  const instructions = (project
    ? s.sql.exec(`SELECT m.id,m.to_ FROM messages m WHERE m.id IN (${PROJECT_INSTRUCTIONS}) ORDER BY m.seq LIMIT 50`, job, job, now).toArray()
    : openMail(s, job, 'instructions').slice(0, 50))
    .map((r) => ({ id: r.id, to: r.to_ }));
  const waiters = [...new Set([...s.waiters].filter((w) => w.job === job).map((w) => w.targets[0]))];
  for(const r of s.sql.exec(`SELECT DISTINCT root_instruction_id,assignee_id FROM work_runs
    WHERE job=? AND state IN ${WORK_ACTIVE_SQL} LIMIT 50`,job).toArray())
    if(!instructions.some(m=>m.id===r.root_instruction_id))instructions.push({id:r.root_instruction_id,to:r.assignee_id});
  return { questions, instructions, waiters };
}
