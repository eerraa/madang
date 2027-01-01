import type {MailService} from '../mailbox';
import type {Row} from '../mail/core';
import {DOT_WORKER_QUIET_MINUTES,REASON_MAX,oneLine} from './workers.mts';
import {agentRow,currentOperation} from './agents';
import {codeUntouched} from './access';

// A worker whose turn has ended in ChatGPT without a DONE goes on by itself no more, and nothing would ever say so. The Dot's
// list of its agents does: Madang asks for it when a worker has been silent for a while.
export const MINUTE=60_000,QUIET=DOT_WORKER_QUIET_MINUTES*MINUTE;
// When all the workers of a Dot stop at once, it is the Dot, and half an hour is long to wait. Their work on the PC (dot/activity.mts)
// tells that apart from thinking: in 35,000 pauses between two calls (340 workers, 2026-12-25 to 27) a lone worker at work paused
// for 9.6 minutes at most, and two or more never paused together for 4.
export const ALONE=10*MINUTE,TOGETHER=5*MINUTE;
// A start that ChatGPT took and that ended at once, as with a model the account has no right to, leaves the task unopened. Asking about
// one that is only slow costs the Dot one short turn.
export const START=3*MINUTE;
// Mail that a worker sent as its last act may arrive a little after its turn has ended.
export const SETTLED=2*MINUTE;
export const KEY='quiet_check';

// When a busy worker was last heard from on its active task: its last mail on it, or when its present turn was taken up if that
// is later, as after an answer. null while nobody has taken the turn up.
export function taskHeardAt(s:MailService,a:Row,claim=a.state==='busy'?currentOperation(s,a.agent_id)?.claim_id:null):number|null{
  if(!claim)return null;
  const heard=s.sql.exec(`SELECT MAX(COALESCE((SELECT created_at FROM messages WHERE id=?),0),
    COALESCE((SELECT created_at FROM messages WHERE reply_to=? AND from_label=? ORDER BY seq DESC LIMIT 1),0)) AS at`,
    claim,a.active_task_id,a.agent_id).toArray()[0].at;
  return Number(heard)||null;
}
// Since when the turn of this worker is known to have ended without a result.
export function stopOf(s:MailService,a:Row,heard=taskHeardAt(s,a)):{at:number;sign:string}|null{
  const row=heard===null || a.attention!=null?undefined:s.sql.exec('SELECT at,heard,sign FROM dot_ended WHERE agent_id=?',a.agent_id).toArray()[0];
  return row && Number(row.heard)===heard?{at:Number(row.at),sign:String(row.sign)}:null;
}
// What is known of such an end: that the task was never opened, and the error in the Dot's own list, which it copies into a line
// "ERROR <path>: <error>" of its mail (dot/direct.mts). An answer that nobody opened leaves what was done before it.
export function endOf(s:MailService,a:Row,sign:string):{neverStarted?:true;stopReason?:string}{
  const op=currentOperation(s,a.agent_id),path=String(a.path);
  const body=String(s.sql.exec('SELECT body FROM messages WHERE id=?',sign).toArray()[0]?.body??'');
  let reason='';
  for(const line of body.split('\n')){
    const at=line.indexOf(path),error=at>0 && /^\W*ERROR\W*$/i.test(line.slice(0,at)) && /^[\s`'"*]*:(.*)$/.exec(line.slice(at+path.length));
    if(error){reason=oneLine(error[1],REASON_MAX);break;}
  }
  return {...(op!==undefined && op.kind!=='answer' && codeUntouched(s,op.control_id)&&{neverStarted:true as const}),...(reason&&{stopReason:reason})};
}
export const stoppedAt=(s:MailService,a:Row,heard=taskHeardAt(s,a))=>stopOf(s,a,heard)?.at??null;
// When each such turn of a room was seen to have ended.
export const stoppedByRoom=(s:MailService)=>{
  const rooms=new Map<string,{at:number;owner:boolean}[]>();
  for(const {agent_id} of s.sql.exec('SELECT agent_id FROM dot_ended').toArray()){
    const a=agentRow(s,agent_id);
    const at=a?stoppedAt(s,a):null;
    if(a && at!==null)rooms.set(String(a.job),[...rooms.get(String(a.job))??[],{at,owner:a.controller==='owner'}]);
  }
  return rooms;
};
// The Dot lists this worker's turn as completed, does not list the worker or knows no state of it. ChatGPT hides idle agents, has
// lost those that were at work when a Dot reached its daily limit, and has states of its own such as interrupted, but a turn that goes
// on is listed as running. Without a word for QUIET as well, one of unknown state counts as stopped. One that works on a part of a Dot
// lead ends here, so that its lead goes on; what becomes of any other is for whoever gave it the task.
export const openPart=(s:MailService,o:Row)=>s.sql.exec('SELECT 1 FROM dot_parts WHERE mail_id=? AND agent_id=? AND open=1',
  o.answer_id??o.task_id,o.agent_id).toArray().length>0;

// One saved time for all: when the next worker or Dot can have been silent for long enough. Brought forward as a turn is taken up.
export const watchQuiet=(s:MailService,now:number)=>{if(Number(s.get(KEY)??Infinity)>now+START)s.note(KEY,now+START);};
export const nextQuietDue=(s:MailService)=>s.get(KEY);
