// The way to the server for madang dot: through the Host of this PC, or with the lease it gives for a room. A refusal says what to do.
import { markPreviewDrifted, updateIntent } from './dot-intents.mjs';
import { LEAD_HINT, brokerDotWorker } from './lead-auto.mjs';
import { WORKER_ID, stop } from './dot-args.mjs';
import { lostAnswer } from './call.mjs';

export function note(ctx,patch,request=ctx.request) {
  const clean=Object.fromEntries(Object.entries(patch).filter(([,v])=>typeof v==='string'&&v));
  try{updateIntent(...ctx.key,request,clean);}catch{ /* The original intent remains resumable. */ }
}

export const HINT={task_scope_required:'A task for a Dot worker states its public scope. Add --purpose "<what for>" --material "<files, folders or text>" --needs <read|run|edit>. Nothing was sent.',
  no_dot_usable:'None of the named Dots can take this. Each is listed with its reason: not_connected or unreachable. Nothing was started.',
  worker_not_at_work:'--add is for a worker at work. Give one that is done a new task with dot send, and one that asked something its answer with --answer. One that has stopped is not woken by it: see dot check. One that takes a result over gets additions once it has started: try again in a few minutes.',
  ...LEAD_HINT,
  worker_name_taken:'A worker of this room has that name. Nothing was started. Choose another name, or give that worker the task with dot send.',
  worker_alias_conflict:'Several workers have this name. Name one by its ID from workers.',
  dot_role_incompatible:'This Dot is switched off. The owner turns on "Use this Dot" for it in This PC settings > Dot on the server PC. Nothing was started.',
  dot_takes_no_work:'A Dot itself takes no work. Give it to a worker with dot send.'};

function refused(ctx,code,dots) {
  const error=typeof code==='string'&&/^[a-z][a-z_]{0,63}$/.test(code)?code:'dot_request_failed';
  if(error==='binding_drift'&&ctx.verb==='spawn'){
    try{markPreviewDrifted(...ctx.key,ctx.request);}catch{ /* Also lock the journal state below. */ }
    stop(2,error,{next:'preview'});
  }
  if(/uncertain|unknown/.test(error))stop(4,error);
  stop(/conflict|drift|^worker_changed$|^invalid_|_invalid$|unsupported|^usage$/.test(error)?2:1,error,{...(dots&&{dots}),...(HINT[error]&&{hint:HINT[error]})});
}

export async function broker(ctx,action,payload) {
  const {api,session}=ctx;
  let priorKeyId;
  try{priorKeyId=api.priorKeyId?.();}catch(e){stop(1,e.bindingError??'binding_changed');}
  const res=await (api.broker??brokerDotWorker)({home:api.home,session,...(priorKeyId&&{priorKeyId}),action,payload});
  if(res?.ok!==true){
    if(!res?.error)stop(4,'outcome_unknown');
    refused(ctx,res.error);
  }
  return res;
}

// Acquires and validates the automatic lead lease for the room. It runs before any worker is resolved, because a
// lead reaches the owner's workers only while it holds a live lease in that room.
export async function lease(ctx,job) {
  const {api}=ctx;
  const checked=await api.checkLead(job,(error,exit=1,hint=HINT[error])=>stop(exit,error,hint&&{hint}));
  if(!checked)stop(1,'lead_unavailable');
  const {cred,status}=checked;
  if(!status.lead?.automatic||cred.session!==ctx.key[2]||status.job!==job)stop(1,'lead_required');
  return ctx.cred=cred;
}

// check and retire go through the Host broker. A live lease, when this session can hold one, lets them reach the
// owner's workers in the room. Without it retire still ends an own worker.
export async function softLease(ctx,job) {
  try{ctx.cred??=(await ctx.api.checkLead(job,()=>undefined))?.cred;}catch{ /* The broker decides access. */ }
}

export async function admin(ctx,payload) {
  const {api,action}=ctx;
  const cred=ctx.cred??await lease(ctx,payload.job);
  let res;
  try{
    res=await api.call('mail_admin',{action,...payload},cred,AbortSignal.timeout(30000));
  }catch(e){
    if(lostAnswer(e))stop(4,'outcome_unknown');
    if(e.code===429)refused(ctx,'server_busy');
    if(e.message==='output_refused')stop(2,'invalid_output',{hint:'Nothing was sent. '+(e.detail??'')});
    refused(ctx,e.reason??e.message,e.dots);
  }
  if(!res)stop(4,'outcome_unknown');
  if(res.ok===false||res.error)refused(ctx,res.error,res.dots);
  return res;
}

export async function resolveWorker(ctx,ref) {
  const {job,dot}=ctx.payload;
  const res=await broker(ctx,'dot-worker-list',{job,...(dot&&{dot}),worker:ref,includeRetired:WORKER_ID.test(ref),includeTurns:false});
  return workerAmong(ctx,res.workers,ref);
}

export function workerAmong(ctx,workers,ref,hint) {
  const {job,dot}=ctx.payload;
  const byId=WORKER_ID.test(ref);
  const rows=workers?.filter(w=>WORKER_ID.test(w.id)&&w.job===job&&(!dot||w.dot===dot)&&
    (byId?w.id===ref:w.alias===ref&&w.state!=='retired'))??[];
  if(!rows.length)stop(1,'worker_not_found',hint&&{hint});
  if(rows.length!==1)stop(2,'worker_alias_conflict',{hint:HINT.worker_alias_conflict,workers:rows.map(w=>({id:w.id,dot:w.dot,alias:w.alias}))});
  return rows[0];
}
