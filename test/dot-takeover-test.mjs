// A Dot has one subscription, and the last conversation that asks for it gets it. And a connection is accepted from its
// first request on, although the key-value store still gives what was there before the sign-in. Time is played.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import test from 'node:test';
import {clocked,HOUR,MINUTE} from './clock-fixture.mjs';

const secret=()=>'whsec_'+randomBytes(32).toString('base64');
async function chats(t){
  const x=await clocked(t),posted=[],served=globalThis.fetch;
  globalThis.fetch=async(url,init)=>{
    if(!JSON.parse(init.body).challenge)posted.push(new URL(url).pathname.slice(1));
    return served(url,init);
  };
  t.after(()=>{globalThis.fetch=served;});
  const subscribe=(chat,key)=>x.box.subscribe('cloud',x.dot.dot.grant,{name:'mail.received',arguments:{to:'dot'},
    delivery:{mode:'webhook',url:'https://hook.example.invalid/'+chat,secret:key}},'dot');
  const states=()=>Object.fromEntries(x.rows('SELECT url,state FROM subscriptions').map(r=>[new URL(r.url).pathname.slice(1),r.state]));
  return Object.assign(x,{posted,subscribe,states,first:x.one('SELECT secret FROM subscriptions').secret});
}

test('a new subscription takes over from the earlier one, with what was still on its way',async t=>{
  const x=await chats(t);
  x.dot.dot.mode=503;
  await x.spawn('Part.');
  await x.pass(1000);
  assert(x.posted.includes('dot') && x.one("SELECT count(*) n FROM deliveries WHERE state='pending'").n===1,'the first chat was asked and did not answer');
  x.dot.dot.mode='up';
  x.posted.length=0;
  x.ok(await x.subscribe('new',secret()));
  assert.deepEqual(x.states(),{dot:'replaced',new:'active'});
  await x.pass(1000);
  assert.equal(x.dot.dot.taken.filter(c=>c.phase==='spawn').length,1,'the start that waited is taken up');
  assert(x.posted.length && x.posted.every(chat=>chat==='verification' || chat==='new'),'only the new chat hears of it: '+x.posted);
  await x.spawn('Another.');
  await x.pass(1000);
  assert(!x.posted.includes('dot'));
});

test('ChatGPT renewing the replaced subscription does not take it back, asking for it anew does',async t=>{
  const x=await chats(t),key=secret();
  x.ok(await x.subscribe('new',key));
  const renewal=await x.subscribe('dot',x.first);
  assert.equal(renewal.error?.code,-32012,JSON.stringify(renewal));
  assert.deepEqual(x.states(),{dot:'replaced',new:'active'});
  x.ok(await x.subscribe('new',key));
  assert.deepEqual(x.states(),{dot:'replaced',new:'active'},'the one in use is renewed as before');
  const again=secret();
  x.ok(await x.subscribe('dot',again));
  assert.deepEqual(x.states(),{dot:'active',new:'replaced'},'a new request in the first chat');
  // Nobody has it any more: a renewal is welcome.
  await x.pass(29*24*HOUR);
  x.ok(await x.subscribe('dot',again));
  x.ok(await x.box.unsubscribe('cloud',{name:'mail.received',arguments:{to:'dot'},delivery:{url:'https://hook.example.invalid/dot'}},'dot'));
  x.ok(await x.subscribe('new',key));
  assert.deepEqual(x.states(),{dot:'stopped',new:'active'});
});

test('a new connection counts from its sign-in on, also after a restart and while KV is behind',async t=>{
  const x=await clocked(t),d=x.dot.dot,key='grant:owner:'+d.grant,stored=x.grants.get(key);
  const {expiresAt,...waiting}=stored;
  const asks=async()=>{
    x.restart();
    return await x.box.dotVersion('dot',{dot:'dot',grantId:d.grant,binding:d.binding})!==null;
  };
  const written=grant=>x.box.noteGrant({id:d.grant,dot:'dot',version:stored.metadata.dotVersion,binding:d.binding,expiresAt:expiresAt*1000,...grant});
  for(const behind of [waiting,undefined]){
    if(behind)x.grants.set(key,behind);else x.grants.delete(key);
    x.db.prepare("DELETE FROM state WHERE k='dot-signed:dot'").run();
    await written({pending:true});
    assert.equal(await asks(),false,'an approval alone is no connection');
    await written({pending:false});
    assert.equal(await asks(),true);
    await x.pass(6*MINUTE);
    assert.equal(await asks(),false,'KV is asked alone after that');
  }
  x.grants.set(key,stored);
  assert.equal(await asks(),true);
  // Ended: what was kept is no longer worth anything, whatever KV still gives.
  x.db.prepare("DELETE FROM state WHERE k='dot-signed:dot'").run();
  await written({pending:false});
  x.ok(await x.box.revokeCloud('dot'));
  assert.equal(await asks(),false);
  assert.equal(x.one("SELECT count(*) n FROM state WHERE k LIKE 'dot-signed:%'").n,0);
});
