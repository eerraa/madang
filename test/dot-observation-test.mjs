// A list_agents answer says what this Dot observed. It must not fabricate
// contact with absent paths or change another Dot's or a retired agent's record.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {MINUTE,clocked} from './clock-fixture.mjs';

async function observe(x, worker, agents) {
  const w = await x.worker(worker), d = x.dot[w.dot];
  await x.root('check', {job: x.job, worker, request: randomUUID()});
  await x.serve(d, {answer: control => {
    assert.equal(control.phase, 'check');
    return {agents};
  }});
}

test('a full list is truncated, and a missing worker has no new evidence of having stopped',async t=>{
  const x=await clocked(t),w=await x.spawn('Read.');
  await x.pass(1000);
  const {path,rootId}=await x.worker(w);
  const agents=Array.from({length:64},(_,i)=>({path:'/root/other_'+i,status:'completed'}));
  x.dot.dot.agents=new Map(agents.map(a=>[a.path,a.status]));
  await x.pass(31*MINUTE);
  assert.equal((await x.worker(w)).stoppedAt,undefined);
  const last=()=>JSON.parse(x.one('SELECT agent_list FROM dot_roots WHERE root_id=?',rootId).agent_list);
  assert.deepEqual(last().agents,agents);
  const before=last().at;
  const report=[{path:'/root',status:'running'},{path:path+'/first/second',status:'running'}];
  await observe(x,w,report);
  assert.deepEqual(last(),{at:x.now,agents:report.slice(1)});
  assert(last().at>before);
  assert.deepEqual((await x.worker(w)).helpers,{at:new Date(x.now).toISOString(),agents:[{name:'second',status:'running'}]});
  await x.pass(1000);
  await observe(x,w,report);
  assert.equal(last().at,x.now);
});

test('an absent worker path becomes unknown without fabricating a new last-seen time', async t => {
  const x = await clocked(t), w = await x.spawn('Check the parser.');
  await x.pass(1000);
  const path = (await x.worker(w)).path;
  await observe(x, w, [{path, status: 'running'}]);
  const seen = await x.worker(w);
  assert.equal(seen.runtimeStatus, 'running');
  assert.equal(seen.lastSeenAt, new Date(x.now).toISOString());
  await x.pass(1000);
  await observe(x, w, []);
  const absent = await x.worker(w);
  assert.equal(absent.runtimeStatus, 'unknown');
  assert.equal(absent.lastSeenAt, seen.lastSeenAt, 'no observation is not a fresh contact');
  assert.equal(absent.state, 'busy');
  assert.equal(absent.stoppedAt, undefined);
  await x.pass(1000);
  await observe(x, w, [{path, status: 'running'}]);
  assert.equal((await x.worker(w)).lastSeenAt, new Date(x.now).toISOString(), 'a real observation advances the clock');
});

// ChatGPT knows more states than the three Madang asks for, such as interrupted. A Dot that finds none that fits says unknown.
test('a listed worker of unknown state has stopped after half an hour without a word, like one that is not listed', async t => {
  const x = await clocked(t), w = await x.spawn('Check the parser.'), {path} = await x.worker(w);
  await x.pass(20 * MINUTE);
  await x.talk(w);
  x.dot.dot.agents.set(path, 'unknown');
  await x.pass(20 * MINUTE);
  await observe(x, w, [{path, status: 'unknown'}]);
  const silent = await x.worker(w);
  assert.deepEqual([silent.runtimeStatus, silent.stoppedAt], ['unknown', undefined], 'twenty minutes of silence are usual');
  await x.pass(9 * MINUTE);
  assert.equal((await x.worker(w)).stoppedAt, undefined);
  // Madang asks half an hour after its last word. That the Dot has listed it since puts this off no longer than not listing it would.
  await x.pass(2 * MINUTE);
  const stopped = await x.worker(w);
  assert.deepEqual([stopped.state, stopped.quietMinutes, Date.parse(stopped.stoppedAt) - Date.parse(stopped.taskHeardAt)], ['busy', 31, 30 * MINUTE]);
  // Nothing wakes it, so what is added to its task would never be read.
  await assert.rejects(x.lead('send', {worker: w, body: 'And the lexer.', addition: true}), /worker_not_at_work/);
  // The Dot sees it at work after all.
  await observe(x, w, [{path, status: 'running'}]);
  assert.equal((await x.worker(w)).stoppedAt, undefined);
  await x.lead('send', {worker: w, body: 'And the lexer.', addition: true});
});

test('a check only changes the agents of the root it was issued to', async t => {
  const x = await clocked(t, {dots: ['dot', 'dot1']});
  const a = await x.spawn('First.', {dot: 'dot'}), b = await x.spawn('Second.', {dot: 'dot1'});
  await x.pass(1000);
  const ap = (await x.worker(a)).path, bp = (await x.worker(b)).path;
  await observe(x, b, [{path: bp, status: 'running'}]);
  const before = await x.worker(b);
  await x.pass(1000);
  await observe(x, a, [{path: ap, status: 'completed'}]);
  assert.equal((await x.worker(a)).runtimeStatus, 'completed');
  const other = await x.worker(b);
  assert.deepEqual([other.state, other.runtimeStatus, other.lastSeenAt, other.stoppedAt],
    [before.state, before.runtimeStatus, before.lastSeenAt, before.stoppedAt]);
});

test('a later list from the same Dot does not rewrite its retired worker', async t => {
  const x = await clocked(t), ended = await x.spawn('First.'), live = await x.spawn('Second.');
  await x.pass(1000);
  const ep = (await x.worker(ended)).path, lp = (await x.worker(live)).path;
  await observe(x, ended, [{path: ep, status: 'running'}, {path: lp, status: 'running'}]);
  const current = await x.worker(ended);
  await x.root('retire', {job: x.job, worker: ended, request: randomUUID(), force: true,
    expectedState: current.state, expectedOpId: current.activeOpId});
  const retired = await x.worker(ended);
  assert.equal(retired.state, 'retired');
  await x.pass(1000);
  await observe(x, live, [{path: ep, status: 'completed'}, {path: lp, status: 'running'}]);
  const later = await x.worker(ended);
  assert.deepEqual([later.state, later.retiredAt, later.runtimeStatus, later.lastSeenAt],
    [retired.state, retired.retiredAt, retired.runtimeStatus, retired.lastSeenAt]);
  assert.equal((await x.worker(live)).lastSeenAt, new Date(x.now).toISOString());
});

// A model or effort the account has no right to ends the turn at once, after ChatGPT has accepted the start.
test('a worker that never opens its task is asked about after three minutes, and the error comes word for word', async t => {
  const x = await clocked(t), d = x.dot.dot;
  d.stillborn = true;
  const w = await x.spawn('Check the parser.'), {path} = await x.worker(w);
  const error = 'The model `gpt-9` is not supported when using Codex with a ChatGPT account.';
  d.agents.set(path, 'completed');
  const checks = () => d.taken.filter(c => c.phase === 'check').length;
  await x.pass(2 * MINUTE);
  assert.equal(checks(), 0, 'it may just be slow to start');
  d.mode = 'held';
  await x.pass(2 * MINUTE);
  await x.serve(d, {answer: () => ({agents: [{path, status: 'completed'}], body: path + ': completed\n**ERROR `' + path + '`: ' + error})});
  d.mode = 'up';
  assert.equal(checks(), 1);
  const dead = await x.worker(w);
  assert.deepEqual([dead.state, !!dead.stoppedAt, dead.neverStarted, dead.stopReason], ['busy', true, true, error]);
  await x.pass(20 * MINUTE);
  assert.equal(checks(), 1, 'nobody is asked about it again');
  await x.root('retire',{job:x.job,worker:w,expectedState:'busy',expectedOpId:dead.activeOpId,force:true});
  assert.equal(x.one('SELECT pending_stop FROM dot_roots').pending_stop,null);
});

test('one check covers all that have not opened their task, and one that has is left alone', async t => {
  const x = await clocked(t), d = x.dot.dot, checks = () => d.taken.filter(c => c.phase === 'check').length;
  d.stillborn = true;
  const a = await x.spawn('First.');
  await x.pass(50_000);
  const b = await x.spawn('Second.');
  await x.pass(10 * MINUTE);
  assert.equal(checks(), 1, 'both at once, and never again while the Dot says that they run');
  assert.equal((await x.worker(a)).stoppedAt ?? (await x.worker(b)).stoppedAt, undefined);
  const later = await x.spawn('Third.');
  await x.pass(5 * MINUTE);
  assert.equal(checks(), 2, 'a later one has its own');
  assert.equal((await x.worker(later)).neverStarted, undefined, 'said only of one that has ended');
  d.stillborn = false;
  await x.spawn('Works.');
  await x.pass(5 * MINUTE);
  assert.equal(checks(), 2, 'one that has opened its task is no reason to ask');
});

test('one that ended after it had opened its task is not said never to have started', async t => {
  const x = await clocked(t), w = await x.spawn('Check the parser.'), {path} = await x.worker(w);
  await x.talk(w);
  await x.pass(3 * MINUTE);
  await observe(x, w, [{path, status: 'completed'}]);
  const ended = await x.worker(w);
  assert.deepEqual([!!ended.stoppedAt, ended.neverStarted, ended.stopReason], [true, undefined, undefined]);
});

test('an answer that nobody opened leaves what was done before it', async t => {
  const x = await clocked(t), d = x.dot.dot, w = await x.spawn('Check the parser.'), {path} = await x.worker(w);
  await x.pass(1000);
  const question = x.ok(await x.talk(w, 'QUESTION', {body: 'Which one?'})).id;
  d.stillborn = true;
  await x.lead('send', {worker: w, body: 'The first.', answerTo: question});
  await x.pass(1000);
  d.agents.set(path, 'completed');
  await x.pass(4 * MINUTE);
  const ended = await x.worker(w);
  assert.deepEqual([!!ended.stoppedAt, ended.neverStarted], [true, undefined]);
});

test('a list from before the worker was given its present turn says nothing about it', async t => {
  const x = await clocked(t), d = x.dot.dot, w = await x.spawn('Check the parser.'), {path} = await x.worker(w);
  await x.pass(1000);
  const question = x.ok(await x.talk(w, 'QUESTION', {body: 'Which one?'})).id;
  // The Dot takes the check up, looks, and is slow to say what it saw.
  d.mode = 'held';
  await x.root('check', {job: x.job, worker: w, request: randomUUID()});
  await x.pass(1000);
  let late;
  await x.serve(d, {answer: a => { late = a; return null; }});
  assert.equal(late.phase, 'check');
  await x.pass(5000);
  await x.lead('send', {worker: w, body: 'The first.', answerTo: question});
  await x.serve(d, {answer: a => a.phase === 'check' ? null : undefined});
  await x.pass(3 * MINUTE);
  x.ok(await x.say(d, {job: '~agent/' + late.root, kind: 'DONE', strictDone: true, replyTo: late.control, fromLabel: 'dot', clientRequestId: 'DONE-' + late.control, body: 'DONE',
    agentResult: {v: 1, phase: 'check', root: late.root, control: late.control, agents: [{path, status: 'completed'}]}}));
  assert.equal((await x.worker(w)).stoppedAt, undefined);
});

test('a start that the Dot was slow to confirm is asked about in time, and not twice after a check of somebody else', async t => {
  const x = await clocked(t), d = x.dot.dot, checks = () => d.taken.filter(c => c.phase === 'check').length;
  d.stillborn = true;
  d.mode = 'held';
  const w = await x.spawn('Check the parser.'), {path} = await x.worker(w);
  let start;
  await x.serve(d, {answer: a => { start = a; return null; }});
  await x.pass(3 * MINUTE + 10_000);
  d.agents.set(path, 'running');
  x.ok(await x.say(d, {job: '~agent/' + start.root, kind: 'DONE', strictDone: true, replyTo: start.control, fromLabel: 'dot', clientRequestId: 'DONE-' + start.control, body: 'DONE',
    agentResult: {v: 1, phase: 'spawn', root: start.root, control: start.control, worker: w, path, status: 'spawned'}}));
  d.mode = 'up';
  await x.pass(8 * MINUTE);
  assert.equal(checks(), 1);
  const other = await x.spawn('And the lexer.');
  await x.pass(2 * MINUTE + 10_000);
  await x.root('check', {job: x.job, worker: other, request: randomUUID()});
  await x.pass(10 * MINUTE);
  assert.equal(checks(), 2, 'the lead has asked already');
});
