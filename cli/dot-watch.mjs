// How a worker's task goes on: madang dot watch, and --wait of the other commands.
import { setTimeout as delay } from 'node:timers/promises';
import { Exit, MSG, WORKER_ID, stop } from './dot-args.mjs';
import { broker, note, resolveWorker, softLease } from './dot-broker.mjs';

// What a worker wrote, so that whoever is woken by it need not ask again. A long one is cut, and only the first rows bring theirs:
// `read` has the commands for what is not all here.
// keeps: the result that stays the answer when a new worker looked at it and changed nothing.
const SAID_MAX=6000,SAID_ROWS=3;

async function said(ctx,job,rows) {
  for(const [n,{row,id,seq,keeps}] of rows.filter(r=>MSG.test(r.id??'')).entries()){
    const bring=async(field,id,seq)=>{
      let chars;
      if(n<SAID_ROWS)try{
        const page=await ctx.api.call('mail_read',{for:'pc',job,view:'room',afterSeq:seq-1,limit:1},ctx.cred,AbortSignal.timeout(30000));
        const text=page?.messages?.[0]?.id===id?page.messages[0].body:undefined;
        if(typeof text==='string')chars=Array.from(text);
      }catch{ /* It can still be read with the command. */ }
      if(chars)row[field]=chars.length>SAID_MAX?chars.slice(0,SAID_MAX).join('')+'\u2026':chars.join('');
      if(!chars||chars.length>SAID_MAX)(row.read??=[]).push(`read --job ${job} --view room --after ${seq-1} --limit 1`);
    };
    await bring('text',id,seq??seqOf(id));
    if(keeps){row.keepsResult=keeps.id;await bring('result',keeps.id,keeps.seq);}
  }
}

// A task and all its answers share taskId. Only this operation can settle this wait.
const opId=op=>op?.opId;
const terminal=new Set(['done','failed','withdrawn','rejected','retired','question','blocked','uncertain']);
const operations=res=>res.operations??[];

function taskOutcome(worker,turn,id) {
  // The refusal came late: the worker had begun, and nobody knows how far it gets.
  if(turn?.outcome==='rejected'&&worker?.attention==='uncertain')return 'uncertain';
  if(terminal.has(turn?.outcome))return turn.outcome;
  if(worker?.state==='retired'||worker?.state==='failed')return worker.state;
  const active=worker?.activeOpId;
  if(worker?.attention&&(active?active===(id??opId(turn)):!!turn))return worker.attention;
  return null;
}

function checkOutcome(res) {
  const ops=operations(res);
  const failure=ops.find(op=>terminal.has(op.outcome)&&op.outcome!=='done');
  if(failure)return failure.outcome;
  if(ops.some(op=>!['queued','claimed','sent','pending','done'].includes(op.outcome)))return 'uncertain';
  if(ops.length&&!ops.every(op=>op.outcome==='done'))return null;
  if(ops.length||res.resolved)return 'done';
  return res.next==='wait'?null:'uncertain';
}

const WATCH_MS=60000,WATCH_LOST=10;
const seqOf=id=>MSG.test(id??'')?Number(id.slice(1)):0;
// Keep addressing the original conversation even when the news came from its checker.
const named=w=>({worker:w.checks?.worker??w.id,alias:w.checks?.alias??w.alias,dot:w.dot});

// These are about a worker that is at work: it stands in events or in working, not in both.
const STANDING=['question','blocked','uncertain','stopped','quiet'];

export async function watch(ctx) {
  const {api,payload:{job,worker},watch:{after,only:kinds,quiet,minutes}}=ctx,end=performance.now()+minutes*60000;
  await softLease(ctx,job);
  const only=worker&&await resolveWorker(ctx,worker);
  const since=seqOf(after),events=new Map(),leftOut=new Map(),seen=new Set();
  const watchIds=ctx.watchIds=new Set(); // The name alone does not say who it is after a take-over, or once the worker is gone.
  const mine=w=>!only||[w.id??w.worker,...(w.took??[])].includes(only.id),wanted=reason=>!kinds||kinds.has(reason.startsWith('dot_')?'dot':reason);
  // What --worker or --only leaves out is behind --after as well from now on, so it is named at least.
  const add=(e,own=true)=>(own&&wanted(e.reason)?events:leftOut).set([e.reason,e.worker??e.dot,e.taskId,e.resultId??e.answerTo].join(),e);
  let at=since,working=[],first=true,lost=0,gap;
  while(true){
    let failed;
    try{
      let page;
      do{
        page=await broker(ctx,'dot-worker-list',{job,afterSeq:at,...(only&&!at&&{worker:only.id})});
        // Whoever ends a worker is told so by that command. Only a watch that waits for this worker has to end for it.
        for(const e of page.events)if(!e.own||seen.has(e.worker))add(e,mine(e));
        gap||=page.gap;
        at=page.nextSeq;
      }while(page.more);
      const rows=page.working.filter(mine),notes=(page.dots??[]).filter(d=>page.working.some(w=>w.dot===d.dot));
      // sign: the message its state began with. That a Dot is back is news only to somebody who was told before.
      for(const {dot,state,since:from,nextTryAt,backAt,waiting,sign} of notes)if((state==='back'?after:state!=='checking')&&seqOf(sign)>since)
        add({reason:'dot_'+state,dot,...(state==='back'?{backAt}:{since:from,...(nextTryAt&&{nextTryAt})}),waiting,sign},rows.some(w=>w.dot===dot));
      // Its workers are silent with it. That is one thing to know, not one for each of them.
      const away=new Set(notes.filter(d=>d.state!=='back').map(d=>d.dot));
      working=[];
      for(const w of rows){
        seen.add(w.id);
        if(w.rechecks)watchIds.add(named(w).worker);
        if(wanted('quiet')&&w.state==='busy'&&!w.attention&&!w.stoppedAt&&!w.waitsForParts&&!away.has(w.dot)&&w.quietMinutes>=quiet)
          add({reason:'quiet',...named(w),...(w.activeTaskId&&{taskId:w.activeTaskId}),lastHeardAt:w.taskHeardAt});
        // One that has stopped does nothing more. The caller knows of it, or is told now.
        if(!w.stoppedAt)working.push({...named(w),state:w.state,...(w.attention==='uncertain'&&{attention:w.attention}),...(w.rechecks&&{rechecks:w.rechecks}),
          ...(w.attention&&w.attention!=='uncertain'&&!w.waitsForParts&&{answerTo:w.attentionMessageId}),...(w.waitsForSeat&&{waitsForSeat:w.waitsForSeat}),...(w.waitsForDot&&{waitsForDot:w.waitsForDot})});
      }
      first=false;lost=0;
    }catch(e){
      // It outlasts a short loss of the connection, and a server that refuses requests for a while.
      if(!(e.transport||e.bindingError==='server_busy'||e instanceof Exit&&e.exit===4))throw e;
      failed=e;lost++;
    }
    const over=performance.now()>=end||lost>WATCH_LOST;
    // What could not be read is not known: neither who is at work, nor what came since --after.
    if(failed&&over&&(first||!events.size)){
      if(failed.bindingError)throw failed;
      stop(4,'outcome_unknown',{hint:'The workers could not be looked at last, so what they do now is not known. Run the same watch again.'});
    }
    // Nobody goes on by itself who waits for an answer, or may not have its task.
    if(!failed&&(events.size||gap||working.every(w=>w.answerTo||w.attention))||over)break;
    await (api.sleep??delay)(Math.max(1,Math.min(WATCH_MS,end-performance.now())));
  }
  const show=({seq,words,keepsResult,took,gone,own,checks,...row})=>{
    if(checks)Object.assign(row,checks);
    if(took||gone)watchIds.add(row.worker);
    return row;
  };
  const found=[...events.values()],told=found.map(show),others=[...leftOut.values()].map(show);
  await said(ctx,job,found.map(({words,keepsResult},i)=>({row:told[i],id:words?.id,seq:words?.seq,keeps:keepsResult})));
  working=working.filter(w=>!told.some(e=>e.worker===w.worker&&STANDING.includes(e.reason)));
  const waiting=!told.length&&working.length>0&&working.every(w=>w.answerTo||w.attention),asked=(told.length?told:waiting?working:[]).some(w=>w.answerTo);
  const is=(...reasons)=>told.some(e=>reasons.includes(e.reason));
  return {ok:true,job,events:told,working,...(others.length&&{leftOut:others}),...(gap&&{gap}),...(at&&{after:'m'+at}),
    next:asked?'answer':waiting||is('uncertain','quiet')?'check':told.some(e=>e.read)?'read':is('stopped')?'retire':working.length?'watch':'none',
    ...(gap?{hint:'Part of the mail since then has been archived, so what ended in that time may be missing here. See dot list --include-retired.'}:
      !told.length?{hint:waiting?asked?'Whoever is left waits for your answer (answerTo).':'It is not known whether whoever is left has its task (uncertain). dot check asks the Dot.':
        working.length?'Nothing needed you in this time. Run it again to go on.':'No worker is at work here.'}:
      is('quiet')&&{hint:'A silent worker may still be at work. dot check asks the Dot: a turn that has ended then shows as stopped. To go on watching it, run this again with a longer --quiet.'})};
}

// An operation belongs to the checker that ran it. Its receipt names the conversation the lead can continue.
export async function originalWorker(ctx,worker){
  const {job}=ctx.payload;
  const snapshot=await broker(ctx,'dot-worker-list',{job,worker,includeRetired:true});
  const original=snapshot.workers?.find(w=>w.id===worker&&w.job===job);
  if(!original)stop(4,'outcome_unknown');
  ctx.watchIds=new Set([worker]);
  return original;
}

export async function waitForResult(ctx,res) {
  const {api,verb,payload,request,wait}=ctx;
  const end=performance.now()+wait*1000;
  const checking=verb==='check';
  const task=verb==='send'||!!payload.brief;
  let workers=res.workers??[];
  let ids=workers.map(w=>w.id);
  const op=operations(res)[0],asked=ids.length===1?(payload.worker??ids[0]):undefined;
  const answering=verb==='send' && payload.answerTo && workers[0]?.checks?.worker===asked;
  let id=opId(op),taken=false;
  let matches=t=>id?opId(t)===id:t.request===request;
  if(task&&op?.request&&op.request!==request)stop(4,'outcome_unknown');
  let turn=op;
  if(!checking){
    const count=verb==='send'?1:payload.workers.reduce((n,w)=>n+w.count,0);
    if(ids.length!==count||new Set(ids).size!==count||ids.some(i=>!WORKER_ID.test(i))||
      verb==='send'&&ids[0]!==asked&&!answering)stop(4,'outcome_unknown');
  }
  let state,polled=false,before,ended;
  while(true){
    // Follow the result through the checks. The original worker still owns the conversation.
    const over=task&&!checking?turn?.takenOverBy:undefined;
    if(over&&over.worker!==ended?.worker&&WORKER_ID.test(over.worker)&&typeof over.task==='string'){
      before={ids,matches,id};
      ids=[over.worker];workers=[{id:over.worker}];
      matches=t=>t.taskId===over.task;
      turn=id=undefined;taken=true;
    }
    if(checking)state=checkOutcome(res);
    else if(task)state=over&&over.worker===ended?.worker?ended.state:taskOutcome(workers[0],turn,id);
    else if(workers.some(w=>w.attention==='uncertain'))state='uncertain';
    else if(workers.every(w=>w.state!=='spawning')){
      const failed=workers.filter(w=>['failed','retired'].includes(w.state)).length;
      state=!failed?'done':failed===workers.length?'failed':'partial';
    }
    // One that never started takes nothing over: the server then no longer names it, and the result it was given counts.
    if(before&&(state==='failed'||state==='withdrawn'||state==='rejected'||state==='retired')){
      ended={worker:ids[0],state:'done'};
      ({ids,matches,id}=before);
      before=turn=state=undefined;
    }
    if(state||!wait||performance.now()>=end)break;
    if(polled)await (api.sleep??delay)(Math.min(api.pollMs??1000,end-performance.now()));
    polled=true;
    // The same request again asks for nothing new. It says how the check stands.
    if(checking)res=await broker(ctx,ctx.action,payload);
    else{
      const snapshot=await broker(ctx,'dot-worker-list',{job:payload.job,...(ids.length===1&&{worker:ids[0]}),
        includeTurns:task,includeRetired:true});
      workers=ids.map(i=>snapshot.workers?.find(w=>w.id===i&&w.job===payload.job));
      if(workers.some(w=>!w))stop(4,'outcome_unknown');
      if(task){
        turn=operations(snapshot).find(matches);
        if(!turn&&workers[0].state==='idle')stop(4,'outcome_unknown');
      }
    }
  }
  const out={...res,request,ok:true,next:state?'none':'wait'};
  // The whole command to hear of the end, from this task on.
  if(!state&&!checking&&task&&MSG.test((turn??op)?.taskId??''))out.watch=`dot watch --job ${payload.job} --after ${(turn??op).taskId}`;
  if(asked && (taken || workers[0]?.checks?.worker===asked) && asked!==ids[0])
    out.workers=[await originalWorker(ctx,asked)];
  else if(!checking)out.workers=workers;
  if(!checking){
    if(task&&turn)out.operations=[turn];
    // A pool wait refreshes workers only. Do not mix in stale queued operations.
    else if(polled&&!task)delete out.operations;
  }
  // The receipt keeps the worker and the task that were asked for: a repeated command names them again.
  const record=checking?operations(res)[0]:taken?op:turn??op;
  ctx.settled=true;
  note(ctx,{state:state??'accepted',workerId:asked,taskId:record?.taskId,
    controlId:record?.controlId,resultId:record?.resultId});
  if(state==='done'&&task&&!checking){
    const t=turn??op;
    await said(ctx,payload.job,[{row:out,id:t?.resultId,seq:t?.resultSeq,keeps:t?.keepsResult}]);
    if(out.read)out.next='read';
  }
  if(!state||state==='done')return out;
  const {ok,next,...details}=out;
  if(state==='question'||state==='blocked')stop(1,state,{...details,answerTo:workers[0]?.attentionMessageId,next:'answer'});
  if(state==='partial')stop(1,state,{...details,status:state});
  if(state==='uncertain')stop(4,'outcome_unknown',details);
  stop(1,state,details);
}
