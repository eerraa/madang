// The sign-in of a ChatGPT connector: what asks, the owner's decision, and the approval it leads to.
import {mailbox,ORIGIN} from '../mailbox-api';
import type {Env} from '../mailbox';
import {AuthorizationError,CimdFetchError,type OAuthHelpers} from '@cloudflare/workers-oauth-provider';
import {dotLabels,labelNames} from '../dot/labels.mts';
import {ownerGrants} from './grants';
import {esc,consentForm,closedPage,pageLang,PAGE_TEXT,type Lang,notice,page,waitPage,row,scopeList} from './page';
import {sha256Hex} from '../mail/webhook';

// Status questions per address in this minute. Kept in memory only: a question must not write to the store.
const asked = { minute: 0, by: new Map<string, number>() };

function mayAsk(ip: string): boolean {
  const minute = Math.floor(Date.now() / 60_000);
  if (asked.minute !== minute) { asked.minute = minute; asked.by.clear(); }
  const n = (asked.by.get(ip) ?? 0) + 1;
  asked.by.set(ip, n);
  return n <= 200;
}

function clientAllowed(domain: string | undefined, env: Env): boolean {
  if (!domain) return env.DCR_ENABLED === '1';
  const allowed = (env.ALLOWED_CLIENT_DOMAINS ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  const d = domain.toLowerCase();
  return allowed.some((a) => d === a || d.endsWith(`.${a}`));
}

/** What every step of one sign-in works with. */
interface Ask { request: Request; env: Env; box: ReturnType<typeof mailbox>; oauth: OAuthHelpers; labels: string[]; lang: Lang; text: (typeof PAGE_TEXT)[Lang]; ip: string }

// The first page: a wait for the owner's window on the PC, or the form with the password.
async function showConsent({ request, env, box, oauth, labels, lang, text, ip }: Ask): Promise<Response> {
  if (!(await box.authGate(ip, 'view', true))) return notice(lang, text.tooMany[0], text.tooMany[1], 429);
  const req = await oauth.parseAuthRequest(request);
  const d = await oauth.describeConsent(req);
  if (!clientAllowed(d.clientDomain, env)) return notice(lang, text.notAllowed[0], `${text.notAllowed[1]}<b>${esc(d.clientDomain ?? d.clientName)}</b>`, 403);
  const consent = await oauth.beginConsent(req);
  // Bind the provider-issued browser cookie and full validated request,
  // including client, redirect, PKCE challenge and resource. What reaches the
  // PC comes from that request; an unverified app name is marked as such.
  const pc = await box.rememberConsent(consent.handle, consent.headers.get('Set-Cookie')?.split(';')[0] ?? '',
    await sha256Hex(JSON.stringify(req)),
    { app: d.clientDomain ?? d.clientName, verified: !!d.clientDomain, to: d.redirectHost.slice(0, 80) }, d.scope);
  if (pc === 'full') return notice(lang, text.full[0], text.full[1], 429);
  if (pc === 'locked') return notice(lang, text.error, text.connectorLocked, 403);
  if (pc === 'closed') return closedPage(lang, new URL(request.url));
  if (typeof pc === 'object') return waitPage(lang, consent.handle, d.scope, pc.code, consent.headers);
  const info = `<dl class="req">` +
    row(text.client, `<b>${esc(d.clientName)}</b>` +
      (d.clientDomain ? ` <span class="sub">${esc(d.clientDomain)}</span>` : `<br><span class="tag">${text.selfRegistered}</span>`)) +
    row(text.tokenTo, `<b>${esc(d.redirectHost)}</b>` + (d.redirectIsLoopback ? `<br><span class="tag">${text.loopback}</span>` : '')) +
    row(text.scope, scopeList(lang, d.scope)) + `</dl>`;
  return page(lang, text.title, consentForm(lang, labels, consent.handle, d.scope, info), 200, consent.headers);
}

// The answer: allowed in the owner's window (decision "check"), or by the password on this page.
async function decideConsent({ request, box, oauth, labels, lang, text, ip }: Ask): Promise<Response> {
  const form = await request.formData();
  const handle = String(form.get('handle') ?? '');
  const scopes = form.getAll('scope').map(String);
  // A repeated form shows the scopes it posts again. The client and token
  // destination were shown on the first page and are not posted back as trusted data.
  const retryInfo = `<dl class="req">${row(text.scope, scopeList(lang, scopes))}</dl>`;
  const checking = form.get('decision') === 'check';
  if (form.get('decision') !== 'approve' && !checking) {
    const denied = await oauth.denyConsent(request, handle);
    await box.forgetConsent(handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const cookies = request.headers.get('Cookie') ?? '';
  let dot = String(form.get('dot') ?? ''), dotVersion: string | null | false;
  let approval: string | null = null, approvedBinding: string | undefined;
  if (checking) {
    const allowed = await box.finishConsent(handle, cookies, scopes);
    if (!allowed) return notice(lang, text.error, text.restart, 403);
    ({ dot, version: dotVersion, request: approval, binding: approvedBinding } = allowed);
    if ((await ownerGrants(oauth)).some((g) => g.dot === dot && g.version === dotVersion))
      return notice(lang, text.inUse[0], esc(text.inUse[1](dot)), 409);
  } else {
    if (!labels.includes(dot)) return notice(lang, text.invalidLabel[0], `${text.invalidLabel[1]}${esc(labelNames(labels))}`, 400);
    if (!(await box.authGate(ip, 'fail', false))) return notice(lang, text.locked[0], text.locked[1], 429);
    const pass = String(form.get('passphrase') ?? '');
    const checked = await box.checkOwner(ip, pass);
    if (checked === 'closed') return notice(lang, text.closed[0], text.restart, 403);
    if (checked === 'rate_limited') return notice(lang, text.locked[0], text.locked[1], 429);
    if (checked !== 'ok') {
      await box.authGate(ip, 'fail', true);
      return page(lang, text.title, consentForm(lang, labels, handle, scopes, retryInfo, text.wrongPassphrase, dot), 401);
    }
    dotVersion = await box.dotVersion(dot);
    if (dotVersion === false) return notice(lang, text.error, text.connectorLocked, 403);
    if (dotVersion === null) return notice(lang, text.labelsChanged[0], text.labelsChanged[1], 409);
    const grants = await ownerGrants(oauth);
    if (grants.some((g) => g.dot === dot && g.version === dotVersion)) {
      const free = labels.find((label) => !grants.some((g) => g.dot === label));
      return page(lang, text.inUse[0], consentForm(lang, labels, handle, scopes, retryInfo, text.inUse[1](dot, free), free ?? dot), 409);
    }
  }
  const approved = await oauth.approveConsent(request, handle, { scope: scopes });
  const roleBinding = approvedBinding ?? await sha256Hex(crypto.randomUUID());
  if (!(await box.reserveDot(dot, dotVersion, approval, roleBinding)))
    return notice(lang, text.reserved[0], esc(text.reserved[1](dot)), 409);
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: 'owner',
    metadata: { label: 'chatgpt', dot, dotVersion, roleBinding },
    // Different accounts can use the same client and resource.
    revokeExistingGrants: false,
    scope: approved.request.scope,
    props: { principal: 'cloud', dot, dotVersion, roleBinding },
  });
  await box.restoreCloud();
  approved.headers.set('Location', redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

export const defaultHandler = {
  async fetch(request: Request, env: Env & { OAUTH_PROVIDER: OAuthHelpers }) {
    const url = new URL(request.url);
    if (url.pathname === '/') return new Response('madang\n', { headers: { 'Content-Type': 'text/plain' } });
    const asking = url.pathname === '/authorize/status';
    if (url.pathname !== '/authorize' && !asking) return new Response('Not Found', { status: 404 });
    const site = request.headers.get('Sec-Fetch-Site');
    const foreign = request.headers.get('Origin') !== ORIGIN || (site && site !== 'same-origin');
    if (asking) {
      const reply = (state: string, status = 200) => Response.json({ state }, { status, headers: { 'Cache-Control': 'no-store' } });
      if (request.method !== 'POST' || foreign) return reply('expired', 403);
      if (!mayAsk(request.headers.get('CF-Connecting-IP') ?? 'local')) return reply('pending', 429);
      const handle = String((await request.formData()).get('handle') ?? '');
      return reply(await mailbox(env).consentState(handle, request.headers.get('Cookie') ?? ''));
    }
    const lang = pageLang(request);
    const text = PAGE_TEXT[lang];
    const ask: Ask = { request, env, box: mailbox(env), oauth: env.OAUTH_PROVIDER, labels: dotLabels(env.DOT_LABELS), lang, text,
      ip: request.headers.get('CF-Connecting-IP') ?? 'local' };
    try {
      if (request.method === 'GET') return await showConsent(ask);
      if (request.method === 'POST') return foreign ? notice(lang, text.error, text.restart, 403) : await decideConsent(ask);
      return new Response('Method Not Allowed', { status: 405 });
    } catch (error) {
      if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
      if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
        const message = error instanceof AuthorizationError
          ? `${text.invalidRequest}<code>${esc(String(error.description))}</code>` : text.unknownClient;
        return page(lang, text.error, `<h1>${text.error}</h1><p class="callout">${message}</p><p class="note">${text.restart}</p>`, 400);
      }
      throw error;
    }
  },
};
