import type {MailService} from '../mailbox';
import {agentRow} from './agents';
import {projectOf} from './describe';
import {LEAD_ANSWER,parseParts,type Ask} from './lead.mts';
import {pcStanding,withdrawPcPart,startPcPart} from './pc';
import {ownerStarts,dotReads} from './permission';
import {heldKey,closed,LATER,bodyOf,partTask,nameOf,copyNotice,later,member,openTeams} from './team';
import {dotWorkerAdmin,dotWorkerAnswer} from './service';
import {DOT_WORKER_ID} from './workers.mts';
import {conflict,forbidden} from '../mail/core';
import {one} from '../storage/rows';

// What passes by itself within the hour, or as soon as the owner lets work go on. It is no answer to the lead.
const PASSING=new Set(['worker_limit','worker_controls_paused','quota_insufficient_for_reservation']);

const released=(s:MailService,task:SqlStorageValue)=>s.sql.exec('DELETE FROM state WHERE k=?',heldKey(task));

export async function advanceTeams(s:MailService){
  const due=openTeams(s).filter(x=>x.act && x.due<=Date.now());
  if(!due.length)return;
  const grants=await s.grants.live();
  for(const {t} of due)try{
    await advance(s,String(t.task_id),grants);
  }catch(e){
    // One team that fails must stop neither the others nor the mail that goes out after them.
    s.sql.exec('UPDATE dot_teams SET not_before=? WHERE task_id=?',Date.now()+LATER,t.task_id);
    s.audit('pc','dot-team',{task:t.task_id,error:String(e)},'failed');
  }
}

async function advance(s:MailService,task:string,grants:Awaited<ReturnType<MailService['grants']['live']>>){
  const current=()=>openTeams(s).find(x=>x.act && x.t.task_id===task);
  let team=current();
  if(!team)return;
  if(team.end){
    released(s,task);
    return void s.sql.exec('UPDATE dot_parts SET open=0 WHERE task_id=?',task);
  }
  const {t,lead}=team,job=String(t.job),asked=parseParts(bodyOf(s,team.parts[0].p.ask_id)) as Ask,project=projectOf(s,job);
  const alive=()=>{const l=agentRow(s,lead.agent_id);return l?.retired_at==null && l?.active_task_id===task;};
  const reads=dotReads(s,task),starts=ownerStarts(s);
  for(const {p,x} of team.parts){
    const refuse=(why:string)=>s.sql.exec('UPDATE dot_parts SET refused=? WHERE ask_id=? AND n=?',why,p.ask_id,p.n);
    if(p.agent_id==null && x.until!==undefined && x.until<=Date.now())s.ctx.storage.transactionSync(()=>{
      const now=Date.now(),fresh=pcStanding(s,p.mail_id);
      if(fresh.until===undefined || fresh.until>now)return; // A result may have arrived while another part was starting.
      withdrawPcPart(s,p.mail_id,now);
      if(pcStanding(s,p.mail_id).state==='refused')refuse('request_expired');
    });
    if(x.state!=='waiting')continue;
    const part=asked.parts[Number(p.n)-1],at=String(p.part_job??job),{deadline}=starts,body=partTask(part,project),readOnly=part.needs==='read' || reads;
    const started=(agent:string|null,mail:unknown)=>s.sql.exec('UPDATE dot_parts SET agent_id=?,mail_id=? WHERE ask_id=? AND n=?',agent,String(mail),p.ask_id,p.n);
    if(!DOT_WORKER_ID.test(part.to) && !s.dots.includes(part.to)){
      // Every room has its own label for the same agent of the PC.
      const to=at===job?part.to:one(s.sql,`SELECT there.label FROM console_bindings here JOIN console_bindings there USING(provider_id)
        WHERE here.job=? AND here.label=? AND there.job=?`,job,part.to,at)?.label;
      if(to===undefined){refuse('pc_agent_unavailable');continue;}
      const r=await startPcPart(s,{job:at,team:task,to:String(to),request:String(p.request),body,answer:part.task,readOnly,alive,save:mail=>started(null,mail)});
      if('error' in r)refuse(r.error.message);
      continue;
    }
    const dot=dotOf(s,part.to);
    const guard=()=>{
      const refused=starts.refusal(at,dot);
      return !alive()?conflict('lead_ended'):refused===null?null:forbidden(refused);
    };
    const via={console:true as const,authGuard:()=>null,guard,deadline,readOnly,onTask:started};
    const again=DOT_WORKER_ID.test(part.to)?agentRow(s,part.to):undefined;
    let failed:string|undefined;
    if(again?.state==='busy')s.ctx.storage.transactionSync(()=>{
      if(!member(s,t.task_id,part.to)){failed='worker_busy';return;}
      const r=guard()??dotWorkerAnswer(s,at,part.to,part.task,String(again.attention_message_id),'team:'+p.request,grants,deadline(),started);
      if('error' in r)failed=r.error.message;
    });
    else{
      const r=again?await dotWorkerAdmin(s,'dot-worker-send',{job:at,worker:part.to,body,request:p.request,grants},undefined,via)
        :await dotWorkerAdmin(s,'dot-worker-spawn',{job:at,dot:part.to,request:p.request,apply:true,grants,brief:body,
          workers:[{model:lead.requested_model,effort:lead.requested_effort,count:1}]},undefined,via);
      if('error' in r)failed=r.error.message;
    }
    if(failed!==undefined && PASSING.has(failed))return later(s,task,failed);
    if(failed!==undefined)refuse(failed);
  }
  team=current();
  if(!team || team.parts.some(({x})=>!closed(x)) || !alive())return;
  // The reports and the word that lets the lead go on belong together: it finds them when it reads that word.
  const now=Date.now(),parts=team.parts,ask=String(parts[0].p.ask_id),held=starts.refusal(job,String(lead.dot));
  if(held!==null)return later(s,task,held);
  const undo=new Error();
  try{s.ctx.storage.transactionSync(()=>{
    const missing:string[]=[];
    for(const {p,x} of parts){
      const part=asked.parts[Number(p.n)-1];
      // Keep the sole NOTICE slot for a real late reply. Only generated facts, never worker text, go into an ANSWER.
      if(x.reason==='delivery_unconfirmed'){
        missing.push(nameOf(p,part)+'delivery was not confirmed and no final report arrived. Do not reassign it. Ask the owner to check what ran. A late result will appear in this task’s inbox.');
        s.sql.exec('UPDATE dot_parts SET open=0 WHERE ask_id=? AND n=?',p.ask_id,p.n);
      }else{
        const id=copyNotice(s,p,part,x,job,String(lead.agent_id),String(lead.connection_id),now);
        s.sql.exec('UPDATE dot_parts SET notice_id=?,open=0 WHERE ask_id=? AND n=?',id,p.ask_id,p.n);
      }
    }
    const answer=missing.length?['The wait for the requested parts has ended. See any NOTICEs and the pending status below.',...missing].join('\n'):LEAD_ANSWER;
    const r=dotWorkerAnswer(s,job,String(lead.agent_id),answer,ask,'team:'+ask,grants,starts.deadline());
    if('error' in r){undo.message=r.error.message;throw undo;}
    released(s,task);
  });}catch(e){
    if(e!==undo)throw e;
    later(s,task,undo.message);
  }
}

const dotOf=(s:MailService,to:string)=>DOT_WORKER_ID.test(to)?String(agentRow(s,to)?.dot):to;
