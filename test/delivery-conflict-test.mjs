// The Dot says that a worker was not started, and the worker shows that it was.
import assert from 'node:assert/strict';
import test from 'node:test';
import {scoped} from './dot-call-fixture.mjs';
import {setup} from './dot-fixture.mjs';
import {clocked,MINUTE} from './clock-fixture.mjs';

test('a start that the Dot calls refused keeps the result its worker has already sent',async t=>{
  const x=await setup(t,{look:'off'});
  const lead=await x.lease();
  const w=(await x.spawn(scoped('Repair the parser.'))).worker.id;
  await x.look(w);
  await x.ack(w);
  const o=await x.turn(w);
  // Worker finishes and reports DONE before the carrier finishes its own control report.
  const done=await x.finish(w,'DONE','CHANGED\nFixed parser.ts.');
  // Carrier then sends a contradictory rejected control report (same real-world pattern as dot-look-test.mjs:371).
  await x.report(w,{status:'rejected',reason:'Start not confirmed.'},{body:'Start not confirmed.'});

  const worker=await x.get(w);
  const turn=await x.turn(w);
  const mail=(await lead.tool('mail_read',{for:'pc',job:x.job,afterSeq:0})).messages;
  const status=await lead.tool('mail_status',{job:x.job,instruction:o.taskId});
  assert.notEqual(worker.retireReason,'spawn_failed',
    `worker retired as spawn_failed despite already sending DONE ${done.id}: worker=${JSON.stringify({state:worker.state,retireReason:worker.retireReason,attention:worker.attention})} turn=${JSON.stringify({outcome:turn.outcome,resultId:turn.resultId})} mailHasDone=${mail.some(m=>m.id===done.id)} status=${status.instruction.state}`);
});

test('a next task that the Dot calls refused stays open while its worker reports progress',async t=>{
  const x=await setup(t,{look:'off'});
  const w=(await x.spawn(scoped('Initial task.'))).worker.id;
  await x.work(w);
  await x.task(w,scoped('Follow-up edit.'));
  await x.look(w);
  await x.ack(w);
  const o=await x.turn(w);
  await x.mail.send(x.job,{kind:'REPORT',replyTo:o.taskId,fromLabel:w,
    clientRequestId:'REPORT-'+o.controlId+'-1',body:'Saved edit to parser.ts.'});
  await x.report(w,{status:'rejected',reason:'Delivery could not be confirmed.'},{body:'Delivery could not be confirmed.'});

  const worker=await x.get(w);
  assert.equal(worker.attention,'uncertain',
    `worker reset to ${worker.state} with attention=${worker.attention} after progress REPORT`);
});

test('a start refused for want of a place is not asked for again once its worker has read the task',async t=>{
  const x=await clocked(t);
  const d=x.dot.dot;
  d.mode='manual';
  const auth={authenticatedDot:d.label,authenticatedBinding:d.binding};
  const w=await x.spawn('Apply edit to parser.ts.');
  const op1=x.service().currentOperation(w);
  const control1=String(op1.control_id);
  const cjob='~agent/'+op1.root_id;

  // Carrier reads control, gets one-time code, and ACKs.
  const dotInbox=x.ok(await x.box.read('cloud',{for:'dot',job:cjob,afterSeq:0,...auth},undefined,'dot'));
  const ctrlMsg=dotInbox.messages.find(m=>m.id===control1);
  const code=ctrlMsg.dotAgent.args.message.match(/dc[0-9a-f]{32}/)[0];
  x.ok(await x.say(d,{job:cjob,kind:'ACK',replyTo:control1,fromLabel:'dot',
    body:'ACK',clientRequestId:'ACK-'+control1}));

  // Worker trades its one-time code via mail_status({access}) and reads its inbox (sets dot_access.used_at).
  const acc=x.ok(await x.box.status('cloud',{access:code},undefined,[],{dot:'dot',binding:d.binding,grantId:d.grant}));
  const key=acc.agent.access;
  const workerInbox=x.ok(await x.box.read('cloud',{for:w,job:x.job,access:key,afterSeq:0,...auth},undefined,'dot'));
  assert(workerInbox.messages.some(m=>m.id===op1.task_id),'worker received task brief');
  const usedAt=x.one('SELECT used_at FROM dot_access WHERE control_id=?',control1).used_at;
  assert(usedAt!=null,'dot_access.used_at recorded');

  // Carrier then reports a seat-limit rejection while the worker is executing (before first REPORT/DONE).
  x.ok(await x.say(d,{job:cjob,kind:'DONE',strictDone:true,replyTo:control1,fromLabel:'dot',
    body:'Agent thread limit reached.',clientRequestId:'DONE-'+control1,
    agentResult:{v:1,phase:'spawn',root:op1.root_id,control:control1,worker:w,status:'rejected',reason:'Agent thread limit reached.'}}));

  // Advance clock past the 10-minute seat retry interval.
  await x.pass(15*MINUTE);
  const op2=x.service().currentOperation(w);
  const controls=x.rows('SELECT control_id,used_at FROM dot_access WHERE agent_id=? ORDER BY rowid',w);
  assert.equal(controls.length,1,
    `task silently launched a second time after worker already read it: controls=${JSON.stringify(controls)} outcome=${op2.outcome}`);
});
