// A script or style of the page that does not arrive once: the page comes up all the same. One that never arrives: it says so.
//   node test/page-start-browser.mjs
// The real settings Host on an empty data folder, in a browser with a fresh profile. The Work Console has the same file (console-assets-test.mjs).
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findBrowser, launchBrowser, openPage} from './console-browser.mjs';

const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const root = mkdtempSync(join(tmpdir(), 'madang-page-start-'));
Object.assign(process.env, {HOME: root, USERPROFILE: root, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'), MADANG_HOST_HOME: root});
const {listen} = await import('../host/main.mjs');
const host = await listen(root, () => {}, {ilsonApp: async () => ({found: false})});
const browser = await launchBrowser(executable);

// lose: how many times the file is lost before it comes. Every page has its own profile, so its own count and no saved key.
async function open(file, lose) {
  const p = await openPage(browser.cdp);
  let asked = 0;
  browser.cdp.on(m => {
    if (m.sessionId !== p.sessionId || m.method !== 'Fetch.requestPaused') return;
    const lost = asked++ < lose;
    p.send(lost ? 'Fetch.failRequest' : 'Fetch.continueRequest', {requestId: m.params.requestId, ...(lost && {errorReason: 'ConnectionReset'})}).catch(() => {});
  });
  await p.send('Fetch.enable', {patterns: [{urlPattern: '*' + file}]});
  await p.send('Page.navigate', {url: host.link('home')});
  return {p, asked: () => asked};
}
const up = () => !document.querySelector('#wizard')?.hidden && !!document.querySelector('#pc-name') && window.madangWords && getComputedStyle(document.querySelector('#boot')).display === 'none';
try {
  await Promise.all(['/language.js', '/errors.js', '/local.js', '/shell.js', '/core/dom.js', '/tabs/home.js', '/setup.css'].map(async file => {
    const {p, asked} = await open(file, 1);
    await p.waitFor(up, null, {what: 'the page after ' + file + ' was lost once'});
    assert.equal(asked(), 2, file);
    // The count starts anew, so a later loss has all its tries again.
    await p.waitFor(() => sessionStorage.getItem('madang.start') === '0', null, {what: 'the count to be cleared'});
    await p.close();
  }));
  console.log('PASS a file lost once: the page is loaded again and the one-time link still opens it');
  const {p, asked} = await open('/core/dom.js', 4);
  await p.waitFor(() => document.querySelector('[role=alert].noscript button'), null, {what: 'the notice'});
  assert.equal(asked(), 4);
  const text = await p.evaluate(() => document.body.innerText);
  assert.match(text, /화면을 다 불러오지 못했습니다[\s\S]*did not load completely[\s\S]*다시 시도/);
  await p.click('[role=alert].noscript button');
  await p.waitFor(up, null, {what: 'the page after Try again'});
  console.log('PASS a file lost four times: the page says so, and Try again opens it');
} finally {
  await browser.close();
  await host.stop();
  rmSync(root, {recursive: true, force: true, maxRetries: 20, retryDelay: 200});
}
process.exit(0);
