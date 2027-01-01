import type {MailService} from '../mailbox';
import {bytesOf,iso,type Row} from '../mail/core';
import {noteResized} from '../mail/usage';
import {parseTaskScope} from './workers.mts';
import {describedScope,parseDescription,withScope,type OwnerRequest} from './direct.mts';
import {teamOf} from './agents';
import {dotReads} from './permission';
import {one} from '../storage/rows';

// The owner writes a request in the Console as it comes to mind. Whoever starts a worker needs one public line that says what
// it is for, so the Dot describes the request first. Madang alone decides what the task may do, and writes the line above the
// owner's text before any code goes out.

const textOf=(s:MailService,id:SqlStorageValue)=>String(one(s.sql,'SELECT body FROM messages WHERE id=?',id)?.body??'');
// Only a folder project has a folder name; the PC's folderless workspace has a display name instead.
export function projectOf(s:MailService,job:string){
  const p=one(s.sql,`SELECT p.project_id,h.catalog,
      (SELECT name FROM console_folder_projects f WHERE f.host_id=p.host_id AND f.project_id=p.project_id) AS name,
      (SELECT alias FROM console_project_state t WHERE t.host_id=p.host_id AND t.project_id=p.project_id) AS alias
    FROM console_projects p LEFT JOIN console_hosts h ON h.host_id=p.host_id
    WHERE p.job=COALESCE((SELECT default_job FROM console_extra_rooms WHERE job=?1),?1)`,job);
  const listed=p?.catalog && (JSON.parse(String(p.catalog)).projects as {id:string;name:string}[]).find(x=>x.id===p.project_id)?.name;
  const pc=p?.project_id==='pc-workspace';
  const clean=(v:unknown)=>String(v||'').replace(/[\p{Cc}\p{Cs}'\s]+/gu,' ').trim();
  // The folder is what a worker finds on the PC; the title is what the owner calls the project.
  const folder=pc?'':clean(listed||p?.name||p?.alias);
  return {folder,title:clean(p?.alias)||folder,pc,bound:!!p};
}

// As a lead reads it. A CLI room not connected to a project has none.
const projectLabel=({title,pc,bound}:ReturnType<typeof projectOf>)=>pc?'No project':title||(bound?'a project no longer listed':null);

export function roomLabel(s:MailService,job:SqlStorageValue){
  if(job===null)return null;
  const project=projectOf(s,String(job));
  // The page has its own words for the two that have no name.
  return {project:project.title||null,workspace:project.pc,...(project.bound&&!project.pc&&!project.title&&{unlisted:true}),name:one(s.sql,'SELECT name FROM console_extra_rooms WHERE job=?',job)?.name??null};
}

// What a lead has to know to tell whether its work belongs in a room: what it is for, its project, when it was last used and whether
// a lead directs it already. No mail of it.
export function roomBrief(s:MailService,job:string,subject:string,now:number){
  const r=one(s.sql,'SELECT * FROM rooms WHERE job=?',job)!,at=one(s.sql,'SELECT default_job,room_name FROM console_room_projects WHERE job=?',job);
  const project=projectOf(s,String(at?.default_job??job)),day=(v:unknown)=>v==null?null:new Date(Number(v)).toISOString();
  const leads=s.sql.exec('SELECT subject FROM lead_leases WHERE job=? AND ended_at IS NULL AND expires_at>?',job,now).toArray().map(l=>l.subject);
  return {job,state:r.state,project:projectLabel(project),name:at?.room_name??null,note:r.note,createdAt:day(r.created_at),
    lastAt:day(one(s.sql,'SELECT created_at FROM messages WHERE job=? ORDER BY seq DESC LIMIT 1',job)?.created_at),
    continues:r.continues??null,lead:leads.some(l=>l!==subject)?'another':leads.length?'you':null};
}

export const descriptionOf=(s:MailService,task:SqlStorageValue)=>task==null?undefined:one(s.sql,'SELECT * FROM dot_descriptions WHERE task_id=?',task);
export const openDescription=(s:MailService,worker:SqlStorageValue)=>one(s.sql,"SELECT * FROM dot_descriptions WHERE agent_id=? AND state='describing'",worker);
export function saveDescription(s:MailService,task:string,job:string,worker:string,now:number){
  s.sql.exec(`INSERT INTO dot_descriptions(task_id,job,agent_id,state,created_at,updated_at) VALUES(?,?,?,'describing',?,?)`,task,job,worker,now,now);
}
export function ownerRequest(s:MailService,worker:string,task:string):OwnerRequest{
  const last=one(s.sql,`SELECT task_id,job FROM dot_operations WHERE agent_id=? AND kind IN ('spawn','dispatch') AND task_id IS NOT NULL AND task_id<>?
    ORDER BY rowid DESC LIMIT 1`,worker,task),previous=last && parseTaskScope(textOf(s,last.task_id));
  const job=String(one(s.sql,'SELECT job FROM messages WHERE id=?',task)?.job??'');
  return {text:textOf(s,task),folder:projectOf(s,job).folder,...(previous&&{previous})};
}
// The state only moves on from describing, or from described when the start itself does not work.
export function endDescription(s:MailService,task:SqlStorageValue,state:'question'|'refused'|'failed',now:number,
    fields:{question?:string;reason?:string|null;code?:string|null;needs?:string}={}){
  s.sql.exec(`UPDATE dot_descriptions SET state=?,question=?,reason=?,code=?,needs=COALESCE(?,needs),updated_at=?
    WHERE task_id=? AND (state='describing' OR state='described' AND ?='failed')`,
    state,fields.question??null,fields.reason??null,fields.code??null,fields.needs??null,now,task,state);
}

// What a description leads to. Accepted: the task now begins with its public line. Otherwise the request is over.
export function acceptDescription(s:MailService,o:Row,body:string,now:number):boolean{
  const task=String(o.task_id),d=parseDescription(body);
  if(!d){
    endDescription(s,task,'refused',now,{reason:'unreadable'});
    return false;
  }
  if('question' in d){
    endDescription(s,task,'question',now,{question:d.question});
    return false;
  }
  if(d.needs!=='read' && dotReads(s,task)){
    endDescription(s,task,'refused',now,{reason:'needs_permission',needs:d.needs});
    return false;
  }
  const {folder,pc}=projectOf(s,String(o.job)),old=textOf(s,task),text=withScope(describedScope(d,pc?null:folder,!!teamOf(s,task)),old),size=bytesOf(text),longer=size-bytesOf(old);
  s.sql.exec('UPDATE messages SET body=?,bytes=? WHERE id=?',text,size,task);
  noteResized(s.sql,'pc','pc',longer);
  s.set('total_bytes',Number(s.get('total_bytes')??0)+longer);
  s.sql.exec("UPDATE dot_descriptions SET state='described',purpose=?,material=?,needs=?,updated_at=? WHERE task_id=?",
    d.purpose,d.material,d.needs,now,task);
  return true;
}

// For the owner's page. The task's own text is among the room's messages.
export function roomRequests(s:MailService,job:string){
  return s.sql.exec(`SELECT d.*,a.alias,r.dot,CASE WHEN d.state='describing' THEN NULL ELSE m.body END AS body FROM dot_descriptions d JOIN messages m ON m.id=d.task_id
    JOIN dot_agents a ON a.agent_id=d.agent_id JOIN dot_roots r USING(root_id) WHERE d.job=? ORDER BY d.created_at DESC,d.rowid DESC LIMIT 50`,job).toArray()
    .map(d=>({task:d.task_id,worker:d.agent_id,alias:d.alias,dot:d.dot,state:d.state,purpose:d.purpose,material:d.material,needs:d.needs,
      scope:d.purpose===null?null:parseTaskScope(d.body),question:d.question,reason:d.reason,code:d.code,at:iso(d.created_at)}));
}

// The Dot itself has to describe this request before it gets what the start takes.
export const describedByDot=(s:MailService,o:Row)=>o.kind==='answer'?undefined:descriptionOf(s,o.task_id);
