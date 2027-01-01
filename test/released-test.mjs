// What is set free is seen and used at once: a held result by its reader, a place by whoever waits for it.
import assert from 'node:assert/strict';
import test from 'node:test';
import {scoped} from './dot-call-fixture.mjs';
import {setup} from './dot-fixture.mjs';

test('a DONE released after its checker did not start is beyond the position of its reader',async t=>{
  const x=await setup(t,{look:'new'});
  const lead=await x.lease();
  const a=(await lead('spawn',{dot:'dot',workers:[{effort:'low',count:1}],brief:scoped('Repair the parser.'),apply:true})).workers[0].id;
  const {d,o}=await x.look(a);
  await x.ack(a);

  // 1. Worker finishes early while op.outcome==='claimed' -> inserts dot_pending_looks.
  const done=await x.finish(a,'DONE','Fixed parser.ts.');
  // 2. Maintenance pause holds the handover (exact scenario of test/dot-look-test.mjs:441).
  await x.admin('dot-worker-maintenance',{paused:true});
  await x.report(a,{path:d.expectedPath,status:'spawned'});
  // mail_publications now records done.id at the spawned report's seq, even though WORKER_HELD still hides it!

  // 3. Another message happens in the room while paused; lead polls and advances its afterSeq cursor.
  await lead.tool('mail_send',{job:x.job,kind:'REPORT',to:'pc',body:'Status check.',clientRequestId:'report-1'});
  const firstRead=await lead.tool('mail_read',{for:'pc',job:x.job,afterSeq:0});
  assert(!firstRead.messages.some(m=>m.id===done.id),'DONE is still held during pause');
  const cursor=Math.max(...firstRead.messages.map(m=>m.seq));

  // 4. Pause lifts -> settle() deletes dot_pending_looks and spawns reviewer b.
  await x.admin('dot-worker-maintenance',{paused:false});
  let b;
  for(let i=0;i<60 && !b;i++){
    b=(await x.list({includeRetired:false})).workers.find(w=>w.id!==a);
    if(!b)await new Promise(r=>setTimeout(r,100));
  }
  assert(b,'reviewer worker created once unpaused');

  // 5. Reviewer b fails to start -> takeBack restores worker a, making done.id the final, sole DONE of the task.
  await x.look(b.id);
  await x.ack(b.id);
  await x.report(b.id,{status:'rejected',reason:'Start failed.'},{body:'Start failed.'});
  assert.equal((await lead.tool('mail_status',{job:x.job,instruction:o.taskId})).instruction.state,'done',
    'task is finished with done.id as its final result');

  // 6. Lead reads incrementally from its saved cursor (just as mail_wait / lead-auto / dot watch do).
  const nextRead=await lead.tool('mail_read',{for:'pc',job:x.job,afterSeq:cursor});
  assert(nextRead.messages.some(m=>m.id===done.id),
    `incremental mail_read(afterSeq=${cursor}) permanently missed final DONE ${done.id}; got=${JSON.stringify(nextRead.messages.map(m=>[m.id,m.kind,m.seq]))}`);
});

test('closing a room gives the place of its worker to one that waits in another room',async t=>{
  const x=await setup(t,{look:'off'});
  // Create a second room (roomA) that can be closed; keep x.job (roomB) open.
  const roomA='room-to-close';
  await x.admin('room-register',{job:roomA,note:'Room A'});
  const leadA=await x.lease(undefined,roomA);

  // 1. Worker A in roomA is actively running (holding a Dot seat).
  const a=(await leadA('spawn',{dot:'dot',brief:scoped('Work in room A.'),apply:true,
    workers:[{model:'gpt-6.2-sol',effort:'high',count:1}]})).workers[0].id;
  await x.deliver(a);

  // 2. Worker B in roomB (x.job) is spawned and hits ChatGPT's thread limit -> waits in dot_seats (~10 min).
  const b=(await x.spawn(scoped('Work in room B.'))).worker.id;
  await x.look(b);
  await x.ack(b);
  await x.report(b,{status:'rejected',reason:'Agent thread limit reached.'},{body:'Agent thread limit reached.'});
  const before=await x.get(b);
  assert(before.waitsForSeat,'worker B is waiting for a seat on dot');
  const nextTryBefore=Date.parse(before.waitsForSeat.nextTryAt);

  // 3. Force-close roomA -> retires busy worker A via endRoomWorkers(), freeing a seat on dot.
  const closed=await x.admin('room-close',{job:roomA,force:true});
  assert.equal(closed.closed,true);
  assert.equal((await x.get(a)).state,'retired');

  // Compare with retiring a worker directly: seatFree brings dot_seats.again to <= now and wakes worker B immediately.
  await new Promise(r=>setTimeout(r,800));
  const after=await x.get(b);
  const turnB=await x.turn(b);
  const nextTryAfter=after.waitsForSeat?Date.parse(after.waitsForSeat.nextTryAt):0;
  assert(turnB.controlId!==null || nextTryAfter<nextTryBefore,
    `worker B was never woken after room-close freed worker A's seat: controlId=${turnB.controlId}, waitsForSeat=${JSON.stringify(after.waitsForSeat)}`);
});
