// Files attached to an instruction, all the way: a real page picks, drops and removes them, a loopback server passes them on, and
// a real Host (host/runtime.mjs) saves them in the project folder. Then the instruction names them by their path there.
//   node test/console-files-browser.mjs            FILE_SHOTS=<folder> also writes screenshots
// Everything is disposable. No agent is launched and nothing leaves loopback. The server part runs without a browser too.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { FILES, attachmentStore } from '../host/files.mjs';
import { startHost } from '../host/runtime.mjs';
import { findBrowser, launchBrowser, openPage } from './console-browser.mjs';
import { fixture } from './server-fixture.mjs';

const sha = s => createHash('sha256').update(s).digest('hex');
const fresh = () => randomBytes(32).toString('base64url');
const temp = mkdtempSync(join(tmpdir(), 'madang-files-')), shots = process.env.FILE_SHOTS ? resolve(process.env.FILE_SHOTS) : '';
const f = await fixture();
let host, browser;
try {
  // ---------- saving on the PC ----------
  const work = join(temp, 'work');
  mkdirSync(work);
  const from = (...parts) => async () => parts.length ? [Buffer.from(parts.shift())] : [];
  const journal = new DatabaseSync(':memory:');
  const {save:saveFile} = attachmentStore(journal);
  const file = { id: randomUUID(), name: '회의 그림.png', size: 6 };
  const now = new Date(2026, 0, 2, 3, 4);
  const saved = await saveFile(work, file, from('abc', 'def'), now);
  assert.equal(saved, join(work, FILES, '20260102-0304-' + file.id.slice(0, 4), file.name));
  assert.equal(readFileSync(saved, 'utf8'), 'abcdef');
  assert.equal(readFileSync(join(work, FILES, '.gitignore'), 'utf8'), '*\n');
  assert.equal(await saveFile(work, file, () => assert.fail('a duplicate must not fetch parts')), saved);
  const colliding = file.id.slice(0,-1)+(file.id.endsWith('0') ? '1' : '0');
  const other = await saveFile(work, { ...file, id:colliding }, from('second'), now);
  assert.equal(other, join(work, FILES, '20260102-0304-' + file.id.slice(0,4) + '-1', file.name));
  assert.equal(readFileSync(saved,'utf8'),'abcdef', 'a different full ID never overwrites the first file');
  for (const parts of [['abc'], ['abcdefg']]) await assert.rejects(saveFile(work, { ...file, id:randomUUID() }, from(...parts)));
  for (const name of ['../a', 'a\\b', 'C:a', 'nul.txt', 'a.', ' a', '', 'a\u202eb']) await assert.rejects(saveFile(work, { ...file, name }, from('abcdef')), name);
  assert.equal(readdirSync(join(work, FILES)).length, 3, 'nothing is left of a failed file');
  // A link in the place of the folder is not followed.
  const linked = join(temp, 'linked'), outside = join(temp, 'outside');
  mkdirSync(linked); mkdirSync(outside);
  symlinkSync(outside, join(linked, FILES), 'junction');
  await assert.rejects(saveFile(linked, { ...file, id: randomUUID() }, from('abcdef')));
  assert.deepEqual(readdirSync(outside), []);
  journal.close();
  console.log('ok saving on the PC');

  // ---------- server and Host ----------
  f.initDisposable();
  await f.start({ test: true });
  const root = JSON.parse(readFileSync(join(f.home, 'secrets.json'), 'utf8')).PC_KEY;
  const json = async (path, headers, body, status = 200) => {
    const r = await fetch(f.base + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    const text = await r.text();
    assert.equal(r.status, status, path + ' ' + text.slice(0, 200));
    return { data: text ? JSON.parse(text) : null, cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const admin = async body => (await json('/console/admin', { Authorization: 'Bearer ' + root }, body)).data;
  const setup = fresh(), password = fresh(), hostId = 'desk', token = fresh(), roots = join(temp, 'roots'), docs = join(roots, 'docs');
  mkdirSync(docs, { recursive: true });
  await admin({ op: 'setup', hash: sha(setup) });
  await admin({ op: 'host', hostId, name: 'Desk PC', hash: sha(token) });
  const runs = [], provider = { id: 'work', name: 'Work agent', host: 'codex', home: join(temp, 'agent'), executable: join(temp, 'tool.exe'), args: [],
    models: ['gpt-default'], model: 'gpt-default', effort: 'medium', enabled: true };
  // Its agents only read. What the owner attaches is saved all the same.
  const config = { origin: f.base, token, hostId, name: 'Desk PC', roots: [docs], providers: [provider], permission: 'read', pcWorkspace: false, discoverGit: false, userProviders: false };
  const api = { validateProvider: p => p, providerAvailable: () => true, providerEfforts: () => ['medium'], listModels: async () => ({ models: [], efforts: ['medium'] }),
    runProvider: async ctx => { runs.push(ctx.prompt); return { state: 'DONE', body: 'Seen.', sessionId: 'session-1' }; } };
  let hold = false, interrupted;
  const interruptedChunk = new Promise(resolve => { interrupted = resolve; });
  const network = async (url,init) => {
    if (hold && url.pathname === '/device/v1/file') {
      const b = JSON.parse(init.body);
      if (b.from > 0) { interrupted(b.id); return new Response(null,{status:503}); }
    }
    return fetch(url,init);
  };
  const start = async () => { host = await startHost(config, join(temp, 'state'), () => {}, { providers: api,fetch:network }); await host.refresh(); };
  await start();

  const { data: user, cookie } = await json('/console/api/auth/master/setup', { Origin: f.base }, { mode: 'manual', token: setup, password, confirmation: password, saved: false });
  const web = async (path, body, status) => (await json('/console/api/' + path, { Origin: f.base, Cookie: cookie, 'X-CSRF-Token': user.csrf }, body, status)).data;
  const project = (await web('hosts')).hosts[0].projects.find(p => p.name === 'docs');
  const { job } = await web('project', { hostId, projectId: project.id });
  assert.deepEqual((await web('room?job=' + encodeURIComponent(job))).attach, { refused: null, bytes: 10485760, count: 5 });
  const upload = async (bytes, name, { skip } = {}) => {
    const id = randomUUID(), at = { id, job, name, size: bytes.length };
    const { part } = await web('file', { op: 'start', ...at });
    assert.equal((await web('file', { op: 'start', ...at })).pending, true, 'a repeated start changes nothing');
    await web('file', { op: 'start', ...at, name: 'other' }, 409);
    for (let n = 0; n * part < bytes.length; n++) if (n !== skip)
      for (let again = 0; again < 2; again++) await web('file', { op: 'part', id, n, data: bytes.subarray(n * part, (n + 1) * part).toString('base64') });
    return { id, part };
  };
  const settled = async id => { for (;;) { const s = await web('file', { op: 'check', id }); if (!s.pending) return s; await delay(50); } };
  // Larger than one answer to the PC, with every part sent twice.
  hold = true;
  const big = randomBytes(2_000_001), sent = await upload(big, 'big.bin');
  assert.equal(await Promise.race([interruptedChunk,delay(20000,'timeout',{ref:false})]),sent.id);
  assert.equal((await web('file',{op:'check',id:sent.id})).pending,true);
  const stored = await json('/device/v1/file',{Authorization:'Bearer '+token},{hostId,id:sent.id,from:0});
  assert.ok(stored.data.parts.length > 0,'the server kept the uploaded chunks');
  hold = false;
  const { path } = await settled(sent.id);
  assert.ok(path.startsWith(join(docs, FILES)) && basename(path) === 'big.bin', path);
  assert.ok(readFileSync(path).equals(big), 'the same bytes arrive');
  // Nothing of it is kept on the server.
  const db = readdirSync(f.home, { recursive: true }).map(String).filter(p => p.endsWith('.sqlite') && !p.includes('metadata')).map(p => join(f.home, p));
  let left;
  for (const p of db) { const d = new DatabaseSync(p, { readOnly: true }); try { left = d.prepare('SELECT COUNT(*) AS n FROM console_file_parts').get().n; } catch { /* Another store. */ } finally { d.close(); } }
  assert.equal(left, 0);
  const incomplete = await upload(big, 'half.bin', { skip: 3 });
  await host.refresh();
  assert.equal((await web('file', { op: 'check', id: incomplete.id })).pending, true, 'the PC gets whole files only');
  await web('file', { op: 'part', id: incomplete.id, n: 3, data: 'AAAA' }, 400);
  for (const bad of [{ name: '..\\x' }, { name: 'con' }, { size: 0 }, { size: 10485761 }, { job: 'console/none' }])
    await web('file', { op: 'start', id: randomUUID(), job, name: 'a.txt', size: 3, ...bad }, bad.job ? 409 : 400);
  await json('/console/api/file', { Origin: f.base }, { op: 'check', id: sent.id }, 401);
  await json('/device/v1/file', { Authorization: 'Bearer ' + fresh() }, { hostId, id: incomplete.id, from: 0 }, 403);
  await json('/device/v1/file', { Authorization: 'Bearer ' + token }, { hostId, id: incomplete.id, from: 0 }, 410);
  // A PC that has been away for 100 seconds gets no file.
  await host.stop();
  await f.stop();
  for (const p of db) { const d = new DatabaseSync(p); try { d.exec('UPDATE console_hosts SET seen=0'); } catch { /* Another store. */ } finally { d.close(); } }
  await f.start({ test: true });
  assert.equal((await web('file', { op: 'start', id: randomUUID(), job, name: 'a.txt', size: 3 }, 503)).error, 'file_pc_away');
  await start();
  console.log('ok server and Host');

  // ---------- page ----------
  const executable = findBrowser();
  if (!executable) { console.log('SKIP browser part: CONSOLE_BROWSER names no browser'); process.exitCode = 0; }
  else {
    const picture = join(temp, '도면 A.svg'), notes = join(temp, 'notes.txt'), empty = join(temp, 'empty.txt');
    writeFileSync(picture, '<svg xmlns="http://www.w3.org/2000/svg"/>' + ' '.repeat(120_000));
    writeFileSync(notes, 'Read me');
    writeFileSync(empty, '');
    browser = await launchBrowser(executable);
    const p = await openPage(browser.cdp, { locale: 'ko-KR' });
    const shot = async name => { if (shots) { mkdirSync(shots, { recursive: true }); writeFileSync(join(shots, name + '.png'), await p.screenshot()); } };
    await p.goto(f.base + '/console#/room/' + job);
    await p.type('#password', password);
    await p.click('#login-submit');
    await p.waitFor(() => !document.querySelector('#attach').hidden && !document.querySelector('#attach-add').disabled, null, { what: 'the attach button' });
    const list = () => p.evaluate(() => [...document.querySelectorAll('#attach-list li')].map(li => li.children[0].textContent + '|' + li.children[1].textContent));
    const pick = async (...files) => {
      const { root: page } = await p.send('DOM.getDocument');
      const { nodeId } = await p.send('DOM.querySelector', { nodeId: page.nodeId, selector: '#attach-input' });
      await p.send('DOM.setFileInputFiles', { nodeId, files });
    };
    assert.equal(await p.evaluate(() => document.querySelector('#attach-note').hidden), true);
    // Removed with the keyboard: the focus goes to the file that took the place, at the end to the one before, and from the last one to the button that adds.
    await p.evaluate(() => {
      const data = new DataTransfer();
      for (const name of ['1', '2', '3', '4']) data.items.add(new File([name], name + '.txt'));
      document.querySelector('#body').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
      document.querySelector('#attach-list li:nth-child(3) button').focus();
    });
    const focused = [];
    for (let i = 0; i < 4; i++) {
      await p.key('Enter');
      focused.push(await p.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.id));
    }
    assert.deepEqual(focused, ['4.txt 빼기', '2.txt 빼기', '1.txt 빼기', 'attach-add']);
    await pick(picture, notes, empty);
    await p.waitFor(() => document.querySelectorAll('#attach-list li').length === 2);
    assert.deepEqual(await list(), ['도면 A.svg|117 KB', 'notes.txt|7 B']);
    assert.match(await p.evaluate(() => document.querySelector('#status').textContent), /empty\.txt: 빈 파일/);
    // Nothing is sent before the instruction is.
    assert.equal(p.requests.filter(u => u.endsWith('/api/file')).length, 0);
    await p.click('#attach-list li:nth-child(2) button');
    assert.deepEqual(await list(), ['도면 A.svg|117 KB']);
    await p.evaluate(() => {
      const data = new DataTransfer(), at = { lastModified: 1 };
      // Two files of one name, size and time may still differ. Cut to its length, a long name must not end with a dot.
      for (const file of [new File(['dropped'], 'a:b?.txt'), new File(['one'], 'same.txt', at), new File(['two'], 'same.txt', at),
        new File(['long'], 'a'.repeat(119) + '.' + 'b'.repeat(24))]) data.items.add(file);
      document.querySelector('#body').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    assert.deepEqual(await list(), ['도면 A.svg|117 KB', 'a_b_.txt|7 B', 'same.txt|3 B', 'same.txt|3 B', 'a'.repeat(119) + '|4 B'], 'dropped files, with names Windows can keep');
    await shot('picked');
    await p.resize(390, 844, true);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scrolling at 390 px');
    await p.evaluate(() => document.querySelector('#attach').scrollIntoView({ block: 'center' }));
    await shot('picked-phone');
    await p.resize(1280, 900, false);
    if (!await p.evaluate(() => document.querySelector('#targets input:checked') !== null)) await p.click('#targets input:not([disabled])');
    await p.type('#body', '도면을 봐 주세요.');
    await p.waitFor(() => !document.querySelector('#submit').disabled, null, { what: 'Send' });
    await p.click('#submit');
    for (let i = 0; !runs.length && i < 200; i++) await delay(100);
    assert.equal(runs.length, 1, await p.evaluate(() => document.querySelector('#status').textContent));
    const paths = [...runs[0].matchAll(/^- (.+)$/gm)].map(m => m[1]).filter(x => x.includes(FILES));
    assert.match(runs[0], /도면을 봐 주세요\.\n\n첨부 파일:\n- /);
    assert.deepEqual(paths.map(x => basename(x)), ['도면 A.svg', 'a_b_.txt', 'same.txt', 'same.txt', 'a'.repeat(119)]);
    assert.ok(readFileSync(paths[0]).equals(readFileSync(picture)));
    assert.deepEqual(paths.slice(1).map(x => readFileSync(x, 'utf8')), ['dropped', 'one', 'two', 'long']);
    await p.waitFor(() => !document.querySelector('#attach-list li') && !document.querySelector('#body').value, null, { what: 'an empty draft after sending' });
    await shot('sent');

    // Too long, by itself or with the path that comes to its end: the page says by how much. Shortened it goes, and the file is not sent
    // again. A name that is cut loses the whole of an emoji.
    const write = text => p.evaluate(t => { const b = document.querySelector('#body'); b.value = t; b.dispatchEvent(new Event('input', { bubbles: true })); }, text);
    const send = async () => {
      if (!await p.evaluate(() => document.querySelector('#targets input:checked') !== null)) await p.click('#targets input:not([disabled])');
      await p.waitFor(() => !document.querySelector('#submit').disabled, null, { what: 'Send' });
      await p.click('#submit');
    };
    const tooLong = async () => {
      await p.waitFor(() => /바이트\(한글/.test(document.querySelector('#status').textContent), null, { what: 'how much too long' });
      return p.evaluate(() => document.querySelector('#status').textContent);
    };
    const asked = end => p.requests.filter(u => u.endsWith(end)).length, before = asked('/api/actions');
    await write('가'.repeat(5462));
    await send();
    assert.equal(await tooLong(), '보내지 않았습니다. 글이 2바이트(한글 1자쯤) 깁니다. 줄여서 다시 보내세요.');
    await write('가'.repeat(5461));
    await p.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['wide'], 'a'.repeat(115) + '\u{1F600}long.txt'));
      document.querySelector('#body').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    assert.deepEqual(await list(), ['a'.repeat(115) + '.txt|4 B']);
    await send();
    const said = await tooLong(), wide = readdirSync(join(docs, FILES), { recursive: true }).map(String).find(x => basename(x) === 'a'.repeat(115) + '.txt');
    const over = Buffer.byteLength('가'.repeat(5461) + '\n\n첨부 파일:\n- ' + join(docs, FILES, wide)) - 16384, letters = Math.ceil(over / 3);
    assert.equal(said, `보내지 않았습니다. 글 끝에 붙는 첨부 위치까지 합치면 ${over}바이트(한글 ${letters}자쯤) 깁니다. 글을 줄이거나 첨부를 빼세요.`);
    await shot('too-long');
    assert.deepEqual([asked('/api/actions'), runs.length, await list()], [before, 1, ['a'.repeat(115) + '.txt|PC에 저장됨']]);
    const files = asked('/api/file');
    await write('가'.repeat(5461 - letters));
    await send();
    for (let i = 0; runs.length < 2 && i < 200; i++) await delay(100);
    assert.deepEqual([runs.length, asked('/api/file')], [2, files], await p.evaluate(() => document.querySelector('#status').textContent));
    await p.waitFor(() => !document.querySelector('#attach-list li') && !document.querySelector('#body').value, null, { what: 'an empty draft after sending' });

    // Files stay with the text they were added to: a reply opened meanwhile has none, and they are there again after it.
    await p.waitFor(() => document.querySelector('#history article button[data-action="replace"], #history article [data-act="replace"]') || [...document.querySelectorAll('#history article button')].some(b => /답변|수정|교체|바꾸기|이어서/.test(b.textContent)), null, { what: 'a reply button' });
    await p.type('#body', '새 일');
    await pick(notes);
    await p.waitFor(() => document.querySelectorAll('#attach-list li').length === 1);
    await p.evaluate(() => [...document.querySelectorAll('#history article button')].find(b => /답변|수정|교체|바꾸기|이어서/.test(b.textContent)).click());
    await p.waitFor(() => document.querySelector('#body').value !== '새 일', null, { what: 'the reply box' });
    assert.deepEqual(await list(), []);
    await p.click('#cancel');
    await p.waitFor(() => document.querySelector('#body').value === '새 일', null, { what: 'the earlier text' });
    assert.deepEqual(await list(), ['notes.txt|7 B']);

    // A change of language reloads the page, which cannot keep them: it asks first.
    assert.match(await p.evaluate(() => {
      const ask = window.confirm, s = document.querySelector('[data-language-picker] select, #nav-lang select, .language-choice select');
      let asked = '';
      window.confirm = text => { asked = text; return false; };
      s.value = 'en';
      s.dispatchEvent(new Event('change', { bubbles: true }));
      window.confirm = ask;
      return asked;
    }), /첨부한 파일 1개는 다시 골라야 합니다/);
    assert.deepEqual([await list(), await p.evaluate(() => document.documentElement.lang)], [['notes.txt|7 B'], 'ko']);

    // Recipients changed while the files are on their way: nothing is sent.
    if (!await p.evaluate(() => document.querySelector('#targets input:checked') !== null)) await p.click('#targets input:not([disabled])');
    await p.waitFor(() => !document.querySelector('#submit').disabled, null, { what: 'Send' });
    await p.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const answer = await real(...args);
        // The room is read again once the files are there: at that moment the owner takes the recipient away.
        if (window.taken !== undefined || !/\/api\/room\?/.test(String(args[0]?.url || args[0])) || !/PC에 저장됨/.test(document.querySelector('#attach-list').textContent)) return answer;
        window.taken = document.querySelector('#targets input:checked').value;
        document.querySelector('#targets input:checked').click();
        return answer;
      };
    });
    await p.click('#submit');
    await p.waitFor(() => /보내지 않았습니다/.test(document.querySelector('#status').textContent), null, { what: 'the reason' });
    assert.equal(runs.length, 2);
    assert.deepEqual(await list(), ['notes.txt|PC에 저장됨']);

    // The PC cannot open its record of this room: the room says so and where to look, until the file is out of the way.
    await host.stop();
    const record = join(temp, 'state', sha(f.base + ' ' + hostId).slice(0, 24), sha(job).slice(0, 32), 'journal.sqlite');
    for (const end of ['-wal', '-shm']) rmSync(record + end, { force: true });
    writeFileSync(record, Buffer.alloc(4096));
    await start();
    await p.waitFor(() => /기록을 쓸 수 없어 일이 멈춰/.test(document.body.innerText), null, { what: 'the reason in the room', timeout: 30000 });
    await shot('unreadable');
    await p.resize(390, 844, true);
    await shot('unreadable-phone');
    await p.resize(1280, 900, false);
    rmSync(record);
    await host.refresh();
    await p.waitFor(() => !/기록을 쓸 수 없어/.test(document.body.innerText), null, { what: 'the room without the reason', timeout: 30000 });
    assert.deepEqual(p.errors, []);
    console.log('ok page');
  }
} finally {
  await browser?.close?.();
  await host?.stop();
  await f.cleanup();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
