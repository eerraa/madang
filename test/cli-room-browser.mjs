import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {setup} from './dot-fixture.mjs';
import {findBrowser,launchBrowser,openPage} from './console-browser.mjs';

const browser=findBrowser(),job='parser/review';

test('deleting the former project leaves a disconnected CLI room in Open rooms',{skip:!browser&&'Edge or Chrome required'},async t=>{
  const password=randomBytes(24).toString('base64url'),x=await setup(t,{password});
  await x.admin('room-register',{job});
  await x.web('room-manage',{job,action:'connect',hostId:'desktop',projectId:'demo',name:'Review'});
  // Keep the browser fixture's temporary profile sweep inside this test's own directory.
  const temp=process.env.TEMP;
  process.env.TEMP=x.f.root;
  const b=await launchBrowser(browser).finally(()=>{if(temp===undefined)delete process.env.TEMP;else process.env.TEMP=temp;});
  try{
    const p=await openPage(b.cdp,{locale:'en-US'});
    await p.goto(x.f.base+'/console#/room/'+encodeURIComponent(x.job));
    await p.waitFor(()=>!document.querySelector('#login').hidden);
    await p.type('#password',password);
    await p.evaluate(()=>document.querySelector('#login-form').requestSubmit());
    await p.waitFor(id=>document.querySelector('#rooms').value===id && document.querySelector('#rooms').options.length===2,x.job);
    await p.click('#projects-toggle');
    await p.click('.open-room-link:not([hidden])');
    await p.waitFor(()=>document.querySelector('#fleet-connect-project')?.value==='desktop/demo');
    await p.evaluate(()=>{
      const pick=document.querySelector('#fleet-connect-project');
      pick.value='';
      pick.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await p.click('#fleet-connect button[type=submit]');
    await p.waitFor(id=>[...document.querySelectorAll('.open-room-name')].some(el=>el.textContent===id),job);

    await p.click('.project-cell .project-more');
    await p.click('.pm-act-delete');
    await p.type('#fleet-project-typed','Demo');
    await p.click('.pm-go[data-armed="true"]');
    await p.waitFor(id=>!document.querySelector('dialog[open]') && ![...document.querySelector('#rooms').options].some(o=>o.value===id),x.job);
    assert.deepEqual((await x.web('rooms')).rooms.map(r=>r.job),[job],'the server kept the disconnected room');
    assert.deepEqual(p.errors,[]);
    assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll('.open-room-name')].map(el=>el.textContent)),[job],
      'the disconnected room must survive deletion of its former project in this window');
  }finally{await b.close();}
});

test('Open the room in the console leaves both full history and the project chooser',{skip:!browser&&'Edge or Chrome required'},async t=>{
  const password=randomBytes(24).toString('base64url'),x=await setup(t,{password});
  await x.admin('room-register',{job});
  // Keep the browser fixture's temporary profile sweep inside this test's own directory.
  const temp=process.env.TEMP;
  process.env.TEMP=x.f.root;
  const b=await launchBrowser(browser).finally(()=>{if(temp===undefined)delete process.env.TEMP;else process.env.TEMP=temp;});
  try{
    const p=await openPage(b.cdp,{locale:'en-US'});
    await p.goto(x.f.base+'/console#/room/'+encodeURIComponent(x.job));
    await p.waitFor(()=>!document.querySelector('#login').hidden);
    await p.type('#password',password);
    await p.evaluate(()=>document.querySelector('#login-form').requestSubmit());
    await p.waitFor(id=>document.querySelector('#rooms').value===id && document.querySelector('#rooms').options.length===2,x.job);
    await p.click('#projects-toggle');
    await p.click('.hx-projects-entry');
    await p.click('.hx-room-btn[data-key="room:parser/review"]');
    await p.click('[data-key="goto-room"]');
    await p.waitFor(id=>document.querySelector('#room-history').hidden && document.querySelector('#rooms').value===id &&
      location.hash==='#/room/'+encodeURIComponent(id),job);
    assert.deepEqual(p.errors,[]);
    assert.deepEqual(await p.evaluate(()=>({
      projects:!!document.querySelector('#projects').getClientRects().length,
      compose:!!document.querySelector('#compose').getClientRects().length
    })),{projects:false,compose:true},'the selected room must be visible after following the link');
  }finally{await b.close();}
});
