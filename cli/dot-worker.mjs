// madang dot list, spawn, send, check, watch and retire. Everything but list, check and retire needs a room lease, taken before any
// worker is resolved. A change is journaled first, so that the same request can be repeated.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { findPreview, getIntent, getPreview, getRetireTarget, saveIntent, savePreview, saveRetireTarget } from './dot-intents.mjs';
import { threadController } from './lead-auto.mjs';
import { Exit, MSG, WORKER_ID, command, inputHash, stop } from './dot-args.mjs';
import { HINT, admin, broker, lease, note, resolveWorker, softLease } from './dot-broker.mjs';
import { OTHER_TASKS, joinTasks, runTasks } from './dot-tasks.mjs';
import { dotView, redact, sayDot, sayQuiet } from './dot-view.mjs';
import { originalWorker, waitForResult, watch } from './dot-watch.mjs';

export async function dotWorkerCommand(argv,api) {
  const ctx={api};
  let out,exit=0;
  try{
    Object.assign(ctx,command(argv));
    ctx.session=api.leadSession();
    if(!ctx.session)stop(1,'binding_required');
    const {origin,subject}=threadController({home:api.home,session:ctx.session});
    ctx.key=[api.home,origin,subject];
    out=await run(ctx);
  }catch(e){
    // Once the change itself has its answer, a busy server leaves its end unknown.
    const lost=e.transport||ctx.answered&&e.bindingError==='server_busy';
    exit=e.exit??(lost?4:1);
    const error=lost?'outcome_unknown':e.bindingError??e.refusal??'dot_request_failed';
    out=e instanceof Exit?e.out:{ok:false,error};
    if(ctx.request)out.request=ctx.request;
    if(exit===4)out.next='check';
    // A preview has no effect, so none is ever uncertain.
    const effect=ctx.apply||ctx.verb!=='spawn';
    if(ctx.journaled&&!ctx.settled)note(ctx,{state:exit===4&&effect?'uncertain':out.error==='binding_drift'?'drift':'refused'});
  }
  for(const w of Array.isArray(out.workers)?out.workers:[])sayQuiet(w);
  for(const dot of [...(Array.isArray(out.dots)?out.dots:[]),...(Array.isArray(out.events)?out.events:[])])sayDot(dot);
  if(argv[0]==='send'&&out.error==='worker_busy')
    out.hint??='Nothing was sent. The worker still has a task: wait for its DONE, or use --add for something that belongs to that task.';
  if(out.error==='request_conflict')
    out.hint??=ctx.payload?.tasks?OTHER_TASKS:'This --request stands for another input, so nothing new was done. '+
      `Repeat that input unchanged, or leave out --request ${ctx.verb==='spawn'?'and --yes to preview':'for'} the new one.`;
  if(out.error==='worker_not_found')out.hint??='Nothing was done. dot list --job <job> shows the open workers of this room, with --include-retired the ended ones too.';
  if(HINT[out.error])out.hint??=HINT[out.error];
  if(argv[0]==='retire'){
    if(out.error==='worker_busy'&&!argv.includes('--force'))
      out.hint='The worker still holds a task. Wait for its DONE. One that asks or is blocked can end by itself: dot send --answer <its message> --no-recheck, telling it to finish. '+
        'Or end the assignment with --worker <alias|id> --force: ask the owner first, unless the worker has stopped or only rechecks a result.';
  }
  const safe=redact(out);
  if(exit===4&&!Object.hasOwn(safe,'request'))safe.request=null; // list/watch have no replay key.
  return {out:argv.includes('--full')?safe:dotView(ctx,safe),exit};
}

// A spawn preview keeps its binding hash locally; apply sends exactly this or nothing.
function appliedPreview(ctx,hash) {
  const {key,payload}=ctx;
  const pv=ctx.request?getPreview(...key,ctx.request):findPreview(...key,{inputHash:hash});
  if(!pv)stop(2,'preview_required',{next:'preview'});
  if(pv.inputHash!==hash)stop(2,'request_conflict');
  ctx.request=pv.request;
  if(pv.drifted)stop(2,'binding_drift',{next:'preview'});
  payload.expectedBindingHash=pv.bindingHash;
}

async function run(ctx) {
  const {key,action,kind,verb,payload,apply}=ctx;
  if(verb==='watch')return watch(ctx);
  if(verb==='list'){
    const snapshot=await broker(ctx,action,payload);
    if(!Array.isArray(snapshot.workers))stop(4,'outcome_unknown');
    return {...snapshot,ok:true,next:'none'};
  }
  const previewed=verb==='spawn';
  const hash=inputHash({action,...payload});
  if(previewed&&apply)appliedPreview(ctx,hash);
  if(payload.tasks&&!previewed&&!ctx.request)joinTasks(ctx,hash);
  const request=ctx.request??=randomUUID();
  const prior=getIntent(...key,request);
  if(prior&&(prior.kind!==kind||prior.inputHash!==hash))stop(2,'request_conflict');
  if(previewed&&apply&&prior?.state==='drift')stop(2,'binding_drift',{next:'preview'});
  // Once an apply may have reached the server, its retry must find the same preview: no new one replaces it.
  if(previewed&&!apply&&prior&&!['pending','preview','refused','drift'].includes(prior.state)&&getPreview(...key,request))
    stop(2,'request_conflict',{hint:'This request has already been applied, perhaps without an answer. Repeat it with --yes to read its outcome, or preview again without --request.'});
  // Acts on what this request saw first, also on a retry: a worker used since is left alone.
  const fenced=payload.addition||verb==='retire'&&payload.worker&&payload.force;
  const leased=verb==='spawn'||verb==='send';
  if(leased)await lease(ctx,payload.job);
  else await softLease(ctx,payload.job);
  if(payload.tasks)return runTasks(ctx,hash);
  let target;
  if(payload.worker){
    target=prior?.workerId?{id:prior.workerId}:await resolveWorker(ctx,payload.worker);
    payload.worker=target.id;
  }
  const [home,origin,controller]=key;
  const saved=saveIntent(home,origin,{controller,request,kind,inputHash:hash,state:'pending',job:payload.job,workerId:target?.id});
  ctx.journaled=true;
  if(target&&saved.intent.workerId!==target.id)stop(2,'request_conflict');
  if(fenced){
    const fence=saved.created?saveRetireTarget(...key,{request,workerId:target.id,expectedState:target.state,
      expectedOpId:target.activeOpId}):getRetireTarget(...key,request);
    if(!fence||fence.workerId!==target.id)stop(2,'retire_fence_missing');
    if(!payload.addition)payload.expectedState=fence.expectedState;
    if(fence.expectedOpId)payload.expectedOpId=fence.expectedOpId;
  }
  payload.request=request;
  if(previewed)payload.apply=apply;
  if(previewed&&apply)note(ctx,{state:'applying'});
  const res=leased?await admin(ctx,payload):await broker(ctx,action,payload);
  ctx.answered=true;
  if(previewed&&!apply){
    if(res.preview!==true||res.request!==undefined&&res.request!==request)stop(2,'invalid_preview');
    savePreview(...key,{request,inputHash:hash,bindingHash:res.bindingHash});
    note(ctx,{state:'preview'});
    return {...res,ok:true,preview:true,request,next:'apply'};
  }
  if(verb==='retire')return retired(ctx,res);
  if(payload.addition){
    if(!MSG.test(res.addedId??''))stop(4,'outcome_unknown');
    if(res.workers?.[0]?.checks?.worker===payload.worker)res.workers=[await originalWorker(ctx,payload.worker)];
    ctx.settled=true;
    note(ctx,{state:'done'});
    return {...res,ok:true,request,next:'wait',hint:'The worker gets this with the answer to its next report, or at the latest when it says it is done, before its result counts.'};
  }
  if(verb==='spawn'&&(!Array.isArray(res.workers)||res.workers.some(w=>!w)))stop(4,'outcome_unknown');
  return waitForResult(ctx,res);
}

// --wait reads back the retired state.
async function retired(ctx,res) {
  const {api,payload,request,wait}=ctx;
  ctx.settled=true;
  note(ctx,{state:'retired',controlId:res.operations?.[0]?.controlId});
  const out={...res,ok:true,request,next:'none'};
  const ids=payload.worker?[payload.worker]:(res.workers??[]).map(w=>w?.id).filter(id=>WORKER_ID.test(id??''));
  if(!wait||!ids.length)return out;
  const end=performance.now()+wait*1000;
  let rows=ids.map(id=>res.workers?.find(w=>w?.id===id));
  let polled=false;
  while(!rows.every(w=>w?.state==='retired')&&performance.now()<end){
    if(polled)await (api.sleep??delay)(Math.min(api.pollMs??1000,end-performance.now()));
    polled=true;
    const snapshot=await broker(ctx,'dot-worker-list',{job:payload.job,...(ids.length===1&&{worker:ids[0]}),
      includeRetired:true,includeTurns:false});
    rows=ids.map(id=>snapshot.workers?.find(w=>w.id===id&&w.job===payload.job));
    if(rows.some(w=>!w))stop(4,'outcome_unknown');
  }
  if(polled)out.workers=rows;
  out.next=rows.every(w=>w?.state==='retired')?'none':'wait';
  return out;
}
