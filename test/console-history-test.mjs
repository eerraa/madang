// A disposable server with no PC host. Exercise both CLI mail and the
// authenticated browser API, including status before and after browsing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {historySession} from './history-fixture.mjs';
import {fixture} from './server-fixture.mjs';
import {api,authorizeAt,dotWorkers} from './server-client.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {manager,takeOver} from './trust-fixture.mjs';
import {join} from 'node:path';
import {asWorkerMail} from './dot-call-fixture.mjs';

const random=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('hex');

test('owner history works without a project host and does not deliver mail or grant project access',async t=>{
  const f=await fixture();t.after(()=>f.cleanup());
  f.initDisposable();
  await f.start({test:true});
  const {call,root,session}=await historySession(f);
  const {tool,requestRpc}=api(f);
  const job='team/check',worker='tester',keyId='aa112233bb445566',agent='mdg_'+keyId+'_'+random();
  const admin=(action,rest={})=>tool(root,'mail_admin',{job,action,...rest});
  const send=(kind,replyTo,body=kind)=>tool(kind==='INSTRUCTION'?root:agent,'mail_send',
    {job,to:kind==='INSTRUCTION'?worker:'pc',kind,body,clientRequestId:randomUUID(),...(replyTo&&{replyTo})});
  const manage=(req,status)=>call('history-manage',{job,...req},status);
  const detail=()=>call('history-room?job='+encodeURIComponent(job));
  const expected=room=>({expectedSeq:room.lastSeq,expectedNote:room.note,expectedState:room.state});
  await call('history-manage',{job,action:'create'},403,{...session,'X-CSRF-Token':'bogus'});
  await manage({job:'console/bypass',action:'create'},409);
  await manage({action:'create',note:'First'});
  await manage({action:'create'},409);
  // The owner sees it among the open rooms, without a project and so without a PC.
  assert.deepEqual((await call('rooms')).rooms.map(r=>[r.job,r.cli,r.hostId]),[[job,true,undefined]]);
  assert.deepEqual((await call('room?job='+job)).targets,[]);
  await admin('key-issue',{label:worker,keyId,rooms:[job],tokenHash:hash(agent)});
  const order=await send('INSTRUCTION',null,'<button>plain text</button>');
  const initial=await detail();
  assert.equal(initial.room.source,'mail');
  assert.deepEqual(initial.reviewable,[]);
  assert.equal(initial.messages[0].body,'<button>plain text</button>');
  assert.equal(initial.messages[0].deliveredAt,null);
  assert.equal(initial.workers.find(w=>w.id===worker).undelivered,1);
  assert(!JSON.stringify(initial).includes(keyId));
  assert.equal((await tool(root,'mail_status',{job,instruction:order.id})).instruction.state,'undelivered');
  await manage({action:'close',...expected(initial.room)},409);
  const mark=(seq,reviewed=true,status=200)=>call('history-review',{job,instruction:order.id,expectedSeq:seq,reviewed},status);
  await mark(order.seq,true,409);
  const done=await send('DONE',order.id);
  assert.deepEqual((await detail()).reviewable,[order.id]);
  await mark(order.seq,true,409);
  await mark(done.seq);
  assert.deepEqual((await detail()).reviewed,[order.id]);
  await mark(done.seq,false);
  assert.deepEqual((await detail()).reviewed,[]);
  await mark(done.seq);
  await send('REPORT',order.id);
  assert.deepEqual((await detail()).reviewable,[]);
  assert.deepEqual((await detail()).reviewed,[]);
  await mark((await detail()).room.lastSeq,true,409);
  await manage({action:'note',...expected(initial.room),note:'stale'},409);
  await manage({action:'note',...expected((await detail()).room),note:'검토'});
  await manage({action:'close',...expected((await detail()).room)});
  const closed=await call('history?state=closed&q='+encodeURIComponent('검토'));
  assert.deepEqual(closed.rooms.map(r=>r.job),[job]);
  assert.equal((await detail()).messages.length,3);
  await manage({action:'reopen',...expected(closed.rooms[0])});
  assert.equal((await detail()).room.state,'open');
  const flow=randomUUID(),other='team/flow';
  await admin('room-register',{job:other,note:'Madang workflow '+flow});
  const metrics={workflow:flow,phase:2,calls:42,elapsedMs:100,bodyBytes:60,repeatedBodyBytes:8,workers:[]};
  const restrictedId='bb112233bb445566',restricted='mdg_'+restrictedId+'_'+random();
  await admin('key-issue',{kind:'lead',label:'limited',keyId:restrictedId,rooms:[job],tokenHash:hash(restricted)});
  const rejectedMetrics=async (token,fields)=>{
    const r=await requestRpc(token,'tools/call',{name:'mail_admin',arguments:{
      action:'room-metrics',job:other,metrics:fields}});
    assert(r.json().error || r.json().result.isError);
  };
  await rejectedMetrics(restricted,metrics);
  await rejectedMetrics(root,{...metrics,workflow:randomUUID()});
  const history=await call('history-room?job='+other);
  assert.equal(history.room.source,'workflow');
  await manage({job:other,action:'close',...expected(history.room)},409);
  await rejectedMetrics(root,{...metrics,path:'private'});
  await call('history-room?job=absent',null,404);
  await call('history?state=other',null,400);
  await call('history-room?job='+job+'&before=-1',null,400);
  for(let i=0;i<49;i++)await send('REPORT',order.id);
  const page=await detail();
  assert.equal(page.messages.length,50);
  assert.equal(page.more,true);
  const older=await call('history-room?job='+job+'&before='+page.before);
  assert.equal(older.more,false);
  assert.equal(older.messages.length,2);
  assert(older.messages.at(-1).seq<page.messages[0].seq);
  await manage({action:'close',...expected(page.room)});
  const archived=await admin('room-archive-confirm',{count:52,fromSeq:order.seq,toSeq:page.room.lastSeq});
  assert.equal(archived.state,'archived');
  assert.equal((await detail()).incomplete,true);
  assert.deepEqual((await detail()).messages,[]);
  await manage({action:'reopen',...expected((await detail()).room)},409);
});

test('review only covers direct completions with the relevant questions answered before DONE',async t=>{
  const f=await fixture();t.after(()=>f.cleanup());
  f.initDisposable();await f.start({test:true});
  const {call,root}=await historySession(f);
  const {tool}=api(f);
  const job='review/links',worker='checker',keyId='cc112233bb445566',agent='mdg_'+keyId+'_'+random();
  await call('history-manage',{job,action:'create'});
  await tool(root,'mail_admin',{action:'key-issue',label:worker,keyId,rooms:[job],tokenHash:hash(agent)});
  const send=(kind,replyTo)=>{
    const owner=kind==='INSTRUCTION'||kind==='ANSWER';
    return tool(owner?root:agent,'mail_send',{job,to:owner?worker:'pc',kind,body:kind,
      clientRequestId:randomUUID(),...(replyTo&&{replyTo})});
  };
  const detail=()=>call('history-room?job='+job);
  const first=await send('INSTRUCTION');
  await send('QUESTION',first.id);
  await send('DONE',first.id);
  const second=await send('INSTRUCTION');
  const q=await send('QUESTION',second.id);
  await send('ANSWER',q.id);
  await send('DONE',second.id);
  const third=await send('INSTRUCTION');
  await send('DONE');
  await send('REPORT',third.id);
  const room=await detail();
  assert.deepEqual(room.reviewable,[second.id]);
  for(const instruction of [first.id,third.id])
    await call('history-review',{job,instruction,reviewed:true,expectedSeq:room.room.lastSeq},409);
  await send('DONE',second.id);
  assert.deepEqual((await detail()).reviewable,[]);
});

test('history filters rooms and messages by one exact configured Dot label before paging',async t=>{
  const f=await fixture();t.after(()=>f.cleanup());
  f.initDisposable();
  const file=join(f.home,'settings.json');
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,'utf8')),DOT_LABELS:'dot,dot2'}));
  await f.start({test:true});
  const {send,tool,requestRpc}=api(f);
  // A disposable OAuth grant for the configured Dot "dot", made before the console owner exists.
  const redirect_uri='http://127.0.0.1:9999/cb';
  const {client_id}=(await send('/oauth/register',JSON.stringify({client_name:'test',redirect_uris:[redirect_uri],
    token_endpoint_auth_method:'none'}),{'Content-Type':'application/json'})).json();
  const {OWNER_PASSPHRASE}=JSON.parse(readFileSync(join(f.home,'secrets.json'),'utf8'));
  const cloud=await authorizeAt(f.base)(send,client_id,redirect_uri,OWNER_PASSPHRASE,'dot');
  const {PC_KEY}=JSON.parse(readFileSync(join(f.home,'secrets.json'),'utf8'));
  // Role off refuses Dot mail.
  await dotWorkers(tool,PC_KEY,'dot','off');
  const off=(await requestRpc(cloud,'tools/call',{name:'mail_read',arguments:{for:'dot',job:'cli/dots'}})).json().result;
  assert.equal(JSON.parse(off.content[0].text).error,'dot_role_off');
  await dotWorkers(tool,PC_KEY,'dot');
  const {call,root}=await historySession(f);
  // "dot1" is not a configured Dot here, so it can be an ordinary worker label.
  const keyId='dd112233bb445566',dot1='mdg_'+keyId+'_'+random();
  const cli='cli/dots',plain='cli/plain',closedJob='cli/closed',empty='web/empty';
  await tool(root,'mail_admin',{action:'key-issue',label:'dot1',keyId,rooms:[cli,plain],tokenHash:hash(dot1)});
  // Mail to and from a worker of the Dot, which the test sends as an ordinary label.
  const formerId='ff112233bb445566',former='mdg_'+formerId+'_'+random();
  const mail=async(key,job,to,kind,body=kind,replyTo)=>{
    const r=(await requestRpc(key,'tools/call',{name:'mail_send',arguments:
      {job,to,kind,body,clientRequestId:randomUUID(),...(replyTo&&{replyTo})}})).json();
    assert(!r.error && !r.result.isError,JSON.stringify(r.error??r.result.content));
    return r.result.structuredContent;
  };
  const page=(q='')=>call('history'+(q&&'?'+q));
  const jobs=r=>r.rooms.map(x=>x.job);
  const room=(job,q='')=>call('history-room?job='+encodeURIComponent(job)+(q&&'&'+q));
  const who=x=>/^dw/.test(x)?'dot':x,lines=r=>r.messages.map(m=>who(m.from)+'>'+who(m.to)+':'+m.body);

  // CLI mail rooms appear without any console room or PC binding.
  for(const job of [cli,plain,closedJob])await tool(root,'mail_admin',{action:'room-register',job,note:job==cli?'Dot plan':undefined});
  await tool(root,'mail_admin',{action:'key-issue',label:'former',keyId:formerId,rooms:[cli,closedJob],tokenHash:hash(former)});
  const toDot=await mail(root,cli,'former','INSTRUCTION','for dot');
  const toDot1=await mail(root,cli,'dot1','INSTRUCTION','for dot1');
  await mail(dot1,cli,'pc','REPORT','from dot1',toDot1.id);
  await mail(former,cli,'pc','REPORT','from dot',toDot.id);
  await mail(root,cli,'all','NOTICE','to everyone');
  await mail(dot1,plain,'pc','REPORT','dot1 only');
  await asWorkerMail(f,'former','dot',cli);
  await call('history-manage',{job:empty,action:'create',note:'Empty web room'});

  const all=await page();
  assert.deepEqual(all.dots,['dot'],'the Dots that are connected, not every label there is');
  assert.deepEqual(jobs(all).sort(),[cli,plain,closedJob,empty].sort(),'empty rooms stay listed unfiltered');
  assert.equal(all.rooms.find(r=>r.job===cli).source,'mail');
  const onlyDot=await page('dot=dot');
  assert.deepEqual(jobs(onlyDot),[cli]);
  assert.deepEqual(onlyDot.dots,all.dots);
  assert.deepEqual(onlyDot.rooms[0],all.rooms.find(r=>r.job===cli),'the summary stays whole-room');
  assert.deepEqual(jobs(await page('dot=dot2')),[]);
  // Exact configured labels only: no prefix, case folding, wildcard, empty or repeated value.
  for(const bad of ['dot1','DOT','do','dot*','%25','dot%25','dot_','','dot&dot=dot','dot&dot=dot2','all','pc'])
    await call('history?dot='+bad,null,400);
  for(const bad of ['dot1','Dot','%25',''])await call('history-room?job='+cli+'&dot='+bad,null,400);
  await call('history-room?job=absent&dot=dot',null,404);
  await call('history-room?job=absent&dot=dot1',null,400);

  const full=await room(cli);
  const filtered=await room(cli,'dot=dot');
  assert.deepEqual(lines(filtered),['pc>dot:for dot','dot>pc:from dot']);
  for(const field of ['room','incomplete','workers','reviewed','reviewable'])
    assert.deepEqual(filtered[field],full[field],field+' stays whole-room');
  assert.equal(filtered.more,false);
  assert.equal(filtered.before,toDot.seq);
  assert.deepEqual(lines(await room(plain,'dot=dot')),[]);
  assert.equal((await room(plain,'dot=dot')).before,0);
  assert.deepEqual(lines(await room(empty,'dot=dot')),[]);
  assert.equal((await room(empty)).messages.length,0);
  // Browsing a filtered page delivers nothing.
  assert.equal((await tool(root,'mail_status',{job:cli,instruction:toDot.id})).instruction.state,'undelivered');

  // q matches job or note and combines with the Dot filter.
  await call('history-manage',{job:empty,action:'note',note:'Dot review',expectedSeq:0,expectedNote:'Empty web room',expectedState:'open'});
  assert.deepEqual(jobs(await page('q=dots&dot=dot')),[cli]);
  assert.deepEqual(jobs(await page('q=plain&dot=dot')),[]);
  assert.deepEqual(jobs(await page('q=PLAN&dot=dot')),[cli],'note match');
  assert.deepEqual(jobs(await page('q='+encodeURIComponent('dot review'))),[empty]);
  assert.deepEqual(jobs(await page('q='+encodeURIComponent('dot review')+'&dot=dot')),[]);

  // Message paging counts only matching messages; refresh returns new matches.
  const sent=[];
  for(let i=0;i<55;i++){
    sent.push(await mail(former,cli,'pc','REPORT','dot '+i));
    if(i%5===0)await mail(dot1,cli,'pc','REPORT','noise '+i);
  }
  await asWorkerMail(f,'former','dot',cli);
  const first=await room(cli,'dot=dot');
  assert.equal(first.messages.length,50);
  assert.equal(first.more,true);
  assert(first.messages.every(m=>who(m.from)==='dot'||who(m.to)==='dot'));
  assert.equal(first.messages.at(-1).body,'dot 54');
  const second=await room(cli,'dot=dot&before='+first.before);
  assert.deepEqual(lines(second),['pc>dot:for dot','dot>pc:from dot','dot>pc:dot 0','dot>pc:dot 1','dot>pc:dot 2','dot>pc:dot 3','dot>pc:dot 4']);
  assert.equal(second.more,false);
  assert.deepEqual(lines(await room(cli,'dot=dot&before='+second.before)),[]);
  const unfiltered=await room(cli);
  assert(unfiltered.messages.some(m=>m.from==='dot1'),'unfiltered keeps every sender');
  assert.equal(unfiltered.room.messages,5+55+11);
  const latest=await mail(root,cli,'former','NOTICE','refresh');
  await asWorkerMail(f,'former','dot',cli);
  const refreshed=await room(cli,'dot=dot');
  assert.equal(refreshed.messages.at(-1).id,latest.id);
  assert.equal(refreshed.room.lastSeq,latest.seq);
  assert.equal(refreshed.more,true);

  // Room paging filters before LIMIT/OFFSET: newer non-Dot rooms cannot push a match off page one.
  await mail(former,closedJob,'pc','REPORT','closing');
  await asWorkerMail(f,'former','dot',closedJob);
  for(let i=0;i<51;i++)await call('history-manage',{job:'web/filler-'+String(i).padStart(2,'0'),action:'create'});
  const crowded=await page();
  assert.equal(crowded.rooms.length,50);
  assert.equal(crowded.more,true);
  assert(!jobs(crowded).includes(closedJob)&&!jobs(crowded).includes(cli));
  const matching=await page('dot=dot');
  assert.deepEqual(jobs(matching),[closedJob,cli]);
  assert.equal(matching.more,false);
  assert.deepEqual(jobs(await page('dot=dot&offset=1')),[cli]);
  assert.deepEqual(jobs(await page('dot=dot&offset=2')),[]);

  // Closed rooms keep their Dot messages; the state filter combines with dot.
  const before=(await room(closedJob)).room;
  await call('history-manage',{job:closedJob,action:'close',expectedSeq:before.lastSeq,expectedNote:before.note,expectedState:'open'});
  assert.deepEqual(jobs(await page('state=closed&dot=dot')),[closedJob]);
  assert.deepEqual(jobs(await page('state=open&dot=dot')),[cli]);
  assert.deepEqual(lines(await room(closedJob,'dot=dot')),['dot>pc:closing']);
  // Archiving deletes the bodies, so the room no longer proves Dot involvement.
  const closed=(await room(closedJob)).room;
  const archived=await tool(root,'mail_admin',{job:closedJob,action:'room-archive-confirm',
    count:closed.messages,fromSeq:closed.lastSeq,toSeq:closed.lastSeq});
  assert.equal(archived.state,'archived');
  assert.deepEqual(jobs(await page('state=archived')),[closedJob]);
  assert.deepEqual(jobs(await page('state=archived&dot=dot')),[]);
  const gone=await room(closedJob,'dot=dot');
  assert.equal(gone.incomplete,true);
  assert.deepEqual(gone.messages,[]);
  assert.equal(gone.room.state,'archived');
});

test('configured Dots dot and dot1 never match each other and the filter keeps approved-only access',async t=>{
  const f=await fixture();t.after(()=>f.cleanup());
  const origin='https://console.example.invalid';
  f.initDisposable(origin);
  const file=join(f.home,'settings.json');
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,'utf8')),DOT_LABELS:'dot,dot1'}));
  await f.start({test:true});
  const {PC_KEY:root}=JSON.parse(readFileSync(join(f.home,'secrets.json'),'utf8'));
  const {tool}=api(f);
  const job='cli/pair';
  await tool(root,'mail_admin',{action:'room-register',job});
  const mail=(to,kind)=>tool(root,'mail_send',{job,to,kind,body:kind+' '+to,clientRequestId:randomUUID()});
  const forDot=await mail('former','INSTRUCTION'),forDot1=await mail('former1','INSTRUCTION');
  await mail('all','NOTICE');
  await asWorkerMail(f,'former','dot',job);
  await asWorkerMail(f,'former1','dot1',job);
  // A signed device browser, as in the trust tests. All keys are throwaway.
  const browser=()=>{
    const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'P-256'});
    const {x,y}=publicKey.export({format:'jwk'});
    const key=Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),Buffer.from(y,'base64url')]).toString('base64url');
    const b={cookie:'',csrf:''};
    b.call=async(op,input,status=200)=>{
      const path='/console/api/'+op,method=input?'POST':'GET',body=input?JSON.stringify(input):undefined;
      const time=String(Date.now()),nonce=randomBytes(16).toString('base64url');
      const data=['madang-device-v1',method,origin,path,hash(body||''),b.csrf,time,nonce].join('\n');
      const signature=sign('sha256',Buffer.from(data),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
      const r=await fetch(f.base+path,{method,body,headers:{'Content-Type':'application/json',Origin:origin,
        Cookie:b.cookie,'X-CSRF-Token':b.csrf,'X-Madang-Key':key,'X-Madang-Nonce':nonce,'X-Madang-Time':time,
        'X-Madang-Signature':signature}});
      const cookie=r.headers.get('set-cookie')?.split(';')[0];
      if(cookie)b.cookie=cookie;
      const result=await r.json().catch(()=>({}));
      assert.equal(r.status,status,op+' '+(result.error||r.status));
      if(result.csrf)b.csrf=result.csrf;
      return result;
    };
    return b;
  };
  const setupToken=random(),password=random();
  const admin=await fetch(f.base+'/console/admin',{method:'POST',
    headers:{Authorization:'Bearer '+root,'Content-Type':'application/json'},body:JSON.stringify({op:'setup',hash:hash(setupToken)})});
  assert.equal(admin.status,200);
  const owner=browser();
  await owner.call('history?dot=dot',null,401);
  await owner.call('auth/master/setup',{token:setupToken,mode:'manual',password,confirmation:password});
  const check=async b=>{
    const list=await b.call('history?dot=dot1');
    assert.deepEqual(list.dots,['dot','dot1'],'not connected, but both had workers here');
    assert.deepEqual(list.rooms.map(r=>r.job),[job]);
    assert.deepEqual((await b.call('history-room?job='+job+'&dot=dot')).messages.map(m=>m.id),[forDot.id]);
    assert.deepEqual((await b.call('history-room?job='+job+'&dot=dot1')).messages.map(m=>m.id),[forDot1.id]);
    assert.equal((await b.call('history-room?job='+job)).messages.length,3,'messages to all stay unfiltered only');
    await b.call('history?dot=dot2',null,400); // A default label that is no longer configured.
  };
  await check(owner);
  const keys=await takeOver(f),security=manager(f.base,origin,root,keys);
  await owner.call('history?dot=dot',null,401);
  const enroll=async access=>{
    const b=browser();
    await b.call('auth/password',{password});
    const request=await b.call('auth/trust',{action:'request',name:'test browser'});
    const row=(await security()).requests.find(v=>v.code===request.code);
    await security({action:'approve',id:row.id,access});
    assert.equal((await b.call('auth/trust',{action:'status'})).state,'approved');
    assert.equal((await b.call('session')).access,access);
    return b;
  };
  for(const access of ['view','work']){
    const b=await enroll(access);
    // Access is refused before the label is examined, so no label oracle either.
    for(const q of ['history?dot=dot','history?dot=bogus','history-room?job='+job+'&dot=dot1','history-room?job='+job+'&dot=bogus'])
      await b.call(q,null,403);
  }
  await check(await enroll('approve'));
});

test('the room list puts the room with the latest message first and an unused room at its creation time',async t=>{
  const f=await fixture();t.after(()=>f.cleanup());
  f.initDisposable();
  await f.start({test:true});
  const {call,root}=await historySession(f);
  const {tool}=api(f),later=()=>new Promise(r=>setTimeout(r,20));
  const list=async()=>(await call('history')).rooms.filter(r=>r.job.startsWith('order/'));
  for(const job of ['order/busy','order/empty-1','order/empty-2']){await call('history-manage',{job,action:'create'});await later();}
  assert.deepEqual((await list()).map(r=>r.job),['order/empty-2','order/empty-1','order/busy']);
  await tool(root,'mail_admin',{action:'key-issue',job:'order/busy',label:'tester',keyId:'cc112233bb445566',rooms:['order/busy'],tokenHash:hash('mdg_cc112233bb445566_'+random())});
  await tool(root,'mail_send',{job:'order/busy',to:'tester',kind:'INSTRUCTION',body:'today',clientRequestId:randomUUID()});
  const rooms=await list();
  assert.deepEqual(rooms.map(r=>r.job),['order/busy','order/empty-2','order/empty-1']);
  assert.ok(rooms[0].lastAt>=rooms[1].createdAt);
  assert.equal(rooms[1].lastAt,null);
});
