import { Principal, RpcError, AgentKey, forbidden, Row } from './core';
import { SUPERSEDED, HISTORY_EXCLUDED, AGENT_CONTROL } from './evidence';
import { Actor, channel, CONTROL_PREFIX } from './channel';
import type { MailService } from '../mailbox';
import { DOT_AGENT_ID } from '../dot/workers.mts';
import {keyOf} from '../access/keys';
import { agentRow } from '../dot/agents';
import { cloudRevoked, savedRole } from '../dot/roles';

export const PUBLIC_JOB = "job NOT LIKE '~%'";
export function publicJob(job:string) {
  const kind = channel(job,false);
  return kind !== null && kind !== 'agent-control';
}
export function controlAccess(service: MailService, job:string, who:Actor, label:string, dot:string, binding:unknown) {
  if (channel(job,false)!=='agent-control' || who!=='dot') return null;
  const id=job.slice(CONTROL_PREFIX.length);
  const root=service.sql.exec("SELECT * FROM dot_roots WHERE root_id=? AND state='active'",id).toArray()[0];
  if (!root || threadAccess(service, root,dot,binding)) return null;
  if(label===dot)return root;
  const agent=agentRow(service, label);
  return agent && agent.root_id===root.root_id && agent.state!=='retired' && agent.kind==='worker' ? root : null;
}
// All the Dot itself ever gets: the controls of its workers. Its inbox, its pages and its webhook use this one predicate, so nothing else reaches it by any of them.
export const LIVE_CONTROL = `EXISTS(SELECT 1 FROM dot_operations o JOIN dot_roots s USING(root_id)
  JOIN dot_agents w ON w.agent_id=o.agent_id
  WHERE o.control_id=m.id
    AND m.job='${CONTROL_PREFIX}'||s.root_id
    AND m.to_=s.dot AND s.dot=? AND s.connection_id=? AND s.state='active' AND s.role_revision=?
    AND w.retired_at IS NULL AND o.outcome IN ('queued','claimed'))`;
export const NON_CONTROL = `m.${PUBLIC_JOB} AND NOT ${AGENT_CONTROL}`;

export function threadAccess(s: MailService, root: Row, dot: unknown, binding: unknown) {
  if (!binding || dot !== root.dot || binding !== root.connection_id) return forbidden('thread_connection_mismatch');
  const role = savedRole(s, String(root.dot));
  if (cloudRevoked(s) || !role || role.binding !== binding) return forbidden('thread_connection_mismatch');
  if (role.revision !== root.role_revision || role.role !== 'workers')
    return forbidden('thread_role_mismatch');
  return null;
}

// Cloud policy (P0): a Dot connection with role "off" keeps only events/subscribe, events/unsubscribe
// and the minimal mail_status({}). Every read, wait, send and webhook needs role "workers" on the
// connection that holds the role. The owner and local keys keep their room history.
export const DOT_ROLE_OFF = 'dot_role_off';
export const CLOUD_ROOM_VIEW = 'cloud_room_view_disabled';
// In place of the room in the status of a Dot that asked for one (rooms.ts).
export const ROOM_NOT_SHOWN = 'not shown to Dots';
export const CLOUD_ROOM_POST = 'cloud_room_post_disabled';
export const CLOUD_LABEL = 'cloud_label_forbidden';
// The Dot starts and continues workers and does nothing else: it is sent no work of its own, and it sends only the answers to a control.
export const DOT_TAKES_NO_WORK = 'dot_takes_no_work';
export const DOT_WAKES_ONLY = 'dot_wakes_only';
export function cloudRole(s: MailService, dot:string, binding:unknown): { error: RpcError } | null {
  const role=savedRole(s, dot);
  if (role && typeof binding==='string' && role.binding!==binding) return forbidden('Dot connection changed');
  return role?.role==='workers' && typeof binding==='string' ? null : forbidden(DOT_ROLE_OFF);
}
/** A cloud caller names only its own Dot label or an agentId of a worker (checked further by the worker rules). */
export function cloudLabel(dot:string, label:string): boolean {
  return label===dot || DOT_AGENT_ID.test(label);
}

/** The control an event is about. One sent again (dot/service.ts) has a number behind it. */
export const controlOf=(eventId:string)=>eventId.slice(4).split('_')[0];
export function deliverable(s: MailService, eventId:string, dot:string) {
  const role=savedRole(s, dot);
  if (!role || role.role!=='workers') return false;
  return !!s.sql.exec(`SELECT 1 FROM messages m WHERE m.id=? AND NOT ${HISTORY_EXCLUDED}
  AND m.to_=? AND NOT ${SUPERSEDED} AND ${LIVE_CONTROL}`,
  controlOf(eventId),dot,dot,role?.binding??'',role?.role==='workers'?role.revision:'').toArray().length;
}
/**
 * The key behind a local (agent key) or a scoped pc (lead key) caller; null for the root and cloud.
 * Error when that key is no longer live.
 */
export function callerKey(s: MailService, principal: Principal, keyId: string | undefined): { key: AgentKey | null } | { error: RpcError } {
  if (principal === 'local') {
    const key = keyOf(s, keyId, 'agent');
    return key ? { key } : forbidden('agent key revoked or expired');
  }
  if (principal === 'pc' && keyId) {
    const key = keyOf(s, keyId, 'lead');
    return key ? { key } : forbidden('lead key revoked or expired');
  }
  return { key: null };
}
