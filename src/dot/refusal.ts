import type {MailService} from '../mailbox';
import {mailCounts} from './agents';
import {forbidden,type Row} from '../mail/core';

// A worker whose mail does not fit its present turn is told what is wrong. Only values from its own instruction go into the
// answer: its control, its task and its room. Where nothing it could write would help, it is told to end.
type Sent={kind?:unknown;replyTo?:unknown;job?:unknown;clientRequestId?:unknown};
type Reason='kind'|'client_request_id'|'reply_to'|'job'|'result_exists'|'turn_over'|'turn_not_started'|'no_task';
const OVER={
  result_exists:'the result of this turn is already stored',
  turn_over:'the task you name is over, or a later turn has taken its place',
  turn_not_started:'this turn has not been handed out',
  no_task:'you have no task now',
};
// o: the worker's present turn. ended: managed work that this turn no longer speaks for.
export function mismatch(s:MailService,a:Row,o:Row,sent:Sent,ended=false){
  const kinds=['REPORT','DONE','QUESTION','BLOCKED'],kind=kinds.includes(String(sent.kind))?String(sent.kind):'DONE',id=kind+'-'+o.control_id,
    given=String(sent.clientRequestId??'');
  const over=o.task_id==null?'no_task':!o.claim_id?'turn_not_started':
    // An earlier task of this very worker: its words are not about the present one.
    sent.replyTo!==o.task_id && s.sql.exec('SELECT 1 FROM dot_operations WHERE agent_id=? AND task_id=? LIMIT 1',a.agent_id,String(sent.replyTo??'')).toArray().length?'turn_over':
    o.result_id!=null?'result_exists':ended || a.state!=='busy' || a.active_task_id!==o.task_id || !mailCounts(o)?'turn_over':undefined;
  const wrong:[Reason,string,boolean][]=[
    ['kind','kind: "REPORT", "DONE", "QUESTION" or "BLOCKED"',!kinds.includes(String(sent.kind))],
    ['client_request_id',`clientRequestId: "${id}"${kind==='REPORT'?` or "${id}-2", "${id}-3" and so on`:''}`,given!==id && !(kind==='REPORT' && given.startsWith(id+'-'))],
    ['reply_to',`replyTo: "${o.task_id}"`,sent.replyTo!==o.task_id],
    ['job',`job: "${o.job}"`,sent.job!==o.job]];
  const bad=wrong.filter(([,,is])=>is),reasons:Reason[]=over?[over]:bad.map(([reason])=>reason);
  s.audit('cloud','send',{job:sent.job,replyTo:sent.replyTo,worker:a.agent_id,error:'worker_generation_mismatch',reasons,clientRequestId:given},'denied');
  return forbidden('worker_generation_mismatch',{reasons,message:over?`Nothing was stored: ${OVER[over]}. Sending it again will not help. End here.`:
    `Nothing was stored. Send the same message once more with ${bad.map(([,text])=>text).join(', and ')}. Leave the rest as it is.`});
}
