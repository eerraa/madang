// Device status and clock messages, using only an in-memory store and this test's device.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {clocked, MINUTE} from './clock-fixture.mjs';
import {trustedBrowser} from './trust-fixture.mjs';

const DAY=24*60*MINUTE, origin='https://mail.example.invalid', cookie='__Host-madang-console';
const hash = value => createHash('sha256').update(value).digest('hex');
async function device(t) {
  const x=await clocked(t,{connect:[]}), browser=trustedBrowser({base:origin},origin);
  const key=browser.signed('session').headers.get('X-Madang-Key'), id=hash(Buffer.from(key,'base64url'));
  const token=randomBytes(32).toString('base64url'), digest=hash(token);
  x.db.prepare('INSERT INTO trust_owner VALUES(1,?,0)').run('test-owner');
  x.db.prepare('INSERT INTO trust_devices VALUES(?,?,?,?,?)').run(id,'Test browser','view',x.now,x.now);
  x.db.prepare('INSERT INTO console_sessions VALUES(?,?,?,?,?,?,?)').run(digest,'csrf','owner/master','',x.now,x.now+365*DAY,x.now);
  x.db.prepare('INSERT INTO trust_sessions VALUES(?,?)').run(digest,id);
  browser.cookie=cookie+'='+token;
  return {x,browser,request:async req=>x.box.fetch(req)};
}

test('a registration poll after another tab finished leaves the current session alone',async t=>{
  const {x,browser,request}=await device(t);
  const current=browser.cookie;
  const poll = () => request(browser.signed('auth/trust',{action:'status'}));
  const already=await poll();
  assert.equal(already.status,200);
  assert.deepEqual(await already.json(),{state:'approved'});
  assert.equal(already.headers.get('Set-Cookie'),null);
  browser.cookie=cookie+'='+randomBytes(32).toString('base64url');
  const stale=await poll();
  assert.equal(stale.status,401);
  assert.equal(stale.headers.get('Set-Cookie'),null,'a stale response cannot expire a newer cookie');
  const staleSession=await request(browser.signed('session'));
  assert.equal(staleSession.status,401);
  assert.equal(staleSession.headers.get('Set-Cookie'),null);
  browser.cookie=current;
  assert.equal((await request(browser.signed('session'))).status,200);
  // A response sent while locked could arrive after unlock and a new sign-in.
  x.db.prepare('UPDATE trust_owner SET locked=1').run();
  const locked=await poll();
  assert.equal(locked.status,403);
  assert.equal((await locked.json()).error,'locked');
  assert.equal(locked.headers.get('Set-Cookie'),null,'a locked poll must not clear a later login');
});

test('activity cannot move the absolute deadline of a registered browser',async t=>{
  const {x,browser,request}=await device(t);
  browser.csrf=(await (await request(browser.signed('session'))).json()).csrf;
  for(let i=1;i<=4;i++){
    await x.pass(80*DAY);
    assert.equal((await request(browser.signed('activity',{}))).status,200);
  }
  await x.pass(45*DAY-1);
  assert.equal((await request(browser.signed('session'))).status,200);
  await x.pass(1);
  assert.equal((await request(browser.signed('session'))).status,401,'one year after the sign-in, however much it was used');
});

test('input at the one-minute boundary counts; a later passive poll does not',async t=>{
  const {x,browser,request}=await device(t);
  browser.csrf=(await (await request(browser.signed('session'))).json()).csrf;
  await x.pass(MINUTE);
  assert.equal((await request(browser.signed('activity',{}))).status,200);
  await x.pass(90*DAY-MINUTE);
  assert.equal((await request(browser.signed('auth/trust',{action:'status'}))).status,200,'a minute short of 90 days since the input');
  await x.pass(MINUTE);
  assert.equal((await request(browser.signed('session'))).status,401,'exactly 90 days since the input');
});

test('a valid device outside the clock window stays rejected and gets clock-specific help',async t=>{
  const {x,browser,request}=await device(t);
  const signed=browser.signed('auth/trust',{action:'status'});
  await x.pass(2*MINUTE+1);
  const answer=await request(signed);
  assert.equal(answer.status,403);
  const {error}=await answer.json();
  assert.equal(error,'device_clock');
  const script=readFileSync(new URL('../src/console/trust.js.txt',import.meta.url),'utf8');
  for(const en of [false,true]) {
    const window={madangEnglish:en};
    runInNewContext(script,{window,document:{addEventListener(){}},location:new URL(origin)});
    const message=window.madangTrust.text(error);
    assert.match(message,en?/automatic.*(date|time)/i:/자동.*(날짜|시간)|(?:날짜|시간).*자동/);
    assert.doesNotMatch(message,/register again|다시 등록/i);
  }
});
