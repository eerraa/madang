import type {MailService} from '../mailbox';
import {DAY,iso,type Row} from '../mail/core';
import {once} from './silent';
import {taskOpened} from './access';
import {one} from '../storage/rows';

// ChatGPT has a limit of its own to how many agents of a Dot are at work at once: six in every refusal seen, idle ones not
// counted. A start, a next task or an answer over it says nothing about the task. It waits here: the worker keeps its ID and its
// task, and the Dot is asked again.
// The same line serves for a Dot that does not answer (dot/silent.ts): whatever nobody has taken up yet waits in it, then
// without a reason and with no try to come before the Dot is back.
export const NO_SEAT=/thread limit|too many (?:agents|threads)/i;
const AGAIN=10*60_000,AGAIN_MOST=60*60_000,HOUR=60*60_000;

export const seatOf=(s:MailService,agent:SqlStorageValue)=>one(s.sql,'SELECT * FROM dot_seats WHERE agent_id=? AND again IS NOT NULL',agent);
// For a place in ChatGPT, or for the Dot itself.
export const seatView=(s:MailService,agent:SqlStorageValue)=>{
  const row=seatOf(s,agent);
  if(!row)return {};
  const silent=one(s.sql,'SELECT next FROM dot_silent WHERE dot=? AND back IS NULL',row.dot),until=iso(row.until);
  return row.reason===null || silent?{waitsForDot:{nextTryAt:iso(silent?silent.next:row.again),until}}:
    {waitsForSeat:{reason:row.reason,nextTryAt:iso(row.again),until}};
};
// How long a start may wait in all. What a lead waits for and what looks at a finished result wait an hour, everything else a day.
function lastTry(s:MailService,o:Row,deadline:SqlStorageValue):number{
  const ask=one(s.sql,`SELECT m.created_at AS at FROM dot_parts p JOIN messages m ON m.id=p.ask_id WHERE p.mail_id=?1
    UNION ALL SELECT m.created_at FROM dot_takeovers t JOIN messages m ON m.id=t.by_task_id WHERE t.by_task_id=?1`,o.answer_id??o.task_id);
  return Math.min(Number(deadline??Infinity),ask?Number(ask.at)+HOUR:Number(o.created_at)+DAY);
}
const permitted=(s:MailService,o:Row)=>one(s.sql,'SELECT expires FROM delivery_deadlines WHERE event_id=?','evt_'+o.control_id)?.expires??null;

// Takes a refused start in, or says that it has waited long enough.
export function takeSeat(s:MailService,a:Row,o:Row,report:string,reason:string|null,now:number):boolean{
  // Mail of the worker on this very turn, or its key in use, proves that it was reached after all. What it said before an answer to it proves nothing.
  if(!['spawn','dispatch','answer'].includes(String(o.kind)) || !NO_SEAT.test(reason??'') || o.result_id!=null || o.look_id!=null || taskOpened(s,o.control_id) ||
    o.task_id!=null && one(s.sql,`SELECT 1 FROM messages INDEXED BY msg_reply WHERE reply_to=? AND from_label=? AND principal='cloud' AND created_at>=? LIMIT 1`,
      o.task_id,a.agent_id,o.kind==='answer'?o.created_at:0))return false;
  const old=one(s.sql,'SELECT * FROM dot_seats WHERE agent_id=?',a.agent_id);
  const deadline=old?old.deadline:permitted(s,o),until=lastTry(s,o,deadline),tries=Number(old?.tries??0)+1;
  if(until<=now)return false;
  const again=Math.min(until,now+Math.min(AGAIN_MOST,AGAIN*2**(tries-1)));
  // It keeps its place in the line.
  s.sql.exec(`INSERT INTO dot_seats(agent_id,op_id,dot,reason,report_id,tries,again,until,deadline) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(agent_id) DO UPDATE SET reason=excluded.reason,report_id=excluded.report_id,
    tries=excluded.tries,again=excluded.again,until=excluded.until`,a.agent_id,o.op_id,a.dot,reason,report,tries,again,until,deadline);
  // The others of this Dot would be refused as well.
  s.sql.exec('UPDATE dot_seats SET again=MIN(until,MAX(again,?)) WHERE dot=? AND again IS NOT NULL',again,a.dot);
  return true;
}
// The Dot does not answer: whatever it has not taken up waits, in the order in which it was sent.
export function waitForDot(s:MailService,o:Row,dot:SqlStorageValue,now:number){
  const deadline=permitted(s,o);
  s.sql.exec(`INSERT INTO dot_seats(agent_id,op_id,dot,tries,again,until,deadline) VALUES(?,?,?,0,?,?,?)
    ON CONFLICT(agent_id) DO UPDATE SET reason=NULL,again=excluded.again`,
    o.agent_id,o.op_id,dot,now,Math.max(now,lastTry(s,o,deadline)),deadline);
}
// Others wait for this Dot already, so a new one takes its place behind them.
export const lineForDot=(s:MailService,dot:SqlStorageValue)=>!!one(s.sql,`SELECT 1 FROM dot_silent WHERE dot=?1 AND back IS NULL
  UNION ALL SELECT 1 FROM dot_seats WHERE dot=?1 AND again IS NOT NULL AND reason IS NULL LIMIT 1`,dot);
// A worker of this Dot has ended, or has ended its turn: the one that waits longest is asked for now.
export const seatFree=(s:MailService,dot:SqlStorageValue,now:number)=>s.sql.exec(`UPDATE dot_seats SET again=?1 WHERE again>?1 AND
  agent_id=(SELECT agent_id FROM dot_seats WHERE dot=?2 AND again IS NOT NULL ORDER BY rowid LIMIT 1)`,now,dot);
export function leaveSeat(s:MailService,agent:SqlStorageValue,now:number){
  const row=one(s.sql,'SELECT dot FROM dot_seats WHERE agent_id=?',agent);
  if(!row)return;
  s.sql.exec('DELETE FROM dot_seats WHERE agent_id=?',agent);
  seatFree(s,row.dot,now);
}
// One of each Dot at a time, none while the Dot does not answer, and those whose time is up.
const DUE=`SELECT q.*,MIN(q.until,CASE WHEN q.agent_id=(SELECT agent_id FROM dot_seats f WHERE f.dot=q.dot AND f.again IS NOT NULL ORDER BY f.rowid LIMIT 1)
    AND NOT EXISTS(SELECT 1 FROM dot_seats b WHERE b.dot=q.dot AND b.again IS NULL)
    AND NOT EXISTS(SELECT 1 FROM dot_silent z WHERE z.dot=q.dot AND z.back IS NULL) THEN q.again ELSE q.until END) AS due
  FROM dot_seats q WHERE q.again IS NOT NULL`;
export const nextSeatDue=(s:MailService)=>Math.min(Infinity,...once(s,DUE).map(q=>Number(q.due)));
export const dueSeats=(s:MailService,now:number)=>once(s,DUE).filter(q=>Number(q.due)<=now);
