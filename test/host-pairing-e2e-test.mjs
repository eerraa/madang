import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './server-fixture.mjs';

test('a console-approved PC saves after the code deadline and a Host restart using the same identity',async t=>{
  const f=await fixture();
  const origin='https://127.0.0.1:10';
  const dir=join(f.root,'pc');
  let pc;
  t.after(async()=>{await pc?.stop();await f.cleanup();});
  f.initDisposable(origin);
  await f.start({test:true});
  for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','MADANG_HOST_STARTUP_DIR'])
    process.env[key]=dir;
  const {controller}=await import('../host/control.mjs');
  const {pairErrors}=await import('../host/pairing.mjs');
  const network=globalThis.fetch;
  t.mock.method(globalThis,'fetch',(url,init)=>{
    const u=new URL(url);
    assert.equal(u.origin,origin);
    return network(f.base+u.pathname,init);
  });
  async function post(path,body,headers) {
    const r=await network(f.base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},
      body:JSON.stringify(body)});
    assert.equal(r.status,200,path);
    return r;
  }
  const {PC_KEY}=JSON.parse(readFileSync(join(f.home,'secrets.json'),'utf8'));
  const token=randomBytes(32).toString('base64url'),password=randomBytes(24).toString('base64url');
  await post('/console/admin',{op:'setup',hash:createHash('sha256').update(token).digest('hex')},
    {Authorization:'Bearer '+PC_KEY});
  const login=await post('/console/api/auth/master/setup',{token,mode:'generated',password,confirmation:password,saved:true},
    {Origin:origin});
  const session={Origin:origin,Cookie:login.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':(await login.json()).csrf};
  pc=controller(dir);
  const name='Main';
  const {code,hostId}=await pc.handle('pair',{origin,name});
  await assert.rejects(pc.handle('pair-confirm',{origin,hostId}),{message:pairErrors.waiting});
  await post('/console/api/pair',{hostId,code},session);
  assert.equal((await pc.handle('pair-confirm',{origin,hostId})).ok,true);
  await pc.stop();
  const file=join(dir,'servers.json');
  const rows=JSON.parse(readFileSync(file,'utf8'));
  rows[0].pending=Date.now()-60000;
  writeFileSync(file,JSON.stringify(rows));
  pc=controller(dir);
  const recovered=await pc.handle('pair',{origin,name});
  assert.equal(recovered.hostId,hostId);
  assert.equal(recovered.approved,true);
  await pc.handle('save',{origin,hostId,name,providers:[],roots:[],autoStart:false,permission:'read',pcWorkspace:false,discoverGit:false});
  assert.equal((await pc.handle('status')).online,true);
  assert.equal(JSON.parse(readFileSync(join(dir,'host.json'),'utf8')).hostId,hostId);
});
