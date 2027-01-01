// Opt-in Edge/Chrome check of the workers in the Dot tab of This PC settings, in Korean and English: one line per worker in
// the card of its Dot (alias, room, state; never green), those that work or wait first, resting and retired ones folded, a search
// once there are many, and everything else after a press (requested model UNVERIFIED, effort, Dot-reported runtime, path, ID,
// copy buttons for the send / answer / retire commands with immutable dw… IDs). Behind ⋯: the status question (one read-only
// 'dot-worker-check'), Retire / Detach (UNVERIFIED wording; a busy or spawning worker needs an explicit force choice first;
// expectedState and expectedOpId always sent), and per Dot Delete all in a room ({job, dot, all: true}). Bulk retire after a
// server switch sends nothing, and a refresh asked for during a read runs right after it.
// Automation and keys: Local lead keys (24h) and Agent and lead keys with confirmed Revoke and Release label. Security and devices: Disconnect all Dots behind a danger confirmation.
// Real settings API on isolated homes; the page's fetch adds the owner flags to status and answers the operations
// itself from synthetic data. No Dot, model, server or network is touched.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launchBrowser, menuOf, openPage, pickMenu } from './console-browser.mjs';

const source = resolve(import.meta.dirname, '..');
const target = resolve(process.argv[2] || source);
const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const browser = await launchBrowser(executable);
const base = mkdtempSync(join(tmpdir(), 'madang-dw-ui-'));
const ORIGIN = 'https://dw.example.invalid', OTHER = 'https://dw-other.example.invalid';
// Run the page's real 20 s status callback at the exact dialog and pointer states under test.
const statusClock = `
  const si = window.setInterval, ci = window.clearInterval, polls = new Map();
  let id = 0;
  window.setInterval = (fn, ms, ...args) => {
    if (ms !== 20000) return si(fn, ms, ...args);
    polls.set(--id, () => fn(...args));
    return id;
  };
  window.clearInterval = n => { if (!polls.delete(n)) ci(n); };
  window.__tickStatus = () => {
    if (polls.size !== 1) throw Error('Expected one status interval; got ' + polls.size);
    return polls.values().next().value();
  };
`;
const hex = n => String(n).repeat(24).slice(0, 24);
const R1 = 'dr' + hex(1), R2 = 'dr' + hex(2);
const W1 = 'dw' + hex(1), W2 = 'dw' + hex(2), W3 = 'dw' + hex(3), W4 = 'dw' + hex(4), W5 = 'dw' + hex(5);
const worker = o => ({ dot: 'dot1', rootId: R1, attention: null, attentionMessageId: null, activeTaskId: null,
  model: { requested: 'gpt-6.2-astra' },
  effort: { requested: 'high' }, runtimeStatus: null, lastSeenAt: null, createdAt: '2026-12-18T01:00:00Z',
  retiredAt: null, retireReason: null, ...o });
const IDLE = worker({ id: W1, alias: 'astra-1', job: 'research/stage3', path: '/root/w_astra_1', state: 'idle', opId: 'op-1', activeOpId: 'op-1',
  runtimeStatus: 'completed', lastSeenAt: '2026-12-18T04:20:00Z' });
const BUSY = worker({ id: W2, alias: 'astra-2', job: 'web/fix', path: '/root/w_astra_2', state: 'busy', attention: 'question', attentionMessageId: 'm77',
  activeTaskId: 'm70', opId: 'op-busy', activeOpId: 'op-busy', effort: { requested: 'max' }, runtimeStatus: 'running' });
const SPAWNING = worker({ id: W3, alias: 'p-1', dot: 'dot2', rootId: R2, path: '/root/w_p_1', job: 'web/fix', state: 'spawning',
  opId: 'op-spawn', activeOpId: 'op-spawn', effort: { requested: 'persistent' } });
const RETIRED = worker({ id: W4, alias: 'old-1', path: '/root/w_old_1', job: 'web/old', state: 'retired', opId: 'op-old',
  activeOpId: 'op-old', retiredAt: '2026-12-10T00:00:00Z', retireReason: 'owner' });
const FAILED = worker({ id: W5, alias: 'astra-3', job: 'research/stage3', path: '/root/w_astra_3', state: 'failed', opId: 'op-f', activeOpId: 'op-f' });
const W6 = 'dw' + hex(6);
// No requested model or effort.
const IDLE2 = worker({ model: { requested: null }, effort: { requested: null }, id: W6, alias: 'high-2', dot: 'dot2', rootId: R2, path: '/root/w_high_2', job: 'research/stage3', state: 'idle', opId: 'op-6', activeOpId: 'op-6' });
const ALL = [IDLE, BUSY, SPAWNING, RETIRED, FAILED];
const list = workers => ({ body: { ok: true, origin: ORIGIN, workers } });

const harness = `
  window.__ops = {status: {}, q: {}, bodies: {}, inflight: 0};
  window.__copies = [];
  Object.defineProperty(navigator, 'clipboard', {value: {writeText: async t => { window.__copies.push(t); }}});
  const real = window.fetch.bind(window);
  const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  window.fetch = async (url, init) => {
    const u = String(url);
    const op = ['dot-workers', 'dot-worker-retire', 'dot-worker-check', 'dot-role', 'lead-policy', 'dot-status', 'keys-list', 'key-revoke',
      'label-release', 'dot-revoke-all', 'security', 'archive-status'].find(o => u.endsWith('/local/' + o));
    if (op) {
      const b = JSON.parse(init.body);
      (window.__ops.bodies[op] ||= []).push(b);
      let next = (window.__ops.q[op] || []).shift();
      if (!next && op === 'dot-status') next = {body: {origin: window.__ops.status.origin, dots: ['dot1', 'dot2'].map((label, i) => ({label, connections: 1, subscriptions: 1, pending: 0, role: 'workers', roleRevision: String(i).repeat(64)}))}};
      if (!next && op === 'lead-policy') next = {body: {origin: window.__ops.status.origin, enabled: false, revision: 'r1'}};
      if (!next && op === 'security') next = {body: {locked: false, requests: [], devices: [], connectors: [{id: 'c1', name: 'ChatGPT · dot1'}], passkeys: [], policies: [], events: []}};
      if (!next) next = {status: 500, body: {error: 'unexpected'}};
      // In flight until the caller has read the body (its redraw then runs in the same microtask chain).
      window.__ops.inflight++;
      // {wait: true}: held until window.__ops.release(), so a read stays in flight.
      if (next.wait) await new Promise(r => (window.__ops.held ||= []).push(r));
      const res = json(next.body, next.status);
      const read = res.json.bind(res);
      res.json = () => read().finally(() => setTimeout(() => window.__ops.inflight--, 0));
      return res;
    }
    const r = await real(url, init);
    if (!u.endsWith('/local/status')) return r;
    window.__ops.polls = (window.__ops.polls || 0) + 1;
    return json({...await r.json(), ...window.__ops.status}, r.status);
  };
  window.__ops.push = (op, ...r) => (window.__ops.q[op] ||= []).push(...r);
  window.__ops.release = () => (window.__ops.held || []).splice(0).forEach(r => r());
  window.__ops.status = {online: true, localOperationsAvailable: true, dotStatusAvailable: true, canReset: true,
    dotWorkersAvailable: true, origin: ${JSON.stringify(ORIGIN)}};
`;

try {
  Object.assign(process.env, { HOME: base, USERPROFILE: base, APPDATA: join(base, 'roaming'),
    LOCALAPPDATA: join(base, 'local'), MADANG_HOST_HOME: base });
  const { listen } = await import(pathToFileURL(join(target, 'host/main.mjs')));

  for (const lang of process.argv[3] ? [process.argv[3]] : ['ko', 'en']) {
    const ko = lang === 'ko';
    const T = (k, e) => ko ? k : e;
    const home = join(base, lang);
    mkdirSync(home);
    writeFileSync(join(home, 'language.json'), JSON.stringify(lang));
    writeFileSync(join(home, 'host.json'), JSON.stringify({ origin: 'https://127.0.0.1:1', hostId: 'offline', name: 'Fixture', providers: [], roots: [] }));
    const service = await listen(home, () => {}, {ilsonApp: async () => ({found: false})});
    const p = await openPage(browser.cdp);
    try {
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: harness });
      await p.goto(service.link('providers'));
      const text = sel => p.evaluate(s => document.querySelector(s)?.innerText ?? null, sel);
      const bodies = op => p.evaluate(o => window.__ops.bodies[o] || [], op);
      const push = (op, ...r) => p.evaluate(([o, r]) => window.__ops.push(o, ...r), [op, r]);
      const item = id => `#dot-hub [data-dw-id="${id}"]`;
      const count = n => p.waitFor(n => document.querySelectorAll('.dot-crew .dw-item').length === n, n, { what: n + ' workers' });
      // What a press on a worker's line opens.
      const about = async id => { if (!await p.evaluate(s => !!document.querySelector(s), `[data-dw-more="${id}"]`)) await p.click(`[data-dw-open="${id}"]`); return text(`[data-dw-more="${id}"]`); };
      const retire = id => pickMenu(p, `dw:${id}`, '[data-dw-retire]');
      const find = v => p.evaluate(v => { const q = document.querySelector('#dw-q'); q.value = v; q.dispatchEvent(new Event('input', { bubbles: true })); }, v);

      const opened = what => p.waitFor(() => { const d = document.querySelector('#confirm'); return d?.open && d.getAnimations({subtree: true}).every(a => a.playState !== 'running'); }, null, { what });
      const closed = what => p.waitFor(() => !document.querySelector('#confirm')?.open, null, { what });

      // ----- Workers in the card of their Dot; nothing opened by itself. -----
      await push('dot-workers', list(ALL));
      await p.waitFor(() => !!document.querySelector('#tab-dots'), null, { what: 'Dot tab' });
      assert.equal(await p.evaluate(() => !!document.querySelector('#tab-history, #tab-ilson')), false, 'no Work history or Ilson tab');
      await p.click('#tab-dots');
      await count(4);
      assert.deepEqual(await bodies('dot-workers'), [{ origin: ORIGIN, includeRetired: true }]);
      assert.equal(await p.evaluate(() => ['#dw-hub', '#ts-hub', '#ts-old', '#hist-legacy', '#reuse-hub', '#sess-hub', '#lead-hub', '#keys-hub'].filter(x => document.querySelector(x)).join()), '', 'no other cards');
      assert.equal(await p.evaluate(() => !!document.querySelector('dialog[open], #dw-bulk')), false, 'nothing opened by itself');

      // ----- One line each: alias, room, state. Working or waiting ones first; no more than five are not folded; retired ones are. -----
      const lines = l => p.evaluate(l => [...document.querySelectorAll(`[data-crew="${l}"] .dw-item`)].map(e => [e.dataset.dwId, e.querySelector('.dw-open').innerText.replace(/\s*\n\s*/, ' · '), e.querySelector('.dw-state').innerText, e.querySelector('.dw-state').dataset.tone]), l);
      assert.deepEqual(await lines('dot1'), [[W2, 'astra-2 · web/fix', T('질문 대기', 'Question waiting'), 'amber'], [W5, 'astra-3 · research/stage3', T('실패', 'Failed'), 'amber'], [W1, 'astra-1 · research/stage3', T('대기', 'Idle'), 'neutral']]);
      assert.deepEqual(await lines('dot2'), [[W3, 'p-1 · web/fix', T('시작 중', 'Starting'), 'amber']]);
      assert.equal(await text('[data-dw-fold="gone:dot1"]'), T('종료된 작업자 1', 'Ended workers 1'));
      await p.click('[data-dw-fold="gone:dot1"]');
      await count(5);
      assert.equal(await p.evaluate(s => !!document.querySelector(s + ' .dot-menu-btn'), item(W4)), false, 'nothing to do with a retired one');
      await p.click('[data-dw-fold="gone:dot1"]');
      await count(4);
      assert.equal(await p.evaluate(() => document.querySelector('.dot-find').hidden), true, 'no search for a few');
      const green = await p.evaluate(() => {
        const probe = document.createElement('span'); probe.className = 'dot-word'; probe.dataset.tone = 'ok'; document.querySelector('.dot-card').append(probe);
        const g = getComputedStyle(probe).color; probe.remove();
        return [...document.querySelectorAll('.dw-state')].filter(b => getComputedStyle(b).color === g).length;
      });
      assert.equal(green, 0, 'no worker state is drawn in green');

      // ----- A press opens everything else: requested model UNVERIFIED (never a running claim), effort, Dot-reported runtime, path, ID. -----
      assert(!(await text('#dots-panel')).includes('/root/w_astra_1'), 'path hidden until then');
      const more = await about(W1);
      assert(more.includes('/root/w_astra_1') && more.includes(W1));
      assert.match(more, ko ? /gpt-6\.2-astra · 요청한 값\(실제는 미확인\)[\s\S]*높음 \(미확인\)/ : /gpt-6\.2-astra · requested \(not verified\)[\s\S]*High \(not verified\)/i);
      assert.match(more, ko ? /마당이 확인할 수 없습니다/ : /Madang cannot check them/);
      assert.match(await about(W2), /running/);
      assert.match(await about(W3), ko ? /아직 보고 없음/ : /Not reported yet/);
      assert.equal(await p.evaluate(s => document.querySelector(s).getAttribute('aria-expanded'), `[data-dw-open="${W1}"]`), 'true');

      // ----- Copy: send command, an answer command for an open question, retire command and ID in the opened part. -----
      for (const s of [`[data-dw-more="${W1}"] [data-dw-copy="send"]`, `[data-dw-more="${W2}"] [data-dw-copy="send"]`, `[data-dw-more="${W1}"] [data-dw-copy="retire"]`, `[data-dw-more="${W1}"] [data-dw-copy="id"]`]) await p.click(s);
      await p.waitFor(() => window.__copies.length === 4, null, { what: 'copies' });
      // Copied commands name the immutable worker ID (dw…), never an alias that can be reused after retirement.
      assert.deepEqual(await p.evaluate(() => window.__copies.splice(0)), [
        `node madang.mjs dot send --job research/stage3 --worker ${W1} --brief-file <file>`,
        `node madang.mjs dot send --job web/fix --worker ${W2} --brief-file <file> --answer m77`,
        `node madang.mjs dot retire --job research/stage3 --worker ${W1}`, W1]);
      for (const id of [W1, W2, W3]) await p.click(`[data-dw-open="${id}"]`);

      // ----- Check: behind ⋯ of every worker that is not retired; one read-only request per press, then one re-read. -----
      assert.deepEqual((await menuOf(p, `dw:${W2}`)).map(x => x[0]), ko ? ['Dot에 상태 묻기', '답변 명령 복사', '작업자 끝내기…'] : ['Ask Dot for status', 'Copy answer command', 'End worker…']);
      await push('dot-worker-check', { body: { ok: true, workers: [{ id: W2, runtimeStatus: 'running' }] } });
      await push('dot-workers', list(ALL));
      await pickMenu(p, `dw:${W2}`, '[data-dw-check]');
      await p.waitFor(() => (window.__ops.bodies['dot-workers'] || []).length === 2 && !!document.querySelector('[data-label="dot1"] #dw-note'), null, { what: 'checked' });
      assert.deepEqual(await bodies('dot-worker-check'), [{ origin: ORIGIN, worker: W2, job: 'web/fix', dot: 'dot1' }]);
      assert.match(await text('#dw-note'), ko ? /astra-2의 상태를 Dot에 물었습니다[\s\S]*\(running\)/ : /Asked the Dot about astra-2[\s\S]*\(running\)/);
      assert.equal(await p.evaluate(() => document.activeElement?.dataset.menu), `dw:${W2}`, 'focus stays on its ⋯');

      // ----- Retire an idle worker: the dialog says it is for good and what cannot be known; confirm sends expectedState and expectedOpId. -----
      await retire(W1);
      await p.waitFor(() => !!document.querySelector('#dw-retire')?.open, null, { what: 'retire dialog' });
      assert.match(await text('#dw-retire-unverified'), ko ? /마당에서 더 쓰지 않으며 되돌릴 수 없습니다\. Dot 안에서 멈췄는지는 확인할 수 없습니다/
        : /stops using it for good; this cannot be undone\. Whether it stopped inside the Dot cannot be checked/);
      assert.equal(await p.evaluate(() => document.querySelector('#dw-retire-force')), null, 'no force choice for an idle worker');
      assert.equal(await p.evaluate(() => document.querySelector('#dw-retire-ok').disabled), false);
      await p.click('#dw-retire-cancel');
      await p.waitFor(() => !document.querySelector('#dw-retire'), null, { what: 'dialog closed' });
      assert.equal((await bodies('dot-worker-retire')).length, 0, 'cancel sends nothing');
      await retire(W1);
      await p.waitFor(() => !!document.querySelector('#dw-retire')?.open, null, { what: 'retire dialog again' });
      const after = [{ ...IDLE, state: 'retired' }, { ...BUSY, ends: { workers: 2, busy: 1, mark: 'm1' } }, SPAWNING, RETIRED, FAILED];
      await push('dot-worker-retire', { body: { ok: true, origin: ORIGIN, workers: [{ ...IDLE, state: 'retired' }], worker: { ...IDLE, state: 'retired' } } });
      await push('dot-workers', list(after));
      await p.click('#dw-retire-ok');
      await p.waitFor(() => (window.__ops.bodies['dot-workers'] || []).length === 3 && !!document.querySelector('#dw-note'), null, { what: 'retired' });
      assert.deepEqual((await bodies('dot-worker-retire'))[0], { origin: ORIGIN, worker: W1, expectedState: 'idle', expectedOpId: 'op-1', expectedEnds: '', force: false });
      assert.match(await text('#dw-note'), ko ? /확인할 수 없습니다/ : /cannot be checked/);
      assert.equal(await p.evaluate(s => !!document.querySelector(s), item(W1)), false, 'folded away with the retired ones');

      // ----- Retire a busy worker: confirm stays off until Force is checked; force and the current op are sent. -----
      await retire(W2);
      await p.waitFor(() => !!document.querySelector('#dw-retire')?.open, null, { what: 'busy dialog' });
      assert.equal(await p.evaluate(() => document.querySelector('#dw-retire-ok').disabled), true, 'confirm off while busy');
      assert.match(await text('#dw-retire'), ko ? /하던 일을 끊고 끝냅니다/ : /Cut off its work and end it/);
      // This one is a lead: those at work on its parts end with it.
      const team = ko ? /이 닷 리드가 맡긴 일도 함께 끝납니다\. 함께 끝나는 작업자: 2명 \(일하는 중 1명\)\./ : /The parts this lead asked for end with it\. Workers that end with it: 2 \(1 at work\)\./;
      assert.match(await text('#dw-retire-body'), team);
      await p.evaluate(() => document.querySelector('#dw-retire-ok').click());
      assert(await p.evaluate(() => !!document.querySelector('#dw-retire')?.open), 'still open after a disabled click');
      await p.click('#dw-retire-force');
      assert.equal(await p.evaluate(() => document.querySelector('#dw-retire-ok').disabled), false, 'confirm on after force');
      // More end with it by now: the server ends nobody, and it is asked anew with how it is.
      await push('dot-worker-retire', { body: { ok: false, error: 'worker_changed' } });
      await push('dot-workers', list(after.map(w => w.id === W2 ? { ...w, ends: { workers: 3, busy: 2, mark: 'm2' } } : w)));
      await p.click('#dw-retire-ok');
      await p.waitFor(() => (window.__ops.bodies['dot-workers'] || []).length === 4 && !!document.querySelector('#dw-retire')?.open, null, { what: 'asked once more' });
      assert.deepEqual((await bodies('dot-worker-retire'))[1], { origin: ORIGIN, worker: W2, expectedState: 'busy', expectedOpId: 'op-busy', expectedEnds: 'm1', force: true });
      assert.match(await text('#dw-retire-body'), ko ? /^그 사이 바뀌었습니다\. 다시 확인하세요\.[\s\S]*함께 끝나는 작업자: 3명 \(일하는 중 2명\)\./
        : /^This has changed meanwhile\. Check it once more\.[\s\S]*Workers that end with it: 3 \(2 at work\)\./);
      assert.equal(await p.evaluate(() => document.querySelector('#dw-retire-ok').disabled), true, 'to be agreed to anew');
      await p.click('#dw-retire-cancel');
      await p.waitFor(() => !document.querySelector('#dw-retire'), null, { what: 'given up' });
      // A spawning worker needs the same explicit choice.
      await retire(W3);
      await p.waitFor(() => !!document.querySelector('#dw-retire')?.open, null, { what: 'spawning dialog' });
      assert.equal(await p.evaluate(() => document.querySelector('#dw-retire-ok').disabled), true, 'confirm off while spawning');
      assert.doesNotMatch(await text('#dw-retire'), ko ? /함께 끝/ : /end with it/, 'nobody ends with this one');
      await p.key('Escape');
      await p.waitFor(() => !document.querySelector('#dw-retire'), null, { what: 'escape closes' });
      assert.equal((await bodies('dot-worker-retire')).length, 2);

      // ----- Refresh reads again; an uncertain outcome says why and makes the check the button on the line. -----
      await push('dot-workers', list([IDLE, BUSY, SPAWNING, RETIRED, { ...FAILED, attention: 'uncertain' }, IDLE2]));
      await p.click('[data-dot-refresh]');
      await p.waitFor(() => (window.__ops.bodies['dot-workers'] || []).length === 5, null, { what: 'refresh' });
      await p.waitFor(s => !!document.querySelector(s + ' .dw-uncertain'), item(W5), { what: 'uncertain hint' });
      assert(await p.evaluate(s => document.querySelector(s + ' .dot-fix [data-dw-check]').classList.contains('primary'), item(W5)), 'the check is offered when uncertain');

      // ----- A worker without a requested model or effort. -----
      assert.equal(await p.evaluate(s => document.querySelector(s).closest('[data-label]').dataset.label, item(W6)), 'dot2');
      assert.match(await about(W6), ko ? /요청값 없음 · 실제는 미확인[\s\S]*알 수 없음[\s\S]*\/root\/w_high_2/ : /Not requested · not verified[\s\S]*Unknown[\s\S]*\/root\/w_high_2/);
      await p.click(`[data-dw-open="${W6}"]`);
      // ----- End all of a (room, Dot), from the button beside its workers: counts every non-retired worker of the room; refused while any is busy or spawning. -----
      const bulkOf = () => p.evaluate(() => [...document.querySelectorAll('#dw-bulk li')].map(li => [li.closest('[data-label]').dataset.label, li.dataset.dwBulkJob, !!li.querySelector('button[data-dw-bulk]'), !!li.querySelector('[data-dw-bulk-blocked]')]));
      await p.click('[data-dw-bulk-open="dot2"]');
      await p.waitFor(() => !!document.querySelector('[data-label="dot2"] #dw-bulk'), null, { what: 'room list of dot2' });
      assert.deepEqual(await bulkOf(), [['dot2', 'web/fix', false, true], ['dot2', 'research/stage3', true, false]], 'one row per room of this Dot; busy or spawning ones get no button');
      await p.click('#dw-bulk > button');
      await p.waitFor(() => !document.querySelector('#dw-bulk') && document.activeElement?.dataset.dwBulkOpen === 'dot2', null, { what: 'closed, focus back' });
      await p.click('[data-dw-bulk-open="dot1"]');
      await p.waitFor(() => !!document.querySelector('[data-dw-bulk="research/stage3"]')?.offsetWidth, null, { what: 'room list' });
      assert.match(await text('#dw-bulk [data-dw-bulk-blocked="web/fix"]'), ko ? /작업 중이거나 시작 중인 것이 1개/ : /1 working or starting/);
      const bulk1 = '[data-label="dot1"] [data-dw-bulk="research/stage3"]';
      // idle W1 and failed W5 are both non-retired in research/stage3 on dot1.
      assert.match(await text(bulk1), ko ? /모두 끝내기…/ : /End all…/);
      await p.click(bulk1);
      await opened('room retire dialog');
      assert.equal(await text('#confirm-title'), T('research/stage3에 있는 dot1의 작업자를 모두 끝낼까요?', 'End all workers of dot1 in research/stage3?'));
      assert.match(await text('#confirm-body'), ko ? /작업자 2명을 끝냅니다[\s\S]*되돌릴 수 없습니다[\s\S]*확인할 수 없습니다/
        : /Ends 2 workers\.[\s\S]*cannot be undone[\s\S]*cannot be checked/);
      assert.equal(await p.evaluate(() => document.querySelector('#confirm-ok').className), 'danger-fill');
      await p.click('#confirm-cancel');
      await closed('room retire cancelled');
      assert.equal((await bodies('dot-worker-retire')).length, 2, 'cancel sends nothing');
      // The server ends whatever is there: with one that came meanwhile it is asked anew, and without a current list nothing is sent.
      const CAME = worker({ id: 'dw' + hex(9), alias: 'high-9', job: 'research/stage3', path: '/root/high_9', state: 'idle', opId: 'op-9', activeOpId: 'op-9' });
      const now = [IDLE, BUSY, SPAWNING, RETIRED, FAILED, IDLE2];
      const asBefore = async () => {
        assert.equal((await bodies('dot-worker-retire')).length, 2);
        await push('dot-workers', list(now));
        await p.click('[data-dot-refresh]');
        await p.waitFor(() => /2 workers|작업자 2명/.test(document.querySelector('[data-label="dot1"] [data-dw-bulk-job="research/stage3"]')?.textContent || '') && !document.querySelector('#dots-panel .spin'), null, { what: 'as before' });
      };
      await push('dot-workers', list([...now, CAME]));
      await p.click(bulk1);
      await opened('room retire dialog, one more');
      await p.click('#confirm-ok');
      await p.waitFor(w => document.querySelector('#confirm').open && document.querySelector('#confirm-body').innerText.startsWith(w), T('그 사이 바뀌었습니다. 다시 확인하세요.', 'This has changed meanwhile. Check it once more.'), { what: 'asked once more' });
      assert.match(await text('#confirm-body'), ko ? /작업자 3명을 끝냅니다/ : /Ends 3 workers\./);
      await opened('room retire dialog, asked once more');
      await p.click('#confirm-cancel');
      await closed('given up');
      await asBefore();
      await push('dot-workers', { status: 400, body: { error: 'x' } });
      await p.click(bulk1);
      await opened('room retire dialog, no list');
      await p.click('#confirm-ok');
      await p.waitFor(w => (document.querySelector('#dw-note')?.textContent || '').startsWith(w), T('지금 상태를 확인하지 못해 아무것도 하지 않았습니다.', 'Nothing was done: the current state could not be read.'), { what: 'nothing done' });
      await asBefore();
      await push('dot-worker-retire', { body: { ok: true, origin: ORIGIN, workers: [] } });
      await push('dot-workers', list(now), list([{ ...IDLE, state: 'retired' }, BUSY, SPAWNING, RETIRED, { ...FAILED, state: 'retired' }, IDLE2]));
      await p.click(bulk1);
      await opened('room retire dialog again');
      await p.click('#confirm-ok');
      await p.waitFor(() => (window.__ops.bodies['dot-worker-retire'] || []).length === 3 && !document.querySelector('[data-label="dot1"] [data-dw-bulk="research/stage3"]') && !!document.querySelector('#dw-note'), null, { what: 'room retired' });
      assert.deepEqual((await bodies('dot-worker-retire'))[2], { origin: ORIGIN, job: 'research/stage3', dot: 'dot1', all: true });
      assert.match(await text('#dw-note'), ko ? /research\/stage3에 있던 dot1[\s\S]*확인할 수 없습니다/ : /dot1 in research\/stage3[\s\S]*cannot be checked/);
      assert(await p.evaluate(s => !document.querySelector(s), bulk1), 'that room is gone from the list');

      const refresh = async (...answer) => { await push('dot-workers', ...answer); await p.click('[data-dot-refresh]'); };

      // ----- One whose result is being checked: its check ends with it, which takes the same choice, and the Dot is asked to stop the checker.
      await refresh(list(after.map(w => w.id === W5 ? { ...w, state: 'idle', effort: { requested: 'ultra' }, checkedBy: { worker: W2, task: 'm9' } } : w)));
      await p.waitFor((t) => document.querySelector(t[0])?.innerText.includes(t[1]), [item(W5), ko ? '확인 작업자가 보는 중' : 'its result is being checked'], { what: 'its state' });
      await retire(W5);
      await p.waitFor(() => !!document.querySelector('#dw-retire')?.open, null, { what: 'checked dialog' });
      assert.match(await text('#dw-retire-live'), ko ? /지금까지의 결과는 남습니다\. ChatGPT에도 확인 작업자와 서브에이전트를 멈추라고 요청합니다\. 이미 쓴 파일은 남습니다\.$/
        : /the result so far stays\. ChatGPT is asked to stop the checker and its subagents too\. Files already written stay\.$/);
      await p.click('#dw-retire-force');
      await push('dot-worker-retire', { body: { ok: false, error: 'worker_busy' } });
      await push('dot-workers', list(after));
      await p.click('#dw-retire-ok');
      await p.waitFor(() => (window.__ops.bodies['dot-worker-retire'] || []).length === 4, null, { what: 'sent' });
      assert.deepEqual((({ expectedState, force }) => [expectedState, force])((await bodies('dot-worker-retire'))[3]), ['idle', true]);
      await p.waitFor(t => !document.querySelector(t[0])?.innerText.includes(t[1]), [item(W5), ko ? '확인 작업자가 보는 중' : 'its result is being checked'], { what: 'read again' });

      // ----- A room goes by what the owner calls it, and its ID stands only among the details. -----
      const place = (project, workspace, name) => ({ room: { project, workspace, name } });
      await refresh(list([{ ...IDLE, ...place('Demo', false, 'Docs') }, { ...FAILED, ...place('프로젝트 없음', true, null) },
        { ...BUSY, ...place('프로젝트 없음', true, 'Review') }]));
      await p.waitFor(() => /Demo › Docs/.test(document.querySelector('[data-crew="dot1"]')?.textContent || ''), null, { what: 'named rooms' });
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('[data-crew="dot1"] .dw-sub')].map(e => e.textContent).sort()), ['Demo › Docs', T('프로젝트 없음', 'No project'), T('프로젝트 없음 › Review', 'No project › Review')].sort());

      // ----- Many: resting ones folded, the retired inside; a search over alias, room, ID and path. Many retired rows never push out one
      // that is still there. -----
      const N = i => 'dw' + i.toString(16).padStart(24, '0');
      const OLD = i => ({ ...RETIRED, id: N(i), alias: `gone-${i}`, retiredAt: new Date(1.7e12 + i * 1000).toISOString() });
      const REST = i => ({ ...IDLE, id: N(5000 + i), alias: `rest-${i}`, path: `/root/rest_${i}` });
      await refresh(list([...Array.from({ length: 1005 }, (_, i) => OLD(i)), BUSY, ...Array.from({ length: 6 }, (_, i) => REST(i))]));
      await p.waitFor(() => !!document.querySelector('[data-dw-fold="rest:dot1"]'), null, { what: 'resting ones folded' });
      assert.deepEqual([(await lines('dot1')).map(x => x[0]), await text('[data-dw-fold="rest:dot1"]')], [[W2], T('쉬는 작업자 6', 'Resting workers 6')]);
      await p.click('[data-dw-fold="rest:dot1"]');
      await p.waitFor(() => !!document.querySelector('[data-part="rest:dot1"] [data-dw-fold="gone:dot1"]'), null, { what: 'the retired ones inside' });
      assert.equal((await lines('dot1')).length, 7);
      await p.click('[data-dw-fold="rest:dot1"]');
      assert.equal(await p.evaluate(() => document.querySelector('.dot-find').hidden), false, 'search once there are many');
      await p.type('#dw-q', 'rest-3');
      await p.waitFor(() => document.querySelectorAll('[data-crew="dot1"] .dw-item').length === 1, null, { what: 'found by alias' });
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'dw-q', 'focus stays in the search field');
      for (const [q, id] of [['web/fix', W2], [N(5004), N(5004)], ['/root/rest_5', N(5005)], ['gone-1004', N(1004)]]) {
        await find(q);
        await p.waitFor(id => { const l = [...document.querySelectorAll('[data-crew="dot1"] .dw-item')]; return l.length === 1 && l[0].dataset.dwId === id; }, id, { what: `found ${q}` });
      }
      await find('gone-0');
      await p.waitFor(() => !document.querySelector('[data-crew="dot1"] .dw-item'), null, { what: 'gone-0 is not listed' });
      assert.equal(await p.evaluate(() => !!document.querySelector('#dw-none')), true, 'said that nothing matches');
      await find('');
      await refresh(list([IDLE, BUSY, IDLE2]));
      await p.waitFor(s => !!document.querySelector(s), item(W6), { what: 'workers again for widths' });

      // ----- Widths: no horizontal scroll. -----
      for (const id of [W2, W6]) await about(id);
      for (const [width, mobile] of [[1280, false], [390, true], [320, true]]) {
        await p.resize(width, 820, mobile);
        await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const over = await p.evaluate(() => [document.documentElement.scrollWidth - innerWidth,
          ...document.querySelectorAll('#dot-hub, .dot-card')].map(e => typeof e === 'number' ? e : e.scrollWidth - e.clientWidth));
        assert(over.every(x => x <= 1), `${lang} overflow at ${width}: ${over}`);
      }
      await p.resize(1280, 900, false);

      // ----- Automation and keys: Local lead keys (24h), then Agent and lead keys. Issuing stays in the CLI. -----
      const KEY = (id, label, kind, more = {}) => ({ id, label, kind, rooms: [], bound: false, createdAt: '2026-12-01T09:00:00Z', lastUsedAt: null, expiresAt: null, state: 'active', ...more });
      const K1 = KEY('key-agent-1', 'codex', 'agent', { rooms: ['web/fix'], lastUsedAt: '2026-12-18T09:00:00Z' });
      const K2 = KEY('key-lead-1', 'lead-a', 'lead', { expiresAt: '2099-01-01T00:00:00Z' });
      // A key a local lead got by itself: its room is its name, never the made-up label.
      const KL = KEY('key-auto-1', 'auto_' + 'a1'.repeat(12), 'lead', { rooms: ['web/lead'], expiresAt: '2099-01-01T00:00:00Z' });
      const K3 = KEY('key-old-1', 'gone', 'agent', { state: 'revoked' });
      // The server's state decides, even when the expiry is still ahead; an unknown state is never shown as active.
      const K4 = KEY('key-exp-1', 'late', 'lead', { state: 'expired', expiresAt: '2099-01-01T00:00:00Z' });
      const K5 = KEY('key-odd-1', 'odd', 'agent', { state: 'paused' });
      await push('keys-list', { body: { ok: true, keys: [K1, K2, KL, K3, K4, K5] } });
      await p.click('#tab-automation');
      await p.waitFor(() => document.querySelectorAll('#keys-list [data-key-id]').length === 3, null, { what: 'keys' });
      assert.deepEqual(await bodies('keys-list'), [{ origin: ORIGIN }]);
      assert.equal(await text('#lead-title'), T('로컬 리드 키(24시간)', 'Local lead keys (24h)'));
      const local = await text('#keys-list [data-key-id="key-auto-1"]');
      assert.match(local, ko ? /web\/lead[^]*로컬 리드 키/ : /web\/lead[^]*Local lead key/);
      assert.doesNotMatch(local, /auto_/);
      // The switch is in plain view. Turning on asks once, writes once, and moves only when the Host has answered.
      const isOn = () => p.evaluate(() => document.querySelector('#lead-switch').checked);
      await p.waitFor(() => document.querySelector('#lead-switch:not([aria-disabled])')?.offsetWidth > 0, null, { what: 'the switch, without opening anything' });
      assert.equal(await isOn(), false);
      await p.click('#lead-switch');
      await opened('turn on dialog');
      assert.equal(await text('#confirm-title'), T('로컬 리드 키를 켤까요?', 'Turn on local lead keys?'));
      await p.click('#confirm-cancel');
      await closed('turn on cancelled');
      assert.equal(await isOn(), false);
      const writes = async () => (await bodies('lead-policy')).filter(b => b.revision);
      assert.deepEqual(await writes(), [], 'cancel writes nothing');
      await push('lead-policy', { body: { origin: ORIGIN, enabled: true, revision: 'r2' } });
      await p.click('#lead-switch');
      await opened('turn on dialog again');
      await p.click('#confirm-ok');
      await p.waitFor(() => document.querySelector('#lead-switch').checked && document.querySelector('#lead-msg').dataset.tone === 'ok', null, { what: 'on' });
      if (process.env.MADANG_TEST_SHOTS) for (const [name, w, m] of [['pc', 1280, false], ['phone', 390, true]]) {
        await p.resize(w, 1000, m);
        await p.evaluate(() => document.querySelector('#auto-scope').scrollIntoView());
        writeFileSync(join(process.env.MADANG_TEST_SHOTS, `lead-${lang}-${name}.png`), await p.screenshot());
        await p.resize(1280, 900, false);
      }
      // Off needs no question. A failed write leaves the switch as it was, says why and reads again.
      await push('lead-policy', { status: 400, body: { error: 'no' } }, { body: { origin: ORIGIN, enabled: true, revision: 'r3' } });
      await p.click('#lead-switch');
      await p.waitFor(() => document.querySelector('#lead-msg').dataset.tone === 'bad' && !!document.querySelector('#lead-switch:not([aria-disabled])'), null, { what: 'write failed' });
      assert.equal(await isOn(), true);
      await push('lead-policy', { body: { origin: ORIGIN, enabled: false, revision: 'r4' } });
      await p.click('#lead-switch');
      await p.waitFor(() => !document.querySelector('#lead-switch').checked && document.querySelector('#lead-msg').dataset.tone === 'ok', null, { what: 'off' });
      assert.deepEqual((await writes()).map(b => [b.revision, b.enabled]), [['r1', true], ['r2', false], ['r3', false]]);
      assert.equal(await text('#keys-title'), T('에이전트·리드 키', 'Agent and lead keys'));
      assert(await p.evaluate(() => !!(document.querySelector('#lead-hub').compareDocumentPosition(document.querySelector('#keys-hub')) & Node.DOCUMENT_POSITION_FOLLOWING)), 'lead keys first');
      assert.match(await text('#keys-cli'), ko ? /새 키는 코딩 도구가 만듭니다/ : /A coding tool makes new keys/);
      assert.match(await text('#auto-scope'), ko ? /Dot 작업자는 이 PC 설정 → Dot에 있습니다/ : /Dot workers are in This PC settings → Dot/);
      assert(await p.evaluate(() => !document.querySelector('#dot-hub')), 'no Dot cards here');
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#keys-old [data-key-id]')].map(li => li.dataset.keyId + '=' + li.dataset.state)),
        ['key-old-1=revoked', 'key-exp-1=expired', 'key-odd-1=expired'], 'revoked, expired and unknown keys folded away');
      assert.equal(await p.evaluate(() => document.querySelectorAll('[data-key-revoke]').length), 3, 'Revoke only on live keys');
      await p.click('[data-key-revoke="key-auto-1"]');
      await opened('revoke dialog for a local lead');
      assert.equal(await text('#confirm-title'), T('web/lead의 키를 취소할까요?', 'Revoke the key for web/lead?'));
      assert.match(await text('#confirm-body'), ko ? /스스로 받지 못합니다/ : /will not get a key by itself again/);
      await p.click('#confirm-cancel');
      await closed('local lead kept');
      // Revoke: Cancel sends nothing; confirming sends {origin, keyId} once and reads the list again.
      await p.click('[data-key-revoke="key-agent-1"]');
      await opened('revoke dialog');
      assert.equal(await text('#confirm-title'), T('codex의 키를 취소할까요?', 'Revoke the key for codex?'));
      assert.match(await text('#confirm-body'), ko ? /되돌릴 수 없습니다/ : /cannot be undone/);
      assert.equal(await p.evaluate(() => document.querySelector('#confirm-ok').className), 'danger-fill');
      await p.click('#confirm-cancel');
      await closed('revoke cancelled');
      assert.equal((await bodies('key-revoke')).length, 0, 'cancel sends nothing');
      await push('key-revoke', { body: { ok: true } });
      await push('keys-list', { body: { ok: true, keys: [{ ...K1, state: 'revoked' }, K2, K3] } });
      await p.click('[data-key-revoke="key-agent-1"]');
      await opened('revoke dialog again');
      await p.click('#confirm-ok');
      await p.waitFor(() => document.querySelector('#keys-msg')?.dataset.tone === 'ok' && document.querySelectorAll('#keys-list [data-key-id]').length === 1, null, { what: 'revoked' });
      assert.deepEqual(await bodies('key-revoke'), [{ origin: ORIGIN, keyId: 'key-agent-1' }]);
      assert.equal((await bodies('keys-list')).length, 2);
      assert.equal(await p.evaluate(() => document.querySelector('#keys-old [data-key-id="key-agent-1"]')?.dataset.state), 'revoked', 'revoked after the re-read');
      // Refresh: a revoked key stays revoked.
      await push('keys-list', { body: { ok: true, keys: [{ ...K1, state: 'revoked' }, K2, K3] } });
      await p.click('#keys-refresh');
      await p.waitFor(() => (window.__ops.bodies['keys-list'] || []).length === 3 && !document.querySelector('#keys-refresh[aria-busy]'), null, { what: 'keys refreshed' });
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#keys-list [data-key-id]')].map(li => li.dataset.keyId)), ['key-lead-1'], 'revoked key never active after refresh');
      assert.equal(await p.evaluate(() => document.querySelectorAll('[data-key-revoke="key-agent-1"]').length), 0);
      // Release label: an invalid label is caught on the page; a valid one is confirmed and sent once.
      await p.click('#keys-release > summary');
      await p.type('#keys-label', '-bad');
      await p.click('#keys-label-release');
      await p.waitFor(() => !!document.querySelector('#keys-label-err'), null, { what: 'label refused on the page' });
      assert.equal((await bodies('label-release')).length, 0);
      await p.evaluate(() => { const i = document.querySelector('#keys-label'); i.value = 'lead-a'; i.dispatchEvent(new Event('input')); });
      await push('label-release', { body: { ok: true, label: 'lead-a', released: true } });
      await push('keys-list', { body: { ok: true, keys: [K2, K3] } });
      await p.click('#keys-label-release');
      await opened('release dialog');
      assert.equal(await text('#confirm-title'), T('lead-a 라벨을 해제할까요?', 'Release the label lead-a?'));
      await p.click('#confirm-ok');
      await p.waitFor(() => document.querySelector('#keys-msg')?.dataset.tone === 'ok' && /lead-a/.test(document.querySelector('#keys-msg').innerText), null, { what: 'released' });
      assert.deepEqual(await bodies('label-release'), [{ origin: ORIGIN, label: 'lead-a' }]);
      assert.equal(await text('#keys-msg'), T('lead-a 라벨을 해제했습니다.', 'Released the label lead-a.'));
      // A label that was not held: {ok: true, released: false} is a neutral note, neither an error nor a release.
      await p.evaluate(() => { const i = document.querySelector('#keys-label'); i.value = 'free-1'; i.dispatchEvent(new Event('input')); });
      await push('label-release', { body: { ok: true, label: 'free-1', released: false } });
      await push('keys-list', { body: { ok: true, keys: [K2, K3] } });
      await p.click('#keys-label-release');
      await opened('release dialog (free)');
      await p.click('#confirm-ok');
      await p.waitFor(() => document.querySelector('#keys-msg')?.dataset.tone === 'info', null, { what: 'already free' });
      assert.equal(await text('#keys-msg'), T('이미 비어 있는 라벨입니다: free-1.', 'That label was already free: free-1.'));
      assert.equal(await p.evaluate(() => document.querySelector('#keys-label').value), '', 'the field clears as after a release');
      // What is written while one is released is the next one: it stays.
      const write = text => p.evaluate(t => { const i = document.querySelector('#keys-label'); i.value = t; i.dispatchEvent(new Event('input')); }, text);
      await write('free-1');
      await push('label-release', { wait: true, body: { ok: true, label: 'free-1', released: false } });
      await push('keys-list', { body: { ok: true, keys: [K2, K3] } });
      await p.click('#keys-label-release');
      await opened('release dialog (one more)');
      await p.click('#confirm-ok');
      await p.waitFor(() => window.__ops.held?.length, null, { what: 'the release under way' });
      await write('lead-b');
      await p.evaluate(() => window.__ops.release());
      await p.waitFor(() => !document.querySelector('#keys-label-release').disabled, null, { what: 'released' });
      await p.waitFor(() => window.__ops.inflight === 0);
      assert.equal(await p.evaluate(() => document.querySelector('#keys-label').value), 'lead-b', 'what was written meanwhile');
      await write('');
      assert(!/key-agent-1|sk-[A-Za-z0-9]/.test(await text('#keys-list')), 'no key value or full ID in the list');

      // ----- A reload on Automation and keys keeps that exact tab. -----
      assert.equal((await bodies('dot-worker-check')).length, 1, 'never resent before leaving this page');
      await p.evaluate(() => { window.__old = true; });
      await p.send('Page.reload', {});
      await p.waitFor(() => !window.__old && document.readyState === 'complete', null, { what: 'reload (automation)' });
      await p.waitFor(() => document.querySelector('#tab-automation')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('#keys-hub'), null, { what: 'automation kept after reload' });
      assert.equal(await p.evaluate(() => history.state?.madangTab), 'automation');

      // ----- Security and devices: Disconnect all Dots behind a danger confirmation. -----
      await p.click('#tab-security');
      await p.waitFor(() => !!document.querySelector('#sec-revoke-all')?.offsetWidth, null, { what: 'emergency card' });
      assert(await p.evaluate(() => !document.querySelector('#m-body [data-dot-remove]') && !document.querySelector('#m-body').innerText.includes('ChatGPT · dot1')), 'the Dots are in their own tab');
      await p.click('[data-key="sec-lock"]');
      await opened('lock dialog');
      assert.match(await text('#confirm-body'), ko ? /모든 Dot과 ChatGPT 커넥터\(OAuth\) 접근도 멈춥니다/ : /every Dot and ChatGPT connector \(OAuth\) access pauses too/);
      await p.click('#confirm-cancel');
      await closed('lock cancelled');
      await p.click('#sec-revoke-all');
      await opened('revoke-all dialog');
      assert.equal(await text('#confirm-title'), T('모든 Dot 연결을 해제할까요?', 'Disconnect all Dots?'));
      assert.match(await text('#confirm-body'), ko ? /확인할 수 없습니다/ : /cannot be checked/);
      assert.equal(await text('#confirm-ok'), T('모든 Dot 연결 해제', 'Disconnect all Dots'));
      assert.equal(await p.evaluate(() => document.querySelector('#confirm-ok').className), 'danger-fill');
      await p.click('#confirm-cancel');
      await closed('revoke-all cancelled');
      assert.equal((await bodies('dot-revoke-all')).length, 0, 'cancel sends nothing');
      await push('dot-revoke-all', { body: { ok: true, cloudRevoked: 1 } });
      await p.click('#sec-revoke-all');
      await opened('revoke-all dialog again');
      await p.click('#confirm-ok');
      await p.waitFor(() => (window.__ops.bodies['dot-revoke-all'] || []).length === 1 && !document.querySelector('[aria-busy="true"]'), null, { what: 'revoke-all sent' });
      assert.deepEqual(await bodies('dot-revoke-all'), [{ origin: ORIGIN }]);
      await p.click('#tab-dots');
      await p.waitFor(() => document.querySelector('#tab-dots')?.getAttribute('aria-selected') === 'true', null, { what: 'to the Dot tab' });

      // ----- Connection and startup: the management port, a pointer for the master password, storage shown read only. -----
      await push('archive-status', { body: { ok: true, status: { totalBytes: 12 * 1048576, softCapBytes: 400 * 1048576, capBytes: 500 * 1048576, keepDays: 365, minSeqKept: 1, archivedUpTo: 0, prunedUnarchivedUpTo: 0, dueUpToSeq: 9, dueCount: 3, dueBytes: 2048, token: 'never-shown', dataPath: 'C:/never' } } });
      await p.click('#tab-server');
      await p.waitFor(() => !!document.querySelector('#archive-rows'), null, { what: 'archive status' });
      assert.deepEqual(await bodies('archive-status'), [{ origin: ORIGIN }]);
      const arch = await text('#archive-rows');
      assert(arch.includes('12 MB / 500 MB') && arch.includes(T('3개 (2 KB)', '3 (2 KB)')) && !/never-shown|C:\/never|token|dataPath|totalBytes|keepDays/.test(arch), arch);
      assert(await p.evaluate(() => !!document.querySelector('#port-card') && !!document.querySelector('#recovery-where #recovery-open')), 'port here, password in Security and devices');
      assert(await p.evaluate(() => !document.querySelector('#m-body button[data-archive], #m-body [data-archive-room]')), 'nothing to archive here');

      assert.equal((await bodies('dot-revoke-all')).length, 1, 'never resent before leaving this page');

      assert.deepEqual(p.errors, []);
      console.log(`PASS ${lang}: Dot workers in the card of their Dot, those that need something first, folds and search, neutral/live/amber badges without green, kind badges, effort chips, `
        + 'requested model UNVERIFIED, no requested model, copies, path only in Technical details, Check, Retire confirm with busy/spawning force guard, bulk retire per (room, Dot) with busy guard, '
        + 'many retired rows, '
        + 'Automation and keys with Revoke and Release label, Disconnect all Dots confirm');
    } finally {
      await p.close();
    }

    // ----- Regression: Overview reads dot-status first, then the Dot tab opens without Refresh. The
    // workers are read at once. -----
    const o = await openPage(browser.cdp);
    try {
      const pre = { origin: ORIGIN, dots: [{ label: 'dot1', connections: 1, subscriptions: 1, pending: 0, role: 'workers', roleRevision: 'e'.repeat(64) }] };
      await o.send('Page.addScriptToEvaluateOnNewDocument', { source: harness });
      await o.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        window.__ops.push('dot-status', {body: ${JSON.stringify(pre)}});
        window.__ops.push('dot-workers', {body: {ok: true, origin: ${JSON.stringify(ORIGIN)}, workers: []}});` });
      await o.goto(service.link('home'));
      const text = sel => o.evaluate(s => document.querySelector(s)?.innerText ?? null, sel);
      const bodies = op => o.evaluate(x => window.__ops.bodies[x] || [], op);
      await o.waitFor(() => !!document.querySelector('#dot-sum #dot-rows [data-label="dot1"]') && !!document.querySelector('#dot-open'), null, { what: 'Overview dot-status' });
      assert.equal((await bodies('dot-status')).length, 1);
      assert.deepEqual(await bodies('dot-workers'), [], 'Overview does not read Dot workers');
      await o.click('#tab-dots');
      await o.waitFor(() => !!document.querySelector('#dot-labels [data-label="dot1"] [data-role-switch="dot1"]') && !!document.querySelector('[data-crew="dot1"] .hint'),
        null, { what: 'Dot row and Dot workers without Refresh' });
      assert.equal((await bodies('dot-status')).length, 1, 'no Refresh');
      assert.deepEqual(await bodies('dot-workers'), [{ origin: ORIGIN, includeRetired: true }], 'Dot workers read once');
      const row = '#dot-labels [data-label="dot1"]';
      assert.equal((await menuOf(o, 'dot:dot1')).at(-1)[1], 'dotRemove', 'deleting it is behind its ⋯');
      assert.match(await text('[data-crew="dot1"] .hint'), ko ? /작업자가 없습니다/ : /No workers/);
      await o.waitFor(() => window.__ops.inflight === 0, null, { what: 'Dot reads settled' });
      assert.deepEqual(o.errors, []);
      console.log(`PASS ${lang}: Overview → Dot tab without Refresh reads Dot workers`);
    } finally {
      await o.close();
    }

    // ----- Server drift and refresh races: bulk retire after a server switch sends nothing; a refresh asked for during
    // a read runs right after it. -----
    const r = await openPage(browser.cdp);
    try {
      await r.send('Page.addScriptToEvaluateOnNewDocument', { source: statusClock });
      await r.send('Page.addScriptToEvaluateOnNewDocument', { source: harness });
      await r.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        window.__ops.push('dot-workers', ${JSON.stringify(list([IDLE, FAILED]))});` });
      await r.goto(service.link('providers'));
      const text = sel => r.evaluate(x => document.querySelector(x)?.innerText ?? null, sel);
      const bodies = op => r.evaluate(x => window.__ops.bodies[x] || [], op);
      const push = (op, ...a) => r.evaluate(([x, a]) => window.__ops.push(x, ...a), [op, a]);
      const reads = () => r.evaluate(() => (window.__ops.bodies['dot-workers'] || []).length);
      await r.waitFor(() => !!document.querySelector('#tab-dots'), null, { what: 'Dot tab' });
      await r.click('#tab-dots');
      await r.waitFor(() => document.querySelectorAll('.dot-crew .dw-item').length === 2, null, { what: 'workers' });
      // One room with nobody at work: asked at once, without a list to pick from.
      await r.click('[data-dw-bulk-open="dot1"]');
      await r.waitFor(() => !!document.querySelector('#confirm')?.open, null, { what: 'bulk dialog' });
      // The poll switches servers while the dialog is open; the new server has the same (room, Dot) pair.
      await push('dot-status', { body: { origin: OTHER, dots: [{ label: 'dot1', connections: 1, subscriptions: 1, pending: 0, role: 'workers', roleRevision: 'a'.repeat(64) }] } });
      await push('dot-workers', list([IDLE, FAILED]), list([IDLE, FAILED]));
      const tick = () => r.evaluate(() => window.__tickStatus());
      await r.evaluate(o => { window.__ops.status.origin = o; }, OTHER);
      await tick();
      await r.waitFor(o => (window.__ops.bodies['dot-workers'] || []).some(b => b.origin === o), OTHER, { what: 'new server read' });
      await r.click('#confirm-ok');
      await r.waitFor(() => !document.querySelector('#confirm')?.open && !!document.querySelector('#dw-note'), null, { what: 'drift note' });
      assert.equal(await text('#dw-note'), T('그 사이 바뀌어 아무것도 하지 않았습니다. 지금 상태를 보고 다시 하세요.', 'It has changed meanwhile, so nothing was done. Look at it as it is now, then try again.'));
      await tick();
      assert.equal((await bodies('dot-worker-retire')).length, 0, 'nothing retired after a server switch');

      // The status poll leaves the card alone while nothing in it changed, so a press, a selection or an open list survives it.
      const pollsNow = () => r.evaluate(() => window.__ops.polls || 0);
      await r.waitFor(() => window.__ops.inflight === 0 && !!document.querySelector('#dot-labels [data-label="dot1"]'), null, { what: 'settled' });
      await r.evaluate(() => { window.__toggle = document.querySelector('[data-menu="dot:dot1"]'); });
      let polled = await pollsNow();
      for (let i = 0; i < 3; i++) await tick();
      assert.equal(await pollsNow(), polled + 3, 'three completed status reads');
      assert.equal(await r.evaluate(() => document.querySelector('[data-menu="dot:dot1"]') === window.__toggle), true, 'same button after three polls');
      // An answer that does change the card waits until a press in progress is over: the click is not lost.
      await push('dot-workers', { wait: true, ...list([{ ...IDLE, alias: 'renamed-1' }, FAILED]) });
      await r.evaluate(async () => { (await import('/tabs/work.js')).loadDw(); });
      await r.waitFor(() => (window.__ops.held || []).length === 1, null, { what: 'a read under way' });
      const spot = await r.waitFor(() => {
        const e = window.__toggle;
        e.scrollIntoView({ block: 'center', behavior: 'instant' });
        const b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
        return e.isConnected && e.contains(document.elementFromPoint(x, y)) && { x, y };
      }, null, { what: 'the menu button is under the pointer' });
      const mouse = type => r.send('Input.dispatchMouseEvent', { type, ...spot, button: 'left', clickCount: 1 });
      await mouse('mousePressed');
      await r.evaluate(() => window.__ops.release());
      polled = await pollsNow();
      await r.evaluate(() => { window.__pressPoll = window.__tickStatus(); });
      await r.waitFor(n => (window.__ops.polls || 0) >= n + 1, polled, { what: 'a poll during the press' });
      assert.doesNotMatch(await r.evaluate(() => document.querySelector('#dot-hub').textContent), /renamed-1/, 'nothing moves under the finger');
      await mouse('mouseReleased');
      await r.evaluate(() => window.__pressPoll);
      await r.waitFor(() => !!document.querySelector('#dot-menu'), null, { what: 'the press counted' });
      await r.waitFor(() => /renamed-1/.test(document.querySelector('#dot-hub').textContent), null, { what: 'the answer shows right after' });
      await r.key('Escape');
      // The rest of this part starts from the list it had.
      await push('dot-workers', list([IDLE, FAILED]));
      await r.click('[data-dot-refresh]');
      await r.waitFor(() => !/renamed-1/.test(document.querySelector('#dot-hub').textContent), null, { what: 'first list again' });

      // A button that stays on the page while the workers change goes by them as they are now: how many it asks about, and whether there is a
      // room to pick first. One that copies an answer belongs to its question: with the next question there is another one.
      const CAME = { ...IDLE, id: W6, alias: 'astra-6', opId: 'op-6', activeOpId: 'op-6' }, ASKS = { ...BUSY, job: 'research/stage3' };
      const there = async (button, same, ...workers) => {
        await push('dot-workers', list(workers));
        const stayed = await r.evaluate(async s => { const was = document.querySelector(s); await (await import('/tabs/work.js')).loadDw({ quiet: true }); return was === document.querySelector(s); }, button);
        assert.deepEqual([stayed, await r.evaluate(() => document.querySelectorAll('.dot-crew .dw-item').length)], [same, workers.length], `the workers changed, the button is ${same ? 'the same' : 'another'} one`);
      };
      const bulk = '[data-dw-bulk-open="dot1"]', copy = `[data-dw-more="${W2}"] [data-dw-copy="send"]`;
      await there(bulk, true, IDLE, FAILED, CAME);
      await r.click(bulk);
      await r.waitFor(() => !!document.querySelector('#confirm')?.open, null, { what: 'bulk dialog for three' });
      assert.match(await text('#confirm-body'), ko ? /작업자 3명을 끝냅니다/ : /Ends 3 workers\./);
      await r.click('#confirm-cancel');
      await r.waitFor(() => !document.querySelector('#confirm')?.open, null, { what: 'bulk dialog closed' });
      await there(bulk, true, IDLE, FAILED, ASKS);
      await r.click(bulk);
      await r.waitFor(() => !!document.querySelector('#dw-bulk [data-dw-bulk-blocked="research/stage3"]') && !document.querySelector('#confirm')?.open, null, { what: 'one is at work: the rooms' });
      await r.click('#dw-bulk > button');
      await r.click(`[data-dw-open="${W2}"]`);
      await r.waitFor(s => !!document.querySelector(s)?.offsetWidth, copy, { what: 'the opened worker' });
      await there(copy, false, IDLE, FAILED, { ...ASKS, attentionMessageId: 'm78' });
      await r.click(copy);
      await r.waitFor(() => window.__copies.length === 1, null, { what: 'copied' });
      assert.match(await r.evaluate(() => window.__copies.splice(0)[0]), / --answer m78$/);
      await there(bulk, true, IDLE, FAILED);

      // A refresh asked for while a read is in flight (the one after a retire) runs right after it, on the same server.
      await r.waitFor(() => window.__ops.inflight === 0 && !!document.querySelector('#dot-labels [data-label="dot1"]'), null, { what: 'new server settled' });
      const before = await reads();
      await push('dot-workers', { wait: true, ...list([IDLE, FAILED]) }, list([{ ...IDLE, state: 'retired' }, FAILED]));
      await r.evaluate(() => document.querySelector('[data-dot-refresh]').click());
      await r.waitFor(n => (window.__ops.bodies['dot-workers'] || []).length === n, before + 1, { what: 'read in flight' });
      await push('dot-worker-retire', { body: { ok: true, origin: OTHER, workers: [{ ...IDLE, state: 'retired' }], worker: { ...IDLE, state: 'retired' } } });
      await pickMenu(r, `dw:${W1}`, '[data-dw-retire]');
      await r.waitFor(() => !!document.querySelector('#dw-retire')?.open, null, { what: 'retire dialog' });
      await r.click('#dw-retire-ok');
      await r.waitFor(() => (window.__ops.bodies['dot-worker-retire'] || []).length === 1, null, { what: 'retire sent' });
      await r.evaluate(() => window.__ops.release());
      await r.waitFor(id => !document.querySelector(`#dot-hub [data-dw-id="${id}"]`), W1, { what: 'trailing read shows it gone' });
      assert.equal(await reads(), before + 2, 'exactly one trailing read');
      assert((await bodies('dot-workers')).slice(before).every(b => b.origin === OTHER), 'trailing read on the same server');
      assert.deepEqual(r.errors, []);
      console.log(`PASS ${lang}: bulk retire after a server switch sends nothing, trailing refresh after a retire`);
    } finally {
      await r.close();
      await service.stop();
    }
  }
} finally {
  await browser.close();
  // A Chromium/Edge profile lock that outlives the browser on Windows must never mask a test error or fail a passing run.
  try { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
