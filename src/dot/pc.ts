import type {MailService} from '../mailbox';
import {conflict,type Outcome} from '../mail/core';
import {DAY} from '../mail/core';
import {openRoom,pcProfile,startTurn} from '../console-api/agent';
import {cancelTasks,Problem} from '../console-api/policy';
import {hintHosts,online} from '../console-api/host';
import {ownerRules} from './permission';
import {sha256Hex} from '../mail/webhook';
import {one} from '../storage/rows';
import {storeMessage} from '../mail/store';

// A part of a lead's task that an agent on the owner's PC does (dot/team.ts). It goes the way of work the owner sends that agent
// from the Console: the same rules, the same queue, the same start on the PC. Its mail is all that names it: it is no Dot worker.
const START_WITHIN=15*60_000;

function find(s:MailService,job:string,label:string){
  const room=s.dots.includes(label)?undefined:openRoom(s.sql,job),profile=room && pcProfile(s.sql,job,label);
  if(!room?.host_id || !profile)return;
  const {policy,hosts}=ownerRules(s);
  return {policy,room,profile,catalog:hosts.catalog(String(room.host_id))};
}
export const pcAgent=(s:MailService,job:string,label:string)=>!!find(s,job,label);
const refusal=(a:ReturnType<typeof find>):string|null=>{
  if(!a)return 'pc_agent_not_found';
  if(!online(a.room.host_seen))return 'pc_offline';
  return a.catalog?.providers.find(p=>p.id===a.profile.provider_id)?.available?null:'pc_agent_unavailable';
};
// What that agent asked last in this team and still waits for. Without such a question it gets the part as a task of its own. The PC
// closes the conversation of an agent that was blocked.
const asked=(s:MailService,team:SqlStorageValue,label:string)=>one(s.sql,`SELECT t.instruction,r.id FROM dot_parts p JOIN console_tasks t ON t.id=p.mail_id
  JOIN messages m ON m.id=t.id JOIN messages r INDEXED BY msg_reply ON r.reply_to=t.instruction AND r.job=t.job AND r.kind=t.state AND r.seq>m.seq
  WHERE p.task_id=? AND t.target=? AND t.state='QUESTION' AND NOT EXISTS(SELECT 1 FROM messages x WHERE x.supersedes=t.instruction)
    AND NOT EXISTS(SELECT 1 FROM console_tasks later WHERE later.instruction=t.instruction AND later.rowid>t.rowid) ORDER BY p.rowid DESC LIMIT 1`,team,label);

export async function startPcPart(s:MailService,{job,team,to,request,body,answer,readOnly,alive,save}:{job:string;team:string;to:string;
  request:string;body:string;answer:string;readOnly:boolean;alive:()=>boolean;save:(mail:string)=>void}):Promise<Outcome<string>>{
  const digest=await sha256Hex('part:'+request);
  try{
    const r=s.ctx.storage.transactionSync(():Outcome<string>=>{
      const a=find(s,job,to),refused=!alive()?'lead_ended':refusal(a);
      if(refused!==null)return conflict(refused);
      const {policy,profile,catalog}=a!,now=Date.now(),question=asked(s,team,to),first=question?String(question.instruction):null;
      const sent=storeMessage(s,'pc',{job,to,kind:question?'ANSWER':'INSTRUCTION',body:question?answer:body,replyTo:question?.id??null,
        clientRequestId:'part:'+request},undefined,'',undefined,digest);
      // Everything after the mail throws, so that a part that cannot start leaves no mail behind.
      if('error' in sent)throw new Problem(409,sent.error.message);
      const id=String(sent.ok.id);
      startTurn(s.sql,policy,catalog,{job,to,id,digest,instruction:first??id,now,expires:now+DAY,
        providerId:profile.provider_id,base:first,source:first,readOnly});
      save(id);
      return {ok:id};
    });
    if('ok' in r)hintHosts(s.ctx);
    return r;
  }catch(e){
    if(e instanceof Problem)return conflict(e.message);
    throw e;
  }
}

export type PcStanding={state:'working'|'done'|'question'|'blocked'|'refused'|'ended';result?:string;reason?:string|null;stage?:string;until?:number};
// until: when Madang stops waiting for it, because nobody has started it by then or its time is over.
export function pcStanding(s:MailService,mail:SqlStorageValue):PcStanding{
  const t=one(s.sql,'SELECT t.*,m.seq,m.created_at FROM console_tasks t JOIN messages m ON m.id=t.id WHERE t.id=?',mail),state=String(t?.state);
  if(!t)return {state:'ended'};
  if(['DONE','QUESTION','BLOCKED'].includes(state)){
    const r=one(s.sql,'SELECT id FROM messages INDEXED BY msg_reply WHERE reply_to=? AND job=? AND kind=? AND seq>? ORDER BY seq LIMIT 1',t.instruction,t.job,state,t.seq);
    return {state:state.toLowerCase() as 'done'|'question'|'blocked',result:r && String(r.id)};
  }
  if(['awaiting','queued','claimed','pc_wait','started','uncertain'].includes(state))
    return {state:'working',stage:state,until:t.report==null?Math.min(Number(t.created_at)+START_WITHIN,Number(t.expires)):Number(t.expires)};
  // The PC reports a start before anything runs. Without that report it never began.
  if(t.report!=null)return {state:'ended',reason:'started_without_result'};
  return {state:'refused',reason:String(one(s.sql,"SELECT state FROM console_approvals WHERE id=? AND kind='read'",mail)?.state)==='denied'?'approval_denied':
    state==='expired'?'request_expired':'request_stopped'};
}
// Takes back what a PC agent still has of a team: the PC stops it, and what it asked waits for nobody.
export function withdrawPcPart(s:MailService,mail:SqlStorageValue,now:number){
  const t=one(s.sql,'SELECT * FROM console_tasks WHERE id=?',mail);
  if(!t || one(s.sql,'SELECT 1 FROM messages WHERE supersedes=?',t.instruction) ||
    one(s.sql,'SELECT state FROM console_tasks WHERE instruction=? ORDER BY rowid DESC LIMIT 1',t.instruction)?.state==='DONE')return;
  cancelTasks(s.sql,now,{instruction:String(t.instruction),started:true});
  const sent=storeMessage(s,'pc',{job:t.job,to:t.target,kind:'NOTICE',body:'Withdrawn. Stop at a safe boundary.',supersedes:t.instruction,
    clientRequestId:'part-end:'+t.instruction},undefined,'',undefined,'part-end:'+t.instruction);
  if('error' in sent)s.audit('pc','dot-team',{mail,error:sent.error.message},'failed');
  hintHosts(s.ctx);
}
