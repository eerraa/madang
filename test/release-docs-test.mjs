// Relative links in each published document set must resolve inside that set. Temporary folders only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { skillFiles } from '../install-skill.mjs';

const REPO = resolve(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'madang-release-docs-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
let count = 0;
const folder = () => join(tmp, String(++count));
const docs = (...args) => spawnSync(process.execPath, [join(REPO, 'test/docs-test.mjs'), ...args],
  { encoding: 'utf8', windowsHide: true, timeout: 30000 });
const write = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
};
const copy = (root, names) => {
  for (const name of names) cpSync(join(REPO, name), join(root, name), { recursive: true });
  return root;
};
const loose = ['START-HERE.md', 'START-HERE.ko.md', 'INSTALL-AGENT.md', 'INSTALL-AGENT.ko.md'];

// The 0.0.21 entry points linked to the setup guide, which neither the loose files nor the Skill ZIP carry.
const pair = (stem, en, ko, name = basename(stem)) => ({
  [stem + '.md']: `**English** | [한국어](${name}.ko.md)\n\n# Title\n\n## ChatGPT\n\n${en}\n`,
  [stem + '.ko.md']: `[English](${name}.md) | **한국어**\n\n# 제목\n\n## ChatGPT\n\n${ko}\n`,
});
const old = () => ({
  ...pair('START-HERE', 'The [setup guide](docs/setup.md#chatgpt) and [agent guide](INSTALL-AGENT.md).',
    '[설정 안내](docs/setup.ko.md#chatgpt)와 [에이전트 안내](INSTALL-AGENT.ko.md).'),
  ...pair('INSTALL-AGENT', 'Read [the start](START-HERE.md#chatgpt).', '[시작](START-HERE.ko.md#chatgpt)을 읽습니다.'),
});
const skill = () => ({
  ...pair('skills/README', 'See [the skill](madang/SKILL.md).', '[스킬](madang/SKILL.md)을 봅니다.'),
  'skills/madang/SKILL.md': '# Skill\n\nRead [lead](references/lead.md).\n',
  'skills/madang/references/lead.md': '# Lead\n',
});

test('loose set from 0.0.21 reports the missing setup guide in both languages', () => {
  const r = docs('--loose', write(folder(), old()));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /FAIL START-HERE\.md: missing link target docs\/setup\.md#chatgpt/);
  assert.match(r.stderr, /FAIL START-HERE\.ko\.md: missing link target docs\/setup\.ko\.md#chatgpt/);
});

test('Skill ZIP from 0.0.21 reports the missing setup guide', () => {
  const r = docs('--skill', write(folder(), { ...old(), ...skill() }));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /missing link target docs\/setup\.md#chatgpt/);
  assert.match(r.stderr, /missing link target docs\/setup\.ko\.md#chatgpt/);
});

test('the setup guide link resolves once the manuals travel with the entry points', () => {
  const root = write(folder(), { ...old(), ...skill(),
    ...pair('docs/setup', 'Setup.', '설정.') });
  const r = docs('--skill', root);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^PASS skill: 3 bilingual pairs/);
});

test('a missing heading, Korean copy or skill page fails', () => {
  const files = { ...old(), ...skill() };
  files['START-HERE.md'] = files['START-HERE.md'].replace('docs/setup.md#chatgpt', 'INSTALL-AGENT.md#preflight');
  files['START-HERE.ko.md'] = files['START-HERE.ko.md'].replace('docs/setup.ko.md#chatgpt', 'INSTALL-AGENT.ko.md#chatgpt');
  delete files['skills/README.ko.md'];
  delete files['skills/madang/references/lead.md'];
  const r = docs('--skill', write(folder(), files));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /FAIL START-HERE\.md: missing heading for INSTALL-AGENT\.md#preflight/);
  assert.doesNotMatch(r.stderr, /START-HERE\.ko\.md/);
  assert.match(r.stderr, /FAIL skills\/README\.ko\.md: missing file/);
  assert.match(r.stderr, /FAIL skills[\\/]madang[\\/]SKILL\.md: missing link target references\/lead\.md/);
});

test('standalone skill cannot ship an unreachable reference', () => {
  const root = copy(folder(), [...loose, 'skills']);
  write(root, {'skills/madang/references/unused.md': '# Orphan'});
  const r = docs('--skill', root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unused\.md: unreachable from SKILL\.md/);
});

test('skill references must name real sections of the client manuals', () => {
  const root = copy(folder(), full());
  write(root, {'skills/madang/references/agents.md': 'See “Missing section” in `agents.md`.'});
  const r = docs(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing section “Missing section” in agents\.md/);
});

const full = () => [...loose, 'README.md', 'README.ko.md', 'LICENSE', 'skills', 'docs'];
const page = (root, name, edit) => write(root, { [name]: edit(readFileSync(join(root, name), 'utf8')) });

// Each set lives in tmp/<n>, so ../outside.md exists one level up and used to pass.
test('relative links cannot leave the tested folder, even encoded or as a drive path', () => {
  writeFileSync(join(tmp, 'outside.md'), '# Outside\n');
  const escapes = ['../outside.md', '%2E%2E/outside.md', '..%2Foutside.md#outside', 'docs/../../outside.md', 'C:/Windows/win.ini'];
  const links = escapes.map(link => `[x](${link})`).join(' ');
  const r = docs('--loose', write(folder(), { ...old(), ...pair('START-HERE', links, links) }));
  assert.equal(r.status, 1, r.stdout);
  // On Windows the drive path leaves the folder; elsewhere it is a missing relative file.
  for (const name of ['START-HERE.md', 'START-HERE.ko.md']) for (const link of escapes) {
    assert.ok([`FAIL ${name}: invalid link ${link}: leaves the tested folder`, `FAIL ${name}: missing link target ${link}`]
      .some(line => r.stderr.includes(line)), `${name} ${link}\n${r.stderr}`);
  }
  assert.match(r.stderr, /invalid link \.\.\/outside\.md: leaves the tested folder/);
  assert.match(r.stderr, /invalid link %2E%2E\/outside\.md: leaves the tested folder/);
});

test('a ../ link that stays inside the tested folder passes', () => {
  const files = { ...old(), ...skill(), ...pair('docs/setup', 'Setup.', '설정.') };
  files['skills/madang/references/lead.md'] = '# Lead\n\nBack to [the skill](../SKILL.md#skill) or [setup](../../../docs/%2E%2E/docs/setup.md#chatgpt).\n';
  files['skills/README.md'] = files['skills/README.md'].replace('madang/SKILL.md', 'madang/references/../SKILL.md#skill');
  const r = docs('--skill', write(folder(), files));
  assert.equal(r.status, 0, r.stderr);
});

test('headings are checked in linked Markdown outside the indexed documents', () => {
  const files = { ...old(), 'notes.md': '# Notes\n\n## Kept\n' };
  files['INSTALL-AGENT.md'] += '\n[kept](notes.md#kept) [again](./notes.md#notes) [gone](notes.md#gone)\n';
  files['INSTALL-AGENT.ko.md'] += '\n[유지](notes.md#kept)\n';
  const r = docs('--loose', write(folder(), { ...files, ...pair('START-HERE', '[a](INSTALL-AGENT.md)', '[a](INSTALL-AGENT.ko.md)') }));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /FAIL INSTALL-AGENT\.md: missing heading for notes\.md#gone/);
  assert.doesNotMatch(r.stderr, /#kept|#notes|INSTALL-AGENT\.ko\.md/);
});

test('section citations are checked in both orders and in SKILL.md', () => {
  const root = copy(folder(), full());
  page(root, 'skills/madang/references/enroll.md', text => text.replace('“Which key a command uses”', '“Which key is gone”'));
  page(root, 'skills/madang/SKILL.md', text => text + '\nSee “Missing entry section” in `./docs/usage.md`.\n');
  const r = docs(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /FAIL skills\/madang\/references\/enroll\.md: missing section “Which key is gone” in reference\.md/);
  assert.match(r.stderr, /FAIL skills\/madang\/SKILL\.md: missing section “Missing entry section” in usage\.md/);
  // Unchanged inverted and ordinary citations still resolve.
  assert.doesNotMatch(r.stderr, /Which key a command uses|Named mail commands|Agents in a room/);
});

// install.mjs renders the skill with the absolute client folder in code spans, not as Markdown links.
test('installed CLI documents pass with rendered absolute manual references', () => {
  const root = copy(join(tmp, 'client folder ' + ++count), full());
  for (const [name, data] of skillFiles(root)) writeFileSync(join(root, 'skills/madang', name), data);
  const enroll = readFileSync(join(root, 'skills/madang/references/enroll.md'), 'utf8');
  assert.ok(enroll.includes(`\`${root}/docs/reference.md\``) || enroll.includes('`reference.md`'), 'rendered or bare manual name');
  assert.ok(readFileSync(join(root, 'skills/madang/references/lead.md'), 'utf8').includes(root), 'rendered client path');
  const passing = docs(root);
  assert.equal(passing.status, 0, passing.stderr);
  page(root, 'skills/madang/references/agents.md', text => text.replace('“Agents in a room”', '“Agents gone”'));
  const failing = docs(root);
  assert.equal(failing.status, 1, failing.stdout);
  assert.match(failing.stderr, /FAIL skills\/madang\/references\/agents\.md: missing section “Agents gone” in lead-agents\.md/);
  assert.doesNotMatch(failing.stderr, /link/);
});

test('an empty or missing folder fails instead of passing', () => {
  for (const mode of ['--loose', '--skill']) {
    const r = docs(mode, join(tmp, 'absent'));
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /FAIL START-HERE\.md: missing file/);
  }
  assert.equal(docs(folder()).status, 1);
});

test('release modes need a folder', () => {
  for (const args of [['--loose'], ['--skill'], ['--other', tmp], [tmp, tmp]]) assert.equal(docs(...args).status, 2, args.join(' '));
});

// The current source must pass as each release set. Mirrors packaging/release.ps1.
test('current loose release documents', () => {
  const r = docs('--loose', copy(folder(), loose));
  assert.equal(r.status, 0, r.stderr);
});

test('current Skill ZIP documents', () => {
  const root = copy(folder(), [...loose, 'LICENSE', 'install-skill.mjs', 'skills']);
  // Madang 0.4: SKILL.md plus five references; Dot workers replaced thread sessions.
  assert.deepEqual(readdirSync(join(root, 'skills/madang/references')).sort(),
    ['agents.md', 'dot.md', 'enroll.md', 'lead.md', 'recovery.md']);
  const r = docs('--skill', root);
  assert.equal(r.status, 0, r.stderr);
});

test('current source as installed, Lead or Windows documents', () => {
  const r = docs();
  assert.equal(r.status, 0, r.stderr);
});
