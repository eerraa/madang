import type {Row} from '../mail/core';
import {one} from '../storage/rows';

// The original task owns the conversation. Each checker has one task and may in turn have a checker.
export const takenFrom=(sql:SqlStorage,task:SqlStorageValue)=>one(sql,'SELECT task_id FROM dot_takeovers WHERE by_task_id=?',task)?.task_id;
export function originalTask(sql:SqlStorage,task:SqlStorageValue){
  for(let from;(from=takenFrom(sql,task))!==undefined;)task=from;
  return task;
}
export function* checksOf(sql:SqlStorage,task:SqlStorageValue){
  for(;;){
    const next=one(sql,`SELECT t.by_task_id AS task,a.agent_id AS worker,a.retired_at FROM dot_takeovers t
      JOIN messages m ON m.id=t.by_task_id JOIN dot_agents a ON a.agent_id=m.to_ WHERE t.task_id=?`,task);
    if(!next)return;
    yield next;
    task=next.task;
  }
}
export function checkedBy(sql:SqlStorage,task:SqlStorageValue|undefined){
  if(task!=null)for(const next of checksOf(sql,task))if(next.retired_at==null)return {worker:next.worker,task:next.task};
}
// Whose work a checker checks, also after it has ended. a: its row.
export const checks=(sql:SqlStorage,a:Row)=>a.checks==null?undefined:{worker:a.checks,alias:one(sql,'SELECT alias FROM dot_agents WHERE agent_id=?',a.checks)?.alias};
// The same as checkedBy for all live workers of a list, without a query for each: a checker that lives is at it now.
export const checkersOf=(live:Row[])=>new Map(live.filter(w=>w.checks!=null).map(w=>[w.checks,{worker:w.agent_id,task:w.op_task}]));
