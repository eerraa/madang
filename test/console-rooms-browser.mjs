// Browser test of ‘Open rooms’ in Projects and rooms, connecting a lead's room to a project, and what such a room says about itself.
//   node test/console-rooms-browser.mjs      (finds Edge or Chrome; skipped without one)
//   MADANG_TEST_SHOTS=dir                    also saves pictures there
// Everything is disposable: a loopback Madang server, a simulated PC and Dot, and a headless browser with a fresh profile.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {dot,inStore,setup} from './dot-fixture.mjs';
import {findBrowser,launchBrowser,openPage,overflowReport} from './console-browser.mjs';
import {holding} from './held-answers.mjs';

const browser=findBrowser(),shots=process.env.MADANG_TEST_SHOTS,room='quotaview/refactor';
const brief='MADANG-SCOPE-V1: Read parser.js only.\nGo.';
test('open rooms, and a lead’s room connected to a project',{skip:!browser&&'Edge or Chrome required'},async t=>{
  const password=randomBytes(24).toString('base64url'),x=await setup(t,{password});
  const hostId=x.pc.hostId;
  await x.pc.device('sync',{hostId,catalog:{hostId,name:'PC',permission:'access',
    projects:[{id:'demo',name:'Demo'},{id:'pc-workspace',name:'No project'}],
    providers:[{id:'agent',name:'Agent',host:'codex',available:true,model:'m',models:['m'],effort:'high',efforts:['high']}]}});
  const noProject=(await x.web('project',{hostId,projectId:'pc-workspace'})).job;
  for(const job of [room,...Array.from({length:8},(_,i)=>'trial/plan-'+(i+1))])await x.admin('room-register',{job});
  const lead=await x.lease(undefined,room),o={dot,workers:[{effort:'max',count:1}],brief},p0=await lead('spawn',o);
  const w=(await lead('spawn',{...o,request:p0.request,expectedBindingHash:p0.bindingHash,apply:true})).workers[0];
  await x.deliver(w.id);
  const turn=await x.turn(w.id),ask=await x.mail.send(room,{kind:'QUESTION',replyTo:turn.taskId,fromLabel:w.id,clientRequestId:'QUESTION-'+turn.controlId,body:'Which file?'});
  const b=await launchBrowser(browser);
  t.after(()=>b.close());
  for(const [locale,mobile] of [['ko-KR',false],['en-US',true]]){
    const ko=locale==='ko-KR',say=(a,b)=>ko?a:b,p=await openPage(b.cdp,{locale,...(mobile&&{width:390,height:844,mobile})});
    const shot=async name=>{
      if(!shots)return;
      const {data}=await p.send('Page.captureScreenshot',{format:'png'});
      writeFileSync(join(shots,name+(mobile?'-phone':'-pc')+'.png'),Buffer.from(data,'base64'));
    };
    const fits=async what=>{const r=await p.evaluate(overflowReport);assert.deepEqual([r.out,r.scroll],[[],false],what);};
    const row=job=>p.evaluate(job=>{
      const li=[...document.querySelectorAll('.open-room')].find(li=>li.item.job===job);
      return li&&{name:li.querySelector('.open-room-name').textContent,cli:!li.querySelector('.open-room-cli').hidden,
        wait:li.querySelector('.open-room-wait').hidden?'':li.querySelector('.open-room-wait').textContent,
        meta:li.querySelector('.open-room-meta').textContent,link:li.querySelector('.open-room-link').hidden?'':li.querySelector('.open-room-link').textContent};
    },job);
    const panel=()=>p.evaluate(()=>({pc:document.querySelector('.perm-pc').hidden?'':document.querySelector('.perm-now').textContent,join:!document.querySelector('.perm-join').hidden}));
    const press=(job,sel)=>p.evaluate(({job,sel})=>[...document.querySelectorAll('.open-room')].find(li=>li.item.job===job).querySelector(sel).click(),{job,sel});
    await p.goto(x.f.base+'/console');
    await p.waitFor(()=>!document.querySelector('#login').hidden,null,{what:'sign-in'});
    await p.type('#password',password);
    await p.evaluate(()=>document.querySelector('#login-form').requestSubmit());
    await p.waitFor(()=>!document.querySelector('#app').hidden,null,{what:'console'});
    await p.waitFor(()=>document.querySelector('#rooms').options.length>5,null,{what:'rooms'});
    await p.evaluate(()=>document.querySelector('#projects-toggle').click());
    await p.waitFor(()=>document.querySelectorAll('.open-room').length>1 && !document.querySelector('#projects').hidden,null,{what:'open rooms'});
    if(!mobile){
      await p.waitFor(()=>document.querySelector('.host-name'),null,{what:'PC'});
      let r=await row(room);
      assert.deepEqual([r.name,r.cli,r.wait,r.link],[room,true,'','프로젝트에 연결…']);
      assert.equal(r.meta,'프로젝트에 연결 안 됨 · 방금 · 리드가 답할 질문 1 · 작업 중 1 · CLI 리드 지휘 중');
      const lines=()=>p.evaluate(()=>[document.querySelectorAll('.open-room').length,document.querySelector('#open-rooms-more').hidden?'':document.querySelector('#open-rooms-more').textContent]);
      assert.deepEqual(await lines(),[6,'나머지 5개 보기']);
      await shot('rooms');
      await p.click('#open-rooms-more');
      assert.deepEqual(await lines(),[11,'접기']);
      const free=await row(noProject);
      assert.deepEqual([free.name,free.cli,free.link],['기본 방',false,'']);
      assert.match(free.meta,/^프로젝트 없음 · PC PC · /);
      r=await row(x.job);
      assert.deepEqual([r.name,r.cli,r.link],['기본 방',false,'']);
      assert.match(r.meta,/^Demo · PC PC · /);
      const defaultPick=await p.evaluate(job=>{const o=[...document.querySelector('#rooms').options].find(o=>o.value===job);return [o.textContent,o.title];},x.job);
      assert.deepEqual(defaultPick,['Demo · 기본 방','Demo · 기본 방 · PC PC']);
      await p.click('#open-rooms-more');
      await p.type('#project-filter','plan-7');
      await p.waitFor(()=>document.querySelectorAll('.open-room').length===1,null,{what:'search'});
      // With the keyboard alone: Enter opens the only one found. Several are walked with the arrows, ↑ from the first leads back to the search.
      await p.key('Enter');
      await p.waitFor(()=>document.querySelector('#projects').hidden && document.querySelector('#rooms').value==='trial/plan-7',null,{what:'the room that was found'});
      await p.evaluate(()=>document.querySelector('#projects-toggle').click());
      await p.waitFor(()=>!document.querySelector('#projects').hidden);
      await p.type('#project-filter','plan-');
      await p.waitFor(()=>document.querySelectorAll('.open-room').length===8,null,{what:'eight rooms'});
      const at=()=>p.evaluate(()=>document.activeElement.closest('.open-room')?.dataset.key||document.activeElement.id);
      const found=await p.evaluate(()=>[...document.querySelectorAll('.open-room')].map(li=>li.dataset.key)),walked=[];
      for(const key of ['ArrowDown','ArrowDown','End','Home','ArrowUp','Enter']){await p.key(key);walked.push(await at());}
      assert.deepEqual(walked,[found[0],found[1],found[7],found[0],'project-filter',found[0]]);
      // A name that is still being composed is not a choice yet.
      await p.evaluate(()=>{const f=document.querySelector('#project-filter');f.focus();f.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));});
      assert.equal(await at(),'project-filter');
      await p.evaluate(()=>{const f=document.querySelector('#project-filter');f.value='';f.dispatchEvent(new Event('input',{bubbles:true}));});
      // Below the last room the projects go on.
      await p.key('ArrowDown');
      await p.key('End');
      assert.equal(await p.evaluate(()=>document.activeElement.matches('.project')),true,'rooms and projects are one row for the keys');
      // Nobody answered for half an hour: it is the owner's now, first in the list and in the inbox.
      await inStore(x.f,db=>db.prepare('UPDATE messages SET created_at=created_at-1860000 WHERE id=?').run(ask.id));
      await p.evaluate(()=>document.querySelector('#refresh').click());
      await p.waitFor(()=>document.querySelector('.open-room .open-room-wait:not([hidden])')?.textContent==='질문 1',null,{what:'the question'});
      assert.equal(await p.evaluate(()=>document.querySelector('.open-room').item.job),room);
      await fits('open rooms');
      // Into the room: it says who leads, and has a permission only with the PC of a project.
      await press(room,'.open-room-go');
      await p.waitFor(()=>document.querySelector('#projects').hidden && document.querySelector('.perm-join'),null,{what:'the room'});
      await p.waitFor(()=>!document.querySelector('#compose-lead').hidden,null,{what:'the lead line'});
      assert.deepEqual(await panel(),{pc:'',join:true});
      await p.evaluate(()=>document.querySelector('#permissions').scrollIntoView());
      await shot('permission');
      await p.click('.perm-join-open');
    }else{
      let r=await row(room);
      assert.deepEqual([r.name,r.cli,r.link],['Refactor',true,'Change project…'],JSON.stringify(r));
      assert.match(r.meta,/^Demo · PC PC · /);
      await fits('phone');
      await shot('rooms');
      await press(room,'.open-room-link');
    }
    await p.waitFor(()=>document.querySelector('#fleet-connect')?.open,null,{what:'connect window'});
    const sheet=()=>p.evaluate(()=>({options:[...document.querySelectorAll('#fleet-connect-project option')].map(o=>o.textContent),name:document.querySelector('#fleet-connect-name').value,
      submit:document.querySelector('#fleet-connect button[type=submit]').textContent,
      off:document.querySelector('#fleet-connect button[type=submit]').disabled}));
    const pick=v=>p.evaluate(v=>{const s=document.querySelector('#fleet-connect-project');s.value=v;s.dispatchEvent(new Event('change',{bubbles:true}));},v);
    if(!mobile){
      assert.deepEqual(await sheet(),{options:['프로젝트 고르기','Demo','프로젝트 없음 · 폴더를 정하지 않음'],name:'refactor',submit:'연결',off:true});
      await pick('desktop/demo');
      await p.type('#fleet-connect-name','');
      await p.evaluate(()=>{document.querySelector('#fleet-connect-name').value='Refactor';});
      await shot('connect');
      await fits('connect window');
      await p.click('#fleet-connect button[type=submit]');
      await p.waitFor(()=>!document.querySelector('#fleet-connect').open && document.querySelector('.perm-join')?.hidden,null,{what:'connected'});
      assert.deepEqual(await panel(),{pc:'PC 권한 전체 액세스',join:false});
      const selected=await p.evaluate(()=>{const o=document.querySelector('#rooms').selectedOptions[0];return [o.textContent,o.title];});
      assert.match(selected[0], /^Demo · Refactor(?: · 질문 1)?$/);
      assert.equal(selected[1], 'Demo · Refactor · PC PC');
      assert.equal((await x.web('rooms')).rooms.find(r=>r.job===room).projectId,'demo');
      // A new instruction beside the lead is asked about once.
      await p.evaluate(()=>{const t=[...document.querySelectorAll('#targets input')].find(i=>!i.disabled);t?.click();});
      await p.type('#body','Look at notes.md');
      await p.waitFor(()=>!document.querySelector('#submit').disabled,null,{what:'ready to send'});
      await p.click('#submit');
      await p.waitFor(()=>document.querySelector('#app-confirm').open,null,{what:'the question before sending'});
      await shot('beside-lead');
      await p.evaluate(()=>document.querySelector('#app-confirm').close());
      // Its record in the full history leads back to the live room.
      await p.evaluate(job=>window.madangHistory.openRoom(job),room);
      await p.waitFor(()=>document.querySelector('[data-key="goto-room"], [data-key="goto-manage"]'),null,{what:'its record'});
      await shot('record');
      await p.evaluate(()=>document.querySelector('[data-key="goto-room"], [data-key="goto-manage"]').click());
      await p.waitFor(()=>location.hash.includes(encodeURIComponent('quotaview/refactor')) && !document.querySelector('[data-key="goto-room"]')?.offsetParent,null,{what:'back in the room'});
      await p.click('#projects-toggle');
      await p.waitFor(()=>!document.querySelector('#projects').hidden);
      await p.evaluate(()=>{
        window.__openingNotices=[];
        const status=document.querySelector('#status');
        new MutationObserver(()=>window.__openingNotices.push(status.textContent)).observe(status,{childList:true,characterData:true,subtree:true});
      });
      await p.click('.project-cell[data-key="demo"] .project');
      await p.waitFor(()=>document.querySelector('#projects').hidden && document.querySelector('#rooms').selectedOptions[0]?.textContent==='Demo · 기본 방');
      const notices=await p.evaluate(()=>window.__openingNotices);
      assert.ok(notices.includes('‘Demo · 기본 방’을 여는 중입니다…') && notices.includes('‘Demo · 기본 방’을 열었습니다.'),JSON.stringify(notices));
    }else{
      const s=await sheet();
      assert.deepEqual([s.options,s.name,s.submit],[['Not connected','Demo','No project · no folder chosen'],'Refactor','Save name']);
      await fits('connect window on a phone');
      await shot('connect');
      await pick('');
      assert.equal((await sheet()).submit,'Disconnect');
      await p.click('#fleet-connect button[type=submit]');
      await p.waitFor(()=>!document.querySelector('#fleet-connect').open,null,{what:'disconnected'});
      await p.waitFor(()=>[...document.querySelectorAll('.open-room')].find(li=>li.item.job==='quotaview/refactor')?.querySelector('.open-room-name').textContent==='quotaview/refactor',null,{what:'the room on its own'});
      await press(room,'.open-room-link');
      await p.waitFor(()=>document.querySelector('#fleet-connect')?.open);
      assert.deepEqual((await sheet()).options,['Choose a project','Demo','No project · no folder chosen']);
      assert.equal((await sheet()).off,true);
      await p.evaluate(()=>document.querySelector('#fleet-connect').close());
      await press(room,'.open-room-go');
      await p.waitFor(()=>document.querySelector('#projects').hidden && !document.querySelector('.perm-join')?.hidden,null,{what:'the unconnected room'});
      assert.deepEqual(await panel(),{pc:'',join:true});
    }
    assert.deepEqual(p.errors,[],'page errors');
  }
});

test('a room beyond the end of the list is found in the full history, and opens there and by its address',{skip:!browser&&'Edge or Chrome required'},async t=>{
  const password=randomBytes(24).toString('base64url'),x=await setup(t,{password}),old='parser/first';
  for(const job of [old,...Array.from({length:100},(_,i)=>'notes/plan-'+(i+1))])await x.admin('room-register',{job});
  const b=await launchBrowser(browser);
  t.after(()=>b.close());
  for(const [locale,mobile] of [['ko-KR',false],['en-US',true]]){
    const ko=locale==='ko-KR',say=(a,b)=>ko?a:b,p=await openPage(b.cdp,{locale,...(mobile&&{width:390,height:844,mobile})});
    const shot=async name=>{
      if(!shots)return;
      const {data}=await p.send('Page.captureScreenshot',{format:'png'});
      writeFileSync(join(shots,name+(mobile?'-phone':'-pc')+'.png'),Buffer.from(data,'base64'));
    };
    const fits=async what=>{const r=await p.evaluate(overflowReport);assert.deepEqual([r.out,r.scroll],[[],false],what);};
    const inRoom=job=>p.waitFor(job=>document.querySelector('#rooms').value===job && document.querySelector('#projects').hidden && location.hash.includes(encodeURIComponent(job)),job,{what:'in '+job});
    await p.goto(x.f.base+'/console');
    await p.waitFor(()=>!document.querySelector('#login').hidden,null,{what:'sign-in'});
    await p.type('#password',password);
    await p.evaluate(()=>document.querySelector('#login-form').requestSubmit());
    await p.waitFor(()=>document.querySelector('#rooms').options.length>100,null,{what:'rooms'});
    await p.click('#projects-toggle');
    await p.waitFor(()=>!document.querySelector('#projects').hidden && document.querySelectorAll('.open-room').length>1,null,{what:'open rooms'});
    const rest=()=>p.evaluate(()=>[document.querySelectorAll('.open-room').length,document.querySelector('#open-rooms-count').textContent,
      document.querySelector('#open-rooms-rest').hidden?'':document.querySelector('#open-rooms-rest').innerText.trim().replace(/\s+/g,' ')]);
    assert.deepEqual(await rest(),[6,say('101개 이상','101+ rooms'),''],'folded, more of the list comes first');
    await p.click('#open-rooms-more');
    const note=say('오래 쓰지 않은 방은 여기에 다 나오지 않습니다. 전체 기록에는 모두 있습니다. 전체 기록에서 찾기','Rooms not used lately may be missing here. Full history has them all. Find in Full history');
    assert.deepEqual((await rest())[2],note);
    await p.evaluate(()=>document.querySelector('#open-rooms-rest').scrollIntoView({block:'center'}));
    await shot('rest');
    await p.type('#project-filter',old);
    await p.waitFor(()=>!document.querySelector('.open-room'),null,{what:'not in the list'});
    assert.deepEqual(await rest(),[0,say('0개','0 rooms'),note]);
    await fits('what the list leaves out');
    await shot('rest-search');
    await p.click('#open-rooms-find');
    await p.waitFor(old=>document.querySelector('#hx-q')?.value===old && document.querySelectorAll('#hx-rooms button').length===1,old,{what:'found in the full history'});
    await p.click('#hx-rooms button');
    await p.waitFor(()=>document.querySelector('[data-key="goto-room"]'),null,{what:'its record'});
    await p.click('[data-key="goto-room"]');
    await inRoom(old);
    // It stays the open one, when the page reads again and when it is loaded at this address.
    await p.click('#refresh');
    await p.waitFor(()=>!document.querySelector('#refresh').disabled);
    await inRoom(old);
    await p.goto(x.f.base+'/console?again#/room/'+encodeURIComponent(old));
    await p.waitFor(()=>document.querySelector('#rooms').options.length>100,null,{what:'rooms again'});
    await inRoom(old);
    await p.evaluate(()=>{location.hash='#/room/'+encodeURIComponent('notes/plan-1');});
    await inRoom('notes/plan-1');
    await p.evaluate(()=>window.history.back());
    await inRoom(old);
    assert.deepEqual(p.errors,[],'page errors');
    await p.close();
  }
});

test('closing a project names the rooms it closes, not those that are closed already',{skip:!browser&&'Edge or Chrome required'},async t=>{
  const password=randomBytes(24).toString('base64url'),x=await setup(t,{password}),hostId=x.pc.hostId;
  await x.pc.device('sync',{hostId,catalog:{hostId,name:'PC',permission:'access',projects:[{id:'demo',name:'Demo'},{id:'bare',name:'Bare'}],
    providers:[{id:'agent',name:'Agent',host:'codex',available:true,model:'m',models:['m'],effort:'high',efforts:['high']}]}});
  const [second,third]=[await x.web('project',{hostId,projectId:'demo',roomName:'Second',requestId:randomUUID()}),await x.web('project',{hostId,projectId:'demo',roomName:'Third',requestId:randomUUID()})];
  await x.admin('room-close',{job:third.job});
  const b=await launchBrowser(browser);
  t.after(()=>b.close());
  for(const [locale,mobile] of [['ko-KR',false],['en-US',true]]){
    const ko=locale==='ko-KR',say=(a,b)=>ko?a:b,p=await openPage(b.cdp,{locale,...(mobile&&{width:390,height:844,mobile})});
    await p.goto(x.f.base+'/console');
    await p.waitFor(()=>!document.querySelector('#login').hidden,null,{what:'sign-in'});
    await p.type('#password',password);
    await p.evaluate(()=>document.querySelector('#login-form').requestSubmit());
    await p.waitFor(()=>!document.querySelector('#app').hidden,null,{what:'console'});
    await p.click('#projects-toggle');
    const asked=async id=>{
      await p.click(`.project-cell[data-key="${id}"] .project-more`);
      await p.click('.pm-act-close');
      await p.waitFor(()=>document.querySelector('.pm-go')?.offsetWidth,null,{what:'the question about '+id});
      const said=await p.evaluate(()=>['.pm-step','.pm-facts li'].map(s=>document.querySelector(s).textContent));
      const r=await p.evaluate(overflowReport);
      assert.deepEqual([r.out,r.scroll],[[],false],'the question about '+id);
      await p.click('.pm-back');
      await p.key('Escape');
      await p.waitFor(()=>!document.querySelector('#fleet-project').open,null,{what:'the sheet is closed'});
      return said;
    };
    const all=say('‘Demo’ 프로젝트와 모든 방을 닫을까요?','Close ‘Demo’ and all its rooms?'),kept=say(' 대화 기록은 남고 파일은 바뀌지 않습니다.',' Messages stay and no files change.');
    assert.deepEqual(await asked('demo'),[all,say('이 프로젝트의 열린 방 2개를 닫습니다.','Closes the 2 open rooms of this project.')+kept]);
    await x.admin('room-close',{job:second.job});
    assert.deepEqual(await asked('demo'),[all,say('이 프로젝트의 열린 방 1개를 닫습니다.','Closes the open room of this project.')+kept]);
    await x.admin('room-reopen',{job:second.job});
    assert.deepEqual(await asked('bare'),[say('‘Bare’ 프로젝트를 닫을까요?','Close ‘Bare’?'),say('열린 방이 없어 프로젝트만 닫습니다.','It has no open room, so only the project closes.')+kept]);
    assert.deepEqual(p.errors,[],'page errors');
    await p.close();
  }
});

test('a room closed while the closed ones are being read is among them, and a room being connected keeps its window',{skip:!browser&&'Edge or Chrome required'},async t=>{
  const password=randomBytes(24).toString('base64url'),x=await setup(t,{password}),hostId=x.pc.hostId;
  await x.web('project',{hostId,projectId:'demo',roomName:'Second',requestId:randomUUID()});
  await x.admin('room-register',{job:room});
  const b=await launchBrowser(browser);
  t.after(()=>b.close());
  const p=await openPage(b.cdp,{locale:'ko-KR'}),late=await holding(p);
  await p.goto(x.f.base+'/console');
  await p.waitFor(()=>!document.querySelector('#login').hidden,null,{what:'sign-in'});
  await p.type('#password',password);
  await p.evaluate(()=>document.querySelector('#login-form').requestSubmit());
  await p.waitFor(()=>!document.querySelector('#app').hidden,null,{what:'console'});
  await p.click('#projects-toggle');
  const old=await late.hold('rooms?state=closed');
  await p.click('.project-cell[data-key="demo"] .project-rooms');
  await old.here();
  await p.click('.room-more[aria-label*="Second"]');
  await p.click('.room-actions:not([hidden]) .room-act-danger');
  await p.click('.room-confirm');
  await p.waitFor(()=>document.querySelector('.room-undo-btn')?.offsetWidth,null,{what:'the room is closed'});
  await old.let();
  await late.quiet();
  assert.equal(await p.evaluate(()=>[...document.querySelectorAll('.room-closed-toggle')].filter(b=>b.checkVisibility()).map(b=>b.textContent).join()),'닫은 방 1개');
  await p.key('Escape');
  await p.click('.open-room-link:not([hidden])');
  await p.waitFor(()=>document.querySelector('#fleet-connect')?.open,null,{what:'connect window'});
  await p.evaluate(()=>{const s=document.querySelector('#fleet-connect-project');s.value='desktop/demo';s.dispatchEvent(new Event('change',{bubbles:true}));});
  const save=await late.hold('room-manage');
  await p.click('#fleet-connect button[type=submit]');
  await save.here();
  await p.key('Escape');
  assert.deepEqual(await p.evaluate(()=>[document.querySelector('#fleet-connect').open,...[...document.querySelectorAll('#fleet-connect button')].map(b=>b.disabled)]),[true,true,true,true]);
  await save.let();
  await p.waitFor(()=>!document.querySelector('#fleet-connect').open,null,{what:'connected'});
  assert.deepEqual(p.errors,[],'page errors');
});
