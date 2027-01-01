// All workers of a Dot stop at once and nothing has been sent to it since: Madang finds out from their work on the PC
// (src/dot/quiet.ts). Time is played.
import assert from 'node:assert/strict';
import test from 'node:test';
import {clocked,HOUR,MINUTE} from './clock-fixture.mjs';

// n workers that were taken up a minute ago. Only the first ones work on the PC.
async function working(t,n,onPc=n,options){
  const x=await clocked(t,options),ids=[];
  for(let i=0;i<n;i++)ids.push(await x.spawn('Part '+i+'.'));
  await x.pass(MINUTE);
  for(const id of ids.slice(0,onPc))x.works(id);
  const checks=()=>x.rows("SELECT o.created_at AS at,r.dot FROM dot_operations o JOIN dot_roots r USING(root_id) WHERE o.kind='check' AND o.control_id IS NOT NULL ORDER BY o.rowid");
  return Object.assign(x,{ids,d:x.dot.dot,checks,minutes:from=>checks().map(c=>Math.round((c.at-from)/6000)/10)});
}
const between=(value,low,high)=>assert(value>=low && value<=high,`${value} is not between ${low} and ${high}`);

test('two workers silent together for five minutes, one alone for ten: the Dot is asked once, and is known to be silent five minutes later',async t=>{
  for(const [n,limit] of [[3,5],[1,10]]){
    const x=await working(t,n);
    await x.pass(17*MINUTE);
    assert.deepEqual(x.checks(),[],'they work on the PC and write nothing');
    x.ids.forEach(x.still);
    x.d.mode='down';
    const from=x.now;
    await x.pass(limit*MINUTE-1000);
    assert.deepEqual(x.checks(),[]);
    assert.equal(await x.note('dot'),undefined);
    await x.pass(MINUTE);
    assert.equal(x.checks().length,1);
    between(x.minutes(from)[0],limit-1,limit+.2);
    await x.pass(5*MINUTE);
    const note=await x.note('dot');
    assert.equal(note.state,'silent');
    await x.pass(3*HOUR);
    assert.equal(x.checks().length,1,'the check of a silent Dot is that same one');
  }
});

test('a Dot that answers is asked once for each silence',async t=>{
  const x=await working(t,2),[a,b]=x.ids;
  x.still(a);x.still(b);
  const from=x.now;
  await x.pass(28*MINUTE);
  assert.equal(x.checks().length,1);
  between(x.minutes(from)[0],4,5.2);
  assert.equal(await x.note('dot'),undefined);
  // Its list was the last sign of life. Half an hour after that it is asked as before.
  await x.pass(9*MINUTE);
  assert.equal(x.checks().length,2);
  between(x.minutes(from)[1],34,36);
  // At work again, and then silent again.
  x.works(a);
  await x.pass(10*MINUTE);
  assert.equal(x.checks().length,2);
  x.still(a);
  const again=x.now;
  await x.pass(11*MINUTE);
  assert.equal(x.checks().length,3);
  // The other one has been silent for so long that this one counts as alone.
  between(x.minutes(again)[2],9,10.2);
});

test('one that works, or mail of one that does not use the PC, keeps the others from being asked about',async t=>{
  const x=await working(t,3,2),[a,b,c]=x.ids;
  x.still(a);
  await x.pass(17*MINUTE);
  assert.deepEqual(x.checks(),[],'b goes on');
  x.still(b);
  await x.pass(4*MINUTE);
  x.ok(await x.talk(c));
  const from=x.now;
  await x.pass(4*MINUTE);
  assert.deepEqual(x.checks().filter(o=>o.at>from),[]);
  await x.pass(2*MINUTE);
  assert.equal(x.checks().filter(o=>o.at>from).length,1);
});

test('while they work, looking writes next to nothing',async t=>{
  const x=await working(t,2,2,{dots:['dot','dot1']}),changes=()=>x.one('SELECT total_changes() AS n').n;
  const more=[await x.spawn('Other.',{dot:'dot1'}),await x.spawn('Other.',{dot:'dot1'})];
  await x.pass(MINUTE/2);
  more.forEach(id=>x.works(id));
  await x.pass(5*MINUTE);
  const before=changes(),asked=x.asked.length;
  await x.pass(20*MINUTE);
  assert.deepEqual(x.checks(),[]);
  between(x.asked.length-asked,4,10);
  between(changes()-before,1,5);
});

test('without a record from the PC it stays at half an hour, and a restart in between loses nothing',async t=>{
  const none=await working(t,2,0),from=none.now;
  await none.pass(28*MINUTE);
  assert.deepEqual([none.checks(),none.asked],[[],[]]);
  await none.pass(3*MINUTE);
  assert.equal(none.checks().length,1);
  between(none.minutes(from)[0],28,30.2);
  // Its thread is known, but the PC knows nothing of it.
  const unknown=await working(t,2,0);
  unknown.ids.forEach((id,i)=>unknown.service().sql.exec('UPDATE dot_agents SET thread=? WHERE agent_id=?','00000000000'+i,id));
  await unknown.pass(28*MINUTE);
  assert.deepEqual(unknown.checks(),[]);
  between(unknown.asked.length,3,7);

  const x=await working(t,2);
  x.ids.forEach(x.still);
  await x.pass(6*MINUTE);
  assert.equal(x.checks().length,1);
  x.restart();
  await x.pass(20*MINUTE);
  assert.equal(x.checks().length,1);
});

test('each Dot is judged by its own workers, and the PC is asked at most once in five minutes for each',async t=>{
  const x=await working(t,1,1,{dots:['dot','dot1']}),other=await x.spawn('Other.',{dot:'dot1'});
  await x.pass(MINUTE);
  x.works(other,7*MINUTE);
  const [a]=x.ids;
  x.still(a);
  const from=x.now;
  await x.pass(25*MINUTE);
  assert.deepEqual(x.checks().map(c=>c.dot),['dot']);
  between(x.minutes(from)[0],8,10.2);
  assert(x.asked.length<=10,String(x.asked.length));
});
