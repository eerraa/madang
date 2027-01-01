// Opt-in Edge/Chrome check of ‘Security and devices’ and of what the Overview says about it, in Korean and English: the parts in
// the order of use, a waiting browser and a waiting Dot side by side, the passkey check only where a passkey exists, a typed
// password that survives a new snapshot, and the Overview's to-do until the first browser has signed in to the work console.
// Real settings page on isolated homes; its fetch answers the owner's snapshot itself. No server is touched.
// SECURITY_SHOTS=<folder> keeps a picture of every size.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findBrowser, launchBrowser, openPage, overflowReport, press } from './console-browser.mjs';

const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const shots = process.env.SECURITY_SHOTS ? resolve(process.env.SECURITY_SHOTS) : '';
if (shots) mkdirSync(shots, { recursive: true });
const browser = await launchBrowser(executable);
const base = mkdtempSync(join(tmpdir(), 'madang-sec-ui-'));

const harness = `
  window.__sent = [];
  window.__status = {online: true, canReset: true, dotStatusAvailable: true, origin: 'https://sec.example.invalid', permission: 'access'};
  window.__sec = {locked: false, requests: [], devices: [], connectors: [{id: 'c1', name: 'dot1'}], passkeys: [], events: [], accept: {left: 0, requests: []}};
  const real = window.fetch.bind(window);
  const json = body => new Response(JSON.stringify(body), {headers: {'Content-Type': 'application/json'}});
  window.fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/local/security')) {
      const b = JSON.parse(init.body);
      window.__sent.push(b);
      await window.__gate?.promise;
      if (b.action === 'lock') window.__sec.locked = true;
      if (b.action === 'unlock') window.__sec.locked = false;
      if (b.action === 'approve') { window.__sec.requests = window.__sec.requests.filter(q => q.id !== b.id); window.__sec.devices.push({id: b.id, name: 'iPhone Safari', access: b.access, createdAt: Date.now(), lastUsed: 0}); }
      if (b.action === 'require-passkey') window.__sec.confirmPasskey = true;
      return json(window.__sec);
    }
    const r = await real(url, init);
    return u.endsWith('/local/status') ? json({...await r.json(), ...window.__status}) : r;
  };
`;

try {
  Object.assign(process.env, { HOME: base, USERPROFILE: base, APPDATA: join(base, 'roaming'), LOCALAPPDATA: join(base, 'local'), MADANG_HOST_HOME: base });
  const { listen } = await import('../host/main.mjs');
  for (const lang of process.argv[2] ? [process.argv[2]] : ['ko', 'en']) {
    const L = (ko, en) => lang === 'ko' ? ko : en;
    const home = join(base, lang);
    mkdirSync(home);
    writeFileSync(join(home, 'language.json'), JSON.stringify(lang));
    writeFileSync(join(home, 'host.json'), JSON.stringify({ origin: 'https://127.0.0.1:1', hostId: 'offline', name: 'Fixture', providers: [], roots: [] }));
    const service = await listen(home, () => {}, { ilsonApp: async () => ({ found: false }) });
    const p = await openPage(browser.cdp);
    try {
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: harness });
      await p.goto(service.link('home'));
      const text = sel => p.evaluate(s => document.querySelector(s)?.innerText ?? null, sel);
      const seeAll = async name => {
        for (const [width, height, dark] of [[320, 640], [390, 844, true], [1280, 900, true], [1280, 900]]) {
          await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
          await p.resize(width, height, width < 600);
          await new Promise(r => setTimeout(r, 250));
          const wide = await p.evaluate(overflowReport);
          assert.ok(!wide.scroll && !wide.out.length, `${name} ${width} ${JSON.stringify(wide)}`);
          if (!shots) continue;
          // The whole tab in one picture.
          const full = await p.evaluate(() => document.documentElement.scrollHeight);
          await p.resize(width, Math.min(full, 6000), width < 600);
          await new Promise(r => setTimeout(r, 150));
          writeFileSync(join(shots, [name, lang, width, dark ? 'dark' : 'light'].join('-') + '.png'), await p.screenshot());
        }
      };
      // What the tab shows next, as the page's own timer would bring it.
      const change = async f => {
        await p.evaluate(f);
        await p.click('#tab-policy');
        await p.click('#tab-security');
      };

      // ----- Overview: nobody has signed in to the work console yet, and it is the next thing to do. -----
      await p.waitFor(() => document.querySelector('#home-todo #home-open-console'), null, { what: 'sign-in to-do' });
      assert.match(await text('#home-todo'), L(/한 번 로그인하세요[\s\S]*할 일/, /Sign in to the work console once[\s\S]*To do/));
      assert.equal(await p.evaluate(() => document.querySelectorAll('.console-card').length), 1, 'one way to the console, never two');
      assert.equal(await p.evaluate(() => !!(document.querySelector('#home-todo').compareDocumentPosition(document.querySelector('.tiles')) & Node.DOCUMENT_POSITION_FOLLOWING)), true, 'above the tiles');
      await seeAll('home-first');

      // ----- Security and devices with nothing waiting. -----
      await p.click('#tab-security');
      await p.waitFor(() => document.querySelector('#sec-emergency'), null, { what: 'snapshot' });
      const order = () => p.evaluate(() => [...document.querySelectorAll('#m-body h2')].map(h => h.innerText.trim()));
      assert.deepEqual(await order(), [L('새로 들어오는 것은 번호를 확인하고 허용합니다', 'Everything new is let in by its number'),
        L('등록한 브라우저와 패스키', 'Registered browsers and passkeys'), L('마스터 비밀번호', 'Master password'), L('비상 조치', 'Emergency')]);
      assert.equal(await p.evaluate(() => !!document.querySelector('[data-key="sec-passkey-confirm"]')), false, 'no passkey, nothing to turn on');
      assert.equal((await text('#m-body')).includes('dot1'), false, 'the Dots are listed in their own tab only');
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#sec-emergency button')].map(b => b.dataset.key)), ['sec-logout', 'sec-lock', 'sec-revoke-all']);
      await seeAll('security-quiet');

      // ----- A browser and a Dot wait. The typed password stays while the rest is drawn anew. -----
      await p.evaluate(() => { document.querySelector('#sec-pw').value = 'typed so far'; });
      await p.evaluate(() => {
        Object.assign(window.__sec, {accept: {left: 200000, requests: [{id: 'd1', code: '706154', app: 'ChatGPT', verified: true, to: 'https://chatgpt.com'}]},
          requests: [{id: 'q1', name: 'iPhone Safari', code: '482913', createdAt: Date.now(), expiresAt: Date.now() + 280000}]});
      });
      await p.waitFor(() => document.querySelector('#sec-dots'), null, { what: 'drawn by the page’s own timer', timeout: 12000 });
      assert.equal(await p.evaluate(() => document.querySelector('#sec-pw').value), 'typed so far');
      assert.equal((await order())[0], L('허용을 기다리는 것 2건', 'Waiting to be let in: 2'));
      assert.match(await text('#sec-waiting'), /706 154[\s\S]*482 913/);
      assert.equal(await text('#tab-security .tab-badge'), '2');
      assert.match(await p.evaluate(() => document.querySelector('#tab-security').getAttribute('aria-label')), L(/허용 대기 2건/, /2 waiting to be let in/));
      await seeAll('security-waiting');
      // The Overview names them too.
      await p.click('#tab-home');
      assert.match(await text('#home-waiting'), L(/허용을 기다리는 것 2건/, /Waiting to be let in: 2/));
      await seeAll('home-waiting');
      await p.click('#home-waiting-open');
      await p.waitFor(() => document.querySelector('[data-key="ra-q1"]'), null, { what: 'back in Security and devices' });
      // With the permission of this PC in mind: what the chosen access means here.
      for (const [access, says] of [['work', L(/‘전체 액세스’인 동안 이 브라우저에서는 .*맡길 수 없습니다/, /‘Full access’, this browser cannot give work/)], ['read', /^$/], ['approve', L(/^이 PC 권한은 ‘전체 액세스’입니다/, /^This PC’s permission is ‘Full access’/)]]) {
        await p.click(`[data-key="rp-q1-${access}"]`);
        assert.match((await text('#impact-q1')).trim(), says, access);
      }
      // What it may do is what was sent: another choice cannot be made any more.
      await p.evaluate(() => { window.__gate = Promise.withResolvers(); });
      await p.click('[data-key="ra-q1"]');
      await p.waitFor(() => window.__sent.at(-1).action === 'approve');
      await p.evaluate(() => document.querySelector('.sec-req .mode-card:not(:has(:checked))').scrollIntoView({ block: 'center' }));
      await press(p, '.sec-req .mode-card:not(:has(:checked))');
      assert.equal(await p.evaluate(() => document.querySelector('.sec-req input:checked').value), await p.evaluate(() => window.__sent.at(-1).access), 'the access that is being given');
      await p.evaluate(() => { window.__gate.resolve(); window.__gate = null; });
      await p.waitFor(() => document.querySelector('[data-key="dv-q1"]'), null, { what: 'browser allowed' });
      // The Dot is allowed in ‘New connection’, where it also gets its name.
      await p.click('[data-key="dc-d1"]');
      await p.waitFor(() => document.querySelector('#dot-connect')?.open && document.querySelector('#tab-dots').getAttribute('aria-selected') === 'true', null, { what: 'New connection' });
      await p.click('[data-con="close"], #dot-connect .icon');
      await p.waitFor(() => !document.querySelector('dialog[open]'), null, { what: 'closed' });

      // ----- With a passkey the check can be turned on; locked, the way back stands first. -----
      await change(() => { window.__sec.accept.requests = []; window.__sec.passkeys = [{id: 'k1', name: 'Phone'}]; window.__sec.events = [{at: Date.now(), action: 'approve', name: 'iPhone Safari'}]; });
      await p.waitFor(() => document.querySelector('[data-key="sec-passkey-confirm"]'), null, { what: 'passkey check' });
      await seeAll('security-registered');
      await p.click('[data-key="sec-passkey-confirm"]');
      await p.waitFor(() => window.__sent.at(-1).action === 'require-passkey' && !document.querySelector('[aria-busy="true"]'), null, { what: 'passkey check on' });
      await p.click('[data-key="sec-lock"]');
      await p.waitFor(() => document.querySelector('#confirm')?.open);
      await p.click('#confirm-ok');
      await p.waitFor(() => document.querySelector('[data-key="sec-unlock"]'), null, { what: 'locked' });
      assert.equal((await order())[0], L('원격 접속이 잠겨 있습니다', 'Remote access is locked'));
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#sec-emergency button')].map(b => b.dataset.key)), ['sec-revoke-all']);
      await p.click('[data-key="sec-unlock"]');
      await p.waitFor(() => !document.querySelector('[data-key="sec-unlock"]'), null, { what: 'unlocked' });

      // ----- A made password was copied; once it is edited it is another one, and the note goes. -----
      const written = sel => p.evaluate(s => document.querySelector(s).textContent, sel);
      await p.click('#sec-pw-make');
      await p.waitFor(() => document.querySelector('#sec-pw-made').textContent, null, { what: 'the note on the made password' });
      await p.type('#sec-pw', 'another long password');
      assert.equal(await written('#sec-pw-made'), '', 'the copied password is not the one in the field');

      // ----- While a new password is being set the owner goes on in another tab: they stay there, with what they write. -----
      await p.type('#sec-pw2', 'another long password');
      await p.evaluate(() => { window.__gate = Promise.withResolvers(); });
      await p.click('#m-body form .danger');
      await p.waitFor(() => document.querySelector('#confirm')?.open);
      await p.click('#confirm-ok');
      await p.waitFor(() => window.__sent.at(-1).action === 'recover');
      // The one that is being set stands still, so that no other one is taken for it.
      await p.evaluate(() => document.querySelector('#sec-pw').scrollIntoView({ block: 'center' }));
      await press(p, '#sec-pw');
      await p.send('Input.insertText', { text: ' and more' });
      await press(p, '#sec-pw-make');
      assert.deepEqual(await p.evaluate(() => ['#sec-pw', '#sec-pw2'].map(s => document.querySelector(s).value)), ['another long password', 'another long password']);
      await p.click('#tab-roots');
      await p.evaluate(() => { document.querySelector('#root-manual').closest('details').open = true; });
      await p.type('#root-manual', 'D:\\Half');
      await p.evaluate(() => window.__gate.resolve());
      await p.waitFor(() => document.querySelector('#working').hidden && document.querySelector('#toast').textContent, null, { what: 'the new password' });
      assert.deepEqual(await p.evaluate(() => [document.querySelector('#tab-roots').getAttribute('aria-selected'), document.querySelector('#root-manual')?.value]), ['true', 'D:\\Half']);
      await p.click('#tab-security');
      assert.equal(await p.evaluate(() => document.querySelector('#sec-pw').value), '', 'a password that was sent is not kept');

      // ----- Overview with a registered browser: the console stands below the tiles, and nothing is left to do. -----
      await p.click('#tab-home');
      assert.deepEqual(await p.evaluate(() => [document.querySelector('#home-todo').hidden, document.querySelector('#home-console').hidden, document.querySelectorAll('.console-card').length]), [true, false, 1]);
      await seeAll('home-ready');

      // ----- No master password yet: the button on the Overview leads straight to its field, unless the owner has gone on meanwhile. -----
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__status.ownerPending = true; window.__gate = Promise.withResolvers();' });
      for (const [goesOn, want] of [[false, 'sec-pw'], [true, 'm-console']]) {
        await p.goto('about:blank');
        await p.goto(service.link('home'));
        await p.waitFor(() => document.querySelector('#owner-go'), null, { what: 'the way to the password' });
        // What the tab shows is known already, as a rule; otherwise it comes a moment later.
        if (!goesOn) {
          assert.ok((await p.evaluate(() => document.querySelector('#sec-tile').innerText)).includes(L('읽는 중…', 'Reading…')));
          await p.evaluate(() => window.__gate.resolve());
          await p.waitFor(t => document.querySelector('#sec-tile').innerText.includes(t), L('등록한 브라우저 0대', '0 registered browsers'), { what: 'the snapshot' });
        }
        await p.click('#owner-go');
        if (goesOn) await p.evaluate(() => { document.querySelector('#m-console').focus(); window.__gate.resolve(); });
        await p.waitFor(() => document.querySelector('#sec-pw')?.offsetWidth && document.querySelector('#sec-emergency'), null, { what: 'the field' });
        await p.evaluate(() => new Promise(done => setTimeout(done, 50)));
        assert.equal(await p.evaluate(() => document.activeElement.id), want, 'where the owner is');
      }
      assert.deepEqual(p.errors, []);
      console.log(`ok ${lang}: overview to-dos, order of Security and devices, browser and Dot waiting, passkey check, lock, the way to the first master password`);
    } finally {
      await p.close();
      await service.stop();
    }
  }
} finally {
  await browser.close();
  try { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
