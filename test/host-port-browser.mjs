// Real settings API and browser, isolated homes, no agents. The management port lives in Connection and startup, not on the Overview.
// A real local server is the one whose port another program takes. PORT_SHOTS=<folder> also writes pictures of that part.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launchBrowser, looking, openPage } from './console-browser.mjs';

const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const browser = await launchBrowser(executable);
const root = mkdtempSync(join(tmpdir(), 'madang-port-ui-'));
const busy = createServer().listen(0, '127.0.0.1');
try {
  await once(busy, 'listening');
  const used = busy.address().port;
  Object.assign(process.env, { HOME:root, USERPROFILE:root, APPDATA:join(root,'roaming'), LOCALAPPDATA:join(root,'local'), MADANG_HOST_HOME:root });
  const target = resolve(process.argv[2] || join(import.meta.dirname,'..'));
  const { listen } = await import(pathToFileURL(join(target, 'host/main.mjs')));
  for (const lang of ['ko','en']) {
    const dir = mkdtempSync(join(root, lang));
    const file = join(dir, 'settings-port.json');
    writeFileSync(join(dir,'language.json'), JSON.stringify(lang));
    writeFileSync(join(dir,'host.json'), JSON.stringify({origin:'https://127.0.0.1:1', hostId:'offline', name:'Fixture', providers:[],roots:[]}));
    writeFileSync(file, JSON.stringify(used));
    const host = await listen(dir, () => {}, {ilsonApp: async () => ({found: false})});
    const p = await openPage(browser.cdp), q = await openPage(browser.cdp, { shareWith: p });
    try {
      const look = await looking(p), home = host.link('home');
      const active = new URL(home).port;
      assert.notEqual(Number(active), used);
      // The Overview no longer carries a port editor.
      await p.goto(home);
      await p.waitFor(() => document.querySelector('#tab-home')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('#tab-server'));
      assert.equal(await p.evaluate(() => !!document.querySelector('#port-card')), false, 'no port card on the Overview');
      await p.click('#tab-server');
      await p.waitFor(n => document.querySelector('#port-active')?.innerText === n, active);
      await p.click('#port-card > summary');
      await p.waitFor(() => document.querySelector('#port-input')?.offsetWidth);
      assert.equal(await p.evaluate(() => document.querySelector('#port-input').value), String(used));
      assert.ok(await p.evaluate(() => !!document.querySelector('#port-fallback')?.offsetWidth));
      assert.match(await p.evaluate(() => document.querySelector('#port-private').innerText), lang === 'ko' ? /공개하지 마세요/ : /Do not make this port public/);
      await p.type('#port-input', '6000');
      await p.key('Enter');
      await p.waitFor(() => document.querySelector('#port-msg')?.dataset.tone === 'bad');
      assert.equal(await p.evaluate(() => /[가-힣]/.test(document.querySelector('#port-msg').innerText)), lang === 'ko');
      await p.click('#port-default');
      assert.deepEqual(await p.evaluate(() => [document.querySelector('#port-msg').textContent, document.querySelector('#port-input').hasAttribute('aria-invalid')]), ['', false]);
      await p.type('#port-input','24025');
      await p.click('#port-save');
      await p.waitFor(() => document.querySelector('#port-pending')?.innerText.includes('24025'));
      assert.equal(JSON.parse(readFileSync(file)), 24025);
      for (const width of [1280, 390, 320]) {
        await p.resize(width, 850, width < 600);
        await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.querySelector('#port-card').scrollWidth <= document.querySelector('#port-card').clientWidth + 1), lang + ' ' + width);
      }
      const said = () => p.evaluate(() => document.querySelector('#port-msg').textContent);
      assert.match(await said(), lang === 'ko' ? /저장했습니다/ : /Saved/);
      await p.type('#port-input', '25000');
      assert.equal(await said(), '', 'what is in the field now is not saved');
      await p.click('#port-default');
      assert.equal(await p.evaluate(() => document.querySelector('#port-input').value), '24024');
      assert.equal(JSON.parse(readFileSync(file)), 24025);
      await p.key('Enter');
      await p.waitFor(() => document.querySelector('#port-msg')?.dataset.tone === 'ok' && document.querySelector('#port-pending')?.innerText.includes('24024'));
      assert.equal(JSON.parse(readFileSync(file)), 24024);
      assert.equal(await p.evaluate(() => document.querySelector('#port-active').innerText), active);
      // Saved in another window: this one shows it at its next look, and what is being typed here stays as it is.
      const elsewhere = async n => {
        await q.send('Page.bringToFront');
        await q.type('#port-input', n);
        await q.key('Enter');
        await q.waitFor(n => document.querySelector('#port-pending')?.innerText.includes(n), n);
        await p.send('Page.bringToFront');
        await look();
      };
      const now = async () => [...await p.evaluate(() => [document.querySelector('#port-input').value, document.querySelector('#port-pending')?.innerText.match(/\d+/)[0]]), await said()];
      await q.goto(host.link('server'));
      await q.click('#port-card > summary');
      await q.waitFor(() => document.querySelector('#port-input')?.offsetWidth);
      await elsewhere('24026');
      assert.deepEqual(await now(), ['24026', '24026', ''], 'the port saved in the other window, and no word of an earlier save');
      await p.type('#port-input', '2500');
      await p.evaluate(() => document.querySelector('#port-input').setSelectionRange(2, 2));
      await elsewhere('24027');
      assert.deepEqual([await now(), await p.evaluate(() => [document.activeElement.id, document.activeElement.selectionStart])], [['2500', '24027', ''], ['port-input', 2]]);
      // Left and opened again, the tab has the same to show.
      await p.click('#tab-roots');
      await p.click('#tab-server');
      assert.deepEqual(await now(), ['2500', '24027', '']);
      // Whoever has gone on to another field while a port is being saved is left there, with the caret where it was.
      await p.evaluate(() => {
        const real = window.fetch;
        window.fetch = async (url, init) => {
          const answer = await real(url, init);
          if (String(url).endsWith('/local/settings-port')) await new Promise(go => { window.__go = go; });
          return answer;
        };
      });
      await p.type('#port-input', '24028');
      await p.key('Enter');
      await p.waitFor(() => !!window.__go);
      await p.type('#pc-name', 'Desk');
      await p.evaluate(() => { document.querySelector('#pc-name').setSelectionRange(1, 3); window.__go(); });
      await p.waitFor(() => document.querySelector('#port-msg').dataset.tone === 'ok', null, { what: 'the port is saved' });
      await p.send('Input.insertText', { text: 'ar' });
      assert.deepEqual(await p.evaluate(() => [document.activeElement.id, document.querySelector('#pc-name').value, document.querySelector('#port-input').value]),
        ['pc-name', 'Dark', '24028'], 'what is typed next goes on in the name');
      assert.ok(!p.requests.some(u => u.endsWith('/local/save')));
      assert.deepEqual([...p.errors, ...q.errors], []);
      console.log('PASS', lang, 'fallback, port validation, save and reset, independent draft, another window, 320–1280px');
    } finally { await q.close(); await p.close(); await host.stop(); }
  }

  // What keeps this PC from working is said on the Overview, with the way out when there is one, and at the folder it is about.
  const { controller } = await import(pathToFileURL(join(target, 'host/control.mjs')));
  const dir = mkdtempSync(join(root, 'local-')), many = join(root, 'many'), gone = join(root, 'gone'), shots = process.env.PORT_SHOTS;
  process.env.MADANG_HOST_HOME = dir;
  for (let i = 0; i < 201; i++) mkdirSync(join(many, 'repo' + i, '.git'), { recursive: true });
  mkdirSync(gone);
  const setup = controller(dir), first = await setup.handle('local', {});
  await setup.handle('save', { origin: first.origin, name: 'PC', roots: [many, gone], providers: [], permission: 'read',
    pcWorkspace: true, discoverGit: true, autoStart: false });
  await setup.stop();
  rmSync(gone, { recursive: true });
  for (const lang of ['ko', 'en']) {
    writeFileSync(join(dir, 'language.json'), JSON.stringify(lang));
    const port = String(JSON.parse(readFileSync(join(dir, 'local/settings.json'), 'utf8')).port), other = createServer().listen(port, '127.0.0.1');
    await once(other, 'listening');
    const host = await listen(dir, () => {}, { ilsonApp: async () => ({ found: false }) }), p = await openPage(browser.cdp);
    const fits = async (name, at) => {
      for (const width of [1280, 390]) {
        await p.resize(width, 850, width < 600);
        await p.evaluate(at => { document.querySelector(at).scrollIntoView({ block: 'center' }); return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))); }, at);
        if (shots) { mkdirSync(shots, { recursive: true }); writeFileSync(join(shots, [name, lang, width].join('-') + '.png'), await p.screenshot()); }
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), [name, lang, width].join(' '));
      }
      await p.resize(1280, 850, false);
    };
    try {
      await p.goto(host.link('home'));
      // The page asks for the state again every 20 seconds; what is known by then is in it.
      await p.waitFor(port => document.querySelector('#home-problem')?.innerText.includes(port), port, { timeout: 40000 });
      await p.waitFor(() => document.querySelector('.check-summary').dataset.tone === 'bad' && !document.querySelector('#m-msg').textContent, null, { what: 'the reason said once' });
      assert.equal(await p.evaluate(() => /[가-힣]/.test(document.querySelector('#home-problem').innerText)), lang === 'ko');
      await fits('problem', '#home-problem');
      await p.click('#home-problem button');
      await p.waitFor(() => !document.querySelector('#working').offsetWidth && !document.querySelector('#home-problem'));
      const { origin } = JSON.parse(readFileSync(join(dir, 'host.json'), 'utf8'));
      assert.notEqual(new URL(origin).port, port);
      assert.equal(await p.evaluate(() => document.querySelector('#m-save').disabled || !document.querySelector('#m-save').offsetWidth), true, 'the new address is no unsaved change');
      await p.click('#tab-roots');
      await p.waitFor(() => document.querySelectorAll('.root-note').length === 2);
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.root-note')].map(n => !!n.textContent)), [false, true]);
      assert.match(await p.evaluate(() => document.querySelector('#roots-partial').offsetWidth && document.querySelector('#roots-partial').innerText), /200/);
      await fits('folders', '.roots');
      assert.deepEqual(p.errors, []);
      console.log('PASS', lang, 'a taken port of the local server is named and changed, a folder that is gone and a cut search are marked');
    } finally { other.close(); await p.close(); await host.stop(); }
  }
} finally {
  busy.close();
  await browser.close();
  rmSync(root, { recursive:true, force:true, maxRetries:5 });
}
