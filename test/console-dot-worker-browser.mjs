// Dot workers in the work console's recipient picker (src/console/app.js.txt): explicit rows under each Dot
// (＋ New worker, this room's idle and busy workers, never the Dot itself), the exclusive choice, the inline
// model and effort panel, POST /console/api/dot-worker for spawn, send, an addition to a task at work, check and retire with its
// confirmation, the same-request retry, refusals and timeline names. Static checks first, then a headless browser run in Korean and English.
//   node test/console-dot-worker-browser.mjs          DOT_SHOTS=<folder> also writes screenshots of the worker rows
// The browser part needs Edge or Chrome and is skipped without one. Everything is disposable: a loopback stub of the
// /console/api contract written here, serving the shipped console files unchanged, and a fresh temporary browser
// profile. No Madang server, PC, Dot or account is used, and nothing leaves loopback.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findBrowser, launchBrowser, openPage, overflowReport } from './console-browser.mjs';
import { read } from './console-source.mjs';
import { holding } from './held-answers.mjs';

const app = read('app.js.txt'), errors = read('errors.js.txt'), html = read('index.html.txt');

// ---------- static checks ----------

// The console reaches a worker only through POST dot-worker; it never attaches, calls the owner's own operations or changes a role.
assert.ok(app.includes("request('dot-worker', pending.payload)"), 'one endpoint, the saved payload');
assert.doesNotMatch(app, /dot-worker-attach|dot-worker-retire|dot-seed-/);
// The Dot choice lives in memory per room, never in storage.
assert.ok(app.includes('session: null, dot: null'));
assert.doesNotMatch(app, /localStorage[^\n]*dot/i);
// Every Dot worker refusal has its own sentence in both languages.
for (const code of ['worker_busy', 'worker_not_found', 'worker_lease_required', 'room_closed', 'invalid_brief',
  'invalid_body', 'invalid_workers', 'policy_changed', 'dot_not_single', 'room_unavailable', 'dot_not_subscribed',
  'request_conflict', 'binding_drift', 'worker_control_pending'])
  assert.ok(errors.includes("['" + code + "'"), code);
// Check and end go through the same endpoint, with a retry state of their own.
assert.ok(app.includes("request('dot-worker', payload)") && app.includes('send(managing.payload)'));
assert.ok(html.includes('id="dot-config"') && html.includes('id="targets-live"'));
console.log('ok static checks');

// ---------- browser ----------

const executable = findBrowser();
if (!executable) { console.log('SKIP browser part: CONSOLE_BROWSER names no browser'); process.exit(0); }

const shots = process.env.DOT_SHOTS ? resolve(process.env.DOT_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });
const JOB = 'console/workers';
const id = n => 'dw' + n.repeat(12);
const W = { idle: id('1a'), att: id('2b'), lead: id('3c'), spawn: id('4d'), disp: id('5e'), busy: id('6f'), q: id('7a'), u: id('8b'), fresh: id('9c') };
const STRAY = id('0e');
const CODER = { id: 'coder', kind: 'pc', providerId: 'codex', host: 'codex', online: true, disabled: false };
const worker = (wid, alias, extra = {}) => ({
  id: wid, alias, dot: 'dot1', path: '/root/' + alias.replace(/-/g, '_'),
  model: { requested: 'gpt-6.2-astra' }, effort: { requested: 'high' },
  state: 'idle', attention: null, attentionMessageId: null, lastContactAt: new Date(Date.UTC(2026, 11, 19, 9)).toISOString(),
  endsAt: new Date(Date.now() + 5 * 86400000).toISOString(), controlledBy: 'owner', activeOp: null, canSend: true, answerId: null, opId: 'op-' + alias, canCheck: true, canRetire: true, ...extra
});
const today = (h, m) => new Date(new Date().setHours(h, m, 0, 0)).toISOString();
const WORKERS = () => [
  worker(W.idle, 'high-1'),
  worker(W.att, 'low-1', { effort: { requested: 'low' } }),
  worker(W.lead, 'xhigh-1', { effort: { requested: 'xhigh' }, controlledBy: 'lead' }),
  worker(W.spawn, 'high-3', { state: 'spawning', canSend: false, activeOp: { kind: 'spawn', outcome: 'queued' } }),
  worker(W.disp, 'high-4', { state: 'busy', canSend: false, activeOp: { kind: 'dispatch', outcome: 'claimed' } }),
  worker(W.busy, 'busy-1', { state: 'busy', canSend: false, activeOp: { kind: 'dispatch', outcome: 'sent' } }),
  worker(W.q, 'ask-1', { state: 'busy', canSend: false, attention: 'question', attentionMessageId: 'q1', answerId: 'q1', activeOp: { kind: 'dispatch', outcome: 'sent' } }),
  worker(W.u, 'odd-1', { state: 'busy', canSend: false, attention: 'uncertain', activeOp: { kind: 'dispatch', outcome: 'uncertain' } })
];
// What the server says of an addition to the task of each that is not idle (noAddition, src/dot/look.ts).
const additions = w => {
  const why = ['question', 'blocked'].includes(w.attention) ? 'asks' : w.stoppedAt ? 'lost' : w.noAddition;
  return w.state === 'idle' ? w : { ...w, canAdd: !why, ...(why && { noAddition: why }) };
};
let seq = 0;
const m = (mid, kind, from, to, body, extra = {}) => ({ id: mid, kind, from, to, body, at: Date.UTC(2026, 11, 19, 9) + ++seq * 60000, replyTo: null, state: '', actions: [], ...extra });
const MESSAGES = () => [
  m('t1', 'INSTRUCTION', 'pc', W.busy, 'Collect the logs.', { state: 'started' }),
  m('t2', 'INSTRUCTION', 'pc', W.q, 'Review the API.', { state: 'question' }),
  m('q1', 'QUESTION', W.q, 'pc', 'Which version?', { replyTo: 't2', actions: ['answer'] }),
  m('r1', 'REPORT', W.busy, 'pc', 'Halfway through the logs.', { replyTo: 't1' }),
  m('s1', 'REPORT', STRAY, 'pc', 'A worker that left the room.'),
  m('c1', 'INSTRUCTION', 'pc', 'coder', 'Fix the parser.', { state: 'done' }),
  m('c2', 'DONE', 'coder', 'pc', 'Parser fixed.', { replyTo: 'c1' })
];
const OPTIONS = { models: ['gpt-6.2-astra', 'gpt-6.2-sol'], defaultModel: 'gpt-6.2-astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'max' };
const fresh = () => ({ openReads: 0,
  revision: 1, workers: WORKERS(), messages: MESSAGES(), dot2: { available: false, reason: 'not_subscribed', open: 3, busy: 3 }, dot2Role: 'workers',
  committed: new Map(), replayed: 0, ops: 0, posts: [], actions: [], replies: [], actionReplies: [], roomsHits: 0, roomDelay: 0, activity: null, mark: '', shortAnswers: 0
});
const dot1Work = () => {
  const own = state.workers.filter(w => w.dot === 'dot1');
  return { available: true, reason: null, open: own.length, busy: own.filter(w => w.state !== 'idle').length, ...(state.dotNote && { note: state.dotNote }) };
};
let state = fresh();
const snapshot = () => ({
  job: JOB, revision: state.revision, hostId: 'desk', projectId: 'p1',
  targets: [CODER,
    { id: 'dot1', kind: 'dot', providerId: null, host: 'Dot', online: true, disabled: false, role: 'workers', dotWork: dot1Work() },
    { id: 'dot2', kind: 'dot', providerId: null, host: 'Dot', online: true, disabled: state.dot2Role === 'off', role: state.dot2Role, dotWork: state.dot2 }],
  dotWorkerOptions: OPTIONS, dotRequests: [], attach: { bytes: 1e6, count: 5 }, messages: state.messages,
  participants: { engagedIds: [], dotWorkers: state.workers.map(additions), agents: [] },
  permission: 'full', approvals: [],
  ...(state.led && { led: true }), ...(state.mark && { mark: state.mark }), ...(state.activity && { activity: state.activity })
});
const HOSTS = { ok: true, hosts: [{ hostId: 'desk', name: 'Desk PC', online: true, permission: 'full', projects: [{ id: 'p1', name: 'Proj' }],
  providers: [{ id: 'codex', kind: 'codex', name: 'Codex', available: true, models: ['gpt-5.5'], efforts: ['low', 'high'] }] }],
presets: [{ id: 'pr1', name: 'Careful', hostId: 'desk', providerId: 'codex', model: '', effort: 'high' }] };

// POST dot-worker: 200 { ok, op, request, replayed, worker, operation: { id, kind, outcome, taskId }, taskId, next } or { error } with
// 403 or 409. A committed request replays with the current worker and operation; the same
// request ID with another body is request_conflict. An addition starts nothing: taskId and addedId come in place of the operation.
function dotWorker(body) {
  state.posts.push(body);
  const raw = JSON.stringify(body), prior = state.committed.get(body.request);
  const view = w => ({ id: w.id, alias: w.alias });
  const answer = (w, done, replayed) => [200, { ok: true, op: body.op, request: body.request, replayed, worker: view(w), ...(done.addedId ? done : { operation: done, taskId: done.taskId }), next: 'wait' }];
  if (prior) {
    if (prior.raw !== raw) return [409, { error: 'request_conflict' }];
    state.replayed++;
    return answer(state.workers.find(x => x.id === prior.worker), prior.done, true);
  }
  const next = state.replies.shift();
  if (next === 'drop') return 'drop';
  if (next && next !== 'commit-drop') return next;
  let w;
  if (body.op === 'spawn') {
    w = worker(W.fresh, body.effort + '-2', { effort: { requested: body.effort },
      model: { requested: body.model }, state: 'spawning', canSend: false, activeOp: { kind: 'spawn', outcome: 'queued' } });
    state.workers.push(w);
    state.revision++;
  } else {
    w = state.workers.find(x => x.id === body.worker);
    if (!w) return [403, { error: 'worker_not_found' }];
    if (body.expectedOpId !== undefined && body.expectedOpId !== w.opId) return [409, { error: 'worker_changed' }];
    if (body.op === 'retire') {
      if (!body.force && (w.checkedBy || ['busy', 'spawning'].includes(w.state))) return [409, { error: 'worker_busy' }];
      if (body.expectedEnds !== '') return [409, { error: 'worker_changed', ends: { workers: 0, busy: 0, mark: '' } }];
      state.workers = state.workers.filter(x => x !== w);
      state.revision++;
      return [200, { ok: true, ended: [w.id], op: 'retire', request: body.request, replayed: false, worker: view(w), operation: { id: w.opId, kind: 'spawn', outcome: 'retired', taskId: null }, taskId: null, next: 'none' }];
    }
    if (body.op === 'send' && !w.canSend) return [409, { error: 'worker_busy' }];
    const { canAdd, noAddition: reason = 'none' } = additions(w);
    if (body.op === 'add' && !canAdd) return [409, { error: 'worker_not_at_work', reason }];
  }
  const n = ++state.ops, task = state.messages.findLast(x => x.kind === 'INSTRUCTION' && x.to === w.id)?.id;
  const done = body.op === 'add' ? { taskId: task, addedId: 'a' + n }
    : { id: 'op' + n, kind: { spawn: 'spawn', check: 'check' }[body.op] || 'dispatch', outcome: 'queued', taskId: body.op === 'check' ? null : 't' + n };
  state.committed.set(body.request, { raw, worker: w.id, done });
  if (body.op === 'add') state.messages.push(m('a' + n, 'NOTICE', 'pc', w.id, body.body, { replyTo: task, addition: 'waiting' }));
  else if (done.taskId) state.messages.push(m('i' + n, 'INSTRUCTION', 'pc', w.id, body.brief || body.body, { state: 'done' }));
  if (body.op === 'add') state.revision++;
  return next === 'commit-drop' ? 'drop' : answer(w, done, false);
}

function api(url, body) {
  const path = url.pathname.slice('/console/api/'.length);
  if (path === 'session') return [200, { csrf: 'csrf-token', trustEnabled: false }];
  // A list that ends at its limit names one more room only when it is asked for by name.
  if (path === 'rooms' && ++state.roomsHits) return [200, { rooms: [{ job: JOB, hostId: 'desk', projectId: 'p1', questions: [] },
    ...(state.far && url.searchParams.get('job') === state.far ? [{ job: state.far, cli: true, questions: [] }] : [])], ...('far' in state && { more: true }) }];
  if (path === 'room' && state.far && url.searchParams.get('job') === state.far) return [200, { ...snapshot(), job: state.far, hostId: null, projectId: null, cli: true, messages: [],
    participants: { engagedIds: [], dotWorkers: state.workers.filter(w => w.job === state.far), agents: [] } }];
  // roomDelay holds a snapshot back, as a slow network would, so a check can act while it loads.
  if (path === 'room' && url.searchParams.get('job') === JOB) {
    if (!state.mark || url.searchParams.get('since') !== state.mark) return [200, snapshot(), state.roomDelay];
    state.shortAnswers++;
    return [200, { ok: true, same: true, ...(state.activity && { activity: state.activity }) }];
  }
  if (path === 'hosts') return [200, HOSTS];
  if (path === 'dot-worker' && body) return dotWorker(body);
  const ended = (n, alias, from, to, reason, more) => ({ id: id(n), alias, dot: 'dot1', job: JOB, createdAt: from, endedAt: to, reason, ...more });
  if (path === 'dot-open' && ++state.openReads) return [200, { ended: [ended('e1', null, today(17, 47), today(17, 49), 'checked', { checks: { worker: W.idle, alias: 'high-1' } }),
    ended('e2', 'high-4', today(15, 10), today(16, 2), 'owner_ended'), ended('e3', 'high-5', today(9, 2), today(9, 14), 'spawn_failed')], ...(state.dotNote && { dots: [{ dot: 'dot1', ...state.dotNote }] }), workers: state.workers.map(w => ({ id: w.id, alias: w.alias, dot: w.dot, job: w.job || JOB, state: w.state, attention: w.attention,
    lastContactAt: new Date().toISOString(), endsAt: w.endsAt, helpers: w.helpers, idle: w.state === 'idle' && !w.attention, ...(w.closed ? { closed: true } : { opId: w.opId }) })) }];
  if (path === 'actions' && body) {
    state.actions.push(body);
    const refusal = state.actionReplies.shift();
    if (refusal) return refusal;
    state.revision++;
    return [200, { ok: true, receipt: { sent: [] } }];
  }
  return [404, { error: 'not_found' }];
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  if (url.pathname === '/console' || url.pathname === '/console/') return send(200, 'text/html', read('index.html.txt'));
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(url.pathname);
  if (asset) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(asset[1] + '.' + asset[2] + '.txt'));
  if (url.pathname.startsWith('/console/api/')) {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', async () => {
      const out = api(url, raw ? JSON.parse(raw) : null);
      // gate holds the next answer about a worker back until the test lets it go.
      if (state.gate && url.pathname.endsWith('/dot-worker')) {
        const { gate } = state;
        state.gate = null;
        await gate;
      }
      // A connection lost in the middle of the answer: the outcome is unknown to the page. (Cut before any byte, the
      // browser itself resends the POST on a new connection, which is not what this checks.)
      if (out === 'drop') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': '200' });
        res.write('{"ok":');
        return setTimeout(() => req.socket.destroy(), 20);
      }
      const data = JSON.stringify(out[1]);
      if (out[2]) return setTimeout(() => send(out[0], 'application/json', data), out[2]);
      send(out[0], 'application/json', data);
    });
    return;
  }
  send(404, 'text/plain', 'not found');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;

// ----- page-side helpers (serialized into the page) -----
const groupRows = dot => [...document.querySelectorAll(`#targets .target-group[data-dot="${dot}"] .target-row`)].map(r => ({
  key: r.dataset.key, hidden: r.hidden || !!r.closest('[hidden]'), name: r.querySelector('.target-name').textContent,
  checked: r.querySelector('input').checked, disabled: r.querySelector('input').disabled, exclusive: r.querySelector('input').dataset.exclusive === 'true',
  facts: [...r.querySelectorAll('.target-facts li')].map(li => li.textContent),
  // act: what the row's state asks for (answer, its task). acts: what the owner can always do to it.
  act: r.querySelector('.target-act:not([data-act])')?.textContent || '',
  acts: Object.fromEntries([...r.querySelectorAll('.target-act[data-act]')].map(b => [b.dataset.act, b.textContent])), flash: r.dataset.flash === 'true'
}));
const checkedValues = () => [...document.querySelectorAll('#targets input')].filter(i => i.checked).map(i => i.value);
const panel = () => {
  const box = document.getElementById('dot-config');
  return { hidden: box.hidden, picks: !box.querySelector('.dot-config-picks').hidden, model: document.getElementById('dot-model').value,
    effort: document.getElementById('dot-effort').value, efforts: [...document.getElementById('dot-effort').options].map(o => o.textContent),
    models: [...document.getElementById('dot-model').options].map(o => o.value),
    note: document.getElementById('dot-config-note').textContent, detail: document.getElementById('dot-config-detail').textContent, lead: document.getElementById('dot-config-lead').hidden ? '' : document.getElementById('dot-config-lead').textContent,
    placeholder: document.getElementById('body').placeholder, presets: !document.getElementById('preset-bar').hidden,
    submit: document.getElementById('submit').textContent, submitOff: document.getElementById('submit').disabled };
};
const statusText = () => document.getElementById('status').textContent;

// The list of the workers in every room, by itself: answers that come late, and rooms that the page has not listed.
async function openWorkers(locale, en) {
  const L = (ko, english) => en ? english : ko, FAR = 'cli/far away';
  const p = await openPage(browser.cdp, { locale }), late = await holding(p);
  const names = () => p.evaluate(() => [...document.querySelectorAll('#workers-list .workers-rows strong')].map(x => x.textContent));
  const rowOf = name => `#workers li[data-id="${state.workers.find(w => w.alias === name).id}"]`;
  const end = async name => {
    await p.click(rowOf(name) + ' .workers-end');
    await p.waitFor(() => document.getElementById('app-confirm').open, null, { what: 'question' });
    await p.click('#app-confirm-ok');
    await p.waitFor(() => !document.querySelector('#workers .workers-end:disabled') && !!document.getElementById('workers-note').textContent, null, { what: name + ' ended' });
    await late.quiet(1);
  };
  const open = async held => { await p.click('#open-workers'); await late.quiet(held); };
  try {
    state = fresh();
    state.workers = [worker(W.idle, 'high-1'), worker(W.att, 'low-1'), worker(W.fresh, 'high-2')];
    await p.goto(origin + '/console');
    await p.waitFor(() => !document.getElementById('app').hidden && !document.getElementById('open-workers').hidden, null, { what: 'console opens' });
    await late.quiet();

    // The list was closed before its answer came. One of its workers has ended since, and the old answer does not bring it back.
    let first = await late.hold('dot-open');
    await open(1);
    await first.here();
    await p.click('#workers-close');
    await open(1);
    await end('high-1');
    assert.deepEqual(await names(), ['low-1', 'high-2']);
    await first.let();
    assert.deepEqual(await names(), ['low-1', 'high-2'], 'an ended worker stays gone');
    await p.click('#workers-close');
    // The same with an answer that never comes.
    first = await late.hold('dot-open');
    await open(1);
    await first.here();
    await p.click('#workers-close');
    await open(1);
    await first.fail();
    assert.deepEqual([await names(), await p.evaluate(() => document.getElementById('workers-note').textContent)], [['low-1', 'high-2'], ''], 'nor does an old failure stand over the list');
    // One has ended, and only the list that is read after it fails. Both are said, and nobody can end the gone one once more.
    first = await late.hold('dot-open');
    await p.click(rowOf('low-1') + ' .workers-end');
    await p.click('#app-confirm-ok');
    await first.here();
    await first.fail();
    await late.quiet();
    assert.deepEqual([await names(), await p.evaluate(() => document.getElementById('workers-note').textContent)],
      [['high-2'], L('작업자 1명을 끝냈습니다. 목록을 다시 불러오지 못했습니다. 닫고 다시 여세요.', 'Ended 1 worker. Could not load the list again. Close it and open it again.')]);
    await p.click('#workers-close');

    // Rooms: one that the list of rooms leaves out opens from here as it does by its address, one that is closed does not.
    Object.assign(state, { far: '', workers: [worker(W.idle, 'high-1'), worker(W.busy, 'far-1', { job: FAR, state: 'busy', canSend: false }), worker(W.u, 'gone-1', { job: 'cli/closed', closed: true })] });
    const visit = async (...at) => { await p.click(rowOf('far-1') + ' .workers-room'); await p.waitFor(([hash, said]) => location.hash === hash && document.getElementById('status').textContent === said, at, { what: 'the far room: ' + at }); };
    await open();
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#workers-list .workers-rows > li')].map(li => [li.querySelector('strong').textContent, li.querySelector('.workers-room').disabled])),
      [['high-1', false], ['far-1', false], ['gone-1', true]]);
    // Closed since the list was read: said, and the page stays where it is.
    await visit('#/room/console%2Fworkers', L('그 방은 열린 방 목록에 없습니다.', 'That room is not among the open rooms.'));
    state.far = FAR;
    await open();
    await visit('#/room/cli%2Ffar%20away', '');
    await late.quiet();
    assert.ok(await p.evaluate(() => document.getElementById('targets').textContent.includes('far-1')), 'its worker is on screen');

    assert.deepEqual(p.errors, []);
    console.log('ok browser ' + locale + ': the list of all open workers');
  } finally {
    await p.close();
  }
}

const browser = await launchBrowser(executable);
try {
  // DOT_LOCALE=ko or en runs one language, so both can run side by side.
  for (const [locale, en] of [['en-US', true], ['ko-KR', false]].filter(([l]) => l.startsWith(process.env.DOT_LOCALE || ''))) {
    await openWorkers(locale, en);
    // DOT_PART=list runs the list of all open workers alone.
    if (process.env.DOT_PART === 'list') continue;
    const L = (ko, english) => en ? english : ko;
    state = fresh();
    const p = await openPage(browser.cdp, { locale });
    const isPicked = v => [...document.querySelectorAll('#targets input')].find(i => i.value === v)?.checked;
    // A Dot worker choice folds the list behind a few rows; the button below them opens it again.
    const openList = async () => {
      // A click aimed while the page moves under a refresh can miss the button: press again only while the list is still closed.
      for (let tries = 3; tries && await p.evaluate(() => document.getElementById('targets').hidden); tries--) {
        await p.click('#targets-open');
        await p.waitFor(() => !document.getElementById('targets').hidden, null, { what: 'open list', timeout: 3000 }).catch(e => { if (tries === 1) throw e; });
      }
    };
    // The refresh after a send may still fold a list that was open a moment ago.
    const clickInList = async selector => {
      for (let tries = 3; tries; tries--) {
        await openList();
        if (await p.waitFor(s => !!document.querySelector(s)?.getClientRects().length, selector, { what: selector, timeout: 3000 }).then(() => true, e => { if (tries === 1) throw e; })) break;
      }
      await p.click(selector);
    };
    const pick = async value => {
      if (await p.evaluate(isPicked, value)) return;
      await openList();
      // The page may have chosen it itself just before, with the news after a send; a second press would take it away. An open list stops that.
      if (await p.evaluate(isPicked, value)) return;
      await p.evaluate(v => { const d = [...document.querySelectorAll('#targets input')].find(i => i.value === v)?.closest('details'); if (d) d.open = true; }, value);
      await p.click(`#targets input[value="${value}"]`);
      await p.waitFor(isPicked, value, { what: 'picked ' + value });
    };
    // The choice after next is made with the answer. Without one the list would unfold until the new messages are there, and move the text box
    // away from under a hand.
    const sendNow = async what => {
      state.roomDelay = 800;
      await p.click('#submit');
      await p.waitFor(() => document.getElementById('body').value === '', null, { what });
      assert.deepEqual(await p.evaluate(() => [document.getElementById('targets').hidden, document.querySelector('#routes input:checked').value]), [true, 'new:dot1'], what);
      state.roomDelay = 0;
    };
    const write = async text => {
      await p.type('#body', text);
      await p.evaluate(() => document.getElementById('body').dispatchEvent(new Event('input')));
    };
    const postsAfter = async n => { for (let i = 0; state.posts.length <= n && i < 200; i++) await new Promise(r => setTimeout(r, 25)); assert.ok(state.posts.length > n, 'a POST dot-worker'); return state.posts.at(-1); };
    const shot = async (name, at = '#targets .target-group[data-dot="dot1"]') => {
      if (!shots) return;
      for (const [w, size] of [[1280, 'wide'], [390, 'phone']]) for (const mode of ['light', 'dark']) {
        await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
        await p.resize(w, 900, w < 600);
        await p.evaluate(at => { if (at !== '#workers') document.activeElement?.blur?.(); const e = document.querySelector(at); e.scrollIntoView({ block: at === '#routes' ? 'center' : 'start' }); }, at);
        await new Promise(r => setTimeout(r, 250));
        writeFileSync(join(shots, `console-${name}-${en ? 'en' : 'ko'}-${size}-${mode}.png`), await p.screenshot());
      }
      await p.send('Emulation.setEmulatedMedia', { features: [] });
      await p.resize(1280, 900, false);
      await p.waitFor(() => innerWidth === 1280, null, { what: 'wide again' });
    };
    const redraw = async (what, test, arg) => { state.revision++; await p.click('#refresh'); await p.waitFor(test, arg, { what }); };
    const rowAt = async key => (await p.evaluate(groupRows, 'dot1')).find(r => r.key === key);
    const act = (key, name) => `#targets .target-row[data-key="${key}"] .target-act[data-act="${name}"]`;
    const press = async (key, name) => {
      await openList();
      const menu = `#targets .target-row[data-key="${key}"] .target-menu`, shown = s => !!document.querySelector(s)?.getClientRects().length;
      await p.evaluate(s => { const d = document.querySelector(s)?.closest('details'); if (d) d.open = true; }, act(key, name));
      if (!(await p.evaluate(shown, act(key, name)))) await p.click(menu);
      await p.waitFor(shown, act(key, name), { what: name + ' of ' + key });
      await p.click(act(key, name));
    };
    const has = s => !!document.querySelector(s), hasNot = s => !document.querySelector(s);
    const says = t => p.waitFor(t => document.getElementById('status').textContent.includes(t), t, { what: t });
    try {
      await p.goto(origin + '/console');
      await p.waitFor(() => !document.getElementById('app').hidden, null, { what: 'console opens' });
      await p.waitFor(() => !!document.querySelector('#targets input[value="new:dot1"]'), null, { what: 'Dot worker rows' });
      await p.waitFor(() => !document.getElementById('preset-bar').hidden, null, { what: 'preset bar from the PC list' });

      // ----- One row, one meaning: new worker, idle workers, busy workers (never folded). The Dot itself is a heading. -----
      const rows = await p.evaluate(groupRows, 'dot1');
      assert.deepEqual(rows.map(r => r.key), ['new:dot1', 'lead:dot1', W.idle, W.att, W.lead, W.spawn, W.disp, W.busy, W.q, W.u]);
      assert.ok(rows.every(r => !r.hidden), 'every row under dot1 is shown: ' + JSON.stringify(rows.filter(r => r.hidden)));
      const row = key => rows.find(r => r.key === key);
      assert.equal(row('new:dot1').name, L('＋ 새 작업자에게 맡기기', '+ New worker'));
      // However many are open, a new one can be asked for: ChatGPT decides whether there is room.
      assert.deepEqual([row('new:dot1').exclusive, row('new:dot1').disabled, row('new:dot1').facts],
        [true, false, []]);
      assert.deepEqual(row(W.idle).facts, [L('6.2-astra · high · 대기', '6.2-astra · high · Idle')]);
      assert.deepEqual(row(W.att).facts, [L('6.2-astra · low · 대기', '6.2-astra · low · Idle')]);
      assert.deepEqual(row(W.lead).facts, [L('6.2-astra · xhigh · 대기', '6.2-astra · xhigh · Idle'), L('리드가 관리', 'Managed by lead')]);
      for (const k of [W.idle, W.att, W.lead]) assert.deepEqual([row(k).exclusive, row(k).disabled], [true, false], k);
      // One that nobody used for almost a week says when it ends.
      for (const [hours, said] of [[-1, L('곧 끝남', 'ends soon')], [3.1, L('3시간 후 끝남', 'ends in 3 hr.')]]) {
        state.workers.find(w => w.id === W.idle).endsAt = new Date(Date.now() + hours * 3600000).toISOString();
        await redraw(said, ([key, text]) => document.querySelector('#targets .target-row[data-key="' + key + '"] .target-facts li')?.textContent === text, [W.idle, L('6.2-astra · high · 대기 · ', '6.2-astra · high · Idle · ') + said]);
      }
      assert.ok(row(W.spawn).facts.includes(L('시작 중 · Dot 응답 대기', 'Starting · waiting for Dot')), JSON.stringify(row(W.spawn)));
      assert.ok(row(W.disp).facts.includes(L('전달 중', 'Dispatching')));
      assert.equal(row(W.busy).act, L('작업 중 · #t1', 'Working · #t1'), 'a working worker links to its task');
      // Silence is said once it lasts, in the worker's row, among the participants and on its task, and never as a failure.
      const silent = () => p.evaluate(() => ({ row: [...document.querySelectorAll('#targets .target-facts li')].filter(x => /이후 소식 없음|No word since/.test(x.textContent)).map(x => [x.closest('.target-row').dataset.key, x.textContent, x.dataset.tone]),
        chips: [...document.querySelectorAll('#participants-body .pt-chip')].filter(x => /이후 소식 없음|No word since/.test(x.textContent)).map(x => x.textContent),
        next: [...document.querySelectorAll('#tasks .task-next')].map(x => x.textContent).filter(x => /소식이 없습니다|No word from/.test(x)) }));
      const heard = minutes => { for (const w of state.workers) if ([W.busy, W.q, W.u, W.idle].includes(w.id)) w.taskHeardAt = new Date(Date.now() - minutes * 60000).toISOString(); };
      assert.deepEqual(await silent(), { row: [], chips: [], next: [] }, 'nothing is said before it was heard from');
      heard(20);
      state.workers.find(w => w.id === W.lead).alias = 'xhigh-9';
      await redraw('a healthy pause', () => /xhigh-9/.test(document.getElementById('targets').textContent));
      assert.deepEqual(await silent(), { row: [], chips: [], next: [] });
      heard(47);
      await redraw('a quiet worker', () => /이후 소식 없음|No word since/.test(document.getElementById('targets').textContent));
      const quiet = await silent(), since = await p.evaluate(at => { const d = new Date(at); return window.madangDate[d.toDateString() === new Date().toDateString() ? 'clock' : 'stamp'](d); }, state.workers.find(w => w.id === W.busy).taskHeardAt);
      assert.deepEqual(quiet, { row: [[W.busy, L(since + ' 이후 소식 없음', 'No word since ' + since), 'wait']], chips: [L(since + ' 이후 소식 없음', 'No word since ' + since)],
        next: [L('작업자에게서 ' + since + ' 이후 소식이 없습니다. 아직 일하고 있을 수도 있습니다. 마지막 보고를 읽고 결과를 직접 확인해 보세요. 받는 대상에서 상태를 묻거나 작업자를 끝낼 수 있습니다.',
          'No word from the worker since ' + since + '. It may still be at work. Read its last report and look at the result. Under Recipients you can ask for its status or end it.')] }, 'only the busy one that waits for nobody');
      await shot('quiet-row', `#targets .target-row[data-key="${W.spawn}"]`);
      await shot('quiet-task', '#tasks-panel');
      await p.evaluate(() => { document.getElementById('participants').open = true; });
      await shot('quiet-participants', '#participants .pt-row:nth-child(4)');
      // Its turn has ended in ChatGPT without a DONE: that is said instead, and its task needs the owner.
      const busyOne = state.workers.find(w => w.id === W.busy);
      busyOne.stoppedAt = new Date().toISOString();
      await redraw('a stopped worker', () => /멈춤|Stopped without/.test(document.getElementById('targets').textContent));
      const halt = L('완료 보고 없이 멈춤', 'Stopped without a final report'), halted = await rowAt(W.busy);
      assert.deepEqual([halted.disabled, halted.facts.at(-1)], [true, L('덧붙인 글을 받지 못하는 상태입니다. 상태를 묻거나, 끝내고 새 작업자에게 맡기세요.', 'It would not get an addition. Ask for its status, or end it and use a new worker.')]);
      assert.equal(await p.evaluate(id => document.querySelector(`#targets .target-row[data-key="${id}"]`).textContent.includes('· #t1'), W.busy) &&
        await p.evaluate(([id, halt]) => document.querySelector(`#targets .target-row[data-key="${id}"]`).textContent.includes(halt), [W.busy, halt]), true);
      assert.deepEqual((await silent()).row, [], 'not silent as well');
      assert.deepEqual(await p.evaluate(() => { const c = [...document.querySelectorAll('#tasks .task')].find(x => /멈춤|Stopped without/.test(x.textContent));
        return [c?.dataset.tone, c?.querySelector('[data-facet="state"] dd').textContent, /저절로 이어지지 않습니다|does not go on by itself/.test(c?.querySelector('.task-next').textContent)]; }), ['attention', halt, true]);
      await shot('stopped-task', '#tasks-panel');
      // One that ChatGPT ended as it started: nothing was done, and the error is there as ChatGPT wrote it.
      Object.assign(busyOne, { neverStarted: true, stopReason: 'The model `gpt-9` is not supported when using Codex with a ChatGPT account.' });
      await redraw('a worker that never started', () => /시작하자마자 끝남|Ended as it started/.test(document.getElementById('targets').textContent));
      const dead = await p.evaluate(() => { const c = [...document.querySelectorAll('#tasks .task')].find(x => /시작하자마자 끝남|Ended as it started/.test(x.textContent));
        return [c?.dataset.tone, c?.querySelector('.task-detail').textContent, c?.querySelector('.task-next').textContent]; });
      assert.equal(dead[0], 'attention');
      assert.equal(dead[1], L('ChatGPT의 오류', 'Error from ChatGPT') + ' ' + busyOne.stopReason);
      assert.match(dead[2], /한 일은 없습니다.*다시 맡기세요|did nothing.*assign the task again/);
      await shot('never-started-task', '#tasks-panel');
      delete busyOne.neverStarted;
      delete busyOne.stopReason;
      delete busyOne.stoppedAt;
      await redraw('at work again', () => !/멈춤|시작하자마자 끝남|Stopped without|Ended as it started/.test(document.getElementById('targets').textContent));
      // Its Dot does not answer: its task says so in place of the state last known of it, and nothing moves.
      const states = () => p.evaluate(() => [...document.querySelectorAll('#tasks .task')].map(x => [x.querySelector('[data-facet="state"] dd').textContent, Math.round(x.getBoundingClientRect().height)]));
      for (const width of [1280, 360]) {
        await p.resize(width, 900, width < 500);
        const usual = await states();
        for (const [state_, says] of [['silent', L('Dot 답 없음', 'Dot: no answer')], ['checking', L('Dot 확인 중', 'Dot: checking')], ['unreachable', L('Dot 연결 문제', 'Dot: no signal')]]) {
          state.dotNote = { state: state_, since: new Date().toISOString(), waiting: 0 };
          await redraw('a task: ' + state_, t => [...document.querySelectorAll('#tasks [data-facet="state"] dd')].some(x => x.textContent === t), says);
          const now = await states();
          assert.deepEqual(now.map(([, height]) => height), usual.map(([, height]) => height), state_ + ' at ' + width);
          assert.equal(now.filter(([text]) => text === says).length, 1, 'only the one at work');
          if (width === 1280 && state_ === 'silent') await shot('silent-task', '#tasks-panel');
        }
        state.dotNote = undefined;
        await redraw('it answers', () => ![...document.querySelectorAll('#tasks [data-facet="state"] dd')].some(x => /Dot/.test(x.textContent)));
        assert.deepEqual(await states(), usual);
      }
      await p.resize(1280, 900, false);
      // What it does on the PC meanwhile, from the log of its tools: on its task and among the participants, only while it is at
      // work, and a sign of life like a message. It comes with the short answer too, when nothing was written.
      const doing = () => p.evaluate(() => { const said = x => x.textContent.replace(/\u00a0/g, ' ');
        return { task: [...document.querySelectorAll('#tasks .task-facts > div[data-facet="activity"]')].map(x => [...x.children].map(said)),
          chips: [...document.querySelectorAll('#participants-body .pt-chip')].map(said).filter(x => /호출 \d|\d calls?$/.test(x)) }; });
      const did = (minutes, what, calls, name) => ({ at: new Date(Date.now() - minutes * 60000).toISOString(), what, calls, ...(name && { name }) });
      assert.deepEqual(await doing(), { task: [], chips: [] });
      state.mark = 'x.1';
      state.activity = { [W.busy]: did(0, 'edit', 61, 'parser.ts'), [W.idle]: did(0, 'read', 5, 'notes.md'), [W.disp]: did(0, 'dream', 5) };
      await redraw('a worker at work', () => !!document.querySelector('#tasks [data-facet="activity"]'));
      const now = L('방금 · 파일 고치기 (parser.ts) · 호출 61번', 'just now · editing files (parser.ts) · 61 calls'), label = L('PC에서 마지막 움직임', 'Last action on the PC');
      assert.deepEqual(await doing(), { task: [[label, now]], chips: [now] }, 'only the busy one, and only what this page knows');
      assert.deepEqual(await silent(), { row: [], chips: [], next: [] }, 'it is at work, whatever it says');
      await shot('activity-task', '#tasks-panel');
      await shot('activity-participants', '#participants .pt-row:nth-child(4)');
      const poll = async test => {
        const before = state.shortAnswers;
        await p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await p.waitFor(test, null, { what: 'the short answer' });
        assert.ok(state.shortAnswers > before, 'nothing else was fetched');
      };
      state.activity = { [W.busy]: did(3, 'run', 62) };
      await poll(() => /62/.test(document.querySelector('#tasks [data-facet="activity"] dd')?.textContent));
      assert.deepEqual((await doing()).task, [[label, L('3분 전 · 명령 실행 · 호출 62번', '3 min. ago · running a command · 62 calls')]]);
      // Silent on the PC as well: from that moment on.
      state.activity = { [W.busy]: did(35, 'wait', 63) };
      await poll(() => /이후 소식 없음|No word since/.test(document.getElementById('targets').textContent));
      assert.notDeepEqual((await silent()).row, quiet.row, 'counted from the last action');
      assert.equal((await doing()).task.length, 1);
      state.activity = null;
      state.mark = '';
      await p.evaluate(() => { document.getElementById('participants').open = false; });
      for (const w of state.workers) delete w.taskHeardAt;
      state.workers.find(w => w.id === W.lead).alias = 'xhigh-1';
      await redraw('heard again', () => !/이후 소식 없음|No word since|xhigh-9/.test(document.getElementById('targets').textContent));
      assert.ok(row(W.q).facts.includes(L('질문 대기', 'Waiting for answer')) && row(W.q).act === L('질문에 답하기', 'Answer'));
      assert.ok(row(W.u).facts.includes(L('결과 확인 필요 · 상태를 물어보세요', 'Outcome unknown · ask for its status')));
      // One at work takes no other task, but more for the one it is at. One that takes nothing says why, and what to do instead.
      for (const k of [W.spawn, W.disp, W.busy, W.u]) assert.deepEqual([row(k).exclusive, row(k).disabled, row(k).facts[0]], [true, false, L('6.2-astra · high · 덧붙일 수 있음', '6.2-astra · high · takes additions')], k);
      assert.deepEqual([row(W.q).disabled, row(W.q).facts.at(-1)], [true, L('답을 기다리는 중입니다. 덧붙일 말은 답에 함께 쓰세요.', 'It waits for an answer. Write what you want to add with your answer.')]);
      for (const k of [W.idle, W.busy, W.u]) assert.deepEqual(row(k).acts, { check: L('상태 묻기', 'Ask status'), retire: L('끝내기', 'End') }, k);
      assert.equal(await p.evaluate(() => [...document.querySelectorAll('#targets input')].some(i => /^dot\d$/.test(i.value))), false, 'a Dot itself is no recipient');
      const head = await p.evaluate(() => {
        const g = document.querySelector('#targets .target-group[data-dot="dot1"]');
        const note = g.querySelector('.target-group-note');
        const input = g.querySelector('input[value="new:dot1"]');
        return { title: g.querySelector('h3').textContent, meta: g.querySelector('.target-group-meta').textContent, idle: g.querySelector('.target-idle:not([hidden])')?.textContent, note: note.textContent,
          described: (input.getAttribute('aria-describedby') || '').split(' ').includes(note.id) };
      });
      assert.equal(head.title, 'Dot · dot1');
      assert.equal(head.meta, L('열린 작업자 8명 · 작업 중 5 · 대기 3', '8 open · working 5 · idle 3'));
      assert.equal(head.idle, L('대기 3명 끝내기', 'End 3 idle'));
      assert.equal(head.note, L('일은 작업자 한 명에게 바로 갑니다. 고르면 다른 선택은 해제됩니다.', 'A task goes straight to one worker; picking one clears other targets.'));
      assert.ok(head.described, 'the exclusive hint describes the row');
      // Dot workers never become ordinary recipients, and a busy one is never hidden behind ‘Show unavailable’.
      assert.equal(await p.evaluate(() => document.querySelector('.targets-more').hidden), true, 'nothing folded');

      // ----- An idle worker takes work. -----
      await pick(W.idle);
      await write('Work at the cap.');
      await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'send at cap' });
      let n = state.posts.length;
      await p.click('#submit');
      assert.deepEqual([(await postsAfter(n)).worker, state.posts.at(-1).op], [W.idle, 'send']);
      await p.waitFor(() => document.getElementById('body').value === '', null, { what: 'sent at cap' });
      const retire = async wid => {
        state.workers = state.workers.filter(x => x.id !== wid);
        state.revision++;
        await p.click('#refresh');
        await p.waitFor(() => { const i = document.querySelector('#targets input[value="new:dot1"]'); return i && !i.disabled; }, null, { what: 'new worker free after retiring ' + wid });
      };
      state.workers = state.workers.filter(x => x.id !== W.disp);
      await retire(W.u);

      // ----- Unavailable reasons in words beside the row, not only on hover. -----
      const reasons = [
        ['not_single', L('Dot 연결이 정확히 하나이고 대기 중인 승인이 없어야 Dot 작업자를 쓸 수 있습니다.', 'The Dot needs exactly one connection and no pending approval to use Dot workers.')],
        ['not_subscribed', L('이 Dot에 활성 구독이 없습니다. ChatGPT에서 구독 요청을 한 번 보내세요.', 'This Dot has no active subscription. Send the subscription request once in ChatGPT.')]
      ];
      for (const [reason, text] of reasons) {
        state.dot2 = { available: false, reason, open: 0, busy: 0 };
        state.revision++;
        await p.click('#refresh');
        await p.waitFor(([t]) => {
          const r = [...document.querySelectorAll('#targets .target-group[data-dot="dot2"] .target-row')].find(x => x.dataset.key === 'new:dot2');
          return r && !r.hidden && r.querySelector('input').disabled && r.querySelector('.target-facts li')?.textContent === t;
        }, [text], { what: 'reason ' + reason });
      }
      // role_off: the Dot itself is off and folds with its new-worker row; unfolded, the switch and where it lives are named.
      state.dot2 = { available: false, reason: 'role_off', open: 0, busy: 0 };
      state.dot2Role = 'off';
      state.revision++;
      await p.click('#refresh');
      await p.waitFor(() => document.querySelector('#targets .target-group[data-dot="dot2"]')?.hidden === true, null, { what: 'off Dot folded' });
      await clickInList('.targets-more');
      const off = await p.waitFor(() => {
        const r = [...document.querySelectorAll('#targets .target-row')].find(x => x.dataset.key === 'new:dot2');
        return r && !r.closest('[hidden]') && r.querySelector('.target-facts li')?.textContent;
      }, null, { what: 'role_off reason' });
      assert.ok(off.includes(L('Dot 사용', 'Use this Dot')) && off.includes(L('이 PC 설정 → Dot', 'This PC settings → Dot')), off);
      await p.click('.targets-more');
      state.dot2 = { available: false, reason: 'blocked', open: 3, busy: 3 };
      state.dot2Role = 'workers';
      state.revision++;
      await p.click('#refresh');
      await p.waitFor(() => document.querySelector('#targets .target-group[data-dot="dot2"]')?.hidden === false, null, { what: 'dot2 back' });

      // ----- Exclusive choice: picking a Dot worker row clears PC recipients and hides the presets. -----
      await pick('coder');
      await pick('new:dot1');
      assert.deepEqual(await p.evaluate(checkedValues), ['new:dot1']);
      await p.waitFor(t => document.getElementById('targets-live').textContent === t, L('다른 받는 대상을 해제했습니다', 'Cleared other recipients'), { what: 'announced' });
      let pane = await p.evaluate(panel);
      assert.equal(pane.hidden, false);
      assert.equal(pane.presets, false, 'no PC presets for a Dot worker');
      assert.deepEqual([pane.picks, pane.model, pane.effort], [true, 'gpt-6.2-astra', 'max']);
      assert.deepEqual(pane.models, OPTIONS.models);
      assert.deepEqual(pane.efforts, en ? ['Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultra'] : ['낮음 (low)', '보통 (medium)', '높음 (high)', '매우 높음 (xhigh)', '최대 (max)', '울트라 (ultra)']);
      assert.equal(pane.note, '');
      // `ultra` says at once what it takes: it may start agents of its own.
      const effortNote = () => p.evaluate(() => { const n = document.getElementById('dot-config-effort'); return n.hidden ? '' : n.textContent; });
      assert.equal(await effortNote(), '');
      const effort = value => p.evaluate(v => { const s = document.getElementById('dot-effort'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }, value);
      await effort('ultra');
      assert.equal(await effortNote(), L('서브에이전트를 부를 수 있습니다. 부른 만큼 Dot의 6자리를 더 씁니다.', 'It may start subagents of its own. Each takes one more of the Dot’s six places.'));
      await effort('max');
      assert.equal(await effortNote(), '');
      for (const part of en ? ['Madang cannot verify what actually runs', 'Named max-N'.replace('Named', 'named'), 'dot1’s ChatGPT connection']
        : ['실제로 그 값으로 실행됐는지는 마당이 확인하지 못합니다', '이름은 자동으로 max-N이 됩니다', 'dot1의 ChatGPT 연결']) assert.ok(pane.detail.includes(part), part);
      assert.equal(await p.evaluate(() => document.querySelector('.dot-config-more:not(.dot-scope)').open), false, 'the technical part starts folded');
      // The list folds behind the rows, of which one names the choice; focus goes on from it, and the text box is near.
      assert.deepEqual(await p.evaluate(() => [document.getElementById('targets').hidden, document.getElementById('routes').hidden, document.activeElement.value,
        document.getElementById('targets-open').getAttribute('aria-expanded')]), [true, false, 'new:dot1', 'false']);
      assert.equal(pane.placeholder, L('새 작업자에게 맡길 첫 일', 'First task for the new worker'));
      assert.deepEqual([pane.submit, pane.submitOff], [L('새 작업자 소환하고 보내기', 'Spawn worker and send'), true], 'nothing written yet');
      // That row names the choice. Nothing repeats it above the text.
      const relation = () => p.evaluate(() => { const row = document.querySelector('#routes:not([hidden]) .route:has(input:checked)');
        return row ? row.querySelector('strong').textContent + ' | ' + row.querySelector('.route-about').textContent : document.getElementById('relation').textContent; });
      assert.equal(await relation(), L('dot1 새 작업자 | 앞 일을 모르고 새로 시작합니다', 'New worker of dot1 | Starts fresh, without what was done before'));
      assert.equal(await p.evaluate(() => document.getElementById('relation').textContent), '');
      // Picking an ordinary recipient ends the Dot choice and brings the presets back; a preset click picks its PC.
      await pick('coder');
      pane = await p.evaluate(panel);
      assert.deepEqual([pane.hidden, pane.presets, await p.evaluate(checkedValues)], [true, true, ['coder']]);
      assert.notEqual(pane.placeholder, L('새 작업자에게 맡길 첫 일', 'First task for the new worker'));
      await p.click('#targets input[value="coder"]');
      await p.waitFor(() => !document.querySelector('#targets input[value="coder"]').checked, null, { what: 'coder off' });
      await pick(W.idle);
      assert.equal(await p.evaluate(panel).then(x => x.presets), false);
      // A preset applies to a PC: picking the PC (which ends the Dot choice) brings the bar back, and its preset keeps it.
      await pick('coder');
      await p.click('#preset-chips button');
      await p.waitFor(() => document.querySelector('#targets input[value="coder"]').checked && document.getElementById('dot-config').hidden, null, { what: 'preset keeps the PC, no Dot choice' });
      await p.click('#targets input[value="coder"]');

      // ----- Spawn: model and effort, the exact request, then the new worker row highlighted. -----
      await pick('new:dot1');
      await p.evaluate(() => { const s = document.getElementById('dot-effort'); s.value = 'xhigh'; s.dispatchEvent(new Event('change')); });
      await p.evaluate(() => { const s = document.getElementById('dot-model'); s.value = 'gpt-6.2-sol'; s.dispatchEvent(new Event('change')); });
      assert.ok((await p.evaluate(panel)).detail.includes(L('이름은 자동으로 xhigh-N이 됩니다', 'named xhigh-N automatically')));
      await write('Map the build scripts.');
      await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'spawn ready' });
      if (shots) for (const [w, h] of [[1280, 900], [390, 844]]) {
        await p.resize(w, h, w < 800);
        await p.evaluate(() => document.getElementById('dot-config').scrollIntoView({ block: 'center' }));
        writeFileSync(join(shots, `console-spawn-${en ? 'en' : 'ko'}-${w}.png`), await p.screenshot());
        await p.resize(1280, 900, false);
      }
      n = state.posts.length;
      await sendNow('a new worker asked for');
      const spawn = await postsAfter(n);
      assert.deepEqual(Object.keys(spawn).sort(), ['brief', 'dot', 'effort', 'job', 'model', 'op', 'request']);
      assert.deepEqual([spawn.op, spawn.job, spawn.dot, spawn.model, spawn.effort, spawn.brief],
        ['spawn', JOB, 'dot1', 'gpt-6.2-sol', 'xhigh', 'Map the build scripts.']);
      assert.match(spawn.request, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      await p.waitFor(fw => {
        const r = [...document.querySelectorAll('#targets .target-row')].find(x => x.dataset.key === fw);
        return r && r.dataset.flash === 'true' && document.getElementById('body').value === '';
      }, W.fresh, { what: 'new worker row highlighted' });
      assert.equal(await p.evaluate(statusText), L('xhigh-2 소환을 맡겼습니다 · Dot 응답을 기다립니다', 'Spawn of xhigh-2 requested · waiting for the Dot'));
      assert.deepEqual([(await p.evaluate(panel)).hidden, await p.evaluate(checkedValues)], [false, ['new:dot1']], 'the next task would go to a new worker of the same Dot');
      await p.waitFor(fw => [...document.querySelectorAll('#targets .target-row')].find(x => x.dataset.key === fw)?.dataset.flash !== 'true', W.fresh, { what: 'highlight ends', timeout: 5000 });
      const started = await rowAt(W.fresh);
      assert.equal(started.facts[0], L('6.2-sol · xhigh · 덧붙일 수 있음', '6.2-sol · xhigh · takes additions'));
      assert.ok(started.facts.includes(L('시작 중 · Dot 응답 대기', 'Starting · waiting for Dot')), JSON.stringify(started));
      assert.deepEqual([started.disabled, started.act], [false, '']);

      // ----- An answer that is refused says why in its own words, and can be sent again. -----
      await clickInList(`#targets .target-row[data-key="${W.q}"] .target-act:not([data-act])`);
      await p.waitFor(() => document.activeElement?.id === 'body', null, { what: 'answer draft' });
      const answered = state.actions.length;
      await p.type('#body', 'Version two.');
      state.actionReplies.push([409, { error: 'worker_control_pending' }]);
      await p.click('#submit');
      await p.waitFor(t => document.getElementById('status').textContent.includes(t), L('아직 처리 중인 제어가 있습니다', 'still has a control in flight'), { what: 'an answer refused in its own words' });
      await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'answer again' });
      await sendNow('answer sent');
      assert.equal(state.actions.length, answered + 2);
      state.actions.length = 0;
      state.workers = [...WORKERS().filter(w => ![W.spawn, W.disp, W.u].includes(w.id)), Object.assign(state.workers.find(w => w.id === W.fresh), { state: 'idle', canSend: true, activeOp: null })];
      await redraw('the room as before', has, `#targets input[value="${W.fresh}"]:not(:disabled)`);

      // ----- Send to the owner's worker and to a lead-managed one: op send with the dw… id. -----
      for (const [wid, alias, lead] of [[W.att, 'low-1', false], [W.lead, 'xhigh-1', true]]) {
        await pick(wid);
        pane = await p.evaluate(panel);
        assert.equal(await relation(), L(alias + '에게 이어서 | 그 대화를 이어갑니다', 'Continue with ' + alias + ' | its conversation goes on'));
        assert.equal(pane.picks, false, 'no effort selector for an existing worker');
        assert.equal(pane.note, L('7일 동안 일이 없는 작업자는 저절로 종료됩니다.', 'A worker without a task for 7 days ends by itself.'));
        assert.ok(pane.detail.includes(L('요청한 모델 gpt-6.2-astra · 추론 수준 ', 'Requested model gpt-6.2-astra · reasoning level ') + (lead ? 'xhigh' : 'low')), pane.detail);
        assert.equal(pane.lead, lead ? L('이 작업이 끝날 때까지 리드는 이 작업자에게 일을 보낼 수 없습니다.', 'Until this task ends, the lead cannot send work to this worker.') : '');
        await write('Next step for ' + alias + '.');
        await p.waitFor(t => document.getElementById('submit').textContent === t && !document.getElementById('submit').disabled, L(alias + '에게 보내기', 'Send to ' + alias), { what: 'send ready ' + alias });
        n = state.posts.length;
        await sendNow('sent to ' + alias);
        const sent = await postsAfter(n);
        assert.deepEqual(Object.keys(sent).sort(), ['body', 'job', 'op', 'request', 'worker']);
        assert.deepEqual([sent.op, sent.job, sent.worker, sent.body], ['send', JOB, wid, 'Next step for ' + alias + '.']);
        await p.waitFor(() => document.getElementById('body').value === '' && !document.getElementById('refresh').disabled, null, { what: 'sent to ' + alias });
        assert.ok((await p.evaluate(statusText)).includes(alias));
      }
      assert.equal(state.actions.length, 0, 'Dot worker work never goes through POST actions');

      // ----- Answer: the busy worker's own button opens the inline answer to its question. -----
      await clickInList(`#targets .target-row[data-key="${W.q}"] .target-act:not([data-act])`);
      await p.waitFor(() => document.activeElement?.id === 'body', null, { what: 'answer draft' });
      assert.equal(await p.evaluate(() => document.getElementById('submit').textContent), L('답변 보내기', 'Send answer'));
      assert.match(await p.evaluate(() => document.getElementById('relation').textContent), /#q1 · ask-1/);
      await p.click('#cancel');
      // An explicit answerId: null is the server's word (nothing to answer here): no Answer button.
      const qWorker = state.workers.find(x => x.id === W.q);
      qWorker.answerId = null;
      state.revision++;
      await p.click('#refresh');
      const noAnswer = await p.waitFor(new Function('return (' + groupRows + ')("dot1").find(r => r.key === "' + W.q + '" && r.act === "")'), null, { what: 'explicit answerId null' });
      assert.ok(noAnswer.facts.includes(L('질문 대기', 'Waiting for answer')), JSON.stringify(noAnswer));
      qWorker.answerId = 'q1';
      state.revision++;
      await p.click('#refresh');
      await p.waitFor(new Function('return (' + groupRows + ')("dot1").find(r => r.key === "' + W.q + '")?.act === "' + L('질문에 답하기', 'Answer') + '"'), null, { what: 'the answer button again' });
      // A working worker's row opens its task by itself.
      await openList();
      await p.click(`#targets .target-row[data-key="${W.busy}"] .target-act:not([data-act])`);
      await p.waitFor(() => document.activeElement?.dataset?.key === 't1', null, { what: 'jumped to #t1' });
      assert.equal(await p.evaluate(() => document.getElementById('task-view').hidden), false);
      await p.click('#task-view-back');
      await p.waitFor(() => document.getElementById('task-view').hidden && !!document.querySelector('#history article[data-key="s1"]'), null, { what: 'the room again' });

      // ----- Timeline names: a room worker by alias, a departed one as ‘Dot worker dw…’. -----
      const names = await p.evaluate(() => ['r1', 's1'].map(k => document.querySelector(`#history article[data-key="${k}"]`)?.textContent || ''));
      assert.ok(names[0].includes('busy-1') && !names[0].includes('dw6f'), names[0]);
      assert.ok(names[1].includes(L('Dot 작업자 dw0e0e0e', 'Dot worker dw0e0e0e')), names[1]);

      // ----- Dot report: a failed worker task shows the server's report as one plain line; a reused card drops it. -----
      const reportOf = k => { const r = document.querySelector(`#history article[data-key="${k}"] .dot-report`); return r ? { hidden: r.hidden, text: r.textContent, shown: !!r.offsetParent } : null; };
      state.messages.push(m('f1', 'INSTRUCTION', 'pc', W.busy, 'Spawn a helper.', { state: 'failed', dotReport: 'spawn refused by runtime' }),
        m('f2', 'INSTRUCTION', 'pc', W.busy, 'Still running.', { state: 'started', dotReport: 'not a failure' }));
      state.revision++;
      await p.click('#refresh');
      const shownReport = await p.waitFor(new Function('return (' + reportOf + ')("f1")?.text || ""'), null, { what: 'Dot report shown' });
      assert.equal(shownReport, L('Dot 보고: spawn refused by runtime', 'Dot report: spawn refused by runtime'));
      assert.deepEqual(await p.evaluate(reportOf, 'f1'), { hidden: false, text: shownReport, shown: true });
      assert.deepEqual(await p.evaluate(reportOf, 'f2'), { hidden: true, text: '', shown: false }, 'only failed, rejected or uncertain');
      assert.equal(await p.evaluate(() => document.querySelector('#history article[data-key="f1"] .dot-report').children.length), 0, 'plain text');
      // The same card, updated without a report: hidden and emptied, not left stale.
      const f1 = state.messages.find(x => x.id === 'f1');
      delete f1.dotReport;
      state.revision++;
      await p.click('#refresh');
      await p.waitFor(new Function('const r = (' + reportOf + ')("f1"); return r && r.hidden && r.text === ""'), null, { what: 'stale Dot report cleared' });
      assert.equal(await p.evaluate(reportOf, 'f1').then(r => r.shown), false);
      state.messages = state.messages.filter(x => x.id !== 'f1' && x.id !== 'f2');
      state.revision++;
      await p.click('#refresh');
      await p.waitFor(() => !document.querySelector('#history article[data-key="f1"]'), null, { what: 'report cards gone' });

      // ----- A PC draft from a result never keeps an earlier Dot choice: Send goes to the PC, never to the worker. -----
      const pcDraft = async (what, open) => {
        await p.evaluate(() => { const b = document.getElementById('body'); b.value = ''; b.dispatchEvent(new Event('input')); });
        await pick(W.idle);
        await p.waitFor(t => document.getElementById('submit').textContent === t, L('high-1에게 보내기', 'Send to high-1'), { what: 'Dot choice before ' + what });
        // Real pointer input: it waits for the button to be enabled, which it is only once the room is fresh again after
        // the previous send. A script click on a disabled button would be dropped without a trace.
        await open();
        await p.waitFor(() => document.getElementById('body').value.trim() !== '', null, { what: what + ' draft' });
        const after = await p.evaluate(panel);
        assert.deepEqual([await p.evaluate(checkedValues), after.hidden], [['coder'], true], what + ' drops the Dot choice');
        assert.doesNotMatch(after.submit, /high-1|Spawn|소환/, what);
        const posts = state.posts.length, actions = state.actions.length;
        await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: what + ' ready' });
        await p.click('#submit');
        for (let i = 0; state.actions.length === actions && i < 200; i++) await new Promise(r => setTimeout(r, 25));
        assert.equal(state.posts.length, posts, what + ': no POST dot-worker');
        assert.equal(state.actions.length, actions + 1, what + ': one POST actions');
        assert.deepEqual([state.actions.at(-1).op, state.actions.at(-1).targetIds], ['send', ['coder']], JSON.stringify(state.actions.at(-1)));
        await p.waitFor(() => document.getElementById('body').value === '', null, { what: what + ' sent' });
      };
      await pcDraft('New from excerpt', () => p.click('#history article[data-key="c2"] .card-tools > button'));
      await pcDraft('Write handover draft', async () => {
        await p.click('#history article[data-key="r1"] details.handover > summary');
        await p.click('#history article[data-key="r1"] .handover-pick[data-option="coder"]');
      });
      // ----- Files chosen for one text never go along with the draft that takes its place, and are not dropped unasked. -----
      const files = () => [...document.querySelectorAll('#attach-list .attach-name')].map(x => x.textContent);
      const handOver = async yes => {
        await p.evaluate(yes => { window.asked = []; window.confirm = text => { window.asked.push(text); return yes; }; }, yes);
        await p.waitFor(() => !document.getElementById('submit').textContent.includes('…'), null, { what: 'idle' });
        if (!await p.evaluate(() => document.querySelector('#history article[data-key="r1"] details.handover').open)) await p.click('#history article[data-key="r1"] details.handover > summary');
        await p.click('#history article[data-key="r1"] .handover-pick[data-option="coder"]');
        return p.evaluate(() => window.asked);
      };
      await p.evaluate(() => {
        const data = new DataTransfer();
        data.items.add(new File(['x'], 'only-mine.txt'));
        document.getElementById('body').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
      });
      assert.deepEqual(await p.evaluate(files), ['only-mine.txt']);
      assert.deepEqual(await handOver(false), [L('첨부 목록을 비우고 #r1 인계 초안을 넣을까요?', 'Clear the attached files and put in a handover draft from #r1?')]);
      assert.deepEqual([await p.evaluate(files), await p.evaluate(() => document.getElementById('body').value)], [['only-mine.txt'], ''], 'kept');
      assert.equal((await handOver(true)).length, 1);
      await p.waitFor(() => document.getElementById('body').value !== '', null, { what: 'handover draft' });
      assert.deepEqual(await p.evaluate(files), [], 'the files went with their text');
      await p.evaluate(() => { const b = document.getElementById('body'); b.value = ''; b.dispatchEvent(new Event('input')); });
      state.actions.length = 0;

      // ----- A refresh that lands while the reader scrolls keeps their scroll; only the shift new content causes is undone. -----
      // (Undoing the reader's own scroll also moved rows out from under a click in progress.)
      await p.waitFor(() => !document.getElementById('submit').textContent.includes('…') && document.querySelector('#history article[data-key="c2"]'), null, { what: 'settled' });
      state.messages = state.messages.filter(x => !/^i\d/.test(x.id));
      await redraw('the first messages', () => !document.querySelector('#history article[data-key^="i"]'));
      // Just past the start of the history, however long what stands above it is: the newest card is the one being read.
      const at = 30 + await p.evaluate(() => Math.round(document.getElementById('history').getBoundingClientRect().top + scrollY));
      await p.evaluate(y => window.scrollTo(0, y), at);
      assert.equal(await p.evaluate(() => Math.round(scrollY)), at, 'the page scrolls');
      const hits = state.roomsHits;
      state.roomDelay = 500;
      state.messages.push(m('n1', 'REPORT', W.busy, 'pc', 'A newer report above the reader.'));
      state.revision++;
      await p.evaluate(() => document.getElementById('refresh').click());
      for (let i = 0; state.roomsHits === hits && i < 200; i++) await new Promise(r => setTimeout(r, 10));
      await new Promise(r => setTimeout(r, 50));
      const cardTop = () => Math.round(document.querySelector('#history article[data-key="c2"]').getBoundingClientRect().top);
      const scrolled = await p.evaluate(() => { window.scrollBy(0, -200); return Math.round(scrollY); });
      const top = await p.evaluate(cardTop);
      await p.waitFor(() => !!document.querySelector('#history article[data-key="n1"]'), null, { what: 'newer report arrived' });
      state.roomDelay = 0;
      assert.equal(scrolled, at - 200);
      assert.ok(Math.abs(await p.evaluate(cardTop) - top) <= 1, 'the card the reader scrolled to stays put');
      assert.ok(await p.evaluate(() => Math.round(scrollY)) > at - 200, 'the new card above was compensated');
      state.messages = state.messages.filter(x => x.id !== 'n1');
      state.revision++;
      await p.click('#refresh');
      await p.waitFor(() => !document.querySelector('#history article[data-key="n1"]'), null, { what: 'newer report gone' });

      // ----- Unknown outcome: the same request, byte for byte, until it is known. -----
      await pick(W.idle);
      await write('Run the slow check.');
      await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'retry setup' });
      // A connection lost mid-answer, then a 503, then the confirmation.
      const first = state.posts.length;
      const retry = L('같은 요청 다시 보내기', 'Retry same request');
      state.replies.push('drop');
      await p.click('#submit');
      await postsAfter(first);
      await p.waitFor(t => document.getElementById('submit').textContent === t && !document.getElementById('submit').disabled, retry, { what: 'retry offered after a lost connection' });
      // The unconfirmed request holds the draft and the room: a refresh keeps it, the room picker stays locked.
      assert.equal(await p.evaluate(() => document.getElementById('rooms').disabled), true, 'room switch locked while unconfirmed');
      state.revision++;
      await p.click('#refresh');
      await new Promise(r => setTimeout(r, 300));
      assert.deepEqual(await p.evaluate(() => [document.getElementById('submit').textContent, document.getElementById('rooms').disabled,
        document.getElementById('relation').textContent]), [retry, true, L('Proj · 기본 방 · PC Desk PC · Dot 작업자 · high-1 · 처리 여부 미확인', 'Proj · Main room · PC Desk PC · Dot worker · high-1 · outcome not confirmed')]);
      state.replies.length = 0;
      state.replies.push([503, { error: 'unavailable' }]);
      n = state.posts.length;
      await p.click('#submit');
      await postsAfter(n);
      await p.waitFor(t => document.getElementById('submit').textContent === t && !document.getElementById('submit').disabled, retry, { what: 'still retry after 503' });
      n = state.posts.length;
      await p.click('#submit');
      await postsAfter(n);
      const tries = state.posts.slice(first);
      assert.equal(tries.length, 3, 'lost, 503 and confirmed');
      assert.equal(new Set(tries.map(x => JSON.stringify(x))).size, 1, 'identical requests: ' + JSON.stringify(tries));
      assert.equal(tries[0].worker, W.idle);
      await p.waitFor(() => document.getElementById('body').value === '', null, { what: 'retry confirmed' });
      assert.equal(await p.evaluate(() => document.getElementById('rooms').disabled), false, 'room switch free once confirmed');

      // ----- Committed, answer lost, then the room changed: the same request replays instead of failing. -----
      await pick(W.idle);
      await write('Committed before the cut.');
      await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'commit setup' });
      const before = state.posts.length;
      state.replies.push('commit-drop');
      await p.click('#submit');
      await postsAfter(before);
      await p.waitFor(t => document.getElementById('submit').textContent === t && !document.getElementById('submit').disabled, retry, { what: 'retry after a committed cut' });
      state.revision++;
      await p.click('#refresh');
      await new Promise(r => setTimeout(r, 300));
      const replays = state.replayed;
      await p.click('#submit');
      await postsAfter(before + 1);
      const again = state.posts.slice(before);
      assert.equal(again.length, 2);
      assert.equal(JSON.stringify(again[0]), JSON.stringify(again[1]), 'the same request');
      assert.equal(state.replayed, replays + 1, 'answered as a replay');
      await p.waitFor(() => document.getElementById('body').value === '', null, { what: 'replay confirmed' });

      // ----- Refusals: the code's own sentence, never ‘messages changed’. -----
      const refusals = [
        ['worker_busy', 409, L('이 Dot 작업자는 지금 다른 작업을 하고 있습니다', 'This Dot worker is working on another task')],
        ['binding_drift', 409, L('보내는 사이 Dot 연결이나 역할이 바뀌었습니다', 'The Dot connection or role changed while sending')],
        ['request_conflict', 409, L('같은 요청 ID에 다른 내용이 왔습니다', 'The same request ID came with different content')],
        ['room_closed', 403, L('닫히거나 만료된 방입니다', 'This room is closed or expired')],
        ['worker_not_found', 403, L('Dot 작업자를 찾지 못했습니다', 'Dot worker not found')],
        ['room_unavailable', 403, L('이 방을 쓸 수 없습니다', 'This room is unavailable')],
        ['dot_not_subscribed', 403, L('이 Dot에 활성 구독이 없습니다. ChatGPT에서 구독 요청을 한 번 보내세요.', 'This Dot has no active subscription. Send the subscription request once in ChatGPT.')]
      ];
      for (const [code, status, text] of refusals) {
        await pick(W.idle);
        await write('Try ' + code + '.');
        await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'ready for ' + code });
        state.replies.push([status, { error: code }]);
        n = state.posts.length;
        await p.click('#submit');
        await postsAfter(n);
        const said = await p.waitFor(t => document.getElementById('status').textContent.includes(t) && document.getElementById('status').textContent, text, { what: 'refusal ' + code });
        assert.doesNotMatch(said, /기록이 변경됐습니다|The messages changed|^[a-z_]+$/, code);
        await p.waitFor(() => document.getElementById('submit').textContent !== (document.documentElement.lang === 'ko' ? '같은 요청 다시 보내기' : 'Retry same request'), null, { what: 'no retry after a refusal' });
        // The written text is kept for another try.
        assert.equal(await p.evaluate(() => document.getElementById('body').value), 'Try ' + code + '.');
      }

      // ----- A chosen worker that stops being available drops out of the draft, with a notice. -----
      await pick(W.idle);
      Object.assign(state.workers.find(x => x.id === W.idle), { state: 'busy', canSend: false, activeOp: { kind: 'dispatch', outcome: 'claimed' } });
      state.revision++;
      await p.click('#refresh');
      await p.waitFor(t => document.getElementById('status').textContent === t, L('고른 대상을 이제 쓸 수 없습니다. 받는 대상을 다시 고르세요.', 'Target availability changed. Pick a target again.'), { what: 'availability notice' });
      assert.deepEqual([await p.evaluate(checkedValues), (await p.evaluate(panel)).hidden], [[], true]);

      // ----- Something more for one at work: written in the same box, for the work on screen and for no other. -----
      const adds = L('busy-1의 일에 덧붙이기 | 하던 일: Collect the logs.', 'Add to the task of busy-1 | At work on: Collect the logs.');
      const buttons = () => [...document.querySelectorAll('#tasks .task')].filter(x => !x.querySelector('.task-add').hidden).map(x => x.dataset.key);
      // With its name, where that is written and not only spoken.
      const fact = () => p.evaluate(() => { const f = document.querySelector('#tasks .task[data-key="t1"] [data-facet="added"]'); return f ? [...f.children].filter(x => x.getBoundingClientRect().width > 1).map(x => x.textContent) : []; });
      const added = () => state.messages.filter(x => x.addition), written = () => p.evaluate(() => document.getElementById('body').value);
      assert.deepEqual([(await p.evaluate(buttons)).includes('t1'), (await p.evaluate(buttons)).includes('t2')], [true, false], 'no button at one that waits for an answer');
      // What a new worker would have got beside the text has no place here, and none of it is sent. Nor does a word of what this device may hand
      // out: the task began elsewhere.
      await pick('new:dot1');
      assert.equal(await p.evaluate(() => document.getElementById('dot-config-limit').textContent), L('이 기기에서 맡긴 Dot 작업은 읽기만 합니다. ‘작업 지시와 승인’ 기기에서 보내면 수정이나 실행도 맡길 수 있습니다.',
        'Dot tasks from this device only read. A device with ‘Assign and approve’ can also hand out edits and commands.'));
      await p.evaluate(() => { const s = document.getElementById('dot-scope'); s.value = 'Read the maps only.'; s.dispatchEvent(new Event('input')); });
      await pick(W.busy);
      await write('가'.repeat(1366));
      assert.equal(await relation(), adds);
      pane = await p.evaluate(panel);
      assert.deepEqual([pane.hidden, pane.picks, pane.lead, pane.presets, pane.submit, pane.placeholder], [false, false, '', false, L('덧붙이기', 'Add to the task'), L('하던 일에 덧붙일 글', 'What to add to the task')]);
      assert.deepEqual(await p.evaluate(() => ['dot-scope-box', 'dot-config-detail', 'dot-as-is', 'dot-config-look', 'dot-config-limit'].filter(x => document.getElementById(x).getClientRects().length)), []);
      for (const part of en ? ['neither wakes nor stops the worker', 'with its next report, or before it ends at the latest', 'within the scope of that task', '4 KB at most']
        : ['깨우거나 멈추지 않습니다', '다음 보고 때, 늦어도 끝나기 전에 받습니다', '그 일의 작업 범위 안에서', '4KB(한글 1,300자쯤)까지']) assert.ok(pane.note.includes(part), part);
      await p.resize(360, 800, true);
      let narrow = await p.evaluate(overflowReport);
      assert.deepEqual([narrow.scroll, narrow.out], [false, []]);
      await p.resize(1280, 900, false);
      n = state.posts.length;
      await p.click('#submit');
      await says(L('보내지 않았습니다. 글이 2바이트(한글 1자쯤) 깁니다.', 'Not sent. The text is 2 bytes too long.'));
      assert.equal(state.posts.length, n);
      // Nobody knows whether it went through: the same request once more, and it is added once.
      await write('Also the server logs.');
      await shot('add-picked', '#routes');
      state.replies.push('commit-drop');
      await p.click('#submit');
      const more = await postsAfter(n);
      assert.deepEqual(more, { op: 'add', job: JOB, request: more.request, worker: W.busy, expectedOpId: 'op-busy-1', body: 'Also the server logs.' });
      await p.waitFor(t => document.getElementById('submit').textContent === t && !document.getElementById('submit').disabled, retry, { what: 'retry of an addition' });
      assert.equal(await p.evaluate(() => document.getElementById('relation').textContent), L('Proj · 기본 방 · PC Desk PC · 하던 일에 덧붙이기 · busy-1 · 처리 여부 미확인', 'Proj · Main room · PC Desk PC · Add to a task · busy-1 · outcome not confirmed'));
      await sendNow('the addition is confirmed');
      assert.deepEqual([JSON.stringify(state.posts.at(-1)), state.posts.length, added().length], [JSON.stringify(more), n + 2, 1]);
      await says(L('busy-1의 일에 덧붙였습니다 · 다음 보고 때, 늦어도 끝나기 전에 받습니다', 'Added to the task of busy-1 · it gets this with its next report, or before it ends at the latest'));
      // In the record and on the card of its task it is an addition, and both say whether the worker has it.
      const inRecord = () => p.evaluate(key => { const a = document.querySelector(`#history article[data-key="${key}"]`); return [a.querySelector('.head-line').textContent.split(' · ')[1], a.querySelector('footer').firstChild.data]; }, added().at(-1).id);
      await p.waitFor(key => !!document.querySelector(`#history article[data-key="${key}"]`), added()[0].id, { what: 'the addition in the record' });
      const waitsText = L('작업자가 아직 받지 않음', 'The worker does not have it yet'), hasText = L('작업자가 받음', 'The worker has it');
      assert.deepEqual([await inRecord(), await fact()], [[L('덧붙임', 'Addition') + ' #' + added()[0].id, waitsText], [L('덧붙임', 'Added'), 'Also the server logs. · ' + waitsText]]);
      await shot('add-sent', '#tasks-panel');
      added()[0].addition = 'received';
      await redraw('the worker has it', t => document.querySelector('#tasks .task[data-key="t1"] [data-facet="added"] dd').textContent.endsWith(t), hasText);
      assert.equal((await inRecord())[1], hasText);
      // From the card: the same choice, and what is written already stays. The worker asked meanwhile, so nothing is added, and the text is still there.
      const atWork = state.workers.find(x => x.id === W.busy);
      await write('One thing more.');
      await p.click('#tasks .task[data-key="t1"] .task-add');
      await says(L('덧붙일 글을 쓰세요.', 'Write what to add.'));
      assert.deepEqual([await relation(), await p.evaluate(() => document.activeElement.id), await written()], [adds, 'body', 'One thing more.']);
      atWork.attention = 'question';
      n = state.posts.length;
      await p.click('#submit');
      await postsAfter(n);
      await says(L('덧붙이지 않았습니다. 답을 기다리는 중입니다. 덧붙일 말은 답에 함께 쓰세요.', 'Nothing was added. It waits for an answer. Write what you want to add with your answer.'));
      await p.waitFor(() => document.getElementById('routes').hidden && !document.getElementById('refresh').disabled, null, { what: 'the choice is gone' });
      assert.deepEqual([await written(), added().length, await p.evaluate(buttons).then(x => x.includes('t1'))], ['One thing more.', 1, false]);
      // It is at other work by now: the addition was for what it did before.
      atWork.attention = null;
      await redraw('at work again', has, `#targets input[value="${W.busy}"]:not(:disabled)`);
      await pick(W.busy);
      atWork.opId = 'op-busy-1b';
      await redraw('other work', () => document.getElementById('routes').hidden);
      assert.deepEqual([await p.evaluate(statusText), await written()], [L('하던 일이 그사이 끝났거나 바뀌었습니다. 지금 일하는 작업자를 고르거나 새 일로 맡기세요.', 'What it was doing has ended or changed meanwhile. Choose a worker that is at work now, or give it as a new task.'), 'One thing more.']);
      // Its worker ends while nobody knows whether an addition went through. The choice is kept for the retry alone and goes with it, the text stays.
      await pick(W.busy);
      n = state.posts.length;
      state.replies.push('drop');
      await p.click('#submit');
      await postsAfter(n);
      await p.waitFor(t => document.getElementById('submit').textContent === t && !document.getElementById('submit').disabled, retry, { what: 'retry of the next addition' });
      const everyone = state.workers;
      state.workers = everyone.filter(w => w !== atWork);
      await redraw('its worker has ended', hasNot, `#targets input[value="${W.busy}"]`);
      assert.equal(await p.evaluate(() => document.getElementById('routes').hidden), false, 'kept for the retry');
      await p.click('#cancel');
      await says(L('재시도를 중단했습니다. ', 'Stopped retrying. '));
      assert.deepEqual([await p.evaluate(() => ['routes', 'dot-config', 'targets'].map(x => document.getElementById(x).hidden)), await p.evaluate(statusText), await written()], [[true, true, false],
        L('재시도를 중단했습니다. 새 요청을 보내기 전에 기록을 확인하세요 · 하던 일이 그사이 끝났거나 바뀌었습니다. 지금 일하는 작업자를 고르거나 새 일로 맡기세요.',
          'Stopped retrying. Check the messages before sending a new request · What it was doing has ended or changed meanwhile. Choose a worker that is at work now, or give it as a new task.'), 'One thing more.']);
      state.workers = everyone;
      // Where a lead directs the room, the owner hears first that this passes it by.
      state.led = true;
      await redraw('a lead in the room', has, `#targets input[value="${W.busy}"]:not(:disabled)`);
      await pick(W.busy);
      n = state.posts.length;
      await p.click('#submit');
      await p.waitFor(() => document.getElementById('app-confirm').open, null, { what: 'the lead is named' });
      assert.deepEqual(await p.evaluate(() => ['title', 'text', 'ok'].map(x => document.getElementById('app-confirm-' + x).textContent)), [L('리드가 지휘 중인 방입니다', 'A lead is directing this room'),
        L('이 글은 리드를 거치지 않고 작업자에게 바로 갑니다. 리드에게도 이 방의 기록으로 보입니다.', 'This goes straight to the worker, without passing the lead. The lead can see it in the room’s record.'), L('덧붙이기', 'Add it')]);
      await p.click('#app-confirm-ok');
      assert.deepEqual([(await postsAfter(n)).expectedOpId, added().length], ['op-busy-1b', 2]);
      state.led = false;
      await p.waitFor(t => document.querySelector('#tasks .task[data-key="t1"] [data-facet="added"] dd').textContent === t, L('2개 중 마지막 · One thing more. · ', 'last of 2 · One thing more. · ') + waitsText, { what: 'the last one on the card' });
      // Tasks that open with the same words are told apart here as on their cards.
      const t1 = state.messages.find(x => x.id === 't1'), t2 = state.messages.find(x => x.id === 't2'), bodies = [t1.body, t2.body];
      for (const task of [t1, t2]) task.body = 'In D:\\Projects\\Field data\\2026\\raw, without changing any file: ' + task.body;
      await redraw('two alike', t => document.getElementById('targets').textContent.includes(t), '#t1 · … ');
      assert.deepEqual([(await rowAt(W.busy)).facts.at(-1), (await rowAt(W.q)).facts.find(x => x.startsWith('#'))], ['#t1 · … Collect the logs.', '#t2 · … Review the API.']);
      [t1.body, t2.body] = bodies;

      // ----- A room note never uses the Dot choice. -----
      await pick('new:dot1');
      await p.evaluate(() => { const s = document.getElementById('op'); s.value = 'note'; s.dispatchEvent(new Event('change')); });
      await p.waitFor(() => document.getElementById('dot-config').hidden && document.querySelector('#targets input[data-exclusive]:checked').disabled, null, { what: 'note mode' });
      await p.evaluate(() => { const s = document.getElementById('op'); s.value = 'send'; s.dispatchEvent(new Event('change')); });
      await p.waitFor(() => !document.getElementById('dot-config').hidden, null, { what: 'back to send' });

      // ----- Check and end: one press, one request, the written draft untouched. -----
      const dialog = () => p.evaluate(() => ({ open: document.getElementById('app-confirm').open, title: document.getElementById('app-confirm-title').textContent,
        where: document.getElementById('app-confirm-where').textContent, text: document.getElementById('app-confirm-text').textContent,
        ok: document.getElementById('app-confirm-ok').textContent, focus: document.activeElement?.id }));
      const asks = async (key, name) => {
        await press(key, name);
        await p.waitFor(() => { const d = document.getElementById('app-confirm'); return d.open && d.getAnimations({ subtree: true }).every(a => a.playState !== 'running'); }, null, { what: 'confirmation' });
        return dialog();
      };
      // A code offered twice is said on the row of the worker it happened to.
      state.workers = [worker(W.idle, 'high-1', { accessReused: true }), worker(W.att, 'low-1'),
        worker(W.busy, 'busy-1', { state: 'busy', canSend: false, activeOp: { kind: 'dispatch', outcome: 'sent' } })];
      await redraw('three workers', hasNot, act(W.q, 'retire'));
      await write('Kept while managing.');
      assert.ok((await rowAt(W.idle)).facts.includes(L('수신함 코드가 두 번 쓰임', 'Inbox code used twice')));
      assert.ok(!(await rowAt(W.busy)).facts.some(f => /두 번|twice/.test(f)), 'only on the worker it happened to');
      assert.equal(await p.evaluate(s => document.querySelector(s).getAttribute('aria-label'), act(W.idle, 'retire')), L('끝내기 · high-1', 'End · high-1'), 'each button names its worker');
      await shot('workers');
      // A lost answer repeats the same request; once it is known, the next press is a new one.
      n = state.posts.length;
      state.replies.push('drop');
      await press(W.idle, 'check');
      const lost = await postsAfter(n);
      await p.waitFor(([s, t]) => document.querySelector(s)?.textContent === t && !document.querySelector(s).disabled, [act(W.idle, 'check'), L('다시 묻기', 'Ask again')], { what: 'retry offered' });
      assert.ok((await p.evaluate(statusText)).includes(L('처리 여부를 확인하지 못했습니다. 같은 버튼을 다시 누르면', 'Could not confirm it. Pressing the same button again')));
      n = state.posts.length;
      state.replies.push('commit-drop');
      await press(W.idle, 'check');
      assert.equal(JSON.stringify(await postsAfter(n)), JSON.stringify(lost), 'the same request');
      await p.waitFor(s => !!document.querySelector(s) && !document.querySelector(s).disabled, act(W.idle, 'check'), { what: 'check once more' });
      n = state.posts.length;
      await press(W.idle, 'check');
      assert.equal((await postsAfter(n)).request, lost.request, 'still the same until it is known');
      await says(L('high-1 상태를 Dot에 물었습니다', 'Asked the Dot about high-1'));
      await p.waitFor(([s, t]) => document.querySelector(s)?.textContent === t && !document.querySelector(s).disabled, [act(W.idle, 'check'), L('상태 묻기', 'Ask status')], { what: 'known' });
      n = state.posts.length;
      await press(W.idle, 'check');
      const checkBody = await postsAfter(n);
      assert.deepEqual({ ...checkBody, request: '' }, { op: 'check', job: JOB, request: '', worker: W.idle });
      assert.notEqual(checkBody.request, lost.request);
      await says(L('high-1 상태를 Dot에 물었습니다', 'Asked the Dot about high-1'));
      // Ending asks first. Cancel and Esc send nothing and give the focus back.
      n = state.posts.length;
      let ask = await asks(W.idle, 'retire');
      assert.deepEqual([ask.title, ask.where, ask.ok, ask.focus], [L('high-1 끝내기', 'End high-1'), 'Dot · dot1', L('끝내기', 'End'), 'app-confirm-cancel']);
      // Nothing unfinished, and it leads nobody: the same as in the list of all workers.
      assert.equal(ask.text, L('마당이 이 작업자와의 연결을 끊습니다. 기록은 남고, 대화는 이어지지 않습니다.', 'Madang ends its link to this worker. Its messages stay; its conversation does not continue.'));
      await p.click('#app-confirm-cancel');
      await p.waitFor(() => !document.getElementById('app-confirm').open, null, { what: 'cancelled' });
      assert.equal(await p.evaluate(s => document.activeElement === document.querySelector(s), act(W.idle, 'retire')), true, 'focus back on the button');
      await asks(W.idle, 'retire');
      await p.key('Escape');
      await p.waitFor(() => !document.getElementById('app-confirm').open, null, { what: 'Esc' });
      await new Promise(r => setTimeout(r, 200));
      assert.equal(state.posts.length, n, 'cancel sends nothing');
      await asks(W.idle, 'retire');
      await p.click('#app-confirm-ok');
      assert.deepEqual({ ...await postsAfter(n), request: '' }, { op: 'retire', job: JOB, request: '', worker: W.idle, expectedOpId: 'op-high-1', expectedEnds: '', force: false });
      await says(L('high-1 연결을 끝냈습니다', 'Ended high-1'));
      await p.waitFor(hasNot, act(W.idle, 'retire'), { what: 'worker gone' });
      // A busy one: says that its work is cut off, and only then sends force.
      ask = await asks(W.busy, 'retire');
      assert.equal(ask.title, L('busy-1 끝내기', 'End busy-1'));
      assert.match(ask.text, en ? /Unfinished work ends without a result\. ChatGPT is asked to stop this worker too\. Files already written stay\.$/ : /하던 일은 결과 없이 끝납니다\. ChatGPT에도 이 작업자를 멈추라고 요청합니다\. 이미 쓴 파일은 남습니다\.$/);
      if (shots) writeFileSync(join(shots, `console-dialog-${en ? 'en' : 'ko'}.png`), await p.screenshot());
      // It changed while the owner was deciding: the refusal is said, and nothing ended.
      state.workers.find(x => x.id === W.busy).opId = 'op-newer';
      n = state.posts.length;
      await p.click('#app-confirm-ok');
      assert.deepEqual([(await postsAfter(n)).expectedOpId, state.posts.at(-1).force], ['op-busy-1', true]);
      await p.waitFor(t => { const s = document.getElementById('status').textContent; return !!s && !s.includes(t) && !document.getElementById('refresh').disabled; }, L('끝내는 중', 'Ending'), { what: 'refused' });
      assert.doesNotMatch(await p.evaluate(statusText), /worker_changed|끝냈습니다|^Ended/);
      assert.equal(state.workers.length, 2);
      await redraw('current state', has, act(W.busy, 'retire'));
      await asks(W.busy, 'retire');
      n = state.posts.length;
      await p.click('#app-confirm-ok');
      assert.equal((await postsAfter(n)).expectedOpId, 'op-newer');
      await says(L('busy-1 연결을 끝냈습니다', 'Ended busy-1'));
      // One whose result is being checked: its check ends with it, which takes force too, and no work is cut off.
      state.workers.push(worker(id('ce'), 'high-8', { canSend: false, checkedBy: { worker: id('cf'), task: 't9' } }));
      await redraw('a worker being checked', has, act(id('ce'), 'retire'));
      ask = await asks(id('ce'), 'retire');
      assert.match(ask.text, en ? /The check of its result ends with it; the result so far stays\.$/ : /진행 중인 결과 확인도 함께 끝나고, 지금까지의 결과는 남습니다\.$/);
      n = state.posts.length;
      await p.click('#app-confirm-ok');
      assert.equal((await postsAfter(n)).force, true);
      await says(L('high-8 연결을 끝냈습니다', 'Ended high-8'));
      // An `ultra` worker and its subagents, as the Dot listed them: a line that opens, and only where there are any.
      const helped = { effort: { requested: 'ultra' }, helpers: { at: today(19, 12), agents: [{ name: 'layout', status: 'completed' }, { name: 'menu', status: 'running' }] } };
      const LINE = L('서브에이전트 2명 · 1명 일하는 중 (오후 7:12 확인)', '2 subagents · 1 at work (as of 7:12 PM)'), EACH = [L('menu · 일하는 중', 'menu · at work'), L('layout · 끝남', 'layout · done')];
      const lines = box => p.evaluate(box => [...document.querySelectorAll(box + ' .folded-lines')].map(d => [d.open, d.querySelector('summary').textContent, ...[...d.querySelectorAll('li')].map(li => li.textContent)]), box);
      state.workers.push(worker(id('cb'), 'ultra-1', { state: 'busy', canSend: false, activeOp: { kind: 'dispatch', outcome: 'sent' }, ...helped }));
      await redraw('an ultra worker at work', has, act(id('cb'), 'retire'));
      assert.deepEqual(await lines('#participants'), [[false, LINE, ...EACH]]);
      await p.click('#open-workers');
      await p.waitFor(() => !!document.querySelector('#workers-list .folded-lines'), null, { what: 'its subagents in the list' });
      assert.deepEqual(await lines('#workers-list'), [[false, LINE, ...EACH]]);
      await p.click('#workers-close');
      ask = await asks(id('cb'), 'retire');
      assert.match(ask.text, en ? /ChatGPT is asked to stop this worker and its subagents too\. Files already written stay\.$/ : /ChatGPT에도 이 작업자와 서브에이전트를 멈추라고 요청합니다\. 이미 쓴 파일은 남습니다\.$/);
      n = state.posts.length;
      await p.click('#app-confirm-ok');
      await postsAfter(n);
      await says(L('ultra-1 연결을 끝냈습니다', 'Ended ultra-1'));
      await p.waitFor(hasNot, act(W.busy, 'retire'), { what: 'gone' });
      assert.deepEqual(state.workers.map(w => w.id), [W.att]);
      assert.equal(await p.evaluate(() => document.getElementById('body').value), 'Kept while managing.', 'the draft stays');
      state.workers = [worker(W.idle, 'high-1', { accessReused: true }), worker(W.busy, 'busy-1', { state: 'busy', canSend: false, activeOp: { kind: 'dispatch', outcome: 'sent' } }), worker(W.fresh, 'high-2')];
      await redraw('rows for the narrow window', has, act(W.fresh, 'retire'));

      // ----- The workers of every room: read only when the list is opened, from the button above the record. -----
      await pick('new:dot1');
      state.workers.push(worker(id('d1'), 'high-9', { job: 'console/elsewhere', endsAt: new Date(Date.now() + 11000000).toISOString() }));
      await p.click('#refresh');
      await p.waitFor(() => !document.getElementById('refresh').disabled, null, { what: 'refreshed' });
      assert.deepEqual(await p.evaluate(() => { const b = document.getElementById('open-workers'); return [b.textContent, !!b.closest('.pane-history')]; }), [L('Dot 작업자 보기', 'Show Dot workers'), true]);
      const openRows = () => [...document.querySelectorAll('#workers-list .workers-rows > li')].map(li => [li.querySelector('strong').textContent, li.dataset.state, li.querySelector('.workers-room').disabled, !li.querySelector('.workers-end').hidden]);
      const reads = state.openReads;
      await p.click('#open-workers');
      await p.waitFor(() => document.querySelectorAll('#workers-list .workers-rows > li').length > 3, null, { what: 'worker list' });
      assert.equal(state.openReads, reads + 1);
      let openNow = await p.evaluate(openRows);
      // The way to its room is open, although the list of rooms does not name it.
      assert.deepEqual(openNow.find(x => x[0] === 'high-9'), ['high-9', 'idle', false, true]);
      assert.equal(openNow.find(x => x[0] === 'busy-1')[1], 'busy');
      // Below them, folded, those that ended last: how each is called, from when to when, and why it ended.
      assert.deepEqual(await p.evaluate(() => { const d = document.getElementById('workers-ended'); return [d.open, ...[...d.querySelectorAll('li')].map(li => [li.querySelector('strong').textContent, li.querySelector('div').lastChild.textContent])]; }),
        [false, [L('high-1의 확인 작업자', 'high-1’s checker'), L('오후 5:47~5:49 · 확인 마침', '5:47–5:49 PM · check done')], ['high-4', L('오후 3:10~4:02 · 내가 끝냄', '3:10–4:02 PM · ended by you')],
          ['high-5', L('오전 9:02~9:14 · 시작하지 못함', '9:02–9:14 AM · could not start')]]);
      const ending = await p.evaluate(() => [...document.querySelectorAll('#workers-list .workers-rows > li')].filter(li => /끝남|ends/.test(li.querySelector('.workers-text > span').textContent)).map(li => li.querySelector('strong').textContent));
      assert.deepEqual(ending, ['high-9']);
      await shot('open-workers', '#workers');
      // One of another room, ended from here with that room's own name.
      await p.evaluate(() => [...document.querySelectorAll('#workers li')].find(li => li.querySelector('strong').textContent === 'high-9').querySelector('.workers-end').click());
      await p.waitFor(() => document.getElementById('app-confirm').open, null, { what: 'confirm' });
      n = state.posts.length;
      await p.click('#app-confirm-ok');
      const endedFar = await postsAfter(n);
      assert.deepEqual([endedFar.op, endedFar.job, endedFar.worker, endedFar.force], ['retire', 'console/elsewhere', id('d1'), false]);
      await p.waitFor(t => document.getElementById('workers-note').textContent === t, L('작업자 1명을 끝냈습니다.', 'Ended 1 worker.'), { what: 'ended' });
      assert.equal((await p.evaluate(openRows)).some(x => x[0] === 'high-9'), false);
      // All idle ones at once, not the busy one.
      await p.evaluate(() => document.querySelector('#workers .workers-idle').click());
      await p.waitFor(() => document.getElementById('app-confirm').open, null, { what: 'confirm idle' });
      await p.click('#app-confirm-ok');
      await p.waitFor(t => document.getElementById('workers-note').textContent === t, L('작업자 2명을 끝냈습니다.', 'Ended 2 workers.'), { what: 'ended idle' });
      openNow = await p.evaluate(openRows);
      assert.deepEqual(openNow.map(x => x[0]).sort(), ['busy-1']);
      await p.resize(320, 800, true);
      narrow = await p.evaluate(overflowReport);
      assert.equal(narrow.scroll, false, 'the dialog fits a phone: ' + narrow.out);
      await p.resize(1280, 900, false);
      await p.click('#workers-close');
      state.workers.push(worker(W.idle, 'high-1', { accessReused: true }), worker(W.fresh, 'high-2'));
      await redraw('rows again', has, act(W.fresh, 'retire'));
      await openList();

      // ----- A Dot that does not answer: said once at the Dot, in the place of its count, so that nothing on the page moves. -----
      state.workers.push(worker(W.spawn, 'high-5', { state: 'busy', canSend: false, activeOp: { kind: 'spawn', outcome: 'queued' } }));
      await redraw('a start', has, act(W.spawn, 'retire'));
      const places = () => p.evaluate(() => ({ page: document.documentElement.scrollHeight, rows: [...document.querySelectorAll('#targets .target-group, #targets .target-row, #body, #submit')]
        .filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return [e.id || e.dataset.key || e.dataset.dot, Math.round(r.top + scrollY), Math.round(r.height)]; }) }));
      const quietDot = () => p.evaluate(() => { const g = document.querySelector('#targets .target-group[data-dot="dot1"]'), meta = g.querySelector('.target-group-meta'), other = document.querySelector('#targets .target-group[data-dot="dot2"]');
        return { meta: meta.textContent, why: meta.title, quiet: g.dataset.quiet, note: g.querySelector('.target-group-note').textContent, other: other.dataset.quiet }; });
      const from = new Date(new Date().setHours(0, 5, 0, 0)).toISOString();
      const waiting = state.workers.find(w => w.id === W.spawn);
      for (const width of [1280, 360]) {
        // The start's own row says what it waits for, as it says every other state.
        await p.resize(width, 900, width < 500);
        waiting.waitsForDot = { nextTryAt: new Date(Date.now() + 600000).toISOString(), until: new Date(Date.now() + 86400000).toISOString() };
        await redraw('a start that waits', t => document.getElementById('targets').textContent.includes(t), L('Dot의 답을 기다림', 'Waits for the Dot to answer'));
        const before = await places();
        assert.equal((await quietDot()).quiet, 'false');
        state.dotNote = { state: 'silent', since: from, waiting: 1 };
        await redraw('silent', () => document.querySelector('#targets .target-group[data-dot="dot1"]').dataset.quiet === 'true');
        const said = await quietDot();
        assert.match(said.meta, en ? /^no answer · since .+ · 1 task waits$/ : /^답 없음 · .+부터 · 기다리는 일 1개$/);
        assert.match(said.why, en ? /may have reached ChatGPT’s daily limit\. Write one line/ : /하루 한도에 닿았을 수 있습니다\. .+ 한 줄 써 보면/);
        assert.ok(said.note.includes(said.why), 'a screen reader is told as well');
        assert.deepEqual([said.quiet, said.other], ['true', 'false'], 'only the Dot it is about');
        assert.ok((await rowAt(W.spawn)).facts.includes(L('Dot의 답을 기다림', 'Waits for the Dot to answer')));
        assert.deepEqual(await places(), before, 'nothing has moved at ' + width);
        if (width === 1280) await shot('silent-dot');
        state.dotNote = { state: 'unreachable', since: from, waiting: 1 };
        await redraw('refused', t => document.querySelector('#targets .target-group[data-dot="dot1"] .target-group-meta').textContent.startsWith(t), L('신호를 받지 않음', 'signals refused'));
        assert.match((await quietDot()).why, en ? /subscription request/ : /구독 요청을 다시 보내세요/);
        assert.doesNotMatch((await quietDot()).why, /한도|limit/);
        assert.deepEqual(await places(), before);
        // Back again is no trouble, so the page says nothing.
        state.dotNote = { state: 'back', since: from, waiting: 0 };
        delete waiting.waitsForDot;
        await redraw('back', () => document.querySelector('#targets .target-group[data-dot="dot1"]').dataset.quiet === 'false');
        state.dotNote = undefined;
      }
      await p.resize(1280, 900, false);
      state.dotNote = { state: 'silent', since: from, waiting: 1 };
      await redraw('silent once more', () => document.querySelector('#targets .target-group[data-dot="dot1"]').dataset.quiet === 'true');
      await p.click('#open-workers');
      await p.waitFor(() => !!document.querySelector('#workers .workers-why')?.textContent, null, { what: 'the dialog says it' });
      await shot('silent-workers', '#workers');
      await p.click('#workers-close');
      // Picked as the recipient, it says what becomes of a task given now.
      await pick('new:dot1');
      if (await p.evaluate(() => document.getElementById('targets-open').getAttribute('aria-expanded') === 'true')) await p.click('#targets-open');
      const about = () => p.evaluate(() => { const n = document.querySelector('#routes .route:has(input:checked) .route-note'); return n.hidden ? '' : n.textContent; });
      assert.equal(await about(), L('답 없음 · 지금 맡기면 Dot이 답할 때 시작합니다', 'No answer · a task given now starts once the Dot answers'));
      await shot('silent-picked', '#routes');
      state.dotNote = { state: 'unreachable', since: from, waiting: 0 };
      await redraw('picked, refused', t => document.querySelector('#routes .route:has(input:checked) .route-note').textContent.startsWith(t), L('ChatGPT가 이 Dot의 신호를 받지 않아', 'ChatGPT does not accept'));
      await openList();
      assert.equal(await about(), '', 'the open list says it at the Dot');
      state.dotNote = undefined;
      await redraw('as before', () => document.querySelector('#targets .target-group[data-dot="dot1"]').dataset.quiet === 'false');

      // ----- Phone width: rows, reasons and the panel fit. -----
      for (const width of [360, 320]) {
        await p.resize(width, 800, true);
        const report = await p.evaluate(overflowReport);
        assert.equal(report.scroll, false, 'no page scroll at ' + width);
        assert.deepEqual(report.out, [], 'nothing sticks out at ' + width);
      }
      await p.resize(1280, 900, false);

      // ----- A change of the language loads the page anew, and a request that nobody knows the outcome of lives in this page alone: the change waits for it, so that no task is given twice. -----
      await pick('new:dot1');
      await write('Spawned once.');
      await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'spawn setup' });
      const other = en ? 'ko' : 'en', opened = state.workers.length, asked = state.posts.length;
      const change = () => p.evaluate(v => { const s = document.querySelector('#login [data-language-picker] select'); s.value = v; s.dispatchEvent(new Event('change')); }, other);
      const waits = async when => {
        const said = p.dialogs.length;
        await change();
        assert.equal(p.dialogs.slice(said).map(d => d.startsWith('alert: ' + L('보낸 요청이 처리됐는지 아직 모릅니다', 'It is not known yet whether your request went through'))).join(), 'true', 'the language waits ' + when);
        assert.equal(await p.evaluate(() => document.documentElement.lang), en ? 'en' : 'ko');
      };
      let answer;
      state.gate = new Promise(done => { answer = done; });
      state.replies.push('commit-drop');
      await p.click('#submit');
      await postsAfter(asked);
      await waits('while the request is on its way');
      answer();
      await p.waitFor(t => document.getElementById('submit').textContent === t && !document.getElementById('submit').disabled, retry, { what: 'retry of the spawn' });
      await waits('while nobody knows whether it went through');
      await p.click('#submit');
      await p.waitFor(() => document.getElementById('body').value === '', null, { what: 'the spawn is confirmed' });
      assert.deepEqual([new Set(state.posts.slice(asked).map(x => JSON.stringify(x))).size, state.posts.length - asked, state.workers.length - opened], [1, 2, 1], 'one request, sent twice, one new worker');
      await change();
      await p.waitFor(v => document.documentElement.lang === v && document.readyState === 'complete' && !document.getElementById('app').hidden, other, { what: 'the other language once it is settled' });
      await p.evaluate(() => localStorage.removeItem('madang.language'));
      assert.deepEqual(p.errors, []);
      console.log('ok browser ' + locale + ': rows, exclusive choice, spawn, send, answer, retry, refusals, timeline, Dot report, check and end, language');
    } catch (error) {
      // Said here too: a browser that is slow to go away would hide it behind an error of its own.
      console.error(error);
      throw error;
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log('ok console-dot-worker-browser');
