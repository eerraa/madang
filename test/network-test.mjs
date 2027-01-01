// What stands between this PC and a server on a company's or a hotel's network, and what is said of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import {createSign,generateKeyPairSync} from 'node:crypto';
import {createServer} from 'node:https';
import {createServer as plain,setGlobalProxyFromEnv} from 'node:http';
import {createServer as tcp} from 'node:net';
import {once} from 'node:events';
import {call,isTransient} from '../cli/call.mjs';
import {ownerRpc,post} from '../host/owner-rpc.mjs';
import {pairings} from '../host/pairing.mjs';
import {told} from '../host/platform.mjs';

// A company's certificate and one it signed for localhost. Node reads certificates and does not make them.
const der=(tag,...parts)=>{
  const body=Buffer.concat(parts.map(p=>Buffer.from(p))),n=body.length;
  return Buffer.concat([Buffer.from(n<128?[tag,n]:n<256?[tag,0x81,n]:[tag,0x82,n>>8,n&255]),body]);
};
const oid=hex=>der(6,Buffer.from(hex,'hex')),named=cn=>der(0x30,der(0x31,der(0x30,oid('550403'),der(0x0c,cn))));
function certificate(subject,issuer,{publicKey},signer,extension) {
  const how=der(0x30,oid('2a8648ce3d040302'));
  const body=der(0x30,der(0xa0,der(2,[2])),der(2,[Date.now()%127+1]),how,named(issuer),der(0x30,der(0x17,'200101000000Z'),der(0x17,'491231000000Z')),
    named(subject),publicKey.export({type:'spki',format:'der'}),der(0xa3,der(0x30,extension)));
  const signed=der(0x30,body,how,der(3,[0],createSign('sha256').update(body).sign(signer.privateKey)));
  return `-----BEGIN CERTIFICATE-----\n${signed.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
}
const pair=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'}),company=pair(),own=pair();
const ca=certificate('Test company','Test company',company,company,der(0x30,oid('551d13'),der(1,[255]),der(4,der(0x30,der(1,[255])))));
const cert=certificate('localhost','Test company',own,company,der(0x30,oid('551d11'),der(4,der(0x30,der(0x82,'localhost')))));

const mail={messages:[],nextSeq:1},answer=JSON.stringify({jsonrpc:'2.0',id:1,result:{structuredContent:mail}});
async function served(t,make,how) {
  const server=make((q,r)=>{q.resume();how(r);});
  t.after(()=>{server.closeAllConnections();server.close();});
  await once(server.listen(0,'127.0.0.1'),'listening');
  process.env.MADANG_URL=(make===plain?'http':'https')+'://localhost:'+server.address().port+'/mcp';
}
const ask=()=>call('mail_read',{for:'pc'},{token:'x'}),why=p=>p.then(()=>assert.fail('answered'),e=>e),failure=()=>why(ask());
// The same from the Host, for its pages: a call of this PC and one of the owner PC to a tool.
async function shown() {
  const {origin}=new URL(process.env.MADANG_URL),{rootTool}=ownerRpc({signal:AbortSignal.timeout(20000)});
  return Promise.all([post(origin,'/device/v1/sync',{}),rootTool({origin,key:'x',active(){}},'mail_admin',{action:'key-list'})].map(async p=>told(await why(p))));
}

test('a certificate that only Windows trusts is trusted, and one that nobody does is named',async t=>{
  const known=tls.getCACertificates(),read=tls.getCACertificates;
  t.after(()=>tls.setDefaultCACertificates(known));
  let system=[];
  t.mock.method(tls,'getCACertificates',kind=>kind==='system'?system:read(kind));
  await served(t,how=>createServer({key:own.privateKey.export({type:'pkcs8',format:'pem'}),cert},how),r=>r.end(answer));
  const refused=await failure();
  assert.match(refused.message,/certificate.*company.*Windows/);
  assert(isTransient(refused),'whoever waits goes on');
  const {origin}=new URL(process.env.MADANG_URL),s={origin,hostId:'pc_1',token:'x',pending:Date.now()+60000};
  const pairing=pairings({signal:AbortSignal.timeout(20000),find:()=>s,config:()=>null,closed:()=>false});
  for(const e of [...await shown(),told(await why(pairing.confirm({origin,hostId:s.hostId})))]) {
    assert.equal(e.en,refused.message);
    assert.match(e.message,/인증서.*회사.*Windows/);
  }
  system=[ca];
  assert.deepEqual(await ask(),mail);
  // A server that asks this PC for one is another matter. So it ends the first step of TLS.
  const asks=tcp(socket=>socket.once('data',()=>socket.end(Buffer.from('15030300020274','hex'))));
  await once(asks.listen(0,'127.0.0.1'),'listening');
  t.after(()=>asks.close());
  process.env.MADANG_URL=`https://localhost:${asks.address().port}/mcp`;
  assert.match((await failure()).message,/cannot be reached \(ERR_SSL_\w*CERTIFICATE\w*\)/);
});

test('a proxy that wants a sign-in, a request sent on, a page and an answer cut off are told apart, and all pass',async t=>{
  const html='<html>Please sign in</html>',json={'content-type':'application/json'};
  for(const [how,said] of [
    [r=>r.writeHead(407,{'proxy-authenticate':'Basic realm="x"'}).end(html),/proxy.*sign-in \(407\)/],
    [r=>r.writeHead(302,{location:'/login'}).end(),/another address.*sign-in page/],
    [r=>r.writeHead(200,{'content-type':'text/html'}).end(html),/web page.*URL.*sign-in/],
    [r=>{r.writeHead(200,{...json,'content-length':500});r.write('{"a":');setTimeout(()=>r.destroy(),20);},/cut off/],
    [r=>r.writeHead(200,{...json,'content-encoding':'gzip'}).end('no gzip'),/cut off/],
    [r=>r.destroy(),/cannot be reached \(\w+\)/],
  ]) {
    await served(t,plain,how);
    const e=await failure();
    assert.match(e.message,said);
    assert(isTransient(e),e.message);
    // What fetch itself fails at has the same words in the pages. A page in place of the answer is for them no answer of the server.
    const [plainCall,tool]=await shown();
    if(/\(407\)|another address/.test(e.message))for(const page of [plainCall,tool])assert.deepEqual([page.en,page.kind],[e.message,'unreachable']);
    else if(/web page/.test(e.message))assert.match(plainCall.message,/확인할 수 없습니다.*로그인 페이지/);
  }
});

test('two addresses that refuse are no proxy, and a proxy set for this program is one',async t=>{
  const proxy=plain().on('connect',(q,socket)=>socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')),closed=plain();
  for(const server of [proxy,closed])await once(server.listen(0,'127.0.0.1'),'listening');
  t.after(()=>proxy.close());
  // localhost has two addresses. What fetch says then has a code and no words.
  process.env.MADANG_URL=`http://localhost:${closed.address().port}/mcp`;
  closed.close();
  assert.deepEqual((await shown()).map(e=>e?.message),[undefined,'마당 서버에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.']);
  t.after(setGlobalProxyFromEnv({https_proxy:'http://127.0.0.1:'+proxy.address().port}));
  process.env.MADANG_URL='https://madang.invalid/mcp';
  const e=await failure();
  assert.match(e.message,/proxy.*sign-in \(407\)/);
  assert(e.unsent,'it never came to the server');
  for(const page of await shown())assert.equal(page.en,e.message);
});
