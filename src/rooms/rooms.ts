import { iso, Room } from '../mail/core';
import type { MailService } from '../mailbox';

/** A room name as it is shown and compared, also one saved before its whitespace was normalized. */
export const displayRoomName = (name: string) => name.trim().replace(/\s+/g, ' ');

export function roomOf(s: MailService, job: string): Room | null {
  const r = s.sql.exec('SELECT * FROM rooms WHERE job=?', job).toArray()[0];
  if (!r) return null;
  const num = (v: SqlStorageValue) => (v === null ? null : Number(v));
  return {
    job: String(r.job),
    state: String(r.state),
    note: r.note === null ? null : String(r.note),
    continues: r.continues === null ? null : String(r.continues),
    createdAt: Number(r.created_at),
    closedAt: num(r.closed_at),
    lostUpTo: num(r.lost_upto),
    archivedAt: num(r.archived_at),
    archivedCount: num(r.archived_count),
    archivedFrom: num(r.archived_from),
    archivedTo: num(r.archived_to),
  };
}
// ---------- messages ----------

export function archivedFields(s: MailService, room: Room): Record<string, unknown> {
  return room.state === 'archived'
    ? { archived: { at: iso(room.archivedAt), count: room.archivedCount, fromSeq: room.archivedFrom, toSeq: room.archivedTo } }
    : {};
}

