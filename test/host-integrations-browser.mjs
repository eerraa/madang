// The way to Ilson and the skill copy in a real browser. No real Ilson, skills or native dialogs.
import assert from 'node:assert/strict';
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {findBrowser,launchBrowser,openPage} from './console-browser.mjs';

const executable=findBrowser();
if (!executable) {console.log('SKIP CONSOLE_BROWSER names no browser');process.exit(0);}
const browser=await launchBrowser(executable);
const root=mkdtempSync(join(tmpdir(),'madang-integration-ui-'));
try {
  Object.assign(process.env,{HOME:root,USERPROFILE:root,APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),MADANG_HOST_HOME:root});
  assert.equal(homedir(),root);
  const target=resolve(process.argv[2] || join(import.meta.dirname,'..'));
  const {listen}=await import(pathToFileURL(join(target,'host/main.mjs')));
  const source=join(root,'original');
  mkdirSync(source);
  const original='---\nname: madang\ndescription: Original\n---\nMy own notes';
  writeFileSync(join(source,'SKILL.md'),original);
  const pref=join(root,'.claude','skills'),skill=join(pref,'madang');
  mkdirSync(pref,{recursive:true});
  for (const lang of ['ko','en']) {
    symlinkSync(source,skill,process.platform==='win32'?'junction':'dir');
    const dir=mkdtempSync(join(root,lang));
    writeFileSync(join(dir,'language.json'),JSON.stringify(lang));
    writeFileSync(join(dir,'host.json'),JSON.stringify({origin:'https://127.0.0.1:1',hostId:'offline',name:'Fixture',providers:[],roots:[]}));
    const asked=[];
    const host=await listen(dir,()=>{},{ilsonApp:async body=>{asked.push(body);return body.open?{opened:true}:{found:lang==='ko'};}});
    const p=await openPage(browser.cdp);
    const widths=async selector=>{
      for(const width of [320,390,1280]) {
        await p.resize(width,850,width<600);
        await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
        assert.ok(await p.evaluate(sel=>{
          const el=document.querySelector(sel);
          return el?.offsetWidth && document.documentElement.scrollWidth<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;
        },selector),lang+' '+width+' '+selector);
      }
    };
    try {
      await p.goto(host.link('home'));
      await p.waitFor(()=>document.querySelector('#m-body')?.innerText);
      for (let n=0;n<100 && !asked.length;n++) await new Promise(done=>setTimeout(done,50));
      assert.deepEqual(asked,[{}]);
      if (lang==='ko') {
        await p.waitFor(()=>document.querySelector('#m-ilson').offsetWidth);
        await widths('#manage > .bar');
        await p.click('#m-ilson');
        await p.waitFor(()=>document.querySelector('#toast').textContent.includes('일손 관리 화면을 새 창으로 엽니다'));
        await p.click('#tab-policy');
        await p.click('#permission-ilson');
        for (let n=0;n<100 && asked.length<3;n++) await new Promise(done=>setTimeout(done,50));
        assert.deepEqual(asked,[{},{open:true},{open:true}]);
      } else {
        // Without Ilson on this PC nothing leads to it. That the permission of a Dot is set there is said where this PC's own is.
        for (const id of ['home','policy','server']) {
          await p.click('#tab-'+id);
          assert.deepEqual(await p.evaluate(()=>[...['#m-ilson','#permission-ilson'].map(s=>!!document.querySelector(s)?.offsetWidth),(document.querySelector('#manage').innerText.match(/Ilson/g)||[]).length]),[false,false,id==='policy'?1:0],id);
        }
      }
      await p.click('#tab-providers');
      const copy='[data-key="skill-copy-claude"]';
      await p.waitFor(sel=>document.querySelector(sel)?.offsetWidth,copy);
      await widths(copy);
      await p.click(copy);
      // The native dialog queues its close event. Wait for the first confirmation
      // to settle before opening another one on the same dialog.
      await p.evaluate(()=>document.querySelector('#confirm').addEventListener('close',
        event=>{event.target.dataset.cancelled=event.target.returnValue;},{once:true}));
      await p.click('#confirm-cancel');
      await p.waitFor(()=>document.querySelector('#confirm').dataset.cancelled==='cancel');
      assert.ok(lstatSync(skill).isSymbolicLink());
      await p.click(copy);
      await p.waitFor(()=>document.querySelector('#confirm[open]')?.returnValue==='');
      await p.click('#confirm-ok');
      await p.waitFor(()=>document.querySelector('#confirm:not([open])')?.returnValue==='ok');
      await p.waitFor(sel=>!document.querySelector(sel),copy,{what:'replace Claude Code skill link with a copy'});
      assert.ok(lstatSync(skill).isDirectory());
      assert.equal(readFileSync(join(source,'SKILL.md'),'utf8'),original);
      assert.notEqual(readFileSync(join(skill,'SKILL.md'),'utf8'),original);
      assert.deepEqual(p.errors,[]);
      console.log('PASS',lang,'way to Ilson, skill cancel and copy, 320–1280px');
    } finally {await p.close();await host.stop();}
    rmSync(skill,{recursive:true});
  }
} finally {await browser.close();rmSync(root,{recursive:true,force:true,maxRetries:4});}
