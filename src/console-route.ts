import type { Env } from './mailbox';
import proof from './console/device-proof.js.txt';
import trust from './console/trust.js.txt';
import trustStyle from './console/trust.css.txt';
import navigation from './console/navigation.js.txt';
import navigationStyles from './console/navigation.css.txt';
import history from './console/history.js.txt';
import historyStyles from './console/history.css.txt';
import sessionStyles from './console/sessions.css.txt';
import html from './console/index.html.txt';
import start from './console/start.js.txt';
import language from './console/language.js.txt';
import errors from './console/errors.js.txt';
import css from './console/app.css.txt';
import permissions from './console/permissions.js.txt';
import permissionStyles from './console/permissions.css.txt';
import fleet from './console/fleet.js.txt';
import fleetStyles from './console/fleet.css.txt';
import qr from './console/qr.js.txt';
import page from './console/page.js.txt';
import app from './console/app.js.txt';
import appDom from './console/app/dom.js.txt';
import appWords from './console/app/words.js.txt';
import appNotice from './console/app/notice.js.txt';
import appHttp from './console/app/http.js.txt';
import appReader from './console/app/reader.js.txt';
import appAccess from './console/app/access.js.txt';
import appRecord from './console/app/record.js.txt';
import appPeople from './console/app/people.js.txt';
import appDrafts from './console/app/drafts.js.txt';
import appTimeline from './console/app/timeline.js.txt';
import appRecipients from './console/app/recipients.js.txt';
import appWorkers from './console/app/workers.js.txt';
import appTasks from './console/app/tasks.js.txt';
import appConversation from './console/app/conversation.js.txt';
import appFiles from './console/app/files.js.txt';
import appHandover from './console/app/handover.js.txt';
import appCompose from './console/app/compose.js.txt';
import appInbox from './console/app/inbox.js.txt';
import appParticipants from './console/app/participants.js.txt';
import appSecurity from './console/app/security.js.txt';
import appSignin from './console/app/signin.js.txt';
import fleetDom from './console/fleet/dom.js.txt';
import fleetWords from './console/fleet/words.js.txt';
import fleetRead from './console/fleet/read.js.txt';
import fleetPcs from './console/fleet/pcs.js.txt';
import fleetRoomlist from './console/fleet/roomlist.js.txt';
import fleetPicker from './console/fleet/picker.js.txt';
import fleetRun from './console/fleet/run.js.txt';
import fleetLink from './console/fleet/link.js.txt';
import fleetManage from './console/fleet/manage.js.txt';
import fleetClosed from './console/fleet/closed.js.txt';
import fleetRooms from './console/fleet/rooms.js.txt';
import fleetFolders from './console/fleet/folders.js.txt';
import fleetProjects from './console/fleet/projects.js.txt';
import fleetCards from './console/fleet/cards.js.txt';
import fleetOpenrooms from './console/fleet/openrooms.js.txt';
import fleetChooser from './console/fleet/chooser.js.txt';
import fleetChoices from './console/fleet/choices.js.txt';
import fleetPresets from './console/fleet/presets.js.txt';
import fleetPairing from './console/fleet/pairing.js.txt';
import fleetPhone from './console/fleet/phone.js.txt';
import passkey from './console/passkey.js.txt';
import { assemble, type Script } from './console-script.mts';

const parts: Record<string, string> = {
  page, app, fleet, permissions, history, navigation,
  'app/dom': appDom, 'app/words': appWords, 'app/notice': appNotice, 'app/http': appHttp,
  'app/reader': appReader, 'app/access': appAccess, 'app/record': appRecord, 'app/people': appPeople,
  'app/drafts': appDrafts, 'app/timeline': appTimeline, 'app/recipients': appRecipients, 'app/workers': appWorkers,
  'app/tasks': appTasks, 'app/conversation': appConversation, 'app/files': appFiles, 'app/handover': appHandover,
  'app/compose': appCompose, 'app/inbox': appInbox, 'app/participants': appParticipants, 'app/security': appSecurity,
  'app/signin': appSignin,
  'fleet/dom': fleetDom, 'fleet/words': fleetWords, 'fleet/read': fleetRead, 'fleet/pcs': fleetPcs,
  'fleet/roomlist': fleetRoomlist, 'fleet/picker': fleetPicker, 'fleet/run': fleetRun, 'fleet/link': fleetLink,
  'fleet/manage': fleetManage, 'fleet/closed': fleetClosed, 'fleet/rooms': fleetRooms, 'fleet/folders': fleetFolders,
  'fleet/projects': fleetProjects, 'fleet/cards': fleetCards, 'fleet/openrooms': fleetOpenrooms, 'fleet/chooser': fleetChooser,
  'fleet/choices': fleetChoices, 'fleet/presets': fleetPresets, 'fleet/pairing': fleetPairing, 'fleet/phone': fleetPhone,
};
const script = (name: Script) => assemble(name, part => {
  if (!(part in parts)) throw new Error('No script part ' + part);
  return parts[part];
});

const assets = new Map([
  ['/console', [html, 'text/html']],
  ['/console/', [html, 'text/html']],
  ['/console/start.js', [start, 'text/javascript']],
  ['/console/language.js', [language, 'text/javascript']],
  ['/console/errors.js', [errors, 'text/javascript']],
  ['/console/device-proof.js', [proof, 'text/javascript']],
  ['/console/trust.js', [trust, 'text/javascript']],
  ['/console/trust.css', [trustStyle, 'text/css']],
  ['/console/navigation.js', [script('navigation'), 'text/javascript']],
  ['/console/navigation.css', [navigationStyles, 'text/css']],
  ['/console/history.js', [script('history'), 'text/javascript']],
  ['/console/history.css', [historyStyles, 'text/css']],
  ['/console/sessions.css', [sessionStyles, 'text/css']],
  ['/console/app.css', [css, 'text/css']],
  ['/console/permissions.js', [script('permissions'), 'text/javascript']],
  ['/console/permissions.css', [permissionStyles, 'text/css']],
  ['/console/fleet.js', [script('fleet'), 'text/javascript']],
  ['/console/fleet.css', [fleetStyles, 'text/css']],
  ['/console/qr.js', [qr, 'text/javascript']],
  ['/console/app.js', [script('app'), 'text/javascript']],
  ['/console/passkey.js', [passkey, 'text/javascript']],
]);

// The page names each script and style with a hash of its text, so a browser keeps them until that text changes.
// The page itself is never kept. A deployment in progress can ask an older instance for a newer hash: that answer is
// not kept either.
let named: Promise<{ page: string; versions: Map<string, string> }> | undefined;
async function nameAssets() {
  const versions = new Map<string, string>();
  for (const [path, [text]] of assets) {
    if (text === html) continue;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    versions.set(path, [...new Uint8Array(digest, 0, 10)].map(byte => byte.toString(16).padStart(2, '0')).join(''));
  }
  const page = html.replace(/(src|href)="(\/console\/[^"?]+)"/g, (whole: string, name: string, path: string) =>
    versions.has(path) ? `${name}="${path}?v=${versions.get(path)}"` : whole);
  return { page, versions };
}

export async function consoleRoute(request: Request, env: Env, origin: string): Promise<Response | null> {
  const url = new URL(request.url);
  let path = url.pathname;
  if (path === '/' && request.headers.get('Accept')?.includes('text/html')) path = '/console';
  const page = assets.get(path);
  if (!page && !path.startsWith('/console/api/') && !path.startsWith('/device/v1/') && path !== '/console/admin')
    return null;
  if (url.origin !== origin) return new Response(null, { status: 403 });
  let response: Response;
  let caching = 'no-store';
  if (page && request.method === 'GET') {
    const { page: document, versions } = await (named ??= nameAssets());
    if (versions.has(path) && url.search === '?v=' + versions.get(path)) caching = 'public, max-age=31536000, immutable';
    let body = page[0];
    if (body === html) {
      const box = env.MAILBOX.get(env.MAILBOX.idFromName('main'));
      // Above the daily limit nobody answers here, but the page still opens and says so.
      body = await box.consoleProofRequired().catch(() => true) === false
        ? document.replace('data-device-proof="required"', 'data-device-proof="optional"') : document;
    }
    response = new Response(body, { headers: { 'Content-Type': page[1] + '; charset=utf-8' } });
  } else if (page || !['GET', 'POST'].includes(request.method)) {
    response = new Response(null, { status: 405 });
  } else {
    if (request.method === 'POST') {
      if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return new Response(null, { status: 415 });
      const reader = request.body?.getReader();
      if (!reader) return new Response(null, { status: 400 });
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if ((length += value.byteLength) > (path === '/device/v1/sync' ? 524288 : 65536)) {
          await reader.cancel();
          return new Response(null, { status: 413 });
        }
        chunks.push(value);
      }
      request = new Request(request.url, { method: 'POST', headers: request.headers, body: new Blob(chunks) });
    }
    const result = await env.MAILBOX.get(env.MAILBOX.idFromName('main')).fetch(request);
    if (result.webSocket) return result;
    response = new Response(result.body, result);
  }
  response.headers.set('Cache-Control', caching);
  response.headers.set(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  );
  response.headers.set('X-Content-Type-Options', 'nosniff');
  // WebKit sends Origin: null on same-origin POSTs from a no-referrer document.
  response.headers.set('Referrer-Policy', page?.[0] === html ? 'same-origin' : 'no-referrer');
  return response;
}
