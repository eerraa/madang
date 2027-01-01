import { check, nativeMode, type consolePolicy } from './policy';
import { CLI_ROOM, inView, type consoleHosts } from './host';
import { supportsEffort } from './model-choice';
import { DAY } from '../mail/core';

// A room of the owner that takes work: open, on a PC that is still there. A lead's room needs no PC.
export const openRoom = (sql: SqlStorage, job: string) =>
  sql.exec(`SELECT c.*,p.host_id,p.project_id,f.folder,p.active,e.name AS room_name,h.hash AS host_hash,h.seen AS host_seen
    FROM console_rooms c JOIN rooms r USING(job) LEFT JOIN console_extra_rooms e ON e.job=c.job
    LEFT JOIN console_projects p ON p.job=COALESCE(e.default_job,c.job)
    LEFT JOIN console_project_paths f ON f.job=p.job
    LEFT JOIN console_hosts h ON h.host_id=p.host_id
    WHERE c.job=? AND r.state='open'
      AND (c.${CLI_ROOM} OR (${inView('p.active','p.job')} AND h.hash IS NOT NULL))`, job).toArray()[0];
// An agent of the owner's PC in this room, as long as its connection holds.
// off: also when the owner has switched this agent off on the PC, for what it had begun before.
export const pcProfile = (sql: SqlStorage, job: string, id: string, off = false) =>
  sql.exec(`SELECT p.*,b.provider_id FROM console_profiles p JOIN agent_keys k ON k.id=p.key_id
    JOIN console_bindings b ON b.job=p.job AND b.label=p.label
    WHERE p.job=? AND p.label=? AND (b.enabled=1 OR ?)
      AND k.revoked_at IS NULL AND k.expires_at>? AND k.label=p.label AND k.rooms=?`,
    job, id, Number(off), Date.now(), JSON.stringify([job])).toArray()[0];
// Queues one turn of such an agent for its mail `id`: the model it runs with and the permission it is held to. base: the turn whose
// model it keeps unless one is chosen. source: the task whose permission it must still have. Call it in the mail's transaction.
export function startTurn(sql: SqlStorage, policy: Pick<ReturnType<typeof consolePolicy>,'permission'|'mode'|'pin'>,
  catalog: ReturnType<ReturnType<typeof consoleHosts>['catalog']>, t: { job: string; to: string; id: string; digest: string; instruction: string;
    now: number; expires: number; providerId: SqlStorageValue; choice?: { model: string; effort: string }; base: string | null; source: string | null;
    resume?: boolean; readOnly: boolean }) {
  sql.exec('INSERT INTO console_tasks(id,job,target,instruction,state,updated,expires) VALUES(?,?,?,?,?,?,?)',
    t.id, t.job, t.to, t.instruction, 'queued', t.now, t.expires);
  const provider = catalog?.providers.find(v => v.id === t.providerId);
  check(provider?.available, 'PC 도구를 확인하세요.');
  const inherited = t.base && sql.exec('SELECT model,effort FROM console_turns WHERE id=?', t.base).toArray()[0];
  const model = t.choice ? t.choice.model || provider.model : inherited ? String(inherited.model) : provider.model;
  const fallback = supportsEffort(provider, model, provider.effort) ? provider.effort : '';
  const effort = t.choice ? t.choice.effort || fallback : inherited ? String(inherited.effort) : fallback;
  check(supportsEffort(provider, model, effort), '이 모델이 지원하는 추론 수준을 선택하세요.', 400);
  sql.exec('INSERT INTO console_turns(id,model,effort,resume) VALUES(?,?,?,?)', t.id, model, effort, +!!t.resume);
  if (t.source) {
    const previous = policy.mode(t.job, t.source), next = t.readOnly ? 'read' : policy.permission(t.job) ?? 'read';
    if (nativeMode(previous) || nativeMode(next))
      check(previous === next, '실행 모드가 달라졌습니다. 새 대화를 시작하세요.');
  }
  policy.pin({ job: t.job, id: t.id, digest: t.digest }, t.source ?? t.id, t.expires, t.readOnly);
}
// Live mail.received subscriptions to a Dot. Exactly one makes it reachable, for mail and for Dot workers alike.
export function dotUnreachable(sql: SqlStorage, dots: readonly string[], dot: string) {
  const n = !dots.includes(dot) ? 0 : Number(sql.exec(
    "SELECT COUNT(*) n FROM subscriptions WHERE state='active' AND expires_at>? AND event='mail.received' AND args=?",
    Date.now(), JSON.stringify({ to: dot })).toArray()[0].n);
  return n === 0 ? 'not_subscribed' : n > 1 ? 'not_single' : null;
}
// When new work may go to a Dot from this room, and until when. The Console asks for what the owner sends, Madang for the parts
// of a lead (dot/team.ts).
export const dotStarts = (sql: SqlStorage, dots: readonly string[]) => ({
  refusal(job: string, dot: string | undefined): string | null {
    const bound = sql.exec(`SELECT r.state FROM console_rooms c JOIN rooms r USING(job)
      WHERE c.job=?`, job).toArray()[0];
    if (!bound) return 'room_unavailable';
    if (bound.state !== 'open') return 'room_closed';
    if (!openRoom(sql, job)) return 'room_unavailable';
    // An unknown worker or Dot is refused by the worker service itself.
    const reach = dot === undefined || !dots.includes(dot) ? null : dotUnreachable(sql, dots, dot);
    return reach && 'dot_' + reach;
  },
  deadline: () => Date.now() + DAY,
});
