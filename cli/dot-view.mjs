// What madang dot prints: nothing secret, nothing twice, and what a state means in words.
import { QUIET_MINUTES, canonical } from './dot-args.mjs';

const SECRET_KEYS=new Set(['dotThread','dot_thread','threadId','thread_id','connectionId','connection_id','roleRevision',
  'role_revision','senderBinding','sender_binding','token','keyId','key_id','creationTurnId','creation_turn_id',
  'origin','endpoint','session','body','brief','message','expectedPath','providerTurnId','provider_turn_id','controller','subject','bindingHash','expectedBindingHash','priorKeyId','session_key']);

const TOKENISH=/mdg_[A-Za-z0-9_-]+|\b(?:dc|dk)[0-9a-f]{32}\b/gi;

export function redact(value,depth=0) {
  if(depth>12)return null;
  if(typeof value==='string')return value.replace(TOKENISH,'[redacted]');
  if(Array.isArray(value))return value.map(v=>redact(v,depth+1));
  if(value&&typeof value==='object'){
    const out={};
    for(const [k,v] of Object.entries(value)){
      if(k==='__proto__'||SECRET_KEYS.has(k)||/^(?:binding_hash|expected_binding_hash|prior_key_id|sessionKey)$/i.test(k))continue;
      out[k.replace(TOKENISH,'[redacted]')]=redact(v,depth+1);
    }
    return out;
  }
  return value;
}

// Display only: the server requests, waits and journal must always see complete records.
const objectRow=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const fieldsAgree=(a,b)=>Object.keys(b).every(k=>!Object.hasOwn(a,k)||canonical(a[k])===canonical(b[k]));

function drop(row,names){for(const key of names.split(' '))delete row[key];}

function rename(row,from,to){
  if(!Object.hasOwn(row,from)||Object.hasOwn(row,to)&&row[to]!==row[from])return;
  row[to]=row[from];delete row[from];
}

function identityRule(ctx,rows,ops){
  const ids=new Set(ctx.watchIds),aliases=new Map();
  for(const row of rows){
    if(!aliases.has(row.alias))aliases.set(row.alias,new Set());
    aliases.get(row.alias).add(row.id??row.worker);
  }
  for(const op of ops){
    if(op.takenOverBy)ids.add(op.takenOverBy.worker);
    if(op.takesOver||op.takenOverBy||['failed','rejected','retired','withdrawn'].includes(op.outcome))ids.add(op.workerId);
  }
  return w=>ctx.payload?.worker||ctx.payload?.force||!w.alias||aliases.get(w.alias).size>1||
    ids.has(w.id??w.worker)||w.checkedBy||w.rechecks||w.takesOver||w.takenOverBy||['forced','owner_ended'].includes(w.retireReason)||
    ['failed','retired'].includes(w.state)||['ended','not_started'].includes(w.reason);
}

function workerView(w,job,showId){
  const row={...w},requested=[];
  if(row.job===job)delete row.job;
  if(!showId(row))delete row.id;
  drop(row,'rootId path activeOpId createdAt quietMinutes');
  if(row.controlledBy==='lead')delete row.controlledBy;
  for(const k of ['attention','attentionMessageId','runtimeStatus','lastSeenAt','retiredAt','retireReason','activeTaskId','declineReason'])
    if(row[k]===null)delete row[k];
  rename(row,'activeTaskId','task');rename(row,'attentionMessageId','answerTo');
  for(const k of ['model','effort']){
    if(!objectRow(row[k]))continue;
    const meta={...row[k]};
    if(!Object.hasOwn(row,'requested')&&typeof meta.requested==='string'){requested.push(meta.requested);delete meta.requested;}
    if(Object.keys(meta).length)row[k]=meta;
    else delete row[k];
  }
  if(requested.length)row.requested=requested.join(' ');
  return row;
}

function previewView(v){
  if(objectRow(v.room)){
    const room={...v.room};drop(room,'project name createdAt lastAt continues');
    if(room.job===v.job)delete room.job;
    if(room.state==='open')delete room.state;
    if(room.lead==='you')delete room.lead;
    v.room=room;
  }
  return v;
}

function availableDot(d){
  if(!objectRow(d)||Object.keys(d).length!==2||typeof d.dot!=='string')return d;
  return ['ready','silent','unreachable','not_connected'].includes(d.state)?d.dot+' '+d.state:d;
}

function operationView(op,v,single){
  const r={...op};
  if(r.job===v.job)delete r.job;
  if(r.request===v.request)delete r.request;
  drop(r,'rootId ordinal controlId claimId reportId createdAt updatedAt');
  if(single){
    delete r.opId;
    if(['dispatch','spawn','answer','check','retire'].includes(r.kind))delete r.kind;
  }
  for(const k of ['answerId','declineReason'])if(r[k]===null)delete r[k];
  rename(r,'taskId','task');
  return r;
}

function placeOperations(v,ops,workers,listing){
  const byId=new Map(workers.map((w,i)=>[w.id,v.workers[i]])),groups=new Map(),loose=[];
  for(const op of ops){
    const r=operationView(op,v,!listing&&ops.length===1);
    const row=byId.get(op.workerId)??(workers.length===1 && (op.workerId==null || !listing && op.takesOver)?v.workers[0]:null);
    if(row && op.takesOver && !byId.has(op.workerId))r.checker=op.workerId;
    if(listing){
      if(row&&!row.id&&op.workerId!=null&&!Object.hasOwn(r,'worker')){r.worker=row.alias;delete r.workerId;}
      loose.push(r);continue;
    }
    if(!row){
      if(ops.length===1&&!workers.length&&fieldsAgree(v,r))Object.assign(v,r);
      else loose.push(r);
      continue;
    }
    if(Object.hasOwn(row,'operations')){loose.push(r);continue;}
    delete r.workerId;
    if(!groups.has(row))groups.set(row,[]);
    groups.get(row).push(r);
  }
  for(const [row,items] of groups){
    if(items.length===1&&fieldsAgree(row,items[0]))Object.assign(row,items[0]);
    else row.operations=items;
  }
  if(loose.length||listing)v.operations=loose;
}

export function dotView(ctx,safe){
  const v={...safe},p=ctx.payload??{};
  if(v.ok===true)delete v.ok;
  if(p.job&&v.job==null)v.job=p.job;
  if(Array.isArray(v.tasks))v.tasks=v.tasks.map(({id,request,...row})=>row);
  if(v.preview===true)return previewView(v);
  if(ctx.verb==='watch'){
    const showId=identityRule(ctx,[...(v.events??[]),...(v.working??[]),...(v.leftOut??[])],[]);
    for(const k of ['events','working','leftOut'])if(Array.isArray(v[k]))v[k]=v[k].map(row=>{
      if(showId(row))return row;
      const {worker,...rest}=row;return rest;
    });
    return v;
  }
  const workers=(v.workers??[]).filter(objectRow),ops=(v.operations??[]).filter(objectRow);
  const listing=ctx.verb==='list',turnsRequested=p.includeTurns&&Array.isArray(v.operations);
  if(!v.job&&workers.length&&workers.every(w=>w.job===workers[0].job)&&workers[0].job)v.job=workers[0].job;
  if(v.preview===false)delete v.preview;
  if(listing&&v.ok!==false)delete v.roots;
  if(listing&&Array.isArray(v.available))v.available=v.available.map(availableDot);
  const showId=identityRule(ctx,workers,ops);
  if(Array.isArray(v.workers))v.workers=workers.map(w=>workerView(w,v.job,showId));
  rename(v,'taskId','task');
  delete v.operations;
  if(listing?turnsRequested||v.ok===false&&ops.length:ops.length)placeOperations(v,ops,workers,listing);
  if(v.workers?.length===1)for(const k of ['task','answerTo'])
    if(Object.hasOwn(v,k)&&v[k]===v.workers[0][k])delete v.workers[0][k];
  return v;
}

const STOPPED='In ChatGPT its turn has ended, but no DONE came. It does not go on by itself, and dot send --add does not wake it. First read its last REPORT in the room, '+
  'if there is one, and look at the work. Then end it with dot retire --force and give a new worker only what is left, with what you found.';

const NEVER_STARTED='In ChatGPT its turn has ended before it opened the task, so this worker did nothing. End it with dot retire --force and start again. '+
  'stopReason, if there is one, is the error from ChatGPT: if it is about the model or the effort, choose another.';
const stoppedText=x=>x.neverStarted?NEVER_STARTED:STOPPED;

// Says in words that a busy worker has been silent on its task for a while. Whether it still works is not known, so nothing
// is done about it here. One that waits for an answer is no surprise.
export function sayQuiet(worker) {
  if(worker?.helpers){
    const {agents,at}=worker.helpers;
    worker.helperSummary=`${agents.length} helpers, ${agents.filter(a=>a.status==='running').length} running at ${at}.`;
  }
  if(worker?.others){
    const {at,of,ended,outside,elsewhere}=worker.others;
    worker.seatSummary=at?`Running at ${at}: ${[...of.map(w=>w.alias+' helpers '+w.running),'helpers elsewhere '+elsewhere,'ended workers '+ended,'outside Madang '+outside].join(', ')}.`:
      'Agents Madang does not know about may be using seats on this Dot.';
  }
  if(worker?.stoppedAt){
    worker.stopped=stoppedText(worker);
    return;
  }
  const minutes=worker?.state==='busy'&&!worker.attention?worker.quietMinutes:0;
  if(!(minutes>=QUIET_MINUTES))return;
  const clock=new Date(worker.taskHeardAt).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
  worker.quiet=`No word on this task since ${clock} (${minutes<120?minutes+' minutes':Math.floor(minutes/60)+' hours'} ago). `+
    'It may still be at work. dot check asks the Dot: a turn that has ended then shows as stopped. dot retire --force ends the assignment.';
}

// What it means that a Dot does not answer. ChatGPT takes the signals of a Dot at its daily limit as well, so that is a guess.
const DOT_SAYS={
  silent:'ChatGPT takes the signals for this Dot, but nobody answers. It may have reached its daily limit. To find out, write one line in the Dot\'s chat in ChatGPT. '+
    'What nobody has taken up waits and starts by itself once the Dot answers. Do not send it again.',
  checking:'A worker of this Dot speaks again, but the Dot itself has not answered yet. What waits starts once it does.',
  unreachable:'ChatGPT does not accept the signals for this Dot, or nothing is subscribed. This is the connection, not the daily limit: send the Dot\'s subscription request in ChatGPT again.',
  back:'The Dot answers again. First it said how its workers stand; what waited now starts, one after the other.',
};

export function sayDot(x) {
  const says=x?.reason==='stopped'?stoppedText(x):DOT_SAYS[x?.state??(typeof x?.reason==='string'&&x.reason.startsWith('dot_')?x.reason.slice(4):'')];
  if(says)x.meaning=says;
}
