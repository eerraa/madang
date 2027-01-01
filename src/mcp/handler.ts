// A request to /mcp: who sends it and how large it may be (cloudflare/mcp src/mcp-handler.ts). One protocol is spoken here.
import {ORIGIN,mailbox,type Json} from '../mailbox-api';
import type {Principal} from '../mailbox';
import {localhostAllowedHostnames,localhostAllowedOrigins,createMcpHandler,hostHeaderValidationResponse,originValidationResponse,readRequestBody} from '@modelcontextprotocol/server';
import {threadMark} from '../dot/activity.mts';
import {AgentResultInput} from './contracts';
import {createServer,toolResult,type Caller} from './server';
import {CONNECTOR_LOCKED,grantError} from '../oauth/grants';

const MAX_REQUEST = 64 * 1024;

const ALLOWED_HOSTNAMES = [...localhostAllowedHostnames(), new URL(ORIGIN).hostname];

const ALLOWED_ORIGIN_HOSTNAMES = [...localhostAllowedOrigins(), new URL(ORIGIN).hostname];

/** A Dot's report that does not fit the schema. The SDK would refuse it before the mail_send callback, and it could not be noted. */
function misshapenReport(body: unknown) {
  const { method, params } = (body ?? {}) as { method?: string; params?: { name?: string; arguments?: Json } };
  const report = params?.arguments?.agentResult;
  return method === 'tools/call' && params?.name === 'mail_send' && report != null && !AgentResultInput.safeParse(report).success;
}

function serve(request: Request, caller: Caller, body?: unknown) {
  return createMcpHandler(() => {
    const server = createServer(caller);
    if (caller.principal === 'cloud' && misshapenReport(body)) server.server.setRequestHandler('tools/call', async () => {
      await mailbox(caller.env).denyAgentReport();
      return toolResult({ error: { code: -32602, message: 'agent_report_invalid', data: { reason: 'invalid_schema' } } });
    });
    return server;
  }, { legacy: 'reject', maxSubscriptions: 0 }).fetch(request, body === undefined ? {} : { parsedBody: body });
}

export const mcpHandler = {
  async fetch(request: Request, env: Caller['env'], ctx: ExecutionContext & { props?: { principal?: Principal; keyId?: string; dot?: string; dotVersion?: string; roleBinding?: string }; auth?: { token?: string } }) {
    const rejected = hostHeaderValidationResponse(request, ALLOWED_HOSTNAMES) ?? originValidationResponse(request, ALLOWED_ORIGIN_HOSTNAMES);
    if (rejected) return rejected;
    const principal = ctx.props?.principal;
    if (principal !== 'pc' && principal !== 'cloud' && principal !== 'local') return new Response('Forbidden', { status: 403 });
    // Only the OAuth provider supplies these for a Dot.
    const { dot = '', dotVersion, roleBinding = '' } = ctx.props ?? {};
    // workers-oauth-provider tokens are userId:grantId:secret.
    const grantId = principal === 'cloud' ? (ctx.auth?.token?.split(':')[1] ?? '') : '';
    if (principal === 'cloud') {
      if (!grantId) return new Response('Forbidden', { status: 403 });
      const error = await grantError(env, dot, dotVersion, { dot, grantId, binding: roleBinding });
      if (error === CONNECTOR_LOCKED) return new Response(error, { status: 403 });
      // A connection that was ended: 401 makes ChatGPT renew its sign-in or ask for a new one, 403 would only fail.
      if (error) return new Response(error, { status: 401, headers: { 'Cache-Control': 'no-store',
        'WWW-Authenticate': `Bearer realm="OAuth", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", error="invalid_token"` } });
    }
    const caller: Caller = { principal, dot, roleBinding, grantId, keyId: principal === 'cloud' ? undefined : ctx.props?.keyId, env };

    if (request.method !== 'POST') return serve(request, caller);
    const read = await readRequestBody(request, MAX_REQUEST);
    if (read.tooLarge) return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }, { status: 413 });
    let body: unknown;
    try {
      body = JSON.parse(read.text ?? '');
    } catch {
      return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 });
    }
    if (principal === 'cloud') caller.thread = await threadMark(body);
    return serve(request, caller, body);
  },
};
