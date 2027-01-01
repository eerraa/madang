import type {Row} from '../mail/core';

// A Mailbox owns one SQLite connection. total_changes() covers writes by
// every route, including triggers and cascades. A new instance starts cold.
// Retain only raw, clock-independent SELECTs from authenticated room GETs.
// Never use these rows for a mutation, authorization, policy or liveness.
type Projection = {id:string, changes:number, size:number, pages:Map<string,Row[]>};
const projections = new WeakMap<SqlStorage, Projection>();
// A plain progress report changes the timeline, but cannot answer a question or create/accept a DONE.
const inboxes = new WeakMap<SqlStorage, Projection>();
const changes = (sql: SqlStorage) => Number(sql.exec('SELECT total_changes() AS n').one().n);
function projection(sql: SqlStorage, bank=projections): Projection {
  const n = changes(sql), known = bank.get(sql);
  if (known?.changes === n) return known;
  const next = {id:bank===projections?crypto.randomUUID():'', changes:n, size:0, pages:new Map()};
  bank.set(sql, next);
  return next;
}

function cached(sql:SqlStorage, bank:typeof projections, query:string, args:SqlStorageValue[]):Row[] {
  const cache = projection(sql,bank);
  const key = query + JSON.stringify(args);
  const hit = cache.pages.get(key);
  if (hit) return hit;
  const rows = sql.exec(query,...args).toArray();
  // Splitting the invalidation rules must not double the space available to one mailbox.
  const other=(bank===projections?inboxes:projections).get(sql);
  if (cache.pages.size + (other?.pages.size??0) < 512 && rows.length <= 4096) {
    let size = key.length + rows.length * 256;
    for (const row of rows) for (const value of Object.values(row)) if (typeof value === 'string') size += value.length;
    if (cache.size + (other?.size??0) + size <= 2_000_000) {
      cache.pages.set(key, rows);
      cache.size += size;
    }
  }
  return rows;
}

export const pollRows = (sql:SqlStorage,q:string,...args:SqlStorageValue[]) => cached(sql,projections,q,args);
/** The labels a connection was once allowed for and not ended since. Only these can be connected, so whatever looks at every Dot
 *  goes over them, and the free labels cost no row. In the order of `dots`. */
export function usedDots(sql:SqlStorage, dots:readonly string[], read:typeof pollRows = (s, q, ...args) => s.exec(q, ...args).toArray()):string[] {
  // A connection has a role from the moment it is allowed until it is ended.
  const used = new Set(read(sql, "SELECT substr(k,instr(k,':')+1) AS dot FROM state WHERE k>? AND k<?", 'dot-role:', 'dot-role;').map(r => String(r.dot)));
  return dots.filter(dot => used.has(dot));
}
export const pollInbox = (sql:SqlStorage,q:string,...args:SqlStorageValue[]) => cached(sql,inboxes,q,args);

// An open page asks for the same two answers every few seconds. Each carries a mark, taken before anything was read for it, and the
// page sends that mark with its next request. As long as nothing was written since, and for SAME_MS at most because the clock
// and the Dots' connections change an answer too, it is told that its answer still holds instead of getting it again.
const SAME_MS = 30_000;
export const answerMark = (sql:SqlStorage) => projection(sql).id + '.' + Date.now();
export function stillHolds(sql:SqlStorage, mark:string):boolean {
  const known = projections.get(sql), [id, at] = mark.split('.'), age = Date.now() - Number(at);
  return !!known && known.id === id && age >= 0 && age < SAME_MS && known.changes === changes(sql);
}

// Who wrote to whom in a room. What a query asks here about a mail never changes once the mail is there, and mail is only
// added at the end or removed from the start (archive) or with its whole room. So an open page reads each new mail once,
// not the whole room after every change. The server object forgets its memory after some idle seconds, so `state` keeps the answer
// too, renewed after CONTACTS_STEP mails of the room. query: one row per from_label and to_ for the mail of a job after a seq,
// with their number as mails.
export const CONTACTS = 'contacts:';
const CONTACTS_STEP = 256;
type Contacts = {first:unknown, upto:number, fresh:number, pairs:Map<string,Row>};
function savedContacts(sql:SqlStorage, job:string):Contacts|undefined {
  const row = sql.exec('SELECT v FROM state WHERE k=?', CONTACTS + job).toArray()[0];
  if (!row) return;
  const {first, upto, pairs} = JSON.parse(String(row.v));
  return {first, upto, fresh:0, pairs:new Map(pairs.map((p:Row) => [JSON.stringify([p.from_label, p.to_]), p]))};
}
const contacts = new WeakMap<SqlStorage, Map<string,Contacts>>();
export function contactPairs(sql:SqlStorage, query:string, job:string):Row[] {
  const [end] = pollRows(sql, `SELECT (SELECT MIN(seq) FROM messages WHERE job=?1) AS first,
    (SELECT MAX(seq) FROM messages WHERE job=?1) AS last`, job);
  const rooms = contacts.get(sql) ?? new Map<string,Contacts>(), last = Number(end.last ?? 0);
  contacts.set(sql, rooms);
  let known = rooms.get(job) ?? savedContacts(sql, job);
  if (!known || known.first !== end.first || last < known.upto) known = {first:end.first, upto:0, fresh:0, pairs:new Map()};
  if (last > known.upto) {
    for (const row of sql.exec(query, job, known.upto).toArray()) {
      const key = JSON.stringify([row.from_label, row.to_]), before = known.pairs.get(key);
      known.fresh += Number(row.mails);
      known.pairs.set(key, before ? {...row, latest:Math.max(Number(row.latest), Number(before.latest)),
        participated:Math.max(Number(row.participated), Number(before.participated))} : row);
    }
    known.upto = last;
  }
  if (known.fresh >= CONTACTS_STEP) {
    const {first, upto, pairs} = known, text = JSON.stringify({first, upto, pairs:[...pairs.values()]});
    heartbeat(sql, () => sql.exec('INSERT INTO state(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', CONTACTS + job, text));
    known.fresh = 0;
  }
  // The rooms looked at last stay.
  rooms.delete(job);
  rooms.set(job, known);
  if (rooms.size > 16) rooms.delete(rooms.keys().next().value!);
  return [...known.pairs.values()];
}

// Carry only snapshots that were current before this synchronous write. Never cross an await.
function independent<T>(sql:SqlStorage,write:()=>T,all:boolean):T {
  const page=all?projections.get(sql):undefined, inbox=inboxes.get(sql);
  if(!page && !inbox)return write();
  const before=changes(sql), keepPage=page?.changes===before, keepInbox=inbox?.changes===before;
  if(!keepPage && !keepInbox)return write();
  const result=write(), after=changes(sql);
  if(keepPage)page!.changes=after;
  if(keepInbox)inbox!.changes=after;
  return result;
}
// Heartbeats, nonces, audit and counters change neither the page nor its inbox.
export function heartbeat<T>(sql:SqlStorage,write:()=>T):T { return independent(sql,write,true); }

/** Only the open-question and pending-result SELECTs, not the timeline, survive this synchronous write. */
export function keepInbox<T>(sql:SqlStorage,write:()=>T):T { return independent(sql,write,false); }

/** Decide whether an agent event may change the persisted task state. */
export function transition(
  state: string,
  event: string,
  expired: boolean,
): 'apply' | 'duplicate' | 'reject' {
  // Expiry bars a new execution grant, not evidence about an earlier one.
  if (event === 'BLOCKED' && state === 'claimed') return 'apply';
  if (event === 'started') {
    return state === 'claimed' && expired === false ? 'apply' : 'reject';
  }
  if (event === 'uncertain') {
    return state === 'claimed' || state === 'started' ? 'apply' : 'reject';
  }
  if (event !== 'DONE' && event !== 'QUESTION' && event !== 'BLOCKED') {
    return 'reject';
  }
  if (state === event) return 'duplicate';
  return state === 'started' || state === 'uncertain' ? 'apply' : 'reject';
}
