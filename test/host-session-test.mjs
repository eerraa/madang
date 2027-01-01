import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {listen} from '../host/main.mjs';

const days=30*86400000, hours=2*3600000;
async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'madang-settings-session-'));
  // Not the port of the owner's own Madang.
  const free=createServer().listen(0,'127.0.0.1');
  await once(free,'listening');
  const {port}=free.address();
  free.close();
  writeFileSync(join(dir,'settings-port.json'),String(port));
  let host=await listen(dir,()=>{}), origin;
  const file=join(dir,'browsers.json');
  t.after(async()=>{
    await host.stop();
    rmSync(dir,{recursive:true,force:true,maxRetries:4});
  });
  async function post(op,body,token,status=200,extra={}) {
    const headers={Origin:origin,'Content-Type':'application/json','Sec-Fetch-Site':'same-origin',...extra};
    if (token) headers.Authorization='Bearer '+token;
    const r=await fetch(origin+'/local/'+op,{method:'POST',headers,body:JSON.stringify(body)});
    assert.equal(r.status,status,op);
    assert.equal(r.headers.get('set-cookie'),null);
    assert.equal(r.headers.get('cache-control'),'no-store');
    return r.json();
  }
  // One start of Madang.exe: the link it opens becomes a session.
  async function open() {
    const link=new URL(host.link());
    origin=link.origin;
    return (await post('exchange',{},link.hash.slice('#local='.length))).session;
  }
  const session=await open();
  async function browser() {
    const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const publicKey=Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url');
    async function proof(signedOrigin=origin) {
      const {challenge}=await post('challenge',{publicKey});
      const message=Buffer.from('madang-settings-v1\n'+signedOrigin+'\n'+challenge);
      const signature=Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,message)).toString('base64url');
      return {publicKey,challenge,signature};
    }
    return {publicKey,proof,remember:(token=session)=>post('remember',{publicKey},token)};
  }
  return {dir,file,session,post,open,browser,...await browser(),stop:()=>host.stop(),start:async()=>{host=await listen(dir,()=>{});await open();}};
}

test('a remembered browser opens the settings in any number of tabs, each with its own session',async t=>{
  const {session,post,publicKey,remember,proof}=await fixture(t);
  const before=Date.now();
  const {expiresAt}=await remember();
  assert.ok(expiresAt>=before+days && expiresAt<=Date.now()+days);
  const requests=await Promise.all([proof(),proof()]);
  assert.notEqual(requests[0].challenge,requests[1].challenge);
  const tabs=[];
  for (const request of requests) tabs.push((await post('resume',request)).session);
  assert.equal(new Set([session,...tabs]).size,3);
  for (const tab of tabs) await post('browsers',{},tab);
  // A challenge counts once, and a session that a browser resumed never adds another browser.
  await post('resume',requests[0],undefined,403);
  await post('remember',{publicKey},tabs[0],403);
});

test('only a browser that Madang.exe opened, on this origin, gets a session',async t=>{
  const {post,publicKey,session,remember,proof,browser}=await fixture(t);
  await post('remember',{publicKey},undefined,403);
  await post('challenge',{publicKey},undefined,403);
  await post('remember',{publicKey:'bad'},session,403);
  await remember();
  for (const headers of [{Origin:'https://other.invalid'},{'Sec-Fetch-Site':'cross-site'},{'Sec-Fetch-Site':'same-site'},
    {'X-Forwarded-For':'192.0.2.1'},{'CF-Connecting-IP':'192.0.2.1'},{Forwarded:'for=192.0.2.1'}]) {
    await post('challenge',{publicKey},undefined,403,headers);
    await post('resume',await proof(),undefined,403,headers);
  }
  const request=await proof();
  await post('resume',{...request,signature:Buffer.alloc(64).toString('base64url')},undefined,403);
  await post('resume',request,undefined,403);
  await post('resume',await proof('http://127.0.0.1:1'),undefined,403);
  // Another remembered browser cannot answer for this one.
  const other=await browser();
  await other.remember();
  await post('resume',{...await other.proof(),publicKey},undefined,403);
  await post('browsers',{},undefined,403);
});

test('thirty days start again at each use, a session lasts two hours and a challenge half a minute',async t=>{
  const {post,remember,proof,publicKey}=await fixture(t);
  await remember();
  const now=Date.now();
  const clock=t.mock.method(Date,'now',()=>now);
  const at=value=>clock.mock.mockImplementation(()=>value);
  const stale=await proof();
  at(now+31000);
  await post('resume',stale,undefined,403);
  const used=now+days-60000;
  at(used);
  const {session,expiresAt}=await post('resume',await proof());
  assert.equal(expiresAt,used+days);
  at(used+hours-1);
  await post('browsers',{},session);
  at(used+hours);
  await post('browsers',{},session,403);
  at(used+days-1);
  assert.equal((await post('resume',await proof())).expiresAt,used+days-1+days);
  at(used+days-1+days);
  await post('challenge',{publicKey},undefined,403);
});

test('a remembered browser outlives the Host, only its public key is kept, and it does not count on another port',async t=>{
  const {post,remember,proof,publicKey,session,file,dir,start,stop}=await fixture(t);
  const {expiresAt}=await remember();
  const stored=JSON.parse(readFileSync(file,'utf8'));
  assert.deepEqual(stored.map(b=>Object.keys(b).sort()),[['expiresAt','origin','publicKey']]);
  assert.deepEqual([stored[0].publicKey,stored[0].expiresAt],[publicKey,expiresAt]);
  await stop();
  await start();
  await post('browsers',{},session,403);
  const resumed=(await post('resume',await proof())).session;
  await post('browsers',{},resumed);
  await stop();
  const port=JSON.parse(readFileSync(join(dir,'settings-port.json')));
  const squatter=createServer((_,res)=>res.end()).listen(port,'127.0.0.1');
  await once(squatter,'listening');
  t.after(()=>squatter.close());
  await start();
  await post('challenge',{publicKey},undefined,403);
  await stop();
  // A damaged list never keeps Madang from starting.
  writeFileSync(file,'{');
  await start();
  await post('challenge',{publicKey},undefined,403);
});

test('forgetting all browsers ends every other tab at once and stays after a restart',async t=>{
  const {post,open,remember,proof,publicKey,browser,session,file,start,stop}=await fixture(t);
  await remember();
  await (await browser()).remember();
  const tab=(await post('resume',await proof())).session;
  assert.deepEqual(await post('browsers',{},tab),{count:2,days:30});
  await post('browsers',{forget:false},tab,400);
  await post('browsers',{other:1},tab,400);
  const pending=await proof();
  assert.deepEqual(await post('browsers',{forget:true},tab),{count:0,days:30});
  await post('browsers',{},tab);
  await post('browsers',{},session,403);
  await post('resume',pending,undefined,403);
  await post('challenge',{publicKey},undefined,403);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),[]);
  await stop();
  await start();
  await post('challenge',{publicKey},undefined,403);
  // The next start of Madang.exe may use the same key again.
  await remember(await open());
  await post('resume',await proof());
  assert.ok(existsSync(file));
});
