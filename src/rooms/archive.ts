import { Outcome, singleAgent, DAY, STORE_CAP, ARCHIVE_SOFT, ARCHIVE_TARGET, EMERGENCY_TARGET, READ_BUDGET, KEEP_MESSAGES, bad, conflict, iso, Row } from '../mail/core';
import { PUBLIC_JOB } from '../mail/policy';
import { markWorkLoss, WORK_LOSS_ARCHIVE, WORK_LOSS_PRUNE } from '../work/store';
import { reconcileQuota } from '../work/quota';
import type { MailService } from '../mailbox';

export function markLoss(s: MailService, upTo: number): void {
  s.sql.exec(`UPDATE dot_agents SET attention='uncertain',attention_message_id=NULL
    WHERE state='busy' AND active_task_id IN (SELECT id FROM messages WHERE seq<=?)`,upTo);
  s.sql.exec(`UPDATE dot_operations SET outcome='uncertain',updated_at=? WHERE task_id IN (
    SELECT active_task_id FROM dot_agents WHERE state='busy' AND active_task_id IN (SELECT id FROM messages WHERE seq<=?))
    AND rowid IN (SELECT MAX(rowid) FROM dot_operations WHERE task_id IS NOT NULL GROUP BY agent_id)
    AND outcome IN ('queued','claimed','sent')`,Date.now(),upTo);
  s.sql.exec(
    `DELETE FROM presence WHERE job IN (SELECT job FROM messages WHERE seq<=?)
     AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.job=presence.job AND m.seq>?)`,
    upTo, upTo,
  );
  s.sql.exec(
    `UPDATE rooms SET lost_upto=MAX(COALESCE(lost_upto,0),(SELECT MAX(seq) FROM messages m WHERE m.job=rooms.job AND m.seq<=?))
     WHERE state<>'archived' AND EXISTS(SELECT 1 FROM messages m WHERE m.job=rooms.job AND m.seq<=?)`,
    upTo,
    upTo,
  );
}

/** Choose the archive page by size before fetching any bodies (including the lookahead). */
export function exportPage(s: MailService, after:number, n:number, job?:string) {
  const candidates=s.sql.exec(`SELECT seq,bytes FROM messages WHERE ${job===undefined?PUBLIC_JOB:'job=?'}
    AND seq>? ORDER BY seq LIMIT ?`,...(job===undefined?[]:[job]),after,n+1).toArray();
  const seqs:number[]=[];
  let bytes=0;
  for(const r of candidates.slice(0,n)){
    if(seqs.length && bytes+Number(r.bytes)>READ_BUDGET)break;
    seqs.push(Number(r.seq));bytes+=Number(r.bytes);
  }
  const messages:Row[]=seqs.length?s.sql.exec(`SELECT seq,id,job,principal,from_label,to_,kind,body,supersedes,reply_to,
    client_request_id,body_hash,bytes,created_at,key_id,delivered_at,
    (SELECT 'historical' FROM mail_set_aside WHERE message_id=messages.id) AS disposition
    FROM messages WHERE seq IN (SELECT value FROM json_each(?)) ORDER BY seq`,JSON.stringify(seqs)).toArray().map(r=>{
    const {delivered_at,disposition,...message}=r;
    if(disposition)message.disposition=disposition;
    return singleAgent(String(r.to_))?{...message,deliveredAt:iso(delivered_at)}:message;
  }):[];
  return {messages,nextSeq:seqs.at(-1)??after,more:candidates.length>seqs.length};
}

// ---------- retention ----------

/** Keep the running byte total and the oldest kept seq (readers before it get gap=true) after deleting messages. */
export function afterDelete(s: MailService, freed: number, deletedUpTo: number): void {
  s.set('total_bytes', Math.max(0, Number(s.get('total_bytes') ?? '0') - freed));
  const min = s.sql.exec(`SELECT MIN(seq) AS s FROM messages WHERE ${PUBLIC_JOB}`).toArray()[0];
  s.set('min_seq_kept', min && min.s !== null ? Number(min.s) : deletedUpTo + 1);
  s.sql.exec('DELETE FROM dot_watch WHERE seq<=?', deletedUpTo);
}

/** What the PC should archive: everything older than KEEP_MESSAGES, plus the oldest mail while the store is above ARCHIVE_SOFT. */
export function archiveStatus(s: MailService, now: number): Record<string, unknown> {
  const total = Number(s.get('total_bytes') ?? '0');
  const old = s.sql.exec(`SELECT MAX(seq) AS s FROM messages WHERE ${PUBLIC_JOB} AND created_at<?`, now - KEEP_MESSAGES).toArray()[0];
  let dueUpTo = old && old.s !== null ? Number(old.s) : 0;
  if (total > ARCHIVE_SOFT) {
    let freed = 0;
    for (const r of s.sql.exec(`SELECT seq,bytes FROM messages WHERE ${PUBLIC_JOB} ORDER BY seq`)) {
      freed += Number(r.bytes);
      if (total - freed <= ARCHIVE_TARGET) {
        dueUpTo = Math.max(dueUpTo, Number(r.seq));
        break;
      }
    }
  }
  const due = s.sql.exec(`SELECT COUNT(*) AS c, COALESCE(SUM(bytes),0) AS b FROM messages WHERE ${PUBLIC_JOB} AND seq<=?`, dueUpTo).toArray()[0];
  return {
    totalBytes: total,
    softCapBytes: ARCHIVE_SOFT,
    capBytes: STORE_CAP,
    keepDays: KEEP_MESSAGES / DAY,
    minSeqKept: Number(s.get('min_seq_kept') ?? '0') || Number(s.sql.exec(`SELECT MIN(seq) AS s FROM messages WHERE ${PUBLIC_JOB}`).toArray()[0].s ?? 1),
    archivedUpTo: Number(s.get('archived_upto') ?? '0'),
    prunedUnarchivedUpTo: Number(s.get('pruned_upto') ?? '0'),
    dueUpToSeq: dueUpTo,
    dueCount: Number(due.c),
    dueBytes: Number(due.b),
  };
}

/** Full store: delete the oldest mail (archived or not) until there is room, and record what was lost. */
export function emergencyPrune(s: MailService, incoming:number, canDrop:(upTo:number)=>boolean):boolean {
  const total = Number(s.get('total_bytes') ?? '0');
  let freed = 0;
  let upTo = 0;
  for (const r of s.sql.exec('SELECT seq,bytes FROM messages ORDER BY seq')) {
    freed += Number(r.bytes);
    upTo = Number(r.seq);
    if (total - freed + incoming <= EMERGENCY_TARGET) break;
  }
  if (!upTo) return true;
  if (!canDrop(upTo)) return false;
  // The caller commits these changes with the accepted mail, or rolls both back.
  markLoss(s, upTo);
  markWorkLoss(s.sql,WORK_LOSS_PRUNE,upTo);
  s.sql.exec(`UPDATE dot_operations SET outcome='uncertain',updated_at=? WHERE kind IN ('spawn','check','dispatch','answer')
    AND outcome IN ('queued','claimed') AND control_id IN (SELECT id FROM messages WHERE seq<=?)`,Date.now(),upTo);
  s.sql.exec(`UPDATE dot_agents SET attention='uncertain' WHERE state='spawning' AND agent_id IN
    (SELECT agent_id FROM dot_operations WHERE kind='spawn' AND control_id IN (SELECT id FROM messages WHERE seq<=?))`,upTo);
  s.sql.exec('DELETE FROM messages WHERE seq<=?', upTo);
  reconcileQuota(s.sql,Date.now());
  afterDelete(s, freed, upTo);
  s.set('pruned_upto', upTo);
  s.audit('pc', 'emergency-prune', undefined, `store full: deleted unarchived mail up to seq ${upTo}`);
  return true;
}

export function archiveAdmin(s: MailService, action:string,input:Record<string,unknown>):Outcome<Record<string,unknown>> {
  if (action === 'archive-status') return { ok: archiveStatus(s, Date.now()) };
  if (action === 'archive-export') {
    const after = Math.max(0, Math.floor(Number(input.afterSeq ?? 0)) || 0);
    const n = Math.min(200, Math.max(1, Number(input.limit ?? 100) || 100));
    return {ok:exportPage(s, after,n)};
  }
  if (action === 'archive-confirm') {
    const upTo = Math.floor(Number(input.upToSeq ?? 0));
    const count = Math.floor(Number(input.count ?? -1));
    if (!(upTo > 0) || !(count >= 0)) return bad('archive-confirm needs upToSeq and count');
    let result: Outcome<Record<string, unknown>> = bad('not run');
    s.ctx.storage.transactionSync(() => {
      const have = s.sql.exec(`SELECT COUNT(*) AS c, COALESCE(SUM(bytes),0) AS b FROM messages WHERE ${PUBLIC_JOB} AND seq<=?`, upTo).toArray()[0];
      if (Number(have.c) !== count) {
        result = conflict(`server holds ${Number(have.c)} messages up to seq ${upTo}, PC saved ${count}; export again`);
        return;
      }
      markLoss(s, upTo);
      markWorkLoss(s.sql,WORK_LOSS_ARCHIVE,upTo);
      s.sql.exec(`DELETE FROM messages WHERE ${PUBLIC_JOB} AND seq<=?`, upTo);
      reconcileQuota(s.sql,Date.now());
      afterDelete(s, Number(have.b), upTo);
      s.set('archived_upto', Math.max(upTo, Number(s.get('archived_upto') ?? '0')));
      s.audit('pc', 'archive-confirm', undefined, `deleted ${count} up to ${upTo}`);
      result = { ok: { deleted: count, freedBytes: Number(have.b), archivedUpTo: upTo } };
    });
    return result;
  }
  return bad('unknown admin action');
}
