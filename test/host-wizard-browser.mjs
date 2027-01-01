// First-run wizard and settings in a real headless browser, against a stub of the local Host API.
//   node test/host-wizard-browser.mjs
// Everything is disposable: a loopback server written here serves the real host/ui files and the real
// local.js, and answers /local/<op> from the handlers below; the browser uses a fresh temporary profile.
// No Madang Host, server, account, picker or user setting is touched. Skipped without Edge or Chrome.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pairErrors } from '../host/pairing.mjs';
import { findBrowser, launchBrowser, looking, openPage, press } from './console-browser.mjs';

const ui = join(import.meta.dirname, '..', 'host', 'ui');
const files = {
  '/setup.css': [join(ui, 'setup.css'), 'text/css'],
  '/local.js': [join(ui, 'local.js'), 'text/javascript'],
  '/errors.js': [join(ui, 'errors.js'), 'text/javascript'],
  '/start.js': [join(import.meta.dirname, '..', 'src', 'console', 'start.js.txt'), 'text/javascript'],
  '/language.js': [join(import.meta.dirname, '..', 'src', 'console', 'language.js.txt'), 'text/javascript'],
};
// The page's native ES modules (host/ui/shell.js and what it imports), served like host/main.mjs does.
const modules = ['shell.js', 'wizard.js', ...['core', 'tabs'].flatMap(d => readdirSync(join(ui, d)).filter(n => n.endsWith('.js')).map(n => `${d}/${n}`))];
for (const m of modules) files['/' + m] = [join(ui, m), 'text/javascript'];

// ---------- static checks ----------

const source = modules.map(m => readFileSync(join(ui, m), 'utf8')).join('\n');
// The global switch is gone.
assert.ok(!/userProviders: ?(?:true|false|d\.)/.test(source), 'no global own-settings switch');
// Only the project folder picker asks for several folders.
const browses = [...source.matchAll(/api\('browse', (\{[^}]*\})/g)].map(m => m[1]);
assert.deepEqual(browses.sort(), ["{kind: 'folder', multiple: true}", '{kind}']);
// The master password is typed in this page and goes to the Host alone.
assert.ok(source.includes("change(null, 'owner-setup', {body: {origin, ...typed}") && source.includes("api('owner-status', {origin})"), 'owner calls');
// Workspaces: the save payload carries both booleans.
assert.ok(source.includes('pcWorkspace: d.pcWorkspace, discoverGit: d.discoverGit'), 'workspace payload keys');
// Cloud sign-in opens a scripted popup and detaches its opener against reverse tabnabbing.
assert.ok(source.includes("window.open('', '_blank')") && source.includes('popup.opener = null'), 'cloud popup with detached opener');
assert.ok(source.includes("change(null, 'cloud-login', {body: popup && windowId ? {windowId} : {}"), 'cloud-login sends a windowId only with a popup');
assert.ok(source.includes("popup.location.replace('/cloud-login/' + windowId)"), 'popup navigates to the Host redirect');
// A plain static fallback page for the sign-in popup: combined KO/EN copy, no tokens, no login logic.
const cloudDone = readFileSync(join(ui, 'cloud-done.html'), 'utf8');
assert.ok(/<html lang="ko">/.test(cloudDone) && /src="\/cloud-done\.js"/.test(cloudDone), 'cloud-done.html shape');
assert.ok(/[가-힣]/.test(cloudDone) && /sign-in/i.test(cloudDone), 'cloud-done.html is bilingual');
assert.ok(!/token|oauth|code=/i.test(cloudDone), 'cloud-done.html carries no secrets');
console.log('ok static checks');

// The Host's pairing answers, word for word.
assert.deepEqual(Object.keys(pairErrors).sort(), ['expired', 'missing', 'stale', 'waiting']);
const executable = findBrowser();
if (!executable) { console.log('SKIP browser part: CONSOLE_BROWSER names no browser'); process.exit(0); }

// ---------- stub Host ----------

let lang = 'ko';
let handlers = {};
let stopped = false;   // like an app that is no longer running: no answer at all
const calls = [];
// Like the Host: its sentence, and the kind the page decides on.
class Refusal { constructor(error, kind) { this.error = error; this.kind = kind; } }
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET' && url.pathname === '/') {
    const html = readFileSync(join(ui, 'index.html'), 'utf8').replace('<html lang="ko">',
      `<html lang="${lang}" data-system-language="${lang}" data-language="${lang}">`);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(html);
  }
  if (req.method === 'GET' && files[url.pathname]) {
    const [file, type] = files[url.pathname];
    res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(readFileSync(file));
  }
  // local.js reads with GET (no body) and changes with POST.
  if ((req.method === 'POST' || req.method === 'GET') && url.pathname.startsWith('/local/')) {
    if (stopped) return req.socket.destroy();
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const op = url.pathname.slice(7);
    if (op === 'exchange') return send(200, { session: 's'.repeat(43) });
    if (req.headers.authorization !== 'Bearer ' + 's'.repeat(43)) return send(401, { error: 'no session' });
    const body = raw ? JSON.parse(raw) : undefined;
    calls.push({ op, body });
    try {
      const fn = handlers[op];
      return send(200, fn ? await fn(body) : {});
    } catch (e) {
      if (e instanceof Refusal) return send(400, { error: e.error, ...(e.kind ? { kind: e.kind } : {}) });
      return send(500, { error: String(e) });
    }
  }
  res.writeHead(404); res.end();
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + server.address().port;
const ticket = '#local=' + 't'.repeat(43);
const last = op => calls.filter(c => c.op === op).at(-1);
const count = op => calls.filter(c => c.op === op).length;

const fresh = extra => ({
  configured: false, name: '', origin: '', providers: [], roots: [], permission: 'read',
  autoStart: false, defaultHomes: { codex: 'C:\\Users\\fixture\\.codex' }, servers: [],
  // The workspace model: a folderless workspace and nested-Git discovery.
  pcWorkspace: true, discoverGit: false,
  providerLevels: { codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], claude: ['low', 'medium', 'high', 'xhigh', 'max'],
    agy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
  settingsPort: { port: 24024, active: 24024, attempted: 24024 },
  wizard: null, ...extra,
});
function common(status) {
  return {
    status: () => status(),
    draft: () => ({}),
    detect: () => ({ providers: [{ id: 'codex', name: 'Codex', host: 'codex', executable: 'C:\\Tools\\codex.exe', enabled: true }] }),
    models: () => ({ discovered: true, models: ['gpt-fixture'], modelEfforts: {}, efforts: ['low', 'high'], defaultModel: 'gpt-fixture' }),
    skills: () => ({ skills: [] }),
    check: () => ({ checks: [] }),
    folder: ({ path }) => ({ path }),
  };
}

// No horizontal page scroll and nothing in the listed boxes wider than its own box.
async function fits(p, selectors, what) {
  await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))));
  const bad = await p.evaluate(sels => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page ' + document.documentElement.scrollWidth);
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el || !el.offsetWidth) out.push(s + ' missing');
      else if (el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1) out.push(s + ' overflows');
    }
    return out;
  }, selectors);
  assert.deepEqual(bad, [], what);
}
const radio = (p, sel) => p.evaluate(s => { const el = document.querySelector(s); el.click(); return el.checked; }, sel);
const agent = (id, name = id) => ({ id, name, host: 'codex', executable: 'C:\\Tools\\codex.exe', home: '', args: [], models: [], enabled: true });

const browser = await launchBrowser(executable);
try {
  for (lang of process.argv[2] ? [process.argv[2]] : ['ko', 'en']) {
    const ko = lang === 'ko';

    // ---------- existing server: pairing confirmed by the server, then the rest of the wizard ----------
    {
      let status = fresh();
      handlers = common(() => status);
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => !document.querySelector('#wizard').hidden && document.querySelector('#pc-name'));
        // Once in many runs the page came up in the other language: say what it had to go by.
        const language = await p.evaluate(() => [document.documentElement.outerHTML.slice(0, 90), document.documentElement.lang, window.madangEnglish, !!window.madangWords]);
        assert.equal(language[2], !ko, JSON.stringify([language, p.errors]));
        await p.type('#pc-name', 'Desk');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('input[name="server-kind"][value="pair"]'));
        await radio(p, 'input[name="server-kind"][value="pair"]');
        await p.type('#pair-origin', 'srv.invalid');

        let code = 0;
        handlers.pair = () => ({ code: ['12345678', '87654321'][code++], hostId: 'h' + code });
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('.code-card #pair-confirm'));
        assert.deepEqual(last('pair').body, { origin: 'https://srv.invalid', name: 'Desk' });
        // The countdown starts from the code's 15 minutes.
        const left = await p.evaluate(() => document.querySelector('.code-card .code-left').textContent);
        assert.match(left, /^1[45]:\d\d (남음|left)$/, 'countdown starts near 15:00: ' + left);

        // Not approved on the server yet: a clear note, the code stays, and nothing is recorded.
        handlers['pair-confirm'] = () => { throw new Refusal(pairErrors.waiting, 'waiting'); };
        await p.click('#pair-confirm');
        await p.waitFor(() => document.querySelector('.code-card .pair-note[data-kind="unapproved"]'));
        assert.deepEqual(last('pair-confirm').body, { origin: 'https://srv.invalid', hostId: 'h1' });
        const unapproved = await p.evaluate(() => document.querySelector('.pair-note').innerText);
        assert.match(unapproved, ko ? /아직 승인되지 않았습니다/ : /Not approved yet/);
        assert.equal(/[가-힣]/.test(unapproved), ko);
        assert.ok(await p.evaluate(() => document.activeElement?.id === 'pair-confirm'));
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#wiz-msg').textContent.trim() && document.querySelector('.code-card'));
        assert.ok(!(await p.evaluate(() => document.querySelector('.ready'))), 'pressing the button alone approves nothing');
        assert.ok(!calls.some(c => c.op === 'draft' && c.body?.wizard?.pairApproved === true));

        // The server says the code ran out: the code goes, and the next step is a new code.
        handlers['pair-confirm'] = () => { throw new Refusal(pairErrors.expired, 'expired'); };
        await p.click('#pair-confirm');
        await p.waitFor(() => document.querySelector('.pair-note[data-kind="expired"]') && !document.querySelector('.code-card'));
        const expiredNote = await p.evaluate(() => document.querySelector('.pair-note').innerText);
        assert.match(expiredNote, ko ? /만료되었습니다/ : /expired/);
        assert.match(expiredNote, ko ? /15분 동안만/ : /works for 15 minutes/);
        assert.ok(await p.evaluate(() => document.querySelector('#pair-get').classList.contains('primary')));
        await p.resize(320, 800, true);
        await fits(p, ['#wiz-body', '.pair-note'], lang + ' expired note at 320px');
        await p.resize(1280, 900, false);

        // Drive the real interval of this new code, also observing when the page cancels it.
        await p.evaluate(() => {
          const every = window.setInterval, clear = window.clearInterval;
          window.setInterval = (tick, ms, ...args) => {
            if (ms !== 1000) return every(tick, ms, ...args);
            window.setInterval = every;
            const id = every(tick, ms, ...args);
            window.__expireTick = () => {
              const now = Date.now;
              try { Date.now = () => now() + 16 * 60_000; tick(...args); } finally { Date.now = now; }
            };
            window.clearInterval = n => {
              if (n === id) { window.__expireTick = null; window.clearInterval = clear; }
              return clear(n);
            };
            return id;
          };
        });
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('.code-card #pair-confirm') && !document.querySelector('.pair-note'));
        // The server approved the earlier code h1; the Host adopts it and answers with that PC ID.
        const approval = Promise.withResolvers();
        handlers['pair-confirm'] = () => approval.promise;
        try {
          await p.click('#pair-confirm');
          await p.waitFor(() => !document.querySelector('#working')?.hidden && document.querySelector('#pair-confirm')?.disabled);
          const during = await p.evaluate(() => {
            window.__expireTick();
            return document.querySelector('.code-card .code-left')?.textContent ?? null;
          });
          assert.equal(during, ko ? '서버에 확인하는 중…' : 'Checking with the server…', 'local expiry must not interrupt the pending confirmation');
        } finally { approval.resolve({ ok: true, origin: 'https://srv.invalid', hostId: 'h1' }); }
        await p.waitFor(() => document.querySelector('.ready') && !document.querySelector('.code-card'));
        assert.ok(await p.evaluate(() => window.__expireTick === null && !document.querySelector('.pair-note')), 'no expiry timer or note after the server confirmed');
        assert.deepEqual(last('pair-confirm').body, { origin: 'https://srv.invalid', hostId: 'h2' });
        await p.waitFor(() => true);
        const saved = calls.filter(c => c.op === 'draft' && c.body?.wizard?.pairApproved === true).at(-1)?.body.wizard;
        assert.equal(saved?.pairHostId, 'h1', 'the PC ID the server confirmed');
        assert.equal(saved?.origin, 'https://srv.invalid');
        assert.ok(!('userProviders' in saved.draft), 'the wizard draft has no userProviders');

        // Agents: no switch and no standalone ‘where your settings apply’ card; models and the settings
        // folder use single answers. The per-agent folder hint carries the one note that remains.
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('details.provider'));
        assert.ok(!(await p.evaluate(() => document.querySelector('#opt-user'))));
        assert.ok(!(await p.evaluate(() => document.querySelector('#pv-tool-settings'))), 'the standalone tool-settings card is gone');
        await p.waitFor(() => true);
        for (let i = 0; i < 50 && !count('models'); i++) await delay(50);
        assert.ok(count('models') > 0);
        assert.ok(calls.filter(c => c.op === 'models').every(c => !('userProviders' in c.body)), 'model lookup sends no userProviders');
        handlers.browse = () => ({ path: 'C:\\Profiles\\work', paths: ['C:\\Profiles\\work'] });
        const homeBrowse = await p.find(l => document.querySelector(`details.provider button[aria-label="${l}"]`),
          ko ? '설정 폴더 찾아보기' : 'Browse for settings folder');
        await p.click(homeBrowse);
        await p.waitFor(() => document.querySelector('details.provider [data-field="home"]').value === 'C:\\Profiles\\work');
        assert.deepEqual(last('browse').body, { kind: 'folder' }, 'the settings folder picker is single');
        // A chosen folder shows the plain note, with no MCP or isolation jargon.
        const homeHint = await p.evaluate(() => document.querySelector('details.provider [id$="-home-hint"]').innerText);
        assert.match(homeHint, ko ? /별도 환경/ : /separate environment/);
        assert.doesNotMatch(homeHint, /MCP/);
        assert.equal(/격리|isolated/i.test(homeHint), false, 'no isolation jargon in the folder hint');
        const argsHelp = await p.evaluate(() => document.querySelector('details.provider [id$="-args-hint"]').textContent);
        assert.match(argsHelp, /--config mcp_servers\.<name>\.enabled=false/);
        assert.equal(/[가-힣]/.test(argsHelp), ko);
        // The agent card and its folder hint fit a narrow screen.
        await p.resize(320, 800, true);
        await fits(p, ['#wiz-body', 'details.provider', 'details.provider [id$="-home-hint"]'], lang + ' agents at 320px');
        await p.resize(1280, 900, false);

        // Workspaces: the folderless workspace is on by default, nested-Git discovery is off, and the step
        // is titled Workspaces. Project folders still add several at once, report duplicates and accept a
        // single one.
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#root-add') && document.querySelector('#opt-pc-workspace'));
        assert.match(await p.evaluate(() => document.querySelector('#wiz-title').textContent), ko ? /작업 공간/ : /workspace/i);
        assert.ok(await p.evaluate(() => document.querySelector('#opt-pc-workspace').checked), 'No project on by default');
        assert.ok(await p.evaluate(() => !document.querySelector('#opt-discover-git').checked), 'nested-Git discovery off by default');
        const wsLabel = await p.evaluate(() => [...document.querySelector('[for="opt-pc-workspace"] .switch-title').childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim());
        assert.equal(wsLabel, ko ? '‘프로젝트 없음’ 사용' : 'Use ‘No project’', 'exact switch label');
        assert.match(await p.evaluate(() => document.querySelector('#ws-general').innerText), ko ? /폴더를 정하지 않고 시작합니다[\s\S]*별도의 빈 폴더/ : /Starts without choosing a folder[\s\S]*separate, empty folder/);
        // With no folder, the empty list says what holds, and goes on doing so when the switch is turned.
        const withoutFolder = () => p.evaluate(() => /폴더를 정하지 않아도|without choosing a folder/.test(document.querySelector('.roots .empty').innerText));
        assert.equal(await withoutFolder(), true);
        await radio(p, '#opt-pc-workspace');
        assert.equal(await withoutFolder(), false, 'the hint follows the switch');
        await radio(p, '#opt-pc-workspace');
        assert.equal(await withoutFolder(), true);
        handlers.browse = () => ({ paths: ['D:\\Work\\alpha', 'D:\\Work\\beta'], path: 'D:\\Work\\alpha' });
        await p.click('#root-add');
        await p.waitFor(() => document.querySelectorAll('.roots li:not(.empty)').length === 2);
        assert.deepEqual(last('browse').body, { kind: 'folder', multiple: true });
        await p.waitFor(t => document.querySelector('#toast').textContent.includes(t), ko ? '폴더 2개를 추가했습니다' : 'Added 2 folders');
        handlers.browse = () => ({ paths: ['D:\\Work\\ALPHA', 'D:\\Work\\gamma'], path: 'D:\\Work\\ALPHA' });
        await p.click('#root-add');
        await p.waitFor(() => document.querySelectorAll('.roots li:not(.empty)').length === 3);
        await p.waitFor(t => document.querySelector('#toast').textContent.includes(t), ko ? '1개는 이미 추가한 폴더입니다' : '1 folder was already added');
        handlers.browse = () => ({ paths: ['D:\\Work\\delta'], path: 'D:\\Work\\delta' });
        await p.click('#root-add');
        await p.waitFor(() => document.querySelectorAll('.roots li:not(.empty)').length === 4);
        handlers.browse = () => ({ paths: [], path: '' });
        await p.click('#root-add');
        await p.waitFor(() => document.querySelector('#working').hidden && !document.querySelector('#root-add').disabled);
        assert.equal(await p.evaluate(() => document.querySelectorAll('.roots li:not(.empty)').length), 4);
        // Turn nested-Git discovery on so the save payload is exercised.
        await radio(p, '#opt-discover-git');
        await p.resize(320, 800, true);
        await fits(p, ['#wiz-body', '.roots', '#ws-general'], lang + ' workspaces at 320px');
        await p.resize(1280, 900, false);

        // This PC's permission: one choice that starts at ‘Read only’, and nothing else on the step. What full access means for the folders
        // is said one step back.
        const reach = () => p.evaluate(() => document.querySelector('#roots-reach').innerText);
        assert.match(await reach(), ko ? /여기서 고른 폴더와 그 안만/ : /only the folders chosen here/);
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#permission'));
        assert.deepEqual(await p.evaluate(() => [document.querySelector('#permission input:checked').value, document.querySelectorAll('#wiz-body :is(input, select, textarea)').length]), ['read', 7]);
        for (const width of [390, 320]) {
          await p.resize(width, 800, true);
          await fits(p, ['#wiz-body', '#policy-panel', '#permission'], lang + ' permission at ' + width);
        }
        await p.resize(1280, 900, false);
        await p.click('#permission-access');
        await p.click('#wiz-back');
        await p.waitFor(() => document.querySelector('#roots-reach'));
        assert.match(await reach(), ko ? /어느 폴더든 열 수 있습니다/ : /can open any folder/);
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#permission-access:checked'), null, { what: 'the choice, after a look back' });

        // Review: no literal null, no retired setting, workspaces line present, then save.
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#wiz-body .summary'));
        const review = await p.evaluate(() => document.querySelector('#wiz-body').innerText);
        assert.ok(!/\bnull\b|undefined/.test(review), 'review text: ' + review);
        assert.ok(!/My tool settings|내 도구 설정/.test(review));
        assert.match(review, ko ? /작업 공간/ : /Workspaces/);
        assert.match(review, ko ? /이 PC 에이전트[\s\S]*이 PC 권한\s+전체 액세스/ : /This PC agents[\s\S]*This PC’s permission\s+Full access/);
        assert.ok(await p.evaluate(() => !!document.querySelector('#wiz-startup #opt-auto')), 'startup is on the review step');
        handlers.save = () => { status = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true }); return {}; };
        // Full access is asked about once, before it is saved. Whoever does not want it is back at the choice.
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#confirm')?.open);
        await p.click('#confirm-cancel');
        await p.waitFor(() => document.querySelector('#permission-access:checked'), null, { what: 'the choice again' });
        assert.equal(count('save'), 0);
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#wiz-body .summary'));
        await p.click('#wiz-next');
        await p.click('#confirm-ok');
        await p.waitFor(() => document.querySelector('.checks-block'));
        assert.equal(count('save'), 1);
        const body = last('save').body;
        assert.equal(body.origin, 'https://srv.invalid');
        assert.ok(!('userProviders' in body), 'the Host decides whose tool settings apply');
        assert.deepEqual(body.roots, ['D:\\Work\\alpha', 'D:\\Work\\beta', 'D:\\Work\\gamma', 'D:\\Work\\delta']);
        assert.equal(body.providers[0].home, 'C:\\Profiles\\work');
        assert.equal(body.pcWorkspace, true);
        assert.equal(body.discoverGit, true, 'the toggled-on discovery is saved');
        assert.equal(body.permission, 'access');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'pairing confirmed by the server, unapproved and expired notes, no global switch, multi-folder add, full access after a question, review');
      } finally { await p.close(); }
    }

    // ---------- new local server: no workspace, a permission of its own ----------
    {
      handlers = common(() => fresh({ name: 'Desk' }));
      handlers.local = () => ({ origin: 'http://127.0.0.1:9' });
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('input[name="server-kind"][value="local"]'));
        await radio(p, 'input[name="server-kind"][value="local"]');
        handlers['owner-setup'] = () => ({ configured: true, set: true });
        await p.click('#local-create');
        // The password is the next thing to type, and Enter sends it.
        await p.waitFor(() => document.activeElement?.id === 'owner-pw');
        await p.type('#owner-pw', 'only-for-this-fixture');
        await p.type('#owner-pw2', 'only-for-this-fixture');
        await p.click('#owner-set');
        await p.waitFor(() => document.querySelector('#owner-done'));
        assert.deepEqual(last('owner-setup').body, { origin: 'http://127.0.0.1:9', password: 'only-for-this-fixture', confirmation: 'only-for-this-fixture' });
        assert.ok(!(await p.evaluate(() => document.querySelector('#owner-pw'))), 'the fields are gone');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('details.provider'));
        // Workspaces: turn the folderless workspace off and leave no folders, which is allowed.
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#opt-pc-workspace'));
        await radio(p, '#opt-pc-workspace');
        assert.ok(!(await p.evaluate(() => document.querySelector('#opt-pc-workspace').checked)));
        await p.click('#wiz-next');
        await p.click('#permission-ask-write');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#wiz-body .summary'));
        assert.ok(!/\bnull\b/.test(await p.evaluate(() => document.querySelector('#wiz-body').innerText)));
        assert.match(await p.evaluate(() => document.querySelector('#wiz-body').innerText), ko ? /작업 공간 없음/ : /No workspace/);
        // A this-PC-only server: after saving, the next steps say the Dot cannot reach it, and offer no /mcp address.
        handlers.save = () => ({ ok: true });
        handlers.check = () => ({ checks: [{ name: 'x', ok: true, message: 'y' }] });
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('.next-steps'));
        const localSave = last('save').body;
        assert.equal(localSave.permission, 'ask-write', 'saved without a question');
        assert.equal(localSave.pcWorkspace, false, 'the turned-off workspace is saved');
        assert.deepEqual(localSave.roots, []);
        assert.ok(!(await p.evaluate(() => document.querySelector('[data-next="dot"] button'))));
        assert.match(await p.evaluate(() => document.querySelector('.next-steps').innerText), ko ? /Dot은 이 서버에 연결할 수 없습니다/ : /The Dot cannot reach this server/);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'new local server: No project toggle, permission, next steps');
      } finally { await p.close(); }
    }

    // ---------- new Cloudflare server: the novice path, retries without a second server, password before agents ----------
    {
      const origin = 'https://madang.fixture.workers.dev';
      handlers = common(() => fresh({ name: 'Desk' }));
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('input[name="server-kind"][value="cloud"]'));
        // Creating a server comes first and says it is the recommended choice; joining and this-PC-only follow.
        const order = await p.evaluate(() => [...document.querySelectorAll('input[name="server-kind"]')].map(i => i.value));
        assert.deepEqual(order, ['cloud', 'pair', 'local']);
        assert.match(await p.evaluate(() => document.querySelector('.choice[data-kind="cloud"] .choice-badge').textContent), ko ? /추천/ : /Recommended/);
        await radio(p, 'input[name="server-kind"][value="cloud"]');
        assert.ok(await p.evaluate(() => document.querySelector('#cf-create').disabled), 'no server before sign-in');

        handlers['cloud-login'] = () => ({ accounts: [{ id: 'a'.repeat(32), name: 'Personal' }, { id: 'b'.repeat(32), name: 'Team' }] });
        await p.click('#cf-login');
        await p.waitFor(() => document.querySelectorAll('input[name="cf-account"]').length === 2);
        await radio(p, `input[name="cf-account"][value="${'b'.repeat(32)}"]`);
        await p.type('#cf-name', 'my-madang');
        assert.match(await p.evaluate(() => document.querySelector('.cf-address').textContent), /https:\/\/my-madang\..+\.workers\.dev/);
        // What the address costs and what goes on without this PC stand where the server is made.
        assert.match(await p.evaluate(() => document.querySelector('.choice[data-kind="cloud"]').innerText), ko ? /도메인은 필요 없습니다/ : /you need no domain/);
        assert.match(await p.evaluate(() => document.querySelector('#cf-free').innerText + document.querySelector('#cf-pc-off').innerText), ko ? /무료 주소.*계속 돌아갑니다/ : /for free.*keeps running/);

        // 1. No workers.dev subdomain yet: the dashboard and Try again, same name.
        let deploys = 0;
        handlers.deploy = () => {
          deploys++;
          if (deploys === 1) throw new Refusal('Cloudflare 대시보드의 Workers & Pages에서 workers.dev 하위 도메인을 설정한 뒤 다시 시도하세요.', 'subdomain');
          if (deploys === 2) throw new Refusal('Cloudflare 요청에 실패했습니다 (502). 잠시 후 같은 이름으로 다시 시도하세요.');
          return { origin };
        };
        let setups = 0;
        handlers['owner-setup'] = () => { if (++setups === 1) throw new Refusal('마당 서버 응답을 확인할 수 없습니다. 주소와 서버 버전을 확인하세요. 회사나 호텔의 네트워크라면 브라우저에서 서버 주소를 열어 로그인 페이지가 나오는지 보세요.'); return { configured: true, set: true }; };
        await p.click('#cf-create');
        await p.waitFor(() => document.querySelector('.cloud-note[data-kind="subdomain"]'));
        const sub = await p.evaluate(() => document.querySelector('.cloud-note').innerText);
        assert.equal(/[가-힣]/.test(sub), ko, 'translated: ' + sub);
        assert.ok(await p.evaluate(() => !!document.querySelector('.cloud-note button')), 'dashboard button');
        await p.resize(320, 800, true);
        await fits(p, ['#wiz-body', '.cloud-note', '.cf-address'], lang + ' cloud note at 320px');
        await p.resize(1280, 900, false);
        // 2. A transient failure: same name, continues where it stopped.
        await p.click('#cf-create');
        await p.waitFor(() => document.querySelector('.cloud-note[data-kind="retry"]'));
        assert.match(await p.evaluate(() => document.querySelector('.cloud-note').innerText), ko ? /서버가 두 개 생기지 않습니다/ : /No second server/);
        assert.match(await p.evaluate(() => document.querySelector('#cf-create').textContent), ko ? /다시 시도/ : /Try again/);
        // 3. Created; the password is typed right there.
        await p.click('#cf-create');
        await p.waitFor(() => document.activeElement?.id === 'owner-pw');
        assert.equal(deploys, 3);
        assert.ok(calls.filter(c => c.op === 'deploy').every(c => JSON.stringify(c.body) === JSON.stringify({ accountId: 'b'.repeat(32), name: 'my-madang' })), 'every try uses the same account and name');
        assert.ok(!(await p.evaluate(() => document.querySelector('#cf-create'))), 'no second Create after the server exists');
        assert.equal(/[가-힣]/.test(await p.evaluate(() => document.querySelector('#owner-setup').innerText)), ko);

        // Next stays here until the server has the password, and a wrong entry sends nothing.
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#wiz-msg').textContent.trim() && document.activeElement?.id === 'owner-pw');
        assert.ok(!(await p.evaluate(() => document.querySelector('details.provider'))), 'no agents step before the password');
        await p.type('#owner-pw', 'too short');
        await p.click('#owner-set');
        await p.waitFor(() => document.querySelector('#owner-pw[aria-invalid]'));
        await p.type('#owner-pw', 'long enough for a server');
        await p.type('#owner-pw2', 'long enough for a serverr');
        await p.click('#owner-set');
        await p.waitFor(() => document.querySelector('#owner-pw2[aria-invalid]'));
        // Two that differ are the fault of both, so editing either ends it. The next one is read out with its own field alone.
        const wrong = () => p.evaluate(() => ['#owner-pw', '#owner-pw2'].map(s => document.querySelector(s)).map(f => f.hasAttribute('aria-invalid') + ' ' + /wiz-msg/.test(f.getAttribute('aria-describedby'))));
        await p.type('#owner-pw', 'short again');
        assert.deepEqual(await wrong(), ['false false', 'false false']);
        await p.click('#owner-set');
        await p.waitFor(() => document.querySelector('#owner-pw[aria-invalid]'));
        assert.deepEqual(await wrong(), ['true true', 'false false']);
        assert.equal(setups, 0);
        // A made-up one fills both fields, can be read, and is sent as it stands after the new server's first slow answer.
        await p.click('#owner-pw-make');
        await p.waitFor(() => document.querySelector('#owner-pw-made').textContent.trim());
        const made = await p.evaluate(() => [document.querySelector('#owner-pw').value, document.querySelector('#owner-pw2').value, document.querySelector('#owner-pw').type]);
        assert.match(made[0], /^[A-Za-z0-9_.+*-]{32}$/);
        assert.deepEqual(made.slice(1), [made[0], 'text']);
        await p.resize(320, 800, true);
        await fits(p, ['#wiz-body', '#owner-setup'], lang + ' owner panel at 320px');
        await p.resize(1280, 900, false);
        await p.click('#owner-set');
        await p.waitFor(() => document.querySelector('#owner-done'), null, { timeout: 20000 });
        assert.equal(setups, 2, 'a slow new server is asked again by itself');
        assert.deepEqual(last('owner-setup').body, { origin, password: made[0], confirmation: made[0] });
        assert.equal(deploys, 3);
        // Nothing about the password or the server keys is kept in the draft.
        const drafts = JSON.stringify(calls.filter(c => c.op === 'draft').map(c => c.body));
        assert.ok(!/owner|password|token/i.test(drafts) && !drafts.includes(made[0]), 'draft: ' + drafts);
        assert.ok(drafts.includes('my-madang'));

        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('details.provider'));
        for (const step of ['#root-add', '#policy-panel', '#wiz-body .summary']) {
          await p.click('#wiz-next');
          await p.waitFor(sel => document.querySelector(sel), step);
        }
        assert.match(await p.evaluate(() => document.querySelector('#wiz-body').innerText), ko ? /Cloudflare 서버/ : /Cloudflare server/);
        handlers.save = () => ({ ok: true, consoleUrl: origin + '/console' });
        handlers.check = () => ({ checks: [{ name: '작업 공간', ok: true, message: '작업 공간을 사용할 수 있습니다.' }] });
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('.next-steps [data-next="dot"]'));
        assert.deepEqual([last('save').body.origin, last('save').body.permission], [origin, 'read'], 'read only for whoever goes on without choosing');
        const nextText = await p.evaluate(() => document.querySelector('.next-steps').innerText);
        // The next-steps checklist names the password only while there is none.
        assert.match(nextText, ko ? /다음 할 일 체크리스트/ : /Next steps checklist/);
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.next-list > li')].map(li => li.dataset.next)), ['console', 'dot', 'settings']);
        assert.match(nextText, ko ? /작업 콘솔 열기/ : /Open the work console/);
        assert.match(nextText, ko ? /마스터 비밀번호로 로그인/ : /sign in with the master password/i);
        assert.match(nextText, ko ? /Dot 탭의 ‘새 연결’이 주소 넣기부터 구독까지/ : /‘New connection’ in the Dot tab takes you from the address/);
        for (const width of [390, 320]) {
          await p.resize(width, 800, true);
          await fits(p, ['#wiz-body', '.next-steps'], lang + ' next steps at ' + width);
        }
        await p.resize(1280, 900, false);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'new Cloudflare server: sign-in, account, subdomain and transient retries without a second server, password, next steps');
      } finally { await p.close(); }
    }

    // ---------- Cloudflare sign-in runs in a scripted popup the page controls (cloudLoginWindow) ----------
    {
      handlers = common(() => fresh({ name: 'Desk', cloudLoginWindow: true }));
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('input[name="server-kind"][value="cloud"]'));
        await radio(p, 'input[name="server-kind"][value="cloud"]');
        await p.waitFor(() => document.querySelector('#cf-login'));
        // A fake popup records what the page does to it; no real window is opened.
        await p.evaluate(() => {
          const popup = { replaced: null, opener: 'self', closeCount: 0, closed: false,
            close() { this.closeCount++; this.closed = true; }, focus() {},
            location: { replace(u) { popup.replaced = u; } } };
          window.__popup = popup;
          window.__opened = 0;
          window.open = () => { window.__opened++; return popup; };
          return true;
        });
        handlers['cloud-login'] = () => ({ accounts: [{ id: 'a'.repeat(32), name: 'Personal' }] });
        await p.click('#cf-login');
        await p.waitFor(() => document.querySelectorAll('input[name="cf-account"]').length === 1);
        const body = last('cloud-login').body;
        assert.match(body.windowId || '', /^[0-9a-f]{32}$/, 'windowId is 32 lowercase hex: ' + JSON.stringify(body));
        assert.equal(await p.evaluate(() => window.__popup.replaced), '/cloud-login/' + body.windowId, 'popup navigated to the Host redirect');
        assert.equal(await p.evaluate(() => window.__popup.opener), null, 'opener detached against reverse tabnabbing');
        assert.ok(await p.evaluate(() => window.__popup.closeCount > 0), 'the popup is closed on success (best effort)');
        assert.equal(await p.evaluate(() => window.__opened), 1, 'exactly one popup opened');

        // A blocked popup falls back to the ordinary API: the Host opens the system browser, no windowId.
        await p.evaluate(() => { window.open = () => null; return true; });
        handlers['cloud-login'] = () => ({ accounts: [{ id: 'a'.repeat(32), name: 'Personal' }, { id: 'b'.repeat(32), name: 'Team' }] });
        await p.click('#cf-login');
        await p.waitFor(() => document.querySelectorAll('input[name="cf-account"]').length === 2);
        assert.deepEqual(last('cloud-login').body, {}, 'a blocked popup sends no windowId');

        // Signing in takes its time. The answer leaves the name that is being written meanwhile in hand.
        const signedIn = Promise.withResolvers();
        handlers['cloud-login'] = () => signedIn.promise;
        await p.click('#cf-login');
        await p.waitFor(() => !document.querySelector('#working').hidden);
        const name = await p.evaluate(() => { const f = document.querySelector('#cf-name'); f.focus(); f.setSelectionRange(2, 4); return f.value; });
        signedIn.resolve({ accounts: [{ id: 'c'.repeat(32), name: 'Third' }] });
        await p.waitFor(() => document.querySelectorAll('input[name="cf-account"]').length === 1 && document.querySelector('#working').hidden);
        assert.deepEqual(await p.evaluate(() => { const f = document.activeElement; return [f.id, f.value, f.selectionStart, f.selectionEnd]; }), ['cf-name', name, 2, 4], 'the field in hand');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'cloud sign-in popup: windowId + Host redirect, detached opener, best-effort close, blocked fallback; the name being written stays in hand');
      } finally { await p.close(); }
    }

    // ---------- a reload after creating the server: the pending server is restored and asked again ----------
    {
      const origin = 'https://madang.fixture.workers.dev';
      handlers = common(() => fresh({ name: 'Desk', pendingOrigin: origin,
        wizard: { v: 1, step: 3, furthest: 3, serverKind: 'cloud', deployName: 'madang', draft: { name: 'Desk' } } }));
      handlers['owner-status'] = () => ({ configured: false, locked: false });
      handlers['owner-setup'] = () => ({ configured: true, set: false });
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        // No password yet: back on the server step, with the created server and no Create button.
        await p.waitFor(() => document.querySelector('#owner-setup #owner-set'));
        assert.ok(!(await p.evaluate(() => document.querySelector('#cf-create'))));
        assert.equal(count('deploy'), 0);
        await p.type('#owner-pw', 'only-for-this-fixture');
        await p.type('#owner-pw2', 'only-for-this-fixture');
        await p.click('#owner-set');
        // Another page was faster: the password that is there stays, and the page says so.
        await p.waitFor(() => document.querySelector('#owner-done'));
        await p.waitFor(t => document.body.innerText.includes(t), ko ? '이미 마스터 비밀번호가 있습니다' : 'already has a master password');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('details.provider'));
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'restored pending server: no redeploy, password checked again');
      } finally { await p.close(); }

      // Already configured before the reload: the wizard resumes where it was.
      handlers['owner-status'] = () => ({ configured: true, locked: false });
      calls.length = 0;
      const q = await openPage(browser.cdp);
      try {
        await q.goto(base + '/' + ticket);
        await q.waitFor(() => document.querySelector('#root-add'));
        assert.equal(count('owner-setup'), 0);
        assert.deepEqual(q.errors, []);
        console.log('PASS', lang, 'restored server with its password resumes at the saved step');
      } finally { await q.close(); }
    }

    // ---------- a server that is there already: this PC becomes its owner PC ----------
    {
      const origin = 'https://old.fixture.workers.dev';
      handlers = common(() => fresh({ name: 'Desk' }));
      handlers['cloud-login'] = () => ({ accounts: [{ id: 'a'.repeat(32), name: 'Personal' }] });
      let workers = [];
      handlers['cloud-workers'] = () => ({ workers });
      handlers['cloud-recover'] = () => ({ origin, configured: true });
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('input[name="server-kind"][value="cloud"]'));
        await radio(p, 'input[name="server-kind"][value="cloud"]');
        assert.ok(!(await p.evaluate(() => document.querySelector('#cf-existing').open)), 'out of the way for a new server');
        await p.click('#cf-existing summary');
        await p.waitFor(() => document.querySelector('#cf-find')?.disabled);
        await p.click('#cf-login');
        await p.waitFor(() => document.querySelector('#cf-find')?.disabled === false);
        assert.ok(await p.evaluate(() => document.querySelector('#cf-existing').open), 'it stays open');
        await p.click('#cf-find');
        await p.waitFor(() => document.querySelector('#cf-none'));
        assert.deepEqual(last('cloud-workers').body, { accountId: 'a'.repeat(32) });
        workers = [{ name: 'old', origin }];
        await p.click('#cf-find');
        await p.waitFor(() => document.querySelector('[data-own="old"]'));
        await p.resize(320, 800, true);
        await fits(p, ['#wiz-body', '#cf-existing'], lang + ' existing server at 320px');
        await p.resize(1280, 900, false);
        await p.click('[data-own="old"]');
        await p.waitFor(() => document.querySelector('dialog[open]'));
        assert.equal(count('cloud-recover'), 0, 'nothing before the question is answered');
        assert.equal(/[가-힣]/.test(await p.evaluate(() => document.querySelector('dialog[open]').innerText)), ko);
        await p.click('#confirm-ok');
        // Its password is already there, so the wizard goes on at once.
        await p.waitFor(() => document.querySelector('#owner-done'));
        assert.deepEqual(last('cloud-recover').body, { accountId: 'a'.repeat(32), name: 'old' });
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('details.provider'));
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'an existing server: found in the Cloudflare account, taken over after a question');
      } finally { await p.close(); }
    }

    // ---------- an earlier approval: no code at all; a lost request: a new code ----------
    {
      handlers = common(() => fresh({ name: 'Desk' }));
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('input[name="server-kind"][value="pair"]'));
        await radio(p, 'input[name="server-kind"][value="pair"]');
        await p.type('#pair-origin', 'https://srv.invalid');
        handlers.pair = () => ({ code: '11112222', hostId: 'h5' });
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('#pair-confirm'));
        handlers['pair-confirm'] = () => { throw new Refusal(pairErrors.missing, 'missing'); };
        await p.click('#pair-confirm');
        await p.waitFor(() => document.querySelector('.pair-note[data-kind="missing"]') && !document.querySelector('.code-card'));
        const missing = await p.evaluate(() => document.querySelector('.pair-note').innerText);
        assert.equal(/[가-힣]/.test(missing), ko, 'translated: ' + missing);
        handlers['pair-confirm'] = () => { throw new Refusal(pairErrors.stale, 'stale'); };
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('#pair-confirm'));
        await p.click('#pair-confirm');
        await p.waitFor(() => document.querySelector('.code-card .pair-note[data-kind="stale"]'));
        handlers.pair = () => ({ approved: true, hostId: 'h4' });
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('.ready') && !document.querySelector('.code-card'));
        await p.waitFor(() => true);
        for (let i = 0; i < 40 && !calls.some(c => c.op === 'draft' && c.body?.wizard?.pairHostId === 'h4'); i++) await delay(50);
        assert.ok(calls.some(c => c.op === 'draft' && c.body?.wizard?.pairApproved === true && c.body.wizard.pairHostId === 'h4'));
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('details.provider'));
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'missing and stale notes, earlier approval without a code');
      } finally { await p.close(); }
    }

    // ---------- another language while a code waits for its approval: the same code stays on screen, also for the confirmation ----------
    {
      let pairing = null;
      handlers = common(() => fresh({ name: 'Desk', pairing, wizard: calls.filter(c => c.op === 'draft' && c.body?.wizard).at(-1)?.body.wizard ?? null }));
      calls.length = 0;
      handlers.pair = () => {
        pairing = { origin: 'https://srv.invalid', hostId: 'h5', approved: false, expiresAt: Date.now() + 14 * 60_000, code: '12345678' };
        return { code: '12345678', hostId: 'h5' };
      };
      handlers.language = b => { lang = b.language; return { url: base + '/' + ticket }; };
      const p = await openPage(browser.cdp), card = () => p.evaluate(() => [...document.querySelectorAll('.code-card :is(.code-id, .code)')].map(x => x.textContent));
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('input[name="server-kind"][value="pair"]'));
        await radio(p, 'input[name="server-kind"][value="pair"]');
        await p.type('#pair-origin', 'srv.invalid');
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('.code-card #pair-confirm'));
        const code = await card();
        assert.deepEqual(code, ['h5', '1234 5678']);
        await p.evaluate(next => { const s = document.querySelector('#wizard [data-language-picker] select, [data-language-picker] select'); s.value = next; s.dispatchEvent(new Event('change')); }, ko ? 'en' : 'ko');
        await p.waitFor(next => document.readyState === 'complete' && document.documentElement.lang === next && !document.querySelector('#wizard').hidden && document.querySelector('#pair-origin'), ko ? 'en' : 'ko', { what: 'the wizard in the other language' });
        assert.deepEqual(await card(), code, 'the code that is being typed elsewhere is still there');
        assert.equal(await p.evaluate(() => document.querySelector('#pair-confirm').textContent.trim()), ko ? 'I approved it' : '승인했습니다');
        assert.match(await p.evaluate(() => document.querySelector('.code-card .code-left').textContent), /^1[34]:\d\d /);
        assert.equal(await p.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes('12345678')), false, 'the browser keeps no code');
        handlers['pair-confirm'] = () => ({ ok: true, origin: 'https://srv.invalid', hostId: 'h5' });
        await p.click('#pair-confirm');
        await p.waitFor(() => document.querySelector('.ready') && !document.querySelector('.code-card'));
        assert.deepEqual([count('pair'), last('pair-confirm').body], [1, { origin: 'https://srv.invalid', hostId: 'h5' }]);
        assert.deepEqual(p.errors, []);
        console.log('PASS', ko ? 'ko' : 'en', 'a connection code outlives a change of the language');
      } finally { await p.close(); lang = ko ? 'ko' : 'en'; }
    }

    // ---------- the Host's verified approval restores an approval the draft never recorded ----------
    {
      handlers = common(() => fresh({ name: 'Desk', wizard: { v: 1, step: 1, furthest: 1, serverKind: 'pair', pairOrigin: 'https://srv.invalid', draft: { name: 'Desk' } },
        pairing: { origin: 'https://srv.invalid', hostId: 'h7', approved: true, expiresAt: Date.now() - 1000 } }));
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('.ready') && !document.querySelector('.code-card'));
        for (let i = 0; i < 40 && !calls.some(c => c.op === 'draft' && c.body?.wizard?.pairHostId === 'h7'); i++) await delay(50);
        assert.ok(calls.some(c => c.op === 'draft' && c.body?.wizard?.pairApproved === true && c.body.wizard.pairHostId === 'h7'));
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'approval verified by the Host survives an expired code and an older draft');
      } finally { await p.close(); }
    }

    // ---------- an older draft already marked approved resumes without asking again ----------
    {
      handlers = common(() => fresh({ name: 'Desk', wizard: { v: 1, step: 1, furthest: 1, serverKind: 'pair', pairOrigin: 'https://srv.invalid',
        pairApproved: true, pairHostId: 'h9', origin: 'https://srv.invalid', draft: { name: 'Desk', userProviders: false } } }));
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('.ready') && !document.querySelector('.code-card'));
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('details.provider'));
        assert.equal(count('pair-confirm'), 0);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'older approved draft resumes; the Host checks it on save');
      } finally { await p.close(); }
    }

    // ---------- a PC without any agent: no empty cards, and where to get one ----------
    {
      const st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true });
      handlers = { ...common(() => st), detect: () => ({ providers: ['codex', 'claude', 'agy', 'pi'].map(host => ({ id: host, name: host, host, executable: '', enabled: false })) }) };
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket + '&section=providers');
        await p.waitFor(() => !document.querySelector('#manage').hidden && document.querySelector('#pv-none'));
        await p.click('#pv-detect');
        await p.waitFor(() => document.querySelectorAll('#pv-none a').length === 4);
        assert.match(await p.evaluate(() => document.querySelector('#pv-none').innerText), ko ? /설치된 에이전트가 없습니다/ : /No agent is installed/);
        assert.equal(await p.evaluate(() => document.querySelectorAll('details.provider').length), 0);
        assert.ok(await p.evaluate(() => document.querySelector('#savebar').hidden), 'nothing to save');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a PC without agents says so and links to them');
      } finally { await p.close(); }
    }

    // ---------- settings: no switch, and a saved false never shows as a change ----------
    {
      const st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, userProviders: false,
        providers: [{ id: 'codex', name: 'Codex', host: 'codex', executable: 'C:\\Tools\\codex.exe', home: '', args: ['--fixture'], models: [], enabled: true }],
        roots: ['D:\\Work\\alpha'] });
      handlers = common(() => st);
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket + '&section=providers');
        await p.waitFor(() => !document.querySelector('#manage').hidden && document.querySelector('details.provider'));
        assert.ok(!(await p.evaluate(() => document.querySelector('#opt-user'))));
        assert.ok(!(await p.evaluate(() => document.querySelector('#pv-tool-settings'))), 'the standalone tool-settings card is gone');
        await delay(400);
        assert.ok(await p.evaluate(() => document.querySelector('#savebar').hidden), 'no unsaved change from the retired setting');
        // Per-agent arguments stay editable.
        assert.equal(await p.evaluate(() => document.querySelector('details.provider [data-field="args"]').value), '--fixture');
        // After a sign-in that failed, nothing beside its button says that an earlier one was started.
        await p.evaluate(() => { document.querySelector('details.provider').open = true; });
        const signIn = async answer => {
          handlers.login = answer;
          await p.click('.login-row button');
          await p.waitFor(() => document.querySelector('#working').hidden);
          return p.evaluate(() => [document.querySelector('.login-row .hint').textContent, document.querySelector('.login-row .hint').dataset.tone]);
        };
        const first = await p.evaluate(() => document.querySelector('.login-row .hint').textContent);
        assert.deepEqual(await signIn(() => ({ message: '로그인을 시작했습니다. 브라우저에서 완료한 뒤 모델을 다시 불러오세요.' })),
          [ko ? '로그인을 시작했습니다. 브라우저에서 완료한 뒤 모델을 다시 불러오세요.' : 'Sign-in started. Finish in your browser, then reload the models.', 'ok']);
        assert.deepEqual(await signIn(() => { throw new Refusal('실행 파일 또는 홈 폴더를 찾을 수 없습니다.'); }), [first, null]);
        await p.click('#tab-roots');
        handlers.browse = () => ({ paths: ['D:\\Work\\alpha', 'D:\\Work\\beta'], path: 'D:\\Work\\alpha' });
        await p.click('#root-add');
        await p.waitFor(() => document.querySelectorAll('.roots li:not(.empty)').length === 2 && !document.querySelector('#savebar').hidden);
        assert.deepEqual(last('browse').body, { kind: 'folder', multiple: true });
        assert.match(await p.evaluate(() => document.querySelector('#savebar-text').textContent), /1/);
        assert.equal(count('save'), 0);
        handlers.browse = () => ({ paths: ['D:\\Work\\gamma'], path: 'D:\\Work\\gamma' });
        await p.click('#root-add');
        await p.waitFor(() => document.querySelectorAll('.roots li:not(.empty)').length === 3);
        const summary=async()=>{
          await p.click('#tab-home');
          await p.waitFor(()=>document.querySelector('#tab-home').getAttribute('aria-selected')==='true');
          return p.evaluate(name=>{
            const tile=[...document.querySelectorAll('.tile')].find(el=>el.querySelector('.tile-head')?.textContent.trim()===name);
            return [tile.querySelector('.tile-value').textContent,tile.querySelector('.tile-sub').textContent];
          },ko?'작업 공간':'Workspaces');
        };
        assert.deepEqual(await summary(),[ko?'폴더 3개':'3 folders',(ko?'폴더 없이도 시작 가능':'Can also start without a folder')+' · alpha, beta, gamma']);
        await p.click('#tab-roots');
        await radio(p,'#opt-pc-workspace');
        assert.deepEqual(await summary(),[ko?'폴더 3개':'3 folders','alpha, beta, gamma']);
        await p.click('#tab-roots');
        for(let i=0;i<3;i++)await p.click('.roots li:not(.empty) button');
        assert.deepEqual(await summary(),[ko?'폴더 0개':'0 folders',ko?'고른 폴더 없음':'No folders chosen']);
        await p.click('#tab-roots');
        await radio(p,'#opt-pc-workspace');
        assert.deepEqual(await summary(),[ko?'폴더 0개':'0 folders',ko?'폴더를 정하지 않고 시작 가능':'Can start without choosing a folder']);
        // On a phone, too, the save bar leaves free what is wrong, however many pages have changes.
        await p.click('#tab-providers');
        await p.evaluate(() => { for (const d of [document.querySelector('details.provider'), document.querySelector('details.provider details.adv')]) d.open = true; });
        await p.type('details.provider [data-field="executable"]', 'codex.exe');
        await p.resize(390, 740, true);
        await p.click('#m-save');
        await p.waitFor(() => document.querySelector('#m-msg').textContent);
        const [end, bar] = await p.evaluate(() => [document.querySelector('#m-msg').getBoundingClientRect().bottom, document.querySelector('#savebar').getBoundingClientRect().top]);
        assert.ok(end <= bar, `the message ends at ${end}, the save bar begins at ${bar}`);
        assert.equal(count('save'), 0);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'settings without the switch, clean save bar, multi-folder add, workspaces summary');
      } finally { await p.close(); }
    }

    // ---------- another tab saved meanwhile: only what was changed here goes on top of that ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, providers: [agent('one'), agent('two')], roots: ['D:\\alpha', 'D:\\beta'] });
      handlers = { ...common(() => st), browse: () => ({ paths: ['D:\\gamma'] }), save: () => { throw new Refusal('x'); } };
      calls.length = 0;
      const p = await openPage(browser.cdp), shown = () => p.evaluate(() => [...document.querySelectorAll('.root-path')].map(x => x.textContent));
      try {
        await p.goto(base + '/' + ticket + '&section=roots');
        await p.waitFor(() => document.querySelectorAll('.root-path').length === 2);
        await p.click('.roots li button');
        await p.click('#root-add');
        await p.waitFor(() => document.querySelectorAll('.root-path').length === 2 && document.querySelector('#working').hidden);
        assert.deepEqual(await shown(), ['D:\\beta', 'D:\\gamma']);
        assert.ok(await p.evaluate(() => [...document.querySelectorAll('.roots li button')].every(b => b.getAttribute('aria-label').includes(b.closest('li').querySelector('.root-path').textContent))), 'each button says which folder');
        st = { ...st, name: 'Renamed', providers: [agent('one', 'Changed'), agent('three')], roots: ['D:\\alpha', 'D:\\beta', 'D:\\delta'] };
        const merged = ['D:\\beta', 'D:\\delta', 'D:\\gamma'];
        await p.click('#m-save');
        await p.waitFor(() => document.querySelector('#m-msg').textContent);
        assert.deepEqual([await shown(), await p.evaluate(() => document.querySelector('#savebar').hidden)], [merged, false], 'what the other tab saved is shown, and the edits wait');
        // It saves once more, between this tab's look at what is saved and its own save.
        handlers.save = body => {
          if (st.name === 'Renamed') { st = { ...st, name: 'Again', revision: '2' }; throw new Refusal('x', 'settings_changed'); }
          assert.equal(body.revision, '2');
          st = { ...st, ...body };
          return { ok: true };
        };
        await p.click('#m-save');
        await p.waitFor(() => document.querySelector('#savebar').hidden);
        assert.deepEqual([st.name, st.providers.map(x => x.name), st.roots], ['Again', ['Changed', 'three'], merged]);
        assert.equal(await p.evaluate(() => document.activeElement.id), 'm-title', 'the save bar is gone with its button: the title takes the focus');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a tab that was open for long keeps what another one saved');
      } finally { await p.close(); }
    }

    // ---------- saved in another window: an open one follows, but nothing that is being written in it changes ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, roots: ['D:\\alpha'] });
      handlers = common(() => st);
      const p = await openPage(browser.cdp);
      try {
        const look = await looking(p);
        await p.goto(base + '/' + ticket + '&section=server');
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        const seen = () => p.evaluate(() => [document.querySelector('#m-name').textContent, document.title.endsWith(' · ' + document.querySelector('#m-name').textContent),
          document.querySelector('#pc-name').value, document.querySelector('#savebar').hidden]);
        st = { ...st, name: 'Desk next', revision: '2' };
        await look();
        assert.deepEqual(await seen(), ['Desk next', true, 'Desk next', true]);
        await p.type('#pc-name', 'Mine');
        await p.evaluate(() => { const f = document.querySelector('#pc-name'); f.setSelectionRange(2, 2); f.here = true; });
        st = { ...st, name: 'Third', revision: '3', roots: ['D:\\alpha', 'D:\\beta'] };
        await look();
        assert.deepEqual(await seen(), ['Third', true, 'Mine', false], 'the name being written stays, and the one that was saved is above it');
        assert.deepEqual(await p.evaluate(() => { const f = document.activeElement; return [f.id, f.selectionStart]; }), ['pc-name', 2], 'and so do the focus and the place in it');
        await p.click('#tab-roots');
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.root-path')].map(x => x.textContent)), ['D:\\alpha', 'D:\\beta'], 'other settings follow as well');
        // Shown while another window saves, and looked at again: it is up to date at once.
        await p.evaluate(() => document.activeElement.blur());
        st = { ...st, revision: '4', roots: ['D:\\gamma'] };
        await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await p.waitFor(() => document.querySelector('.root-path')?.textContent === 'D:\\gamma', null, { what: 'the folders saved elsewhere' });
        // A path that is typed and not added yet is kept nowhere else.
        const away = () => p.evaluate(() => document.activeElement.blur());
        await p.evaluate(() => { document.querySelector('#root-manual').closest('details').open = true; });
        await p.type('#root-manual', 'D:\\Half');
        await away();
        st = { ...st, revision: '5', roots: ['D:\\delta'] };
        await look();
        assert.equal(await p.evaluate(() => document.querySelector('#root-manual').value), 'D:\\Half', 'a path that is half typed');
        await p.evaluate(() => { document.querySelector('#root-manual').value = ''; });
        await look();
        assert.equal(await p.evaluate(() => document.querySelector('.root-path').textContent), 'D:\\delta', 'the tab follows once nothing is typed any more');
        // What there was to do is done in the other window, while the overview checks the connection as it does when it opens: it shows that
        // once the check has ended.
        st = { ...st, canReset: true, ownerPending: true };
        await look();
        let checked;
        handlers.check = () => new Promise(done => { checked = () => done({ checks: [] }); });
        await p.click('#tab-home');
        await p.waitFor(() => !document.querySelector('#working').hidden && !!document.querySelector('#owner-todo'), null, { what: 'the check of the overview' });
        await away();
        st = { ...st, ownerPending: false };
        await look();
        checked();
        await p.waitFor(() => document.querySelector('#working').hidden && !document.querySelector('#owner-todo'), null, { what: 'the master password set elsewhere' });
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'an open window follows what another one saved');
      } finally { await p.close(); }
    }

    // ---------- two answers about this PC under way at once: the one that was asked for first and comes last brings nothing old back ----------
    {
      let st = fresh({ configured: true, name: 'Desk A', origin: 'https://srv.invalid', online: true });
      handlers = { ...common(() => st), save: body => { st = { ...st, ...body }; return { ok: true }; } };
      const p = await openPage(browser.cdp);
      try {
        const look = await looking(p);
        // A look whose answer, what is saved now, comes only when it is let go.
        const late = async () => {
          const old = st, asked = Promise.withResolvers(), gate = Promise.withResolvers();
          handlers.status = async () => { handlers.status = () => st; asked.resolve(); await gate.promise; return old; };
          await p.waitFor(() => !!window.__look);
          await p.evaluate(() => { window.__late = window.__look(); });
          await asked.promise;
          return async () => { gate.resolve(); await p.evaluate(() => window.__late); };
        };
        const names = () => p.evaluate(() => [document.querySelector('#m-name').textContent, document.querySelector('#pc-name').value, document.querySelector('#savebar').hidden]);
        await p.goto(base + '/' + ticket + '&section=server');
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk A');
        let arrive = await late();
        st = { ...st, name: 'Desk B' };
        await look();
        assert.deepEqual(await names(), ['Desk B', 'Desk B', true]);
        await arrive();
        assert.deepEqual(await names(), ['Desk B', 'Desk B', true], 'saved in another window');
        arrive = await late();
        await p.type('#pc-name', 'Mine');
        await p.click('#m-save');
        await p.waitFor(() => document.querySelector('#savebar').hidden && document.querySelector('#m-name').textContent === 'Mine');
        await arrive();
        assert.deepEqual(await names(), ['Mine', 'Mine', true], 'saved in this one');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'an answer that comes late brings nothing old back');
      } finally { await p.close(); }
    }

    // ---------- a row in hand while another window changes the list: the list follows, the row goes on meaning its own folder, and one that is gone changes nothing ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, roots: ['D:\\Alpha', 'D:\\Bravo', 'D:\\Charlie'] });
      handlers = { ...common(() => st), save: body => { st = { ...st, ...body }; return { ok: true }; } };
      const p = await openPage(browser.cdp);
      try {
        const look = await looking(p), rows = () => p.evaluate(() => [...document.querySelectorAll('.root-path')].map(x => x.textContent));
        const hold = path => p.evaluate(path => [...document.querySelectorAll('.roots li')].find(li => li.querySelector('.root-path').textContent === path).querySelector('button').focus(), path);
        const held = () => p.evaluate(() => { const at = document.activeElement; return at.closest('.roots li')?.querySelector('.root-path').textContent || at.id; });
        await p.goto(base + '/' + ticket + '&section=roots');
        await p.waitFor(() => document.querySelectorAll('.root-path').length === 3);
        await hold('D:\\Bravo');
        st = { ...st, roots: ['D:\\Bravo', 'D:\\Charlie'] };
        await look();
        assert.deepEqual([await rows(), await held()], [['D:\\Bravo', 'D:\\Charlie'], 'D:\\Bravo'], 'the list follows, and the row in hand stays in hand');
        await p.key('Enter');
        assert.deepEqual(await rows(), ['D:\\Charlie'], 'the folder on the row goes, not the one that took its place');
        await p.click('#m-save');
        await p.waitFor(() => document.querySelector('#savebar').hidden);
        assert.deepEqual(st.roots, ['D:\\Charlie']);
        st = { ...st, roots: ['D:\\Alpha', 'D:\\Bravo', 'D:\\Charlie'] };
        await look();
        await hold('D:\\Bravo');
        st = { ...st, roots: ['D:\\Alpha', 'D:\\Charlie'] };
        await look();
        assert.deepEqual([await rows(), await held()], [['D:\\Alpha', 'D:\\Charlie'], 'm-title'], 'the row in hand is gone');
        await p.key('Enter');
        const after = () => p.evaluate(() => [document.querySelector('#savebar').hidden, document.querySelector('#root-manual').value]);
        assert.deepEqual([await rows(), await after()], [['D:\\Alpha', 'D:\\Charlie'], [true, '']], 'a folder that is gone takes no other with it');
        // Under a path that is being written the list waits, and still shows what is gone.
        await p.click('#root-by-path summary');
        await p.type('#root-manual', 'D:\\Delta');
        st = { ...st, roots: ['D:\\Charlie'] };
        await look();
        assert.deepEqual(await rows(), ['D:\\Alpha', 'D:\\Charlie']);
        await hold('D:\\Alpha');
        await p.key('Enter');
        assert.deepEqual([await rows(), await after()], [['D:\\Charlie'], [true, 'D:\\Delta']], 'nothing else goes, and what was written stays');
        await p.waitFor(t => document.querySelector('#toast').textContent === t, ko ? '다른 창에서 이미 뺀 항목입니다.' : 'Another window has already removed this entry.');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a folder row means its own folder after another window changed the list');
      } finally { await p.close(); }
    }

    // ---------- the same for the agents: a field, a question and a switch go on with the agent they belong to ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, providers: [agent('one', 'First'), agent('two', 'Second')] });
      handlers = { ...common(() => st), save: body => { st = { ...st, ...body }; return { ok: true }; } };
      const p = await openPage(browser.cdp);
      try {
        const look = await looking(p), names = () => p.evaluate(() => [...document.querySelectorAll('.pv-name')].map(x => x.textContent));
        const card = n => `details.provider:nth-child(${n})`, name = n => card(n) + ' [data-field="name"]';
        const bar = shown => p.waitFor(shown => document.querySelector('#savebar').hidden !== shown, shown, { what: shown ? 'the save bar for what was typed' : 'the end of the save' });
        await p.goto(base + '/' + ticket + '&section=providers');
        await p.waitFor(() => document.querySelectorAll('details.provider').length === 2);
        await p.click(name(1));
        st = { ...st, providers: [agent('one', 'First'), agent('two', 'Second elsewhere')] };
        await look();
        await p.type(name(1), 'First mine');
        await bar(true);
        await p.click('#m-save');
        await bar(false);
        assert.deepEqual(st.providers.map(x => x.name), ['First mine', 'Second elsewhere'], 'what was typed and what the other window saved');
        // It asks about one agent while another window changes the other.
        await p.click(card(2) + ' .pv-foot .danger');
        await p.waitFor(() => document.querySelector('#confirm').open);
        st = { ...st, providers: [agent('one', 'First elsewhere'), agent('two', 'Second elsewhere')] };
        await look();
        await p.click('#confirm-ok');
        await bar(true);
        assert.deepEqual(await names(), ['First elsewhere']);
        await p.click('#m-save');
        await bar(false);
        assert.deepEqual(st.providers.map(x => x.name), ['First elsewhere']);
        // The agent itself is gone: nothing is written to it or to another one, and the list shows what there is.
        st = { ...st, providers: [agent('one', 'First'), agent('two', 'Second')] };
        await look();
        await p.click(name(2));
        st = { ...st, providers: [agent('one', 'First')] };
        await look();
        await p.type(name(2), 'Nobody');
        assert.deepEqual([await names(), await p.evaluate(() => document.querySelector('#savebar').hidden)], [['First'], true]);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'an agent card means its own agent after another window changed the list');
      } finally { await p.close(); }
    }

    // ---------- an agent that is changed: everything that speaks of it says so at once, also the other cards ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, providers: [agent('one', 'Codex')] });
      handlers = { ...common(() => st), save: body => { st = { ...st, ...body }; return { ok: true }; } };
      const p = await openPage(browser.cdp);
      try {
        const card = n => `details.provider:nth-child(${n})`;
        const count = () => p.evaluate(() => document.querySelector('.provider-list + .hint').textContent);
        const tile = () => p.evaluate(tab => [...document.querySelectorAll('.tile')].find(t => t.querySelector('.tile-head').textContent.trim() === tab).innerText.split('\n').map(s => s.trim()).filter(Boolean).slice(1),
          ko ? '이 PC 에이전트' : 'This PC agents');
        const saved = async () => { await p.click('#m-save'); await p.waitFor(() => document.querySelector('#savebar').hidden); };
        await looking(p);
        await p.goto(base + '/' + ticket + '&section=providers');
        await p.waitFor(() => document.querySelector('details.provider[open]'));
        assert.equal(await count(), ko ? '1개 등록 · 1개 사용 중 · 최대 16개' : '1 registered · 1 in use · up to 16');
        await p.click(card(1) + ' [role="switch"][id$="-on"]');
        assert.equal(await count(), ko ? '1개 등록 · 0개 사용 중 · 최대 16개' : '1 registered · 0 in use · up to 16', 'the count follows the switch');
        // The overview tells an agent that is off from none at all.
        await p.click('#tab-home');
        const off = ko ? ['0개 사용 중', '1개 등록, 모두 꺼 둠'] : ['0 in use', '1 registered, all turned off'];
        assert.deepEqual(await tile(), off);
        await saved();
        assert.deepEqual([await tile(), st.providers[0].enabled], [off, false]);
        // Two agents of one tool: both say that they share a folder, by the name of the other, and neither once they no longer do.
        await p.click('#tab-providers');
        const twins = () => p.evaluate(() => [...document.querySelectorAll('details.provider [id$="-home-hint"]')].map(x => x.dataset.tone === 'warn' ? /[‘](.+?)[’]/.exec(x.textContent)[1] : ''));
        await p.click(await p.button(card(1) + ' .pv-foot', ko ? 'Codex 하나 더' : 'Another Codex'));
        await p.waitFor(() => document.querySelectorAll('details.provider[open]').length === 2);
        assert.deepEqual(await twins(), ['Codex 2', 'Codex']);
        await p.type(card(2) + ' [data-field="name"]', 'Work');
        assert.deepEqual(await twins(), ['Work', 'Codex'], 'under its new name');
        await p.type(card(2) + ' [data-field="home"]', 'C:\\Profiles\\work');
        assert.deepEqual(await twins(), ['', ''], 'each has a folder of its own');
        await p.type(card(1) + ' [data-field="home"]', 'c:/profiles/WORK/');
        await p.click(card(2) + ' .pv-foot .danger');
        await p.click('#confirm-ok');
        await p.waitFor(() => document.querySelectorAll('details.provider').length === 1);
        assert.deepEqual([await twins(), await count()], [[''], ko ? '1개 등록 · 0개 사용 중 · 최대 16개' : '1 registered · 0 in use · up to 16'], 'one is left');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'the count, the overview and the other cards follow an agent');
      } finally { await p.close(); }
    }

    // ---------- tools and models are looked for: what is written meanwhile stays, and what is found is kept wherever the owner is by then ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, providers: [{ ...agent('one', 'Codex'), manualOnly: true }] });
      const found = Promise.withResolvers(), models = Promise.withResolvers();
      handlers = { ...common(() => st), save: body => { st = { ...st, ...body }; return { ok: true }; }, detect: () => found.promise, models: () => models.promise };
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await looking(p);
        await p.goto(base + '/' + ticket + '&section=providers');
        await p.waitFor(() => document.querySelector('details.provider[open]'));
        await p.evaluate(() => { document.querySelector('details.provider details.adv').open = true; });
        await p.click('#pv-detect');
        await p.type('details.provider [id$="-add"]', 'typed-meanwhile');
        await p.evaluate(() => document.activeElement.setSelectionRange(5, 8));
        found.resolve({ providers: [agent('one', 'Codex'), { ...agent('claude', 'Claude Code'), host: 'claude', executable: 'C:\\Tools\\claude.exe' }] });
        await p.waitFor(() => document.querySelectorAll('details.provider').length === 2 && document.querySelector('#working').hidden);
        assert.deepEqual(await p.evaluate(() => { const f = document.activeElement; return [f.id.endsWith('-add'), f.value, f.selectionStart, f.selectionEnd, document.querySelector('details.provider details.adv').open]; }),
          [true, 'typed-meanwhile', 5, 8, true], 'the model ID being written');
        await p.key('Enter');
        const rows = () => p.evaluate(() => [...document.querySelectorAll('details.provider:first-child .mrow')].map(x => x.dataset.model));
        assert.deepEqual(await rows(), ['typed-meanwhile']);
        await p.click('#m-save');
        await p.waitFor(() => document.querySelector('#savebar').hidden);
        // Into the owner's own list, while they are in another tab.
        await p.click(await p.button('details.provider', ko ? '찾아서 목록에 넣기' : 'Find and add to list'));
        for (let i = 0; i < 100 && !count('models'); i++) await delay(20);
        await p.click('#tab-roots');
        models.resolve({ discovered: true, models: ['gpt-found'], modelEfforts: { 'gpt-found': ['low'] }, efforts: ['low'], defaultModel: 'gpt-found' });
        await p.waitFor(() => !document.querySelector('#savebar').hidden, null, { what: 'the models that were found, waiting to be saved' });
        assert.equal(await p.evaluate(() => document.querySelector('#tab-roots').getAttribute('aria-selected')), 'true');
        await p.click('#tab-providers');
        assert.deepEqual(await rows(), ['gpt-found', 'typed-meanwhile']);
        await p.click('#m-save');
        await p.waitFor(() => document.querySelector('#savebar').hidden);
        assert.deepEqual([st.providers[0].models, st.providers[0].modelEfforts], [['typed-meanwhile', 'gpt-found'], { 'gpt-found': ['low'] }]);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'what is written while tools are looked for stays, and models found in the background are kept');
      } finally { found.resolve({ providers: [] }); models.resolve({}); await p.close(); }
    }

    // ---------- the connection is one state: the header, the overview and its check say the same, also when the app itself does not answer ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true });
      handlers = common(() => st);
      const p = await openPage(browser.cdp);
      try {
        const look = await looking(p);
        const said = () => p.evaluate(() => ({ header: document.querySelector('#m-online').textContent,
          card: [...document.querySelectorAll('.tile')].find(t => t.querySelector('.tile-head').textContent.trim() === document.querySelector('#tab-server').innerText.trim())?.querySelector('.tile-value').textContent,
          check: document.querySelector('.checks li')?.className, message: document.querySelector('#m-msg').textContent }));
        const on = ko ? '연결됨' : 'Connected', off = ko ? '연결 안 됨' : 'Not connected';
        const silent = ko ? '이 PC의 마당에 연결할 수 없습니다. 꺼져 있다면 마당 앱 폴더의 Madang.exe로 켜세요.'
          : 'Could not reach Madang on this PC. If it is stopped, start it with Madang.exe in the Madang app folder.';
        const all = (state, message = '') => ({ header: state, card: state, check: state === on ? 'ok' : 'bad', message });
        // The overview's card is a button too: its name without the state it shows.
        const places = () => p.evaluate(states => [...document.querySelectorAll('button, a, input, select, summary')].filter(b => b.checkVisibility())
          .map(b => { const r = b.getBoundingClientRect(); return [b.id || states.reduce((t, s) => t.replace(s, ''), b.textContent.trim()), Math.round(r.left), Math.round(r.top)]; }), [off, on]);
        await p.goto(base + '/' + ticket + '&section=home');
        await p.waitFor(() => document.querySelector('.check-summary')?.dataset.tone === 'ok');
        // The focus stays on the button, so the tab is in hand.
        await p.click(await p.button('.checks-block', ko ? '다시 확인' : 'Check again'));
        await p.waitFor(() => document.querySelector('#working').hidden && document.querySelector('.checks-block button') === document.activeElement);
        assert.deepEqual(await said(), all(on));
        for (const [width, height] of [[1280, 900], [390, 780], [320, 700]]) {
          await p.resize(width, height, width < 600);
          st = { ...st, online: true };
          await look();
          const before = await places();
          for (const online of [false, true]) {
            st = { ...st, online };
            await look();
            assert.deepEqual(await said(), all(online ? on : off), 'the server alone, ' + width);
            assert.deepEqual(await places(), before, 'nothing moves, ' + width);
          }
          stopped = true;
          await look();
          assert.deepEqual(await said(), all(off, silent), 'the app itself, ' + width);
          assert.deepEqual(await places(), before, 'nothing moves for the notice, ' + width);
          // It stays on every tab until Madang answers again, and goes by itself.
          await p.evaluate(() => document.querySelector('#tab-roots').click());
          assert.equal((await said()).message, silent);
          await p.evaluate(() => document.querySelector('#tab-home').click());
          assert.deepEqual(await said(), all(off, silent));
          stopped = false;
          await look();
          assert.deepEqual(await said(), all(on), 'and back, ' + width);
        }
        // A message of another kind stays where it is while Madang goes and comes back.
        await p.resize(1280, 900, false);
        await p.click('#tab-server');
        await p.type('#pc-name', ' ');
        await p.click('#m-save');
        const other = await p.waitFor(() => document.querySelector('#m-msg').textContent);
        for (stopped of [true, false]) {
          await look();
          assert.deepEqual([(await said()).header, (await said()).message], [stopped ? off : on, other]);
        }
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'the header, the overview and its check show one connection state, and an app that stopped is named');
      } finally { stopped = false; await p.close(); }
    }

    // ---------- a save takes its time: what is changed meanwhile stays and waits for the next save ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, roots: ['D:\\Alpha', 'D:\\Bravo'], providers: [agent('one', 'First')] }), answer;
      handlers = { ...common(() => st), save: async body => {
        st = { ...st, ...body };
        answer = Promise.withResolvers();
        await answer.promise;
        return { ok: true };
      } };
      const p = await openPage(browser.cdp);
      // Presses Save, does something while the PC has saved but not answered yet, and lets the answer come.
      const during = async (button, act) => {
        answer = null;
        await p.click(button);
        for (let i = 0; i < 100 && !answer; i++) await delay(20);
        await act();
        answer.resolve();
        await p.waitFor(() => document.querySelector('#working').hidden && document.querySelector('#toast').textContent);
        await delay(100);
      };
      const now = sel => p.evaluate(sel => [document.querySelector(sel)?.value, document.querySelector('#savebar').hidden], sel);
      try {
        await p.goto(base + '/' + ticket + '&section=server');
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        await p.type('#pc-name', 'First saved');
        await during('#m-save', async () => {
          await p.type('#pc-name', 'Later edit');
          await p.evaluate(() => { const f = document.querySelector('#pc-name'); f.setSelectionRange(3, 3); f.here = true; });
        });
        assert.deepEqual(await now('#pc-name'), ['Later edit', false], 'a name written on during the save');
        assert.deepEqual(await p.evaluate(() => { const f = document.activeElement; return [f.here, f.selectionStart]; }), [true, 3], 'under the hands of whoever is writing');
        await during('#m-save', () => {});
        assert.deepEqual([...await now('#pc-name'), st.name], ['Later edit', true, 'Later edit']);
        // The status cannot be read right after the save: what was saved counts, and what came later still waits.
        await p.type('#pc-name', 'Third');
        const status = handlers.status;
        await during('#m-save', async () => { await p.type('#pc-name', 'Fourth'); handlers.status = () => { throw new Refusal('x'); }; });
        assert.deepEqual([...await now('#pc-name'), st.name, await p.evaluate(() => document.querySelector('#m-name').textContent)], ['Fourth', false, 'Third', 'Third']);
        handlers.status = status;
        await during('#m-save', () => {});
        // A folder taken out and an agent renamed meanwhile.
        await p.click('#tab-roots');
        await p.click('#opt-discover-git');
        await during('#m-save', () => p.click('.roots li:nth-child(2) button'));
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.root-path')].map(x => x.textContent)), ['D:\\Alpha']);
        assert.deepEqual([(await now('#pc-name'))[1], st.roots, st.discoverGit], [false, ['D:\\Alpha', 'D:\\Bravo'], true]);
        await during('#m-save', () => {});
        assert.deepEqual(st.roots, ['D:\\Alpha']);
        await p.click('#tab-providers');
        await p.type('details.provider [data-field="name"]', 'Second name');
        await during('#m-save', () => p.type('details.provider [data-field="name"]', 'Third name'));
        assert.deepEqual([await now('details.provider [data-field="name"]'), st.providers[0].name], [['Third name', false], 'Second name']);
        await during('#m-save', () => {});
        assert.equal(st.providers[0].name, 'Third name');
        // A path that is being typed and not added yet is no change to save. It stays all the same.
        await p.click('#tab-roots');
        await p.evaluate(() => { document.querySelector('#root-manual').closest('details').open = true; });
        await p.click('#opt-discover-git');
        await during('#m-save', () => p.type('#root-manual', 'D:\\Char'));
        assert.deepEqual(await now('#root-manual'), ['D:\\Char', true]);
        // A permission chosen while another one is being saved waits for its own save. Only the saved one is in force.
        await p.click('#tab-policy');
        await p.click('#permission-agent');
        await during('#m-save', () => p.click('#permission-develop'));
        assert.deepEqual([await p.evaluate(() => [document.querySelector('#permission input:checked').value, document.querySelector('#permission .badge:not(.mode-waits)').closest('.mode-card').dataset.mode, document.querySelector('#savebar').hidden]), st.permission],
          [['develop', 'agent', false], 'agent']);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'what is changed while a save runs is kept');
      } finally { answer?.resolve(); await p.close(); }
    }

    // ---------- what the overview offers to do takes its time: it ends where the owner is by then, not back on the overview ----------
    {
      const st = fresh({ configured: true, name: 'Desk', origin: 'http://localhost:24026', online: true, error: 'x', errorKind: 'local_port' }), answer = Promise.withResolvers();
      handlers = { ...common(() => st), 'local-port': () => answer.promise };
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket + '&section=home');
        await p.click('#home-problem button');
        await p.waitFor(() => !document.querySelector('#working').hidden);
        await p.click('#tab-roots');
        await p.evaluate(() => { document.querySelector('#root-manual').closest('details').open = true; });
        await p.type('#root-manual', 'D:\\Half');
        answer.resolve({ origin: 'http://localhost:24027' });
        await p.waitFor(() => document.querySelector('#working').hidden && document.querySelector('#toast').textContent);
        assert.deepEqual(await p.evaluate(() => [document.querySelector('#tab-roots').getAttribute('aria-selected'), document.querySelector('#root-manual')?.value]), ['true', 'D:\\Half']);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'an operation of the overview ends where the owner is');
      } finally { answer.resolve({}); await p.close(); }
    }

    // ---------- a look at moving to another server: what was being edited here is still there afterwards ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true, roots: ['D:\\Alpha'] });
      handlers = { ...common(() => st), save: body => { st = { ...st, ...body }; return { ok: true }; } };
      const p = await openPage(browser.cdp);
      try {
        const leaving = () => p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
        const move = async () => { await p.click(await p.button('#m-body', ko ? '다른 서버로 옮기기' : 'Move to another server')); await p.waitFor(() => !document.querySelector('#wizard').hidden); };
        const back = async () => {
          await p.click('#wiz-cancel');
          await p.waitFor(() => document.querySelector('#confirm').open);
          await p.click('#confirm-ok');
          await p.waitFor(() => !document.querySelector('#manage').hidden && document.querySelector('#working').hidden);
        };
        const now = () => p.evaluate(() => [document.querySelector('#pc-name')?.value, document.querySelector('#savebar').hidden]);
        await p.goto(base + '/' + ticket + '&section=server');
        await p.waitFor(() => document.querySelector('#pc-name')?.value === 'Desk');
        await p.type('#pc-name', 'Mine');
        await move();
        assert.equal(await leaving(), true, 'the edit still waits: closing the page asks first');
        // Another window saves meanwhile.
        st = { ...st, roots: ['D:\\Alpha', 'D:\\Beta'] };
        await back();
        assert.deepEqual(await now(), ['Mine', false]);
        await p.click('#m-save');
        await p.waitFor(() => document.querySelector('#savebar').hidden);
        assert.deepEqual([st.name, st.roots], ['Mine', ['D:\\Alpha', 'D:\\Beta']]);
        // With nothing to keep, nothing is kept.
        await move();
        assert.equal(await leaving(), false);
        await back();
        assert.deepEqual(await now(), ['Mine', true]);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'an edit outlives a look at moving to another server');
      } finally { await p.close(); }
    }

    // ---------- a connection code belongs to one server: with another address in the field neither it nor its way there is shown ----------
    {
      const draft = { v: 1, step: 1, furthest: 1, serverKind: 'pair', pairOrigin: '', draft: { name: 'Desk' } };
      handlers = { ...common(() => fresh({ name: 'Desk', wizard: draft })), pair: b => ({ code: b.origin.includes('//a.') ? '11112222' : '33334444', hostId: b.origin.includes('//a.') ? 'h1' : 'h2' }) };
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#pair-origin'));
        const get = ko ? '연결 코드 받기' : 'Get connection code', again = ko ? '새 코드 받기' : 'Get a new code';
        const now = () => p.evaluate(() => { const card = document.querySelector('.code-card'), b = document.querySelector('#pair-get');
          return [card?.checkVisibility() ? card.querySelector('.code').textContent : '', b.textContent.trim(), b.classList.contains('primary'), !!document.querySelector('.pair-note')?.checkVisibility()]; });
        await p.evaluate(() => { window.opened = []; HTMLAnchorElement.prototype.click = function () { window.opened.push(this.href); }; });
        const way = async () => { await p.click(await p.button('.code-card', ko ? '기존 작업 콘솔 열기' : 'Open the existing work console')); return p.evaluate(() => window.opened.splice(0)); };
        await p.type('#pair-origin', 'https://a.invalid');
        assert.deepEqual(await now(), ['', get, true, false]);
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('.code-card'));
        assert.deepEqual([await now(), await way()], [['1111 2222', again, false, false], ['https://a.invalid/console']]);
        await p.type('#pair-origin', 'https://b.invalid');
        await p.evaluate(() => { document.querySelector('#pair-origin').here = true; });
        assert.deepEqual(await now(), ['', get, true, false], 'the code of the first server is not shown for the second');
        await p.type('#pair-origin', 'https://a.invalid/');
        assert.deepEqual(await now(), ['1111 2222', again, false, false], 'its own address brings it back');
        await p.type('#pair-origin', 'https://b.invalid');
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('.code')?.textContent === '3333 4444');
        assert.deepEqual([last('pair').body.origin, await now(), await way()], ['https://b.invalid', ['3333 4444', again, false, false], ['https://b.invalid/console']]);
        // One that runs out while another address is being written goes without disturbing whoever writes.
        await p.type('#pair-origin', 'https://c.invalid');
        await p.evaluate(() => { document.querySelector('#pair-origin').here = true; window.realNow = Date.now; Date.now = () => window.realNow() + 16 * 60_000; });
        await delay(1300);
        assert.deepEqual([await now(), await p.evaluate(() => document.activeElement.here === true)], [['', get, true, false], true]);
        await p.type('#pair-origin', 'https://b.invalid');
        assert.equal((await now())[0], '', 'and is not offered again');
        // In sight it says so, and names the button that is there.
        await p.evaluate(() => { Date.now = window.realNow; });
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('.code'));
        await p.evaluate(() => { Date.now = () => window.realNow() + 16 * 60_000; });
        await p.waitFor(() => document.querySelector('.pair-note[data-kind="expired"]'));
        assert.deepEqual(await now(), ['', again, true, true]);
        assert.ok((await p.evaluate(() => document.querySelector('.pair-note').innerText)).includes(again));
        await p.type('#pair-origin', 'https://a.invalid');
        assert.deepEqual(await now(), ['', get, true, false], 'what is said about one server is not said about another');
        // The answers are about the server that was asked, not about the address written meanwhile.
        const pair = handlers.pair;
        const meanwhile = async (op, button) => {
          const go = Promise.withResolvers(), answer = handlers[op];
          handlers[op] = async b => { await go.promise; return answer(b); };
          await p.click(button);
          await p.waitFor(() => !document.querySelector('#working').hidden);
          await p.type('#pair-origin', 'https://b.invalid');
          go.resolve();
          await p.waitFor(() => document.querySelector('#working').hidden);
          handlers[op] = answer;
        };
        await p.evaluate(() => { Date.now = window.realNow; });
        await meanwhile('pair', '#pair-get');
        assert.deepEqual([last('pair').body.origin, await now(), await p.evaluate(() => document.querySelector('#pair-origin').value)], ['https://a.invalid', ['', get, true, false], 'https://b.invalid']);
        await p.type('#pair-origin', 'https://a.invalid');
        assert.deepEqual(await now(), ['1111 2222', again, false, false]);
        handlers['pair-confirm'] = b => ({ ok: true, origin: b.origin, hostId: b.hostId });
        await meanwhile('pair-confirm', '#pair-confirm');
        assert.deepEqual([last('pair-confirm').body.origin, await now(), await p.evaluate(() => !document.querySelector('.ready'))], ['https://a.invalid', ['', get, true, false], true], 'the approval of the first server');
        handlers.pair = b => b.origin === 'https://a.invalid' ? { approved: true, hostId: 'h1' } : pair(b);
        await p.type('#pair-origin', 'https://a.invalid');
        await p.click('#pair-get');
        await p.waitFor(() => document.querySelector('.ready .mono')?.textContent === 'https://a.invalid', null, { what: 'the approval found again' });
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a connection code is shown only with the address it belongs to');
      } finally { await p.close(); }
    }

    // ---------- a server that is being made: its kind stays chosen until the answer is there ----------
    {
      const answer = Promise.withResolvers();
      handlers = { ...common(() => fresh({ name: 'Desk', cloud: { accounts: [{ id: 'a1', name: 'Fixture' }] }, wizard: { v: 1, step: 1, furthest: 1, serverKind: 'cloud', draft: { name: 'Desk' } } })), deploy: () => answer.promise };
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#cf-create'));
        await p.click('#cf-create');
        await p.waitFor(() => !document.querySelector('#working').hidden);
        await p.evaluate(() => document.querySelector('.choice[data-kind="pair"]').scrollIntoView({ block: 'center' }));
        await press(p, '.choice[data-kind="pair"]');
        answer.reject(new Refusal('x'));
        await p.waitFor(() => document.querySelector('#working').hidden);
        const shown = () => p.evaluate(() => [document.querySelector('input[name="server-kind"]:checked').value, !!document.querySelector('#cf-create'), !!document.querySelector('#pair-origin')]);
        assert.deepEqual(await shown(), ['cloud', true, false], 'the choice and what stands below it');
        await p.click('.choice[data-kind="pair"]');
        assert.deepEqual(await shown(), ['pair', false, true]);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a server that is being made keeps its kind chosen');
      } finally { await p.close(); }
    }

    // ---------- servers are looked for in one Cloudflare account: what is found there is taken over there ----------
    {
      const answer = Promise.withResolvers(), origin = 'https://madang.first.workers.dev';
      handlers = { ...common(() => fresh({ name: 'Desk', cloud: { accounts: [{ id: 'a1', name: 'First' }, { id: 'b1', name: 'Second' }] }, wizard: { v: 1, step: 1, furthest: 1, serverKind: 'cloud', draft: { name: 'Desk' } } })),
        'cloud-workers': () => answer.promise, 'cloud-recover': () => ({ origin, configured: true }) };
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#cf-create'));
        await p.click('input[name="cf-account"][value="a1"]');
        await p.click('#cf-existing summary');
        await p.click('#cf-find');
        await p.waitFor(() => !document.querySelector('#working').hidden);
        await p.evaluate(() => document.querySelector('input[name="cf-account"][value="b1"]').scrollIntoView({ block: 'center' }));
        await press(p, 'input[name="cf-account"][value="b1"]');
        answer.resolve({ workers: [{ name: 'madang', origin }] });
        await p.waitFor(() => document.querySelector('[data-own="madang"]'));
        assert.equal(await p.evaluate(() => document.querySelector('input[name="cf-account"]:checked').value), 'a1', 'the account the list is of');
        await p.click('[data-own="madang"]');
        await p.waitFor(() => document.querySelector('#confirm').open);
        assert.ok((await p.evaluate(() => document.querySelector('#confirm').innerText)).includes(origin));
        await p.click('#confirm-ok');
        await p.waitFor(() => document.querySelector('#owner-done'));
        assert.deepEqual(last('cloud-recover').body, { accountId: 'a1', name: 'madang' }, 'the server that was named');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a server that was found is taken over in its own account');
      } finally { await p.close(); }
    }

    // ---------- a master password that is being set stands still: no other one is taken for it ----------
    {
      const asked = [];
      handlers = { ...common(() => fresh({ name: 'Desk', pendingOrigin: 'https://madang.fixture.workers.dev', wizard: { v: 1, step: 1, furthest: 1, serverKind: 'cloud', deployName: 'madang', draft: { name: 'Desk' } } })),
        'owner-status': () => ({ configured: false, locked: false }), 'owner-setup': () => { const answer = Promise.withResolvers(); asked.push(answer); return answer.promise; } };
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#owner-setup #owner-pw2'));
        const sent = 'the one that is sent';
        const now = () => p.evaluate(() => ['#owner-pw', '#owner-pw2'].map(s => document.querySelector(s).value));
        const meddle = async () => {
          await p.waitFor(() => !document.querySelector('#working').hidden);
          await press(p, '#owner-pw2');
          await p.send('Input.insertText', { text: ' and more' });
          await press(p, '#owner-pw-make');
          await delay(100);
          return now();
        };
        await p.type('#owner-pw', sent);
        await p.type('#owner-pw2', sent);
        await p.key('Enter');
        assert.deepEqual(await meddle(), [sent, sent]);
        asked[0].reject(new Refusal('x', 'password'));
        await p.waitFor(() => document.querySelector('#owner-note').textContent && document.querySelector('#working').hidden);
        // It was refused: what was typed is there to be corrected, and the focus is where it was.
        assert.deepEqual([await now(), await p.evaluate(() => document.activeElement.id)], [[sent, sent], 'owner-pw2']);
        await p.click('#owner-set');
        assert.deepEqual(await meddle(), [sent, sent]);
        asked[1].resolve({ configured: true, set: true });
        await p.waitFor(() => document.querySelector('#owner-done'));
        assert.deepEqual(calls.filter(c => c.op === 'owner-setup').map(c => c.body.password), [sent, sent]);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a master password that is being set stands still');
      } finally { await p.close(); }
    }

    // ---------- the last save of the setup: nothing on its page can be changed while it runs ----------
    {
      const answer = Promise.withResolvers();
      handlers = { ...common(() => fresh({ name: 'Desk', wizard: { v: 1, step: 5, furthest: 5, serverKind: 'pair', pairOrigin: 'https://srv.invalid', pairApproved: true, pairHostId: 'h9', origin: 'https://srv.invalid', draft: { name: 'Desk' } } })), save: () => answer.promise };
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#wiz-startup #opt-auto'));
        await p.click('#wiz-next');
        for (let i = 0; i < 100 && !count('save'); i++) await delay(20);
        await press(p, '#opt-auto');
        assert.deepEqual([await p.evaluate(() => document.querySelector('#opt-auto').checked), last('save').body.autoStart], [false, false], 'the switch shows what is being saved');
        answer.reject(new Refusal('x'));
        await p.waitFor(() => document.querySelector('#wiz-msg').textContent && document.querySelector('#working').hidden);
        await p.click('#opt-auto');
        assert.equal(await p.evaluate(() => document.querySelector('#opt-auto').checked), true, 'after a save that failed it can be changed again');
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'the last page of the setup waits for its save');
      } finally { await p.close(); }
    }

    // ---------- a move to another server takes along what another window has saved since it began ----------
    {
      let st = fresh({ configured: true, name: 'Desk', origin: 'https://old.invalid', online: true, roots: ['D:\\Alpha', 'D:\\Bravo'], permission: 'develop', revision: '1',
        wizard: { v: 1, step: 5, furthest: 5, switching: true, serverKind: 'pair', pairOrigin: 'https://new.invalid', pairApproved: true, pairHostId: 'h9', origin: 'https://new.invalid', draft: { name: 'Desk' } } });
      let refused = false;
      handlers = { ...common(() => st), save: body => {
        if (body.revision !== st.revision) throw new Refusal('x', 'settings_changed');
        if (!refused) { refused = true; throw new Refusal('not yet'); }
        st = { ...st, ...body, revision: '3', wizard: null };
        return { ok: true };
      } };
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#wiz-startup #opt-auto'));
        await p.click('#opt-auto');
        // Another window removes one folder, adds another, renames this PC and changes its permission.
        st = { ...st, revision: '2', name: 'Desk 2', roots: ['D:\\Alpha', 'D:\\Charlie'], permission: 'agent' };
        const saved = () => { const { name, origin, roots, permission, autoStart } = last('save').body; return { name, origin, roots, permission, autoStart }; };
        // The new server and the permission there are this setup's own: it starts at ‘Read only’, whatever it is here, and the review says both.
        const want = { name: 'Desk 2', origin: 'https://new.invalid', roots: ['D:\\Alpha', 'D:\\Charlie'], permission: 'read', autoStart: true };
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#wiz-msg').textContent && document.querySelector('#working').hidden);
        // Only what the review has shown is saved: first it shows what changed since.
        assert.equal(count('save'), 0);
        assert.deepEqual(await p.evaluate(list => list.map(x => document.querySelector('#wiz-body').innerText.includes(x)), ['Desk 2', 'Alpha', 'Bravo', 'Charlie', ko ? '지금은 ‘에이전트 기본 권한’입니다.' : 'It is ‘Agent default permissions’ now.']), [true, true, false, true, true]);
        await p.click('#wiz-next');
        for (let i = 0; i < 100 && !refused; i++) await delay(20);
        await p.waitFor(() => document.querySelector('#wiz-msg').textContent && document.querySelector('#working').hidden);
        assert.deepEqual(saved(), want);
        // A save that failed is sent again the same way.
        await p.click('#wiz-next');
        await p.waitFor(() => document.querySelector('#wiz-foot').hidden);
        assert.deepEqual(saved(), want);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a move takes along what another window saved meanwhile');
      } finally { await p.close(); }
    }

    // ---------- a job gives the focus back to its button, so it can be tried again from the keyboard ----------
    {
      handlers = { ...common(() => fresh({ configured: true, name: 'Desk', origin: 'https://srv.invalid', online: true,
        providers: [{ id: 'one', name: 'One', host: 'codex', executable: 'C:\\Tools\\codex.exe', home: '', args: [], models: [], enabled: true }] })), login: () => { throw new Refusal('x'); } };
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket + '&section=providers');
        await p.waitFor(() => document.querySelector('.login-row button'));
        await p.evaluate(() => { document.querySelector('details.provider').open = true; document.querySelector('.login-row button').focus(); });
        for (const tries of [1, 2]) {
          await p.key('Enter');
          await p.waitFor(() => document.querySelector('#m-msg').textContent && document.querySelector('#working').hidden);
          assert.deepEqual([count('login'), await p.evaluate(() => document.activeElement.textContent)], [tries, await p.evaluate(() => document.querySelector('.login-row button').textContent)]);
        }
        console.log('PASS', lang, 'a sign-in that fails at once keeps the focus');
      } finally { await p.close(); }
    }

    // ---------- a field that was refused: the reason in sight, tied to the field, gone once it is edited; a draft that failed is sent again ----------
    {
      let refused = 0;
      handlers = { ...common(() => fresh({ name: 'Desk' })), draft: b => { if (b.wizard?.draft.name === 'Other' && !refused++) throw new Refusal('x'); return {}; } };
      calls.length = 0;
      const p = await openPage(browser.cdp);
      try {
        await p.goto(base + '/' + ticket);
        await p.waitFor(() => document.querySelector('#pc-name'));
        for (const [width, height] of [[1280, 800], [390, 640], [360, 800]]) {
          await p.resize(width, height, width < 600);
          await p.evaluate(() => { const f = document.querySelector('#pc-name'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); f.focus(); });
          await p.key('Enter');
          await p.waitFor(() => document.querySelector('#wiz-msg').textContent);
          await delay(500);
          assert.deepEqual(await p.evaluate(() => {
            const field = document.querySelector('#pc-name'), top = el => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + 20, r.top + r.height / 2)?.id; };
            return [top(document.querySelector('#wiz-msg')), top(field), document.activeElement === field, field.getAttribute('aria-invalid'),
              field.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id).textContent).join(' ').includes(document.querySelector('#wiz-msg').textContent)];
          }), ['wiz-msg', 'pc-name', true, 'true', true], String(width));
          await p.type('#pc-name', 'Other');
          assert.deepEqual(await p.evaluate(() => [document.querySelector('#wiz-msg').textContent, document.querySelector('#pc-name').getAttribute('aria-invalid'),
            document.querySelector('#pc-name').getAttribute('aria-describedby')]), ['', null, 'pc-name-hint']);
        }
        for (let i = 0; i < 40 && !refused; i++) await delay(50);
        await delay(100);
        const sent = count('draft');
        await p.evaluate(() => dispatchEvent(new Event('pagehide')));
        await delay(200);
        assert.deepEqual([refused, count('draft') - sent, last('draft').body.wizard.draft.name], [2, 1, 'Other']);
        assert.deepEqual(p.errors, []);
        console.log('PASS', lang, 'a refused field and a draft that could not be kept');
      } finally { await p.close(); }
    }
  }
} finally {
  await browser.close();
  server.close();
}
