// Opt-in Edge/Chrome check of what the two screens ask for while they are left open and nobody touches them, in a page
// whose clock runs fast: This PC settings (page → this PC's Madang) and the work console (page → server). A visible page
// keeps its pace and asks nothing twice, a hidden tab asks nothing at all, and a tab that is seen again asks at once.
// Every answer is synthetic: no Dot, server, network or setting of the user is touched. QUIET_TABLE=1 prints the counts.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launchBrowser, openPage } from './console-browser.mjs';
import { consoleFiles } from './console-source.mjs';

const target = resolve(process.argv[2] || resolve(import.meta.dirname, '..'));
const measureOnly = !!process.argv[2];
const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const base = mkdtempSync(join(tmpdir(), 'madang-quiet-'));
const ORIGIN = 'https://quiet.example.invalid', REV = 'a'.repeat(64);
const SPEED = 40, MINUTES = 5;

// SPEED times faster: Date.now and every timer of half a second or more. window.__see(false) hides the tab, true shows it.
const clock = `
  const t0 = Date.now(), now = Date.now.bind(Date);
  Date.now = () => t0 + (now() - t0) * ${SPEED};
  for (const f of ['setTimeout', 'setInterval']) { const real = window[f]; window[f] = (fn, ms, ...a) => real(fn, ms >= 500 ? ms / ${SPEED} : ms, ...a); }
  let seen = 'visible';
  Object.defineProperty(document, 'visibilityState', {get: () => seen});
  Object.defineProperty(document, 'hidden', {get: () => seen !== 'visible'});
  window.__see = v => { seen = v ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };
  window.__asked = [];`;
const settings = `${clock}
  window.__can = true;
  const real = window.fetch.bind(window), json = b => new Response(JSON.stringify(b), {headers: {'Content-Type': 'application/json'}});
  window.fetch = async (url, init) => {
    const op = String(url).match(/\\/local\\/([a-z-]+)$/)?.[1];
    if (!op) return real(url, init);
    window.__asked.push(op);
    if (op === 'dot-status') return json({origin: '${ORIGIN}', dots: [{label: 'dot1', connections: 1, subscriptions: 1, pending: 0, role: 'workers', roleRevision: '${REV}'}]});
    if (op === 'dot-workers') return json({ok: true, origin: '${ORIGIN}', workers: []});
    if (op === 'security') return json({locked: false, requests: [], devices: [{id: 'b1', name: 'Edge', access: 'approve'}], connectors: [], passkeys: [], events: []});
    const r = await real(url, init);
    if (op !== 'status') return r;
    return json({...await r.json(), online: true, dotStatusAvailable: true, dotWorkersAvailable: window.__can, localOperationsAvailable: true, canReset: true, origin: '${ORIGIN}',
      dotCounts: {connected: 1, enabled: 1, checkedAt: new Date(Date.now()).toISOString()}});
  };`;

const table = [];
const tally = list => Object.fromEntries([...new Set(list)].sort().map(k => [k, list.filter(x => x === k).length]));
// The requests of MINUTES page minutes, started once nothing is under way.
async function watch(p, screen, seen) {
  await p.evaluate(() => { window.__asked.length = 0; });
  await new Promise(r => setTimeout(r, MINUTES * 60e3 / SPEED));
  const got = tally(await p.evaluate(() => window.__asked));
  table.push([screen, seen, got]);
  return got;
}
// About every `sec` seconds: never more often, and at most a quarter less (each round trip delays the next one a little).
const pace = (got, op, sec) => { const most = MINUTES * 60 / sec; assert(got[op] <= most + 1 && got[op] >= Math.floor(most * 0.6), `${op} about every ${sec} s: ${got[op]} in ${MINUTES} min`); };
const only = (got, ...ops) => assert.deepEqual(Object.keys(got).filter(k => !ops.includes(k)), [], 'nothing else is asked for: ' + JSON.stringify(got));
const check = fn => { if (!measureOnly) fn(); };

// The two screens are watched at the same time, each in its own browser, started before the home folders are redirected.
const browser = await launchBrowser(executable), second = await launchBrowser(executable);
const JOB = 'console/web', session = { trusted: true };
const read = await consoleFiles(target);
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  const json = (status, data) => send(status, 'application/json', JSON.stringify(data));
  if (url.pathname === '/console') return send(200, 'text/html', read('index.html.txt'));
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(url.pathname);
  if (asset && existsSync(join(target, 'src/console', `${asset[1]}.${asset[2]}.txt`))) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(`${asset[1]}.${asset[2]}.txt`));
  const op = url.pathname.replace('/console/api/', '');
  if (!session.trusted && op !== 'auth/trust') return json(403, { error: 'device_pending' });
  if (op === 'auth/trust') return json(200, { ok: true, state: 'pending', code: '123456', expiresAt: 32503680000000 });
  if (op === 'session') return json(200, { csrf: 'csrf-token', trustEnabled: false });
  if (op === 'rooms') return json(200, { rooms: [{ job: JOB, hostId: 'desk', projectId: 'p1', questions: [] }] });
  if (op === 'room') return json(200, { job: JOB, revision: 1, hostId: 'desk', projectId: 'p1', targets: [], messages: [], participants: { engagedIds: [], dotWorkers: [], agents: [] },
    permission: 'full', approvals: [] });
  if (op === 'hosts') return json(200, { ok: true, hosts: [{ hostId: 'desk', name: 'Desk PC', online: true, permission: 'full', projects: [{ id: 'p1', name: 'Proj' }], providers: [] }], presets: [] });
  return json(404, { error: 'not_found' });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
try {
  Object.assign(process.env, { HOME: base, USERPROFILE: base, APPDATA: join(base, 'roaming'), LOCALAPPDATA: join(base, 'local'), MADANG_HOST_HOME: base });
  const { listen } = await import(pathToFileURL(join(target, 'host/main.mjs')));
  const watchSettings = async () => {
  const home = join(base, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'language.json'), '"en"');
  writeFileSync(join(home, 'host.json'), JSON.stringify({ origin: 'https://127.0.0.1:1', hostId: 'offline', name: 'Fixture', providers: [], roots: [] }));
  const host = await listen(home, () => {}, {ilsonApp: async () => ({found: false})});
  const p = await openPage(browser.cdp);
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: settings });
  await p.goto(host.link('home'));
  const tab = async t => { await p.click('#tab-' + t); await p.waitFor(t => document.querySelector('#tab-' + t).getAttribute('aria-selected') === 'true', t); await new Promise(r => setTimeout(r, 400)); };
  await p.waitFor(() => !document.querySelector('#manage').hidden, null, { what: 'settings' });
  await new Promise(r => setTimeout(r, 400));
  let got = await watch(p, 'settings: Overview', 'visible');
  check(() => { only(got, 'status', 'security'); pace(got, 'status', 20); pace(got, 'security', 60); });
  await tab('dots');
  got = await watch(p, 'settings: Dot', 'visible');
  check(() => { only(got, 'status', 'dot-workers'); pace(got, 'status', 20); pace(got, 'dot-workers', 60); });
  await p.evaluate(() => window.__see(false));
  await new Promise(r => setTimeout(r, 200));
  got = await watch(p, 'settings: Dot', 'hidden');
  check(() => assert.deepEqual(got, {}, 'a hidden settings tab asks nothing'));
  await p.evaluate(() => window.__see(true));
  await p.waitFor(() => window.__asked.includes('dot-workers'), null, { what: 'read again once seen' });
  if (!measureOnly) assert.equal(await p.evaluate(() => window.__asked.filter(x => x === 'dot-status').length), 1, 'the Dots too, once');
  if (!measureOnly) {
    // A server that could not be asked yet is said to be asked, and its workers show with the first answer.
    await p.evaluate(() => { window.__can = null; });
    await p.waitFor(() => !!document.querySelector('#dw-wait'), null, { what: 'ability not known' });
    await tab('home');
    await tab('dots');
    assert.equal(await p.evaluate(() => !!document.querySelector('#dw-wait')), true, 'asking');
    await p.evaluate(() => { window.__can = true; });
    await p.waitFor(() => !!document.querySelector('[data-crew="dot1"]') && !document.querySelector('#dw-wait'), null, { what: 'workers with the first answer' });
  }
  await tab('policy');
  got = await watch(p, 'settings: Permissions', 'visible');
  check(() => { only(got, 'status'); pace(got, 'status', 20); });
  await tab('security');
  got = await watch(p, 'settings: Security', 'visible');
  check(() => { only(got, 'status', 'security'); pace(got, 'security', 6); });
  await p.evaluate(() => window.__see(false));
  await new Promise(r => setTimeout(r, 200));
  got = await watch(p, 'settings: Security', 'hidden');
  check(() => assert.deepEqual(got, {}, 'a hidden security tab asks nothing'));
  assert.deepEqual(p.errors, []);
  await p.close();
  await host.stop();
  };

  const watchConsole = async () => {
  // ----- the work console -----
  const consoleClock = `${clock}
    { const real = window.fetch.bind(window); window.fetch = (input, init) => { const u = new URL(input.url || input, location.href);
      if (u.pathname.startsWith('/console/api/')) window.__asked.push(u.pathname.slice(13)); return real(input, init); }; }`;
  const url = `http://127.0.0.1:${server.address().port}/console`;
  const open = async at => { const c = await openPage(second.cdp, { locale: 'en-US' }); await c.send('Page.addScriptToEvaluateOnNewDocument', { source: consoleClock }); await c.goto(at); return c; };
  let c = await open(`${url}#/room/${JOB}`);
  await c.waitFor(() => window.__asked.includes('room') && !document.querySelector('#app').hidden, null, { what: 'console room' });
  await new Promise(r => setTimeout(r, 400));
  // While somebody uses the page it asks every 6 seconds, left alone less often, and at once when it is touched again.
  const touch = () => c.evaluate(() => { dispatchEvent(new PointerEvent('pointermove')); });
  await c.evaluate(() => { window.__using = setInterval(() => dispatchEvent(new PointerEvent('pointermove')), 600); });
  let got = await watch(c, 'console: a room, in use', 'visible');
  check(() => { only(got, 'rooms', 'room', 'hosts'); pace(got, 'rooms', 6); assert(Math.abs(got.rooms - got.room) <= 1); pace(got, 'hosts', 30); });
  if (!measureOnly) {
    await c.evaluate(() => clearInterval(window.__using));
    await new Promise(r => setTimeout(r, 60e3 / SPEED + 200));
    got = await watch(c, 'console: a room, nobody there', 'visible');
    pace(got, 'rooms', 15);
    await new Promise(r => setTimeout(r, 4.5 * 60e3 / SPEED));
    got = await watch(c, 'console: a room, left open', 'visible');
    pace(got, 'rooms', 60);
    await c.waitFor(() => { const n = window.__asked.length; return n !== window.__n && ((window.__n = n), window.__asked.at(-1) === 'room'); }, null, { what: 'an answer has just come' });
    await c.evaluate(() => { window.__asked.length = 0; });
    await touch();
    await new Promise(r => setTimeout(r, 150));
    assert(await c.evaluate(() => window.__asked.includes('room')), 'asked at once when touched');
  }
  // Console settings shows the PCs from the list this page has just read.
  if (!measureOnly) {
    const from = Date.now();
    await c.evaluate(() => { window.__asked.length = 0; document.querySelector('#nav-open').click(); });
    await c.waitFor(() => /1 PC · 1 online/.test(document.querySelector('#nav-settings')?.textContent || ''), null, { what: 'PCs in Console settings' });
    // The page's own look every 30 seconds may fall in between when this PC is slow.
    const own = Math.ceil((Date.now() - from) * SPEED / 30e3);
    assert((await c.evaluate(() => window.__asked)).filter(x => x === 'hosts').length <= own, 'not asked for a second time');
    await c.key('Escape');
  }
  await c.evaluate(() => window.__see(false));
  await new Promise(r => setTimeout(r, 200));
  got = await watch(c, 'console: a room', 'hidden');
  check(() => assert.deepEqual(got, {}, 'a hidden console asks nothing'));
  // Seen again: everything at once. Flipping away and back right after repeats the room, not the PC list.
  await c.evaluate(() => { window.__asked.length = 0; window.__see(true); });
  await c.waitFor(() => ['rooms', 'room', 'hosts'].every(x => window.__asked.includes(x)), null, { what: 'read again once seen' });
  await new Promise(r => setTimeout(r, 40));
  const flips = await c.evaluate(async () => { window.__asked.length = 0; for (let i = 0; i < 3; i++) { window.__see(false); window.__see(true); await new Promise(r => setTimeout(r, 15)); } return window.__asked.filter(x => x === 'hosts').length; });
  table.push(['console: 3 quick tab flips', 'both', { hosts: flips }]);
  check(() => assert(flips <= 1, 'quick flips do not repeat the PC list: ' + flips));
  assert.deepEqual(c.errors.filter(e => !/404/.test(e)), []);
  await c.close();

  // A browser waiting for its registration.
  session.trusted = false;
  c = await open(url);
  await c.waitFor(() => window.__asked.filter(x => x === 'auth/trust').length > 1, null, { what: 'waiting for registration' });
  got = await watch(c, 'console: waiting for registration', 'visible');
  check(() => { only(got, 'auth/trust'); pace(got, 'auth/trust', 3); });
  await c.evaluate(() => window.__see(false));
  await new Promise(r => setTimeout(r, 200));
  got = await watch(c, 'console: waiting for registration', 'hidden');
  check(() => assert.deepEqual(got, {}, 'a hidden registration screen asks nothing'));
  await c.evaluate(() => { window.__asked.length = 0; window.__see(true); });
  await c.waitFor(() => window.__asked.includes('auth/trust'), null, { what: 'asked at once when seen again' });
  await c.close();
  };
  const runs = await Promise.allSettled([watchSettings(), watchConsole()]);
  if (process.env.QUIET_TABLE) for (const [a, b, g] of table.sort((x, y) => x[0] < y[0] ? 1 : x[0] > y[0] ? -1 : 0)) console.log(`${a} | ${b} | ${JSON.stringify(g)} in ${MINUTES} min`);
  for (const r of runs) if (r.status === 'rejected') throw r.reason;
  console.log('PASS both screens at rest: steady pace while visible, nothing while hidden, at once when seen again');
} finally {
  await browser.close();
  await second.close();
  server.close();
  // A profile lock that outlives the browser on Windows must never mask a test error.
  try { rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
}
