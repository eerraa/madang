// Opt-in Edge/Chrome check of the Dot tab (Madang 0.5: connections, the ‘Use this Dot’ switch, deleting and
// all in one place) and its read-only Overview summary.
// Real settings API on isolated homes; the page's fetch adds status.dotStatusAvailable and answers
// 'dot-status' itself, so no server, network or clipboard of the user is touched.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dotDisconnectErrors as goneErrors, dotRoleErrors as roleErrors } from '../host/dots.mjs';
import { findBrowser, launchBrowser, menuOf, openPage, pickMenu } from './console-browser.mjs';

const source = resolve(import.meta.dirname, '..');
const target = resolve(process.argv[2] || source);
const subscribe = JSON.parse(readFileSync(join(source, 'host/instructions.json'), 'utf8'))['dot/SUBSCRIBE.md'];
const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const browser = await launchBrowser(executable);
const base = mkdtempSync(join(tmpdir(), 'madang-dot-ui-'));
const ORIGIN = 'https://dot.example.invalid', OTHER = 'https://other.example.invalid';
const dots = (origin, list) => ({ body: { origin, dots: list.map(([label, connections, subscriptions, pending]) => ({ label, connections, subscriptions, pending })) } });
// Six labels nobody uses: none of them may show up as a list, only dot2 as the one suggestion.
const UNUSED = ['dot4', 'dot5', 'dot6', 'dot7', 'dot8', 'dot9'];
const FIRST = dots(ORIGIN, [['dot', 1, 1, 0], ['dot1', 1, 0, 0], ['dot2', 0, 0, 0], ['dot3', 1, 2, 0], ...UNUSED.map(l => [l, 0, 0, 0])]);
// Rows with roles: [label, connections, subscriptions, pending, role, revision]. A role takes exactly one connection; a revision has every row.
const rev = c => c.repeat(64);
const roled = (origin, list) => ({ body: { origin, dots: list.map(([label, connections, subscriptions, pending, role, roleRevision]) =>
  ({ label, connections, subscriptions, pending, ...(role && { role }), roleRevision })) } });
// A row with one connection carries 'workers' (Dot workers on) or 'off'.
const ROLED = roled(ORIGIN, [['dot', 1, 1, 0, 'workers', rev('a')], ['dot1', 1, 1, 0, 'off', rev('b')],
  ['dot3', 1, 1, 0, 'workers', rev('c')], ['dot5', 2, 1, 0, '', rev('5')]]);
const changed = (label, role, roleRevision) => ({ body: { origin: ORIGIN, label, role, roleRevision } });

// Status polls every 300 ms instead of 20 s; status gets the fields in window.__dot.status;
// each 'dot-status' takes the next scripted reply ({wait} holds it until window.__dot.release()).
const harness = `
  window.copies = [];
  Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text=>{ window.copies.push(text); }}});
  document.execCommand = () => false;
  const si = window.setInterval;
  window.setInterval = (fn, ms, ...a) => si(fn, ms === 20000 ? 300 : ms, ...a);
  window.__dot = {status: {}, replies: [], calls: 0, held: [], roleReplies: [], roleBodies: [], goneReplies: [], goneBodies: []};
  const real = window.fetch.bind(window);
  const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  window.fetch = async (url, init) => {
    const u = String(url);
    // The wizard's automatic tool search: answered here with the Host's own shape for ‘nothing installed’
    // ({providers} from host/control.mjs 'detect'), so no real CLI is looked up or started under the test home.
    if (u.endsWith('/local/detect')) { window.__dot.detects = (window.__dot.detects || 0) + 1; return json({providers: []}); }
    // The window for a new connection: open, with nobody asking.
    if (u.endsWith('/local/security') && String(init.body).includes('"accept')) return json({ok: true, locked: false, accept: {left: 300000, requests: []}, free: ['dot2']});
    if (u.endsWith('/local/ilson-connect')) return json({found: false});
    if (u.endsWith('/local/dot-disconnect')) {
      window.__dot.goneBodies.push(JSON.parse(init.body));
      const next = window.__dot.goneReplies.shift() || {status: 500, body: {error: 'unexpected'}};
      if (next.wait) await new Promise(r => window.__dot.held.push(r));
      return json(next.body, next.status);
    }
    if (u.endsWith('/local/dot-role')) {
      window.__dot.roleBodies.push(JSON.parse(init.body));
      const next = window.__dot.roleReplies.shift() || {status: 500, body: {error: 'unexpected'}};
      if (next.wait) await new Promise(r => window.__dot.held.push(r));
      return json(next.body, next.status);
    }
    if (u.endsWith('/local/dot-status')) {
      window.__dot.calls++;
      const next = window.__dot.replies.shift() || {status: 500, body: {error: 'unexpected'}};
      if (next.wait) await new Promise(r => window.__dot.held.push(r));
      return json(next.body, next.status);
    }
    const r = await real(url, init);
    if (!u.endsWith('/local/status')) return r;
    return json({...await r.json(), ...window.__dot.status}, r.status);
  };
  window.__dot.release = () => window.__dot.held.splice(0).forEach(r => r());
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
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: harness + `
        window.__dot.status = {dotStatusAvailable: true, localOperationsAvailable: true, canReset: true, origin: ${JSON.stringify(ORIGIN)}};
        window.__dot.replies.push(${JSON.stringify(FIRST)});` });
      const url = service.link('home');
      await p.goto(url);
      const calls = () => p.evaluate(() => window.__dot.calls);
      const text = sel => p.evaluate(s => document.querySelector(s)?.innerText ?? null, sel);
      const tone = sel => p.evaluate(s => document.querySelector(s)?.dataset.tone ?? '', sel);

      // Overview: one read, totals over used labels, each used label's state, the instructions dialog opener.
      await p.waitFor(() => document.querySelectorAll('#dot-sum [data-label]').length === 3, null, { what: 'overview labels' });
      assert.equal(await calls(), 1);
      assert.match(await text('#dot-sum-line'), ko ? /연결 3 · 활성 구독 3 · 확인 필요 2/ : /Connections 3 · active subscriptions 3 · 2 to check/);
      assert.equal(await tone('#dot-sum-line'), 'warn');
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#dot-sum [data-label] [data-dot-chip]')].map(e => e.innerText)),
        ko ? ['dot · 연결 정상', 'dot1 · 구독 안 됨', 'dot3 · 구독 중복 2개'] : ['dot · Connected', 'dot1 · Not subscribed', 'dot3 · 2 subscriptions']);
      assert(await p.evaluate(() => !document.querySelector('[data-role-badge], [data-role-switch], [data-role-open], .dot-role-edit')));
      assert(await p.evaluate(() => !!document.querySelector('#dot-sum [data-open-instructions]')?.offsetWidth));
      assert.equal(await p.evaluate(() => document.querySelector('[data-open-instructions]').closest('#dot-sum') !== null), true);
      await new Promise(r => setTimeout(r, 1200));   // several status polls, no further reads
      assert.equal(await calls(), 1, 'no background reads');

      // A failed refresh never reads as the current state.
      await p.evaluate(e => window.__dot.replies.push({status: 502, body: {error: e}}), '마당 서버에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.');
      await p.click('#dot-sum [data-dot-refresh]');
      await p.waitFor(() => document.querySelector('#dot-sum-line')?.dataset.tone === 'bad', null, { what: 'refresh failure' });
      assert.equal(await calls(), 2);
      const failed = await text('#dot-sum-line');
      assert(!/연결 정상|Connected|활성 구독|active subscriptions/.test(failed), failed);
      assert(failed.includes(ko ? '마당 서버에 연결할 수 없습니다' : 'Madang server'), failed);
      assert.equal(await p.evaluate(() => document.querySelectorAll('#dot-sum [data-label]').length), 0);

      // This PC agents: no Dot hub any more, only a pointer to the Dot tab.
      await p.click('#tab-providers');
      await p.waitFor(() => !!document.querySelector('#dot-pointer #dot-jump')?.offsetWidth, null, { what: 'Dot pointer' });
      assert(await p.evaluate(() => !document.querySelector('#dot-hub, #dot-add, #dot-toggle')), 'no Dot hub among the agents');
      // An unsaved agent stays untouched by everything below.
      await p.click('.add-group button');
      await p.waitFor(() => !document.querySelector('#savebar').hidden, null, { what: 'unsaved agent' });

      // Overview → ‘Dot 탭 열기’: the Dot tab, nothing folded, focus on the heading below the sticky bar.
      await p.click('#tab-home');
      await p.click('#dot-open');
      await p.waitFor(() => document.activeElement?.id === 'dot-hub-title', null, { what: 'open from overview' });
      const below = async () => { await p.waitFor(() => {
        const bar = document.querySelector('#manage > .bar').getBoundingClientRect().bottom;
        const r = document.querySelector('#dot-head').getBoundingClientRect();
        return r.top >= bar - 1 && r.top < innerHeight && document.querySelector('#dot-hub-title').getBoundingClientRect().bottom <= innerHeight;
      }, null, { what: 'section visible below the bar' });
        // A smooth scroll still running can move a button between finding it and pressing it: wait until it stops.
        await p.waitFor(() => new Promise(r => { const y = scrollY; requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(scrollY === y), 50))); }),
          null, { what: 'scrolling stopped' });
      };
      await below();
      assert.equal(await text('#tab-dots[aria-selected="true"]') !== null, true);
      assert.equal(await text('#dot-hub-title'), T('Dot 연결과 작업자', 'Dots and their workers'));
      // How to connect is behind ‘+ Dot 연결’ once a Dot is connected; every way out gives the focus back.
      const guide = async () => { await p.click('[data-dot-connect]'); await p.waitFor(() => document.querySelector('dialog#dot-connect')?.open, null, { what: 'connect window' }); };
      const shut = async () => { await p.key('Escape'); await p.waitFor(() => !document.querySelector('dialog#dot-connect'), null, { what: 'connect window closed' }); };
      assert(await p.evaluate(() => !document.querySelector('#dot-connect, #dot-mcp')), 'the steps do not lie on the page');
      await guide();
      assert.equal(await text('#dot-mcp'), ORIGIN + '/mcp');
      // The three steps; without a PC that can be asked here they stay at the first. Every step of a sign-in: connect-window-browser.mjs.
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#dot-connect [data-con-step] h3')].map(e => e.innerText)),
        ko ? ['ChatGPT에 주소 넣기', '이 PC에서 허용', '마무리'] : ['Add the address in ChatGPT', 'Allow on this PC', 'Finish']);
      assert.match(await text('[data-con-step="1"]'), ko ? /플러그인 → 추가에서 사용자 지정 MCP 서버를 고르고 이름과 이 주소를 넣으세요/ : /Plugins → Add → custom MCP server and enter the name and this address/);
      assert.match(await text('[data-con-step="1"]'), /madang/);
      assert.doesNotMatch(await text('#dot-connect'), /GUIDE\.md|동의 화면|consent screen|비밀번호|password|›/, 'nothing else to know');
      await p.waitFor(() => window.copies.length === 1, null, { what: 'address copied on opening' });
      assert.equal(await p.evaluate(() => window.copies.pop()), ORIGIN + '/mcp');
      await shut();
      assert.equal(await p.evaluate(() => document.activeElement?.dataset.dotKey), 'connect', 'focus back on the button');
      // The earlier answer stays only as a marked old result, and nothing is offered on it.
      assert(await p.evaluate(() => !!document.querySelector('#dot-stale') && document.querySelector('#dot-labels').classList.contains('stale')));
      assert.equal(await tone('#dot-status'), 'bad');
      assert.equal(await p.evaluate(() => document.querySelectorAll('[data-dot-sub]').length), 0);

      // Refresh succeeds: the button shows on the labels that need it (none, or one too many) and copies SUBSCRIBE.md exactly.
      await p.evaluate(r => window.__dot.replies.push(r), FIRST);
      await p.click('#dot-head [data-dot-refresh]');
      await p.waitFor(() => !document.querySelector('#dot-stale') && !!document.querySelector('[data-label="dot1"] [data-dot-sub="dot1"]'), null, { what: 'fresh result' });
      assert.equal(await calls(), 3);
      assert.equal(await p.evaluate(() => document.querySelectorAll('[data-dot-sub]').length), 2);
      assert.equal(await p.evaluate(() => document.activeElement?.dataset.dotKey), 'refresh', 'focus kept on Refresh');
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#dot-labels > li')].map(li => li.dataset.label + ':' + li.dataset.state)),
        ['dot:ok', 'dot1:warn', 'dot3:warn']);
      // One word when all is well; the counts only where something is not.
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#dot-labels > li')].map(li => [li.querySelector('.dot-word').innerText, li.querySelector('.dot-counts')?.innerText ?? ''])),
        ko ? [['정상', ''], ['구독 안 됨', '연결 1 · 구독 0'], ['구독 중복 2개', '연결 1 · 구독 2']] : [['OK', ''], ['Not subscribed', 'Connections 1 · subscriptions 0'], ['2 subscriptions', 'Connections 1 · subscriptions 2']]);
      const body = await text('#dots-panel');
      for (const l of UNUSED) assert(!new RegExp(`\\b${l}\\b`).test(body), `unused ${l} listed`);
      // The tab with the server address names the address for ChatGPT too, also once a Dot is connected.
      await p.click('#tab-server');
      await p.waitFor(o => document.querySelector('#server-mcp')?.innerText === o + '/mcp', ORIGIN, { what: 'address for ChatGPT' });
      await p.click('#server-dot-steps');
      await p.waitFor(() => document.querySelector('dialog#dot-connect')?.open, null, { what: 'steps from the server tab' });
      assert.equal(await text('#dot-mcp'), ORIGIN + '/mcp');
      await p.waitFor(() => window.copies.length === 1, null, { what: 'address copied again' });
      await p.evaluate(() => window.copies.pop());
      await shut();
      await p.waitFor(() => !!document.querySelector('[data-dot-sub="dot1"]'), null, { what: 'Dot tab again' });
      const loads = () => p.requests.filter(u => u.endsWith('/local/instructions')).length;
      assert.equal(loads(), 0);
      await p.click('[data-dot-sub="dot1"]');
      await p.waitFor(() => window.copies.length === 1, null, { what: 'subscription copy' });
      assert.equal(await p.evaluate(() => window.copies[0]), subscribe);
      assert.equal(await tone('#dot-msg'), 'ok');
      assert.equal(loads(), 1);
      await guide();
      await p.waitFor(() => window.copies.length === 2, null, { what: 'address copy' });
      await p.click('[data-con-copy="address"]');
      await p.waitFor(() => window.copies.length === 3, null, { what: 'copied by hand' });
      assert.deepEqual(await p.evaluate(() => window.copies.slice(1)), [ORIGIN + '/mcp', ORIGIN + '/mcp']);
      await shut();

      // Narrow screens: nothing sticks out, open section or Overview.
      for (const width of [1280, 390, 320]) {
        await p.resize(width, 820, width < 600);
        for (const tab of ['dots', 'server', 'home']) {
          if (tab !== 'dots') await p.click(`#tab-${tab}`); else { await p.click('#tab-dots'); await below(); }
          await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
          const over = await p.evaluate(() => [document.documentElement.scrollWidth - innerWidth,
            ...['#dot-hub', '#dot-sum', '.summary'].map(s => document.querySelector(s)).filter(Boolean).map(e => e.scrollWidth - e.clientWidth)]);
          assert(over.every(n => n <= 1), `${lang} ${tab} overflow at ${width}: ${over}`);
          if (process.env.MADANG_CHECK_IMAGES)
            writeFileSync(join(process.env.MADANG_CHECK_IMAGES, `dot-${lang}-${tab}-${width}.png`), await p.screenshot());
        }
      }
      await p.resize(1280, 900, false);
      assert.equal(await calls(), 3, 'tab changes do not read again');

      // A custom first label, nothing connected: keep the consent screen's first label; 'dot' is never assumed.
      await p.click('#dot-open');
      await p.evaluate(r => window.__dot.replies.push(r), dots(ORIGIN, [['team', 0, 0, 0], ['side', 0, 0, 0]]));
      await p.click('#dot-head [data-dot-refresh]');
      await p.waitFor(() => !!document.querySelector('#dot-none') && !!document.querySelector('#dot-hub [data-con="start"]'), null, { what: 'no Dot: the steps on the page' });
      assert(!/\bside\b/.test(await text('#dots-panel')), 'unused labels not listed');

      // A single label, in use: every label is taken, so no label is offered at all.
      await p.evaluate(r => window.__dot.replies.push(r), dots(ORIGIN, [['solo', 1, 1, 0]]));
      await p.click('#dot-head [data-dot-refresh]');
      await p.waitFor(() => document.querySelector('[data-label="solo"]')?.dataset.state === 'ok', null, { what: 'single used label' });
      assert.equal(await calls(), 5);

      await p.click('#tab-home');

      if (ko) {
        // A server change while a read is in flight: the old answer is dropped, the new server is read once.
        await p.evaluate(([o, n]) => { window.__dot.replies.push(o, n); }, [{ wait: true, ...FIRST }, dots(OTHER, [['dot', 0, 0, 1]])]);
        await p.click('#dot-sum [data-dot-refresh]');
        await p.waitFor(n => window.__dot.calls === n, 6);
        await p.evaluate(o => { window.__dot.status.origin = o; }, OTHER);
        await p.waitFor(() => window.__dot.calls === 7 && document.querySelector('#dot-sum [data-label="dot"]'), null, { what: 'new server read' });
        await p.evaluate(() => window.__dot.release());
        await new Promise(r => setTimeout(r, 600));
        assert.equal(await text('#dot-sum [data-label="dot"]'), 'dot · 로그인 마무리 대기');
        assert.equal(await calls(), 7);
        await p.click('#dot-open');
        await guide();
        assert.equal(await text('#dot-mcp'), OTHER + '/mcp');
        await shut();

        // An answer for another server is refused, never shown as this one's.
        await p.evaluate(r => window.__dot.replies.push(r), FIRST);
        await p.click('#dot-head [data-dot-refresh]');
        await p.waitFor(() => document.querySelector('#dot-status')?.dataset.tone === 'bad', null, { what: 'origin mismatch' });
        assert.match(await text('#dot-status'), /다른 서버/);

        // A PC that joined a server: steps and address, no reads.
        await p.evaluate(() => { window.__dot.status = {dotStatusAvailable: false, canReset: false, origin: 'https://paired.example.invalid'}; });
        await p.waitFor(() => !!document.querySelector('[data-con="console"]'), null, { what: 'paired' });
        assert.match(await text('#dot-connect'), /서버를 만든 PC의 ‘새 연결’이나, 등록한 기기의 작업 콘솔/);
        assert.match(await text('#dot-unavailable'), /서버를 만든 PC/);
        assert.equal(await p.evaluate(() => document.querySelectorAll('[data-dot-refresh]').length), 0);
        assert(await p.evaluate(() => !document.querySelector('#dot-mcp')), 'no address where nothing can be allowed');

        // A this-PC-only server: no public address, no copy of an address or a subscription request.
        await p.evaluate(() => { window.__dot.status = {dotStatusAvailable: false, canReset: true, origin: 'http://127.0.0.1:8787'}; });
        await p.waitFor(() => !!document.querySelector('#dot-local'), null, { what: 'local only' });
        assert(await p.evaluate(() => !document.querySelector('#dot-mcp, [data-dot-sub], [data-dot-connect], #dots-panel [data-open-instructions]')));
        assert.equal(await calls(), 8);
        await p.click('#tab-server');
        assert(await p.evaluate(() => !!document.querySelector('.summary') && !document.querySelector('#server-mcp')), 'no address for ChatGPT on a local server');
      }
      assert(await p.evaluate(() => !document.querySelector('#savebar').hidden), 'unsaved agent kept');
      assert(!p.requests.some(r => r.endsWith('/local/save')));
      assert.deepEqual(p.errors, []);
      assert(!p.requests.some(r => !r.startsWith(new URL(url).origin + '/') && !/^(about:|data:)/.test(r)));
      console.log('PASS', lang, 'overview summary, failed refresh, no hub among the agents, Dot tab from overview, connector name and label copy, no unused-label list, one subscription copy, 320–1280px, custom and single labels' + (ko ? ', server change, foreign answer, paired, local only' : ''));
    } finally {
      await p.close();
      await service.stop();
    }
  }

  // The ‘Use this Dot’ switch in the Dot tab (the Overview shows its state only): shown per label, sent only on a
  // press, Off confirmed first, re-read after a failure, never resent, and never mixed up with another server's answer.
  for (const lang of process.argv[3] ? [process.argv[3]] : ['ko', 'en']) {
    const ko = lang === 'ko';
    const home = join(base, 'roles-' + lang);
    mkdirSync(home);
    writeFileSync(join(home, 'language.json'), JSON.stringify(lang));
    writeFileSync(join(home, 'host.json'), JSON.stringify({ origin: 'https://127.0.0.1:1', hostId: 'offline', name: 'Fixture', providers: [], roots: [] }));
    const service = await listen(home, () => {}, {ilsonApp: async () => ({found: false})});
    const p = await openPage(browser.cdp);
    try {
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: harness + `
        window.__dot.status = {dotStatusAvailable: true, localOperationsAvailable: true, canReset: true, origin: ${JSON.stringify(ORIGIN)}};
        // The instructions are in ChatGPT already, so turning one on asks nothing.
        try { for (const l of ['dot1', 'dot3']) localStorage.setItem('madang-dot-instructions:' + ${JSON.stringify(ORIGIN)} + '|' + l, '1'); } catch {}
        window.__dot.replies.push(${JSON.stringify(ROLED)});` });
      const url = service.link('home');
      await p.goto(url);
      const text = sel => p.evaluate(s => document.querySelector(s)?.innerText ?? null, sel);
      const calls = () => p.evaluate(() => window.__dot.calls);
      const bodies = () => p.evaluate(() => window.__dot.roleBodies);
      const focusKey = () => p.evaluate(() => document.activeElement?.dataset?.dotKey || '');
      const row = l => `#dot-labels [data-label="${l}"]`;
      const sw = l => `${row(l)} [data-role-switch]`;
      const checked = l => p.evaluate(s => document.querySelector(s)?.getAttribute('aria-checked'), sw(l));
      const opened = what => p.waitFor(() => { const d = document.querySelector('#confirm'); return d.open && d.getAnimations({subtree: true}).every(a => a.playState !== 'running'); }, null, { what });
      const DOT5 = ['dot5', 2, 1, 0, '', rev('5')], rest = [['dot3', 1, 1, 0, 'workers', rev('c')], DOT5];
      const BADGES = ko ? ['dot:Dot 사용 켜짐', 'dot1:Dot 사용 꺼짐', 'dot3:Dot 사용 켜짐', 'dot5:-'] : ['dot:Dot turned on', 'dot1:Dot turned off', 'dot3:Dot turned on', 'dot5:-'];
      const badges = root => p.evaluate(r => [...document.querySelectorAll(r + ' [data-label]')]
        .map(li => li.dataset.label + ':' + (li.querySelector('[data-role-badge]')?.innerText ?? '-')), root);
      // Overview: the state only, no switch and nothing to delete.
      await p.waitFor(() => document.querySelectorAll('#dot-sum [data-label]').length === 4, null, { what: 'overview rows' });
      assert.deepEqual(await badges('#dot-sum'), BADGES);
      assert(await p.evaluate(() => !document.querySelector('#dot-sum [data-role-switch], #dot-sum [data-dot-remove]')), 'the Overview changes nothing');
      await p.click('#dot-open');
      await p.waitFor(() => document.querySelectorAll('#dot-labels > li').length === 4, null, { what: 'switch rows' });
      assert.equal(await calls(), 1, 'opening the Dot tab reads nothing again');

      // Each used label shows its switch state; the two-connection label says why it has none.
      assert.deepEqual(await badges('#dot-labels'), ['dot:-', 'dot3:-', 'dot5:-', 'dot1:-'], 'the switch itself says it here, and those that are on come first');
      assert.equal(await text(`${row('dot1')} .dot-word`), ko ? '꺼짐' : 'Off');
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#dot-labels [data-role-switch]')].map(b =>
        [b.dataset.roleSwitch, b.getAttribute('role'), b.getAttribute('aria-checked'), b.getAttribute('aria-label')].join('|'))),
        ['dot', 'dot3', 'dot1'].map((l, i) => [l, 'switch', String(i !== 2), (ko ? 'Dot 사용, ' : 'Use this Dot, ') + l].join('|')));
      assert(await p.evaluate(s => !!document.querySelector(s + ' .dot-fix [data-dot-remove]'), row('dot5')), 'what to do about two connections, with its button');
      assert(await p.evaluate(() => !document.querySelector('[data-role-open], .dot-role-edit, [data-role-apply]')), 'no three-way role editor');

      // Turning on asks nothing. A refused save: the reason is shown, the status is read again with the newer
      // revision, focus stays on the switch, and nothing is resent.
      const before = await calls();
      const says = (l, tone, what) => p.waitFor(([l, tone]) => document.querySelector(`[data-label="${l}"] .dot-note`)?.dataset.tone === tone && !document.querySelector('#dot-labels [aria-busy="true"]'), [l, tone], { what });
      const reads = (n, what) => p.waitFor(n => window.__dot.calls === n && !document.querySelector('#dots-panel [aria-busy="true"]'), n, { what });
      await p.evaluate(([e, r]) => { window.__dot.roleReplies.push({ status: 400, body: { error: e, kind: 'rejected' } }); window.__dot.replies.push(r); },
        [roleErrors.rejected, roled(ORIGIN, [['dot', 1, 1, 0, 'workers', rev('a')], ['dot1', 1, 1, 0, 'off', rev('d')], ...rest])]);
      await p.click(sw('dot1'));
      await says('dot1', 'bad', 'refused');
      await reads(before + 1, 'read again');
      assert(await p.evaluate(() => !document.querySelector('#confirm').open), 'no dialog for turning on');
      assert.deepEqual(await bodies(), [{ origin: ORIGIN, label: 'dot1', role: 'workers', roleRevision: rev('b') }]);
      assert.match(await text(`${row('dot1')} .dot-note`), ko ? /^Dot 역할을 바꾸지 못했습니다/ : /^Could not change the Dot role/);
      assert.equal(await checked('dot1'), 'false');
      assert.equal(await focusKey(), 'role:dot1', 'focus stays on the switch');
      await new Promise(r => setTimeout(r, 400));
      assert.equal((await bodies()).length, 1, 'never resent by itself');

      // Press again: the newer revision goes with it. The answer shows at once, and the status is read once more.
      await p.evaluate(([r, s]) => { window.__dot.roleReplies.push(r); window.__dot.replies.push({ wait: true, ...s }); },
        [changed('dot1', 'workers', rev('e')), roled(ORIGIN, [['dot', 1, 1, 0, 'workers', rev('a')], ['dot1', 1, 1, 0, 'workers', rev('e')], ...rest])]);
      await p.click(sw('dot1'));
      await says('dot1', 'ok', 'turned on');
      assert.deepEqual((await bodies())[1], { origin: ORIGIN, label: 'dot1', role: 'workers', roleRevision: rev('d') });
      assert.equal(await checked('dot1'), 'true', 'before it is read again');
      assert.equal(await text(`${row('dot1')} .dot-note`), ko ? 'dot1 사용을 켰습니다. 작업자를 쓸 수 있습니다.' : 'dot1 is on: its workers can be used.');
      assert.equal(await focusKey(), 'role:dot1');
      await p.evaluate(() => window.__dot.release());
      await reads(before + 2, 'read once more');

      // Turning off asks first: Cancel sends nothing; confirming sends it once.
      await p.click(sw('dot3'));
      await opened('off dialog');
      assert.equal(await text('#confirm-title'), ko ? 'dot3 사용을 끌까요?' : 'Turn off dot3?');
      assert.match(await text('#confirm-body'), ko ? /작업자를 더 부르지 않습니다\. 구독만 됩니다/ : /no longer starts workers\. It can only subscribe/);
      assert.match(await text('#confirm-body'), ko ? /작업자가 있으면 모두 지워지고[\s\S]*확인할 수 없습니다[\s\S]*연결과 구독은 그대로입니다/ : /Any workers of this Dot are deleted[\s\S]*cannot be checked[\s\S]*connection and subscription stay/);
      assert.doesNotMatch(await text('#confirm-body'), /씨앗|seed/i, 'no seed in the switch-off dialog');
      assert.equal(await text('#confirm-ok'), ko ? 'dot3 사용 끄기' : 'Turn off dot3');
      await p.click('#confirm-cancel');
      await p.waitFor(() => !document.querySelector('#confirm').open, null, { what: 'cancelled' });
      assert.equal(await focusKey(), 'role:dot3', 'focus back after Cancel');
      assert.equal((await bodies()).length, 2, 'nothing sent on cancel');
      const now = dot3 => roled(ORIGIN, [['dot', 1, 1, 0, 'workers', rev('a')], ['dot1', 1, 1, 0, 'workers', rev('e')], dot3, DOT5]);
      await p.evaluate(([r, s]) => { window.__dot.roleReplies.push(r); window.__dot.replies.push(s); }, [changed('dot3', 'off', rev('f')), now(['dot3', 1, 1, 0, 'off', rev('f')])]);
      await p.click(sw('dot3'));
      await opened('off dialog again');
      await p.click('#confirm-ok');
      await says('dot3', 'ok', 'turned off');
      await reads(before + 3, 'read after turning off');
      assert.deepEqual((await bodies())[2], { origin: ORIGIN, label: 'dot3', role: 'off', roleRevision: rev('c') });
      assert.equal(await checked('dot3'), 'false');
      assert.match(await text(`${row('dot3')} .dot-note`), ko ? /dot3 사용을 껐습니다\.[\s\S]*연결과 구독은 그대로입니다/ : /dot3 is off: [\s\S]*connection and subscription stay/);

      // The Host got no answer from its server: the re-read shows it went through, so it is reported as done.
      await p.evaluate(([e, r]) => { window.__dot.roleReplies.push({ status: 400, body: { error: e, kind: 'unreachable' } }); window.__dot.replies.push(r); },
        [roleErrors.unreachable, now(['dot3', 1, 1, 0, 'workers', rev('1')])]);
      await p.click(sw('dot3'));
      await says('dot3', 'ok', 'unknown outcome resolved');
      assert.equal(await checked('dot3'), 'true');
      assert.equal(await text(`${row('dot3')} .dot-note`), ko ? 'dot3 사용을 켰습니다. 작업자를 쓸 수 있습니다.' : 'dot3 is on: its workers can be used.');
      assert.deepEqual((await bodies())[3], { origin: ORIGIN, label: 'dot3', role: 'workers', roleRevision: rev('f') });

      // Narrow screens: the rows and their switches fit.
      for (const width of [390, 320]) {
        await p.resize(width, 820, true);
        await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const over = await p.evaluate(() => [document.documentElement.scrollWidth - innerWidth,
          ...['#dot-hub', '#dot-labels', '[data-role-switch]'].map(s => document.querySelector(s)).map(e => e.scrollWidth - e.clientWidth)]);
        assert(over.every(v => v <= 1), `${lang} switch overflow at ${width}: ${over}`);
        if (process.env.MADANG_CHECK_IMAGES)
          writeFileSync(join(process.env.MADANG_CHECK_IMAGES, `dot-switch-${lang}-${width}.png`), await p.screenshot());
      }
      await p.resize(1280, 900, false);

      // No upgrade notice, and the Overview follows.
      assert(!(await p.evaluate(() => !!document.querySelector('#dot-upgrade'))), 'no upgrade notice');
      assert.doesNotMatch(await text('#dot-hub'), /씨앗|seed/i, 'no seed wording in Dot connections');
      assert(!/역할 적용|Apply role|일손 Dot|Ilson Dot|검토 전용|Review-only|셸 Dot|Shell Dot|Dot 스레드 작업자|Dot thread workers/.test(await text('#dot-hub')), 'no retired roles or Dot thread team');
      await p.click('#tab-home');
      await p.waitFor(n => [...document.querySelectorAll('#dot-sum [data-role-badge]')].filter(b => b.dataset.roleBadge === 'workers').length === n, 3, { what: 'overview badges' });
      assert(await p.evaluate(() => !document.querySelector('#dot-sum [data-role-switch]')));
      await p.click('#dot-open');

      // A server switch while a save is in flight: the late answer is dropped and the new server is read once.
      await p.waitFor(() => !!document.querySelector('#dot-labels [data-label="dot1"] [data-role-switch]'), null, { what: 'Dot tab again' });
      const m = await calls();
      await p.evaluate(([late, next]) => { window.__dot.roleReplies.push({ wait: true, ...late }); window.__dot.replies.push(next); },
        [changed('dot1', 'off', rev('9')), roled(OTHER, [['zed', 1, 1, 0, 'off', rev('0')]])]);
      await p.click(sw('dot1'));
      await opened('off dialog dot1');
      await p.click('#confirm-ok');
      await p.waitFor(k => window.__dot.roleBodies.length === k, 5, { what: 'save sent' });
      await p.evaluate(o => { window.__dot.status.origin = o; }, OTHER);
      await p.waitFor(k => window.__dot.calls === k + 1 && !!document.querySelector('#dot-labels [data-label="zed"]'), m, { what: 'new server read' });
      await p.evaluate(() => window.__dot.release());
      await new Promise(r => setTimeout(r, 600));
      assert(await p.evaluate(() => !document.querySelector('[data-label="dot1"], .dot-note')), 'late answer dropped');
      assert.equal(await checked('zed'), 'false');
      assert.equal(await calls(), m + 1);

      assert(!p.requests.some(r => r.endsWith('/local/save')));
      assert.deepEqual(p.errors, []);
      assert(!p.requests.some(r => !r.startsWith(new URL(url).origin + '/') && !/^(about:|data:)/.test(r)));
      console.log('PASS', lang, 'switch: read-only Overview, badges and switches in the Dot tab, refused save re-read with new revision, turned on, Off confirmed and cancelled, unconfirmed outcome, 320–390px, no upgrade notice, server switch during save');
    } finally {
      await p.close();
      await service.stop();
    }
  }

  // Deleting the connection of one Dot, only in the Dot tab: whatever state it is in, only after the dialog,
  // exactly {origin, label, roleRevision} once, never resent, siblings untouched. (Every state: host-change-browser.mjs.)
  for (const lang of process.argv[3] ? [process.argv[3]] : ['ko', 'en']) {
    const ko = lang === 'ko';
    const T = (k, e) => ko ? k : e;
    const home = join(base, 'gone-' + lang);
    mkdirSync(home);
    writeFileSync(join(home, 'language.json'), JSON.stringify(lang));
    writeFileSync(join(home, 'host.json'), JSON.stringify({ origin: 'https://127.0.0.1:1', hostId: 'offline', name: 'Fixture', providers: [], roots: [] }));
    const service = await listen(home, () => {}, {ilsonApp: async () => ({found: false})});
    const p = await openPage(browser.cdp);
    const DOT = ['dot', 1, 1, 0, 'workers', rev('a')], DOT1 = ['dot1', 1, 0, 0, 'off', rev('b')], DOT3 = ['dot3', 1, 1, 0, 'workers', rev('c')];
    const DOT5 = ['dot5', 2, 1, 0, '', rev('5')], DOT7 = ['dot7', 0, 0, 1, '', rev('7')];
    const START = roled(ORIGIN, [DOT, DOT1, DOT3, DOT5, DOT7]);
    const gone = label => ({ body: { origin: ORIGIN, label, disconnected: true } });
    try {
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: harness + `
        window.__dot.status = {dotStatusAvailable: true, localOperationsAvailable: true, canReset: true, origin: ${JSON.stringify(ORIGIN)}};
        window.__dot.replies.push(${JSON.stringify(START)});` });
      const url = service.link('home');
      await p.goto(url);
      const text = sel => p.evaluate(s => document.querySelector(s)?.innerText ?? null, sel);
      const calls = () => p.evaluate(() => window.__dot.calls);
      const bodies = () => p.evaluate(() => window.__dot.goneBodies);
      const focusKey = () => p.evaluate(() => document.activeElement?.dataset?.dotKey || '');
      const labels = () => p.evaluate(() => [...document.querySelectorAll('#dot-labels > li')].map(li => li.dataset.label));
      const row = l => `#dot-labels [data-label="${l}"]`;
      // Beside what is wrong with a Dot, or behind its ⋯ while nothing is.
      const beside = l => p.evaluate(s => !!document.querySelector(s), `${row(l)} .dot-fix [data-dot-remove]`);
      const offered = async () => {
        const out = [];
        for (const l of await labels()) out.push(l + (await beside(l) ? ' beside' : (await menuOf(p, `dot:${l}`)).some(i => i[1].includes('dotRemove')) ? ' menu' : ' nowhere'));
        return out;
      };
      const press = async l => await beside(l) ? p.click(`${row(l)} .dot-fix [data-dot-remove]`) : pickMenu(p, `dot:${l}`, `[data-dot-remove="${l}"]`);
      // The sheet slides in; click inside it only once it has settled.
      const opened = what => p.waitFor(() => { const d = document.querySelector('#confirm'); return d.open && d.getAnimations({subtree: true}).every(a => a.playState !== 'running'); }, null, { what });
      const closed = what => p.waitFor(() => !document.querySelector('#confirm').open, null, { what });
      const says = (tone, what) => p.waitFor(tone => document.querySelector('#dot-msg')?.dataset.tone === tone && !document.querySelector('#dot-labels [aria-busy="true"]'), tone, { what });
      const reads = (n, what) => p.waitFor(n => window.__dot.calls === n && !document.querySelector('#dots-panel [aria-busy="true"]'), n, { what });
      // The Overview never offers it.
      await p.waitFor(() => document.querySelectorAll('#dot-sum [data-label]').length === 5, null, { what: 'overview rows' });
      assert(await p.evaluate(() => !document.querySelector('#dot-sum :is([data-menu], [data-dot-remove])')));
      await p.click('#dot-open');
      await p.waitFor(() => document.querySelectorAll('#dot-labels > li').length === 5, null, { what: 'cards' });
      assert.deepEqual((await offered()).sort(), ['dot menu', 'dot1 beside', 'dot3 menu', 'dot5 beside', 'dot7 beside']);
      assert.equal((await menuOf(p, 'dot:dot3')).at(-1)[0], T('연결 삭제…', 'Delete connection…'));
      assert.equal((await text(`${row('dot1')} .dot-fix [data-dot-remove]`)).replace(/\s+/g, ''), T('연결삭제…,dot1', 'Deleteconnection…,dot1'), 'and to screen readers of which one');
      assert.equal(await p.evaluate(() => document.querySelector('[data-menu="dot:dot1"]').getAttribute('aria-label')), T('dot1 동작 더 보기', 'More actions for dot1'), 'label named to screen readers');

      // Cancel by button, then by Escape from the keyboard: nothing is sent, focus comes back.
      await press('dot1');
      await opened('dialog');
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'confirm-cancel', 'Cancel focused first');
      assert.equal(await text('#confirm-title'), T('dot1 연결을 삭제할까요?', 'Delete the connection of dot1?'));
      assert.equal((await text('#confirm-body')).replace(/\s*\n\s*/g, ' '), T('ChatGPT의 이 Dot은 더 이상 이 서버에 들어오지 못합니다. 구독과 대기 중인 전달도 끝납니다. 이 Dot의 작업자가 있으면 모두 지워지고, 하던 일은 결과 없이 끊깁니다. '
        + '되돌릴 수 없으며, Dot 안에서 멈췄는지는 확인할 수 없습니다. 다른 Dot은 그대로입니다. 이 이름은 ‘새 연결’에서 바로 다시 쓸 수 있습니다.',
      'This Dot in ChatGPT can no longer reach this server. Its subscription and pending deliveries end. Any workers of this Dot are deleted, and what they are doing is cut off without a result. '
        + 'This cannot be undone, and whether they stopped inside the Dot cannot be checked. Other Dots stay as they are. This name is free for ‘New connection’ right away.'));
      assert.equal(await p.evaluate(() => document.querySelector('#confirm-ok').className), 'danger-fill');
      assert.equal(await text('#confirm-ok'), T('연결 삭제', 'Delete connection'));
      await p.click('#confirm-cancel');
      await closed('cancelled');
      assert.equal(await focusKey(), 'remove:dot1', 'focus back after Cancel');
      await new Promise(r => setTimeout(r, 100));   // the closed dialog hands its focus back a moment later
      await p.evaluate(() => document.querySelector('[data-menu="dot:dot3"]').focus());
      await p.key('Enter');
      await p.waitFor(() => document.activeElement === document.querySelector('#dot-menu > button'), null, { what: 'menu open' });
      await p.key('End');
      await p.key('Enter');
      await opened('keyboard open');
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'confirm-cancel');
      // A late 'close' from an earlier showing never answers this one.
      await p.evaluate(() => document.querySelector('#confirm').dispatchEvent(new Event('close')));
      await new Promise(r => setTimeout(r, 200));
      assert(await p.evaluate(() => document.querySelector('#confirm').open && document.activeElement?.id === 'confirm-cancel'), 'stray close ignored');
      await p.key('Escape');
      await closed('Escape closes');
      assert.equal(await focusKey(), 'menu:dot:dot3', 'focus back after Escape');
      assert.deepEqual(await bodies(), [], 'nothing sent on cancel');

      // It changed while the dialog was open: confirming sends nothing yet and asks once more.
      await press('dot3');
      await opened('dialog dot3');
      const MOVED = ['dot3', 1, 1, 0, 'workers', rev('d')];
      let n = await calls();
      await p.evaluate(r => { window.__dot.replies.push(r); document.querySelector('#dot-head [data-dot-refresh]').click(); }, roled(ORIGIN, [DOT, DOT1, MOVED, DOT5, DOT7]));
      await p.waitFor(k => window.__dot.calls === k + 1 && !document.querySelector('[data-dot-refresh][aria-busy]'), n, { what: 'read under the dialog' });
      await p.click('#confirm-ok');
      await p.waitFor(w => document.querySelector('#confirm').open && document.querySelector('#confirm-body').innerText.startsWith(w), T('그 사이 바뀌었습니다. 다시 확인하세요.', 'This has changed meanwhile. Check it once more.'), { what: 'asked once more' });
      assert.deepEqual(await bodies(), [], 'what was agreed to before is not sent');
      await opened('asked once more');
      await p.click('#confirm-cancel');
      await closed('given up');

      // Refused: exact body once, the reason shown, the status read again, never resent.
      n = await calls();
      await p.evaluate(([e, r]) => { window.__dot.goneReplies.push({ status: 400, body: { error: e, kind: 'stale' } }); window.__dot.replies.push(r); }, [goneErrors.stale, roled(ORIGIN, [DOT, DOT1, MOVED, DOT5, DOT7])]);
      await press('dot1');
      await opened('dialog dot1');
      await p.click('#confirm-ok');
      await says('bad', 'refused');
      await reads(n + 1, 'read again');
      assert.deepEqual(await bodies(), [{ origin: ORIGIN, label: 'dot1', roleRevision: rev('b') }]);
      assert.match(await text(`${row('dot1')} #dot-msg`), ko ? /^Dot 연결이나 역할이 바뀌었습니다/ : /^The Dot’s connection or role changed/);
      assert.equal(await focusKey(), 'remove:dot1', 'focus stays on the button');
      await new Promise(r => setTimeout(r, 500));
      assert.equal((await bodies()).length, 1, 'never resent by itself');

      // Done: the card goes at once, the others and their switches stay, and the status is read once more.
      n = await calls();
      await p.evaluate(([r, s]) => { window.__dot.goneReplies.push(r); window.__dot.replies.push({ wait: true, ...s }); }, [gone('dot1'), roled(ORIGIN, [DOT, MOVED, DOT5, DOT7])]);
      await press('dot1');
      await opened('dialog dot1 again');
      await p.click('#confirm-ok');
      await says('ok', 'deleted');
      assert.deepEqual((await labels()).sort(), ['dot', 'dot3', 'dot5', 'dot7'], 'before it is read again');
      assert.deepEqual((await bodies())[1], { origin: ORIGIN, label: 'dot1', roleRevision: rev('b') });
      assert.equal(await text('#dot-msg'), T('dot1 연결을 삭제했습니다. 이 이름을 다시 쓰려면 ‘새 연결’을 누르세요.', 'Deleted the connection of dot1. To use this name again, press ‘New connection’.'));
      assert.equal(await focusKey(), 'refresh', 'focus on Refresh once the card is gone');
      await p.evaluate(() => window.__dot.release());
      await reads(n + 1, 'read once more');
      for (const l of ['dot', 'dot3']) assert.equal(await p.evaluate(s => document.querySelector(s).getAttribute('aria-checked'), `${row(l)} [data-role-switch]`), 'true', 'its switch stays');
      assert.equal((await p.evaluate(() => window.__dot.roleBodies)).length, 0, 'no switch change sent');

      // The Host got no answer from its server: settled by the one re-read.
      n = await calls();
      await p.evaluate(([e, r]) => { window.__dot.goneReplies.push({ status: 400, body: { error: e, kind: 'unreachable' } }); window.__dot.replies.push(r); },
        [goneErrors.unreachable, roled(ORIGIN, [DOT, DOT5, DOT7])]);
      await press('dot3');
      await opened('dialog dot3 again');
      await p.click('#confirm-ok');
      await says('ok', 'unknown resolved');
      await reads(n + 1, 'read once');
      assert.deepEqual((await bodies())[2], { origin: ORIGIN, label: 'dot3', roleRevision: rev('d') });
      assert.match(await text('#dot-msg'), ko ? /^dot3 연결을 삭제했습니다/ : /^Deleted the connection of dot3\./);
      assert.deepEqual((await labels()).sort(), ['dot', 'dot5', 'dot7']);
      assert.equal(await focusKey(), 'refresh');

      // Narrow screens, with the dialog open too: nothing sticks out of the page or the dialog.
      for (const width of [390, 320]) {
        await p.resize(width, 820, true);
        await press('dot');
        await opened('narrow dialog');
        await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const over = await p.evaluate(() => [document.documentElement.scrollWidth - innerWidth,
          ...['#dot-hub', '#confirm', '#confirm .sheet-foot'].map(s => document.querySelector(s)).map(e => e.scrollWidth - e.clientWidth)]);
        assert(over.every(v => v <= 1), `${lang} overflow at ${width}: ${over}`);
        if (process.env.MADANG_CHECK_IMAGES)
          writeFileSync(join(process.env.MADANG_CHECK_IMAGES, `dot-gone-${lang}-${width}.png`), await p.screenshot());
        await p.key('Escape');
        await closed('narrow cancel');
      }
      await p.resize(1280, 900, false);
      assert.equal((await bodies()).length, 3);

      if (ko) {
        // The server changes while the dialog is open: confirming sends nothing to either server.
        await press('dot');
        await opened('dialog before switch');
        n = await calls();
        await p.evaluate(([o, r]) => { window.__dot.replies.push(r); window.__dot.status.origin = o; }, [OTHER, roled(OTHER, [['dot', 1, 1, 0, 'workers', rev('a')]])]);
        await p.waitFor(k => window.__dot.calls === k + 1 && document.querySelectorAll('#dot-labels > li').length === 1, n, { what: 'new server read under the dialog' });
        await p.click('#confirm-ok');
        await says('warn', 'nothing done');
        assert.equal(await text('#dot-msg'), '그 사이 바뀌어 아무것도 하지 않았습니다. 지금 상태를 보고 다시 하세요.');
        assert.equal((await bodies()).length, 3, 'nothing sent after a server change');
      }

      assert(!p.requests.some(r => r.endsWith('/local/save')));
      assert.deepEqual(p.errors, []);
      assert(!p.requests.some(r => !r.startsWith(new URL(url).origin + '/') && !/^(about:|data:)/.test(r)));
      console.log('PASS', lang, 'delete: Dot tab only, in every state, Cancel and Escape, keyboard, asked again after a change, refused once and re-read, deleted with the others kept, unknown outcome resolved, 320–390px dialog' + (ko ? ', server change under the dialog' : ''));
    } finally {
      await p.close();
      await service.stop();
    }
  }

  // First-run wizard, Agents step: no Dot hub any more (Madang 0.5) and no status read before saving.
  const home = join(base, 'wizard');
  mkdirSync(home);
  writeFileSync(join(home, 'language.json'), JSON.stringify('ko'));
  writeFileSync(join(home, 'draft.json'), JSON.stringify({ v: 1, step: 2, furthest: 2, serverKind: 'pair', pairApproved: true, origin: 'https://wizard.example.invalid' }));
  const service = await listen(home, () => {}, {ilsonApp: async () => ({found: false})});
  const p = await openPage(browser.cdp);
  try {
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: harness + 'window.__dot.status = {dotStatusAvailable: true, localOperationsAvailable: true};' });
    await p.goto(service.link('providers'));
    await p.waitFor(() => !!document.querySelector('.add-group button')?.offsetWidth, null, { what: 'wizard agents step' });
    assert(await p.evaluate(() => !document.querySelector('#dot-hub, #dot-add, #dot-later, #dot-toggle, #dot-pointer')), 'no Dot hub on the agents step');
    assert(await p.evaluate(() => document.querySelector('#wiz-title').innerText.length > 0));
    await new Promise(r => setTimeout(r, 600));
    assert.equal(await p.evaluate(() => window.__dot.calls), 0);
    // The automatic tool search ran once against the fixture and has finished before the page closes.
    await p.waitFor(() => window.__dot.detects === 1 && document.querySelector('#working').hidden && !document.querySelector('[aria-busy="true"]'), null, { what: 'tool search done' });
    assert(!p.requests.some(r => /\/local\/(models|login)$/.test(r)), 'no tool started for an empty search (skills only reads files)');
    // No CLI ran under the test home. (AppData\Local\Microsoft\Windows\PowerShell comes from the Host's own display-language
    // check when it serves the page, which finishes before the page loads.)
    assert(!readdirSync(base).includes('.gemini'), 'no tool data under the test home');
    assert.deepEqual(p.errors, []);
    console.log('PASS wizard ko no Dot hub on the agents step, no status read');
  } finally {
    await p.close();
    await service.stop();
  }
} finally {
  await browser.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
