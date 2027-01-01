import {z} from 'zod';
import type {MailService} from '../mailbox';
import {exportPage} from './archive';
import {showCliRoom} from '../console-api/host';
import {cancelTasks,Problem} from '../console-api/policy';
import {publicId,publicName} from '../console-api/public-format.mts';
import {roomBrief} from '../dot/describe';
import {endRoomWorkers} from '../dot/end';
import {ownerRules} from '../dot/permission';
import {wakeKeys} from '../access/keys';
import {endLeases,settleLeases,isLease} from '../access/lead-leases';
import {conflict,forbidden,iso,ROOM_STATES,covers,AgentKey,Outcome,bad} from '../mail/core';
import {PROJECT_INSTRUCTIONS} from '../mail/evidence';
import {publicJob} from '../mail/policy';
import {OPEN,atWork,forgetRoom,openWork} from './open-work';
import {planRevision,savePlan,planRead} from './plan';
import {roomOf,archivedFields,displayRoomName} from './rooms';
import {WORK_CLOSED_SQL} from '../storage/work-schema';
import {withdrawRun} from '../work/actions';
import {WORK_LOSS_ROOM,markWorkLoss} from '../work/store';

/** Unanswered questions, unfinished instructions, running PC tasks and parked waiters. */
export function consoleRoomWork(s: MailService, job: string) {
  const now = Date.now();
  const counts = s.sql.exec(`SELECT
    (SELECT COUNT(*) FROM messages m WHERE m.job=? AND ${OPEN.questions.which} AND ${OPEN.questions.open}) AS questions,
    (SELECT COUNT(*) FROM (${PROJECT_INSTRUCTIONS})) +
      (SELECT COUNT(*) FROM dot_agents a WHERE job=? AND state='spawning') AS instructions,
    (SELECT COUNT(*) FROM console_tasks WHERE job=? AND state IN ('started','uncertain') AND expires>?) AS active`,
    job,job,job,now,job,job,now).one();
  const pending=Number(s.sql.exec(`SELECT count(*) n FROM work_runs WHERE job=?
    AND state NOT IN ${WORK_CLOSED_SQL}`,job).one().n);
  return {questions:Number(counts.questions),instructions:Math.max(pending,Number(counts.instructions)),active:Number(counts.active),
    waiters:new Set([...s.waiters].filter(w => w.job === job).map(w => w.targets[0])).size};
}

// Called synchronously with the final state check. Closing a room never
// removes a project's bindings, history or completed conversation modes.
export function markClosed(s: MailService, job: string, project: boolean) {
  const now = Date.now();
  endRoomWorkers(s,job,'room_closed',now);
  for(const r of s.sql.exec(`SELECT * FROM work_runs WHERE job=? AND state NOT IN ${WORK_CLOSED_SQL}`,job).toArray())
    withdrawRun(s,r,now);
  s.sql.exec("UPDATE rooms SET state='closed', closed_at=? WHERE job=?",now,job);
  s.sql.exec("UPDATE dot_operations SET folder=NULL WHERE job=? AND folder IS NOT NULL",job);
  s.sql.exec(`DELETE FROM console_project_paths WHERE job=COALESCE((SELECT default_job FROM console_extra_rooms WHERE job=?1),?1)
    AND NOT EXISTS(SELECT 1 FROM console_room_projects p JOIN rooms r USING(job)
      WHERE p.default_job=console_project_paths.job AND r.state='open')`,job);
  // A closed room ends its automatic lead leases; reopening it does not bring them back.
  settleLeases(s, now);
  const leases = endLeases(s, 'job=?', [job], 'closed', now);
  if (leases.length) s.audit('pc', 'lead-lease', { job, revoked: leases }, 'closed');
  wakeKeys(s, leases);
  if (project) cancelTasks(s.sql, now, {closed:job});
  for (const w of s.waiters) if (w.job === job) w.wake();
  return [];
}

// Only called for a verified project room inside the owner's transaction.
// Retire the opaque ID: late sends must not turn it into an unregistered job.
export function deleteConsoleRoom(s: MailService, job:string) {
  const sql = s.sql;
  endRoomWorkers(s,job,'room_deleted',Date.now());
  for(const r of sql.exec(`SELECT * FROM work_runs WHERE job=? AND state NOT IN ${WORK_CLOSED_SQL}`,job).toArray())
    withdrawRun(s,r,Date.now());
  sql.exec("UPDATE dot_operations SET folder=NULL WHERE job=? AND folder IS NOT NULL",job);
  const bytes = Number(sql.exec('SELECT COALESCE(SUM(bytes),0) AS n FROM messages WHERE job=?',job).one().n);
  markWorkLoss(sql,WORK_LOSS_ROOM,job);
  sql.exec('UPDATE work_runs SET room_deleted=1,updated_at=? WHERE job=?',Date.now(),job);
  for (const table of ['deliveries','delivery_deadlines'])
    sql.exec(`DELETE FROM ${table} WHERE event_id IN (SELECT 'evt_'||id FROM messages WHERE job=?)`,job);
  // Message-owned rows (approvals, turns, reviews, etc.) cascade.
  sql.exec('DELETE FROM messages WHERE job=?',job);
  s.set('total_bytes',Math.max(0,Number(s.get('total_bytes') ?? '0')-bytes));
  sql.exec('UPDATE agent_keys SET revoked_at=? WHERE rooms=? AND revoked_at IS NULL',Date.now(),JSON.stringify([job]));
  for (const table of ['dot_descriptions','dot_watch','presence','trust_confirm','console_profiles','console_bindings',
    'console_tasks','console_receipts','console_project_resume','console_extra_rooms','console_lead_projects','project_plans',
    'console_projects','console_rooms','rooms'])
    sql.exec(`DELETE FROM ${table} WHERE job=?`,job);
  forgetRoom(sql,job);
  sql.exec('INSERT INTO deleted_jobs(job) VALUES(?)',job);
  for (const w of s.waiters) if (w.job === job) w.wake();
}

// The folder a lead works in, as its Host names it: checked there, and never with its path. runs: the PC's own agents may work in it.
const leadProject = z.strictObject({ hostId: publicId, projectId: publicId, name: publicName, runs: z.boolean() });
// Puts a new room of a lead under the project of the folder it works in, which is made if there is none yet.
function intoProject(s: MailService, job: string, value: unknown): Record<string, unknown> {
  const folder = leadProject.safeParse(value);
  if (!folder.success) return { project: null, projectReason: 'folder' };
  const { hostId, projectId, name, runs } = folder.data, { hosts } = ownerRules(s);
  try {
    return s.ctx.storage.transactionSync(() => {
      const known = hosts.projectRoom(hostId, projectId);
      // The first of its last part and its whole name that no other room of the project has.
      const short = displayRoomName(job.slice(job.lastIndexOf('/') + 1)).slice(0, 60);
      const parent = known ?? String(hosts.create({ hostId, projectId }, 'lead', { name, runs }).job);
      hosts.connect(job, hostId, projectId, hosts.nameAvailable(parent, short, job) ? short : job.slice(-60), 'lead', { name, runs });
      const plan = planRevision(s, parent);
      return { project: hosts.roomNames().get(job)?.project ?? name, ...(known === undefined && { newProject: true }), ...(plan && { planRevision: plan }) };
    });
  } catch (e) {
    if (!(e instanceof Problem)) throw e;
    return { project: null, projectReason: /^[a-z_]+$/.test(e.message) ? e.message : 'unavailable' };
  }
}

// The plan of a project for a lead on the owner's PC, asked through its Host: without a body it is read.
function leadPlan(s: MailService, input: Record<string, unknown>): Record<string, unknown> {
  const refused = (error: string, message: string, more = {}) => ({ error, message, ...more });
  const folder = leadProject.safeParse(input.project), { hosts } = ownerRules(s);
  const key = folder.success ? hosts.projectRoom(folder.data.hostId, folder.data.projectId) : undefined;
  if (!folder.success || key === undefined) return refused('no_project', 'This folder has no Console project yet. Register the first room of the work there, then keep its plan.');
  const project = hosts.roomNames().get(key)?.project ?? folder.data.name;
  if (input.body === undefined) return { project, ...planRead(s, key) };
  const saved = savePlan(s, key, input.body, Number(input.revision ?? 0), 'lead:' + String(input.subject));
  if ('ok' in saved) {
    s.audit('pc', 'room-plan', { job: key, revision: saved.ok.revision }, 'ok');
    return { project, ...saved.ok };
  }
  const { reason, ...more } = saved.error.data as { reason: string };
  return refused(saved.error.message, reason, more);
}

export function roomsAdmin(s: MailService, action:string,input:Record<string,unknown>,lead:AgentKey|null,limit:number):Outcome<Record<string,unknown>> {
  const by = lead ? { by: lead.id } : {};
  if (action === 'room-list') {
    const state = input.state == null ? null : String(input.state);
    if (state !== null && !(ROOM_STATES as readonly string[]).includes(state)) return bad(`state must be one of ${ROOM_STATES.join(', ')}`);
    // A lead of the owner's PC asks through its Host and sees every room, so that it finds the one its work belongs in.
    const subject = !lead && input.subject !== undefined ? String(input.subject) : undefined;
    if (subject && s.sql.exec('SELECT 1 FROM lead_blocks WHERE subject=?', subject).toArray().length) return forbidden('worker_controller_refused');
    const jobs = s.sql
      .exec(`SELECT job FROM rooms r ${state ? 'WHERE state=?' : ''} ORDER BY state='open' DESC,
        COALESCE((SELECT m.created_at FROM messages m WHERE m.job=r.job ORDER BY m.seq DESC LIMIT 1),r.created_at) DESC`, ...(state ? [state] : []))
      .toArray()
      .map((r) => String(r.job))
      .filter((job) => !lead || covers(lead.rooms, job));
    const from = Number(input.cursor ?? 0), end = from + limit;
    const rooms = jobs
      .slice(from, end)
      .map((job) => {
        if (subject) return roomBrief(s, job, subject, Date.now());
        const room = roomOf(s, job)!;
        const m = s.sql.exec('SELECT COUNT(*) AS c, MAX(seq) AS s FROM messages WHERE job=?', job).toArray()[0];
        return {
          job,
          state: room.state,
          note: room.note,
          createdAt: iso(room.createdAt),
          closedAt: iso(room.closedAt),
          messages: Number(m.c),
          lastSeq: m.s === null ? (room.archivedTo ?? 0) : Number(m.s),
          continues: room.continues,
          incomplete: room.lostUpTo !== null,
          ...archivedFields(s, room),
        };
      });
    return { ok: { rooms, ...(jobs.length > end && { more: true, cursor: end }) } };
  }
  // For a lead of the owner's PC, asked through its Host. The Host gets a refusal in words, not as an error of its own.
  if (action === 'room-register' && !lead && input.subject !== undefined) {
    const { subject, project, ...own } = input;
    if (s.sql.exec('SELECT 1 FROM lead_blocks WHERE subject=?', String(subject)).toArray().length) return forbidden('worker_controller_refused');
    const made = roomsAdmin(s, action, own, null, limit);
    if ('error' in made) return { ok: { error: 'room_refused', message: made.error.message } };
    return made.ok.existing || project === undefined || s.env.CONSOLE_ENABLED !== '1' ? made : { ok: { ...made.ok, ...intoProject(s, String(own.job), project) } };
  }
  if (action === 'room-plan') {
    if (input.subject === undefined || s.env.CONSOLE_ENABLED !== '1') return bad('room-plan needs the Host of the owner PC');
    if (s.sql.exec('SELECT 1 FROM lead_blocks WHERE subject=?', String(input.subject)).toArray().length) return forbidden('worker_controller_refused');
    return { ok: leadPlan(s, input) };
  }
  if (action.startsWith('room-')) {
    const job = String(input.job ?? '');
    if (input.project !== undefined) return bad('project needs the Host of the owner PC');
    if (!publicJob(job)) return bad('job must be 1-96 chars: letters, digits, _ . - /');
    if (lead && !covers(lead.rooms, job)) return forbidden('this lead key does not cover that room');
    const room = roomOf(s, job);
    if (action === 'room-register') {
      if (s.sql.exec('SELECT 1 FROM deleted_jobs WHERE job=?',job).toArray().length) return conflict('This room was deleted.');
      // Where the owner opens this room.
      const console = s.env.CONSOLE_ENABLED === '1' ? { console: new URL('/console#/room/' + encodeURIComponent(job), s.env.PUBLIC_ORIGIN).href } : {};
      if (room) return { ok: { job, state: room.state, existing: true, continues: room.continues, ...console } };
      // The Console names its own rooms so, and would show this one nowhere.
      if (/^console\//i.test(job)) return bad('Room names under console/ belong to the Console. Choose another name.');
      // continues is a pointer only: no access to the predecessor, which keeps its own state.
      const continues = input.continues == null || input.continues === '' ? null : String(input.continues);
      if (continues !== null) {
        if (continues === job || !publicJob(continues) || !roomOf(s, continues)) return bad('continues must name another registered room');
        // The automatic key of a lead opens one exact room. Naming an earlier one shows it nothing of that room.
        if (lead && !covers(lead.rooms, continues) && !isLease(s, lead.id)) return forbidden('this lead key does not cover the room it continues');
      }
      // A room starts empty: mail sent before registration never becomes room history.
      if (s.sql.exec('SELECT 1 FROM messages WHERE job=? LIMIT 1', job).toArray()[0])
        return conflict('this job already has messages; register the room under a new job name');
      const note = input.note == null ? null : String(input.note).slice(0, 200);
      s.sql.exec("INSERT INTO rooms(job,state,note,created_at,continues) VALUES(?,'open',?,?,?)", job, note, Date.now(), continues);
      showCliRoom(s.sql, job);
      s.audit('pc', 'room-register', { job, continues, ...by }, 'ok');
      return { ok: { job, state: 'open', existing: false, continues, ...console } };
    }
    if (!room) return bad(`job ${job} is not a registered room`);
    if (action === 'room-update') {
      if (input.note == null) return bad('room-update needs note');
      const note = String(input.note).slice(0, 200);
      s.sql.exec('UPDATE rooms SET note=? WHERE job=?', note, job);
      s.audit('pc', 'room-update', { job, ...by }, 'ok');
      return { ok: { job, state: room.state, note } };
    }
    if ((action === 'room-reopen' || action === 'room-archive-confirm') &&
        s.sql.exec('PRAGMA table_info(console_project_state)').toArray().length &&
        s.sql.exec(`SELECT 1 FROM console_room_projects JOIN console_project_state USING(host_id,project_id)
          WHERE job=? AND state='closed'`,job).toArray().length)
      return conflict('Reopen the project in the console first.');
    if (action === 'room-reopen') {
      if (room.state === 'archived') return conflict('an archived room cannot be reopened; register a new room that continues it');
      if (room.state === 'closed') {
        s.sql.exec("UPDATE rooms SET state='open', closed_at=NULL WHERE job=?", job);
        s.audit('pc', 'room-reopen', { job, ...by }, 'ok');
      }
      return { ok: { job, state: 'open', reopened: room.state === 'closed' } };
    }
    if (action === 'room-close') {
      // The console schema is created lazily and may not exist on a CLI-only server.
      const project = s.sql.exec(
        'PRAGMA table_info(console_room_projects)').toArray().length
        ? s.sql.exec('SELECT default_job FROM console_room_projects WHERE job=?',job).toArray()[0] : undefined;
      if (project?.default_job === job) return conflict('The default project room cannot be closed.');
      const lastOf = (): number => Number(s.sql.exec('SELECT MAX(seq) AS s FROM messages WHERE job=?', job).toArray()[0].s ?? room.archivedTo ?? room.lostUpTo ?? 0);
      if (room.state !== 'open') return { ok: { job, state: room.state, closed: true, lastSeq: lastOf(), releasedWorkers: [] } };
      const force = input.force === true;
      if (!force) {
        const open = { ...openWork(s, job, !!project), workers: atWork(s, job) };
        if (Object.values(open).some((left) => left.length)) return { ok: { job, state: 'open', closed: false, ...open } };
      }
      if (project && consoleRoomWork(s, job).active) return conflict('Wait for the running PC task to finish.');
      const releasedWorkers = s.ctx.storage.transactionSync(() => markClosed(s, job, !!project));
      s.audit('pc', 'room-close', { job, force, ...by }, 'ok');
      // lastSeq is read in the same synchronous step as the close: no message of this room can have a higher seq.
      return { ok: { job, state: 'closed', closed: true, lastSeq: lastOf(), releasedWorkers } };
    }
    if (action === 'room-archive-export') {
      if (room.state !== 'closed') return bad(room.state === 'open' ? 'close the room before archiving it' : 'this room is already archived');
      const after = Math.max(0, Math.floor(Number(input.afterSeq ?? 0)) || 0);
      const n = Math.min(200, Math.max(1, Number(input.limit ?? 100) || 100));
      return {ok:{job,...exportPage(s, after,n,job)}};
    }
    if (action === 'room-archive-confirm') {
      const count = Math.floor(Number(input.count ?? -1));
      if (!(count >= 0)) return bad('room-archive-confirm needs job and count');
      const savedFrom = input.fromSeq == null ? null : Math.floor(Number(input.fromSeq));
      const savedTo = input.toSeq == null ? null : Math.floor(Number(input.toSeq));
      if (count > 0 && (savedFrom === null || savedTo === null)) return bad('room-archive-confirm needs fromSeq and toSeq: the first and last seq the PC saved');
      if (room.state !== 'closed') return bad(room.state === 'open' ? 'close the room before archiving it' : 'this room is already archived');
      let result: Outcome<Record<string, unknown>> = bad('not run');
      s.ctx.storage.transactionSync(() => {
        const have = s.sql
          .exec('SELECT COUNT(*) AS c, COALESCE(SUM(bytes),0) AS b, MIN(seq) AS lo, MAX(seq) AS hi FROM messages WHERE job=?', job)
          .toArray()[0];
        if (Number(have.c) !== count) {
          result = conflict(`server holds ${Number(have.c)} messages in room ${job}, PC saved ${count}; export again`);
          return;
        }
        const lo = have.lo === null ? null : Number(have.lo);
        const hi = have.hi === null ? null : Number(have.hi);
        // Same count is not enough: the room may have lost mail to the global archive and gained other mail
        // after a reopen. seq is never reused, so the same count with the same first and last seq is the same set.
        if (count > 0 && (lo !== savedFrom || hi !== savedTo)) {
          result = conflict(`server holds seq ${lo}-${hi} in room ${job}, PC saved ${savedFrom}-${savedTo}; export again`);
          return;
        }
        markWorkLoss(s.sql,WORK_LOSS_ROOM,job);
        s.sql.exec('DELETE FROM messages WHERE job=?', job);
        s.sql.exec('DELETE FROM presence WHERE job=?', job);
        s.sql.exec('DELETE FROM dot_watch WHERE job=?', job);
        forgetRoom(s.sql, job);
        // The global seq watermark (gap) stays: other readers lost nothing.
        s.set('total_bytes', Math.max(0, Number(s.get('total_bytes') ?? '0') - Number(have.b)));
        s.sql.exec(
          "UPDATE rooms SET state='archived', archived_at=?, archived_count=?, archived_from=?, archived_to=? WHERE job=?",
          Date.now(),
          count,
          lo,
          hi,
          job,
        );
        s.audit('pc', 'room-archive-confirm', { job }, `deleted ${count}`);
        result = { ok: { job, state: 'archived', deleted: count, freedBytes: Number(have.b), fromSeq: lo, toSeq: hi } };
      });
      return result;
    }
  }
  return bad('unknown admin action');
}
