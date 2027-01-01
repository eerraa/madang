import { strictEqual } from 'node:assert';
import { test } from 'node:test';
import { transition } from '../src/console-api/state.mts';

const A = 'apply';
const D = 'duplicate';
const R = 'reject';
const events = ['started', 'uncertain', 'DONE', 'QUESTION', 'BLOCKED'];

// Each row lists results in event order. The optional third column applies
// after expiry; only the first execution grant changes at that boundary.
const rows = [
  ['queued',    [R, R, R, R, R]],
  ['claimed',   [A, A, R, R, A], [R, A, R, R, A]],
  ['started',   [R, A, A, A, A]],
  ['uncertain', [R, R, A, A, A]],
  ['expired',   [R, R, R, R, R]],
  ['cancelled', [R, R, R, R, R]],
  ['DONE',      [R, R, D, R, R]],
  ['QUESTION',  [R, R, R, D, R]],
  ['BLOCKED',   [R, R, R, R, D]],
];

for (const [state, before, after = before] of rows) {
  for (const [expired, expected] of [[false, before], [true, after]]) {
    test(`${state} with expired=${expired}`, () => {
      for (const [i, event] of events.entries()) {
        strictEqual(transition(state, event, expired), expected[i], `${state} -> ${event}`);
      }
    });
  }
}

test('unknown or malformed strings cannot grant work or count as duplicates', () => {
  const unknown = ['', 'done', 'DONE ', ' STARTED', 'claimed ', 'Uncertain',
    'question', 'blocked', 'started\n', '__proto__', 'constructor', 'toString'];
  for (const expired of [false, true]) {
    for (const name of unknown) {
      for (const event of events) strictEqual(transition(name, event, expired), R);
      strictEqual(transition(name, name, expired), R);
    }
    for (const [state] of rows) {
      for (const event of [...unknown, 'queued', 'claimed', 'expired', 'cancelled']) {
        strictEqual(transition(state, event, expired), R, `${state} -> ${event}`);
      }
    }
  }
});

test('a lost acknowledgement cannot authorize a second execution', () => {
  strictEqual(transition('claimed', 'started', false), A);
  strictEqual(transition('started', 'started', false), R);
  strictEqual(transition('started', 'uncertain', true), A);
  strictEqual(transition('uncertain', 'started', false), R);
  strictEqual(transition('uncertain', 'DONE', true), A);
  strictEqual(transition('DONE', 'DONE', true), D);
  strictEqual(transition('DONE', 'BLOCKED', true), R);
});
