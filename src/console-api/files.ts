import { z } from 'zod';
import { portableName } from '../portable-name.mts';
import { check } from './policy';
import { online } from './host';
import { publicId } from './public-format.mts';
import { trustEnabled } from '../access/trust';

// A file the owner attaches to an instruction. The browser sends it in parts, the room's PC fetches it and saves it in the
// project folder, and the instruction then names it by its path there. Nothing is kept here once the PC has it.
export const FILE_BYTES = 10 * 1024 * 1024, FILES_AT_ONCE = 5;
// In base64 a part fits the 64 KiB that a request from a browser may have.
const PART = 45_000, PARTS_PER_ANSWER = 20;
const LIFE = 10 * 60_000, WAITING_BYTES = 64 * 1024 * 1024, WAITING_FILES = 40;

const fileName = z.string().max(120).refine(portableName);
const id = z.uuid();
export const ownerFile = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('start'), id, job: z.string().min(1).max(200), name: fileName, size: z.int().min(1).max(FILE_BYTES) }),
  z.strictObject({ op: z.literal('part'), id, n: z.int().min(0), data: z.base64().max(PART / 3 * 4) }),
  z.strictObject({ op: z.literal('check'), id }),
]);
export const pcFile = z.union([
  z.strictObject({ hostId: publicId, id, from: z.int().min(0) }),
  z.strictObject({ hostId: publicId, id, path: z.string().min(1).max(1024).refine(s => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(s)) }),
  z.strictObject({ hostId: publicId, id, error: z.enum(['file_failed', 'file_no_folder']) }),
]);

const decode = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));
function encode(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export function consoleFiles(sql: SqlStorage) {
  const rows = (query: string, ...args: SqlStorageValue[]) => sql.exec(query, ...args).toArray();
  const one = (query: string, ...args: SqlStorageValue[]) => rows(query, ...args)[0];
  function clear(now: number) {
    if (!one('SELECT 1 FROM console_files WHERE expires<=? LIMIT 1', now)) return;
    sql.exec('DELETE FROM console_file_parts WHERE id IN (SELECT id FROM console_files WHERE expires<=?)', now);
    sql.exec('DELETE FROM console_files WHERE expires<=?', now);
  }
  // Why a room cannot take a file, or null. Whether its PC is on is asked only when a file is sent.
  function refusal(hostId: SqlStorageValue | undefined, active: boolean, access?: string) {
    return trustEnabled(sql) && access !== 'work' && access !== 'approve' ? 'device_access'
      : !hostId ? 'file_no_pc' : !active ? 'file_no_folder' : null;
  }
  const state = (f: ReturnType<typeof one>) => f.path !== null ? { path: String(f.path) }
    : f.error !== null ? { error: String(f.error) } : { pending: true };

  // Returns ready: true once the PC can fetch the file.
  function take(input: z.infer<typeof ownerFile>, access?: string) {
    const now = Date.now();
    clear(now);
    check(!trustEnabled(sql) || access === 'work' || access === 'approve', 'device_access', 403);
    const known = one('SELECT * FROM console_files WHERE id=?', input.id);
    if (input.op === 'start') {
      if (known) {
        check(known.job === input.job && known.name === input.name && known.size === input.size, 'file_failed');
        return { part: PART, ...state(known) };
      }
      const room = one(`SELECT p.host_id,p.project_id,p.active,h.seen
        FROM console_room_projects p JOIN rooms r USING(job) JOIN console_hosts h USING(host_id)
        WHERE p.job=? AND r.state='open' AND h.hash IS NOT NULL`, input.job);
      const no = refusal(room?.host_id, !!room?.active, access);
      check(!no, no ?? '');
      check(online(room.seen), 'file_pc_away', 503);
      const waiting = one('SELECT COUNT(*) AS n,COALESCE(SUM(size),0) AS bytes FROM console_files WHERE path IS NULL AND error IS NULL');
      check(Number(waiting.n) < WAITING_FILES && Number(waiting.bytes) + input.size <= WAITING_BYTES, 'file_busy', 503);
      sql.exec('INSERT INTO console_files(id,host_id,project_id,job,name,size,parts,expires) VALUES(?,?,?,?,?,?,?,?)', input.id, room.host_id,
        room.project_id, input.job, input.name, input.size, Math.ceil(input.size / PART), now + LIFE);
      return { part: PART, pending: true };
    }
    check(known, 'file_expired', 410);
    if (input.op === 'check' || known.path !== null || known.error !== null) return state(known);
    const parts = Number(known.parts), last = Number(known.size) - PART * (parts - 1), data = decode(input.data);
    check(input.n < parts && data.length === (input.n === parts - 1 ? last : PART), 'file_failed', 400);
    // The same part can come twice when an answer was lost.
    if (!one('SELECT 1 FROM console_file_parts WHERE id=? AND n=?', input.id, input.n)) {
      sql.exec('INSERT INTO console_file_parts(id,n,data) VALUES(?,?,?)', input.id, input.n, data);
      sql.exec('UPDATE console_files SET got=got+1 WHERE id=?', input.id);
    }
    return { pending: true, ready: Number(one('SELECT got FROM console_files WHERE id=?', input.id).got) === parts };
  }

  // What a PC has to fetch. Asked with every sync, so an idle server pays for one empty read.
  function offers(host: string) {
    clear(Date.now());
    return rows(`SELECT id,project_id AS projectId,name,size FROM console_files
      WHERE host_id=? AND got=parts AND path IS NULL AND error IS NULL ORDER BY rowid LIMIT 4`, host);
  }
  function serve(input: z.infer<typeof pcFile>) {
    const f = one('SELECT * FROM console_files WHERE id=? AND host_id=? AND got=parts', input.id, input.hostId);
    check(f, 'file_expired', 410);
    if ('from' in input) return { parts: rows('SELECT data FROM console_file_parts WHERE id=? AND n>=? ORDER BY n LIMIT ?', input.id, input.from,
      PARTS_PER_ANSWER).map(r => encode(new Uint8Array(r.data as ArrayBuffer))) };
    if (f.path === null && f.error === null) {
      sql.exec('UPDATE console_files SET path=?,error=? WHERE id=?', 'path' in input ? input.path : null, 'error' in input ? input.error : null, input.id);
      sql.exec('DELETE FROM console_file_parts WHERE id=?', input.id);
    }
    return {};
  }
  return { take, offers, serve, refusal };
}
