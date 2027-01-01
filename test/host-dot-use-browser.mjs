// Opt-in Edge/Chrome check of the cards of This PC settings → Dot, in Korean and English: turning a Dot on asks for the
// instructions once and off says what is deleted with it, who looks at a finished result (protocols.dotLook, with a refusal and
// lost answers), a one-time code offered twice, and how the open tab stays current by itself: a change in the counts, a background
// read that fails, and a server that is away. Zero, one and three Dots, desktop and phone width.
// Real settings API on isolated homes; the page's fetch answers the Dot reads and changes itself from synthetic data, so
// no Dot, server, network or setting of the user is touched. DOT_SHOTS=<folder> also writes screenshots.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launchBrowser, menuOf, openPage, overflowReport } from './console-browser.mjs';

const source = resolve(import.meta.dirname, '..');
const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const shots = process.env.DOT_SHOTS ? resolve(process.env.DOT_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });
const base = mkdtempSync(join(tmpdir(), 'madang-dot-use-'));
const INSTRUCTIONS = JSON.parse(readFileSync(join(source, 'host/instructions.json'), 'utf8'))['dot/START.md'];
const ORIGIN = 'https://dots.example.invalid';

// The page's fetch: a small server kept in window.__s. The status is asked for every 250 ms instead of every 20 s.
const harness = `
  const si = window.setInterval;
  window.setInterval = (fn, ms, ...a) => si(fn, ms === 20000 ? 250 : ms, ...a);
  const realNow = Date.now.bind(Date);
  Date.now = () => realNow() + (window.__s?.skew || 0);
  window.__copies = [];
  Object.defineProperty(navigator, 'clipboard', {value: {writeText: async t => { window.__copies.push(t); }}});
  window.__s = {online: true, dots: [], workers: [], calls: {}, bodies: [], failList: false, skew: 0, plan: null};
  const real = window.fetch.bind(window), away = {error: '마당 서버에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.'};
  const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  window.fetch = async (url, init) => {
    const s = window.__s, op = String(url).match(/\\/local\\/([a-z-]+)$/)?.[1], origin = ${JSON.stringify(ORIGIN)};
    if (op) s.calls[op] = (s.calls[op] || 0) + 1;
    const body = init?.body ? JSON.parse(init.body) : {};
    if (op === 'dot-status' && s.failStatus) return json(away, 400);
    if (op === 'dot-status') return json({origin, mark: JSON.stringify(s.dots), dots: s.dots});
    if (op === 'dot-role') {
      const d = s.dots.find(x => x.label === body.label);
      d.role = body.role;
      if (body.role === 'off') for (const w of s.workers) if (w.dot === d.label) w.state = 'retired';
      return json({origin, mark: JSON.stringify(s.dots), dots: s.dots});
    }
    if (op === 'dot-workers') return s.failList ? json(away, 400) : json({ok: true, origin, workers: s.workers});
    if (op === 'dot-look') {
      s.bodies.push(body);
      const d = s.dots.find(x => x.label === body.dot), plan = s.plan || {};
      if (body.look !== undefined) {
        if (plan.code) return json({ok: false, error: plan.code});
        if (!plan.lost || plan.applied) d.dotLook = body.look;
        if (plan.lost) return json({error: '서버가 응답하지 않습니다. 잠시 뒤 다시 확인하세요.', kind: 'unreachable'}, 400);
      }
      return json({ok: true, dot: body.dot, look: d.dotLook});
    }
    const r = await real(url, init);
    if (op !== 'status') return r;
    const up = s.dots.filter(d => d.connections > 0);
    return json({...await r.json(), online: s.online, dotStatusAvailable: true, dotWorkersAvailable: true, localOperationsAvailable: true, canReset: true, origin,
      dotCounts: {mark: JSON.stringify(s.dots), connected: up.length, enabled: up.filter(d => d.role === 'workers').length, checkedAt: new Date(Date.now()).toISOString()}}, r.status);
  };
`;

let n = 0;
const dotRow = (label, over = {}) => ({ label, connections: 1, subscriptions: 1, pending: 0, role: 'workers', roleRevision: 'a'.repeat(64), dotLook: 'new', ...over });
const worker = (alias, o = {}) => { const id = 'dw' + (++n).toString(16).padStart(24, '0'); return { id, rootId: 'dr' + '1'.repeat(24), dot: 'dot1', job: 'web/fix', alias, attention: null, attentionMessageId: null, activeTaskId: null, activeOpId: 'op-' + n, path: '/root/' + alias.replace('-', '_'), state: 'idle', controlledBy: 'owner',
  model: { requested: 'gpt-6.2-astra' }, effort: { requested: 'high' },
  runtimeStatus: null, lastSeenAt: null, createdAt: '2026-12-22T01:00:00Z', retiredAt: null, retireReason: null, ...o }; };

// Both languages run at the same time, each with its own Host and browser: a page behind another one may not animate.
// The browsers start before the home folders are redirected.
const browsers = { ko: await launchBrowser(executable), en: await launchBrowser(executable) };
try {
  Object.assign(process.env, { HOME: base, USERPROFILE: base, APPDATA: join(base, 'roaming'), LOCALAPPDATA: join(base, 'local'), MADANG_HOST_HOME: base });
  const { listen } = await import(pathToFileURL(join(source, 'host/main.mjs')));

  const runs = await Promise.allSettled(['ko', 'en'].map(async lang => {
    const ko = lang === 'ko', T = (k, e) => ko ? k : e;
    const home = join(base, lang);
    mkdirSync(home);
    writeFileSync(join(home, 'language.json'), JSON.stringify(lang));
    writeFileSync(join(home, 'host.json'), JSON.stringify({ origin: 'https://127.0.0.1:1', hostId: 'offline', name: 'Fixture', providers: [], roots: [] }));
    const host = await listen(home, () => {}, {ilsonApp: async () => ({found: false})});
    const p = await openPage(browsers[lang].cdp);
    try {
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: harness });
      const media = v => p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: v }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
      await media('light');
      await p.goto(host.link('dots'));
      await p.waitFor(() => document.querySelector('#tab-dots')?.getAttribute('aria-selected') === 'true', null, { what: 'Dot tab' });
      const calls = op => p.evaluate(op => window.__s.calls[op] || 0, op);
      // A new server state, read by the page's own refresh.
      const load = async (dots, workers = []) => {
        await p.evaluate(([dots, workers]) => { Object.assign(window.__s, { dots, workers, bodies: [], failList: false, online: true, plan: null }); }, [dots, workers]);
        const c = [await calls('dot-status'), await calls('dot-workers')];
        await p.click('[data-dot-refresh]');
        await p.waitFor(([a, b]) => window.__s.calls['dot-status'] > a && window.__s.calls['dot-workers'] > b && !document.querySelector('#dots-panel .spin'), c, { what: 'both lists read' });
      };
      const text = sel => p.evaluate(s => document.querySelector(s)?.innerText.replace(/\s+/g, ' ').trim() ?? null, sel);
      const card = l => `#dot-labels [data-label="${l}"]`, sw = l => `#dot-labels [data-role-switch="${l}"]`, line = id => `#dot-labels [data-dw-id="${id}"]`;
      const opened = sel => p.waitFor(s => { const d = document.querySelector(s); return d?.open && d.getAnimations({ subtree: true }).every(a => a.playState !== 'running'); }, sel, { what: sel });
      const narrow = async () => { await p.resize(1280, 900); await p.waitFor(() => innerWidth === 1280, null, { what: 'wide again' }); await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); };
      const shot = async name => {
        if (!shots) return;
        for (const [w, h, size] of [[1280, 900, 'desktop'], [390, 844, 'phone']]) for (const mode of ['light', 'dark']) {
          await media(mode);
          await p.resize(w, h);
          await new Promise(r => setTimeout(r, 120));
          writeFileSync(join(shots, `${name}-${lang}-${size}-${mode}.png`), await p.screenshot());
        }
        await media('light');
        await narrow();
      };
      const fits = async what => {
        for (const w of [1280, 390, 320]) {
          await p.resize(w, 860);
          await p.waitFor(w => innerWidth === w, w, { what: 'width ' + w });
          const r = await p.evaluate(overflowReport);
          assert.equal(r.scroll, false, `${what}: no sideways scroll at ${w}`);
          assert.deepEqual(r.out, [], `${what}: nothing sticks out at ${w}`);
        }
        await narrow();
      };

      // ----- No Dot yet: no card, and how to connect one. -----
      await load([]);
      assert.equal(await p.evaluate(() => document.querySelectorAll('#dot-labels [data-label], .dot-look, .dot-crew').length), 0);
      await fits('no Dot');

      // ----- Three Dots, one of them off: what each card holds, and what is behind its ⋯. -----
      const busy = worker('high-1', { state: 'busy' }), calm = worker('max-1');
      const three = () => [dotRow('dot1', { dotLook: 'new' }), dotRow('dot2', { dotLook: 'new', role: 'off' }), dotRow('dot3', { dotLook: 'until' })];
      await load(three(), [busy, calm]);
      await p.waitFor(() => document.querySelectorAll('#dot-labels [data-dw-id]').length === 2, null, { what: 'two workers' });
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#dot-labels [data-label="dot1"] .dot-part')].map(e => e.dataset.part)), ['look', 'crew'], 'who looks at a result, and the workers');
      assert.equal(await p.evaluate(s => document.querySelectorAll(s + ' .dot-look').length, card('dot2')), 0, 'nothing to choose for one that is off');
      assert.deepEqual((await menuOf(p, 'dot:dot1')).map(x => x[1]), ['', 'dotRemove'], 'its memo and its connection');
      assert.equal(await p.evaluate(s => document.querySelectorAll(s + ' [data-dw-bulk-open]').length, card('dot1')), 1, 'ending all workers is beside them');
      await shot('three');
      await fits('three Dots');

      // ----- Turning a Dot off says what is deleted with it. Cancel sends nothing. -----
      await p.click(sw('dot1'));
      await opened('#confirm');
      assert.equal(await text('#confirm-title'), T('dot1 사용을 끌까요?', 'Turn off dot1?'));
      assert.match(await text('#confirm-body'), ko ? /작업자를 더 부르지 않습니다.*함께 지워지는 것: 작업자 2명\(작업 중 1명의 일은 결과 없이 끊깁니다\)\..*되돌릴 수 없으며/
        : /no longer starts workers.*Deleted with it: 2 workers, 1 of them busy\. Their work is cut off without a result\..*This cannot be undone/);
      assert.equal(await text('#confirm-ok'), T('dot1 사용 끄기', 'Turn off dot1'));
      await p.click('#confirm-cancel');
      await p.waitFor(() => !document.querySelector('#confirm').open);
      assert.equal(await calls('dot-role'), 0);

      // ----- Turning one on for the first time shows the instructions and asks whether they are in ChatGPT. Only once. -----
      const used = (l, on) => p.waitFor(([l, on]) => document.querySelector(`#dot-labels [data-role-switch="${l}"]`)?.getAttribute('aria-checked') === String(on)
        && document.querySelector(`#dot-labels [data-label="${l}"] .dot-note`)?.dataset.tone === 'ok', [l, on], { what: `${l} ${on}` });
      await p.evaluate(() => { try { localStorage.clear(); } catch {} });
      await p.click(sw('dot2'));
      await opened('#use-step');
      assert.equal(await p.evaluate(() => document.querySelector('#use-step-text').value), INSTRUCTIONS, 'shown with its line breaks');
      assert.deepEqual(await p.evaluate(() => [document.activeElement.id, document.querySelector('#use-step-text').scrollTop]), ['use-step-copy', 0]);
      assert.match(await text('#use-step'), ko ? /먼저 ChatGPT에서 dot2의 지침을 바꾸세요.*ChatGPT에 붙여 넣었나요\?/ : /First replace the instructions of dot2 in ChatGPT.*Have you pasted it into ChatGPT\?/);
      assert.equal(await text('#use-step-ok'), T('네, 켜기', 'Yes, turn it on'));
      await shot('dialog-first-on');
      await p.click('#use-step-copy');
      await p.waitFor(() => document.querySelector('#use-step-msg').dataset.tone === 'ok', null, { what: 'copied' });
      assert.deepEqual(await p.evaluate(() => window.__copies), [INSTRUCTIONS], 'copied with its line breaks');
      await p.click('#use-step-cancel');
      await p.waitFor(() => !document.querySelector('#use-step') && document.activeElement?.dataset.dotKey === 'role:dot2', null, { what: 'back on the switch' });
      assert.equal(await calls('dot-role'), 0, 'nothing is sent before the owner says so');
      await p.click(sw('dot2'));
      await opened('#use-step');
      await p.click('#use-step-ok');
      await used('dot2', true);
      await p.click(sw('dot2'));
      await opened('#confirm');
      await p.click('#confirm-ok');
      await used('dot2', false);
      await p.click(sw('dot2'));
      await used('dot2', true);
      assert.equal(await p.evaluate(() => !!document.querySelector('#use-step')), false, 'not asked a second time');
      assert.equal(await calls('dot-role'), 3);

      // ----- Who looks at a result before it counts: each Dot its own. A refusal and lost answers are said apart. -----
      const look = (l, k) => `#dot-labels [data-dot-key="look-${k}:${l}"]`;
      const lookNow = l => p.evaluate(s => { const b = document.querySelector(s + ' .dot-look');
        return b && [b.dataset.look, [...b.querySelectorAll('[aria-pressed="true"]')].map(x => x.dataset.lookSet).join(), b.querySelector('.dot-note')?.dataset.tone ?? null]; }, card(l));
      const lookIs = (l, to, tone) => p.waitFor(([s, to, tone]) => { const b = document.querySelector(s + ' .dot-look');
        return b?.dataset.look === to && (b.querySelector('.dot-note')?.dataset.tone ?? null) === tone && !b.querySelector('.spin'); }, [card(l), to, tone], { what: `${l} ${to} ${tone}` });
      await load([dotRow('dot1', { dotLook: 'new' }), dotRow('dot2', { dotLook: 'until' }), dotRow('dot3')]);
      await lookIs('dot1', 'new', null);
      assert.deepEqual([await lookNow('dot2'), await lookNow('dot3')], [['until', 'until', null], ['new', 'new', null]]);
      assert.deepEqual(await p.evaluate(s => [...document.querySelectorAll(`${s} .dot-look :is(.dot-part-name, .dot-opt-name)`)].map(b => b.firstChild.data), card('dot1')),
        ko ? ['완료 후 확인', '확인 작업자가 확인', '고칠 것이 없을 때까지 확인', '같은 작업자가 다시 확인', '확인 끄기'] : ['Check when done', 'Another worker checks it', 'Check until nothing is left to fix', 'The same worker looks again', 'No check']);
      await shot('look');
      await fits('who looks at a result');
      await p.click(look('dot1', 'new'));
      await p.click(look('dot1', 'off'));
      await lookIs('dot1', 'off', 'ok');
      assert.deepEqual(await p.evaluate(() => window.__s.bodies.map(({ origin, ...x }) => x)), [{ dot: 'dot1', look: 'off' }], 'the present one sends nothing');
      assert.equal(await p.evaluate(() => document.activeElement?.dataset.dotKey), 'look-off:dot1');
      for (const [plan, tone, to] of [[{ code: 'owner_proof_required' }, 'bad', 'off'], [{ lost: true }, 'warn', 'off'], [{ lost: true, applied: true }, 'ok', 'again']]) {
        await p.evaluate(plan => { window.__s.plan = plan; }, plan);
        await p.click(look('dot1', 'again'));
        await lookIs('dot1', to, tone);
        assert.doesNotMatch(await text(card('dot1') + ' .dot-look .dot-note'), /owner_proof_required/);
      }

      // ----- A one-time code offered twice is said on that worker and on nobody else, and it is not folded away with the resting ones. -----
      const odd = worker('high-1', { accessReused: true }), resting = Array.from({ length: 6 }, (_, i) => worker('rest-' + i));
      await load([dotRow('dot1')], [odd, ...resting]);
      await p.waitFor(() => !!document.querySelector('[data-access-reused]'), null, { what: 'reused code' });
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('[data-access-reused]')].map(e => e.closest('[data-dw-id]')?.dataset.dwId)), [odd.id]);
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#dot-labels [data-dw-id]')].map(e => e.dataset.dwId)), [odd.id]);
      await shot('code-reused');
      await fits('code reused');

      // ----- The tab follows the server: a change in the counts is read again without a press. -----
      await load([dotRow('dot1')], [calm]);
      // The next status still tells of the counts that load() changed; what it leads to is not counted.
      const heard = await calls('status');
      await p.waitFor(n => window.__s.calls.status >= n + 3, heard, { what: 'the new counts heard' });
      const before = await calls('dot-workers');
      await new Promise(r => setTimeout(r, 700));
      assert.equal(await calls('dot-workers'), before, 'nothing is read while nothing changed');
      const came = worker('high-2');
      await p.evaluate(([d, w]) => { window.__s.dots.push(d); window.__s.workers.push(w); }, [dotRow('dot2'), came]);
      await p.waitFor(s => !!document.querySelector(s), line(came.id), { what: 'the worker that came' });

      // ----- So do the cards: a Dot that signs in shows up by itself, also behind the connection steps, and moves on to its next
      // state. A background read that fails takes nothing away. -----
      await load([dotRow('dot1')], [calm]);
      const word = l => text(card(l) + ' .dot-word');
      await p.click('[data-dot-connect]');
      await opened('#dot-connect');
      const quiet = await calls('dot-status');
      await new Promise(r => setTimeout(r, 700));
      assert.equal(await calls('dot-status'), quiet, 'nothing is read while nothing changed');
      await p.evaluate(() => { window.__s.failStatus = true; window.__s.dots.push({ label: 'dot3', connections: 0, subscriptions: 0, pending: 1 }); });
      await p.waitFor(n => window.__s.calls['dot-status'] >= n + 2, quiet, { what: 'a failed read is tried again' });
      assert.equal(await word('dot1'), T('정상', 'OK'));
      await p.evaluate(() => { window.__s.failStatus = false; });
      await p.waitFor(s => !!document.querySelector(s), card('dot3'), { what: 'the Dot that signs in' });
      assert.equal(await word('dot3'), T('로그인 마무리 대기', 'Finishing sign-in'));
      assert.equal(await p.evaluate(() => document.querySelector('#dot-connect').open), true, 'the steps stay open');
      await p.key('Escape');
      await p.waitFor(() => !document.querySelector('#dot-connect'));
      await p.evaluate(d => { window.__s.dots[1] = d; }, dotRow('dot3', { subscriptions: 0 }));
      await p.waitFor(([s, w]) => document.querySelector(s)?.innerText === w, [card('dot3') + ' .dot-word', T('구독 안 됨', 'Not subscribed')], { what: 'connected' });
      await p.evaluate(d => { window.__s.dots[1] = d; }, dotRow('dot3'));
      await p.waitFor(([s, w]) => document.querySelector(s)?.innerText === w, [card('dot3') + ' .dot-word', T('정상', 'OK')], { what: 'in order' });

      // ----- A Dot that stops answering: its card and the Overview say so by themselves, in the Console's words, and nothing else on
      // the page moves. The connection stays in order. -----
      const since = new Date(new Date().setHours(9, 3, 0, 0)).toISOString();
      const says = { silent: [T('답 없음', 'no answer'), T(/부터 · 기다리는 일 2개 · 연결은 정상.*하루 한도에 닿았을 수 있습니다\. .*한 줄 써 보면/, /since .* · 2 tasks wait · connected.*may have reached.*Write one line/)],
        checking: [T('답을 확인하는 중', 'being checked'), T(/부터.*연결은 정상.*아직 답하지 않았습니다/, /since .*connected.*has not answered yet/)],
        unreachable: [T('신호를 받지 않음', 'signals refused'), T(/부터 .*연결 1 · 구독 1.*구독 요청을 다시 보내세요\. 구독 요청 복사/, /since .*Connections 1 · subscriptions 1.*Send its subscription request.*Copy subscription request/)],
        back: [T('다시 답함', 'answers again'), T(/부터 .*차례로 시작합니다/, /since .*one after the other/)] };
      const answers = l => text(card(l) + ' .dot-answers > :not([aria-hidden])');
      const tell = note => p.evaluate(([note]) => { const { note: _, ...d } = window.__s.dots[0]; window.__s.dots[0] = note ? { ...d, note } : d; }, [note]);
      // Everything on the tab but what the note is written in.
      const places = () => p.evaluate(() => [...document.querySelectorAll('#dots-panel :is(button, h3, .dot-part, .dot-card, .dw-line)')].filter(e => !e.closest('.dot-answers'))
        .map(e => { const r = e.getBoundingClientRect(); return [e.dataset.dotKey || e.className || e.tagName, Math.round(r.left + scrollX), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)]; }));
      await load([dotRow('dot1', { dotLook: 'off' }), dotRow('dot2')], [calm]);
      assert.match(await answers('dot1'), T(/^연결 1 · 구독 1\. 이 Dot이 답을 멈추면/, /^Connections 1 · subscriptions 1\. If this Dot stops/));
      await shot('answers-normal');
      for (const width of [1280, 390]) {
        await p.resize(width, 900);
        await p.waitFor(w => innerWidth === w, width);
        const before = await places();
        for (const [state, [name, line]] of Object.entries(says)) {
          await tell({ state, since, waiting: 2 });
          await p.waitFor(([s, w]) => document.querySelector(s)?.innerText === w, [card('dot1') + ' .dot-word', name], { what: state });
          assert.match(await answers('dot1'), line);
          assert.deepEqual(await places(), before, `${state} at ${width}: nothing moves`);
          assert.equal(await word('dot2'), T('정상', 'OK'));
        }
        await tell(null);
        await p.waitFor(([s, w]) => document.querySelector(s)?.innerText === w, [card('dot1') + ' .dot-word', T('정상', 'OK')], { what: 'over' });
      }
      for (const state of ['silent', 'unreachable']) {
        await tell({ state, since, waiting: 2 });
        await p.waitFor(([s, w]) => document.querySelector(s)?.innerText === w, [card('dot1') + ' .dot-word', says[state][0]], { what: state });
        await fits(state);
        await shot('answers-' + state);
      }
      const copies = await p.evaluate(() => window.__copies.length);
      await p.click(card('dot1') + ' .dot-answers [data-dot-sub]');
      await p.waitFor(n => window.__copies.length === n + 1 && !!document.querySelector('#dot-msg'), copies, { what: 'the subscription request is copied' });
      // The Overview names each such state, apart from connections that are not in order.
      await p.evaluate(d => { window.__s.dots.push(d); }, dotRow('dot3', { subscriptions: 0 }));
      await p.click('#tab-home');
      await p.waitFor(() => document.querySelectorAll('#dot-sum [data-label]').length === 3, null, { what: 'the Overview' });
      assert.equal(await text('#dot-sum-line'), T('연결 3 · 활성 구독 2 · 신호를 받지 않음 1 · 확인 필요 1', 'Connections 3 · active subscriptions 2 · signals refused 1 · 1 to check'));
      assert.match(await text('#dot-sum [data-label="dot1"]'), T(/^dot1 · 신호를 받지 않음 .*부터 · 기다리는 일 2개$/, /^dot1 · signals refused .*since .* · 2 tasks wait$/));
      const tall = () => p.evaluate(() => document.querySelector('#dot-rows').offsetHeight);
      const noted = await tall();
      await fits('the Overview');
      await shot('answers-overview');
      await tell({ state: 'back', since, waiting: 0 });
      await p.waitFor(w => document.querySelector('#dot-sum [data-label="dot1"] [data-dot-chip]')?.innerText === w, 'dot1 · ' + says.back[0], { what: 'back' });
      assert.equal(await text('#dot-sum-line'), T('연결 3 · 활성 구독 2 · 확인 필요 1', 'Connections 3 · active subscriptions 2 · 1 to check'));
      await tell(null);
      await p.waitFor(w => document.querySelector('#dot-sum [data-label="dot1"] [data-dot-chip]')?.innerText === w, 'dot1 · ' + T('연결 정상', 'Connected'), { what: 'over' });
      assert.equal(await tall(), noted, 'nothing moves in the Overview either');
      await p.click('#tab-dots');
      // One that is off gets no work, so it is not said there.
      await load([dotRow('dot1', { role: 'off', note: { state: 'silent', since, waiting: 0 } })]);
      assert.equal(await word('dot1'), T('꺼짐', 'Off'));
      assert.equal(await answers('dot1'), null);

      // ----- One background read that fails takes nothing away: what the server gave stands, the button stays where it is, and
      // the next poll reads again. The same failure of a read the owner asked for is shown. -----
      await load([dotRow('dot1')], [calm]);
      const menu = `[data-menu="dw:${calm.id}"]`, reads = await calls('dot-workers');
      await p.evaluate(s => { window.__button = document.querySelector(s); }, menu);
      await p.evaluate(() => { window.__s.failList = true; window.__s.skew += 61000; });
      await p.waitFor(n => window.__s.calls['dot-workers'] >= n + 2, reads, { what: 'background reads that fail, tried again' });
      await p.waitFor(() => /automatic check failed|자동 확인에 실패/.test(document.querySelector('#dot-status').textContent), null, { what: 'the missed check is said' });
      assert.equal(await p.evaluate(s => !!window.__button && document.querySelector(s) === window.__button, menu), true, 'the button was not even redrawn');
      await p.click('[data-dot-refresh]');
      await p.waitFor(() => !/automatic check failed|자동 확인에 실패/.test(document.querySelector('#dot-status').textContent) && !document.querySelector('#dots-panel .spin'), null, { what: 'a failed read the owner asked for' });
      assert.match(await text('#dots-panel'), ko ? /못했습니다/ : /could not/i);
      // A change that comes while a read fails is not held back: the next poll shows it.
      await p.evaluate(w => { window.__s.workers = [w]; window.__s.failList = false; window.__s.skew += 61000; }, came);
      await p.waitFor(s => !!document.querySelector(s), line(came.id), { what: 'the change right after' });

      assert.deepEqual(p.errors, []);
      console.log(`PASS ${lang}: turning a Dot on (instructions once) and off, who looks at a result, a reused code, and a tab that stays current`);
    } finally {
      await p.close();
      await host.stop();
    }
  }));
  // Both finish before the folders go; the first failure is the one reported.
  for (const r of runs) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
} finally {
  await Promise.all(Object.values(browsers).map(b => b.close()));
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
