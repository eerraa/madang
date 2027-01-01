// Check the source, an installed client or an extracted release set. No Markdown renderer or network required.
//   node test/docs-test.mjs [folder]          source checkout, installed CLI, Lead ZIP or Windows ZIP documents
//   node test/docs-test.mjs --skill <folder>  extracted standalone Skill ZIP
//   node test/docs-test.mjs --loose <folder>  the four loose release documents
import { isUtf8 } from 'node:buffer';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const args = process.argv.slice(2);
const mode = args[0]?.startsWith('--') ? args.shift().slice(2) : 'full';
if (!['full', 'skill', 'loose'].includes(mode) || args.length > 1 || (mode !== 'full' && !args.length)) {
  console.error('Use node test/docs-test.mjs [--skill|--loose] [folder]');
  process.exit(2);
}
const root = args[0] ? resolve(args[0]) : resolve(import.meta.dirname, '..');
// A missing folder is reported through the expected files it should contain.
const markdown = dir => (statSync(resolve(root, dir), { throwIfNoEntry: false })?.isDirectory()
  ? readdirSync(resolve(root, dir), { recursive: true }) : [])
  .map(file => dir + '/' + file.replaceAll('\\', '/'))
  .filter(file => file.endsWith('.md') && !file.includes('/upstream/'));
// Release entry points travel without the manuals, so every relative link they keep must resolve in each set.
const entry = ['START-HERE', 'INSTALL-AGENT'];
const guides = new Set({
  full: ['README', ...entry, 'skills/README',
    ...['start', 'setup', 'connect-agents', 'usage', 'reference', 'development'].map(name => 'docs/' + name),
    ...markdown('docs').map(name => name.replace(/(?:\.ko)?\.md$/, ''))],
  skill: [...entry, 'skills/README'],
  loose: entry,
}[mode]);
const pairs = [...guides].map(name => [name + '.md', name + '.ko.md']);
const bilingual = new Set(pairs.flat());
const documents = new Map();
const fail = (name, message) => {
  console.error(`FAIL ${name}: ${message}`);
  process.exitCode = 1;
};
// URLs carry a scheme of two or more letters. A drive letter such as C: is a local path.
const external = link => /^(?:[a-z][\w+.-]+:|\/\/)/i.test(link);
// Resolve a relative link's file part, decoded, inside the tested folder. Links such as
// ../INSTALL-AGENT.md that stay inside are fine. Throws on bad encoding or an escape.
function linked(from, link) {
  const file = decodeURIComponent(link.split('#')[0]);
  if (!file) return from;
  const target = resolve(dirname(from), file);
  const part = relative(root, target);
  if (part === '..' || part.startsWith('..' + sep) || isAbsolute(part)) throw new Error('leaves the tested folder');
  return target;
}

function parse(name, source) {
  const levels = [];
  const titles = new Set();
  const anchors = new Set();
  const blocks = [];
  const links = [];
  let fence;
  let block = '';
  // Keep the original line endings and indentation, including both fence lines.
  for (const raw of source.split(/(?<=\n)/)) {
    const line = raw.trimEnd();
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      block += raw;
      if (marker && marker[1].startsWith(fence) && !marker[2]) {
        blocks.push(block);
        fence = undefined;
      }
      continue;
    }
    if (marker) {
      fence = marker[1];
      block = raw;
      continue;
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      levels.push(heading[1].length);
      titles.add(heading[2]);
      const slug = heading[2].replace(/\s+#+$/, '').toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replaceAll(' ', '-');
      let id = slug;
      for (let n = 1; anchors.has(id); n++) id = `${slug}-${n}`;
      anchors.add(id);
    }
    // Link labels can span lines. Read destinations, skipping examples in inline code.
    const prose = line.replace(/`[^`]*`/g, '');
    for (const match of prose.matchAll(/\]\(\s*(?:<([^>]+)>|([^\s)]+))/g)) links.push(match[1] ?? match[2]);
    // GitHub shows the text between two single tildes struck through.
    if ((prose.match(/(?<![~\\])~(?!~)/g) ?? []).length > 1) fail(name, 'two single tildes in one line: ' + prose.trim().slice(0, 60));
    for (const match of prose.matchAll(/\b(?:href|src|srcset)="([^"\s]+)"/g)) links.push(match[1]);
    const reference = /^ {0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/.exec(prose);
    if (reference) links.push(reference[1] ?? reference[2]);
  }
  if (fence) fail(name, 'unclosed code fence');
  const flags = [...new Set(source.match(/(?<![\w-])--[a-z][a-z0-9-]*/g))].sort();
  return { levels, titles, anchors, blocks, links, flags };
}

// Linked or cited Markdown outside the indexed documents is parsed once for its headings.
const extra = new Map();
function headings(path) {
  if (documents.has(path)) return documents.get(path);
  if (!extra.has(path)) {
    const bytes = readFileSync(path);
    if (!isUtf8(bytes)) fail(relative(root, path), 'invalid UTF-8');
    extra.set(path, isUtf8(bytes) ? parse(relative(root, path), bytes.toString('utf8')) : undefined);
  }
  return extra.get(path);
}
const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile();

for (const name of new Set([...bilingual, ...(mode === 'loose' ? [] : markdown('skills'))])) {
  const path = resolve(root, name);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
    fail(name, 'missing file');
    continue;
  }
  const bytes = readFileSync(path);
  if (!isUtf8(bytes)) {
    fail(name, 'invalid UTF-8');
    continue;
  }
  const source = bytes.toString('utf8');
  const first = source.split(/\r?\n/, 1)[0];
  const korean = name.endsWith('.ko.md');
  if (bilingual.has(name)) {
    const stem = basename(name).replace(/(?:\.ko)?\.md$/, '');
    const expected = korean ? `[English](${stem}.md) | **한국어**` : `**English** | [한국어](${stem}.ko.md)`;
    if (first !== expected) fail(name, 'missing or incorrect language line');
  }
  documents.set(path, parse(name, source));
}

for (const [english, korean] of pairs) {
  const en = documents.get(resolve(root, english));
  const ko = documents.get(resolve(root, korean));
  if (!en || !ko) continue;
  if (en.levels.join() !== ko.levels.join()) fail(korean, `heading levels or order differ from ${english}`);
  if (en.flags.join() !== ko.flags.join()) fail(korean, `CLI options differ from ${english}`);
  if (en.blocks.length !== ko.blocks.length) fail(korean, `code block count differs from ${english}`);
  en.blocks.forEach((block, i) => {
    // A prompt to paste into an agent is written in each language; it has to name the same page.
    const same = text => !block.startsWith('```prompt') ? text
      : (text.startsWith('```prompt') ? text.match(/https:\S+/g) ?? [] : [text]).join().replaceAll('.ko.md', '.md');
    if (same(block) !== same(ko.blocks[i])) fail(korean, `code block ${i + 1} differs from ${english}`);
  });
}

// Skill references are selected by role. Check routes from SKILL.md independently
// of human-facing READMEs. Section citations refer to the installed CLI manuals.
if (mode !== 'loose') {
  const start = resolve(root, 'skills/madang/SKILL.md');
  const reachable = new Set([start]);
  if (!documents.has(start)) fail('skills/madang/SKILL.md', 'missing skill entry point');
  for (const path of reachable) {
    for (const link of documents.get(path)?.links ?? []) {
      if (external(link) || !/\.md$/i.test(link.split('#')[0])) continue;
      try { reachable.add(linked(path, link)); } catch {} // Reported with the other links below.
    }
  }
  for (const name of markdown('skills/madang/references')) {
    if (!reachable.has(resolve(root, name))) fail(name, 'unreachable from SKILL.md');
  }
  // Both “Section” in `manual.md` and `manual.md`, “Section”. An installed copy renders the
  // manual as an absolute client path in code, which is not a Markdown link.
  const citation = /“([^”]+)” in `(?:[^\x60]*[\\/])?([a-z-]+(?:\.ko)?\.md)`|`(?:[^\x60]*[\\/])?([a-z-]+(?:\.ko)?\.md)`,\s*“([^”]+)”/g;
  for (const name of mode === 'full' ? markdown('skills/madang') : []) {
    const source = readFileSync(resolve(root, name), 'utf8');
    for (const match of source.matchAll(citation)) {
      const title = match[1] ?? match[4], manual = match[2] ?? match[3];
      const path = resolve(root, 'docs', manual);
      if (!(isFile(path) && headings(path)?.titles.has(title))) fail(name, `missing section “${title}” in ${manual}`);
    }
  }
}

for (const [path, doc] of documents) {
  for (const link of doc.links) {
    if (external(link)) continue;
    const fragment = link.split('#')[1];
    try {
      const target = linked(path, link);
      if (!isFile(target)) {
        fail(relative(root, path), `missing link target ${link}`);
      } else if (fragment !== undefined && /\.md$/i.test(target) && !headings(target)?.anchors.has(decodeURIComponent(fragment))) {
        fail(relative(root, path), `missing heading for ${link}`);
      }
    } catch (error) {
      fail(relative(root, path), `invalid link ${link}: ${error.message}`);
    }
  }
}

if (!process.exitCode) console.log(`PASS ${mode}: ${pairs.length} bilingual pairs, ${documents.size} documents and ${[...documents.values()].reduce((total, doc) => total + doc.links.length, 0)} links`);
