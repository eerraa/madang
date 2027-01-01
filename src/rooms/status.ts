import type {MailService} from '../mailbox';
import {openAccess} from '../dot/access';
import {agentBrief} from '../dot/brief';
import {lookOf,passedOn} from '../dot/look';
import {cloudRevoked,roleFor,savedRole} from '../dot/roles';
import {dotNotes} from '../dot/silent';
import {EVENT,forbidden,iso,PROTOCOLS,canonical,Principal,DotGrant,strList,inScope,grantUnexpired,DotConnection,Outcome,bad,CLOUD_PROTOCOLS,Room,singleAgent,covers,Row} from '../mail/core';
import {replacement,FINISHED_BY,WORKER_WITHDRAWN} from '../mail/evidence';
import {ROOM_NOT_SHOWN,publicJob,callerKey,DOT_ROLE_OFF} from '../mail/policy';
import {usedDots} from '../console-api/state.mts';
import {atWork,openWork} from './open-work';
import {roster,agentRows} from './presence';
import {roomOf,archivedFields} from './rooms';

export async function mailStatus(service: MailService, principal: Principal, input: Record<string, unknown>, keyId?: string, grants?: DotGrant[], connection?: DotConnection): Promise<Outcome<Record<string, unknown>>> {
  if (principal === 'cloud' && cloudRevoked(service)) return forbidden('cloud access revoked by owner');
  const ck = callerKey(service, principal, keyId);
  if ('error' in ck) return ck;
  const key = ck.key;
  const job = input.job == null ? null : String(input.job);
  const inspect = input.instruction != null || input.instructions != null;
  // A Dot gets no room state or instruction evidence. A worker takes a refusal for a permission it has lost and stops in the
  // middle of its task, so while the Dot receives work it gets its own status and is told that the room is not shown.
  const hidden = principal === 'cloud' && (job !== null || inspect);
  if (hidden && (connection ? roleFor(service, connection) : null)?.role !== 'workers') return forbidden(DOT_ROLE_OFF);
  if (input.diagnose === true) {
    if (key?.kind !== 'lead') return forbidden('only a lead can check its room');
    if (!job || !publicJob(job) || inspect) return bad('diagnose requires only a job');
    // Check the current server scope first. Out-of-scope jobs disclose no room state.
    const covered = inScope(key, job);
    const room = covered ? roomOf(service, job) : null;
    const pending = room ? openWork(service, job) : null;
    return { ok: {
      protocols:PROTOCOLS,now: iso(Date.now()), keyId: key.id, label: key.label, expiresAt: iso(key.expiresAt),
      diagnosis: { job, covered, state: room?.state ?? null, incomplete: room ? room.lostUpTo !== null : null,
        outstanding: pending && { questions: pending.questions.length, instructions: pending.instructions.length,
          waiters: pending.waiters.length, workers: atWork(service, job).length } },
    } };
  }
  if (inspect && !job && !hidden) return bad('instruction needs job');
  if (input.instruction != null && input.instructions != null) return bad('choose instruction or instructions');
  let extra: Record<string, unknown> = {};
  if (hidden) extra.room = ROOM_NOT_SHOWN;
  else if (job !== null) {
    if (!publicJob(job)) return bad('invalid job');
    const room = roomOf(service, job);
    if (!room) return bad(`job ${job} is not a registered room`);
    if (key && !inScope(key, job)) return forbidden('your key does not cover that room');
    if (inspect) {
      const ids = input.instruction != null ? [String(input.instruction)] : strList(input.instructions);
      if (!ids.length || ids.length > 32 || ids.some(id => !/^m[1-9]\d*$/.test(id))) return bad('invalid instruction ID');
      const evidence = ids.map(id => instructionStatus(service, room, id));
      if (key?.kind === 'agent' && evidence.some(r => r.to && ![key.label, 'all'].includes(String(r.to))))
        return forbidden('this instruction is for another agent');
      return { ok: input.instruction != null ? { instruction: evidence[0] } : { instructions: evidence } };
    }
    extra = { room: roomStatus(service, room) };
  }
  const now = new Date().toISOString();
  if (key) return { ok: { now, principal, protocols:PROTOCOLS, kind: key.kind, label: key.label, keyId: key.id, rooms: key.rooms, expiresAt: iso(key.expiresAt), ...extra } };
  if (grants && principal === 'pc') {
    // Count only active subscriptions backed by a live grant, including rows outside the recent ten.
    const active = service.sql.exec("SELECT grant_id,args FROM subscriptions WHERE state='active' AND expires_at>? AND event=?", Date.now(), EVENT).toArray();
    const revoked = cloudRevoked(service);
    const notes = new Map(dotNotes(service).map(n => [n.dot, n]));
    // Every Dot that was allowed has a row until it is deleted, whatever has become of its connection, and roleRevision to name it
    // by. A free label has none: there can be a hundred of them. role is there only while one can be switched on and off.
    extra.dots = usedDots(service.sql, service.dots).map((label) => {
      const assigned = grants.filter((g) => g.dot === label && g.version === service.versions.get(label) && grantUnexpired(g));
      const live = revoked ? [] : assigned.filter((g) => !g.pending);
      const args = canonical({ to: label });
      const subscribed = active.filter((s) => s.args === args && live.some((g) => g.id === s.grant_id));
      const saved = savedRole(service, label)!, note = notes.get(label);
      return { label, connections: live.length, subscriptions: subscribed.length, pending: assigned.filter((g) => g.pending).length, dotLook: lookOf(service, label),
        ...(note && { note: { state: note.state, since: note.backAt ?? note.since, waiting: note.waiting } }),
        roleRevision: saved.revision, ...(live.length === 1 && assigned.length === 1 && live[0].binding === saved.binding && { role: saved.role }) };
    });
  }
  // Discovery works before the first subscription and beyond the recent ten.
  // Only the authenticated connector supplies the identity, never the tool input.
  if (principal === 'cloud') {
    if (!connection?.grantId || !service.dots.includes(connection.dot)) return forbidden('missing Dot connection');
    const current = roleFor(service, connection);
    if (!current) return forbidden('Dot connection changed');
    if (input.access !== undefined) {
      if (current.role !== 'workers') return forbidden(DOT_ROLE_OFF);
      const opened = openAccess(service, input.access, connection.dot, connection.binding, Date.now(), (a, control, key) => agentBrief(service, a, control, key));
      return 'error' in opened ? opened : { ok: { now, principal, label: connection.dot, role: current.role, ...opened.ok } };
    }
    extra.role = current.role;
    extra.label = connection.dot;
    extra.activeSubscriptions = Number(service.sql.exec(
      "SELECT COUNT(*) AS n FROM subscriptions WHERE grant_id=? AND args=? AND event=? AND state='active' AND expires_at>?",
      connection.grantId, canonical({ to: connection.dot }), EVENT, Date.now(),
    ).toArray()[0].n);
  }
  // A woken Dot asks this for every control. Its own are found by label and grant: those of all earlier connections stay behind.
  const own = principal === 'cloud' ? [canonical({ to: connection!.dot }), connection!.grantId] : [];
  const subs = service.sql
    .exec(`SELECT id,event,args,expires_at,state FROM subscriptions ${own.length ? 'INDEXED BY sub_grant WHERE args=? AND grant_id=?' : ''} ORDER BY updated_at DESC LIMIT 10`, ...own)
    .toArray()
    .map((s) => ({ id: s.id, event: s.event, args: JSON.parse(String(s.args)), expiresAt: new Date(Number(s.expires_at)).toISOString(), state: s.state }));
  // A Dot sees only itself: its label, role and its own grant's subscriptions, never server-wide deliveries.
  if (principal === 'cloud') return { ok: { now, principal, protocols: CLOUD_PROTOCOLS, subscriptions: subs, ...extra } };
  const last = service.sql
    .exec("SELECT state,last_status,last_at FROM deliveries WHERE last_at IS NOT NULL ORDER BY last_at DESC LIMIT 1")
    .toArray()[0];
  return {
    ok: {
      now,
      principal,protocols:PROTOCOLS,
      cloudRevoked: cloudRevoked(service),
      subscriptions: subs,
      lastDelivery: last ? { state: last.state, status: last.last_status, at: new Date(Number(last.last_at)).toISOString() } : null,
      pendingDeliveries: Number(service.sql.exec("SELECT COUNT(*) AS c FROM deliveries WHERE state='pending'").toArray()[0].c),
      ...extra,
    },
  };
}

// Reuse the close predicate. Never mark mail delivered or move a reader's position.
export function instructionStatus(s: MailService, room: Room, id: string): Record<string, unknown> {
  const base = { job: room.job, id, roomState: room.state, incomplete: room.lostUpTo !== null || room.state === 'archived' };
  const row = s.sql.exec(
    `SELECT m.seq,m.to_,m.delivered_at,(${WORKER_WITHDRAWN} OR EXISTS(SELECT 1 FROM mail_set_aside WHERE message_id=m.id)) AS stopped,
      (SELECT s.kind ${replacement('m')} ORDER BY s.seq DESC LIMIT 1) AS replacement,
      ${FINISHED_BY} AS done
     FROM messages m WHERE m.job=? AND m.id=? AND m.principal='pc' AND m.kind='INSTRUCTION'`,
    room.job, id,
  ).toArray()[0];
  if (!row) return { ...base, state: 'unknown' };
  const done = row.done && !row.replacement && !row.stopped
    ? s.sql.exec('SELECT id,from_label,reply_to,strict_done FROM messages WHERE id=?', row.done).toArray()[0] : null;
  const state = row.replacement ? (row.replacement === 'NOTICE' ? 'withdrawn' : 'replaced')
    : done ? 'done' : row.stopped ? 'withdrawn'
    : row.delivered_at == null && singleAgent(String(row.to_)) ? 'undelivered' : 'open';
  return { ...base, state, seq: Number(row.seq), to: row.to_, deliveredAt: iso(row.delivered_at), ...passedOn(s.sql, id),
    ...(done ? { done: { id: done.id, from: done.from_label, explicit: done.reply_to === id,
      strict:done.strict_done===1 } } : {}) };
}

/** What a reader of the room sees about it: state, pointer to its predecessor, and who is in it. */
export function roomStatus(s: MailService, room: Room): Record<string, unknown> {
  const last = s.sql.exec('SELECT MAX(seq) AS s FROM messages WHERE job=?', room.job).toArray()[0];
  const local = [
    ...new Set(
      s.sql
        .exec("SELECT label,rooms FROM agent_keys WHERE kind='agent' AND revoked_at IS NULL AND expires_at>? ORDER BY label", Date.now())
        .toArray()
        .filter((k) => !s.dots.includes(String(k.label)) && covers(JSON.parse(String(k.rooms)) as string[], room.job))
        .map((k) => String(k.label)),
    ),
  ];
  const rows = agentRows(s, room.job);
  const labels = (which: (row: Row) => boolean) => rows.filter(which).map((row) => String(row.label));
  const assigned = labels((row) => !!row.assigned);
  // Cloud labels are routing names chosen by the sender, not identities.
  const cloud = labels((row) => row.principal === 'cloud' && Number(row.sends) > 0).filter((label) => !local.includes(label));
  return {
    job: room.job,
    state: room.state,
    note: room.note,
    continues: room.continues,
    lastSeq: last && last.s !== null ? Number(last.s) : (room.archivedTo ?? 0),
    incomplete: room.lostUpTo !== null,
    members: { local, assigned, cloud },
    agents: roster(s, room.job, rows),
    ...archivedFields(s, room),
  };
}
