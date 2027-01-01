import { BYTES_PER_DAY, MAX_BODY, SENDS_PER_HOUR, type Row } from '../mail/core';
import { sentBy } from '../mail/usage';
import { OPEN_CONTROLS, READY_CONTROLS } from '../storage/dot-schema';

const size = {
  control_ack: 2048, control_done: 4096, worker_ready: 1024,
  worker_attention: MAX_BODY, worker_done: MAX_BODY,
};
type Slot = keyof typeof size;
const control:Slot[]=['control_ack','control_done'];
const task:Slot[]=[...control,'worker_attention','worker_done'];
const spawn:Slot[]=[...control,'worker_ready'];
const workerKey=(agent:SqlStorageValue)=>'worker:'+agent;
const checkKey=(id:SqlStorageValue)=>'check:'+id;

function reserved(sql:SqlStorage,holder:string|null=null,slot:Slot|null=null){
  const totals=sql.exec(`SELECT SUM(reserved_count) n,SUM(reserved_bytes) bytes
    FROM work_quota_reservations WHERE ? IS NULL OR holder_id<>? OR slot_kind<>?`,
    holder,holder,slot).toArray()[0];
  return {count:Number(totals.n),bytes:Number(totals.bytes)};
}

// Called before inserting any request, operation or bell, in the same transaction.
// An answer can reuse the worker's existing final-result slot.
export function canReserve(sql:SqlStorage,now:number,kind:'task'|'spawn'|'check',count=1,agent?:SqlStorageValue){
  const needed=kind==='check'?control:kind==='spawn'?spawn:task;
  const amounts=reserved(sql);
  const retained=new Set(agent ? sql.exec('SELECT slot_kind FROM work_quota_reservations WHERE holder_id=?',
    workerKey(agent)).toArray().map(r=>r.slot_kind) : []);
  for(const key of needed)if(!retained.has(key)){
    amounts.count+=count;
    amounts.bytes+=count*size[key];
  }
  const used=cloudUsage(sql,now);
  return Number(used.n)+amounts.count<=SENDS_PER_HOUR && Number(used.bytes)+amounts.bytes<=BYTES_PER_DAY;
}

function cloudUsage(sql:SqlStorage,now:number){
  const {hour:n,bytes}=sentBy(sql,now,'cloud');
  return {n,bytes};
}

// Match only after agentReply validated the sender, control and generation.
// In particular an ordinary REPORT never spends a READY reservation.
export function cloudSlot(kind:string,op:Row|undefined,member:Row|null){
  if(op){
    const holder=op.kind==='check'?checkKey(op.op_id):workerKey(op.agent_id);
    const slot:Slot=kind==='ACK'?'control_ack':kind==='REPORT'?'worker_ready':'control_done';
    return {holder,slot};
  }
  if(member?.kind==='worker'){
    const slot:Slot=kind==='DONE'?'worker_done':'worker_attention';
    return {holder:workerKey(member.agent_id),slot};
  }
  return null;
}

export function fitsCloudQuota(sql:SqlStorage,hourCount:number,dayBytes:number,bytes:number,own:ReturnType<typeof cloudSlot>){
  const other=reserved(sql,own?.holder,own?.slot);
  return hourCount+1+other.count<=SENDS_PER_HOUR && dayBytes+bytes+other.bytes<=BYTES_PER_DAY;
}

function put(sql:SqlStorage,holder:string,agent:SqlStorageValue,slots:Slot[],now:number,runId:SqlStorageValue=null){
  for(const slot of slots)sql.exec(`INSERT OR IGNORE INTO work_quota_reservations
    (holder_id,slot_kind,principal,agent_id,reserved_count,reserved_bytes,updated_at,run_id)
    VALUES(?,?,'cloud',?,1,?,?,?)`,holder,slot,agent,size[slot],now,runId);
}

export function reserveControl(sql:SqlStorage,agent:SqlStorageValue,op:string,kind:string,hasTask:boolean,now:number,runId?:SqlStorageValue){
  if(kind==='check')put(sql,checkKey(op),agent,control,now);
  else put(sql,workerKey(agent),agent,hasTask?task:spawn,now,runId);
}

// A start that waits for a place has no control, so nothing is held for it.
export const releaseWorker=(sql:SqlStorage,agent:SqlStorageValue)=>sql.exec('DELETE FROM work_quota_reservations WHERE holder_id=?',workerKey(agent));

export function consumeCloudSlot(sql:SqlStorage,own:ReturnType<typeof cloudSlot>,op:Row|undefined,member:Row|null){
  if(!own)return;
  sql.exec('DELETE FROM work_quota_reservations WHERE holder_id=? AND slot_kind=?',own.holder,own.slot);
  if(op?.kind==='check')return;
  const id=op?.agent_id??member?.agent_id;
  if(!id)return;
  const worker=sql.exec('SELECT state FROM dot_agents WHERE agent_id=?',id).toArray()[0];
  // A worker can finish before the root reports a send. Keep the control
  // reservation until the report arrives, and vice versa for late READY.
  if(own.slot==='worker_done'||worker?.state==='idle')
    sql.exec(`DELETE FROM work_quota_reservations WHERE holder_id=? AND slot_kind IN ('worker_done','worker_attention')`,own.holder);
  if(op?.kind==='answer' && own.slot==='control_done' &&
      sql.exec("SELECT 1 FROM dot_operations WHERE op_id=? AND outcome='rejected'",op.op_id).toArray().length)
    sql.exec("DELETE FROM work_quota_reservations WHERE holder_id=? AND slot_kind='worker_attention'",own.holder);
}

// Keeps only the reservations of what is still under way, after mail was deleted or controls ended in number.
export function reconcileQuota(sql:SqlStorage,now:number){
  const existing=new Map(sql.exec('SELECT * FROM work_quota_reservations').toArray()
    .map(r=>[r.holder_id+'/'+r.slot_kind,r]));
  const rows=sql.exec(`SELECT o.*,a.state AS worker_state,a.active_task_id,wa.run_id
    FROM dot_agents a INDEXED BY da_path_active CROSS JOIN dot_operations o ON o.rowid IN (
      SELECT rowid FROM dot_operations INDEXED BY do_pending WHERE agent_id=a.agent_id
        AND kind='check' AND ${OPEN_CONTROLS}
      UNION ALL
      SELECT rowid FROM dot_operations INDEXED BY do_ready WHERE agent_id=a.agent_id AND ${READY_CONTROLS}
        AND result_id IS NULL AND outcome IN ('queued','claimed','done')
      UNION ALL
      SELECT rowid FROM dot_operations WHERE a.active_task_id IS NOT NULL AND task_id=a.active_task_id
        AND outcome IN ('queued','claimed','sent','uncertain')
        AND rowid=(SELECT MAX(p.rowid) FROM dot_operations p WHERE p.agent_id=a.agent_id
          AND p.kind IN ('spawn','dispatch','answer') AND NOT (p.kind='answer' AND p.outcome IN ('withdrawn','rejected'))))
    LEFT JOIN work_attempts wa ON wa.dot_op_id=o.op_id
    WHERE a.retired_at IS NULL AND o.control_id IS NOT NULL`).toArray();
  for(const o of rows){
    const slots:Slot[]=[];
    if(o.outcome==='queued')slots.push('control_ack');
    if(o.outcome==='queued'||o.outcome==='claimed')slots.push('control_done');
    if(o.kind==='spawn' && !o.task_id)slots.push('worker_ready');
    else if(o.kind!=='check' && o.worker_state==='busy'){
      if(!o.result_id)slots.push('worker_attention');
      if(!o.result_id || sql.exec("SELECT 1 FROM messages WHERE id=? AND kind IN ('QUESTION','BLOCKED')",o.result_id).toArray().length)
        slots.push('worker_done');
    }
    const holder=o.kind==='check'?checkKey(o.op_id):workerKey(o.agent_id);
    for(const slot of slots){
      const key=holder+'/'+slot, old=existing.get(key);
      existing.delete(key);
      if(old && old.reserved_count===1 && old.reserved_bytes===size[slot] && old.run_id===o.run_id)continue;
      sql.exec(`INSERT OR REPLACE INTO work_quota_reservations
        (holder_id,slot_kind,principal,run_id,agent_id,reserved_count,reserved_bytes,updated_at)
        VALUES(?,?,'cloud',?,?,1,?,?)`,holder,slot,o.run_id,o.agent_id,size[slot],now);
    }
  }
  for(const r of existing.values())
    sql.exec('DELETE FROM work_quota_reservations WHERE holder_id=? AND slot_kind=?',r.holder_id,r.slot_kind);
}
