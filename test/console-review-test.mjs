import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readReview, reviewSummary } from '../console-review.mjs';

const snapshot='1'.repeat(64),planHash='2'.repeat(64);
function audit() {
  const check={checkId:'api',cases:1,verdict:'PASS'};
  const record={snapshot,round:0,phase:'READY',workers:{author:{keyId:'a'},reviewer:{keyId:'b'}},
    checks:[{...check,snapshot,round:0,evidence:[{pass:true,observation:'private'}]}],
    replies:{review0:{data:{snapshot,verdict:'PASS',findings:[{verdict:'PASS',quote:'private'}]}}},
    outbox:{review0:{receipt:{id:'m5'}}}};
  return {snapshot,planHash,round:0,state:'ACCEPTED',current:{phase:'ACCEPTED',round:0,snapshot},
    checks:[check],decisions:[{round:0,verdict:'ACCEPT',snapshot,record}]};
}

test('PC review exports only counters and hashes, including for a retried review',async()=>{
  const a=audit(), r=a.decisions[0].record;
  r.reviewAttempt=1;
  for (const item of [r.replies,r.outbox]) {
    item['review0-retry1']=item.review0;
    delete item.review0;
  }
  assert.deepEqual(await readReview(Readable.from([Buffer.from(JSON.stringify(a))])),
    {snapshot,planHash,round:0,checks:1,cases:1});
});

test('reject mismatched snapshots, incomplete checks and non-independent review',async()=>{
  for(const change of [
    a=>a.state='WORKING', a=>a.current.snapshot=planHash, a=>a.decisions.push(a.decisions[0]),
    (a,r)=>r.checks[0].snapshot=planHash, (a,r)=>r.checks[0].evidence[0].pass=false,
    (a,r)=>r.workers.reviewer.keyId='a', (a,r)=>r.replies.review0.data.snapshot=planHash,
    (a,r)=>r.replies.review0.data.verdict='FAIL', (a,r)=>r.reviewAttempt=1,
  ]) {
    const a=audit();
    change(a,a.decisions[0].record);
    assert.throws(()=>reviewSummary(a));
  }
  await assert.rejects(readReview(Readable.from([Buffer.from('private')])),/^Error: Expected a PC harness audit as JSON$/);
});
