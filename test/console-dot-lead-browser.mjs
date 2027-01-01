// A Dot worker that leads, on the work console (src/console/app.js.txt): the row that starts one and whom it may ask, what is sent, and
// its one card with the parts it asked for (room.dotTeams): waiting, finished, not continued by the Dot. Neither the lead that waits
// nor a part that asked it something is shown as a question to the owner, and no JSON of a lead is ever shown.
//   node test/console-dot-lead-browser.mjs          DOT_SHOTS=<folder> also writes screenshots
// Needs Edge or Chrome, else only the static check runs. The server is a loopback stub with fixed snapshots; nothing leaves loopback.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findBrowser, launchBrowser, openPage, overflowReport } from './console-browser.mjs';
import { read } from './console-source.mjs';
import { PART_LINE } from '../src/dot/lead.mts';

assert.ok(read('app.js.txt').includes('const PART_LINE = ' + JSON.stringify(PART_LINE).replace(/^"|"$/g, "'")), 'the page knows the first words of a part');

const executable = findBrowser();
if (!executable) { console.log('SKIP browser part: CONSOLE_BROWSER names no browser'); process.exit(0); }
const shots = process.env.DOT_SHOTS ? resolve(process.env.DOT_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });

const JOB = 'console/leads', LEAD = 'dw' + 'a1'.repeat(12), ONE = 'dw' + 'b2'.repeat(12), TWO = 'dw' + 'c3'.repeat(12);
const worker = (id, alias, extra) => ({ id, alias, dot: 'dot1', path: '/root/' + alias.replace(/-/g, '_'),
  model: { requested: 'gpt-6.2-astra' }, effort: { requested: 'high' },
  state: 'busy', attention: null, attentionMessageId: null, lastContactAt: null, controlledBy: 'owner', activeOp: { kind: 'spawn', outcome: 'sent' }, answerId: null,
  opId: 'op-' + alias, canSend: false, canCheck: false, canRetire: true, route: 'direct', ...extra });
const dot = (id, extra) => ({ id, kind: 'dot', providerId: null, host: 'Dot', online: true, disabled: false, role: 'workers', dotConnected: true,
  dotWork: { available: true, reason: null, open: 1, busy: 0 }, ...extra });
const OFF = dot('dot', { role: 'off', disabled: true, dotWork: { available: false, reason: 'role_off', open: 0, busy: 0 } });
const PC = { id: 'coder', kind: 'pc', providerId: 'codex', host: 'codex', online: true, disabled: false };
const DOTS = [dot('dot1'), dot('dot2'), OFF];
const at = n => Date.UTC(2026, 11, 26, 3, n);
const mail = (n, kind, from, to, body, extra) => ({ id: 'm' + n, kind, from, to, body, at: at(n), replyTo: null, state: '', actions: [], ...extra });
const SCOPE = 'MADANG-SCOPE-V1: Purpose: Look. Material: this PC.\n';
const REQUEST = JSON.stringify({ parts: [
  { to: 'dot1', purpose: 'Find wrong discounts', material: 'src/cart.js', needs: 'read', task: 'Read src/cart.js and list every wrong line.' },
  { to: 'dot2', purpose: 'Repair the retry timeout', material: '', needs: 'edit', task: 'Repair it in src/retry.js.' }] });
const TASK = mail(1, 'INSTRUCTION', 'pc', LEAD, SCOPE + 'Check the payment module and repair it.', { state: 'started' });
const ASK = mail(2, 'QUESTION', LEAD, 'pc', REQUEST, { replyTo: 'm1' });
const PARTS = [mail(3, 'INSTRUCTION', 'pc', ONE, SCOPE + PART_LINE + 'Read src/cart.js and list every wrong line.', { state: 'done' }),
  mail(4, 'INSTRUCTION', 'pc', TWO, SCOPE + PART_LINE + 'Repair it in src/retry.js.', { state: 'started' })];
const REPORT = mail(5, 'DONE', ONE, 'pc', 'Line 3 takes 7 percent.\nIt is 8 percent.', { replyTo: 'm3' });
const part = (n, extra) => ({ ask: 'm2', n, to: n === 1 ? 'dot1' : 'dot2', purpose: n === 1 ? 'Find wrong discounts' : 'Repair the retry timeout', material: n === 1 ? 'src/cart.js' : '',
  needs: n === 1 ? 'read' : 'edit', worker: n === 1 ? ONE : TWO, alias: n === 1 ? 'high-2' : 'high-1', task: n === 1 ? 'm3' : 'm4', state: 'working', result: null, reason: null, ...extra });
const team = (parts, extra) => ({ task: 'm1', lead: LEAD, alias: 'high-1', active: true, helpers: ['dot1', 'dot2'], waiting: true, parts, ...extra });

let view, posts = [], late = null; // late: the answers to the end of a worker, while they are held back
const snapshot = () => ({ dotRequests: [], dotTeams: view.teams, job: JOB, revision: view.revision, hostId: 'desk', projectId: 'p1', targets: [PC, ...DOTS], messages: view.messages,
  dotWorkerOptions: { models: ['gpt-6.2-astra', 'gpt-6.2-sol'], defaultModel: 'gpt-6.2-astra', efforts: ['high', 'max'], defaultEffort: 'max' },
  participants: { engagedIds: [], dotWorkers: view.workers, agents: [] }, names: view.names, activity: view.activity,
  permission: view.permission ?? 'full', approvals: [] });
const api = (path, body, search) => {
  if (path === 'session') return { csrf: 'csrf-token', trustEnabled: false, ...view.session };
  if (path === 'rooms' && search.includes('state=closed')) return { ok: true, rooms: [], ...(view.plan && { plan: view.plan }) };
  if (path === 'rooms') return { rooms: [JOB, ...(view.stages ?? [])].map(job => ({ job, hostId: 'desk', projectId: 'p1', questions: job === JOB && view.questions || [] })) };
  if (path === 'room') return snapshot();
  if (path === 'hosts') return { ok: true, presets: [], hosts: [{ hostId: 'desk', name: 'Desk PC', online: true, permission: view.permission ?? 'full', projects: [{ id: 'p1', name: 'Proj' }],
    providers: [{ id: 'codex', kind: 'codex', name: 'Codex', available: true, models: ['gpt-5.5'], efforts: ['high'] }] }] };
  if (path === 'dot-open') return { dots: [], workers: view.workers.map(({ id, alias, dot, state, attention, opId }) => ({ id, alias, dot, job: JOB, state, attention, opId, lastContactAt: null, idle: false,
    ...(id === LEAD ? { ends: view.teams[0].ends } : { part: true }) })) };
  if (path !== 'dot-worker' || !body) return null;
  posts.push(body);
  if (view.refuse) return { status: 400, error: view.refuse };
  // The server ends nobody when others would go along than the owner was told of (src/dot/service.ts).
  const { ends } = view.teams[0] ?? {}, ended = view.workers.map(w => w.id);
  if (body.op === 'retire' && body.expectedEnds !== (ends?.mark ?? '')) return { status: 409, error: 'worker_changed', ends };
  view.revision++;
  if (body.op === 'retire') Object.assign(view, { workers: [], teams: [] });
  return { ok: true, ended, op: body.op, request: body.request, replayed: false, direct: true, worker: { id: LEAD, alias: 'max-1' }, operation: { id: 'op1', kind: 'spawn', outcome: 'queued', taskId: 'm1' }, taskId: 'm1', next: 'wait' };
};
const server = createServer((req, res) => {
  const { pathname, search } = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  if (/^\/console\/?$/.test(pathname)) return send(200, 'text/html', read('index.html.txt'));
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(pathname);
  if (asset) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(asset[1] + '.' + asset[2] + '.txt'));
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    const out = pathname.startsWith('/console/api/') && api(pathname.slice(13), raw ? JSON.parse(raw) : null, search);
    const answer = () => send(out ? out.status || 200 : 404, 'application/json', JSON.stringify(out || { error: 'not_found' }));
    if (late && pathname.endsWith('/dot-worker')) late.push(answer);
    else answer();
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await launchBrowser(executable);
try {
  // The two languages do not touch each other's state.
  for (const [locale, en] of [['ko-KR', false], ['en-US', true]]) await run(locale, en);
  console.log('PASS console: a Dot worker that leads');
} catch (error) {
  console.error(error);
  throw error;
} finally {
  await browser.close();
  server.close();
}

async function run(locale, en) {
  const L = (ko, english) => en ? english : ko;
  const text = selector => document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() ?? null;
  const open = async next => {
    view = { revision: 1, messages: [], workers: [], teams: [], ...next };
    posts = [];
    const p = await openPage(browser.cdp, { locale });
    await p.goto(origin + '/console');
    await p.waitFor(() => !document.getElementById('app').hidden && !!document.querySelector('#targets .target-group'), null, { what: 'console opens' });
    return p;
  };
  const shot = async (p, name, at) => {
    if (!shots) return;
    for (const [width, size] of [[1280, 'wide'], [390, 'phone']]) for (const scheme of ['light', 'dark']) {
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await p.resize(width, 900, width < 600);
      await p.evaluate(s => document.querySelector(s).scrollIntoView({ behavior: 'instant', block: 'center' }), at);
      await new Promise(r => setTimeout(r, 200));
      writeFileSync(join(shots, `lead-${name}-${en ? 'en' : 'ko'}-${size}-${scheme}.png`), await p.screenshot());
    }
    await p.send('Emulation.setEmulatedMedia', { features: [] });
    await p.resize(1280, 900, false);
  };
  const fits = async (p, what) => {
    await p.resize(390, 800, true);
    const wide = await p.evaluate(overflowReport);
    assert.ok(!wide.scroll && !wide.out.length, what + ' ' + JSON.stringify(wide));
    await p.resize(1280, 900, false);
  };
  const row = '#targets .target-row[data-key="lead:dot1"]', helper = id => `#dot-helpers-list [data-key="${id}"] input`;
  const reread = async (p, what, test, arg) => { view.revision++; await p.click('#refresh'); await p.waitFor(test, arg, { what }); };

  // ---------- choosing and sending ----------
  let p = await open({});
  const said = await p.evaluate(text, row);
  assert.ok(said.includes(L('＋ 닷 리드에게 맡기기', '+ New lead')) && said.includes(L('결과를 모아 보고합니다', 'reports once')), said);
  assert.equal(await p.evaluate(text, '#targets .target-row[data-key="lead:dot"]'), null, 'none on a Dot that is not in use');
  // With the keyboard alone.
  await p.evaluate(s => document.querySelector(s + ' input').focus(), row);
  await p.key(' ');
  await p.waitFor(() => !document.getElementById('dot-helpers').hidden, null, { what: 'whom it may ask' });
  assert.match(await p.evaluate(text, '#routes .route:has(input:checked)'), new RegExp(L('dot1의 닷 리드에게 맡기기.*도움을 받을 곳: dot1', 'Give it to a new lead of dot1.*May ask dot1')));
  assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#dot-helpers-list label')].map(l => [l.textContent, l.firstChild.checked, l.firstChild.disabled])),
    [['dot1', true, true], ['dot2', false, false], ['Codex · PC', false, false]], 'its own Dot always, others only when marked');
  await p.evaluate(s => document.querySelector(s).focus(), helper('dot2'));
  await p.key(' ');
  assert.match(await p.evaluate(text, '#routes .route:has(input:checked) .route-about'), /dot1, dot2$/);
  assert.equal(await p.evaluate(text, '#submit'), L('리드에게 맡기기', 'Send to the lead'));
  await p.type('#body', 'Check the payment module and repair it.');
  await shot(p, 'choose', '#dot-config');
  await fits(p, 'choosing');
  view.refuse = 'invalid_lead';
  await p.click('#submit');
  await p.waitFor(t => document.getElementById('status').textContent.includes(t), L('닷 리드를 시작하지 못했습니다', 'The lead could not start'), { what: 'refused in words' });
  view.refuse = '';
  await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'it can be sent again' });
  await p.click('#submit');
  for (let i = 0; posts.length < 2 && i < 200; i++) await new Promise(r => setTimeout(r, 25));
  const { op, dot: on, effort, brief, lead } = posts[1];
  assert.deepEqual({ op, on, effort, brief, lead },
    { op: 'spawn', on: 'dot1', effort: 'max', brief: 'Check the payment module and repair it.', lead: { helpers: ['dot2'] } });
  await p.close?.();

  // The permission of the PC stands beside the button only where it holds: for an agent of the PC that gets the task or that the lead may ask.
  const note = () => p.evaluate(text, '#compose-note'), whole = L('방 전체에 보입니다', 'Visible to the whole room'), full = L('마당 확인 · 승인 없이 실행', 'Madang-checked · runs without approval');
  for (const [access, asked] of [['approve', whole + L(' · PC 에이전트 권한: ', ' · PC agents’ permission: ') + full], ['work', whole]]) {
    p = await open({ session: { trustEnabled: true, access } });
    await p.click(row + ' input');
    assert.equal(await note(), whole, 'a Dot is held in Ilson');
    await p.click(helper('coder'));
    assert.equal(await note(), asked, access);
    await p.click('#targets-open');
    await p.click('#targets .target-row[data-key="coder"] input');
    assert.equal(await note(), whole + L(' · PC 권한: ', ' · PC permission: ') + full, access);
    await p.close?.();
  }

  // An ordinary new worker carries no lead.
  p = await open({});
  await p.click('#targets .target-row[data-key="new:dot1"] input');
  assert.equal(await p.evaluate(() => document.getElementById('dot-helpers').hidden), true);
  await p.type('#body', 'Look.');
  await p.click('#submit');
  for (let i = 0; !posts.length && i < 200; i++) await new Promise(r => setTimeout(r, 25));
  assert.equal('lead' in posts[0], false);
  await p.close?.();

  // ---------- waiting ----------
  const LEADING = worker(LEAD, 'high-1', { attention: 'question', attentionMessageId: 'm2', canAdd: false, noAddition: 'parts' });
  p = await open({ messages: [TASK, ASK, ...PARTS, REPORT], teams: [team([part(1, { state: 'done', result: 'm5' }), part(2)], { ends: { workers: 2, busy: 1, mark: 'both' } })],
    workers: [LEADING, worker(ONE, 'high-2', { state: 'idle', activeOp: null, canSend: true }), worker(TWO, 'high-1', { dot: 'dot2', canAdd: true })],
    activity: { [TWO]: { at: new Date().toISOString(), calls: 3, what: 'edit', name: 'src' } } });
  await p.waitFor(() => document.querySelectorAll('#tasks .task-parts li').length === 2, null, { what: 'two parts' });
  assert.equal(await p.evaluate(() => document.querySelectorAll('#tasks > li').length), 1, 'one card');
  const card = await p.evaluate(text, '#tasks > li');
  // One of the two is done, so the lead waits for the other.
  for (const words of [L('닷 리드 · dot1 · high-1', 'Lead · dot1 · high-1'), L('맡긴 일 1가지를 기다리는 중', 'Waiting for 1 part'), 'dot1 · high-2', L('읽기 · Find wrong discounts', 'Read · Find wrong discounts'),
    'dot2 · high-1', L('작업 중 · 방금 · 파일 고치기 (src)', 'Working · just now · editing files (src)')]) assert.ok(card.includes(words), words + ' in ' + card);
  assert.equal(await p.evaluate(() => document.querySelector('#tasks > li').dataset.tone), 'running');
  assert.ok(!(await p.evaluate(text, '#tasks-summary')).includes(L('확인 필요', 'need you')));
  // The whole report is one press away.
  const report = () => { const pre = document.querySelector('#tasks .task-parts li pre'); return pre.checkVisibility() ? pre.textContent : null; };
  assert.equal(await p.evaluate(report), null);
  await p.evaluate(() => document.querySelector('#tasks .task-parts summary').focus());
  await p.key('Enter');
  assert.equal(await p.evaluate(report), REPORT.body);
  await reread(p, 'it stays open', s => document.querySelector(s)?.open, '#tasks .task-parts details');
  // Nobody asks the owner, whatever is open inside.
  const list = await p.evaluate(text, '#targets');
  assert.ok(list.includes(L('맡긴 일 1가지를 기다리는 중', 'Waiting for 1 part')) && list.includes(L('맡은 일을 마침', 'Done with its part')), list);
  assert.ok(!list.includes(L('질문 대기', 'Waiting for answer')) && !list.includes(L('질문에 답하기', 'Answer')), list);
  assert.equal(await p.evaluate(k => document.querySelector(`#targets .target-row[data-key="${k}"] input`).disabled, ONE), true, 'the lead still has it');
  // A part at work takes additions. The lead takes none while it waits, and its own row says what to do.
  const rowOf = k => p.evaluate(k => { const r = document.querySelector(`#targets .target-row[data-key="${k}"]`); return [r.querySelector('input').disabled, r.querySelector('.target-facts').lastChild.textContent]; }, k);
  assert.equal((await rowOf(TWO))[0], false);
  assert.deepEqual(await rowOf(LEAD), [true, L('맡긴 일을 기다리는 중입니다. 리드가 다시 일하면 덧붙일 수 있습니다.', 'It waits for its parts. You can add to it once the lead is at work again.')]);
  // The history says who wrote what, in words.
  const said2 = await p.evaluate(text, '#history');
  assert.ok(!(await p.evaluate(text, 'body')).includes('{"parts"') && !said2.includes('one part of a larger task'), said2);
  assert.ok(said2.includes(L('high-1 → 마당 · 맡길 일 #m2', 'high-1 → Madang · Parts #m2')) && said2.includes(L('high-1 → high-2 · 맡긴 일 #m3', 'high-1 → high-2 · Part #m3')), said2);
  // Two Dots can each have a high-1, and a part reports to its lead.
  assert.ok(said2.includes(L('high-1 → dot2 high-1 · 맡긴 일 #m4', 'high-1 → dot2 high-1 · Part #m4')) && said2.includes(L('high-2 → high-1 · 완료 #m5', 'high-2 → high-1 · Done #m5')), said2);
  assert.ok(said2.includes(L('2. dot2 · 수정 · Repair the retry timeout', '2. dot2 · Edit files · Repair the retry timeout')), said2);
  // By itself, the record of a lead holds the parts it gave out and what was said of them, that of a helper only its own.
  const recordOf = id => p.evaluate(id => { document.querySelector(`#participants .pt-row[data-key="${id}"] .pt-name`).click(); return [...document.querySelectorAll('#history > article')].map(a => a.dataset.key).join(' '); }, id);
  assert.deepEqual([await recordOf(LEAD), await recordOf(ONE), await recordOf(TWO)], ['m5 m4 m3 m2 m1', 'm5 m3', 'm4']);
  await p.click('#history-only button');
  await shot(p, 'waiting', '#tasks');
  await fits(p, 'waiting');
  // To end the lead ends the workers of its parts. The question says how many, and how many of them are at work: in the room, and in the
  // same words in the list of all workers.
  const asked = async ends => {
    await p.evaluate(k => document.querySelector(`#targets .target-row[data-key="${k}"] .target-menu`).click(), LEAD);
    await p.evaluate(k => document.querySelector(`#targets .target-row[data-key="${k}"] .target-act[data-act="retire"]`).click(), LEAD);
    await p.waitFor(() => document.querySelector('#app-confirm').open, null, { what: 'question in the room' });
    const here = await p.evaluate(text, '#app-confirm-text');
    await p.click('#app-confirm-cancel');
    await p.click('#open-workers');
    await p.waitFor(() => document.querySelectorAll('#workers .workers-rows > li').length === 3, null, { what: 'the list of all workers' });
    await p.evaluate(k => document.querySelector(`#workers li[data-id="${k}"] .workers-end`).click(), LEAD);
    await p.waitFor(() => document.querySelector('#app-confirm').open, null, { what: 'question in the list' });
    assert.equal(await p.evaluate(text, '#app-confirm-text'), here);
    for (const words of [L('이 닷 리드가 맡긴 일도 함께 끝납니다.', 'The parts this lead asked for end with it.'), ends, L('하던 일은 결과 없이 끝납니다.', 'Unfinished work ends without a result.')])
      assert.ok(here.includes(words), words + ' in ' + here);
  };
  await asked(L('함께 끝나는 작업자: 2명 (일하는 중 1명).', 'Workers that end with it: 2 (1 at work).'));
  await shot(p, 'end', '#app-confirm');
  await fits(p, 'question');
  await p.click('#app-confirm-cancel');
  await p.click('#workers-close');
  const before = view;
  await p.evaluate(() => document.querySelector('#open-workers').click());
  await p.waitFor(() => document.querySelectorAll('#workers .workers-rows > li').length === 3, null, { what: 'the list again' });
  await p.evaluate(k => document.querySelector(`#workers li[data-id="${k}"] .workers-end`).click(), LEAD);
  view = { ...before };
  await p.click('#app-confirm-ok');
  await p.waitFor(t => document.getElementById('workers-note').textContent === t, L('작업자 3명을 끝냈습니다.', 'Ended 3 workers.'), { what: 'all three are counted' });
  assert.deepEqual(posts.map(x => [x.op, x.worker]), [['retire', LEAD]]);
  await p.click('#workers-close');
  // The lead gives its two parts away while the owner reads that it ends alone. Then nobody ends: they are asked again, with those who would
  // go along by now, and only what they agree to then is done. In the room and in the list.
  const alone = { ...before, teams: [team([], { ends: { workers: 0, busy: 0, mark: '' } })], workers: [LEADING] };
  const pressed = { room: '#targets .target-row[data-key="' + LEAD + '"] .target-act[data-act="retire"]', list: '#workers li[data-id="' + LEAD + '"] .workers-end' };
  const told = { room: '#status', list: '#workers-note' };
  const changed = L('그사이 함께 끝날 작업자나 그 일이 바뀌었습니다.', 'The workers that end with it, or their work, have changed meanwhile.');
  for (const at of ['room', 'list']) {
    view = { ...alone, revision: view.revision };
    await reread(p, 'the lead alone', k => [...document.querySelectorAll('#targets .target-row')].filter(r => k.includes(r.dataset.key)).length === 1, [LEAD, ONE, TWO]);
    if (at === 'list') {
      await p.click('#open-workers');
      await p.waitFor(() => document.querySelectorAll('#workers .workers-rows > li').length === 1, null, { what: 'the lead in the list' });
    }
    const press = async () => {
      await p.evaluate(s => document.querySelector(s).click(), pressed[at]);
      await p.waitFor(() => document.querySelector('#app-confirm').open, null, { what: 'question: ' + at });
    };
    const askedAgain = async (...numbers) => {
      await p.click('#app-confirm-ok');
      await p.waitFor(all => { const box = document.querySelector('#app-confirm'), said = document.querySelector('#app-confirm-text').textContent; return box.open && all.every(x => said.includes(x)); },
        [changed, ...numbers], { what: at + ': asked again with ' + numbers });
      assert.equal(await p.evaluate(() => document.activeElement.id), 'app-confirm-cancel', 'the safe answer has the focus');
    };
    posts = [];
    await press();
    assert.doesNotMatch(await p.evaluate(text, '#app-confirm-text'), /함께 끝나는 작업자|Workers that end with it|그사이|meanwhile/);
    const two = L('함께 끝나는 작업자: 2명 (일하는 중 1명).', 'Workers that end with it: 2 (1 at work).');
    Object.assign(view, { teams: before.teams, workers: before.workers });
    await askedAgain(two);
    // As many as before, and as many at work, but another worker or other work of one of them.
    view.teams = [{ ...before.teams[0], ends: { workers: 2, busy: 1, mark: 'others' } }];
    await askedAgain(two);
    // Both have ended by the time of the next answer: that nobody goes along is said as well.
    Object.assign(view, { teams: alone.teams, workers: alone.workers });
    await askedAgain(L('함께 끝나는 작업자: 없음.', 'Workers that end with it: none.'));
    await p.click('#app-confirm-cancel');
    assert.deepEqual([view.workers.length, await p.evaluate(text, told[at])], [1, ''], 'nobody has ended, and nothing is claimed');
    Object.assign(view, { teams: before.teams, workers: before.workers });
    await press();
    await askedAgain(two);
    await p.click('#app-confirm-ok');
    await p.waitFor(([s, t]) => document.querySelector(s).textContent.includes(t), [told[at], at === 'list' ? L('작업자 3명을 끝냈습니다.', 'Ended 3 workers.')
      : L('high-1 외 작업자 2명의 연결을 끝냈습니다.', 'Ended high-1 and 2 workers with it.')], { what: at + ': all three have ended' });
    assert.deepEqual(posts.map(x => [x.op, x.worker, x.expectedEnds]), ['', 'both', 'others', '', 'both'].map(mark => ['retire', LEAD, mark]), at);
    assert.equal(new Set(posts.map(x => x.request)).size, posts.length, 'every new question is a new request');
    if (at === 'list') await p.click('#workers-close');
  }
  // The list is closed before that answer comes: then nobody is asked for a list that is gone, and the page says that nobody has ended.
  view = { ...alone, revision: view.revision };
  await reread(p, 'the lead alone again', k => !!document.querySelector(`#targets .target-row[data-key="${k}"]`), LEAD);
  await p.click('#open-workers');
  await p.waitFor(s => !!document.querySelector(s), pressed.list, { what: 'the lead in the list again' });
  await p.evaluate(s => document.querySelector(s).click(), pressed.list);
  Object.assign(view, { teams: before.teams, workers: before.workers });
  late = [];
  await p.click('#app-confirm-ok');
  for (let i = 0; !late.length && i < 200; i++) await new Promise(r => setTimeout(r, 25));
  await p.click('#workers-close');
  late.pop()();
  late = null;
  await p.waitFor(t => document.querySelector('#status').textContent === t, changed + ' ' + L('아무도 끝내지 않았습니다.', 'Nobody was ended.'), { what: 'that nobody has ended' });
  assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('dialog[open]')].map(d => d.id)), []);
  view = { ...before, revision: view.revision };
  await reread(p, 'as before', k => !!document.querySelector(`#targets .target-row[data-key="${k}"]`), LEAD);

  // What is closed is not waited for, whatever came of it.
  view.teams = [team([part(1), part(2)])];
  await reread(p, 'both at work', t => document.querySelector('#tasks').textContent.includes(t), L('맡긴 일 2가지를 기다리는 중', 'Waiting for 2 parts'));

  // ---------- one that asked its lead, one that did not start, one nobody can tell of ----------
  view.teams = [team([part(1, { state: 'question', result: 'm5' }), part(2, { worker: null, alias: null, task: null, state: 'refused', reason: 'dot_unknown' })])];
  view.workers = [LEADING, worker(ONE, 'high-2', { attention: 'question', attentionMessageId: 'm5', canAdd: false, noAddition: 'lead' })];
  await reread(p, 'asked', t => document.querySelector('#tasks').textContent.includes(t), L('시작하지 못함', 'Could not start'));
  for (const at of ['#tasks', '#targets']) assert.ok((await p.evaluate(text, at)).includes(L('기다리는 일 없음 · 리드가 이어 갈 차례', 'Nothing left to wait for · the lead goes on next')), at);
  assert.ok((await p.evaluate(text, '#targets')).includes(L('리드에게 물어봄', 'Asked the lead')));
  assert.deepEqual(await rowOf(ONE), [true, L('리드의 답을 기다리는 중입니다. 덧붙일 말은 리드가 다시 일할 때 리드에게 하세요.', 'It waits for its lead. Tell the lead what to add once that is at work again.')]);
  assert.match(await p.evaluate(() => document.querySelectorAll('#tasks .task-parts pre')[1].textContent), new RegExp(L('그 Dot을 찾지 못했습니다', 'That Dot was not found')));
  view.teams = [team([part(1)])];
  view.workers = [LEADING, worker(ONE, 'high-2', { attention: 'uncertain', activeOp: { kind: 'spawn', outcome: 'uncertain' } })];
  await reread(p, 'a start nobody can tell of is the owner’s', () => document.querySelector('#tasks > li').dataset.tone === 'attention');
  assert.ok((await p.evaluate(text, '#tasks')).includes(L('그 작업자를 끝내면 리드가 이어 갑니다', 'End that worker')));

  // ---------- a part on the PC ----------
  const onPC = extra => part(2, { to: 'coder', worker: null, alias: null, ...extra });
  view.workers = [LEADING, worker(ONE, 'high-2', { state: 'idle', activeOp: null, canSend: true })];
  for (const [extra, tone, words, next] of [
    [{ stage: 'queued' }, 'running', L('시작 전', 'Not started yet'), ''],
    [{ stage: 'started' }, 'running', L('작업 중', 'Working'), ''],
    [{ stage: 'awaiting' }, 'attention', L('승인을 기다림', 'Waiting for your approval'), L('승인하면 PC에서 시작합니다', 'waits for your approval to start on the PC')],
    [{ stage: 'uncertain' }, 'attention', L('결과 확인 필요', 'Outcome unknown'), L('그 지시를 철회하면 리드가 이어 갑니다', 'Withdraw that instruction and the lead goes on')],
    [{ state: 'refused', reason: 'pc_offline', task: null }, 'running', L('시작하지 못함', 'Could not start'), '']]) {
    view.teams = [team([part(1, { state: 'done', result: 'm5' }), onPC(extra)], { helpers: ['dot1', 'coder'] })];
    await reread(p, 'on the PC ' + words, t => document.querySelectorAll('#tasks .part-state')[1].textContent === t, words);
    assert.equal(await p.evaluate(() => document.querySelectorAll('#tasks .part-who')[1].textContent), 'Codex');
    assert.equal(await p.evaluate(() => document.querySelector('#tasks > li').dataset.tone), tone, words);
    assert.ok((await p.evaluate(text, '#tasks')).includes(next), next);
  }
  assert.equal(await p.evaluate(() => document.querySelectorAll('#tasks .task-parts pre')[1].textContent), L('PC가 연결되어 있지 않습니다.', 'The PC is not connected.'));

  // ---------- the Dot did not go on with it ----------
  view.messages = [{ ...TASK, state: 'question' }, { ...ASK, actions: ['answer'] }, ...PARTS, REPORT];
  view.teams = [team([part(1, { state: 'done', result: 'm5' }), part(2, { state: 'declined', reason: 'Not permitted here.' })], { waiting: false })];
  view.workers = [{ ...LEADING, answerId: 'm2' }];
  view.questions = [{ id: 'm2', from: LEAD, body: REQUEST }];
  await reread(p, 'not continued', t => document.querySelector('#tasks').textContent.includes(t), L('Dot이 리드를 다시 시작하지 않았습니다. 답하면 이어서 합니다.', 'The Dot did not continue the lead. Your answer lets it go on.'));
  assert.equal(await p.evaluate(() => document.querySelector('#tasks > li').dataset.tone), 'attention');
  assert.ok((await p.evaluate(text, '#targets')).includes(L('질문에 답하기', 'Answer')));
  await p.waitFor(() => !!document.querySelector('#questions button'), null, { what: 'the inbox' });
  assert.ok(!(await p.evaluate(text, 'body')).includes('{"parts"'), 'no JSON there either');
  await shot(p, 'stopped', '#tasks');
  await fits(p, 'stopped');

  // ---------- finished ----------
  view.messages = [{ ...TASK, state: 'done' }, ASK, ...PARTS, REPORT, mail(6, 'DONE', LEAD, 'pc', 'Both are repaired.', { replyTo: 'm1' })];
  view.teams = [team([part(1, { state: 'done', result: 'm5' }), part(2, { state: 'ended' })], { waiting: false, active: false })];
  view.workers = []; view.questions = [];
  await reread(p, 'finished', () => !document.getElementById('tasks-more').hidden);
  await p.click('#tasks-more');
  const done = await p.evaluate(text, '#tasks > li');
  assert.ok(done.includes(L('닷 리드 · dot1 · high-1', 'Lead · dot1 · high-1')) && done.includes('dot2 · high-1') && done.includes(L('보고 없이 끝남', 'Ended without a report')), 'names stay: ' + done);
  assert.equal(await p.evaluate(() => document.querySelectorAll('#tasks > li').length), 1);
  // One that checked the lead's result and has gone too is called by the lead's name, and its card stays the lead's.
  const NEXT = 'dw' + 'd4'.repeat(12);
  Object.assign(view.messages[0], { takenOverBy: { task: 'm7', worker: NEXT } });
  view.names = { [NEXT]: { alias: 'high-2', dot: 'dot1', checks: { worker: LEAD, alias: 'high-1' } } };
  view.messages.push(mail(7, 'INSTRUCTION', 'pc', NEXT, SCOPE + '<task>\nCheck the payment module and repair it.\n</task>', { state: 'done', takesOver: 'm1' }), mail(8, 'DONE', NEXT, 'pc', 'UNCHANGED\n\nBoth hold.', { replyTo: 'm7' }));
  await reread(p, 'checked', () => !!document.querySelector('#history [data-key="m7"]'));
  assert.ok((await p.evaluate(text, '#history [data-key="m7"]')).startsWith(L('마당 → high-1의 확인 작업자', 'Madang → high-1’s checker')));
  assert.ok(!(await p.evaluate(text, 'body')).includes('dwd4d4d4'), 'no number in place of a name');
  assert.ok((await p.evaluate(text, '#tasks > [data-key="m1"]')).includes(L('닷 리드 · dot1 · high-1', 'Lead · dot1 · high-1')));

  // ---------- word on the way ----------
  // Only what a worker said last about a task is shown in full and can be handed on; the rest of it opens.
  const LONG = 'Read the file. '.repeat(40).trim(), last = mail(12, 'REPORT', ONE, 'pc', LONG + ' Half of it is repaired.', { replyTo: 'm3' });
  view.messages = [TASK, ASK, ...PARTS, mail(10, 'REPORT', ONE, 'pc', LONG, { replyTo: 'm3' }), mail(11, 'REPORT', ONE, 'pc', 'I start with the tests.', { replyTo: 'm3' }), last];
  view.teams = [team([part(1), part(2)])];
  await reread(p, 'on the way', () => !!document.querySelector('#history [data-key="m12"]'));
  const shown = id => { const a = document.querySelector('#history [data-key="' + id + '"]'), more = a.querySelector('.card-sent');
    return [a.dataset.weight, a.querySelector(':scope > pre').textContent.length, more.querySelector('summary').checkVisibility() && more.querySelector('pre').textContent, a.querySelector('.handover').checkVisibility()]; };
  assert.deepEqual(await p.evaluate(shown, 'm10'), ['progress', 200, LONG, false]);
  assert.deepEqual(await p.evaluate(shown, 'm11'), ['progress', 23, false, false]);
  assert.deepEqual(await p.evaluate(shown, 'm12'), ['', last.body.length, false, true]);
  await p.close?.();

  // ---------- a stage in a room of its own ----------
  p = await open({ messages: [TASK, ASK], teams: [team([part(1, { state: 'done', result: 'm5', job: 'console/stage', room: 'Tests' })])], workers: [LEADING],
    plan: { text: 'Goal: a sound module.\nNext: tests.', at: at(9) }, stages: ['console/stage'] });
  await p.waitFor(() => document.querySelectorAll('#tasks .task-parts li').length === 1, null, { what: 'the part of a stage' });
  const away = await p.evaluate(text, '#tasks .task-parts');
  for (const words of [L('‘Proj · Tests’ 방', 'room ‘Proj · Tests’'), L('보고는 ‘Proj · Tests’ 방에 있습니다.', 'The report is in room ‘Proj · Tests’.')]) assert.ok(away.includes(words), words + ' in ' + away);
  assert.equal(await p.evaluate(() => document.querySelector('#stage-of').checkVisibility()), false);
  await shot(p, 'stage', '#tasks');
  // The plan its leads keep is read with the project's rooms.
  await p.evaluate(() => window.madangFleet.manageRooms());
  const planned = '#fleet-project-plan';
  await p.waitFor(s => document.querySelector(s)?.parentElement.checkVisibility(), planned, { what: 'the plan' });
  assert.equal(await p.evaluate(s => document.querySelector(s).checkVisibility(), planned), false, 'folded at first');
  await p.click('[aria-controls="fleet-project-plan"]');
  assert.equal(await p.evaluate(s => document.querySelector(s + ' .room-plan-text').textContent, planned), view.plan.text);
  await shot(p, 'plan', planned);
  await fits(p, 'plan');
  await p.key('Escape');
  await p.waitFor(() => !document.querySelector('dialog[open]'), null, { what: 'rooms closed' });
  await p.evaluate(() => [...document.querySelectorAll('#tasks .task-parts summary')].forEach(s => { s.parentElement.open = true; }));
  const go = () => [...document.querySelectorAll('#tasks .task-parts button')].find(b => /Tests/.test(b.textContent));
  assert.equal(await p.evaluate('(' + go + ')().textContent'), L('‘Proj · Tests’ 방 열기', 'Open room ‘Proj · Tests’'));
  // Closed, it is not in the list any more: its record opens, and the page does not end up in another room.
  view.stages = [];
  await reread(p, 'the room is closed', () => document.querySelectorAll('#rooms option').length === 1);
  await p.evaluate('(' + go + ')().click()');
  await p.waitFor(() => performance.getEntriesByType('resource').some(e => /history.*console%2Fstage/.test(e.name)), null, { what: 'its record opens' });
  assert.ok(!(await p.evaluate(() => location.hash)).includes('stage'));
  await p.key('Escape');
  view.stages = ['console/stage'];
  await reread(p, 'the room is open', () => document.querySelectorAll('#rooms option').length === 2);
  await p.evaluate('(' + go + ')().click()');
  await p.waitFor(() => location.hash.includes(encodeURIComponent('console/stage')), null, { what: 'its room opens' });
  await p.close?.();
  // There, the way back to the lead. It is not the owner who gave this work.
  p = await open({ messages: [PARTS[0]], teams: [team([part(1)], { from: { job: 'console/lead', room: null } })], workers: [worker(ONE, 'high-2')] });
  await p.waitFor(() => document.querySelector('#stage-of').checkVisibility(), null, { what: 'whose stage this is' });
  assert.ok((await p.evaluate(text, '#stage-of')).includes(L('리드가 있는 ‘Proj · 기본 방’ 열기', 'Open the lead’s room ‘Proj · Main room’')));
  assert.equal(await p.evaluate(() => document.querySelector('#tasks-panel').hidden), true);
  await shot(p, 'stage-room', '#stage-of');
  await fits(p, 'stage room');
  await p.close?.();

  // ---------- a device that may only look ----------
  p = await open({ session: { trustEnabled: true, access: 'view' }, messages: [TASK, ASK, ...PARTS, REPORT], teams: [team([part(1, { state: 'done', result: 'm5' }), part(2)])], workers: [LEADING] });
  assert.equal(await p.evaluate(text, row), null, 'it starts nothing');
  await p.waitFor(() => document.querySelectorAll('#tasks .task-parts li').length === 2, null, { what: 'it sees the parts' });
  await p.click('#tasks .task-parts summary');
  assert.equal(await p.evaluate(report), REPORT.body);
  await p.close?.();

  // ---------- one that may assign and not approve adds to no task: said once, not at every worker ----------
  const no = { canAdd: false, noAddition: 'device' };
  p = await open({ session: { trustEnabled: true, access: 'work' }, messages: [TASK], workers: [worker(LEAD, 'high-1', no), worker(ONE, 'high-2', no)] });
  await p.waitFor(k => !!document.querySelector(`#targets .target-row[data-key="${k}"]`), ONE, { what: 'the two at work' });
  assert.deepEqual([await rowOf(LEAD), (await rowOf(ONE))[0]], [[true, L('이 기기로는 덧붙일 수 없습니다. ‘작업 지시와 승인’ 권한이 있는 기기를 쓰세요.', 'This device cannot add to a task. Use one with ‘Assign and approve’.')], true]);
  assert.equal((await p.evaluate(text, '#targets')).split(L('이 기기로는', 'This device cannot')).length, 2);
  assert.equal(await p.evaluate(() => document.querySelector('#tasks .task-add').hidden), true);
  await p.close?.();

  // ---------- where the agents of the PC act by themselves, such a device gives them nothing; Dots, accepting and withdrawing stay ----------
  const CHAT = [mail(1, 'INSTRUCTION', 'pc', 'coder', 'Count the tests.', { state: 'done', actions: ['resume', 'fork'] }), mail(2, 'DONE', 'coder', 'pc', '12 tests.', { replyTo: 'm1', actions: ['accept'] }),
    mail(3, 'INSTRUCTION', 'pc', 'coder', 'Look at the cart.', { state: 'question', actions: ['replace', 'withdraw'] }), mail(4, 'QUESTION', 'coder', 'pc', 'Which currency?', { replyTo: 'm3', actions: ['answer'] })];
  const offers = () => p.evaluate(() => ({ actions: [...document.querySelectorAll('#history > article footer button')].map(b => b.dataset.action).sort(),
    ...Object.fromEntries(['coder', 'new:dot1', 'lead:dot1'].map(id => { const i = document.querySelector('#targets input[value="' + id + '"]'); return [id, !!i?.checkVisibility() && !i.disabled]; })),
    notes: [...document.querySelectorAll('#targets .target-group-note:not(.sr)')].filter(n => n.checkVisibility()).map(n => n.textContent), presets: document.querySelector('#preset-edit').checkVisibility() }));
  const hostReads = () => p.requests.filter(u => u.endsWith('/console/api/hosts')).length;
  p = await open({ session: { trustEnabled: true, access: 'work' }, messages: CHAT });
  await p.click('#targets input[value="coder"]');
  await p.waitFor(() => document.querySelector('#preset-edit').checkVisibility(), null, { what: 'the presets' });
  assert.deepEqual(await offers(), { actions: ['accept', 'answer', 'fork', 'replace', 'resume', 'withdraw'], coder: true, 'new:dot1': true, 'lead:dot1': true, notes: [], presets: true });
  // The permission is changed at the PC meanwhile, and the page finds it in the room by itself. Then the list of PCs is read again too, once.
  const readsBefore = hostReads(), barred = L('이 기기로는 PC 에이전트에게 맡길 수 없습니다. ‘작업 지시와 승인’ 기기를 쓰세요.', 'This device cannot give tasks to the PC’s agents. Use one with ‘Assign and approve’.');
  view.permission = 'access';
  view.revision++;
  await p.waitFor(() => document.querySelector('#targets input[value="coder"]').disabled, null, { what: 'full access' });
  assert.deepEqual(await offers(), { actions: ['accept', 'withdraw'], coder: false, 'new:dot1': true, 'lead:dot1': true, notes: [barred], presets: false });
  assert.equal(await p.evaluate(text, '#status'), barred, 'why the recipient that was chosen is gone');
  assert.equal(hostReads(), readsBefore + 1);
  await p.close?.();

  // ---------- one that only asks directs no Dot and saves no preset; agents of the PC read for it, whatever they may do otherwise ----------
  p = await open({ session: { trustEnabled: true, access: 'read' }, permission: 'access', messages: CHAT, workers: [worker(LEAD, 'high-1', { canCheck: true }), worker(ONE, 'high-2', { state: 'idle', activeOp: null, canSend: true })] });
  await p.click('#targets input[value="coder"]');
  await p.waitFor(() => document.querySelector('#preset-bar').checkVisibility(), null, { what: 'the line of the presets' });
  assert.deepEqual(await offers(), { actions: ['accept', 'answer', 'fork', 'replace', 'resume', 'withdraw'], coder: true, 'new:dot1': false, 'lead:dot1': false, presets: false,
    notes: [L('이 기기로는 Dot에게 맡길 수 없습니다. ‘작업 지시’나 ‘작업 지시와 승인’ 기기를 쓰세요.', 'This device cannot give tasks to Dots. Use one with ‘Assign tasks’ or ‘Assign and approve’.')] });
  assert.deepEqual(await p.evaluate(ids => ids.map(id => { const r = document.querySelector('#targets .target-row[data-key="' + id + '"]'); return [r.querySelector('input').disabled, r.querySelector('.target-menu').hidden]; }), [LEAD, ONE]), [[true, true], [true, true]], 'nor asks or ends a worker');
  assert.equal(await p.evaluate(() => [...document.querySelectorAll('#targets .target-idle')].some(b => b.checkVisibility())), false);
  await p.click('#nav-open');
  const why = await p.evaluate(name => { const b = [...document.querySelectorAll('#nav-settings .nav-item')].find(b => b.textContent.includes(name)); b.click(); return [b.getAttribute('aria-disabled'), b.querySelector('.nav-why').textContent]; }, L('모델 프리셋', 'Model presets'));
  assert.deepEqual(why, ['true', L('‘작업 지시’나 ‘작업 지시와 승인’ 기기 필요', 'Needs ‘Assign tasks’ or ‘Assign and approve’')]);
  assert.equal(await p.evaluate(() => document.querySelector('#presets').open), false);
  await p.close?.();
}
