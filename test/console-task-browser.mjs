// One task by itself, page sizes, older pages and starts that failed, on the work console (src/console/app.js.txt).
//   node test/console-task-browser.mjs          DOT_SHOTS=<folder> also writes screenshots
// Needs Edge or Chrome. The server is a loopback stub that pages like src/console.ts; nothing leaves loopback.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findBrowser, launchBrowser, openPage, overflowReport } from './console-browser.mjs';
import { read } from './console-source.mjs';
import { turnErrors } from '../host/providers.mjs';

const executable = findBrowser();
if (!executable) { console.log('SKIP browser part: CONSOLE_BROWSER names no browser'); process.exit(0); }
const shots = process.env.DOT_SHOTS ? resolve(process.env.DOT_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });

const JOB = 'console/tasks', [BUSY, ASKS, GONE, FULL, IDLE] = ['a1', 'b2', 'c3', 'd4', 'e5'].map(x => 'dw' + x.repeat(12));
const at = n => Date.now() - (400 - n) * 60000;
const mail = (n, kind, from, to, body, extra) => ({ id: 'm' + n, kind, from, to, body, at: at(n), replyTo: null, state: '', actions: [], ...extra });
const worker = (id, alias, extra) => ({ id, alias, dot: 'dot1', path: '/root/' + alias, model: { requested: 'gpt-6.2-astra' }, effort: { requested: 'max' },
  state: 'busy', attention: null, controlledBy: 'owner', activeOp: { kind: 'spawn', outcome: 'sent' }, opId: 'op-' + alias, canSend: false, canCheck: false, canRetire: true, route: 'direct', ...extra });
let state;
const fresh = () => ({
  revision: 1, asked: [], retired: [],
  workers: [worker(BUSY, 'max-1', { taskId: 'm10' }), worker(ASKS, 'max-2', { attention: 'question', answerId: 'm30', attentionMessageId: 'm30' }), worker(IDLE, 'max-5', { state: 'idle', activeOp: null, canSend: true })],
  messages: [
    ...Array.from({ length: 9 }, (_, i) => mail(i + 1, 'NOTE', 'pc', 'room', 'Early note ' + (i + 1))),
    mail(10, 'INSTRUCTION', 'pc', BUSY, 'Compare the document with the code.', { state: 'started', actions: ['withdraw'] }),
    mail(11, 'REPORT', BUSY, 'pc', 'First part compared.', { replyTo: 'm10' }),
    ...Array.from({ length: 9 }, (_, i) => mail(i + 12, 'NOTE', 'pc', 'room', 'Note ' + (i + 12))),
    mail(21, 'REPORT', BUSY, 'pc', 'Interim result: 21 facts hold.', { replyTo: 'm10' }),
    mail(22, 'INSTRUCTION', 'pc', ASKS, 'Rewrite the row.', { state: 'question' }),
    mail(30, 'BLOCKED', ASKS, 'pc', 'May I leave out the row about security limits?\nThe rest is done.', { replyTo: 'm22', state: 'question', actions: ['answer'] }),
    mail(31, 'INSTRUCTION', 'pc', GONE, 'Old task of an ended worker.', { state: 'done' }),
    mail(32, 'DONE', GONE, 'pc', 'Done long ago.', { replyTo: 'm31' }),
    mail(33, 'INSTRUCTION', 'pc', FULL, 'One worker too many.', { state: 'rejected', dotReport: 'Agent thread limit reached.' }),
    ...Array.from({ length: 60 }, (_, i) => mail(i + 34, 'NOTE', 'pc', 'room', 'Later note ' + (i + 34)))
  ]
});
const names = { [GONE]: { alias: 'max-3', dot: 'dot1' }, [FULL]: { alias: 'max-4', dot: 'dot1' } };
const number = m => Number(m.id.slice(1)), TASKS = [['m10', 'm11', 'm21'], ['m22', 'm30'], ['m31', 'm32'], ['m33']];
const page = (size, before = Infinity) => {
  const all = state.messages.filter(m => number(m) < before);
  return { messages: all.slice(-size), more: all.length > size, previous: all.at(-size - 1)?.id };
};
// Work under way and what waits for the owner stay in every answer, however far back.
const stays = m => ['queued', 'started', 'question'].includes(m.state) || m.actions.some(a => a === 'answer' || a === 'accept') ||
  state.messages.some(n => n.replyTo === m.id && n.actions.includes('accept'));
const snapshot = q => {
  const size = Number(q.get('limit')), { messages, more, previous } = page(size), oldest = messages[0].id;
  const add = new Set(['m21', 'm33', ...TASKS.find(t => t.includes(q.get('task'))) || []]);
  const extra = state.messages.filter(m => (add.has(m.id) || stays(m)) && !messages.includes(m));
  return { job: JOB, revision: state.revision, hostId: 'desk', projectId: 'p1', messages: [...extra, ...messages], more, oldest, previous, names, dotRequests: [], dotTeams: [],
    targets: [{ id: 'dot1', kind: 'dot', providerId: null, host: 'Dot', online: true, disabled: false, role: 'workers', dotConnected: true,
      dotWork: { available: true, reason: null, open: state.workers.length, busy: 2, ...(state.others && { others: state.others }) } }],
    dotWorkerOptions: { models: ['gpt-6.2-astra'], defaultModel: 'gpt-6.2-astra', efforts: ['max'], defaultEffort: 'max' },
    participants: { engagedIds: [], dotWorkers: state.workers, agents: [] }, permission: 'access',
    approvals: state.approvals || [] };
};
const api = (path, q, body) => {
  if (path === 'session') return { csrf: 'csrf-token', trustEnabled: false };
  if (path === 'rooms') return { rooms: [{ job: JOB, hostId: 'desk', projectId: 'p1', questions: state.answered ? [] : [{ id: 'm30', from: ASKS, body: 'May I leave out the row?' }],
    stoppedRequests: state.messages.filter(m => m.state === 'rejected').map(m => m.id) }] };
  if (path === 'room') { state.asked.push(q.toString()); return snapshot(q); }
  if (path === 'room-older') {
    state.asked.push('older?' + q);
    const ids = q.get('ids')?.split(',');
    return ids ? { messages: state.messages.filter(m => ids.includes(m.id)) } : { ...page(Number(q.get('limit')), Number(q.get('before').slice(1))), names };
  }
  if (path === 'hosts') return { ok: true, presets: [], hosts: [{ hostId: 'desk', name: 'Desk PC', online: true, permission: 'access', projects: [{ id: 'p1', name: 'Proj' }], providers: [] }] };
  if (path !== 'dot-worker' || body?.op !== 'retire') return null;
  state.retired.push(body.worker);
  state.workers = state.workers.filter(w => w.id !== body.worker);
  state.revision++;
  return { ok: true, op: 'retire', request: body.request, worker: { id: body.worker }, ended: [body.worker], next: 'none' };
};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1'), { pathname } = url;
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  if (/^\/console\/?$/.test(pathname)) return send(200, 'text/html', read('index.html.txt'));
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(pathname);
  if (asset) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(asset[1] + '.' + asset[2] + '.txt'));
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    const out = pathname.startsWith('/console/api/') && api(pathname.slice(13), url.searchParams, raw ? JSON.parse(raw) : null);
    send(out ? 200 : 404, 'application/json', JSON.stringify(out || { error: 'not_found' }));
  });
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await launchBrowser(executable);
const shown = () => [...document.querySelectorAll('#history > article')].map(a => a.dataset.key);
const card = key => { const li = document.querySelector(`#tasks li[data-key="${key}"]`); return li && { tone: li.dataset.tone, text: li.innerText, title: li.querySelector('.task-to').textContent }; };
try {
  for (const lang of ['ko-KR', 'en-US']) {
    state = fresh();
    const en = lang === 'en-US', L = (ko, x) => en ? x : ko;
    const p = await openPage(browser.cdp, { locale: lang });
    const shot = async name => { if (shots) { await new Promise(r => setTimeout(r, 300)); writeFileSync(join(shots, `task-${name}-${en ? 'en' : 'ko'}.png`), await p.screenshot()); } };
    const wait = (test, arg, what) => p.waitFor(test, arg, { what });
    await p.goto(origin + '/console');
    await wait(() => document.querySelectorAll('#history > article').length > 5, null, 'room open');

    // The newest 20, and what still matters from further back. Ended workers keep their names.
    let keys = await p.evaluate(shown);
    assert.equal(keys.length, 25);
    assert.deepEqual([keys[0], keys[19], keys.slice(20)], ['m93', 'm74', ['m33', 'm30', 'm22', 'm21', 'm10']]);
    assert.ok(state.asked[0].includes('limit=20'));
    await shot('room');

    // A start that ChatGPT refused is a card that says why; it can be put away.
    const full = await p.evaluate(card, 'm33');
    assert.equal(full.tone, 'attention');
    assert.ok(full.title.includes('max-4'), full.title);
    assert.match(full.text, en ? /Could not start[\s\S]*Agent thread limit reached\.[\s\S]*ChatGPT took no more workers for this Dot/ : /시작하지 못했습니다[\s\S]*Agent thread limit reached\.[\s\S]*ChatGPT가 이 Dot의 작업자를 더 받지 않았습니다/);

    // The interim report on the card opens the task by itself, at that report. Back returns to the same place.
    const press = '#tasks li[data-key="m10"] .fact-open';
    assert.equal(await p.evaluate(s => document.querySelector(s).textContent, press), L('중간 보고 #m21', 'Interim report #m21'));
    await p.click(press);
    await wait(() => document.querySelectorAll('#history > article').length === 3, null, 'the whole task');
    assert.deepEqual(await p.evaluate(shown), ['m21', 'm11', 'm10']);
    assert.deepEqual(await p.evaluate(() => [location.hash.split('/').at(-1), document.activeElement.dataset.key, document.getElementById('task-view-title').textContent, document.querySelectorAll('#tasks li').length,
      document.getElementById('history-size').closest('label').offsetWidth]), ['m21', 'm21', L('작업 #m10', 'Task #m10'), 1, 0]);
    assert.ok(state.asked.at(-1).includes('task=m21'));
    await shot('one');
    await p.evaluate(() => window.history.back());
    await wait(() => document.getElementById('task-view').hidden && document.querySelectorAll('#history > article').length === 25, null, 'back in the room');
    assert.equal(await p.evaluate(() => document.activeElement.closest('#tasks li')?.dataset.key), 'm10', 'the focus is on the card again');

    // A question in the Inbox opens its task, with the question over the box as well.
    await p.click('#questions button');
    await wait(() => !document.getElementById('compose-asked').hidden, null, 'question over the box');
    assert.match(await p.evaluate(() => document.getElementById('compose-asked').textContent), /May I leave out the row about security limits\?/);
    assert.deepEqual(await p.evaluate(shown), ['m30', 'm22']);
    await shot('question');
    await p.click('#cancel');
    await p.click('#task-view-back');
    await wait(() => document.getElementById('task-view').hidden, null, 'back by the button');

    // The address of a task opens it again, also after a reload.
    await p.goto(origin + '/console?again#/room/' + encodeURIComponent(JOB) + '/m32');
    await wait(() => document.querySelectorAll('#history > article').length === 2 && document.activeElement?.dataset.key === 'm32', null, 'a task by its address');
    await p.click('#task-view-back');
    await wait(() => document.querySelectorAll('#history > article').length === 25, null, 'the room');

    // Older pages: asked for once each, joined without a gap, and never asked for again.
    for (const n of [54, 34, 14, 1]) {
      await p.click('.history-end-next');
      await wait(k => !!document.querySelector(`#history > article[data-key="m${k}"]`) && !document.querySelector('.history-end-next').disabled, n, 'older down to ' + n);
    }
    keys = (await p.evaluate(shown)).map(k => Number(k.slice(1)));
    assert.deepEqual(keys, state.messages.map(number).reverse());
    assert.deepEqual(await p.evaluate(() => [document.querySelector('.history-end-next').hidden, document.getElementById('history-end').innerText.trim().split('\n')[0]]), [true, L('방의 첫 기록', 'Start of the room')]);
    assert.equal(state.asked.filter(a => a.startsWith('older')).length, 4);
    // A start that waits for a place is neither a failure nor silent, and says when it is tried again.
    const again = new Date(Date.now() + 6e5).toISOString();
    Object.assign(state.workers[0], { state: 'spawning', activeOp: { kind: 'spawn', outcome: 'queued' }, waitsForSeat: { reason: 'Agent thread limit reached.', nextTryAt: again, until: again } });
    state.revision++;
    await p.click('#refresh');
    await wait(want => document.querySelector('#tasks li[data-key="m10"]').innerText.includes(want), L('빈자리를 기다림', 'Waits for a free place'), 'waiting');
    const waiting = await p.evaluate(card, 'm10');
    assert.notEqual(waiting.tone, 'attention');
    assert.match(waiting.text, en ? /starts by itself when another worker ends/ : /다른 작업자가 끝나면 자동으로 시작합니다/);
    assert.ok((await p.evaluate(() => document.getElementById('target-groups')?.textContent || document.body.textContent)).includes(L('빈자리를 기다림 · 늦어도', 'Waits for a free place · tries again by')));
    // Who has the places while fewer than six workers are known: by the Dot's own list where there is a fresh one, and only what applies.
    const reasons = async (others, what) => {
      state.others = others;
      state.revision++;
      await p.click('#refresh');
      await wait(want => document.querySelector('#tasks li[data-key="m10"]').innerText.includes(want), what, what);
      return (await p.evaluate(card, 'm10')).text;
    };
    const UNKNOWN = L('마당이 모르는 에이전트가 자리를 쓰고 있을 수 있습니다.', 'An agent that Madang does not know of may have a place.');
    await reasons({}, UNKNOWN);
    const known = await reasons({ at: new Date().toISOString(), of: [{ worker: 'dw' + 'e7'.repeat(12), alias: 'ultra-1', running: 2 }], ended: 0, outside: 1, elsewhere: 3 }, L('마당 밖 에이전트 1명이 자리를 쓰고 있습니다.', 'An agent outside Madang has a place.'));
    for (const said of [L('ultra-1의 서브에이전트 2명이 자리를 쓰고 있습니다.', '2 subagents of ultra-1 have a place.'), L('다른 방의 서브에이전트 3명이 자리를 쓰고 있습니다.', '3 subagents in other rooms have a place.')]) assert.ok(known.includes(said), known);
    assert.ok(!known.includes(UNKNOWN) && !known.includes(L('끝낸 작업자', 'ended')), known);
    state.others = undefined;
    await p.evaluate(() => document.querySelector('#tasks li[data-key="m10"]').scrollIntoView({ block: 'center' }));
    await shot('waiting');
    state.workers[0] = fresh().workers[0];
    state.messages.push(mail(94, 'NOTE', 'pc', 'room', 'New note'));
    state.revision++;
    await p.click('#refresh');
    await wait(() => document.querySelector('#history > article').dataset.key === 'm94', null, 'a new message');
    assert.equal((await p.evaluate(shown)).length, state.messages.length, 'nothing dropped out between the pages');
    assert.equal(state.asked.filter(a => a.startsWith('older')).length, 4);
    // An old finished task has no buttons of its own here, only the way to it.
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#history > article[data-key="m32"] footer button')].map(b => b.dataset.action)), ['open']);

    // The size is the reader's and is remembered.
    await p.evaluate(() => { const s = document.getElementById('history-size'); s.value = '50'; s.dispatchEvent(new Event('change')); });
    await wait(() => document.querySelectorAll('#history > article').length === 55, null, '50 and the five from further back');
    await p.goto(origin + '/console?more');
    await wait(() => document.querySelectorAll('#history > article').length === 55, null, 'remembered');

    // The idle workers of this room end with one press, by name; busy ones and those with a question stay.
    assert.equal(await p.evaluate(() => document.querySelector('.target-group-meta').textContent), L('열린 작업자 3명 · 작업 중 2 · 대기 1', '3 open · working 2 · idle 1'));
    await p.evaluate(() => { const c = document.getElementById('targets-open'); if (c.offsetWidth && c.getAttribute('aria-expanded') === 'false') c.click(); });
    await p.click('.target-idle');
    await wait(() => document.getElementById('app-confirm').open, null, 'asked first');
    assert.equal(await p.evaluate(() => document.getElementById('app-confirm-quote').textContent), 'max-5');
    await p.click('#app-confirm-ok');
    await wait(() => !document.querySelector('.target-idle:not([hidden])'), null, 'ended');
    assert.deepEqual(state.retired, [IDLE]);

    // The permission panel keeps its place below the message box, whether approvals wait or not.
    const order = () => { const y = id => document.getElementById(id).getBoundingClientRect().top; return y('permissions') > y('compose'); };
    assert.equal(await p.evaluate(order), true);
    for (const width of [390, 1280]) {
      await p.resize(width, 900, width < 500);
      await p.click('#tasks li[data-key="m10"] .fact-open');
      await wait(() => !document.getElementById('task-view').hidden, null, 'task at ' + width);
      assert.deepEqual((await p.evaluate(overflowReport)).out, [], 'no overflow at ' + width);
      await shot('one-' + width);
      await p.click('#task-view-back');
      await wait(() => document.getElementById('task-view').hidden, null, 'room at ' + width);
      assert.equal(await p.evaluate(order), true);
    }
    // What the PC itself writes about a task is in the language of the page, also above what the agent said. The owner's own text stays as it is.
    const DENIED = 'Operation not executed (denied).', LIMIT = turnErrors.rate_limit.split('\n');
    const denied = L('승인이 거부되어 실행하지 않았습니다.', DENIED);
    state.messages.push(mail(95, 'INSTRUCTION', 'pc', 'work', 'Tidy the docs.', { state: 'started', progress: 'Claude Code 추론 중' }), mail(96, 'NOTE', 'pc', 'room', DENIED),
      mail(97, 'BLOCKED', 'work', 'pc', DENIED + '\nThree links are dead.\n', { replyTo: 'm95' }), mail(98, 'BLOCKED', 'work', 'pc', DENIED + '\n' + turnErrors.rate_limit, { replyTo: 'm95' }));
    state.revision++;
    await p.click('#refresh');
    await wait(() => document.querySelector('#history > article').dataset.key === 'm98', null, 'what the PC says');
    const said = key => p.evaluate(k => document.querySelector(`#history > article[data-key="${k}"] pre`).textContent, key);
    assert.deepEqual([await said('m96'), await said('m97'), await said('m98')], [DENIED, denied + '\nThree links are dead.\n', denied + '\n' + LIMIT[en ? 1 : 0]]);
    assert.equal(await p.evaluate(() => document.querySelector('#history > article[data-key="m95"] .run-progress').textContent), L('진행 · Claude Code 추론 중', 'Progress · Claude Code is thinking'));
    assert.equal(await p.evaluate(text => window.madangParts(text), DENIED), denied, 'the full history shows the same');
    // Put away, the failed start is among the finished ones.
    await p.evaluate(() => [...document.querySelectorAll('#tasks li[data-key="m33"] button')].find(b => /치우기|Put away/.test(b.textContent)).click());
    await wait(() => !document.querySelector('#tasks li[data-key="m33"]'), null, 'put away');

    // More comes than one answer holds while an older message is being read: that card stays where it is, all that was loaded stays, and what
    // lies between is loaded where it is missing.
    await p.evaluate(() => localStorage.setItem('madang.console.page', '20'));
    const begin = async (messages, count) => {
      Object.assign(state = fresh(), messages && { messages });
      await p.goto(origin + '/console?' + Math.random());
      await wait(n => document.querySelectorAll('#history > article').length === n, count, 'a new page with ' + count);
    };
    // Pressed in place: a click here first brings the button to the middle, and it stands in the bar that never scrolls.
    const press1 = selector => p.evaluate(s => document.querySelector(s).click(), selector);
    const refresh = async () => {
      state.revision++;
      await press1('#refresh');
      await wait(k => document.querySelector('#history > article').dataset.key === k, state.messages.at(-1).id, 'refreshed');
    };
    const come = (n, special = {}) => { for (let i = 0; i < n; i++) { const next = number(state.messages.at(-1)) + 1; state.messages.push(mail(next, 'REPORT', BUSY, 'pc', 'New ' + next, special[i])); } return refresh(); };
    const top = key => p.evaluate(k => Math.round(document.querySelector(`#history > article[data-key="${k}"]`)?.getBoundingClientRect().top ?? -1), key);
    const gaps = () => p.evaluate(() => [...document.querySelectorAll('.history-gap')].map(g => [g.previousElementSibling.dataset.key, g.nextElementSibling.dataset.key]));
    const fill = async () => {
      const before = await p.evaluate(shown), above = (await gaps())[0][0];
      const kept = await p.evaluate(k => { document.querySelector(`#history > article[data-key="${k}"]`).scrollIntoView({ block: 'center' }); return document.querySelector(`#history > article[data-key="${k}"]`).getBoundingClientRect().top; }, above);
      await press1('.history-gap button');
      await wait(n => document.querySelectorAll('#history > article').length > n, before.length, 'the messages in between');
      near(await top(above), kept, 'they come below the card above them');
    };
    await p.resize(en ? 390 : 1280, 900, en);
    await begin(null, 25);
    for (const n of [54, 34]) {
      await p.click('.history-end-next');
      await wait(k => !!document.querySelector(`#history > article[data-key="m${k}"]`) && !document.querySelector('.history-end-next').disabled, n, 'older down to ' + n);
    }
    await p.evaluate(() => window.scrollBy(0, document.querySelector('#history > article[data-key="m50"]').getBoundingClientRect().top - 300));
    const held = await top('m50');
    let cards = 65;
    const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 2, `${what}: ${a}, not ${b}`);
    const still = async what => { near(await top('m50'), held, what); assert.equal((await p.evaluate(shown)).length, cards, what); };
    await come(20);
    cards += 20;
    await still('20 fit');
    assert.deepEqual(await gaps(), []);
    await come(21);
    cards += 20;
    await still('21 do not');
    assert.deepEqual(await gaps(), [['m115', 'm113']]);
    // One of these waits for an answer and is in every answer of the server.
    await come(41, { 4: { kind: 'QUESTION', actions: ['answer'] } });
    cards += 21;
    await still('nor do 41');
    assert.deepEqual(await gaps(), [['m156', 'm139'], ['m115', 'm113']]);
    await come(1);
    cards++;
    await still('one more');
    await p.evaluate(() => document.querySelector('.history-gap').scrollIntoView({ block: 'center' }));
    await shot('gap');
    await fill();
    assert.deepEqual(await gaps(), [['m136', 'm134'], ['m115', 'm113']], 'a page of it');
    await fill();
    assert.deepEqual(await gaps(), [['m115', 'm113']], 'and the rest');
    await fill();
    assert.deepEqual(await gaps(), []);
    keys = (await p.evaluate(shown)).map(k => Number(k.slice(1)));
    assert.deepEqual(keys.filter(k => k > 33), state.messages.map(number).filter(k => k > 33).reverse(), 'nothing is missing or twice');
    assert.equal(await p.evaluate(() => document.querySelector('.history-end-next').hidden), false, 'and older ones still follow');
    // One burst after another, filled later.
    await come(65);
    await come(30);
    assert.deepEqual(await gaps(), [['m252', 'm241'], ['m222', 'm176']]);
    for (let i = 0; i < 4; i++) await fill();
    assert.deepEqual(await gaps(), []);
    keys = (await p.evaluate(shown)).map(k => Number(k.slice(1)));
    assert.deepEqual(keys.filter(k => k > 33), state.messages.map(number).filter(k => k > 33).reverse());

    // Another tab took back an instruction that this page shows from further back: its card and the list of tasks say so.
    const said1 = key => p.evaluate(k => document.querySelector(`#history > article[data-key="${k}"] footer`).firstChild.data, key);
    for (const notes of [17, 18, 19]) {
      await begin([mail(1, 'INSTRUCTION', 'pc', 'work', 'One', { state: 'queued', actions: ['withdraw'] }), mail(2, 'INSTRUCTION', 'pc', 'work', 'Two', { state: 'queued', actions: ['withdraw'] }),
        ...Array.from({ length: notes }, (_, i) => mail(i + 3, 'NOTE', 'pc', 'room', 'Note ' + i))], notes + 2);
      if (notes === 19) await p.click('.history-end-next');
      await p.evaluate(() => document.querySelector('#history > article[data-key="m1"]').scrollIntoView({ block: 'center' }));
      assert.deepEqual([await said1('m1'), await p.evaluate(() => [...document.querySelectorAll('#tasks li')].map(x => x.dataset.key))], [L('전달 대기', 'Queued'), ['m2', 'm1']]);
      Object.assign(state.messages[0], { state: 'withdrawn', actions: [] });
      state.messages.push(mail(notes + 3, 'NOTICE', 'pc', 'work', 'Withdrawn.', { replyTo: 'm1' }));
      await refresh();
      assert.deepEqual([await said1('m1'), await p.evaluate(() => [...document.querySelectorAll('#tasks li')].map(x => x.dataset.key))], [L('철회됨', 'Withdrawn'), ['m2']], notes + ' notes');
      state.messages.push(mail(notes + 4, 'NOTE', 'pc', 'room', 'Later'));
      await refresh();
      assert.deepEqual(state.asked.filter(a => a.includes('ids=')), notes === 17 ? [] : ['older?job=' + encodeURIComponent(JOB) + '&ids=m1'], 'asked for once, when it could have changed');
    }
    // So does an answer that has been acted on meanwhile.
    await begin([mail(1, 'QUESTION', 'work', 'pc', 'Which?', { state: 'answered' }), mail(2, 'ANSWER', 'pc', 'work', 'A.', { state: 'queued', replyTo: 'm1' }), ...Array.from({ length: 18 }, (_, i) => mail(i + 3, 'NOTE', 'pc', 'room', 'Note ' + i))], 20);
    await p.evaluate(() => document.querySelector('#history > article[data-key="m2"]').scrollIntoView({ block: 'center' }));
    assert.equal(await said1('m2'), L('전달 대기', 'Queued'));
    state.messages[1].state = 'done';
    state.messages.push(mail(21, 'DONE', 'work', 'pc', 'Done.', { replyTo: 'm2' }), mail(22, 'NOTE', 'pc', 'room', 'Later'));
    await refresh();
    assert.equal(await said1('m2'), L('완료', 'Done'));
    // So does a result that was accepted there, with its instruction.
    await begin([mail(1, 'INSTRUCTION', 'pc', 'work', 'One', { state: 'done' }), mail(2, 'DONE', 'work', 'pc', 'Done.', { replyTo: 'm1', actions: ['accept'] }), ...Array.from({ length: 19 }, (_, i) => mail(i + 3, 'NOTE', 'pc', 'room', 'Note ' + i))], 21);
    await p.click('.history-end-next');
    for (const m of state.messages.slice(0, 2)) Object.assign(m, { state: 'accepted', actions: [] });
    state.messages.push(mail(22, 'NOTE', 'pc', 'room', 'Later'));
    await refresh();
    assert.deepEqual([await said1('m1'), await said1('m2')], [L('수락됨', 'Accepted'), L('수락됨', 'Accepted')]);

    // Two tabs put away one failed start each: both show it at once, and a third one opened later has neither.
    await begin(['c3', 'd4', 'e5'].map((x, i) => mail(i + 1, 'INSTRUCTION', 'pc', 'dw' + x.repeat(12), 'Task ' + i, { state: 'rejected' })), 3);
    state.answered = true;
    const tab = async () => { const q = await openPage(browser.cdp, { locale: lang, shareWith: p }); await q.goto(origin + '/console'); return q; };
    const waiting1 = (q, n) => q.waitFor(n => document.getElementById('inbox-toggle').dataset.count === n && [...document.querySelectorAll('#tasks li')].length === Number(n), String(n), { what: n + ' left' });
    const away = (q, key) => q.evaluate(k => [...document.querySelectorAll(`#tasks li[data-key="${k}"] button`)].find(b => /치우기|Put away/.test(b.textContent)).click(), key);
    await refresh();
    const other = await tab();
    await waiting1(p, 3);
    await waiting1(other, 3);
    await away(p, 'm1');
    await waiting1(p, 2);
    await waiting1(other, 2);
    await away(other, 'm2');
    await waiting1(other, 1);
    await waiting1(p, 1);
    const third = await tab();
    await waiting1(third, 1);
    assert.deepEqual([p, other, third].flatMap(q => q.errors), []);
    await other.close();
    await third.close();
    await p.close();
    console.log('ok ' + lang);
  }
  console.log('PASS console: one task, pages and failed starts');
} finally {
  await browser.close();
  server.close();
}
