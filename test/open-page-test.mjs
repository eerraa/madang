// An open Console page that asks every few seconds hears that its last answer still holds as long as nothing was written that it
// shows, and gets everything otherwise. With a lead that looks for new mail every few seconds and workers that read theirs, the
// page went through its whole room again each time, which can use up a day's rows of the free plan in some hours.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {scoped} from './dot-call-fixture.mjs';
import {dot,setup} from './dot-fixture.mjs';
import {seen} from './open-page-check.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
async function page(t){
  const x=await setup(t,{events:[]}),{job,web}=x,paths=['rooms','room?job='+job],kept={};
  // As the page does: its last answer, or a new one where that does not hold any more.
  const look=async()=>{
    const same=[];
    for(const path of paths){
      const short=kept[path]&&await web(path+(path.includes('?')?'&':'?')+'since='+encodeURIComponent(kept[path].mark));
      if(short?.same)assert.deepEqual(short,{ok:true,same:true});
      else kept[path]=short??await web(path);
      same.push(!!short?.same);
      // Whatever it was told, what it shows is what there is now.
      const now=await web(path);
      assert.deepEqual({...kept[path],mark:''},{...now,mark:''},path);
    }
    return same;
  };
  const rooms=()=>kept.rooms.rooms,room=()=>kept[paths[1]];
  const quiet=async(what,fn)=>{await look();const r=await fn();assert.deepEqual(await look(),[true,true],what+' is nothing new');return r;};
  const news=async(what,fn)=>{await look();const r=await fn();assert.deepEqual(await look(),[false,false],what+' is new');return r;};
  return {...x,look,quiet,news,rooms,room};
}

test('an open page is told that nothing is new only while that is so',async t=>{
  const x=await page(t),{job,quiet,news}=x,lead=await x.lease(),how={dot,workers:[{effort:'low',count:1}]};
  await quiet('nothing at all',async()=>{});
  // What a lead does every few seconds, and the first command of another one.
  const {lastSeq}=(await lead.tool('mail_status',{job})).room;
  await quiet('looking for mail',()=>lead.tool('mail_read',{for:'pc',job,afterSeq:lastSeq}));
  await quiet('waiting for mail',()=>lead.tool('mail_wait',{for:'pc',job,afterSeq:lastSeq,timeoutSeconds:1}));
  await quiet('the state of the room',()=>lead.tool('mail_status',{job,diagnose:true}));
  await quiet('another lead',()=>x.lease(hash('another')));
  await quiet('the workers',()=>x.admin('dot-worker-list',{job}));

  const {workers:[{id}]}=await news('a task',()=>lead('spawn',{...how,brief:scoped('a'),apply:true}));
  await news('its delivery and start',()=>x.deliver(id));
  assert.equal(x.room().participants.dotWorkers.find(w=>w.id===id).state,'busy');
  // The first look marks the task as read, which the page shows for some.
  await x.mail.read(id,job);
  await quiet('the worker reads again',()=>x.mail.read(id,job));
  await news('a question',()=>x.finish(id,'BLOCKED','Which one?'));
  // The lead at work answers it first.
  assert.deepEqual([x.rooms()[0].leadQuestions,x.rooms()[0].questions.length,x.room().participants.dotWorkers.find(w=>w.id===id).attention],[1,0,'blocked']);
  await quiet('the lead reads it',()=>lead.tool('mail_read',{for:'pc',job,afterSeq:lastSeq}));
  await news('the answer',async()=>lead('send',{worker:id,body:'This one.',answerTo:(await x.turn(id)).resultId}));
  assert.equal(x.rooms()[0].leadQuestions,undefined);
  await x.deliver(id);
  await news('the end',()=>x.finish(id));
  await news('a worker let go',()=>x.admin('dot-worker-retire',{job,worker:id,request:randomUUID()}));
  assert(!x.room().participants.dotWorkers.some(w=>w.id===id));

  // What the owner changes, here or in another window.
  await news('a note',async()=>x.web('actions',{job,requestId:randomUUID(),expectedRevision:x.room().revision,permission:x.room().permission,op:'note',body:'hello',targetIds:[]}));
  await news('another permission of the PC',()=>x.pc.permit('ask-read'));
  assert.equal(x.room().permission,'ask-read');
  await news('no more work for the Dot',async()=>x.admin('dot-role',{role:'off',dot,roleRevision:(await x.status()).dots.find(d=>d.label===dot).roleRevision}));
  assert.equal(x.room().targets.find(v=>v.id===dot).role,'off');
  assert(seen.same>10,'the check in open-page-check looked at '+seen.same);
});

test('a mark holds only for the server it came from, for half a minute and in its own form',async t=>{
  const x=await page(t),ask=mark=>x.web('rooms?since='+encodeURIComponent(mark)),{mark}=await x.web('rooms'),[id,at]=mark.split('.');
  assert.equal((await ask(mark)).same,true);
  for(const wrong of ['',id,id+'.','.'+at,id+'.x',randomUUID()+'.'+at,id+'.'+(at-30_000),id+'.'+(Number(at)+60_000),mark.toUpperCase()+'x'])
    assert.equal((await ask(wrong)).same,undefined,wrong);
  assert.equal((await x.web('rooms?state=closed&hostId=desktop&projectId=demo&since='+encodeURIComponent(mark),null,[200,400])).same,undefined);
  // Without a session there is no answer of any kind.
  await x.web('rooms?since='+encodeURIComponent(mark),null,401,{});
  await x.store(()=>{});
  assert.equal((await ask(mark)).same,undefined,'after a restart');
});

test('a PC that comes back is shown at once, and its regular words are nothing new',async t=>{
  const x=await page(t),token=randomBytes(32).toString('base64url'),hostId='desktop';
  await x.store(db=>db.prepare('UPDATE console_hosts SET hash=?,seen=? WHERE host_id=?').run(hash(token),Date.now()-3600_000,hostId));
  const sync=async()=>{
    const r=await fetch(x.f.base+'/device/v1/sync',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({hostId})});
    assert.equal(r.status,200);
  };
  const online=()=>x.room().targets.filter(v=>v.kind==='pc').map(v=>v.online);
  await x.look();
  assert.deepEqual(online(),[false]);
  await x.news('a PC that is back',sync);
  assert.deepEqual(online(),[true]);
  await x.quiet('its next word',sync);
  await x.store(db=>db.prepare('UPDATE console_hosts SET seen=? WHERE host_id=?').run(Date.now()-20_000,hostId));
  await x.quiet('and one after a while',sync);
});
