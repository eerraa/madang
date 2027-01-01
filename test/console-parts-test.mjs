// The parts of the console's larger scripts: each is one creating function that names no variable of another part, and the
// script puts them together in the order of src/console-script.mts. Also the reader by itself, without a page.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {assemble, partsOf, scripts} from '../src/console-script.mts';
import {creator} from './console-source.mjs';

const root = join(import.meta.dirname, '..'), dir = join(root, 'src', 'console');
const creatorOf = part => 'create' + part.split('/').at(-1).replace(/^./, c => c.toUpperCase());

test('every part is served, once and as one function', () => {
  const listed = new Set(scripts.flatMap(partsOf));
  const folders = readdirSync(dir, {withFileTypes: true}).filter(e => e.isDirectory()).map(e => e.name);
  for (const folder of folders) for (const file of readdirSync(join(dir, folder)))
    assert.ok(listed.has(folder + '/' + file.replace('.js.txt', '')), folder + '/' + file + ' is in no script');
  for (const script of scripts) {
    const parts = partsOf(script), text = assemble(script, part => '<' + part + '>');
    assert.deepEqual([...text.matchAll(/<([^>]+)>/g)].map(m => m[1]), [...parts]);
    assert.equal(parts.at(-1), script, 'the part that starts the script comes last');
    for (const part of parts) {
      const source = readFileSync(join(dir, part + '.js.txt'), 'utf8');
      const name = part === script ? 'start' + script[0].toUpperCase() + script.slice(1) : creatorOf(part);
      const statements = source.split('\n').filter(line => /^[^\s/})]/.test(line));
      assert.equal(statements.length, 1, part + ' has statements outside its function: ' + statements.join(' | '));
      assert.ok(statements[0].startsWith(`function ${name}(`), part);
    }
  }
});

// The type checker knows every name of the browser. Whatever else a part names without being handed it is another part's.
test('no part uses a variable it was not handed', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'madang-parts-'));
  t.after(() => rmSync(temp, {recursive: true, force: true}));
  const files = [];
  for (const part of new Set(scripts.flatMap(partsOf))) {
    const file = join(temp, part.replace('/', '-') + '.js');
    // A module, so that the files do not see each other.
    writeFileSync(file, readFileSync(join(dir, part + '.js.txt'), 'utf8') + 'export {};\n');
    files.push(file);
  }
  mkdirSync(join(temp, 'none'));
  const out = await new Promise(done => execFile(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--ignoreConfig',
    '--noEmit', '--allowJs', '--checkJs', '--strict', 'false', '--target', 'es2024', '--module', 'es2022', '--lib', 'es2024,dom,dom.iterable',
    '--types', '', '--typeRoots', join(temp, 'none'), '--pretty', 'false', ...files], {maxBuffer: 2 ** 26}, (error, stdout) => done(stdout)));
  // Several numbers for the same thing: some names, such as $, get an error with advice of its own.
  const unknown = [...out.matchAll(/([\w-]+)\.js\((\d+),\d+\): error TS\d+: (?:Cannot find name|No value exists in scope for the shorthand property) '([^']+)'/g)]
    .map(m => [m[1], m[3], m[2]]);
  // Only the part that starts a script knows the others, by their creating functions.
  for (const [part, name, line] of unknown) {
    const made = scripts.includes(part) ? partsOf(part).slice(0, -1).map(creatorOf) : [];
    assert.ok(made.includes(name), `${part} line ${line} uses ${name}`);
  }
  for (const script of scripts) assert.deepEqual([...new Set(unknown.filter(u => u[0] === script).map(u => u[1]))].sort(),
    partsOf(script).slice(0, -1).map(creatorOf).sort(), 'the checker ran and found the parts of ' + script);
});

// { a, b: c, get d() {…}, ...e } → names before the colon, and names after it.
const entries = text => text.replace(/\/\/.*$/gm, '').replace(/(?:get )?(\w+)\(\) \{[^}]*\}/g, '$1').split(',').map(x => x.trim()).filter(Boolean)
  .map(x => x.split(':').map(y => y.trim().split(' ')[0]));

test('what a part takes from another is what that one offers', () => {
  const wrong = [];
  for (const script of scripts) {
    const parts = partsOf(script), source = Object.fromEntries(parts.map(p => [p, readFileSync(join(dir, p + '.js.txt'), 'utf8')]));
    const start = source[script], offers = new Map();
    for (const part of parts.slice(0, -1)) {
      const [, body] = source[part].match(/\n  return \{((?:[^{}]|\{[^{}]*\})*)\};\n\}\n$/) || assert.fail(part + ' returns no list of names');
      const names = entries(body).map(([name]) => name);
      offers.set(part.split('/').at(-1), new Set(names.flatMap(n => n.startsWith('...') ? [...offers.get(n.slice(3))] : [n])));
    }
    const now = start.match(/\n  const now = \{\n([\s\S]*?)\n  \};\n/);
    if (now) offers.set('now', new Set([...now[1].matchAll(/get (\w+)\(\)/g)].map(m => m[1])));
    for (const part of parts) {
      const text = source[part].replace(/^\s*\/\/.*$/gm, '');
      for (const [, names, from] of text.matchAll(/\n  const \{([^{}]*)\} = (\w+)(?:\(\))?;/g)) {
        const offered = offers.get(from.replace(/^create(.)/, (_, c) => c.toLowerCase()));
        if (offered) for (const [name] of entries(names)) if (!offered.has(name)) wrong.push(`${part} takes ${name} from ${from}`);
      }
      if (part !== script) for (const [, name] of text.matchAll(/\bnow\.(\w+)/g)) if (offers.has('now') && !offers.get('now').has(name)) wrong.push(`${part} reads now.${name}`);
    }
    for (const [name, offered] of offers) {
      for (const [, member] of start.matchAll(new RegExp('(?<![\\w.$])' + name + '\\.(\\w+)', 'g'))) if (!offered.has(member)) wrong.push(`${script} uses ${name}.${member}`);
      const part = parts.find(p => p.split('/').at(-1) === name && p !== script);
      const takes = part && source[part].match(/\nfunction \w+\(\{([^{}]*)\}\) \{/)?.[1];
      const given = part && start.match(new RegExp('\\n  const ' + name + ' = ' + creatorOf(part) + '\\(\\{([\\s\\S]*?)\\n?\\s?\\}\\);\\n'))?.[1];
      // What has a default of its own need not be handed over.
      if (takes) for (const [need] of entries(takes.replace(/\b\w+ = (?:\([^)]*\)|\w+) => \w+\([^)]*\)/g, ''))) if (!new RegExp('(^|[\\s,{])' + need + '([\\s,:(]|$)').test(given || '')) wrong.push(`${part} is not handed ${need}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('what the messages say of each other follows an older page, a new answer and another room', () => {
  const task = {id: 'm9', kind: 'INSTRUCTION', from: 'pc', to: 'a'}, word = {id: 'm10', kind: 'REPORT', from: 'a', to: 'pc', replyTo: 'm9'};
  const done = {id: 'm11', kind: 'DONE', from: 'a', to: 'pc', replyTo: 'm9', body: 'Done.'};
  const now = {room: {messages: [word], targets: [{id: 'a'}]}};
  const record = creator('app/record')({dom: {}, words: {OWNER: 'owner', DOT_AGENT: /^dw/, PART_STATES: new Set()}, now, fleet: {isPC: target => target?.id === 'a'}});
  const said = () => [record.find('m9')?.id, record.isProgress(word), now.room && record.resultOf(task)?.id, now.room && record.taskMessages('m10').map(m => m.id)];
  assert.deepEqual(said(), [undefined, false, undefined, ['m10']]);
  // An older page puts a longer list into the same room.
  now.room.messages = [task, word];
  assert.deepEqual(said(), ['m9', false, 'm10', ['m9', 'm10']]);
  now.room = {...now.room, messages: [task, word, done]};
  assert.deepEqual(said(), ['m9', true, 'm11', ['m9', 'm10', 'm11']]);
  assert.equal(record.standing(done), done);
  now.room = {...now.room, targets: []};
  assert.equal(record.resultOf(task), null, 'its sender is no PC agent of this room any more');
  now.room = null;
  assert.deepEqual(said(), [undefined, false, null, null]);
});

function reading({busy = false} = {}) {
  const f = {job: 'a', list: 'rooms', gone: false, hidden: false, signedIn: true, asked: [], waits: [], shown: [], errors: [], manual: 0, room: null};
  f.answer = path => path.startsWith('rooms') ? {mark: 'L', rooms: []}
    : {mark: 'R', job: f.job, revision: 1, participants: {dotWorkers: busy ? [{state: 'busy'}] : []}};
  f.reader = creator('app/reader')({
    async request(path, _, token) { f.asked.push(path); return f.answer(path, token); },
    getSelection: () => ({signedIn: f.signedIn, busy: false, list: f.list, job: f.job, path: f.job && 'room?job=' + f.job, revision: f.room?.job === f.job ? f.room.revision : null, gone: f.gone}),
    isHidden: () => f.hidden, begin(manual) { f.manual += manual; }, noteProject() {},
    lacks: () => f.lacks?.() ?? false,
    renderRooms() { f.onList?.(); return 'place'; },
    changeable: () => f.old || [],
    renderRoom(next, how) { f.room = next; f.shown.push([next.job, how]); },
    failed(error) { f.errors.push(error.message); },
    setTimer: (run, ms) => f.waits.push(ms), clearTimer() {},
  });
  return f;
}

test('a quiet room costs one request, a busy one is asked for again, and a refresh by hand gets everything', async () => {
  const quiet = reading();
  await quiet.reader.refresh();
  assert.deepEqual(quiet.asked, ['rooms', 'room?job=a']);
  const usual = quiet.answer;
  quiet.answer = path => path.startsWith('rooms') ? {same: true, roomSame: true} : usual(path);
  await quiet.reader.refresh();
  assert.deepEqual(quiet.asked.slice(2), ['rooms?since=L&roomSince=R']);
  assert.deepEqual(quiet.shown.at(-1), ['a', {kept: 'place', sameRoom: true, questionId: null}]);
  quiet.answer = usual;
  await quiet.reader.refresh(true);
  assert.deepEqual([quiet.asked.slice(3), quiet.manual], [['rooms', 'room?job=a'], 1]);
  quiet.reader.clear();
  await quiet.reader.refresh();
  assert.deepEqual(quiet.asked.slice(5), ['rooms', 'room?job=a'], 'nothing is kept after signing out');

  const busy = reading({busy: true});
  await busy.reader.refresh();
  await busy.reader.refresh();
  assert.deepEqual(busy.asked, ['rooms', 'room?job=a', 'rooms?since=L', 'room?job=a&since=R']);
});

test('a room that the list leaves out is asked for by its name before the list is shown', async () => {
  const f = reading();
  let lists = 0;
  f.lacks = () => f.list === 'rooms' && !!(f.list = 'rooms?job=a');
  f.onList = () => { lists++; };
  await f.reader.refresh();
  assert.deepEqual([f.asked, lists], [['rooms', 'rooms?job=a', 'room?job=a'], 1]);
  await f.reader.refresh();
  assert.deepEqual(f.asked.slice(3), ['rooms?job=a&since=L&roomSince=R', 'room?job=a&since=R'], 'and from then on at once');
});

test('older cards that can have changed are asked for with the answer that brought something new, and shown together with it', async () => {
  const f = reading(), usual = f.answer, OLD = 'room-older?job=a&ids=m1,m2';
  f.old = ['m1', 'm2'];
  f.answer = path => path.startsWith('room-older') ? {messages: [{id: 'm1'}]} : usual(path);
  await f.reader.refresh();
  assert.deepEqual([f.asked, f.room.old], [['rooms', 'room?job=a', OLD], [{id: 'm1'}]]);
  // Nothing new: neither with an answer that still holds, nor without one.
  const none = f.answer;
  f.answer = path => path.startsWith('rooms') ? {same: true} : {same: true};
  await f.reader.refresh();
  f.answer = path => path.startsWith('rooms') ? {same: true, roomSame: true} : assert.fail(path);
  await f.reader.refresh();
  assert.deepEqual([f.asked.slice(3), f.shown.length], [['rooms?since=L&roomSince=R', 'room?job=a&since=R', 'rooms?since=L&roomSince=R'], 3]);
  // Not reached: the whole is asked for again, or these cards would stay as they were.
  f.answer = path => { if (path.startsWith('room-older')) throw Error('offline'); return usual(path); };
  await f.reader.refresh();
  assert.deepEqual([f.errors, f.shown.length], [['offline'], 3]);
  f.answer = none;
  f.asked.length = 0;
  await f.reader.refresh();
  assert.deepEqual([f.asked, f.shown.length], [['rooms?since=L', 'room?job=a', OLD], 4]);
  // Another room was opened meanwhile.
  let late;
  f.answer = path => path.startsWith('room-older') ? new Promise(done => { late = () => done({messages: []}); }) : usual(path);
  const first = f.reader.refresh();
  while (!late) await new Promise(setImmediate);
  Object.assign(f, {job: 'b', old: [], answer: usual});
  await f.reader.refresh();
  late();
  await first;
  assert.deepEqual(f.shown.slice(4).map(([job]) => job), ['b']);
});

test('an answer for a room that is no longer open is not shown', async () => {
  const f = reading();
  let late;
  const usual = f.answer;
  f.answer = path => path.startsWith('rooms') ? usual(path) : new Promise(done => { late = () => done(usual(path)); });
  const first = f.reader.refresh();
  while (!late) await new Promise(setImmediate);
  const answer = late;
  f.job = 'b';
  f.answer = usual;
  await f.reader.refresh();
  answer();
  await first;
  assert.deepEqual(f.shown.map(([job, how]) => [job, how.sameRoom]), [['b', true]]);
  // The list may choose another room, and one deleted meanwhile is left alone.
  f.onList = () => { f.job = 'c'; };
  await f.reader.refresh();
  assert.deepEqual([f.shown.at(-1)[0], f.shown.at(-1)[1].sameRoom], ['c', false]);
  f.gone = true;
  await f.reader.refresh();
  assert.deepEqual([f.shown.length, f.errors], [2, []]);
  // An older snapshot than the one on screen is an error, not a step back.
  f.gone = false;
  f.room.revision = 5;
  await f.reader.refresh();
  assert.deepEqual(f.errors, ['Invalid room snapshot']);
});

test('the pace: slower while nobody touches the page, nothing while hidden or signed out, at once when seen again', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 1e9});
  const f = reading();
  await f.reader.refresh();
  t.mock.timers.setTime(1e9 + 60000);
  await f.reader.refresh();
  t.mock.timers.setTime(1e9 + 600000);
  await f.reader.refresh();
  assert.deepEqual(f.waits, [6000, 15000, 60000]);
  const before = f.asked.length;
  f.reader.touch();
  assert.equal(f.asked.length, before + 1, 'touched after a rest, it asks at once');
  f.reader.touch();
  assert.equal(f.asked.length, before + 1, 'and not twice');
  f.hidden = true;
  f.reader.lookAgain();
  await new Promise(setImmediate);
  await f.reader.refresh();
  assert.deepEqual([f.asked.length, f.waits.length, f.shown.length], [before + 1, 3, 3], 'hidden: cancelled, and nothing planned');
  f.hidden = false;
  f.reader.lookAgain();
  assert.equal(f.asked.length, before + 2);
  f.reader.stop();
  f.signedIn = false;
  await f.reader.refresh(true);
  f.reader.schedule();
  assert.deepEqual([f.asked.length, f.waits.length], [before + 2, 3]);
});
