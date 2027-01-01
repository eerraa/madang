// The Console page and its scripts and styles: a browser keeps a file only under the hash of its text.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { read } from './console-source.mjs';

const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'madang-console-assets-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const bundle = await build({ entryPoints: [join(root, 'src', 'console-route.ts')], bundle: true, write: false,
  platform: 'neutral', format: 'esm', loader: { '.txt': 'text' }, logLevel: 'silent' });
writeFileSync(join(dir, 'route.mjs'), bundle.outputFiles[0].text);
const { consoleRoute } = await import(pathToFileURL(join(dir, 'route.mjs')));
const origin = 'https://mail.example.invalid';
const env = { MAILBOX: { idFromName: () => 'main', get: () => ({ consoleProofRequired: async () => true, fetch: async () => Response.json({ ok: true }, { headers: { 'Cache-Control': 'public' } }) }) } };
const get = path => consoleRoute(new Request(origin + path), env, origin);
const kept = 'public, max-age=31536000, immutable';

test('the page names every script and style by its text, and only those answers are kept', async () => {
  const response = await get('/console'), page = await response.text();
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(await (await get('/console/')).text(), page);
  const source = readFileSync(join(root, 'src/console/index.html.txt'), 'utf8');
  assert.equal(page.replaceAll(/\?v=[0-9a-f]{20}/g, ''), source);
  const names = [...page.matchAll(/(?:src|href)="(\/console\/[^"]+)"/g)].map(m => m[1]);
  assert.equal(names.length, [...source.matchAll(/(?:src|href)="\/console\//g)].length);
  assert.ok(names.length >= 18);
  // Whatever comes after it can be missed (test/page-start-browser.mjs).
  assert.match(names[0], /^\/console\/start\.js/);
  for (const name of names) {
    const [path, version] = name.split('?v='), answer = await get(name), text = await answer.text();
    assert.equal(answer.headers.get('Cache-Control'), kept, name);
    assert.equal(answer.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(answer.headers.get('Content-Security-Policy'), /script-src 'self'/);
    assert.equal(text, read(path.slice('/console/'.length) + '.txt'));
    assert.equal(version, createHash('sha256').update(text).digest('hex').slice(0, 20));
    // No version, or one of another deployment: usable, but never kept.
    for (const other of [path, path + '?v=' + '0'.repeat(20), name + '&x=1'])
      assert.equal((await get(other)).headers.get('Cache-Control'), 'no-store', other);
  }
});

// The door through which the page asks the server, with a server and a clock of this test. later: what the page has put off, by its delay.
function door(fetch, { proof = 'optional', indexedDB } = {}) {
  const window = { isSecureContext: true }, later = new Map();
  runInNewContext(read('device-proof.js.txt'), { window, document: { documentElement: { dataset: { deviceProof: proof } } }, location: new URL(origin), crypto, indexedDB, fetch,
    Request, Response, URL, AbortController, DOMException, TypeError, setTimeout: (run, ms) => { const id = {}; later.set(id, { run, ms }); return id; }, clearTimeout: id => later.delete(id) });
  return { ask: (path, init) => window.madangDeviceFetch(origin + '/console/api/' + path, init), later };
}
const waits = () => new Promise(done => setImmediate(done));

test('every request of the page goes through the one door', () => {
  const files = readdirSync(join(root, 'src/console'), { recursive: true }).filter(f => f.endsWith('.js.txt'));
  assert.deepEqual(files.filter(f => /(?<![\w.])fetch\(|XMLHttpRequest|sendBeacon/.test(readFileSync(join(root, 'src/console', f), 'utf8'))), ['device-proof.js.txt']);
});

test('no request waits for its answer for good: not for the server, not for the rest of an answer, not for the key of this browser', async () => {
  const silent = new Promise(() => {}), slow = () => Promise.resolve(new Response(new ReadableStream({ pull: () => silent })));
  for (const [what, server, options] of [['the server', () => silent], ['the rest of the answer', slow], ['the key', slow, { proof: 'required', indexedDB: { open: () => ({}) } }]])
    for (const init of [undefined, { method: 'POST', body: '{}' }]) {
      const { ask, later } = door(server, options), asked = ask('hosts', init);
      await waits();
      assert.deepEqual([...later.values()].map(x => x.ms), [20000], what);
      [...later.values()][0].run();
      await assert.rejects(asked, { name: 'AbortError' }, what);
    }
  // Whoever asked can give up as well, and an answer that came leaves nothing behind.
  const off = new AbortController(), { ask, later } = door((request) => new Promise((_, no) => request.signal.addEventListener('abort', () => no(request.signal.reason)))), asked = ask('hosts', { signal: off.signal });
  off.abort();
  await assert.rejects(asked, { name: 'AbortError' });
  await assert.rejects(ask('hosts', { signal: off.signal }), { name: 'AbortError' });
  assert.equal(later.size, 0);
});

// page.js: what decides which answer counts when several questions for the same thing are on their way, and it is changed meanwhile.
test('only the last question counts, and after a change only what was asked for since', async () => {
  const box = { window: {}, document: {}, AbortController, Intl };
  runInNewContext(read('page.js.txt') + '\nglobalThis.page = createPage();', box);
  const reads = box.page.lastOnly(), sent = [], answers = [];
  const question = off => new Promise((yes, no) => { sent.push(off.signal); answers.push({ yes, no }); });
  const first = reads.ask(question), last = reads.ask(question);
  assert.deepEqual(sent.map(s => s.aborted), [true, false]);
  answers[1].yes('new');
  answers[0].yes('old');
  assert.deepEqual([await first, await last, reads.waiting], [null, 'new', false]);
  // A change went through: the answer on its way is from before it, whether it comes or not, and is asked for again.
  for (const how of ['yes', 'no']) {
    const asked = reads.ask(question), before = answers.at(-1);
    reads.changed();
    assert.equal(sent.at(-1).aborted, true);
    before[how]('from before');
    await waits();
    answers.at(-1).yes('since');
    assert.equal(await asked, 'since');
  }
  assert.equal(sent.length, 6);
  // Nothing on its way: nothing to ask again. And what goes wrong afterwards is said to whoever asked.
  reads.changed();
  assert.equal(sent.length, 6);
  const asked = reads.ask(question);
  answers.at(-1).no(new Error('lost'));
  await assert.rejects(asked, /lost/);
});

test('CLI-only passwords do not need IndexedDB; an enrolled deployment still requires its key', async () => {
  for (const required of [false,true]) {
    const box = {idFromName:()=>'main', get:()=>({consoleProofRequired:async()=>required})};
    const page = await (await consoleRoute(new Request(origin+'/console'), {MAILBOX:box}, origin)).text();
    const mode = /data-device-proof="([^"]+)"/.exec(page)?.[1];
    let opens=0, sent=0;
    const {ask}=door(()=>{ sent++; return Response.json({ok:true}); },{proof:mode,indexedDB:{open(){opens++; throw Error('storage unavailable');}}});
    const login=ask('auth/password',{method:'POST',body:'{}'});
    if(required) await assert.rejects(login,/device_unavailable/); else assert.ok((await login).ok);
    assert.deepEqual([opens,sent],required?[1,0]:[0,1]);
    assert.equal(mode,required?'required':'optional');
  }
});

test('answers with data are never kept, whatever they ask for', async () => {
  for (const path of ['/console/api/rooms', '/console/api/rooms?v=1', '/device/v1/state'])
    assert.equal((await get(path)).headers.get('Cache-Control'), 'no-store', path);
});
