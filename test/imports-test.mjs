// Imports go in one direction: no file reaches itself through what it imports, and the lower layers of the settings page do not
// know the upper ones. Types count for nothing here; a module loaded later with import() is no static import either.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {build} from 'esbuild';

const root = join(import.meta.dirname, '..');
// Each file with the files of this repository it imports. esbuild leaves out what is only a type.
async function graph(folder) {
  const {metafile} = await build({absWorkingDir: root, bundle: true, write: false, metafile: true, outdir: 'out', logLevel: 'error',
    entryPoints: readdirSync(join(root, folder), {recursive: true}).map(f => folder + '/' + f.replaceAll('\\', '/')).filter(f => /(?<!\.d)\.m?[jt]s$/.test(f)),
    platform: 'node', format: 'esm', packages: 'external', external: ['cloudflare:*'], loader: {'.txt': 'text'}});
  return new Map(Object.entries(metafile.inputs).map(([file, {imports}]) =>
    [file, imports.filter(i => i.kind === 'import-statement' && !i.external).map(i => i.path)]));
}
// The files that reach themselves, each with the way it does.
function circles(files) {
  const found = new Map();
  for (const start of files.keys()) {
    const from = new Map(), queue = [start];
    for (const file of queue) for (const next of files.get(file) ?? []) {
      if (next === start) {
        const way = [start];
        for (let at = file; at !== start; at = from.get(at)) way.splice(1, 0, at);
        found.set(start, [...way, start].join(' → '));
        queue.length = 0;
        break;
      }
      if (!from.has(next)) { from.set(next, file); queue.push(next); }
    }
  }
  return found;
}

test('the Host has no circle of imports', async () => {
  const files = await graph('host');
  assert.ok(files.get('host/ui/shell.js')?.includes('host/ui/wizard.js') && files.get('host/main.mjs')?.includes('host/control.mjs'), 'the imports are read');
  assert.deepEqual([...circles(files).values()], []);
  // shell → wizard and tabs → core. What a lower layer needs of a higher one is handed to it (page in core/store.js).
  const ui = file => file.match(/^host\/ui\/(core|tabs|wizard|shell)\b/)?.[1];
  const upward = {core: ['tabs', 'wizard', 'shell'], tabs: ['wizard', 'shell'], wizard: ['shell']};
  assert.deepEqual([...files].flatMap(([file, list]) => list.filter(i => upward[ui(file)]?.includes(ui(i))).map(i => file + ' → ' + i)), []);
});

test('what a lower layer of the settings page is handed is what it names and uses', () => {
  const ui = join(root, 'host/ui'), read = file => readFileSync(join(ui, file), 'utf8');
  const all = readdirSync(ui, {recursive: true}).filter(f => f.endsWith('.js')).map(read).join('\n');
  const names = text => [...text.replace(/\/\/.*/g, '').replace(/: [^,]*/g, '').matchAll(/\w+/g)].map(m => m[0]).sort();
  for (const [slot, declared, filled] of [['page', 'core/store.js', 'shell.js'], ['dotTab', 'tabs/menu.js', 'tabs/dots.js']]) {
    const own = names(read(declared).match(new RegExp(`export const ${slot} = \\{([\\s\\S]*?)\\n\\};`))[1]);
    const given = names(read(filled).match(new RegExp(`Object\\.assign\\(${slot}, \\{([^}]*)\\}\\)`))[1]);
    const used = [...new Set([...all.matchAll(new RegExp(`\\b${slot}\\.(\\w+)`, 'g'))].map(m => m[1]))].sort();
    assert.deepEqual(given, own, slot);
    assert.deepEqual(used, own, slot);
  }
});

// The parts of the product, each with the parts it may use. Files in the root folder count as 'root'; data (.json) belongs to all.
const USES = {src: [], device: ['root'], cli: ['src', 'root'], host: ['src', 'device', 'root']};
test('the server, the PC\'s task runner and the commands have no circle of imports and use only what lies below them', async () => {
  for (const [part, below] of Object.entries(USES)) {
    const files = await graph(part);
    assert.ok(files.size > 5, part + ' is read');
    assert.deepEqual([...circles(files).values()], [], part);
    const of = file => file.includes('/') ? file.split('/')[0] : 'root';
    const outside = [...files].filter(([file]) => of(file) === part).flatMap(([file, list]) => list
      .filter(i => !i.endsWith('.json') && of(i) !== part && !below.includes(of(i))).map(i => file + ' → ' + i));
    assert.deepEqual(outside, [], part);
  }
});

test('what a PC sends is read where it comes in: the rooms, the Dots, mail and work know nothing of its format', async () => {
  const files = await graph('src'), input = 'src/console-api/host-input.ts';
  assert.ok(files.get('src/console-api/device.ts')?.includes(input));
  assert.deepEqual([...files].filter(([file, list]) => !file.startsWith('src/console-api/') && list.includes(input)).map(([file]) => file), []);
});

// Opening a new store needs table definitions, not the implementations of the features that use them.
test('storage initialization has no application or package imports', async () => {
  const {metafile} = await build({absWorkingDir: root, entryPoints: ['src/storage/open.ts'], bundle: true,
    write: false, metafile: true, packages: 'external', platform: 'neutral', format: 'esm'});
  const files = Object.keys(metafile.inputs);
  assert.ok(files.includes('src/storage/open.ts') && files.includes('src/storage/console-schema.ts'));
  assert.deepEqual(files.filter(file => !file.startsWith('src/storage/')), []);
  assert.deepEqual(Object.values(metafile.inputs).flatMap(input => input.imports.filter(i => i.external)), []);
});
