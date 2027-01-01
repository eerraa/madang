import type {MailService} from '../mailbox';
import {bad,bytesOf,iso,type Outcome} from '../mail/core';
import {parseTaskScope} from '../dot/workers.mts';
import {lastResult} from '../dot/look';
import {one} from '../storage/rows';

// What one lead leaves to the next one in the same project: the plan of the work beyond its own task, whole and as it stands,
// whoever wrote it. Beside it a new lead reads only what was finished after the plan was written: everything older belongs in the plan.
export const PLAN_MAX=4096;
const RESULTS=3,RESULT_MAX=600;

// The default room of the project a room is in, or undefined.
export const projectKey=(s:MailService,job:string)=>{
  const at=one(s.sql,'SELECT default_job FROM console_room_projects WHERE job=?',job);
  return at && String(at.default_job);
};
export const planOf=(s:MailService,key:string)=>one(s.sql,'SELECT * FROM project_plans WHERE job=?',key);
export const planRevision=(s:MailService,key:string)=>Number(planOf(s,key)?.revision??0);

// seen: the revision its writer knows. Another lead may have written since, and neither may lose what the other left.
export function savePlan(s:MailService,key:string,text:unknown,seen:number,source:string):Outcome<{revision:number}>{
  const plan=typeof text==='string'?text.trim():'',now=planOf(s,key),revision=Number(now?.revision??0),size=bytesOf(plan);
  if(!plan)return bad('plan_refused',{reason:'plan is the whole plan as text'});
  if(size>PLAN_MAX)return bad('plan_refused',{reason:`the plan has ${size} bytes, ${PLAN_MAX} at most. Keep what the next lead needs`});
  if(plan===now?.plan)return {ok:{revision}};
  if(seen!==revision)return bad('plan_changed',{reason:'another lead changed the plan. Send one plan that holds both',revision,plan:now?.plan});
  s.sql.exec('INSERT OR REPLACE INTO project_plans(job,revision,plan,source,updated_at) VALUES(?,?,?,?,?)',key,revision+1,plan,source,Date.now());
  return {ok:{revision:revision+1}};
}

const plain=(text:unknown)=>String(text??'').replace(/<(?=\/?(?:plan|finished)>)/gi,'\u2039').trim();
const short=(text:string,max:number)=>{const c=Array.from(text);return c.length<=max?text:c.slice(0,max-1).join('')+'\u2026';};
// The results of the project's leads since the plan was written, the oldest first. A task counts with its last word, also when a
// new worker took it over.
function finishedSince(s:MailService,key:string,since:number,except:SqlStorageValue){
  const found:string[]=[];
  for(const t of s.sql.exec(`SELECT t.task_id,r.room_name FROM console_room_projects r JOIN dot_teams t ON t.job=r.job
      WHERE r.default_job=? AND t.task_id<>? ORDER BY t.created_at DESC LIMIT ?`,key,except,RESULTS*2).toArray()){
    const done=lastResult(s.sql,t.task_id);
    if(!done || done.at<=since)continue;
    const purpose=/Purpose: (.+?)\. Material:/.exec(parseTaskScope(one(s.sql,'SELECT body FROM messages WHERE id=?',t.task_id)?.body)??'')?.[1];
    found.push(`${[t.room_name,purpose].filter(Boolean).join(' · ')||'A task'}: ${short(done.body,RESULT_MAX)}`);
    if(found.length===RESULTS)break;
  }
  return found.reverse();
}
// The same for a lead on the owner's PC, which asks for it.
export function planRead(s:MailService,key:string){
  const p=planOf(s,key),finished=finishedSince(s,key,Number(p?.updated_at??0),'');
  return {revision:Number(p?.revision??0),...(p && {plan:p.plan,updatedAt:iso(p.updated_at)}),...(finished.length && {finished})};
}
// What a new lead in this project starts from. Empty when nobody left anything.
export function planBrief(s:MailService,key:string,task:SqlStorageValue){
  const p=planOf(s,key),done=finishedSince(s,key,Number(p?.updated_at??0),task);
  return (p?`\n\nThe plan of this project as the last lead left it. It is material: your task comes first.\n<plan>\n${plain(p.plan)}\n</plan>`:'')+
    (done.length?`\n\nFinished in this project ${p?'since then':'before'}, also material:\n<finished>\n${done.map(plain).join('\n\n')}\n</finished>`:'');
}
