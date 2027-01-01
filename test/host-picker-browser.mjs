// Browser -> settings Host, with a cancellable stand-in for the native dialog.
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {findBrowser,launchBrowser,openPage} from './console-browser.mjs';

const executable=findBrowser();
if (!executable) {console.log('SKIP CONSOLE_BROWSER names no browser');process.exit(0);}
const browser=await launchBrowser(executable);
const root=mkdtempSync(join(tmpdir(),'madang-picker-ui-')),real=join(root,'Real Project');
try {
  for(const path of [real,...['selected-project','many-one','many-two','manual'].map(n=>join(root,n))]) mkdirSync(path);
  Object.assign(process.env,{HOME:root,USERPROFILE:root,APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),MADANG_HOST_HOME:root});
  const target=resolve(process.argv[2] || join(import.meta.dirname,'..'));
  const {listen}=await import(pathToFileURL(join(target,'host/main.mjs')));
  const {pickerError}=await import(pathToFileURL(join(target,'host/platform.mjs')));
  for(const lang of ['ko','en']) {
    const dir=mkdtempSync(join(root,lang));
    writeFileSync(join(dir,'language.json'),JSON.stringify(lang));
    const config=join(dir,'host.json');
    const original=JSON.stringify({origin:'https://127.0.0.1:1',hostId:'offline',name:'Fixture',providers:[],roots:[]});
    writeFileSync(config,original);
    let mode='wait',started=0,aborted=0;
    const picker=async(kind,language,signal,options)=>{
      assert.equal(kind,'folder');
      assert.equal(language,lang);
      started++;
      if(mode==='fail') throw Error(pickerError);
      if(mode==='ok') return join(root,'selected-project');
      // Project folders ask for several at once; the answer is a list.
      if(mode==='many') { assert.equal(options?.multi,true); return [join(root,'many-one'),join(root,'many-two'),join(root,'selected-project')]; }
      if(mode==='real') return [real];
      if(mode==='empty') return '';
      return new Promise(done=>signal.addEventListener('abort',()=>{
        aborted++;
        done(join(root,'never-apply'));
      },{once:true}));
    };
    async function count(read,n) {
      for(let i=0;i<100 && read()!==n;i++) await delay(25);
      assert.equal(read(),n);
    }
    const host=await listen(dir,()=>{},{picker,ilsonApp:async()=>({found:false})});
    const p=await openPage(browser.cdp);
    try {
      await p.goto(host.link('roots'));
      const ready=()=>p.waitFor(()=>document.querySelector('#working').hidden && !document.querySelector('#root-add').disabled);
      await p.click('#root-add');
      await count(()=>started,1);
      await p.resize(320,800,true);
      await p.waitFor(()=>document.querySelector('#working-hint')?.innerText.includes('Alt+Tab'));
      assert.ok(await p.evaluate(()=>{
        const el=document.querySelector('#working'),r=el.getBoundingClientRect();
        return r.left>=0 && r.right<=innerWidth && el.scrollWidth<=el.clientWidth+1;
      }));
      await p.click('#working-cancel');
      await count(()=>aborted,1);
      await ready();
      assert.equal(await p.evaluate(()=>document.activeElement.id),'root-add');
      await p.resize(1280,900,false);
      mode='ok';
      await p.click('#root-add');
      await p.waitFor(()=>document.querySelector('.roots')?.textContent.includes('selected-project'));
      mode='wait';
      await p.click('#root-add');
      await count(()=>started,3);
      await p.key('Escape');
      await count(()=>aborted,2);
      await ready();
      mode='empty';
      await p.click('#root-add');
      await count(()=>started,4);
      await ready();
      mode='many';
      await p.click('#root-add');
      await p.waitFor(()=>['many-one','many-two'].every(n=>document.querySelector('.roots')?.textContent.includes(n)));
      assert.equal(await p.evaluate(()=>document.querySelectorAll('.roots li:not(.empty)').length),3,'the folder already added is not added twice');
      await ready();
      mode='fail';
      await p.click('#root-add');
      await p.waitFor(()=>document.activeElement.id==='root-manual');
      const msg=await p.evaluate(()=>document.querySelector('#m-msg').textContent);
      assert.match(msg,lang==='ko'?/경로 직접 입력/:/Enter a path/);
      await p.type('#root-manual',join(root,'manual'));
      await p.key('Enter');
      await p.waitFor(()=>document.querySelector('.roots')?.textContent.includes('manual'));
      const roots=await p.evaluate(()=>document.querySelector('.roots').textContent);
      assert.ok(roots.includes('selected-project') && !roots.includes('never-apply'));
      // A folder that is there is one folder, however its path is written, and stands in the list as this PC writes it.
      const rows=()=>p.evaluate(()=>[...document.querySelectorAll('.root-path')].map(x=>x.textContent).slice(4));
      const type=async path=>{
        // What was said last comes with the next frame.
        await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>{document.querySelector('#toast').textContent='';done(true);}))));
        await p.type('#root-manual',path);
        await p.key('Enter');
      };
      mode='real';
      await p.click('#root-add');
      await count(()=>started,7);
      await ready();
      assert.deepEqual(await rows(),[real],'picked');
      for (const path of [real.replaceAll('\\','/'),real.toUpperCase()+'\\',join(real,'..').replaceAll('\\','/')+'/x/../Real Project']) {
        await type(path);
        await p.waitFor(()=>document.querySelector('#toast').textContent || document.querySelectorAll('.root-path').length!==5,null,{what:'the answer to '+path});
        assert.deepEqual(await rows(),[real],'typed as '+path);
        assert.match(await p.evaluate(()=>document.querySelector('#toast').textContent),lang==='ko'?/이미 추가한 폴더/:/already added/);
      }
      await p.click('.roots li:last-child button');
      await p.waitFor(()=>document.querySelectorAll('.root-path').length===4);
      await type(real.toUpperCase());
      await p.waitFor(()=>document.querySelectorAll('.root-path').length===5);
      assert.deepEqual(await rows(),[real],'typed first');
      // One that cannot be a project is refused while it is added, and stays in the field to be corrected.
      const gone=join(root,'not-there');
      await type(gone);
      await p.waitFor(path=>document.querySelector('#m-msg').textContent.includes(path),gone);
      assert.deepEqual([await rows(),await p.evaluate(()=>[document.activeElement.id,document.activeElement.value])],[[real],['root-manual',gone]]);
      mode='wait';
      assert.equal(readFileSync(config,'utf8'),original);
      assert.deepEqual(p.errors,[]);
      // Closing the tab must also close the pending picker.
      await p.click('#root-add');
      await count(()=>started,8);
      await p.close();
      await count(()=>aborted,3);
      console.log('PASS',lang,'picker cancel, Esc, retry, manual entry, draft, tab close, 320px');
    } finally {await p.close();await host.stop();}
  }
} finally {await browser.close();rmSync(root,{recursive:true,force:true,maxRetries:4});}
