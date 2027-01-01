// Characterize both wire contracts and the Host's attachment check. Choosing an existing
// folder is different from making one: a file is allowed to have a name the picker hides.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {usableName} from '../host/files.mjs';

const {outputFiles} = await build({stdin: {
  contents: "export {ownerFile} from './src/console-api/files'; export {createFolder} from './src/console-api/host-input';",
  resolveDir: fileURLToPath(new URL('..', import.meta.url)),
}, bundle: true, write: false, platform: 'neutral', format: 'esm',
mainFields: ['module', 'main'], conditions: ['workerd', 'worker']});
const {ownerFile, createFolder} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const id = '00000000-0000-4000-8000-000000000001';

test('attachments and project folders preserve their distinct name limits and exclusions', () => {
  // [original name, may be attached, may be created as a project folder]
  const cases = [
    ['회의 1', true, true], ['🌱.txt', true, true], ['a'.repeat(80), true, true],
    ['a'.repeat(81), true, false], ['a'.repeat(120), true, false], ['a'.repeat(121), false, false],
    ['.draft', true, false], ['Node_Modules', true, false], ['node_modules2', true, true],
    ['Program Files (x86)', true, false], ['CONsole', true, true], ['con.txt', false, false],
    ['COM¹.log', false, false], ['clock$.txt', false, false], ['notes.', false, false],
    [' notes', false, false], ['notes ', false, false], ['a/b', false, false], ['a\\b', false, false],
    ['line\nbreak', false, false], ['a\u2028b', false, false], ['a\ud800b', false, false],
    ['', false, false],
  ];
  for (const [name, fileOk, folderOk] of cases) {
    const attachment = ownerFile.safeParse({op: 'start', id, job: 'a', name, size: 1});
    const folder = createFolder.safeParse({hostId: 'pc', parentId: 'p1', name, requestId: id});
    assert.equal(attachment.success, fileOk, JSON.stringify(name));
    assert.equal(usableName(name, 120), fileOk, JSON.stringify(name));
    assert.equal(folder.success, folderOk, JSON.stringify(name));
    if (attachment.success) assert.equal(attachment.data.name, name);
    if (folder.success) assert.equal(folder.data.name, name);
  }
});
