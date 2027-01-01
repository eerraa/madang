// The server keeps an eight-digit PC pairing code approvable for 15 minutes,
// while the per-IP request throttle keeps its own five-minute window. Runs the
// real src/console-api/host.ts against node:sqlite with a controlled clock.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';

const dir=mkdtempSync(join(tmpdir(),'madang-pair-ttl-'));
test.after(()=>rmSync(dir,{recursive:true,force:true}));
const out=join(dir,'console-host.mjs');
const bundle=await build({stdin:{contents:"export {consoleHosts,pairProof,PAIR_CODE_TTL} from './src/console-api/host'; export {HOST_SCHEMA} from './src/storage/console-schema';",
  resolveDir:join(import.meta.dirname,'..')},bundle:true,
  write:false,platform:'neutral',format:'esm',mainFields:['module','main'],conditions:['workerd','worker'],logLevel:'silent'});
writeFileSync(out,bundle.outputFiles[0].text);
const {consoleHosts,HOST_SCHEMA,pairProof,PAIR_CODE_TTL}=await import(pathToFileURL(out));

function storage() {
  const db=new DatabaseSync(':memory:');
  const cursor=rows=>({toArray:()=>rows,[Symbol.iterator]:()=>rows[Symbol.iterator]()});
  return {exec(query,...args) {
    if (!args.length && query.split(';').filter(s=>s.trim()).length>1) {db.exec(query);return cursor([]);}
    return cursor(db.prepare(query).all(...args));
  }};
}
function setup(t) {
  let now=Date.UTC(2026,11,17,9);
  t.mock.method(Date,'now',()=>now);
  const sql=storage();
  sql.exec('CREATE TABLE console_rooms(device TEXT);');
  sql.exec(HOST_SCHEMA);
  const hosts=consoleHosts(sql,{reserve(){},audit(){}},[]);
  return {sql,hosts,start:now,advance:ms=>{now+=ms;}};
}
const input=(hostId,code)=>({hostId,name:'PC',hash:hostId.padEnd(64,'0').replace(/[^a-f0-9]/g,'a').slice(0,64),code});

test('a pairing code lasts 15 minutes and stays approvable past five', async t=>{
  assert.equal(PAIR_CODE_TTL,15*60*1000);
  const {sql,hosts,start,advance}=setup(t);
  const proof=await pairProof('laptop','03456789');
  assert.equal(hosts.pair(input('laptop','03456789'),proof,'192.0.2.1'),200);
  const [row]=sql.exec('SELECT expires FROM console_pair WHERE host_id=?','laptop').toArray();
  assert.equal(Number(row.expires),start+15*60000);
  // The per-IP throttle window stays five minutes.
  const [limit]=sql.exec('SELECT until FROM console_pair_limits WHERE ip=?','192.0.2.1').toArray();
  assert.equal(Number(limit.until),start+5*60000);
  advance(14*60000+59000);
  assert.equal(hosts.confirm('laptop',proof,'owner'),true);
  assert.equal(sql.exec('SELECT COUNT(*) n FROM console_hosts WHERE host_id=?','laptop').toArray()[0].n,1);
});

test('a pairing code can no longer be approved after 15 minutes', async t=>{
  const {sql,hosts,advance}=setup(t);
  const proof=await pairProof('tablet','01234567');
  assert.equal(hosts.pair(input('tablet','01234567'),proof,'192.0.2.2'),200);
  advance(15*60000);
  assert.equal(hosts.confirm('tablet',proof,'owner'),false);
  assert.equal(sql.exec('SELECT COUNT(*) n FROM console_hosts').toArray()[0].n,0);
});

test('the console states the 15-minute PC pairing code in Korean and English', async ()=>{
  const {read}=await import('./console-source.mjs');
  const html=read('index.html.txt'), fleet=read('fleet.js.txt');
  assert.ok(html.includes('data-en="The code on the PC works for 15 minutes only.'));
  assert.ok(html.includes('PC에 나온 코드는 15분 동안만 쓸 수 있습니다.'));
  assert.ok(fleet.includes('만료됐습니다(15분).') && fleet.includes('expired (15 minutes).'));
  assert.ok(!/(?<!1)5분 동안만|(?<!1)5 minutes only|\((?<!1)5분\)|\((?<!1)5 minutes\)/.test(html+fleet));
});
