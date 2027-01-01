// The Permissions tab in the real management UI, with a disposable offline Host and profile: the one permission of this PC, its effects, the
// question before full access, and what the Workspaces tab says with it. Never saves to a real PC: 'save' is answered in the page
// (host-execution-setting-test covers the Host's side).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launchBrowser, openPage } from './console-browser.mjs';

const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const browser = await launchBrowser(executable);
const root = mkdtempSync(join(tmpdir(), 'madang-exec-ui-'));
const mocks = `
  const real = window.fetch.bind(window);
  window.__saves = []; let saved = {};
  window.fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/local/save')) {
      const {permission, autoStart} = JSON.parse(init.body);
      window.__saves.push({permission, autoStart});
      if (window.__refuse) return Response.json({error: '실행 중인 작업이 끝난 뒤 설정을 저장하세요.'}, {status: 409});
      saved = {permission, autoStart};
      window.__silent = window.__thenSilent;
      return Response.json({ok: true});
    }
    if (window.__silent && u.endsWith('/local/status')) return Response.json({error: 'away'}, {status: 503});
    const r = await real(url, init);
    return u.endsWith('/local/status') && r.ok ? Response.json({...await r.json(), ...saved}) : r;
  };`;
try {
  Object.assign(process.env, { HOME:root, USERPROFILE:root, APPDATA:join(root,'roaming'), LOCALAPPDATA:join(root,'local'), MADANG_HOST_HOME:root });
  const target = resolve(process.argv[2] || join(import.meta.dirname,'..'));
  const { listen } = await import(pathToFileURL(join(target, 'host/main.mjs')));
  for (const lang of process.argv[3] ? [process.argv[3]] : ['ko','en']) {
    const ko = lang === 'ko', drive = parse(root).root;
    const dir = mkdtempSync(join(root, lang)), file = join(dir, 'host.json');
    writeFileSync(join(dir,'language.json'), JSON.stringify(lang));
    writeFileSync(file, JSON.stringify({origin:'https://127.0.0.1:1', hostId:'offline', name:'Fixture', providers:[], roots:[drive],
      permission:'develop', pcWorkspace:false, discoverGit:false, userProviders:true}));
    // Ilson is on the one PC and not on the other.
    const host = await listen(dir, () => {}, {ilsonApp: async () => ({found: !ko})});
    const p = await openPage(browser.cdp);
    const text = s => p.evaluate(s => document.querySelector(s)?.innerText || '', s);
    const saves = () => p.evaluate(() => window.__saves);
    // [chosen, in force as the page says, waits to be saved as the page says]
    const shown = () => p.evaluate(() => [document.querySelector('#permission input:checked').value,
      ...['.badge:not(.mode-waits)', '.mode-waits'].map(s => [...document.querySelectorAll('#permission ' + s)].filter(b => b.offsetWidth).map(b => b.closest('.mode-card').dataset.mode).join())]);
    const idle = () => p.waitFor(() => document.querySelector('#working').hidden && !document.querySelector('dialog[open]'));
    const stray = () => p.evaluate(() => /\b(false|null|undefined)\b/.test(document.querySelector('#m-body').innerText));
    const open = section => p.goto('about:blank').then(() => p.goto(host.link(section))).then(() => p.waitFor(() => document.querySelector('#permission') && document.querySelector('#tab-policy').getAttribute('aria-selected') === 'true'));
    try {
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: mocks });
      await open('policy');
      await open('permissions');

      // One choice and nothing else to set, each step with its effect in plain view, and where the permission of a Dot is set.
      const title = ko ? '이 PC 설정' : 'This PC settings';
      assert.ok(await p.evaluate(t => document.title.startsWith(t) && document.querySelector('#m-screen').textContent.trim() === t, title));
      assert.deepEqual(await p.evaluate(() => [[...document.querySelectorAll('#m-body :is(input, select, textarea)')].map(i => i.value), [...document.querySelectorAll('.mode-group')].map(g => [...g.querySelectorAll('input')].map(i => i.value))]),
        [['read','ask-read','ask-write','develop','full','agent','access'], [['ask-read','ask-write','develop','full'], ['agent','access']]]);
      assert.deepEqual(await shown(), ['develop', 'develop', '']);
      assert.match(await text('#m-panel'), ko ? /이 PC의 모든 프로젝트와 방에 똑같이 적용됩니다/ : /holds for all projects and rooms of this PC/);
      assert.match(await text('#permission-dot'), ko ? /Dot이 이 PC에서 해도 되는 일은 일손에서/ : /What a Dot may do on this PC is set in Ilson/);
      await p.waitFor(seen => document.querySelector('#permission-ilson').offsetWidth > 0 === seen, !ko, {what: 'the way to Ilson, where there is one'});
      // What a screen reader says: the name of the choice, who runs the work, and each step with its effect.
      const names = (await p.send('Accessibility.getFullAXTree')).nodes.filter(n => ['radio','group'].includes(n.role?.value)).map(n => n.name?.value || '');
      for (const re of ko ? [/^이 PC 권한 하나만 고릅니다\.$/, /^마당이 확인한 뒤 실행$/, /^에이전트가 직접 실행$/, /^읽기 전용 PC 에이전트는 읽기만/, /^중요 작업만 승인 지금 적용 중 파일은 바로 고치고/, /^전체 액세스 이 Windows 사용자로/]
        : [/^This PC’s permission Choose one\.$/, /^Madang checks, then runs$/, /^Agents run directly$/, /^Read only PC agents only read/, /^Approve key actions only In force now Edits right away/, /^Full access Anything your Windows user can do/])
        assert.ok(names.some(n => re.test(n)), `${re} in ${JSON.stringify(names)}`);

      // With the keyboard from step to step, over the groups. Choosing saves nothing and asks nothing, and waits with the edit of another tab.
      await p.click('#tab-server');
      await p.click('#opt-auto');
      await p.click('#tab-policy');
      await p.evaluate(() => document.querySelector('#permission-develop').focus());
      for (let i = 0; i < 3; i++) await p.key('ArrowDown');
      assert.equal(await p.evaluate(() => document.activeElement.value), 'access');
      assert.deepEqual(await shown(), ['access', 'develop', 'access']);
      assert.ok(await p.evaluate(() => ['policy','server'].every(t => !document.querySelector(`#tab-${t} .tab-dirty`).hidden) && document.querySelector('#m-save-text').textContent.includes('2')));
      await p.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 2});
      await p.waitFor(re => document.querySelector('#confirm[open]') && new RegExp(re).test(document.querySelector('#confirm-body').textContent), ko ? '모든 일을 승인 없이.*어느 폴더든' : 'without approval.*any folder');
      await p.key('Escape');
      await idle();
      assert.deepEqual([await saves(), await shown(), await p.evaluate(() => document.activeElement.id)], [[], ['access', 'develop', 'access'], 'permission-access'], 'full access needs the confirmation');
      await p.click('#m-save');
      await p.click('#confirm-ok');
      await p.waitFor(() => document.querySelector('#savebar').hidden);
      await idle();
      assert.deepEqual([await saves(), await shown()], [[{permission:'access', autoStart:true}], ['access', 'access', '']]);

      // In force, it is not asked about again. The Workspaces tab says what it means for the folders.
      await p.click('#tab-server');
      await p.click('#opt-auto');
      await p.click('#m-save');
      await p.waitFor(() => window.__saves.length === 2 && document.querySelector('#savebar').hidden);
      await idle();
      await p.click('#tab-roots');
      assert.match(await text('#roots-reach'), ko ? /어느 폴더든 열 수 있습니다\. 여기서 고르면 그 폴더가 바로 프로젝트가 됩니다\. 고르지 않고 연 폴더는 전체 액세스인 동안에만/ : /can open any folder\. Choosing one here just makes it a project right away\. A folder opened without being chosen here works only while/);
      assert.equal(await text('.root-name'), ko ? `${drive[0]} 드라이브` : `Drive ${drive[0]}`);
      assert.match(await text('#ws-general'), ko ? /‘프로젝트 없음’ 사용\s+폴더를 정하지 않고 시작합니다[\s\S]*별도의 빈 폴더/ : /Use ‘No project’\s+Starts without choosing a folder[\s\S]*separate, empty folder/);

      // While a task runs it is refused: the page says why, the choice waits and the old permission stays in force, also on the other tabs.
      await p.evaluate(() => { window.__refuse = true; });
      await p.click('#tab-policy');
      await p.click('[data-mode="read"]');
      await p.click('#m-save');
      await p.waitFor(() => window.__saves.length === 3 && document.querySelector('#working').hidden && document.querySelector('#m-msg').offsetWidth);
      assert.deepEqual(await shown(), ['read', 'access', 'read']);
      await p.evaluate(() => { document.querySelector('#permission-tools').open = true; });
      assert.equal(await stray(), false);
      for (const width of [1280, 390, 320]) {
        await p.resize(width, 850, width < 600);
        await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && ['#m-screen','#policy-panel','#permission','#permission-tools','#permission-dot'].every(s => {
          const el = document.querySelector(s);
          return el.offsetWidth && el.scrollWidth <= el.clientWidth + 1;
        })), `${lang} at ${width}`);
      }
      await p.resize(1280, 900, false);
      await p.click('#tab-roots');
      assert.match(await text('#roots-reach'), ko ? /어느 폴더든/ : /any folder\./);

      // Saved, but the status cannot be read right after it: the page keeps what was saved and does not go back to the old values.
      await p.evaluate(() => { window.__refuse = false; window.__thenSilent = true; });
      await p.click('#m-save');
      await p.waitFor(() => window.__saves.length === 4 && document.querySelector('#savebar').hidden && document.querySelector('#working').hidden, null, {what: 'the save without a status'});
      assert.match(await text('#roots-reach'), ko ? /여기서 고른 폴더와 그 안만 열 수 있습니다\. 다른 폴더는 이 PC 권한이 ‘전체 액세스’일 때만/ : /only the folders chosen here[\s\S]*only while this PC has ‘Full access’/);
      await p.click('#tab-policy');
      assert.deepEqual(await shown(), ['read', 'read', '']);
      await p.evaluate(() => { window.__silent = window.__thenSilent = false; });
      await p.click('[data-mode="ask-read"]');
      await p.click('#m-revert');
      await p.click('#confirm-ok');
      await p.waitFor(() => document.querySelector('#savebar').hidden);
      assert.deepEqual(await shown(), ['read', 'read', ''], 'and it is what Revert goes back to');

      await p.click('#tab-providers');
      await p.waitFor(() => document.querySelector('#pv-detect') && !document.querySelector('#opt-user'));
      assert.ok(await p.evaluate(() => document.querySelector('#savebar').hidden), 'a saved userProviders value never shows as an unsaved change');
      assert.equal(JSON.parse(readFileSync(file)).permission, 'develop');
      assert.deepEqual(p.errors, []);
      console.log('PASS', lang, 'one permission with its effects, keyboard and names, the question before full access, a refusal, workspaces, 320–1280px');
    } finally { await p.close(); await host.stop(); }
  }
} finally {
  await browser.close();
  rmSync(root, { recursive:true, force:true, maxRetries:5 });
}
