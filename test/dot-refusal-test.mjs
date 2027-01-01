// A worker whose mail does not fit its turn is told what to write instead, or that it ends here. Only values of its own instruction.
import assert from 'node:assert/strict';
import test from 'node:test';
import {clocked,MINUTE} from './clock-fixture.mjs';

async function started(t){
  const x=await clocked(t),other=await x.spawn('Something else.'),id=await x.spawn('Check it.');
  await x.pass(MINUTE);
  const o=x.op(id),refused=async(kind,fields,worker=id)=>{
    const r=await x.talk(worker,kind,fields);
    assert.equal(r.error?.message,'worker_generation_mismatch',JSON.stringify(r));
    const kept=JSON.parse(x.one('SELECT detail FROM audit ORDER BY rowid DESC LIMIT 1').detail);
    assert.deepEqual([kept.error,kept.reasons,kept.worker??worker],['worker_generation_mismatch',r.error.data.reasons,worker],'the record names the same reason');
    // Nothing of the other worker, and no ID of Madang's own.
    const theirs=x.op(other);
    for(const secret of [other,theirs.task_id,theirs.control_id,theirs.op_id,x.op(worker).op_id].filter(v=>worker===id || v!==other))
      assert(!r.error.data.message.includes(secret),secret);
    return r.error.data;
  };
  return {x,id,other,o,refused};
}

test('what it can put right is named with the value to write, and the corrected message is taken',async t=>{
  const {x,id,o,refused}=await started(t),end='. Leave the rest as it is.',start='Nothing was stored. Send the same message once more with ';
  assert.deepEqual(await refused('DONE',{clientRequestId:'DONE-1'}),{reasons:['client_request_id'],message:`${start}clientRequestId: "DONE-${o.control_id}"${end}`});
  assert.deepEqual((await refused('QUESTION',{clientRequestId:'DONE-'+o.control_id})).message,`${start}clientRequestId: "QUESTION-${o.control_id}"${end}`);
  assert.deepEqual(await refused('REPORT',{clientRequestId:'first'}),{reasons:['client_request_id'],
    message:`${start}clientRequestId: "REPORT-${o.control_id}" or "REPORT-${o.control_id}-2", "REPORT-${o.control_id}-3" and so on${end}`});
  // Its control instead of its task, as on 2026-12-27.
  assert.deepEqual(await refused('DONE',{replyTo:o.control_id}),{reasons:['reply_to'],message:`${start}replyTo: "${o.task_id}"${end}`});
  // More than one thing at once, with a message that does not exist.
  assert.deepEqual(await refused('DONE',{replyTo:'m999999',clientRequestId:'x'}),{reasons:['client_request_id','reply_to'],
    message:`${start}clientRequestId: "DONE-${o.control_id}", and replyTo: "${o.task_id}"${end}`});
  assert.equal(x.op(id).result_id,null);
  x.ok(await x.talk(id,'DONE'));
  assert.equal(x.op(id).outcome,'done');
});

test('the wrong room is named with the right one',async t=>{
  const {x,o,refused}=await started(t);
  x.ok(await x.box.admin('room-register',{job:'second-room',title:'Second'}));
  assert.deepEqual(await refused('DONE',{job:'second-room'}),{reasons:['job'],
    message:'Nothing was stored. Send the same message once more with job: "work-room". Leave the rest as it is.'});
});

test('where nothing helps it is told to end',async t=>{
  const {x,id,o,refused}=await started(t),ends=/^Nothing was stored: .+\. Sending it again will not help\. End here\.$/;
  // It has asked, so this turn has its result.
  x.ok(await x.talk(id,'QUESTION'));
  const twice=await refused('DONE');
  assert.deepEqual(twice.reasons,['result_exists']);
  assert.match(twice.message,ends);
  // The task is over, and a later one has taken its place.
  const {x:y,id:b,o:first,refused:no}=await started(t);
  y.ok(await y.talk(b,'DONE'));
  assert.deepEqual((await no('DONE',{clientRequestId:'DONE-late'})).reasons,['result_exists']);
  await y.lead('send',{worker:b,body:'MADANG-SCOPE-V1: Read the test notes and answer.\nAgain.'});
  await y.pass(MINUTE);
  assert.notEqual(y.op(b).task_id,first.task_id);
  const past=await no('REPORT',{replyTo:first.task_id,clientRequestId:'REPORT-'+first.control_id+'-9'});
  assert.deepEqual(past.reasons,['turn_over']);
  assert.match(past.message,ends);
  assert(!past.message.includes(y.op(b).task_id),'nothing of the later task goes to a turn that is over');
});
