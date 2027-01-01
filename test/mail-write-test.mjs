import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clocked} from './clock-fixture.mjs';

test('retries and stored links agree about absent references and preserve nonempty ones', async t => {
  const x = await clocked(t, {connect: []});
  const base = {kind: 'REPORT', job: x.job, to: 'room', body: 'First note.', clientRequestId: 'initial'};
  const send = fields => x.box.send('pc', {...base, ...fields});
  const refs = id => x.one('SELECT supersedes,reply_to FROM messages WHERE id=?', id);
  const first = x.ok(await send({supersedes: '', replyTo: null}));
  assert.deepEqual(refs(first.id), {supersedes: null, reply_to: null});
  for (const references of [{}, {supersedes: null, replyTo: ''}]) {
    const receipt = x.ok(await send(references));
    assert.equal(receipt.id, first.id);
    assert.equal(receipt.duplicate, true);
  }
  const linked = {body: 'Replacement.', clientRequestId: 'linked', supersedes: first.id, replyTo: first.id};
  const second = x.ok(await send(linked));
  assert.deepEqual(refs(second.id), {supersedes: first.id, reply_to: first.id});
  assert.equal(x.ok(await send(linked)).duplicate, true);
  assert.equal((await send({...linked, replyTo: ''})).error.code, -32009);
  assert.equal((await send({...linked, strictDone: false})).error.code, -32009);
});
