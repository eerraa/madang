// The approvals ChatGPT holds, and whether one is still good.
import {mailbox} from '../mailbox-api';
import type {Env,DotConnection,DotGrant} from '../mailbox';
import type {OAuthHelpers} from '@cloudflare/workers-oauth-provider';
import {dotLabels} from '../dot/labels.mts';

// Check the same grant on code exchange, refresh and every authenticated MCP request.
export const CONNECTOR_LOCKED = 'Dot access is temporarily locked by the owner.';

export async function grantError(env: Env, dot: string, version: string | undefined, connection?: DotConnection): Promise<string | null> {
  const labels = dotLabels(env.DOT_LABELS);
  const current = await mailbox(env).dotVersion(dot, connection);
  if (current === false) return CONNECTOR_LOCKED;
  if (current !== null && current === version && labels.includes(dot)) return null;
  return `Dot grant no longer valid. Configured labels: ${labels.join(', ')}`;
}

// Full enumeration only for owner consent and bulk revocation.
// Before code exchange there is no expiresAt. Such a grant holds the label but is not connected yet.
export async function ownerGrants(helpers: OAuthHelpers, includeExpired = false): Promise<DotGrant[]> {
  const grants: DotGrant[] = [];
  let cursor: string | undefined;
  do {
    const page = await helpers.listUserGrants('owner', { cursor });
    for (const g of page.items) {
      if (includeExpired || g.expiresAt === undefined || g.expiresAt * 1000 > Date.now())
        grants.push({ id: g.id, dot: g.metadata.dot, version: g.metadata.dotVersion, binding: g.metadata.roleBinding, pending: g.expiresAt === undefined });
    }
    cursor = page.cursor;
  } while (cursor);
  return grants;
}

export async function revokeGrants(helpers: OAuthHelpers, dot?: string): Promise<number> {
  const grants = (await ownerGrants(helpers, true)).filter((g) => dot === undefined || g.dot === dot);
  for (const g of grants) await helpers.revokeGrant(g.id, 'owner');
  return grants.length;
}
