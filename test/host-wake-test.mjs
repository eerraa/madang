// The Host's wake connection: the server's hints arrive over it, and while it works the Host asks less often by itself.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import {nextSync, watchWake} from '../host/wake.mjs';
import {creator} from './console-source.mjs';

const config = {origin: 'https://example.org', hostId: 'pc1', token: 'A'.repeat(43)};
class Socket extends EventEmitter {
  readyState = WebSocket.CONNECTING;
  pings = 0;
  open() { this.readyState = WebSocket.OPEN; this.emit('open'); }
  ping() { this.pings++; }
  close() { this.readyState = WebSocket.CLOSED; this.emit('close'); }
  terminate() { this.close(); }
}
function watch(t) {
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']});
  const f = {sockets: [], woken: 0, asked: []};
  f.watching = watchWake(config, () => { f.woken++; }, marks => { f.asked.push(marks); }, (url, options) => {
    assert.equal(String(url), 'wss://example.org/device/v1/wake?hostId=pc1');
    assert.equal(options.headers.Authorization, 'Bearer ' + config.token);
    f.sockets.push(new Socket());
    return f.sockets.at(-1);
  });
  t.after(() => f.watching.stop());
  return f;
}

test('the Host asks less often only while the server can wake it', () => {
  const idle = {local: false, online: true, active: 0, hints: true};
  assert.equal(nextSync(idle), 40_000);
  assert.equal(nextSync({...idle, hints: undefined}), 15_000, 'no wake connection yet');
  assert.equal(nextSync({...idle, hints: false}), 15_000, 'the wake connection is gone');
  assert.equal(nextSync({...idle, online: false}), 15_000, 'the last sync failed');
  assert.equal(nextSync({...idle, active: 1}), 2500);
  assert.equal(nextSync({...idle, local: true, hints: undefined}), 1500);
  assert.equal(nextSync({...idle, local: true, online: false, hints: undefined}), 15_000);
});

test('a hint and a new connection wake the Host, and nothing else does', async t => {
  const f = watch(t), [socket] = f.sockets;
  assert.equal(f.watching.live(), false, 'not open yet');
  socket.open();
  await Promise.resolve();
  assert.equal(f.watching.live(), true);
  assert.equal(f.woken, 1, 'what the server had to say before is not lost');
  for (const hint of ['other', 'sync:', 'activity', 'activity:', 'activity:../..', 'activity:0ad64b347ff2,'])
    socket.emit('message', Buffer.from(hint));
  socket.emit('pong');
  await Promise.resolve();
  assert.equal(f.woken, 1);
  assert.deepEqual(f.asked, []);
  socket.emit('message', Buffer.from('sync'));
  await Promise.resolve();
  assert.equal(f.woken, 2);
  // The marks of workers whose owner is looking at them. Asking about them is no sync.
  socket.emit('message', Buffer.from('activity:0ad64b347ff2,816aa1a81750'));
  await Promise.resolve();
  assert.deepEqual([f.asked, f.woken], [[['0ad64b347ff2', '816aa1a81750']], 2]);
  f.watching.stop();
  assert.equal(f.watching.live(), false);
  socket.emit('message', Buffer.from('sync'));
  socket.emit('message', Buffer.from('activity:0ad64b347ff2'));
  await Promise.resolve();
  assert.deepEqual([f.asked.length, f.woken], [1, 2]);
  t.mock.timers.tick(120_000);
  assert.equal(f.sockets.length, 1, 'stopped: no new connection');
});

test('a connection that no longer answers is replaced', t => {
  const f = watch(t), [first] = f.sockets;
  first.open();
  t.mock.timers.tick(15_000);
  first.emit('pong');
  t.mock.timers.tick(15_000);
  assert.equal(first.pings, 2);
  assert.equal(f.watching.live(), true, 'the last answer is not due yet');
  t.mock.timers.tick(15_000);
  assert.equal(first.readyState, WebSocket.CLOSED);
  assert.equal(f.watching.live(), false);
  t.mock.timers.tick(1500);
  assert.equal(f.sockets.length, 2);
  f.sockets[1].open();
  assert.equal(f.watching.live(), true);
  t.mock.timers.tick(15_000);
  assert.equal(first.pings, 2, 'the old connection is left alone');
  assert.equal(f.sockets[1].pings, 1);
});

test('a connection that is always cut off does not make the Host ask all the time', async t => {
  const f = watch(t);
  for (let minute = 0; minute < 60; minute++) {
    const socket = f.sockets.at(-1);
    if (socket.readyState === WebSocket.CONNECTING) { socket.open(); socket.close(); }
    t.mock.timers.tick(60_500);
  }
  await Promise.resolve();
  assert(f.woken > 30 && f.woken <= 61, String(f.woken));
  const last = f.sockets.at(-1);
  if (last.readyState === WebSocket.CONNECTING) last.open();
  const steady = f.sockets.at(-1), before = f.sockets.length;
  t.mock.timers.tick(15_000);
  steady.emit('pong');
  steady.close();
  t.mock.timers.tick(1500);
  assert.equal(f.sockets.length, before + 1, 'one that had lasted is tried again at once');
});

// Exercise the same relay handlers as the Host and page, without opening a port, browser or real database.
test('quiet room marks and folder wake hints keep their scope', async t => {
  const { build } = await import('esbuild');
  const { fileURLToPath } = await import('node:url');
  const { DatabaseSync } = await import('node:sqlite');
  const { createHash, randomBytes } = await import('node:crypto');
  const built = await build({ stdin: { contents: [
    "export {consoleFetch as serve} from './src/console-api/service.ts';",
    "export {answerMark, stillHolds} from './src/console-api/state.mts';",
    "export {CONSOLE_COOKIE} from './src/console-api/auth.ts'; export {AUTH_SCHEMA} from './src/storage/auth-schema.mts';",
    "export {HOST_SCHEMA} from './src/storage/console-schema.ts';",
  ].join('\n'), resolveDir: fileURLToPath(new URL('..', import.meta.url)) }, bundle: true, write: false,
    platform: 'neutral', format: 'esm', mainFields: ['module', 'main'], conditions: ['workerd', 'worker'] });
  const { serve, answerMark, stillHolds, AUTH_SCHEMA, HOST_SCHEMA, CONSOLE_COOKIE } =
    await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64'));
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(AUTH_SCHEMA + HOST_SCHEMA);
  const sql = { exec(q, ...args) {
    const rows = db.prepare(q).all(...args);
    return { toArray: () => rows, one: () => { assert.equal(rows.length, 1); return rows[0]; } };
  } };
  const origin = 'https://fixture.invalid', token = randomBytes(32).toString('base64url'), now = Date.now();
  db.prepare('INSERT INTO console_sessions VALUES(?,?,?,?,?,?,?)').run(
    createHash('sha256').update(token).digest('hex'), 'csrf', 'fixture', '', now, now + 60000, now);
  db.prepare('INSERT INTO console_hosts VALUES(?,?,?,?,?)').run('one', 'One', 'fixture', null, now);
  let alarms = 0;
  const wakes = [], service = { env: { PUBLIC_ORIGIN: origin, CONSOLE_ENABLED: '1' }, dots: [], sql,
    activity: { ask() {} }, armAlarm() { alarms++; }, ctx: { storage: { sql, transactionSync: apply => apply() },
      getWebSockets: tag => ['one', 'two'].filter(id => !tag || tag === 'host:' + id)
        .map(id => ({ send(hint) { assert.equal(hint, 'sync'); wakes.push(id); } })) } };
  const call = async (path, body) => {
    const res = await serve(service, new Request(origin + '/console/api/' + path, {
      method: body ? 'POST' : 'GET', headers: { Cookie: CONSOLE_COOKIE + '=' + token, Origin: origin,
        'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' }, ...(body && { body: JSON.stringify(body) }) }));
    assert.equal(res.status, 200);
    return res.json();
  };
  // The marks belong to distinct snapshots. A new list must not vouch for a room from before a write.
  const old = answerMark(sql);
  db.exec("UPDATE console_hosts SET name='Renamed' WHERE host_id='one'");
  const mark = answerMark(sql);
  assert.equal((await call('rooms?since=' + mark + '&roomSince=' + old)).roomSame, undefined);
  assert.deepEqual(await call('rooms?since=' + mark + '&roomSince=' + mark), { ok: true, same: true, roomSame: true });
  assert.equal((await call('rooms?since=' + mark)).roomSame, undefined);
  for (let i = 0; i < 2; i++) assert.equal((await call('folders', { hostId: 'one' })).pending, true);
  assert.deepEqual(wakes, ['one', 'one'], 'pending retries still wake the selected PC, never its neighbor');
  db.prepare('UPDATE console_folder_queries SET result=?,expires=?').run(
    JSON.stringify({ folders: [], truncated: false }), Date.now() + 90000);
  assert.deepEqual((await call('folders', { hostId: 'one' })).folders, []);
  assert.equal(wakes.length, 2, 'reading a completed result wakes nobody');
  assert.equal(alarms, 0, 'folder polling changes no mail deadline');

  // A write just after roomSame may wait one poll, but must not be lost.
  // Use the real mark calculator with a small synthetic message collection.
  db.exec('CREATE TABLE fixture_mail(body TEXT)');
  let writeAfterList = false, detailReads = 0;
  const page = consoleRefresh(async path => {
    const url = new URL(path, origin + '/'), list = url.pathname === '/rooms';
    const since = url.searchParams.get('since') || '';
    if (list && stillHolds(sql, since)) {
      const reply = await call(path);
      if (writeAfterList) {
        assert.equal(reply.roomSame, true);
        db.exec("INSERT INTO fixture_mail VALUES('new message')");
        writeAfterList = false;
      }
      return reply;
    }
    if (list) return { mark: answerMark(sql), rooms: [{ job: 'console/fixture' }] };
    detailReads++;
    const messages = db.prepare('SELECT body FROM fixture_mail').all();
    return { mark: answerMark(sql), job: 'console/fixture', revision: messages.length,
      messages, participants: { dotWorkers: [] } };
  });
  await page.refresh();
  assert.equal(detailReads, 1);
  writeAfterList = true;
  await page.refresh();
  assert.equal(detailReads, 1, 'the already validated room may wait for the next poll');
  assert.deepEqual(page.room().messages, []);
  await page.refresh();
  assert.equal(detailReads, 2, 'the write invalidates the old mark');
  assert.deepEqual(page.room().messages.map(m => m.body), ['new message']);
});

// The page's own reader with an injected request and view callbacks, not a browser or a DOM. Only its timer is off.
function consoleRefresh(request) {
  let room = null;
  const reader = creator('app/reader')({
    request, isHidden: () => false, begin() {}, lacks: () => false, changeable: () => [], noteProject() {}, renderRooms() {}, setTimer: () => 0, clearTimer() {},
    getSelection: () => ({ signedIn: true, busy: false, list: 'rooms', job: 'console/fixture', path: 'room?job=' + encodeURIComponent('console/fixture'),
      revision: room ? room.revision : null, gone: false }),
    renderRoom(next) { room = next; },
    failed(error) { throw error; },
  });
  return { refresh: reader.refresh, room: () => room };
}

test('a late cancelled read cannot replace the newer room or list mark', async () => {
  const rooms = mark => ({ mark, rooms: [{ job: 'console/fixture' }] });
  const room = mark => ({ mark, job: 'console/fixture', revision: 1, participants: { dotWorkers: [] } });
  for (const late of ['rooms', 'room']) {
    let calls = [], deferred, released;
    const request = (path, _, token) => {
      const url = new URL(path, 'https://fixture.invalid/'), list = url.pathname === '/rooms';
      calls.push(url);
      const kind = list ? 'rooms' : 'room';
      if (kind === late && !deferred) {
        released = token;
        return new Promise(resolve => { deferred = resolve; }); // The response wins the race with abort.
      }
      if (list && url.searchParams.get('since') === 'new-list' && url.searchParams.get('roomSince') === 'new-room')
        return Promise.resolve({ same: true, roomSame: true });
      return Promise.resolve(list ? rooms('new-list') : room('new-room'));
    };
    const page = consoleRefresh(request);
    const first = page.refresh();
    // If the first room response is late, allow its list to arrive.
    for (let i = 0; i < 10 && !deferred; i++) await Promise.resolve();
    assert(deferred, 'first read is in flight');
    await page.refresh();
    assert.equal(released.signal.aborted, true);
    deferred(late === 'rooms' ? rooms('old-list') : room('old-room'));
    await first;
    assert.equal(page.room().mark, 'new-room');
    calls = [];
    await page.refresh();
    assert.equal(calls[0].searchParams.get('since'), 'new-list', 'late list must not replace the mark');
    assert.equal(calls[0].searchParams.get('roomSince'), 'new-room', 'late room must not replace the mark');
    assert.equal(calls.length, 1, 'the next quiet poll need not request the room again');
  }
});
