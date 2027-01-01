import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, win32 } from 'node:path';

// What Dot workers did last on this PC, read from Ilson's own log when the server asks (host/wake.mjs). A worker's calls carry a mark
// that the server knows too (threadMark in src/dot/activity.mts). Only the marks the server names are answered. What leaves this PC
// is when the last call ended, how many there were, their kind, and the bare name of a file, program, MCP server or skill:
// never a path, an argument, an output or anything about work that is not Madang's.

const KINDS = new Map(Object.entries({
  pc_read: 'read', pc_glob: 'find', pc_grep: 'find', pc_view: 'view', pc_write: 'edit', pc_edit: 'edit',
  pc_exec: 'run', pc_job: 'wait', pc_code: 'script',
}));
// As much as Ilson keeps in one file unless it is told otherwise.
const MOST = 4 << 20, RECENT = 12 * 3600_000;

const folders = path => { try { return readdirSync(path, {withFileTypes: true}).filter(d => d.isDirectory()).map(d => join(path, d.name)); } catch { return []; } };
// One log per connection and agent. Ilson keeps the last two full ones beside it.
const logs = home => folders(join(home, 'agents')).flatMap(folders).map(agent => ['log.jsonl.2', 'log.jsonl.1', 'log.jsonl'].map(name => join(agent, name)));

// The last action of each worker in a file, and up to where that file was read. Ilson only appends to a log and puts a full one
// aside by renaming it, so the next question reads no more than what was added.
let known = new Map();
function workersIn(path, now, next) {
  let log, file;
  try {
    const stat = statSync(path, {bigint: true}), id = `${stat.ino} ${stat.birthtimeNs}`, size = Number(stat.size);
    // Only what was written to lately can hold a worker that is still at work.
    if (now - Number(stat.mtimeMs) < RECENT) {
      log = known.get(id);
      if (!log || log.end > size) log = {end: 0, workers: new Map()};
      next.set(id, log);
      if (log.end < size) {
        file = openSync(path, 'r');
        const from = Math.max(log.end, size - MOST), bytes = Buffer.alloc(size - from);
        // The first line can be cut off, the last one still being written.
        const end = bytes.subarray(0, readSync(file, bytes, 0, bytes.length, from)).lastIndexOf(10) + 1;
        for (const line of bytes.toString('utf8', 0, end).split('\n')) note(log.workers, line);
        log.end = from + end;
      }
    }
  } catch { /* Not there, or not to be read just now. */ }
  finally { if (file !== undefined) closeSync(file); }
  return log?.workers ?? new Map();
}

// Ilson cuts a field at 120 characters and hides what looks like a secret. Neither leaves a name behind.
const bare = value => {
  const name = typeof value === 'string' && value.length < 120 ? win32.basename(value).trim() : '';
  return name && name !== '.' && name !== '..' && name.length <= 80 && !name.includes('[redacted]') && !/[\\/\p{Cc}\p{Cf}]/u.test(name) ? {name} : {};
};
function kindOf(row) {
  const what = KINDS.get(row.tool);
  if (what !== 'run') return {what, ...(what === 'read' || what === 'view' || what === 'edit' ? bare(row.path) : {})};
  // <server>/<tool> for an MCP tool, skills/<name> for a skill.
  const [group, tool] = typeof row.catalog === 'string' ? row.catalog.split('/') : [];
  if (tool) return group === 'skills' ? {what: 'skill', ...bare(tool)} : {what: 'tool', ...bare(group)};
  const {name} = bare(row.program ?? row.shell);
  return {what, ...(name && {name: basename(name, '.exe')})};
}

function note(workers, line) {
  let row;
  try { row = JSON.parse(line); } catch { return; }
  const at = Date.parse(row?.time);
  if (typeof row?.mark !== 'string' || !KINDS.has(row.tool) || !(at > 0)) return;
  // What a script called counts as what the worker does now, but only the script itself as a call of the worker.
  const calls = (workers.get(row.mark)?.calls ?? 0) + (row.fromScript === true ? 0 : 1);
  workers.set(row.mark, {mark: row.mark, at, calls, ...kindOf(row)});
}

export function ilsonActivity(marks, {home = process.env.ILSON_HOME || join(homedir(), '.ilson'), now = Date.now()} = {}) {
  const found = new Map(), next = new Map();
  for (const files of logs(home)) {
    // Within a log what stands later was done later, whatever its time says: the clock of a PC can be set back.
    const here = new Map();
    for (const path of files) {
      const workers = workersIn(path, now, next);
      for (const w of marks.flatMap(mark => workers.get(mark) ?? [])) here.set(w.mark, {...w, calls: w.calls + (here.get(w.mark)?.calls ?? 0)});
    }
    for (const w of here.values()) {
      const before = found.get(w.mark);
      found.set(w.mark, {...(before?.at > w.at ? before : w), calls: w.calls + (before?.calls ?? 0)});
    }
  }
  known = next;
  return [...found.values()].map(w => ({...w, calls: Math.max(1, w.calls)}));
}
