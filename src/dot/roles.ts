import type {MailService} from '../mailbox';
import {EVENT,canonical,DotGrant,grantUnexpired,RoleRecord,DotIdentity} from '../mail/core';
import {trustLocked} from '../access/trust';

export function cloudRevoked(s: MailService): boolean {
  return s.get('cloud_revoked') === '1' || trustLocked(s.sql);
}

// A bounded record per label, bound to the actual approval.
export function connections(s: MailService, grants:DotGrant[]) {
  if(cloudRevoked(s))return [];
  return s.dots.flatMap(label=>{
    const active=grants.filter(g=>g.dot===label && g.version===s.versions.get(label) && grantUnexpired(g));
    if(active.length!==1 || active[0].pending)return [];
    const current=roleFor(s, active[0]);
    // Opaque per-approval random digest. Never include raw grant IDs or tokens.
    if (!current) return [];
    const activeSubscriptions = Number(s.sql.exec(`SELECT COUNT(*) AS n FROM subscriptions
      WHERE grant_id=? AND args=? AND event=? AND state='active' AND expires_at>?`,
      active[0].id, canonical({to:label}), EVENT, Date.now()).toArray()[0].n);
    return [{label,connectionId:active[0].binding,role:current.role,roleRevision:current.revision,activeSubscriptions}];
  });
}

export function savedRole(s: MailService, dot: string): RoleRecord | null {
  const value = s.get('dot-role:' + dot);
  return value ? JSON.parse(value) : null;
}

export function roleFor(s: MailService, identity: DotIdentity) {
  const stored = savedRole(s, identity.dot);
  return stored?.binding === identity.binding ? stored : null;
}
