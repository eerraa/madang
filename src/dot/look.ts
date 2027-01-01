import type {MailService} from '../mailbox';
import {bad,bytesOf,forbidden,MAX_BODY,type AgentChange,type Outcome,type Row} from '../mail/core';
import {plainScope,readsOnly,withScope} from './direct.mts';
import {dotReads} from './permission';
import type {RequestContext} from './queue';
import {parseTaskScope} from './workers.mts';
import {trustEnabled,verifyRoleManagement} from '../access/trust';
import {managedReference} from '../work/store';
import {isPart,mailCounts} from './agents';
import {TEAM_QUESTION,teamAnswer,turnReport} from '../mail/evidence';
import {takenFrom,checksOf,originalTask} from './chain';
import {one} from '../storage/rows';

// Who looks at a worker's result before it counts. A worker that is shown its own result again finds what it left out, but hardly
// what it misread; a new one that takes it over without having seen how it was done finds both. The owner chooses for each Dot:
//   new    a new worker takes the result over, and what it hands in is the end
//   until  the same, and as long as the new worker has put something right, another new one takes over from it
//   again  the worker gets it back once, to hold it against its assignment as someone who has to accept it would
//   off    nobody: the first DONE is the end
// Work that only reads, and a result whose worker says it changed nothing, is never looked at again: there is nothing to put right.
// Nothing here counts checks, names an order or depends on the reasoning effort: what there is to look at, and whether there is
// more to do, stays the worker's own judgement. The Dot sees none of this.
export const LOOKS=['new','until','again','off'] as const;
export type Look=typeof LOOKS[number];
const DEFAULT:Look='new';
const key=(dot:string)=>'dot_look:'+dot;
export const lookOf=(s:MailService,dot:unknown):Look=>LOOKS.find(v=>v===s.get(key(String(dot))))??DEFAULT;
export function chooseLook(s:MailService,dot:string,look:Look,actor:string):Look{
  if(lookOf(s,dot)!==look){
    s.set(key(dot),look);
    s.audit('pc','dot-look',{dot,look,actor},'ok');
  }
  return look;
}
export async function lookAdmin(s:MailService,input:Record<string,unknown>):Promise<Outcome<Record<string,unknown>>>{
  const dot=String(input.dot??''),look=LOOKS.find(v=>v===input.look);
  if(!s.dots.includes(dot))return bad('dot_unknown');
  if(input.look===undefined)return {ok:{dot,look:lookOf(s,dot)}};
  if(!look)return bad('invalid_request');
  if(trustEnabled(s.sql))try{
    (await verifyRoleManagement(s.sql,s.env.PUBLIC_ORIGIN.replace(/\/$/,''),{op:'dot-look',dot,look},input.management))();
  }catch{return forbidden('owner_proof_required');}
  return {ok:{dot,look:chooseLook(s,dot,look,'host')}};
}

// The word a new worker begins its report with when it has put something right (REPLACES).
const changed=(report:unknown)=>/^\W*CHANGED\b/i.test(String(report));
// The word any worker begins its result with when it has changed nothing (dot/workers.mts).
const unchanged=(report:unknown)=>/^\W*UNCHANGED\b/i.test(String(report));
// Only so that handing on cannot go on for ever.
const MOST=5;
// Who looks at this result: a new worker, the same one or nobody. It goes back to the same worker once at most. Managed work of a
// Dot worker only reads, and its lead reviews it.
export function looker(s:MailService,a:Row,o:Row,report:unknown):Exclude<Look,'until'>{
  // A terminal unchanged report (or a disabled review) needs no walk back through earlier handoffs.
  if(unchanged(report))return 'off';
  const look=lookOf(s,a.dot);
  if(look==='off' || one(s.sql,'SELECT 1 FROM dot_no_look WHERE task_id=?',o.task_id) || isPart(s,o.task_id))return 'off';
  const handed=handovers(s.sql,o.task_id);
  if(handed>0 && !(look==='until' && changed(report) && handed<MOST) ||
    dotReads(s,o.task_id) || readsOnly(parseTaskScope(textOf(s.sql,o.task_id))))return 'off';
  return look!=='again' && o.look_id==null?'new':'again';
}

// ---------- the same worker looks again ----------

export const LOOK_AGAIN='This does not count as finished yet. Open the owner instruction and the files it names again, as if someone else had done the work and you had to accept it. '+
  "Where does the result depart from what was asked or from the project's own rules, and where do you only assume that it holds? Settle those points by running, measuring or looking at what is there now, not from memory. "+
  'Put right what falls short, change only what you have shown to be wrong, and see for yourself that it holds. '+
  'Then send DONE again with the same clientRequestId: what you have seen for yourself, and what is still open.';
// A send repeated because its answer was lost gets that answer again. Later the same words are the worker's next DONE.
const REPEAT_MS=60_000;
// The first DONE of the turn is kept as a progress report, and the answer of the same call sends the worker back. Returns
// nothing when this DONE ends the turn.
export function lookAgain(s:MailService,a:Row,o:Row,body:unknown,now:number):AgentChange|undefined{
  const answer={message:LOOK_AGAIN};
  if(o.look_id!=null)return one(s.sql,'SELECT 1 FROM messages WHERE id=? AND body=? AND created_at>?',o.look_id,String(body),now-REPEAT_MS)?
    {stored:false,answer}:undefined;
  if(looker(s,a,o,body)==='off')return;
  return {answer,as:{kind:'REPORT',crid:`REPORT-${o.control_id}-first`,strict:null},commit:id=>{
    s.sql.exec('UPDATE dot_operations SET look_id=?,updated_at=? WHERE op_id=?',id,now,o.op_id);
  }};
}

// ---------- the lead adds something to a task at work ----------

// Nothing wakes a worker at work. The answer to its next REPORT tells it what was added, and mail it reads at its start says so too.
// That answer can get lost, so the worker confirms the last addition it has got in the request ID of its DONE. A DONE that leaves
// one out is kept as a report and answered with what was added. Then the task goes on as if it had been asked at first.
export const ADDED_MAX=4096;
const ADDED='This does not count as finished yet. While you were at work the following was added to the task. It stays within the scope of the first line. '+
  'Do what it asks unless you have done so already, also where that means changing what you have. Then send DONE again with the same clientRequestId, '+
  'as the whole result of the task, and say in it what became of this.';
// Longer than a worker goes on repeating a DONE whose answer was lost. One that has done what was added says so, in other words than before.
const LOST_MS=15*60_000;
// Why the task a worker is at takes nothing more now, or null when it does. The Console asks the same before the owner writes anything.
//   asks      it waits for the owner's answer
//   parts     it leads, and waits for what others do for it
//   lead      it does a part of a lead's task, and waits for the lead's answer
//   none      its task is over, or it has none
//   lost      it would never get it: its turn has ended, or its Dot has refused the start after all
//   starting  it takes a result over: until it has started for certain, the task may still go back to the worker that had finished it
//   managed   managed work is told by its own lead
export type NoAddition='asks'|'parts'|'lead'|'none'|'lost'|'starting'|'managed';
export function noAddition(s:MailService,a:Row,o:Row|undefined,stopped:boolean):NoAddition|null{
  const task=a.active_task_id;
  if(a.attention && a.attention!=='uncertain')
    return !one(s.sql,`SELECT 1 FROM messages m WHERE m.id=? AND ${TEAM_QUESTION}`,a.attention_message_id)?'asks':isPart(s,task)?'lead':'parts';
  if(task==null || a.state!=='busy' && a.state!=='spawning' || !o || o.task_id!==task)return 'none';
  if(stopped || o.outcome!=='queued' && !mailCounts(o))return 'lost';
  if(o.result_id)return 'none';
  if(o.kind==='spawn' && o.outcome!=='sent' && takenFrom(s.sql,task)!==undefined)return 'starting';
  return managedReference(s.sql,task)?'managed':null;
}
export const addNote=(s:MailService,task:SqlStorageValue,mail:string,{controller,request}:RequestContext)=>
  s.sql.exec('INSERT INTO dot_added(task_id,message_id,controller,request) VALUES(?,?,?,?)',task,mail,controller,request);
// By the lead's request alone: the worker may have been at another task since.
export const addedBy=(s:MailService,{controller,request}:RequestContext)=>one(s.sql,`SELECT d.task_id,d.message_id,m.to_ FROM dot_added d JOIN messages m ON m.id=d.message_id
  WHERE d.controller=? AND d.request=?`,controller,request);
const doneId=(o:Row,mail:SqlStorageValue)=>`DONE-${o.control_id}-${mail}`;
// The request ID of a DONE as it is stored, and the addition it confirms.
export function confirming(crid:string){
  const [,done=crid,seen]=/^(DONE-m\d+)-(m\d+)$/.exec(crid)??[];
  return {done,seen};
}
const HELD='REPORT-%-added-%';
// held: the worker's DONE was answered with it.
const additions=(sql:SqlStorage,task:SqlStorageValue)=>sql.exec(`SELECT m.id,m.seq,m.body,d.told_id,t.client_request_id LIKE '${HELD}' AS held
  FROM dot_added d CROSS JOIN messages m ON m.id=d.message_id LEFT JOIN messages t ON t.id=d.told_id WHERE d.task_id=? ORDER BY m.seq`,task).toArray();
const quoted=(text:string,rows:Row[])=>[text,...rows.map(r=>quote('added',plain(r.body)))].join('\n\n');
// The worker has these now, as if it had read them in its mail.
const tell=(s:MailService,o:Row,rows:Row[],report:string,now:number)=>{
  for(const r of rows){
    s.sql.exec('UPDATE dot_added SET told_id=? WHERE task_id=? AND message_id=?',report,o.task_id,r.id);
    s.sql.exec('UPDATE messages SET delivered_at=? WHERE id=? AND delivered_at IS NULL',now,r.id);
  }
};
export function toldAddition(s:MailService,o:Row,body:unknown,seen:unknown,now:number):AgentChange|undefined{
  const all=additions(s.sql,o.task_id),upTo=Number(all.find(r=>r.id===seen)?.seq??0);
  if(!all.length)return;
  const open=all.filter(r=>!r.held && Number(r.seq)>upTo);
  // The answer to the same send was lost: it gets that again, with what has come since.
  const told=one(s.sql,`SELECT d.told_id FROM dot_added d JOIN messages m ON m.id=d.told_id WHERE d.task_id=? AND m.body=? AND m.created_at>?
    AND m.client_request_id LIKE ? ORDER BY m.seq DESC LIMIT 1`,o.task_id,String(body),now-LOST_MS,`REPORT-${o.control_id}-added-%`)?.told_id;
  const rows=all.filter(r=>open.includes(r) || told!==undefined && r.told_id===told);
  if(!rows.length)return;
  const answer={message:quoted(ADDED,rows)};
  if(!open.length)return {stored:false,answer};
  return {answer,as:{kind:'REPORT',crid:`REPORT-${o.control_id}-added-${open[0].id}`,strict:null},commit:id=>{
    tell(s,o,rows,id,now);
    s.sql.exec('UPDATE dot_operations SET updated_at=? WHERE op_id=?',now,o.op_id);
  }};
}
// Goes with the answer to a report, and again when the same report is repeated because that answer was lost.
export function addedMeanwhile(s:MailService,o:Row,report:string,now:number):{added?:string}{
  const rows=additions(s.sql,o.task_id).filter(r=>r.told_id==null || r.told_id===report),last=rows.at(-1);
  if(!last)return {};
  tell(s,o,rows.filter(r=>r.told_id==null),report,now);
  return {added:quoted('The following was added to the task while you were at work. It stays within the scope of the first line. Take it into what you do from here on, '+
    `and say in your result what became of it. Send your DONE with clientRequestId:"${doneId(o,last.id)}"; that tells Madang you have got this.`,rows)};
}
// The same for one that is already there when the worker reads its mail.
export const readAddition=(s:MailService,o:Row,mail:SqlStorageValue)=>one(s.sql,'SELECT 1 FROM dot_added WHERE task_id=? AND message_id=?',o.task_id,mail)?
  {addition:`This was added to task ${o.task_id} and is part of it, within the scope of its first line. Send your DONE with clientRequestId:"${doneId(o,mail)}", or with the ID that a later addition names.`}:{};

// ---------- a new worker takes the result over ----------

export const skipLook=(s:MailService,task:SqlStorageValue)=>s.sql.exec('INSERT OR IGNORE INTO dot_no_look(task_id) VALUES(?)',task);
export {takenFrom} from './chain';
function handovers(sql:SqlStorage,task:SqlStorageValue){
  let n=0;
  for(let from;(from=takenFrom(sql,task))!==undefined;n++)task=from;
  return n;
}
export const saveTakeover=(s:MailService,task:SqlStorageValue,by:SqlStorageValue)=>s.sql.exec('INSERT INTO dot_takeovers(task_id,by_task_id) VALUES(?,?)',task,by);
// For the owner's side, beside a task or an answer to it: the task that goes on from it, and the one it goes on from. A new
// worker that never started takes nothing over.
export function passedOn(sql:SqlStorage,task:SqlStorageValue){
  const by=one(sql,`SELECT t.by_task_id,m.to_ FROM dot_takeovers t JOIN messages m ON m.id=t.by_task_id WHERE t.task_id=?
    AND NOT EXISTS(SELECT 1 FROM dot_operations WHERE task_id=t.by_task_id AND kind='spawn' AND
      (outcome='failed' OR outcome='withdrawn' AND claim_id IS NULL))`,task),from=takenFrom(sql,task);
  const refused=from===undefined?undefined:one(sql,`SELECT o.*,d.reason FROM dot_operations o LEFT JOIN dot_control_declines d USING(op_id)
    WHERE o.task_id=? AND o.kind='spawn' AND o.outcome='rejected'`,task);
  return {...(by&&{takenOverBy:{task:by.by_task_id,worker:by.to_}}),...(from!==undefined&&{takesOver:from}),
    ...(refused&&{deliveryConflict:{reportId:refused.report_id,evidenceId:refused.result_id??refused.look_id??turnReport(sql,refused),reason:refused.reason}})};
}
// Only a settled DONE replaces a result. A refusal, a question and a stopped check leave the previous one in place.
const finished=(sql:SqlStorage,task:SqlStorageValue)=>one(sql,`SELECT m.id,m.seq,m.body,m.created_at FROM dot_operations o JOIN messages m ON m.id=o.result_id
  WHERE o.task_id=? AND o.outcome='done' AND m.kind='DONE' ORDER BY o.rowid DESC LIMIT 1`,task);
export function lastResult(sql:SqlStorage,task:SqlStorageValue){
  let result=finished(sql,task);
  for(const next of checksOf(sql,task)){
    const done=finished(sql,next.task);
    if(!done)break;
    result=done;
    task=next.task;
  }
  return result && {task,body:finalReport(sql,task,result.body),at:Number(result.created_at)};
}

// The result a task stands with when whoever took it over changed nothing: that one wrote only what it saw (REPLACES).
export function keptResult(sql:SqlStorage,task:SqlStorageValue):Row|undefined{
  const last=(id:SqlStorageValue)=>one(sql,`SELECT m.id,m.seq,m.body FROM dot_operations o JOIN messages m ON m.id=o.result_id
    WHERE o.task_id=? AND m.kind='DONE' ORDER BY o.rowid DESC LIMIT 1`,id);
  let kept:Row|undefined;
  for(let at:SqlStorageValue|undefined=task,r=last(task);r && unchanged(r.body);){
    at=takenFrom(sql,at!);
    r=at===undefined?undefined:last(at);
    if(r)kept=r;
  }
  return kept;
}
// What is known of a finished task, in one text.
export function finalReport(sql:SqlStorage,task:SqlStorageValue,report:unknown){
  const kept=keptResult(sql,task);
  return kept?`${String(kept.body).trim()}\n\nChecked by another worker: ${String(report).trim()}`:String(report??'').trim();
}

const TAKE_OVER='Another worker has done the task below and says it is finished. You have not seen how it was done. Take it over: '+
  'find out whether the result does what was asked, and put right what does not. '+
  "What it created or changed within the scope of the first line is still this task's work, so correcting it is within that scope. Nothing else is added to the scope.";
const ANSWERS='The owner answered these questions while it was being done. The answers are part of the task:';
const EARLIER='Before this the owner had asked for the following, and it is done. It is only here to make the task clear:';
const CLAIM='What it has done is in the project as it is now. This is its report, a claim and not a proof:';
const SEE='See for yourself by running, measuring or looking at the result; that its own tests pass is not enough. Look for what was asked and is missing, '+
  'for cases that break in real use, for project rules that are not kept and for changes nobody asked for. Keep what is right, change only what a fault needs, '+
  'and see for yourself that the result holds afterwards.';
const REPLACES='Begin your report with the line CHANGED or UNCHANGED, for whether you changed the result, and add NOT CHECKED to that line when the checks it needs could not run. '+
  'After UNCHANGED the report above stays the answer and the owner reads it with yours: do not repeat it. Say only what you saw hold, what in it is not right and what is still open. '+
  'After CHANGED the owner reads yours in place of it: write the whole answer to the task, with what there is now, what you saw hold, what you changed and what is still open.';
const REPORT_MIN=1024;

// Quoted text cannot close the tag it stands in.
const plain=(text:unknown)=>String(text??'').replace(/<(?=\/?(?:task|answers|earlier|report|added)>)/gi,'\u2039').trim();
const quote=(name:string,text:string)=>`<${name}>\n${text}\n</${name}>`;
function cut(text:string,max:number){
  const bytes=new TextEncoder().encode(text);
  return bytes.length<=max?text:new TextDecoder().decode(bytes.slice(0,max-3)).replace(/\uFFFD+$/,'')+'\u2026';
}
const textOf=(sql:SqlStorage,id:SqlStorageValue)=>String(one(sql,'SELECT body FROM messages WHERE id=?',id)?.body??'');
// What the owner wrote for a task, without its scope line, and what they answered while it was being done. What Madang told a lead
// about its parts is no answer of theirs.
function asked(sql:SqlStorage,task:SqlStorageValue):{request:string;answers:string[]}{
  const from=takenFrom(sql,task),body=textOf(sql,task);
  const {request,answers}=from===undefined?{request:plain(parseTaskScope(body)===null?body:body.slice(body.indexOf('\n')+1)),answers:[]}:asked(sql,from);
  const later=additions(sql,task).map(r=>'\n\nAdded while it was being done:\n'+plain(r.body)).join('');
  return {request:request+later,answers:[...answers,...sql.exec(`SELECT q.body AS question,a.body AS answer FROM messages q INDEXED BY msg_reply CROSS JOIN messages a INDEXED BY msg_reply ON a.reply_to=q.id
    WHERE q.reply_to=? AND q.principal='cloud' AND a.principal='pc' AND a.kind='ANSWER'
      AND NOT ${teamAnswer('a')} AND NOT EXISTS(SELECT 1 FROM mail_set_aside h WHERE h.message_id=a.id) ORDER BY a.seq`,task).toArray()
    .map(r=>`Question: ${plain(r.question)}\nAnswer: ${plain(r.answer)}`)]};
}
// The original worker gets the check just on its next task. Keep room for every correction and the last verdict.
const CHECKED='Another worker checked your last result. Its report is below and replaces yours where they differ. Read a file again before you edit it, and undo none of its corrections unless the owner asks for it.';
export function checkedReport(sql:SqlStorage,o:Row,space:number){
  if(o.kind!=='dispatch')return '';
  const previous=one(sql,`SELECT p.task_id FROM dot_operations p WHERE p.agent_id=? AND p.kind IN ('spawn','dispatch')
    AND p.rowid<(SELECT rowid FROM dot_operations WHERE op_id=?) AND p.outcome NOT IN ('rejected','failed','withdrawn')
    ORDER BY p.rowid DESC LIMIT 1`,o.agent_id,o.op_id);
  if(!previous?.task_id)return '';
  const parts:string[]=[];
  for(const {task} of checksOf(sql,previous.task_id)){
    for(const added of additions(sql,task))parts.push('Added while it was being done: '+plain(added.body));
    const done=finished(sql,task);
    if(done)parts.push(plain(done.body));
  }
  const wrap=(text:string)=>'\n\n'+CHECKED+'\n'+quote('report',text);
  const left=space-bytesOf(wrap(''))-2*(parts.length-1);
  if(!parts.length || left<3*parts.length)return '';
  // Short additions release the rest of their share to longer reports.
  if(bytesOf(parts.join('\n\n'))<=space-bytesOf(wrap('')))return wrap(parts.join('\n\n'));
  let available=left;
  const sizes=parts.map((p,i)=>({i,size:bytesOf(p)})).sort((a,b)=>a.size-b.size);
  for(const [n,{i,size}] of sizes.entries()){
    const share=Math.floor(available/(sizes.length-n));
    if(size>share)parts[i]=cut(parts[i],share);
    available-=Math.min(size,share);
  }
  return wrap(parts.join('\n\n'));
}

// Earlier work belongs to the original conversation. Its final text can belong to a later checker.
function* before(sql:SqlStorage,task:SqlStorageValue):Generator<string>{
  for(const {task_id:t} of sql.exec(`SELECT p.task_id FROM dot_operations o JOIN dot_operations p ON p.agent_id=o.agent_id AND p.rowid<o.rowid
      WHERE o.task_id=? AND o.kind IN ('spawn','dispatch') AND p.kind IN ('spawn','dispatch') AND p.task_id IS NOT NULL
        AND p.outcome NOT IN ('rejected','failed','withdrawn') ORDER BY p.rowid DESC`,originalTask(sql,task)).toArray()){
    const done=lastResult(sql,t);
    if(done)yield `Request: ${asked(sql,done.task).request}\nReport: ${plain(done.body)}`;
  }
}
// The task of the new worker, under the public scope line of the finished one, or nothing when that leaves no room for the
// report. Of what was asked before, the latest that still fits is in it.
export function takeoverTask(s:MailService,task:SqlStorageValue,report:string):string|undefined{
  const {sql}=s,scope=parseTaskScope(textOf(sql,task)),{request,answers}=asked(sql,task);
  if(scope===null)return;
  const write=(said:string,earlier:string[])=>withScope(plainScope(scope),[TAKE_OVER,quote('task',request),
    ...(answers.length?[ANSWERS,quote('answers',answers.join('\n\n'))]:[]),
    ...(earlier.length?[EARLIER,quote('earlier',earlier.join('\n\n'))]:[]),
    CLAIM,quote('report',said),SEE,REPLACES].join('\n\n'));
  const left=MAX_BODY-bytesOf(write('',[]));
  if(left<REPORT_MIN)return;
  const said=cut(plain(report),left);
  let text=write(said,[]);
  const earlier:string[]=[];
  for(const e of before(sql,task)){
    const next=write(said,[e,...earlier]);
    if(bytesOf(next)>MAX_BODY)break;
    earlier.unshift(e);
    text=next;
  }
  return text;
}

// A history loss can move a waiting turn to uncertain. Never arm a timer for a turn we cannot retry.
export const dueLooks=`FROM dot_pending_looks p CROSS JOIN dot_operations o ON o.op_id=p.op_id WHERE p.again IS NOT NULL AND o.outcome='sent'`;
