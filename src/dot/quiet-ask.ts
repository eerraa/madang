import type {MailService} from '../mailbox';
import {armAlarm} from '../alarm';
import {MARKS_PER_HINT} from './activity.mts';
import {agentRow,currentOperation} from './agents';
import {codeUntouched} from './access';
import {ALONE,KEY,MINUTE,QUIET,SETTLED,START,TOGETHER,openPart,stoppedAt,taskHeardAt} from './quiet';
import {isSilent} from './silent';
import {dotWorkerAdmin} from './service';
import {roomOf} from '../rooms/rooms';
import type {Row} from '../mail/core';

// After this long only a lead waiting on the turn still needs a periodic runtime check.
const ENOUGH=4*60*MINUTE;

// The other PCs may still answer.
const ANSWERS=3000;

// Dots that are due this close together are looked at together, and a time that is only this much earlier is not saved.
const NEAR=MINUTE;

const asked=(dot:string)=>'quiet_asked:'+dot,askedStart=(dot:string)=>'quiet_start:'+dot;

// answered: a PC has just said what the workers of a Dot do there. As long as they work, that writes nothing.
export async function askQuiet(s:MailService,answered=false){
  const now=Date.now(),saved=s.get(KEY);
  if(saved===null || Number(saved)>now && !answered)return;
  const ask=new Map<string,Row>(),unopened=new Set<string>(),still:string[]=[],dots=new Map<string,{a:Row;heard:number}[]>();
  // One check speaks for all the workers of a Dot, so the room it is asked for must be an open one.
  const want=(a:Row)=>roomOf(s,String(a.job))?.state==='open' && !!ask.set(String(a.root_id),a);
  let next=Infinity;
  for(const {agent_id} of s.sql.exec(`SELECT agent_id FROM dot_agents INDEXED BY da_path_active WHERE retired_at IS NULL AND kind='worker'
      AND state='busy' AND attention IS NULL`).toArray()){
    const a=agentRow(s,agent_id),op=currentOperation(s,agent_id);
    if(op?.result_id!=null)continue;
    const heard=taskHeardAt(s,a,op?.claim_id);
    if(stoppedAt(s,a,heard)!==null)continue;
    if(heard===null){next=Math.min(next,now+QUIET);continue;}
    const interval=now-heard>=ENOUGH?ENOUGH:QUIET;
    // Nobody asks about it any more. A look every few hours finds one that has spoken since.
    if(interval===ENOUGH && (op?.outcome!=='sent' || !openPart(s,op))){next=Math.min(next,now+ENOUGH);continue;}
    dots.set(String(a.dot),[...(dots.get(String(a.dot))??[]),{a,heard}]);
    const again=Math.max(heard,Number(a.last_seen_at))+interval;
    if(again<=now)want(a);
    next=Math.min(next,again<=now?now+interval:again);
    // A start, a task or an answer that nobody has opened. Asked once, and one check, whoever wanted it, says it of all of this Dot that
    // are old enough to be told as ended.
    if(now-heard>=QUIET || !codeUntouched(s,op?.control_id??null))continue;
    if(op?.outcome!=='sent'){next=Math.min(next,now+START);continue;}
    const started=Math.max(heard,Number(op.updated_at));
    if(Math.max(Number(s.get(askedStart(String(a.dot)))??0),Number(a.last_seen_at))>=started+SETTLED)continue;
    // What cannot be asked now is tried again.
    if(started+START<=now && want(a))unopened.add(String(a.root_id));
    next=Math.min(next,started+START<=now?now+START:started+START);
  }
  for(const [dot,busy] of dots){
    // One that has never shown its thread, or that no PC knows, has only the half hour above.
    const marks=busy.flatMap(({a})=>a.thread==null?[]:[String(a.thread)]).slice(0,MARKS_PER_HINT);
    if(!marks.length || isSilent(s,dot))continue;
    const mail=Math.max(...busy.map(b=>b.heard)),limit=(n:number)=>n>1?TOGETHER:ALONE;
    let due=mail+limit(marks.length);
    if(due<=now+NEAR){
      const seen=s.activity.look(s,dot,marks),last=Math.max(mail,...seen.values());
      // Whoever has been silent for long counts neither as company nor as a reason to ask.
      const known=busy.filter(({a,heard})=>{
        const at=seen.get(String(a.thread));
        return at!==undefined && Math.max(heard,at)>now-QUIET;
      });
      due=known.length?last+limit(known.length):now+limit(marks.length);
      if(due<=now){
        // Once for each silence. What follows is the half hour, or that the Dot counts as silent.
        if(Number(s.get(asked(dot))??0)<last){want(known[0].a);still.push(dot);}
        due=now+limit(known.length);
      }
    }
    next=Math.min(next,due);
  }
  if(answered){
    if(ask.size)next=now+ANSWERS;
    if(next>=Number(saved)-NEAR)return;
    s.note(KEY,next);
    return armAlarm(s);
  }
  for(const dot of still)s.note(asked(dot),now);
  // Saved first: what fails below is tried again at the next time, not at once.
  if(next===Infinity)s.sql.exec('DELETE FROM state WHERE k=?',KEY);else s.note(KEY,next);
  if(!ask.size)return;
  const failed=(a:Row,error:string)=>s.audit('pc','dot-quiet',{worker:a.agent_id,error},'failed');
  const grants=await s.grants.live();
  for(const a of ask.values())try{
    // One that does not answer is asked the same already (dot/tend.ts).
    if(isSilent(s,a.dot))continue;
    const r=await dotWorkerAdmin(s,'dot-worker-check',{job:a.job,worker:a.agent_id,request:crypto.randomUUID(),grants},undefined,
      {console:true,authGuard:()=>null,guard:()=>null,deadline:()=>null,readOnly:true,unasked:true});
    if('error' in r)failed(a,r.error.message);
    else if(unopened.has(String(a.root_id)))s.note(askedStart(String(a.dot)),now);
  }catch(e){
    // The mail that goes out after this must not wait for it.
    failed(a,String(e));
  }
}
