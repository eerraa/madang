// This PC settings (host/ui) in a browser with a Host that is only a small model: every request reads or changes it, and each answer can be
// held back, lost or refused. For the tests of the page alone (host-redraw-browser, host-change-browser). Nothing else is touched.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findBrowser, launchBrowser, openPage } from './console-browser.mjs';

// ---------- one PC with something on every tab ----------

const base = Date.now() - 3600e3, iso = m => new Date(base + m * 60e3).toISOString(), hex = c => c.repeat(64);
const agent = (id, name, host, extra) => ({ id, name, host, executable: `C:\\Tools\\${host}.exe`, home: '', args: [], models: [], model: '', effort: '', enabled: true, ...extra });
const worker = (n, dot, job, state, extra) => ({ id: 'dw' + String(n).padStart(24, '0'), alias: 'worker-' + n, dot, job, state, path: '/root/w_' + n, attention: null, attentionMessageId: null, activeOpId: 'op-' + n,
  model: { requested: 'gpt-x' }, effort: { requested: 'high' }, runtimeStatus: null, lastSeenAt: iso(n), createdAt: iso(1), retiredAt: null, retireReason: null, controlledBy: 'owner', room: { project: 'alpha', name: 'Room ' + job.split('/')[1] }, ...extra });
const key = (id, label, kind, state) => ({ id, label, kind, rooms: ['console/one'], bound: false, createdAt: iso(0), lastUsedAt: null, expiresAt: iso(90000), state });
const levels = ['low', 'medium', 'high'];
export const PC = () => structuredClone({
  base, rev: 7,
  status: {
    configured: true, online: true, name: 'Desk', origin: 'https://madang.example.invalid', hostId: 'h-desk', error: '', permission: 'ask-write', autoStart: false,
    pcWorkspace: true, discoverGit: false, canReset: true, localOperationsAvailable: true, dotStatusAvailable: true, dotWorkersAvailable: true, ownerPending: false, pendingOrigin: '', pairing: null, wizard: null,
    providers: [agent('codex', 'Codex', 'codex', { models: ['own-1'] }), agent('codex-2', 'Codex 2', 'codex', { home: 'C:\\Homes\\two', manualOnly: true, models: ['own-2'] }), agent('claude', 'Claude', 'claude')],
    roots: ['D:\\Projects\\alpha', 'D:\\Projects\\beta'], missing: [], partial: false, projects: 3, active: 0,
    requests: [{ id: 'rq1', section: 'roots', createdAt: base }, { id: 'rq2', section: 'policy', createdAt: base }],
    servers: [{ origin: 'https://old.example.invalid', kind: 'cloud' }], settingsPort: { port: 24024, active: 24024, attempted: 24024 }, hostControl: { stop: true, restart: true },
    programDir: 'C:\\Apps\\Madang', hostDataDir: 'C:\\Users\\fixture\\.madang\\host', defaultHomes: { codex: 'C:\\Users\\fixture\\.codex' }, providerLevels: { codex: levels, claude: levels },
  },
  memos: { dot1: 'work account' },
  sec: {
    locked: false, confirmPasskey: false,
    requests: [{ id: 'q1', name: 'iPhone Safari', code: '482913', createdAt: base, expiresAt: base + 72e5 }, { id: 'q2', name: 'Tablet', code: '111222', createdAt: base, expiresAt: base + 72e5 }],
    devices: [{ id: 'd1', name: 'Desk browser', access: 'approve', createdAt: base, lastUsed: base }, { id: 'd2', name: 'Old phone', access: 'read', createdAt: base, lastUsed: 0 }],
    connectors: [{ id: 'dot1', name: 'dot1' }, { id: 'dot2', name: 'dot2' }], passkeys: [{ id: 'k1', name: 'Phone key' }],
    events: [{ at: base, action: 'login', name: 'Desk browser' }],
  },
  // The time in which a new Dot may ask to be let in, who asks, and the name each request was let in under.
  door: { until: 0, requests: [], let: {} },
  dots: [{ label: 'dot1', connections: 1, subscriptions: 1, pending: 0, role: 'workers', roleRevision: hex('a'), dotLook: 'new' }, { label: 'dot2', connections: 1, subscriptions: 0, pending: 0, role: 'workers', roleRevision: hex('b'), dotLook: 'off' }],
  workers: [worker(1, 'dot1', 'console/one', 'busy', { attention: 'question', attentionMessageId: 'm7' }), worker(2, 'dot1', 'console/two', 'idle'), worker(3, 'dot1', 'console/two', 'idle'), worker(4, 'dot1', 'console/two', 'idle', { attention: 'uncertain' }),
    worker(5, 'dot2', 'console/one', 'idle'), worker(6, 'dot1', 'console/two', 'retired', { retiredAt: iso(6) }), worker(7, 'dot9', 'console/two', 'retired', { retiredAt: iso(7) })],
  lead: { enabled: false, revision: 'r1' },
  keys: [key('keyaaaa1', 'helper', 'agent', 'active'), key('keybbbb2', 'leader', 'lead', 'active'), key('keycccc3', 'gone', 'agent', 'revoked')],
  archive: { totalBytes: 5e6, softCapBytes: 4e8, capBytes: 5e8, keepDays: 30, prunedUnarchivedUpTo: 0, dueCount: 0, dueBytes: 0 },
  browsers: 3,
  skills: [{ host: 'codex', state: 'missing' }, { host: 'pi', state: 'missing' }, { host: 'claude', state: 'linked' }, { host: 'agy', state: 'update' }],
  models: { codex: ['auto-1', 'auto-2'], 'C:\\Homes\\two': ['auto-3'], claude: ['opus', 'sonnet'] },
  found: [agent('pi', 'Pi', 'pi')],
  checks: [{ name: '작업 공간', ok: true, message: '작업 공간을 사용할 수 있습니다.' }, { name: 'Codex', tool: true, ok: true, message: '실행 파일을 찾았습니다. 로그인은 첫 작업에서 확인됩니다.' }],
});

// ---------- in the page: its Host, and the hands of the owner ----------

function inPage(M) {
  if (location.protocol === 'about:') return;
  // The page's own clocks run only when asked to: nothing that is read by itself hides what a late answer does.
  const every = window.setInterval.bind(window), stop = window.clearInterval.bind(window), clocks = new Map(), now = Date.now.bind(Date);
  let clock = 1e6, ahead = 0;
  window.setInterval = (f, ms, ...a) => { if (ms !== 20000 && ms !== 1000) return every(f, ms, ...a); clocks.set(++clock, { ms, f }); return clock; };
  window.clearInterval = id => { if (!clocks.delete(id)) stop(id); };
  Date.now = () => now() + ahead;
  const clipboard = { writeText: async text => { H.copied = text; } };
  Object.defineProperty(navigator, 'clipboard', { value: clipboard });
  Object.defineProperty(document, 'visibilityState', { get: () => 'visible' });
  document.hasFocus = () => true;
  location.hash = '#local=' + 't'.repeat(43);

  const st = M.status, sec = M.sec, no = (error, kind, more) => { throw Object.assign(Error(error), { error, kind, ...more }); };
  const take = (list, id) => { const i = list.findIndex(x => (x.id ?? x.label) === id); return i < 0 ? no('gone', 'stale') : list.splice(i, 1)[0]; };
  // Every request that names a server names this one.
  const here = b => { if (b.origin !== st.origin) no('서버 설정이 바뀌었습니다. 화면을 새로 고친 뒤 다시 시도하세요.', 'changed'); };
  const mark = () => JSON.stringify([M.dots, sec.locked]), rowOf = b => { here(b); const d = M.dots.find(d => d.label === b.label); if (d?.roleRevision !== b.roleRevision) no('stale', 'stale'); return d; };
  const accepts = () => { const left = Math.max(0, M.door.until - Date.now()); return { left, requests: left ? M.door.requests : [] }; };
  const DOORS = {
    accept() { M.door.until = Date.now() + 3e5; return { free: ['dot1', 'dot2', 'dot3', 'dot4', 'dot5'].filter(l => !M.dots.some(d => d.label === l)) }; },
    'accept-close'() { M.door.until = 0; M.door.requests = []; },
    'accept-status'(b) { const label = M.door.let[b.request], d = M.dots.find(d => d.label === label); return label && { dot: { label, connected: d?.connections === 1, subscribed: d?.subscriptions === 1 } }; },
  };
  const SECURITY = {
    approve(b) {
      if (!b.dot) { const { id, name } = take(sec.requests, b.id); sec.devices.push({ id, name, access: b.access, createdAt: Date.now(), lastUsed: 0 }); return; }
      if (!accepts().left) no('연결 요청을 다시 확인하세요.');
      if (M.dots.some(d => d.label === b.dot)) no('그 사이 다른 연결이 이 이름을 썼습니다. 다른 이름을 고르세요.', 'taken');
      take(M.door.requests, b.id);
      Object.assign(M.door, { until: 0, requests: [], let: { ...M.door.let, [b.id]: b.dot } });
      M.dots.push({ label: b.dot, connections: 0, subscriptions: 0, pending: 1, roleRevision: 'd'.repeat(64) });
    },
    deny: b => take(M.door.requests.some(q => q.id === b.id) ? M.door.requests : sec.requests, b.id),
    remove: b => take(sec.devices, b.id),
    lock() { sec.locked = true; },
    unlock() { sec.locked = false; },
    recover() { sec.devices = []; sec.passkeys = []; },
  };
  const ended = those => { for (const w of M.workers) if (w.state !== 'retired' && those(w)) Object.assign(w, { state: 'retired', attention: null, activeOpId: null, ends: undefined, retiredAt: new Date(M.base).toISOString() }); };
  const OPS = {
    status: () => ({ ...st, revision: String(M.rev), dotMemos: M.memos, dotCounts: { mark: mark(), checkedAt: new Date().toISOString(), enabled: M.dots.filter(d => d.role === 'workers').length, connected: M.dots.length } }),
    save({ revision, ...values }) { if (revision !== String(M.rev)) no('다른 화면이나 창에서 설정이 바뀌었습니다. 바뀐 내용을 확인한 뒤 다시 저장하세요.', 'settings_changed'); Object.assign(st, values); M.rev++; return { ok: true, consoleUrl: st.origin + '/console' }; },
    security(b) {
      if (b.action && b.action !== 'accept-status') here(b);
      if (DOORS[b.action]) { const more = DOORS[b.action](b); return { ok: true, locked: sec.locked, accept: accepts(), ...more }; }
      if (b.action) { SECURITY[b.action](b); sec.events.unshift({ at: Date.now(), action: b.action, name: '' }); }
      return { ok: true, ...sec, accept: accepts() };
    },
    // While the server is locked it says so, and that no Dot is connected.
    'dot-status': () => ({ origin: st.origin, mark: mark(), ...(sec.locked && { locked: true }), dots: M.dots.map(d => sec.locked ? { ...d, connections: 0, subscriptions: 0, pending: 0, role: undefined } : d) }),
    'dot-role'(b) { const d = rowOf(b); Object.assign(d, { role: b.role, roleRevision: 'c'.repeat(64) }); if (b.role === 'off') ended(w => w.dot === b.label); return { origin: st.origin, label: b.label, role: d.role, roleRevision: d.roleRevision }; },
    'dot-look'(b) { here(b); const d = M.dots.find(d => d.label === b.dot); if (b.look) d.dotLook = b.look; return { ok: true, dot: b.dot, look: d.dotLook }; },
    'dot-disconnect'(b) { rowOf(b); take(M.dots, b.label); sec.connectors = sec.connectors.filter(c => c.id !== b.label); ended(w => w.dot === b.label); return { origin: st.origin, label: b.label, disconnected: true }; },
    'dot-revoke-all'(b) { here(b); M.dots = []; ended(() => true); sec.connectors = []; return { ok: true, cloudRevoked: true }; },
    'dot-memo'(b) {
      here(b);
      const { [b.label]: is = '', ...rest } = M.memos;
      if (is !== b.was && is !== b.memo) return { memos: M.memos, changed: true };
      return { memos: M.memos = b.memo ? { ...rest, [b.label]: b.memo } : rest };
    },
    'dot-workers': () => ({ ok: true, origin: st.origin, workers: M.workers }),
    'dot-worker-check'(b) { here(b); return { ok: true, origin: st.origin, workers: M.workers.filter(w => w.id === b.worker) }; },
    'dot-worker-retire'(b) {
      here(b);
      const all = M.workers.filter(w => w.state !== 'retired' && (b.all ? w.job === b.job && w.dot === b.dot : w.id === b.worker));
      if (!b.all && all.some(w => w.state !== b.expectedState || (w.ends?.mark || '') !== b.expectedEnds)) return { ok: false, error: 'worker_changed' };
      ended(w => all.includes(w));
      return { ok: true, origin: st.origin, workers: all };
    },
    'lead-policy'(b) { here(b); if (b.revision !== undefined) { if (b.revision !== M.lead.revision) no('stale', 'stale'); M.lead = { enabled: b.enabled, revision: M.lead.revision + 'x' }; } return { origin: st.origin, ...M.lead }; },
    'keys-list'(b) { here(b); return { ok: true, keys: M.keys }; },
    'key-revoke'(b) { here(b); M.keys.find(k => k.id === b.keyId).state = 'revoked'; return { ok: true, keyId: b.keyId, revoked: true }; },
    'label-release'(b) { here(b); return { ok: true, label: b.label, released: true }; },
    'archive-status'(b) { here(b); return { ok: true, status: M.archive }; },
    browsers(b) { if (b.forget) M.browsers = 0; return { count: M.browsers, days: 30 }; },
    'settings-port'(b) { return st.settingsPort = { ...st.settingsPort, port: b.port }; },
    'local-port'() { Object.assign(st, { origin: 'http://localhost:25121', error: '', errorKind: '', online: true }); return { origin: st.origin }; },
    dismiss(b) { take(st.requests, b.id); return { ok: true }; },
    skills: () => ({ skills: M.skills }),
    'skill-install'(b) { for (const s of M.skills) if (s.host === b.host || b.host === 'codex' && s.host === 'pi') s.state = 'installed'; return { skills: M.skills }; },
    'skill-copy': b => OPS['skill-install'](b),
    models: ({ provider: p }) => ({ discovered: true, modelEfforts: {}, efforts: ['low', 'high'], defaultModel: '', models: M.models[p.home || p.host] || [] }),
    login: () => ({ message: '로그인 창을 열었습니다.' }),
    detect: () => ({ providers: M.found }),
    folder: b => ({ path: b.path }),
    check: () => ({ checks: M.checks }),
    host({ action, active = 0, busy = false }) {
      if (st.active > active) no('실행 중인 작업이 있습니다.', undefined, { reason: 'active', active: st.active });
      if (M.busy && !busy) no('다른 설정 작업이 진행 중입니다.', undefined, { reason: 'busy' });
      return { [action === 'stop' ? 'stopping' : 'restarting']: true };
    },
    'ilson-connect': () => ({ found: true }),
    instructions: () => ({ texts: { 'dot/START.md': 'How a Dot works', 'dot/SUBSCRIBE.md': 'Subscribe' } }),
    'owner-status'() { return { configured: !st.ownerPending, locked: false }; },
    draft: () => ({ ok: true }),
    exchange: () => ({ session: 's'.repeat(43) }),
    remember: () => ({}),
  };

  const held = [], real = window.fetch.bind(window), turn = (ms = 0) => new Promise(done => setTimeout(done, ms)), routes = new Map();
  let hold = [], open = 0;
  const kept = () => new Promise(go => held.push(go)), json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  // Carried out at once, as it would be, whenever the page gets to know of it.
  const carryOut = (op, body) => {
    try { return json(OPS[op] ? OPS[op](body) : no('The Host of this test does not know ' + op)); } catch (e) { if (!e.error) throw e; return json(e, e.reason ? 409 : 400); }
  };
  window.fetch = async (url, init = {}) => {
    const op = /^\/local\/([a-z-]+)$/.exec(new URL(url, location.href).pathname)?.[1], body = init.body ? JSON.parse(init.body) : {};
    if (!op) return real(url, init);
    H.sent[op] = (H.sent[op] || 0) + 1;
    H.asked.push({ op, body });
    open++;
    try {
      const other = routes.get(op);
      if (other) return await other(body, () => carryOut(op, body), init.signal);
      const r = carryOut(op, body);
      // Only a read is held: what a change was sent with says so.
      if (hold.includes(op) && !['action', 'forget', 'enabled'].some(k => k in body)) { hold = hold.filter(x => x !== op); await kept(); } else await null;
      return r;
    } finally { open--; }
  };
  const H = window.__h = {
    M, sent: {}, asked: [], copied: '', turn, json,
    /** Holds the next answer to each of these. */
    hold(...ops) { hold = ops; },
    held: () => held.length,
    async go() { hold = []; for (const go of held.splice(0)) go(); await H.quiet(); },
    /** What the Host answers to op from now on: f(body, usual, signal). Without f as usual again. */
    route(op, f) { if (f) routes.set(op, f); else routes.delete(op); },
    /** Every answer to it is an error, and nothing is done. */
    fail(op, error = '다시 읽지 못했습니다.') { H.route(op, () => H.json({ error }, 400)); },
    /** The next one is carried out, and its answer never arrives. */
    lose(op) { H.route(op, (b, usual) => { H.route(op); usual(); throw TypeError('Failed to fetch'); }); },
    /** The next one is carried out, and its answer waits for go() or for what is given back here. */
    delay(op) {
      let mine;
      const gate = new Promise(go => { mine = go; });
      H.route(op, async (b, usual) => { H.route(op); const r = usual(); held.push(mine); await gate; return r; });
      return async () => { held.splice(held.indexOf(mine), 1); mine(); await turn(20); };
    },
    /** What was sent under this name, besides the reads by the same name. */
    changes: op => H.asked.filter(x => x.op === op && Object.keys(x.body).some(k => k !== 'origin') && x.body.action !== 'accept-status').map(x => x.body),
    /** Until nothing is under way but what is held. */
    async quiet() { for (let calm = 0; calm < 3;) { await turn(); calm = open === held.length && (open || !H.S?.op) ? calm + 1 : 0; } await turn(12); },
    async until(test, what = String(test)) { for (let i = 0; !test(); i++) { if (i > 400) no('Never came: ' + what); await turn(5); } },
    ahead(ms) { ahead += ms; },
    /** The looks the page takes by itself: at the status every 20 s, at the security and at the workers in between. */
    look() { for (const c of [...clocks.values()]) if (c.ms === 20000) c.f(); },
    tick(n) { for (let i = 0; i < n; i++) for (const c of [...clocks.values()]) if (c.ms === 1000) c.f(); },
    /** The model as it was, or as it is after news. */
    set(state) { for (const [k, v] of Object.entries(JSON.parse(state))) if (k !== 'status' && k !== 'sec') M[k] = v; else Object.assign(M[k], v); },
    async ready() { const { S, page } = await import('/core/store.js'); Object.assign(H, { S, page }); await H.quiet(); },
    show(tab) { H.page.showTab(tab); },
    no,
  };

  const $ = s => document.querySelector(s), q = s => $(s) || no('Nothing on the page is ' + s);
  Object.assign(H, {
    $, q, text: s => $(s)?.textContent.replace(/\s+/g, ' ').trim() ?? null,
    // As the owner can: not what is off, held or behind a question.
    async press(s) {
      const el = q(s), over = $('dialog[open]');
      if (!el.getClientRects().length || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[inert]') || over && !el.closest('dialog, #dot-menu')) no('Nobody can press ' + s);
      el.focus(); el.click(); await turn();
    },
    async type(s, v) { const el = q(s); el.focus(); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); await turn(); },
    // To the question that comes.
    async asks() { await H.until(() => $('dialog[open]'), 'a question'); return H.text('dialog[open]'); },
    async yes() { await H.asks(); await H.press('dialog[open] :is(#confirm-ok, #dw-retire-ok)'); await turn(5); },
  });
}

// ---------- the pages ----------

const executable = findBrowser();
const ui = join(import.meta.dirname, '..', 'host', 'ui'), shared = join(import.meta.dirname, '..', 'src', 'console');

/** more: what the test adds to the page, a function that gets window.__h. Without a browser the process ends here. */
export async function openPages(more = () => {}) {
  if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x'), lang = pathname === '/en' ? 'en' : 'ko', page = pathname === '/' || pathname === '/en';
    const file = page ? join(ui, 'index.html') : ['/start.js', '/language.js'].includes(pathname) ? join(shared, pathname + '.txt') : resolve(join(ui, pathname));
    if (!file.startsWith(page ? ui : file.endsWith('.txt') ? shared : ui) || !existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': (page ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript') + '; charset=utf-8' });
    res.end(page ? readFileSync(file, 'utf8').replace('<html lang="ko">', `<html lang="${lang}" data-system-language="${lang}" data-language="${lang}">`) : readFileSync(file));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const browser = await launchBrowser(executable);
  return {
    /** Runs fn in a page of its own. */
    async inside(lang, tab, model, fn, ...args) {
      const p = await openPage(browser.cdp);
      try {
        await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})(${JSON.stringify(model)}); if (window.__h) (${more})(window.__h); window.madangSection = ${JSON.stringify(tab)};` });
        await p.goto(`http://127.0.0.1:${server.address().port}/${lang === 'en' ? 'en' : ''}`);
        await p.waitFor(() => document.querySelector('#manage')?.offsetWidth > 0, null, { what: 'This PC settings' });
        await p.evaluate(() => window.__h.ready());
        const r = await p.evaluate(fn, args);
        assert.deepEqual(p.errors, []);
        return r;
      } finally { await p.close(); }
    },
    async close() {
      await browser.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
