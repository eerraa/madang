// Browser test of what can go wrong on any screen of the work console while something is on its way, on all of them:
//   late    an answer that comes late puts something older back, or takes the focus from someone who is at something else by now;
//   crossed two reads cross: something new came between them, and the older answer, which comes last, takes it away again; or both are new,
//           and the page shows something else when they come the other way round;
//   lost    the pressed control is off while its request is on the way, and afterwards the focus is nowhere, or no answer ever comes and
//           the page waits for it for good;
//   again   the page draws itself again, and the focus, the caret, what was typed or opened, or the scroll is gone.
// A new screen or a new question needs a line in one of the two tables below, and nothing else.
//   node test/console-late-browser.mjs      LATE_PART=late, crossed, lost or again runs one part, LATE_ROW=<regular expression> some of its rows
// Everything is disposable: a loopback Madang server, a simulated PC and Dot, and a headless browser with a fresh profile.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { chatter, setup } from './dot-fixture.mjs';
import { findBrowser, launchBrowser, openPage } from './console-browser.mjs';
import { holding } from './held-answers.mjs';

// ---------- the tables ----------

// What a person does: [deed, selector, what the control says, or gets]; the deeds are in hands(). go: to an address, or with the browser's Back.
// poll: what the page reads by itself. tell: what the server says from now on.
const press = (sel, has) => ['press', sel, has], pick = (sel, value) => ['pick', sel, value], type = (sel, text) => ['type', sel, text], focus = (sel, has) => ['focus', sel, has],
  open = sel => ['open', sel], seen = (sel, has) => ['seen', sel, has], away = ['key', 'Escape'], go = hash => ['go', hash], back = go();
const chooser = [press('#projects-toggle'), seen('.project-cell')], settings = [press('#nav-open'), seen('#nav-settings')];
const rooms = [...chooser, press('.project-rooms', 'Demo'), seen('#fleet-rooms')], menuOf = name => press('.room-more', '‘' + name);
const project = name => [press('.project-more', '‘' + name + '’'), seen('#fleet-project')], browsers = press('.nav-item', '브라우저와 휴대폰');
const rename = name => [menuOf(name), press('.room-act', '이름 바꾸기'), type('#fleet-room-rename', 'abc')], writing = { writing: [type('#body', 'abc')] };
const preset = [...settings, press('.nav-item', '모델 프리셋'), press('#preset-add'), type('.preset-name', 'Quick'), pick('.preset .pick-model select', 'm')];
const recordOf = press('.hx-room-btn', 'Demo · 기본 방'), record = [press('#history-toggle'), recordOf, seen('#hx-panel')];
const saved = hostId => {
  const is = { presets: [{ id: 'quick', name: 'Quick', hostId, providerId: 'agent', model: 'm', effort: '' }] };
  return { path: 'presets', answer: { ok: true, ...is }, then: [{ path: 'hosts', add: is }] };
};

// What is asked: [the path, what is done before, what asks it, { what is done while the answer is on its way }, the answer when it is not the
// server's own, what the page is told besides]. An answer given here changes nothing on the server, so the rows do not disturb each other.
const asked = ({ hostId, demo, second, third }) => [
  ['room?', [], [pick('#rooms', second)], { 'another room': [pick('#rooms', third)], 'back again': [pick('#rooms', demo)], history: [press('#history-toggle')], chooser, settings, ...writing }],
  ['rooms', [], [press('#refresh')], { 'another room': [pick('#rooms', second)], chooser: [...chooser, type('#project-filter', 'dem')], ...writing }],
  // The address of a room that is newer than the list.
  ['rooms', [], [['tell', { path: 'rooms', add: { waiting: 1 } }], go('#/room/cli%2Fbeta')], { Back: [back], 'another room': [pick('#rooms', second)] }, undefined, [{ path: 'rooms', less: 'cli/beta' }]],
  ['hosts', [], [press('#projects-toggle')], { filter: [type('#project-filter', 'sho')], away: [press('#projects-close')], rooms: [press('.project-rooms', 'Demo')], folders: [press('.host-browse')] }],
  ['hosts', [press('#targets-open'), press('#targets input', 'Agent')], [press('#projects-toggle')], { 'a preset saved': [press('#projects-close'), ...preset, press('#presets-submit')] }, undefined, [saved(hostId)]],
  ['project', chooser, [press('[data-key=shop] .project')], { history: [press('#history-toggle')], 'another room': [pick('#rooms', third)], 'and back again': [pick('#rooms', third), pick('#rooms', demo)], inbox: [press('#inbox-toggle')] }],
  ['project', rooms, [type('#fleet-room-name', 'Made'), press('#fleet-rooms button[type=submit]')], { away: [away], history: [away, press('#history-toggle')] }, { ok: true, job: second }],
  ['rooms?state=closed', chooser, [press('.project-rooms', 'Demo')], { away: [away], 'another project': [away, press('.project-rooms', 'Shop')], again: [away, press('.project-rooms', 'Demo')],
    'a name': [type('#fleet-room-name', 'abc')], menu: [menuOf('Second')], rename: rename('Second') }],
  ['room-manage', [...rooms, menuOf('Second')], [press('.room-act-danger', '‘Second’')], { back: [press('.room-manage-cancel')], 'on Cancel': [focus('.room-manage-cancel')], away: [away],
    'another room': [press('.room-manage-cancel'), menuOf('Third'), press('.room-act-danger', '‘Third')], 'another project': [press('.room-manage-cancel'), away, press('.project-rooms', 'Shop')],
    rename: [press('.room-manage-cancel'), ...rename('Third')] }],
  ['room-manage', [...rooms, menuOf('Second')], [press('.room-act-delete', '‘Second’')], { back: [press('.room-manage-cancel')], 'on Cancel': [focus('.room-manage-cancel')] }],
  ['room-manage', [...rooms, press('.room-closed-toggle', '닫은 방')], [press('.room-reopen', 'Old one')], { away: [away], 'on the closed ones': [focus('.room-closed-toggle', '닫은 방')] }, { ok: true, job: 'x', state: 'open' }],
  ['room-manage', [...rooms, ...rename('Second')], [press('.room-save')], {}, { ok: true, job: second, name: 'abc' }],
  ['room-manage', [...rooms, menuOf('Second'), press('.room-act-danger', '‘Second’')], [press('.room-confirm')], {}, { ok: true, job: second, state: 'closed' }],
  ['room-manage', [...rooms, menuOf('Second'), press('.room-act-delete', '‘Second’'), seen('#fleet-room-delete-name'), type('#fleet-room-delete-name', 'Second')], [press('.room-delete-confirm')], {}, { ok: true, job: second, state: 'deleted' }],
  ['room-manage', [...chooser, press('.open-room-link', 'cli/alpha'), pick('#fleet-connect select', hostId + '/demo')], [press('#fleet-connect [type=submit]')], {}, { ok: true, job: 'cli/alpha' }],
  ['project-manage', chooser, project('Demo'), { away: [away], 'another project': [away, ...project('Shop')], again: [away, ...project('Demo')], 'on Close': [focus('#fleet-project .pm-back')] }],
  ['project-manage', [...chooser, ...project('Demo'), press('.pm-act-rename'), type('#fleet-project-rename', 'abc')], [press('.pm-go')], {}, { ok: true }],
  ['folders', chooser, [press('.host-browse')], { away: [away], again: [away, press('.host-browse')], rooms: [away, press('.project-rooms', 'Demo')], 'on Close': [focus('#fleet-folders .sheet-foot .quiet')] }],
  ['folders', [...chooser, press('.host-browse'), seen('.folder-in', 'one')], [press('.folder-in', 'one')], { away: [away], again: [away, press('.host-browse')], 'on Close': [focus('#fleet-folders .sheet-foot .quiet')] }],
  ['new-folder', [...chooser, press('.host-browse'), press('.folder-in', 'one'), press('.folder-new-toggle'), type('#fleet-new-folder-name', 'abc')], [press('.folder-new-submit')],
    { away: [away] }, { ok: true, folder: { id: 'dir-made', name: 'abc' } }],
  ['hosts', settings, [press('.nav-reload')], { 'a card': [press('.nav-host summary')], 'a choice': [press('.nav-host summary'), pick('.nav-request select', 'policy')], away: [away], again: [away, ...settings], 'on Close': [focus('.nav-head button')] }],
  ['settings-request', [...settings, press('.nav-host summary')], [press('.nav-send')], { refresh: [press('.nav-reload')], away: [away], again: [away, ...settings], 'another choice': [pick('.nav-request select', 'roots')] }],
  ['host-disable', [...settings, press('.nav-host summary'), press('.nav-disable')], [press('#nav-disable-ok')], {}, { ok: true, hostId, disabled: true }],
  ['pair', [...settings, press('.nav-item', 'PC 연결'), type('#pair-host', 'home-pc'), type('#pair-code', '12345678')], [press('#pair-submit')], {}, { ok: true, hostId: 'home-pc', name: 'Home' }],
  ['presets', preset, [press('#presets-submit')], {}, saved(hostId).answer],
  ['security', settings, [browsers], { away: [away], again: [away, ...settings, browsers], settings: [away, ...settings] }],
  ['security', [...settings, browsers, seen('.dev-card')], [press('[data-key=deny-q1]')], { away: [away], again: [away, ...settings, browsers] }, browsersNow(0)],
  ['approval', [], [press('.perm-card .primary', 'parser.js')], { 'another room': [pick('#rooms', second)], ...writing }, { ok: true }, [approvals()]],
  ['room-older', [pick('#rooms', third), seen('.history-end-next')], [press('.history-end-next')], { 'another room': [pick('#rooms', second), seen('.history-end-next')], 'and back again': [pick('#rooms', second), pick('#rooms', third)], ...writing }],
  ['actions', [press('#targets-open'), press('#targets input'), type('#body', 'Read it.')], [press('#submit')], {}, { ok: true }],
  ['dot-worker', [press('#targets-open'), press('.target-menu')], [press('.target-acts .target-act', '끝내기'), press('#app-confirm-ok')], {}, { ok: true, ended: ['x'] }],
  ['dot-worker', [press('#open-workers'), seen('.workers-rows li')], [press('.workers-end'), press('#app-confirm-ok')], {}, { ok: true, ended: ['x'] }],
  ['dot-open', [], [press('#open-workers')], { away: [away], again: [away, press('#open-workers')], 'on Close': [focus('#workers-close')] }],
  ['history', [], [press('#history-toggle')], { search: [type('#hx-q', 'abc')], away: [press('#history-toggle')] }],
  ['history-room', [press('#history-toggle')], [recordOf], { 'another one': [press('.hx-room-btn', 'cli/new-')], search: [type('#hx-q', 'abc')] }],
  ['history-room', record, [press('.hx-refresh')], { 'the open ones': [press('[name=hx-state][value=open]')] }],
  ['history?', record, [press('.hx-refresh')], { 'its record': [recordOf] }],
  ['history-review', [...record, press('#hx-tab-work')], [press('.hx-review')], { 'another one': [press('.hx-room-btn', 'cli/new-')] }, { ok: true }],
  ['history-manage', [press('#history-toggle'), press('.hx-room-btn', 'cli/alpha'), press('[data-key=note-edit]'), type('#hx-note', 'A new note')], [press('[data-key=note-save]')], {}, { ok: true }],
  ['history-manage', [press('#history-toggle'), press('.hx-room-btn', 'cli/alpha'), press('[data-key=manage-go]')], [press('[data-key=manage-go]')], {}, { ok: true }],
  ['history-manage', [press('#history-toggle'), press('.hx-create-open'), type('#hx-new-job', 'cli/made')], [press('#hx-create [type=submit]')],
    { 'another search': [press('#projects-toggle'), type('#project-filter', 'alpha'), press('#open-rooms-find')] }, { ok: true }, [{ path: 'rooms', add: { more: true, waiting: 1 } }]]
];

// What is on screen while the page draws itself again: { screen: [what is done before, what brings something new, what the page is told besides] }.
const [reads, readsPCs] = [[6000, 15000], [30000, 6000]].map(paces => async (p, news) => { await news(); for (const ms of paces) await p.late.poll(ms); });
const again = sel => async (p, news) => { await news(); await p.steps([['click', sel]]); await p.late.quiet(); };
const screens = {
  room: [[], reads],
  'a room with approvals': [[open('.perm-history')], reads, [approvals()]],
  'an answer being written': [[press('#targets-open'), press('.target-act', '답하기')], reads],
  'the menu of a worker': [[press('#targets-open'), press('.target-menu')], reads],
  'older messages': [[press('.history-end-next'), seen('#history article:nth-of-type(30)')], reads],
  'all workers': [[press('#open-workers'), seen('.workers-rows li')], reads],
  inbox: [[press('#inbox-toggle')], reads],
  chooser: [[...chooser, type('#project-filter', 'e')], readsPCs],
  'the rooms of a project': [[...rooms, press('.room-closed-toggle', '닫은 방'), menuOf('Second')], readsPCs],
  'a room renamed': [[...rooms, ...rename('Second')], readsPCs],
  'a room closed': [[...rooms, menuOf('Second'), press('.room-act-danger', '‘Second’')], readsPCs],
  'a room deleted': [[...rooms, menuOf('Second'), press('.room-act-delete', '‘Second’')], readsPCs],
  'a project': [[...chooser, ...project('Demo')], readsPCs],
  'a project renamed': [[...chooser, ...project('Demo'), press('.pm-act-rename')], readsPCs],
  'a project deleted': [[...chooser, ...project('Demo'), press('.pm-act-delete')], readsPCs],
  'a new folder': [[...chooser, press('.host-browse'), press('.folder-in', 'one'), press('.folder-new-toggle')], readsPCs],
  'a room connected': [[...chooser, type('#project-filter', 'alpha'), press('.open-room-link', 'cli/alpha'), seen('#fleet-connect')], readsPCs],
  presets: [[...settings, press('.nav-item', '모델 프리셋'), press('#preset-add')], readsPCs],
  'a PC connected': [[...settings, press('.nav-item', 'PC 연결')], readsPCs],
  settings: [settings, again('.nav-reload')],
  passkey: [[...settings, press('.nav-item', '패스키 추가')], reads],
  browsers: [[...settings, browsers, seen('.dev-card')], async p => { await p.late.poll(3000); }],
  history: [[press('#history-toggle'), seen('.hx-room-btn')], again('.hx-refresh')],
  'a record of the history': [record, again('.hx-refresh')]
};

// Approvals as the server sends them, for a room whose work asks for none.
function approvals() {
  const one = (id, kind, state, summary, target, minutes) => ({ id, digest: 'sha256:' + id.repeat(32), kind, state, summary, target, expiresAt: Date.now() + minutes * 60000 });
  return { path: 'room?', add: { approvals: [one('a1', 'edit', 'pending', 'Edit parser.js', 'parser.js', 8), one('b2', 'push', 'pending', 'Push to origin', 'origin/main', 9),
    one('c3', 'edit', 'consumed', 'Edited before', 'old.js', -20)] } };
}

// ---------- in the page ----------

// What a person does. A control is found by a selector and, where there are several, by what it or its row says.
function hands() {
  const seen = n => n.checkVisibility({ visibilityProperty: true });
  const said = n => (n.getAttribute('aria-label') || '') + ' ' + n.textContent + ' ' + (n.closest('li, article, label, .project-cell')?.textContent || '');
  const at = async (sel, has) => {
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise(r => setTimeout(r, 20))) {
      const n = [...document.querySelectorAll(sel)].find(n => seen(n) && !n.disabled && (!has || said(n).includes(has)));
      if (n) return n;
    }
    throw new Error('Not there: ' + sel + ' ' + (has || ''));
  };
  const put = (n, value) => { n.focus(); n.value = value; n.dispatchEvent(new Event('input', { bubbles: true })); };
  window.__do = {
    seen: at,
    focus: async (sel, has) => { (await at(sel, has)).focus(); },
    press: async (sel, has) => { const n = await at(sel, has); n.focus(); n.click(); },
    // A press that takes no focus along, as when the page itself asks.
    click: async sel => { (await at(sel)).click(); },
    pick: async (sel, value) => { const n = await at(sel); put(n, value); if (n.value !== value) throw new Error('No choice ' + value + ' in ' + sel); n.dispatchEvent(new Event('change', { bubbles: true })); },
    type: async (sel, text) => { const n = await at(sel); put(n, text); n.setSelectionRange(1, 2); },
    open: async sel => { (await at(sel)).open = true; },
    tell: async more => { window.__told.push(more); },
    go: hash => new Promise(done => { window.addEventListener('hashchange', () => done(), { once: true }); if (hash) location.hash = hash; else history.back(); })
  };
}

// The registered browsers, and as many that wait to be let in.
function browsersNow(waiting) {
  const now = Date.now();
  return { ok: true, free: ['dot2'], requests: ['Phone', 'Laptop'].slice(0, waiting).map((name, i) => ({ id: 'q' + (i + 1), code: '12345' + (6 + i), name, expiresAt: now + 240000 })),
    devices: [{ id: 'd1', name: 'This one', access: 'approve', self: true, lastUsed: now }, { id: 'd2', name: 'Tablet', access: 'read', lastUsed: now - 86400000 }] };
}
// Answers that are not the server's own. This browser is registered as one that may approve, and another one waits to be let in.
function told(security) {
  const real = window.fetch.bind(window);
  window.__told = [{ path: 'session', add: { access: 'approve' } }, { path: 'rooms', add: { waiting: 1 } }, { path: 'security', answer: security }];
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init), url = new URL(request.url), path = (url.pathname + url.search).replace('/console/api/', '');
    const is = window.__told.findLast(x => path.startsWith(x.path));
    if (is?.answer) {
      window.__told.push(...is.then || []);
      return new Response(JSON.stringify(is.answer), { status: is.status || 200 });
    }
    const answer = await real(request);
    if (!is || !answer.ok) return answer;
    const data = { ...await answer.json(), ...is.add };
    if (is.less) data.rooms = data.rooms.filter(r => r.job !== is.less);
    return new Response(JSON.stringify(data), { status: answer.status, headers: answer.headers });
  };
}

// What a person sees and holds: the texts, what is typed and chosen, what is open, and where the focus is. Times and notices pass and are left out.
function look() {
  const seen = n => n.checkVisibility({ visibilityProperty: true }), front = [...document.querySelectorAll('dialog[open]')], n = document.activeElement;
  const timeless = text => text.replace(/(오전|오후) \d+:\d+|\d+(초|분) 전|방금|(\d+분 )?\d+초 남음/g, '');
  const lines = n => timeless(n.innerText).split('\n').map(l => l.trim()).filter(Boolean), notices = [...document.querySelectorAll('.hx-notice')].flatMap(lines);
  return {
    address: [location.hash], windows: front.map(d => d.id), focus: [n === document.body ? 'nowhere' : timeless([n.localName, n.id || n.dataset.key || n.className, n.getAttribute('aria-label') || n.textContent.trim().slice(0, 40)].join('|'))],
    text: [...[...document.querySelectorAll('body > :not(dialog, #status)')].filter(seen), ...front].flatMap(lines).filter(l => !notices.includes(l)),
    values: [...document.querySelectorAll('input, select, textarea')].filter(seen).map(i => (i.id || i.dataset.key || i.className) + '=' + (/checkbox|radio/.test(i.type) ? i.checked : i.value)),
    open: [...document.querySelectorAll('details[open]')].filter(seen).map(d => d.id || d.dataset.key || d.className)
  };
}

// Of the open window, or else of the page: opens all there is to open, and remembers what is there.
function watching() {
  const seen = n => n.checkVisibility({ visibilityProperty: true }), front = () => [...document.querySelectorAll('dialog[open]')].at(-1) || document.querySelector('#app');
  const kind = n => n.localName + (n.id ? '#' + n.id : '.' + n.getAttribute('class')), say = n => kind(n) + ' “' + (n.getAttribute('aria-label') || n.textContent).trim().replace(/\s+/g, ' ').slice(0, 30) + '”';
  const writable = n => n.matches('textarea, input[type=text], input[type=search]') && !n.readOnly;
  let there = [], scrolled = [], controls = [], held;
  window.__watch = {
    unfold() {
      for (const d of front().querySelectorAll('details')) if (seen(d)) d.open = true;
      for (const b of front().querySelectorAll('button[aria-expanded=false]:not(:disabled)')) if (seen(b) && !/room-more|toggle-|inbox|nav-|folder-new/.test(b.className + b.id)) b.click();
    },
    // home: the item of a list that it belongs to. When that goes, it goes as well.
    mark() {
      there = [...front().querySelectorAll('*')].filter(seen).map(n => ({ n, kind: kind(n), text: n.textContent, open: n.open === true, home: n.closest('[data-key]') || front() }));
      scrolled = [document.scrollingElement, ...front().querySelectorAll('*')].filter(n => n === document.scrollingElement || n.scrollHeight > n.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(n).overflowY))
        .map(n => { n.scrollTop = 60; return { n, top: n.scrollTop }; });
    },
    // What is closed or scrolled by now, or was made anew although it says the same.
    gone() {
      const was = new Set(there.map(x => x.n)), out = new Set();
      for (const x of there) {
        if (x.n.isConnected) { if (x.open && !x.n.open && seen(x.n)) out.add('closed: ' + say(x.n)); }
        else if (x.home.isConnected && [...x.home.querySelectorAll(x.n.localName)].some(n => !was.has(n) && seen(n) && kind(n) === x.kind && n.textContent === x.text)) out.add('made anew: ' + x.kind);
      }
      for (const s of scrolled) if (s.n.isConnected && Math.abs(s.n.scrollTop - s.top) > 4) out.add('scrolled: ' + kind(s.n) + ' from ' + s.top + ' to ' + s.n.scrollTop);
      return [...out];
    },
    // Two controls of each sort.
    controls() {
      const sorts = new Map();
      controls = [...front().querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex="0"]')].filter(n => {
        const sort = kind(n).replace(/\d+/g, '');
        if (!seen(n) || n.disabled || sorts.get(sort) > 1) return false;
        return sorts.set(sort, (sorts.get(sort) || 0) + 1);
      });
      return controls.length;
    },
    // To this control, and into its text. Whether it can be done: an item may be gone by now.
    take(i) {
      const n = controls[i];
      if (!n.isConnected || !seen(n) || n.disabled) return false;
      n.focus();
      if (writable(n)) {
        if (n.value.length < 3) { n.value = n.inputMode === 'numeric' ? '1234' : 'abcd'; n.dispatchEvent(new Event('input', { bubbles: true })); }
        n.setSelectionRange(1, 2);
      }
      held = { n, text: n.value, home: n.closest('[data-key]') };
      return document.activeElement === n;
    },
    kept() {
      const { n, text, home } = held, at = document.activeElement;
      if (home && !home.isConnected) return '';
      if (at !== n) return 'the focus went from ' + say(n) + ' to ' + (at === document.body ? 'nowhere' : say(at));
      return !writable(n) || n.value === text && n.selectionStart === 1 && n.selectionEnd === 2 ? '' : 'typed in ' + say(n) + ': ' + text + ' became ' + n.value + ', marked ' + n.selectionStart + ' to ' + n.selectionEnd;
    }
  };
}
function differences(is, should) {
  return Object.keys(is).flatMap(key => {
    const less = [...should[key]], more = is[key].filter(l => { const i = less.indexOf(l); if (i >= 0) less.splice(i, 1); return i < 0; });
    return more.length || less.length ? [key + ': ' + more.slice(0, 6).join(' / ') + '   in time: ' + less.slice(0, 6).join(' / ')] : [];
  });
}
const nowhere = () => { const n = document.activeElement; return !n || n === document.body || n.disabled || !n.getClientRects().length; };

// What the page reads by itself, all of it.
const polls = [6000, 15000, 60000, 30000, 3000].map(ms => ['poll', ms]);

// ---------- the world ----------

async function world(t, executable) {
  const password = randomBytes(24).toString('base64url'), x = await setup(t, { password }), hostId = x.pc.hostId, long = 'A line that nobody reads to its end.\n'.repeat(40);
  let more = [], beating = true;
  const sync = answer => x.pc.device('sync', { hostId, ...answer, catalog: { hostId, name: 'PC', permission: 'access',
    projects: [{ id: 'demo', name: 'Demo' }, { id: 'shop', name: 'Shop' }, { id: 'pc-workspace', name: 'No project' }, ...more],
    providers: [{ id: 'agent', name: 'Agent', host: 'codex', available: true, model: 'm', models: ['m', 'n'], effort: 'high', efforts: ['low', 'high'] }] } });
  await sync();
  const room = async (projectId, roomName) => (await x.web('project', { hostId, projectId, ...(roomName && { roomName, requestId: randomUUID() }) })).job;
  await room('shop');
  const second = await room('demo', 'Second'), third = await room('demo', 'Third'), old = await room('demo', 'Old one');
  const close = async (job, expectedName) => x.web('room-manage', { action: 'close', job, expectedName, revision: (await x.web('room-manage', { action: 'inspect', job })).revision });
  await close(old, 'Old one');
  for (const job of ['cli/alpha', 'cli/beta', 'cli/new-0']) await x.admin('room-register', { job, note: 'Note of ' + job });
  // More than one page of messages.
  for (const job of [x.job, second, third]) await chatter(x.f, job, 50);
  // The PC says which folders it has when it is asked.
  const beat = (async () => {
    for (let answer; beating; await new Promise(r => setTimeout(r, answer ? 20 : 400))) {
      const q = (await sync(answer).catch(() => null))?.folderRequest;
      answer = q && { folderReply: { requestId: q.requestId, truncated: false, folders: ['one', 'two'].map(n => ({ id: 'dir-' + (q.parentId || 'top').slice(-6) + '-' + n, name: (q.parentId ? 'in ' : '') + n })) } };
    }
  })();
  t.after(async () => { beating = false; await beat; });
  // One worker is done, one asks and one is at work.
  const start = async brief => { const { worker } = await x.spawn('MADANG-SCOPE-V1: Read parser.js only.\n' + brief); await x.deliver(worker.id); return worker.id; };
  const done = await start('Read the parser.\n' + long);
  await x.finish(done, 'DONE', 'Found two faults.\n' + long);
  await x.finish(await start('Repair the parser.'), 'QUESTION', 'Which of the two first?');
  const busy = await start('Test the parser.'), at = await x.turn(busy), browser = await launchBrowser(executable);
  t.after(() => browser.close());
  let n = 0, turn = 0, thirdName = 'Third', last = Promise.resolve();
  return {
    ids: { hostId, demo: x.job, second, third },
    // One more message, room and project; of the new ones the last three stay. One after another, whichever page asks.
    news: () => (last = last.then(async () => {
      n++;
      await x.mail.send(x.job, { kind: 'REPORT', replyTo: at.taskId, fromLabel: busy, clientRequestId: 'REPORT-' + at.controlId + '-' + (n + 1), body: 'Progress ' + n + '.' });
      await x.admin('room-register', { job: 'cli/new-' + n });
      if (n > 2) await x.admin('room-close', { job: 'cli/new-' + (n - 3) });
      more = [...more, { id: 'new-' + n, name: 'A new project ' + n }].slice(-3);
      await sync();
    })),
    // The same, and what other windows show: a room has another name, one is closed or open again, one worker has work or is done with it, and
    // one more browser waits to be let in. Gives what a page is to be told of that.
    async changes() {
      await this.news();
      const odd = ++turn % 2, name = 'Third, ' + turn;
      if (odd) await x.act('send', { worker: done, body: 'MADANG-SCOPE-V1: Read lexer.js only.\nRead the lexer, ' + turn + '.' });
      else {
        await x.deliver(done);
        await x.finish(done, 'DONE', 'Read, ' + turn + '.');
      }
      if (odd) await x.web('room-manage', { action: 'reopen', job: old, expectedName: 'Old one' });
      else await close(old, 'Old one');
      await x.web('room-manage', { action: 'rename', job: third, expectedName: thirdName, name });
      thirdName = name;
      return [{ path: 'rooms', add: { waiting: 2 } }, { path: 'security', answer: browsersNow(2) }];
    },
    async page() {
      const p = await openPage(browser.cdp, { locale: 'ko-KR', width: 1280, height: 1000 });
      // What the page scrolls to is there at once, so no scrolling goes on while a row looks at the page.
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${told})(${JSON.stringify(browsersNow(1))});(${hands})();(${watching})();` });
      p.late = await holding(p);
      await p.goto(x.f.base + '/console');
      await p.waitFor(() => !document.querySelector('#login').hidden, null, { what: 'sign-in' });
      await p.type('#password', password);
      await p.evaluate(() => document.querySelector('#login-form').requestSubmit());
      await p.waitFor(() => !document.querySelector('#app').hidden, null, { what: 'console' });
      p.steps = async steps => { for (const [what, a, b] of steps) await (what === 'key' ? p.key(a) : what === 'poll' ? p.late.poll(a) : p.evaluate(async ([what, a, b]) => { await window.__do[what](a, b); }, [what, a, b])); };
      p.told = more => p.evaluate(more => { window.__told.push(...more); }, more);
      // The console as it opens anew, in the first room, with all it reads then.
      p.anew = async (besides = []) => {
        await p.goto('about:blank');
        await p.goto(x.f.base + '/console#/room/' + encodeURIComponent(x.job));
        await p.waitFor(job => document.querySelector('#rooms').value === job && !!window.madangFleet.latestHosts(), x.job, { what: 'the room' });
        await p.late.quiet();
        if (!besides.length) return;
        await p.told(besides);
        await p.steps([['click', '#refresh']]);
        await p.late.quiet();
      };
      // The folder window asks its PC again after two seconds.
      p.settled = async () => {
        await p.late.quiet();
        await p.waitFor(() => !document.querySelector('#fleet-folders[open] [data-kind=loading]'), null, { what: 'the folders' });
      };
      return p;
    }
  };
}

// ---------- the parts ----------

const executable = findBrowser(), part = process.env.LATE_PART || '', row = new RegExp(process.env.LATE_ROW || '');
test('nothing is put back, taken away or lost while something is on its way', { skip: !executable && 'Edge or Chrome required' }, async t => {
  const w = await world(t, executable), pages = [await w.page(), await w.page(), await w.page()];
  // Up to the question of a row; hold keeps its answer back. refused: in place of an answer that is not the server's own.
  const ask = async (p, q, hold, refused) => {
    await p.anew(q.besides);
    await p.steps(q.before);
    await p.settled();
    if (q.answer) await p.told([refused ? { path: q.path, status: 409, answer: { error: 'PC와 프로젝트를 확인하세요.' } } : { path: q.path, answer: q.answer }]);
    const held = hold && await p.late.hold(q.path);
    await p.steps(q.asks);
    await (held ? held.here() : p.settled());
    return held;
  };
  // The page has to end as it does when the answer came in time.
  const late = (q, meanwhile) => async p => {
    const run = async hold => {
      const held = await ask(p, q, hold);
      await p.steps(meanwhile);
      if (held) {
        await p.late.quiet();
        await held.let();
      }
      await p.settled();
      return p.evaluate(look);
    };
    return differences(await run(true), await run(false));
  };
  const lost = (q, how) => async p => {
    const held = await ask(p, q, true, how === 'refused');
    await p.late.quiet();
    await (how === 'failed' ? held.fail() : how === 'silent' ? p.late.expire() : held.let());
    await p.settled();
    return [await held.waits() && 'it waits for the answer for good', await p.evaluate(nowhere) && 'the focus is nowhere'].filter(Boolean);
  };
  // Three pages do the same at the same time, and read by themselves what came meanwhile. In the first the answer to the first question comes last
  // of all although it is the oldest. It has to show what the second does, which had that answer in time, or the third, whose question itself was
  // slow, so that its answer comes last as well and is the newest.
  const crossed = (q, meanwhile) => async (...pages) => {
    const all = run => Promise.all(pages.map(run)), [p, inTime, slow] = pages;
    await all(async p => { await p.anew(q.besides); await p.steps(q.before); await p.settled(); });
    const held = [await p.late.hold(q.path), await slow.late.hold(q.path, true)];
    await all(p => p.steps(q.asks));
    await Promise.all([inTime.settled(), ...held.map(h => h.here())]);
    const besides = await w.changes();
    await all(async p => { await p.told(besides); await p.steps(meanwhile); await p.steps(polls); });
    await Promise.all(held.map(h => h.let()));
    const [is, ...right] = await all(async p => { await p.settled(); return p.evaluate(look); }), [wrong, too] = right.map(should => differences(is, should));
    return wrong.length && too.length ? [...wrong, 'and with a slow question:', ...too] : [];
  };
  // Two pages that know nothing yet of what came do the same, and read all by themselves. In the first the answer to the question comes before
  // all that, in the second after it. Twice, for a thing that is there now, and for one that is gone.
  const eitherWay = q => async (first, last) => {
    const both = run => Promise.all([first, last].map(run)), wrong = [];
    for (let i = 0; i < 2; i++) {
      await both(async p => { await p.anew(q.besides); await p.steps(q.before); await p.settled(); });
      const besides = await w.changes(), held = await last.late.hold(q.path);
      await both(async p => { await p.told(besides); await p.steps(q.asks); });
      await Promise.all([first.settled(), held.here()]);
      await both(p => p.steps(polls));
      await held.let();
      const [one, other] = await both(async p => { await p.settled(); return p.evaluate(look); });
      wrong.push(...differences(other, one));
    }
    return wrong;
  };
  const again = ([before, redraw, besides]) => async p => {
    const watch = (what, i) => p.evaluate(([what, i]) => window.__watch[what](i), [what, i]);
    await p.anew(besides);
    await p.steps(before);
    await p.settled();
    // Twice: what is opened may show more to open.
    await watch('unfold');
    await watch('unfold');
    await watch('mark');
    await redraw(p, w.news);
    const wrong = await watch('gone');
    for (let i = 0, n = await watch('controls'); i < n; i++) if (await watch('take', i)) {
      await redraw(p, w.news);
      wrong.push(await watch('kept'));
    }
    return wrong.filter(Boolean);
  };
  // Left out of crossed. The PC list is read once for all that ask for it by themselves (pcs.js), and the number of browsers that wait is the last
  // one that came. So a slow answer shows there what was so when it was asked for, until the next poll.
  const untilNextPoll = /^\d+ (hosts, (nothing|rooms|folders|a card|a choice|again|on Close)|security, nothing)$/;
  const questions = asked(w.ids).map(([path, before, asks, meanwhile, answer, besides], i) => ({ name: i + ' ' + path, path, before, asks, meanwhile, answer, besides }));
  const parts = {
    late: questions.flatMap(q => Object.entries(q.meanwhile).map(([name, steps]) => [q.name + ', ' + name, late(q, steps)])),
    // An address has no control that could lose the focus.
    lost: questions.filter(q => q.asks.at(-1)[0] !== 'go').flatMap(q => ['answered', 'failed', 'silent', ...(q.answer ? ['refused'] : [])].map(how => [q.name + ', ' + how, lost(q, how)])),
    again: Object.entries(screens).map(([name, screen]) => [name, again(screen)]),
    // What the server itself answers. Last of all: each row makes a room, and soon the rooms the others press are no longer on the first page.
    crossed: questions.filter(q => !q.answer).flatMap(q => [...Object.entries({ nothing: [], ...q.meanwhile }).map(([name, steps]) => [q.name + ', ' + name, crossed(q, steps)]),
      [q.name + ', either way round', eitherWay(q)]]).filter(([name]) => !untilNextPoll.test(name))
  };
  for (const [name, rows] of Object.entries(parts)) if (!part || part === name) await t.test(name, async () => {
    // Two rows at a time, or one on all pages. All that is wrong is told at the end.
    const wrong = [], left = rows.filter(([name]) => row.test(name));
    await Promise.all((name === 'crossed' ? [pages] : pages.slice(1).map(p => [p])).map(async pages => {
      for (let next; (next = left.shift());) {
        const found = await next[1](...pages).catch(err => ['cannot be done: ' + err.message.slice(0, 400)]);
        if (found.length) wrong.push([next[0], ...found]);
      }
    }));
    assert.deepEqual(wrong, []);
    assert.deepEqual(pages.flatMap(p => p.errors), []);
  });
});
