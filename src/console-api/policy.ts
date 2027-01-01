// Only the local dispatcher can propose an operation. Its host checks and
// immutable local plan remain authoritative even after the owner approves.
// 'full' only lets agents propose. Native tool use needs a permission
// of its own on the executing PC and a trusted approving browser.
export const MODES = ['read', 'ask-read', 'ask-write', 'develop', 'full', 'agent', 'access'] as const;
type Mode = (typeof MODES)[number];
export const nativeMode = (value: unknown): value is 'agent'|'access' => value === 'agent' || value === 'access';
export const isMode = (value: unknown): value is Mode => MODES.includes(value as Mode);
// The one permission of a PC, as its catalog gives it.
export const permissionOf = (catalog: { permission?: unknown } | null | undefined): Mode =>
  isMode(catalog?.permission) ? catalog.permission : 'read';
const lower = (a: Mode, b: Mode) => MODES[Math.min(MODES.indexOf(a), MODES.indexOf(b))];
// ask-read gates reads even when switching from the write-disabled read mode.
export const narrower = (before: Mode, next: Mode) =>
  before !== next && (next === 'ask-read' || MODES.indexOf(next) < MODES.indexOf(before));
type Ref = { job: string; id: string; digest: string };
type Proposal = Ref & { kind: 'push' | 'delete' | 'deploy' | 'edit' | 'tool'; summary: string };
type Hooks = {
  reconcile?(job:string, now:number):void;
  audit(action: string, data: Record<string, unknown>): void;
  isLive(job: string, id: string): boolean;
  enabled(job: string, target: string): boolean;
};

export class Problem extends Error {
  constructor(
    readonly status: number,
    text: string,
    readonly detail?: Record<string, string>,
  ) {
    super(text);
  }
}
export function check(value: unknown, text: string, status = 409): asserts value {
  if (!value) throw new Problem(status, text);
}

// Revoking a binding also removes the mode ceiling. Closing a room or
// withdrawing a turn must preserve that ceiling for any later resumption.
// A narrower permission and a security lock have different state filters.
type TaskScope =
  | { job: string; target: string | null }
  | { closed: string }
  | { instruction: string; started: boolean }
  | { id: SqlStorageValue };
export function cancelTasks(sql: SqlStorage, now: number, scope: TaskScope) {
  const binding = 'target' in scope;
  const [where, ...args] = binding
    ? scope.target === null ? ['job=?', scope.job] : ['job=? AND target=?', scope.job, scope.target]
    : 'closed' in scope ? ['job=?', scope.closed]
    : 'instruction' in scope ? ['instruction=?', scope.instruction] : ['id=?', scope.id];
  const started = 'instruction' in scope && !scope.started ? '' : ",'started'";
  sql.exec(`UPDATE console_tasks SET state='cancelled',updated=? WHERE ${where}
    AND state IN ('awaiting','queued','claimed','pc_wait','uncertain'${started})`, now, ...args);

  // Cancel outstanding grants even on a turn that has already finished.
  const ids = `SELECT id FROM console_tasks WHERE ${where}`;
  const grants = binding ? `job=? AND id IN (${ids})` : 'instruction' in scope ? `id IN (${ids})` : where;
  const keys = binding ? [scope.job, ...args] : args;
  sql.exec(`UPDATE console_approvals SET state='cancelled' WHERE state IN ('pending','approved') AND ${grants}`, ...keys);
  if (binding) sql.exec(`DELETE FROM console_modes WHERE ${grants}`, ...keys);
  if ('closed' in scope || binding && scope.target === null || 'instruction' in scope) {
    const table = 'instruction' in scope ? 'console_tasks' : 'messages';
    sql.exec(`UPDATE deliveries SET state='cancelled' WHERE state IN ('pending','pc_wait')
      AND event_id IN (SELECT 'evt_'||id FROM ${table} WHERE ${where})`, ...args);
  }
}

// A narrower permission ends what waits for the PC's agents in this room, and never leaves an old grant
// available after a later upgrade. Claimed tasks may already be at the PC. Refuse their start as well.
export function restrict(sql: SqlStorage, job: string, now: number) {
  sql.exec(`INSERT OR IGNORE INTO console_revoked_runs(id,at) SELECT t.id,? FROM console_tasks t
    JOIN console_modes m ON m.id=t.id AND m.job=t.job WHERE t.job=? AND m.mode IN ('agent','access')
    AND t.state IN ('started','uncertain') AND t.report IS NOT NULL`, now, job);
  // Uncertain accepts only a final report, not a start, proposal or progress update. No journaled start: cancel outright.
  sql.exec(`UPDATE console_tasks SET state=CASE WHEN report IS NULL THEN 'cancelled' ELSE 'uncertain' END,updated=?
    WHERE job=? AND state IN ('started','uncertain')
    AND id IN (SELECT id FROM console_modes WHERE job=? AND mode IN ('agent','access'))`, now, job, job);
  // The other rows there are those of Dot workers.
  sql.exec('DELETE FROM console_modes WHERE job=? AND id IN (SELECT id FROM console_tasks WHERE job=?)', job, job);
  sql.exec("UPDATE console_tasks SET state='cancelled',updated=? WHERE job=? AND state IN ('awaiting','queued','claimed')", now, job);
  sql.exec("UPDATE console_approvals SET state='cancelled' WHERE job=? AND state IN ('pending','approved')", job);
}

// Call mutating methods within the same transactionSync as task/room checks.
export function consolePolicy(sql: SqlStorage, hooks: Hooks) {
  const one = (q: string, ...args: SqlStorageValue[]) => sql.exec(q, ...args).toArray()[0];
  /** Of the PC that this room is on. null: a lead's room that is on none. */
  function permission(job: string): Mode | null {
    const at = one(`SELECT json_extract(h.catalog,'$.permission') AS permission
      FROM console_room_projects p CROSS JOIN console_hosts h USING(host_id) WHERE p.job=?`, job);
    return at ? permissionOf(at) : null;
  }
  const level = (job: string) => permission(job) ?? 'read';

  function mode(job: string, id: string): Mode {
    return (one('SELECT mode FROM console_modes WHERE id=? AND job=?', id, job)?.mode as Mode) ?? 'read';
  }
  // What a running task may still do: never more than it started with, nor than its PC allows by now.
  function held(job: string, id: string): Mode {
    const pinned = mode(job, id), current = level(job);
    return current === 'ask-read' && pinned !== current ? 'read' : lower(pinned, current);
  }
  function record(ref: Ref, kind: string, summary: string, automatic: boolean, expires: number) {
    const { id, job, digest } = ref;
    const state = automatic ? 'approved' : 'pending';
    const expiresAt = Math.min(Date.now() + 600_000, expires);
    sql.exec('INSERT INTO console_approvals(id,job,digest,kind,summary,state,expires) VALUES(?,?,?,?,?,?,?)', id, job, digest, kind, summary, state, expiresAt);
    hooks.audit('console-propose', { job, id, digest, kind, state, expiresAt });
    return { state, expiresAt };
  }
  /** source: the task whose conversation this one goes on with, or its own id. That session never gets more than it had. */
  function pin(ref: Ref, source: string, expires: number, readOnly: boolean) {
    const { job, id } = ref, current = level(job);
    const original = id === source ? current : mode(job, source);
    const pinned = readOnly ? 'read' : lower(current, original);
    if (pinned !== 'read') sql.exec('INSERT INTO console_modes(id,job,mode) VALUES(?,?,?)', id, job, pinned);
    if (current === 'ask-read' || original === 'ask-read') {
      sql.exec("UPDATE console_tasks SET state='awaiting' WHERE id=?", id);
      record(ref, 'read', '', false, expires);
    }
  }

  function cancel(id: string) {
    sql.exec("UPDATE console_approvals SET state='cancelled' WHERE id=? AND state IN ('pending','approved')", id);
  }
  function eligible(job: string, id: string, now: number, read: boolean) {
    const t = one('SELECT * FROM console_tasks WHERE job=? AND id=? AND expires>?', job, id, now);
    if (!t || !hooks.enabled(job, String(t.target)) || !hooks.isLive(job, id) || !hooks.isLive(job, String(t.instruction)))
      return null;
    if (read) return ['awaiting', 'queued', 'claimed'].includes(String(t.state)) ? t : null;
    return t.state === 'started' && held(job, id) !== 'read' ? t : null;
  }
  // Ends the requests that nothing can come of any more, and returns the others.
  function refresh(job: string, now: number) {
    const outstanding = sql.exec(`SELECT * FROM console_approvals WHERE job=? AND state IN ('pending','approved')`, job).toArray();
    const open: typeof outstanding = [];
    let tasksChanged = false;
    for (const a of outstanding) {
      const read = a.kind === 'read', expired = Number(a.expires) <= now;
      if (!expired && eligible(job, String(a.id), now, read)) {
        open.push(a);
        continue;
      }
      const state = expired ? 'expired' : 'cancelled';
      sql.exec('UPDATE console_approvals SET state=? WHERE id=? AND digest=?', state, a.id, a.digest);
      if (read && sql.exec("UPDATE console_tasks SET state=? WHERE id=? AND state IN ('awaiting','queued','claimed')", state, a.id).rowsWritten)
        tasksChanged = true;
    }
    if (tasksChanged) hooks.reconcile?.(job, now);
    return open;
  }
  const pending = (job: string) => refresh(job, Date.now()).filter(a => a.state === 'pending').length;
  function recent(job:string, read:(q:string,...args:SqlStorageValue[])=>Record<string,SqlStorageValue>[]) {
    return read(`SELECT a.id,a.digest,a.kind,CASE WHEN a.kind='read' THEN m.body ELSE a.summary END AS summary,
      t.target,a.state,a.expires AS expiresAt
      FROM console_approvals a JOIN console_tasks t ON t.id=a.id AND t.job=a.job
      JOIN messages m ON m.id=a.id AND m.job=a.job
      WHERE a.rowid IN (SELECT rowid FROM console_approvals INDEXED BY console_approval_queue WHERE job=? AND state IN ('pending','approved')
        UNION SELECT * FROM (SELECT rowid FROM console_approvals INDEXED BY console_approval_job WHERE job=? ORDER BY rowid DESC LIMIT 50))
      ORDER BY a.state IN ('pending','approved') DESC,a.rowid DESC`, job, job);
  }
  function lookup(ref: Ref) {
    const a = one('SELECT * FROM console_approvals WHERE job=? AND id=? AND digest=?', ref.job, ref.id, ref.digest);
    check(a, '승인 요청을 확인하세요.');
    return a;
  }
  function propose(plan: Proposal) {
    const { job, id, kind, summary } = plan, now = Date.now();
    const task = eligible(job, id, now, false);
    check(task, '작업을 실행할 수 없습니다.');
    const may = held(job, id);
    if (kind === 'tool') {
      check(may === 'agent', '실행기 승인 대상이 아닙니다.');
      refresh(job, now);
      const existing = one('SELECT * FROM console_approvals WHERE job=? AND id=? AND digest=?',job,id,plan.digest);
      if (existing) {
        check(existing.kind === kind && existing.summary === summary, '승인 요청이 변경되었습니다.');
        return { state: existing.state === 'consumed' ? 'cancelled' : existing.state, expiresAt: existing.expires };
      }
      check(!one("SELECT 1 FROM console_approvals WHERE id=? AND state IN ('pending','approved')",id),
        '진행 중인 승인을 먼저 확인하세요.');
      return record(plan, kind, summary, false, Number(task.expires));
    }
    check(!nativeMode(may), '이 작업은 실행기가 직접 처리합니다.');
    // A retry may observe the old plan but can never change it or extend its lifetime.
    if (one("SELECT 1 FROM console_approvals WHERE id=? AND kind<>'read'", id)) {
      refresh(job, now);
      const a = lookup(plan);
      check(a.kind === kind && a.summary === summary, '승인 요청이 변경되었습니다.');
      return { state: a.state === 'consumed' ? 'cancelled' : a.state, expiresAt: a.expires };
    }
    check(!one('SELECT 1 FROM console_approvals WHERE id=? AND digest=?', id, plan.digest), '승인 요청이 중복되었습니다.');
    return record(plan, kind, summary, may === 'full' || (may === 'develop' && kind === 'edit'), Number(task.expires));
  }
  function decide(ref: Ref & { decision: 'approve' | 'deny' }, actor: string) {
    refresh(ref.job, Date.now());
    const a = lookup(ref);
    check(a.state === 'pending', '이미 처리되었거나 만료된 승인 요청입니다.');
    const state = ref.decision === 'approve' ? 'approved' : 'denied';
    sql.exec('UPDATE console_approvals SET state=? WHERE id=? AND digest=?', state, ref.id, ref.digest);
    if (a.kind === 'read')
      sql.exec("UPDATE console_tasks SET state=? WHERE id=? AND state='awaiting'", state === 'approved' ? 'queued' : 'cancelled', ref.id);
    hooks.audit('console-approval', { ...ref, actor });
    return { state };
  }
  function used(ref: Ref) {
    // Even if the response gets lost the same grant cannot execute twice.
    sql.exec("UPDATE console_approvals SET state='consumed' WHERE id=? AND digest=?", ref.id, ref.digest);
    hooks.audit('console-consume', { ...ref });
  }
  function start(job: string, id: string, now: number) {
    const a = one("SELECT * FROM console_approvals WHERE id=? AND job=? AND kind='read'", id, job);
    if (!a && mode(job, id) !== 'ask-read' && level(job) !== 'ask-read') return;
    check(a?.state === 'approved' && Number(a.expires) > now, '실행 승인이 필요합니다.');
    used({ job, id, digest: String(a.digest) });
  }
  function consume(ref: Ref) {
    refresh(ref.job, Date.now());
    const a = lookup(ref);
    check(a.kind !== 'read', 'PC 실행 승인은 작업 시작 시 처리합니다.');
    if (a.state === 'approved') used(ref);
    return { state: a.state === 'consumed' ? 'cancelled' : a.state, expiresAt: a.expires };
  }
  return { permission, mode, pin, cancel, refresh, pending, recent, propose, decide, consume, start };
}
