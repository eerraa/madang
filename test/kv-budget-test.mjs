import test from 'node:test';
import assert from 'node:assert/strict';
import {api,dotWorkers} from './server-client.mjs';
import {kvFixture} from './kv-fixture.mjs';
import {scoped} from './dot-call-fixture.mjs';
import {setup} from './dot-fixture.mjs';

const status = m => m.call(m.root,'mail_status',{});
const row = async (m,label='dot') => (await status(m)).dots.find(d=>d.label===label) ?? {connections:0};
const room = m => m.web('room?job='+encodeURIComponent(m.job));
async function two(t,preload) {
  const m=await setup(t,{preload});
  const other=await m.approve('dot2');
  await dotWorkers(api(m.f).tool,m.root,'dot2');
  await m.subscribe(other,'dot2');
  return {...m,other};
}
// A lead starts a worker for a task and looks at it while it works: 120 times, with a report in between, or ten times.
async function task(m,short=false) {
  const lead=m.lead??=await m.lease();
  const {id}=(await lead('spawn',{dot:'dot',workers:[{effort:'low',count:1}],brief:scoped('a'),apply:true})).workers[0];
  await m.deliver(id);
  const {taskId,controlId}=await m.turn(id);
  assert.equal((await m.mail.read(id,m.job)).messages[0].id,taskId);
  const look=async n=>{for(let i=0;i<n;i++)assert.equal((await m.get(id)).state,'busy');};
  await look(short?10:60);
  if(!short) {
    await m.mail.send(m.job,{kind:'REPORT',replyTo:taskId,fromLabel:id,clientRequestId:'REPORT-'+controlId,body:'Read the sample.'});
    await look(60);
  }
  await m.finish(id);
  assert.equal((await m.get(id)).state,'idle');
}
test('KV budget with two connectors, list exhausted',async t=>{
  const meter=kvFixture();
  const m=await two(t,meter.preload);
  const counts=options=>meter.counts(m.f,options);
  const setup=await counts();
  await status(m);
  await counts({listDown:true});
  assert(setup.list>0 && setup.read>0 && setup.write>0 && setup.delete>0,'all four operations instrumented');
  await task(m);
  const work=await counts();
  for(let i=0;i<5;i++) {
    await m.web('rooms');
    const targets=(await room(m)).targets.filter(d=>d.dotConnected);
    assert.equal(targets.length,2);
  }
  const web=await counts();
  for(let i=0;i<5;i++)assert.equal((await status(m)).dots.filter(d=>d.connections===1).length,2);
  const root=await counts();
  await task(m,true);
  const short=await counts();
  t.diagnostic(JSON.stringify({work,short,web,root}));
  assert.equal(web.requests,10);
  assert.equal(root.requests,5);
  for(const measurement of [work,short,web,root]){
    assert.equal(measurement.list,0);
    assert.equal(measurement.write,0);
    assert.equal(measurement.delete,0);
  }
  assert.equal(web.read+root.read,0);
  assert(short.read<=16);
  assert(short.requests<=40);
  assert(short.rowsWritten<=155);
  assert(work.read<=18);
  assert(work.requests<=160);
  // Five writes for the access code of its control: the row, its two keys, the trade and the first use.
  assert.equal(work.byTable.dot_access,5);
  assert(work.rowsWritten<=195);
});

test('restarts with two subscribed connectors and an unsubscribed one need no list and lose no connection',async t=>{
  const meter=kvFixture(), m=await two(t,meter.preload);
  const third=await m.approve('dot3');
  const restart=async () => {
    await m.f.stop();
    await m.f.start({test:true,preload:meter.preload});
    await meter.counts(m.f,{listDown:true});
  };
  const old=(await status(m)).dots;
  for(let i=0;i<2;i++) {
    await restart();
    assert.deepEqual((await status(m)).dots,old);
    assert.equal((await m.call(third,'mail_status',{})).role,'workers');
    for(const token of [m.cloud,m.other])assert.equal((await m.call(token,'mail_status',{})).activeSubscriptions,1);
    assert.equal((await meter.counts(m.f)).list,0);
  }
  const before=await row(m,'dot2');
  // Deleting the OAuth grant of a disconnected Dot is the one step that lists.
  await meter.counts(m.f,{listDown:false});
  await m.admin('dot-disconnect',{dot:'dot2',roleRevision:before.roleRevision});
  const replacement=await m.approve('dot2');
  await m.subscribe(replacement,'dot2');
  await restart();
  const after=await row(m,'dot2');
  assert.deepEqual(await row(m,'dot3'),old.find(d=>d.label==='dot3'));
  assert.equal(after.role,'workers');
  assert.notEqual(after.roleRevision,before.roleRevision);
  assert.equal((await m.call(replacement,'mail_status',{})).activeSubscriptions,1);
  assert.notEqual((await api(m.f).requestRpc(m.other,'tools/list',{})).status,200);
  assert.equal((await meter.counts(m.f)).list,0);
});

test('pending, code exchange, renewal and client revocation affect one approval only',async t=>{
  const meter=kvFixture(), m=await setup(t,{preload:meter.preload});
  const exchange=await m.approve('dot2',true);
  const {send,requestRpc}=api(m.f);
  const oauth=async fields=>{
    const r=await send('/oauth/token',new URLSearchParams({client_id:m.client_id,...fields}).toString(),
      {'Content-Type':'application/x-www-form-urlencoded'});
    assert.equal(r.status,200);
    return r.text?r.json():null;
  };
  assert.equal((await row(m,'dot2')).pending,1);
  assert.equal((await row(m,'dot2')).connections,0);
  await meter.counts(m.f,{listDown:true});
  const token=(await exchange()).json();
  const live=await row(m,'dot2');
  assert.equal(live.pending,0);
  assert.equal(live.connections,1);
  const renewed=await oauth({grant_type:'refresh_token',refresh_token:token.refresh_token});
  assert.equal((await m.call(renewed.access_token,'mail_status',{})).label,'dot2');
  await oauth({token:token.access_token,token_type_hint:'access_token'});
  assert.deepEqual(await row(m,'dot2'),live);
  assert.equal((await meter.counts(m.f,{})).list,0);
  await oauth({token:renewed.refresh_token,token_type_hint:'refresh_token'});
  assert.equal((await row(m,'dot2')).connections,0);
  assert.notEqual((await requestRpc(renewed.access_token,'tools/list',{})).status,200);
  const next=await m.approve('dot2');
  assert.equal((await m.call(next,'mail_status',{})).role,'workers');
  assert.notEqual((await row(m,'dot2')).roleRevision,live.roleRevision);
  await assert.rejects(m.admin('dot-role',{dot:'dot2',roleRevision:live.roleRevision,role:'workers'}),/changed/);
  assert.equal((await row(m)).subscriptions,1);
});

test('an exhausted token list cannot delay client or owner revocation',async t=>{
  const meter=kvFixture(), m=await setup(t,{preload:meter.preload});
  const token=(await (await m.approve('dot2',true))()).json();
  const {send,requestRpc}=api(m.f);
  const previous=await row(m);
  await meter.counts(m.f,{listDown:true});
  const result=await send('/oauth/token',new URLSearchParams({client_id:m.client_id,
    token:token.refresh_token,token_type_hint:'refresh_token'}).toString(),
    {'Content-Type':'application/x-www-form-urlencoded'});
  assert.equal(result.status,500,'token cleanup failure is not reported as success');
  assert.equal((await row(m,'dot2')).connections,0);
  assert.equal((await requestRpc(token.access_token,'tools/list',{})).status,401);
  assert.deepEqual(await row(m),previous);
  await assert.rejects(m.admin('dot-disconnect',{dot:'dot',roleRevision:previous.roleRevision}),/cleanup/);
  assert.equal((await row(m)).connections,0);
  assert.equal((await requestRpc(m.cloud,'tools/list',{})).status,401);
  assert.equal((await meter.counts(m.f)).list,2,'one failed cleanup per revocation');
});

test('missing, mismatched and expired grants cannot authorize a Dot or start a worker',async t=>{
  const meter=kvFixture(),m=await two(t,meter.preload);
  const lead=await m.lease(),start=()=>lead('spawn',{dot:'dot',workers:[{effort:'low',count:1}],brief:scoped('a'),apply:true});
  const {id}=(await start()).workers[0];
  await m.deliver(id);
  // The sign-in is kept for some minutes, for a store that does not have it yet. Here it is long ago.
  await m.store(db=>db.exec("DELETE FROM state WHERE k LIKE 'dot-signed:%'"),{preload:meter.preload});
  const live=await row(m);
  for (const fault of ['missing','expired','id','label','version','binding']) {
    await meter.counts(m.f,{listDown:true,faultDot:'dot',fault});
    await assert.rejects(start(),/dot_not_single/,fault);
    assert.equal((await api(m.f).requestRpc(m.cloud,'tools/list',{})).status,401);
    await assert.rejects(m.admin('dot-role',{dot:'dot',roleRevision:live.roleRevision,role:'off'}),/changed/);
    assert.equal((await row(m)).connections,0);
    assert.equal((await row(m,'dot2')).connections,1);
    await meter.counts(m.f);
    assert.equal((await row(m)).connections,0);
    assert.equal((await meter.counts(m.f)).read,0,'no repeated display reads of a stale grant');
  }
  await meter.counts(m.f,{listDown:true,faultDot:'dot',fault:'unavailable'});
  await assert.rejects(start(),/fixture read unavailable|unavailable/);
  await meter.counts(m.f,{listDown:true});
  await m.finish(id);
  assert.equal((await m.get(id)).state,'idle','its worker went on once the grant could be read again');
  assert.equal((await meter.counts(m.f)).list,0);
});

// ChatGPT can end a connection by giving its key back, or only forget its side, and a grant can be gone without a word. Whatever became
// of it, the owner can delete the Dot, and its name is free for the next connection at once.
test('a Dot has a row until it is deleted, whatever has become of its connection',async t=>{
  const meter=kvFixture(),m=await setup(t,{preload:meter.preload});
  const {send,requestRpc}=api(m.f),shown=async()=>(await status(m)).dots.find(d=>d.label==='dot3');
  const remove=({roleRevision})=>m.admin('dot-disconnect',{dot:'dot3',roleRevision});
  const other=await row(m);
  const deleted=async(is,key)=>{
    assert.match(is.roleRevision,/^[0-9a-f]{64}$/);
    await assert.rejects(remove({roleRevision:'0'.repeat(64)}),/changed/);
    assert.deepEqual(await shown(),is,'only the one that was meant');
    assert.deepEqual(await remove(is),{dot:'dot3',disconnected:true});
    assert.equal(await shown(),undefined);
    if(key)assert.equal((await requestRpc(key,'tools/list',{})).status,401);
    await assert.rejects(remove(is),/changed/);
    assert.deepEqual(await row(m),other,'no other Dot is touched');
  };
  // Its key given back: there is nothing left to delete.
  const token=(await (await m.approve('dot3',true))()).json();
  assert.equal((await send('/oauth/token',new URLSearchParams({client_id:m.client_id,token:token.refresh_token,token_type_hint:'refresh_token'}).toString(),
    {'Content-Type':'application/x-www-form-urlencoded'})).status,200);
  assert.equal(await shown(),undefined);
  // Forgotten in ChatGPT: here it looks as if it were connected.
  let key=await m.approve('dot3'),is=await shown();
  assert.deepEqual([is.connections,is.pending,is.role],[1,0,'workers']);
  await deleted(is,key);
  // The sign-in in ChatGPT is not finished.
  const finish=await m.approve('dot3',true);
  is=await shown();
  assert.deepEqual([is.connections,is.pending,is.role],[0,1,undefined]);
  await deleted(is);
  assert.equal((await finish()).status,400,'an approval that was deleted cannot be finished');
  // Its grant is gone, has run out or is no longer the one that was allowed.
  for (const fault of ['missing','expired','id','version','binding']) {
    key=await m.approve('dot3');
    await m.store(db=>db.exec("DELETE FROM state WHERE k LIKE 'dot-signed:%'"),{preload:meter.preload});
    await meter.counts(m.f,{faultDot:'dot3',fault});
    is=await shown();
    assert.deepEqual([is.connections,is.pending,is.subscriptions,is.role],[0,0,0,undefined],fault);
    await assert.rejects(m.admin('dot-role',{dot:'dot3',roleRevision:is.roleRevision,role:'off'}),/changed/,'only one that is connected is switched');
    await deleted(is);
    await meter.counts(m.f,{fault:''});
    assert.equal((await requestRpc(key,'tools/list',{})).status,401,'its grant went with it: '+fault);
  }
  key=await m.approve('dot3');
  assert.deepEqual((({connections,role})=>({connections,role}))(await shown()),{connections:1,role:'workers'});
  assert.equal((await m.call(key,'mail_status',{})).label,'dot3');
});

// ChatGPT asks for the tools right after it signed in. The store may still give the approval as it was before that, and the
// server knows better: it was told of the sign-in when it happened.
test('a new connection works at once, also while the store still gives its state before the sign-in',async t=>{
  const meter=kvFixture(),m=await setup(t,{preload:meter.preload});
  const finish=await m.approve('dot2',true);
  await meter.counts(m.f,{faultDot:'dot2',fault:'pending'});
  assert.equal((await row(m,'dot2')).pending,1);
  const key=(await finish()).json().access_token;
  const answer=await m.call(key,'mail_status',{});
  assert.deepEqual([answer.principal,answer.label],['cloud','dot2']);
  assert.deepEqual((({connections,pending})=>({connections,pending}))(await row(m,'dot2')),{connections:1,pending:0});
});
