import type {MailService} from '../mailbox';
import type {Row} from '../mail/core';
import {one} from '../storage/rows';
import {describedByDot} from './describe';
import {fresh,listOf,runningOn} from './helpers';
import {stopOf} from './quiet';
import {askForStops,pendingStops} from './tend';

const paths=(json:SqlStorageValue):string[]=>json==null?[]:JSON.parse(String(json));
// How long Madang goes on asking. After that the turns have most likely ended by themselves, and a Dot that cannot be reached
// would be asked for ever.
const ASK=60*60_000;
function keepStops(s:MailService,root:SqlStorageValue,paths:string[],now:number){
  s.sql.exec('UPDATE dot_roots SET pending_stop=? WHERE root_id=?',JSON.stringify({until:now+ASK,paths}),root);
  askForStops(s,root,now);
}
const skip=new Set(['spawn_failed','check_refused','stopped','checked','worker_expired','revoked','connection_changed']);

// Decide before retirement withdraws the task, clears its evidence and ends any parts.
export function requestStop(s:MailService,a:Row,op:Row|undefined,reason:string,now:number){
  if(!op || skip.has(reason))return;
  if(a.state==='idle'){
    if(a.requested_effort!=='ultra')return;
  }else if(!op.claim_id || op.result_id || op.outcome==='queued' || op.outcome==='rejected' && op.kind!=='spawn' || describedByDot(s,op)?.state==='describing' || stopOf(s,a))return;
  const root=one(s.sql,"SELECT agent_list,pending_stop FROM dot_roots WHERE root_id=? AND state='active'",a.root_id);
  if(!root)return;
  if(a.state==='idle'){
    const list=listOf(root.agent_list);
    if(!fresh(list,now) || !list.agents.some(h=>h.status==='running' && h.path.startsWith(a.path+'/')))return;
  }
  keepStops(s,a.root_id,[...pendingStops(root.pending_stop).paths,String(a.path)],now);
}

// Only the first ACK hands these paths out. A later end belongs to the next check.
export function claimStops(sql:SqlStorage,o:Row){
  const {paths:stop}=pendingStops(one(sql,'SELECT pending_stop FROM dot_roots WHERE root_id=?',o.root_id)?.pending_stop??null);
  if(!stop.length)return;
  sql.exec('UPDATE dot_operations SET stop=? WHERE op_id=?',JSON.stringify(stop),o.op_id);
  sql.exec('UPDATE dot_roots SET pending_stop=NULL WHERE root_id=?',o.root_id);
  return {stop};
}

// No blind retry after a lost answer. A later list must show the same worker or a descendant running.
// Only real checks have the root as agent. They run in order, so a lost one is among the last few.
export function afterCheck(s:MailService,o:Row,now:number,agents:{path:string;status:string}[]){
  const root=one(s.sql,"SELECT pending_stop FROM dot_roots WHERE root_id=? AND state='active'",o.root_id);
  if(!root)return;
  const {paths:pending}=pendingStops(root.pending_stop);
  const seen=new Map<string,number>();
  for(const {worker,path} of runningOn(s.sql,o.root_id,agents))
    if(worker?.retired_at!=null && !pending.includes(path))seen.set(path,Number(worker.retired_at));
  if(seen.size){
    const retry=new Set<string>(),since=Math.min(...seen.values());
    for(const prior of s.sql.exec('SELECT updated_at,stop,outcome FROM dot_operations WHERE agent_id=? ORDER BY rowid DESC LIMIT 10',o.root_id)){
      if(Number(prior.updated_at)<since)break;
      for(const path of paths(prior.stop))if(seen.has(path)){
        if(prior.outcome==='withdrawn' && !retry.has(path))retry.add(path);
        else{retry.delete(path);seen.delete(path);}
      }
      if(!seen.size)break;
    }
    if(retry.size)return keepStops(s,o.root_id,[...pending,...retry],now);
  }
  askForStops(s,o.root_id,now);
}
