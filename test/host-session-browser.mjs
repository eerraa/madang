// Disposable browser profile, loopback settings server and blank PC registration.
// Pass an extracted Windows payload directory to exercise the shipped files.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {findBrowser,launchBrowser,looking,openPage} from './console-browser.mjs';

const executable=findBrowser();
if (!executable) { console.log('SKIP CONSOLE_BROWSER names no browser'); process.exit(0); }
const browser=await launchBrowser(executable);
const root=mkdtempSync(join(tmpdir(),'madang-resume-ui-'));
const panel=(page,id)=>page.waitFor(id=>document.querySelector('#tab-'+id+'[aria-selected="true"]')?.offsetWidth,id);
const recover=async page=>{
  const link=await page.waitFor(()=>[...document.querySelectorAll('a[href^="madang://settings/"]')].find(el=>el.offsetWidth)?.href);
  assert.match(link,/^madang:\/\/settings\/(home|providers|policy|dots|automation|security|roots|server)$/);
  // Madang.exe on its own opens This PC settings, so the way back is a double-click; no Start menu, no work console.
  assert.ok(await page.evaluate(()=>/Madang\.exe(를 두 번 클릭| in the Madang app folder)/.test(document.body.innerText) &&
    /두 번 클릭|double-click/i.test(document.body.innerText) && !/Start menu|시작 메뉴/.test(document.body.innerText)));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
};
async function reload(page) {
  await page.evaluate(()=>{window.oldDocument=true;});
  await page.send('Page.reload',{ignoreCache:true});
  await page.waitFor(()=>!window.oldDocument && document.readyState==='complete');
}
async function switchLanguage(page,dir,language) {
  const dialogs=page.dialogs.length;
  await page.evaluate(value=>{
    const picker=document.querySelector('#manage [data-language-picker] select');
    picker.value=value;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
  },language);
  await page.waitFor(value=>document.documentElement.dataset.language===value,language);
  await panel(page,'policy');
  assert.equal(page.dialogs.length,dialogs);
  assert.equal(JSON.parse(readFileSync(join(dir,'language.json'))),language);
  assert.ok(await page.evaluate(value=>{
    const root=document.documentElement;
    const lang=value==='auto'?root.dataset.systemLanguage:value;
    return root.lang===lang && document.querySelector('#manage [data-language-picker] select').value===value &&
      document.querySelector('#tab-policy').innerText.includes(lang==='ko'?'권한':'Permissions') &&
      location.href===location.origin+'/' && history.state?.madangTab==='policy';
  },language));
}
try {
  Object.assign(process.env,{HOME:root,USERPROFILE:root,APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),MADANG_HOST_HOME:root});
  const target=resolve(process.argv[2] || join(import.meta.dirname,'..'));
  const {listen}=await import(pathToFileURL(join(target,'host/main.mjs')));
  for (const lang of process.argv[3] ? [process.argv[3]] : ['ko','en']) {
    const dir=mkdtempSync(join(root,lang));
    writeFileSync(join(dir,'language.json'),JSON.stringify(lang));
    writeFileSync(join(dir,'host.json'),JSON.stringify({origin:'https://127.0.0.1:1',hostId:'offline',name:'Fixture',providers:[],roots:[]}));
    const opened=[];
    const start=()=>listen(dir,url=>opened.push(url),{ilsonApp: async () => ({found: false})});
    let host=await start();
    const origin=new URL(host.link()).origin;
    const p=await openPage(browser.cdp,{width:320,height:800});
    const other=await openPage(browser.cdp,{shareWith:p});
    try {
      await p.goto(origin+'/');
      await recover(p);
      assert.ok(!p.requests.some(url=>url.endsWith('/local/status')));
      await p.goto('about:blank');
      await p.goto(host.link('roots'));
      await panel(p,'roots');
      assert.equal(await p.evaluate(()=>location.href),origin+'/');
      const stored=await p.evaluate(()=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('madang-settings');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
          const db=open.result;
          const read=db.transaction('keys').objectStore('keys').get('current');
          read.onerror=()=>reject(read.error);
          read.onsuccess=()=>{
            db.close();
            const key=read.result?.privateKey;
            resolve({fields:Object.keys(read.result || {}).sort(),type:key?.type,extractable:key?.extractable});
          };
        };
      }));
      assert.deepEqual(stored,{fields:['expiresAt','privateKey','publicKey'],type:'private',extractable:false});
      await p.click('#tab-providers');
      await panel(p,'providers');
      await reload(p);
      await panel(p,'providers');
      assert.equal(p.requests.filter(url=>url.endsWith('/local/exchange')).length,1);
      assert.equal(p.requests.filter(url=>url.endsWith('/local/resume')).length,1);
      assert.ok(await p.evaluate(()=>!document.cookie && !/[A-Za-z0-9_-]{43}/.test(JSON.stringify([sessionStorage,localStorage,history.state]))));
      await other.goto(origin+'/');
      await panel(other,'home');
      assert.ok(!other.requests.some(url=>url.endsWith('/local/exchange')));
      await other.goto('about:blank');
      const look=await looking(other);
      await p.goto('about:blank');
      await p.goto(origin+'/');
      await p.waitFor(()=>document.querySelector('#m-tabs [aria-selected=true]')?.offsetWidth);
      await p.goto('about:blank');
      await p.goto(host.link('server'));
      await panel(p,'server');
      await other.goto(origin+'/');
      await panel(other,'home');
      await other.click('#tab-server');
      await other.click('#opt-auto');
      await other.waitFor(()=>!document.querySelector('#tab-server .tab-dirty').hidden);
      // After a restart on the same port the bookmark still opens it, and a tab left open goes on without a link.
      writeFileSync(join(dir,'settings-port.json'),new URL(origin).port);
      await host.stop();
      await other.send('Page.bringToFront');
      await look();
      const notice=()=>other.evaluate(()=>document.querySelector('#m-msg').textContent);
      assert.match(await notice(),lang==='ko'?/이 PC의 마당에 연결할 수 없습니다.*Madang\.exe/:/Could not reach Madang on this PC.*Madang\.exe/);
      host=await start();
      assert.equal(new URL(host.link()).origin,origin);
      await look();
      assert.equal(await notice(),'','gone by itself once Madang answers again');
      assert.ok(await other.evaluate(()=>!document.querySelector('#auth').offsetWidth && !document.querySelector('#tab-server .tab-dirty').hidden));
      await p.goto('about:blank');
      await p.goto(origin+'/');
      await panel(p,'home');
      // Forgetting all browsers ends the other tab and, after a reload, this one.
      await p.click('#tab-server');
      await p.waitFor(()=>/1/.test(document.querySelector('#browsers-count')?.innerText) && !document.querySelector('#browsers-forget').disabled);
      for (const width of [1280,390,320]) {
        await p.resize(width,800,width<600);
        await p.waitFor(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
          document.querySelector('#browsers-card').scrollWidth<=document.querySelector('#browsers-card').clientWidth+1);
      }
      assert.ok(await p.evaluate(()=>document.querySelector('#browsers-card').innerText.includes(location.origin)));
      // A dialog's entrance animation stands still in a tab behind another one.
      await p.send('Page.bringToFront');
      await p.click('#browsers-forget');
      await p.click('#confirm-ok');
      await p.waitFor(()=>document.querySelector('#browsers-forget').disabled && /없습니다|No browser/.test(document.querySelector('#browsers-count').innerText));
      await p.evaluate(()=>window.madangLocal('status').then(()=>true));
      await reload(p);
      await recover(p);
      await other.evaluate(()=>window.madangLocal('status').catch(()=>null));
      await other.waitFor(()=>document.querySelector('#auth-open')?.offsetWidth);
      assert.ok(await other.evaluate(()=>!document.querySelector('#tab-server .tab-dirty').hidden));
      assert.deepEqual(opened,[]);
      assert.ok(!p.requests.some(url=>url.endsWith('/local/save')));
      await p.goto('about:blank');
      await p.goto(host.link('home'));
      await panel(p,'home');
      await other.waitFor(()=>document.querySelector('#auth').hidden);
      await panel(other,'server');
      assert.ok(await other.evaluate(()=>!document.querySelector('#tab-server .tab-dirty').hidden));
      assert.ok(!other.requests.some(url=>url.endsWith('/local/save')));
      await other.send('Page.bringToFront');
      await other.click('#m-revert');
      await other.click('#confirm-ok');
      await other.goto('about:blank');
      await reload(p);
      await panel(p,'home');
      await p.click('#tab-policy');
      await panel(p,'policy');
      await switchLanguage(p,dir,lang==='ko'?'en':'ko');
      await reload(p);
      await panel(p,'policy');
      await switchLanguage(p,dir,'auto');
      await other.send('Page.addScriptToEvaluateOnNewDocument',{source:"Object.defineProperty(window,'indexedDB',{get(){throw new DOMException('Blocked','SecurityError')}})"});
      await other.goto(host.link('roots'));
      await panel(other,'roots');
      await other.click('#tab-policy');
      await panel(other,'policy');
      await switchLanguage(other,dir,lang);
      console.log('PASS',lang,'Permissions language switch, reload, system language and storage blocked');
      await reload(other);
      await recover(other);
      // Access recovery on the Dot and Automation and keys tabs links straight back to that tab. Those tabs show on the
      // server PC only, so this page's status says so; their own reads are answered empty.
      const owner=await openPage(browser.cdp,{shareWith:p});
      try {
        await owner.send('Page.addScriptToEvaluateOnNewDocument',{source:`
          const real=window.fetch.bind(window);
          const json=body=>new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}});
          window.fetch=async(url,init)=>{
            const u=String(url);
            if (u.endsWith('/local/dot-status')) return json({origin:'https://owner.example.invalid',dots:[]});
            if (u.endsWith('/local/lead-policy')) return json({origin:'https://owner.example.invalid',enabled:false,revision:'r1'});
            if (u.endsWith('/local/keys-list')) return json({ok:true,keys:[]});
            if (u.endsWith('/local/dot-workers')) return json({ok:true,origin:'https://owner.example.invalid',roots:[],workers:[]});
            const r=await real(url,init);
            if (!u.endsWith('/local/status') || !r.ok) return r;
            return json({...await r.json(),canReset:true,localOperationsAvailable:true,dotStatusAvailable:true,origin:'https://owner.example.invalid'});
          };`});
        for (const tab of ['dots','automation']) {
          await owner.goto('about:blank');
          await owner.goto(host.link(tab));
          await panel(owner,tab);
          await owner.evaluate(()=>window.madangLocal('browsers',{forget:true}).then(()=>true));
          await host.stop();
          host=await start();
          await owner.evaluate(()=>window.madangLocal('status').catch(()=>null));
          await owner.waitFor(()=>document.querySelector('#auth-open')?.offsetWidth);
          assert.equal(await owner.evaluate(()=>document.querySelector('#auth-open').getAttribute('href')),'madang://settings/'+tab);
        }
      } finally {
        await owner.close();
      }
      console.log('PASS',lang,'access recovery keeps the Dot and Automation and keys tabs');
      assert.deepEqual(p.errors,[]);
      assert.deepEqual(other.errors,[]);
      console.log('PASS',lang,'direct entry, refresh, new tab, bookmark, restart, forget all, explicit link, storage blocked');
    } finally {
      await other.close();
      await p.close();
      await host.stop();
    }
  }
} finally {
  await browser.close();
  rmSync(root,{recursive:true,force:true,maxRetries:5});
}
