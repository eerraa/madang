import { online as hostOnline } from './host';
import { dotReads } from '../dot/permission';
import type { Row } from '../mail/core';
import type { Page } from './context';
import { questions } from './inbox';

/** With one room open: its PC, its agents and what is asked there. */
export function roomContext(p: Page, job: string, c: Row) {
  const { rows, dots, hosts, profile, policy, session, approver, display } = p;
  const online = hostOnline(c.host_seen);
  const catalog = c.host_id ? hosts.catalog(String(c.host_id)) : null;
  const busy=rows(`SELECT a.agent_id,a.active_task_id,r.dot FROM dot_agents a JOIN dot_roots r USING(root_id)
    WHERE a.job=? AND a.state='busy' AND a.retired_at IS NULL`,job);
  const workerDots=new Map(busy.map(w=>[String(w.agent_id),String(w.dot)]));
  // What these are at may do more than this device hands out. So only one that may approve answers them.
  const approverOnly=new Set(busy.filter(w=>!approver && !dotReads(p,w.active_task_id)).map(w=>String(w.agent_id)));
  const open = new Map(questions(p, job).map(q => [q.id,q])), asking = new Set([...open.values()].filter(q => q.mail).map(q => q.replyTo));
  // Multiple resumable turns on a page often have the same profile.
  // Scope this lookup to one synchronous render after authentication.
  const bindings = new Map<string,ReturnType<typeof profile>>();
  const pageProfile = (label:string) => {
    if (!display) return profile(job,label);
    if (!bindings.has(label)) bindings.set(label,profile(job,label));
    return bindings.get(label);
  };
  const blocked = (id: string) => dots.includes(id) ? session.access === 'read' : !pageProfile(id);
  return { ...p, job, c, online, catalog, permission: policy.permission(job), blocked, workerDots, approverOnly, open, asking, pageProfile };
}
export type RoomPage = ReturnType<typeof roomContext>;
