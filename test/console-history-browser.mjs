// Full history (src/console/history.js.txt): static safety checks, then an opt-in headless browser run.
//   node test/console-history-browser.mjs
// The browser part needs Edge or Chrome and is skipped without one. Everything is disposable: a loopback
// stub of the /console/api/history* contract written here, a harness page holding the real console
// stylesheets and scripts, and a fresh temporary browser profile. No Madang server, PC or account is used.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { findBrowser, launchBrowser, openPage, overflowReport } from './console-browser.mjs';
import { read } from './console-source.mjs';

const js = read('history.js.txt'), css = read('history.css.txt'), html = read('index.html.txt'), app = read('app.js.txt');

// ---------- static checks ----------

// No HTML from data, no code from strings, no inline handlers (comments aside).
const code = js.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'setAttribute(\'on', '.onclick'])
  assert.ok(!code.includes(banned), 'history.js must not use ' + banned);
// It never sends room mail: the only POSTs are the two administrative endpoints.
const paths = [...js.matchAll(/call\('([a-z-]+)/g)].map(m => m[1]);
assert.deepEqual([...new Set(paths)].sort(), ['history', 'history-manage', 'history-review', 'history-room']);
for (const word of ['mail_send', "'send'", 'rooms/send', '/send']) assert.ok(!code.includes(word), 'history.js must not reference ' + word);
// No external actions: no app links, new windows or page navigation from the history.
for (const word of ['madang://', 'window.open', 'location.href', 'location.assign', 'location.replace', '.href ='])
  assert.ok(!code.includes(word), 'history.js must not use ' + word);
// Wired into the page before app.js, and started, stopped and synced by app.js.
const order = ['/console/fleet.js', '/console/history.js', '/console/app.js'].map(s => html.indexOf(s));
assert.ok(order.every(i => i > 0) && order[0] < order[1] && order[1] < order[2], 'history.js loads between fleet.js and app.js');
assert.ok(html.includes('href="/console/history.css"'));
for (const call of ['madangHistory?.start(', 'madangHistory?.stop()', 'madangHistory?.sync()']) assert.ok(app.includes(call), 'app.js calls ' + call);
// Dark mode and forced colors are covered.
assert.ok(css.includes('prefers-color-scheme: dark') && css.includes('forced-colors: active') && css.includes('prefers-reduced-motion'));
// Dot workers: honest wording in the worker code, never an ended/stopped worker state.
const threadCode = js.slice(js.indexOf('// ---------- Dot worker facts'), js.indexOf('function handoverView')).split('\n')
  .filter(line => !line.trim().startsWith('//')).join('\n');
assert.ok(threadCode.length > 1500, 'worker section found');
for (const word of ['끝남', '종료', '죽음', '멈춤']) assert.ok(!threadCode.includes(word), 'no worker state says ' + word);
// The model is never claimed: a worker's model is only requested (not verified); no seed and no retired thread session reader.
assert.ok(js.includes("' · requested (not verified)'") && !/running 6\.3/i.test(code));
assert.ok(!/씨앗|seedPath|seedClaim|inheritedFrom|from seed/.test(js), 'no seed in history.js');
for (const word of ['threadSessions', 'turnsInRoom', 'sessionOf', 'v === 2']) assert.ok(!code.includes(word), 'history.js must not keep ' + word);
// Retired: Dot worker reuse, v1 thread teams and launches, Dot relays and workflow metrics.
for (const word of ['reuse', 'threadTeams', 'viaDot', 'metrics', 'launchItem', 'participants', 'hx-reuse'])
  assert.ok(!code.includes(word), 'history.js must not keep ' + word);
assert.ok(!/0\.3/.test(js) && !/0\.3/.test(read('history.css.txt')), 'no 0.3 wording in the history page');
// Worker rows use the worker names only; the retired session class and data attribute are gone.
for (const word of ['hx-session', 'data-session', 'dataset.session']) assert.ok(!js.includes(word) && !read('history.css.txt').includes(word), 'no ' + word);
// The full Dot thread ID is never put in a title (hover-only) attribute.
assert.ok(!/title[^\n]*dotThread|dotThread[^\n]*title/.test(code), 'no thread ID in a tooltip');
// Dot worker error codes map to both languages (errors.js), and the history page reads them.
const errors = read('errors.js.txt');
for (const c of ['dot_not_single', 'dot_role_incompatible', 'worker_busy', 'worker_changed',
  'worker_answer_invalid', 'request_conflict', 'incomplete_history'])
  assert.ok(errors.includes("'" + c + "'"), 'errors.js maps ' + c);
assert.ok(errors.includes('window.madangErrorCode') && js.includes('window.madangErrorCode'));
for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(']) assert.ok(!errors.includes(banned), 'errors.js must not use ' + banned);
// The compose box never lists a Dot worker, and no new text names a worker host.
assert.ok(app.includes("x.targetKind === 'worker' || (typeof x.id === 'string' && DOT_AGENT.test(x.id))") && app.includes('room.targets.filter(x => !people.isDotWorkerTarget(x))')
  && !/isThreadTarget|dot-thread|targetKind === 'thread'/.test(app));
const astra = app.split('\n').filter(line => line.includes('Astra') && !line.trim().startsWith('//'));
assert.deepEqual(astra, [], 'no worker host is named or parsed');
console.log('ok static checks');

// ---------- browser ----------

const executable = findBrowser();
if (!executable) { console.log('SKIP browser part: CONSOLE_BROWSER names no browser'); process.exit(0); }

const iso = n => new Date(Date.UTC(2026, 11, 1, 9, 0, 0) + n * 60000).toISOString();
const ROOMS = [
  { job: 'mail/alpha', state: 'open', note: 'Legacy room <b>bold</b>', createdAt: iso(0), closedAt: null, lastAt: iso(5), messages: 8, lastSeq: 900, source: 'mail' },
  { job: 'console/p' + 'a'.repeat(32), state: 'closed', note: null, createdAt: iso(1), closedAt: iso(50), messages: 3, lastSeq: 700, source: 'console', name: { project: 'shop', workspace: false, room: 'review', pc: 'Desk' } },
  { job: 'dot/flow-1', state: 'archived', note: 'Workflow', createdAt: iso(2), closedAt: iso(60), messages: 2, lastSeq: 500, source: 'workflow' },
  // Synthetic stand-in for a closed room made outside the console: PC → dot m11, dot DONE m12, PC → dot1 m13.
  { job: 'harness49/relay', state: 'closed', note: null, createdAt: iso(3), closedAt: iso(70), messages: 3, lastSeq: 13, source: 'mail' },
];
// A synthetic room with an answer the Dot refused: that answer and what came of it carry the disposition 'historical'.
ROOMS.push({ job: 'mail/refused', state: 'open', note: null, createdAt: iso(4), closedAt: null, messages: 5, lastSeq: 631, source: 'mail' });
for (let i = 0; i < 70; i++) ROOMS.push({ job: 'mail/bulk-' + String(i).padStart(2, '0'), state: i % 2 ? 'closed' : 'open', note: null,
  createdAt: iso(10 + i), closedAt: i % 2 ? iso(100 + i) : null, messages: i, lastSeq: 10 + i, source: 'mail' });

const msg = (seq, kind, from, to, body, extra = {}) => ({ id: 'm' + seq, seq, at: iso(seq), from, to, kind, body, replyTo: null,
  supersedes: null, superseded: false, principal: from === 'pc' ? 'pc' : 'cloud', deliveredAt: from === 'pc' ? iso(seq + 1) : null, ...extra });
const ALPHA_OLD = [msg(100, 'NOTICE', 'pc', 'all', 'Room opened')];
const ALPHA = [
  msg(200, 'INSTRUCTION', 'pc', 'astra', 'Write the release notes.'),
  msg(210, 'ACK', 'astra', 'pc', 'On it', { replyTo: 'm200' }),
  msg(220, 'REPORT', 'astra', 'pc', 'Halfway there', { replyTo: 'm200' }),
  msg(230, 'DONE', 'astra', 'pc', 'Finished. <img src=x onerror="window.__pwned=1">', { replyTo: 'm200' }),
  msg(240, 'INSTRUCTION', 'pc', 'nova', 'Check the build.', { deliveredAt: null }),
  msg(250, 'QUESTION', 'nova', 'pc', 'Which branch?'),
  msg(260, 'BLOCKED', 'vega', 'pc', 'No access to the folder'),
  msg(270, 'INSTRUCTION', 'pc', 'all', 'Long body\n' + 'line\n'.repeat(40)),
  // Neither of these is reviewable on the server: a DONE with no reply target (linked only by order here)
  // and a REPORT without a DONE. The page must not offer a mark or ask for review on them.
  msg(280, 'INSTRUCTION', 'pc', 'vega', 'Fix the folder access.'),
  msg(285, 'DONE', 'vega', 'pc', 'Fixed, I think'),
  msg(290, 'INSTRUCTION', 'pc', 'orion', 'Draft the summary.'),
  msg(295, 'REPORT', 'orion', 'pc', 'Draft attached', { replyTo: 'm290' }),
];
// The server's reviewable list for mail/alpha (malformed entries must be ignored by the page).
const REVIEWABLE = ['m200', 'bad', 7, null];
const RELAY = [
  msg(11, 'INSTRUCTION', 'pc', 'dot', 'Run the batch.'),
  msg(12, 'DONE', 'dot', 'pc', 'Batch DONE', { replyTo: 'm11' }),
  msg(13, 'INSTRUCTION', 'pc', 'dot1', 'Not for dot.'),
];
// Shaped like src/console-api/history.ts: a refused answer with its reply and a question about it, then an ordinary direct Dot message.
const REFUSED = [
  msg(600, 'INSTRUCTION', 'pc', 'dot', 'Refused answer.', { disposition: 'historical' }),
  msg(601, 'DONE', 'dot', 'pc', 'Refusal reported.', { replyTo: 'm600', disposition: 'historical' }),
  msg(616, 'QUESTION', 'dot', 'pc', 'Which worker?', { replyTo: 'm600', disposition: 'historical' }),
  msg(630, 'INSTRUCTION', 'pc', 'dot', 'Plain direct message.'),
  msg(631, 'DONE', 'dot', 'pc', 'Done plainly.', { replyTo: 'm630' }),
];
// A synthetic Dot worker room (v1, reviews/design-dot-workers-v0.4.ko.md §3.6), shaped like src/console-api/history.ts:
// "reviewer" (W1, effort high) asked a question, got an answer continuation and finished with a verified DONE, then
// took a new task (verified DONE). An unaliased worker (W2, effort max) has an unverified DONE and an uncertain dispatch.
const SID1 = 'dw0a1b2c3d4e5f60718293a4b5', SID2 = 'dwffeeddccbbaa998877665544';
const spawned = (path, effort) => ({ path, effort: { requested: effort },
  model: { requested: 'gpt-6.2-astra' } });
const SES1 = { id: SID1, alias: 'reviewer', dot: 'dot1', ...spawned('/root/w_reviewer', 'high') };
const SES2 = { id: SID2, alias: null, dot: 'dot1', ...spawned('/root/w_two', 'max') };
const v1 = (w, phase, task, control, outcome, extra = {}) => ({ dotWorker: { v: 1, worker: w, task, dispatch: control,
  dispatchState: outcome, phase, envelopeVerified: false, attribution: 'unverified', ...extra } });
const verifiedV1 = (w, task, control) => v1(w, 'task', task, control, 'done', { envelopeVerified: true, attribution: 'dot_binding' });
const WORKER_MSGS = [
  msg(301, 'INSTRUCTION', 'pc', SID1, 'Review the API design and list the risks.', v1(SES1, 'task', 'm301', 'm302', 'sent')),
  msg(302, 'INSTRUCTION', 'pc', 'dot1', 'Madang worker: your instruction is m301.', v1(SES1, 'dispatch', 'm301', 'm302', 'sent')),
  msg(303, 'ACK', 'dot1', 'pc', 'Claimed', { replyTo: 'm302', ...v1(SES1, 'dispatch', 'm301', 'm302', 'sent') }),
  msg(304, 'DONE', 'dot1', 'pc', 'followup_task accepted', { replyTo: 'm302', ...v1(SES1, 'dispatch', 'm301', 'm302', 'sent') }),
  msg(305, 'QUESTION', SID1, 'pc', 'Which API version?', { replyTo: 'm301' }),
  msg(306, 'ANSWER', 'pc', SID1, 'Version 2.', { replyTo: 'm305', ...v1(SES1, 'answer', 'm301', 'm307', 'done') }),
  msg(307, 'INSTRUCTION', 'pc', 'dot1', 'Madang worker: continue m301.', v1(SES1, 'dispatch', 'm301', 'm307', 'done')),
  msg(308, 'ACK', 'dot1', 'pc', 'Claimed', { replyTo: 'm307', ...v1(SES1, 'dispatch', 'm301', 'm307', 'done') }),
  msg(309, 'DONE', 'dot1', 'pc', 'followup_task accepted', { replyTo: 'm307', ...v1(SES1, 'dispatch', 'm301', 'm307', 'done') }),
  msg(311, 'DONE', SID1, 'pc', 'Two risks in version 2.', { replyTo: 'm301', ...verifiedV1(SES1, 'm301', 'm307') }),
  msg(321, 'INSTRUCTION', 'pc', SID1, 'Write the migration note.', v1(SES1, 'task', 'm321', 'm322', 'done')),
  msg(322, 'INSTRUCTION', 'pc', 'dot1', 'Madang worker: your instruction is m321.', v1(SES1, 'dispatch', 'm321', 'm322', 'done')),
  msg(323, 'ACK', 'dot1', 'pc', 'Claimed', { replyTo: 'm322', ...v1(SES1, 'dispatch', 'm321', 'm322', 'done') }),
  msg(324, 'DONE', 'dot1', 'pc', 'followup_task accepted', { replyTo: 'm322', ...v1(SES1, 'dispatch', 'm321', 'm322', 'done') }),
  msg(325, 'NOTICE', 'pc', SID1, 'Also say how to go back.', { replyTo: 'm321', addition: true }),
  msg(326, 'DONE', SID1, 'pc', 'Migration note written.', { replyTo: 'm321', ...verifiedV1(SES1, 'm321', 'm322') }),
  msg(331, 'INSTRUCTION', 'pc', SID2, 'Check the changelog.', v1(SES2, 'task', 'm331', 'm332', 'uncertain')),
  msg(332, 'INSTRUCTION', 'pc', 'dot1', 'Madang worker: your instruction is m331.', v1(SES2, 'dispatch', 'm331', 'm332', 'uncertain')),
  msg(336, 'DONE', SID2, 'pc', 'Changelog checked.', { replyTo: 'm331', ...v1(SES2, 'task', 'm331', 'm332', 'uncertain') }),
];
// Extra fields a server must never send are ignored by the page: no global count, other room, project or model claim appears.
const DOT_WORKERS = [
  { ...SES1, state: 'idle', attention: null, attentionMessageId: null, tasksInRoom: 2, turnCount: 98765, lastJob: 'secret/other-room', project: 'other-project' },
  { ...SES2, state: 'busy', attention: 'uncertain', attentionMessageId: null, tasksInRoom: 1 }];
const WORKER_SUMMARY = [
  { id: 'dot1', state: 'working', open: 0, undelivered: 0, lastContactAt: iso(324) },
  { id: SID1, state: 'quiet', open: 0, undelivered: 0, lastContactAt: iso(326) },
  { id: SID2, state: 'never', open: 0, undelivered: 0, lastContactAt: null },
];
ROOMS.push({ job: 'dot/workers', state: 'open', note: null, createdAt: iso(6), closedAt: null, messages: WORKER_MSGS.length, lastSeq: 336, source: 'workflow' });
// Edge cases under a Dot filter: a rejected dispatch with a control DONE, an answered BLOCKED from a worker, an uncertain
// continuation with a control DONE, and a message from the Dot's root identity. The server's ?dot=dot1 keeps every one.
const SID3 = 'dw1234567890abcdef12345678', ROOT3 = 'dr' + 'abcdef0123456789abcdef01';
// No requested model or effort.
const SES3 = { id: SID3, alias: 'fixer', dot: 'dot1', checks: { worker: SID1, alias: 'reviewer' }, path: '/root/w_three', effort: { requested: null }, model: { requested: null } };
const EDGE = [
  msg(501, 'INSTRUCTION', 'pc', SID3, 'Fix the flaky test.', v1(SES3, 'task', 'm501', 'm502', 'rejected')),
  msg(502, 'INSTRUCTION', 'pc', 'dot1', 'Madang worker: your instruction is m501.', v1(SES3, 'dispatch', 'm501', 'm502', 'rejected')),
  msg(504, 'DONE', 'dot1', 'pc', 'followup_task accepted', { replyTo: 'm502', ...v1(SES3, 'dispatch', 'm501', 'm502', 'rejected') }),
  msg(505, 'BLOCKED', SID3, 'pc', 'Need the CI token scope.', { replyTo: 'm501' }),
  msg(506, 'ANSWER', 'pc', SID3, 'Use read-only scope.', { replyTo: 'm505', ...v1(SES3, 'answer', 'm501', 'm507', 'uncertain') }),
  msg(507, 'INSTRUCTION', 'pc', 'dot1', 'Madang worker: continue m501.', v1(SES3, 'dispatch', 'm501', 'm507', 'uncertain')),
  msg(508, 'DONE', 'dot1', 'pc', 'followup_task accepted', { replyTo: 'm507', ...v1(SES3, 'dispatch', 'm501', 'm507', 'uncertain') }),
  msg(509, 'REPORT', ROOT3, 'pc', 'Root check-in.'),
];
const EDGE_WORKERS = [{ ...SES3, state: 'busy', attention: 'uncertain', attentionMessageId: null, tasksInRoom: 1 }];
ROOMS.push({ job: 'dot/edge', state: 'open', note: null, createdAt: iso(5), closedAt: null, messages: EDGE.length, lastSeq: 509, source: 'workflow' });
const touches = (m, dot) => m.from === dot || m.to === dot;
const roomMessages = job => job === 'harness49/relay' ? RELAY : job === 'mail/alpha' ? [...ALPHA_OLD, ...ALPHA]
  : job === 'mail/refused' ? REFUSED : job === 'dot/workers' ? WORKER_MSGS : job === 'dot/edge' ? EDGE
    : [msg(400, 'INSTRUCTION', 'pc', 'astra', 'Console task')];
const NOTE = 'Legacy room <b>bold</b>';
const state = { posts: [], gets: [], fail: new Map(), approver: true, alphaState: 'open', alphaNote: NOTE, reviewed: [],
  alphaSeq: 900, bumpOnOlder: false, emptyServer: false, made: [] };
// Holds the next answer of a path until it is let go: the test decides what happens while it is on its way.
const held = new Map();
function hold(path) {
  const h = {};
  h.asked = new Promise(resolve => { h.arrived = resolve; });
  h.gate = new Promise(resolve => { h.release = resolve; });
  held.set(path, h);
  return h;
}

function api(url, body) {
  const q = url.searchParams;
  const path = url.pathname.slice('/console/api/'.length);
  if (state.fail.has(path)) { const [status, error] = state.fail.get(path); state.fail.delete(path); return [status, { error }]; }
  if (path === 'history') {
    state.gets.push('history?' + q.toString());
    const want = q.get('state') || 'all', text = (q.get('q') || '').toLowerCase(), offset = Number(q.get('offset') || 0);
    const dot = q.get('dot') || '';
    const rooms = state.emptyServer ? [] : [...state.made, ...ROOMS].map(r => r.job === 'mail/alpha' ? { ...r, state: state.alphaState, note: state.alphaNote, lastSeq: state.alphaSeq } : r)
      .filter(r => (want === 'all' || r.state === want) && (!text || r.job.includes(text) || (r.note || '').toLowerCase().includes(text))
        && (!dot || roomMessages(r.job).some(m => touches(m, dot))));
    const data = { rooms: rooms.slice(offset, offset + 50), more: rooms.length > offset + 50 };
    data.dots = state.emptyServer ? [] : ['dot', 'dot1', 'bad label', 7];
    return [200, data];
  }
  if (path === 'history-room') {
    state.gets.push('history-room?' + q.toString());
    const job = q.get('job'), before = Number(q.get('before') || 0);
    const room = [...state.made, ...ROOMS].find(r => r.job === job);
    if (!room) return [404, { error: 'not_found' }];
    // A new message in the room while an older page is read: a new revision, so the server's marks reset.
    if (job === 'mail/alpha' && before && state.bumpOnOlder) { state.bumpOnOlder = false; state.alphaSeq += 50; state.reviewed = []; }
    const summary = job === 'mail/alpha' ? { ...room, state: state.alphaState, note: state.alphaNote, lastSeq: state.alphaSeq } : room;
    if (job === 'harness49/relay') {
      const dot = q.get('dot') || '';
      return [200, { room: summary, messages: RELAY.filter(m => !dot || touches(m, dot)), more: false, before: 11, incomplete: false,
        workers: [{ id: 'dot', state: 'released', open: 0, undelivered: 0, lastContactAt: iso(12) }], reviewed: [], reviewable: ['m11'] }];
    }
    if (job === 'dot/workers') {
      // The server lists the two verified tasks; it also lists a control and the unverified task here: the page must not.
      return [200, { room: summary, messages: WORKER_MSGS, more: false, before: 301, incomplete: false, workers: WORKER_SUMMARY,
        dotWorkers: DOT_WORKERS, reviewed: [], reviewable: ['m301', 'm321', 'm302', 'm331'] }];
    }
    if (job === 'dot/edge') {
      // Shaped like the server's Dot filter: its workers' and root's messages stay under ?dot=dot1.
      const dot = q.get('dot') || '';
      assert.ok(!dot || dot === 'dot1', 'only dot1 owns this room');
      return [200, { room: summary, messages: EDGE, more: false, before: 501, incomplete: false,
        workers: [{ id: SID3, state: 'working', open: 1, undelivered: 0, lastContactAt: iso(505) }], dotWorkers: EDGE_WORKERS, reviewed: [], reviewable: [] }];
    }
    if (job === 'mail/refused') {
      // Even when the server lists the refused one as reviewable, the page must not.
      return [200, { room: summary, messages: REFUSED, more: false, before: 600, incomplete: false,
        workers: [{ id: 'dot', state: 'waiting', open: 0, undelivered: 0, lastContactAt: iso(631) }], reviewed: [], reviewable: ['m600', 'm630'] }];
    }
    // Archiving deletes a room's messages; only the summary and its count stay.
    if (summary.state === 'archived') return [200, { room: summary, messages: [], more: false, before: 0, incomplete: true, workers: [],
      reviewed: [], reviewable: [] }];
    if (job !== 'mail/alpha') return [200, { room: summary, messages: [msg(400, 'INSTRUCTION', 'pc', 'astra', 'Console task')], more: false, before: 400,
      incomplete: false, workers: [], reviewed: [], reviewable: [] }];
    if (before) return [200, { room: summary, messages: ALPHA_OLD, more: false, before: 100, incomplete: false, workers: [],
      reviewed: state.reviewed, reviewable: REVIEWABLE }];
    return [200, { room: summary, messages: ALPHA, more: true, before: 200, incomplete: true,
      workers: [{ id: 'astra', state: 'released', open: 0, undelivered: 0, lastContactAt: iso(231) },
        { id: 'nova', state: 'quiet', open: 1, undelivered: 1, lastContactAt: null }],
      reviewed: state.reviewed, reviewable: REVIEWABLE }];
  }
  if (path === 'history-manage' || path === 'history-review') {
    state.posts.push({ path, body });
    if (body.action === 'create') {
      state.made.push({ job: body.job, state: 'open', note: body.note || null, createdAt: iso(200), closedAt: null, messages: 0, lastSeq: 0, source: 'mail' });
      return [200, { ok: true }];
    }
    if (body.expectedSeq !== state.alphaSeq || path === 'history-manage' && (body.expectedState !== state.alphaState || body.expectedNote !== state.alphaNote))
      return [409, { error: 'history_changed' }];
    if (path === 'history-manage' && body.action === 'close') state.alphaState = 'closed';
    if (path === 'history-manage' && body.action === 'note') state.alphaNote = body.note;
    if (path === 'history-review') state.reviewed = body.reviewed ? [body.instruction] : [];
    return [200, { ok: true }];
  }
  return [404, { error: 'not_found' }];
}

const HARNESS = `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/console/app.css"><link rel="stylesheet" href="/console/fleet.css"><link rel="stylesheet" href="/console/history.css">
<script defer src="/console/language.js"></script><script defer src="/console/errors.js"></script><script defer src="/console/history.js"></script>
<script defer src="/harness.js"></script></head><body>
<section id="app"><header class="bar"><div class="bar-where"><select id="rooms"></select></div>
<button type="button" id="projects-toggle">P</button><button type="button" id="refresh" class="icon">R</button></header>
<section id="projects" class="projects"><header class="projects-head"><div class="projects-tools"></div></header></section>
<div class="layout"><p id="room-view">room</p></div></section><div data-language-picker></div></body></html>`;
const HARNESS_JS = `(() => {
  class Rejection extends Error { constructor(status, code) { super(code || String(status)); this.status = status; this.code = code || ''; } }
  window.__expired = 0;
  window.__ctx = {
    request: async (path, payload, controller) => {
      const init = { method: payload ? 'POST' : 'GET', signal: controller?.signal, headers: { Accept: 'application/json' } };
      if (payload) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(payload); }
      const r = await fetch('/console/api/' + path, init);
      if (!r.ok) { const d = await r.json().catch(() => null); throw new Rejection(r.status, d?.error); }
      return r.json();
    },
    approver: () => window.__approver !== false,
    expired: () => { window.__expired++; },
    // Stand-in for app.js: a console room's management lives in Projects and rooms.
    manageRoom: job => { (window.__managed ||= []).push(job); }
  };
  window.madangHistory.start(window.__ctx);
})();`;

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  if (url.pathname === '/harness') return send(200, 'text/html', HARNESS);
  if (url.pathname === '/harness.js') return send(200, 'text/javascript', HARNESS_JS);
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(url.pathname);
  if (asset) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(asset[1] + '.' + asset[2] + '.txt'));
  if (url.pathname.startsWith('/console/api/')) {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', async () => {
      const [status, data] = api(url, raw ? JSON.parse(raw) : null), path = url.pathname.slice('/console/api/'.length), h = held.get(path);
      if (h) {
        held.delete(path);
        h.arrived();
        await h.gate;
      }
      send(status, 'application/json', JSON.stringify(data));
    });
    return;
  }
  send(404, 'text/plain', 'not found');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
async function until(fn, what) {
  for (let i = 0; i < 150; i++) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Timed out: ' + what);
}
const origin = 'http://127.0.0.1:' + server.address().port;

// What is typed, and answers that come late: each part on a page of its own. HISTORY_PART=<name> runs that part alone,
// HISTORY_LOCALE=ko or en one language.
async function typedAndLate(browser, locale, en) {
  const L = (ko, english) => en ? english : ko;
  const key = name => '[data-key="' + name + '"]';
  async function part(name, run) {
    if (process.env.HISTORY_PART && process.env.HISTORY_PART !== name) return;
    Object.assign(state, { posts: [], gets: [], alphaState: 'open', alphaNote: NOTE, alphaSeq: 900, reviewed: [], made: [] });
    state.fail.clear();
    const n = await openPage(browser.cdp, { locale });
    // Nothing is being read, so no redraw comes between a look and the next step.
    n.quiet = async (shown, what, arg) => {
      await n.waitFor(shown, arg, { what });
      await n.waitFor(() => document.querySelector('.hx-rooms').getAttribute('aria-busy') === 'false' && document.querySelector('.hx-detail-pane').getAttribute('aria-busy') === 'false', null, { what: what + ', all read' });
    };
    n.start = async () => {
      await n.waitFor(() => document.querySelector('#history-toggle') && !document.querySelector('#history-toggle').hidden);
      await n.click('#history-toggle');
      await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 50, 'the first list');
      await n.type('#hx-q', 'mail/');
      await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 50 && document.querySelector('.hx-room-btn .hx-job').textContent.startsWith('mail/') &&
        !document.querySelector('.hx-room-btn[data-key="room:harness49/relay"]'), 'the mail rooms');
    };
    n.enter = async job => {
      await n.click('.hx-room-btn[data-key="room:' + job + '"]');
      await n.quiet(j => document.querySelector('.hx-detail-title')?.textContent === j && !!document.querySelector('.hx-tabs'), 'room ' + job, job);
    };
    n.typed = sel => n.evaluate(s => document.querySelector(s)?.value ?? null, sel);
    n.shownNote = () => n.evaluate(() => document.querySelector('.hx-facts .hx-note-text')?.textContent ?? null);
    n.notice = () => n.evaluate(() => document.querySelector('.hx-notice').textContent);
    n.problem = () => n.evaluate(() => document.querySelector('#hx-manage-msg')?.textContent ?? null);
    try {
      await n.goto(origin + '/harness');
      await n.start();
      await run(n);
      assert.deepEqual(n.errors, []);
      console.log('ok browser ' + locale + ' ' + name);
    } finally {
      await n.close();
    }
  }

  // A read still on its way when the view is closed arrives all the same: what is shown again fits the words, the state and the Dot chosen.
  const leaveMeanwhile = async (n, late) => {
    await late.asked;
    await n.click('.hx-leave');
    await n.waitFor(() => document.querySelector('#room-history').hidden);
    late.release();
    await n.click('#history-toggle');
  };
  await part('late-search', async n => {
    const late = hold('history');
    await n.type('#hx-q', 'alpha');
    await leaveMeanwhile(n, late);
    await n.quiet(() => document.querySelector('#hx-q').value === 'alpha' && [...document.querySelectorAll('.hx-room-btn .hx-job')].map(x => x.textContent).join() === 'mail/alpha', 'the rooms for the words in the box');
  });
  await part('late-state', async n => {
    const late = hold('history');
    await n.click('.hx-filter:nth-of-type(3)');
    await leaveMeanwhile(n, late);
    await n.quiet(() => document.querySelector('.hx-filter input[value="closed"]').checked && document.querySelectorAll('.hx-room-btn').length === 35, 'the rooms for the chosen state');
  });
  await part('late-dot', async n => {
    await n.type('#hx-q', 'relay');
    await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 1, 'the relay room');
    await n.enter('harness49/relay');
    const late = hold('history-room');
    await n.evaluate(() => { const s = document.querySelector('#hx-dot'); s.value = 'dot1'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await leaveMeanwhile(n, late);
    await n.quiet(() => document.querySelector('#hx-dot').value === 'dot1' && !!document.querySelector('.hx-flag[data-tone="filter"]') && !!document.querySelector('.hx-tabs'), 'the room for the chosen Dot');
  });

  // A note is saved over the note it was started from, never over one that another window saved since.
  await part('newer-note', async n => {
    const placed = () => n.evaluate(() => { const form = document.querySelector('.hx-note-form').getBoundingClientRect();
      return ['note-cancel', 'note-save'].map(k => { const b = document.querySelector('[data-key="' + k + '"]').getBoundingClientRect(); return [b.left - form.left, b.top - form.top, b.width, b.height].map(Math.round); }); });
    const keptApart = async (mine, theirs, press) => {
      const before = await placed();
      state.alphaNote = theirs;
      await n.click(press);
      await n.quiet(t => document.querySelector('.hx-facts .hx-note-text')?.textContent === t, 'the newer note', theirs);
      assert.deepEqual([await n.typed('#hx-note'), await n.evaluate(() => document.querySelector('[data-key="note-save"]').disabled)], [mine, true], 'the note of another window cannot be saved over unseen');
      const box = await n.evaluate(() => { const b = document.querySelector('#hx-note-changed');
        return b && { text: b.innerText, below: b.getBoundingClientRect().top >= document.querySelector('[data-key="note-save"]').getBoundingClientRect().bottom }; });
      assert.ok(box?.text.includes(theirs) && box.text.includes(L('쓰는 사이 메모가 바뀌었습니다', 'The note changed while you were writing')), JSON.stringify(box));
      assert.deepEqual([box.below, await placed()], [true, before], 'the question comes below the buttons and does not move them');
    };
    await n.enter('mail/alpha');
    await n.click(key('note-edit'));
    await n.type('#hx-note', 'Mine');
    await keptApart('Mine', 'Theirs', '.hx-refresh');
    await n.click(key('note-replace'));
    await n.quiet(() => !document.querySelector('#hx-note') && document.querySelector('.hx-facts .hx-note-text')?.textContent === 'Mine', 'my note over theirs');
    assert.deepEqual(state.posts.at(-1).body, { action: 'note', job: 'mail/alpha', note: 'Mine', expectedSeq: 900, expectedState: 'open', expectedNote: 'Theirs' });
    // The same when the server is the first to know.
    await n.click(key('note-edit'));
    await n.type('#hx-note', 'Mine again');
    await keptApart('Mine again', 'Theirs again', key('note-save'));
    const posted = state.posts.length;
    await n.click(key('note-keep'));
    await n.waitFor(() => !document.querySelector('#hx-note'));
    assert.deepEqual([state.posts.length, state.alphaNote, await n.shownNote()], [posted, 'Theirs again', 'Theirs again'], 'the newer note stays');
    // Nothing typed: the box follows the stored note and asks nothing.
    await n.click(key('note-edit'));
    state.alphaNote = 'Newest';
    await n.click('.hx-refresh');
    await n.quiet(() => document.querySelector('.hx-facts .hx-note-text')?.textContent === 'Newest', 'the newest note');
    assert.deepEqual([await n.typed('#hx-note'), await n.evaluate(() => !!document.querySelector('#hx-note-changed'))], ['Newest', false]);
    // A new message alone says so, and the next press saves.
    await n.type('#hx-note', 'After a new message');
    state.alphaSeq++;
    await n.click(key('note-save'));
    await n.quiet(t => document.querySelector('#hx-manage-msg').textContent.includes(t), 'the room moved on', L('바뀌었습니다', 'changed'));
    await n.click(key('note-save'));
    await n.quiet(() => !document.querySelector('#hx-note') && document.querySelector('.hx-facts .hx-note-text')?.textContent === 'After a new message', 'saved after all');
  });

  // What a box shows when the answer to a save comes is what was saved: nothing typed meanwhile is lost unseen.
  await part('while-saving', async n => {
    await n.enter('mail/alpha');
    await n.click(key('note-edit'));
    await n.type('#hx-note', 'First words');
    let late = hold('history-manage');
    await n.click(key('note-save'));
    await late.asked;
    await n.type('#hx-note', ' and more', { clear: false });
    let shown = await n.typed('#hx-note');
    late.release();
    await n.quiet(() => !document.querySelector('#hx-note'), 'the note is saved');
    assert.deepEqual([state.alphaNote, await n.shownNote()], [shown, shown], 'words typed while a note is being saved are not dropped');
    // Nor does Cancel or Escape throw it away while nobody knows whether it was saved.
    await n.click(key('note-edit'));
    await n.type('#hx-note', 'Not lost');
    state.fail.set('history-manage', [503, 'history_unavailable']);
    late = hold('history-manage');
    await n.click(key('note-save'));
    await late.asked;
    await n.evaluate(() => { document.querySelector('#hx-note').focus(); document.querySelector('[data-key="note-cancel"]').click(); });
    assert.equal(await n.typed('#hx-note'), 'Not lost', 'Cancel waits for the answer');
    await n.key('Escape');
    assert.equal(await n.typed('#hx-note'), 'Not lost', 'Escape waits for the answer');
    late.release();
    await n.waitFor(t => document.querySelector('#hx-manage-msg')?.textContent.includes(t), L('기록 저장소', 'history store'), { what: 'the failure is said' });
    assert.equal(await n.typed('#hx-note'), 'Not lost');
    // Escape in the empty search box leaves the view, and the note with it.
    await n.evaluate(() => { const q = document.querySelector('#hx-q'); q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true })); q.focus(); });
    await n.key('Escape');
    assert.deepEqual([await n.typed('#hx-note'), await n.evaluate(() => document.querySelector('#room-history').hidden)], ['Not lost', true]);
  });
  await part('while-making-a-room', async n => {
    // A refusal is told in the form it is about, and not in the open room as well.
    await n.enter('mail/alpha');
    await n.click('.hx-create-open');
    await n.type('#hx-new-job', 'mail/new');
    state.fail.set('history-manage', [503, 'history_unavailable']);
    await n.click('.hx-create button[type="submit"]');
    await n.waitFor(t => document.querySelector('.hx-create-msg').textContent.includes(t), L('기록 저장소', 'history store'), { what: 'the refusal is told' });
    await n.click('#hx-tab-work');
    assert.equal(await n.problem(), '', 'the open room has no refusal');
    await n.click('.hx-create-open');
    await n.click('.hx-create-open');
    await n.type('#hx-new-job', 'mail/new');
    await n.type('#hx-new-note', 'Fresh');
    const late = hold('history-manage');
    await n.click('.hx-create button[type="submit"]');
    await late.asked;
    await n.type('#hx-new-note', ' and more', { clear: false });
    const shown = await n.typed('#hx-new-note');
    late.release();
    await n.quiet(() => document.querySelector('.hx-detail-title')?.textContent === 'mail/new', 'the new room');
    assert.equal(state.made[0].note, shown, 'words typed while a room is being made are not dropped');
    assert.deepEqual(await n.evaluate(() => [...document.querySelectorAll('.hx-manage button, .hx-create-open')].map(b => b.disabled)), [false, false, false], 'and the new room can be managed at once');
  });
  await part('room-made-late', async n => {
    await n.click('.hx-create-open');
    await n.type('#hx-new-job', 'mail/new');
    const late = hold('history-manage');
    await n.click('.hx-create button[type="submit"]');
    await late.asked;
    await n.enter('mail/alpha');
    late.release();
    await n.quiet(() => document.querySelector('.hx-room-btn .hx-job')?.textContent === 'mail/new', 'the new room in the list');
    assert.equal(await n.evaluate(() => document.querySelector('.hx-detail-title').textContent), 'mail/alpha', 'the room chosen meanwhile stays on screen');
  });

  // An answer that finds another room open says whose it is and leaves that room alone.
  await part('another-room', async n => {
    const named = text => L('‘mail/alpha’ 방: ', 'Room ‘mail/alpha’: ') + text;
    const saveAndLeave = async () => {
      const late = hold('history-manage');
      await n.click(key('note-save'));
      await late.asked;
      await n.enter('mail/refused');
      late.release();
    };
    await n.enter('mail/alpha');
    await n.click(key('note-edit'));
    await n.type('#hx-note', 'Written in alpha');
    state.fail.set('history-manage', [503, 'history_unavailable']);
    await saveAndLeave();
    await n.quiet(t => (document.querySelector('.hx-notice').textContent + document.querySelector('#hx-manage-msg').textContent).includes(t), 'the late refusal is said', L('기록 저장소', 'history store'));
    assert.deepEqual([(await n.notice()).startsWith(named('')), await n.problem()], [true, ''], 'a late refusal names its room: ' + await n.notice());
    await n.enter('mail/alpha');
    assert.equal(await n.typed('#hx-note'), 'Written in alpha', 'a note being written stays with its room');
    await saveAndLeave();
    await n.quiet(t => document.querySelector('.hx-notice').textContent.includes(t), 'the late answer is said', L('메모를 저장했습니다', 'Note saved'));
    assert.deepEqual([await n.notice(), state.alphaNote], [named(L('메모를 저장했습니다.', 'Note saved.')), 'Written in alpha']);
    await n.enter('mail/alpha');
    assert.equal(await n.typed('#hx-note'), null, 'a saved note is no longer being written');
    // A review mark the same.
    await n.click('#hx-tab-work');
    const late = hold('history-review');
    await n.click('.hx-review');
    await late.asked;
    await n.enter('mail/refused');
    late.release();
    await n.quiet(t => document.querySelector('.hx-notice').textContent.includes(t), 'the late mark is said', L('검토함으로 표시했습니다', 'as reviewed'));
    assert.ok((await n.notice()).startsWith(named('')), await n.notice());
  });

  // The search of another list opens the rooms that match, whatever was looked at before: another room, a state, a Dot, on a phone too.
  await part('find', async n => {
    const seen = () => n.evaluate(() => ({ rooms: [...document.querySelectorAll('.hx-room-btn')].filter(b => b.checkVisibility()).map(b => b.dataset.key), box: document.querySelector('#hx-q').checkVisibility() && document.querySelector('#hx-q').value,
      state: document.querySelector('.hx-filter input:checked').value, dot: document.querySelector('#hx-dot').value, title: document.querySelector('.hx-detail-title')?.textContent ?? null }));
    for (const [width, height] of [[1280, 900], [390, 844]]) {
      await n.resize(width, height, width < 600);
      await n.enter('mail/alpha');
      if (width < 600) assert.equal((await seen()).box, false, 'a phone shows the room alone');
      else {
        await n.click('.hx-filter:nth-of-type(3)');
        await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 35, 'closed rooms');
        await n.evaluate(() => { const s = document.querySelector('#hx-dot'); s.value = 'dot1'; s.dispatchEvent(new Event('change', { bubbles: true })); });
        await n.quiet(() => document.querySelector('#hx-dot').value === 'dot1', 'the rooms of one Dot');
      }
      await n.evaluate(() => window.madangHistory.hide());
      const asked = state.gets.length;
      await n.evaluate(() => window.madangHistory.find('mail/refused'));
      await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 1, 'the room that was looked for');
      assert.deepEqual(await seen(), { rooms: ['room:mail/refused'], box: 'mail/refused', state: 'all', dot: '', title: null }, 'at ' + width);
      assert.deepEqual(state.gets.slice(asked), ['history?state=all&q=mail%2Frefused&offset=0'], 'nothing else is asked for');
      await n.type('#hx-q', 'mail/');
      await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 50, 'the mail rooms again');
    }
  });

  // From a room of the console to its record: the whole of it, not only what the Dot looked at before has to do with.
  await part('record', async n => {
    await n.evaluate(() => { const s = document.querySelector('#hx-dot'); s.value = 'dot1'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await n.quiet(() => document.querySelector('#hx-dot').value === 'dot1', 'the rooms of one Dot');
    await n.evaluate(() => window.madangHistory.hide());
    const asked = state.gets.length;
    await n.evaluate(() => window.madangHistory.openRoom('mail/alpha'));
    await n.quiet(() => document.querySelector('.hx-detail-title')?.textContent === 'mail/alpha' && !!document.querySelector('.hx-tabs'), 'the record');
    assert.deepEqual(state.gets.slice(asked).filter(path => path.includes('dot=')), []);
    assert.deepEqual(await n.evaluate(() => [document.querySelector('#hx-dot').value, !!document.querySelector('.hx-flag[data-tone="filter"]')]), ['', false]);
  });

  // The kind that was chosen stays chosen when older messages bring another one along.
  await part('kind', async n => {
    await n.enter('mail/alpha');
    await n.click('#hx-tab-timeline');
    await n.evaluate(() => { const s = document.querySelector('.hx-kind select'); s.value = 'BLOCKED'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await n.click('.hx-older');
    await n.quiet(() => !!document.querySelector('.hx-kind option[value="NOTICE"]'), 'the kind that came with them');
    assert.deepEqual(await n.evaluate(() => [document.querySelector('.hx-kind select').value, ...[...document.querySelectorAll('.hx-msg')].map(m => m.id)]), ['BLOCKED', 'hx-m-m260']);
  });

  // An answer that draws the page again leaves alone what is being written: where the next letter goes, what is marked, a syllable half put together.
  await part('caret', async n => {
    await n.enter('mail/alpha');
    await n.click('.hx-create-open');
    await n.click(key('note-edit'));
    const box = sel => n.evaluate(s => { const i = document.querySelector(s); return [i.value, i.selectionStart, i.selectionEnd, i.selectionDirection, document.activeElement === i]; }, sel);
    const mark = (sel, from, to, way = 'none') => n.evaluate(([s, from, to, way]) => { const i = document.querySelector(s); i.focus(); i.setSelectionRange(from, to, way); }, [sel, from, to, way]);
    // The answers to a refresh come while the owner writes.
    const meanwhile = async (sel, write) => {
      const late = [hold('history'), hold('history-room')];
      await n.evaluate(() => document.querySelector('.hx-refresh').click());
      await Promise.all(late.map(x => x.asked));
      await write();
      const before = await box(sel);
      for (const x of late) x.release();
      await n.quiet(() => true, 'the refresh');
      assert.deepEqual(await box(sel), before, sel + ' stays as it was');
    };
    for (const sel of ['#hx-note', '#hx-q', '#hx-new-job', '#hx-new-note']) {
      await n.type(sel, 'ABCD');
      await meanwhile(sel, async () => { await mark(sel, 2, 2); await n.send('Input.insertText', { text: 'x' }); });
      await n.send('Input.insertText', { text: 'y' });
      assert.equal((await box(sel))[0], 'ABxyCD', sel + ' keeps the caret');
      await meanwhile(sel, () => mark(sel, 1, 4, 'backward'));
      // Korean is put together in steps.
      await n.type(sel, 'ABCD');
      await meanwhile(sel, async () => { await mark(sel, 2, 2); await n.send('Input.imeSetComposition', { text: 'ㅎ', selectionStart: 1, selectionEnd: 1 }); });
      await n.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 });
      await n.send('Input.insertText', { text: '한' });
      assert.equal((await box(sel))[0], 'AB한CD', sel + ' keeps the syllable');
    }
  });

  // The focus goes with an answer only for one who waited for it.
  await part('focus', async n => {
    const at = () => n.evaluate(() => { const a = document.activeElement; return a.id || a.dataset.key || a.className; });
    let late = hold('history-room');
    await n.click('.hx-room-btn[data-key="room:mail/alpha"]');
    await late.asked;
    await n.type('#hx-q', 'mail/re');
    await n.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1, null, { what: 'the next search' });
    late.release();
    await n.quiet(() => document.querySelector('.hx-detail-title')?.textContent === 'mail/alpha' && !!document.querySelector('.hx-tabs'), 'the room asked for before');
    assert.equal(await at(), 'hx-q', 'the search box keeps the focus');
    await n.send('Input.insertText', { text: 'f' });
    assert.equal(await n.typed('#hx-q'), 'mail/ref');
    await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 1, 'the search');
    await n.enter('mail/refused');
    assert.equal(await at(), 'hx-detail-title', 'one who waits is taken to the room');
    // The pages of the list the same.
    await n.type('#hx-q', 'mail/');
    await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 50, 'the first page');
    late = hold('history');
    await n.click(key('next'));
    await late.asked;
    await n.click('#hx-q');
    late.release();
    await n.quiet(() => document.querySelectorAll('.hx-room-btn').length < 50, 'the next page');
    assert.equal(await at(), 'hx-q');
    await n.click(key('prev'));
    await n.quiet(() => document.querySelectorAll('.hx-room-btn').length === 50, 'the page before');
    assert.match(await at(), /^room:/, 'the first room of the page');
  });

  // Changing the language loads the page anew: text that is not saved is asked about first, also with the view closed.
  await part('language', async n => {
    const change = language => n.evaluate(v => { const s = document.querySelector('[data-language-picker] select'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }, language);
    const other = en ? 'ko' : 'en', question = 'confirm: ' + L('전체 기록에 저장하지 않은 글이 있습니다.', 'Full history has text that is not saved.');
    const asks = async times => {
      n.answerDialogs = false;
      await change(other);
      assert.deepEqual([n.dialogs.length, n.dialogs.at(-1)?.startsWith(question)], [times, true], 'a change of the language asks before it drops text: ' + n.dialogs.join(' | '));
    };
    await n.enter('mail/alpha');
    await n.click(key('note-edit'));
    await n.type('#hx-note', 'Still writing');
    await n.enter('mail/refused');
    await asks(1);
    await n.click('.hx-leave');
    await asks(2);
    await n.click('#history-toggle');
    await n.enter('mail/alpha');
    assert.equal(await n.typed('#hx-note'), 'Still writing', 'a refused change keeps the page and its text');
    await n.click(key('note-cancel'));
    await n.click('.hx-create-open');
    await n.type('#hx-new-job', 'mail/next');
    await asks(3);
    n.answerDialogs = true;
    await change(other);
    await n.waitFor(v => document.documentElement.lang === v, other, { what: 'the other language' });
    assert.equal(n.dialogs.length, 4);
    // With nothing typed there is nothing to ask.
    await n.start();
    await n.enter('mail/alpha');
    await n.click(key('note-edit'));
    await n.click('.hx-create-open');
    await change(en ? 'en' : 'ko');
    await n.waitFor(v => document.documentElement.lang === v, en ? 'en' : 'ko', { what: 'the first language again' });
    assert.equal(n.dialogs.length, 4, 'nothing typed, nothing asked');
  });
}

const browser = await launchBrowser(executable);
try {
  for (const [locale, en] of [['en-US', true], ['ko-KR', false]].filter(([l]) => l.startsWith(process.env.HISTORY_LOCALE || ''))) {
    const L = (ko, english) => en ? english : ko;
    await typedAndLate(browser, locale, en);
    if (process.env.HISTORY_PART) continue;
    Object.assign(state, { posts: [], gets: [], alphaState: 'open', alphaNote: NOTE, reviewed: [], alphaSeq: 900, bumpOnOlder: false, made: [] });
    const p = await openPage(browser.cdp, { locale });
    try {
      await p.goto(origin + '/harness');
      await p.waitFor(() => document.querySelector('#history-toggle') && !document.querySelector('#history-toggle').hidden);
      // The entry is in the bar and in the project chooser; the history is closed at first.
      assert.equal(await p.evaluate(() => document.querySelector('#room-history').hidden), true);
      assert.equal(await p.evaluate(() => document.querySelector('.hx-projects-entry')?.hidden), false);
      // Before any project or room is chosen, the chooser says closed and archived rooms are in the history.
      const projectsHint = await p.evaluate(() => { const h = document.querySelector('#projects .hx-projects-hint'); return h && !h.hidden ? h.textContent : ''; });
      assert.ok(projectsHint.includes(L('전체 기록 보기', 'Open full history')) && projectsHint.includes(L('닫거나 보관한 방', 'Closed and archived rooms')), projectsHint);
      // Shipped text names no real rooms.
      assert.ok(await p.evaluate(() => !/harness|relay/i.test(document.querySelector('#app').innerText + document.querySelector('#hx-q').placeholder)));
      assert.equal(await p.evaluate(() => document.querySelector('#history-toggle').textContent.trim()), L('전체 기록', 'Full history'));

      await p.click('#history-toggle');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 50);
      assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('.layout')).display), 'none', 'room view is covered');
      assert.equal(await p.evaluate(() => document.querySelector('#history-toggle').getAttribute('aria-pressed')), 'true');
      assert.ok(await p.evaluate(() => document.querySelector('.hx-evidence').textContent.length > 20), 'stored-record notice is shown');
      // What is here and what is not: Madang messages, closed rooms, archived limits, ChatGPT-only and the local session registry.
      await p.click('.hx-scope > summary');
      const scope = await p.evaluate(() => [...document.querySelectorAll('.hx-scope-row')].map(r => r.dataset.tone + ':' + r.textContent));
      assert.equal(scope.length, 5, scope.join('|'));
      for (const word of [L('마당 메시지', 'Madang messages'), L('닫힌 방', 'Closed rooms'), L('보관된 방', 'Archived rooms'),
        L('ChatGPT에서만', 'ChatGPT-only'), L('로컬 작업자 세션', 'Local worker session')]) assert.ok(scope.some(x => x.includes(word)), word);
      // The Dot filter lists only valid configured labels.
      await p.waitFor(() => !document.querySelector('.hx-dot-filter').hidden);
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#hx-dot option')].map(o => o.value)), ['', 'dot', 'dot1']);
      assert.ok(state.gets.every(g => !g.includes('dot=')), 'no dot parameter until one is chosen');
      // Notes are text, never markup.
      assert.ok(await p.evaluate(() => document.querySelector('.hx-room-note').textContent.includes('<b>bold</b>') && !document.querySelector('#room-history b')));

      // Pages of 50.
      await p.click('.hx-pager button:last-of-type');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 27);
      assert.ok(state.gets.includes('history?state=all&offset=50'));
      await p.click('.hx-pager button:first-of-type');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 50);

      // State filter and search go to the server.
      await p.click('.hx-filter:nth-of-type(3)');
      await until(() => state.gets.includes('history?state=closed&offset=0'), 'closed filter requested');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 37);
      assert.ok(await p.evaluate(() => [...document.querySelectorAll('.hx-room-btn .hx-job')].some(j => j.textContent === 'harness49/relay')),
        'a closed room made outside the console is listed under Closed');
      await p.click('.hx-filter:nth-of-type(1)');
      await p.type('#hx-q', 'alpha');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1);
      assert.ok(state.gets.includes('history?state=all&q=alpha&offset=0'));

      // Room detail: badges, flags for partial and stored history, handover attention.
      await p.click('.hx-room-btn');
      await p.waitFor(() => document.querySelector('.hx-detail-title')?.textContent === 'mail/alpha' && document.querySelector('.hx-tabs'));
      const flags = await p.evaluate(() => [...document.querySelectorAll('.hx-flag')].map(f => f.dataset.tone));
      assert.ok(flags.includes('partial') && flags.includes('evidence'), 'partial and stored-record flags: ' + flags);
      const attention = await p.evaluate(() => [...document.querySelectorAll('.hx-attn')].map(a => a.dataset.tone));
      for (const tone of ['ask', 'warn', 'review', 'partial']) assert.ok(attention.includes(tone), 'attention has ' + tone + ': ' + attention);
      // Needs review comes from the server's list only: not the DONE linked by order (m280) nor the REPORT (m290).
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.hx-attn[data-tone="review"] .hx-ref')].map(r => r.dataset.key)), ['ref:m200:']);

      // Instructions: linked replies and the review toggle only on instructions the server lists as reviewable.
      await p.click('#hx-tab-work');
      await p.waitFor(() => document.querySelectorAll('.hx-work-item').length === 5);
      // A room without a thread team gets no thread element at all.
      const threadNoise = () => p.evaluate(() => document.querySelectorAll('.hx-launch, .hx-control, .hx-tech, .hx-delivery, .hx-badge[data-tone="thread"], .hx-badge[data-tone="direct"], [data-evidence], .hx-flag-more, .hx-thread-reg, [data-thread], [data-relayed], [data-control]').length);
      assert.equal(await threadNoise(), 0, 'no thread elements on the instructions of a non-thread room');
      assert.equal(await p.evaluate(() => document.querySelectorAll('.hx-detail-head .hx-facts dt').length), 4, 'room header unchanged');
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.hx-review')].map(b => b.dataset.key)), ['review:m200']);
      await p.click('.hx-review');
      await p.waitFor(() => document.querySelector('.hx-review')?.getAttribute('aria-pressed') === 'true');
      assert.deepEqual(state.posts.at(-1), { path: 'history-review', body: { job: 'mail/alpha', instruction: 'm200', reviewed: true, expectedSeq: 900 } });

      // Timeline: plain text bodies, folding, links and older pages.
      await p.click('#hx-tab-timeline');
      await p.waitFor(n => document.querySelectorAll('.hx-msg').length === n, ALPHA.length, { what: 'timeline' });
      assert.ok(await p.evaluate(() => !document.querySelector('#room-history img') && window.__pwned !== 1 &&
        document.querySelector('#hx-m-m230 .hx-text').textContent.includes('<img src=x')), 'bodies are text');
      assert.equal(await p.evaluate(() => document.querySelector('#hx-m-m270 .hx-text').dataset.folded), 'true');
      // The room moves on while the older page is read: the old mark must not survive into the new revision.
      state.bumpOnOlder = true;
      const latestReads = () => state.gets.filter(g => g === 'history-room?job=mail%2Falpha&before=0').length;
      const readsBefore = latestReads();
      await p.click('.hx-older');
      await p.waitFor(() => document.querySelector('#hx-m-m100'));
      assert.ok(state.gets.includes('history-room?job=mail%2Falpha&before=200'));
      await until(() => latestReads() > readsBefore, 'latest page read again after a changed revision');
      await p.click('#hx-tab-work');
      await p.waitFor(() => document.querySelector('.hx-review')?.getAttribute('aria-pressed') === 'false' && !document.querySelector('.hx-review').disabled);
      await p.click('.hx-review');
      await p.waitFor(() => document.querySelector('.hx-review')?.getAttribute('aria-pressed') === 'true');
      assert.deepEqual(state.posts.at(-1), { path: 'history-review', body: { job: 'mail/alpha', instruction: 'm200', reviewed: true, expectedSeq: 950 } });
      await p.click('#hx-tab-timeline');
      await p.waitFor(() => document.querySelector('#hx-m-m100'));
      await p.click('#hx-m-m210 .hx-ref');
      await p.waitFor(() => document.activeElement?.id === 'hx-m-m200');

      // Workers; workflow metrics are gone.
      await p.click('#hx-tab-workers');
      await p.waitFor(() => document.querySelectorAll('.hx-worker').length === 2);
      assert.equal(await p.evaluate(() => document.querySelectorAll('.hx-metric, .hx-metrics').length), 0, 'no workflow metrics');
      assert.equal(await threadNoise(), 0, 'no thread elements on the workers of a non-thread room');
      for (const tab of ['handover', 'timeline']) {
        await p.click('#hx-tab-' + tab);
        await p.waitFor(() => document.querySelector('.hx-panel').childElementCount);
        assert.equal(await threadNoise(), 0, 'no thread elements on ' + tab + ' of a non-thread room');
      }
      await p.click('#hx-tab-workers');
      await p.waitFor(() => document.querySelectorAll('.hx-worker').length === 2);

      // Legacy manager: close takes a second press and sends every expected value.
      await p.click('.hx-manage button.hx-close');
      await p.waitFor(() => document.querySelector('.hx-manage button.hx-close.hx-armed'));
      assert.equal(state.posts.filter(x => x.path === 'history-manage').length, 0, 'first press only arms');
      await p.click('.hx-manage button.hx-close.hx-armed');
      await p.waitFor(() => document.querySelector('.hx-manage button.hx-reopen'));
      assert.deepEqual(state.posts.at(-1).body, { action: 'close', job: 'mail/alpha', expectedSeq: 950, expectedState: 'open', expectedNote: 'Legacy room <b>bold</b>' });

      // A changed room says so and reloads.
      state.fail.set('history-manage', [409, 'history_changed']);
      await p.click('.hx-manage button.hx-reopen');
      await p.click('.hx-manage button.hx-reopen.hx-armed');
      await p.waitFor(t => document.querySelector('#hx-manage-msg')?.textContent.includes(t), L('바뀌었습니다', 'changed'));

      // Console rooms are read only here.
      await p.type('#hx-q', 'console');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1 && document.querySelector('.hx-room-btn').textContent.includes('review') && !document.querySelector('.hx-room-btn .hx-job'));
      await p.click('.hx-room-btn');
      assert.equal(await p.evaluate(() => document.querySelector('.hx-room-btn .hx-room-name').textContent), 'shop · review · PC Desk');
      await p.waitFor(() => document.querySelector('.hx-detail-title')?.textContent === 'shop · review · PC Desk' && !document.querySelector('.hx-detail-job') && document.querySelector('.hx-manage'));
      assert.deepEqual(await p.evaluate(() => [document.querySelector('.hx-room-btn').title, document.querySelector('.hx-detail-title').title]), ['', ''], 'no internal ID in a hover text');
      // A project the PC no longer lists has no name to show; its raw ID must not take the name's place.
      const renamed = ROOMS.find(r => r.name);
      renamed.name = { ...renamed.name, project: null };
      await p.type('#hx-q', '/p');
      await p.waitFor(t => document.querySelector('.hx-room-btn .hx-room-name')?.textContent === t, L('목록에 없는 프로젝트', 'Project no longer listed') + ' · review · PC Desk');
      // A room without a project is called that, whatever name its PC sent; without a name of its own it is the main room.
      renamed.name = { ...renamed.name, project: 'pc-workspace', workspace: true, room: null };
      await p.type('#hx-q', 'console/p');
      await p.waitFor(t => document.querySelector('.hx-room-btn .hx-room-name')?.textContent === t, L('프로젝트 없음 · 기본 방', 'No project · Main room') + ' · PC Desk');
      renamed.name = { ...renamed.name, project: 'shop', workspace: false, room: 'review' };
      assert.equal(await p.evaluate(() => document.querySelectorAll('.hx-manage button').length), 0);
      // No dead end: one link hands the console room to Projects and rooms, with a real room address.
      const goto = await p.evaluate(() => { const a = document.querySelector('.hx-manage a.hx-goto-manage'); return a && { href: a.getAttribute('href'), text: a.textContent }; });
      assert.ok(goto && /^#\/room\/console%2F/.test(goto.href), 'console room links to its room address: ' + JSON.stringify(goto));
      assert.ok(goto.text.includes(L('프로젝트와 방', 'Projects and rooms')), 'manage link names Projects and rooms');
      await p.click('.hx-manage a.hx-goto-manage');
      await p.waitFor(() => window.__managed?.length === 1 && window.__managed[0].startsWith('console/'));
      // Public API: allowed() reflects approver access; openRoom() refuses junk and opens a known room.
      assert.deepEqual(await p.evaluate(() => [window.madangHistory.allowed(), window.madangHistory.openRoom(''), window.madangHistory.openRoom(42)]), [true, false, false]);

      // Create refuses the reserved prefix without a request.
      const before = state.posts.length;
      await p.click('.hx-create-open');
      await p.type('#hx-new-job', 'console/mine');
      await p.click('.hx-create button[type="submit"]');
      await p.waitFor(() => document.querySelector('#hx-new-job').getAttribute('aria-invalid') === 'true');
      assert.equal(state.posts.length, before);

      // An unavailable history store is reported with a retry.
      state.fail.set('history', [503, 'history_unavailable']);
      await p.click('.hx-refresh');
      await p.waitFor(() => document.querySelector('.hx-error button'));

      await p.click('.hx-error button');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1 && !document.querySelector('.hx-error'));

      // Phone width: one pane at a time, no sideways scroll.
      await p.resize(390, 800, true);
      await p.waitFor(() => getComputedStyle(document.querySelector('.hx-list-pane')).display === 'none' && document.querySelector('.hx-back').getClientRects().length);
      const overflow = await p.evaluate(overflowReport);
      assert.equal(overflow.scroll, false, 'no horizontal scroll: ' + JSON.stringify(overflow));
      await p.click('.hx-back');
      await p.waitFor(() => getComputedStyle(document.querySelector('.hx-detail-pane')).display === 'none');
      await p.resize(1280, 900, false);

      // ---------- Dot filter: exact labels, filtered records never offer review marks ----------
      const selectDot = value => p.evaluate(v => {
        const s = document.querySelector('#hx-dot');
        s.value = v;
        s.dispatchEvent(new Event('change', { bubbles: true }));
      }, value);
      const roomReads = q => state.gets.filter(g => g === 'history-room?' + q).length;
      await p.type('#hx-q', 'relay');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1 && document.querySelector('.hx-room-btn .hx-job').textContent === 'harness49/relay');
      await p.click('.hx-room-btn');
      await p.waitFor(() => document.querySelector('.hx-detail-title')?.textContent === 'harness49/relay' && document.querySelector('.hx-tabs'));
      await p.click('#hx-tab-work');
      await p.waitFor(() => document.querySelector('.hx-review[data-key="review:m11"]'), null, { what: 'review offered unfiltered' });
      await selectDot('dot');
      await until(() => state.gets.includes('history?state=all&q=relay&dot=dot&offset=0') && roomReads('job=harness49%2Frelay&dot=dot&before=0') === 1, 'dot requests');
      await p.waitFor(() => document.querySelector('.hx-flag[data-tone="filter"]') && document.querySelectorAll('.hx-work-item').length === 1);
      assert.equal(await p.evaluate(() => document.querySelectorAll('.hx-review').length), 0, 'no review marks on a Dot-filtered record');
      assert.ok(await p.evaluate(() => document.querySelector('.hx-filter-note') && document.querySelector('.hx-dot-filter').dataset.active === 'true'));
      await p.click('#hx-tab-timeline');
      await p.waitFor(() => document.querySelectorAll('.hx-msg').length === 2 && document.querySelector('#hx-m-m11') && document.querySelector('#hx-m-m12') && !document.querySelector('#hx-m-m13'));
      // dot1 is another Dot: only its own message, never dot's.
      await selectDot('dot1');
      await p.waitFor(() => document.querySelectorAll('.hx-msg').length === 1 && document.querySelector('#hx-m-m13'), null, { what: 'dot1 only' });
      assert.ok(roomReads('job=harness49%2Frelay&dot=dot1&before=0') === 1);
      await p.click('#hx-tab-handover');
      await p.waitFor(() => document.querySelector('.hx-attn[data-tone="partial"]') && !document.querySelector('.hx-attn[data-tone="review"]'));
      // No match under a Dot and a search: each reason, and a way back for each.
      await p.type('#hx-q', 'alpha');
      await p.waitFor(() => document.querySelectorAll('.hx-empty-why li').length === 2 && document.querySelector('[data-key="clear-dot"]'));
      assert.ok(await p.evaluate(() => document.querySelector('.hx-empty-why').textContent.includes('dot11')), 'explains exact matching');
      // The retired worker reuse pointer is gone.
      assert.equal(await p.evaluate(() => document.querySelectorAll('.hx-reuse-help').length), 0, 'no reuse pointer');
      await p.click('[data-key="clear-dot"]');
      await p.waitFor(() => document.querySelector('#hx-dot').value === '' && document.querySelectorAll('.hx-room-btn').length === 1
        && !document.querySelector('.hx-flag[data-tone="filter"]'));
      await until(() => roomReads('job=harness49%2Frelay&before=0') >= 2, 'whole room read again');
      await p.click('#hx-tab-work');
      await p.waitFor(() => document.querySelector('.hx-review[data-key="review:m11"]'), null, { what: 'review back without the filter' });
      // The banner in the room clears the filter too.
      await selectDot('dot');
      await p.waitFor(() => document.querySelector('.hx-flag[data-tone="filter"] button') &&
        document.querySelector('.hx-work-item') && !document.querySelector('.hx-review'));
      await p.click('.hx-flag[data-tone="filter"] button');
      await p.waitFor(() => !document.querySelector('.hx-flag[data-tone="filter"]') && document.querySelector('#hx-dot').value === '');
      // Archived: its limits are stated.
      await p.type('#hx-q', 'flow');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1 && document.querySelector('.hx-room-btn .hx-job').textContent === 'dot/flow-1');
      assert.ok(await p.evaluate(t => document.querySelector('.hx-room-meta').textContent.includes(t), L('내용 삭제됨', 'content deleted')));
      await p.click('.hx-room-btn');
      await p.waitFor(() => document.querySelector('.hx-detail-title')?.textContent === 'dot/flow-1');
      await p.waitFor(t => [...document.querySelectorAll('.hx-flag[data-tone="partial"]')].some(f => f.textContent.includes(t)), L('메시지를 지우고', 'deleted its messages'));
      assert.equal(await p.evaluate(() => document.querySelectorAll('.hx-flag[data-tone="partial"]').length), 1, 'one archived banner, not a second generic one');
      await p.click('#hx-tab-timeline');
      await p.waitFor(t => document.querySelector('.hx-panel .hx-none')?.textContent.includes(t), L('보관하면서', 'deleted when this room was archived'));

      // AC-05: nothing the Dot reported is green; green only where the room record confirms it.
      const dotGreen = () => p.evaluate(() => document.querySelectorAll('[data-evidence="dot"][data-tone="ok"], [data-evidence="dot"] [data-tone="ok"]').length);
      // The chips on a cut-out reply card.
      const chips = id => p.evaluate(id => [...document.querySelectorAll('.hx-replies .hx-mini')].filter(c => c.querySelector('.hx-mini-head > [data-key="ref:' + id + ':"]'))
        .map(c => [...c.querySelectorAll('.hx-badge')].map(b => b.textContent + '|' + (b.dataset.tone || '') + '|' + (b.dataset.evidence || '')))[0], id);
      const okColor = () => p.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--ok)';
        document.querySelector('.hx-detail-pane').append(probe);
        const ok = getComputedStyle(probe).color;
        probe.remove();
        return ok;
      });

      // ---------- A room with a refused answer: per-message dispositions ----------
      await p.type('#hx-q', 'refused');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1 && document.querySelector('.hx-room-btn .hx-job').textContent === 'mail/refused');
      await p.click('.hx-room-btn');
      await p.waitFor(() => document.querySelector('.hx-detail-title')?.textContent === 'mail/refused' && document.querySelector('.hx-attn'));
      // Handover: only the ordinary message needs review although the server lists both; the question about the refused
      // answer is not open; its DONE waits apart from Done; it is not an owner instruction in force.
      const lattn = await p.evaluate(() => [...document.querySelectorAll('.hx-attn')].map(a => ({ tone: a.dataset.tone,
        refs: [...a.querySelectorAll('.hx-ref')].map(r => r.dataset.key) })));
      assert.deepEqual(lattn.filter(a => a.tone === 'review').map(a => a.refs), [['ref:m630:']], JSON.stringify(lattn));
      assert.ok(!lattn.some(a => a.tone === 'ask'), 'a question about a refused answer is not open: ' + JSON.stringify(lattn));
      const lgroups = await p.evaluate(() => [...document.querySelectorAll('.hx-group')].map(g => ({ group: g.dataset.group || '',
        title: g.querySelector('.hx-h4').textContent, ids: [...g.querySelectorAll('.hx-mini-head > .hx-ref')].map(r => r.dataset.key) })));
      assert.deepEqual(lgroups.find(g => !g.group && g.title.startsWith(L('완료 · ', 'Done · ')))?.ids, ['ref:m631:'], JSON.stringify(lgroups));
      assert.deepEqual(lgroups.find(g => !g.group && g.title.startsWith(L('소유자 지시와 답변', 'Owner instructions and answers')))?.ids, ['ref:m630:'], JSON.stringify(lgroups));
      const hgroup = lgroups.find(g => g.group === 'historical');
      assert.deepEqual(hgroup?.ids, ['ref:m601:'], JSON.stringify(lgroups));
      assert.ok(hgroup.title.startsWith(L('기록만 남은 완료 · 작업 완료 아님', 'DONEs kept as a record only · not work completion')), hgroup.title);
      assert.ok(!lgroups.some(g => g.title.startsWith(L('보낸 이별 마지막 보고', 'Latest report per sender'))), 'no refused report counted');

      // Instructions: the refused one keeps their disposition, is never green and never gets a review mark; bodies stay readable.
      await p.click('#hx-tab-work');
      await p.waitFor(() => document.querySelectorAll('.hx-work-item').length === 2);
      const lcards = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('.hx-work-item')].map(li => {
        const id = li.querySelector('.hx-work-head .hx-ref').dataset.key.split(':')[1];
        const b = li.querySelector('.hx-work-head .hx-badge');
        return [id, { state: li.dataset.state, text: b.textContent, tone: b.dataset.tone, review: !!li.querySelector('.hx-review'),
          hold: li.querySelector('.hx-review-hold')?.textContent || '', body: li.querySelector('.hx-text').textContent,
          border: getComputedStyle(li).borderLeftColor }];
      })));
      const ok = await okColor();
      for (const [id, state, text] of [['m600', 'historical', L('기록만 남음', 'Record only')]]) {
        const c = lcards[id];
        assert.deepEqual([c.state, c.text, c.tone, c.review], [state, text, 'muted', false], id + ' ' + JSON.stringify(c));
        assert.ok(c.hold.startsWith(L('검토 표시 없음 · ', 'No review mark · ')), id + ' ' + c.hold);
        assert.notEqual(c.border, ok, id + ' is not green');
      }
      assert.equal(lcards.m600.body, 'Refused answer.');
      assert.deepEqual([lcards.m630.state, lcards.m630.tone, lcards.m630.review], ['done', 'ok', true], JSON.stringify(lcards.m630));
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.hx-review')].map(b => b.dataset.key)), ['review:m630']);
      // Its reply card is marked and never green; the ordinary reply stays plain.
      for (const id of ['m600', 'm630']) await p.click('.hx-work-item:has(.hx-work-head [data-key="ref:' + id + ':"]) .hx-replies > summary');
      await p.waitFor(() => document.querySelectorAll('.hx-replies[open]').length === 2);
      assert.deepEqual(await chips('m601'), [L('완료', 'Done') + '|kind-done-historical|', L('기록만 남음', 'Record only') + '|muted|']);
      assert.deepEqual(await chips('m631'), [L('완료', 'Done') + '|kind-done|']);

      // Timeline: every body readable, dispositions marked, no green on a refused answer.
      await p.click('#hx-tab-timeline');
      await p.waitFor(n => document.querySelectorAll('.hx-msg').length === n, REFUSED.length);
      const ltl = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('.hx-msg')].map(li => [li.id.slice(5), {
        disposition: li.dataset.disposition || '', body: li.querySelector('.hx-text').textContent,
        badges: [...li.querySelectorAll('.hx-msg-meta .hx-badge')].map(b => b.textContent + '|' + (b.dataset.tone || '')),
        kind: li.querySelector('.hx-msg-head .hx-badge').dataset.tone, border: getComputedStyle(li).borderLeftColor }])));
      assert.deepEqual(['m600', 'm601', 'm616', 'm630', 'm631'].map(id => ltl[id].disposition),
        ['historical', 'historical', 'historical', '', '']);
      assert.deepEqual(REFUSED.map(m => ltl[m.id].body), REFUSED.map(m => m.body), 'bodies stay readable');
      assert.equal(ltl.m601.kind, 'kind-done-historical');
      for (const id of ['m601']) {
        assert.ok(!ltl[id].badges.some(b => b.endsWith('|ok')), id + ' has no green badge');
        assert.notEqual(ltl[id].border, ok, id + ' has no green edge');
      }
      assert.equal(ltl.m631.border, ok, 'an ordinary DONE keeps its green edge');
      assert.ok(await p.evaluate(ok => [...document.querySelectorAll('.hx-badge[data-tone="kind-done-historical"]')].every(b => getComputedStyle(b).color !== ok), ok));
      assert.equal(await dotGreen(), 0);
      // Phone width: the records wrap without sideways scroll.
      await p.resize(390, 800, true);
      await p.waitFor(() => getComputedStyle(document.querySelector('.hx-list-pane')).display === 'none');
      assert.equal((await p.evaluate(overflowReport)).scroll, false, 'refused room at phone width');
      await p.click('.hx-back');
      await p.resize(1280, 900, false);
      assert.deepEqual(state.posts.filter(x => x.body?.job === 'mail/refused'), [], 'nothing posted for this room');

      // ---------- Dot workers (v1): §3.6 ----------
      const SHORT2 = 'dwffeedd…665544';
      const W1 = L('reviewer · Dot 작업자', 'reviewer · Dot worker'), W2 = L(SHORT2 + ' · Dot 작업자', SHORT2 + ' · Dot worker');
      // Green only on a server-verified worker DONE, and every green element is a room fact.
      const greens = () => p.evaluate(() => [...document.querySelectorAll('.hx-detail-pane [data-tone="ok"]')].map(b => (b.dataset.evidence || '') + '|' + b.textContent));
      const workerRules = async where => {
        assert.equal(await dotGreen(), 0, 'no green on Dot-reported values: ' + where);
        for (const g of await greens()) assert.ok(g.startsWith('room|'), 'green only as a room fact on ' + where + ': ' + g);
        const text = await p.evaluate(() => document.querySelector('.hx-detail-pane').innerText);
        // No cross-room facts: no other room, project or global count.
        for (const leak of ['secret/other-room', 'other-project', '98765', 'mail/refused', 'mail/alpha']) assert.ok(!text.includes(leak), 'no ' + leak + ' on ' + where);
        assert.ok(!text.includes(L('일회성', 'One-shot')) && !text.includes(L('기록만 남음', 'Record only')), 'no One-shot or record-only wording on ' + where);
        if (en) assert.equal(/[가-힣]/.test(text), false, 'English only on ' + where);
        assert.ok(!/running 6\.3|6\.3 실행 중|gpt-6\.3-astra 실행/i.test(text), 'never claims a running model on ' + where);
      };
      await p.type('#hx-q', 'workers');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1 && document.querySelector('.hx-room-btn .hx-job').textContent === 'dot/workers');
      await p.click('.hx-room-btn');
      await p.waitFor(() => document.querySelector('.hx-detail-title')?.textContent === 'dot/workers' && document.querySelector('.hx-attn'));
      // Room header: each Dot worker by alias, effort and Dot; the requested model only as an UNVERIFIED tooltip.
      const shead = await p.evaluate(() => [...document.querySelectorAll('.hx-detail-head .hx-facts dt')].map(dt => dt.textContent + '=' +
        [...dt.nextElementSibling.querySelectorAll('.hx-worker-fact')].map(x => x.textContent).join('/')));
      assert.ok(shead.includes(L('Dot 작업자=', 'Dot workers=') + 'reviewer · high (dot1)/' + SHORT2 + ' · max (dot1)'), shead.join('|'));
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.hx-detail-head .hx-worker-fact')].map(x => x.title)),
        Array(2).fill(L('모델: gpt-6.2-astra · 요청한 값(실제는 미확인)', 'Model: gpt-6.2-astra · requested (not verified)')));
      assert.ok(!shead.some(x => x.startsWith(L('팀=', 'Team='))), 'no v1 team facts');

      // Handover: dispatch reports apart from Done; review only for the verified tasks; the unverified DONE flagged.
      const sattn = await p.evaluate(() => [...document.querySelectorAll('.hx-attn')].map(a => ({ tone: a.dataset.tone, text: a.textContent,
        refs: [...a.querySelectorAll('.hx-ref')].map(r => r.dataset.key) })));
      assert.deepEqual(sattn.filter(a => a.tone === 'review').map(a => a.refs), [['ref:m301:'], ['ref:m321:']], JSON.stringify(sattn));
      assert.ok(sattn.some(a => a.tone === 'quiet' && a.text.includes(SHORT2) && a.refs.includes('ref:m336:')), JSON.stringify(sattn));
      assert.ok(!sattn.some(a => a.tone === 'ask'), 'the answered question is not open');
      const sgroups = await p.evaluate(() => [...document.querySelectorAll('.hx-group')].map(g => ({ group: g.dataset.group || '',
        title: g.querySelector('.hx-h4').textContent, ids: [...g.querySelectorAll('.hx-mini-head > .hx-ref')].map(r => r.dataset.key) })));
      assert.deepEqual(sgroups.find(g => !g.group && g.title.startsWith(L('완료 · ', 'Done · ')))?.ids, ['ref:m326:', 'ref:m311:'], JSON.stringify(sgroups));
      const ugroup = sgroups.find(g => g.group === 'unverified');
      assert.deepEqual(ugroup?.ids, ['ref:m336:'], 'the unverified worker DONE waits apart from Done: ' + JSON.stringify(sgroups));
      assert.ok(ugroup.title.startsWith(L('확인 안 된 완료 · 확인 대기', 'Unverified DONEs · awaiting verification')), ugroup.title);
      assert.equal(await p.evaluate(() => document.querySelectorAll('[data-group="dispatch"] .hx-review, [data-group="unverified"] .hx-review').length), 0, 'no review on dispatch or unverified');
      assert.deepEqual(sgroups.find(g => g.group === 'dispatch')?.ids, ['ref:m324:', 'ref:m309:', 'ref:m304:'], JSON.stringify(sgroups));
      // Computed colors, not just tones: no stylesheet rule may turn an unverified or control DONE green.
      const doneColors = () => p.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--ok)';
        document.querySelector('.hx-detail-pane').append(probe);
        const ok = getComputedStyle(probe).color;
        probe.remove();
        const of = b => { const cs = getComputedStyle(b); return { tone: b.dataset.tone, color: cs.color, border: cs.borderTopColor, text: b.textContent }; };
        const pick = sel => [...document.querySelectorAll(sel)].map(of);
        return { ok, verified: pick('.hx-badge[data-tone="kind-done"]'), unverified: pick('.hx-badge[data-tone="kind-done-unverified"]'),
          control: pick('.hx-badge[data-tone="kind-done-control"]') };
      });
      const checkDoneColors = async (where, { verified = true } = {}) => {
        const c = await doneColors();
        assert.ok(c.unverified.length >= 1 && c.control.length >= 1, where + ': ' + JSON.stringify(c));
        for (const b of [...c.unverified, ...c.control]) {
          assert.notEqual(b.color, c.ok, where + ': a ' + b.tone + ' badge is green');
          assert.notEqual(b.border, c.ok, where + ': a ' + b.tone + ' badge border is green');
        }
        if (verified) assert.ok(c.verified.length && c.verified.every(b => b.color === c.ok), where + ': the verified DONE stays green ' + JSON.stringify(c));
      };
      await checkDoneColors('handover');
      await workerRules('handover');

      // Instructions: folded control drawer, three task cards with worker and effort chips, review only where verified.
      await p.click('#hx-tab-work');
      await p.waitFor(() => document.querySelector('.hx-control') && document.querySelectorAll('.hx-work-item').length === 3);
      const sdrawer = await p.evaluate(() => { const c = document.querySelector('.hx-control');
        return { open: c.open, sum: c.querySelector('summary').textContent, states: [...c.querySelectorAll('.hx-control-item')].map(x => x.dataset.state),
          review: c.querySelectorAll('.hx-review').length }; });
      assert.deepEqual([sdrawer.open, sdrawer.states, sdrawer.review], [false, ['unknown', 'dispatched', 'dispatched', 'dispatched'], 0], JSON.stringify(sdrawer));
      assert.ok(sdrawer.sum.includes(L('제어 지시 · 작업 아님 (4)', 'control instructions · not work (4)')), sdrawer.sum);
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.hx-review')].map(b => b.dataset.key)), ['review:m321', 'review:m301']);
      const scards = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('.hx-work-item')].map(li => {
        const id = li.querySelector('.hx-work-head .hx-ref').dataset.key.split(':')[1];
        const b = li.querySelector('.hx-work-head .hx-badge');
        return [id, { state: li.dataset.state, tone: b.dataset.tone, evidence: b.dataset.evidence || '', worker: li.dataset.worker || '', verified: li.dataset.verified || '',
          efforts: [...li.querySelectorAll('.hx-work-head [data-tone="effort"]')].map(x => x.textContent),
          chip: li.querySelector('.hx-work-head [data-tone="worker"]')?.textContent || '', who: li.querySelector('.hx-work-head .hx-who').textContent,
          cont: [...li.querySelectorAll('.hx-continuation')].map(x => x.textContent), hold: li.querySelector('.hx-review-hold')?.textContent || '' }];
      })));
      assert.deepEqual([scards.m301.state, scards.m301.tone, scards.m301.evidence, scards.m301.verified, scards.m301.efforts], ['done', 'ok', 'room', 'true', ['high']], JSON.stringify(scards.m301));
      assert.equal(scards.m301.chip, W1);
      assert.equal(scards.m301.who, '→ reviewer');
      assert.equal(scards.m301.cont.length, 1);
      assert.ok(scards.m301.cont[0].includes('#m306') && scards.m301.cont[0].includes('#m305'), scards.m301.cont[0]);
      assert.deepEqual([scards.m321.state, scards.m321.tone, scards.m321.efforts], ['done', 'ok', ['high']], JSON.stringify(scards.m321));
      assert.deepEqual([scards.m331.state, scards.m331.tone, scards.m331.evidence, scards.m331.verified, scards.m331.efforts], ['done', 'quiet', 'dot', 'false', ['max']], JSON.stringify(scards.m331));
      assert.equal(scards.m331.chip, W2);
      assert.ok(scards.m331.hold.includes(L('서버가 확인한 작업자 완료가 아닙니다', 'not a worker DONE the server verified')), scards.m331.hold);
      assert.equal(await p.evaluate(() => document.querySelector('.hx-work-item:has(.hx-work-head [data-key="ref:m331:"]) .hx-work-head .hx-badge').textContent),
        L('완료 보고 · 확인 대기', 'DONE reported · awaiting verification'), 'an unverified worker task is never labeled plain Done');
      // Linked replies: the verified DONE is a green room fact; the unverified one is dashed and neutral.
      for (const id of ['m301', 'm331']) await p.click('.hx-work-item:has(.hx-work-head [data-key="ref:' + id + ':"]) .hx-replies > summary');
      await p.waitFor(() => document.querySelectorAll('.hx-replies[open]').length === 2);
      assert.deepEqual(await chips('m311'), [L('완료', 'Done') + '|kind-done|', W1 + '|worker|', 'high|effort|', L('dot1 작업자 확인됨', 'Worker verified through dot1') + '|ok|room']);
      assert.deepEqual(await chips('m306'), [L('답변', 'Answer') + '|kind-answer|', L('답변 이어 보냄', 'Answer continuation') + '|muted|', W1 + '|worker|', 'high|effort|']);
      assert.deepEqual(await chips('m336'), [L('완료', 'Done') + '|kind-done-unverified|', W2 + '|worker|', 'max|effort|',
        L('확인 안 된 완료 · 작업 완료로 세지 않음', 'Unverified DONE · not counted as finished work') + '|probe|dot']);
      assert.ok(await p.evaluate(() => [...document.querySelectorAll('.hx-badge[data-tone="worker"]')].every(b => /미확인|not verified|unverified/i.test(b.title))), 'worker chips carry the UNVERIFIED model note');
      assert.ok(await p.evaluate(() => [...document.querySelectorAll('.hx-mini')].find(c => c.querySelector('[data-key="ref:m336:"]'))?.dataset.unverified === 'true'));
      await p.click('.hx-control > summary');
      await p.waitFor(() => document.querySelector('.hx-control').open);
      assert.equal(await p.evaluate(() => document.querySelectorAll('.hx-control [data-tone="ok"]').length), 0, 'no green in the control drawer');
      await workerRules('instructions');

      // Timeline: bodies untouched; effort chips on task, answer and result; controls neutral and dashed.
      await p.click('#hx-tab-timeline');
      await p.waitFor(n => document.querySelectorAll('.hx-msg').length === n, WORKER_MSGS.length);
      const sTl = await p.evaluate(() => Object.fromEntries(['m301', 'm302', 'm304', 'm305', 'm306', 'm311', 'm321', 'm326', 'm336'].map(id => {
        const li = document.querySelector('#hx-m-' + id);
        return [id, { turns: [...li.querySelectorAll('.hx-msg-meta [data-tone="effort"]')].map(x => x.textContent), control: li.dataset.control || '',
          probe: [...li.querySelectorAll('.hx-msg-meta [data-tone="probe"]')].map(x => x.textContent),
          unverified: li.dataset.unverified || '', body: li.querySelector('.hx-text').textContent }];
      })));
      assert.deepEqual(['m301', 'm306', 'm311', 'm321', 'm326', 'm336'].map(id => sTl[id].turns), [['high'], ['high'], ['high'], ['high'], ['high'], ['max']], JSON.stringify(sTl));
      assert.deepEqual([sTl.m302.probe, sTl.m304.probe], [[L('전달 지시', 'Dispatch instruction')], [L('전달 보고 · 작업 완료 아님', 'Dispatch report · not completion')]], JSON.stringify(sTl));
      assert.deepEqual([sTl.m302.turns, sTl.m304.turns, sTl.m305.turns, sTl.m304.control, sTl.m336.unverified], [[], [], [], 'dispatch', 'true'], JSON.stringify(sTl));
      assert.deepEqual([sTl.m301.body, sTl.m306.body, sTl.m311.body], ['Review the API design and list the risks.', 'Version 2.', 'Two risks in version 2.']);
      // What was added to a task at work is no notice like the others.
      assert.deepEqual(await p.evaluate(() => { const li = document.querySelector('#hx-m-m325'); return [li.querySelector('.hx-msg-head .hx-badge').textContent, li.getAttribute('aria-label').split(' #')[0]]; }), [L('덧붙임', 'Addition'), L('덧붙임', 'Addition')]);
      await checkDoneColors('timeline');
      await workerRules('timeline');

      // Workers: Dot workers by alias and ID, effort, lineage and tasks in this room, neutral; roster rows never one-shot or warned.
      await p.click('#hx-tab-workers');
      await p.waitFor(() => document.querySelectorAll('.hx-dot-worker').length === 2);
      const srows = await p.evaluate(() => [...document.querySelectorAll('.hx-dot-worker')].map(li => ({ id: li.dataset.worker, name: li.querySelector('.hx-job').textContent,
        full: li.querySelector('.hx-worker-id').textContent, badges: [...li.querySelectorAll('.hx-badge')].map(b => b.textContent + '|' + (b.dataset.tone || '')) })));
      assert.deepEqual(srows, [
        { id: SID1, name: 'reviewer', full: SID1, badges: [W1 + '|worker', 'high|effort', L('대기', 'Idle') + '|muted'] },
        { id: SID2, name: SHORT2, full: SID2, badges: [W2 + '|worker', 'max|effort', L('작업 중', 'Working') + '|live', L('결과 확인 필요', 'Outcome unknown') + '|warn'] }]);
      const sfacts = await p.evaluate(() => document.querySelector('.hx-dot-workers .hx-worker').innerText);
      assert.ok(sfacts.includes('dot1 › /root/w_reviewer') && sfacts.includes(L('gpt-6.2-astra · 요청한 값(실제는 미확인)', 'gpt-6.2-astra · requested (not verified)')), sfacts);
      assert.match(await p.evaluate(() => document.querySelector('.hx-dot-workers > .hint:last-child').textContent), en ? /Only the Dot can read a worker’s state\.$/ : /작업자 상태는 Dot만 읽을 수 있습니다\.$/);
      const roster = await p.evaluate(() => [...document.querySelectorAll('.hx-worker[data-worker]:not(.hx-dot-worker)')].map(li => ({ name: li.querySelector('.hx-job').textContent,
        badges: [...li.querySelectorAll('.hx-worker-top .hx-badge')].map(b => b.textContent + '|' + (b.dataset.tone || '')), notes: li.querySelectorAll('.hx-worker-note').length })));
      assert.deepEqual(roster.map(r => r.name), ['reviewer', SHORT2]);
      assert.deepEqual(roster[0].badges, [L('연락 없음', 'Quiet') + '|muted', W1 + '|worker', 'high|effort'], JSON.stringify(roster));
      assert.ok(roster.every(r => r.notes === 0 && r.badges.every(b => !b.endsWith('|warn') && !b.endsWith('|ok'))), JSON.stringify(roster));
      await workerRules('workers');

      // Phone width 360px: no sideways scroll on any tab, the drawer and replies open.
      await p.resize(360, 800, true);
      for (const tab of ['handover', 'work', 'timeline', 'workers']) {
        await p.click('#hx-tab-' + tab);
        await p.waitFor(() => getComputedStyle(document.querySelector('.hx-list-pane')).display === 'none' && document.querySelector('.hx-panel').getClientRects().length);
        if (tab === 'work') await p.waitFor(() => document.querySelector('.hx-control[open]') && document.querySelectorAll('.hx-replies[open]').length === 2);
        const o = await p.evaluate(overflowReport);
        assert.equal(o.scroll, false, 'workers: no horizontal scroll at 360px on ' + tab + ': ' + JSON.stringify(o));
        assert.deepEqual(o.out, [], 'workers: nothing sticks out at 360px on ' + tab + ': ' + JSON.stringify(o));
      }
      await p.click('.hx-back');
      await p.resize(1280, 900, false);
      assert.deepEqual(state.posts.filter(x => x.body?.job === 'dot/workers'), [], 'nothing posted for the workers room');

      // ---------- Dot filter over Dot worker messages; dispatch outcome over a control DONE; answered BLOCKED ----------
      await p.type('#hx-q', 'edge');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1 && document.querySelector('.hx-room-btn .hx-job').textContent === 'dot/edge');
      await selectDot('dot1');
      await until(() => state.gets.includes('history?state=all&q=edge&dot=dot1&offset=0'), 'edge dot list');
      await p.waitFor(() => document.querySelectorAll('.hx-room-btn').length === 1 && !document.querySelector('.hx-list-pane [aria-busy="true"]'));
      await p.click('.hx-room-btn');
      await p.waitFor(() => document.querySelector('.hx-detail-title')?.textContent === 'dot/edge' && document.querySelector('.hx-attn')
        && document.querySelector('.hx-flag[data-tone="filter"]'));
      assert.ok(state.gets.includes('history-room?job=dot%2Fedge&dot=dot1&before=0'));
      const edgeFlag = await p.evaluate(() => document.querySelector('.hx-flag[data-tone="filter"]').textContent);
      assert.ok(!edgeFlag.includes(L('적용하지 않아', 'did not apply')), 'worker and root messages under dot1 are not a server filter mismatch: ' + edgeFlag);
      assert.ok(await p.evaluate(t => document.querySelector('.hx-dot-hint').textContent.includes(t), L('Dot 작업자 메시지도 포함', 'including its Dot workers')));
      // A worker without a requested model or effort in the header.
      const efacts = await p.evaluate(() => [...document.querySelectorAll('.hx-detail-head .hx-worker-fact')].map(x => [x.textContent, x.title]));
      assert.deepEqual(efacts, [[L('reviewer의 확인 작업자', 'reviewer’s checker') + ' (dot1)', L('모델: 요청값 없음 · 실제는 미확인', 'Model: Not requested · not verified')]]);
      const eattn = await p.evaluate(() => [...document.querySelectorAll('.hx-attn')].map(a => ({ tone: a.dataset.tone, text: a.textContent,
        refs: [...a.querySelectorAll('.hx-ref')].map(r => r.dataset.key) })));
      assert.ok(!eattn.some(a => a.refs.includes('ref:m505:')), 'an answered BLOCKED is not active attention: ' + JSON.stringify(eattn));
      await p.click('#hx-tab-work');
      await p.waitFor(() => document.querySelector('.hx-control') && document.querySelectorAll('.hx-work-item').length === 1);
      const edrawer = await p.evaluate(() => [...document.querySelectorAll('.hx-control .hx-control-item')].map(x =>
        x.querySelector('.hx-ref').dataset.key + '=' + x.dataset.state));
      assert.deepEqual(edrawer, ['ref:m507:=unknown', 'ref:m502:=unknown'], 'rejected and uncertain dispatches stay unconfirmed despite a control DONE: ' + JSON.stringify(edrawer));
      assert.equal(await p.evaluate(() => document.querySelectorAll('.hx-review').length), 0);
      await p.click('#hx-tab-handover');
      await selectDot('');
      await p.waitFor(() => !document.querySelector('.hx-flag[data-tone="filter"]') && document.querySelector('#hx-dot').value === '');
      await p.click('.hx-back').catch(() => {});

      await p.evaluate(() => { const q = document.querySelector('#hx-q'); q.value = ''; q.dispatchEvent(new Event('input')); q.blur(); });
      assert.deepEqual(state.posts.filter(x => x.path === 'history-review' && x.body.job === 'harness49/relay'), [], 'no review sent for the relay room');

      // Escape leaves the view; access loss hides the entry.
      await p.key('Escape');
      await p.waitFor(() => document.querySelector('#room-history').hidden);
      await p.evaluate(() => { window.__approver = false; window.madangHistory.sync(); });
      assert.equal(await p.evaluate(() => document.querySelector('#history-toggle').hidden), true);
      assert.equal(await p.evaluate(() => document.querySelector('.hx-projects-entry').hidden), true);
      assert.ok(await p.evaluate(t => document.querySelector('.hx-projects-hint').textContent.includes(t), L('‘작업 지시와 승인’ 기기', 'a device with ‘Assign and approve’')),
        'without approval the chooser says who may open the history');
      assert.deepEqual(p.errors, []);
      console.log('ok browser ' + locale);
    } finally {
      await p.close();
    }

    // A server without Dots and without rooms.
    Object.assign(state, { emptyServer: true, gets: [] });
    const q2 = await openPage(browser.cdp, { locale });
    try {
      await q2.goto(origin + '/harness');
      await q2.waitFor(() => document.querySelector('#history-toggle') && !document.querySelector('#history-toggle').hidden);
      await q2.click('#history-toggle');
      await q2.waitFor(() => document.querySelector('.hx-empty-title'));
      assert.equal(await q2.evaluate(() => document.querySelector('.hx-empty-title').textContent), L('서버에 아직 방이 없습니다.', 'The server has no rooms yet.'));
      assert.equal(await q2.evaluate(() => document.querySelector('.hx-dot-filter select').disabled), true, 'nothing to choose without configured labels');
      assert.equal(await q2.evaluate(() => document.querySelectorAll('.hx-reuse-help, [data-key="work-history:list"]').length), 0);
      await q2.click('.hx-filter:nth-of-type(3)');
      await q2.waitFor(() => document.querySelector('[data-key="clear-state"]'));
      await q2.click('[data-key="clear-state"]');
      await until(() => state.gets.filter(g => g === 'history?state=all&offset=0').length >= 2, 'all states again');
      assert.ok(state.gets.every(g => !g.includes('dot=')));
      assert.deepEqual(q2.errors, []);
      console.log('ok browser ' + locale + ' empty server without Dot labels');
    } finally {
      await q2.close();
      Object.assign(state, { emptyServer: false });
    }
  }
} finally {
  await browser.close();
  server.close();
}
