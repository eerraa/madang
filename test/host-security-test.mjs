import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPublicKey,verify} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync,statSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {listen} from '../host/main.mjs';
import {random,getJSON,saveJSON} from '../host/platform.mjs';

async function fixture(t,{paired=false}={}) {
  const dir=mkdtempSync(join(tmpdir(),'madang-owner-'));
  const origin='https://owner.invalid',key=random(),token=random(),hostId='desktop';
  const records=join(dir,'servers.json');
  const config={origin,token,hostId,name:'PC',providers:[],roots:[],userProviders:false,permission:'read',pcWorkspace:false,discoverGit:false};
  saveJSON(join(dir,'host.json'),config);
  saveJSON(records,[{origin,token,hostId,...(!paired && {key})},{origin:'https://different.invalid',key:random()}]);
  const f={dir,origin,key,records,admin:[],proofs:[],keys:()=>readdirSync(dir).filter(s=>s.endsWith('.pk8'))};
  let host,web,session;
  const network=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    const u=new URL(url);
    if (u.hostname==='127.0.0.1') return network(url,init);
    assert.equal(u.origin,origin);
    if (u.pathname==='/device/v1/sync') return Response.json({}, {status:503}); // no external WebSocket
    assert.equal(u.pathname,'/console/admin');
    assert.equal(init.redirect,'error');
    assert.equal(init.method,'POST');
    assert.equal(init.headers.Authorization,'Bearer '+key);
    const {management,...body}=JSON.parse(init.body);
    f.admin.push(body);
    if (body.op==='owner-state') return Response.json({ok:true,configured:true,owned:true,locked:false});
    assert.equal(body.op,'security');
    const {time,nonce,signature}=management;
    assert.ok(Number.isSafeInteger(time) && Math.abs(Date.now()-time)<10000);
    assert.match(nonce,/^[A-Za-z0-9_-]{43}$/);
    assert.match(management.key,/^[A-Za-z0-9_-]{43}$/);
    assert.ok(!f.proofs.some(p=>p.nonce===nonce));
    const pub=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:management.key},format:'jwk'});
    const valid=payload=>verify(null,Buffer.from(JSON.stringify(payload)),pub,Buffer.from(signature,'base64url'));
    assert.ok(valid([origin,time,nonce,body]));
    assert.ok(!valid([origin,time,nonce,{...body,action:'unrelated'}]));
    assert.ok(!valid(['https://different.invalid',time,nonce,body]));
    f.proofs.push(management);
    if (!body.action) await f.blockPoll?.();
    return f.refuse ? Response.json({error:'x'},{status:403}) : Response.json({ok:true,configured:true,devices:[]});
  });
  t.after(async()=>{await host?.stop();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  f.call=async(op,body={},status=200,from=web)=>{
    const r=await network(web+'/local/'+op,{method:op==='status'?'GET':'POST',
      headers:{Origin:from,Authorization:'Bearer '+session,'Content-Type':'application/json'},
      body:op==='status'?undefined:JSON.stringify(body)});
    const json=await r.json();
    assert.equal(r.status,status,json.error);
    return json;
  };
  f.restart=async()=>{
    await host?.stop();
    host=await listen(dir);
    const link=new URL(host.link('security'));
    web=link.origin;
    assert.match(web,/^http:\/\/127\.0\.0\.1:\d+$/);
    session=new URLSearchParams(link.hash.slice(1)).get('local');
    session=(await f.call('exchange')).session;
  };
  await f.restart();
  return f;
}

test('owner PC signs only explicit security requests and keeps credentials outside the browser',async t=>{
  const f=await fixture(t);
  await f.call('status');
  const before=f.admin.length;
  for (let i=0;i<3;i++) await f.call('status');
  assert.equal(f.admin.length,before);
  for (const bad of [{op:'setup'},{op:'security'},{action:'approve',id:'ok',access:'admin'},
    {origin:'https://other.invalid'},{management:{}},{action:'lock',url:'https://other.invalid'},
    {action:'deny',id:'https://other.invalid'},{action:'recover',password:'x'},
    {action:'policy',job:'',scope:'default',mode:'read',version:0},{action:'unknown'},{action:'enable'},
    {action:'invite',hash:'a'.repeat(64)},
    {action:'approve',id:'ok',dot:'Dot 1'},{action:'approve',id:'ok',dot:'dot',access:'view'},{action:'approve',dot:'dot'},
    {action:'accept',dot:'dot'},{action:'accept',minutes:60},{action:'accept-close',id:'ok'},{action:'accept-status',dot:'dot2'},{action:'accept-status',request:''},
    // A change names the server it was read from: another one, or none, is refused.
    {action:'lock',origin:'https://other.invalid'},{action:'lock',origin:undefined}])
    await f.call('security',{origin:f.origin,...bad},400);
  await f.call('security',{},403,'https://other.invalid');
  assert.equal(f.proofs.length,0);
  const password=random();
  const accepted=[{},...['view','work','approve'].map(access=>({action:'approve',id:'browser',access})),
    ...['approve','deny','remove','disconnect','remove-passkey'].map(action=>({action,id:'item_1'})),
    ...['lock','unlock','logout-all','accept','accept-status','accept-close'].map(action=>({action})),
    {action:'accept-status',request:crypto.randomUUID()},{action:'approve',id:'item_1',dot:'dot2'},
    {action:'recover',password,confirmation:password}];
  for (const body of accepted) {
    const reads=[undefined,'accept-status'].includes(body.action);
    assert.deepEqual(await f.call('security',{...body,...(!reads && {origin:f.origin})}),{ok:true,configured:true,devices:[]});
    assert.deepEqual(f.admin.at(-1),{op:'security',...body});
  }
  assert.equal(f.proofs.length,accepted.length);
  assert.equal(new Set(f.proofs.map(p=>p.key)).size,1);
  assert.deepEqual(f.keys(),['owner.pk8']);
  const keyfile=join(f.dir,f.keys()[0]);
  const privateBytes=readFileSync(keyfile);
  assert.equal(statSync(keyfile).nlink,1);
  if (process.platform!=='win32') assert.equal(statSync(keyfile).mode&0o777,0o600);
  const status=await f.call('status');
  for (const secret of [f.key,password,privateBytes.toString('base64url'),f.proofs[0].signature])
    assert.ok(!JSON.stringify(status).includes(secret));
  assert.ok(!readFileSync(f.records,'utf8').includes(password));
  await f.restart();
  await f.call('security');
  assert.equal(f.proofs.at(-1).key,f.proofs[0].key);
  // A PC that lost its key makes another one, which the server does not know. The page then offers to register the PC again.
  unlinkSync(keyfile);
  f.refuse=true;
  assert.equal((await f.call('security',{origin:f.origin,action:'recover',password,confirmation:password},400)).kind,'not_owner');
  assert.notEqual(f.proofs.at(-1).key,f.proofs[0].key);
});

test('paired host cannot administer the active server or choose a different managed server',async t=>{
  const f=await fixture(t,{paired:true});
  await f.call('security',{},400);
  await f.call('security',{origin:f.origin,action:'recover',password:random(),confirmation:random()},400);
  assert.equal((await f.call('open')).consoleUrl,f.origin+'/console','without a link that registers');
  assert.equal(f.admin.length,0);
  assert.equal(f.keys().length,0);
});

test('a slow read-only security poll never holds the settings lock',async t=>{
  const f=await fixture(t);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  f.blockPoll=()=>{started.resolve();return release.promise;};
  const poll=f.call('security');
  try {
    await Promise.race([started.promise,poll.then(()=>assert.fail('poll not blocked'))]);
    const failure=await f.call('save',{origin:'https://unknown.invalid'},400);
    assert.match(failure.error,/서버를 다시 선택/);
    assert.ok(await f.call('security',{origin:f.origin,action:'lock'}));
  } finally {release.resolve();}
  assert.ok(await poll);
});
