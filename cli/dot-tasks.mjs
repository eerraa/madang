// madang dot spawn and dot send with --tasks: several tasks from one file. The server gets one request for each. All are checked before the
// first goes out; then they go in order, and the first that fails ends it. This PC notes what was accepted and which worker each is for, so that
// the same command again goes on from there. No text of a task is noted.
import { createHash, randomUUID } from 'node:crypto';
import { DotIntentsError, getIntent, joinIntent, saveIntent, saveIntents, savePreview, updateIntent } from './dot-intents.mjs';
import { Exit, MSG, WORKER_ID, canonical, inputHash, nothingSent, refusalOf, stop, taskName } from './dot-args.mjs';
import { admin, broker, note, workerAmong } from './dot-broker.mjs';

// The same request and place always give the same number, so the server knows a task that is sent again.
function numberOf(request,n) {
  const h=createHash('sha256').update(request+' '+n).digest('hex');
  return [h.slice(0,8),h.slice(8,12),'8'+h.slice(13,16),'a'+h.slice(17,20),h.slice(20,32)].join('-');
}

// Whether a task may have reached the server. One that has a number did, whatever a later try was told.
const OPEN=['applying','uncertain'];
const begun=({intent})=>!!intent&&(!!intent.taskId||OPEN.includes(intent.state));

// The record of the whole batch. From its first use on a number stands for these tasks in this order.
const batch=({key:[,,controller],kind,request,payload:{job}},inputHash)=>({controller,request,kind,inputHash,state:'pending',job});

// A dot send without --request goes on with a run of the same tasks that has not answered yet: it was cut off, and nobody knows its number.
// After an answer it gives the tasks out anew, as every dot send does. This comes before anything is asked, so that two at once get one number.
export function joinTasks(ctx,hash) {
  const [home,origin]=ctx.key,{intent:{request}}=joinIntent(home,origin,batch({...ctx,request:randomUUID()},hash));
  Object.assign(ctx,{request,unnumbered:true});
}

export async function runTasks(ctx,hash) {
  const {key,action,verb,apply,payload:{tasks,expectedBindingHash,...common}}=ctx,[home,origin]=key;
  saveIntent(home,origin,batch(ctx,hash));
  const items=tasks.map(({name,input},i)=>{
    const payload={...common,...input},request=numberOf(ctx.request,i+1);
    return {n:i+1,name,payload,hash:inputHash({action,...payload}),request,intent:getIntent(...key,request)};
  });
  // From here on the answer says how the tasks stand. One that fails before, such as for want of a lease, leaves the record as it was.
  ctx.journaled=true;
  // Once all were accepted there is nothing left to preview.
  return verb==='spawn'&&!apply&&!items.every(({intent})=>intent?.taskId)?preview(ctx,hash,items):give(ctx,items);
}

// How a task stands, by what was noted of it here.
const STATUS={refused:'refused',applying:'unknown',uncertain:'unknown'};
const row=({verb},{name,intent,request})=>({[verb==='spawn'?'name':'worker']:name,status:intent?.taskId?'accepted':STATUS[intent?.state]??'not_attempted',
  ...(intent?.taskId&&{task:intent.taskId}),...(intent?.workerId&&{id:intent.workerId}),request});

function standing(ctx,items) {
  const first=Math.min(...items.flatMap(({intent})=>intent?.taskId?Number(intent.taskId.slice(1)):[]));
  return {tasks:items.map(item=>row(ctx,item)),...(Number.isFinite(first)&&{watch:`dot watch --job ${ctx.payload.job} --after m${first}`})};
}

// The server looks at each task that is not accepted yet. --yes then holds them all to the connection of the Dot seen here.
async function preview(ctx,hash,items) {
  const {key,request}=ctx,left=items.filter(({intent})=>!intent?.taskId),shown=[];
  for(const item of left)try{
    const res=await admin(ctx,{...item.payload,request:item.request,apply:false});
    if(res.preview!==true||res.request!==undefined&&res.request!==item.request)stop(2,'invalid_preview');
    if(shown.length&&res.bindingHash!==shown[0].bindingHash)stop(2,'binding_drift',{next:'preview'});
    shown.push(item.shown=res);
  }catch(e){throw nothingSent(item.n,item.name,e,left.length<items.length&&standing(ctx,items));}
  const [first]=shown;
  savePreview(...key,{request,inputHash:hash,bindingHash:first.bindingHash});
  note(ctx,{state:'preview'});
  // What is the same for all is said once.
  const place=['dot','dots','liveCount'].filter(k=>first[k]!==undefined),same=place.filter(k=>shown.every(s=>canonical(s[k])===canonical(first[k])));
  const only=(res,keys)=>Object.fromEntries(keys.map(k=>[k,res[k]]));
  return {ok:true,preview:true,request,room:first.room,...only(first,same),tasks:items.map(item=>{
    if(!item.shown)return row(ctx,item);
    const [{model,effort}]=item.payload.workers;
    return {name:item.name,model,effort,...only(item.shown,place.filter(k=>!same.includes(k)))};
  }),next:'apply'};
}

// Why a task was refused, where the answer has no words for it, and what the lead does then.
const REASON={worker_busy:'That worker still has a task: wait for its DONE.',binding_drift:'The Dot was connected anew.',
  worker_not_found:'The worker it was for has ended. Another one of the same name does not get it.'};
const ANEW='put what is left in a new file and leave out --request.';
const GO_ON='Once the reason is gone, the same command with this --request goes on from here. To change something, '+ANEW;
const REPEAT='Run the same command again with this --request, in a few minutes if the server refuses requests for now. It goes on from here, and nothing is given out twice.';
const JOINED='This went on with an earlier run of the same command that had not answered yet. To give all of these out anew, use a --request of your own.';
export const OTHER_TASKS='This --request stands for other tasks, or for these in another order. To change something, '+ANEW;

function save({key:[home,origin,controller],kind,payload:{job}},items) {
  const saved=saveIntents(home,origin,items.map(({request,hash,worker})=>({controller,request,kind,inputHash:hash,state:'pending',job,workerId:worker?.id})));
  items.forEach((item,i)=>{item.intent=saved[i].intent;});
}

// dot send has no preview. Before the first task goes out one look at the room finds the worker of each. From then on this number keeps to them,
// whoever gets their names. What the server would refuse is seen here too, as far as it shows: a worker does one task at a time.
async function settle(ctx,items) {
  const {workers}=await broker(ctx,'dot-worker-list',{job:ctx.payload.job,includeRetired:false,includeTurns:false});
  for(const item of items)fresh(ctx,item);
  // Another run with this number has begun meanwhile. It has settled the workers, and what they are busy with is this.
  if(items.some(begun))return;
  const each=look=>items.forEach(item=>{try{look(item);}catch(e){throw nothingSent(item.n,item.name,e);}}),ids=new Set();
  // Whoever is found is settled, also when somebody else is not there.
  try{each(item=>{
    const id=item.intent?.workerId,gone=id?REASON.worker_not_found+' Leave out --request to look the names up anew.':'No open worker of this room has this name or ID.';
    const worker=workerAmong(ctx,workers,id??item.name,gone);
    if(ids.has(worker.id))stop(2,'invalid_tasks',{hint:'An earlier task is for the same worker.'});
    ids.add(worker.id);
    item.worker=worker;
  });}finally{save(ctx,items.filter(({worker})=>worker));}
  each(({worker:{state,checkedBy}})=>{if(state!=='idle'||checkedBy)stop(1,'worker_busy',{hint:REASON.worker_busy});});
}

// What is noted of a task now: another run of the same command may have gone further with it.
function fresh(ctx,item) {
  try{item.intent=getIntent(...ctx.key,item.request)??item.intent;}catch{ /* What is known so far still holds. */ }
  return item.intent;
}

// The receipt has one worker and one task, under the number of this one. Any other leaves open what became of it.
function receiptOf({request,intent},{workers,operations}) {
  const [worker,op]=[workers,operations].map(rows=>Array.isArray(rows)&&rows.length===1?rows[0]:null);
  if(!WORKER_ID.test(worker?.id??'')||worker.id!==(intent.workerId??worker.id)||op?.workerId!==worker.id||op.request!==request||!MSG.test(op.taskId??''))
    stop(4,'outcome_unknown');
  return {workerId:worker.id,taskId:op.taskId};
}

// These come before anybody has looked for an earlier try. They leave open what became of one whose answer was lost.
const UNSEEN=/^(server_busy|dot_request_failed|worker_lease_required|worker_controller_refused|registry_\w+)$/;

async function give(ctx,items) {
  const {key,verb,request,payload:{expectedBindingHash}}=ctx;
  if(verb==='send'&&!items.some(begun))await settle(ctx,items);
  else save(ctx,items);
  // What has begun by now was given out by another run.
  const joined=ctx.unnumbered&&items.some(begun);
  if(verb==='spawn')note(ctx,{state:'applying'});
  for(const item of items){
    const {n,name,payload}=item,mark=patch=>{item.intent={...item.intent,...patch};note(ctx,patch,item.request);};
    if(item.intent.taskId)continue;
    let mine;
    try{
      // It goes out only once this is noted: whoever goes on after a run that was cut off has to know that it may have arrived.
      mine=item.intent=updateIntent(...key,item.request,{state:'applying'});
      const res=await admin(ctx,{...payload,request:item.request,...(verb==='spawn'?{apply:true,expectedBindingHash}:{worker:item.intent.workerId})});
      mark({state:'accepted',...receiptOf(item,res)});
    }catch(e){
      if(!(e instanceof Exit)&&!(e instanceof DotIntentsError))throw e;
      const {taskId,state,updatedAt}=fresh(ctx,item);
      if(taskId)continue;
      const {ok,error,hint=REASON[error],...rest}=e.out??{error:e.code,hint:'This PC could not note it before it goes out.'};
      // Something else may have brought it to the server: an earlier try, or another run that has noted something since.
      const tried=OPEN.includes(mine?mine.was:state)||!!mine&&mine.updatedAt!==updatedAt,unknown=e.exit===4||UNSEEN.test(error)&&tried;
      mark({state:unknown?'uncertain':'refused'});
      stop(unknown?4:e.exit,error,{...rest,...standing(ctx,items),hint:taskName(n,name)+
        (unknown?' may have been accepted: there was no clear answer.':' was refused: '+refusalOf(error,hint))+
        (n<items.length?' Those after it were not sent. ':' ')+
        (unknown?REPEAT:rest.next==='preview'?'Make a new preview with this --request. It leaves out what was accepted.':error==='worker_not_found'?'Now '+ANEW:GO_ON)});
    }
  }
  ctx.settled=true;
  note(ctx,{state:'accepted'});
  return {ok:true,request,...standing(ctx,items),next:'wait',...(joined&&{hint:JOINED})};
}
