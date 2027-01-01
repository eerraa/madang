// The Host's failures as This PC settings gets them: one Korean sentence for the owner, and a kind when the page has to
// tell failures apart. The sentences are translated by host/ui/errors.js and may be reworded freely; nothing may decide
// on them. Reads sources and calls the translation; no Host is started.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const root = join(import.meta.dirname, '..');
const read = path => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
// The modules whose failures or answers reach the settings page.
const HOST = ['control', 'owner-key', 'owner-rpc', 'owner-admin', 'pairing', 'dots', 'main', 'platform', 'providers', 'ilson', 'lead-broker', 'cloud'].map(n => `host/${n}.mjs`);
const pages = readdirSync(join(root, 'host/ui'), {recursive: true}).map(f => 'host/ui/' + f.replaceAll('\\', '/')).filter(f => f.endsWith('.js'));
const window = {madangEnglish: true};
new Function('window', read('host/ui/errors.js'))(window);

// Korean words of the Host that are not failures or answers for the page.
const OTHER = new Set([
  // Native Windows pickers, in the language the page asked for.
  '마당에서 사용할 폴더를 선택하세요', '마당에서 사용할 폴더를 하나 이상 선택하세요', '프로그램|*.exe;*.cmd;*.ps1;*.js;*.mjs|모든 파일|*.*',
  // Task results for the Work Console; checked below.
  '실행기 요청이 거부되었거나 이 환경에서 승인할 수 없습니다. 이미 수행한 작업은 남아 있을 수 있습니다.',
  '도구가 선택한 실행 모드를 시작하거나 완료하지 못했습니다. 도구 버전, 로그인과 권한 설정을 확인하세요. 이미 수행한 작업은 남아 있을 수 있습니다.',
  // Joined with a tool name, a status or a list; checked whole below.
  '에서 허용하는 실행 인자와 값을 확인하세요. ', '에서 지원하는 추론 수준을 선택하세요.', '의 모델별 추론 수준을 확인하세요.',
  'Cloudflare 요청에 실패했습니다', '. 잠시 후 같은 이름으로 다시 시도하세요.',
]);

test('every Korean sentence of the Host has an English one', () => {
  const missing = [];
  for (const path of HOST) for (const [, raw] of read(path).matchAll(/'((?:[^'\\\n]|\\.)*[가-힣](?:[^'\\\n]|\\.)*)'/g)) {
    const text = raw.replace(/\\(.)/g, '$1');
    if (!OTHER.has(text) && window.madangError(text) === text) missing.push(`${path}: ${text}`);
  }
  assert.deepEqual(missing, []);
  for (const text of ['Codex에서 지원하는 추론 수준을 선택하세요.', 'Pi의 모델별 추론 수준을 확인하세요.',
    'Claude Code에서 허용하는 실행 인자와 값을 확인하세요. --model, --add-dir', 'Cloudflare 요청에 실패했습니다 (502). 잠시 후 같은 이름으로 다시 시도하세요.'])
    assert.doesNotMatch(window.madangError(text), /[가-힣]/, text);
});

test('every translation is of a sentence somebody still says', () => {
  const files = (dir, re) => readdirSync(join(root, dir), {recursive: true}).map(f => (dir + '/' + f).replaceAll('\\', '/').replace(/^\.\//, '')).filter(f => re.test(f));
  const errors = ['host/ui/errors.js', 'src/console/errors.js.txt'];
  const sources = [...files('host', /\.(mjs|js)$/), ...files('src', /\.(ts|mts|txt)$/), ...readdirSync(root).filter(f => f.endsWith('.mjs'))]
    .filter(f => !errors.includes(f)).map(read).join('\n');
  const text = raw => raw.replace(/\\(.)/g, '$1');
  // What a PC says about a task is checked below.
  const page = read(errors[0]), console_ = read(errors[1]).replace(/const PC = [^]*?\n  \];/, '');
  const said = [...[...page.slice(0, page.indexOf('const workerCodes')).matchAll(/^    '((?:[^'\\]|\\.)*)': '/gm)].map(m => m[1]),
    ...[...console_.matchAll(/^    \['((?:[^'\\]|\\.)*[가-힣](?:[^'\\]|\\.)*)', '/gm)].map(m => m[1])];
  assert.ok(said.length > 150, String(said.length));
  assert.deepEqual([...new Set(said)].filter(raw => !sources.includes(raw) && !sources.includes(text(raw))), []);
});

test('what a PC writes itself about a task is shown in the language of the console', async () => {
  const {turnErrors} = await import('../host/providers.mjs'), {executionError} = await import('../device/task.mjs');
  const said = [...Object.values(turnErrors), executionError('agent', 'codex', {permission: 'read'}), executionError('agent', 'other', {permission: 'access'}),
    ...['denied', 'expired', 'cancelled'].map(state => `Operation not executed (${state}).`), 'Could not confirm push. Check the destination before resubmitting.', 'Could not confirm deploy. Check the destination before resubmitting.'];
  const take = (path, ...patterns) => { for (const re of patterns) for (const [, raw] of read(path).matchAll(re)) said.push(raw.replaceAll('\\n', '\n').replace(/\\(.)/g, '$1')); };
  // Every progress line, and every body that is not made of anything but a sentence.
  for (const path of ['host/claude-turn.mjs', 'host/codex-turn.mjs', 'host/provider-sessions.mjs']) take(path, /'([^'\n]*[가-힣][^'\n]*)'/g);
  for (const path of ['host/runtime.mjs', 'host/providers.mjs', 'host/work-relay.mjs', 'device/dispatcher.mjs'])
    take(path, /onProgress\??\.?\('([^']+)'\)/g, /'BLOCKED', (?:denied \|\| )?'([^']+)'/g, /check\.error = '([^']*[가-힣][^']*)'/g, /\bbody: ?'([^']+)'/g, /\bbody = '([^']+)'/g);
  assert.ok(said.length > 50, String(said.length));
  const source = read('src/console/errors.js.txt');
  for (const madangEnglish of [false, true]) {
    const window = {madangEnglish};
    new Function('window', source)(window);
    assert.deepEqual(said.filter(text => /[가-힣]/.test(window.madangPcText(text)) === madangEnglish), []);
    assert.equal(window.madangPcText('The agent wrote this.\n' + said[0]), 'The agent wrote this.\n' + said[0]);
  }
  // And no sentence stays there that no PC says any more.
  const files = ['claude-turn', 'codex-turn', 'provider-sessions', 'runtime', 'providers', 'work-relay'].map(n => `host/${n}.mjs`), all = said.join('\n') + [...files, 'device/dispatcher.mjs', 'console-operations.mjs'].map(read).join('\n');
  const pairs = new Function('return ' + /const PC = (\[[^]*?\n  \]);/.exec(source)[1])();
  assert.deepEqual(pairs.filter(pair => !pair.some(text => all.includes(text))), []);
});

test('a sentence for the owner is an InputError, and no code compares sentences', () => {
  for (const path of HOST) {
    const source = read(path);
    assert.doesNotMatch(source, /(?<![A-Za-z])Error\((?:'[^']*[가-힣]|names\[host\])/, `${path} throws a plain Error with a sentence for the owner`);
    assert.doesNotMatch(source, /includes\((?:e|error|err)\.message\)|\b(?:e|error|err)\.message *[!=]== *(?:'[^']*[가-힣]|[a-z]+Errors?\b)|test\((?:e|error|err)\.message\)/, `${path} compares a sentence`);
  }
  for (const path of pages.filter(p => !p.endsWith('/errors.js')))
    assert.doesNotMatch(read(path), /message *[!=]== *'[^']*[가-힣]|(?:msg|message|text) *[!=]== *serverText\(/, `${path} compares a sentence`);
});

test('every kind the page decides on is one the Host sends', async () => {
  const {pairErrors} = await import('../host/pairing.mjs');
  const {ownerErrors, dotStatusErrors} = await import('../host/owner-rpc.mjs');
  const {dotRoleErrors, dotDisconnectErrors} = await import('../host/dots.mjs');
  const named = new Set([pairErrors, ownerErrors, dotStatusErrors, dotRoleErrors, dotDisconnectErrors].flatMap(Object.keys));
  // The kind written after the sentence: ensure(…, 'sentence', 'kind') and new …Error(…, 'kind').
  for (const path of HOST) for (const [, kind] of read(path).matchAll(/, ?'([a-z_]+)'\);/g)) named.add(kind);
  const used = [];
  for (const path of pages) {
    const source = read(path);
    for (const [, list] of source.matchAll(/OWNER_FINAL = new Set\(\[([^\]]*)\]\)|\[([^\]]*)\]\.includes\(e\??\.kind\)/g).map(m => [0, m[1] ?? m[2]]))
      used.push(...[...list.matchAll(/'([a-z_]+)'/g)].map(m => m[1]));
    const pairs = source.match(/PAIR_KINDS = \{([^}]*)\}/)?.[1];
    if (pairs) used.push(...[...pairs.matchAll(/(\w+):/g)].map(m => m[1]));
    for (const [, kind] of source.matchAll(/\bkind === '([a-z_]+_[a-z_]+)'/g)) used.push(kind);
  }
  assert.ok(used.length >= 15, used.join());
  assert.deepEqual([...new Set(used)].filter(k => !named.has(k)), []);
});
