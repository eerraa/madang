// Opt-in Edge/Chrome check. Run with Node 24 and optionally pass the extracted Windows folder.
// The host is offline. The browser gets a fake clipboard to avoid touching the user's clipboard.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launchBrowser, openPage } from './console-browser.mjs';

const source = resolve(import.meta.dirname, '..');
const target = resolve(process.argv[2] || source);
const bundled = JSON.parse(readFileSync(join(source, 'host/instructions.json'), 'utf8'));
// One shared Dot text and the subscription request. Nothing else is copied (the Duet Purposes are retired).
const KEYS = ['dot/START.md', 'dot/SUBSCRIBE.md'];
assert.deepEqual(Object.keys(bundled).sort(), [...KEYS].sort(), 'host/instructions.json holds only the two Dot texts');
const expected = Object.fromEntries(KEYS.map(k => [k, bundled[k]]));
for (const k of KEYS) assert.equal(typeof expected[k], 'string', k);
const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const browser = await launchBrowser(executable);
const base = mkdtempSync(join(tmpdir(), 'madang-instructions-'));
try {
  Object.assign(process.env, { HOME: base, USERPROFILE: base, APPDATA: join(base, 'roaming'),
    LOCALAPPDATA: join(base, 'local'), MADANG_HOST_HOME: base });
  const { listen } = await import(pathToFileURL(join(target, 'host/main.mjs')));
  // Madang 0.5: the opener is on the Overview and in the Dot tab of a server a Dot can reach; This PC agents and the wizard's agent step have none.
  for (const [lang, section] of [['ko', 'home'], ['en', 'dots'], ['ko', 'wizard']]) {
    const home = join(base, section);
    mkdirSync(home);
    writeFileSync(join(home, 'language.json'), JSON.stringify(lang));
    // No valid device or providers. No runtime can start or claim work.
    const wizard = section === 'wizard';
    const state = wizard
      ? { v: 1, step: 2, furthest: 2, serverKind: 'pair', pairApproved: true, origin: 'http://localhost:54554' }
      : { origin: 'https://fixture.invalid', hostId: 'offline', name: 'Fixture', providers: [], roots: [] };
    writeFileSync(join(home, wizard ? 'draft.json' : 'host.json'), JSON.stringify(state));
    const service = await listen(home, () => {}, {ilsonApp: async () => ({found: false})});
    const p = await openPage(browser.cdp);
    try {
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        window.copies = [];
        Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text=>{
          if (window.blockCopy) throw new Error('denied');
          window.copies.push(text);
        }}});
        document.execCommand=()=>false;
      ` });
      const dots = section === 'dots';
      const url = service.link(wizard || dots ? 'providers' : section);
      await p.goto(url);
      const opener = dots ? '#dots-panel [data-open-instructions]' : '[data-open-instructions]';
      if (wizard || dots) {
        // No Dot hub and no copy shortcut among the agents.
        await p.waitFor(() => document.querySelector('.add-group button')?.offsetWidth, null, {what: section + ' agents'});
        assert(await p.evaluate(() => !document.querySelector('#dot-hub') && !document.querySelector('[data-open-instructions]')), 'no Dot hub among the agents');
        assert.equal(await p.evaluate(() => !!document.querySelector('#dot-pointer #dot-jump')), dots, 'the Dot pointer only in settings');
      }
      if (dots) {
        await p.click('.add-group button');
        await p.waitFor(() => !document.querySelector('#savebar').hidden, null, {what:'unsaved agent'});
        await p.click('#dot-jump');
        await p.waitFor(() => document.querySelector('#tab-dots')?.getAttribute('aria-selected') === 'true', null, {what: 'Dot tab'});
      }
      if (!wizard) await p.waitFor(sel => document.querySelector(sel)?.offsetWidth, opener, {what: section + ' shortcut'});
      assert.equal(await p.evaluate(() => document.documentElement.lang), lang);
      const loads = () => p.requests.filter(url => url.endsWith('/local/instructions')).length;
      assert.equal(loads(), 0);
      if (wizard) {
        assert.equal(loads(), 0);
        assert.deepEqual(p.errors, []);
        console.log('PASS', section, lang, 'no Dot hub or copy shortcut on the agent step');
        continue;
      }
      await p.click(opener);
      await p.waitFor(() => !!document.querySelector('[data-copy="dot/START.md"]')?.offsetWidth);
      await p.evaluate(() => Promise.all(document.querySelector('#instructions').getAnimations().map(a => a.finished)));
      for (const modifier of ['ctrlKey','metaKey']) {
        assert(await p.evaluate(key => !document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
          {key:'s', [key]:true, bubbles:true, cancelable:true})), modifier), 'suppress save while copying');
      }
      assert.equal(loads(), 1);
      assert.equal(await p.evaluate(() => window.copies.length), 0);
      // Guide-free copy: no guide file, worker ID, role guide, Duet or upgrade notice.
      const ko = lang === 'ko';
      await p.evaluate(() => document.querySelectorAll('#instructions details').forEach(d => d.open = true));
      const dialogText = await p.evaluate(() => document.querySelector('#instructions .ins-body').innerText);
      assert(!/GUIDE\.md|worker ID|작업자 ID|Duet|duet\/|ilson-dev|역할 적용|Apply role|검토 전용|Review-only|셸 Dot|Shell Dot/.test(dialogText), 'no guide, role or Duet text');
      assert(!/0\.3|업데이트했다면|Updating from/.test(dialogText), 'no upgrade notice text');
      for (const re of ko
        ? [/모든 ChatGPT Dot에 같은 Dot 공통 지침 하나만 넣습니다/, /모든 Dot이 이 본문 하나를 씁니다/]
        : [/Every ChatGPT Dot gets the same one text, the shared Dot instructions/, /Every Dot uses this one text/])
        assert.match(dialogText, re);
      // One shared text: the named card, its own copy button, and no per-role copies.
      assert.equal(await p.evaluate(() => document.querySelector('#ins-shared-h')?.innerText), ko ? 'Dot 공통 지침' : 'Shared Dot instructions');
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#instructions [data-copy]')].map(b => b.dataset.copy)), KEYS);
      assert.match(await p.evaluate(() => document.querySelector('[data-copy="dot/START.md"]').innerText), ko ? /공통 지침 복사/ : /Copy shared instructions/);
      assert(!/START-ilson|START-cloud/.test(await p.evaluate(() => document.querySelector('#instructions').innerText)), 'no retired copies');
      // No upgrade notice or update steps in the dialog; the folds stay open for the narrow-screen checks below.
      assert(await p.evaluate(() => !document.querySelector('#ins-upgrade') && !document.querySelector('.ins-update')), 'no upgrade notice');
      for (const width of [1280, 320, 390]) {
        await p.resize(width, 820, width < 600);
        const size = await p.evaluate(() => {
          const el = document.querySelector('[data-copy]').closest('dialog,[role=dialog]');
          return [document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth];
        });
        assert(size.every(n => n <= 1), section + ' overflow at ' + width + ': ' + size);
        if (process.env.MADANG_CHECK_IMAGES)
          writeFileSync(join(process.env.MADANG_CHECK_IMAGES, section + width + '.png'), await p.screenshot());
      }
      for (const [path, text] of Object.entries(expected)) {
        const sel = '[data-copy="' + path + '"]';
        await p.evaluate(s => {
          for(let node = document.querySelector(s); node; node = node.parentElement)
            if (node.tagName === 'DETAILS') node.open = true;
        }, sel);
        const count = await p.evaluate(() => window.copies.length);
        await p.click(sel);
        await p.waitFor(n => window.copies.length > n, count, {what: 'copy ' + path});
        assert.equal(await p.evaluate(() => window.copies.at(-1)), text);
      }
      assert.equal(await p.evaluate(() => window.copies.length), KEYS.length);
      await p.evaluate(() => window.blockCopy = true);
      await p.click('[data-copy="dot/START.md"]');
      await p.waitFor(() => document.activeElement?.tagName === 'TEXTAREA', null, {what:'select on blocked clipboard'});
      assert.equal(await p.evaluate(() => {
        const a = document.activeElement;
        return a.value.slice(a.selectionStart, a.selectionEnd);
      }), expected['dot/START.md']);
      await p.key('Escape');
      await p.waitFor(sel => document.activeElement?.matches(sel), opener, {what: 'restore focus'});
      if (dots) assert(await p.evaluate(() => !document.querySelector('#savebar').hidden), 'the unsaved agent is kept');
      assert(!p.requests.some(r => r.endsWith('/local/save')));
      assert.equal(loads(), 1);
      assert.deepEqual(p.errors, []);
      assert(!p.requests.some(r => !r.startsWith(new URL(url).origin + '/') && !/^(about:|data:)/.test(r)));
      console.log('PASS', section, lang, 'two exact copies with one shared Dot text, no upgrade notice, narrow screens, clipboard denied, focus restored');
    } finally {
      await p.close();
      await service.stop();
    }
  }
} finally {
  await browser.close();
  // Windows may still be releasing the temporary browser and Host files.
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
