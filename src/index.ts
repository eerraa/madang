// Madang: a remote MCP server with OAuth for ChatGPT and a bearer key for the owner's PC.
// The MCP layer follows cloudflare/mcp (src/mcp-handler.ts, src/events/methods.ts): official SDK,
// a fresh server per request, one JSON response. Overview: README.md

import { ExternalTokenError, OAuthError, OAuthProvider, type OAuthProviderOptions } from '@cloudflare/workers-oauth-provider';
import { env as moduleEnv } from 'cloudflare:workers';
import { dotLabels } from './dot/labels.mts';
import { observeGrantChanges } from './dot/connections';
import type { Env } from './mailbox';
import { consoleRoute } from './console-route';
import { ORIGIN, RESOURCE, mailbox } from './mailbox-api';
import { mcpHandler } from './mcp/handler';
import { defaultHandler } from './oauth/consent';
import { CONNECTOR_LOCKED, grantError } from './oauth/grants';
import { safeEqual } from './mail/webhook';

export { Mailbox } from './mailbox';

const DAY_S = 86_400;

const providerOptions: OAuthProviderOptions<Env> = {
  apiRoute: '/mcp',
  apiHandler: mcpHandler as never,
  defaultHandler: defaultHandler as never,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  ...((moduleEnv as unknown as Env).DCR_ENABLED === '1' ? { clientRegistrationEndpoint: '/oauth/register' } : {}),
  scopesSupported: ['mail', 'offline_access'],
  requiredScopes: ['mail'],
  resourceMetadata: { resource: RESOURCE, authorization_servers: [ORIGIN] },
  clientIdMetadataDocumentEnabled: true,
  accessTokenTTL: 3600,
  refreshTokenTTL: 90 * DAY_S,
  refreshTokenIdleTTL: 14 * DAY_S,
  tokenExchangeCallback: async ({ props, env }) => {
    const error = await grantError(env, String(props?.dot), props?.dotVersion);
    // The OAuth library deletes grants on invalid_grant. A temporary PC lock
    // must block exchange and refresh without destroying the existing grant.
    if (error === CONNECTOR_LOCKED) throw new OAuthError('temporarily_unavailable', { statusCode: 503, description: error });
    if (error) throw new OAuthError('invalid_grant', { description: error });
  },
  resolveExternalToken: async ({ token, env, request }) => {
    const key = (env as Env).PC_KEY;
    if (key && key.length >= 32 && (await safeEqual(token, key))) return { props: { principal: 'pc' }, audience: RESOURCE };
    // Agent and lead keys (mdg_<id>_<secret>) are checked against the hash the PC registered. A lead key
    // acts as pc inside its rooms; the Durable Object reads its scope again on every call.
    if (token.startsWith('mdg_')) {
      const k = await mailbox(env as Env).verifyKey(token, request.headers.get('Madang-Session'));
      if (k && 'error' in k) throw new ExternalTokenError('invalid_token', { statusCode: 403, description: k.error });
      if (k) return { props: { principal: k.kind === 'lead' ? 'pc' : 'local', keyId: k.keyId }, audience: RESOURCE };
    }
    return null;
  },
};
const provider = new OAuthProvider<Env>(providerOptions);

// Apply changes on the first request in this isolate, even a discovery request.
// Only cache the configuration check. Grant versions can change on every revoke.
let appliedLabels: string | undefined;
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    let labels: string;
    try { labels = dotLabels(env.DOT_LABELS).join(','); }
    catch (error) { return new Response(String(error), { status: 503 }); }
    if (appliedLabels !== labels) {
      if ((await mailbox(env).configuredDots()).join(',') !== labels)
        return new Response('DOT_LABELS changed. Retry after the update.', { status: 503 });
      appliedLabels = labels;
    }
    if (env.CONSOLE_ENABLED === '1') {
      const response = await consoleRoute(request, env, ORIGIN);
      if (response) return response;
    }
    // Only consent and token endpoints create/renew/revoke provider grants.
    // Owner revocation in /mcp has already fenced the generation in the DO.
    // A fresh environment keeps provider helpers scoped to this request.
    const oauth = { ...env };
    if (request.method === 'POST' && new URL(request.url).pathname !== '/mcp')
      oauth.OAUTH_KV = observeGrantChanges(env.OAUTH_KV, mailbox(env));
    return provider.fetch(request, oauth, ctx);
  },
};
