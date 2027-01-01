// Marks are promises about a particular database snapshot, not a general
// indication that a heartbeat or an older response was successful.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {answerMark, stillHolds, pollRows, pollInbox, heartbeat, keepInbox} from '../src/console-api/state.mts';
import {creator} from './console-source.mjs';

function store(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE visible(body TEXT); CREATE TABLE counters(n INTEGER); INSERT INTO visible VALUES(\'first\'); INSERT INTO counters VALUES(0)');
  const sql = {exec(query, ...args) {
    const rows = db.prepare(query).all(...args);
    return {toArray: () => rows, one: () => { assert.equal(rows.length, 1); return rows[0]; }};
  }};
  const visible = 'SELECT body FROM visible ORDER BY rowid';
  return { sql, page: () => pollRows(sql, visible).map(r => r.body), inbox: () => pollInbox(sql, visible).map(r => r.body),
    mail: body => db.prepare('INSERT INTO visible VALUES(?)').run(body), pulse: () => db.exec('UPDATE counters SET n=n+1') };
}

test('a heartbeat carries only the page snapshot that was current before it', t => {
  const f = store(t);
  assert.deepEqual(f.page(), ['first']);
  const mark = answerMark(f.sql);
  heartbeat(f.sql, f.pulse);
  assert.equal(stillHolds(f.sql, mark), true, 'an unrelated heartbeat alone preserves the mark');
  f.mail('new result'); // no page read between the real write and heartbeat
  heartbeat(f.sql, f.pulse);
  assert.equal(stillHolds(f.sql, mark), false, 'a heartbeat must not revive the preceding snapshot');
  assert.deepEqual(f.page(), ['first', 'new result']);
});

test('a heartbeat and a plain progress write cannot revive stale inbox rows', t => {
  const f = store(t);
  assert.deepEqual(f.inbox(), ['first']);
  heartbeat(f.sql, f.pulse);
  f.mail('new question');
  // Progress writes preserve only an already-current open-question projection.
  keepInbox(f.sql, f.pulse);
  assert.deepEqual(f.inbox(), ['first', 'new question']);
  f.mail('new DONE');
  heartbeat(f.sql, f.pulse);
  assert.deepEqual(f.inbox(), ['first', 'new question', 'new DONE']);
});

test('a list mark ceases to hold exactly at thirty seconds or after a backwards clock jump', t => {
  const {sql} = store(t);
  const start = 1_800_000_000_000;
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const mark = answerMark(sql);
  now = start + 29_999;
  assert.equal(stillHolds(sql, mark), true);
  now = start + 30_000;
  assert.equal(stillHolds(sql, mark), false);
  now = start - 1;
  assert.equal(stillHolds(sql, mark), false);
});

test('with a busy Dot worker the page refreshes activity even when its room data has not changed', async () => {
  const calls = [];
  let room = null, activity = 1, state = 'busy';
  const request = async (path) => {
    const url = new URL(path, 'https://fixture.invalid/');
    calls.push(url);
    if (url.pathname === '/rooms') {
      if (url.searchParams.has('since')) return {same: true, ...(url.searchParams.has('roomSince') && {roomSame: true})};
      return {mark: 'list-mark', rooms: [{job: 'console/fixture'}]};
    }
    if (url.searchParams.has('since')) return {same: true, activity: [{id: 'worker', at: activity}]};
    return {mark: 'room-mark', job: 'console/fixture', revision: 1,
      participants: {dotWorkers: [{id: 'worker', state}]}, activity: [{id: 'worker', at: activity}]};
  };
  const reader = creator('app/reader')({
    request, isHidden: () => false, begin() {}, lacks: () => false, changeable: () => [], noteProject() {},
    renderRooms() {}, setTimer: () => 0, clearTimer() {},
    getSelection: () => ({signedIn: true, busy: false, list: 'rooms', job: 'console/fixture',
      path: 'room?job=console%2Ffixture', revision: room?.revision ?? null, gone: false}),
    renderRoom(next) { room = next; }, failed(err) { throw err; },
  });
  await reader.refresh();
  assert.equal(room.activity[0].at, 1);
  calls.length = 0;
  activity = 2;
  await reader.refresh(); // No database change: the real reader must ask the room separately.
  assert.deepEqual(calls.map(u => u.pathname), ['/rooms', '/room']);
  assert.equal(calls[0].searchParams.has('roomSince'), false);
  assert.equal(room.activity[0].at, 2);
  // When no Dot worker is at work the short list answer is enough.
  state = 'idle';
  await reader.refresh(true);
  calls.length = 0;
  await reader.refresh();
  assert.deepEqual(calls.map(u => u.pathname), ['/rooms']);
  assert.equal(calls[0].searchParams.get('roomSince'), 'room-mark');
});
