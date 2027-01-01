// Opt-in browser smoke test of the web console. Not part of the default checks.
//   CONSOLE_BROWSER=ego node test/console-browser.mjs                       in ego lite (ego-bridge.mjs)
//   CONSOLE_BROWSER=path\to\electron.exe node test/console-browser.mjs     in Electron, without any window (electron-bridge.mjs)
//   CONSOLE_BROWSER=path\to\browser.exe node test/console-browser.mjs      in a headless one of its own
// Everything is disposable: a loopback Madang server from server-fixture.mjs, a
// simulated PC that speaks the real device API, and a headless browser with a
// fresh temporary profile. The browser resolves no names and sends every
// non-loopback request to a closed local proxy port, so nothing leaves the PC.
// No agent is launched and no real account, profile or installed copy is used.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture, env as fixtureEnv } from './server-fixture.mjs';
import { launchEgo } from './ego-bridge.mjs';
import { launchElectron } from './electron-bridge.mjs';
import { PATIENCE } from './patience.mjs';
import { manager, takeOver } from './trust-fixture.mjs';

const sha = s => createHash('sha256').update(s).digest('hex');
const fresh = () => randomBytes(32).toString('base64url');

// ---------- browser over the DevTools protocol ----------

// Never one of its own choice: on Windows, headless Edge can leave its windows in Alt+Tab after every process has ended.
export function findBrowser() {
  const env = process.env.CONSOLE_BROWSER;
  return env === 'ego' || env && existsSync(env) ? env : null;
}

// publicOrigin: this one made-up http origin also leads to loopback, and counts as a secure page as its https one would.
export async function launchBrowser(executable, { lang = 'en-US', localHost = false, publicOrigin = '' } = {}) {
  if (executable === 'ego') {
    // It resolves names as the PC does, so a made-up public address leads nowhere there.
    if (publicOrigin) { console.log('SKIP a made-up public address needs CONSOLE_BROWSER to name a browser program'); process.exit(0); }
    return launchEgo();
  }
  const names = [...(localHost ? ['localhost'] : []), ...(publicOrigin ? [new URL(publicOrigin).hostname] : [])];
  sweepProfiles();
  const profile = mkdtempSync(join(tmpdir(), 'madang-browser-' + process.pid + '-'));
  const electron = /electron(?:\.exe)?$/i.test(executable);
  const args = [
    // Without this, Edge starts itself again outside this process and stays, with all its helpers, when a run is cut off.
    '--edge-skip-compat-layer-relaunch',
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-domain-reliability',
    '--disable-client-side-phishing-detection', '--disable-default-apps', '--no-pings', '--metrics-recording-only',
    '--disable-features=Translate,OptimizationHints,MediaRouter,msSmartScreenProtection,msEdgeShopping,EdgeCollections,msUndersideButton,AutofillServerCommunication',
    // No name resolution, and any non-loopback connection goes to a closed port.
    '--host-resolver-rules=' + names.map(name => 'MAP ' + name + ' 127.0.0.1, ').join('') + 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>;127.0.0.1' + names.map(name => ';' + name).join(''),
    ...(publicOrigin ? ['--unsafely-treat-insecure-origin-as-secure=' + publicOrigin] : []),
    '--lang=' + lang, '--accept-lang=' + lang, '--window-size=1280,900', 'about:blank',
  ];
  if (electron) {
    try {
      const { cdp, exited, kill } = await launchElectron(executable, { profile, names, args: args.filter(a => /^--(?:host-resolver-rules|unsafely|lang|accept-lang)/.test(a)) });
      return { cdp, profile, async close() {
        try { await Promise.race([cdp.send('Browser.close'), delay(5000, null, {ref:false})]); } catch { /* Already gone. */ }
        await Promise.race([exited, delay(3000, null, {ref:false})]);
        // Now and then Electron does not end by itself. Its helpers end with it.
        kill();
        cdp.close();
        await stopProfile(profile);
      } };
    } catch (error) {
      await stopProfile(profile);
      throw error;
    }
  }
  // The browser is this process's own child and ends with it, however it ends (Windows job object).
  const launcher = spawn(executable, args, { stdio: 'ignore', windowsHide: true });
  const exited = new Promise(resolve => {
    launcher.once('exit', resolve);
    launcher.once('error', resolve);
  });
  const portFile = join(profile, 'DevToolsActivePort');
  let ws;
  for (let i = 0; i < 300 && !ws; i++) {
    await delay(100);
    try {
      const [port, path] = readFileSync(portFile, 'utf8').split('\n');
      if (port && path) ws = 'ws://127.0.0.1:' + port.trim() + path.trim();
    } catch { /* Not yet written. */ }
  }
  let cdp;
  try {
    if (!ws) throw new Error('Browser did not start');
    cdp = await connect(ws);
  } catch (error) {
    await stopProfile(profile);
    throw error;
  }
  async function close() {
    try { await Promise.race([cdp.send('Browser.close'), delay(5000, null, {ref:false})]); } catch { /* Already gone. */ }
    cdp.close();
    // A successful Browser.close reply precedes the last profile writes.
    await Promise.race([exited, delay(3000, null, {ref:false})]);
    await stopProfile(profile);
  }
  return { cdp, close, profile };
}

// The profile of a run that was cut off stays behind. The next run removes it.
function sweepProfiles() {
  for (const name of readdirSync(tmpdir())) {
    const pid = Number(/^madang-browser-(\d+)-/.exec(name)?.[1]);
    if (!pid) continue;
    try { process.kill(pid, 0); } catch (error) {
      if (error.code === 'ESRCH') try { rmSync(join(tmpdir(), name), { recursive: true, force: true }); } catch { /* Next time. */ }
    }
  }
}

// Remove the disposable profile; if the browser still holds it, stop only the
// processes whose command line names this exact temporary profile.
async function stopProfile(profile) {
  // The launcher can exit before Edge's subprocesses. Windows can report EPERM
  // immediately even with rmSync's maxRetries. Allow a graceful shutdown first.
  for (let attempt = 0; ; attempt++) {
    try { rmSync(profile, { recursive: true, force: true }); return; }
    catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES'].includes(error.code)) throw error;
      // On a PC short of memory the browser can take long to go. That is no result of the test: the next run removes the rest.
      if (attempt >= 40) return;
    }
    await delay(Math.min(500, 50 * (attempt + 1)));
    if (attempt !== 10) continue;
    if (process.platform === 'win32') {
      spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `$pattern = '(?:^|\\s)"?--user-data-dir="?' + [regex]::Escape($env:MADANG_TEST_PROFILE) + '"?(?:\\s|$)'
         Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match $pattern } |
           ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { windowsHide: true, timeout: 30000, env: { ...process.env, MADANG_TEST_PROFILE: profile } });
    } else spawnSync('pkill', ['-f', profile]);
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('CDP connect failed')); });
  let next = 0;
  const waiting = new Map(), listeners = new Set();
  socket.onclose = () => {
    for (const pending of waiting.values()) pending.reject(new Error('CDP connection closed'));
    waiting.clear();
  };
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    } else if (msg.method) for (const l of listeners) l(msg);
  };
  return {
    send(method, params = {}, sessionId) {
      const id = ++next;
      socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
      // A blocked page (an unanswered dialog, a hung script) fails the step instead of hanging the run.
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout: ' + method)); }, 30000 * PATIENCE);
        waiting.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
      });
    },
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    close() { socket.close(); },
  };
}

// Isolated by default. A second tab can share the first page's disposable profile.
export async function openPage(cdp, { width = 1280, height = 900, mobile = false, locale, shareWith } = {}) {
  const { browserContextId } = shareWith ?? await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  const errors = [], requests = [], dialogs = [];
  let answer = true;
  cdp.on(msg => {
    if (msg.sessionId !== sessionId) return;
    // confirm()/alert() block input events; answer them and keep the text for checks.
    if (msg.method === 'Page.javascriptDialogOpening') {
      dialogs.push(msg.params.type + ': ' + msg.params.message);
      send('Page.handleJavaScriptDialog', { accept: answer }).catch(() => {});
    }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error')
      errors.push('console.error: ' + msg.params.args.map(a => a.value ?? a.description).join(' '));
    if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  if (locale) {
    // navigator.language follows Accept-Language; Intl follows the locale override.
    const { userAgent } = await cdp.send('Browser.getVersion');
    await send('Network.setUserAgentOverride', { userAgent, acceptLanguage: locale });
    await send('Emulation.setLocaleOverride', { locale });
  }
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true });

  async function evaluate(expression, arg) {
    const source = typeof expression === 'function' ? '(' + expression + ')(' + JSON.stringify(arg ?? null) + ')' : expression;
    const r = await send('Runtime.evaluate', { expression: source, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('evaluate: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async function waitFor(fn, arg, { timeout = 15000, what = String(fn).slice(0, 120) } = {}) {
    const end = Date.now() + timeout * PATIENCE;
    let last;
    while (Date.now() < end) {
      try { last = await evaluate(fn, arg); if (last) return last; } catch (e) { last = e.message; }
      await delay(100);
    }
    // What the page showed then: without it a wait that fails once in many runs cannot be explained.
    const seen = await evaluate(() => JSON.stringify({ at: location.pathname + location.hash.replace(/=.*/, '=…'), lang: document.documentElement.lang, ready: document.readyState,
      text: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
      loads: performance.getEntriesByType('resource').slice(-12).map(r => new URL(r.name).pathname + ' ' + r.responseStatus + ' ' + Math.round(r.duration) + 'ms') })).catch(e => e.message);
    const diagnostic = (errors.length ? '\n' + errors.slice(-3).join('\n') : '') + '\nThe page: ' + seen;
    throw new Error('Timed out waiting for ' + what + ' (last: ' + JSON.stringify(last) + ')' + diagnostic);
  }
  async function goto(url) {
    const { errorText } = await send('Page.navigate', { url }), why = errorText ? ' (' + errorText + ')' : '';
    await waitFor(() => document.readyState === 'complete', null, { what: 'load ' + url + why });
    // Chromium drops keys and clicks that come before a page has painted for the first time.
    if (url !== 'about:blank') await waitFor(() => performance.getEntriesByType('paint').length > 0, null, { what: 'the first paint' + why });
  }
  // Real pointer input at the element's centre, after checking nothing covers it.
  async function click(selector) {
    const box = await waitFor(async sel => {
      const el = typeof sel === 'string' ? document.querySelector(sel) : null;
      if (!el || el.disabled) return null;
      // An opening sheet can move the target between hit testing and pointer
      // down. Wait for its finite entrance animation, not looping indicators.
      const dialog = el.closest('dialog[open]');
      if (dialog?.getAnimations().some(a => a.playState === 'running' &&
          Number.isFinite(a.effect?.getComputedTiming().endTime))) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      // A smooth scroll or a redraw can still move it, more so on a busy PC: press only where it stays.
      await new Promise(done => setTimeout(done, 40));
      const now = el.getBoundingClientRect();
      if (!el.isConnected || Math.abs(now.left - r.left) > 0.5 || Math.abs(now.top - r.top) > 0.5) return null;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return hit && (hit === el || el.contains(hit)) ? { x, y } : null;
    }, selector, { what: 'clickable ' + selector });
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }
  async function type(selector, text, { clear = true } = {}) {
    await waitFor(sel => { const el = document.querySelector(sel); if (!el) return false; el.focus(); return document.activeElement === el; },
      selector, { what: 'focus ' + selector });
    if (clear) await evaluate(sel => { const el = document.querySelector(sel); el.select?.(); }, selector);
    await send('Input.insertText', { text });
  }
  const KEYS = { Enter: [13, '\r'], Escape: [27], Tab: [9], ArrowDown: [40], ArrowUp: [38], Home: [36], End: [35], Slash: [191, '/'], KeyP: [80] };
  async function key(name, modifiers = 0) {
    const [keyCode, text] = KEYS[name] || [0, name];
    const base = { key: name === 'Slash' ? '/' : name === 'KeyP' ? 'p' : name, code: name,
      windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text && { text, unmodifiedText: text }) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  // Waits for fn(arg) in the page to return an element and gives back a selector for it.
  let marks = 0;
  async function find(fn, arg, what) {
    const id = 'q' + ++marks;
    const source = '(() => { const el = (' + fn + ')(' + JSON.stringify(arg ?? null) + '); if (!el) return null;' +
      ' el.setAttribute("data-qa", "' + id + '"); return true; })()';
    await waitFor(source, null, { what: what || String(fn).slice(0, 120) });
    return '[data-qa="' + id + '"]';
  }
  // A visible button (or summary) in scope whose own text is exactly or starts with text.
  const button = (scope, text, what) => find(([scope, text]) => {
    const root = typeof scope === 'string' ? document.querySelector(scope) : document;
    const all = root ? [...root.querySelectorAll('button, summary, [role=button]')] : [];
    const seen = el => el.getClientRects().length && !el.closest('[hidden]');
    return all.find(el => seen(el) && el.textContent.trim() === text) || all.find(el => seen(el) && el.textContent.trim().startsWith(text));
  }, [scope, text], what || 'button ' + text + ' in ' + scope);
  async function resize(w, h, m = mobile) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: m });
  }
  async function screenshot() {
    return Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  }
  async function close() {
    try { await cdp.send('Target.closeTarget', { targetId }); } catch { /* Closed. */ }
    if (!shareWith) try { await cdp.send('Target.disposeBrowserContext', { browserContextId }); } catch { /* Disposed. */ }
  }
  return { browserContextId, sessionId, send, evaluate, waitFor, goto, click, type, key, find, button, resize, screenshot, close, errors, requests, dialogs,
    set answerDialogs(v) { answer = v; } };
}

// This PC settings → Dot: what is behind a ⋯ button (its data-menu), as [text, attribute names, off], and pressing one entry.
export async function menuOf(p, menu) {
  await p.click(`[data-menu="${menu}"]`);
  const items = await p.evaluate(() => [...document.querySelectorAll('#dot-menu > button')].map(b => [b.innerText.trim(), Object.keys(b.dataset).join(' '), b.getAttribute('aria-disabled') === 'true']));
  if (items.length) await p.key('Escape');
  return items;
}
export async function pickMenu(p, menu, entry) {
  await p.click(`[data-menu="${menu}"]`);
  await p.click(`#dot-menu ${entry}`);
}

// This PC settings looks every 20 seconds at what is saved. Called before goto, this makes it look when the test says so, and only then.
export async function looking(p) {
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'const every = window.setInterval; window.setInterval = (f, ms, ...a) => { if (ms !== 20000) return every(f, ms, ...a); window.__look = f; return 0; };' });
  return async () => { await p.waitFor(() => !!window.__look); await p.evaluate(() => window.__look()); };
}

// Presses where an element is, whether or not it takes the press: click() would wait until it does.
export async function press(p, selector) {
  const at = await p.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, selector);
  for (const type of ['mousePressed', 'mouseReleased']) await p.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
}

// Elements wider than the viewport or sticking out of it, and page-level horizontal scroll.
export function overflowReport() {
  const vw = document.documentElement.clientWidth;
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('[hidden], dialog:not([open])')) continue;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.position === 'fixed' && el.id === 'status') continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    // Skip content inside a scroll container that is itself within the viewport.
    let p = el.parentElement, clipped = false;
    while (p && p !== document.body) {
      const ps = getComputedStyle(p);
      if (/(auto|scroll|hidden|clip)/.test(ps.overflowX)) { clipped = true; break; }
      p = p.parentElement;
    }
    if (clipped) continue;
    if (r.right > vw + 1 || r.left < -1) {
      const id = el.id ? '#' + el.id : el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '';
      out.push(el.tagName.toLowerCase() + id + ' [' + Math.round(r.left) + ',' + Math.round(r.right) + '] ' + (el.textContent || '').trim().slice(0, 40));
    }
  }
  return { scroll: document.documentElement.scrollWidth > vw + 1, scrollWidth: document.documentElement.scrollWidth, vw, out: out.slice(0, 12) };
}

// ---------- the smoke scenario ----------

const HANGUL = /[가-힣]/;
// Visible text of the page that is not user data, for checking the language.
function visibleText() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const out = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el || el.closest('[hidden], dialog:not([open]), script, style, option, body [lang]')) continue;
    if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
    out.push(n.textContent.trim());
  }
  for (const el of document.querySelectorAll('[aria-label], [placeholder], [title]')) {
    if (el.closest('[hidden], dialog:not([open]), body [lang]') || !el.getClientRects().length) continue;
    for (const a of ['aria-label', 'placeholder', 'title']) if (el.getAttribute(a)) out.push('@' + a + ': ' + el.getAttribute(a));
  }
  return out;
}

async function scenario(executable, log) {
  const f = await fixture();
  let b;
  try {
    f.initDisposable(undefined,true); // Loopback server and disposable CLI client.
    await f.start({ test: true });
    let base = f.base;
    const root = JSON.parse(readFileSync(join(f.home, 'secrets.json'), 'utf8')).PC_KEY;
    const json = async (path, headers, body, status = 200) => {
      const r = await fetch(base + path, { method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
      const text = await r.text();
      assert.equal(r.status, status, path + ' ' + text.slice(0, 200));
      return { data: text ? JSON.parse(text) : null, cookie: r.headers.get('set-cookie')?.split(';')[0] };
    };
    const admin = async body => (await json('/console/admin', { Authorization: 'Bearer ' + root }, body)).data;

    // Simulated PC over the real device API. It never runs an agent.
    const hostId = 'desk', hostToken = fresh();
    const pc = async (path, body) => (await json('/device/v1/' + path, { Authorization: 'Bearer ' + hostToken }, body)).data;
    const provider = { id: 'work', name: 'Work agent', host: 'codex', available: true, model: 'gpt-default',
      effort: 'medium', models: ['gpt-default', 'gpt-large'], efforts: ['medium', 'high'] };
    const catalog = { hostId, name: 'Desk PC', permission: 'full',
      projects: [{ id: 'docs', name: 'Docs' }, { id: 'app', name: 'App' }],
      providers: [provider, { ...provider, id: 'review', name: 'Review agent', host: 'claude' }] };
    // The owner sets another permission at the PC, which then reports it.
    const permit = permission => pc('sync', { hostId, catalog: { ...catalog, permission } });
    const claimOne = async (job, label) => {
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        if ((await pc('sync', { hostId })).pending?.includes(job)) {
          const { tasks } = await pc('claim', { job, labels: [label] });
          if (tasks.length) return tasks[0];
        }
        await delay(200);
      }
      throw new Error('PC received no task for ' + label);
    };
    const finish = async (job, id, body, usage) => {
      await pc('events', { job, id, state: 'started' });
      await pc('events', { job, id, state: 'DONE', body, ...(usage && { usage }) });
    };

    b = await launchBrowser(executable);
    const p = await openPage(b.cdp, { locale: 'en-US' });
    const stepErrors = what => { assert.deepEqual(p.errors, [], what + ': page errors'); };

    // 0. The first password on a server without any PC: the browser-made 32-character password is the
    // default, saving and re-entering it are required, and the owner is sent back to This PC settings.
    {
      const first = fresh();
      await admin({ op: 'setup', hash: sha(first) });
      const p0 = await openPage(b.cdp, { locale: 'en-US' });
      try {
        await p0.goto(base + '/console#setup=' + first);
        await p0.waitFor(() => document.querySelector('#security')?.open && !location.hash, null, { what: 'first setup dialog' });
        const made = await p0.evaluate(() => {
          const field = document.querySelector('#new-password');
          return { mode: document.querySelector('input[name=pw-mode]:checked')?.value, value: field.value, readOnly: field.readOnly,
            submit: document.querySelector('#sec-submit').textContent.trim(), focus: document.activeElement?.id };
        });
        assert.equal(made.mode, 'generated');
        assert.match(made.value, /^[A-Za-z0-9_-]{32}$/);
        assert.equal(made.readOnly, true);
        assert.equal(made.submit, 'Save password and sign in');
        assert.equal(made.focus, 'copy');
        await p0.click('#sec-submit');
        await p0.waitFor(() => document.querySelector('#saved').getAttribute('aria-invalid') === 'true' &&
          document.querySelector('#security').open, null, { what: 'saved check required first' });
        // The message stands between the form and the buttons, never over a field, and goes once its field is changed.
        assert.ok(await p0.evaluate(() => {
          const box = document.querySelector('#sec-msg').getBoundingClientRect();
          return box.height > 0 && box.top >= document.querySelector('#security .sheet-scroll').getBoundingClientRect().bottom - 1;
        }), 'the message covers no field');
        await p0.click('#saved-wrap');
        assert.equal(await p0.evaluate(() => document.querySelector('#sec-msg').textContent), '');
        await p0.type('#confirm', made.value);
        await p0.click('#sec-submit');
        await p0.waitFor(() => !document.querySelector('#app').hidden && document.querySelector('#projects-empty').dataset.kind === 'none' &&
          !document.querySelector('#projects-empty').hidden && !document.querySelector('dialog[open]'), null, { what: 'console after the first password' });
        const firstScreen = await p0.evaluate(() => {
          const shown = sel => !!document.querySelector(sel)?.getClientRects().length;
          const link = document.querySelector('#empty-reopen-link');
          return { kind: document.querySelector('#projects-empty').dataset.kind, view: document.querySelector('#app').dataset.view,
            title: document.querySelector('#empty-title').textContent, steps: document.querySelector('#empty-steps').innerText,
            link: shown('#empty-reopen-link') && link.getAttribute('href'), linkTarget: link.target, pcOnly: shown('#empty-reopen-pc'),
            primaryPair: shown('#empty-pair'), moreOpen: document.querySelector('#empty-more').open, pair: document.querySelector('#pair').open,
            overflow: document.documentElement.scrollWidth > innerWidth + 1 };
        });
        assert.deepEqual({ ...firstScreen, steps: undefined }, { kind: 'none', view: 'projects', title: 'No PC registered yet',
          steps: undefined, link: 'madang://settings/home', linkTarget: '', pcOnly: false, primaryPair: false, moreOpen: false,
          pair: false, overflow: false });
        assert.match(firstScreen.steps, /This PC settings · Madang/);
        assert.match(firstScreen.steps, /This PC agents → Workspaces → This PC’s permission → Save and connect/);
        // With no PC registered, the chooser lede stays quiet so it never competes with the setup handoff
        // by telling the owner to choose a project that does not exist yet.
        assert.equal(await p0.evaluate(() => (document.querySelector('#projects-lede')?.textContent || '').trim()), '',
          'no-PC chooser lede is quiet');
        // Adding a different PC is still possible, from the collapsed section.
        await p0.click('#empty-more > summary');
        await p0.click('#empty-pair-other');
        await p0.waitFor(() => document.querySelector('#pair').open, null, { what: 'pair dialog for another PC' });
        await p0.click('#pair-cancel');
        await p0.waitFor(() => !document.querySelector('#pair').open);
        for (const w of [375, 320]) {
          await p0.resize(w, 740, true);
          await delay(100);
          assert.equal(await p0.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'first steps fit at ' + w + 'px');
        }
        await p0.resize(1280, 900, false);

        // An ordinary sign-in on a server with no PC: the same steps.
        for (const [locale, mobileUA] of [['en-US', false], ['ko-KR', true]]) {
          const p1 = await openPage(b.cdp, { locale });
          try {
            if (!mobileUA) await p1.send('Page.addScriptToEvaluateOnNewDocument', {source:
              "Object.defineProperty(window,'indexedDB',{get(){throw new DOMException('Storage disabled','SecurityError')}})"});
            if (mobileUA) {
              const { userAgent } = await b.cdp.send('Browser.getVersion');
              await p1.send('Network.setUserAgentOverride', { userAgent: userAgent.replace(/\)/, '; iPhone) Mobile'), acceptLanguage: locale });
            }
            await p1.goto(base + '/console');
            await p1.waitFor(() => !document.querySelector('#login').hidden, null, { what: 'login form' });
            await p1.type('#password', made.value);
            await p1.click('#login-submit');
            await p1.waitFor(() => document.querySelector('#projects-empty')?.dataset.kind === 'none' && !document.querySelector('#projects-empty').hidden,
              null, { what: 'no-PC state after an ordinary sign-in' });
            const again = await p1.evaluate(() => {
              const shown = sel => !!document.querySelector(sel)?.getClientRects().length;
              return { title: document.querySelector('#empty-title').textContent,
                steps: shown('#empty-steps') && document.querySelector('#empty-steps').innerText, link: shown('#empty-reopen-link'),
                pcOnly: shown('#empty-reopen-pc'), primaryPair: shown('#empty-pair') };
            });
            assert.equal(again.primaryPair, false, locale + ': pairing is secondary');
            assert.equal(again.link, !mobileUA, locale + ': reopen link only on a computer');
            assert.equal(again.pcOnly, mobileUA, locale + ': Start menu fallback on a phone');
            if (locale === 'ko-KR') {
              assert.equal(again.title, '아직 등록된 PC가 없습니다');
              assert.match(again.steps, /이 PC 설정 · 마당/);
              assert.match(again.steps, /이 PC 에이전트 → 작업 공간 → 이 PC 권한 → 저장하고 연결/);
            } else assert.equal(again.title, 'No PC registered yet');
            assert.deepEqual(p1.errors, [], locale + ' sign-in without a PC: page errors');
          } finally { await p1.close(); }
        }

        // The PC finishes in its own tab and registers; back in this tab the steps give way to its projects.
        await admin({ op: 'host', hostId, name: 'Desk PC', hash: sha(hostToken) });
        await pc('sync', { hostId, catalog });
        await p0.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await p0.waitFor(() => document.querySelector('#projects-empty').hidden &&
          [...document.querySelectorAll('.project-name')].some(n => n.textContent === 'Docs'), null, { what: 'registered PC replaces the steps' });
        assert.deepEqual(p0.errors, [], 'first setup: page errors');
        assert.deepEqual(p0.requests.filter(u => /\/pair|settings\//.test(u)), [], 'nothing paired or opened by itself');
      } finally { await p0.close(); }
      log('PASS first password: saved, dismissed onto lasting steps for the original tab, reopen link and phone fallback, PC then appears');
    }

    // 1. Owner setup again through a one-time link (a reset: a PC exists), then a real password sign-in.
    const setup = fresh(), password = fresh();
    await admin({ op: 'setup', hash: sha(setup) });
    await p.goto(base + '/console#setup=' + setup);
    await p.waitFor(() => document.querySelector('#security')?.open && !location.hash, null, { what: 'setup dialog, token out of URL' });
    await p.click('label:has(> input[name=pw-mode][value=manual])');
    await p.type('#new-password', password);
    await p.type('#confirm', password);
    await p.click('#sec-submit');
    await p.waitFor(() => !document.querySelector('#app').hidden, null, { what: 'console after setup' });
    // A reset on a server that already has a PC keeps the usual flow.
    // Signing out drops drafts kept for a language switch along with everything else.
    await p.evaluate(() => sessionStorage.setItem('madang.console.drafts', JSON.stringify({ at: Date.now(), mark: 'a'.repeat(32), rooms: [] })));
    await p.click('#logout');
    await p.waitFor(() => !document.querySelector('#login').hidden && document.querySelector('#app').hidden, null, { what: 'signed out' });
    assert.equal(await p.evaluate(() => sessionStorage.getItem('madang.console.drafts')), null, 'sign-out clears kept drafts');
    // The link to the input field leads to the one that is there now, and the address keeps its room.
    const skip = async (page, id) => {
      const at = await page.evaluate(() => { document.querySelector('.skip').focus(); return location.hash; });
      await page.key('Enter');
      assert.deepEqual(await page.evaluate(() => [document.activeElement.id, location.hash]), [id, at]);
    };
    await skip(p, 'password');
    // Signed out, nothing is kept for a language switch.
    assert.equal(await p.evaluate(() => { sessionStorage.removeItem('madang.console.drafts'); window.madangKeepDraft(); return sessionStorage.getItem('madang.console.drafts'); }), null);
    await p.type('#password', 'not-the-password-123');
    await p.click('#login-submit');
    await p.waitFor(() => document.querySelector('#login-msg').textContent.trim(), null, { what: 'wrong password message' });
    await p.type('#password', password);
    await p.click('#login-submit');
    await p.waitFor(() => !document.querySelector('#app').hidden, null, { what: 'console after sign-in' });
    stepErrors('sign-in');
    const outline = (page, selector) => page.evaluate(sel => {
      const badge = document.querySelector(sel);
      const css = getComputedStyle(badge);
      const [red, green] = css.borderTopColor.match(/\d+/g).map(Number);
      return [badge.dataset.state, !!badge.getClientRects().length, parseFloat(css.borderTopWidth) > 0 &&
        parseFloat(css.borderTopLeftRadius) > 0, green > red ? 'green' : red > green ? 'red' : 'neutral'];
    }, selector);
    // Trusted devices off: no per-device grant exists, so no red ‘unset’ badge sits in the bar at all.
    assert.deepEqual(await p.evaluate(() => { const a = document.querySelector('#access-badge');
      return [a.hidden, a.dataset.state ?? null, a.getClientRects().length, a.hasAttribute('aria-label')]; }), [true, null, 0, false],
      'trusted devices off: the device access badge is not shown');
    log('PASS owner setup link, sign-out, wrong password message and password sign-in');

    // A second owner session checks server state and simulates concurrent edits.
    const node = await json('/console/api/auth/password', { Origin: base }, { password });
    const owner = { Origin: base, Cookie: node.cookie, 'X-CSRF-Token': node.data.csrf };
    const roomState = async job => (await json('/console/api/room?job=' + job, owner)).data;

    // 2. Project and a named room, chosen in the projects view.
    const cell = await p.find(() => [...document.querySelectorAll('.project-cell')]
      .find(c => c.querySelector('.project-name')?.textContent === 'Docs'), null, 'Docs project');
    await p.click(cell + ' button.project-rooms');
    await p.waitFor(() => document.activeElement?.id === 'fleet-room-name', null, { what: 'room name focused' });
    await p.type('#fleet-room-name', 'Code review');
    await p.key('Enter');
    await p.waitFor(() => !document.querySelector('dialog[open]') && document.querySelector('#projects').hidden &&
      document.querySelector('#rooms').selectedOptions[0]?.textContent.startsWith('Docs · Code review'), null, { what: 'named room open' });
    const job = await p.evaluate(() => document.querySelector('#rooms').value);
    const snapshot = await roomState(job);
    assert.equal(snapshot.roomName, 'Code review');
    assert.equal(snapshot.projectId, 'docs');
    const work = snapshot.targets.find(t => t.providerId === 'work').id;
    stepErrors('named room');
    log('PASS project and named room chosen in the browser match the server room');
    const external='cli/closed';
    for(const op of ['register','close']){
      const command=spawnSync(process.execPath,[join(import.meta.dirname,'..','madang.mjs'),'room',op,external,'--root'],
        {env:{...fixtureEnv,MADANG_HOME:f.client},encoding:'utf8',windowsHide:true,timeout:15000});
      assert.equal(command.status,0,command.stderr);
    }
    assert.equal(await p.evaluate(id=>[...document.querySelector('#rooms').options].some(o=>o.value===id),external),false);
    await p.click('#history-toggle');
    await p.waitFor(ids=>ids.every(id=>[...document.querySelectorAll('.hx-room-btn')].some(el=>el.dataset.key==='room:'+id)),
      [job,external],{what:'selected project and closed CLI room in full history'});
    await p.key('Escape');
    await p.waitFor(job=>document.querySelector('#room-history').hidden && document.querySelector('#rooms').value===job,
      job,{what:'return to the selected room'});
    log('PASS full history opens after project selection and preserves the selected room');
    assert.equal(await p.evaluate(() => document.querySelector('#screen-name').innerText.trim()), 'Work console');
    const projectsLabel = ko => ko ? '프로젝트와 방' : 'Projects and rooms';
    const checkProjectButton = async (page,ko) => {
      const info = await page.evaluate(() => {
        const btn = document.querySelector('#projects-toggle');
        const rect = btn.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(btn);
        const bounds = text.getBoundingClientRect();
        return {
          label:btn.innerText.trim(),height:rect.height,
          fits:bounds.width>0 && rect.left>=0 && rect.right<=innerWidth+1 &&
            btn.scrollWidth<=btn.clientWidth+1 && btn.scrollHeight<=btn.clientHeight+1,
          active:btn.getAttribute('aria-pressed'),
          beforeRoom:!!(btn.compareDocumentPosition(document.querySelector('#rooms')) & Node.DOCUMENT_POSITION_FOLLOWING)
        };
      });
      assert.equal(info.label,projectsLabel(ko));
      assert.ok(info.height>=38 && info.fits && info.beforeRoom, JSON.stringify(info));
      assert.equal(info.active,'false');
    };
    const inChooser = async () => {
      await p.waitFor(label => !document.querySelector('#projects').hidden &&
        document.querySelector('#projects-title').innerText.trim()===label &&
        document.title.includes(label) && document.querySelector('#projects-toggle').getAttribute('aria-pressed')==='true',
        projectsLabel(false), {what:'project and room chooser'});
    };
    await checkProjectButton(p,false);
    await p.click('#projects-toggle');
    await inChooser();
    await p.key('Escape');
    await p.waitFor(()=>document.querySelector('#projects').hidden);
    await p.key('KeyP',1);
    await inChooser();
    await skip(p,'project-filter');
    await p.click('#projects-close');
    // Console settings hold no navigation: moving between rooms is the top bar's job (C5).
    await p.click('#nav-open');
    await p.waitFor(()=>document.querySelector('#nav-settings')?.open);
    assert.equal(await p.evaluate(label=>[...document.querySelectorAll('#nav-settings .nav-item-title')].some(n=>n.textContent===label),
      projectsLabel(false)),false,'no Projects and rooms item in Console settings');
    await p.key('Escape');
    await p.waitFor(()=>!document.querySelector('dialog[open]'));
    assert.equal(await p.evaluate(()=>document.querySelector('#rooms').value),job);
    await skip(p,'body');
    // The open room is in the address (#/room/<job>).
    assert.equal(await p.evaluate(()=>location.hash),'#/room/'+encodeURIComponent(job));
    log('PASS visible Projects and rooms and Alt+P open the same list; settings carry no navigation; room address');
    await p.resize(320, 720, true);
    const manageRooms = async () => {
      await p.click('#nav-open');
      await p.click(await p.button('#nav-settings','Manage rooms'));
      await p.waitFor(() => document.querySelector('#fleet-rooms[open] .room-lock:not([hidden])'),null,{what:'room management dialog'});
    };
    const leaveRooms = async () => {
      await p.key('Escape');
      await p.waitFor(() => !document.querySelector('dialog[open]'));
    };
    const extra = '.room-more:not([hidden])';
    const closeRoom = async () => {
      await p.click(extra);
      await p.click('.room-actions:not([hidden]) .room-act-danger');
      await p.click('.room-confirm');
      await p.waitFor(() => document.querySelector('.room-undo-btn')?.offsetWidth &&
        !document.querySelector('.room-more:not([hidden])'), null, {what:'close and undo'});
      await p.waitFor(j => document.querySelector('#rooms').value !== j,job);
    };
    await manageRooms();
    await p.click(extra);
    await p.click('.room-actions:not([hidden]) .room-act:not(.room-act-danger)');
    await p.type('#fleet-room-rename','New name');
    await p.click('.room-save');
    await p.waitFor(() => document.querySelector('.room-undo-btn')?.offsetWidth);
    assert.equal((await roomState(job)).roomName,'New name');
    await p.click('.room-undo-btn');
    await p.waitFor(() => document.querySelector('.room-more:not([hidden])')?.getAttribute('aria-label').includes('Code review'));
    await closeRoom();
    await p.click('.room-undo-btn');
    await p.waitFor(j => document.querySelector('#rooms').value === j,job,{what:'undo returns to current room'});
    await closeRoom();
    await leaveRooms();
    await manageRooms();
    await p.click('.room-closed:not([hidden]) > .room-closed-toggle');
    await p.click('.room-reopen');
    await p.click('.room-row:has(.room-more:not([hidden])) .room-pick');
    await p.waitFor(j => !document.querySelector('dialog[open]') && document.querySelector('#rooms').value === j,job);
    assert.equal((await roomState(job)).roomName,'Code review');
    stepErrors('manage rooms');
    log('PASS 320px settings, main room lock, rename, undo, close and reopen in another dialog');

    const projectCell = name => p.find(name => [...document.querySelectorAll('.project-cell')]
      .find(c => c.querySelector('.project-name')?.textContent === name), name, name+' project');
    const appRooms = async () => {
      await p.click('#projects-toggle');
      await inChooser();
      await p.click(await projectCell('App')+' .project-rooms');
      await p.waitFor(() => document.activeElement?.id === 'fleet-room-name');
    };
    const fits = async () => {
      const layout = await p.evaluate(overflowReport);
      assert(!layout.scroll && !layout.out.length,JSON.stringify(layout));
    };
    let appDefault;
    for (const closed of [false,true]) {
      await appRooms();
      await p.type('#fleet-room-name','Temporary');
      if (closed) await p.click(await p.button('#fleet-rooms','Create room'));
      else await p.key('Enter');
      await p.waitFor(() => !document.querySelector('dialog[open]') &&
        document.querySelector('#rooms').selectedOptions[0]?.textContent.startsWith('App · Temporary'),
        null,{what:'temporary room creation, closed='+closed});
      const gone = await p.evaluate(() => document.querySelector('#rooms').value);
      appDefault = (await json('/console/api/room-manage',owner,{action:'inspect',job:gone})).data.defaultJob;
      await manageRooms();
      if (closed) {
        await p.click(extra);
        await p.click('.room-actions:not([hidden]) .room-act-danger');
        await p.click('.room-confirm');
        await p.waitFor(() => document.querySelector('.room-undo-btn')?.offsetWidth);
        await p.click('.room-closed:not([hidden]) > .room-closed-toggle');
        await p.click('.room-closed-delete');
      } else {
        await p.click(extra);
        await p.click('.room-actions:not([hidden]) .room-act-delete');
      }
      await p.waitFor(() => document.querySelector('#fleet-room-delete-name')?.offsetWidth);
      await fits();
      await p.type('#fleet-room-delete-name','Wrong');
      await p.click('.room-delete-confirm');
      await p.waitFor(() => document.querySelector('#fleet-room-delete-name').getAttribute('aria-invalid')==='true');
      await p.type('#fleet-room-delete-name','Temporary');
      await p.click('.room-delete-confirm[data-armed="true"]');
      await p.waitFor(def => !document.querySelector('.room-delete-confirm')?.offsetWidth &&
        document.querySelector('#rooms').value===def,appDefault,{what:'delete and switch to the main room'});
      await json('/console/api/room-manage',owner,{action:'inspect',job:gone},404);
      await leaveRooms();
    }
    log('PASS delete an open or closed named room, typed confirmation and the main room after it at 320px');
    await p.click('#projects-toggle');
    await inChooser();
    const chooseAction = async (name,action) => {
      await p.click(await projectCell(name)+' .project-more');
      await p.click('.pm-act-'+action);
      await p.waitFor(() => document.querySelector('.pm-go')?.offsetWidth);
      await fits();
    };
    const submitProject = async () => {
      await p.click('.pm-go[data-armed="true"]');
      await p.waitFor(() => !document.querySelector('dialog[open]'));
    };
    await chooseAction('App','rename');
    await p.type('#fleet-project-rename','Temporary project');
    await submitProject();
    await chooseAction('Temporary project','close');
    await submitProject();
    await p.waitFor(j=>![...document.querySelector('#rooms').options].some(o=>o.value===j),appDefault);
    await p.click('.host-closed-reopen');
    await submitProject();
    await chooseAction('Temporary project','delete');
    await p.type('#fleet-project-typed','Wrong');
    await p.click('.pm-go');
    await p.waitFor(()=>document.querySelector('#fleet-project-typed').getAttribute('aria-invalid')==='true');
    await p.type('#fleet-project-typed','Temporary project');
    await submitProject();
    const appProject = {hostId,projectId:'app'};
    await json('/console/api/project',owner,appProject,409);
    const listed = (await json('/console/api/hosts',owner)).data.hosts[0];
    assert.deepEqual(listed.excludedProjects,[{id:'app',name:'App'}]);
    assert(!listed.projects.some(item=>item.id==='app'));
    log('PASS 320px project rename, close, reopen, erase by name and catalog exclusion');
    await p.click('.host-browse');
    for (let attempt=0;attempt<30;attempt++) {
      const {folderRequest} = await pc('sync',{hostId});
      if (folderRequest) {
        await pc('sync',{hostId,folderReply:{requestId:folderRequest.requestId,folders:[],truncated:false}});
        break;
      }
      await delay(100);
    }
    await p.click('.folder-readd');
    await p.click('.pm-go[data-armed="true"]');
    await p.waitFor(()=>document.querySelector('#fleet-rooms[open]'));
    const replacement = (await json('/console/api/project-manage',owner,{...appProject,action:'inspect'})).data;
    assert.notEqual(replacement.defaultJob,appDefault);
    assert.equal(replacement.rooms,1);
    await leaveRooms();
    log('PASS explicitly adding a removed folder starts a fresh project');
    await p.click(await projectCell('Docs')+' .project-rooms');
    await p.waitFor(()=>document.querySelector('#fleet-rooms[open]')?.innerText.includes('Code review'));
    await p.click('.room-row:has(.room-more:not([hidden])) .room-pick');
    await p.waitFor(j => !document.querySelector('dialog[open]') && document.querySelector('#rooms').value === j,job,
      {what:'return to Docs after re-add'});
    await p.resize(1280,900,false);

    const checkbox = id => '#targets input[type=checkbox][value="' + id + '"]';
    const refresh = () => p.click('#refresh');
    const historyHas = async (text, what) => {
      for (let i = 0; ; i++) {
        try {
          return await p.waitFor(t => document.querySelector('#history')?.innerText.includes(t), text, { timeout: 4000, what });
        } catch (e) { if (i > 4) throw e; await refresh(); }
      }
    };

    // 3. Send an instruction; the simulated PC replies.
    await p.click(checkbox(work));
    await p.type('#body', 'Summarize the open issues. Do not modify files.');
    await p.click('#submit');
    await p.waitFor(() => !document.querySelector('#body').value, null, { what: 'compose cleared after send' });
    const first = await claimOne(job, work);
    assert.equal(first.resume, false);
    assert.match(first.body ?? first.text ?? JSON.stringify(first), /Summarize the open issues/);
    await finish(job, first.id, 'Reply from the simulated PC: three open issues.', { input: 120, cached: 20, output: 30 });
    await historyHas('three open issues', 'reply in history');
    const historyIds = page => page.evaluate(() =>
      [...document.querySelectorAll('#history > article')].map(a => a.dataset.key));
    const checkOrder = async page => {
      const snapshot = await roomState(job);
      const chronological = snapshot.messages.map(m => m.id);
      const displayed = await historyIds(page);
      assert.deepEqual(displayed, chronological.slice().reverse(), 'show latest first without changing the mailbox order');
      assert.equal(new Set(displayed).size, displayed.length);
    };
    await checkOrder(p);
    const original = (await roomState(job)).messages.find(m => m.body.includes('Summarize the open issues'));
    assert.equal(original.from, 'pc');
    assert.equal(original.to, work);
    const checkHeaders = async (page, locale) => {
      const me = locale === 'ko-KR' ? '나' : 'You';
      const headers = await page.evaluate(() => [...document.querySelectorAll('#history article header')]
        .map(h => ({ id: h.closest('article').dataset.key, text: h.textContent, title: h.title })));
      const sent = headers.find(h => h.id === original.id);
      assert(sent?.text.includes('#' + original.id + ' · '), JSON.stringify(headers));
      assert(sent?.text.startsWith(me + ' → Work agent · '), JSON.stringify(headers));
      assert(headers.some(h => h.text.startsWith('Work agent → ' + me + ' · ')));
      assert(!headers.some(h => /\bpc\b/.test(h.text + ' ' + h.title)));
      // Today's entry shows the time only; the whole date is on hover.
      const [time, whole] = await page.evaluate(({ locale, at }) => [{}, { year: 'numeric', month: 'short', day: 'numeric' }].map(day =>
        new Intl.DateTimeFormat(locale, { ...day, hour: 'numeric', minute: '2-digit' }).format(at)), { locale, at: original.at });
      assert(sent.text.endsWith(' · ' + time) && sent.title.endsWith(whole), JSON.stringify([sent, time, whole]));
    };
    await checkHeaders(p, 'en-US');
    stepErrors('send');
    log('PASS instruction sent from the browser reaches the PC and its reply shows in the history');

    // 4. Accept the result in the in-app dialog (no browser confirm), then continue the same native session.
    const asked = p.dialogs.length;
    await p.click(await p.button('#history', 'Accept'));
    await p.waitFor(() => document.querySelector('#app-confirm')?.open, null, { what: 'accept dialog' });
    await p.evaluate(() => Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))).then(() => true));
    const prompt = await p.evaluate(() => document.querySelector('#app-confirm-where').textContent);
    log('  accept prompt: ' + prompt);
    assert.match(prompt, /Work agent → You/);
    await p.click('#app-confirm-ok');
    await p.waitFor(() => !document.querySelector('#app-confirm').open);
    assert.equal(p.dialogs.length, asked, 'no browser confirm');
    await p.waitFor(id => {
      const box = document.querySelector('#targets input[value="' + id + '"]');
      return box && !box.disabled;
    }, work, { what: 'target usable again' });
    if (!(await p.evaluate(id => document.querySelector('#targets input[value="' + id + '"]').checked, work)))
      await p.click(checkbox(work));
    const cont = await p.button('#compose', 'Continue');
    await p.click(cont);
    await p.waitFor(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', cont, { what: 'Continue chosen' });
    await p.type('#body', 'Now draft fixes for the first issue.');
    await p.click('#submit');
    const resumed = await claimOne(job, work);
    assert.equal(resumed.resume, true, 'continue must resume the native session');
    assert.equal(resumed.instruction, first.id);
    await finish(job, resumed.id, 'Continued in the same session.');
    await historyHas('Continued in the same session.', 'continued reply');
    await checkOrder(p);
    stepErrors('continue');
    log('PASS accept in the browser, then Continue resumes the same PC session');

    // 5. The PC asks before starting: the owner approves one task in the browser. The panel sets nothing.
    const permission = () => p.evaluate(() => [document.querySelector('.perm-name').textContent, document.querySelectorAll('#permissions :is(button, input, select)').length -
      document.querySelectorAll('#permissions .perm-join :is(button, input, select)').length]);
    const permitted = async (mode, name) => {
      await permit(mode);
      await refresh();
      await p.waitFor(name => document.querySelector('.perm-name').textContent === name, name, { what: 'permission ' + name });
      assert.equal((await roomState(job)).permission, mode);
    };
    assert.deepEqual(await permission(), ['Madang-checked · runs without approval', 0]);
    await permitted('ask-read', 'Ask before starting');
    if (!(await p.evaluate(id => document.querySelector('#targets input[value="' + id + '"]')?.checked, work)))
      await p.click(checkbox(work));
    const fresh1 = await p.find(() => document.querySelector('#compose .session-choice[data-choice="send"]') ||
      [...document.querySelectorAll('#compose .session-choice')].find(b => b.textContent.trim() === 'New conversation'), null, 'New conversation');
    await p.click(fresh1);
    await p.type('#body', 'Read the changelog and list breaking changes.');
    await p.click('#submit');
    await p.waitFor(() => !document.querySelector('#body').value, null, { what: 'sent for approval' });
    assert.deepEqual((await pc('claim', { job, labels: [work] })).tasks, [], 'no task before approval');
    let card;
    for (let i = 0; !card; i++) {
      try { card = await p.find(() => document.querySelector('#approvals .perm-card'), null, 'approval card'); }
      catch (e) { if (i > 3) throw e; await refresh(); }
    }
    await p.click(await p.button(card, 'Approve once'));
    const approved = await claimOne(job, work);
    assert.equal(approved.mode, 'develop', 'the PC asks again for each edit');
    await finish(job, approved.id, 'Two breaking changes found.');
    await historyHas('Two breaking changes found.', 'approved reply');
    await permitted('full', 'Madang-checked · runs without approval');
    stepErrors('approval');
    log('PASS ask-before-start holds the task until the owner approves it once in the browser');

    // 6. Small screens: no page-level horizontal scroll in the views used above.
    const problems = [];
    const check = async label => {
      const r = await p.evaluate(overflowReport);
      if (r.scroll || r.out.length) problems.push(label + ': ' + JSON.stringify(r));
    };
    {
      await p.resize(360, 740, true);
      await p.evaluate(() => { const d = document.createElement('div'); d.id = 'qa-wide'; d.style.width = '900px'; d.textContent = 'x'; document.querySelector('#history').append(d); });
      const probe = await p.evaluate(overflowReport);
      await p.evaluate(() => document.querySelector('#qa-wide').remove());
      assert(probe.scroll || probe.out.some(s => s.includes('qa-wide')), 'overflow check must see a planted wide element');
    }
    for (const [w, h] of [[360, 740], [320, 640]]) {
      await p.resize(w, h, true);
      await delay(300);
      await check(w + ' room');
      await p.click('#projects-toggle');
      await p.waitFor(() => !document.querySelector('#projects').hidden);
      await check(w + ' projects');
      const c = await p.find(() => document.querySelector('.project-cell button.project-rooms'), null, 'rooms button');
      await p.click(c);
      await p.waitFor(() => document.querySelector('dialog[open]'));
      await check(w + ' rooms sheet');
      await p.key('Escape');
      await p.waitFor(() => !document.querySelector('dialog[open]'));
      await p.click('#projects-close');
      await p.waitFor(() => document.querySelector('#projects').hidden);
    }
    await p.resize(1280, 900, false);
    stepErrors('small screens');
    log(problems.length ? 'WARN small-screen overflow:\n  ' + problems.join('\n  ') : 'PASS no horizontal overflow at 360 and 320 px');

    // 7. Languages: Korean and a fallback locale on the sign-in page and in the room.
    const languages = [], outside = [];
    // User data in the fixture (names, model ids, message bodies) is not interface text.
    const DATA = /^(Work agent|Review agent|Desk PC|Docs · Code review · PC Desk PC|Docs|App|Code review|gpt-[a-z]+|desk|docs|app|Dot|PC|Codex|Claude Code)$|three open issues|Continued|breaking|Summarize|Read the|Now draft|Reply from|^언어 \/ Language$|^Madang (Host|Settings)$|^→ (Work|Review) agent · PC$|^node console-admin\.mjs setup$|^Madang\.exe --settings madang:\/\/settings\/[a-z]+$|\bpc[0-9a-f]{16}\b/;
    const audit = async (q, where, expect) => {
      const text = (await q.evaluate(visibleText)).filter(t => !DATA.test(t.replace(/^@[a-z-]+: /, '')));
      assert(text.length > 15, where + ': too little text to judge (' + text.length + ')');
      const wrong = expect === 'en' ? text.filter(t => HANGUL.test(t))
        // Korean pages: interface strings of two or more English words without any Hangul.
        : text.filter(t => !HANGUL.test(t) && /[A-Za-z]{2,}[^A-Za-z]+[A-Za-z]{2,}/.test(t) && !/^[\w.@:/-]+$/.test(t));
      if (wrong.length) languages.push(where + (expect === 'en' ? ' shows Korean: ' : ' shows English: ') + JSON.stringify(wrong.slice(0, 10)));
    };
    for (const [locale, expect] of [['ko-KR', 'ko'], ['fr-FR', 'en'], ['en-GB', 'en']]) {
      const q = await openPage(b.cdp, { locale });
      try {
        await q.goto(base + '/console');
        await q.waitFor(() => !document.querySelector('#login').hidden, null, { what: 'login ' + locale });
        assert.equal(await q.evaluate(() => document.documentElement.lang), expect, locale);
        const submitText = await q.evaluate(() => document.querySelector('#login-submit').textContent.trim());
        assert.equal(submitText, expect === 'ko' ? '로그인' : 'Sign in', locale);
        // The forgotten-password step names Madang.exe and This PC settings → Security and devices, with no Start menu or retired fallback.
        const help = await q.evaluate(() => document.querySelector('#login .help .steps li:nth-child(2)').textContent);
        assert.ok(help.includes('Madang.exe') && help.includes(expect === 'ko' ? '이 PC 설정 → 보안과 기기' : 'This PC settings → Security and devices'), locale + ' ' + help);
        assert.doesNotMatch(help, /시작 메뉴|Start menu|Madang Settings|보안 및 기기|연결과 시작|Connection and startup/, locale);
        await audit(q, locale + ' sign-in', expect);
        await q.type('#password', password);
        await q.click('#login-submit');
        await q.waitFor(() => !document.querySelector('#app').hidden, null, { what: 'console ' + locale });
        await q.waitFor(() => document.querySelector('#rooms').options.length, null, { what: 'rooms ' + locale });
        await q.evaluate(j => { const s = document.querySelector('#rooms'); s.value = j; s.dispatchEvent(new Event('change', { bubbles: true })); }, job);
        await q.waitFor(() => document.querySelector('#history')?.innerText.includes('three open issues'), null, { what: 'history ' + locale });
        await checkHeaders(q, locale === 'fr-FR' ? 'en-FR' : locale);
        await checkOrder(q);
        await q.evaluate(() => { document.querySelector('#permissions .perm-history').open = true; });
        await delay(300);
        await audit(q, locale + ' room', expect);
        if (process.env.QA_DEBUG) log(locale + ' history:\n' + await q.evaluate(() => [...document.querySelectorAll('#history article')].map(a => a.innerText.split('\n').slice(0, 3).join(' | ')).join('\n')));
        assert.deepEqual(q.errors, [], locale + ' page errors');
        if (locale === 'fr-FR') {
          // An unsent draft survives the language switch in the same signed-in session.
          await q.evaluate(() => { const b = document.querySelector('#body'); b.value = 'draft across the switch'; b.dispatchEvent(new Event('input', { bubbles: true })); });
          assert.equal(await q.evaluate(() => window.madangKeepDraft()), true);
          const kept = await q.evaluate(() => JSON.parse(sessionStorage.getItem('madang.console.drafts')));
          assert.match(kept.mark, /^[0-9a-f]{32}$/, 'drafts carry a session marker');
          assert.deepEqual(kept.rooms, [[job, [['compose', 'draft across the switch']], 'send', true, '', false]], 'every nonempty text kept under its own key');
          // The saved choice overrides the browser language and survives a reload.
          await q.evaluate(() => { window.__beforeSwitch = true; const s = document.querySelector('[data-language-picker] select, #nav-lang select, .language-choice select');
            s.value = 'ko'; s.dispatchEvent(new Event('change', { bubbles: true })); });
          await delay(1500);
          await q.waitFor(() => !window.__beforeSwitch && document.readyState === 'complete' && document.documentElement.lang === 'ko', null, { what: 'saved Korean' });
          assert.equal(await q.evaluate(() => localStorage.getItem('madang.language')), 'ko');
          await q.waitFor(() => document.querySelector('#body')?.value === 'draft across the switch', null, { what: 'draft restored after the switch' });
          assert.equal(await q.evaluate(() => sessionStorage.getItem('madang.console.drafts')), null, 'kept drafts are read once');
          // Drafts kept by another session are dropped, not restored.
          await q.evaluate(j => {
            const b = document.querySelector('#body'); b.value = ''; b.dispatchEvent(new Event('input', { bubbles: true }));
            sessionStorage.setItem('madang.console.drafts', JSON.stringify({ at: Date.now(), mark: 'f'.repeat(32), rooms: [[j, [['compose', 'from another session']]]] }));
            window.__beforeSwitch = true;
          }, job);
          await q.send('Page.reload', {});
          await q.waitFor(() => !window.__beforeSwitch && document.readyState === 'complete' && !document.querySelector('#app').hidden && document.querySelector('#rooms').options.length, null, { what: 'reload, other session drafts' });
          await q.waitFor(() => document.querySelector('#history')?.innerText.includes('three open issues'), null, { what: 'room after reload' });
          await delay(300);
          assert.equal(await q.evaluate(() => document.querySelector('#body').value), '', 'another session\'s draft is not restored');
          assert.equal(await q.evaluate(() => sessionStorage.getItem('madang.console.drafts')), null);
        }
        outside.push(...q.requests.filter(u => !u.startsWith(base) && !/^(about:|data:|blob:)/.test(u)));
      } finally { await q.close(); }
    }
    log(languages.length ? 'WARN language:\n  ' + languages.join('\n  ') : 'PASS Korean, English and fallback (fr-FR → English) pages, saved language choice');

    // Another tab sends notes while the owner reads a long history. Let the
    // normal room poll render them without clicking a control that scrolls.
    const postNote = async n => {
      const state = await roomState(job);
      const result = await json('/console/api/actions', owner, {
        op: 'note', job, expectedRevision: state.revision, permission: state.permission,
        body: 'Note ' + n + '\n' + 'One line of a longer report.\n'.repeat(6),
        targetIds: [], requestId: randomUUID(),
      });
      return result.data.receipt.sent[0];
    };
    const waitForFirst = id => p.waitFor(id => document.querySelector('#history > article')?.dataset.key === id,
      id, { timeout: 18000, what: 'newest note at the top' });
    let newest;
    for (let i = 0; i < 14; ++i) newest = await postNote(i);
    await refresh();
    await waitForFirst(newest);
    const unsent = 'Keep this draft while I read the history.';
    await p.type('#body', unsent);
    for (const [width,height] of [[1280,900],[375,740]]) {
      await p.resize(width,height,width<600);
      await delay(300);
      const anchor = await p.evaluate(() => {
        const a = document.querySelectorAll('#history > article')[7];
        a.scrollIntoView({block:'center',behavior:'instant'});
        return a.dataset.key;
      });
      const anchorTop = () => p.evaluate(id => document.querySelector('#history > article[data-key="' + id + '"]').getBoundingClientRect().top, anchor);
      await delay(200);
      const before = await anchorTop();
      assert(before >= 0 && before < height, 'reading a visible older message');
      await waitForFirst(await postNote(width));
      await delay(350);
      const after = await anchorTop();
      assert(Math.abs(after-before) <= 3, 'reading position at ' + width + 'px changed from ' + before + ' to ' + after);
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'body', 'refresh preserves editor focus');
      assert.equal(await p.evaluate(() => document.querySelector('#body').value), unsent);
      await checkOrder(p);
      await p.evaluate(() => {
        const list = document.querySelector('#history');
        list.scrollTop = 0;
        list.scrollIntoView({block:'start',behavior:'instant'});
        // Leave the newest item fully visible below the sticky room toolbar.
        const bar = document.querySelector('#app > .bar').getBoundingClientRect();
        window.scrollBy({top:-(bar.height+16),behavior:'instant'});
      });
      await delay(250);
      const top = await p.evaluate(() => document.querySelector('#history > article').getBoundingClientRect().top);
      await waitForFirst(await postNote(width+1));
      await delay(350);
      const next = await p.evaluate(() => document.querySelector('#history > article').getBoundingClientRect().top);
      assert(Math.abs(next-top) <= 3, 'latest at ' + width + 'px moved from ' + top + ' to ' + next);
      await checkOrder(p);
    }
    // With nothing new, the page hears just that and goes on showing what it has. A refresh by hand gets everything.
    const articles = () => p.evaluate(() => [...document.querySelectorAll('#history > article')].map(a => a.dataset.key));
    const kept = await articles(), quiet = p.requests.length;
    // The list's request carries the mark of the open room too, so a quiet refresh is one request.
    const polls = () => p.requests.slice(quiet).filter(u => /\/console\/api\/rooms\?since=.*&roomSince=/.test(u));
    for (let i = 0; i < 200 * PATIENCE && polls().length < 2; i++) await delay(100);
    assert(polls().length >= 2, 'the page sends the mark of its last answer');
    const held = (await json(polls().at(-1).slice(base.length), owner)).data;
    assert.deepEqual([held.same, held.roomSame], [true, true], 'and both answers still hold');
    assert.deepEqual(p.requests.slice(quiet).filter(u => u.includes('/console/api/room?')).slice(1), [], 'without a second request');
    assert.deepEqual(await articles(), kept);
    assert.equal(await p.evaluate(() => document.querySelector('#body').value), unsent);
    const manual = p.requests.length;
    await refresh();
    for (let i = 0; i < 100 * PATIENCE && !p.requests.slice(manual).some(u => u.includes('/console/api/room?')); i++) await delay(100);
    assert.deepEqual(p.requests.slice(manual).filter(u => /\/console\/api\/rooms?(\?|$)/.test(u) && u.includes('since=')), []);
    await waitForFirst(kept[0]);
    // A reply from another participant should offer a jump without displacing
    // the reader. Use a real pointer at the sticky button's current position.
    const state = await roomState(job);
    const review = state.targets.find(t => t.providerId === 'review').id;
    await json('/console/api/actions', owner, {
      op: 'send', job, expectedRevision: state.revision, permission: state.permission,
      body: 'List the remaining checks.', targetIds: [review], requestId: randomUUID(),
    });
    const task = await claimOne(job, review);
    await p.evaluate(() => document.querySelectorAll('#history > article')[8]
      .scrollIntoView({ block: 'center', behavior: 'instant' }));
    await finish(job, task.id, 'One check remains.');
    const reply = (await roomState(job)).messages.at(-1);
    assert.equal(reply.replyTo, task.id);
    await waitForFirst(reply.id);
    await delay(300);
    const jump = await p.evaluate(() => {
      const btn = document.querySelector('#history-latest');
      const r = btn.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return { x, y, text: btn.innerText, visible: btn.contains(document.elementFromPoint(x, y)) };
    });
    assert(jump.visible && jump.text.includes('1 new message'), JSON.stringify(jump));
    for (const type of ['mousePressed', 'mouseReleased'])
      await p.send('Input.dispatchMouseEvent', { type, x: jump.x, y: jump.y, button: 'left', clickCount: 1 });
    await p.waitFor(id => document.activeElement?.dataset.key === id &&
      document.querySelector('#history-latest').hidden, reply.id, { what: 'jump to latest reply' });
    await p.click('#history > article:first-child .ref');
    await p.waitFor(id => document.activeElement?.dataset.key === id, task.id, { what: 'jump to original instruction' });
    assert.equal(await p.evaluate(() => document.querySelector('#body').value), unsent, 'jumps preserve the draft');
    await delay(700);
    await p.click('#jump-compose');
    await p.waitFor(() => document.activeElement?.id === 'body', null, { what: 'mobile editor shortcut' });
    assert.equal(await p.evaluate(() => document.activeElement.value), unsent);
    await p.click('#jump-latest');
    await p.waitFor(id => {
      const first = document.querySelector('#history > article');
      const top = first.getBoundingClientRect().top;
      return first === document.activeElement && first.dataset.key === id &&
        top >= document.querySelector('#app > .bar').getBoundingClientRect().bottom && top < innerHeight;
    }, reply.id, { what: 'mobile latest shortcut' });
    await checkOrder(p);
    stepErrors('history');
    log('PASS newest first, stable reading position, live arrivals and jumps to the latest reply and its original');

    outside.push(...p.requests.filter(u => !u.startsWith(base) && !/^(about:|data:|blob:)/.test(u)));
    // From here on the server belongs to a PC: the sign-ins so far end, and every browser is registered.
    await p.close();
    const keys = await takeOver(f);
    base = f.base;
    const security = manager(base, base, root, keys);
    for (const [access, locale, granted, name] of [
      ['approve', 'ko-KR', 4, '작업 지시와 승인'], ['view', 'en-US', 1, 'View only'],
      ['read', 'ko-KR', 2, '질문·분석'], ['work', 'en-US', 3, 'Assign tasks'],
      ['approve', 'en-US', 4, 'Assign and approve'],
    ]) {
      const q = await openPage(b.cdp, { locale });
      const ko = locale === 'ko-KR';
      try {
        if (access === 'read') {
          await q.send('Network.setUserAgentOverride', {userAgent:'Mozilla/5.0 (Android) Mobile',acceptLanguage:locale});
          await q.resize(320,740,true);
        }
        await q.goto(base + '/console');
        await q.waitFor(() => !document.querySelector('#login').hidden);
        await q.type('#password', password);
        await q.click('#login-submit');
        await q.waitFor(() => document.querySelector('#trust-name').getClientRects().length);
        assert.deepEqual(await outline(q, '#trust-access-badge'), ['denied', true, true, 'red']);
        await skip(q, 'trust-name');
        await q.type('#trust-name', 'Test ' + access);
        await q.click('#trust-apply');
        const code = await q.waitFor(() => document.querySelector('#trust-code').textContent.replace(/\D/g, '') || null);
        await skip(q, 'trust-title');
        const row = (await security()).requests.find(v => v.code === code);
        assert.ok(row, 'browser registration');
        await security({ action: 'approve', id: row.id, access });
        await q.waitFor(() => !document.querySelector('#app').hidden && document.querySelector('#rooms').options.length);
        await q.evaluate(j => { const s = document.querySelector('#rooms'); s.value = j; s.dispatchEvent(new Event('change', { bubbles: true })); }, job);
        await q.waitFor(() => document.querySelector('#permissions .perm-name')?.offsetWidth);
        assert.equal(await q.evaluate(()=>document.querySelector('#history-toggle').hidden),access!=='approve');
        if (ko && access === 'approve') {
          assert.equal(await q.evaluate(()=>document.querySelector('.perm-name').textContent),'마당 확인 · 승인 없이 실행');
          assert.match(await q.evaluate(()=>document.querySelector('.perm-meaning').textContent),/삭제·git push·배포/);
          await q.resize(390,740,true);
          await q.click('#nav-open');
          await q.click(await q.button('#nav-settings','권한과 승인'));
          await q.waitFor(()=>{
            const box=document.querySelector('#permissions').getBoundingClientRect();
            return !document.querySelector('dialog[open]') && document.activeElement.id==='permissions' && box.bottom<=innerHeight &&
              box.top>=document.querySelector('#app > .bar').getBoundingClientRect().bottom-1;
          },null,{what:'permission panel visible below the sticky controls'});
          await q.resize(1280,850,false);
          // The PC gives full access; every device below sees that.
          await permit('access');
          await q.click('#refresh');
        }
        await q.waitFor(name => document.querySelector('.perm-name').textContent === name, ko ? '전체 액세스' : 'Full access');
        // What this device adds to it: one that only asks has its tasks read only, and one without approval cannot start such agents.
        assert.deepEqual(await q.evaluate(() => [document.querySelector('.perm-where').textContent, document.querySelector('.perm-device').checkVisibility() ? document.querySelector('.perm-device').textContent : '',
          !!document.querySelector('#permissions a')]), [ko ? 'PC Desk PC의 모든 프로젝트와 방에 적용됩니다. 그 PC의 이 PC 설정 → 권한에서 바꿉니다.'
          : 'For all projects and rooms on PC Desk PC. Changed on that PC, in This PC settings → Permissions.',
        access === 'read' ? '이 기기에서 맡긴 일은 읽기만 합니다.' : access === 'work' ? 'This device cannot give tasks to the PC’s agents. Use one with ‘Assign and approve’.' : '',
        access !== 'read'], access);
        // With full access the folders are those of the whole PC, which the server lists to an approving device only.
        await q.click('#projects-toggle');
        await q.waitFor(() => !document.querySelector('#projects').hidden && document.querySelector('.host-perm'));
        assert.deepEqual(await q.evaluate(() => [document.querySelector('.host-browse').checkVisibility(), document.querySelector('.host-none').checkVisibility() ? document.querySelector('.host-none').textContent : '']),
          [access === 'approve', access === 'read' ? '이 PC에 프로젝트를 추가하려면 ‘작업 지시와 승인’ 기기를 쓰세요.' : access === 'work' ? 'To add a project on this PC, use a device with ‘Assign and approve’.' : ''], access);
        await q.click('#projects-close');
        await q.waitFor(() => document.querySelector('#projects').hidden);
        assert.deepEqual(await q.evaluate(fullName => {
          const a = document.querySelector('#access-badge');
          return [a.dataset.access, a.querySelector('.access-who').textContent, a.dataset.state,
            a.tabIndex, a.getAttribute('aria-label').includes(fullName) && a.title.includes(fullName)];
        }, name), [access, ko ? '이 기기' : 'This device', 'granted', 0, true]);
        // The badge explains itself and names the one place that changes it (C12).
        await q.click('#access-badge');
        await q.waitFor(() => document.querySelector('#access-info')?.open, null, { what: 'access explanation' });
        assert.deepEqual(await q.evaluate(() => [document.querySelector('#access-info-level').textContent,
          document.querySelectorAll('#access-info-caps > li[data-allowed="true"]').length,
          document.querySelector('#access-info-where').textContent]).then(([lv, n, where]) => [lv, n, where.includes(ko ? '보안과 기기' : 'Security and devices')]),
        [name, granted, true]);
        await q.click('#access-info-close');
        await q.waitFor(() => !document.querySelector('#access-info').open && document.activeElement?.id === 'access-badge');
        const caps = ['read', 'analyze', 'write', 'approve'];
        const labels = ko ? ['읽기','분석','쓰기','승인'] : ['Read','Analyze','Write','Approve'];
        for (const scheme of ['light','dark']) {
          await q.send('Emulation.setEmulatedMedia', { features: [{name:'prefers-color-scheme',value:scheme}] });
          await delay(250);
          const chips = await q.evaluate(() => [...document.querySelectorAll('#access-badge [data-capability]')].map(el => {
            const css = getComputedStyle(el);
            const [red, green] = css.borderTopColor.match(/\d+/g).map(Number);
            return [el.dataset.capability, el.querySelector('.access-cap-name').innerText.trim(), el.dataset.allowed, el.tabIndex, css.borderTopStyle,
              el.offsetWidth > 0 && parseFloat(css.borderTopWidth) > 0 && parseFloat(css.borderTopLeftRadius) > 0,
              green > red ? 'green' : red > green ? 'red' : 'neutral'];
          }));
          // A device that may do everything shows one chip for all of it.
          if (granted === 4) assert.deepEqual([chips, await q.evaluate(() => document.querySelector('#access-badge .access-level').innerText.trim())], [[], ko ? '작업 지시와 승인' : 'Assign and approve']);
          else assert.deepEqual(chips, caps.map((cap,i) => [cap, labels[i], String(i < granted), -1, i < granted ? 'solid' : 'dashed', true,
            i < granted ? 'green' : 'red']), access + ' in ' + scheme);
        }
        await q.click('#nav-open');
        if (access === 'read') {
          // On a phone the opener is replaced by a note: no link and no shortcuts.
          await q.waitFor(() => document.querySelector('#nav-find')?.innerText.includes('휴대폰에서는 이 PC 설정을 열 수 없습니다'));
          assert.deepEqual(await q.evaluate(() => {
            const sec = document.querySelector('#nav-find');
            return [!!sec.querySelector('.nav-open-pc'), !!sec.querySelector('.nav-shortcuts')];
          }), [false, false], 'no PC-settings opener on a phone');
        } else {
          const cta = ko ? '이 PC 설정 열기 ↗' : 'Open This PC settings ↗';
          const shortcuts = ko ? '항목별 바로가기' : 'Section shortcuts';
          await q.waitFor(label => document.querySelector('#nav-find .nav-open-pc')?.textContent.includes(label), cta);
          // A closed <details> can report offsetWidth > 0 on descendants in Chromium, so read .open and hrefs.
          assert.deepEqual(await q.evaluate(label => {
            const sec = document.querySelector('#nav-find');
            const open = sec.querySelector('.nav-open-pc');
            const more = sec.querySelector('.nav-shortcuts');
            const links = [...more.querySelectorAll('.nav-links a[href^="madang:"]')].map(a => a.getAttribute('href'));
            return [open.getAttribute('href'), open.offsetWidth > 0, more.open,
              more.querySelector('summary').textContent.includes(label), links];
          }, shortcuts), ['madang://settings/home', true, false, true,
            ['madang://settings/home', 'madang://settings/providers', 'madang://settings/roots',
              'madang://settings/policy', 'madang://settings/dots', 'madang://settings/automation',
              'madang://settings/security', 'madang://settings/server']],
            'prominent opener to home; collapsed shortcuts hold every target, including Dot and Automation and keys');
          // Reopening keeps the opener on-screen in a narrow drawer, with no sideways scroll.
          await q.resize(360, 740, false);
          await q.key('Escape');
          await q.waitFor(() => !document.querySelector('dialog[open]'));
          await q.click('#nav-open');
          await q.waitFor(() => document.querySelector('#nav-find .nav-open-pc'));
          // The opener is the last group now; it scrolls into view inside the sheet.
          // The sheet slides up 24px on open; measure once that animation has settled.
          assert.ok(await q.evaluate(async () => {
            await Promise.all(document.getAnimations().filter(x => Number.isFinite(x.effect?.getComputedTiming().endTime)).map(x => x.finished.catch(() => {})));
            document.querySelector('#nav-find .nav-open-pc').scrollIntoView({ block: 'center' });
            const r = document.querySelector('#nav-find .nav-open-pc').getBoundingClientRect();
            return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 &&
              document.documentElement.scrollWidth <= innerWidth + 1;
          }), 'opener stays on-screen on reopen without a sideways scroll');
          await q.resize(1280, 850, false);
        }
        await q.key('Escape');
        await q.waitFor(() => !document.querySelector('dialog[open]'));
        for (const w of [1280, 1100, 960, 900, 720, 581, 580, 390, 360, 320]) {
          await q.resize(w, 740, w < 600);
          await delay(100);
          await checkProjectButton(q,ko);
          const layout = await q.evaluate(() => {
            const a = document.querySelector('#access-badge');
            const r = a.getBoundingClientRect();
            const chips = [...a.querySelectorAll('.access-cap')];
            // A shrinking flex item can overlap the next control without widening the page.
            const bar=document.querySelector('#app > .bar');
            const items=[...bar.querySelectorAll('#screen-name,#projects-toggle,#rooms,#refresh,#nav-open,#access-badge,#logout,#jump-compose,#jump-latest')]
              .filter(el=>el.offsetWidth);
            for (const [index,el] of items.entries()) {
              const box=el.getBoundingClientRect();
              for (const next of items.slice(index+1)) {
                const n=next.getBoundingClientRect();
                if(box.left<n.right-1 && n.left<box.right-1 && box.top<n.bottom-1 && n.top<box.bottom-1)
                  return el.id+' overlaps '+next.id;
              }
            }
            const fits = chips.length === (a.dataset.access === 'approve' ? 1 : 4) && chips.every(el => el.offsetWidth && el.scrollWidth <= el.clientWidth + 1) &&
              r.width > 0 && r.left >= 0 && r.right <= innerWidth && a.scrollWidth <= a.clientWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth + 1;
            // On a phone the jumps stay in the row of the chooser.
            const row = id => document.querySelector(id).getBoundingClientRect().top;
            if (a.dataset.access === 'approve' && innerWidth >= 360 && innerWidth <= 580 && row('#jump-latest') !== row('#projects-toggle')) return 'a row more';
            return fits ? 'fits' : 'overflow';
          });
          assert.equal(layout,'fits', locale + ' ' + access + ' at ' + w + 'px: ' + layout);
        }
        if (!ko && access === 'approve') {
          await q.resize(1280, 850, false);
          await permit('agent');
          await q.click('#refresh');
          await q.waitFor(() => document.querySelector('.perm-name').textContent === 'Agent default permissions');
          if (!(await q.evaluate(id => document.querySelector('#targets input[value="' + id + '"]')?.checked, work)))
            await q.click(checkbox(work));
          if (await q.evaluate(() => !!document.querySelector('#compose .session-choice[data-choice="send"]')?.offsetWidth))
            await q.click('#compose .session-choice[data-choice="send"]');
          await q.type('#body', 'Check the example in a fresh conversation.');
          await q.click('#submit');
          const task = await claimOne(job, work);
          assert.equal(task.mode, 'agent');
          await pc('events', { job, id:task.id, state:'started' });
          const ref = { job, id:task.id, digest:sha('example') };
          await pc('propose', { ...ref, kind:'tool', summary:'Example request' });
          await q.click('#refresh');
          const button = '.perm-card[data-kind="tool"] .perm-actions button.primary';
          await q.waitFor(s => document.querySelector(s)?.offsetWidth, button);
          await q.click(button);
          await q.waitFor(s => !document.querySelector(s)?.offsetWidth, button);
          assert.equal((await pc('decision', ref)).state, 'approved');
          assert.equal((await pc('decision', ref)).state, 'cancelled');
          await pc('events', { job, id:task.id, state:'DONE', body:'Example finished' });
          log('PASS the agent’s own permissions and single-use runner approval');
        }
        assert.deepEqual(q.errors, []);
        outside.push(...q.requests.filter(u => !u.startsWith(base) && !/^(about:|data:|blob:)/.test(u)));
      } finally { await q.close(); }
    }
    log('PASS four device levels with per-capability outlines in both themes, and the PC’s permission at 320–1280px');
    assert.deepEqual(outside, [], 'requests outside the loopback server');
    log('PASS no request left the loopback server');
    return { problems, languages };
  } finally {
    try { await b?.close(); } finally { await f.cleanup(); }
  }
}

if (import.meta.main) {
  const executable = findBrowser();
  if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
  await scenario(executable, console.log);
}
