import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result=await build({stdin:{resolveDir:import.meta.dirname,contents:`
  export {ADMIN_ACTIONS, WORK_WRITE_ACTIONS, ROOT_ONLY, ALL_JOBS, NEEDS_GRANTS} from '../src/mail/core';
  export {AdminInput} from '../src/mcp/contracts';`},bundle:true,write:false,format:'esm',
  plugins:[{name:'workers',setup(b){
    b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'workers',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const env = {}'}));
  }}]});
const {ADMIN_ACTIONS,WORK_WRITE_ACTIONS,ROOT_ONLY,ALL_JOBS,NEEDS_GRANTS,AdminInput}=
  await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

// The public enum and the exact access sets.
test('admin action order, lead access, global reads and grant lookups are unchanged',()=>{
  assert.deepEqual(AdminInput.shape.action.options,ADMIN_ACTIONS);
  assert.deepEqual(ADMIN_ACTIONS,[
    'work-summary', 'work-read', 'work-request', 'work-assign', 'work-answer', 'work-resume',
    'work-accept', 'work-withdraw', 'work-replace-submission', 'work-record-loss', 'audit', 'deliveries',
    'subscriptions', 'counters', 'archive-status', 'archive-export', 'archive-confirm', 'revoke-cloud',
    'revoke-dot', 'dot-role', 'dot-disconnect', 'room-register', 'room-list', 'room-close', 'room-update',
    'room-reopen', 'room-plan', 'room-archive-export', 'room-archive-confirm', 'key-issue', 'key-issue-unused', 'key-list',
    'key-revoke', 'key-rooms', 'label-release', 'subscription-extend', 'subscription-stop', 'lead-lease',
    'lead-block', 'lead-leases', 'lead-return', 'lead-transition', 'dot-worker-list',
    'dot-worker-spawn', 'dot-worker-send', 'dot-worker-check', 'dot-worker-retire', 'dot-worker-maintenance', 'dot-look',
  ]);
  assert.deepEqual(WORK_WRITE_ACTIONS,[
    'work-assign', 'work-answer', 'work-resume', 'work-accept', 'work-withdraw', 'work-replace-submission',
    'work-record-loss',
  ]);
  assert.deepEqual(ROOT_ONLY,new Set([
    'label-release', 'room-archive-confirm', 'archive-confirm', 'revoke-cloud', 'revoke-dot', 'dot-role',
    'dot-disconnect', 'subscription-extend', 'subscription-stop', 'lead-lease', 'lead-block', 'lead-leases',
    'lead-return', 'lead-transition', 'dot-worker-maintenance', 'dot-look', 'work-record-loss', 'room-plan',
  ]));
  assert.deepEqual(ALL_JOBS,new Set([
    'audit', 'archive-export', 'archive-status', 'deliveries', 'subscriptions', 'counters',
  ]));
  assert.deepEqual(NEEDS_GRANTS,new Set([
    'dot-role', 'dot-disconnect', 'dot-worker-spawn', 'dot-worker-send', 'dot-worker-check', 'work-assign', 'work-resume',
  ]));
});
