import { BYTES_PER_DAY, DAY, HOUR, SENDS_PER_HOUR, STORE_CAP } from './core';

// What was sent within the last hour and the last day. The limits ask for it with every send, and adding it up from the
// stored mail read the whole day each time. Each send is therefore noted in `sent_totals` with the sends and bytes before it, and
// what came since a moment is the difference of two notes. A note stays when its mail is archived or deleted, so deleting
// mail frees no allowance.
type Before = { sends: number; total: number };
type Note = Before & { at: number; bytes: number };

// Each local agent has its own allowance, so one agent cannot use up the others'.
const sender = (principal: string, label: string) => principal === 'local' ? 'local/' + label : principal;
const latest = (sql: SqlStorage, who: string): Note | undefined =>
  sql.exec<Note>('SELECT at,sends,total,bytes FROM sent_totals WHERE who=? ORDER BY at DESC,sends DESC LIMIT 1', who).toArray()[0];
const after = (last?: Note): Before => last ? { sends: last.sends + 1, total: last.total + last.bytes } : { sends: 0, total: 0 };
function add(sql: SqlStorage, who: string, last: Note | undefined, at: number, bytes: number): Note {
  const note = { ...after(last), at, bytes };
  // The clock went back. Notes from later than now would count as new for as long as it had been ahead.
  if (last && last.at > at) sql.exec('UPDATE sent_totals SET at=? WHERE who=? AND at>?', at, who, at);
  sql.exec('INSERT INTO sent_totals(who,at,sends,total,bytes) VALUES(?,?,?,?,?)', who, note.at, note.sends, note.total, bytes);
  return note;
}

/** Sends within the hour and bytes within the day. */
export function sentBy(sql: SqlStorage, now: number, principal: string, label = '') {
  const who = sender(principal, label), last = latest(sql, who);
  if (!last || last.at <= now - DAY) return { hour: 0, bytes: 0 };
  const all = after(last);
  const firstSince = (since: number) =>
    sql.exec<Before & {at: number}>('SELECT at,sends,total FROM sent_totals WHERE who=? AND at>? ORDER BY at,sends LIMIT 1', who, since).toArray()[0];
  const day = firstSince(now - DAY);
  // For a recent burst the first note of the day also starts the hour. No second seek is needed.
  const hour = day.at > now - HOUR ? day : last.at > now - HOUR ? firstSince(now - HOUR) : all;
  return { hour: all.sends - hour.sends, bytes: all.total - day.total };
}

/** Charge the inserted body to the durable store total, including other mail written by this transaction. */
export function addStoredBytes(sql: SqlStorage, bytes: number) {
  sql.exec("INSERT INTO state(k,v) VALUES('total_bytes',?) ON CONFLICT(k) DO UPDATE SET v=state.v+excluded.v", String(bytes));
}

/** Goes with every INSERT INTO messages, in its transaction. */
export function noteSent(sql: SqlStorage, principal: string, label: string, at: number, bytes: number) {
  const who = sender(principal, label);
  add(sql, who, latest(sql, who), at, bytes);
  sql.exec('DELETE FROM sent_totals WHERE who=? AND at<=?', who, at - DAY);
}

/** A stored message became this much longer. Its sender's latest note carries the difference. */
export function noteResized(sql: SqlStorage, principal: string, label: string, change: number) {
  const who = sender(principal, label), last = latest(sql, who);
  if (last) sql.exec('UPDATE sent_totals SET bytes=bytes+? WHERE who=? AND at=? AND sends=?', change, who, last.at, last.sends);
}

/** A send that never was, for a test of the limits (dev-carry). The later notes move up by it. */
export function noteEarlier(sql: SqlStorage, principal: string, label: string, at: number, bytes: number) {
  const who = sender(principal, label);
  const next = sql.exec<Before>('SELECT sends,total FROM sent_totals WHERE who=? AND at>? ORDER BY at,sends LIMIT 1', who, at).toArray()[0];
  const { sends, total } = next ?? after(latest(sql, who));
  // First out of the way: two notes of the same moment differ in sends alone.
  sql.exec('UPDATE sent_totals SET sends=-1-sends,total=total+? WHERE who=? AND at>?', bytes, who, at);
  sql.exec('UPDATE sent_totals SET sends=-sends WHERE who=? AND sends<0', who);
  sql.exec('INSERT INTO sent_totals(who,at,sends,total,bytes) VALUES(?,?,?,?,?)', who, at, sends, total, bytes);
}

/** Whether the owner may send count more messages of size bytes in all. */
export const allowance = (sql: SqlStorage, now: number, size: number, count: number) => {
  const used = sentBy(sql, now, 'pc');
  return used.hour + count <= SENDS_PER_HOUR && used.bytes + size <= BYTES_PER_DAY &&
    Number(sql.exec("SELECT v FROM state WHERE k='total_bytes'").toArray()[0]?.v ?? 0) + size <= STORE_CAP;
};
