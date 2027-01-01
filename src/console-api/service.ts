import { canonical, grantUnexpired } from '../mail/core';
import { seatView } from '../dot/seat';
import { dotNotes } from '../dot/silent';
import type { MailService } from '../mailbox';
import { trustLocked } from '../access/trust';
import { consoleRequest } from './index';
import { workDevice } from '../work/interop';
import { deliverWork } from '../work/delivery';
import { consoleWorkAction, wakeWork } from '../work/actions';
import { dotWorkerAdmin, dotWorkerAnswer } from '../dot/service';
import { endOf, stopOf, stoppedAt, stoppedByRoom, taskHeardAt } from '../dot/quiet';
import { lookOf, noAddition } from '../dot/look';
import { roomRequests } from '../dot/describe';
import { roomTeams } from '../dot/team';
import { hintHosts } from './host';
import { publicId } from './public-format.mts';
import { accessReused } from '../dot/access';
import { endsOf,openWorkers,isPart } from '../dot/agents';
import { usedDots } from './state.mts';
import {dotState,freeDots,joinConsent,revokeGrant} from '../dot/connections';
import {reserveLabel} from '../access/keys';
import { armAlarm } from '../alarm';
import { askQuiet } from '../dot/quiet-ask';
import { cloudRevoked, connections, savedRole } from '../dot/roles';
import { storeMessage } from '../mail/store';
import { askedSince, openWork } from '../rooms/open-work';
import { roster } from '../rooms/presence';
import { consoleRoomWork, deleteConsoleRoom, markClosed } from '../rooms/admin';
import {maybeCleanup} from '../cleanup';

export async function consoleFetch(s: MailService, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const watched = new Set<string>();
  const run = (req: Request) => consoleRequest(req, s.env, s.ctx.storage, s.dots, {
    grants: (dot, display) => s.grants.live(dot, display),
    managedAction:(input,digest,grants)=>consoleWorkAction(s,input,digest,grants),
    wakeWork:runId=>wakeWork(s,runId),
    workDevice: async (path,body,token,grants) => {
      let delivered:string|undefined;
      const response=await workDevice(s,path,body,token,(runId,attemptId,now)=>{
        const result=deliverWork(s,runId,attemptId,now,grants);
        if('ok' in result)delivered=runId;
        return result;
      });
      if(response.ok && delivered)await wakeWork(s,delivered);
      return response;
    },
    reserve: (label, job) => reserveLabel(s, label, [job], Date.now()),
    send: (input, hash, keyId) => {
      const sent = storeMessage(s, keyId ? 'local' : 'pc', input, keyId, '', undefined, hash);
      if ('ok' in sent && !sent.ok.duplicate) maybeCleanup(s, Date.now());
      return sent;
    },
    dotWorkerAnswer: (...answer) => dotWorkerAnswer(s, ...answer),
    dotWorker: (action, input, via) => dotWorkerAdmin(s, action, input, undefined, via),
    dotLook: dot => lookOf(s, dot),
    dotRequests: job => roomRequests(s, job),
    dotTeams: job => roomTeams(s, job),
    dotEnds: task => endsOf(s, task),
    dotOpen: () => openWorkers(s.sql),
    dotWaits: id => seatView(s, id),
    dotNotes: () => dotNotes(s),
    dotAccessReused: control => accessReused(s, control),
    dotTaskHeardAt: (worker, claim) => taskHeardAt(s, worker, claim),
    dotStoppedAt: (worker, heard) => stoppedAt(s, worker, heard),
    dotNoAddition: (worker, operation, stopped) => noAddition(s, worker, operation, stopped),
    dotEndOf: (worker, heard) => { const stop = stopOf(s, worker, heard); return stop ? endOf(s, worker, stop.sign) : {}; },
    dotStoppedRooms: () => stoppedByRoom(s),
    dotActivity: (job, atWork) => s.activity.room(job, watched, atWork),
    takeActivity: workers => s.activity.take(workers) ? askQuiet(s, true) : undefined,
    // Exactly one live, non-pending grant of the current version, bound to the saved role.
    dotSingle: (dot, grants) => connections(s, grants).some(c => c.label === dot),
    // Counted as root mail_status counts connections: not revoked, current version, not pending.
    dotLive: (dot, grants) => s.dots.includes(dot) && !cloudRevoked(s) &&
      grants.some(g => g.dot === dot && g.version === s.versions.get(dot) && !g.pending && grantUnexpired(g)),
    hint: hostId => hintHosts(s.ctx, hostId),
    arm: () => armAlarm(s),
    isPart: mail => isPart(s, mail),
    roomWork: job => consoleRoomWork(s, job),
    askedSince: job => askedSince(s, job),
    historyRoster: job => roster(s, job).map(r=>({id:String(r.label),state:r.state,
      lastContactAt:r.lastContactAt,open:r.open.length,undelivered:r.undelivered.length})),
    closeMail: job => {
      const open=openWork(s, job);
      if(s.sql.exec(`SELECT 1 FROM dot_agents WHERE job=? AND state IN ('busy','spawning')`,job).toArray().length)return false;
      if(open.instructions.length || open.questions.length || open.waiters.length || consoleRoomWork(s, job).active)return false;
      markClosed(s, job,true);
      return true;
    },
    closeRoom: job => markClosed(s, job, true),
    deleteRoom: job => deleteConsoleRoom(s, job),
    audit: (action, data) => s.audit('pc', action, data, 'ok'),
    dotRole: dot => savedRole(s, dot)?.role ?? 'off',
    dotConnected: dot => s.dots.includes(dot) && !cloudRevoked(s) && (s.get('consent:' + dot) != null || savedRole(s, dot) != null),
    connectors: () => usedDots(s.sql, s.dots).filter(id => s.get('consent:' + id) ||
      s.sql.exec("SELECT 1 FROM subscriptions WHERE args=? AND state='active' AND expires_at>? LIMIT 1",
        canonical({to:id}), Date.now()).toArray()[0]).map(id => ({ id, name: id })),
    freeDots: () => freeDots(s),
    joinDot: (request, dot) => joinConsent(s, request, dot),
    dotState: request => dotState(s, request),
    disconnect: (id: string) => s.dots.includes(id) && 'ok' in revokeGrant(s, id),
  });
  if (url.pathname === '/device/v1/wake') {
    const hostId = url.searchParams.get('hostId');
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
        request.headers.has('Origin') || !publicId.safeParse(hostId).success)
      return new Response(null, { status: 400 });
    const auth = await run(new Request(url.origin + '/device/v1/sync', {
      method: 'POST', body: JSON.stringify({ hostId }),
      headers: { Authorization: request.headers.get('Authorization') ?? '', 'Content-Type': 'application/json' },
    }));
    if (!auth.ok) return auth;
    await auth.body?.cancel();
    const tag = 'host:' + hostId;
    for (const old of s.ctx.getWebSockets(tag)) old.close(1000, 'Reconnected');
    const pair = new WebSocketPair();
    s.ctx.acceptWebSocket(pair[1], [tag]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  // Neither a read nor a PC heartbeat can lock the server. A concurrent lock runs its own cleanup here.
  const canLock = request.method !== 'GET' && url.pathname !== '/device/v1/sync' && !trustLocked(s.sql);
  const response = await run(request);
  s.activity.ask(s, watched);
  if (canLock && trustLocked(s.sql)) {
    for (const waiter of s.waiters) if (waiter.dot) waiter.wake();
    s.sql.exec("UPDATE deliveries SET state='cancelled' WHERE state IN ('pending','pc_wait')");
    s.sql.exec('DELETE FROM connector_consents');
  }
  // Push a content-free hint only. Recheck authorization on the next sync.
  if (response.ok && request.method === 'POST' &&
      /^\/console\/api\/(actions|project|project-manage|room-manage|host-disable|settings-request|approval|pair)$/.test(url.pathname)) {
    // Folder requests already hint their own PC and never change a mail or work deadline.
    hintHosts(s.ctx);
    // A refused start or a PC that was let go may have ended a part a lead waits for. An action has set the alarm itself.
    if (!url.pathname.endsWith('/actions')) await armAlarm(s);
  }
  return response;
}
