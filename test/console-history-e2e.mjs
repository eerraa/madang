// Real console assets and a disposable server, with no PC paired.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {findBrowser,launchBrowser,openPage,overflowReport} from './console-browser.mjs';
import {historySession} from './history-fixture.mjs';
import {env,fixture} from './server-fixture.mjs';
import {api,authorizeAt,dotWorkers} from './server-client.mjs';
import {dotCalls,scoped,withAccess} from './dot-call-fixture.mjs';

// Every list or room load ends by repainting both panes, which replaces the room buttons, tabs and
// the back button. A pointer press and release split by that repaint lands on two different
// elements and the click is lost, so a real click waits until no load is in flight.
const settled=p=>p.waitFor(()=>[...document.querySelectorAll('#room-history .hx-list-pane, #room-history .hx-detail-pane')]
  .every(n=>n.getAttribute('aria-busy')!=='true'),null,{what:'history list and room loads finished'});
const press=async(p,selector)=>{await settled(p);await p.click(selector);};

const executable=findBrowser();
if(!executable)throw Error('Set CONSOLE_BROWSER to a Chromium executable');
const f=await fixture();
let browser;
try{
  f.initDisposable();
  await f.start({test:true});
  const {root,session,call}=await historySession(f);
  const {tool}=api(f);
  const job='dot/ui',worker='helper',keyId='aabb112233445566';
  const agent='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
  const workflow=randomUUID();
  const admin=(action,rest)=>tool(root,'mail_admin',{job,action,...rest});
  await admin('room-register',{note:'Madang workflow '+workflow});
  await admin('key-issue',{label:worker,keyId,rooms:[job],tokenHash:createHash('sha256').update(agent).digest('hex')});
  const order=await tool(root,'mail_send',{job,to:worker,kind:'INSTRUCTION',clientRequestId:randomUUID(),body:'Check'});
  await tool(agent,'mail_send',{job,to:'pc',kind:'DONE',replyTo:order.id,clientRequestId:randomUUID(),body:'Verified'});
  await admin('room-close',{});
  assert.equal((await call('history-room?job='+job)).room.state,'closed');
  browser=await launchBrowser(executable);
  const [name,value]=session.Cookie.split('=');
  for(const [locale,width] of [['ko-KR',320],['en-US',1280]]){
    const p=await openPage(browser.cdp,{locale,width,height:760,mobile:width<600});
    try{
      const result=await p.send('Network.setCookie',{url:f.base,name,value,path:'/',secure:true,httpOnly:true,sameSite:'Strict'});
      assert(result.success);
      await p.goto(f.base+'/console');
      await p.waitFor(()=>document.querySelector('#history-toggle')?.hidden===false);
      await press(p,'#history-toggle');
      await p.waitFor(()=>document.querySelector('.hx-room-btn'));
      await press(p,'.hx-filter:nth-of-type(3)');
      await p.waitFor(()=>document.querySelector('.hx-filter:nth-of-type(3) input').checked && document.querySelector('.hx-list-pane').getAttribute('aria-busy')==='false' &&
        document.querySelector('.hx-room-btn .hx-job')?.textContent==='dot/ui');
      await press(p,'.hx-room-btn');
      await p.waitFor(()=>document.querySelector('.hx-detail-title')?.textContent==='dot/ui');
      await press(p,'#hx-tab-workers');
      await p.waitFor(()=>document.querySelector('.hx-worker')?.textContent.includes('helper'));
      // Workflow metrics are retired.
      assert.equal(await p.evaluate(()=>document.querySelectorAll('.hx-metric').length),0);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.equal(await p.evaluate(()=>document.querySelectorAll('.hx-manage button').length),0);
      await press(p,'#hx-tab-work');
      await p.waitFor(()=>document.querySelector('.hx-review'));
      await press(p,'.hx-review');
      await p.waitFor(want=>document.querySelector('.hx-review')?.getAttribute('aria-pressed')===want,
        width===320?'true':'false');
      assert.deepEqual((await call('history-room?job='+job)).reviewed,width===320?[order.id]:[]);
      assert.deepEqual(p.errors,[]);
      console.log('PASS',locale,width,'closed workflow, workers and review');
    }finally{await p.close();}
  }
}finally{await browser?.close();await f.cleanup();}

// ---------- Dot filter, closed and archived rooms, refresh and paging against the real server ----------
// Synthetic, disposable data only: a closed room made outside the console (harness49/relay: a task and its
// DONE for a worker of dot and for a worker of dot1), an archived room, an open room that changes before a refresh, and
// 51 filler rooms for paging. Both Dot labels have disposable local grants.
{
  const f=await fixture();
  let browser;
  try{
    f.initDisposable(undefined,true);
    const file=join(f.home,'settings.json');
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,'utf8')),DOT_LABELS:'dot,dot1'}));
    await f.start({test:true});
    const {send,tool,requestRpc}=api(f);
    const redirect_uri='http://127.0.0.1:9999/cb';
    const {client_id}=(await send('/oauth/register',JSON.stringify({client_name:'test',redirect_uris:[redirect_uri],
      token_endpoint_auth_method:'none'}),{'Content-Type':'application/json'})).json();
    const {OWNER_PASSPHRASE}=JSON.parse(readFileSync(join(f.home,'secrets.json'),'utf8'));
    const dot=await authorizeAt(f.base)(send,client_id,redirect_uri,OWNER_PASSPHRASE,'dot');
    const dot1=await authorizeAt(f.base)(send,client_id,redirect_uri,OWNER_PASSPHRASE,'dot1');
    // Workers of both Dots answer below, which needs Receive Dot work on.
    const {PC_KEY}=JSON.parse(readFileSync(join(f.home,'secrets.json'),'utf8'));
    for(const label of ['dot','dot1'])await dotWorkers(tool,PC_KEY,label);
    const {root,session,call}=await historySession(f);
    // One DONE ends a task here: nobody looks at a result again before it counts (src/dot/look.ts).
    for(const label of ['dot','dot1'])await tool(root,'mail_admin',{action:'dot-look',dot:label,look:'off'});
    const admin=(job,action,rest={})=>tool(root,'mail_admin',{job,action,...rest});
    // A Dot takes no mail itself. A lead in the room starts a worker of that Dot and gives it tasks.
    const sha=s=>createHash('sha256').update(s).digest('hex'),subject=sha('history-lead');
    const agents=withAccess(async(key,name,args)=>{
      const r=(await requestRpc(key,'tools/call',{name,arguments:args})).json();
      assert(!r.error && !r.result.isError,JSON.stringify(r.error??r.result.content));
      return r.result.structuredContent;
    });
    const leads=new Map(),hired=new Map();
    const lead=async(job,action,fields)=>{
      if(!leads.has(job)){
        const keyId=randomBytes(12).toString('hex'),token='mdg_'+keyId+'_'+randomBytes(32).toString('base64url');
        await admin(job,'lead-lease',{subject,keyId,tokenHash:sha(token)});
        leads.set(job,token);
      }
      return api(f,{'Madang-Session':subject}).tool(leads.get(job),'mail_admin',{action,job,request:randomUUID(),...fields});
    };
    // One task for the worker of that Dot in that room, answered with a DONE when one is given.
    const task=async(job,label,body,done)=>{
      const side=dotCalls((name,args)=>agents(label==='dot'?dot:dot1,name,args),label);
      let worker=hired.get(job+label),operation;
      if(!worker){
        ({workers:[worker],operations:[operation]}=await lead(job,'dot-worker-spawn',{dot:label,workers:[{effort:'high',count:1}],brief:scoped(body),apply:true}));
        await side.start(worker,operation.controlId);
        hired.set(job+label,worker);
      }else{
        ({operations:[operation]}=await lead(job,'dot-worker-send',{worker:worker.id,body:scoped(body)}));
        const {report}=await side.claim('~agent/'+worker.rootId,operation.controlId,'dispatch');
        await report({worker:worker.id,task:operation.taskId,status:'sent'});
      }
      if(done)await side.send(job,{kind:'DONE',fromLabel:worker.id,replyTo:operation.taskId,strictDone:true,
        clientRequestId:'DONE-'+operation.controlId,body:done});
      return {id:operation.taskId};
    };
    const relay='harness49/relay',old='cli/old',live='cli/live';
    browser=await launchBrowser(executable);
    const [name,value]=session.Cookie.split('=');
    const open=async(locale,width)=>{
      const p=await openPage(browser.cdp,{locale,width,height:800,mobile:width<600});
      assert((await p.send('Network.setCookie',{url:f.base,name,value,path:'/',secure:true,httpOnly:true,sameSite:'Strict'})).success);
      await p.goto(f.base+'/console');
      await p.waitFor(()=>document.querySelector('#history-toggle')?.hidden===false);
      return p;
    };
    const asked=(p,path)=>p.requests.filter(u=>u.startsWith(f.base+'/console/api/'+path));
    const selectDot=(p,v)=>p.evaluate(v=>{const s=document.querySelector('#hx-dot');s.value=v;s.dispatchEvent(new Event('change',{bubbles:true}));},v);
    const jobs=p=>p.evaluate(()=>[...document.querySelectorAll('.hx-room-btn .hx-job')].map(j=>j.textContent));
    const nav=[];
    // Phones show one pane at a time: go back to the room list before using its filters.
    const toList=async p=>{
      if(await p.evaluate(()=>document.querySelector('.hx-back')?.getClientRects().length>0))await press(p,'.hx-back');
      await p.waitFor(()=>document.querySelector('.hx-list-pane').getClientRects().length>0);
    };

    for(const [locale,width] of [['ko-KR',360],['en-US',1280]]){
      const L=(ko,en)=>locale==='en-US'?en:ko;
      const p=await open(locale,width);
      try{
        // Before any project or room: is the chooser up, and does it point at the history?
        const chooser=await p.evaluate(()=>{const s=document.querySelector('#projects');return !!s && !s.hidden;});
        const hint=await p.evaluate(()=>{const h=document.querySelector('.hx-projects-hint');return h&&!h.hidden?h.textContent:'';});
        if(chooser){
          assert.ok(hint.includes(L('닫거나 보관한 방','Closed and archived rooms')),'chooser hint: '+hint);
          await press(p,'.hx-projects-entry');
        }else await press(p,'#history-toggle');
        nav.push(locale+': '+(chooser?'project chooser shown at start → its "'+L('전체 기록 보기','Open full history')+'" button':'no chooser at start → top bar entry'));
        await p.waitFor(()=>!document.querySelector('#room-history').hidden && (document.querySelector('.hx-room-btn')||document.querySelector('.hx-empty')));

        if(locale==='ko-KR'){
          // Nothing stored yet.
          await p.waitFor(t=>document.querySelector('.hx-empty-title')?.textContent===t,'서버에 아직 방이 없습니다.');
          assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll('#hx-dot option')].map(o=>o.value)),['','dot','dot1']);
          // Make the synthetic rooms now, then refresh.
          execFileSync(process.execPath,[join(import.meta.dirname,'..','madang.mjs'),'room','register',relay,'--root'],
            {env:{...env,MADANG_HOME:f.client},windowsHide:true,timeout:15000});
          for(const job of [old,live])await admin(job,'room-register');
          await task(relay,'dot','Run the batch.','batch DONE');
          await task(relay,'dot1','Not for dot.','dot1 DONE');
          await admin(relay,'room-close',{force:true});
          await task(old,'dot','old task');
          await admin(old,'room-close',{force:true});
          const was=(await call('history-room?job='+encodeURIComponent(old))).room;
          assert.equal((await admin(old,'room-archive-confirm',{count:was.messages,fromSeq:was.lastSeq,toSeq:was.lastSeq})).state,'archived');
          await task(live,'dot1','live before');
          for(let i=0;i<51;i++)await call('history-manage',{job:'web/filler-'+String(i).padStart(2,'0'),action:'create'});
          await press(p,'.hx-refresh');
          await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length===50);
        }

        // Paging: 54 rooms, 50 on the first page.
        await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length===50 && !document.querySelector('.hx-pager').hidden);
        await press(p,'.hx-pager button:last-of-type');
        await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length===4);
        await press(p,'.hx-pager button:first-of-type');
        await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length===50);

        // The closed room made outside the console is under Closed.
        await press(p,'.hx-filter:nth-of-type(3)');
        await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length===1);
        assert.deepEqual(await jobs(p),[relay]);
        await press(p,'.hx-filter:nth-of-type(1)');
        await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length===50);

        // Dot filter: exact label, before paging.
        // The live room gains a dot message in the first locale's refresh step.
        const withDot=locale==='ko-KR'?[relay]:[live,relay];
        await selectDot(p,'dot');
        await p.waitFor(n=>document.querySelectorAll('.hx-room-btn').length===n && document.querySelector('#hx-count')?.textContent.includes('dot'),withDot.length);
        assert.deepEqual((await jobs(p)).sort(),withDot.sort(),'only rooms with dot messages; the archived room has none left');
        await p.evaluate(j=>[...document.querySelectorAll('.hx-room-btn')].find(b=>b.querySelector('.hx-job').textContent===j).click(),relay);
        assert.ok(asked(p,'history?state=all&dot=dot&offset=0').length,'list asked with dot=dot');
        await p.waitFor(()=>document.querySelector('.hx-detail-title')?.textContent==='harness49/relay' && document.querySelector('.hx-flag[data-tone="filter"]') && document.querySelector('.hx-tabs'));
        await press(p,'#hx-tab-timeline');
        await p.waitFor(()=>document.querySelectorAll('.hx-msg').length===2);
        assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll('.hx-msg .hx-text')].map(x=>x.textContent)),[scoped('Run the batch.'),'batch DONE']);
        await press(p,'#hx-tab-work');
        await p.waitFor(()=>document.querySelector('.hx-work-item'));
        assert.equal(await p.evaluate(()=>document.querySelectorAll('.hx-review').length),0,'no review mark on a Dot-filtered record');
        await selectDot(p,'dot1');
        await press(p,'#hx-tab-timeline');
        await p.waitFor(t=>document.querySelectorAll('.hx-msg').length===2 && document.querySelector('.hx-msg .hx-text').textContent===t,scoped('Not for dot.'));
        assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll('.hx-msg .hx-text')].map(x=>x.textContent)),[scoped('Not for dot.'),'dot1 DONE']);
        await selectDot(p,'');
        await p.waitFor(()=>document.querySelectorAll('.hx-msg').length===4 && !document.querySelector('.hx-flag[data-tone="filter"]'));
        await press(p,'#hx-tab-work');
        await p.waitFor(()=>document.querySelector('.hx-review'),null,{what:'review offered on the whole room'});

        // Archived: the summary only, and said so.
        await toList(p);
        await press(p,'.hx-filter:nth-of-type(4)');
        await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length===1);
        assert.deepEqual(await jobs(p),[old]);
        await press(p,'.hx-room-btn');
        await p.waitFor(t=>document.querySelector('.hx-detail-title')?.textContent==='cli/old' &&
          [...document.querySelectorAll('.hx-flag[data-tone="partial"]')].some(x=>x.textContent.includes(t)),L('메시지를 지우고','deleted its messages'));
        await toList(p);
        await press(p,'.hx-filter:nth-of-type(1)');
        await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length===50);

        // Refresh picks up a new dot message in an open room.
        await toList(p);
        await selectDot(p,'dot');
        await settled(p);
        await p.waitFor(()=>document.querySelectorAll('.hx-room-btn').length>=1 && document.querySelector('#hx-count')?.textContent.includes('dot'));
        const extra=await task(live,'dot','live after '+locale,'seen '+locale);
        await press(p,'.hx-refresh');
        await settled(p);
        await p.waitFor(j=>[...document.querySelectorAll('.hx-room-btn .hx-job')].some(x=>x.textContent===j),live);
        await p.evaluate(j=>[...document.querySelectorAll('.hx-room-btn')].find(b=>b.querySelector('.hx-job').textContent===j).click(),live);
        await p.waitFor(j=>(document.querySelector('.hx-detail-job')??document.querySelector('.hx-detail-title'))?.textContent===j && document.querySelector('.hx-tabs'),live);
        await press(p,'#hx-tab-timeline');
        await p.waitFor(id=>document.querySelector('#hx-m-'+id),extra.id);
        assert.ok(!(await p.evaluate(()=>[...document.querySelectorAll('.hx-msg .hx-text')].some(x=>x.textContent==='live before'))),'the dot1 task stays out');
        await selectDot(p,'');
        await toList(p);

        const overflow=await p.evaluate(overflowReport);
        assert.equal(overflow.scroll,false,'no horizontal scroll: '+JSON.stringify(overflow));
        assert.deepEqual(p.errors,[]);
        console.log('PASS',locale,width,'Dot filter, closed and archived rooms, refresh and paging on the real server');
      }finally{await p.close();}
    }
    console.log('Navigation: '+nav.join(' | '));
  }finally{await browser?.close();await f.cleanup();}
}
