// Opt-in Edge/Chrome check of ‘New connection’ from end to end: the settings page of a real Host, the sign-in page of a real
// disposable server, and an OAuth client that ends the sign-in as ChatGPT does. Both https addresses exist only in this test,
// which answers them for the Host and for the browser. No account, clipboard or Ilson of this PC is touched.
//   MADANG_CHECK_IMAGES=<folder> also saves pictures of every step.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fixture } from './server-fixture.mjs';
import { own, trustedBrowser } from './trust-fixture.mjs';
import { findBrowser, launchBrowser, openPage, overflowReport } from './console-browser.mjs';
import { mcpRequest } from '../mcp-call.mjs';

const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const fresh = () => randomBytes(32).toString('base64url');
const sha = (s, format = 'hex') => createHash('sha256').update(s).digest(format);
const origin = 'https://connect.example.invalid', away = 'https://chat.example.invalid', shots = process.env.MADANG_CHECK_IMAGES;
const texts = JSON.parse(readFileSync(join(import.meta.dirname, '../host/instructions.json'), 'utf8'));
if (shots) mkdirSync(shots, { recursive: true });
const network = globalThis.fetch;
const browser = await launchBrowser(executable);

async function exercise(lang) {
  const ko = lang === 'ko', T = (k, e) => ko ? k : e;
  const f = await fixture(), password = fresh(), ilson = [], sent = [], tokens = new Map();
  let host, page, client;
  const signIns = [];
  try {
    f.initDisposable(origin);
    // This PC, which the server belongs to.
    const dir = join(f.root, 'host');
    mkdirSync(dir);
    const { ownerKey } = await import('../host/owner-key.mjs');
    own(f.home, ownerKey(dir));
    await f.start({ test: true });
    const { PC_KEY: key } = JSON.parse(readFileSync(join(f.home, 'secrets.json')));
    const post = (path, body, headers = {}) => network(f.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    // The client's address: takes the code and trades it for a token, as ChatGPT's own server does; also checks a subscription.
    client = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://client');
      if (req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        return res.end(JSON.stringify({ challenge: JSON.parse(body).challenge }));
      }
      const started = tokens.get(url.searchParams.get('state'));
      if (started && url.searchParams.get('code')) {
        const r = await network(f.base + '/oauth/token', { method: 'POST', body: new URLSearchParams({ ...started.params, grant_type: 'authorization_code',
          code: url.searchParams.get('code'), code_verifier: started.verifier }) });
        started.token = (await r.json()).access_token;
      }
      res.setHeader('Content-Type', 'text/html');
      res.end('<title>client</title><p id="came">' + (started?.token ? 'in' : 'out'));
    }).listen(0, '127.0.0.1');
    await once(client, 'listening');
    const back = 'http://127.0.0.1:' + client.address().port, redirect_uri = away + '/cb';
    const { client_id } = await (await post('/oauth/register', { client_name: 'ChatGPT', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' })).json();

    writeFileSync(join(dir, 'language.json'), JSON.stringify(lang));
    const { saveJSON } = await import('../host/platform.mjs');
    const { listen } = await import('../host/main.mjs');
    const device = { origin, token: fresh(), hostId: 'pc_000000000001' };
    saveJSON(join(dir, 'servers.json'), [{ ...device, key }]);
    saveJSON(join(dir, 'host.json'), { ...device, name: 'PC', roots: [], providers: [], permission: 'read', pcWorkspace: false, discoverGit: false, userProviders: false });
    globalThis.fetch = async (url, options) => {
      const u = new URL(url.url ?? url);
      if (u.origin !== origin) return network(url, options);
      if (u.pathname === '/device/v1/sync') return Response.json({}, { status: 503 });
      sent.push(String(options?.body));
      return network(f.base + u.pathname + u.search, options);
    };
    host = await listen(dir, () => {}, {ilsonApp: async body => { ilson.push(body); return body.connect === undefined ? { found: true } : { opened: true }; } });
    page = await openPage(browser.cdp, { width: 1280, height: 900, locale: ko ? 'ko-KR' : 'en-US' });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.copies = [];
      Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => { if (window.noCopy) throw Error('blocked'); window.copies.push(text); }}});
      document.execCommand = () => false;
      const now = Date.now.bind(Date); window.ahead = 0; Date.now = () => now() + window.ahead;
      const real = window.fetch.bind(window);   // deaf: the PC’s answers about the time do not come
      window.fetch = (url, init) => window.deaf && String(init?.body).includes('accept-status') ? Promise.reject(Error('deaf')) : real(url, init);` });
    const text = sel => page.evaluate(s => document.querySelector(s)?.innerText ?? null, sel);
    const has = (sel, what = sel) => page.waitFor(s => !!document.querySelector(s), sel, { what });
    const gone = sel => page.waitFor(s => !document.querySelector(s), sel, { what: 'no ' + sel });
    const states = () => page.evaluate(() => [...document.querySelectorAll('[data-con-step]')].map(e => e.dataset.state).join(' '));
    // The next request of this kind waits until window.__go().
    const stall = (op, action) => page.evaluate(([op, action]) => {
      const real = window.fetch;
      window.__go = null;
      window.fetch = async (u, i) => {
        if (String(u).endsWith('/local/' + op) && (!action || JSON.parse(i.body).action === action)) { window.fetch = real; await new Promise(go => { window.__go = go; }); }
        return real(u, i);
      };
    }, [op, action]);
    // A press as a person makes it: once the button no longer rests after the requests changed.
    const press = async sel => {
      await page.waitFor(s => { const b = document.querySelector(s); return b && b.getAttribute('aria-disabled') !== 'true'; }, sel, { what: 'ready ' + sel });
      await page.click(sel);
    };
    const footer = () => page.evaluate(() => [...document.querySelectorAll('#dot-connect .con-foot button')].map(b => b.innerText).join(' '));
    const at = want => page.waitFor(w => [...document.querySelectorAll('[data-con-step]')].map(e => e.dataset.state).join(' ') === w, want, { what: 'steps ' + want });
    // Every open window of the settings page is left by a fresh link, as a program that asks for the window gives one.
    const visit = async (...args) => { await page.goto('about:blank'); await page.goto(host.link(...args)); await has(args[0] === 'dots' ? '#dot-hub' : '.sec-req', args[0] + ' tab'); };

    const theme = (p, value) => p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    async function look(p, name, { settle = true } = {}) {
      for (const [width, height] of [[1280, 900], [390, 844]]) {
        await p.resize(width, height, width < 600);
        if (settle) await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60)))));
        const over = await p.evaluate(overflowReport);
        assert(!over.scroll && !over.out.length, `${lang} ${name} at ${width}: ${JSON.stringify(over)}`);
        if (shots) for (const value of ['light', 'dark']) {
          await theme(p, value);
          await p.evaluate(() => new Promise(r => setTimeout(r, 250)));
          writeFileSync(join(shots, `${name}-${lang}-${width === 390 ? 'phone' : 'desktop'}-${value}.png`), await p.screenshot());
        }
      }
      await theme(p, 'light');
      await p.resize(1280, 900, false);
    }

    // One sign-in, in a browser of its own. The browser knows no such address; the test answers for it, cookies included.
    async function signIn(locale = ko ? 'ko-KR' : 'en-US') {
      const p = await openPage(browser.cdp, { width: 1280, height: 900, locale }), jar = new Map();
      signIns.push(p);
      browser.cdp.on(async msg => {
        if (msg.sessionId !== p.sessionId || msg.method !== 'Fetch.requestPaused') return;
        const { requestId, request } = msg.params, u = new URL(request.url);
        try {
          const headers = Object.fromEntries(Object.entries(request.headers).filter(([k]) => !/^(host|connection|content-length|cookie)$/i.test(k)));
          const r = await network((u.origin === away ? back : f.base) + u.pathname + u.search, { method: request.method, redirect: 'manual', body: request.postData,
            headers: { ...headers, Cookie: [...jar].map(c => c.join('=')).join('; ') } });
          if (u.origin === origin) for (const c of r.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c); jar.set(k, v); }
          await p.send('Fetch.fulfillRequest', { requestId, responseCode: r.status, body: Buffer.from(await r.arrayBuffer()).toString('base64'),
            responseHeaders: [...r.headers].filter(([k]) => !/^(content-encoding|content-length|transfer-encoding|set-cookie)$/i.test(k)).map(([name, value]) => ({ name, value })) });
        } catch { await p.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}); }
      });
      await p.send('Fetch.enable', { patterns: [origin, away].map(o => ({ urlPattern: o + '/*' })) });
      const verifier = fresh(), state = fresh(), params = { client_id, redirect_uri, resource: origin + '/mcp' };
      tokens.set(state, { params, verifier });
      await p.goto(origin + '/authorize?' + new URLSearchParams({ ...params, scope: 'mail', state, response_type: 'code', code_challenge: sha(verifier, 'base64url'), code_challenge_method: 'S256' }));
      return Object.assign(p, {
        code: () => p.evaluate(() => document.querySelector('.code')?.innerText ?? ''),
        says: words => p.waitFor(w => document.querySelector('#state')?.innerText.includes(w), words, { what: 'sign-in page says ' + words }),
        token: async () => { await p.waitFor(() => document.querySelector('#came')?.innerText === 'in', null, { what: 'back at the client' }); return tokens.get(state).token; },
      });
    }

    const session = await (async () => {
      const link = new URL(host.link('dots'));
      const call = (op, body, token) => network(link.origin + '/local/' + op, { method: 'POST', headers: { Origin: link.origin, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
      return (await (await call('exchange', {}, new URLSearchParams(link.hash.slice(1)).get('local'))).json()).session;
    })();
    const security = async body => {
      const web = new URL(host.link('dots')).origin;
      // The Host makes one signed change at a time, and the page may still be closing its window.
      let r;
      for (let i = 0; i < 40 && !r?.ok; i++) r = await new Promise(go => setTimeout(go, i && 50)).then(() => network(web + '/local/security', { method: 'POST', headers: { Origin: web, 'Content-Type': 'application/json', Authorization: 'Bearer ' + session }, body: JSON.stringify({ origin, ...body }) }));
      assert.equal(r.status, 200, JSON.stringify(body));
      return r.json();
    };
    // Nobody has pressed ‘New connection’: the sign-in page refuses, asks for no password and says what to press.
    const before = await signIn();
    assert(await before.evaluate(() => !document.querySelector('input:not([type=hidden])') && !!document.querySelector('a.primary')), 'closed: nothing to fill in');
    assert((await before.evaluate(() => document.body.innerText)).includes(T('‘새 연결’', '‘New connection’')));
    await look(before, 'web-closed');
    await visit('dots');
    assert.deepEqual(await page.evaluate(() => window.copies), [], 'nothing happens before the press');
    // One press starts the five minutes, copies the address and looks for Ilson.
    await page.click('#dot-hub [data-con="start"]');
    await has('#dot-connect [data-left]', 'time left');
    await page.waitFor(() => window.copies.length === 1, null, { what: 'address copied' });
    assert.equal(await page.evaluate(() => window.copies[0]), origin + '/mcp');
    assert.equal(await text('[data-con-copy="address"]'), T('복사했습니다', 'Copied'));
    assert.match(await text('[data-left]'), ko ? /^(5분 0|4분 \d+)초 남음$/ : /^(5 min 0|4 min \d+) s left$/);
    assert.equal(await states(), 'now later later');
    assert(await page.evaluate(() => !document.querySelector('dialog[open]')), 'on the page while no Dot is connected');
    assert.equal(await footer(), T('닫기', 'Close'));
    await page.click('[data-con-copy="name"]');
    await page.waitFor(() => window.copies.length === 2, null, { what: 'name copied' });
    assert.equal(await page.evaluate(() => window.copies[1]), 'madang');
    assert.deepEqual([await text('[data-con-copy="address"]'), await text('[data-con-copy="name"]')], [T('주소 복사', 'Copy address'), T('복사했습니다', 'Copied')]);
    await page.click('[data-con-copy="address"]');
    await page.waitFor(() => window.copies.length === 3, null, { what: 'address copied again' });
    await page.evaluate(() => { window.copies.splice(1); });
    await look(page, 'page-1-address');
    // The page that refused goes on with its one button.
    await before.click('a.primary');
    await has('[data-request]', 'the same sign-in once more');
    assert.equal(await text('[data-request] .con-number'), await before.code());
    await press('[data-con^="deny-"]');
    await gone('[data-request]');

    // A request comes by itself, with the number of its sign-in page.
    const a = await signIn();
    await has('[data-request]', 'the request');
    // The buttons rest for a second, so a press that was meant for another one does nothing.
    assert.equal(await page.evaluate(() => { const b = document.querySelector('[data-con-allow]'); b.click(); return b.getAttribute('aria-disabled'); }), 'true');
    assert.equal(await text('[data-con-note]'), T('연결 요청이 왔습니다.', 'A connection request arrived.'));
    assert.equal(await footer(), T('거절 dot1로 허용', 'Deny Allow as dot1'));
    assert.equal(await states(), 'done now later');
    const code = await a.code();
    assert.match(code, /^\d{3} \d{3}$/);
    assert.equal(await text('[data-request] .con-number'), code);
    assert.match(await text('[data-request] .con-who'), ko ? /ChatGPT 앱이 밝힌 이름[\s\S]*chat\.example\.invalid/ : /ChatGPT the name it gave[\s\S]*chat\.example\.invalid/);
    assert.equal(await page.evaluate(() => document.querySelector('[data-con-name]').value), 'dot1', 'the first free number');
    await page.type('#con-memo', T('회사 계정', 'Work account'));
    await look(page, 'page-2-allow');
    await a.says(T('허용을 기다리는 중…', 'Waiting'));
    await look(a, 'web-waiting');
    // A second one. A chosen name stays while the window asks again.
    await page.evaluate(() => { const s = document.querySelector('[data-con-name]'); s.value = 'dot4'; s.dispatchEvent(new Event('change')); s.focus(); });
    const b = await signIn();
    await page.waitFor(() => document.querySelectorAll('[data-request]').length === 2, null, { what: 'two requests' });
    await page.evaluate(() => new Promise(r => setTimeout(r, 2500)));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-con-name]')].map(s => s.value)), ['dot4']);
    assert.equal(await footer(), T('닫기', 'Close'), 'each request has its own buttons');
    assert.equal(await page.evaluate(() => document.activeElement?.id === document.querySelector('[data-con-name]').id), true, 'focus kept');
    assert.equal(await page.evaluate(() => document.querySelector('#con-memo').value), T('회사 계정', 'Work account'), 'the memo is kept too');
    await look(page, 'page-2-two');
    const mine = await page.evaluate(c => [...document.querySelectorAll('[data-request]')].find(r => r.querySelector('.con-number').innerText === c).dataset.request, code);
    // While it is being let in, its name and its memo stand still: they go with it as they were at the press.
    const note = T('회사 계정, 5층', 'Work account, floor 5');
    await page.type('#con-memo', note);
    await stall('security', 'approve');
    await press(`[data-request="${mine}"] [data-con-allow]`);
    await page.waitFor(() => !!window.__go);
    assert(await page.evaluate(() => ['#con-name', '#con-memo'].every(f => document.querySelector(f).closest('[inert]'))), 'name and memo stand still');
    await page.evaluate(() => window.__go());
    const token = await a.token();
    await b.says(T('마당에서 거절했습니다.', 'It was denied in Madang.'));
    assert(await b.evaluate(() => !document.querySelector('.lede').offsetWidth && !document.querySelector('.code').offsetWidth), 'nothing is asked for any more');
    await look(b, 'web-denied');
    await at('done done now');
    await has('[data-todo="sign-in"][data-done]', 'signed in');
    assert.match(await text('[data-con-step="2"] .con-body'), ko ? /^‘dot4’ 연결을 허용했습니다\.$/ : /^Allowed the connection “dot4”\.$/);
    assert.equal(await footer(), T('닫기 일손도 연결하기', 'Close Connect Ilson too'));
    assert.equal(await page.evaluate(() => document.querySelector('dialog[open]')), null);
    await look(page, 'page-3-finish');

    // The two texts, then the subscription ticks itself.
    await page.click('[data-con-copy="shared"]');
    await page.waitFor(() => window.copies.length === 2, null, { what: 'instructions copied' });
    await page.click('[data-con-copy="subscribe"]');
    await page.waitFor(() => window.copies.length === 3, null, { what: 'subscription copied' });
    const copies = await page.evaluate(() => window.copies);
    assert.equal(copies[2], texts['dot/SUBSCRIBE.md']);
    assert(Object.values(texts).includes(copies[1]) && copies[1] !== copies[2]);
    await page.evaluate(() => { window.noCopy = true; });
    await page.click('[data-con-copy="shared"]');
    await has('[data-con-box="shared"]', 'the text to copy by hand');
    assert.equal(await page.evaluate(() => document.querySelector('[data-con-box="shared"]').value), copies[1]);
    await page.evaluate(() => { window.noCopy = false; });
    await page.click('[data-con-copy="shared"]');
    await gone('[data-con-box="shared"]');
    const subscribe = mcpRequest('events/subscribe', { name: 'mail.received', arguments: { to: 'dot4' },
      delivery: { mode: 'webhook', url: back + '/', secret: 'whsec_' + randomBytes(32).toString('base64') } });
    assert.equal((await network(f.base + '/mcp', { method: 'POST', headers: { ...subscribe.headers, Authorization: 'Bearer ' + token }, body: subscribe.body })).status, 200);
    await at('done done done');
    assert.match(await text('[data-todo="subscribe"][data-done]'), /dot4/);
    await look(page, 'page-3-done');
    assert(ilson.every(body => !Object.keys(body).length));
    await page.click('[data-con="ilson"]');
    await page.waitFor(() => true);
    for (let i = 0; i < 50 && !ilson.some(b => b.connect); i++) await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(ilson.at(-1), { connect: 'dot4' });
    await has('[data-con-note][data-tone="ok"]', 'where it goes on');
    await press('[data-con="close"]');
    await has('#dot-labels [data-label="dot4"][data-state="ok"]', 'the card of the Dot');
    // The memo from the window stands on the card and is changed there. It is a file on this PC and never left it.
    const memo = () => text('[data-label="dot4"] .dot-memo');
    const saved = () => JSON.parse(readFileSync(join(dir, 'dot-memos.json'), 'utf8'))[origin];
    assert.equal(await memo(), note);
    assert.deepEqual(saved(), { dot4: note });
    await look(page, 'card-memo');
    const change = async value => {
      await page.click('[data-menu="dot:dot4"]');
      await page.click('#dot-menu [role=menuitem]');
      await has('dialog#dot-memo[open]');
      await page.evaluate(() => { const i = document.querySelector('#dot-memo-text'); i.value = ''; i.dispatchEvent(new Event('input')); });
      if (value) await page.type('#dot-memo-text', value);
      else await look(page, 'card-memo-edit');
      await page.click('#dot-memo .primary');
      await gone('dialog#dot-memo');
    };
    await change('');
    assert.deepEqual([await memo(), saved()], [null, {}]);
    // Written on while it is being saved: the window stays with the rest, for the next save.
    await page.click('[data-menu="dot:dot4"]');
    await page.click('#dot-menu [role=menuitem]');
    await page.type('#dot-memo-text', 'first');
    await stall('dot-memo');
    await page.click('#dot-memo .primary');
    await page.waitFor(() => !!window.__go);
    await page.type('#dot-memo-text', 'second');
    await page.evaluate(() => window.__go());
    await page.waitFor(() => document.querySelector('[data-label="dot4"] .dot-memo')?.textContent === 'first', null, { what: 'the memo that was sent' });
    assert.equal(await page.evaluate(() => document.querySelector('dialog#dot-memo[open] #dot-memo-text')?.value), 'second', 'what was written meanwhile');
    await page.click('#dot-memo .primary');
    await gone('dialog#dot-memo');
    assert.deepEqual([await memo(), saved()], ['second', { dot4: 'second' }]);
    await change('me@example.com');
    assert.deepEqual([await memo(), saved()], ['me@example.com', { dot4: 'me@example.com' }]);
    // The same memo is written in two windows. What the other one has saved meanwhile is shown, and the owner chooses.
    const other = await openPage(browser.cdp, { shareWith: page });
    signIns.push(other);
    const write = async (p, value) => {
      await p.send('Page.bringToFront');
      await p.click('[data-menu="dot:dot4"]');
      await p.click('#dot-menu [role=menuitem]');
      await p.waitFor(() => document.querySelector('dialog#dot-memo[open]'));
      await p.type('#dot-memo-text', value);
    };
    const save = async p => {
      await p.click('#dot-memo .primary');
      return p.waitFor(() => !document.querySelector('dialog#dot-memo') ? 'closed' : document.querySelector('#dot-memo-news')?.innerText);
    };
    await other.goto(host.link('dots'));
    await other.waitFor(() => document.querySelector('[data-menu="dot:dot4"]'));
    for (const [button, news, kept] of [['keep', 'floor 2', 'floor 2'], ['mine', 'floor 3', 'my window']]) {
      await write(page, 'my window');
      await write(other, news);
      assert.equal(await save(other), 'closed');
      await page.send('Page.bringToFront');
      const said = await save(page);
      assert.deepEqual([saved(), await page.evaluate(() => document.querySelector('#dot-memo-text')?.value)], [{ dot4: news }, 'my window'], 'neither is lost');
      assert(said.includes(T('쓰는 사이 메모가 바뀌었습니다. 지금 메모: “', 'The memo changed while you were writing. Memo now: “') + news + '”'), said);
      await look(page, 'card-memo-changed');
      await page.click('#dot-memo [data-memo="' + button + '"]');
      await gone('dialog#dot-memo');
      assert.deepEqual([await memo(), saved()], [kept, { dot4: kept }]);
    }
    await other.close();
    await change('me@example.com');
    assert(!sent.some(body => /example\.com|회사 계정|Work account|floor|window/.test(body)), 'no server was told');
    await gone('#dot-connect');
    console.log(`PASS ${lang} first connection on the page: number, name, one of two allowed, texts, subscription, Ilson`);

    // Another program asks for the window: the name is only a suggestion.
    const choice = () => page.evaluate(() => document.querySelector('[data-con-name]').value);
    for (const [name, want] of [['dot3', 'dot3'], ['dot4', 'dot1'], ['a b', 'dot1']]) {
      await visit('dots', name);
      await has('dialog#dot-connect[open] [data-left]', 'window opened for ' + name);
      if (name === 'dot3') await look(page, 'window-1-address');
      const s = await signIn();
      await has('[data-request]');
      assert.equal(await choice(), want, name);
      assert(await page.evaluate(() => ![...document.querySelectorAll('[data-con-name] option')].some(o => o.value === 'dot4')), 'a name in use is not offered');
      if (name === 'dot3') {
        const pick = value => page.evaluate(v => { const s = document.querySelector('[data-con-name]'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }, value);
        await page.type('#con-memo', T('회사 계정', 'Work account'));
        await pick('dot7');
        assert.deepEqual(await page.evaluate(() => [document.querySelector('[data-con-allow]').innerText, document.querySelector('#con-memo').value]),
          [T('dot7로 허용', 'Allow as dot7'), T('회사 계정', 'Work account')], 'the button follows the name, and what was typed stays');
        await pick('dot3');
        await page.waitFor(() => document.querySelector('[data-con-allow]').getAttribute('aria-disabled') !== 'true', null, { what: 'rested' });
        await look(page, 'window-2-allow');
        await page.evaluate(() => { window.deaf = true; window.ahead += 245000; });
        await has('[data-con="renew"]', 'start again beside a waiting request');
        assert.equal(await footer(), T('거절 dot3으로 허용', 'Deny Allow as dot3'));
        await look(page, 'window-2-low');
        await page.evaluate(() => { window.deaf = false; window.ahead = 0; });
      }
      await press('[data-con^="deny-"]');
      await s.says(T('마당에서 거절했습니다.', 'It was denied in Madang.'));
      await gone('[data-request]');
      assert.equal(await states(), 'now later later');
      await press('[data-con="close"]');
      await gone('dialog#dot-connect');
    }
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.dotKey), 'connect', 'focus back on the button');
    assert.deepEqual((await security({ action: 'accept-status' })).accept, { left: 0, requests: [] }, 'closing stops accepting');
    // A reload shows the tab, not the window again.
    await page.evaluate(() => location.reload());
    await has('#dot-hub');
    assert(await page.evaluate(() => !document.querySelector('dialog#dot-connect')));
    console.log(`PASS ${lang} --connect with a free, a taken and a bad name; denial; closing stops accepting`);

    // The time runs out on the page and starts again with one press; the name was taken meanwhile; the server is locked.
    await page.click('[data-dot-connect]');
    await has('dialog#dot-connect [data-left]');
    await page.evaluate(() => { window.deaf = true; window.ahead += 250000; });
    await has('[data-con="renew"]', 'start again before the end');
    await look(page, 'window-1-low');
    await page.evaluate(() => { window.ahead += 60000; });
    await page.waitFor(w => document.querySelector('[data-con-step="2"]').innerText.includes(w), T('시간이 지나', 'The time ran out'), { what: 'time ran out' });
    await look(page, 'window-1-expired');
    await page.evaluate(() => { window.deaf = false; });
    await security({ action: 'accept-close' });
    await page.click('[data-con="renew"]');
    await has('[data-left]');
    // The buttons of the first request go up to it when a second one comes. The one in hand stays so.
    const c = await signIn();
    await has('[data-request]');
    const inHand = () => page.evaluate(() => document.activeElement.dataset.con ?? document.activeElement.innerText);
    const denies = await page.evaluate(() => { const b = document.querySelector('[data-con^="deny-"]'); b.focus(); return b.dataset.con; });
    const d = await signIn();
    await page.waitFor(() => document.querySelectorAll('[data-request]').length === 2);
    assert.equal(await inHand(), denies, 'the button in hand');
    await look(page, 'window-2-several');
    await page.evaluate(() => { window.deaf = true; });
    await security({ action: 'accept-close' });
    await c.says(T('시간이 지났습니다.', 'The time ran out.'));
    await look(c, 'web-expired');
    await press('[data-con-allow]');
    await page.evaluate(() => { window.deaf = false; });
    await has('[data-con-note][data-tone="bad"]', 'why it failed');
    await gone('[data-request]');
    await page.waitFor(w => document.querySelector('[data-con-note][data-tone="bad"]')?.innerText.includes(w), T('이미 끝났습니다', 'has ended'), { what: 'what to do' });
    await has('[data-left]', 'accepting again');
    await look(page, 'window-2-failed');
    await d.says(T('시간이 지났습니다.', 'The time ran out.'));
    await press('[data-con="close"]');
    await gone('dialog#dot-connect');
    await security({ action: 'lock' });
    await page.click('[data-dot-connect]');
    await has('[data-con="unlock"]', 'locked');
    await look(page, 'window-1-locked');
    await page.click('[data-con="unlock"]');
    await has('[data-left]', 'accepting after unlocking');
    const e = await signIn();
    await has('[data-request]');
    await press('[data-con-allow]');
    await e.token();
    await at('done done now');
    await has('[data-todo="sign-in"][data-done]');
    await look(page, 'window-3-finish');
    await page.key('Escape');
    await gone('dialog#dot-connect');
    console.log(`PASS ${lang} time over and started again, a request that ended, a locked server`);

    // The window is closed while the Dot is still being let in: its memo is kept all the same.
    await page.click('[data-dot-connect]');
    await has('dialog#dot-connect [data-left]');
    const g = await signIn();
    await has('[data-request]');
    const named = await choice();
    await page.type('#con-memo', T('둘째 계정', 'Second account'));
    await stall('security', 'approve');
    await press('[data-con-allow]');
    await page.waitFor(() => !!window.__go);
    await page.key('Escape');
    await gone('dialog#dot-connect');
    await page.evaluate(() => window.__go());
    await g.token();
    for (let i = 0; i < 100 && !saved()[named]; i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(saved()[named], T('둘째 계정', 'Second account'));
    console.log(`PASS ${lang} a memo outlives a window that is closed early`);

    // A new browser of the work console: its number, the widest access chosen beforehand, one press.
    await security({ action: 'recover', password, confirmation: password });
    const phone = trustedBrowser(f, origin);
    await phone.call('auth/password', { password });
    const asked = await phone.call('auth/trust', { action: 'request', name: T('휴대폰', 'Phone') });
    await visit('security');
    assert.equal((await text('.sec-req .code')).replace(' ', ''), asked.code);
    assert.equal(await page.evaluate(() => document.querySelector('.sec-req input[type=radio]:checked').value), 'approve');
    assert(await page.evaluate(() => !document.querySelector('.sec-req input[type=checkbox]')), 'one press, as in the window');
    await look(page, 'security-request');
    await page.click('.sec-req [data-approve]');
    await gone('.sec-req');
    assert.equal((await phone.call('auth/trust', { action: 'status' })).state, 'approved');
    assert.match(await text('#m-body'), ko ? /휴대폰[\s\S]*작업 지시와 승인 권한/ : /Phone[\s\S]*Assign and approve access/);
    await look(page, 'security');
    console.log(`PASS ${lang} a new browser in Security and devices`);
    for (const p of [page, ...signIns]) assert.deepEqual(p.errors, []);
    assert(!page.requests.some(u => u.startsWith(origin)), 'the settings page never asks the server itself');
  } catch (e) {
    if (shots) for (const [i, p] of [page, ...signIns].entries()) if (p) {
      writeFileSync(join(shots, `failure-${lang}-${i}.png`), await p.screenshot().catch(() => ''));
      console.error(i, p.errors, p.requests.slice(-3).map(u => u.replace(/\?.*/, '')), await p.evaluate(() => document.body.innerText.slice(-300)).catch(() => ''));
    }
    throw e;
  } finally {
    for (const p of [page, ...signIns]) await p?.close();
    try { await host?.stop(); } finally { globalThis.fetch = network; client?.close(); await f.cleanup(); }
  }
}
try {
  for (const lang of process.argv[2] ? [process.argv[2]] : ['ko', 'en']) await exercise(lang);
} finally { await browser.close(); }
