import { WORK_CLOSED_SQL } from '../storage/work-schema';
import type { MailService } from '../mailbox';
import { bad, conflict } from '../mail/core';

/** Holds new controls back while the owner works on the server, and says whether anything is still under way. */
export function controlMaintenance(service:MailService,paused?:boolean,attemptId?:unknown,evidence?:unknown) {
  return service.ctx.storage.transactionSync(()=>{
    if(attemptId!==undefined || evidence!==undefined){
      if(typeof attemptId!=='string' || typeof evidence!=='string' || !evidence.trim() || evidence.length>500 ||
          paused!==undefined)return bad('invalid_effect_review');
      if(service.get('control_pause')!=='1')return conflict('pause_required');
      // Reconciliation records the owner's decision on external effects.
      // It never changes the original attempt or certifies termination.
      const existing=service.sql.exec('SELECT evidence FROM work_effect_reviews WHERE attempt_id=?',attemptId).toArray()[0];
      if(existing && existing.evidence!==evidence)return conflict('review_conflict');
      if(!existing && !service.sql.exec(`INSERT INTO work_effect_reviews(attempt_id,evidence,reviewed_at)
        SELECT a.attempt_id,?,? FROM work_attempts a JOIN work_runs r USING(run_id)
        WHERE a.attempt_id=? AND a.external_stop_state='unknown' AND r.state IN ('withdrawn','failed')`,
        evidence,Date.now(),attemptId).rowsWritten)return conflict('review_unavailable');
    }
    if(paused!==undefined)service.set('control_pause',paused?1:0);
    const blocked=service.get('control_pause')==='1';
    const count=(query:string)=>Number(service.sql.exec(query).toArray()[0].n);
    const pending=count(`SELECT COUNT(*) n FROM dot_operations
      WHERE kind IN ('dispatch','answer') AND outcome IN ('queued','claimed','uncertain')`);
    const openWork=count(`SELECT COUNT(*) n FROM work_runs WHERE state NOT IN ${WORK_CLOSED_SQL}`);
    const effects=`FROM work_attempts a JOIN work_runs r USING(run_id) WHERE a.external_stop_state='unknown'
      AND r.state IN ('withdrawn','failed') AND NOT EXISTS
      (SELECT 1 FROM work_effect_reviews v WHERE v.attempt_id=a.attempt_id)`;
    const pendingReviews=service.sql.exec(`SELECT a.attempt_id AS attemptId,a.run_id AS runId ${effects} LIMIT 50`).toArray();
    const unsettled=count(`SELECT (
      (SELECT COUNT(*) FROM work_bindings WHERE status='pending')+
      (SELECT COUNT(*) FROM work_state_queries WHERE status IN ('pending','answered'))+
      (SELECT COUNT(*) FROM work_decisions WHERE acknowledged_at IS NULL)+
      (SELECT COUNT(*) FROM work_acceptances WHERE local_settlement_pending=1)+
      (SELECT COUNT(*) ${effects})
    ) n`);
    return {ok:{paused:blocked,pending,openWork,unsettled,pendingReviews,
      controlsReady:blocked && !pending && !openWork && !unsettled,
      runtimeStopped:'UNVERIFIED'}};
  });
}
