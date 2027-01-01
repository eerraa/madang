import assert from 'node:assert/strict';
import test from 'node:test';
import {scoped} from './dot-call-fixture.mjs';
import {dot,setup} from './dot-fixture.mjs';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {dotWorkerCommand} from '../cli/dot-worker.mjs';

test('a late rejection publishes the checker’s held DONE beyond the lead’s last read',async t=>{
  const x=await setup(t,{look:'new'}),lead=await x.lease();
  const start=async body=>(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped(body),apply:true})).workers[0].id;
  const read=afterSeq=>lead.tool('mail_read',{for:'pc',job:x.job,afterSeq});
  const author=await start('Repair the parser.'),other=await start('Check the docs.');
  await x.deliver(author);
  await x.deliver(other);
  await x.finish(author,'DONE','Written.');
  const {worker:checker}= (await x.turn(author)).takenOverBy;
  await x.look(checker);
  await x.ack(checker);
  const done=await x.finish(checker,'DONE','CHANGED\nFixed one more case.');
  const later=await x.finish(other,'REPORT','Reading the examples.');
  const page=await read(0);
  assert(!page.messages.some(m=>m.id===done.id),'the result is held until the Dot replies');
  assert.equal(page.messages.at(-1).id,later.id);

  const refusal=await x.report(checker,{status:'rejected'},{body:'Agent thread limit reached.'});
  const visible=(await read(0)).messages.find(m=>m.id===done.id);
  assert.equal(visible?.deliveryConflict?.reportId,refusal.id,'the result is now visible as evidence');
  const next=await read(page.nextSeq);
  assert.deepEqual(next.messages.map(m=>m.id),[done.id],'reading onward must also deliver the conflicting DONE');
  assert.deepEqual((await read(next.nextSeq)).messages,[]);
});

test('watch --after reports a DONE released after a different worker’s stop',async t=>{
  const x=await setup(t),{job}=x,subject='a'.repeat(64),lead=await x.lease(subject);
  // As in dot-worker-cli-test, use a disposable profile and a virtual watch clock. Lists come from the fixture server.
  process.env.MADANG_HOST_HOME=x.f.root;
  for(const key of ['MADANG_URL','MADANG_AGENT','ILSON_AGENT','MADANG_REMOTE_WORKER'])delete process.env[key];
  writeFileSync(join(x.f.root,'lead-trust.json'),JSON.stringify({origin:'http://localhost:'+x.f.port,owner:'b'.repeat(64),enabled:true}));
  let at=0;
  t.mock.method(performance,'now',()=>at);
  const watch=async(...args)=>{
    const r=await dotWorkerCommand(['watch','--job',job,'--for','1',...args],{
      home:x.f.client,leadSession:()=>subject,checkLead:async()=>({}),sleep:async ms=>{at+=ms;},
      broker:async({action,payload})=>({ok:true,...await x.admin(action,{...payload,subject})})
    });
    assert.equal(r.exit,0,JSON.stringify(r.out));
    return r.out;
  };
  const start=async brief=>(await lead('spawn',{dot,workers:[{effort:'low',count:1}],brief:scoped(brief),apply:true})).workers[0];
  const old=await start('Check the docs.');
  await x.deliver(old.id);
  await x.store(db=>db.prepare('UPDATE messages SET created_at=created_at-180000').run());
  const fast=await start('Check the examples.'),{d}=await x.look(fast.id);
  await x.ack(fast.id);
  const done=await x.finish(fast.id,'DONE','All examples checked.');
  assert.equal((await x.turn(fast.id)).resultId,null,'the Dot has not confirmed this start yet');

  await x.act('check',{worker:old.id});
  const o=await x.turn(old.id);
  const probe=await x.mail.claim(await x.control(old.id),o.controlId,'check');
  const sign=await probe.report({agents:[{path:old.path,status:'completed'}]});
  const first=await watch();
  assert.deepEqual([first.events.map(e=>e.reason),Number(first.after.slice(1))>sign.seq],[['stopped'],true]);
  await x.act('retire',{worker:old.id,force:true,expectedOpId:old.activeOpId});

  await x.report(fast.id,{path:d.expectedPath,status:'spawned'});
  const mail=await lead.tool('mail_read',{for:'pc',job,afterSeq:sign.seq});
  assert.deepEqual(mail.messages.map(m=>m.id),[done.id],'the DONE actually became visible after this stop');
  const next=await watch('--after',first.after);
  assert.deepEqual(next.events.map(e=>[e.reason,e.resultId]),[['ended',undefined],['done',done.id]],'the lead saw neither this completion nor that the owner ended the other one');
});
