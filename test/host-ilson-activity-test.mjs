// What the PC app reads from Ilson's log about Dot workers, and what of it leaves this PC. No Ilson runs here.
import assert from 'node:assert/strict';
import {appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ilsonActivity} from '../host/ilson-activity.mjs';
import {activityReport, threadMark} from '../src/dot/activity.mts';

const A = '0ad64b347ff2', B = '816aa1a81750', other = 'ffffffffffff';
const start = Date.parse('2026-12-25T12:00:00Z');
function home(t) {
  const root = mkdtempSync(join(tmpdir(), 'madang-activity-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  let n = 0;
  return {root, at: i => start + i * 1000,
    log(agent, ...rows) {
      const folder = join(root, 'agents', 'connection-' + agent, 'policy-' + agent), file = join(folder, 'log.jsonl');
      mkdirSync(folder, {recursive: true});
      for (const row of rows) appendFileSync(file, typeof row === 'string' ? row : JSON.stringify({time: new Date(start + ++n * 1000), code: 'ok', durationMs: 3, ...row}) + '\n');
      utimesSync(file, start / 1000 + n, start / 1000 + n);
      return file;
    },
    read: (marks, later = 60_000) => ilsonActivity(marks, {home: root, now: start + later})};
}
// The server takes exactly this and nothing else.
const accepted = workers => activityReport.parse({hostId: 'pc', workers});

test('Madang marks a worker as Ilson does', async () => {
  const mark = window => threadMark({params: {_meta: {'openai/session': 'conversation', windowId: window}}});
  // The same two values stand in Ilson's test of its log (test/engine/build-review.test.ts).
  assert.deepEqual([await mark('worker-a:0'), await mark('worker-a:1'), await mark('worker-b:0')], ['fc1a4fda6dc1', 'fc1a4fda6dc1', 'beaea4bbaa98']);
  // Of any length, as there. This value stands in both tests too.
  assert.equal(await mark('x'.repeat(600) + ':3'), 'a9d850334588');
  for (const none of [undefined, '', 7]) assert.equal(await mark(none), undefined);
  for (const none of [undefined, null, [], {}, {params: null}, {params: {_meta: null}}]) assert.equal(await threadMark(none), undefined);
});

test('the last thing each named worker did, with the bare name of what it touched', t => {
  const h = home(t);
  h.log('one', {mark: A, tool: 'pc_read', path: 'C:\\Users\\someone\\private\\notes.md'}, {mark: B, tool: 'pc_exec', program: 'C:\\Program Files\\nodejs\\node.exe', op: 'secret-op'},
    {mark: other, tool: 'pc_write', path: 'D:/other/thing.txt'}, {mark: A, tool: 'pc_edit', path: 'src/parser.ts'});
  h.log('two', {tool: 'pc_read', path: 'no-mark.txt'});
  const seen = h.read([A, B]);
  assert.deepEqual(seen.sort((x, y) => x.at - y.at), [{mark: B, at: h.at(2), calls: 1, what: 'run', name: 'node'},
    {mark: A, at: h.at(4), calls: 2, what: 'edit', name: 'parser.ts'}]);
  assert.doesNotMatch(JSON.stringify(seen), /private|someone|Program|secret-op|other|thing/);
  accepted(seen);
  assert.deepEqual(h.read([]), []);
  assert.deepEqual(h.read(['123456789abc']), []);
});

test('however Ilson is reached, and also under a connection made anew, a worker is found by its mark', t => {
  const h = home(t);
  h.log('old', {mark: A, tool: 'pc_read', path: 'before.md'});
  for (const publicUrl of ['https://pc.example.ts.net', 'https://pc.example.ts.net:8443', 'https://ilson.example.com', null]) {
    writeFileSync(join(h.root, 'config.json'), publicUrl ? JSON.stringify({publicUrl}) : '{');
    assert.deepEqual(h.read([A]), [{mark: A, at: h.at(1), calls: 1, what: 'read', name: 'before.md'}], String(publicUrl));
  }
  h.log('new', {mark: A, tool: 'pc_edit', path: 'after.md'});
  assert.deepEqual(h.read([A]).map(w => [w.what, w.name, w.at]), [['edit', 'after.md', h.at(2)]]);
});

test('a full log that was put aside, many other connections and a clock that was set back hide nothing', t => {
  const h = home(t), last = mark => h.read([mark]).map(w => [w.name, w.calls]), file = h.log('one', {mark: A, tool: 'pc_read', path: 'a.txt'});
  assert.deepEqual(last(A), [['a.txt', 1]]);
  // Ilson keeps two full logs beside the one it writes.
  for (const older of ['.1', '.2']) {
    if (older === '.2') renameSync(file + '.1', file + '.2');
    renameSync(file, file + '.1');
    h.log('one', {mark: B, tool: 'pc_edit', path: `b${older}.txt`});
    assert.deepEqual([last(A), last(B)], [[['a.txt', 1]], [[`b${older}.txt`, Number(older.slice(1))]]], older);
  }
  for (let i = 0; i < 12; i++) h.log('other-' + i, {mark: other, tool: 'pc_read', path: 'c.txt'});
  assert.deepEqual([last(A), last(A)], [[['a.txt', 1]], [['a.txt', 1]]], 'and no call counts twice');
  h.log('one', {mark: A, tool: 'pc_edit', path: 'later.txt', time: new Date(start - 60_000)});
  assert.deepEqual(h.read([A]), [{mark: A, at: start - 60_000, calls: 2, what: 'edit', name: 'later.txt'}], 'what stands later in the log was done later');
});

test('every kind of call, and a name only where there is one to tell', t => {
  const h = home(t), last = row => { h.log('one', {mark: A, ...row}); const [{what, name}] = accepted(h.read([A])).workers; return name === undefined ? what : what + ' ' + name; };
  assert.equal(last({tool: 'pc_glob', path: 'src'}), 'find');
  assert.equal(last({tool: 'pc_grep'}), 'find');
  assert.equal(last({tool: 'pc_read', path: '.'}), 'read');
  assert.equal(last({tool: 'pc_view', path: 'renders/front view.png'}), 'view front view.png');
  assert.equal(last({tool: 'pc_write', path: 'D:\\작업\\보고서.md'}), 'edit 보고서.md');
  assert.equal(last({tool: 'pc_exec', shell: 'pwsh', scriptLength: 40}), 'run pwsh');
  assert.equal(last({tool: 'pc_exec', program: 'python'}), 'run python');
  assert.equal(last({tool: 'pc_exec', program: 'tools/build.exe'}), 'run build');
  assert.equal(last({tool: 'pc_job', ref: 'ERX0K-zH'}), 'wait');
  assert.equal(last({tool: 'pc_code'}), 'script');
  assert.equal(last({tool: 'pc_exec', catalog: 'brw/render_start'}), 'tool brw');
  assert.equal(last({tool: 'pc_exec', catalog: 'brw/[redacted]'}), 'tool brw');
  assert.equal(last({tool: 'pc_exec', catalog: 'skills/slop-rewrite'}), 'skill slop-rewrite');
  // Cut off or hidden by Ilson, or no name at all.
  assert.equal(last({tool: 'pc_read', path: 'C:/' + 'long/'.repeat(30).slice(0, 117)}), 'read');
  assert.equal(last({tool: 'pc_read', path: 'C:/keys/[redacted]'}), 'read');
  assert.equal(last({tool: 'pc_read', path: 'C:/' + 'x'.repeat(90)}), 'read');
  assert.equal(last({tool: 'pc_read', path: 'a\u202etxt.exe'}), 'read');
});

test('a script counts as one call, and what it calls shows as what the worker does now', t => {
  const h = home(t);
  h.log('one', {mark: A, tool: 'pc_read', path: 'a.txt'}, ...Array.from({length: 5}, (_, i) => ({mark: A, fromScript: true, tool: 'pc_write', path: `part-${i}.txt`})));
  assert.deepEqual(h.read([A]), [{mark: A, at: h.at(6), calls: 1, what: 'edit', name: 'part-4.txt'}]);
  h.log('one', {mark: A, tool: 'pc_code'});
  assert.deepEqual(h.read([A]), [{mark: A, at: h.at(7), calls: 2, what: 'script'}]);
  // A script that is still in its first calls has made no finished call of its own.
  h.log('one', {mark: B, fromScript: true, tool: 'pc_read', path: 'b.txt'});
  assert.deepEqual(h.read([B]), [{mark: B, at: h.at(8), calls: 1, what: 'read', name: 'b.txt'}]);
});

test('a missing, old, damaged or very large log is no trouble', t => {
  const h = home(t);
  assert.deepEqual(h.read([A]), [], 'no Ilson on this PC');
  const file = h.log('one', '{"time":"2026-12-25T12:0', '\n', `{"mark":"${A}"}\n`, `null ${A}\n`, {mark: A, tool: 'unknown'}, {mark: [A], tool: 'pc_read'}, {time: 'never', mark: A, tool: 'pc_read'});
  assert.deepEqual(h.read([A]), []);
  h.log('one', {mark: A, tool: 'pc_read', path: 'good.txt'}, `{"mark":"${A}","tool":"pc_read","time":"2026-12-25T12:00:59Z"`);
  assert.deepEqual(h.read([A]).map(w => w.name), ['good.txt'], 'a row that is still being written does not count');
  // Only the end of a large log is read, and its first line there can be cut off.
  writeFileSync(file, (JSON.stringify({time: new Date(start), mark: A, tool: 'pc_read', path: 'early.txt'}) + '\n').repeat(60_000) +
    JSON.stringify({time: new Date(start + 5000), mark: A, tool: 'pc_view', path: 'late.png'}) + '\n');
  utimesSync(file, start / 1000, start / 1000);
  const began = performance.now(), [large] = h.read([A]);
  assert(performance.now() - began < 1000);
  assert.deepEqual([large.name, large.at], ['late.png', start + 5000]);
  assert(large.calls > 20_000 && large.calls < 60_001, String(large.calls));
  accepted([large]);
  assert.deepEqual(h.read([A], 13 * 3600_000), [], 'nobody has worked there for half a day');
});
