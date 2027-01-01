// The tasks a Dot's workers do, on the work console (src/console/app.js.txt): whom a room preselects and when nobody, a Dot that
// is not in use, tasks sent without a scope and what became of them (dotRequests), and the check of a result by another worker
// (takenOverBy, takesOver, checkedBy, checks).
//   node test/console-dot-tasks-browser.mjs          DOT_SHOTS=<folder> also writes screenshots
// Needs Edge or Chrome, else it is skipped. The server is a loopback stub with fixed snapshots; nothing leaves loopback.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findBrowser, launchBrowser, openPage, overflowReport } from './console-browser.mjs';
import { read } from './console-source.mjs';

const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const shots = process.env.DOT_SHOTS ? resolve(process.env.DOT_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });

const JOB = 'console/tasks', KID = 'dw' + 'c3'.repeat(12), OTHER = 'dw' + 'd4'.repeat(12);
const base = (id, alias, extra) => ({ id, alias, dot: 'dot1', path: '/root/' + alias.replace(/-/g, '_'),
  model: { requested: 'gpt-6.2-astra' }, effort: { requested: 'high' },
  state: 'idle', attention: null, attentionMessageId: null, lastContactAt: null, controlledBy: 'owner', activeOp: null, answerId: null,
  opId: 'op-' + alias, canSend: false, canCheck: true, canRetire: true, ...extra });
const dot = (id, extra) => ({ id, kind: 'dot', providerId: null, host: 'Dot', online: true, disabled: false, role: 'workers', dotConnected: true,
  dotWork: work(1), ...extra });
const work = open => ({ available: true, reason: null, open, busy: 0 });
const LOST = { ...work(8), available: false, reason: 'not_subscribed' };
const OFF = dot('dot', { role: 'off', disabled: true, dotWork: { available: false, reason: 'role_off', open: 0, busy: 0 } });
const PC = { id: 'coder', kind: 'pc', providerId: 'codex', host: 'codex', online: true, disabled: false };
let seq = 0;
const sent = to => ({ id: 'i' + ++seq, kind: 'INSTRUCTION', from: 'pc', to, body: 'Earlier task.', at: Date.UTC(2026, 11, 23, 9, seq), replyTo: null, state: 'done', actions: [], provenance: 'owner_instruction' });

// Only a device that may approve hands a Dot more than reading, and only then is a result looked at again.
const APPROVER = { trustEnabled: true, access: 'approve' };
let view, posts = [], signedOut = false, token = 'csrf-token';
const snapshot = () => ({ ...view.room, ...(view.requests && { dotRequests: view.requests }), job: JOB, revision: view.revision, hostId: 'desk', projectId: 'p1', targets: [PC, ...view.dots], messages: view.messages,
  dotWorkerOptions: { models: ['gpt-6.2-astra'], defaultModel: 'gpt-6.2-astra', efforts: ['high'], defaultEffort: 'high' },
  participants: { engagedIds: [], dotWorkers: view.workers, agents: [] }, names: view.names,
  permission: 'full', approvals: [] });
const api = (path, body) => {
  if (path === 'session') return signedOut ? { status: 401, error: 'unauthorized' } : { csrf: token, trustEnabled: false, ...view?.session };
  if (path === 'rooms') return { rooms: [{ job: JOB, hostId: 'desk', projectId: 'p1', questions: [],
    stoppedRequests: (view?.requests || []).filter(r => ['question', 'refused', 'failed'].includes(r.state)).map(r => r.task) }] };
  if (path === 'actions' && body) {
    posts.push(body);
    view.revision++;
    return { ok: true };
  }
  if (path === 'room') return snapshot();
  if (path === 'hosts') return { ok: true, presets: [], hosts: [{ hostId: 'desk', name: 'Desk PC', online: true, permission: 'full', projects: [{ id: 'p1', name: 'Proj' }],
    providers: [{ id: 'codex', kind: 'codex', name: 'Codex', available: true, models: ['gpt-5.5'], efforts: ['high'] }] }] };
  if (path !== 'dot-worker' || !body) return null;
  posts.push(body);
  const gone = view.workers.find(w => w.id === body.worker);
  if (body.op === 'retire') view.workers = view.workers.filter(w => w !== gone);
  view.revision++;
  const operation = { id: 'op' + posts.length, kind: body.op === 'retire' ? 'retire' : 'spawn', outcome: 'queued', taskId: null };
  return { ok: true, ...(view.requests && body.op !== 'retire' && { describing: true }), ...(body.op === 'retire' && { ended: [body.worker] }), op: body.op, request: body.request, replayed: false, worker: { id: gone?.id || KID, alias: gone?.alias || 'high-9' }, operation, taskId: null, next: 'none' };
};
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  if (/^\/console\/?$/.test(pathname)) return send(200, 'text/html', read('index.html.txt'));
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(pathname);
  if (asset) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(asset[1] + '.' + asset[2] + '.txt'));
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    // As the server does: a change has to carry the token of the sign-in that the browser has now.
    const out = raw && req.headers['x-csrf-token'] !== token ? { status: 403, error: 'csrf' }
      : pathname.startsWith('/console/api/') && api(pathname.slice(13), raw ? JSON.parse(raw) : null);
    send(out ? out.status || 200 : 404, 'application/json', JSON.stringify(out || { error: 'not_found' }));
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;

const browser = await launchBrowser(executable);
try {
  await run('en-US', true);
  await run('ko-KR', false);
  console.log('PASS console: tasks of a Dot');
} catch (error) {
  // Said first: a browser that is slow to go away would hide it behind an error of its own.
  console.error(error);
  throw error;
} finally {
  await browser.close();
  server.close();
}

function tools(locale, en) {
  const L = (ko, english) => en ? english : ko;
  const open = async next => {
    view = { revision: 1, messages: [], ...next };
    posts = [];
    const p = await openPage(browser.cdp, { locale });
    await p.goto(origin + '/console');
    await p.waitFor(() => !document.getElementById('app').hidden && !!document.querySelector('#targets .target-group'), null, { what: 'console opens' });
    return p;
  };
  const picked = () => { const row = document.querySelector('#routes:not([hidden]) .route:has(input:checked)'); return row && row.innerText.replace(/\s+/g, ' ').trim(); };
  // Every row in view: whether it is chosen, and its text.
  const routes = () => [...document.querySelectorAll('#routes:not([hidden]) .route')].map(r => [r.querySelector('input').checked, r.innerText.replace(/\s+/g, ' ').trim()]);
  const text = selector => document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() ?? null;
  const shot = async (p, name, at) => {
    if (!shots) return;
    for (const [width, size] of [[1280, 'wide'], [390, 'phone']]) for (const scheme of ['light', 'dark']) {
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await p.resize(width, 900, width < 600);
      if (at) await p.evaluate(s => document.querySelector(s).scrollIntoView({ behavior: 'instant' }), at);
      await new Promise(r => setTimeout(r, 200));
      writeFileSync(join(shots, `console-tasks-${name}-${en ? 'en' : 'ko'}-${size}-${scheme}.png`), await p.screenshot());
    }
    await p.send('Emulation.setEmulatedMedia', { features: [] });
    await p.resize(1280, 900, false);
  };
  return { L, open, picked, routes, text, shot };
}

async function run(locale, en) {
  const { L, open, picked, routes, text, shot } = tools(locale, en);
  const FRESH = L('dot1 새 작업자 앞 일을 모르고 새로 시작합니다', 'New worker of dot1 Starts fresh, without what was done before');

  const value = s => document.querySelector(s).value;
  const says = (p, t) => p.waitFor(t => document.getElementById('status').textContent.includes(t), t, { what: t });
  const sentPost = async n => { for (let i = 0; posts.length <= n && i < 200; i++) await new Promise(r => setTimeout(r, 25)); return posts[n]; };

  // The last task here went to a worker of a Dot that takes no work now: a new worker of that Dot is chosen, and is the only row.
  let p = await open({ dots: [dot('dot1'), OFF], workers: [base(KID, 'high-1')], messages: [sent(KID)], requests: [] });
  await p.waitFor(picked, null, { what: 'a new worker is preselected' });
  assert.deepEqual(await p.evaluate(routes), [[true, FRESH]]);
  assert.equal(await p.evaluate(() => document.getElementById('targets').hidden), true, 'the list stays folded');
  await shot(p, 'first-use');
  await p.click('#targets-open');
  // The Dot not in use is folded away; unfolded it says why, with nothing to press.
  const unused = () => { const g = document.querySelector('#targets .target-group[data-dot="dot"]'); return g.hidden ? 'folded' : { buttons: [...g.querySelectorAll('button')].filter(b => b.getClientRects().length).length, text: g.textContent }; };
  assert.equal(await p.evaluate(unused), 'folded');
  await p.click('.targets-more');
  await p.waitFor(() => !document.querySelector('#targets .target-group[data-dot="dot"]').hidden, null, { what: 'the Dot not in use' });
  const off = await p.evaluate(unused);
  assert.ok(!off.buttons && off.text.includes(L('Dot 사용', 'Use this Dot')), JSON.stringify(off));
  await p.resize(390, 800, true);
  const wide = await p.evaluate(overflowReport);
  assert.ok(!wide.scroll && !wide.out.length, JSON.stringify(wide));
  assert.deepEqual(p.errors, []);
  await p.close?.();

  // A room that has never used a Dot, or whose last task went to a PC agent: nothing is chosen for the owner. Nor when two Dots could take it, nor when the Dot
  // used last cannot take it: the other one never takes its place.
  for (const next of [
    { dots: [dot('dot1'), OFF], workers: [] },
    { dots: [dot('dot1')], workers: [], messages: [sent('coder')] },
    { dots: [dot('dot1'), dot('dot2')], workers: [] },
    { dots: [dot('dot1', { dotWork: LOST }), dot('dot2')], workers: [base(KID, 'high-1')], messages: [sent(KID)] },
    // The last worker has left, so which Dot it was is unknown.
    { dots: [dot('dot1', { dotWork: LOST }), dot('dot2')], workers: [], messages: [sent(KID)] }
  ]) {
    p = await open(next);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(await p.evaluate(() => [...document.querySelectorAll('#targets input')].some(i => i.checked)), false, 'nothing is chosen');
    assert.equal(await p.evaluate(() => document.getElementById('targets').hidden), false, 'the list is open');
    await p.close?.();
  }

  // ----- The folded scope field: what the owner writes there goes as the scope line, and it is never folded away while it holds a text. -----
  p = await open({ dots: [dot('dot1')], workers: [base(KID, 'high-1', { canSend: true })], messages: [sent(KID)], requests: [] });
  await p.waitFor(picked, null, { what: 'preselected' });
  assert.deepEqual(await p.evaluate(routes), [[true, L('high-1에게 이어서 앞 일: Earlier task. · 그 대화를 이어갑니다', 'Continue with high-1 Last task: Earlier task. · its conversation goes on')], [false, FRESH]]);
  await p.click('#routes input[value="new:dot1"]');
  assert.deepEqual(await p.evaluate(() => { const d = document.getElementById('dot-scope-box'); return [d.open, d.querySelector('summary').textContent]; }), [false, L('작업 범위 직접 쓰기(선택)', 'Write the task scope (optional)')]);
  await p.type('#body', 'Tidy the notes.');
  await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'no scope needed' });
  await p.click('#submit');
  assert.deepEqual([(await sentPost(0)).op, posts[0].dot, posts[0].brief], ['spawn', 'dot1', 'Tidy the notes.']);
  await says(p, L('지시를 정리하는 중', 'Working out the request'));
  // The list folds again a moment after the send: a click before that would be lost.
  await p.waitFor(() => document.getElementById('body').value === '' && document.getElementById('targets').hidden, null, { what: 'sent' });
  await p.waitFor(key => document.querySelector('#routes input:checked')?.value === key, 'worker:' + KID, { what: 'with the news, the worker of the last task' });
  await p.click('#dot-scope-name');
  await p.type('#dot-scope', 'Read notes/ only.');
  // A folder in the instruction that the scope leaves out is said before sending, and may be sent all the same.
  const outside = text => p.waitFor(text => { const n = document.getElementById('dot-scope-note'); return text ? n.dataset.tone === 'warn' && n.textContent.includes(text) : n.dataset.tone !== 'warn'; }, text, { what: 'scope note: ' + text });
  const write = (id, text) => p.evaluate(([id, text]) => { const e = document.getElementById(id); e.value = text; e.dispatchEvent(new Event('input', { bubbles: true })); }, [id, text]);
  await write('body', String.raw`D:\work\rules\RULES.md를 읽으세요. See https://example.com/a/b and and/or.`);
  await outside(String.raw`D:\work\rules\RULES.md`);
  await write('dot-scope', 'Read d:/work/rules and notes/.');
  await outside('');
  await write('body', '/srv/data/x.txt, D:\\work\\rulesets');
  await outside('/srv/data/x.txt');
  await write('dot-scope', 'Read notes/ only.');
  await write('body', 'Go on.');
  await outside('');
  await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'with a scope' });
  await p.click('#submit');
  assert.deepEqual([(await sentPost(1)).op, posts[1].worker, posts[1].body], ['send', KID, 'MADANG-SCOPE-V1: Read notes/ only.\nGo on.']);
  assert.deepEqual(p.errors, []);
  await p.close?.();

  // ----- A change of the language keeps all that the owner wrote: the scope of a task and what they decided for it too, also where there is no text yet.
  // Whom it goes to is chosen again. -----
  for (const written of ['Tidy the notes.', '']) {
    p = await open({ session: APPROVER, dots: [dot('dot1', { dotLook: 'new' })], workers: [], messages: [], requests: [] });
    const lead = '#targets .target-row[data-key="lead:dot1"] input';
    await p.click(lead);
    if (written) await p.type('#body', written);
    await p.click('#dot-scope-name');
    await p.type('#dot-scope', 'Read notes/ only.');
    await p.click('#dot-as-is input');
    await p.evaluate(next => { const s = document.querySelector('#login [data-language-picker] select'); s.value = next; s.dispatchEvent(new Event('change')); }, en ? 'ko' : 'en');
    await p.waitFor(([lang, sel]) => document.readyState === 'complete' && document.documentElement.lang === lang && !!document.querySelector(sel), [en ? 'ko' : 'en', lead], { what: 'the page in the other language' });
    assert.ok((await p.evaluate(() => document.getElementById('status').textContent)).includes(L('Restored what you were writing', '쓰던 글을 되살렸습니다')), 'it says what was kept');
    assert.equal(await p.evaluate(sel => document.querySelector(sel).checked, lead), false, 'nobody is chosen for the owner');
    await p.click(lead);
    assert.deepEqual(await p.evaluate(() => [document.getElementById('body').value, document.getElementById('dot-scope').value, document.getElementById('dot-scope-box').open, document.querySelector('#dot-as-is input').checked]),
      [written, 'Read notes/ only.', true, true]);
    assert.deepEqual(p.errors, []);
    await p.close?.();
  }

  // ----- What is there: a new worker first, then those that are here. -----
  const task = (id, body, o = {}) => ({ ...sent(KID), id, body, state: '', ...o });
  const request = (t, state, o = {}) => ({ task: t, worker: KID, alias: 'high-1', dot: 'dot1', state, purpose: null, material: null, needs: null, scope: null, question: null, reason: null, at: null, ...o });
  const GONE = 'dw' + 'e5'.repeat(12), SCOPE = 'Purpose: sum up. Material: notes/ in project folder \'p\'.';
  p = await open({ dots: [dot('dot1')],
    workers: [base(KID, 'high-1', { canSend: true }), base(OTHER, 'high-3', { state: 'spawning', activeOp: { kind: 'spawn', outcome: 'queued' } })],
    messages: [task('r1', 'Tidy that.', { to: GONE }), task('r2', 'Push it.'), task('r3', 'Unreadable.'), task('r4', 'Start it.', { to: GONE }),
      task('r5', 'MADANG-SCOPE-V1: ' + SCOPE + '\nSum up the notes.', { state: 'started' }), task('r6', 'Being read.', { to: OTHER })],
    requests: [request('r1', 'question', { worker: GONE, alias: 'high-2', question: 'Which folder?' }), request('r2', 'refused', { reason: 'needs_permission', needs: 'edit' }),
      request('r3', 'refused', { reason: 'unreadable' }), request('r4', 'failed', { worker: GONE, alias: 'high-2', reason: 'Declined: unclear.' }),
      request('r5', 'described', { scope: SCOPE, needs: 'read' }), request('r6', 'describing', { worker: OTHER, alias: 'high-3' })] });
  await p.waitFor(picked, null, { what: 'a new worker of the Dot used last' });
  assert.equal(await p.evaluate(picked), FRESH);
  await p.click('#targets-open');
  const rows = await p.evaluate(() => [...document.querySelectorAll('#targets .target-group[data-dot="dot1"] .target-row')].map(r => [r.dataset.key, [...r.querySelectorAll('.target-act[data-act]')].map(b => b.dataset.act).join()]));
  assert.deepEqual(rows, [['new:dot1', ''], ['lead:dot1', ''], [KID, 'check,retire'], [OTHER, 'check,retire']]);
  assert.match(await p.evaluate(text, '#targets .target-row[data-key="' + OTHER + '"]'), new RegExp(L('지시를 정리하는 중', 'Working out the request')));
  await shot(p, 'list');
  for (const width of [390, 320]) {
    await p.resize(width, 800, true);
    const report = await p.evaluate(overflowReport);
    assert.ok(!report.scroll && !report.out.length, width + ': ' + JSON.stringify(report));
  }
  await p.resize(1280, 900, false);

  // ----- What became of the tasks. The scope line is never part of the owner's text. -----
  const card = id => { const li = document.querySelector('#tasks > [data-key="' + id + '"]'), see = s => { const n = li.querySelector(s); return n && !n.hidden ? n.textContent : ''; };
    return li && { tone: li.dataset.tone, title: see('.task-title'), state: li.querySelector('[data-facet="state"] dd').textContent, facts: li.querySelectorAll('.task-facts > div').length, detail: see('.task-detail'), scope: [...li.querySelectorAll('.task-scope:not([hidden]) :is(strong, span, p)')].map(x => x.textContent), again: !!see('.task-again'), to: see('.task-to') }; };
  const cards = Object.fromEntries(await Promise.all(['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map(async k => [k, await p.evaluate(card, k)])));
  assert.deepEqual(Object.values(cards).map(c => [c.tone, c.state, c.again]), [['attention', L('질문', 'Question'), true], ['attention', L('권한이 모자랍니다', 'Not enough permission'), true],
    ['attention', L('정리하지 못했습니다', 'Could not work it out'), true], ['attention', L('시작하지 못했습니다', 'Could not start'), true], ['running', L('실행 중', 'Running'), false], ['running', L('지시를 정리하는 중', 'Working out the request'), false]]);
  assert.deepEqual([cards.r1.detail, cards.r1.to, cards.r4.detail, cards.r5.detail, cards.r5.title, ...cards.r5.scope], [' Which folder?', 'high-2', L('Dot 보고', 'Dot report') + ' Declined: unclear.',
    '', '#r5 · Sum up the notes.', L('작업 범위 · 읽기', 'Task scope · Read'), '', SCOPE]);
  // The history says it in the same words, folded as well.
  assert.deepEqual(await p.evaluate(() => { const a = document.querySelector('#history article[data-key="r5"]'), scope = a.querySelector('.task-scope'); return [a.querySelector('pre').textContent, scope.open, ...[...scope.children].map(x => x.textContent)]; }),
    ['Sum up the notes.', false, L('작업 범위 · 읽기', 'Task scope · Read'), SCOPE]);
  await shot(p, 'requests', '#tasks-panel');
  // The message says the same as the card, and the card where it can be sent from.
  const word = id => document.querySelector('#history article[data-key="' + id + '"] footer').firstChild.data;
  assert.deepEqual([await p.evaluate(word, 'r1'), await p.evaluate(word, 'r2')], [L('질문', 'Question'), L('권한이 모자랍니다', 'Not enough permission')]);
  assert.match(await p.evaluate(text, '#tasks > [data-key="r2"] .task-next'), new RegExp(L('‘작업 지시와 승인’ 기기에서 다시 보내세요', 'Send it again from a device with ‘Assign and approve’')));
  assert.equal(await p.evaluate(() => document.querySelector('#tasks > [data-key="r2"] .task-approve').hidden), true);
  const stopped = n => document.getElementById('inbox-count').textContent === n;
  await p.waitFor(stopped, '4', { what: 'four in the inbox' });
  assert.equal(await p.evaluate(text, '#inbox-rooms .inbox-chip[data-kind="stopped"]'), L('시작 안 됨 4', 'Not started 4'));
  // One press puts the text back: a new worker when its own has ended, the question above the box.
  const again = id => '#tasks > [data-key="' + id + '"] .task-again';
  await p.click(again('r1'));
  await p.waitFor(() => document.getElementById('body').value === 'Tidy that.', null, { what: 'text back' });
  assert.equal(await p.evaluate(picked), FRESH);
  assert.equal(await p.evaluate(text, '#compose-asked'), L('질문: Which folder?', 'Question: Which folder?'));
  await shot(p, 'again');
  // Another one never replaces what is being written.
  await p.click(again('r2'));
  await says(p, L('쓰던 글을 그대로 두었습니다', 'Kept what you were writing'));
  assert.equal(await p.evaluate(value, '#body'), 'Tidy that.');
  await p.type('#body', 'Tidy that. The notes folder.');
  await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'ready' });
  await p.click('#submit');
  const first = await sentPost(0);
  assert.deepEqual([first.op, first.dot, first.brief], ['spawn', 'dot1', 'Tidy that. The notes folder.']);
  // Sent again, so the old card is done with; the question goes with it.
  await p.waitFor(() => !document.querySelector('#tasks > [data-key="r1"]') && document.getElementById('compose-asked').hidden, null, { what: 'card put away' });
  // The same worker while it is there.
  await p.waitFor(s => !document.querySelector(s).disabled, again('r2'), { what: 'free for r2' });
  await p.click(again('r2'));
  await p.waitFor(() => document.getElementById('body').value === 'Push it.', null, { what: 'second text back' });
  assert.match(await p.evaluate(picked), new RegExp(L('high-1에게 이어서', 'Continue with high-1')));
  // Put away without sending; it stays among the finished ones, across a reload too.
  await p.evaluate(() => { const b = [...document.querySelectorAll('#tasks > [data-key="r3"] button')].find(b => /치우기|Put away/.test(b.textContent)); b.focus(); b.click(); });
  await p.waitFor(() => !document.querySelector('#tasks > [data-key="r3"]'), null, { what: 'r3 away' });
  assert.equal(await p.evaluate(() => !!document.activeElement.closest('#tasks-panel')), true, 'the focus stays in the task list');
  await p.waitFor(stopped, '2', { what: 'two left in the inbox' });
  await p.goto(origin + '/console');
  await p.waitFor(() => !!document.querySelector('#tasks > [data-key="r2"]'), null, { what: 'reloaded' });
  assert.equal(await p.evaluate(() => !!document.querySelector('#tasks > [data-key="r3"], #tasks > [data-key="r1"]')), false);
  // The text that was put back may go to a PC agent as well. The card is done with then too.
  posts = [];
  await p.waitFor(s => !document.querySelector(s).disabled, again('r4'), { what: 'free for r4' });
  await p.click(again('r4'));
  await p.waitFor(() => document.getElementById('body').value === 'Start it.', null, { what: 'r4 text back' });
  await p.evaluate(() => { const rest = document.getElementById('targets-open'); if (rest.getClientRects().length) rest.click(); });
  await p.evaluate(() => document.querySelector('#targets input[value="coder"]').click());
  await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'ready for the PC agent' });
  await p.click('#submit');
  assert.equal((await sentPost(0)).op, 'send');
  await p.waitFor(() => !document.querySelector('#tasks > [data-key="r4"]') && document.getElementById('compose-asked').hidden, null, { what: 'r4 put away' });
  assert.deepEqual(p.errors, []);
  await p.close?.();

  // ----- Another worker checks what one has finished, and another one after it: one card for the owner's task, under the name of the one that did it. -----
  const DONE = 'dw' + 'f6'.repeat(12), DONE2 = 'dw' + 'f7'.repeat(12), LINE = 'MADANG-SCOPE-V1: ' + SCOPE + '\n';
  const says1 = { ...task('t2', 'Parser written. <task>'), kind: 'DONE', from: DONE, to: 'pc', replyTo: 't1' };
  const takeover = (id, from, report, o) => task(id, LINE + 'Another worker has done the task below.\n\n<task>\nWrite the parser.\nKeep it small.\n</task>\n\n<report>\n' + report + '\n</report>', { takesOver: from, ...o });
  const over = takeover('t3', 't1', 'Parser written. \u2039task>', { state: 'started' });
  const begun = () => task('t1', LINE + 'Write the parser.\nKeep it small.', { to: DONE, state: 'done' });
  const CHECKS = { worker: DONE, alias: 'high-1' }, did = o => base(DONE, 'high-1', { opId: 'op-first', ...o }), checker = o => base(KID, 'high-7', { state: 'busy', checks: CHECKS, canAdd: true, ...o });
  p = await open({ dots: [dot('dot1')], workers: [did({ checkedBy: { worker: KID, task: 't3' } }), checker()],
    messages: [{ ...begun(), takenOverBy: { task: 't3', worker: KID } }, says1, over] });
  await p.waitFor(() => !!document.querySelector('#tasks > [data-key="t1"]'), null, { what: 'the task goes on' });
  // The next task can be written for the first worker meanwhile, and is sent after the check.
  assert.deepEqual((await p.evaluate(routes)).map(r => [r[0], r[1].split(' · ').at(-1)]), [[true, L('확인이 끝나면 보낼 수 있습니다', 'You can send once the check is done')], [false, FRESH]]);
  await p.type('#body', 'Then the printer.');
  assert.equal(await p.evaluate(() => document.getElementById('submit').disabled), true, 'only sending waits');
  const row = () => [...document.querySelectorAll('#tasks > li.task')].map(li => [li.dataset.key, li.dataset.tone, li.querySelector('.task-to').textContent, li.querySelector('.task-title').textContent,
    ...['state', 'result'].map(f => li.querySelector('[data-facet="' + f + '"] dd').textContent), li.querySelector('.task-jump').textContent]);
  const TITLE = ' · Write the parser.', SO_FAR = L('지금까지 결과 보기', 'Show result so far');
  const WAITS = L('high-1 작업 끝 · 확인 작업자가 보는 중', 'high-1 is done · its result is being checked');
  assert.deepEqual(await p.evaluate(row), [['t1', 'running', 'high-1', '#t1' + TITLE, WAITS, L('지금까지 결과 #t2', 'Result so far #t2'), SO_FAR]]);
  assert.equal(await p.evaluate(text, '#tasks-summary'), L('진행 중 1', '1 running'));
  const said = id => { const a = document.querySelector('#history article[data-key="' + id + '"]'), sent = a.querySelector('.card-sent'), mark = a.querySelector('.card-mark');
    return [a.querySelector('.head-line').textContent.split(' · ').slice(0, 3).join(' · '), a.querySelector('pre').textContent, a.querySelector('footer').firstChild.data,
      sent.hidden || sent.querySelector('pre').textContent, mark.hidden || mark.textContent]; };
  const TAKEN = L('확인 작업자가 보는 중', 'Being checked'), TAKES = L('확인 작업자가 결과를 지시와 대조하고 고칩니다.', 'A worker holds the result against the task and fixes it.');
  const FIXED = L('확인 작업자가 고침', 'Corrected in the check'), SAME = L('확인 작업자: 고칠 것 없음', 'Checked: nothing to fix'), CHECKER = L('high-1의 확인 작업자', 'high-1’s checker');
  assert.deepEqual([await p.evaluate(said, 't1'), await p.evaluate(said, 't2')].map(v => [v[0].split(' · ')[0], v[2], v[3]]),
    [[L('나 → high-1', 'You → high-1'), TAKEN, true], [L('high-1 → 나', 'high-1 → You'), TAKEN, true]]);
  assert.deepEqual(await p.evaluate(said, 't3'), [L('마당 → ', 'Madang → ') + CHECKER + L(' · 확인 #t3 · 첫 지시 #t1', ' · Check #t3 · first instruction #t1'), TAKES, L('실행 중', 'Running'), over.body, true]);
  await shot(p, 'takeover');
  await shot(p, 'takeover-task', '#tasks-panel');
  for (const width of [390, 320]) {
    await p.resize(width, 800, true);
    const report = await p.evaluate(overflowReport);
    assert.ok(!report.scroll && !report.out.length, width + ': ' + JSON.stringify(report));
  }
  await p.resize(1280, 900, false);
  // It has put something right, so another new one goes on. The word at the start of its report is told in the owner's language.
  const later = takeover('t5', 't3', 'CHANGED. Fixed one case.', { state: 'started' });
  // That one has ended since: only the record still says whose result it was called to check.
  Object.assign(over, { to: DONE2, state: 'done', takenOverBy: { task: 't5', worker: KID } });
  view.names = { [DONE2]: { alias: 'high-8', dot: 'dot1', checks: CHECKS }, [KID]: { alias: 'high-7', dot: 'dot1', checks: CHECKS } };
  view.workers[0].checkedBy.task = 't5';
  view.messages.push({ ...says1, id: 't4', body: 'CHANGED. Fixed one case.', from: DONE2, replyTo: 't3' }, later);
  view.revision++;
  await p.waitFor(() => document.querySelector('#tasks > [data-key="t1"]')?.textContent.includes('#t4'), null, { what: 'the third one is at it' });
  assert.deepEqual(await p.evaluate(row), [['t1', 'running', 'high-1', '#t1' + TITLE, WAITS, L('지금까지 결과 #t4', 'Result so far #t4'), SO_FAR]]);
  assert.equal((await p.evaluate(said, 't4'))[0].split(' · ')[0], CHECKER + L(' → 나', ' → You'));
  const RIGHT = [L('확인 결과: 고친 것이 있음', 'Check: something was fixed'), L('확인 결과: 고칠 것이 없어 #t4 결과를 그대로 둠 · 돌리지 못한 검사 있음', 'Check: nothing to fix, so result #t4 stands · some checks could not run')];
  assert.deepEqual((await p.evaluate(said, 't4')).slice(1), ['Fixed one case.', TAKEN, true, RIGHT[0]]);
  assert.equal((await p.evaluate(said, 't5'))[0], L('마당 → ', 'Madang → ') + CHECKER + L(' · 확인 #t5 · 첫 지시 #t1', ' · Check #t5 · first instruction #t1'));
  // The report of the last one is the result, and the task is finished once.
  later.state = 'done';
  view.messages.push({ ...says1, id: 't6', body: 'UNCHANGED, NOT CHECKED\n\nThe parser does what the task asks.', from: KID, replyTo: 't5' });
  view.workers = [did({ canSend: true })];
  view.revision++;
  await p.waitFor(t => document.getElementById('tasks-summary').textContent === t, L('끝남 1', '1 finished'), { what: 'finished once' });
  await p.click('#tasks-more');
  // The text written meanwhile is still there, and can go now.
  assert.deepEqual(await p.evaluate(() => [document.getElementById('body').value, document.getElementById('submit').disabled]), ['Then the printer.', false]);
  assert.deepEqual((await p.evaluate(routes))[0], [true, L('high-1에게 이어서 앞 일: Write the parser. · 그 대화를 이어갑니다 · 고쳐진 결과도 함께 전합니다', 'Continue with high-1 Last task: Write the parser. · its conversation goes on · the corrected result goes along')]);
  assert.deepEqual(await p.evaluate(row), [['t1', 'closed', 'high-1', '#t1' + TITLE, L('완료 · high-1 작업 · 확인 작업자가 고침', 'Done · done by high-1 · corrected in the check'), L('결과 도착 #t4 · 확인 #t6', 'Result arrived #t4 · checked in #t6'), L('결과 보기', 'Show result')]]);
  // That one wrote only what it saw. The result it looked at is the one to read, and says so.
  assert.deepEqual([(await p.evaluate(said, 't1'))[2], (await p.evaluate(said, 't4'))[2]], [FIXED, SAME]);
  // From the card and from the result that stands: on with the same worker, and to the text box.
  await p.click('#routes input[value="new:dot1"]');
  const go = s => { const b = document.querySelector(s); return b.hidden ? null : b.textContent; }, ON = L('high-1에게 이어서', 'Continue with high-1');
  assert.deepEqual([await p.evaluate(go, '#tasks .task-go'), await p.evaluate(go, '#history [data-key="t4"] .card-go'), await p.evaluate(go, '#history [data-key="t2"] .card-go')], [ON, ON, null]);
  await p.click('#history [data-key="t4"] .card-go');
  assert.deepEqual([(await p.evaluate(picked)).startsWith(ON), await p.evaluate(() => document.activeElement.id)], [true, 'body']);
  assert.deepEqual((await p.evaluate(said, 't6')).slice(1), ['The parser does what the task asks.', '', true, RIGHT[1]]);
  await shot(p, 'takeover-done');
  // A rejection after the reviewer reported is a contradiction, not a reason to show the old result as final.
  // A first result that changed nothing: its first word is told in the owner's language too.
  view.messages = [begun(), { ...says1, body: 'UNCHANGED\n\nNothing to write.' }];
  view.workers = [];
  view.names = { [DONE]: { alias: 'high-1', dot: 'dot1' } };
  view.revision++;
  await p.waitFor(() => document.querySelector('#history article[data-key="t2"] .card-mark')?.hidden === false, null, { what: 'what the first word meant' });
  assert.deepEqual((await p.evaluate(said, 't2')).filter(x => typeof x === 'string').slice(1), ['Nothing to write.', '', L('바꾼 것 없음', 'Changed nothing')]);
  // The worker is gone: what follows goes to a new one.
  assert.equal(await p.evaluate(go, '#tasks .task-go'), L('새 작업자에게 맡기기', 'Give it to a new worker'));
  view.messages = [{ ...begun(), takenOverBy: { task: 't3', worker: KID } }, says1,
    takeover('t3', 't1', says1.body, { state: 'uncertain', dotReport: 'Start declined.', deliveryConflict: { reportId: 'c1', evidenceId: 't4', reason: 'Start declined.' } }),
    { ...says1, id: 't4', replyTo: 't3', from: KID, body: 'CHANGED. Fixed one case.' }];
  view.revision++;
  await p.waitFor(() => document.querySelector('#tasks > [data-key="t1"]')?.dataset.tone === 'attention', null, { what: 'the contradictory check' });
  assert.equal((await p.evaluate(row))[0][5], L('결과 도착 #t4', 'Result arrived #t4'));
  assert((await p.evaluate(text, '#tasks > [data-key="t1"] .task-next')).includes(L('전달 결과 충돌', 'Delivery conflict')));
  assert((await p.evaluate(text, '#history article[data-key="t3"]')).includes('Start declined.'));
  // The check never started: the result that is there is the last, and the check has no card.
  view.messages = [begun(), says1, takeover('t3', 't1', 'Parser written. \u2039task>', { to: DONE2, state: 'failed' })];
  view.revision++;
  await p.waitFor(() => document.querySelector('#tasks > [data-key="t1"]')?.dataset.tone === 'closed', null, { what: 'the first result counts' });
  assert.deepEqual((await p.evaluate(row)).map(r => [r[0], r[1], ...r.slice(4)]), [['t1', 'closed', L('완료', 'Done'), L('결과 도착 #t2', 'Result arrived #t2'), L('결과 보기', 'Show result')]]);
  assert.equal(await p.evaluate(text, '#tasks > [data-key="t1"] .task-next'), L('확인을 마치지 못해 이 결과로 끝났습니다.', 'The check did not finish, so this result is the last.'));
  await shot(p, 'takeover-alone', '#tasks-panel');
  assert.deepEqual(p.errors, []);
  await p.close?.();

  // ----- What follows a finished task (dotLook) is said before sending, with the way to the setting. A server that does not say shows nothing. -----
  const looks = () => { const n = document.getElementById('dot-config-look'); return n.hidden ? null : [n.textContent.replace(/\s+/g, ' ').trim(), document.getElementById('dot-config-look-open').getAttribute('href')]; };
  const at = L('이 PC 설정 → Dot → 완료 후 확인에서 바꿉니다. 설정 열기 ↗', 'Change it in This PC settings → Dot → Check when done. Open the setting ↗');
  for (const [dotLook, mark] of [['new', L('완료 후 확인: 켜짐. 끝나면 마당이 확인 작업자를', 'Check when done: on. When it is done, Madang calls a worker')], ['off', L('완료 후 확인: 꺼짐. 첫 결과를', 'Check when done: off. You get the first result')], [undefined, null]]) {
    p = await open({ session: APPROVER, dots: [dot('dot1', { dotLook })], workers: [base(KID, 'high-1', { canSend: true })], messages: [task('a1', 'Tidy that.')], requests: [] });
    await p.waitFor(picked, null, { what: 'a new worker of the Dot used last' });
    const said = await p.evaluate(looks);
    if (!mark) assert.equal(said, null);
    else {
      assert.ok(said[0].startsWith(mark), said[0]);
      assert.ok(said[0].endsWith(at), said[0]);
      assert.equal(said[1], 'madang://settings/dots');
    }
    if (dotLook === 'new') await shot(p, 'look', '#dot-config');
    await p.close?.();
  }

  // ----- One task may go without that second look; the next one starts with the Dot's setting again. -----
  p = await open({ session: APPROVER, dots: [dot('dot1', { dotLook: 'new' })], workers: [base(KID, 'high-1', { canSend: true })], messages: [task('a1', 'Tidy that.')], requests: [] });
  await p.waitFor(picked, null, { what: 'a new worker of the Dot used last' });
  assert.equal(await p.evaluate(() => document.getElementById('dot-as-is').hidden), false);
  await p.click('#dot-as-is input');
  assert.ok((await p.evaluate(looks))[0].startsWith(L('완료 후 확인: 이 일만 꺼짐. 첫 결과를', 'Check when done: off for this task. You get the first result')));
  await shot(p, 'as-is', '#dot-config');
  await p.type('#body', 'Only read this.');
  await p.click('#submit');
  assert.equal((await sentPost(0)).recheck, false);
  await p.waitFor(() => !document.getElementById('body').value, null, { what: 'the task is sent' });
  await p.waitFor(() => !document.getElementById('dot-config').hidden && !document.querySelector('#dot-as-is input').checked, null, { what: 'the next task with the setting of the Dot' });
  assert.deepEqual(p.errors, []);
  await p.close?.();

  // ----- A long instruction is folded, a worker's row names what it was given last, and a card says what it is asked. -----
  const lengthy = 'Go through the notes. ' + 'Every note has a date and a name. '.repeat(30) + 'END-OF-IT';
  p = await open({ dots: [dot('dot1')], requests: [], workers: [base(KID, 'high-1', { canSend: true }), base(OTHER, 'high-2', { state: 'busy', attention: 'question', attentionMessageId: 'q2', answerId: 'q2' })],
    messages: [task('l1', lengthy), { ...task('l2', 'Name the folder.'), to: OTHER, state: 'question' },
      { ...task('q2', 'Which of the two folders is meant?\nThere are two.'), kind: 'QUESTION', from: OTHER, to: 'pc', replyTo: 'l2', provenance: 'agent_report', actions: ['answer'] }] });
  await p.waitFor(() => !!document.querySelector('#tasks > [data-key="l2"]'), null, { what: 'the tasks' });
  assert.equal(await p.evaluate(text, '#tasks > [data-key="l2"] .task-detail'), L('질문 #q2 ', 'Question #q2 ') + 'Which of the two folders is meant? There are two.');
  const fold = await p.evaluate(() => { const a = [...document.querySelectorAll('#history article')].find(x => x.textContent.includes('Go through the notes'));
    const d = a.querySelector('details:not([hidden])'); return [a.querySelector('pre').textContent.length, a.querySelector('pre').textContent.endsWith('…'), d.textContent.includes('END-OF-IT'), d.open]; });
  assert.ok(fold[0] < 500 && fold[1] && fold[2] && !fold[3], JSON.stringify(fold));
  if (await p.evaluate(() => document.getElementById('targets').hidden)) await p.click('#targets-open');
  assert.ok((await p.evaluate(text, '#targets')).includes('#l1 · Go through the notes.'));
  await shot(p, 'last-task', '#targets');
  await shot(p, 'question', '#tasks-panel');
  assert.deepEqual(p.errors, []);
  await p.close?.();

  // ----- A browser that was signed in says that the sign-in has expired; a new one says nothing. -----
  signedOut = true;
  try {
    p = await openPage(browser.cdp, { locale });
    const opened = async () => { await p.goto(origin + '/console'); await p.waitFor(() => !document.getElementById('login-submit').disabled, null, { what: 'the sign-in form' }); return p.evaluate(text, '#status'); };
    await p.goto(origin + '/console');
    await p.evaluate(() => localStorage.removeItem('madang.console.in'));
    assert.equal(await opened(), '');
    await p.evaluate(() => localStorage.setItem('madang.console.in', '1'));
    assert.equal(await opened(), L('로그인이 만료됐습니다. 다시 로그인하세요.', 'Your sign-in has expired. Sign in again.'));
    await p.close?.();
  } finally { signedOut = false; }

  // ----- Nothing is said before it is known: no sign-in form while the sign-in is read, no "no room" while the rooms are. -----
  p = await openPage(browser.cdp, { locale });
  const shows = () => p.evaluate(() => ['boot', 'login', 'app'].filter(id => !document.getElementById(id).hidden).join());
  await p.goto(origin + '/console');
  await p.waitFor(() => !document.getElementById('app').hidden, null, { what: 'the console' });
  // Signed in before, and no answer: the console is being opened. After the limit of the first look the form comes, so nobody is stuck.
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `{
    const real = fetch, limit = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = ms => { if (ms !== 15000) return limit(ms); const c = new AbortController(); window.giveUp = () => c.abort(new DOMException('', 'TimeoutError')); return c.signal; };
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname.split('/').pop(), signal = init?.signal || input.signal;
      if (sessionStorage.getItem('hold') === path) await new Promise((go, no) => { window.letGo = go; signal?.addEventListener('abort', () => no(signal.reason)); });
      return real(input, init);
    };
  }` });
  const held = async path => {
    await p.evaluate(x => sessionStorage.setItem('hold', x), path);
    await p.goto(origin + '/console?' + path);
    await p.waitFor(() => !!window.letGo, null, { what: 'the held ' + path });
  };
  await held('session');
  assert.equal(await shows(), 'boot');
  await p.evaluate(() => window.letGo());
  await p.waitFor(() => !document.getElementById('app').hidden, null, { what: 'the console after the late answer' });
  assert.equal(await shows(), 'app');
  await held('session');
  await p.evaluate(() => window.giveUp());
  await p.waitFor(() => !document.getElementById('login').hidden, null, { what: 'the form when no answer comes' });
  assert.equal(await shows(), 'login');
  assert.notEqual(await p.evaluate(text, '#status'), '');
  await held('rooms');
  assert.equal(await shows(), 'app');
  await p.click('#nav-open');
  const loadingRooms = L('방을 불러오는 중…', 'Loading rooms…');
  assert.equal(await p.evaluate(text, '.nav-where-room'), loadingRooms);
  assert.equal(await p.evaluate(() => document.getElementById('rooms').selectedOptions[0].text), loadingRooms);
  await p.evaluate(() => window.letGo());
  await p.waitFor(was => { const now = document.querySelector('.nav-where-room').textContent; return now && now !== was; }, loadingRooms, { what: 'the name of the room' });
  await p.close?.();

  // ----- Somebody signs in again in another tab. What this one sends goes through all the same, and only once. -----
  p = await open({ dots: [], workers: [], messages: [], requests: [] });
  token = 'another-token';
  const other = await openPage(browser.cdp, { locale, shareWith: p });
  await other.goto(origin + '/console');
  await other.waitFor(() => !document.getElementById('app').hidden, null, { what: 'the console in the other tab' });
  await other.close();
  await p.evaluate(() => { const rest = document.getElementById('targets-open'); if (rest.getClientRects().length) rest.click(); });
  await p.evaluate(() => document.querySelector('#targets input[value="coder"]').click());
  await p.type('#body', 'Read it.');
  await p.click('#submit');
  assert.equal((await sentPost(0))?.body, 'Read it.', await p.evaluate(text, '#status'));
  assert.equal(p.requests.filter(url => url.endsWith('/actions')).length, 1);
  assert.deepEqual([...p.errors, ...other.errors], []);
  await p.close();

  // ----- Tasks whose texts open with the same words are told apart by where they part. -----
  const opening = 'Look through this whole project for defects and for things that could be better, and report each. ';
  p = await open({ dots: [dot('dot1')], workers: [base(KID, 'high-1', { canSend: true })], requests: [],
    messages: [task('s1', opening + 'Area: the server.'), task('s2', opening + 'Area: the console.'), task('s3', 'Tidy that.')] });
  await p.waitFor(() => !!document.querySelector('#tasks > [data-key="s3"]'), null, { what: 'the tasks' });
  assert.deepEqual(await Promise.all(['s1', 's2', 's3'].map(async id => (await p.evaluate(card, id)).title)),
    ['#s1 · … server.', '#s2 · … console.', '#s3 · Tidy that.']);
  assert.deepEqual(p.errors, []);
  await p.close?.();

  // ----- An instruction no PC took in time: it never ran, says so and can be sent again. -----
  p = await open({ dots: [dot('dot1')], workers: [], requests: [],
    messages: [{ ...task('e1', 'Build it.', { state: 'expired', to: 'coder' }), at: Date.now() - 864e5 }] });
  await p.waitFor(() => !!document.querySelector('#tasks > [data-key="e1"]'), null, { what: 'the expired task' });
  const late = await p.evaluate(card, 'e1');
  assert.deepEqual([late.tone, late.state, late.again], ['attention', L('만료 · 실행 안 됨', 'Expired · not run'), true]);
  assert.match(await p.evaluate(text, '#tasks > [data-key="e1"] .task-next'), new RegExp(L('시간 안에 시작하지 못해 실행되지 않았습니다', 'It did not start in time, so nothing ran')));
  await p.click(again('e1'));
  await p.waitFor(() => document.getElementById('body').value === 'Build it.' && document.querySelector('#targets input[value="coder"]').checked, null, { what: 'text and recipient back' });
  await shot(p, 'expired', '#tasks-panel');
  assert.deepEqual(p.errors, []);
  await p.close?.();
}
