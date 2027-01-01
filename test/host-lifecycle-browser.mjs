// Browser -> settings Host: stop and restart this PC's background app, in Korean and English.
// Isolated homes and a headless browser; the Host never opens a real browser tab.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {findBrowser,launchBrowser,openPage} from './console-browser.mjs';

const executable=findBrowser();
if (!executable) {console.log('SKIP CONSOLE_BROWSER names no browser');process.exit(0);}
const browser=await launchBrowser(executable);
const root=mkdtempSync(join(tmpdir(),'madang-lifecycle-ui-'));
try {
  Object.assign(process.env,{HOME:root,USERPROFILE:root,APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),MADANG_HOST_HOME:root});
  const target=resolve(process.argv[2] || join(import.meta.dirname,'..'));
  const {listen}=await import(pathToFileURL(join(target,'host/main.mjs')));
  const shown=p=>p.evaluate(()=>({title:document.querySelector('#confirm-title').innerText,body:document.querySelector('#confirm-body').innerText,
    ok:document.querySelector('#confirm-ok').innerText,danger:document.querySelector('#confirm-ok').className==='danger-fill'}));
  for (const lang of ['ko','en']) {
    const ko=lang==='ko';
    const korean=text=>/[가-힣]/.test(text);
    // Wizard: an unconfigured PC can be stopped from the header.
    {
      const dir=mkdtempSync(join(root,lang+'-wizard'));
      writeFileSync(join(dir,'language.json'),JSON.stringify(lang));
      const host=await listen(dir,()=>{},{ilsonApp: async () => ({found: false})});
      const p=await openPage(browser.cdp);
      try {
        await p.goto(host.link());
        await p.waitFor(()=>!document.querySelector('#wizard').hidden && !document.querySelector('#wiz-stop').hidden);
        await p.click('#wiz-stop');
        await p.waitFor(()=>document.querySelector('#confirm').open);
        let dialog=await shown(p);
        assert.equal(korean(dialog.title+dialog.body),ko);
        assert.ok(dialog.danger);
        assert.ok(dialog.body.includes('Madang.exe'));
        assert.doesNotMatch(dialog.body,/서버|server/,'there is no server yet');
        await p.click('#confirm-cancel');
        await p.waitFor(()=>!document.querySelector('#confirm').open);
        assert.equal(await Promise.race([host.closed,new Promise(r=>setTimeout(()=>r('running'),300))]),'running');
        await p.click('#wiz-stop');
        await p.waitFor(()=>document.querySelector('#confirm').open);
        await p.click('#confirm-ok');
        assert.equal(await host.closed,'stop');
        await p.waitFor(()=>!document.querySelector('#halted').hidden && document.querySelector('#wizard').hidden);
        const text=await p.evaluate(()=>document.querySelector('#halted').innerText);
        assert.equal(korean(text),ko);
        // A stopped app starts again from Madang.exe in the app folder this Host reported; no Start menu.
        assert.ok(text.includes('"'+join(target,'Madang.exe')+'"'),text);
        assert.ok(!text.includes('--settings') && !/Start menu|시작 메뉴/.test(text),text);
        assert.equal(await p.evaluate(()=>document.activeElement.id),'halted-title');
        assert.deepEqual(p.errors,[]);
      } finally {await p.close();await host.stop();}
    }
    // What becomes of the server: one elsewhere goes on, whether this PC made it or joined it; the one on this PC stops too.
    for (const [origin,goesOn] of [['https://server.example.invalid',true],['http://localhost:1',false]]) {
      const dir=mkdtempSync(join(root,lang+'-server'));
      writeFileSync(join(dir,'language.json'),JSON.stringify(lang));
      writeFileSync(join(dir,'host.json'),JSON.stringify({origin,hostId:'offline',name:'Fixture',providers:[],roots:[]}));
      const host=await listen(dir,()=>{},{restart:true,ilsonApp:async () => ({found:false})});
      const p=await openPage(browser.cdp);
      try {
        await p.goto(host.link('server'));
        for (const [button,says] of [['#host-stop',true],['#host-restart',false]]) {
          await p.waitFor(sel=>!!document.querySelector(sel) && !document.body.classList.contains('is-busy'),button);
          await p.click(button);
          await p.waitFor(()=>document.querySelector('#confirm').open);
          const {body}=await shown(p);
          assert.equal((ko?/서버는 .*멈추지 않습니다/:/server .*does not stop/).test(body),goesOn && says,origin+' '+body);
          assert.equal((ko?/서버도 이 PC에 있어/:/server is on this PC too/).test(body),!goesOn,origin+' '+body);
          await p.click('#confirm-cancel');
          await p.waitFor(()=>!document.querySelector('#confirm').open);
        }
        assert.deepEqual(p.errors,[]);
      } finally {await p.close();await host.stop();}
    }
    // Management: the restart and stop controls, unsaved edits and a supervised restart.
    {
      const dir=mkdtempSync(join(root,lang+'-manage'));
      writeFileSync(join(dir,'language.json'),JSON.stringify(lang));
      writeFileSync(join(dir,'host.json'),JSON.stringify({origin:'https://127.0.0.1:1',hostId:'offline',name:'Fixture',providers:[],roots:[]}));
      const host=await listen(dir,()=>{},{restart:true,ilsonApp:async () => ({found:false})});
      const p=await openPage(browser.cdp);
      try {
        await p.goto(host.link('server'));
        await p.waitFor(()=>!!document.querySelector('#host-card #host-restart') && !!document.querySelector('#host-stop'));
        const card=await p.evaluate(()=>document.querySelector('#host-card').innerText);
        assert.equal(korean(card),ko);
        assert.doesNotMatch(card,/tray|트레이/i);
        assert.ok(card.includes('Madang.exe') && !/Start menu|시작 메뉴/.test(card),card);
        // App and data locations: the two absolute folders from status and the bare Madang.exe path for Win+R, nothing else.
        const where=await p.evaluate(()=>({app:document.querySelector('#loc-app')?.textContent,data:document.querySelector('#loc-data')?.textContent,
          cmd:document.querySelector('#loc-cmd')?.textContent,text:document.querySelector('#app-location')?.innerText||'',
          after:!!document.querySelector('#host-card ~ #app-location')}));
        assert.equal(where.app,target);
        assert.equal(where.data,dir);
        assert.equal(where.cmd,'"'+join(target,'Madang.exe')+'"');
        assert.ok(where.text.includes(ko?'Madang.exe를 두 번 클릭':'Double-click Madang.exe') && !where.text.includes('--settings'),where.text);
        assert.doesNotMatch(where.text,/opens the work console|작업 콘솔이 열립니다/);
        assert.match(where.text,ko?/앱 폴더를 지울 때[^.]*archive 폴더[^.]*옮기세요/:/Before you delete the app folder[^.]*archive folder/,'what to keep before the folder goes');
        // The explicit console buttons ask the Host for 'open' and open the work console it returns in a new tab.
        // The fixture server is offline, so only that answer is supplied here: the configured origin's /console.
        await p.evaluate(()=>{
          window.opened=[];window.asked=[];
          HTMLAnchorElement.prototype.click=function(){window.opened.push([this.href,this.target]);};
          const real=window.madangLocal;
          window.madangLocal=(path,...rest)=>{
            if (path!=='open') return real(path,...rest);
            window.asked.push(path);
            return Promise.resolve({consoleUrl:'https://127.0.0.1:1/console'});
          };
        });
        for (const sel of ['#m-console','#manage .console-card button']) {
          if (sel.includes('console-card')) {await p.evaluate(()=>document.querySelector('#tab-home').click());await p.waitFor(()=>!!document.querySelector('#manage .console-card button'));}
          // Another operation (such as the automatic Overview checks) makes a click only ask to try again, so retry.
          for (let i=0;;i++) {
            await p.waitFor(()=>!document.body.classList.contains('is-busy'));
            await p.click(sel);
            if (await p.waitFor(()=>window.opened.length>0,undefined,{timeout:3000}).catch(()=>false) || i===4) break;
          }
          assert.deepEqual(await p.evaluate(()=>window.opened.splice(0)),[['https://127.0.0.1:1/console','_blank']],sel);
          assert.deepEqual(await p.evaluate(()=>window.asked.splice(0)),['open'],sel);
        }
        await p.evaluate(()=>{delete HTMLAnchorElement.prototype.click;});
        await p.evaluate(()=>document.querySelector('#tab-server').click());
        await p.waitFor(()=>!!document.querySelector('#host-card #host-restart'));
        assert.ok(where.after,'the locations follow the background card');
        assert.equal(korean(where.text),ko);
        assert.doesNotMatch(where.text,/control\.json|host\.json|\.sqlite/i);
        for (const width of [1280,390,320]) {
          await p.resize(width,850,width<600);
          await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
          assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
            document.querySelector('#host-card').scrollWidth<=document.querySelector('#host-card').clientWidth+1 &&
            document.querySelector('#app-location').scrollWidth<=document.querySelector('#app-location').clientWidth+1),lang+' '+width);
        }
        await p.resize(1280,900,false);
        await p.type('#pc-name','Renamed PC');
        await p.waitFor(()=>!document.querySelector('#savebar').hidden);
        await p.click('#host-restart');
        await p.waitFor(()=>document.querySelector('#confirm').open);
        const dialog=await shown(p);
        assert.equal(korean(dialog.title+dialog.body),ko);
        assert.ok(dialog.danger,'unsaved changes make the restart confirmation a warning');
        assert.match(dialog.body,ko?/저장하지 않은 변경 1개/:/1 unsaved change/);
        await p.click('#confirm-ok');
        assert.equal(await host.closed,'restart');
        await p.waitFor(()=>!document.querySelector('#halted').hidden && document.querySelector('#manage').hidden);
        const text=await p.evaluate(()=>document.querySelector('#halted').innerText);
        assert.equal(korean(text),ko);
        // A restart reopens This PC settings; its fallback is a double-click or the full Madang.exe path for Win+R.
        assert.ok(text.includes('"'+join(target,'Madang.exe')+'"') && !text.includes('--settings'),text);
        assert.ok(text.includes(ko?'두 번 클릭':'double-click'),text);
        assert.ok(!/Start menu|시작 메뉴|Madang Settings/.test(text),text);
        // No leave-page prompt for the discarded edits once the owner confirmed them.
        assert.equal(await p.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});dispatchEvent(e);return e.defaultPrevented;}),false);
        assert.deepEqual(p.errors,[]);
      } finally {await p.close();await host.stop();}
    }
    console.log('PASS',lang,'wizard stop, management restart with unsaved edits, halted screen, 320–1280px');
  }
} finally {
  await browser.close();
  rmSync(root,{recursive:true,force:true,maxRetries:5});
}
