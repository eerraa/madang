import type {MailService} from '../mailbox';
import {seatView} from './seat';
import {turnReport} from '../mail/evidence';
import {bad,bytesOf,MAX_BODY,type Outcome,type Row} from '../mail/core';
import {DOT_WORKER_ID,parseTaskScope} from './workers.mts';
import {describedScope,NEEDS,readsOnly,withScope,type Needs} from './direct.mts';
import {withOutput} from './task-output.mts';
import {LEAD_LIMITS,leadParts,parseParts,PART_LINE,PARTS_MOST,type Ask,type Part} from './lead.mts';
import {descriptionOf,projectOf} from './describe';
import {dotReads,ownerRules} from './permission';
import {PLAN_MAX,planBrief,planRevision,projectKey,savePlan} from '../rooms/plan';
import {displayRoomName} from '../rooms/rooms';
import {CONFIRM_MS,teamOf,agentRow,currentOperation,endsOf} from './agents';
import {pcAgent,pcStanding} from './pc';
import {agentMail} from './queue';
import {one,all} from '../storage/rows';

// What a part says stays in its lead's request, and how it stands follows from the control and the mail it led to: neither is
// kept twice.
export const bodyOf=(s:MailService,id:SqlStorageValue)=>String(one(s.sql,'SELECT body FROM messages WHERE id=?',id)?.body??'');
export const saveTeam=(s:MailService,task:string,job:string,lead:string,helpers:string[],now:number)=>
  s.sql.exec('INSERT INTO dot_teams(task_id,job,lead_id,helpers,created_at) VALUES(?,?,?,?,?)',task,job,lead,JSON.stringify(helpers),now);

// ---------- what the Dot and the lead read ----------

/** What the brief of a lead has besides that of a worker, or undefined for any other. plan: the plan of its project as it stands. */
export const leadTexts=(s:MailService,a:Row)=>{
  const t=teamOf(s,a.active_task_id);
  if(!t)return;
  const key=projectKey(s,String(t.job)),texts={limits:LEAD_LIMITS,parts:leadParts(JSON.parse(String(t.helpers)),key===undefined?undefined:PLAN_MAX),plan:''};
  // Its own conversation keeps what the first turn showed it.
  if(key===undefined || currentOperation(s,a.agent_id)?.kind!=='spawn')return texts;
  knows(s,t,planRevision(s,key));
  return {...texts,plan:planBrief(s,key,t.task_id)};
};
const knows=(s:MailService,t:Row,revision:number)=>{if(Number(t.plan_seen)!==revision)s.sql.exec('UPDATE dot_teams SET plan_seen=? WHERE task_id=?',revision,t.task_id);};

// ---------- the lead asks ----------

export const partTask=(p:Part,{folder,pc}:ReturnType<typeof projectOf>)=>withScope(describedScope(p,pc?null:folder),PART_LINE+(p.output?withOutput(p.task,p.output):p.task));

const limitOf=(s:MailService,o:Row):Needs=>{
  if(dotReads(s,o.task_id))return 'read';
  const described=NEEDS.find(n=>n===descriptionOf(s,o.task_id)?.needs);
  return described??(readsOnly(parseTaskScope(bodyOf(s,o.task_id)))?'read':'edit');
};
// The plan a lead sends is saved at once and answered in the same call. Undefined: its question is something else.
function keepPlan(s:MailService,team:Row,o:Row,text:unknown):Outcome<Record<string,unknown>>{
  const key=projectKey(s,String(team.job));
  if(key===undefined)return bad('plan_refused',{reason:'this room is not connected to a project. Put what is left into your DONE'});
  const saved=savePlan(s,key,text,Number(team.plan_seen),String(o.task_id));
  // Refused for another lead's change, it is shown that one, and knows it from now on.
  knows(s,team,'ok' in saved?saved.ok.revision:planRevision(s,key));
  return 'ok' in saved?{ok:{message:'The plan is saved. Go on with your task in this turn.'}}:saved;
}
// The room of a stage: one of that name in the lead's own project, or a new one. Never one that another lead directs.
function stageRoom(s:MailService,team:Row,stage:string):{wrong:string}|{job?:string;open?:()=>string}{
  const job=String(team.job),at=one(s.sql,'SELECT * FROM console_room_projects WHERE job=?',job),name=displayRoomName(stage);
  if(!at)return {wrong:'this room is not connected to a project, so its parts are done here. Leave stage out'};
  if(one(s.sql,"SELECT 1 FROM console_project_state WHERE host_id=? AND project_id=? AND state IN ('closed','deleted')",at.host_id,at.project_id))return {wrong:'the project is closed'};
  const room=all(s.sql,`SELECT e.job,e.name,r.state FROM console_extra_rooms e JOIN rooms r USING(job) WHERE e.default_job=?`,at.default_job)
    .find(r=>displayRoomName(String(r.name)).toLowerCase()===name.toLowerCase());
  const {hosts}=ownerRules(s),parent=String(at.default_job);
  if(!room)return hosts.nameAvailable(parent,name)?{open:()=>String(hosts.create({hostId:String(at.host_id),projectId:String(at.project_id),roomName:name,requestId:crypto.randomUUID()},'lead').job)}:
    {wrong:'stage needs another name'};
  if(room.job===job)return {};
  if(room.state!=='open')return {wrong:'the room of that stage is closed. Name another stage'};
  if(one(s.sql,`SELECT 1 FROM dot_agents a INDEXED BY da_path_active JOIN dot_teams t ON t.task_id=a.active_task_id WHERE a.retired_at IS NULL AND t.task_id<>?1
      AND (t.job=?2 OR EXISTS(SELECT 1 FROM dot_parts p WHERE p.task_id=t.task_id AND p.part_job=?2))`,team.task_id,room.job) ||
    one(s.sql,'SELECT 1 FROM lead_leases WHERE job=? AND ended_at IS NULL AND expires_at>?',room.job,Date.now()))return {wrong:'another lead directs the room of that stage. Name another stage'};
  return {job:String(room.job)};
}
// The agents of this team that can go on: idle, or with a question of theirs still open.
export const member=(s:MailService,task:SqlStorageValue,id:string)=>one(s.sql,`SELECT a.* FROM dot_agents a WHERE a.agent_id=? AND a.retired_at IS NULL
  AND (a.state='idle' OR a.state='busy' AND a.attention IN ('question','blocked'))
  AND EXISTS(SELECT 1 FROM dot_parts p WHERE p.task_id=? AND p.agent_id=a.agent_id
    AND (a.state='idle' OR p.mail_id=a.active_task_id))`,id,task);
// Undefined: a question for the owner. What Madang can tell at once comes back in the answer of the same call, so that the lead
// puts it right in the same turn.
/** What a lead asks of Madang with a QUESTION: kept is answered in the same call, save goes with the stored mail. Any other question
 *  of it is the owner's. */
export function leadAsks(s:MailService,o:Row,body:string):Outcome<{kept:Record<string,unknown>}|{save:(id:string)=>void}>|undefined{
  const team=teamOf(s,o.task_id),read=team && parseParts(body);
  if(!team || !read)return;
  const wrong=(reason:string)=>bad('parts_refused',{reason});
  if('wrong' in read)return wrong(read.wrong);
  if('plan' in read){
    const plan=keepPlan(s,team,o,read.plan);
    return 'error' in plan?plan:{ok:{kept:plan.ok}};
  }
  const helpers:string[]=JSON.parse(String(team.helpers)),limit=limitOf(s,o),fresh=new Map<string,number>(),project=projectOf(s,String(o.job));
  for(const [i,p] of read.parts.entries()){
    const at=`part ${i+1}: `;
    if(DOT_WORKER_ID.test(p.to)){if(!member(s,o.task_id,p.to))return wrong(at+'that agent has no earlier part of this task, or is not free');}
    else if(!helpers.includes(p.to))return wrong(at+'to is one of '+helpers.map(h=>JSON.stringify(h)).join(', ')+' or the agent ID of an earlier part');
    else if(!s.dots.includes(p.to) && (fresh.has(p.to) || !pcAgent(s,String(o.job),p.to)))return wrong(fresh.has(p.to)?'one part per agent at a time':at+'that agent has no earlier part of this task, or is not free');
    else fresh.set(p.to,(fresh.get(p.to)??0)+1);
    if(NEEDS.indexOf(p.needs)>NEEDS.indexOf(limit))return wrong(at+`this task allows ${JSON.stringify(limit)} at most`);
    if(bytesOf(partTask(p,project))>MAX_BODY)return wrong(at+'the task is too long');
  }
  const had=Number(one(s.sql,'SELECT COUNT(*) AS n FROM dot_parts WHERE task_id=?',o.task_id)!.n);
  if(had+read.parts.length>PARTS_MOST)return wrong(`this task may have ${PARTS_MOST} parts in all, and ${had} are used`);
  const room=read.stage===undefined?{}:stageRoom(s,team,read.stage);
  if('wrong' in room)return wrong(room.wrong);
  return {ok:{save:id=>{
    const stage=room.job ?? (read.parts.every(p=>DOT_WORKER_ID.test(p.to))?undefined:room.open?.());
    read.parts.forEach((p,n)=>{
      // An agent goes on where it was.
      const at=DOT_WORKER_ID.test(p.to)?String(agentRow(s,p.to)!.job):stage;
      s.sql.exec('INSERT INTO dot_parts(ask_id,n,task_id,request,part_job) VALUES(?,?,?,?,?)',id,n+1,o.task_id,crypto.randomUUID(),at===undefined || at===o.job?null:at);
    });
  }}};
}

// ---------- how a part stands ----------

const UNANSWERED:Record<string,string>={
  dot_no_answer:'the Dot did not answer in time. Nothing was done. It may have reached its daily limit: another helper can do it, or you.',
  dot_unreachable:'the connection of this Dot takes no requests now. Nothing was done. Another helper can do it, or you.'};

type State='waiting'|'working'|'done'|'question'|'blocked'|'declined'|'refused'|'ended';
type Standing={state:State;result?:string;reason?:string|null;stage?:string;until?:number;retired?:boolean;reported?:string};
export function standing(s:MailService,p:Row):Standing{
  if(p.refused!=null)return {state:'refused',reason:String(p.refused)};
  if(p.mail_id==null)return {state:p.open?'waiting':'ended'};
  if(p.agent_id==null)return pcStanding(s,p.mail_id);
  const o=one(s.sql,`SELECT o.*,a.retired_at,a.retire_reason,root.dot,r.kind AS said,d.reason AS declined FROM dot_operations o JOIN dot_agents a USING(agent_id) JOIN dot_roots root USING(root_id)
    LEFT JOIN messages r ON r.id=o.result_id LEFT JOIN dot_control_declines d ON d.op_id=o.op_id
    WHERE o.task_id=?1 AND o.kind IN ('spawn','dispatch') OR o.answer_id=?1 ORDER BY o.rowid DESC LIMIT 1`,p.mail_id);
  if(!o)return {state:'ended'};
  // A part that asked and was answered later has said what it asked here: the row stands for that turn only.
  if(o.outcome==='done')return {state:'done',result:String(o.result_id)};
  // Retirement withdraws a sent turn, not the question it already delivered to its team.
  if((o.outcome==='sent' || o.outcome==='withdrawn' && o.report_id!=null) && (o.said==='QUESTION' || o.said==='BLOCKED'))
    return {state:o.said==='BLOCKED'?'blocked':'question',result:String(o.result_id),retired:o.retired_at!=null};
  // A generation-pinned reply is evidence of work, not proof of successful delivery. Preserve both sides of a
  // contradiction for the lead; in particular a claimed seat refusal must not run that part again.
  if(o.result_id!=null && ['DONE','QUESTION','BLOCKED'].includes(String(o.said)) &&
    ['rejected','failed','uncertain','withdrawn'].includes(String(o.outcome)))
    return {state:'blocked',reason:'delivery_conflict',result:String(o.result_id),reported:String(o.said)};
  if(o.outcome==='rejected' || o.outcome==='failed'){
    // A progress REPORT is not a final result, but proves this very turn reached the worker.
    // A previous generation on the same instruction must not count.
    const progress=turnReport(s.sql,o);
    if(progress)return {state:'blocked',reason:'delivery_conflict',result:String(progress),reported:'REPORT'};
    // Nobody took it up: that is Madang's word, not the Dot's.
    return {state:UNANSWERED[String(o.declined)]?'refused':'declined',reason:o.declined as string|null};
  }
  // Whatever it last reported is all there is of its work.
  if(o.retire_reason==='stopped')return {state:'ended',reason:'stopped',result:turnReport(s.sql,o) as string|undefined};
  if(o.outcome==='withdrawn' || o.retired_at!=null)return {state:'ended',reason:o.declined as string|null};
  if(o.outcome==='uncertain'){
    // Bound the team's wait, not the worker's lifetime. A pinned late result can still settle this generation.
    const until=Number(o.updated_at)+CONFIRM_MS;
    return Date.now()<until?{state:'working',stage:'uncertain',reason:'delivery_unconfirmed',until}:
      {state:'blocked',stage:'uncertain',reason:'delivery_unconfirmed'};
  }
  const waits=o.outcome==='queued'?seatView(s,o.agent_id):{};
  return {state:'working',...('waitsForDot' in waits?{reason:'dot_silent'}:'waitsForSeat' in waits&&{reason:'no_seat'})};
}
// Whom a worker answers to: one that was started for a part its lead, a lead that waits for its parts Madang.
export function teamPlace(s:MailService,a:Row){
  const part=one(s.sql,'SELECT task_id FROM dot_parts INDEXED BY dp_agent WHERE agent_id=? LIMIT 1',a.agent_id);
  return {...(part&&{partOf:String(part.task_id)}),
    ...(a.active_task_id!=null && one(s.sql,'SELECT 1 FROM dot_parts INDEXED BY dp_open WHERE task_id=? AND open=1 LIMIT 1',a.active_task_id)&&{waitsForParts:true})};
}
export const closed=(x:Standing)=>x.state!=='waiting' && x.state!=='working';
export const nameOf=(p:Row,part:Part)=>`Part ${p.n} (${[DOT_WORKER_ID.test(part.to)?'':part.to,p.agent_id&&'agent '+p.agent_id].filter(Boolean).join(', ')}) `;
export function copyNotice(s:MailService,p:Row,part:Part,x:Standing,job:string,lead:string,binding:string,now:number){
  const who=nameOf(p,part),raw=x.result?bodyOf(s,x.result):'',retired=x.retired?' (This worker has ended and cannot be continued.)':'';
  const status=x.reported?`BLOCKED: delivery was not confirmed. Check what ran before retrying. The worker reported ${x.reported}`:
    x.state==='done'?'DONE':x.state==='question'?'QUESTION':x.state==='blocked'?'BLOCKED':
    x.state==='declined'?`NOT STARTED: the Dot declined it. ${x.reason??''} Decide whether to ask again, give it to another helper or do it yourself.`:
    x.state==='refused'?'NOT STARTED: '+(UNANSWERED[String(x.reason)]??x.reason):x.reason==='started_without_result'?
      'ENDED: the PC started this part but sent no final report. Check the work before assigning it again.':x.reason==='stopped'?
      `ENDED: this agent stopped without a DONE and cannot be continued. Check the work before assigning it again.${x.result?' Its last report':''}`:'ENDED without a report.';
  // The whole report, also one of 16 KiB: the limit is for what an agent sends, not for these few words around it.
  return agentMail(s,job,lead,who+status+(x.result?': '+raw+retired:''),binding,'team:'+p.request,now,undefined,String(p.ask_id),undefined,true);
}

// ---------- the one step that moves teams on ----------

export const LATER=60_000;
export const heldKey=(task:SqlStorageValue)=>'team_held:'+task;
// The longer it is held, the more rarely it is tried: what stands in its way may never end.
export function later(s:MailService,task:string,error:string){
  const now=Date.now(),[since,said]=(s.get(heldKey(task)) ?? '').split(' ');
  if(said!==error){
    s.note(heldKey(task),`${since || now} ${error}`);
    s.audit('pc','dot-team',{task,error},'later');
  }
  s.sql.exec('UPDATE dot_teams SET not_before=? WHERE task_id=?',now+Math.min(60*LATER,Math.max(LATER,(now-Number(since || now))/2)),task);
}
// The owner lets work go on: whatever was held is tried now.
export const teamsGoOn=(s:MailService)=>s.sql.exec('UPDATE dot_teams SET not_before=0 WHERE task_id IN (SELECT substr(k,11) FROM state WHERE k GLOB ?)',heldKey('*'));
export const nextTeamDue=(s:MailService)=>Math.min(Infinity,...openTeams(s).map(x=>x.due));

// A lead proposed another batch before its carrier refused the resumption. Only if none started can
// the previous owner question be restored. Leave a NOTICE for that next accepted turn, not a new start.
export function refuseUnstartedBatch(s:MailService,lead:Row,o:Row,now:number){
  if(o.result_id==null)return false;
  const parts=all(s.sql,'SELECT * FROM dot_parts WHERE ask_id=? AND task_id=? ORDER BY n',o.result_id,o.task_id);
  if(!parts.length || parts.some(p=>!p.open || p.mail_id!=null))return false;
  const asked=parseParts(bodyOf(s,o.result_id));
  if(!asked || !('parts' in asked))return false;
  for(const p of parts){
    const id=copyNotice(s,p,asked.parts[Number(p.n)-1],{state:'refused',reason:'the carrier declined the preceding lead turn; nobody received this part.'},
      String(o.job),String(lead.agent_id),String(lead.connection_id),now);
    s.sql.exec("UPDATE dot_parts SET open=0,refused='lead_resumption_rejected',notice_id=? WHERE ask_id=? AND n=?",id,p.ask_id,p.n);
  }
  return true;
}

// A late result can arrive after the lead has already gone on. Use the one reserved NOTICE, scoped to
// the original active team, without another dispatch that could interrupt a newer turn.
export function latePart(s:MailService,o:Row,now:number){
  const p=one(s.sql,`SELECT p.*,t.job,t.lead_id,r.connection_id FROM dot_parts p JOIN dot_teams t USING(task_id)
    JOIN dot_agents l ON l.agent_id=t.lead_id AND l.active_task_id=p.task_id AND l.retired_at IS NULL JOIN dot_roots r ON r.root_id=l.root_id
    WHERE p.mail_id=? AND p.agent_id=? AND p.open=0 AND p.notice_id IS NULL`,o.answer_id??o.task_id,o.agent_id);
  if(!p)return;
  const ask=parseParts(bodyOf(s,p.ask_id)),x=standing(s,p);
  if(!ask || !('parts' in ask) || !x.result)return;
  const id=copyNotice(s,p,ask.parts[Number(p.n)-1],x,String(p.job),String(p.lead_id),String(p.connection_id),now);
  s.sql.exec('UPDATE dot_parts SET notice_id=? WHERE ask_id=? AND n=?',id,p.ask_id,p.n);
}

// ---------- the owner's page ----------

// The leads at work in this room, and those of another room (from) that have parts done here: of them only these parts.
export function roomTeams(s:MailService,job:string){
  const called=(room:SqlStorageValue)=>({job:room,room:one(s.sql,'SELECT name FROM console_extra_rooms WHERE job=?',room)?.name??null});
  return all(s.sql,`SELECT * FROM dot_teams WHERE job=?1 OR task_id IN (SELECT task_id FROM dot_parts INDEXED BY dp_job WHERE part_job=?1)
      ORDER BY created_at DESC LIMIT 20`,job).map(t=>{
    const away=t.job!==job;
    const parts=all(s.sql,'SELECT p.*,a.alias FROM dot_parts p LEFT JOIN dot_agents a ON a.agent_id=p.agent_id WHERE p.task_id=? ORDER BY p.rowid',t.task_id).filter(p=>!away || p.part_job===job),bodies=new Map<string,Part[]>();
    const lead=agentRow(s,t.lead_id),active=lead.retired_at==null && lead.active_task_id===t.task_id;
    return {task:t.task_id,...(away && {from:called(t.job)}),lead:t.lead_id,alias:lead.alias,active,...(active && !away && {ends:endsOf(s,t.task_id)}),helpers:JSON.parse(String(t.helpers)),waiting:parts.some(p=>Number(p.open)===1),parts:parts.map(p=>{
      const ask=String(p.ask_id);
      if(!bodies.has(ask))bodies.set(ask,(parseParts(bodyOf(s,ask)) as Ask).parts);
      const {to,purpose,material,needs}=bodies.get(ask)![Number(p.n)-1],x=standing(s,p);
      return {ask,n:p.n,...(p.part_job!=null && !away && called(p.part_job)),to,purpose,material,needs,worker:p.agent_id,alias:p.alias,task:p.mail_id,state:x.state,...(x.stage && {stage:x.stage}),result:x.result??null,reason:x.reason??null};
    })};
  });
}

// act: a team with something to do now, a part to start or to give up, or a lead to go on because all its parts are closed.
// due: when to look again.
export function openTeams(s:MailService){
  return all(s.sql,`SELECT DISTINCT t.* FROM dot_parts p INDEXED BY dp_open JOIN dot_teams t USING(task_id) WHERE p.open=1`).map(t=>{
    const parts=all(s.sql,'SELECT * FROM dot_parts INDEXED BY dp_open WHERE task_id=? AND open=1 ORDER BY n',t.task_id).map(p=>({p,x:standing(s,p)}));
    const lead=agentRow(s,t.lead_id),op=lead && currentOperation(s,t.lead_id);
    const before=Number(t.not_before);
    if(!lead || lead.retired_at!=null || lead.active_task_id!==t.task_id)return {t,parts,lead,end:true,act:true,due:before};
    // A question can reach Madang before the carrier confirms the lead's delivery. Keep it without launching children yet.
    const now=Date.now(),admitted=op?.outcome==='sent',start=admitted && parts.some(({x})=>x.state==='waiting'),
      go=admitted && parts.every(({x})=>closed(x));
    const until=Math.min(Infinity,...parts.map(({x})=>x.until??Infinity)),act=start || go || until<=now;
    return {t,parts,lead,end:false,act,due:act?before:until};
  });
}
