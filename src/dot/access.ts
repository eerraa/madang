import type {MailService} from '../mailbox';
import {forbidden,type Outcome,type Row} from '../mail/core';
import {threadAccess} from '../mail/policy';
import {agentRow,currentOperation} from './agents';

// Every agent of a Dot signs in with the same connection, so an agent ID proves nothing. Each control that starts a turn
// carries a one-time code for the agent it is about. A worker trades it for a key only it has seen, and Madang opens its
// inbox and takes its mail only with the key. The Dot passes the codes on: if it uses one itself, the worker's own trade fails
// and the owner sees that.
const token=(prefix:string)=>prefix+Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');

export function issueAccess(s:MailService,agent:string,control:string){
  s.sql.exec('INSERT INTO dot_access(control_id,agent_id,code) VALUES(?,?,?)',control,agent,token('dc'));
}
export function accessCode(s:MailService,control:string){
  const row=s.sql.exec('SELECT code FROM dot_access WHERE control_id=?',control).toArray()[0];
  return row?String(row.code):null;
}
// The worker of this control has opened its inbox with its key: it was started, whatever the Dot says of it.
export const taskOpened=(s:MailService,control:SqlStorageValue)=>
  s.sql.exec('SELECT 1 FROM dot_access WHERE control_id=? AND used_at IS NOT NULL',control).toArray().length>0;
// Nobody has traded the code of this control, which is the first thing a worker does.
export const codeUntouched=(s:MailService,control:SqlStorageValue)=>
  s.sql.exec('SELECT 1 FROM dot_access WHERE control_id=? AND key IS NULL',control).toArray().length>0;
const currentAccess=(s:MailService,agent:string)=>{
  const op=currentOperation(s,agent);
  return op?.control_id==null?undefined:s.sql.exec('SELECT * FROM dot_access WHERE control_id=? AND agent_id=?',op.control_id,agent).toArray()[0];
};
// The code of this control was offered again after its use.
export const accessReused=(s:MailService,control:SqlStorageValue)=>
  s.sql.exec('SELECT 1 FROM dot_access WHERE control_id=? AND reused_at IS NOT NULL',control).toArray().length>0;

// Until its key is used, a worker's repeated trade replaces it, so a lost answer costs nothing and only the latest key
// works.
export function openAccess(s:MailService,code:unknown,dot:string,binding:unknown,now:number,
    brief:(a:Row,control:string,key:string)=>string|null):Outcome<Record<string,unknown>>{
  const refuse=(reason:string,agent?:unknown)=>{
    s.audit('cloud','dot-access',{dot,agent,error:reason},'denied');
    return forbidden(reason);
  };
  const row=typeof code==='string'?s.sql.exec('SELECT * FROM dot_access WHERE code=?',code).toArray()[0]:undefined;
  const a=row && agentRow(s,row.agent_id);
  if(!row || !a || threadAccess(s,a,dot,binding))return refuse('access_code_invalid');
  const id=String(a.agent_id),op=currentOperation(s,id);
  // The control must have been taken up: nobody can use the code of a control that is still waiting.
  if(a.retired_at!=null || op?.control_id!==row.control_id || !['claimed','sent','done','uncertain'].includes(String(op.outcome)))
    return refuse('access_code_expired',id);
  if(row.used_at!=null){
    s.sql.exec('UPDATE dot_access SET reused_at=COALESCE(reused_at,?) WHERE control_id=?',now,row.control_id);
    return refuse('access_code_used',id);
  }
  const key=token('dk'),control=String(row.control_id),text=brief(a,control,key);
  if(text===null)return refuse('access_code_expired',id);
  s.sql.exec('UPDATE dot_access SET key=? WHERE control_id=?',key,control);
  return {ok:{agent:{for:id,job:a.job,control,access:key,...(op.task_id!=null&&{task:op.task_id}),brief:text}}};
}
export function accessRefusal(s:MailService,agent:string,key:unknown,now:number){
  const row=currentAccess(s,agent);
  if(!row || row.key===null || row.key!==key)return forbidden('agent_access_required');
  if(row.used_at==null)s.sql.exec('UPDATE dot_access SET used_at=? WHERE control_id=?',now,row.control_id);
  return null;
}
