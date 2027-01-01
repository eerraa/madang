import { inView, isCliRoom } from './host';
import { projectChange, roomChange, roomProject } from './host-input';
import { displayRoomName } from '../rooms/rooms';
import { check } from './policy';
import { trustEnabled } from '../access/trust';
import { z } from 'zod';
import type { Console, Page } from './context';
import { ok, parse } from './schemas';

// A snapshot covers even previously closed rooms and never-opened catalog entries.
// Compared again after the async digest and authentication, before any room is touched.
export function projectSnapshot({ one, rows }: Console, {hostId,projectId}:z.infer<typeof roomProject>) {
  const meta = one('SELECT * FROM console_project_state WHERE host_id=? AND project_id=?',hostId,projectId);
  const rooms = rows(`SELECT p.job,p.default_job,p.room_name,r.state,r.closed_at,c.device,
    (SELECT MAX(seq) FROM messages WHERE job=p.job) AS last_seq,
    (SELECT COUNT(*) FROM messages WHERE job=p.job) AS total
    FROM console_room_projects p JOIN rooms r USING(job) JOIN console_rooms c USING(job)
    WHERE p.host_id=? AND p.project_id=? ORDER BY p.job=p.default_job,p.job`,hostId,projectId);
  return {meta,rooms};
}

type Asked = { change: z.infer<typeof projectChange>; snapshot: string; revision: string };
/** snapshot, revision: how the project stood when the request came in. */
export function manageProject(p: Page, { change: changeProject, snapshot, revision: projectRevision }: Asked) {
  const { storage, sql, hooks, hosts, session, actor } = p;
  return storage.transactionSync(() => {
  check(!trustEnabled(sql) || session.access === 'approve','device_access',403);
  const {hostId,projectId,action} = changeProject;
  // The PC itself is enabled or disabled in local settings. It has no
  // folder to restore from the project browser after a delete.
  check(projectId !== 'pc-workspace' || action === 'inspect','project_unavailable',409);
  const current = projectSnapshot(p, changeProject);
  check(snapshot === JSON.stringify(current),'project_changed');
  const {meta,rooms} = current;
  const catalog = hosts.catalog(hostId);
  check(catalog && meta?.state !== 'deleted','project_unavailable',404);
  const choices = hosts.choices(hostId,catalog);
  const all = [...choices.projects,...(choices.closedProjects ?? [])];
  const item = all.find(p => p.id === projectId);
  check(item,'project_unavailable',404);
  const state = meta?.state ?? 'open';
  let openQuestions = 0;
  const work = {questions:0,instructions:0,waiters:0,active:0};
  for (const r of rooms) {
    const counts = hooks.roomWork(String(r.job));
    work.active += counts.active;
    if (r.state === 'open') openQuestions += counts.questions;
    if (r.state === 'open' || action === 'delete' || action === 'inspect') {
      work.questions += counts.questions;
      work.instructions += counts.instructions;
      work.waiters += counts.waiters;
    }
  }
  if (action === 'inspect') return ok({hostId,projectId,name:item.name,state,revision:projectRevision,
    rooms:rooms.length,openRooms:rooms.filter(r => r.state === 'open').length,leadRooms:rooms.filter(isCliRoom).length,defaultJob:rooms[0]?.default_job,openQuestions,...work});
  check(changeProject.revision === projectRevision && changeProject.expectedName === item.name,'project_changed');
  let alias = meta?.alias ?? null;
  if (action === 'rename') {
    const key = changeProject.name.toLowerCase();
    check(!all.some(p => p.id !== projectId && displayRoomName(p.name.normalize('NFC')).toLowerCase() === key),'project_name_taken');
    alias = changeProject.name;
  } else if (action === 'reopen') {
    check(state === 'closed','project_changed');
    for (const {job} of rooms) {
      sql.exec(`UPDATE rooms SET state='open',closed_at=NULL WHERE job=? AND state='closed'
        AND job IN (SELECT job FROM console_project_resume)`,job);
      sql.exec('DELETE FROM console_project_resume WHERE job=?',job);
    }
  } else {
    check(action === 'delete' || state === 'open','project_changed');
    check(!work.active,'project_active');
    check(changeProject.force || !(work.questions || work.instructions || work.waiters),'project_pending');
    for (const r of rooms) {
      // A lead's room was there before the project and has a record of its own: it is closed and let go, never deleted with it.
      if (action === 'delete' && isCliRoom(r)) {
        if (r.state === 'open') hooks.closeRoom(String(r.job));
        hosts.disconnect(String(r.job));
        sql.exec('DELETE FROM console_project_resume WHERE job=?',r.job);
      } else if (action === 'delete') hooks.deleteRoom(String(r.job));
      else if (r.state === 'open') {
        sql.exec('INSERT INTO console_project_resume(job) VALUES(?)',r.job);
        hooks.closeRoom(String(r.job));
      }
    }
    if (action === 'delete') {
      alias = null;
      sql.exec('DELETE FROM console_folder_projects WHERE host_id=? AND project_id=?',hostId,projectId);
    }
  }
  const next = action === 'rename' ? state : action === 'delete' ? 'deleted' : action === 'close' ? 'closed' : 'open';
  sql.exec('INSERT OR REPLACE INTO console_project_state(host_id,project_id,state,alias,version) VALUES(?,?,?,?,?)',hostId,projectId,next,alias,crypto.randomUUID());
  hooks.audit('console-project-'+action,{hostId,projectId,actor,force:'force' in changeProject && !!changeProject.force});
  return ok();
});
}

export function manageRoom(p: Page, body: unknown) {
  const { storage, sql, hooks, one, hosts, room, revision, policy, session, actor } = p;
  check(!trustEnabled(sql) || session.access === 'approve', 'device_access', 403);
  const change = parse(roomChange, body);
  const { job, action } = change;
  if (change.action === 'connect' || change.action === 'disconnect') return storage.transactionSync(() => {
    const at = room(job);
    check(at && isCliRoom(at), 'room_unavailable', 404);
    if (change.action === 'connect') hosts.connect(job, change.hostId, change.projectId, change.name, actor);
    else if (at.project_id) hosts.disconnect(job);
    hooks.audit('console-room-' + action, { job, actor, ...(change.action === 'connect' && { hostId: change.hostId, projectId: change.projectId }) });
    return ok({ job, permission: policy.permission(job) });
  });
  return storage.transactionSync(() => {
    const row = one(`SELECT p.default_job,p.room_name,r.state,c.device FROM console_room_projects p JOIN rooms r USING(job)
      JOIN console_rooms c USING(job) WHERE p.job=? AND ${inView('p.active','p.default_job')}
      AND r.state IN ('open','closed')`,job);
    check(row && (isCliRoom(row) || room(String(row.default_job))), 'room_unavailable', 404);
    check(row.default_job !== job && row.room_name, 'room_default', 403);
    let roomName = displayRoomName(String(row.room_name)), state = String(row.state);
    const current = revision(job);
    const work = hooks.roomWork(job);
    if (action !== 'inspect') {
      check(change.expectedName === roomName, 'room_changed');
      if (action === 'reopen') {
        check(state === 'closed','room_changed');
        sql.exec("UPDATE rooms SET state='open',closed_at=NULL WHERE job=?",job);
        state = 'open';
      } else if (action === 'rename') {
        check(state === 'open','room_changed');
        check(hosts.nameAvailable(String(row.default_job),change.name,job),'room_name_taken');
        sql.exec('UPDATE console_extra_rooms SET name=? WHERE job=?',change.name,job);
        roomName = change.name;
      } else {
        check(state === (action === 'delete' ? change.expectedState : 'open') && change.revision === current,'room_changed');
        check(!work.active,'room_active');
        check(change.force || !(work.questions || work.instructions || work.waiters),'room_pending');
        if (action === 'delete') {
          hooks.deleteRoom(job);
          state = 'deleted';
        } else {
          hooks.closeRoom(job);
          state = 'closed';
        }
      }
      hooks.audit('console-room-'+action,{job,actor,force:'force' in change && !!change.force});
    }
    return ok({job,defaultJob:row.default_job,roomName,state,revision:current,...work});
  });
}
