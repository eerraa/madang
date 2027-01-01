import { dotStarts, dotUnreachable, openRoom, pcProfile } from './agent';
import { consoleAuth } from './auth';
import { consoleFiles } from './files';
import type { HistoryHooks } from './history';
import { CLI_ROOM, consoleHosts, isCliRoom } from './host';
import { Problem, check, consolePolicy } from './policy';
import { pollInbox, pollRows } from './state.mts';
import { type AtWork, activityReport } from '../dot/activity.mts';
import type { Look, NoAddition } from '../dot/look';
import type { DotNote } from '../dot/silent';
import type { ConsoleVia } from '../dot/service';
import { DOT_AGENT_ID } from '../dot/workers.mts';
import type { DotGrant, Row } from '../mail/core';
import type { DotRole, Env, Outcome } from '../mailbox';
import { confirmWay, confirmed, trustEnabled } from '../access/trust';
import { reconcileConsoleWork } from '../work/delivery';
import type { WorkInput } from '../work/input';
import { z } from 'zod';
import { type Json } from './schemas';

export type Hooks = HistoryHooks & {
  askedSince(job:string):{upTo:number; kept:string};
  grants(dot?:string, displayOnly?:boolean):Promise<DotGrant[]>;
  managedAction(input:WorkInput,digest:string,grants:DotGrant[]):Outcome<Json>;
  wakeWork(runId:string):Promise<void>;
  workDevice(path:string,body:unknown,token:string,grants:DotGrant[]):Promise<Response>;
  reserve(label: string, job: string): void;
  send(input: Json, hash: string, keyId?: string): Outcome<Json>;
  dotWorkerAnswer(job:string,worker:string,body:string,answerTo:string,hash:string,grants:DotGrant[],deadline:number): Outcome<string>;
  dotWorker(action:'dot-worker-spawn'|'dot-worker-send'|'dot-worker-retire'|'dot-worker-check', input:Json, via:ConsoleVia): Promise<Outcome<Json>>;
  // Who looks at a finished result of this Dot's workers before it counts (dot/look.ts).
  dotLook(dot:string): Look;
  // The owner's requests that were written without a scope, and what became of them.
  dotRequests(job:string): Json[];
  dotTeams(job:string): Json[];
  // How many workers end with this task of a lead, and how many of them are at work.
  dotEnds(task:SqlStorageValue): Json;
  // Open and busy workers per Dot.
  dotOpen(): Map<string,{open:number,busy:number}>;
  // What a start that nobody has taken up waits for: a place in ChatGPT or the Dot itself.
  dotWaits(id:string): Json;
  // The Dots that do not answer, or refuse a signal, once each.
  dotNotes(): DotNote[];
  dotAccessReused(control:SqlStorageValue): boolean;
  // When a busy worker was last heard from on its active task.
  dotTaskHeardAt(worker:Row,claim:SqlStorageValue): number|null;
  dotStoppedAt(worker:Row,heard:number|null): number|null;
  // Why nothing can be added to what this worker is at, or null (dot/look.ts).
  dotNoAddition(worker:Row,operation:Row,stopped:boolean): NoAddition|null;
  // What is known of the end of a worker that has stopped.
  dotEndOf(worker:Row,heard:number|null): Json;
  dotStoppedRooms(): Map<string,{at:number; owner:boolean}[]>;
  // What the busy workers of a room did last on the owner's PC. Reading it makes Madang ask that PC again.
  dotActivity(job:string, atWork?:AtWork): {activity?:Json};
  takeActivity(workers:z.infer<typeof activityReport>['workers']): Promise<void>|undefined;
  // The Dot has exactly one live grant of its current version, bound to its saved role.
  dotSingle(dot:string, grants:DotGrant[]): boolean;
  // The Dot has at least one live grant of its current version right now (mail_status connections > 0).
  dotLive(dot:string, grants:DotGrant[]): boolean;
  // Tells the named PC, or all PCs when the destination is unknown, that something waits.
  hint(hostId?: string): void;
  arm(): Promise<void>;
  isPart(mail: string): boolean;
  roomWork(job: string): {questions:number; instructions:number; waiters:number; active:number};
  closeRoom(job: string): void;
  deleteRoom(job: string): void;
  audit(action: string, data: Json): void;
  dotRole(dot: string): DotRole;
  // An OAuth connection exists, independent of whether exactly one subscription delivers to it.
  dotConnected(dot: string): boolean;
  connectors():{id:string,name:string}[];
  disconnect(id:string):boolean;
  freeDots():Promise<string[]>;
  joinDot(request:string,dot:string):Promise<()=>void>;
  dotState(request:string):Promise<{label:string;connected:boolean;subscribed:boolean}|null>;
};

export const DAY = 86400000, HOUR = 3600000;
/** One request to the Console, from the PC or a page, before anything about its sender is known. */
export function consoleContext(req: Request, env: Env, storage: DurableObjectStorage, dots: readonly string[], hooks: Hooks) {
  const url = new URL(req.url),
    path = url.pathname,
    origin = new URL(env.PUBLIC_ORIGIN).origin;
  const sql = storage.sql,
    post = req.method === 'POST';
  const rows = (q: string, ...args: SqlStorageValue[]) => sql.exec(q, ...args).toArray();
  const one = (q: string, ...args: SqlStorageValue[]) => rows(q, ...args)[0];
  const reserve = (label:string, job:string) => {
    check(!DOT_AGENT_ID.test(label), 'Use a fresh profile label');
    hooks.reserve(label, job);
  };
  const reconcile = (job: string, now: number) => reconcileConsoleWork(sql, job, now);
  const hosts = consoleHosts(sql, {...hooks,reserve,reconcile}, dots);
  const files = consoleFiles(sql);
  // A lead's room that belongs to no project is shown only to devices that may approve, as its history is.
  const view = { seesAll: true };
  const room = (job: string) => {
    const found = openRoom(sql, job);
    return (found && (view.seesAll || found.project_id || !isCliRoom(found)) ? found : undefined) as typeof found;
  };
  const revision = (job: string) => Number(one('SELECT MAX(seq) n FROM messages WHERE job=?', job).n ?? 0);
  const unreachable = (dot: string) => dotUnreachable(sql, dots, dot);
  const active = (dot: string) => unreachable(dot) === null;
  const profile = (job: string, id: string) => pcProfile(sql, job, id);
  const bearer = req.headers.get('Authorization')?.match(/^Bearer ([^\s]+)$/)?.[1] ?? '';
  return { req, env, storage, sql, dots, hooks, url, path, post, origin, bearer, rows, one, reserve, reconcile, hosts, files, view, room, revision, unreachable, active, profile };
}
export type Console = ReturnType<typeof consoleContext>;

/** With the rules of the owner and the mail, for a PC as well as a page. digest: of the body of the request. */
export function workContext(x: Console, digest: string) {
  const { sql, dots, hooks, one, reconcile, room, profile } = x;
  const send = (mail: Json, key?: string) => {
    const result = hooks.send({ clientRequestId: 'web-' + crypto.randomUUID(), ...mail }, digest, key);
    if ('error' in result) throw new Problem(409, result.error.message);
    return String(result.ok.id);
  };
  const live = (job: string, id: string) =>
    one(
      `SELECT m.* FROM messages m WHERE m.job=? AND m.id=? AND NOT EXISTS
    (SELECT 1 FROM messages s WHERE s.job=m.job AND s.supersedes=m.id AND s.principal=m.principal AND s.to_=m.to_ AND (m.principal='pc' OR m.from_label=s.from_label))`,
      job,
      id,
    );
  const policy = consolePolicy(sql, {
    reconcile,
    audit: hooks.audit,
    isLive: (job, id) => !!live(job, id),
    enabled: (job, target) => !!room(job) && !!profile(job, target),
  });
  return { ...x, digest, send, live, policy, starts: dotStarts(sql, dots) };
}
export type Work = ReturnType<typeof workContext>;

export type Session = Exclude<Awaited<ReturnType<typeof consoleAuth>>, Response>;
// For what a registered device may do only when its owner confirms this very request. Call it inside the transaction.
export const confirmFor = ({ sql }: Console, session: Session, requestDigest: string) => () => {
    if (!confirmed(sql, session.hash!, requestDigest)) throw new Problem(403, 'confirm_required', { confirm: confirmWay(sql) });
};

/** With the page that asks: who is signed in, what it may see and do. polled: it asks by itself, every few seconds. */
export function pageContext(w: Work, session: Session, grants: DotGrant[], polled: { display: boolean; mark?: string }) {
  const { sql, rows, one, view } = w, { display, mark } = polled, actor = session.actor;
  // Only work and approve devices start work. read and view devices are both read-only here;
  // without device trust the owner's own session has full access.
  const enrolled = trustEnabled(sql);
  const viewOnly = enrolled && session.access !== 'work' && session.access !== 'approve';
  const approver = !enrolled || session.access === 'approve';
  view.seesAll = approver;
  const usable = (job: string) => !!one(`SELECT 1 FROM console_rooms c WHERE job=?${view.seesAll ? '' :
    ` AND NOT (${CLI_ROOM} AND NOT EXISTS(SELECT 1 FROM console_extra_rooms e WHERE e.job=c.job))`}`, job);
  // The rooms led from the command line right now, or whether this one is: by a live key that is new or was used lately (its use is noted once an hour).
  const led = (job?: string) => new Set(rows(`SELECT DISTINCT l.job FROM lead_leases l INDEXED BY ${job ? 'lease_job' : 'lease_live'} JOIN agent_keys k ON k.id=l.key_id
    WHERE ${job ? 'l.job=?3 AND ' : ''}l.ended_at IS NULL AND l.expires_at>?1 AND k.revoked_at IS NULL AND COALESCE(k.last_used_at,l.created_at)>?2`,
    Date.now(), Date.now() - 2 * HOUR, ...(job ? [job] : [])).map(l => String(l.job)));
  const historyRows = mark !== undefined ?
    (q:string,...args:SqlStorageValue[]) => pollRows(sql,q,...args) : rows;
  const inboxRows = mark !== undefined ? (q:string,...args:SqlStorageValue[]) => pollInbox(sql,q,...args) : rows;
  return { ...w, session, actor, viewOnly, approver, usable, led, grants, display, mark, historyRows, inboxRows };
}
export type Page = ReturnType<typeof pageContext>;
