// Opt-in browser test of a PC in the chooser: what its agents may do, its ‘No project’ card, and the room that card opens with its
// permission panel.
//   node test/console-workspace-browser.mjs            (finds Edge or Chrome)
//   CONSOLE_BROWSER=path\to\msedge.exe node test/console-workspace-browser.mjs
// Everything is disposable: a loopback Madang server, a simulated PC whose catalog lists the reserved 'pc-workspace' project plus one
// ordinary folder, and a headless browser with a fresh profile and no outbound network. No agent is launched, and no installed copy
// or real account is used. The browser helpers and the server fixture are shared with the main smoke test.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './server-fixture.mjs';
import { api } from './server-client.mjs';
import { manager, takeOver } from './trust-fixture.mjs';
import { findBrowser, launchBrowser, openPage } from './console-browser.mjs';

const sha = s => createHash('sha256').update(s).digest('hex');
const fresh = () => randomBytes(32).toString('base64url');
const READ = 'PC agents only read. You can still attach files and make folders yourself.';
const ALL = 'PC agents do anything the PC’s user account can, outside the project too, without approval.';

async function scenario(executable, log) {
  const f = await fixture();
  let b;
  try {
    f.initDisposable();
    await f.start({ test: true });
    const base = f.base;
    const root = JSON.parse(readFileSync(join(f.home, 'secrets.json'), 'utf8')).PC_KEY;
    const json = async (path, headers, body, status = 200) => {
      const r = await fetch(base + path, { method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
      const text = await r.text();
      assert.equal(r.status, status, path + ' ' + text.slice(0, 200));
      return { data: text ? JSON.parse(text) : null, cookie: r.headers.get('set-cookie')?.split(';')[0] };
    };
    const admin = async body => (await json('/console/admin', { Authorization: 'Bearer ' + root }, body)).data;

    const hostId = 'desk', hostToken = fresh();
    const provider = { id: 'work', name: 'Work agent', host: 'codex', available: true, model: 'gpt-default',
      effort: 'medium', models: ['gpt-default'], efforts: ['medium'] };
    // The PC lists the reserved workspace among its projects, alongside one ordinary folder project.
    const catalog = { hostId, name: 'Desk PC', permission: 'read',
      projects: [{ id: 'pc-workspace', name: 'This PC' }, { id: 'docs', name: 'Docs' }],
      providers: [provider, { ...provider, id: 'solo', name: 'Codex' }] };
    const says = more => json('/device/v1/sync', { Authorization: 'Bearer ' + hostToken }, { hostId, catalog: { ...catalog, ...more } });

    // The PC is registered before setup, so this is the usual flow (no first-password handoff screen).
    const setup = fresh(), password = fresh();
    await admin({ op: 'setup', hash: sha(setup) });
    await admin({ op: 'host', hostId, name: 'Desk PC', hash: sha(hostToken) });
    await says();

    b = await launchBrowser(executable);
    const p = await openPage(b.cdp, { locale: 'en-US' });
    // What the simulated PC cannot do by itself: be away, or have its list unread, or late on a page that has just been loaded.
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const how = /\\/console\\/api\\/hosts(\\?|$)/.test(String(input?.url || input)) && (window.__hosts || sessionStorage.hosts);
        if (how === 'unread') throw new TypeError('offline');
        if (how === 'late') await new Promise(come => { window.__come = come; });
        const answer = await real(input, init);
        if (how !== 'away') return answer;
        const data = await answer.json();
        for (const h of data.hosts) h.online = false;
        return new Response(JSON.stringify(data), { status: answer.status });
      };
    })();` });
    const reload = how => p.evaluate(how => { window.__hosts = how; return window.madangFleet.reload(); }, how);
    const text = sel => p.evaluate(sel => document.querySelector(sel)?.textContent, sel);
    const selector = '.project-cell[data-key="pc-workspace"]';
    const stepErrors = what => assert.deepEqual(p.errors, [], what + ': page errors');

    // Set the master password through the one-time setup link, then land in the signed-in console.
    await p.goto(base + '/console#setup=' + setup);
    await p.waitFor(() => document.querySelector('#security')?.open && !location.hash, null, { what: 'setup dialog' });
    await p.click('label:has(> input[name=pw-mode][value=manual])');
    await p.type('#new-password', password);
    await p.type('#confirm', password);
    await p.click('#sec-submit');
    await p.waitFor(() => !document.querySelector('#app').hidden, null, { what: 'console after setup' });
    await p.waitFor(() => [...document.querySelectorAll('.project-name')].some(n => n.textContent === 'Docs'),
      null, { what: 'PC projects listed' });

    // 1. The reserved entry is an ordinary card above the heading of the projects.
    const ws = await p.evaluate(selector => {
      const cell = document.querySelector(selector), grid = cell.parentElement, section = cell.closest('.host');
      return { name: cell.querySelector('.project-name').textContent, sub: cell.querySelector('.project-id').textContent,
        open: cell.querySelector('button.project').getAttribute('aria-label'), description: cell.querySelector('button.project').getAttribute('aria-description'),
        rooms: cell.querySelector('.project-rooms').textContent, menu: cell.querySelector('.project-more').checkVisibility(),
        above: !!(grid.compareDocumentPosition(section.querySelector('.host-sub')) & 4), cards: [...section.querySelectorAll('.project-grid')].map(g => [...g.querySelectorAll('.project-name')].map(n => n.textContent)),
        tools: [...section.querySelectorAll('.host-tools .tool')].map(li => li.textContent),
        said: [...section.querySelectorAll('.host-name, .host-meta, .host-sub')].map(n => n.textContent),
        count: document.querySelector('#projects-count').textContent, lede: document.querySelector('#projects-lede').textContent };
    }, selector);
    assert.equal(ws.name, 'No project');
    assert.equal(ws.sub, 'Starts without choosing a folder');
    assert.equal(ws.description, ws.sub, 'the visible explanation is available to screen readers');
    assert.equal(ws.open, 'No project · Open main room · PC Desk PC');
    assert.equal(ws.rooms, 'New room');
    assert.deepEqual([ws.above, ws.cards, ws.menu], [true, [['No project'], ['Docs']], false]);
    assert.deepEqual(ws.said, ['PC Desk PC', 'Online', 'Projects (folders)']);
    assert.equal(ws.count, '1 project · 1 of 1 PC online');
    assert.equal(ws.lede, 'A room is a conversation with your agents. A project is the PC folder they work in.');
    assert.deepEqual(ws.tools.sort(), ['Codexgpt-default', 'Work agentCodex · gpt-default']);
    const search = value => p.evaluate(value => {
      const f = document.querySelector('#project-filter'); f.value = value; f.dispatchEvent(new Event('input'));
      return [...document.querySelectorAll('.project-grid .project-name')].map(n => n.textContent);
    }, value);
    for (const term of ['No project', '프로젝트 없음']) assert.deepEqual(await search(term), ['No project']);
    assert.doesNotMatch(await text('#projects-count'), /found/, 'not ‘0 found’ beside the card it found');
    assert.deepEqual(await search('PC workspace'), []);
    assert.deepEqual(await search(''), ['No project', 'Docs']);
    await says({ projects: catalog.projects.slice(0, 1) });
    await reload();
    assert.match(await text('.host-none'), /^No projects yet\. Start right away with ‘No project’/);
    assert.match(await text('#projects-count'), /^0 projects · /);
    await says();
    await reload();
    stepErrors('cards and search');
    log('PASS ordinary first card, both search languages, empty state and folder-only counts');

    // 2. What agents may do is told once, at the PC, and follows what the PC reports.
    const permission = () => text('.host-perm');
    assert.equal(await permission(), 'PC permission: Read only · ' + READ);
    await says({ permission: 'access' });
    await reload();
    assert.equal(await permission(), 'PC permission: Full access · ' + ALL);
    assert.equal(await p.evaluate(() => /access|permission/i.test(document.querySelector('.project-grid').textContent)), false, 'a project has none of its own');
    await reload('away');
    assert.equal(await permission(), 'PC permission: Full access · last known · ' + ALL);
    assert.equal(await text('.host-meta'), 'Offline');
    await reload('unread');
    assert.equal(await permission(), 'PC permission: Full access · last known · ' + ALL);
    assert.match(await text('#projects-count'), /could not load the latest list$/);
    await says();
    await reload();
    assert.equal(await permission(), 'PC permission: Read only · ' + READ);

    const layout = () => p.evaluate(selector => {
      const cell = document.querySelector(selector), next = document.querySelector('.project-cell[data-key="docs"]');
      const a = cell.getBoundingClientRect(), b = next.getBoundingClientRect();
      return { widths: [a.width, b.width], above: a.bottom < b.top,
        fits: [cell, next].every(n => n.scrollWidth <= n.clientWidth + 1) && document.documentElement.scrollWidth <= innerWidth + 1,
        buttons: [cell, next].flatMap(n => [...n.querySelectorAll('button:not([hidden])')]).every(n => n.offsetWidth >= 44 && n.scrollWidth <= n.clientWidth + 1) };
    }, selector);
    const checkLayout = async width => {
      const m = await layout(), label = JSON.stringify(m);
      assert.ok(Math.abs(m.widths[0] - m.widths[1]) < 1 && m.above && m.fits && m.buttons, label);
      log('PASS layout at ' + width + 'px: ' + label);
    };
    for (const width of [1280, 390, 320]) {
      await p.resize(width, 800, width < 600);
      await delay(80);
      await checkLayout(width);
    }
    await p.resize(1280, 900, false);
    await p.evaluate(s => document.querySelector(s + ' .project').focus(), selector);
    for (const css of [selector + ' .project-rooms', '.project-cell[data-key="docs"] .project']) {
      await p.key('Tab');
      assert.equal(await p.evaluate(s => document.activeElement.matches(s), css), true, 'Tab to ' + css);
    }
    await p.key('Home');
    assert.equal(await p.evaluate(s => document.activeElement.matches(s + ' .project'), selector), true);
    stepErrors('the PC and its cards');
    log('PASS the PC tells its permission, also away and unread; equal cards and keyboard order');

    // 3. Opening the workspace creates a room on the reserved project.
    await p.evaluate(() => {
      window.__openingNotices = [];
      const status = document.querySelector('#status');
      new MutationObserver(() => window.__openingNotices.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
    });
    await p.click(selector + ' .project');
    await p.waitFor(() => document.querySelector('#projects').hidden && document.querySelector('#rooms').value,
      null, { what: 'workspace room open' });
    const job = await p.evaluate(() => document.querySelector('#rooms').value);
    const openingNotices = await p.evaluate(() => window.__openingNotices);
    assert.ok(openingNotices.includes('Opening room ‘No project · Main room’…') && openingNotices.includes('Opened room ‘No project · Main room’.'), JSON.stringify(openingNotices));
    const node = await json('/console/api/auth/password', { Origin: base }, { password });
    const owner = { Origin: base, Cookie: node.cookie, 'X-CSRF-Token': node.data.csrf };
    const snap = (await json('/console/api/room?job=' + job, owner)).data;
    assert.deepEqual([snap.projectId, snap.permission], ['pc-workspace', 'read'], 'the workspace room is on project pc-workspace');
    stepErrors('workspace room');
    log('PASS opening the workspace starts a room on project pc-workspace');

    // 4. The panel of the room says what the PC allows and where that is changed. It sets nothing.
    await p.waitFor(() => document.querySelector('#permissions')?.checkVisibility(), null, { what: 'permission panel' });
    const panel = () => p.evaluate(() => {
      const shown = [...document.querySelectorAll('#permissions p')].filter(n => n.checkVisibility()).map(n => n.textContent), link = document.querySelector('.perm-where a');
      return { shown, link: link?.getAttribute('href') || '', controls: [...document.querySelectorAll('#permissions :is(button, input, select, details)')].filter(n => n.checkVisibility()).length };
    });
    const where = 'For all projects and rooms on PC Desk PC. Changed on that PC, in This PC settings → Permissions.';
    const dots = 'What a Dot may do on the PC is set in Ilson.';
    assert.deepEqual(await panel(), { shown: ['PC permission Read only', READ, where, dots], link: 'madang://settings/policy', controls: 0 });
    for (const width of [390, 320]) {
      await p.resize(width, 740, true);
      await delay(100);
      assert.equal(await p.evaluate(() => [document.documentElement, document.querySelector('#permissions')].every(n => n.scrollWidth <= n.clientWidth + 1)), true, 'the panel fits at ' + width + 'px');
    }
    await p.resize(1280, 900, false);

    // The PC changes its permission while an instruction is being written: nothing is sent under the old one, and the page shows the new one.
    assert.equal(await text('#compose-note'), 'Visible to the whole room', 'it holds nobody yet');
    await p.evaluate(() => [...document.querySelectorAll('#targets label')].find(n => /Work agent/.test(n.textContent)).click());
    assert.equal(await text('#compose-note'), 'Visible to the whole room · PC permission: Read only');
    await p.type('#body', 'Look at notes.md');
    await p.waitFor(() => !document.querySelector('#submit').disabled, null, { what: 'ready to send' });
    await says({ permission: 'ask-write' });
    await p.click('#submit');
    await p.waitFor(() => document.querySelector('#status').textContent === 'The PC’s permission changed, so nothing was sent. Check it, then send again.', null, { what: 'the refusal' });
    await p.waitFor(() => document.querySelector('.perm-name').textContent === 'Ask before editing', null, { what: 'the new permission' });
    assert.match(await text('#compose-note'), / · PC permission: Ask before editing$/);
    assert.equal(await p.evaluate(() => document.querySelector('#body').value), 'Look at notes.md', 'what was written stays');
    await p.click('#submit');
    await p.waitFor(() => document.querySelector('#body').value === '' && [...document.querySelectorAll('#history pre')].some(n => n.textContent === 'Look at notes.md'), null, { what: 'sent again' });
    stepErrors('permission panel');
    log('PASS the panel shows the PC’s permission and sets nothing; a change at the PC holds a message back once');

    // 5. The side action of the card creates a named room; its count fits on a narrow phone.
    await p.click('#projects-toggle');
    await p.waitFor(() => !document.querySelector('#projects').hidden);
    await p.click(selector + ' .project-rooms');
    await p.waitFor(() => document.querySelector('#fleet-rooms')?.open);
    assert.equal(await text('.room-list .room-pick-name'), 'Main room');
    await p.type('#fleet-room-name', 'Planning');
    await p.click('#fleet-rooms button[type=submit]');
    await p.waitFor(() => document.querySelector('#rooms').selectedOptions[0]?.textContent === 'No project · Planning');
    assert.match(await p.evaluate(() => document.title), /No project · Planning · PC Desk PC/);
    await p.click('#projects-toggle');
    await p.waitFor(() => !document.querySelector('#projects').hidden);
    await p.resize(320, 740, true);
    const at320 = await p.evaluate(s => {
      const count = document.querySelector(s + ' .project-rooms-count');
      return { count: count.textContent, visible: count.checkVisibility() && count.getBoundingClientRect().right <= innerWidth,
        rooms: [...document.querySelectorAll('.open-room')].map(n => n.querySelector('.open-room-name').textContent + ' / ' + n.querySelector('.open-room-place').textContent) };
    }, selector);
    assert.deepEqual([at320.count, at320.visible], ['2', true]);
    assert.deepEqual(at320.rooms.sort(), ['Main room / No project', 'Planning / No project']);
    await checkLayout(320);
    log('PASS named and unnamed room names; the room count remains visible at 320 px');

    // 6. A room of the command line, connected to it: the notice names the PC, and stays.
    await p.resize(1280, 900, false);
    const made = (await api(f).requestRpc(root, 'tools/call', { name: 'mail_admin', arguments: { action: 'room-register', job: 'tools/check' } })).json();
    assert.ok(made.result && !made.result.isError, JSON.stringify(made));
    await reload();
    await p.click('#refresh');
    await p.waitFor(() => document.querySelector('.open-room-link:not([hidden])'), null, { what: 'the room of the command line' });
    await p.click('.open-room-link:not([hidden])');
    await p.waitFor(() => document.querySelector('#fleet-connect')?.open, null, { what: 'connect window' });
    await p.evaluate(() => { const s = document.querySelector('#fleet-connect-project'); s.value = 'desk/pc-workspace'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await p.click('#fleet-connect button[type=submit]');
    await p.waitFor(() => document.querySelector('#status').textContent === 'Connected room ‘check’ to PC Desk PC.', null, { what: 'the notice' });
    await p.waitFor(() => [...document.querySelectorAll('.open-room')].some(n => n.querySelector('.open-room-name').textContent === 'check'
      && /^No project · PC Desk PC · /.test(n.querySelector('.open-room-meta').textContent)), null, { what: 'its new name' });
    stepErrors('connecting');
    log('PASS a room of the command line is connected to the PC without a folder in words that fit');

    // Console settings opened before the list of PCs has come: the name of the open room follows with the list.
    await p.click('.project-cell[data-key="docs"] .project');
    await p.waitFor(() => document.querySelector('#rooms').selectedOptions[0]?.textContent === 'Docs · Main room', null, { what: 'the room of a folder' });
    await p.evaluate(() => { sessionStorage.hosts = 'late'; location.reload(); });
    await p.waitFor(() => window.__come && !document.querySelector('#app').hidden && document.querySelector('#rooms').value, null, { what: 'the page without its PCs' });
    await p.click('#nav-open');
    assert.equal(await text('.nav-where-room'), 'Loading project · Main room');
    await p.evaluate(() => { sessionStorage.removeItem('hosts'); window.__come(); });
    await p.waitFor(() => document.querySelector('.nav-where-room').textContent === 'Docs · Main room · PC Desk PC', null, { what: 'its name in Console settings' });
    stepErrors('a late list');
    log('PASS Console settings name the open room as soon as the list of PCs has come');

    assert.deepEqual(p.requests.filter(u => !u.startsWith(base) && !/^(about:|data:|blob:)/.test(u)), [],
      'no request left the loopback server');
    await p.close();

    // 7. A registered phone that may only view sees all of it, makes no room and sends nothing.
    const other = fresh();
    await admin({ op: 'host', hostId: 'spare', name: 'Spare PC', hash: sha(other) });
    await json('/device/v1/sync', { Authorization: 'Bearer ' + other }, { hostId: 'spare',
      catalog: { ...catalog, hostId: 'spare', name: 'Spare PC', permission: 'access', projects: [catalog.projects[0]] } });
    const keys = await takeOver(f), security = manager(f.base, f.base, root, keys);
    const viewer = await openPage(b.cdp, { locale: 'en-US', width: 320, height: 740, mobile: true });
    await viewer.send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Android) Mobile', acceptLanguage: 'en-US' });
    await viewer.goto(f.base + '/console');
    await viewer.waitFor(() => !document.querySelector('#login').hidden);
    await viewer.type('#password', password);
    await viewer.click('#login-submit');
    await viewer.waitFor(() => document.querySelector('#trust-name').getClientRects().length);
    await viewer.type('#trust-name', 'Test viewer');
    await viewer.click('#trust-apply');
    const code = await viewer.waitFor(() => document.querySelector('#trust-code').textContent.replace(/\D/g, '') || null);
    const request = (await security()).requests.find(r => r.code === code);
    assert.ok(request);
    await security({ action: 'approve', id: request.id, access: 'view' });
    await viewer.waitFor(() => window.madangAccess === 'view' && !document.querySelector('#app').hidden && document.querySelector('#rooms').options.length);
    await viewer.click('#projects-toggle');
    await viewer.waitFor(() => !document.querySelector('#projects').hidden && document.querySelector('#host-spare')?.checkVisibility());
    const at = (id, sel) => `.host:has(#host-${id}) ${sel}`, start = viewer.requests.length;
    const seen = await viewer.evaluate(([desk, spare, cell]) => [desk, spare].map(s => [document.querySelector(s + ' .host-perm strong').textContent,
      document.querySelector(s + ' ' + cell + ' .project-open').textContent, document.querySelector(s + ' ' + cell + ' .project-rooms').checkVisibility()]),
    [at('desk', ''), at('spare', ''), selector]);
    assert.deepEqual(seen, [['Ask before editing', 'Open main room', true], ['Full access', 'No room is open yet', false]]);
    await viewer.click(at('spare', selector + ' .project'));
    await viewer.waitFor(() => document.querySelector('#status').textContent === 'No room is open yet. This device cannot create one.');
    assert.equal(await viewer.evaluate(() => document.querySelector('#projects').hidden), false);
    await viewer.click(at('desk', selector + ' .project'));
    await viewer.waitFor(j => document.querySelector('#projects').hidden && document.querySelector('#rooms').value === j && document.querySelector('#permissions').checkVisibility(), job, { what: 'view-only permission panel' });
    assert.deepEqual(await viewer.evaluate(() => [document.querySelector('.perm-name').textContent, !!document.querySelector('.perm-where a'),
      [...document.querySelectorAll('#permissions :is(button, input, select)')].filter(n => n.checkVisibility()).length]), ['Ask before editing', false, 0], 'a phone cannot open the settings of the PC');
    assert.deepEqual(viewer.requests.slice(start).filter(u => /\/console\/api\/project\b/.test(u)), [], 'viewer uses an existing room without a write');
    assert.deepEqual(viewer.errors, []);
    assert.deepEqual(viewer.requests.filter(u => !u.startsWith(f.base) && !/^(about:|data:|blob:)/.test(u)), []);
    await viewer.close();
    log('PASS a registered view-only phone sees the permission of each PC and opens a room without a write; all requests stay local');
  } finally {
    try { await b?.close(); } finally { await f.cleanup(); }
  }
}

if (import.meta.main) {
  const executable = findBrowser();
  if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
  await scenario(executable, console.log);
}
