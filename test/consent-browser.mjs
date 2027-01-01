// Opt-in browser checks with a disposable Worker, client and loopback-only callback.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './server-fixture.mjs';
import { findBrowser, launchBrowser, openPage } from './console-browser.mjs';

const executable = findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const browser = await launchBrowser(executable);
const fresh = () => randomBytes(32).toString('base64url');
const shotDir = process.env.MADANG_CHECK_IMAGES;
const primary = 'button[name=decision][value=approve]';

async function exercise(labels, lang, theme) {
  const f = await fixture();
  const p = await openPage(browser.cdp, { width: 1280, height: 900, locale: lang });
  const shot = async suffix => {
    if (shotDir) writeFileSync(join(shotDir, `consent-${lang}-${labels.length}-${suffix}.png`), await p.screenshot());
  };
  try {
    f.initDisposable();
    const file = join(f.home, 'settings.json');
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...settings, DOT_LABELS: labels.join(',') }));
    await f.start({ test: true });
    const redirect_uri = f.base + '/';
    const res = await fetch(f.base + '/oauth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Example Client', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' }),
    });
    assert(res.ok);
    const { client_id } = await res.json();
    const query = new URLSearchParams({ client_id, redirect_uri, resource: f.base + '/mcp', scope: 'mail',
      state: fresh(), response_type: 'code', code_challenge: createHash('sha256').update(fresh()).digest('base64url'),
      code_challenge_method: 'S256' });
    await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await p.goto(f.base + '/authorize?' + query);
    await p.waitFor(sel => document.querySelector(sel)?.offsetWidth, primary);
    assert.equal(await p.evaluate(() => document.documentElement.lang), lang.slice(0, 2));
    assert(await p.evaluate(() => !document.querySelector('script') && !document.activeElement.matches('[name=passphrase]')));
    const current = async expected => {
      const { submitted, text } = await p.evaluate(sel => {
        const btn = document.querySelector(sel);
        return { submitted: new FormData(btn.form, btn).getAll('dot'), text: btn.innerText.trim() };
      }, primary);
      assert.deepEqual(submitted, [expected]);
      if (labels.length === 1) assert(text.includes(expected), 'the action names the one recipient');
    };
    const fits = async () => assert(await p.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth + 1 &&
      [...document.querySelectorAll('button, select, input[type=password]')].every(el =>
        el.getBoundingClientRect().right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1)
    ), 'controls fit the viewport and their text');
    await current(labels[0]);
    await fits();
    await shot('desktop');
    if (labels.length > 1) {
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('select[name=dot] option')].map(el => el.value)), labels);
      await p.evaluate(() => { document.querySelector('[name=dot]').value = [...document.querySelectorAll('[name=dot] option')].at(-1).value; });
      await current(labels.at(-1));
    }
    for (const width of [390, 320]) {
      await p.resize(width, 840, true);
      await fits();
      await p.evaluate(() => scrollTo(0, 0));
      await shot(width);
    }
    if (labels.length === 100) {
      await p.type('[name=passphrase]', 'deliberately-wrong');
      await p.click(primary);
      await p.waitFor(() => document.querySelector('[name=passphrase]')?.value === '');
      await current(labels.at(-1));
      await fits();
      await shot('retry');
    }
    await p.click('button[name=decision][value=deny]');
    await p.waitFor(() => location.pathname === '/' && new URLSearchParams(location.search).has('error'));
    assert.deepEqual(p.errors, []);
    assert.deepEqual([...new Set(p.requests.filter(url => !/^(about:|data:)/.test(url))
      .map(url => new URL(url).origin))], [f.base]);
    console.log('PASS', lang, theme, labels.length, 'labels, responsive consent, selection, decline');
  } finally {
    await p.close();
    await f.cleanup();
  }
}

try {
  await exercise(Array.from({ length: 100 }, (_, i) => i < 99 ? 'dot' + (i + 1) : 'dot'), 'ko-KR', 'dark');
  await exercise(['team'], 'en-US', 'light');
  await exercise(Array.from({ length: 16 }, (_, i) => String.fromCharCode(65 + i).repeat(64)), 'en-US', 'dark');
} finally {
  await browser.close();
}
