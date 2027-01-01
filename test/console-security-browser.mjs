// What a registered device lets in, in the work console (src/console/trust.js.txt): ‘New connection’, ‘Devices’, the confirmation
// that letting something in needs, the PC's permission, the registration link, and that none of it shows where it does not belong.
//   node test/console-security-browser.mjs          SECURITY_SHOTS=<folder> also writes pictures, SECURITY_PART=ko, en, server or late-… runs one part
// Two parts, both disposable and on loopback only. A stub of the console API written here, under a made-up public name because a
// Dot cannot reach a loopback address; it checks each confirmation against the exact bytes that follow. Then the real local
// server, which belongs to a PC, with two browsers. Needs Edge or Chrome and is skipped without one.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { findBrowser, launchBrowser, openPage, overflowReport } from './console-browser.mjs';
import { fixture } from './server-fixture.mjs';
import { manager, own } from './trust-fixture.mjs';
import { read } from './console-source.mjs';

const dir = join(import.meta.dirname, '..', 'src', 'console');
const sha = text => createHash('sha256').update(text).digest('hex');

// ---------- static checks ----------

for (const name of readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.txt'))) {
  const text = read(name);
  assert.doesNotMatch(text, /보안 모드|secured mode|신뢰 기기|신뢰 브라우저|trusted (?:browser|device)|서버 PC/i, name + ' tells of one way in');
  assert.doesNotMatch(text, /auth\/mobile|#mobile=/, name + ' has no sign-in by QR code');
}
// Nothing secret is kept: the one stored thing is that the window was open, and for which Dot.
assert.deepEqual([...read('trust.js.txt').matchAll(/(?:local|session)Storage\.setItem\((\w+)/g)].map(m => m[1]), ['KEEP']);
console.log('ok static checks');

const executable = findBrowser();
if (!executable) { console.log('SKIP browser part: CONSOLE_BROWSER names no browser'); process.exit(0); }
const shots = process.env.SECURITY_SHOTS ? resolve(process.env.SECURITY_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });

// ---------- the stub ----------

const JOB = 'console/desk', SECOND = 'console/second', PASSWORD = 'a password for this test only', DAY = 86400000;
const PROVIDER = { id: 'codex', kind: 'codex', name: 'Codex', available: true, models: ['gpt-6.2-astra'], efforts: ['high'] };
let S;
const fresh = access => ({
  access, confirm: 'either', granted: '', reads: 0, activity: 0, posts: [], confirms: [], roomReads: 0,
  requests: [], until: 0, dots: [], used: ['dot1'], dot: null,
  devices: [{ id: 'd1', name: 'Windows Edge', access: 'approve', createdAt: Date.now() - 9 * DAY, lastUsed: Date.now(), self: true },
    { id: 'd2', name: 'Galaxy Samsung Internet', access: 'work', createdAt: Date.now() - 3 * DAY, lastUsed: Date.now() - DAY, self: false }],
  permission: 'read', rooms: [{ job: JOB, projectId: 'p1', name: 'Proj' }], approvals: [], passkey: false, fail: new Map()
});
const browserRequest = (id, name, code) => ({ id, name, code, createdAt: Date.now(), expiresAt: Date.now() + 290000 });
const dotRequest = (id, code) => ({ id, code, app: 'ChatGPT', verified: false, to: 'https://chatgpt.com/connector/oauth/example' });
const view = label => ({ ok: true, requests: S.requests, devices: S.devices,
  accept: { left: Math.max(0, S.until - Date.now()), requests: S.until > Date.now() ? S.dots : [] }, confirm: S.confirm,
  ...(label && { dot: { ...(S.dot || { label, connected: false, subscribed: false }), instructions: 'Shared <text>\nsecond line', subscribe: 'Subscribe once.' } }) });
const free = () => ['dot2', 'dot3', 'dot4'].filter(label => !S.used.includes(label));

// Keeps the next answer of a path until it is let go: the test decides what happens while it is on its way.
const held = new Map();
function hold(path) {
  const h = {};
  h.asked = new Promise(resolve => { h.arrived = resolve; });
  h.gate = new Promise(resolve => { h.release = resolve; });
  held.set(path, h);
  return h;
}

// As the server does it: refused once, then let through for exactly the bytes that were confirmed.
function confirmed(path, raw) {
  const digest = sha('/console/api/' + path + '\n' + raw);
  if (S.granted === digest) { S.granted = ''; return null; }
  return [403, { error: 'confirm_required', confirm: S.confirm }];
}
function api(url, raw) {
  const path = url.pathname.slice('/console/api/'.length), body = raw ? JSON.parse(raw) : null;
  if (path === 'activity') { S.activity++; return [200,{ok:true}]; }
  if (path === 'session') return [200, { csrf: 'csrf-token', ...(S.access && { trustEnabled: true, access: S.access }) }];
  if (path === 'rooms' && ++S.roomReads) return [200, { ok: true, ...(S.access === 'approve' && { waiting: S.requests.length }), rooms: S.rooms.map(r => ({ job: r.job, hostId: 'desk', projectId: r.projectId, questions: [] })) }];
  const at = S.rooms.find(r => r.job === (body?.job ?? url.searchParams.get('job'))), first = at === S.rooms[0];
  if (path === 'room') return [200, { ok: true, job: at.job, revision: 1, hostId: 'desk', projectId: at.projectId, targets: [{ id: 'coder', kind: 'pc', providerId: 'codex', host: 'codex', online: true, disabled: false }],
    dotRequests: [], messages: [], participants: { engagedIds: [], dotWorkers: [], agents: [] },
    permission: S.permission, approvals: first ? S.approvals : [] }];
  if (path === 'hosts') return [200, { ok: true, hosts: [{ hostId: 'desk', name: 'Desk PC', online: true, permission: S.permission, projects: S.rooms.map(r => ({ id: r.projectId, name: r.name })), providers: [PROVIDER] }], presets: [] }];
  if (path === 'approval') {
    S.posts.push(raw);
    if (S.passkey && body.decision === 'approve' && S.granted !== body.digest) return [403, { error: 'passkey_required' }];
    S.approvals = S.approvals.map(a => a.id === body.id ? { ...a, state: body.decision === 'approve' ? 'approved' : 'denied' } : a);
    return [200, { ok: true }];
  }
  if (path === 'auth/confirm/password') {
    S.confirms.push('password');
    if (body.password !== PASSWORD) return [401, { error: 'credentials' }];
    S.granted = body.digest;
    return [200, { ok: true }];
  }
  if (path === 'auth/confirm/options' || path === 'auth/approval/options') {
    S.flow = body.digest;
    return [200, { flow: 'f1', options: { challenge: 'AAAA', allowCredentials: [] } }];
  }
  if (path === 'auth/confirm/verify' || path === 'auth/approval/verify') {
    S.confirms.push('passkey');
    S.granted = S.flow;
    return [200, { ok: true }];
  }
  if (path === 'auth/logout') return [200, { ok: true }];
  if (path === 'security' && S.access !== 'approve') return [403, { error: 'device_access' }];
  if (path === 'security' && !body) { S.reads++; return [200, view(url.searchParams.get('request')===S.approval ? S.dot?.label : undefined)]; }
  if (path === 'security') {
    S.posts.push(raw);
    if (body.action === 'accept') { S.until = Date.now() + (S.short || 300000); S.short = 0; return [200, { ...view(), free: free() }]; }
    if (body.action === 'accept-close') S.until = 0;
    if (body.action === 'deny') { S.requests = S.requests.filter(q => q.id !== body.id); S.dots = S.dots.filter(q => q.id !== body.id); }
    if (body.action === 'remove') S.devices = S.devices.filter(d => d.id !== body.id);
    if (body.action === 'approve') {
      const refusal = confirmed(path, raw);
      if (refusal) return refusal;
      if (body.dot) { S.approval=body.id; S.used.push(body.dot); S.dots = []; S.until = 0; S.dot = { label: body.dot, connected: false, subscribed: false }; }
      else {
        const q = S.requests.find(x => x.id === body.id);
        S.requests = S.requests.filter(x => x !== q);
        S.devices.push({ id: q.id, name: q.name, access: body.access, createdAt: Date.now(), lastUsed: null, self: false });
      }
    }
    return [200, view()];
  }
  return [404, { error: 'not_found' }];
}
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  if (url.pathname === '/console') return send(200, 'text/html', read('index.html.txt'));
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(url.pathname);
  if (asset) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(asset[1] + '.' + asset[2] + '.txt'));
  if (!url.pathname.startsWith('/console/api/')) return send(404, 'text/plain', 'not found');
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', async () => {
    const path = url.pathname.slice('/console/api/'.length), refusal = S.fail.get(path), h = held.get(path);
    S.fail.delete(path);
    const [status, data] = refusal || api(url, raw);
    if (h) {
      held.delete(path);
      h.arrived();
      await h.gate;
    }
    send(status, 'application/json', JSON.stringify(data));
  });
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = 'http://console.example.test:' + server.address().port;

// ---------- the page ----------

// A passkey that answers as the test says, and a page that can be out of view.
const FAKES = `
  window.testPasskey = 'cancel';
  if (navigator.credentials) navigator.credentials.get = async () => {
    if (window.testPasskey === 'cancel') throw new DOMException('no', 'NotAllowedError');
    const some = new Uint8Array([1, 2, 3]).buffer;
    return { id: 'k', rawId: some, type: 'public-key', response: { clientDataJSON: some, authenticatorData: some, signature: some, userHandle: null } };
  };
  window.testHidden = false;
  Object.defineProperty(document, 'hidden', { get: () => window.testHidden });
  window.testView = shown => { window.testHidden = !shown; document.dispatchEvent(new Event('visibilitychange')); };`;
const visible = selector => !!document.querySelector(selector)?.getClientRects().length;
const step = n => { const li = document.querySelector('#trust-connect [data-step="' + n + '"]'); return { state: li.dataset.state, text: li.innerText }; };
// Answers that find another room open: each part on a page of its own. SECURITY_PART=late-<name> runs that part alone.
async function lateAnswers(browser, locale, en) {
  const L = (ko, english) => en ? english : ko, only = process.env.SECURITY_PART;
  const LOADING = L('최신 기록을 확인하고 있습니다…', 'Checking for the latest messages…');
  const named = text => L('‘Proj · 기본 방 · PC Desk PC’ 방: ', 'Room ‘Proj · Main room · PC Desk PC’: ') + text;
  async function part(name, run) {
    if (only && only !== name) return;
    S = fresh('approve');
    S.rooms.push({ job: SECOND, projectId: 'p2', name: 'Second' });
    held.clear();
    const p = await openPage(browser.cdp, { locale });
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKES });
    p.choose = job => p.evaluate(id => { const s = document.querySelector('#rooms'); s.value = id; s.dispatchEvent(new Event('change', { bubbles: true })); }, job);
    p.enter = async job => {
      await p.choose(job);
      await p.waitFor(id => document.querySelector('#rooms').value === id && document.querySelector('#permissions')?.hidden === false, job, { what: 'room ' + job });
    };
    // The first room as the server has it now.
    p.anew = async () => {
      await p.enter(SECOND);
      await p.enter(JOB);
    };
    // Unfolds what a button lies in, then presses it.
    p.press = async sel => {
      await p.waitFor(s => {
        const node = document.querySelector(s);
        for (let box = node?.closest('details'); box; box = box.parentElement.closest('details')) box.open = true;
        return !!node && !node.disabled;
      }, sel, { what: 'ready ' + sel });
      await p.click(sel);
    };
    // The next thing the page says, other than that it reads.
    p.says = async run => {
      await p.evaluate(() => { window.__said = []; });
      await run();
      return p.waitFor(loading => window.__said.find(text => text && text !== loading), LOADING, { what: 'the answer is said' });
    };
    // Pressed in the first room, answered in the second.
    p.late = async (path, press) => {
      await p.anew();
      const late = hold(path);
      await press();
      await late.asked;
      await p.enter(SECOND);
      return p.says(late.release);
    };
    try {
      await p.goto(origin + '/console#/room/' + encodeURIComponent(JOB));
      await p.waitFor(job => document.querySelector('#rooms')?.value === job && document.querySelector('#permissions')?.hidden === false &&
        window.madangFleet.label(job).endsWith('PC Desk PC'), JOB, { what: 'the first room' });
      await p.evaluate(() => {
        const status = document.querySelector('#status');
        window.__said = [];
        new MutationObserver(() => window.__said.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
        // Out of view the page reads only when it is told to, so no read of its own takes an answer that is kept back.
        window.testView(false);
      });
      await run(p);
      assert.deepEqual(p.errors, []);
      console.log('ok ' + locale + ' ' + name);
    } finally {
      await p.close();
    }
  }

  const APPROVE = '.perm-card .perm-actions .primary', DENY = '.perm-card .perm-actions .quiet';
  const APPROVED = L('승인했습니다. 결과는 방 기록에 옵니다.', 'Approved. The result arrives in the room history.');
  const request = id => { S.approvals = [{ id, digest: sha(id), kind: 'read', state: 'pending', summary: 'Read the changelog', target: 'codex', expiresAt: Date.now() + 600000 }]; };

  await part('late-approval', async p => {
    const heard = [];
    for (const [id, button] of [['m1', APPROVE], ['m2', DENY], ['m3', APPROVE]]) {
      request(id);
      if (id === 'm3') S.fail.set('approval', [409, { error: '이미 처리되었거나 만료된 승인 요청입니다.' }]);
      heard.push(await p.late('approval', () => p.press(button)));
    }
    assert.deepEqual(heard, [APPROVED, L('거부했습니다. 실행되지 않습니다.', 'Denied. It will not run.'),
      L('이미 처리되었거나 만료된 승인 요청입니다.', 'This approval request has expired or has already been handled.')].map(named), 'a late answer says whose it is');
    // With its room still open there is nothing to name.
    request('m4');
    await p.anew();
    assert.equal(await p.says(() => p.press(APPROVE)), APPROVED);
  });
  // The room was left before the passkey is asked for. The browser does not say what for, so the page does, and the approval goes through.
  await part('late-passkey', async p => {
    S.passkey = true;
    request('m1');
    await p.evaluate(() => { window.testPasskey = 'yes'; });
    const asks = await p.late('approval', () => p.press(APPROVE));
    await p.waitFor(() => document.querySelector('#rooms') && window.__said.length > 1, null, { what: 'an answer after the passkey' });
    assert.deepEqual([asks, S.confirms, S.approvals[0].state], [named(L('승인하려면 패스키로 확인하세요.', 'Confirm with a passkey to approve.')), ['passkey'], 'approved']);
    assert.ok(await p.evaluate(text => window.__said.includes(text), named(APPROVED)));
  });
  // Nobody is called back from where they are by now.
  await part('late-focus', async p => {
    Object.assign(S, { confirm: 'password', requests: [browserRequest('q1', 'iPhone Safari', '482913')] });
    await p.evaluate(() => { window.testView(true); window.madangTrust.devices(); });
    const allow = '#trust-devices [data-key="allow-q1"]';
    await p.waitFor(s => document.querySelector(s)?.getAttribute('aria-disabled') === null, allow, { what: 'the waiting browser' });
    await p.click(allow);
    await p.waitFor(() => document.querySelector('#trust-confirm')?.open, null, { what: 'confirmation' });
    await p.type('#trust-confirm-password', 'not this one');
    const check = hold('auth/confirm/password');
    await p.click('#trust-confirm .primary');
    await check.asked;
    await p.evaluate(() => document.querySelector('#trust-confirm .quiet').focus());
    check.release();
    await p.waitFor(() => document.querySelector('#trust-confirm-msg').textContent, null, { what: 'the password is wrong' });
    assert.equal(await p.evaluate(() => document.activeElement.textContent), L('취소', 'Cancel'));
  });
  // Signed out meanwhile: the sign-in page tells nothing of a room.
  await part('late-signed-out', async p => {
    request('m1');
    await p.anew();
    const late = hold('approval');
    await p.press(APPROVE);
    await late.asked;
    await p.click('#logout');
    await p.waitFor(() => !document.querySelector('#login').hidden, null, { what: 'signed out' });
    await p.evaluate(() => { window.__said = []; });
    late.release();
    await p.waitFor(() => performance.getEntriesByType('resource').some(r => r.name.endsWith('/console/api/approval')), null, { what: 'the answer has come' });
    await p.evaluate(() => new Promise(done => setTimeout(done, 100)));
    assert.deepEqual(await p.evaluate(() => window.__said), []);
  });
}

const browser = await launchBrowser(executable, { publicOrigin: origin });
try {
  const part = process.env.SECURITY_PART || '';
  const languages = [['ko-KR', false], ['en-US', true]];
  if (!part || part.startsWith('late-')) for (const [locale, en] of languages) await lateAnswers(browser, locale, en);
  for (const [locale, en] of languages.filter(([l]) => l.startsWith(part))) {
    const L = (ko, english) => en ? english : ko, lang = L('ko', 'en');
    S = fresh('approve');
    const p = await openPage(browser.cdp, { locale });
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKES });
    const see = async (name, { width = 1280, height = 900, dark = false } = {}) => {
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
      await p.resize(width, height, width < 600);
      await delay(350);
      const wide = await p.evaluate(overflowReport);
      assert.ok(!wide.scroll && !wide.out.length, name + ' ' + width + ' ' + JSON.stringify(wide));
      if (shots) writeFileSync(join(shots, [name, lang, width, dark ? 'dark' : 'light'].join('-') + '.png'), await p.screenshot());
    };
    // Every size, and dark for one of the phones and the desktop.
    const seeAll = async name => {
      await see(name, { width: 320, height: 640 });
      await see(name, { width: 390, height: 844, dark: true });
      await see(name, { dark: true });
      await see(name);
    };
    const ready = sel => p.waitFor(s => { const b = document.querySelector(s); return b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && b.getClientRects().length; }, sel, { what: 'ready ' + sel });
    const press = async sel => { await ready(sel); await p.click(sel); };
    const menu = async text => {
      await p.click('#nav-open');
      await p.waitFor(() => document.querySelector('#nav-settings')?.open);
      await p.click(await p.button('#nav-settings', text));
    };
    const note = sel => p.evaluate(s => document.querySelector(s + ' .dev-note').textContent, sel);
    const openRoom = async () => {
      await p.goto('about:blank');
      await p.goto(origin + '/console#job=' + encodeURIComponent(JOB));
      await p.waitFor(() => !document.querySelector('#app').hidden && document.querySelector('#rooms').options.length);
      await p.evaluate(job => { const s = document.querySelector('#rooms'); if (s.value !== job) { s.value = job; s.dispatchEvent(new Event('change', { bubbles: true })); } }, JOB);
      await p.waitFor(() => document.querySelector('#permissions .perm-name')?.offsetWidth, null, { what: 'room' });
    };

    // 1. A browser that waits is seen without a question of its own.
    S.requests = [browserRequest('q1', 'iPhone Safari', '482913')];
    await openRoom();
    const waits = L('허용을 기다리는 새 브라우저 1개', '1 new browser waits to be let in');
    await p.waitFor(text => document.querySelector('#devices-waiting')?.innerText.includes(text), waits, { what: 'waiting line' });
    assert.equal(await p.evaluate(() => document.querySelector('#nav-open').dataset.waiting), '1');
    assert.ok((await p.evaluate(() => document.querySelector('#nav-open').getAttribute('aria-label'))).includes(waits));
    assert.equal(S.reads, 0, 'nothing open, nothing asked');
    await p.evaluate(() => dispatchEvent(new Event('pointerdown')));
    assert.equal(S.activity,0, 'background reads and script events are not owner input');
    // Native text input (e.g. dictation) need not have a keydown or pointer event.
    const activityReceipts = n => p.waitFor(wanted => performance.getEntriesByType('resource')
      .filter(r=>r.name.endsWith('/console/api/activity')).length >= wanted, n, {timeout:4000,what:'activity for real foreground input'});
    await p.evaluate(()=>{const box=document.createElement('textarea');box.id='qa-native-input';document.body.append(box);box.focus();});
    await p.send('Input.insertText',{text:'dictation'});
    assert.equal(await p.evaluate(()=>document.querySelector('#qa-native-input').value),'dictation');
    await activityReceipts(1);
    // The user corrects a fast wall clock. One real minute later a key is still activity.
    await p.evaluate(()=>{
      const wall=Date.now, steady=performance.now.bind(performance);
      window.restoreTestClocks=()=>{Date.now=wall;delete performance.now;};
      Date.now=()=>wall()-3*3600000;
      Object.defineProperty(performance,'now',{configurable:true,value:()=>steady()+61000});
    });
    for (const type of ['rawKeyDown','keyUp']) await p.send('Input.dispatchKeyEvent',{type,key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
    await activityReceipts(2);
    await p.evaluate(()=>{window.restoreTestClocks();document.querySelector('#qa-native-input').remove();});
    await see('waiting', { width: 390, height: 844 });
    await see('waiting');

    // 2. ‘Devices’: the number, the preselected access, and the confirmation in all its ways.
    await p.click('#devices-waiting');
    await p.waitFor(() => document.querySelector('#trust-devices .dev-card .dev-number'));
    assert.equal(await p.evaluate(() => document.querySelector('.dev-card .dev-number').textContent), '482 913');
    assert.equal(S.activity,2,'a click in the same minute does not send another heartbeat');
    assert.equal(await p.evaluate(() => document.querySelector('.dev-levels input:checked').value), 'approve');
    assert.equal(await p.evaluate(() => [...document.querySelectorAll('.dev-list > li')].filter(li => li.querySelector('.dev-self')).length), 1);
    await seeAll('devices');
    const ALLOW = '#trust-devices [data-key="allow-q1"]', open = () => document.querySelector('#trust-confirm')?.open;
    await press(ALLOW);
    await p.waitFor(open, null, { what: 'confirmation' });
    assert.ok((await p.evaluate(() => document.querySelector('.dev-what').textContent)).includes('iPhone Safari'));
    assert.equal(await p.evaluate(visible, '#trust-confirm-password'), false, 'the passkey comes first');
    await see('confirm-passkey', { width: 390, height: 844 });
    await press('#trust-confirm .primary');
    await p.waitFor(() => document.querySelector('#trust-confirm-msg').textContent, null, { what: 'passkey cancelled' });
    assert.deepEqual([S.confirms, S.requests.length], [[], 1]);
    await p.click(await p.button('#trust-confirm', L('비밀번호로 확인', 'Use the password')));
    assert.deepEqual(await p.evaluate(() => { const f = document.querySelector('#trust-confirm-password'); return [f.value, f.autocomplete, document.activeElement === f]; }), ['', 'new-password', true]);
    await p.type('#trust-confirm-password', 'wrong');
    await p.key('Enter');
    await p.waitFor(text => document.querySelector('#trust-confirm-msg').textContent === text, L('비밀번호가 맞지 않습니다.', 'The password is incorrect.'));
    assert.deepEqual(await p.evaluate(() => [document.querySelector('#trust-confirm-password').value, document.activeElement.id]), ['', 'trust-confirm-password'], 'the field is emptied');
    await seeAll('confirm-password');
    await p.key('Escape');
    await p.waitFor(() => !document.querySelector('#trust-confirm'));
    assert.equal(await note('#trust-devices'), L('확인을 취소했습니다. 바뀐 것은 없습니다.', 'Confirmation cancelled. Nothing changed.'));
    assert.deepEqual([S.requests.length, S.devices.length], [1, 2]);
    await p.waitFor(() => document.activeElement?.dataset.key === 'allow-q1', null, { what: 'focus back on the button' });

    await p.click('.dev-levels input[value="work"]');
    await press(ALLOW);
    await p.waitFor(open);
    await p.click(await p.button('#trust-confirm', L('비밀번호로 확인', 'Use the password')));
    await p.type('#trust-confirm-password', PASSWORD);
    await p.key('Enter');
    await p.waitFor(() => !document.querySelector('#trust-confirm') && document.querySelectorAll('.dev-list > li').length === 3, null, { what: 'browser allowed' });
    assert.equal(S.devices.at(-1).access, 'work');
    assert.equal(S.posts.at(-1), S.posts.at(-2), 'sent again byte for byte');
    assert.equal(await p.evaluate(visible, '#devices-waiting'), false);
    assert.equal(await p.evaluate(() => 'waiting' in document.querySelector('#nav-open').dataset), false);

    // Removing asks once and needs no confirmation.
    const before = S.posts.length;
    await press('#trust-devices [data-key="remove-d2"]');
    await p.waitFor(() => document.querySelector('#app-confirm').open);
    await see('remove', { width: 390, height: 844 });
    await p.key('Escape');
    await p.waitFor(() => !document.querySelector('#app-confirm').open);
    assert.equal(S.posts.length, before);
    await press('#trust-devices [data-key="remove-d2"]');
    await p.waitFor(() => document.querySelector('#app-confirm').open);
    await p.click(await p.button('#app-confirm', L('삭제', 'Remove')));
    await p.waitFor(() => document.querySelectorAll('.dev-list > li').length === 2, null, { what: 'removed' });
    await press('#trust-devices [data-key="close"]');
    await p.waitFor(() => !document.querySelector('dialog[open]'));
    const quiet = S.reads;

    // 3. ‘New connection’, from the menu.
    await p.click('#nav-open');
    await p.waitFor(() => document.querySelector('#nav-settings')?.open);
    await see('menu', { width: 390, height: 844 });
    await see('menu');
    await p.click(await p.button('#nav-settings', L('Dot 연결', 'Connect a Dot')));
    await p.waitFor(() => document.querySelector('#trust-connect')?.open && document.querySelector('#trust-connect .dev-left')?.textContent);
    assert.equal(await p.evaluate(() => document.querySelector('#con-address').textContent), origin + '/mcp');
    assert.equal(await p.evaluate(() => document.querySelector('#con-name').textContent), 'madang');
    assert.equal((await p.evaluate(step, 1)).state, 'now');
    await seeAll('connect-1');
    // Out of view nothing is asked; back in view the present state is there at once.
    await p.evaluate(() => window.testView(false));
    await delay(300);
    const asked = S.reads;
    S.dots = [dotRequest('c1', '706154')];
    await delay(4500);
    assert.equal(S.reads, asked, 'a page out of view asks nothing');
    await p.evaluate(() => window.testView(true));
    await p.waitFor(() => document.querySelector('#trust-connect .dev-number'), null, { what: 'request at once', timeout: 1500 });
    assert.equal(await p.evaluate(() => document.querySelector('#trust-connect [data-key^="allow-"]').getAttribute('aria-disabled')), 'true', 'the buttons rest after they changed');
    assert.equal(await p.evaluate(() => document.querySelector('#trust-connect .dev-number').textContent), '706 154');
    assert.match((await p.evaluate(step, 2)).text, /ChatGPT[\s\S]*https:\/\/chatgpt\.com/);
    assert.deepEqual(await p.evaluate(() => [...document.querySelector('#con-label').options].map(o => o.value)), ['dot2', 'dot3', 'dot4']);
    await seeAll('connect-2');
    // Several: each has its own number and its own buttons.
    S.dots.push(dotRequest('c2', '118273'));
    await p.waitFor(() => document.querySelectorAll('#trust-connect .dev-card').length === 2);
    await see('connect-several', { width: 320, height: 640 });
    await see('connect-several');
    await press('#trust-connect [data-key="deny-c2"]');
    await p.waitFor(() => !document.querySelector('#trust-connect .dev-card') && document.querySelector('#trust-connect .dev-number'));
    await p.evaluate(() => { const s = document.querySelector('#con-label'); s.value = 'dot3'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await p.evaluate(() => { window.testPasskey = 'yes'; });
    await press('#trust-connect [data-key="allow-c1"]');
    await p.waitFor(open);
    assert.ok((await p.evaluate(() => document.querySelector('.dev-what').textContent)).includes('dot3'));
    await press('#trust-confirm .primary');
    await p.waitFor(() => document.querySelector('#trust-connect [data-step="3"]')?.dataset.state === 'now', null, { what: 'last step' });
    assert.equal(S.confirms.at(-1), 'passkey');
    assert.equal(JSON.parse(S.posts.at(-1)).dot, 'dot3');
    // Both texts are copied here, so a phone needs no PC for it. Blocked copying shows the text itself, selected.
    await p.waitFor(() => document.querySelector('[data-key="copy-subscribe"]'), null, { what: 'both texts can be copied' });
    await p.evaluate(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async v => { if (window.__blocked) throw Error('no'); window.__copied.push(v); } } }); });
    await press('[data-key="copy-shared"]');
    await press('[data-key="copy-subscribe"]');
    await p.waitFor(() => window.__copied.length === 2, null, { what: 'both copied' });
    assert.deepEqual(await p.evaluate(() => window.__copied), ['Shared <text>\nsecond line', 'Subscribe once.']);
    assert.equal(await p.evaluate(() => document.querySelectorAll('.con-text pre').length), 0);
    await p.evaluate(() => { window.__blocked = true; });
    await press('[data-key="copy-shared"]');
    await p.waitFor(() => document.querySelector('#con-shared'), null, { what: 'text to copy by hand' });
    await p.waitFor(() => String(getSelection()) === 'Shared <text>\nsecond line', null, { what: 'the text is selected' });
    await p.evaluate(() => { window.__blocked = false; });
    await press('[data-key="copy-shared"]');
    await p.waitFor(() => !document.querySelector('#con-shared'), null, { what: 'text gone once copied' });
    S.dot.connected = true;
    await p.waitFor(() => document.querySelector('#trust-connect .con-todos > li[data-done]'), null, { what: 'signed in' });
    await seeAll('connect-3');
    // A phone may load the page anew: the window comes back where it was.
    await p.goto('about:blank');
    await p.goto(origin + '/console');
    await p.waitFor(() => document.querySelector('#trust-connect [data-step="3"]')?.dataset.state === 'now', null, { what: 'window after a reload' });
    S.dot.subscribed = true;
    await p.waitFor(() => document.querySelector('#trust-connect [data-step="3"]')?.dataset.state === 'done', null, { what: 'subscribed' });
    await press('#trust-connect [data-key="close"]');
    await p.waitFor(() => !document.querySelector('dialog[open]'));
    // Near its end the time can be started again; closing the window ends it.
    S.short = 40000;
    await menu(L('Dot 연결', 'Connect a Dot'));
    await press('#trust-connect [data-key="renew"]');
    await p.waitFor(() => !document.querySelector('#trust-connect [data-key="renew"]'), null, { what: 'started again' });
    assert.ok(S.until - Date.now() > 200000);
    await press('#trust-connect [data-key="close"]');
    await p.waitFor(() => !document.querySelector('dialog[open]'));
    await delay(200);
    assert.equal(S.until, 0);
    assert.equal(await p.evaluate(() => document.activeElement.id), 'nav-open');
    assert.ok(quiet > 0);

    // 4. The PC's permission is shown with what it means, and nothing here sets it.
    await openRoom();
    const panel = () => p.evaluate(() => ({ name: document.querySelector('.perm-name').textContent, meaning: document.querySelector('.perm-meaning').textContent,
      device: document.querySelector('.perm-device').checkVisibility(), set: [...document.querySelectorAll('#permissions :is(button, input, select)')].filter(x => x.checkVisibility()).length,
      link: document.querySelector('.perm-where a')?.getAttribute('href') }));
    for (const [permission, name, meaning] of [['access', L('전체 액세스', 'Full access'), L('승인 없이', 'without approval')], ['read', L('읽기 전용', 'Read only'), L('읽기만', 'only read')]]) {
      S.permission = permission;
      await p.click('#refresh');
      await p.waitFor(t => document.querySelector('.perm-name').textContent === t, name, { what: 'the permission ' + permission });
      const shown = await panel();
      assert.deepEqual([shown.device, shown.set, shown.link, shown.meaning.includes(meaning)], [false, 0, 'madang://settings/policy', true], JSON.stringify(shown));
      await p.evaluate(() => document.querySelector('#permissions').scrollIntoView({ block: 'center' }));
      await seeAll('permission-' + permission);
    }

    // 5. The console on a phone: a plain address.
    await menu(L('브라우저와 휴대폰', 'Browsers and phones'));
    await press('#trust-devices [data-key="address"]');
    await p.waitFor(() => document.querySelector('#mobile').open);
    assert.match(await p.evaluate(() => document.querySelector('#mobile').innerText), L(/처음 한 번만 등록[\s\S]*여섯 자리/, /registered once[\s\S]*six digits/));
    assert.equal(await p.evaluate(() => document.querySelector('#mobile-url').textContent), origin + '/console');
    await see('phone', { width: 320, height: 640 });
    await see('phone');
    await p.click('#mobile-close');

    // 6. Another device sees the permission and none of the rest; a server without a PC program has none of it.
    for (const access of ['work', '']) {
      S = fresh(access);
      S.requests = [browserRequest('q9', 'Other', '111222')];
      await openRoom();
      // What a PC's own tool runs takes a device that may approve.
      S.permission = 'agent';
      await p.click('#refresh');
      await p.waitFor(t => document.querySelector('.perm-name').textContent === t, L('에이전트 기본 권한', 'Agent default permissions'), { what: 'the permission for device ' + access });
      assert.equal(await p.evaluate(visible, '.perm-device'), access === 'work');
      if (access) await p.resize(390, 844, true);
      if (access) await p.evaluate(() => document.querySelector('.perm-where').scrollIntoView({ block: 'center' }));
      if (access) await see('permissions-view', { width: 390, height: 844 });
      await p.click('#nav-open');
      const items = await p.evaluate(() => [...document.querySelectorAll('#nav-settings .nav-items > li')].filter(li => li.offsetWidth).map(li => li.querySelector('.nav-item-title').textContent));
      assert.deepEqual([items.includes(L('Dot 연결', 'Connect a Dot')), items.includes(L('브라우저와 휴대폰', 'Browsers and phones')), items.includes(L('휴대폰에서 열기', 'Open on a phone')), items.includes(access ? L('패스키 추가', 'Add a passkey') : L('비밀번호와 패스키', 'Password and passkeys'))], [false, false, true, true]);
      await p.evaluate(() => { window.madangTrust.devices(); window.madangTrust.connect(); });
      assert.deepEqual([await p.evaluate(visible, '#trust-devices'), await p.evaluate(visible, '#trust-connect'), await p.evaluate(visible, '#devices-waiting'), S.reads], [false, false, false, 0]);
      await p.key('Escape');
    }
    assert.deepEqual(p.errors, []);
    await p.close();
    console.log('ok ' + locale + ': waiting line, devices, confirmation, new connection, permission of the PC, phone address, other devices');
  }

  // ---------- the real server ----------

  const f = part && part !== 'server' ? null : await fixture();
  if (f) try {
    f.initDisposable(undefined, true);
    const keys = own(f.home);
    await f.start({ test: true });
    const root = JSON.parse(readFileSync(join(f.home, 'secrets.json'), 'utf8')).PC_KEY, security = manager(f.base, f.base, root, keys);
    await security({ action: 'recover', password: PASSWORD, confirmation: PASSWORD });
    const token = randomBytes(32).toString('base64url');
    await security({ action: 'invite', hash: sha(token) });
    const signIn = async (page, hash = '') => {
      await page.goto(f.base + '/console' + hash);
      await page.waitFor(() => !document.querySelector('#login').hidden);
      assert.equal(await page.evaluate(() => location.hash), '', 'the link is taken out of the address');
      await page.type('#password', PASSWORD);
      await page.click('#login-submit');
    };
    const pc = await openPage(browser.cdp, { locale: 'ko-KR' }), phone = await openPage(browser.cdp, { locale: 'en-US', width: 390, height: 844, mobile: true });
    await signIn(pc, '#enroll=' + token);
    await pc.waitFor(() => !document.querySelector('#app').hidden && window.madangAccess === 'approve', null, { what: 'registered by the link' });
    // The link worked once: another browser shows its six digits.
    await signIn(phone, '#enroll=' + token);
    const code = await phone.waitFor(() => /^\d{3} \d{3}$/.test(document.querySelector('#trust-code').textContent) && document.querySelector('#trust-code').textContent, null, { what: 'six digits' });
    // The other tab has the same provisional cookie and key, but is hidden while the first finishes.
    const otherTab = await openPage(browser.cdp, {locale:'en-US',shareWith:phone});
    await otherTab.send('Page.addScriptToEvaluateOnNewDocument',{source:`
      window.tabHidden=true; Object.defineProperty(document,'hidden',{get:()=>window.tabHidden});`});
    await otherTab.goto(f.base+'/console');
    await otherTab.waitFor(c=>document.querySelector('#trust-code').textContent===c,code,{what:'same registration in the hidden tab'});
    if (shots) writeFileSync(join(shots, 'register-en-390-light.png'), await phone.screenshot());
    assert.match(await phone.evaluate(() => document.querySelector('#trust').innerText), /This PC settings → Security and devices[\s\S]*Console settings → Browsers and phones/);
    await pc.click('#refresh');
    await pc.waitFor(() => document.querySelector('#devices-waiting')?.offsetWidth, null, { what: 'waiting on the real server' });
    await pc.click('#devices-waiting');
    await pc.waitFor(text => document.querySelector('#trust-devices .dev-number')?.textContent === text, code, { what: 'same number' });
    await pc.waitFor(() => document.querySelector('#trust-devices [data-key^="allow-"]').getAttribute('aria-disabled') !== 'true');
    await pc.click('#trust-devices [data-key^="allow-"]');
    await pc.waitFor(() => document.querySelector('#trust-confirm')?.open);
    await pc.type('#trust-confirm-password', PASSWORD + '!');
    await pc.key('Enter');
    await pc.waitFor(() => document.querySelector('#trust-confirm-msg').textContent === '비밀번호가 맞지 않습니다.');
    await pc.type('#trust-confirm-password', PASSWORD);
    await pc.key('Enter');
    await pc.waitFor(() => document.querySelectorAll('.dev-list > li').length === 2, null, { what: 'allowed on the real server' });
    await phone.waitFor(() => !document.querySelector('#app').hidden && window.madangAccess === 'approve', null, { what: 'the phone goes on by itself' });
    await otherTab.evaluate(()=>{window.tabHidden=false;document.dispatchEvent(new Event('visibilitychange'));});
    await otherTab.waitFor(()=>!document.querySelector('#app').hidden && window.madangAccess==='approve',null,{what:'the returning tab opens the approved session'});
    assert(!otherTab.requests.some(url=>url.endsWith('/auth/logout')));
    await otherTab.close();

    // Only the disposable tab's clock changes. A successful passive read must clear its earlier clock warning.
    await phone.evaluate(()=>{window.realNow=Date.now;Date.now=()=>window.realNow()+180000;document.dispatchEvent(new Event('visibilitychange'));});
    await phone.waitFor(()=>/automatic date and time/i.test(document.querySelector('#status').textContent),null,{what:'clock sync guidance'});
    await phone.evaluate(()=>{Date.now=window.realNow;document.dispatchEvent(new Event('visibilitychange'));});
    await phone.waitFor(()=>!document.querySelector('#app').hidden && !/automatic date and time/i.test(document.querySelector('#status').textContent),null,{what:'clock guidance cleared after sync'});
    // Removed: that browser is out at its next question.
    const other = await pc.waitFor(() => {
      const button = [...document.querySelectorAll('.dev-list > li')].find(li => !li.querySelector('.dev-self'))?.querySelector('button');
      return button?.getAttribute('aria-disabled') !== 'true' && button?.dataset.key;
    });
    await pc.click('#trust-devices [data-key="' + other + '"]');
    await pc.waitFor(() => document.querySelector('#app-confirm').open);
    await pc.click(await pc.button('#app-confirm', '삭제'));
    await pc.waitFor(() => document.querySelectorAll('.dev-list > li').length === 1);
    await phone.click('#refresh');
    await phone.waitFor(() => document.querySelector('#app').hidden, null, { what: 'the removed phone is out' });
    assert.deepEqual([pc.errors, phone.errors], [[], []]);
    console.log('ok real server: link, six digits, allow with the password, remove');
  } finally { await f.cleanup(); }
} finally {
  await browser.close();
  server.close();
}
