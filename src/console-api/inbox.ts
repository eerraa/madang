import { CLI_ROOM, inView, isCliRoom } from './host';
import { roomProject } from './host-input';
import { check } from './policy';
import { iso } from '../mail/core';
import { CURRENT_REPLY, HISTORY_EXCLUDED, TEAM_QUESTION } from '../mail/evidence';
import { trustEnabled, waitingCount } from '../access/trust';
import { UNRUN_TASKS } from '../storage/console-schema';
import { FAILED_STARTS } from '../storage/dot-schema';
import { DAY, type Page } from './context';
import { ok, parse } from './schemas';

// What a lead's worker asks is the lead's to answer first. It becomes the owner's when no lead is at work or nobody answered for this long.
const LEAD_TIME = 30 * 60_000;
// What waits for the owner in a room (?1), among the questions that can still be open: ?2 and all after ?3 (askedSince in src/rooms/rooms.ts).
// Discard questions with a current PC answer before looking up the task and worker. Check the different
// kinds of reply and supersession by their own indexes, not a single OR over the room.
// An agent that no Console task or Dot stands behind, such as a CLI agent with its own window, gets the answer as mail only.
export const OWNER_QUESTIONS = `SELECT m.id,m.from_label AS "from",m.body,m.reply_to AS "replyTo",t.id IS NULL AND w.agent_id IS NULL AS mail,m.created_at AS at,w.controller FROM messages m
  LEFT JOIN console_tasks t ON t.id=m.reply_to AND t.job=m.job AND t.target=m.from_label
  LEFT JOIN dot_agents w ON w.job=m.job AND w.agent_id=m.from_label AND w.attention_message_id=m.id
  WHERE m.seq IN (SELECT value FROM json_each(?2) UNION ALL
      SELECT seq FROM messages INDEXED BY msg_asked WHERE job=?1 AND kind IN ('QUESTION','BLOCKED') AND seq>?3)
    AND +m.job=?1 AND m.to_='pc'
    AND NOT EXISTS (SELECT 1 FROM messages a INDEXED BY msg_reply WHERE a.reply_to=m.id AND a.job=m.job
      AND a.kind='ANSWER' AND a.principal='pc' AND ${CURRENT_REPLY})
    AND NOT ${TEAM_QUESTION}
    AND CASE WHEN (m.kind='QUESTION' AND t.state<>'cancelled') OR w.state='busy' OR (m.kind='QUESTION' AND t.id IS NULL
      AND NOT EXISTS (SELECT 1 FROM dot_agents d WHERE d.agent_id=m.from_label) AND NOT EXISTS (SELECT 1 FROM dot_roots r WHERE r.dot=m.from_label)) THEN NOT ${HISTORY_EXCLUDED}
    AND NOT EXISTS (SELECT 1 FROM messages a INDEXED BY msg_superseding WHERE a.supersedes IN (m.id,m.reply_to) AND a.job=m.job)
    AND NOT EXISTS (SELECT 1 FROM messages a INDEXED BY msg_linked_done WHERE a.reply_to=COALESCE(t.instruction,m.reply_to) AND a.job=m.job
      AND a.kind='DONE' AND a.seq>m.seq AND a.from_label=m.from_label) END
  ORDER BY m.seq DESC LIMIT 50`;

// Shared by history and the inbox, including results outside the latest 200 messages.
export const resultStatus = `CASE
  WHEN EXISTS(SELECT 1 FROM work_attempts wa WHERE wa.result_id=m.id) THEN
    (SELECT CASE WHEN wr.state='accepted' THEN 'accepted'
      WHEN wr.state='pending_review' AND wr.assignee_kind<>'local_agent' AND NOT wr.history_incomplete
        THEN 'pending' END
     FROM work_attempts wa JOIN work_runs wr ON wr.current_attempt_id=wa.attempt_id WHERE wa.result_id=m.id)
  WHEN m.kind='DONE' AND m.to_='pc' AND original.target=m.from_label
  AND original.instruction=m.reply_to
  -- The result of a part is for the lead of the task, not for the owner to accept.
  AND NOT EXISTS (SELECT 1 FROM dot_parts k WHERE k.mail_id=original.id)
  AND NOT EXISTS (SELECT 1 FROM console_tasks later JOIN messages lm ON lm.id=later.id
    WHERE later.instruction=m.reply_to AND lm.seq>m.seq)
  AND NOT EXISTS (SELECT 1 FROM messages s WHERE s.supersedes=m.reply_to)
  AND NOT EXISTS (SELECT 1 FROM messages s WHERE s.job=m.job AND s.supersedes=m.id)
  THEN CASE
    WHEN original.accepted=m.id THEN 'accepted'
    WHEN h.message_id IS NULL AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.job=m.job AND d.kind='DONE'
      AND d.reply_to=m.reply_to AND d.seq>m.seq AND d.from_label=m.from_label AND d.to_='pc'
      AND NOT EXISTS (SELECT 1 FROM messages s WHERE s.supersedes=d.id)) THEN 'pending'
  END END`;
// The Inbox count and the older actionable results come from exactly the same set. Only the DONE for a task the owner gave to
// an agent of this room or the result of a managed run can be pending. An open page asks after every change, so the search
// starts from those tasks and runs, however much Dot workers write in the room.
export const pendingResults = ({ inboxRows }: Page, job: string) => inboxRows(`SELECT m.id,m.seq,original.id AS turn,original.instruction FROM console_tasks original
  CROSS JOIN messages m INDEXED BY msg_linked_done ON m.reply_to=original.id AND m.job=original.job AND m.kind='DONE'
  LEFT JOIN mail_set_aside h ON h.message_id=m.id
  -- Screen already-accepted local results before the expensive successor and replacement checks.
  -- Managed attempts keep their own acceptance rules.
  WHERE original.job=?1 AND original.instruction=original.id AND
    ((m.to_='pc' AND m.from_label=original.target AND original.accepted IS NOT m.id)
     OR EXISTS(SELECT 1 FROM work_attempts wa WHERE wa.result_id=m.id)) AND ${resultStatus}='pending'
  UNION SELECT m.id,m.seq,original.id,original.instruction FROM work_runs r CROSS JOIN work_attempts w ON w.attempt_id=r.current_attempt_id
  CROSS JOIN messages m ON m.id=w.result_id
  LEFT JOIN console_tasks original ON original.id=m.reply_to AND original.job=m.job
  LEFT JOIN mail_set_aside h ON h.message_id=m.id
  WHERE r.job=?1 AND r.state='pending_review' AND m.job=?1 AND m.kind='DONE' AND ${resultStatus}='pending' ORDER BY 2`, job);
export const questions = ({ hooks, inboxRows }: Page, job: string) => {
  const {upTo,kept} = hooks.askedSince(job);
  return inboxRows(OWNER_QUESTIONS, job, kept, upTo);
};
// Dot workers that could not start within a day, by whoever asked for them. A lead's own parts are its to settle.
export const failedStarts = ({ rows }: Page, now: number) => rows(`SELECT o.job,o.task_id AS id FROM dot_operations o INDEXED BY do_unstarted WHERE o.updated_at>? AND ${FAILED_STARTS}
  AND o.task_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dot_parts p WHERE p.mail_id=o.task_id)
  AND NOT (o.outcome='rejected' AND EXISTS(SELECT 1 FROM dot_takeovers t WHERE t.by_task_id=o.task_id))
  ORDER BY o.updated_at DESC LIMIT 200`, now - DAY);

/** The closed rooms of a project, for the owner who opens that list. */
export function closedRooms(p: Page) {
  const { sql, url, rows, one, session } = p;
  check(!trustEnabled(sql) || session.access === 'approve', 'device_access', 403);
  const {hostId,projectId} = parse(roomProject,Object.fromEntries([...url.searchParams]
    .filter(([key]) => key !== 'state')));
  const plan = one('SELECT plan,updated_at FROM project_plans WHERE job=(SELECT job FROM console_projects WHERE host_id=? AND project_id=?)',hostId,projectId);
  return ok({rooms:rows(`SELECT p.job,p.host_id AS hostId,p.project_id AS projectId,p.room_name AS roomName,r.closed_at AS closedAt
    FROM console_room_projects p JOIN rooms r USING(job) JOIN console_rooms c USING(job)
    JOIN console_hosts h ON p.host_id=h.host_id JOIN rooms parent ON parent.job=p.default_job
    WHERE p.host_id=? AND p.project_id=? AND ${inView('p.active','p.default_job')} AND p.job<>p.default_job
      AND r.state='closed' AND h.hash IS NOT NULL AND parent.state='open'
    ORDER BY r.closed_at DESC,p.job`,hostId,projectId),
    ...(plan && {plan:{text:plan.plan,at:plan.updated_at}})});
}

/** Every open room with what waits there for the owner. The page asks every few seconds. */
export function roomList(p: Page) {
  const { storage, sql, hooks, url, rows, one, view, policy, session, led, mark, historyRows, room } = p;
  // Instructions that no PC took or nobody approved in time never ran. One query for all rooms: this list is asked for often.
  const unrun = rows(`SELECT t.job,t.id AS task_id FROM console_tasks t WHERE ${UNRUN_TASKS} AND t.expires>? AND t.expires<=?
    AND t.id=t.instruction AND NOT EXISTS(SELECT 1 FROM messages s WHERE s.supersedes=t.id) ORDER BY t.expires DESC LIMIT 200`, Date.now() - 7 * DAY, Date.now());
  const failed = failedStarts(p, Date.now()).filter(o => !one('SELECT 1 FROM dot_descriptions WHERE task_id=?', String(o.id))).map(o => ({ job: o.job, task_id: o.id }));
  const stopped = hooks.dotStoppedRooms(), leading = led(), due = Date.now() - LEAD_TIME;
  const busy = new Map(historyRows(`SELECT job,COUNT(*) AS n FROM dot_agents INDEXED BY da_path_active
    WHERE kind='worker' AND retired_at IS NULL AND state IN ('busy','spawning') GROUP BY job`).map(r => [String(r.job), Number(r.n)]));
  // A lead's rooms without a project apart from the others, so that many of them never push a project's room off the list.
  const list = (which: string, limit: number, ...args: string[]) => historyRows(`SELECT c.job,c.device,r.note,p.host_id,p.project_id,e.name AS room_name,
        (SELECT created_at FROM messages WHERE job=c.job ORDER BY seq DESC LIMIT 1) AS last_at,r.created_at,
        (SELECT COUNT(*) FROM console_tasks t WHERE t.job=c.job AND t.state='started') AS running,
        (SELECT COUNT(*) FROM console_tasks t WHERE t.job=c.job AND t.state='uncertain'
          AND NOT EXISTS (SELECT 1 FROM console_tasks later WHERE later.instruction=t.instruction AND later.rowid>t.rowid)
          AND NOT EXISTS (SELECT 1 FROM messages s WHERE s.supersedes=t.instruction)) AS uncertain,
        -- Since when, not when the worker was last seen: every check sees all the workers of a Dot.
        (SELECT json_group_array(json_array(controller,(SELECT o.updated_at FROM dot_operations o WHERE o.agent_id=a.agent_id AND o.task_id=a.active_task_id
          ORDER BY o.rowid DESC LIMIT 1))) FROM dot_agents a WHERE a.job=c.job AND a.retired_at IS NULL AND a.attention='uncertain') AS unsure
      FROM rooms r CROSS JOIN console_rooms c ON c.job=r.job LEFT JOIN console_extra_rooms e ON e.job=c.job
      LEFT JOIN console_projects p ON p.job=COALESCE(e.default_job,c.job)
      WHERE r.state='open' AND ${which} ORDER BY r.created_at DESC LIMIT ${limit}`, ...args);
  // Beyond the limit those stay that have a worker waiting or were heard of last, not those that were made last.
  let more = false as boolean;
  const open = (which: string, limit: number) => {
    const all = list(which, limit + 1);
    if (all.length <= limit) return all;
    more = true;
    return list(`c.job IN (SELECT c.job FROM rooms r CROSS JOIN console_rooms c ON c.job=r.job
      LEFT JOIN console_extra_rooms e ON e.job=c.job LEFT JOIN console_projects p ON p.job=COALESCE(e.default_job,c.job) WHERE r.state='open' AND ${which}
      ORDER BY EXISTS(SELECT 1 FROM dot_agents a WHERE a.job=c.job AND a.retired_at IS NULL AND a.attention IS NOT NULL) DESC,
        COALESCE((SELECT created_at FROM messages WHERE job=c.job ORDER BY seq DESC LIMIT 1),r.created_at) DESC LIMIT ${limit})`, limit);
  };
  const listed = [...open(`(${inView('p.active','p.job')} OR p.active=0 AND c.${CLI_ROOM})`, 200),
    ...(view.seesAll ? open(`c.${CLI_ROOM} AND p.job IS NULL`, 100) : [])];
  // The room that the page is in, or was asked to open, is no less open for it.
  const at = url.searchParams.get('job') ?? '';
  if (more && !listed.some(r => r.job === at) && room(at)) listed.push(...list('c.job=?', 1, at));
  return ok({
    mark, ...(session.access === 'approve' && { waiting: waitingCount(sql) }), ...(more && { more }), rooms: listed.map(r => {
      const job = String(r.job), cli = isCliRoom(r), alone = cli && !r.host_id, lead = leading.has(job);
      const mine = (at: unknown, owner: boolean) => !lead || owner || Number(at) <= due;
      const asked = questions(p, job), forOwner = asked.filter(q => mine(q.at, q.controller === 'owner' || !q.controller && !(cli && q.mail)));
      const unsure = (JSON.parse(String(r.unsure)) as [string | null, number | null][]).filter(([who, at]) => mine(at ?? 0, who === 'owner')).length;
      return {
        // The room's own approval list expires and cancels stale requests first, so the Inbox counts only actionable ones.
        pendingApprovals: alone ? 0 : storage.transactionSync(() => policy.pending(job)),
        pendingAccepts: pendingResults(p, job).length,
        uncertainTasks: Number(r.uncertain) + unsure + (stopped.get(job) ?? []).filter(s => mine(s.at, s.owner)).length,
        job, ...(r.host_id && { hostId: r.host_id, projectId: r.project_id }), ...(r.room_name && { roomName: r.room_name }),
        ...(cli && { cli }), ...(lead && { led: true }), ...(asked.length > forOwner.length && { leadQuestions: asked.length - forOwner.length }),
        busy: (busy.get(job) ?? 0) + Number(r.running), lastAt: iso(r.last_at ?? r.created_at),
        questions: forOwner,
        // Requests that ended before they started. The page leaves out those the owner has dealt with.
        stoppedRequests: [...rows(`SELECT task_id FROM dot_descriptions WHERE job=? AND created_at>? AND state IN ('question','refused','failed')
          ORDER BY created_at DESC LIMIT 50`, job, Date.now() - 7 * DAY), ...[...unrun, ...failed].filter(t => t.job === job)].map(d => d.task_id),
      };
    }),
  });
}
