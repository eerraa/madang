// What a Dot worker is told it may do. Madang only says which tasks are for reading; the rest is set in Ilson.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {dot,setup} from './dot-fixture.mjs';

const line=(needs)=>'MADANG-SCOPE-V1: Purpose: Repair the parser. Material: parser.js. '+{
  read:"Tools: file read, list and search in the whole project, also reading other paths the task names, and Ilson's skills and MCP tools with their files. Report the findings in Madang, then end. No edits, no commands.",
  edit:"Tools: file read, edits and local checks in the whole project, also reading other paths the task names, and Ilson's skills and MCP tools with their files. Change all that the purpose needs, also beyond the material, and nothing else. Report in Madang, then end."}[needs]+'\nGo.';
const EDITS='What this task may do: read, edit and run what the task needs with the tools this Dot already has, under their own permissions and approval rules: in the project folder, and outside it only on a path the task names. ';
const READS='What this task may do: read-only. Read, list, search and analyse with the tools this Dot already has. No edits and no commands. Send BLOCKED if the task needs more. ';
/** Which of the two the message says. */
const told=({args})=>[EDITS,READS].filter(s=>args.message.includes(s)).map(s=>s===EDITS?'edit':'read').join();

test('a lead on the command line has a Dot edit, whatever the PC allows its own agents',async t=>{
  const x=await setup(t,{also:['dot2']}),room='cli/room';
  await x.admin('room-register',{job:room});
  await x.subscribe(x.clouds.dot2,'dot2');
  const lead=await x.lease(undefined,room);
  const start=async(to,brief)=>{
    const o={dot:to,workers:[{effort:'max',count:1}],brief},p=await lead('spawn',o);
    return (await lead('spawn',{...o,request:p.request,expectedBindingHash:p.bindingHash,apply:true})).workers[0];
  };
  assert.deepEqual((await x.list({job:room,includeDots:true})).available,[{dot,state:'ready'},{dot:'dot2',state:'ready'}]);
  assert.equal((await x.list({job:room})).available,undefined,'only who asks pays for it');
  const a=await start(dot,line('edit')),b=await start('dot2',line('read'));
  assert.deepEqual([a.alias,b.alias],['max-1','max-2'],'a name is taken once in a room, whichever Dot it is');
  assert.equal(told(await x.deliver(a.id)),'edit');
  const o=await x.turn(a.id);
  await x.mail.send(room,{kind:'DONE',strictDone:true,replyTo:o.taskId,fromLabel:a.id,clientRequestId:'DONE-'+o.controlId,body:'Done.'});
  assert.equal((await lead('send',{worker:'max-1',body:line('edit')})).workers[0].state,'busy');
});

test('the owner has a Dot edit from a device that may approve; from another one and as managed work it only reads',async t=>{
  const x=await setup(t),{job}=x,pcAgent=(await x.room()).targets.find(v=>v.kind==='pc').id;
  const first=await x.spawn(line('edit'));
  assert.equal(told(await x.deliver(first.worker.id)),'read','a device without a key of its own');
  await x.finish(first.worker.id);
  const approver=await x.enroll('approve'),work=await x.enroll('work'),worker=first.worker.id;
  const give=async client=>{
    await client.call('dot-worker',{op:'send',job,request:randomUUID(),worker,body:line('edit')});
    const said=told(await x.deliver(worker));
    await x.finish(worker);
    return said;
  };
  assert.deepEqual([await give(approver),await give(work)],['edit','read']);
  const assign=(assigneeKind,assigneeId,more)=>x.admin('work-assign',{job,request:randomUUID(),assigneeKind,assigneeId,
    maxExternalRuns:2,deadlineAt:Date.now()+600000,sessionReuse:false,...more});
  const managed=async more=>{await assign('dot_worker',worker,{readOnly:true,...more});const said=told(await x.deliver(worker));await x.finish(worker);return said;};
  assert.equal(await managed({body:line('read')}),'read');
  // Also on an instruction with which an agent of the PC may do more.
  await x.pc.permit('develop');
  const {runId}=await assign('console_pc',pcAgent,{body:line('edit'),readOnly:false});
  assert.equal(await managed({relationKind:'child',parentRunId:runId,deadlineAt:Date.now()+300000}),'read');
});
