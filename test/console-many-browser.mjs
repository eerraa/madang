// A room where many workers are at work, on the work console (src/console/app): how little a task's card repeats and how much room it takes,
// who takes part, by Dot, long instructions that are folded in the history, the record of one participant by itself, and the bar of a phone
// while reading.
//   node test/console-many-browser.mjs          DOT_SHOTS=<folder> also writes screenshots
// Without a browser it is skipped. The server is a loopback stub with fixed snapshots; nothing leaves loopback.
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

const JOB = 'many/main', NEXT_ROOM = 'many/next';
const NAMES = ['alpha', 'beta', 'gamma', 'delta', 'kappa', 'lambda', 'omega'], idOf = name => 'dw' + String(NAMES.indexOf(name) + 10).repeat(12);
const TITLES = {
  ko: ['할 일 앱을 휴대폰에서도 쓰기 좋게 고친다', '분기 보고서의 숫자를 맞춘다', '백업이 끊긴 뒤 이어서 하게 한다', '검색 결과의 순서를 바로잡는다', '사진 도구를 빠르게 한다', '메모 앱에 판 기록을 더한다', '계산기의 틀린 반올림을 찾아 고친다'],
  en: ['Make the to-do app work well on a phone', 'Get the numbers of the quarterly report right', 'Let a backup go on after it was cut off', 'Put the search results in the right order', 'Make the photo tool fast', 'Add a history to the notes app', 'Find and repair the wrong rounding of the calculator']
};
const REST = '\n\nGo on from what is there. Whoever uses it for the first time must need no explanation.\n\n## Where and how\n' +
  Array.from({ length: 9 }, (_, i) => `- Rule ${i + 1}: write down what you did, then go on with the next step until all of it is done.`).join('\n') + '\n\n## At the end\n- Say what could not be done. LAST-LINE';
const TELLS = 'The cause was a list that was drawn three times. '.repeat(24).trim() + '\nAll of this is read. END-OF-RESULT';
const at = Date.now() - 3600000;
const mail = (n, kind, from, to, body, extra) => ({ id: 'm' + n, kind, from, to, body, at: at + n * 1000, replyTo: null, state: '', actions: [], ...extra });
const task = (n, name, title, extra) => mail(n, 'INSTRUCTION', 'pc', idOf(name),
  'MADANG-SCOPE-V1: Purpose: ' + (extra?.purpose || title) + '. Material: D:/work/' + name + '. Report in Madang, then end.\n# ' + title + REST, { state: 'started', ...extra });
const worker = (name, dot, extra) => ({ id: idOf(name), alias: name, dot, path: '/root/' + name, model: { requested: 'gpt-6.2-astra' }, effort: { requested: 'max' }, state: 'busy', attention: null, attentionMessageId: null,
  lastContactAt: at, controlledBy: 'lead', activeOp: null, answerId: null, opId: 'op-' + name, canSend: false, canCheck: true, canRetire: true, ...extra });
const dot = id => ({ id, kind: 'dot', providerId: null, host: 'Dot', online: true, disabled: false, role: 'workers', dotConnected: true, dotWork: { available: true, reason: null, open: 4, busy: 3 } });

let view, asked = [];
function roomOf(en) {
  const [a, b, c, d, e, f, g] = TITLES[en ? 'en' : 'ko'];
  return {
    revision: 1,
    // What there is further back, a page at a time: nothing of omega, and two of kappa.
    older: Array.from({ length: 20 }, (_, i) => mail(81 + i, 'NOTE', i % 10 ? 'pc' : idOf('kappa'), 'room', 'Earlier note ' + (81 + i))),
    workers: [worker('alpha', 'dot1', { state: 'idle', canSend: true }), worker('beta', 'dot1', { attention: 'question', attentionMessageId: 'm115', answerId: 'm115' }),
      worker('gamma', 'dot1', { model: { requested: 'gpt-6.2-sol' } }), worker('delta', 'dot1'), worker('kappa', 'dot2'), worker('lambda', 'dot2'), worker('omega', 'dot2', { controlledBy: 'owner' })],
    messages: [task(101, 'alpha', a, { state: 'done' }), task(102, 'beta', b, { state: 'question' }), task(103, 'gamma', c), task(104, 'delta', d), task(105, 'kappa', e), task(106, 'lambda', f),
      task(107, 'omega', g, { purpose: 'Look at the money parser only' }),
      ...NAMES.map((name, i) => mail(108 + i, 'REPORT', idOf(name), 'pc', name + ' has begun. ' + 'It reads the files first. '.repeat(12) + 'END-OF-REPORT', { replyTo: 'm' + (101 + i) })),
      mail(115, 'QUESTION', idOf('beta'), 'pc', 'Is the tax part of the price?\nBoth are in the table.', { replyTo: 'm102', actions: ['answer'] }),
      mail(116, 'DONE', idOf('alpha'), 'pc', TELLS, { replyTo: 'm101' })]
  };
}
const snapshot = job => ({ job, revision: view.revision, hostId: 'desk', projectId: 'p1', dotRequests: [], dotTeams: [], targets: [dot('dot1'), dot('dot2')], messages: job === JOB ? view.messages : [mail(1, 'NOTE', 'pc', 'room', 'The other room.')],
  ...(job === JOB && { more: true, oldest: 'm101' }), dotWorkerOptions: { models: ['gpt-6.2-astra'], defaultModel: 'gpt-6.2-astra', efforts: ['max'], defaultEffort: 'max' },
  participants: { engagedIds: [], dotWorkers: job === JOB ? view.workers : [], agents: [] }, permission: 'full', approvals: [] });
const api = (path, q) => path === 'session' ? { csrf: 'csrf-token', trustEnabled: true, access: 'approve' }
  : path === 'rooms' ? { rooms: [JOB, NEXT_ROOM].map(job => ({ job, hostId: 'desk', projectId: 'p1', roomName: job === JOB ? null : 'Next', questions: [] })) }
  : path === 'room' ? snapshot(q.get('job'))
  : path === 'room-older' ? { messages: view.older, more: false, names: {} }
  : path === 'hosts' ? { ok: true, presets: [], hosts: [{ hostId: 'desk', name: 'Desk PC', online: true, permission: 'full', projects: [{ id: 'p1', name: 'Proj' }], providers: [] }] } : null;
const server = createServer((req, res) => {
  const { pathname, search, searchParams } = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  if (/^\/console\/?$/.test(pathname)) return send(200, 'text/html', read('index.html.txt'));
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(pathname);
  if (asset) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(asset[1] + '.' + asset[2] + '.txt'));
  if (pathname.startsWith('/console/api/')) asked.push(pathname.slice(13) + search);
  req.resume().on('end', () => {
    const out = pathname.startsWith('/console/api/') && api(pathname.slice(13), searchParams);
    send(out ? 200 : 404, 'application/json', JSON.stringify(out || { error: 'not_found' }));
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await launchBrowser(executable);
try {
  // One after the other: both are served from the same view.
  await run('ko-KR', false);
  await run('en-US', true);
  console.log('PASS console: a room with many workers');
} catch (error) {
  console.error(error);
  throw error;
} finally {
  await browser.close();
  server.close();
}

async function run(locale, en) {
  const L = (ko, english) => en ? english : ko, titles = TITLES[en ? 'en' : 'ko'];
  view = roomOf(en);
  const p = await openPage(browser.cdp, { locale });
  const open = async () => {
    await p.goto(origin + '/console');
    await p.waitFor(() => !document.getElementById('app').hidden && !!document.querySelector('#tasks > [data-key="m107"]'), null, { what: 'console opens' });
  };
  // The page reads on its own as well; this makes it read now, without a press that would move the focus.
  const poll = async (what, test, arg) => {
    view.revision++;
    await p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await p.waitFor(test, arg, { what });
  };
  const shot = async (name, at) => {
    if (!shots) return;
    if (at) await p.evaluate(s => document.querySelector(s).scrollIntoView({ behavior: 'instant', block: 'start' }), at);
    await new Promise(r => setTimeout(r, 200));
    writeFileSync(join(shots, `many-${name}-${en ? 'en' : 'ko'}.png`), await p.screenshot());
  };
  await open();

  // ----- A card says each thing once, in a few lines, and what waits for the owner stands first. -----
  const card = id => {
    const li = document.querySelector('#tasks > [data-key="' + id + '"]'), seen = [...li.querySelectorAll('.task-facts dd')];
    return { title: li.querySelector('.task-title').textContent, scope: li.querySelector('.task-scope > summary').textContent, open: li.querySelector('.task-scope').open,
      whole: li.querySelector('.task-scope > p').textContent, rows: new Set(seen.map(x => Math.round(x.getBoundingClientRect().top))).size, height: li.offsetHeight, text: li.innerText };
  };
  for (const n of [4, 5, 6, 7]) {
    const it = await p.evaluate(card, 'm10' + n), title = titles[n - 1];
    assert.equal(it.title, '#m10' + n + ' · ' + title, 'its first line, without the mark of a heading and without quotes');
    assert.equal(it.text.split(title).length, 2, 'said once: ' + it.text);
    // The purpose of the last one is another than its title, so it stands there too.
    assert.equal(it.scope, L('작업 범위', 'Task scope') + (n === 7 ? ': Look at the money parser only' : ''));
    assert.ok(!it.open && it.whole.startsWith('Purpose: '), 'the whole scope is one press away');
    assert.equal(it.rows, 1, 'what is known of it stands in one line');
    assert.ok(it.height <= 80, 'm10' + n + ' takes ' + it.height + 'px');
  }
  assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#tasks > li')].map(li => li.dataset.key + ' ' + li.dataset.tone)),
    ['m102 attention', 'm107 running', 'm106 running', 'm105 running', 'm104 running', 'm103 running']);
  assert.ok((await p.evaluate(card, 'm102')).text.includes('Is the tax part of the price? Both are in the table.'), 'the question can be read on the card');
  await shot('tasks');

  // ----- Who takes part, by Dot. What a whole group has in common is said once, above it; a row says only what is its own. -----
  await p.click('#participants > summary');
  await p.waitFor(() => document.getElementById('participants').open, null, { what: 'participants open' });
  const EFFORT = L('요청 추론 max', 'Requested effort max'), LEAD = L('리드 관리', 'Managed by lead');
  const MODEL = L('gpt-6.2-astra · 요청한 값(실제는 미확인)', 'gpt-6.2-astra · requested (not verified)'), SOL = MODEL.replace('astra', 'sol');
  const settings = await p.evaluate(all => [...document.querySelectorAll('#participants .pt-group')].map(g => [g.querySelector('h3').textContent, [...g.querySelectorAll('.pt-head .pt-chip')].map(x => x.textContent),
    Object.fromEntries([...g.querySelectorAll('.pt-row')].map(r => [r.querySelector('.pt-name').textContent, [...r.querySelectorAll('.pt-chip')].map(x => x.textContent).filter(x => all.includes(x))]))]), [EFFORT, MODEL, SOL, LEAD]);
  assert.deepEqual(settings, [
    [L('Dot 작업자 · dot1 · 4', 'Dot workers · dot1 · 4'), [EFFORT, MODEL, LEAD], { alpha: [], beta: [], gamma: [SOL], delta: [] }],
    // One of these is not managed by the lead, so the two that are say it themselves.
    [L('Dot 작업자 · dot2 · 3', 'Dot workers · dot2 · 3'), [EFFORT, MODEL], { kappa: [LEAD], lambda: [LEAD], omega: [] }]
  ]);
  assert.equal(await p.evaluate(() => [...document.querySelectorAll('#participants .pt-note')].filter(x => x.checkVisibility()).length), 1, 'what these values are is said once');
  await shot('participants', '#participants');
  // A new answer of the server changes the rows in place: the focus stays where it was.
  await p.evaluate(() => { window.held = [...document.querySelectorAll('.pt-name')].find(x => x.textContent === 'delta'); window.held.focus(); });
  view.workers.find(w => w.alias === 'delta').state = 'idle';
  await poll('delta is idle', idle => window.held.parentElement.textContent.includes(idle), L('대기', 'Idle'));
  assert.equal(await p.evaluate(() => document.activeElement === window.held && window.held.isConnected), true, 'the focus stays on the name');

  // ----- The history: a long instruction shows its title and a few lines; results, reports and questions show all of theirs. -----
  const article = id => {
    const a = document.querySelector('#history > [data-key="' + id + '"]'), title = a.querySelector('.card-title'), more = a.querySelector('.card-sent');
    return { title: title.hidden ? '' : title.textContent, text: a.querySelector(':scope > pre').textContent, more: more.hidden ? '' : more.querySelector('summary').textContent, height: a.offsetHeight,
      scope: a.querySelector('.task-scope').hidden ? '' : a.querySelector('.task-scope > summary').textContent };
  };
  const long = await p.evaluate(article, 'm107');
  assert.deepEqual([long.title, long.text, long.more, long.scope], [titles[6], 'Go on from what is there. Whoever uses it for the first time must need no explanation.\u00a0…', L('전체 보기', 'Show all of it'),
    L('작업 범위: Look at the money parser only', 'Task scope: Look at the money parser only')]);
  assert.ok(long.height <= 150, 'a long instruction takes ' + long.height + 'px');
  for (const [id, said] of [['m116', TELLS], ['m114', view.messages[13].body], ['m115', view.messages[14].body]]) {
    const it = await p.evaluate(article, id);
    assert.deepEqual([it.title, it.text, it.more, it.scope], ['', said, '', ''], id + ' is all there');
  }
  await p.click('#history > [data-key="m107"] .card-sent > summary');
  assert.deepEqual(await p.evaluate(() => { const a = document.querySelector('#history > [data-key="m107"]'), all = a.querySelector('.card-sent pre');
    return [all.checkVisibility() && all.textContent.includes('LAST-LINE') && all.textContent.startsWith('# '), a.querySelector('.task-scope > p').checkVisibility()]; }), [true, false], 'the whole text opens, not the scope');
  await shot('history', '#history > [data-key="m107"]');
  await p.click('#history > [data-key="m107"] .card-sent > summary');

  // ----- What one participant wrote and was sent, from what is loaded. One press shows it, one press brings all back. -----
  const only = () => ({ line: document.getElementById('history-only').checkVisibility() ? document.getElementById('history-only-text').textContent : '', ids: [...document.querySelectorAll('#history > article')].map(a => a.dataset.key).join(' '),
    pressed: [...document.querySelectorAll('.who[aria-pressed="true"]')].map(x => x.closest('#tasks, #participants').id + ' ' + x.textContent).sort(), focus: document.activeElement.textContent });
  const ALL = view.messages.map(m => m.id).reverse().join(' '), SHOW_ALL = L('모두 보기', 'Show all');
  const said = (name, n, of) => L(`${name}의 기록만 · 불러온 ${of}개 중 ${n}개`, `Only ${name} · ${n} of the ${of} loaded messages`);
  const press = async selector => { await p.evaluate(s => document.querySelector(s).focus({ preventScroll: true }), selector); await p.key('Enter'); };
  const nameOf = async name => { await p.evaluate(name => { document.querySelector('[data-pressed-here]')?.removeAttribute('data-pressed-here'); [...document.querySelectorAll('.pt-name')].find(x => x.textContent === name).dataset.pressedHere = ''; }, name); return '[data-pressed-here]'; };
  const place = await p.evaluate(() => { scrollTo(0, 90); return scrollY; });
  asked = [];
  await press('#tasks > [data-key="m107"] .task-to');
  assert.deepEqual(await p.evaluate(only), { line: said('omega', 2, 16), ids: 'm114 m107', pressed: ['participants omega', 'tasks omega'], focus: SHOW_ALL });
  assert.deepEqual(asked.filter(x => !/^(rooms|room\?job=[^&]+&limit=20)$/.test(x)), [], 'the server is asked for nothing but the usual');
  assert.equal(await p.evaluate(() => { const r = document.getElementById('history-only').getBoundingClientRect(); return r.top >= document.querySelector('#app > .bar').getBoundingClientRect().bottom && r.bottom <= innerHeight; }), true, 'the line is in view');
  await shot('only');
  // What comes meanwhile is counted; only what is this one's is shown.
  view.messages.push(mail(117, 'REPORT', idOf('delta'), 'pc', 'Another one.', { replyTo: 'm104' }), mail(118, 'REPORT', idOf('omega'), 'pc', 'The rounding is right now.', { replyTo: 'm107' }));
  await poll('a new report of omega', () => !!document.querySelector('#history > [data-key="m118"]'));
  assert.deepEqual(await p.evaluate(only), { line: said('omega', 3, 18), ids: 'm118 m114 m107', pressed: ['participants omega', 'tasks omega'], focus: SHOW_ALL });
  // A page of older ones can hold nothing of this one: that is said, and the focus stays on the button.
  await press('.history-end-next');
  await p.waitFor(t => document.getElementById('history-only-text').textContent === t, said('omega', 3, 38), { what: 'older messages are loaded' });
  assert.match(await p.evaluate(() => document.getElementById('status').textContent), new RegExp(L('omega의 것은 없습니다', 'from or to omega')));
  assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#history > article')].length), 3);
  await press('#history-only button');
  assert.deepEqual(await p.evaluate(() => [document.getElementById('history-only').hidden, document.querySelectorAll('#history > article').length, document.activeElement.className, Math.round(scrollY), document.querySelectorAll('.who[aria-pressed="true"]').length]),
    [true, 38, 'task-to who', place, 0], 'all are back, the reader where they were, the focus on the name');
  // From the participants, and back with the same name.
  await press(await nameOf('kappa'));
  assert.deepEqual(await p.evaluate(only), { line: said('kappa', 4, 38), ids: 'm112 m105 m91 m81', pressed: ['participants kappa', 'tasks kappa'], focus: SHOW_ALL });
  await press(await nameOf('kappa'));
  assert.deepEqual(await p.evaluate(() => [document.getElementById('history-only').hidden, document.querySelectorAll('#history > article').length, document.activeElement.textContent]), [true, 38, 'kappa']);
  // One task by itself is shown whole; the record of the one that was chosen is there again afterwards. A name on that view leads back to the room.
  await press(await nameOf('kappa'));
  await p.click('#tasks > [data-key="m107"] .task-jump');
  await p.waitFor(() => !document.getElementById('task-view').hidden, null, { what: 'one task' });
  assert.deepEqual(await p.evaluate(only), { line: '', ids: 'm118 m114 m107', pressed: ['participants kappa'], focus: await p.evaluate(() => document.querySelector('#history > [data-key="m118"]').textContent) });
  await p.click('#task-view-back');
  await p.waitFor(() => document.getElementById('task-view').hidden, null, { what: 'back in the room' });
  assert.equal((await p.evaluate(only)).line, said('kappa', 4, 38));
  await p.click('#tasks > [data-key="m106"] .task-jump');
  await p.waitFor(() => !document.getElementById('task-view').hidden, null, { what: 'another task' });
  await press('#tasks > [data-key="m106"] .task-to');
  assert.deepEqual((({ line, ids }) => [line, ids])(await p.evaluate(only)), [said('lambda', 2, 38), 'm113 m106']);
  // Its task is finished meanwhile, so the card that was pressed is gone: the focus goes to the newest message, not to the start of the page.
  view.messages.find(m => m.id === 'm106').state = 'done';
  view.messages.push(mail(119, 'DONE', idOf('lambda'), 'pc', 'The history is there.', { replyTo: 'm106' }));
  await poll('its task is finished', () => !document.querySelector('#tasks > [data-key="m106"]'));
  assert.equal((await p.evaluate(only)).ids, 'm119 m113 m106');
  await press('#history-only button');
  assert.equal(await p.evaluate(() => document.activeElement.dataset.key), 'm119');
  // Another room starts with all of its messages.
  await press(await nameOf('kappa'));
  await p.evaluate(job => { const s = document.getElementById('rooms'); s.value = job; s.dispatchEvent(new Event('change', { bubbles: true })); }, NEXT_ROOM);
  await p.waitFor(() => document.getElementById('history').textContent.includes('The other room.'), null, { what: 'the other room' });
  assert.equal(await p.evaluate(() => document.getElementById('history-only').hidden), true);

  // ----- Back in the first room, where the page has chosen a new worker of the Dot used last: it opens again. -----
  await p.evaluate(job => { const s = document.getElementById('rooms'); s.value = job; s.dispatchEvent(new Event('change', { bubbles: true })); }, JOB);
  await p.waitFor(() => !!document.querySelector('#tasks > [data-key="m107"]'), null, { what: 'the room again' });

  // ----- On a phone: the cards stay short, and while reading only the rows with the chooser and the room stay above the history. -----
  const bar = () => { const box = s => document.querySelector(s).getBoundingClientRect(), b = box('#app > .bar'), seen = s => { const r = box(s); return r.top >= 0 && r.bottom <= b.bottom && r.height > 0; };
    return { top: Math.round(b.top), height: Math.round(Math.max(0, b.bottom)), rows: ['#refresh', '#logout', '#projects-toggle', '#rooms'].filter(seen) }; };
  for (const width of [390, 360, 320]) {
    await p.resize(width, 800, true);
    // The rows above the chooser are measured when the new width is drawn.
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const wide = await p.evaluate(overflowReport);
    assert.ok(!wide.scroll && !wide.out.length, width + ': ' + JSON.stringify(wide));
    await p.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); });
    const start = await p.evaluate(bar);
    assert.deepEqual([start.top, start.rows], [0, ['#refresh', '#logout', '#projects-toggle', '#rooms']], 'all of it at the top of the page');
    await p.evaluate(() => document.getElementById('jump-latest').click());
    const reading = await p.evaluate(bar);
    assert.deepEqual(reading.rows, ['#projects-toggle', '#rooms'], width + ' while reading');
    assert.ok(reading.height <= start.height - 40, `${width}: ${start.height}px, while reading ${reading.height}px`);
    const under = await p.evaluate(() => Math.round(document.querySelector('#history > article').getBoundingClientRect().top - document.querySelector('#app > .bar').getBoundingClientRect().bottom));
    assert.ok(under >= 0 && under <= 16, 'the newest message starts right under it: ' + under);
    if (width === 390) await shot('phone-reading');
    // Whoever goes there with the keyboard sees all of it again.
    await p.key('Tab');
    await p.evaluate(() => document.getElementById('refresh').focus());
    const keyboard = await p.evaluate(bar);
    assert.deepEqual([keyboard.top, keyboard.rows.length], [0, 4]);
    const heights = await p.evaluate(() => [...document.querySelectorAll('#tasks > [data-tone="running"]')].map(li => li.offsetHeight));
    assert.ok(Math.max(...heights) <= 150, width + ': ' + heights);
  }
  if (shots) {
    await p.resize(390, 800, true);
    await shot('phone-tasks', '#tasks');
  }
  assert.deepEqual(p.errors, []);
  await p.close?.();
}
