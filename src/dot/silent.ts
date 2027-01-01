import type {MailService} from '../mailbox';
import {canonical,EVENT,iso,type Row} from '../mail/core';
import {CONFIRM_MS,START_MS} from './agents';
import {pollRows} from '../console-api/state.mts';
import {OPEN_CONTROLS} from '../storage/dot-schema';
import {all} from '../storage/rows';

// A Dot that has reached ChatGPT's daily limit does not run at all, and ChatGPT takes every signal for it all the same. So all
// Madang can see is that nobody answers. Such a Dot is asked now and then with one harmless control, a check of its agents,
// and what is meant for it waits (dot/tend.ts).
// An event is lost now and then: the control that is next in line is sent once more after RING_MS.
// SILENT_MS: a Dot takes a control up within 75 seconds as a rule. PROBE_MS: the longest a Dot that runs again waits to be asked.
// ChatGPT drops the signals of the time over the limit, it does not play them later: seen on 2026-12-27.
// BACK_MS: how long it is said that it is back.
export const RING_MS=2*60_000,SILENT_MS=5*60_000,PROBE_MS=10*60_000,BACK_MS=60*60_000;

// An alarm asks the same several times over, and mostly writes nothing in between: while it runs, such an answer is read once.
const kept=new WeakMap<MailService,{changes:number;rows:Map<string,Row[]>}>();
export const readOnce=(s:MailService,on:boolean)=>on?kept.set(s,{changes:-1,rows:new Map()}):kept.delete(s);
export function once(s:MailService,q:string):Row[]{
  let k=kept.get(s);
  if(!k)return all(s.sql,q);
  const changes=Number(all(s.sql,'SELECT total_changes() AS n')[0].n);
  if(k.changes!==changes)kept.set(s,k={changes,rows:new Map()});
  const rows=k.rows.get(q)??all(s.sql,q);
  k.rows.set(q,rows);
  return rows;
}
export const silentRows=(s:MailService)=>once(s,'SELECT * FROM dot_silent WHERE back IS NULL');
export const isSilent=(s:MailService,dot:SqlStorageValue)=>!!all(s.sql,'SELECT 1 FROM dot_silent WHERE dot=? AND back IS NULL',dot).length;

// Any word of the Dot or one of its workers. The Dot's own shows that it runs, so it is asked at once.
export function noteWord(s:MailService,dot:string,from:string,now:number){
  // Looked up first: a write would make every open Console page read its rooms anew.
  if(isSilent(s,dot))s.sql.exec('UPDATE dot_silent SET heard=?1,next=CASE WHEN ?2=dot THEN MIN(next,?1) ELSE next END WHERE dot=?3',now,from,dot);
}

export const forgetSilence=(s:MailService,now:number)=>{
  if(all(s.sql,'SELECT 1 FROM dot_silent WHERE back<=?',now-BACK_MS).length)s.sql.exec('DELETE FROM dot_silent WHERE back<=?',now-BACK_MS);
};

// ---------- how a signal went ----------

const refusedRow=(r:Row)=>['rejected','failed','dropped'].includes(String(r.state)) || r.state==='pending' && Number(r.attempt)>=2;
// taken: ChatGPT accepted it. refused: it did not, or nothing is subscribed. waiting: on its way. none: not sent.
export type Signal={state:'taken'|'refused'|'waiting'|'none';at?:number};
export function signalOf(s:MailService,dot:SqlStorageValue,event:string):Signal{
  const rows=all(s.sql,`SELECT d.* FROM subscriptions b LEFT JOIN deliveries d ON d.subscription_id=b.id AND d.event_id=?
    WHERE b.state='active' AND b.expires_at>? AND b.args=? AND b.event=?`,event,Date.now(),canonical({to:dot}),EVENT);
  if(!rows.length)return {state:'refused'};
  const taken=rows.find(r=>r.state==='delivered'),sent=rows.filter(r=>r.state!=null);
  return taken?{state:'taken',at:Number(taken.last_at)}:{state:!sent.length?'none':sent.every(refusedRow)?'refused':'waiting'};
}
export const eventOf=(control:SqlStorageValue,n=1)=>'evt_'+control+(n>1?'_'+n:'');

// ---------- the open controls ----------

const seq=(op:Row)=>Number(String(op.control_id).slice(1));
export type Open={op:Row;due:number}[];
// When an open control ends by itself: START_MS after it was queued, CONFIRM_MS after it was taken up. That a described request
// was queued may be later than the request. The check of a silent Dot stays.
export const openControls=(s:MailService,read=once):Open=>read(s,`SELECT o.*,r.dot,z.probe FROM dot_operations o INDEXED BY do_pending
    CROSS JOIN dot_roots r ON r.root_id=o.root_id LEFT JOIN dot_silent z ON z.dot=r.dot AND z.back IS NULL
    WHERE ${OPEN_CONTROLS} AND o.control_id IS NOT NULL`)
  .map(op=>({op,due:op.outcome==='claimed'?Number(op.updated_at)+CONFIRM_MS:op.probe===op.control_id?Infinity:Number(op.updated_at)+START_MS}));
// The control each Dot has to take up next.
export function nextInLine(open:Open){
  const next=new Map<string,Row>();
  for(const {op} of [...open].sort((x,y)=>seq(x.op)-seq(y.op)))
    if(op.outcome==='queued' && !next.has(String(op.dot)))next.set(String(op.dot),op);
  return next;
}
// What a control that was signalled and not taken up leads to, and when: its second signal, or the Dot counts as silent.
export function unanswered(s:MailService,open:Open){
  return [...nextInLine(open)].flatMap(([dot,op]):{dot:string;op:Row;due:number;since?:number}[]=>{
    if(isSilent(s,dot))return [];
    const first=signalOf(s,dot,eventOf(op.control_id));
    if(first.state!=='taken')return [];
    const second=signalOf(s,dot,eventOf(op.control_id,2));
    if(second.state!=='none' && second.state!=='taken')return [];
    // The control is minutes old, so little mail lies after it. An index would go through all that the Dot has ever sent.
    const heard=all(s.sql,`SELECT MAX(created_at) AS any,MAX(CASE WHEN from_label=?1 AND CAST(substr(reply_to,2) AS INTEGER)<?2 THEN created_at END) AS dot
      FROM messages NOT INDEXED WHERE seq>?2 AND principal='cloud' AND sender_dot=?1`,dot,seq(op))[0];
    if(second.state==='none')return [{dot,op,due:Math.max(first.at!,Number(heard.dot??0))+RING_MS}];
    const since=Math.max(first.at!,Number(heard.any??0));
    return [{dot,op,since,due:since+SILENT_MS}];
  });
}

// ---------- what the owner and a lead are told, once for each Dot ----------

export type DotNote={dot:string;state:'silent'|'checking'|'unreachable'|'back';since:string|null;nextTryAt?:string|null;backAt?:string|null;waiting:number;sign:string|null};
// sign: the message this state began with. checking: a worker speaks again, and the Dot itself has still to answer.
export function dotNotes(s:MailService,now=Date.now()):DotNote[]{
  // An open page asks for this again and again: while nothing was written, it costs no row.
  const read=(_:MailService,q:string)=>pollRows(s.sql,q);
  const rows=read(s,'SELECT * FROM dot_silent').filter(r=>r.back==null || Number(r.back)>now-BACK_MS),known=new Set(rows.filter(r=>r.back==null).map(r=>r.dot));
  const waiting=(dot:SqlStorageValue)=>Number(all(s.sql,'SELECT COUNT(*) AS n FROM dot_seats WHERE dot=? AND again IS NOT NULL',dot)[0].n);
  return [...rows.map((r):DotNote=>{
    const base={dot:String(r.dot),since:iso(r.since),waiting:waiting(r.dot)};
    if(r.back!=null)return {...base,state:'back',backAt:iso(r.back),sign:r.word as string|null};
    const refused=r.probe!=null && signalOf(s,r.dot,eventOf(r.probe,Number(r.rings))).state==='refused';
    return {...base,state:refused?'unreachable':r.heard!=null && now-Number(r.heard)<SILENT_MS?'checking':'silent',nextTryAt:iso(r.next),sign:r.probe as string|null};
  }),...[...nextInLine(openControls(s,read))].flatMap(([dot,op]):DotNote[]=>known.has(dot) || signalOf(s,dot,eventOf(op.control_id)).state!=='refused'?[]:
    [{dot,state:'unreachable',since:iso(op.updated_at),waiting:waiting(dot),sign:String(op.control_id)}])];
}
