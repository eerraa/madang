import type {MailService} from '../mailbox';
import {agentRow,currentOperation} from './agents';
import {checks} from './chain';
import {takenFrom} from './look';
import {endOf,stopOf,taskHeardAt} from './quiet';
import {teamPlace} from './team';
import {operationView,placeOf} from './views';
import {iso,type Row} from '../mail/core';
import {turnReport} from '../mail/evidence';
import {all,one} from '../storage/rows';

// What became of the workers of a room, for whoever gave them the work (madang dot watch). The number of each thing to know is one
// of the mail's, taken in the very step that lets the thing be seen. So whoever has read up to a number has missed nothing before
// it, whatever else ended, was checked or was given out meanwhile.

/** A number for what is seen from now on without a mail of its own: in the same AUTOINCREMENT stream, but no send by the owner. */
export const nextPlace=(sql:SqlStorage)=>Number(one(sql,"UPDATE sqlite_sequence SET seq=seq+1 WHERE name='messages' RETURNING seq")!.seq);

export function tell(s:MailService,kind:string,a:Row,op:Row|undefined,ref:SqlStorageValue=null,seq?:number){
  // What works on a part of a Dot lead's task answers to that lead.
  if(teamPlace(s,a).partOf===undefined)
    s.sql.exec('INSERT INTO dot_watch(job,seq,kind,agent_id,op_id,ref) VALUES(?,?,?,?,?,?)',a.job,seq??nextPlace(s.sql),kind,a.agent_id,op?.op_id??null,ref);
}

// These are over. Of the others only what still holds is told.
const OVER=['done','not_started','ended'];
// What a worker at work needs somebody for. The parts a Dot lead asks for are Madang's to bring.
function needs(s:MailService,a:Row){
  const stop=stopOf(s,a),kind=stop?'stopped':a.attention;
  return kind==null || kind!=='uncertain' && teamPlace(s,a).waitsForParts?undefined:
    {kind,op_id:currentOperation(s,a.agent_id)?.op_id??null,ref:stop?stop.sign:kind==='uncertain'?null:a.attention_message_id};
}
const holds=(s:MailService,a:Row,r:Row)=>{
  const now=needs(s,a);
  return now?.kind===r.kind && now.ref===r.ref && (r.ref!==null || now.op_id===r.op_id);
};

// The workers whose results this task goes on from, the latest first.
export function tookFrom(sql:SqlStorage,task:SqlStorageValue|undefined){
  const took:SqlStorageValue[]=[];
  for(let from;task!=null && (from=takenFrom(sql,task))!==undefined;task=from)took.push(one(sql,'SELECT to_ FROM messages WHERE id=?',from)?.to_??null);
  return took;
}
// words: the message that says it, and where it stands in the room.
function view(s:MailService,a:Row,r:Row){
  const {sql}=s,kind=String(r.kind),op=one(sql,'SELECT * FROM dot_operations WHERE op_id=?',r.op_id),o=op && operationView(sql,op,true),took=tookFrom(sql,op?.task_id);
  const id=kind==='stopped'?op && turnReport(sql,op):r.ref;
  return {seq:Number(r.seq),reason:kind,worker:a.agent_id,alias:a.alias,dot:a.dot,...(op?.task_id!=null&&{taskId:op.task_id}),
    ...(kind==='done'?{resultId:id,...(o?.keepsResult&&{keepsResult:o.keepsResult})}:kind==='question' || kind==='blocked'?{answerTo:id}:
      kind==='stopped'?{lastHeardAt:iso(taskHeardAt(s,a)),...endOf(s,a,String(r.ref))}:kind==='not_started'?{why:o?.declineReason??o?.reportSummary??null}:kind==='ended'&&{why:a.retire_reason}),
    ...(id!=null&&{words:{id,seq:placeOf(sql,id)}}),...(took.length>0&&{took,checks:checks(sql,a)}),...(a.retired_at!=null&&{gone:true})};
}

const PAGE=50;
/** What came after a number, in its order, and the number to go on from. With 0 it is how those at work stand now. gap: mail after the
 *  number has been archived since, so what came with it is not known here. sees: whether the caller hears of this worker. */
export function newsAfter(s:MailService,job:string,after:number,atWork:Row[],sees:(a:Row)=>boolean){
  const {sql}=s,last=Number(one(sql,"SELECT seq FROM sqlite_sequence WHERE name='messages'")?.seq??0);
  const found=after===0?atWork.flatMap(a=>{const now=needs(s,a);return now?[{...now,seq:last,agent_id:a.agent_id}]:[];}):
    after<last?all(sql,'SELECT * FROM dot_watch WHERE job=? AND seq>? ORDER BY seq LIMIT ?',job,after,PAGE+1):[];
  const more=after>0 && found.length>PAGE,rows=more?found.slice(0,PAGE):found;
  return {events:rows.flatMap(r=>{
    const a=agentRow(s,r.agent_id);
    return sees(a) && (OVER.includes(String(r.kind)) || holds(s,a,r))?[view(s,a,r)]:[];
  }),nextSeq:more?Number(rows.at(-1)!.seq):Math.max(after,last),more,
    ...(after>0 && after<last && after<Number(s.get('min_seq_kept')??0)-1&&{gap:true})};
}
