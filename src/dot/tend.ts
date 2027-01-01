import type {MailService} from '../mailbox';
import {bytesOf,DAY,type Row} from '../mail/core';
import {canReserve} from '../work/quota';
import {aliasTaken,agentRow,currentOperation} from './agents';
import {DIRECT_CONTROL} from './direct.mts';
import {eventOf,isSilent,nextInLine,once,openControls,PROBE_MS,signalOf,silentRows,unanswered,type Open} from './silent';
import {allowance} from '../mail/usage';
import {ensureRoot,park,queueBell,ringDot,saveOperation,saveRequest} from './queue';
import {managedDot} from '../work/delivery';
import {OPEN_CONTROLS} from '../storage/dot-schema';
import {one} from '../storage/rows';
import {roomOf} from '../rooms/rooms';
import {cloudRevoked,savedRole} from './roles';

// What Madang does about a Dot that does not answer (dot/silent.ts). One check of its agents is sent to it now and then, and
// nothing else. Whatever nobody has taken up waits in its line (dot/seat.ts). When the Dot answers the check, that answer has
// said how its workers stand, and then the line moves on, one at a time. What the Dot had taken up is left alone: it may
// have been carried out.

const LATER=60_000,STOPS_AGAIN=10*60_000;

function goSilent(s:MailService,dot:string,since:number,now:number){
  s.sql.exec('INSERT OR REPLACE INTO dot_silent(dot,since,next) VALUES(?,?,?)',dot,since,now);
  const sent=(op:Row)=>Number(String(op.control_id).slice(1));
  for(const {op} of openControls(s).sort((x,y)=>sent(x.op)-sent(y.op)))
    if(op.dot===dot && op.outcome==='queued' && op.kind!=='check' && managedDot(s.sql,op,true)!==null)park(s,op,dot,now);
  s.audit('pc','dot-silent',{dot},'silent');
}
// The check that a Dot has open. It is the Dot's own, for everybody who asks: each request keeps a row that only points to it
// (checkWorkers, dot/service.ts).
export const openCheck=(s:MailService,root:SqlStorageValue)=>one(s.sql,`SELECT op_id,outcome FROM dot_operations INDEXED BY do_pending
  WHERE ${OPEN_CONTROLS} AND root_id=? AND kind='check' ORDER BY rowid DESC LIMIT 1`,root);
// again: one that nobody has taken up goes out once more, so that whoever waits for it still waits for the same.
export function sendCheck(s:MailService,root:SqlStorageValue,grant:string|null,now:number,again?:Row){
  const a=agentRow(s,root),c={controller:'owner',request:crypto.randomUUID(),hash:'dot-check',now,job:''},control=queueBell(s,a,c,grant,true);
  if(again)s.sql.exec('UPDATE dot_operations SET control_id=?,updated_at=? WHERE op_id=?',control,now,again.op_id);
  else saveRequest(s,c,'dot-worker-check');
  return {control,op:String(again?.op_id??saveOperation(s,c,a,'check',{control}))};
}
// Automatic requests share the Dot's open check and the same budget as its probe.
export function askForList(s:MailService,root:SqlStorageValue,dot:SqlStorageValue,now:number){
  if(isSilent(s,dot) || openCheck(s,root) || s.get('control_pause')==='1' || signalOf(s,dot,'').state==='refused' ||
    !allowance(s.sql,now,bytesOf(DIRECT_CONTROL),1) || !canReserve(s.sql,now,'check'))return;
  sendCheck(s,root,null,now);
}
// The workers that the Dot is still to stop (dot/stop.ts), and until when Madang asks it to.
export const pendingStops=(json:SqlStorageValue):{until:number;paths:string[]}=>json==null?{until:0,paths:[]}:JSON.parse(String(json));
const stopsLeft=(s:MailService)=>once(s,"SELECT root_id,pending_stop FROM dot_roots INDEXED BY dr_live WHERE state='active' AND pending_stop IS NOT NULL");
export function askForStops(s:MailService,root:SqlStorageValue,now:number){
  const r=one(s.sql,"SELECT dot,pending_stop FROM dot_roots WHERE root_id=? AND state='active' AND pending_stop IS NOT NULL",root);
  if(!r)return;
  if(pendingStops(r.pending_stop).until<=now)s.sql.exec('UPDATE dot_roots SET pending_stop=NULL WHERE root_id=?',root);
  else askForList(s,root,r.dot,now);
}
// The one control a silent Dot gets.
function sendProbe(s:MailService,dot:string,now:number){
  const root=one(s.sql,"SELECT root_id FROM dot_roots WHERE dot=? AND state='active'",dot)?.root_id,open=root===undefined?undefined:openCheck(s,root);
  const again=open?.outcome==='queued'?open:undefined;
  if(root===undefined || open?.outcome==='claimed' || s.get('control_pause')==='1' || !allowance(s.sql,now,bytesOf(DIRECT_CONTROL),1) || !again && !canReserve(s.sql,now,'check',1))
    return void s.sql.exec('UPDATE dot_silent SET next=? WHERE dot=?',now+LATER,dot);
  s.sql.exec('UPDATE dot_silent SET probe=?,rings=1,next=? WHERE dot=?',sendCheck(s,root,null,now,again).control,now+PROBE_MS,dot);
}
// A silent Dot is asked again. That goes on for as long as something waits for it, and for a day at least. True: that is over.
function askAgain(s:MailService,r:Row,now:number){
  const dot=String(r.dot),op=r.probe==null?undefined:one(s.sql,'SELECT * FROM dot_operations WHERE control_id=?',r.probe);
  if(!op || !['queued','claimed'].includes(String(op.outcome)))return sendProbe(s,dot,now);
  if(op.outcome==='queued' && Number(r.since)+DAY<=now && !lineOf(s,dot)){
    endCheck(s,op,now);
    s.sql.exec('DELETE FROM dot_silent WHERE dot=?',dot);
    return true;
  }
  let rings=Number(r.rings);
  if(op.outcome==='queued' && signalOf(s,dot,eventOf(r.probe,rings)).state!=='waiting')ringDot(s,String(r.probe),now,eventOf(r.probe,++rings));
  s.sql.exec('UPDATE dot_silent SET rings=?,next=? WHERE dot=?',rings,now+PROBE_MS,dot);
}
const lineOf=(s:MailService,dot:string)=>!!one(s.sql,'SELECT 1 FROM dot_seats WHERE dot=? LIMIT 1',dot);
// The check has ended. word: what the Dot said to it.
export function probeEnded(s:MailService,op:Row,word:SqlStorageValue,now:number){
  if(op.control_id==null || !one(s.sql,'SELECT 1 FROM dot_silent WHERE probe=? AND back IS NULL',op.control_id))return;
  s.sql.exec('UPDATE dot_silent SET back=?,word=?,next=NULL WHERE probe=?',now,word,op.control_id);
  s.audit('pc','dot-silent',{probe:op.control_id},'back');
}

// Nobody has said how the check went.
export function endCheck(s:MailService,op:Row,now:number){
  s.sql.exec("UPDATE dot_operations SET outcome='withdrawn',updated_at=? WHERE op_id=?",now,op.op_id);
  if(op.claim_id)probeEnded(s,op,op.claim_id,now);
  askForStops(s,op.root_id,now);
}

// ---------- a start that may go to one of several Dots ----------

// Whether a start can go to this Dot now, or why not.
// refused: it was asked, and the signal for this very start was refused.
type Place='ready'|'silent'|'unreachable'|'not_connected'|'refused';
function placeOf(s:MailService,dot:string):Place{
  if(cloudRevoked(s) || savedRole(s,dot)?.role!=='workers')return 'not_connected';
  if(isSilent(s,dot))return 'silent';
  const next=nextInLine(openControls(s)).get(dot);
  // A control without a signal of its own is asked about for the subscription alone.
  return signalOf(s,dot,eventOf(next?.control_id??'')).state==='refused'?'unreachable':'ready';
}
// Every Dot connected as a worker's Dot, and whether it can take work now.
export const dotsFor=(s:MailService)=>s.dots.filter(dot=>savedRole(s,dot)).sort().map(dot=>({dot,state:placeOf(s,dot)}));
// The first of the named Dots that can take the start now, else the first that only does not answer.
export function chooseDot(s:MailService,dots:string[],connected:Set<string>){
  const places=dots.map(dot=>[dot,connected.has(dot)?placeOf(s,dot):'not_connected'] as const);
  return {dot:(places.find(([,p])=>p==='ready')??places.find(([,p])=>p==='silent'))?.[0],places:Object.fromEntries(places)};
}
export const saveChoice=(s:MailService,agent:string,dots:string[],skipped:Record<string,string>)=>
  s.sql.exec('INSERT INTO dot_choices(agent_id,dots,skipped) VALUES(?,?,?)',agent,JSON.stringify(dots),JSON.stringify(skipped));
export function choiceView(s:MailService,agent:SqlStorageValue){
  const c=one(s.sql,'SELECT dots,skipped FROM dot_choices WHERE agent_id=?',agent);
  return c && {dots:JSON.parse(String(c.dots)) as string[],skipped:JSON.parse(String(c.skipped)) as Record<string,string>};
}
type Move={a:Row;op:Row;to?:string;was:string;skipped:Record<string,string>};
const openChoices=(s:MailService)=>once(s,'SELECT * FROM dot_choices INDEXED BY dc_open WHERE open=1');
// Only what nobody has taken up can move, and only to a Dot that was named. to: where it can go now, if anywhere.
function moves(s:MailService):Move[]{
  return openChoices(s).flatMap(c=>{
    const a=agentRow(s,c.agent_id),op=currentOperation(s,c.agent_id);
    if(op?.outcome!=='queued' || roomOf(s,String(op.job))?.state!=='open')return [];
    const here=String(a.dot),skipped=JSON.parse(String(c.skipped)),place=placeOf(s,here);
    if(place==='ready')return [];
    let to:string|undefined;
    for(const dot of JSON.parse(String(c.dots)) as string[])if(to===undefined && dot!==here && skipped[dot]!=='refused'){
      const there=placeOf(s,dot);
      if(there==='ready')to=dot;else skipped[dot]=there;
    }
    if(to!==undefined){
      delete skipped[to];
      skipped[here]=place==='unreachable' && op.control_id!=null?'refused':place;
    }
    return [{a,op,to,was:String(c.skipped),skipped}];
  });
}
function moveStart(s:MailService,{a,op,skipped}:Move,to:string,now:number){
  if(op.control_id!=null)park(s,op,a.dot,now);
  const role=savedRole(s,to)!,root=ensureRoot(s,to,{label:to,connectionId:role.binding,role:role.role,roleRevision:role.revision},now);
  let alias=String(a.alias);
  for(let n=1;aliasTaken(s.sql,alias,op.job,a.agent_id);n++)alias=a.requested_effort+'-'+n;
  s.sql.exec('UPDATE dot_agents SET root_id=?1,alias=?2 WHERE agent_id=?3',root.root_id,alias,a.agent_id);
  s.sql.exec('UPDATE dot_operations SET root_id=? WHERE op_id=?',root.root_id,op.op_id);
  if(op.task_id!=null)s.sql.exec('UPDATE messages SET wake_binding=? WHERE id=?',role.binding,op.task_id);
  s.sql.exec('UPDATE dot_seats SET dot=?,again=?,reason=NULL WHERE agent_id=?',to,now,a.agent_id);
  s.audit('pc','dot-move',{worker:a.agent_id,from:a.dot,to,skipped},'ok');
}

// ---------- the one step, and when it is due ----------

export const nextTendDue=(s:MailService,open:Open)=>Math.min(Infinity,...unanswered(s,open).map(x=>x.due),...silentRows(s).map(r=>Number(r.next)),
  ...(moves(s).some(m=>m.to!==undefined)?[0]:[]),...stopsLeft(s).map(r=>Math.min(pendingStops(r.pending_stop).until,Date.now()+STOPS_AGAIN)));
// Inside the caller's transaction. True: something ended or waits now, so what is held for it is to be counted anew.
export function tendDots(s:MailService,now:number){
  let changed=false;
  for(const x of unanswered(s,openControls(s)))if(x.due<=now){
    if(x.since===undefined)ringDot(s,String(x.op.control_id),now,eventOf(x.op.control_id,2));
    else{goSilent(s,x.dot,x.since,now);changed=true;}
  }
  for(const r of silentRows(s))if(Number(r.next)<=now && askAgain(s,r,now))changed=true;
  // Stops that could not reserve a check earlier can ride the next opportunity.
  for(const r of stopsLeft(s))askForStops(s,r.root_id,now);
  // Taken up, or over: it stays with its Dot.
  for(const {agent_id} of openChoices(s))
    if(!one(s.sql,"SELECT 1 FROM dot_operations WHERE agent_id=? AND kind='spawn' AND outcome='queued'",agent_id))s.sql.exec('UPDATE dot_choices SET open=0 WHERE agent_id=?',agent_id);
  for(const m of moves(s)){
    if(m.to!==undefined){moveStart(s,m,m.to,now);changed=true;}
    const skipped=JSON.stringify(m.skipped);
    if(skipped!==m.was)s.sql.exec('UPDATE dot_choices SET skipped=? WHERE agent_id=?',skipped,m.a.agent_id);
  }
  return changed;
}
