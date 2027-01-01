import type {MailService} from '../mailbox';
import {checksOf} from './chain';
import {iso,type Row} from '../mail/core';
import {CURRENT_OPERATION} from '../mail/evidence';
import {workBodyHash} from '../work/proof-hash';

// How long a control waits for the Dot to take it up, and then for its outcome. After that it is refused, or its outcome is
// unknown, and the owner can go on.
export const START_MS=15*60_000,CONFIRM_MS=10*60_000;

export const UNUSED_MS=7*24*60*60_000;
// When an idle worker ends if it gets no task. used: the last change of its latest operation.
export const unusedUntil=(created:SqlStorageValue,used:SqlStorageValue)=>iso(Math.max(Number(created),Number(used))+UNUSED_MS);

// A name is taken once in a room, whichever Dot its worker belongs to. but: the worker that asks for itself.
export function aliasTaken(sql:SqlStorage,alias:string,room:SqlStorageValue,but:SqlStorageValue=''){
  return !!sql.exec(`SELECT 1 FROM dot_agents INDEXED BY da_name_active
    WHERE job=? AND alias=? AND retired_at IS NULL AND agent_id<>? LIMIT 1`,room,alias,but).toArray().length;
}
// A waiting dispatch still has a worker, but uses no seat. A waiting spawn has neither.
export function openWorkers(sql:SqlStorage){
  return new Map(sql.exec(`SELECT r.dot,COUNT(*) AS n,SUM(a.state<>'idle' AND q.agent_id IS NULL) AS busy FROM dot_agents a INDEXED BY da_path_active
    CROSS JOIN dot_roots r ON r.root_id=a.root_id
    LEFT JOIN dot_seats q ON q.agent_id=a.agent_id AND q.again IS NOT NULL
    LEFT JOIN dot_operations o ON o.op_id=q.op_id
    WHERE a.kind='worker' AND a.retired_at IS NULL AND o.kind IS NOT 'spawn' GROUP BY r.dot`).toArray()
    .map(r=>[String(r.dot),{open:Number(r.n),busy:Number(r.busy)}]));
}
// The team a task leads, and whether a task is a part that a lead asked for (dot/team.ts).
export const teamOf=(s:MailService,task:SqlStorageValue|undefined)=>task==null?undefined:
  s.sql.exec('SELECT * FROM dot_teams WHERE task_id=?',task).toArray()[0] as Row|undefined;
export const isPart=(s:MailService,task:SqlStorageValue)=>s.sql.exec('SELECT 1 FROM dot_parts WHERE mail_id=?',task).toArray().length>0;

export const memberRows=(index='',list=false)=>`SELECT a.*,r.dot,r.connection_id,r.role_revision${list?',r.agent_list':''} FROM dot_agents a${index&&' INDEXED BY '+index} JOIN dot_roots r USING(root_id)`;

export const members=memberRows();

export function agentRow(s:MailService,id:SqlStorageValue) {
  return s.sql.exec(members+' WHERE agent_id=?',id).toArray()[0];
}

export function currentOperation(s:MailService,id:SqlStorageValue) {
  return s.sql.exec(`SELECT o.* FROM dot_operations o WHERE o.agent_id=? AND ${CURRENT_OPERATION}
    ORDER BY o.rowid DESC LIMIT 1`,id).toArray()[0];
}

// What a worker sends for the task of this operation counts. After its Dot has refused the start for good, nothing of it does any more.
export const mailCounts=(o:Row)=>['claimed','sent','uncertain'].includes(String(o.outcome));

// The workers that end with this task of a lead (dot/end.ts): those whose latest task was a part of it. One that has a task of
// somebody else by now stays, and an idle one's latest task still tells who last gave it work.
export const endWith=(s:MailService,task:SqlStorageValue)=>s.sql.exec(`SELECT DISTINCT a.agent_id,a.state FROM dot_parts p JOIN dot_agents a ON a.agent_id=p.agent_id
    WHERE p.task_id=? AND a.retired_at IS NULL`,task).toArray().flatMap((a):Row[]=>{
  const last=currentOperation(s,a.agent_id);
  return last && s.sql.exec('SELECT 1 FROM dot_parts WHERE task_id=? AND mail_id=?',task,last.task_id).toArray().length?[{...a,op_id:last.op_id}]:[];
});
// What the owner is told of them before they end the lead. mark stands for who they are and what each of them is at. The end brings it back
// (expectedEnds) and is refused when it is another one by then, for as many may be others. '' stands for nobody.
export type Ends={workers:number;busy:number;mark:string};
export const endsOf=(s:MailService,task:SqlStorageValue):Ends=>{
  const all=endWith(s,task),busy=all.filter(a=>a.state!=='idle').length;
  return {workers:all.length,busy,mark:all.length?workBodyHash(all.map(a=>[a.agent_id,a.op_id,a.state!=='idle'].join()).sort().join()).slice(0,16):''};
};
// All that ended by this one end: the worker, and those that went with it.
export const endedBy=(s:MailService,end:Row)=>[end.agent_id,
  ...[...checksOf(s.sql,currentOperation(s,end.agent_id)?.task_id??null)].filter(c=>c.retired_at===end.created_at).map(c=>c.worker),
  ...s.sql.exec(`SELECT DISTINCT a.agent_id FROM dot_teams t JOIN dot_parts p USING(task_id)
    JOIN dot_agents a ON a.agent_id=p.agent_id WHERE t.lead_id=? AND a.retired_at=? AND a.retire_reason='lead_ended'`,end.agent_id,end.created_at).toArray().map(a=>a.agent_id)];
