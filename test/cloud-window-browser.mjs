// The actual Host and wizard, with a second loopback origin standing in for
// Wrangler's landing page. Never starts a real sign-in or user browser.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {listen} from '../host/main.mjs';
import {findBrowser,launchBrowser,openPage} from './console-browser.mjs';

const exe=findBrowser();
if (!exe) {console.log('SKIP CONSOLE_BROWSER names no browser');process.exit(0);}
const home=mkdtempSync(join(tmpdir(),'madang-login-'));
const browser=await launchBrowser(exe);
const approved=Promise.withResolvers(), reached=Promise.withResolvers();
const landing=createServer((req,res)=>{
  if (req.url==='/success') {
    res.writeHead(200,{'content-type':'text/html'});
    res.end('<script>fetch(window.opener ? "/unsafe" : "/detached")</script>');
  } else {
    if (['/unsafe','/detached'].includes(req.url)) reached.resolve(req.url);
    res.writeHead(204);res.end();
  }
});
let host,completed;
try {
  landing.listen(0,'127.0.0.1');
  await once(landing,'listening');
  const url='http://127.0.0.1:'+landing.address().port+'/success';
  let launches=0;
  host=await listen(home,()=>{launches++;},{ilsonApp:async () => ({found:false}),signIn:async(_dir,{opener,completionOrigin})=>{
    completed=completionOrigin+'/cloud-done';
    await delay(100);
    opener(url);
    await approved.promise;
    return {accounts:[{id:'1'.repeat(32),name:'Test account'}]};
  }});
  const p=await openPage(browser.cdp);
  const pages=async()=> (await browser.cdp.send('Target.getTargets')).targetInfos.filter(t=>t.type==='page');
  await p.goto(host.link());
  await p.waitFor(()=>document.querySelector('#pc-name'));
  await p.type('#pc-name','Desk');
  await p.click('#wiz-next');
  await p.waitFor(()=>document.querySelector('input[name="server-kind"][value="cloud"]'));
  await p.evaluate(()=>document.querySelector('input[name="server-kind"][value="cloud"]').click());
  const before=(await pages()).length;
  await p.click('#cf-login');
  // The landing server stays live while we wait; a successful visit must not keep Node alive for the timeout.
  assert.equal(await Promise.race([reached.promise,delay(6500,'timed out',{ref:false})]),'/detached');
  const popup=(await pages()).find(t=>t.url===url);
  assert.ok(popup);
  assert.equal(completed,new URL(host.link()).origin+'/cloud-done');
  // The real authorization flow redirects to the local completion page
  // before the account check returns. The page can close only itself.
  const {sessionId}=await browser.cdp.send('Target.attachToTarget',{targetId:popup.targetId,flatten:true});
  await browser.cdp.send('Page.navigate',{url:completed},sessionId);
  for(let i=0;i<60 && (await pages()).length>before;i++) await delay(50);
  assert.equal((await pages()).length,before);
  assert.ok(await p.evaluate(()=>document.querySelector('#cf-create').disabled));
  approved.resolve();
  await p.waitFor(()=>document.querySelector('#cf-create')?.disabled===false);
  assert.equal((await pages()).length,before);
  assert.equal(launches,0);
  assert.deepEqual(p.errors,[]);
  await p.close();
  console.log('PASS local login window, no opener, cross-origin completion, automatic close and return to setup');
} finally {
  approved.resolve();
  await browser.close();
  await host?.stop();
  landing.close();
  landing.closeAllConnections();
  rmSync(home,{recursive:true,force:true,maxRetries:3});
}
