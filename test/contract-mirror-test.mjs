// Lists kept by hand in files that cannot import the server's: the CLI ships on its own, and the two pages run in a
// browser without a build step. Each copy must equal its source, so adding a model or a state in one place fails here
// until every copy follows. Reads source text only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import * as contract from '../src/dot/workers.mts';
import {NEEDS,describedScope} from '../src/dot/direct.mts';
import {read as consoleFile} from './console-source.mjs';

const read = path => path.startsWith('src/console/') ? consoleFile(path.slice(12)) : readFileSync(join(import.meta.dirname, '..', path), 'utf8');
// The literal after `const NAME =` (or `NAME:` inside an object): an array, a RegExp, a string or a number.
function literal(path, name) {
  const found = [...read(path).matchAll(new RegExp(`(?:const ${name} ?= ?|\\b${name}: ?)(\\[[^\\]]*\\]|/(?:\\\\.|[^/\\n])+/|'[^']*'|\\d+)`, 'g'))];
  assert.equal(found.length, 1, `${path} defines ${name} once`);
  const [, text] = found[0];
  return text.startsWith('/') ? text.slice(1, -1) : Function(`return ${text}`)();
}
const source = value => value instanceof RegExp ? value.source : Array.isArray(value) ? [...value] : value;
const same = (path, name, value) => assert.deepEqual(literal(path, name), source(value), `${path} ${name}`);

test('the CLI copies of the Dot worker contract equal src/dot/workers.mts', () => {
  const cli = 'cli/dot-args.mjs';
  same(cli, 'MODELS', contract.DOT_WORKER_MODELS);
  same(cli, 'EFFORTS', contract.DOT_WORKER_EFFORTS);
  same(cli, 'WORKER_ID', contract.DOT_WORKER_ID);
  same(cli, 'SCOPE_MAX', contract.DOT_SCOPE_MAX_BYTES);
  same(cli, 'ALIAS', contract.DOT_WORKER_ALIAS);
  same(cli, 'SPAWN_MOST', contract.DOT_SPAWN_MOST);
  same(cli, 'STATES', contract.DOT_WORKER_STATES);
  same(cli, 'QUIET_MINUTES', contract.DOT_WORKER_QUIET_MINUTES);
  same(cli, 'SCOPE_HEADER', contract.DOT_SCOPE_PREFIX);
  const ending = Function(`return ${read(cli).match(/^const ENDING=(\{[^}]*\});$/m)[1]}`)();
  assert.deepEqual(Object.fromEntries(NEEDS.map(needs => [needs, `Purpose: P. Material: M in project folder 'F'. ${ending[needs]}`])),
    Object.fromEntries(NEEDS.map(needs => [needs, describedScope({purpose: 'P', material: 'M', needs}, 'F')])));
  // The usage text offers exactly these values too.
  const usage = read(cli).match(/^ {2}spawn:'(.*)',$/m)[1];
  assert.ok(read(cli).includes(`--needs <${NEEDS.join('|')}>`));
  assert.ok(usage.includes(`[--model ${contract.DOT_WORKER_MODELS.join('|')}]`) && usage.includes(`--effort <${contract.DOT_WORKER_EFFORTS.join('|')}>`));
  assert.ok(read(cli).includes(`[--state <${contract.DOT_WORKER_STATES.join('|')}>]`));
});

test('the page copies of worker states equal src/dot/workers.mts', () => {
  same('host/ui/tabs/work.js', 'DW_STATES', contract.DOT_WORKER_STATES);
  same('host/ui/tabs/work.js', 'DW_ATTN', contract.DOT_WORKER_ATTENTIONS);
  same('src/console/app.js.txt', 'QUIET_MINUTES', contract.DOT_WORKER_QUIET_MINUTES);
});

test('the Console measures an addition by the limit of src/dot/look.ts, and has words for every reason why nothing can be added', () => {
  same('src/console/app.js.txt', 'ADDED_MAX', literal('src/dot/look.ts', 'ADDED_MAX'));
  const reasons = read('src/dot/look.ts').match(/type NoAddition=(.*);/)[1].split('|').map(name => name.slice(1, -1));
  const [, rows] = read('src/console/app.js.txt').match(/NO_ADDITION = new Map\(localize\(\[([^]*?)\n {2}\]\)\)/);
  // What the device may do is the Console API's to say.
  assert.deepEqual([...rows.matchAll(/^ {4}\['(\w+)'/gm)].map(m => m[1]), [...reasons, 'device']);
});

// The table both pages take their names from.
const words = () => Function(`return ${read('src/console/language.js.txt').match(/const words = (\{[\s\S]*?\n {2}\});/)[1]}`)();
test('every state, attention and level has one Korean and one English name, shared by both pages', () => {
  const table = words(), values = kind => table[kind].map(([value]) => value).sort();
  assert.deepEqual(values('worker'), [...contract.DOT_WORKER_STATES].sort());
  assert.deepEqual(values('attention'), [...contract.DOT_WORKER_ATTENTIONS].sort());
  assert.deepEqual(values('effort'), literal('host/ui/core/dom.js', 'EFFORTS').sort());
  for (const rows of Object.values(table)) for (const [value, ko, en] of rows) assert.ok(/[가-힣]/.test(ko) && /^[A-Z][A-Za-z ]+$/.test(en), value);
  // No page keeps a name of its own for them.
  for (const path of ['host/ui/core/dom.js', 'host/ui/tabs/work.js', 'host/ui/tabs/agents.js', 'src/console/app.js.txt', 'src/console/fleet.js.txt', 'src/console/history.js.txt'])
    assert.doesNotMatch(read(path), /'(?:매우 높음|종료됨|자는 중|결과 불확실|결과 확인 필요)', ?'(?:Extra high|Very high|Ended|Asleep|Outcome \w+)'/, path);
});
