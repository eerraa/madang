import { z } from 'zod';
import type { MailService } from '../mailbox';
import type { Row } from '../mail/core';
import { publicId } from '../console-api/public-format.mts';

// What a Dot worker does on the PC, for its owner's Console alone. It works there through Ilson, whose log the PC app reads
// (host/ilson-activity.mjs). Madang asks while a Console page shows a worker at work, and when all the workers of a Dot have sent no
// mail for a while (dot/quiet.ts). It keeps the last answer in memory: no agent is told, asked or slowed down, and nothing of what
// it does is stored.

// ChatGPT sends the window of a worker with each of its calls: <thread>:<count>, where only the count moves when its context is
// shortened. Ilson marks its log with the same hash (mark in its src/runtime/provider.ts). OpenAI does not document the window,
// so it may be missing, and then a worker simply shows no activity.
export async function threadMark(rpc: unknown): Promise<string | undefined> {
  const window = (rpc as { params?: { _meta?: { windowId?: unknown } } } | null)?.params?._meta?.windowId;
  if (typeof window !== 'string' || !window) return undefined;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('\n' + window.replace(/:\d+$/, ''))));
  return Array.from(digest.subarray(0, 6), n => n.toString(16).padStart(2, '0')).join('');
}
// Called once a worker has shown its key. Its thread stays the same for as long as it lives, so this writes once.
export function noteThread(s: MailService, worker: Row, mark: unknown) {
  if (typeof mark === 'string' && worker.thread !== mark)
    s.sql.exec('UPDATE dot_agents SET thread=? WHERE agent_id=?', mark, worker.agent_id);
}

const mark = z.string().regex(/^[0-9a-f]{12}$/);
// name: the bare name of a file, a program, an MCP server or a skill. Never a path, an argument or an output.
const row = z.strictObject({ mark, at: z.int().positive(), calls: z.int().min(1).max(1_000_000),
  what: z.enum(['read', 'find', 'view', 'edit', 'run', 'wait', 'script', 'tool', 'skill']),
  name: z.string().min(1).max(80).refine(s => !/[\\/\p{Cc}\p{Cf}]/u.test(s)).optional() });
export const activityReport = z.strictObject({ hostId: publicId, workers: z.array(row).min(1).max(16) });
type Report = z.infer<typeof row>;

// A page asks for its room every six seconds. One question about a worker serves all pages, and only every second time, because each
// answer is a request to the server.
export const MARKS_PER_HINT = 16;
const ASK_EVERY = 10_000, FRESH = 10_000, KEPT = 64;
const trim = (kept: Map<string, unknown>) => { while (kept.size > KEPT) kept.delete(kept.keys().next().value!); };
export type AtWork = [worker: string, thread: string][];
export class DotActivity {
  // said: the time as the PC gave it.
  private last = new Map<string, Report & { said: number }>();
  private asked = new Map<string, number>();
  private rooms = new Map<string, AtWork>();
  // By Dot: the workers it was last asked about for dot/quiet.ts, and whether a PC has answered.
  private looks = new Map<string, { marks: string[]; answered?: number }>();

  // What a page gets with a room: the last known activity of each worker at work there. watched collects who to ask about once
  // the answer is out. Without atWork nothing was written since the room was last read, so the same workers are still at work.
  room(job: string, watched: Set<string>, atWork?: AtWork) {
    if (atWork) {
      this.rooms.delete(job);
      this.rooms.set(job, atWork);
      trim(this.rooms);
    }
    const activity: Record<string, object> = {};
    for (const [worker, thread] of this.rooms.get(job) ?? []) {
      watched.add(thread);
      const known = this.last.get(thread);
      if (known) activity[worker] = { at: new Date(known.at).toISOString(), calls: known.calls, what: known.what, ...(known.name && { name: known.name }) };
    }
    return Object.keys(activity).length ? { activity } : {};
  }
  // Whether this is what dot/quiet.ts waits for.
  take(workers: Report[]) {
    for (const w of workers) {
      const before = this.last.get(w.mark);
      // The clock of a PC can be ahead. Such a call counts from when it was first told.
      const at = w.at === before?.said ? before.at : Math.min(w.at, Date.now());
      this.last.delete(w.mark);
      // An answer that was held up, or one from another PC, can be about something older.
      this.last.set(w.mark, before && at < before.at ? before : { ...w, at, said: w.at });
    }
    trim(this.last);
    const open = [...this.looks.values()].filter(l => !l.answered && l.marks.some(m => workers.some(w => w.mark === m)));
    for (const look of open) look.answered = Date.now();
    return open.length > 0;
  }
  // When each of these workers of a Dot last did something on the PC, as far as a PC knows. Without a fresh answer it asks for one.
  look(s: MailService, dot: string, marks: string[]): Map<string, number> {
    const look = this.looks.get(dot);
    if (look?.answered && Date.now() - look.answered < FRESH && marks.every(m => look.marks.includes(m)))
      return new Map(marks.flatMap(m => this.last.has(m) ? [[m, this.last.get(m)!.at]] : []));
    this.looks.set(dot, { marks });
    this.hint(s, marks);
    return new Map();
  }
  // A hint like the others: a PC that does not know it ignores it, and the answer comes with the credential of that PC.
  ask(s: MailService, watched: Set<string>) {
    const now = Date.now(), due = [...watched].filter(m => now - (this.asked.get(m) ?? 0) >= ASK_EVERY).slice(0, MARKS_PER_HINT);
    if (!due.length) return;
    this.asked = new Map([...this.asked].filter(([, at]) => now - at < ASK_EVERY));
    for (const m of due) this.asked.set(m, now);
    this.hint(s, due);
  }
  private hint(s: MailService, marks: string[]) {
    for (const ws of s.ctx.getWebSockets()) try { ws.send('activity:' + marks.join(',')); } catch { /* It is asked again later. */ }
  }
}
