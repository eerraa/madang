// The tables stand in files of their own. What the rest of the server must keep to with them, and could break without a sound.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {build} from 'esbuild';
import {AGENT_RUNTIME_STATUSES, DOT_WORKER_ATTENTIONS, DOT_WORKER_STATES} from '../src/dot/workers.mts';

const root = join(import.meta.dirname, '..'), src = join(root, 'src');
const {outputFiles: [{text}]} = await build({stdin: {contents: `export {DOT_SCHEMA} from './storage/dot-schema'; export {AUTH_SCHEMA} from './storage/auth-schema.mts';
  export {CLOCK_SKEW_MS} from './access/device-proof';`, resolveDir: src}, bundle: true, write: false, format: 'esm', platform: 'neutral'});
const {DOT_SCHEMA, AUTH_SCHEMA, CLOCK_SKEW_MS} = await import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'));

test('every INSERT names its columns, so that a column added or moved puts no value into another one', () => {
  const found = readdirSync(src, {recursive: true}).filter(f => /\.m?ts$/.test(f)).flatMap(file => {
    const code = readFileSync(join(src, file), 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '');
    return [...code.matchAll(/\b(?:INSERT(?: OR \w+)?|REPLACE)\s+INTO\s+([^\s(]+)\s*(\(?)/g)].map(m => ({at: file + ': ' + m[1], named: !!m[2]}));
  });
  assert.ok(found.length > 100, 'the statements are read');
  assert.deepEqual(found.filter(f => !f.named).map(f => f.at), []);
});

test('the tables of the Dots take the very states the code knows', () => {
  const agents = DOT_SCHEMA.match(/CREATE TABLE dot_agents\(([\s\S]*?)\);/)[1];
  const taken = column => agents.match(new RegExp(`CHECK\\(${column} IN \\(([^)]*)\\)\\)`))[1].split(',').map(s => s.slice(1, -1));
  assert.deepEqual([taken('state'), taken('attention'), taken('runtime_status')], [DOT_WORKER_STATES, DOT_WORKER_ATTENTIONS, AGENT_RUNTIME_STATUSES]);
});

test('the replay triggers allow for the clocks what the checks allow. A store keeps the triggers it was made with', () => {
  assert.deepEqual([...AUTH_SCHEMA.matchAll(/>= NEW\.(\w+)-(\d+)\)/g)].map(m => [m[1], Number(m[2])]),
    [['expires_at', 2 * CLOCK_SKEW_MS], ['expires', 2 * CLOCK_SKEW_MS + 1]]);
});
