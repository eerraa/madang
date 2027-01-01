// Test the installed protocol through real CLI processes against one disposable loopback Worker.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { waitInstructions } from '../cli/wait.mjs';
import { env, fixture } from './server-fixture.mjs';

const job = 'dev/work';
// A DONE in the last second still counts, and a clock of the PC that is set ahead meanwhile takes nothing from the time.
for (const [timeout, ready] of [[1, 500], [2, 1500]]) {
  let at = 0;
  const { now } = Date;
  performance.now = () => at;
  Date.now = () => at * 7200;
  const out = await waitInstructions({ job, instruction: 'm1' }, { label: 'pc' }, { timeout, request: async (name, q) => {
    const done = at >= ready;
    if (name === 'mail_status') return { instructions: [{ id: 'm1', job, roomState: 'open', state: done ? 'done' : 'open', done: { explicit: done } }] };
    at = Math.min(at + q.timeoutSeconds * 1000, done ? at : ready);
    return { messages: at === ready && !done ? [{ id: 'm2', kind: 'DONE' }] : [], nextSeq: 2 };
  } }, result => result);
  delete performance.now;
  Date.now = now;
  assert.deepEqual([out.reason, out.messages.map(m => m.id), at], ['done', ['m2'], ready]);
}

const f = await fixture();
const cli = process.argv[2] ?? join(import.meta.dirname, '..', 'madang.mjs');
function invoke(id, ...args) {
  const identity = id.includes('/') ? { ILSON_AGENT: id } : { T3CODE_THREAD_ID: id };
  return spawnSync(process.execPath, [cli, ...args], {
    windowsHide: true, timeout: 15000, encoding: 'utf8', env: { ...env, MADANG_HOME: f.client, ...identity },
  });
}
function run(...args) {
  const result = invoke(...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const lead = (...args) => run('leader', ...args);
const issue = (label, host) => lead('key', 'issue', '--label', label, '--rooms', job, '--bind', host);
const send = (from, to, kind, ...args) => run(from, 'send', '--job', job, '--kind', kind, '--body', kind, '--to', to, ...args);
const status = id => lead('status', '--job', job, '--instruction', id).instruction;
const wait = (ids, after, timeout = 4) => lead('wait', '--job', job, '--instruction', ids.join(','), '--after', String(after), '--timeout', String(timeout));
try {
  assert.equal(f.command('init', '--port', String(f.port), '--client-home', f.client).status, 0);
  await f.start();
  lead('lead', 'issue', '--label', 'leader', '--rooms', 'dev/*', '--bind', 't3:leader', '--root');
  lead('room', 'register', job);
  const remote = '00000000-1111-4222-8333-444444444444/reader';
  const workers = ['first', 'second', 'reader'];
  const keys = workers.map(id => issue(id, id === 'reader' ? 'ilson:' + remote : 't3:' + id));
  const orders = workers.map(id => send('leader', id, 'INSTRUCTION'));
  const ids = orders.map(o => o.id);
  const inspect = ['status', '--job', job, '--instruction', ids[2]];
  assert.equal(run(remote, 'mail', ...inspect).instruction.state, 'undelivered');
  assert.equal(status(ids[2]).deliveredAt, null);
  assert.equal(invoke('first', ...inspect).status, 1);
  assert.equal(invoke(remote, 'mail', ...inspect, '--root').status, 1);
  assert.equal(invoke('first', 'send', '--job', job, '--kind', 'DONE', '--body', 'wrong',
    '--to', 'pc', '--strict-done', '--reply-to', ids[1]).status, 1);
  for (const [i, id] of ['first', 'second', remote].entries()) {
    run(id, 'read', '--job', job);
    assert.equal(status(ids[i]).state, 'open');
    send(id, 'pc', 'REPORT', '--reply-to', ids[i]);
  }
  for (const [i, id] of ['first', 'second', remote].entries())
    send(id, 'pc', 'DONE', '--strict-done', '--reply-to', ids[i]);
  const batch = wait(ids, 0);
  assert.equal(batch.reason, 'done');
  assert.equal(batch.messages.length, 6);
  assert.equal(new Set(batch.messages.map(m => m.id)).size, 6);
  assert(batch.instructions.every((r, i) => r.done.explicit && r.done.from === workers[i]));
  assert.equal(wait(ids, batch.nextSeq).messages.length, 0);
  assert.equal(run(remote, 'mail', ...inspect).instruction.done.explicit, true);
  const follow = send('leader', 'second', 'INSTRUCTION');
  const question = send('second', 'pc', 'QUESTION', '--reply-to', follow.id);
  const attention = wait([follow.id], batch.nextSeq);
  assert.equal(attention.reason, 'attention');
  assert.deepEqual(attention.messages.map(m => m.id), [question.id]);
  // An answer to somebody else would leave the asker waiting and still settle the question.
  const stray = invoke('leader', 'send', '--job', job, '--kind', 'ANSWER', '--body', 'ANSWER', '--to', 'first', '--reply-to', question.id);
  assert.deepEqual([stray.status, stray.stderr.includes(`${question.id} was asked by second`)], [1, true]);
  send('leader', 'second', 'ANSWER', '--reply-to', question.id);
  const waiting = promisify(execFile)(process.execPath,
    [cli, 'wait', '--job', job, '--instruction', follow.id, '--after', String(attention.nextSeq), '--timeout', '10'],
    { windowsHide: true, timeout: 14000, env: { ...env, MADANG_HOME: f.client, T3CODE_THREAD_ID: 'leader' } });
  const done = send('second', 'pc', 'DONE', '--strict-done', '--reply-to', follow.id, '--crid', 'finish');
  assert.equal(send('second', 'pc', 'DONE', '--strict-done', '--reply-to', follow.id, '--crid', 'finish').id, done.id);
  const result = JSON.parse((await waiting).stdout);
  assert.equal(result.reason, 'done');
  assert.deepEqual(result.messages.map(m => m.id), [done.id]);
  // From an earlier position the answered question comes along and is nothing to handle any more. One that is open is.
  const again = wait([follow.id], batch.nextSeq);
  assert.deepEqual([again.reason, again.messages.map(m => m.id)], ['done', [question.id, done.id]]);
  assert.equal(again.messages[0].settled, true);
  const open = send('first', 'pc', 'QUESTION');
  assert.equal(wait([follow.id], batch.nextSeq).reason, 'attention');
  send('leader', 'first', 'ANSWER', '--reply-to', open.id);
  // Nor does it end the wait for another instruction, which is still at work.
  const stuck = send('leader', 'first', 'INSTRUCTION'), pair = [follow.id, stuck.id];
  assert.equal(wait(pair, batch.nextSeq, 1).reason, 'timeout');
  // What an agent cannot go on with is told together with the end of another's instruction, until it is answered or its own ends.
  const blocked = send('first', 'pc', 'BLOCKED', '--reply-to', stuck.id);
  assert.equal(wait([follow.id], again.nextSeq).reason, 'attention');
  send('leader', 'first', 'ANSWER', '--reply-to', blocked.id);
  assert.deepEqual([wait([follow.id], again.nextSeq).reason, wait(pair, again.nextSeq, 1).reason], ['done', 'timeout']);
  send('first', 'pc', 'BLOCKED', '--reply-to', stuck.id);
  send('first', 'pc', 'BLOCKED');
  assert.equal(wait(pair, again.nextSeq).reason, 'attention');
  send('first', 'pc', 'DONE', '--strict-done', '--reply-to', stuck.id);
  // What one agent asks another is not for the lead to answer.
  const between = send('first', 'second', 'QUESTION');
  assert.equal(wait(pair, batch.nextSeq).reason, 'done');
  send('second', 'first', 'REPORT', '--reply-to', between.id);
  const previous = send('leader', 'first', 'INSTRUCTION');
  const current = send('leader', 'first', 'INSTRUCTION', '--supersedes', previous.id);
  assert.equal(status(previous.id).state, 'replaced');
  send('leader', 'first', 'NOTICE', '--supersedes', current.id);
  assert.equal(status(current.id).state, 'withdrawn');
  assert.equal(wait([current.id], batch.nextSeq).reason, 'review');
  const old = send('leader', 'second', 'INSTRUCTION');
  send('second', 'pc', 'DONE');
  assert.equal(status(old.id).done.explicit, false);
  assert.equal(wait([old.id], batch.nextSeq).reason, 'review');
  assert.equal(status('m999999').state, 'unknown');
  const replacement = issue('first', 't3:replacement');
  lead('key', 'revoke', '--id', keys[0].keyId);
  assert.equal(run('replacement', 'status').keyId, replacement.keyId);
  assert.equal(lead('key', 'list', '--label', 'first').keys.length, 2);
  assert.equal(lead('room', 'close', job).closed, true);
  assert.deepEqual(lead('key', 'revoke', '--id', replacement.keyId).revoked, [replacement.keyId]);
  console.log('PASS instruction evidence, room wait, scoped mail, strict and legacy completion, exact revocation');
} finally {
  await f.cleanup();
}
