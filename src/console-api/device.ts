import { pcProfile } from './agent';
import { pcFile } from './files';
import { pairProof } from './host';
import { requestPair, syncHost } from './host-input';
import { Problem, check, nativeMode } from './policy';
import { transition } from './state.mts';
import { activityReport } from '../dot/activity.mts';
import { PROTOCOLS, type Row } from '../mail/core';
import { sha256Hex } from '../mail/webhook';
import { consoleWork, reconcileConsoleWork } from '../work/delivery';
import { syncWork } from '../work/interop';
import { z } from 'zod';
import { DAY, type Work } from './context';
import { type Json, claim, event, grant, ok, parse, proposal, settingsRequest } from './schemas';

// What waited for the Dot to be reachable goes out. True: something did.
function wakeCloud({ sql, rows, active, live }: Work, job: string, now: number) {
  let woke = false;
  sql.exec("UPDATE console_tasks SET state='expired' WHERE job=? AND state='pc_wait' AND expires<=?", job, now);
  for (const t of rows("SELECT * FROM console_tasks WHERE job=? AND state='pc_wait'", job)) {
    if (!active(String(t.target)) || !live(job, String(t.instruction))) continue;
    sql.exec("UPDATE deliveries SET state='pending', next_at=? WHERE event_id=? AND state='pc_wait'", now, 'evt_' + t.id);
    sql.exec("UPDATE console_tasks SET state='sent' WHERE id=?", t.id);
    woke = true;
  }
  return woke;
}

// The next task of every agent that is free. A PC that never journaled a claim is offered the same one again.
function claimTasks(w: Work, roomRow: Row, labels: string[], now: number, wake: (job: string, now: number) => void) {
  const { sql, one, reconcile, profile, live, policy } = w;
  const job = String(roomRow.job);
  policy.refresh(job, now);
  // A claim can be lost before the client journals it. A start always records a digest.
  // Re-offer only unstarted work to the same device with the same immutable ID.
  sql.exec(
    "UPDATE console_tasks SET state='queued' WHERE job=? AND state IN ('claimed','uncertain') AND report IS NULL AND updated<?",
    job, now - 30000,
  );
  sql.exec(
    "UPDATE console_tasks SET state='expired' WHERE job=? AND state IN ('queued','claimed') AND expires<=?",
    job,
    now,
  );
  sql.exec(
    "UPDATE console_tasks SET state='uncertain' WHERE job=? AND state='started' AND updated<?",
    job,
    now - 3600000,
  );
  reconcileConsoleWork(sql,job,now);
  wake(job, now);
  const tasks: Json[] = [];
  for (const target of new Set(labels)) {
    if (!profile(job, target)) continue;
    if (
      one(
        `SELECT 1 FROM console_tasks t WHERE job=? AND target=? AND state IN ('claimed','started','uncertain')
          AND NOT EXISTS(SELECT 1 FROM console_revoked_runs v WHERE v.id=t.id)`,
        job,
        target,
      )
    )
      continue;
    const t = one("SELECT * FROM console_tasks WHERE job=? AND target=? AND state='queued' ORDER BY rowid LIMIT 1", job, target);
    if (!t) continue;
    const m = live(job, String(t.id));
    if (!m || !live(job, String(t.instruction))) {
      sql.exec("UPDATE console_tasks SET state='cancelled' WHERE id=?", t.id);
      reconcile(job, now);
      continue;
    }
    const work = consoleWork(sql,t,roomRow.host_id,'claimed',now);
    sql.exec("UPDATE console_tasks SET state='claimed',updated=? WHERE id=?", now, t.id);
    sql.exec('UPDATE messages SET delivered_at=? WHERE id=? AND delivered_at IS NULL', now, t.id);
    const turn = one('SELECT t.*,b.source FROM console_turns t LEFT JOIN console_branches b USING(id) WHERE t.id=?', t.id);
    const pinned = policy.mode(job, String(t.id));
    tasks.push({
      ...(turn && { model: turn.model, effort: turn.effort, resume: !!turn.resume }),
      ...(turn?.source && {forkOf:turn.source}),
      job,
      id: t.id,
      instruction: t.instruction,
      mode: pinned === 'read' || nativeMode(pinned) ? pinned : 'develop',
      target,
      expiresAt: t.expires,
      kind: m.kind,
      body: m.body,
      ...work,
    });
  }
  return ok({ tasks });
}

// How a task of this PC goes on. True: it ended, and a lead asked for it.
function taskEvent(w: Work, roomRow: Row, data: z.infer<typeof event>, now: number): boolean {
  const { sql, hooks, one, digest, send, live, policy } = w;
  const { job } = data;
  const { id, state } = data;
  const t = one('SELECT * FROM console_tasks WHERE job=? AND id=?', job, id);
  check(t, 'Unknown task', 404);
  // An agent that is switched off starts nothing, but its finished work still counts. No 401 or 403: those tell the PC that
  // its own sign-in has ended, and it stops the other agents of the room.
  const key = pcProfile(sql, job, String(t.target), state !== 'started');
  check(key, 'Profile disabled');
  if (state === 'progress') {
    check(t.state === 'started' && live(job, String(t.instruction)), 'Invalid transition');
    check(data.body?.trim() && data.body.length <= 500, 'Invalid progress', 400);
    const work = consoleWork(sql,t,roomRow.host_id,state,now,data.reportNo ? undefined : data.body);
    if (data.reportNo) {
      // The server supplies both sender and parent. Retries use the same mail ID.
      const clientRequestId = 'REPORT-' + (work?.attemptId ?? id) + '-' + data.reportNo;
      const report = hooks.send({job, kind:'REPORT', to:'pc', body:data.body,
        replyTo:t.instruction, clientRequestId}, digest, String(key.key_id));
      if ('error' in report) throw new Problem(409, report.error.message);
      if (report.ok.duplicate) return false;
    }
    sql.exec('UPDATE console_turns SET progress=? WHERE id=?', data.body, id);
    sql.exec('UPDATE console_tasks SET updated=? WHERE id=?', now, id);
    return false;
  }
  check(data.reportNo === undefined, 'Invalid report', 400);
  // A device may decline a claim before it has permission to start.
  const decision = transition(String(t.state), state, Number(t.expires) <= now);
  if (decision === 'duplicate') {
    check(t.report === digest, 'Report changed');
    return false;
  }
  check(decision === 'apply', 'Invalid transition');
  const work = consoleWork(sql,t,roomRow.host_id,state,now,data.body);
  if (state === 'started') {
    check(live(job, id) && live(job, String(t.instruction)), 'Withdrawn');
    policy.start(job, id, now);
  } else policy.cancel(id);
  if (state !== 'started' && state !== 'uncertain') {
    check(data.body?.trim(), 'Empty result', 400);
    if (data.usage)
      sql.exec('INSERT INTO console_usage(id,counts) VALUES(?,?)',id,JSON.stringify(data.usage));
    send({ job, kind: state, to: 'pc', body: data.body, replyTo: t.instruction,
      ...(work && {clientRequestId:state+'-'+work.attemptId,strictDone:state==='DONE'}) }, String(key.key_id));
  }
  sql.exec('UPDATE console_tasks SET state=?,updated=?,report=? WHERE id=?', state, now, digest, id);
  const partEnded = state !== 'started' && state !== 'uncertain' && hooks.isPart(id);
  if (state !== 'started') sql.exec('UPDATE console_turns SET progress=NULL WHERE id=? AND progress IS NOT NULL', id);
  return partEnded;
}

/** What a registered PC asks with its device token. */
export async function deviceRequest(w: Work, body: unknown): Promise<Response> {
  const { req, storage, sql, hooks, path, post, bearer, rows, one, hosts, files, room, policy } = w;
  if (path === '/device/v1/pair') {
    check(post && !req.headers.has('Origin'), 'Device only', 403);
    const input = parse(requestPair, body);
    const proof = await pairProof(input.hostId, input.code);
    const status = storage.transactionSync(() => hosts.pair(input, proof, req.headers.get('CF-Connecting-IP') || 'unknown'));
    check(status === 200, status === 429 ? '잠시 후 다시 시도하세요.' : '이미 등록되었거나 연결 중인 PC입니다.', status);
    return ok();
  }
  check(post && !req.headers.has('Origin') && bearer.length === 43, 'Device only', 403);
  const token = await sha256Hex(bearer);
  async function deviceGrants(dot: string) {
    try { return await hooks.grants(dot); }
    catch { return Response.json({ok:false,status:'unavailable'},{status:503,headers:{'Cache-Control':'no-store'}}); }
  }
  if (/^\/device\/v1\/(work-bindings|work-state|work-events|submissions|verifications)$/.test(path)) {
    const b = body as Json | null;
    // Select only the Dot pinned to this host and attempt. Authentication
    // and authority are rechecked in the synchronous device transaction.
    const pin = path === '/device/v1/work-bindings' && b?.status === 'binding_ready' && typeof b?.attemptId === 'string'
      ? one(`SELECT d.dot FROM work_attempts a JOIN work_runs r USING(run_id) JOIN console_hosts h ON h.host_id=r.host_id
        LEFT JOIN dot_roots d ON d.root_id=r.dot_root_id WHERE a.attempt_id=? AND h.hash=?`, b.attemptId, token)
      : null;
    const grants = pin?.dot ? await deviceGrants(String(pin.dot)) : [];
    if (grants instanceof Response) return grants;
    return hooks.workDevice(path,body,token,grants);
  }
  let woke = false;
  const wake = (job: string, now: number) => { woke = wakeCloud(w, job, now) || woke; };
  if (path === '/device/v1/sync') {
    const input = parse(syncHost, body);
    const result = storage.transactionSync(() => {
      const data = hosts.sync(input, token, wake);
      const settingsRequests = rows('SELECT id,section,created AS createdAt FROM console_settings_requests WHERE host_id=? AND created>? ORDER BY created DESC',
        input.hostId, Date.now() - DAY);
      const now=Date.now();
      const work=syncWork(sql,input.hostId,input.workRegistration,now);
      const attached = files.offers(input.hostId);
      return ok({ ...data,...work,protocols:PROTOCOLS, ...(attached.length && {files:attached}),
        ...(settingsRequests.length && {settingsRequests}) });
    });
    // A narrower permission of the PC or a folder that is gone may have ended a part a lead waits for.
    if (woke || input.catalog || input.folderAvailability) await hooks.arm();
    return result;
  }
  if (path === '/device/v1/activity') {
    const {hostId,workers} = parse(activityReport,body);
    check(one('SELECT 1 FROM console_hosts WHERE host_id=? AND hash=?',hostId,token),'Device unavailable',403);
    await hooks.takeActivity(workers);
    return ok();
  }
  if (path === '/device/v1/file') {
    const input = parse(pcFile,body);
    check(one('SELECT 1 FROM console_hosts WHERE host_id=? AND hash=?',input.hostId,token),'Device unavailable',403);
    return storage.transactionSync(() => ok(files.serve(input)));
  }
  if (path === '/device/v1/dismiss') {
    const {hostId,id} = parse(z.strictObject({hostId:settingsRequest.shape.hostId,id:z.uuid()}),body);
    check(one('SELECT 1 FROM console_hosts WHERE host_id=? AND hash=?',hostId,token),'Device unavailable',403);
    sql.exec('DELETE FROM console_settings_requests WHERE host_id=? AND id=?',hostId,id);
    return ok();
  }
  const data =
    path === '/device/v1/claim' ? parse(claim, body) :
    path === '/device/v1/events' ? parse(event, body) :
    path === '/device/v1/propose' ? parse(proposal, body) :
    path === '/device/v1/decision' ? { ...parse(grant, body), kind: null } : null;
  check(data, 'Unknown endpoint', 404);
  const { job } = data;
  let partEnded = false;
  const result = storage.transactionSync(() => {
    const roomRow = room(job),
      now = Date.now();
    check(roomRow?.host_hash === token, 'Device unavailable', 403);
    if ('digest' in data) return ok(data.kind === null ? policy.consume(data) : policy.propose(data));
    if ('labels' in data) return claimTasks(w, roomRow, data.labels, now, wake);
    partEnded = taskEvent(w, roomRow, data, now);
    return ok();
  });
  // A lead may wait for this result.
  if ('labels' in data || partEnded) await hooks.arm();
  return result;
}
