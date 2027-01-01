// Disposable loopback Host and MCP endpoint, with the real CLI in a child process.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { mock as fake } from 'node:test';
import { promisify } from 'node:util';
import { dotWorkerCommand } from '../cli/dot-worker.mjs';
import { getIntent, getPreview, getRetireTarget, PREVIEW_FILE } from '../cli/dot-intents.mjs';

const CLI = join(import.meta.dirname, '..', 'madang.mjs');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const hex = (n) => randomBytes(n).toString('hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SID = 'dw' + '0123456789abcdef01234567';
const DOT_THREAD = '6b250b18-80b4-83ec-9492-f91d6cd350b1';
const CONNECTION = hex(32), REVISION = hex(32), OWNER = hex(32), CONTROL = randomBytes(32).toString('base64url').slice(0, 43);
const KEY_ID = hex(12), TOKEN = `mdg_${KEY_ID}_${hex(32)}`;
const THREAD_ID = 'synthetic-thread-lead';
const LEAD_SESSION = sha(`t3:${THREAD_ID}`);
const SUBJECT = sha(JSON.stringify(['madang-auto-lead-v1', OWNER, LEAD_SESSION]));
const BINDING = hex(32);
const SECRETS = [DOT_THREAD, CONNECTION, REVISION, TOKEN, CONTROL, KEY_ID, SUBJECT, BINDING];
// ---------- environment ----------

for (const k of Object.keys(process.env)) if (/^(MADANG_|ILSON_|T3CODE_|PASEO_|CODEX_THREAD_ID)/i.test(k)) delete process.env[k];
const root = mkdtempSync(join(tmpdir(), 'madang-workers-'));
const hostDir = join(root, 'host'), client = join(root, 'client');
mkdirSync(hostDir, { recursive: true });
mkdirSync(client, { recursive: true });
Object.assign(process.env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, DOTNET_CLI_HOME: root,
  DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false', MADANG_HOST_HOME: hostDir, MADANG_HOME: client });

const OP1 = '1f0e3a52-6c1e-4f7a-9d2b-3e4f5a6b7c8d', OP2 = '2f0e3a52-6c1e-4f7a-9d2b-3e4f5a6b7c8d';
const job = 'research/a';
const worker = (over = {}) => ({ id: SID, alias: 'astra3', dot: 'dot1', job, state: 'idle', attention: null,
  model: {}, effort: { requested: 'max' },
  dotThread: DOT_THREAD, connectionId: CONNECTION, roleRevision: REVISION, ...over });

// ---------- the loopback mock ----------

const mock = {
  broker: null,                       // (action, payload) => body | {status, body}
  lease: 200,                         // the Host's status for a lead key
  admin: null,                        // (args) => body | throws {rpc} | {status}
  page: null,                         // what mail_read answers instead of one message
  protocols: { dotWorkers: 4 },
  calls: [],
  intentsAtCall: [],
};
const reset = () => Object.assign(mock, { broker: null, lease: 200, admin: null, page: null, protocols: { dotWorkers: 4 }, calls: [], intentsAtCall: [] });

const server = createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  const reply = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.url === '/command/lead-lease' || req.url === '/command/dot-worker') {
    if (req.headers.authorization !== 'Bearer ' + CONTROL) return reply(403, { error: 'forbidden' });
    if (req.url === '/command/lead-lease' && body.priorKeyId) return reply(200, { error: 'binding_refused' });
    assert.equal(body.session, LEAD_SESSION);
    assert.equal(body.origin, ORIGIN);
    if (req.url === '/command/lead-lease') {
      return mock.lease !== 200 ? reply(mock.lease, {}) : reply(200, { subject: SUBJECT, origin: ORIGIN, kind: 'lead', rooms: [body.job], keyId: KEY_ID, label: 'auto_' + KEY_ID,
        token: TOKEN, expiresAt: new Date(Date.now() + 86400e3).toISOString() });
    }
    mock.calls.push({ kind: 'broker', action: body.action, payload: body.payload, priorKeyId: body.priorKeyId });
    if (body.payload?.request) mock.intentsAtCall.push(getIntent(client, ORIGIN, SUBJECT, body.payload.request));
    const out = mock.broker?.(body.action, body.payload) ?? { ok: false, error: 'unexpected' };
    return out.status ? reply(out.status, out.body ?? {}) : reply(200, out);
  }
  if (req.url === '/mcp') {
    const { name, arguments: args } = body.params;
    mock.calls.push({ kind: 'rpc', name, args, auth: req.headers.authorization });
    const ok = (data) => reply(200, { jsonrpc: '2.0', id: body.id, result: { structuredContent: data } });
    if (name === 'mail_status') {
      const now = new Date().toISOString();
      return ok({ now, keyId: KEY_ID, label: 'auto_' + KEY_ID, expiresAt: new Date(Date.now() + 86400e3).toISOString(),
        diagnosis: { job: args.job, covered: true, state: 'open', incomplete: false,
          outstanding: { instructions: 0, questions: 0, waiters: 0, workers: 0 } }, ...(mock.protocols && { protocols: mock.protocols }) });
    }
    if (name === 'mail_read') return ok(mock.page ?? { messages: [{ id: 'm' + (args.afterSeq + 1), body: 'Done.' }] });
    if (name === 'mail_admin' && ['dot-worker-send','dot-worker-spawn'].includes(args.action)) {
      mock.intentsAtCall.push(getIntent(client, ORIGIN, SUBJECT, args.request));
      const out = mock.admin?.(args) ?? { ok: false, error: 'unexpected' };
      if (out.status) return reply(out.status, {});
      if (out.refuse) return reply(200, { jsonrpc: '2.0', id: body.id, result: { isError: true, structuredContent: { error: out.refuse, ...(out.data && { data: out.data }) } } });
      return ok(out);
    }
    return reply(200, { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'unknown' } });
  }
  reply(404, {});
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;
const ORIGIN = `http://localhost:${PORT}`;
writeFileSync(join(hostDir, 'lead-trust.json'), JSON.stringify({ enabled: true, origin: ORIGIN, owner: OWNER }));
writeFileSync(join(hostDir, 'control.json'), JSON.stringify({ origin: `http://127.0.0.1:${PORT}`, control: CONTROL }));
writeFileSync(join(client, 'url'), ORIGIN + '/mcp');
test.after(() => { server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

const run = async (args, expected, extra = {}, secrets = SECRETS) => {
  const r = await promisify(execFile)(process.execPath, [CLI, ...args], {
    env: { ...process.env, T3CODE_THREAD_ID: THREAD_ID, ...extra }, windowsHide: true, timeout: 30000 }).catch((e) => e);
  const code = r.code ?? 0;
  for (const s of secrets) assert.ok(!r.stdout.includes(s) && !r.stderr.includes(s), `secret leaked by ${args.join(' ')}`);
  assert.doesNotMatch(r.stdout + r.stderr, /mdg_|"(?:dotThread|threadId|connectionId|roleRevision|keyId|token|subject|controller)": "|synthetic-thread-lead/);
  assert.equal(code, expected, `${args.join(' ')} -> ${r.stdout} ${r.stderr}`);
  return { out: r.stdout.trim() ? JSON.parse(r.stdout) : null, stderr: r.stderr, bytes:Buffer.byteLength(r.stdout) };
};
const brief = (text = 'Review the parser and report.\n', name = 'brief-' + hex(4) + '.md') => {
  const f = join(root, name);
  writeFileSync(f, text);
  return f;
};
const brokerCalls = (action) => mock.calls.filter((c) => c.kind === 'broker' && (!action || c.action === action));
const adminCalls = () => mock.calls.filter((c) => c.kind === 'rpc' && c.name === 'mail_admin');


const dot = async (args, code = 0, env) => (await run(['dot', ...args], code, env)).out;
const spawn = ['spawn','--job',job,'--dot','dot1'];
const single = [...spawn,'--effort','max'];
const preview = { preview:true, bindingHash:BINDING, note:TOKEN };
const ref = ['--job',job,'--worker','astra3'];
const list = (over={}) => ({ok:true,workers:[worker()],...over});
const PATH = '/root/review_63';

test('local validation and trusted Host policy',async()=>{
  reset();
  for(const args of [['--effort','high','--count','0'],['--effort','high','--count','9'],['--effort','bad'],
    ['--effort','high','--pool','high:1'],['--pool','high:1','--count','2'],
    ['--pool','max:1,max:1'],['--pool','sol:max:1,gpt-6.2-sol:max:1'],['--pool','bad:1'],['--pool','low:6,max:3'],
    ['--pool','low:01'],['--pool','low:1,'],['--pool','x:high:1'],['--pool','a:b:c:1'],['--model','gpt-5'],
    ['--effort','high','--count','2','--brief','two workers'],['--effort','high','--brief','x','--brief-file',brief()]])
    await dot([...spawn,...args],2);
  for(const args of [[...single,'--wait','301'],['send',...ref,'--brief-file',brief('a\0b')],
    ['send',...ref,'--brief-file',brief(Buffer.from([255]))],['send',...ref,'--brief-file',brief('a'.repeat(16385))],
    ['send',...ref,'--brief-file',brief(),'--answer','q1'],['check','--job',job,'--request','bad'],
    ['list','--state','asleep'],[...single,'--brief','a'.repeat(16385)],[...single,'--brief-file',brief('a\0b')]])
    await dot(args,2);
  const invalid=await dot(['retire','--job',job,'--all','--force'],2);
  assert.match(invalid.hint,/--force requires a single --worker <id>/);
  await dot(['list'],1,{MADANG_AGENT:'x'});
  await dot(['list'],1,{MADANG_URL:'https://other.invalid/mcp'});
  assert.equal(mock.calls.length,0);
});

test('6.3 models and persistent effort cannot be spawned',async()=>{
  reset();
  for(const args of [['--model','gpt-6.3-astra','--effort','high'],['--pool','gpt-6.3-astra:high:1'],
    ['--pool','6.3:high:1'],['--model','gpt-6.3-astra','--pool','high:1']]){
    const out=await dot([...spawn,...args],2);
    assert.equal(out.reason,'gpt-6.3-astra cannot be spawned; use gpt-6.2-astra or gpt-6.2-sol');
  }
  for(const args of [['--effort','persistent'],['--pool','sol:persistent:1'],['--pool','high:1,persistent:1']])
    assert.match((await dot([...spawn,...args],2)).reason,/persistent is not available for gpt-6\.2 models/);
  assert.equal(mock.calls.length,0);
});

test('list filters, needs no roots and redacts private fields',async()=>{
  reset();
  mock.broker=()=>list({operations:[{token:TOKEN,keyId:KEY_ID,controller:SUBJECT,senderBinding:CONNECTION,subject:SUBJECT,
    session_key:TOKEN,priorKeyId:KEY_ID,expectedBindingHash:BINDING,note:TOKEN}]});
  const result=await dot(['list',...ref,'--dot','dot1','--include-retired']);
  assert.equal(result.workers[0].requested,'max');
  assert.deepEqual(result.operations,[{note:'[redacted]'}]);
  assert.equal('roots' in result,false);
  mock.broker=()=>({ok:true,workers:[worker({path:PATH})],operations:[{opId:OP1,outcome:'done'}]});
  // A lead sees only its own workers and the owner's workers of the room; there is no all-controllers view.
  const n=mock.calls.length;
  assert.equal((await dot(['list','--job',job,'--all-controllers'],2)).error,'usage');
  assert.equal(mock.calls.length,n);
  assert.doesNotMatch(JSON.stringify((await dot(['list','--bogus'],2)).usage),/all-controllers/);
  const all=await dot(['list','--dot','dot1','--job',job,'--state','idle','--turns']);
  assert.equal(all.workers[0].path,undefined);
  assert.equal(all.operations[0].opId,OP1);
  mock.broker=()=>list({roots:[{id:'dr'+'a'.repeat(24),dot:'dot1'}]});
  assert.equal((await dot(['list','--full'])).roots.length,1);
  assert.deepEqual(brokerCalls().map(c=>c.payload),[
    {job,worker:'astra3',dot:'dot1',includeRetired:true,includeTurns:true},
    {job,dot:'dot1',state:'idle',includeRetired:false,includeTurns:true,includeDots:true},
    {includeRetired:false,includeTurns:false}]);
  assert.ok(brokerCalls().every(c=>c.action==='dot-worker-list'));
});

test('batch preview and apply use exact lease, saved binding, models and all worker IDs',async()=>{
  reset();
  const args=[...spawn,'--pool','max:1,sol:high:1,high:2'];
  const workers=[1,2,3,4].map(i=>worker({id:'dw'+String(i).repeat(24),state:'spawning'}));
  mock.admin=p=>p.apply?{workers}:preview;
  mock.broker=()=>list({workers:workers.map(w=>({...w,state:'idle'})).reverse()});
  const pv=await dot(args);
  assert.match(pv.request,UUID);
  assert.equal(pv.next,'apply');
  const saved=getPreview(client,ORIGIN,SUBJECT,pv.request);
  assert.equal(saved.bindingHash,BINDING);
  const result=await dot([...args,'--yes','--wait','1']);
  assert.equal(result.request,pv.request);
  assert.equal(result.next,'none');
  assert.deepEqual(result.workers.map(w=>w.state),Array(4).fill('idle'));
  const [a,b]=adminCalls();
  assert.equal(a.args.action,'dot-worker-spawn');
  assert.equal(a.args.apply,false);
  assert.deepEqual(a.args.workers,[{model:'gpt-6.2-astra',effort:'max',count:1},{model:'gpt-6.2-sol',effort:'high',count:1},
    {model:'gpt-6.2-astra',effort:'high',count:2}]);
  assert.equal(b.args.expectedBindingHash,BINDING);
  assert.equal(b.auth,'Bearer '+TOKEN);
  assert.ok(mock.intentsAtCall.every(i=>i.kind==='spawn'));
});

test('--model sets the default model, and the same workers spelled differently are the same request',async()=>{
  reset();
  mock.admin=p=>p.apply?{workers:[worker({id:'dw'+'1'.repeat(24)}),worker({id:'dw'+'2'.repeat(24)}),worker({id:'dw'+'3'.repeat(24)})]}:preview;
  const {request}=await dot([...spawn,'--model','gpt-6.2-sol','--pool','high:2,astra:medium:1']);
  await dot([...spawn,'--model','sol','--pool','gpt-6.2-sol:high:2,gpt-6.2-astra:medium:1','--yes','--request',request]);
  assert.deepEqual(adminCalls()[0].args.workers,[{model:'gpt-6.2-sol',effort:'high',count:2},{model:'gpt-6.2-astra',effort:'medium',count:1}]);
  assert.deepEqual(adminCalls()[1].args.workers,adminCalls()[0].args.workers);
  reset();
  mock.admin=()=>(preview);
  await dot([...spawn,'--effort','ultra','--count','8']);
  assert.deepEqual(adminCalls()[0].args.workers,[{model:'gpt-6.2-astra',effort:'ultra',count:8}]);
});

test('mixed pool results report partial and preserve individual worker states',async()=>{
  reset();
  const args=[...spawn,'--effort','high','--count','2'];
  const workers=[1,2].map(i=>worker({id:'dw'+String(i).repeat(24),state:'spawning'}));
  mock.admin=p=>p.apply?{workers}:preview;
  mock.broker=()=>list({workers:workers.map((w,i)=>({...w,state:i?'retired':'idle'}))});
  await dot(args);
  const out=await dot([...args,'--yes','--wait','1'],1);
  assert.equal(out.error,'partial');
  assert.equal(out.status,'partial');
  assert.equal(getIntent(client,ORIGIN,SUBJECT,out.request).state,'partial');
  assert.deepEqual(out.workers.map(w=>[w.id,w.state]),[[workers[0].id,'idle'],[workers[1].id,'retired']]);
});

test('missing, conflicting, drifted and unwritable previews fail closed',async()=>{
  reset();
  await dot([...single,'--yes','--request',randomUUID()],2);
  mock.admin=p=>p.apply?{refuse:'binding_drift'}:preview;
  const {request}=await dot(single);
  const apply=[...single,'--yes','--request',request];
  await dot([...spawn,'--effort','low','--yes','--request',request],2);
  assert.equal((await dot(apply,2)).next,'preview');
  const n=mock.calls.length;
  assert.equal((await dot(apply,2)).error,'binding_drift');
  assert.equal(mock.calls.length,n);
  const path=join(client,PREVIEW_FILE);
  rmSync(path);
  mkdirSync(path);
  try{await dot(single,1);}finally{rmSync(path,{recursive:true});}
});

test('spawn with an inline brief or a brief file waits for the task, even after spawning ends',async()=>{
  reset();
  for(const [flag,value] of [['--brief','one-shot'],['--brief-file',brief('one-shot')]]){
    reset();
    const args=[...single,'--model','gpt-6.2-sol',flag,value];
    mock.admin=p=>p.apply?{workers:[worker({state:'busy'})],operations:[{opId:OP1,outcome:'sent'}]}:preview;
    mock.broker=()=>list({operations:[{opId:OP1,outcome:'done',resultId:'m7'}]});
    const {request}=await dot(args);
    const result=await dot([...args,'--yes','--request',request,'--wait','1']);
    assert.equal(adminCalls()[1].args.brief,'one-shot');
    assert.deepEqual(adminCalls()[1].args.workers,[{model:'gpt-6.2-sol',effort:'max',count:1}]);
    assert.equal(result.workers[0].resultId,'m7');
    assert.equal(getIntent(client,ORIGIN,SUBJECT,request).resultId,'m7');
  }
});

test('a wait goes on to the new worker that takes a result over, also when the command is run again',async()=>{
  reset();
  const NEXT='dw'+'fe'.repeat(12),first={opId:OP1,kind:'spawn',workerId:SID,taskId:'m2',outcome:'done',resultId:'m7',takenOverBy:{task:'m9',worker:NEXT}};
  const original=worker({state:'idle',checkedBy:first.takenOverBy}),args=[...single,'--brief','one-shot'];
  let last={opId:OP2,kind:'spawn',workerId:NEXT,taskId:'m9',outcome:'sent',resultId:null,takesOver:'m2'};
  mock.admin=p=>p.apply?{workers:[worker({state:'busy'})],operations:[{...first,outcome:'sent',resultId:null,takenOverBy:undefined}]}:preview;
  mock.broker=(action,p)=>p.worker===NEXT?list({workers:[worker({id:NEXT,state:last.outcome==='done'?'idle':'busy'})],operations:[last]}):list({workers:[original],operations:[first]});
  const {request}=await dot(args),wait=[...args,'--yes','--request',request,'--wait'];
  // The first result alone does not end it.
  const early=await dot([...wait,'2']);
  assert.deepEqual([early.next,early.workers[0].id,early.workers[0].task],['wait',SID,'m9']);
  last={...last,outcome:'done',resultId:'m12'};
  mock.admin=()=>({workers:[original],operations:[first]});
  const end=await dot([...wait,'5']);
  assert.deepEqual([end.next,end.workers[0].id,end.workers[0].task,end.workers[0].resultId],['none',SID,'m9','m12']);
  // What was asked for stays the first worker's: a repeated command names it again.
  const saved=getIntent(client,ORIGIN,SUBJECT,request);
  assert.deepEqual([saved.workerId,saved.taskId],[SID,'m2']);
});

test('a checker that was refused after it had begun leaves the wait uncertain',async()=>{
  reset();
  const NEXT='dw'+'fe'.repeat(12),by={task:'m9',worker:NEXT},first={opId:OP1,kind:'spawn',workerId:SID,taskId:'m2',outcome:'done',resultId:'m7',takenOverBy:by};
  mock.admin=p=>p.apply?{workers:[worker({state:'busy'})],operations:[{...first,outcome:'sent',resultId:null,takenOverBy:undefined}]}:preview;
  mock.broker=(action,p)=>p.worker===NEXT?list({workers:[worker({id:NEXT,state:'busy',attention:'uncertain'})],operations:[{opId:OP2,kind:'spawn',workerId:NEXT,taskId:'m9',outcome:'rejected',resultId:null,takesOver:'m2'}]})
    :list({workers:[worker({state:'idle',checkedBy:by})],operations:[first]});
  const args=[...single,'--brief','one-shot'],{request}=await dot(args);
  assert.equal((await dot([...args,'--yes','--request',request,'--wait','5'],4)).next,'check');
});

test('a wait follows the result through every new worker, and comes back to the last one that counts when a new one never starts',async()=>{
  const ids=[SID,...['fe','fd'].map(x=>'dw'+x.repeat(12))],ops=[OP1,OP2,'3f0e3a52-6c1e-4f7a-9d2b-3e4f5a6b7c8d'];
  for(const starts of [true,false]){
    reset();
    // m2, m4 and m6 are the tasks, m3, m5 and m7 the reports. The third worker starts or it does not.
    let refused=false;
    const turn=n=>({opId:ops[n],kind:'spawn',workerId:ids[n],taskId:'m'+(2*n+2),outcome:n===2&&!starts?'failed':'done',resultId:n===2&&!starts?null:'m'+(2*n+3),
      ...(n&&{takesOver:'m'+2*n}),...((n===0||n===1&&!refused)&&{takenOverBy:{task:'m'+(2*n+4),worker:ids[n+1]}})});
    const at=n=>worker({id:ids[n],state:n===0?'idle':'retired'});
    mock.admin=p=>p.apply?{workers:[worker({state:'busy'})],operations:[{...turn(0),outcome:'sent',resultId:null,takenOverBy:undefined}]}:preview;
    mock.broker=(action,p)=>{
      const n=ids.indexOf(p.worker),out=list({workers:[at(n)],operations:[turn(n)]});
      if(n===2&&!starts)refused=true;
      return out;
    };
    const args=[...single,'--brief','one-shot'],{request}=await dot(args),end=await dot([...args,'--yes','--request',request,'--wait','30']);
    assert.deepEqual([end.next,end.workers[0].id,end.workers[0].task,end.workers[0].resultId],['none',...(starts?[SID,'m6','m7']:[SID,'m4','m5'])]);
  }
});

test('list and check say in words that a busy worker has been silent on its task, and nothing else changes',async()=>{
  reset();
  const ago=minutes=>new Date(Date.now()-minutes*60000-5000).toISOString();
  const busy=(over={})=>worker({state:'busy',...over}),silent=(minutes,over)=>busy({taskHeardAt:ago(minutes),quietMinutes:minutes,...over});
  const listed=async w=>{mock.broker=()=>list({workers:[w]});return dot(['list','--job',job]);};
  const at=ago(47),clock=new Date(at).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
  const said=await listed(silent(47,{taskHeardAt:at}));
  const [withHelp]=(await listed(busy({helpers:{at,agents:[{name:'read',status:'completed'},{name:'test',status:'running'}]},
    others:{at,of:[{alias:'ultra-1',worker:SID,running:1}],elsewhere:2,ended:1,outside:1}}))).workers;
  assert.match(withHelp.helperSummary,/2 helpers, 1 running/);
  assert.match(withHelp.seatSummary,/ultra-1 helpers 1, helpers elsewhere 2, ended workers 1, outside Madang 1/);
  assert.match((await listed(busy({others:{}}))).workers[0].seatSummary,/may be using seats/);
  assert.equal(said.workers[0].quiet,`No word on this task since ${clock} (47 minutes ago). It may still be at work. `+
    'dot check asks the Dot: a turn that has ended then shows as stopped. dot retire --force ends the assignment.');
  assert.deepEqual([said.workers[0].state,said.workers[0].attention,said.workers[0].taskHeardAt,said.next],['busy',undefined,at,'none']);
  assert.match((await listed(silent(200))).workers[0].quiet,/\(3 hours ago\)/);
  assert.ok((await listed(silent(30))).workers[0].quiet);
  // The server's clock says for how long. This PC is twenty minutes behind it, then ahead.
  assert.match((await listed(silent(30,{taskHeardAt:ago(10)}))).workers[0].quiet,/\(30 minutes ago\)/);
  assert.equal((await listed(silent(10,{taskHeardAt:ago(30)}))).workers[0].quiet,undefined);
  // A healthy pause, one never heard from, one that waits for the lead and one without a task say nothing.
  const ended=(await listed(silent(90,{stoppedAt:ago(5)}))).workers[0];
  assert.match(ended.stopped,/its turn has ended, but no DONE came/);
  assert.equal(ended.quiet,undefined);
  const dead=(await listed(silent(4,{stoppedAt:ago(1),neverStarted:true,stopReason:'The model is not supported.'}))).workers[0];
  assert.match(dead.stopped,/before it opened the task/);
  assert.equal(dead.stopReason,'The model is not supported.');
  for(const w of [silent(29),busy(),silent(90,{attention:'question'}),silent(90,{state:'idle'}),busy({taskHeardAt:'odd'})])
    assert.equal('quiet' in (await listed(w)).workers[0],false);
  mock.broker=action=>action==='dot-worker-list'?list():{ok:true,workers:[silent(47,{runtimeStatus:'unknown'})],operations:[{outcome:'done'}]};
  const checked=await dot(['check',...ref]);
  assert.match(checked.workers[0].quiet,/^No word on this task since /);
  assert.equal(checked.workers.length,1);
  assert.equal(adminCalls().length,0);
});

test('answers and additions keep the original worker even when received by its checker',async()=>{
  reset();
  const next='dw'+'ef'.repeat(12),author=worker({checkedBy:{worker:next,task:'m3'},activeOpId:OP1});
  const checker=worker({id:next,alias:'review',state:'busy',checks:{worker:SID,alias:author.alias}});
  mock.broker=()=>list({workers:[author]});
  mock.admin=p=>p.addition?{workers:[checker],addedId:'m7',taskId:'m3'}:
    {workers:[checker],operations:[{opId:OP2,workerId:next,taskId:'m3',outcome:'queued',takesOver:'m2'}]};
  for(const options of [['--answer','m5'],['--add']]){
    const result=await dot(['send',...ref,'--brief-file',brief('Yes.'),...options]);
    assert.deepEqual([result.workers[0].id,result.workers[0].alias],[SID,author.alias]);
  }
});

test('send pins the alias, answers match opId despite shared task, question and timeout are distinct',async()=>{
  reset();
  const args=['send',...ref,'--brief-file',brief('answer')];
  const op={opId:OP2,taskId:'m2',controlId:'m8',outcome:'queued'};
  mock.admin=()=>({workers:[worker({state:'busy',activeOpId:OP2})],operations:[op]});
  mock.broker=(_,p)=>!p.includeTurns?list():list({workers:[worker({state:'busy',activeOpId:OP2,
    attention:'question',attentionMessageId:'m9'})],operations:[{...op,opId:OP1,outcome:'done'},op]});
  const q=await dot([...args,'--wait','1'],1);
  assert.equal(q.next,'answer');
  assert.equal(q.answerTo,'m9');
  assert.equal(q.workers[0].outcome,'queued');
  mock.broker=(_,p)=>!p.includeTurns?list():list({operations:[{...op,opId:OP1,outcome:'failed'},{...op,outcome:'done'}]});
  assert.equal((await dot([...args,'--answer','m9','--wait','1'])).next,'none');
  const answer=adminCalls()[1].args;
  assert.equal(answer.worker,SID);
  assert.equal(answer.answerTo,'m9');
  assert.equal(answer.body,'answer');
  mock.broker=()=>list({workers:[worker({state:'busy',activeOpId:OP2})],operations:[{...op,opId:OP1,outcome:'done'}]});
  assert.equal((await dot([...args,'--wait','1'])).next,'wait');
  assert.equal(mock.intentsAtCall[0].workerId,SID);
});

test('refusal, transport uncertainty and check',async()=>{
  reset();
  mock.admin=()=>({refuse:'dot_not_single'});
  assert.equal((await dot(single,1)).error,'dot_not_single');
  mock.admin=()=>({refuse:'dot_role_incompatible'});
  assert.match((await dot(single,1)).hint,/Use this Dot/);
  mock.broker=()=>list();
  mock.admin=()=>({status:503});
  assert.equal((await dot(['send',...ref,'--brief-file',brief()],4)).next,'check');
  let checks=0;
  mock.broker=action=>action==='dot-worker-list'?list():{ok:true,operations:[{outcome:++checks===1?'queued':'done'}]};
  assert.equal((await dot(['check',...ref,'--wait','2'])).next,'none');
  const calls=brokerCalls('dot-worker-check');
  assert.equal(calls[0].payload.worker,SID);
  assert.deepEqual(calls[0].payload,calls[1].payload);
  mock.broker=()=>({ok:true,operations:[{outcome:'uncertain'}]});
  assert.equal((await dot(['check','--job',job],4)).next,'check');
});

test('a server that refuses requests for a while is told as that, not as a lead without access',async()=>{
  reset();
  const busy=async(args,run=dot)=>{const r=await run(args,1);assert.deepEqual([r.error,/nothing was done[^]*in a few minutes/.test(r.hint)],['server_busy',true],args[0]);};
  mock.broker=mock.admin=()=>({status:429});
  for(const args of [['list','--job',job],['retire',...ref],['send',...ref,'--brief-file',brief()],single])await busy(args);
  mock.lease=429;
  await busy(single);
  await busy(['doctor','--job',job],async(args,code)=>(await run(args,code)).out);
  // Once the task is accepted, only its end is unknown.
  reset();
  let looks=0;
  mock.broker=()=>looks++?{status:429}:list();
  mock.admin=()=>({workers:[worker({state:'busy'})],operations:[{opId:OP1,outcome:'sent',workerId:SID,taskId:'m2'}]});
  const sent=await dot(['send',...ref,'--brief-file',brief(),'--wait','2'],4);
  assert.deepEqual([sent.error,sent.next,sent.hint],['outcome_unknown','check',undefined]);
  assert.equal(getIntent(client,ORIGIN,SUBJECT,sent.request).state,'uncertain');
});

test('what keeps a session from leading says what to do next',async()=>{
  reset();
  const told=async(args,env)=>{const {out}=await run(args,1,env);return [out.error,out.hint??''];};
  const doctor=['doctor','--job',job],look=['dot','list','--job',job],outside={T3CODE_THREAD_ID:undefined};
  // A session with a key of its own, or with what is left of one.
  const save=(dir,file,data)=>{mkdirSync(join(client,dir),{recursive:true});writeFileSync(join(client,dir,file+'.json'),JSON.stringify(data));};
  const keyed=(id,keyId,over)=>{
    save('bindings',sha('t3:'+id),{host:'t3',id,keyId});
    if(over)save('keys',keyId,{keyId,kind:'agent',label:id,rooms:[job],sessions:[],token:`mdg_${keyId}_${hex(32)}`,expiresAt:'2999-01-01T00:00:00.000Z',...over});
    return {T3CODE_THREAD_ID:id};
  };
  const ended=keyed('ended','ended0001',{expiresAt:'2001-01-01T00:00:00.000Z'}),gone=keyed('gone','gone00001'),damaged=keyed('damaged','damaged01',{token:''}),
    agent=keyed('agent','agent0001',{}),manual=keyed('manual',KEY_ID,{kind:'lead',label:'auto_'+KEY_ID,token:TOKEN});
  mock.lease=403;
  mock.broker=()=>({status:403});
  for(const [args,env,error,hint] of [
    [doctor,outside,'not_enrolled',/T3 Code, Paseo or Codex/],[look,outside,'binding_required',/T3 Code, Paseo or Codex/],
    [doctor,ended,'expired',/new one/],[look,ended,'expired',/new one/],
    [doctor,{},'lead_unavailable',/Madang app/],[look,{},'lead_unavailable',/Madang app/],
    [doctor,gone,'missing_key',/new one/],[doctor,damaged,'invalid_binding',/enroll this session again/],
    [doctor,agent,'lead_required',/A worker asks its lead/],[['dot',...single],manual,'lead_required',/asks the owner to end that key/],
  ]){
    const [code,text]=await told(args,env);
    assert.equal(code,error);
    assert.match(text,hint,args[0]+' '+error);
    assert.doesNotMatch(text,/root/,'the key of the owner is no way out');
  }
});

test('a plan that is not UTF-8 is not saved',async()=>{
  reset();
  const plan=['room','plan','--revision','1','--body-file'];
  assert.match((await run([...plan,brief(Buffer.from([0xc7,0xd1,0xb1,0xdb]))],1)).stderr,/--body-file must be UTF-8 text/);
  assert.equal(brokerCalls().length,0);
  mock.broker=()=>({ok:true,revision:2});
  await run([...plan,brief('\uFEFF목표: 파서')],0);
  assert.equal(brokerCalls('room-plan')[0].payload.body,'목표: 파서');
});

test('retire retries the original force fence',async()=>{
  reset();
  const retire=async(args,code=0)=>{
    return dot(['retire',...args],code);
  };
  await retire([...ref,'--all'],2);
  mock.broker=action=>action==='dot-worker-list'?list({workers:[worker({state:'busy',activeOpId:OP1})]}):{status:503};
  const args=[...ref,'--force','--request',randomUUID()];
  const {request}=await retire(args,4);
  assert.equal(getRetireTarget(client,ORIGIN,SUBJECT,request).expectedOpId,OP1);
  mock.broker=action=>action==='dot-worker-list'?list():{ok:true};
  await retire(args);
  assert.equal(brokerCalls('dot-worker-list').length,1);
  for(const call of brokerCalls('dot-worker-retire'))
    assert.deepEqual(call.payload,{job,request,worker:SID,force:true,expectedState:'busy',expectedOpId:OP1});
  await retire(ref);
  await retire(['--job',job,'--all']);
  assert.equal(brokerCalls().at(-1).payload.all,true);
  mock.broker=action=>action==='dot-worker-list'?list():{ok:false,error:'worker_busy'};
  assert.match((await retire(ref,1)).hint,/--force: ask the owner first/);
  mock.admin=()=>({refuse:'worker_busy'});
  assert.match((await dot(['send',...ref,'--brief-file',brief(),'--scope','parser review'],1)).hint,/--add/);
  assert.equal((await retire([...ref,'--force'],1)).hint,undefined);
});

test('lost send retries keep the original worker and cannot reuse a changed brief',async()=>{
  reset();
  const file=brief('original');
  const send=['send',...ref,'--brief-file',file];
  mock.broker=()=>list();
  mock.admin=()=>({status:502});
  const lost=await dot(send,4);
  assert.deepEqual([lost.ok,lost.error,lost.next],[false,'outcome_unknown','check']);assert.match(lost.request,UUID);
  const args=[...send,'--request',lost.request,'--full'];
  mock.broker=()=>list({workers:[worker({id:'dw'+'a'.repeat(24)})]});
  mock.admin=()=>({operations:[{opId:OP1,outcome:'done'}],workers:[worker()]});
  assert.equal((await dot(args)).next,'none');
  assert.deepEqual(adminCalls()[0].args,adminCalls()[1].args);
  assert.equal(brokerCalls().length,1);
  writeFileSync(file,'changed');
  const changed=await dot(args,2);
  assert.equal(changed.error,'request_conflict');
  assert.match(changed.hint,/leave out --request for the new one/);
  assert.equal(adminCalls().length,2);
});

test('blocked, uncertain and failed replies keep distinct terminal outcomes',async()=>{
  reset();
  mock.broker=()=>list();
  for(const [state,exit,next] of [['blocked',1,'answer'],['uncertain',4,'check'],['failed',1,undefined]]){
    mock.admin=()=>({workers:[worker({state:'busy',activeOpId:OP1,attention:state==='blocked'?state:null})],operations:[{opId:OP1,outcome:state==='blocked'?'sent':state}]});
    const out=await dot(['send',...ref,'--brief-file',brief()],exit);
    assert.equal(out.next,next);
    assert.equal(getIntent(client,ORIGIN,SUBJECT,out.request).state,state);
  }
});

test('job check with no live workers reports worker_not_found',async()=>{
  reset();
  mock.broker=()=>({ok:false,error:'worker_not_found'});
  const none=await dot(['check','--job',job],1);
  assert.equal(none.error,'worker_not_found');
  assert.match(none.hint,/dot list --job <job>.*--include-retired/);
  assert.equal(brokerCalls()[0].action,'dot-worker-check');
});

test('retire --wait reads back the retired state',async()=>{
  reset();
  let reads=0;
  const held=worker({path:PATH});
  mock.broker=action=>action==='dot-worker-list'?list({workers:[reads++<2?held:{...held,state:'retired'}]}):{ok:true,workers:[held]};
  const out=await dot(['retire',...ref,'--wait','3']);
  assert.equal(out.next,'none');
  assert.equal(out.workers[0].state,'retired');
  assert.deepEqual(brokerCalls().map(c=>c.action),['dot-worker-list','dot-worker-retire','dot-worker-list','dot-worker-list']);
  assert.deepEqual(brokerCalls()[1].payload,{job,worker:SID,request:out.request});
  assert.deepEqual(brokerCalls()[2].payload,{job,worker:SID,includeRetired:true,includeTurns:false});
  reset();
  mock.broker=action=>action==='dot-worker-list'?list():{ok:true,workers:[{...worker(),state:'retired'}]};
  assert.equal((await dot(['retire',...ref,'--wait','3'])).next,'none');
  assert.equal(brokerCalls().length,2,'an already retired reply needs no read back');
  reset();
  mock.broker=action=>action==='dot-worker-list'?list():{ok:true};
  assert.equal((await dot(['retire',...ref,'--wait','1'])).next,'wait');
  await dot(['retire','--job',job,'--all','--wait','301'],2);
});

test('a worker ID never resolves by alias',async()=>{
  reset();
  // A legacy row whose alias equals the requested ID is not the worker with that ID.
  mock.broker=()=>list({workers:[worker({id:'dw'+'a'.repeat(24),alias:SID})]});
  const gone=await dot(['send','--job',job,'--worker',SID,'--brief-file',brief()],1);
  assert.equal(gone.error,'worker_not_found');
  assert.match(gone.hint,/dot list --job <job>.*--include-retired/);
  assert.deepEqual(brokerCalls('dot-worker-list')[0].payload,{job,worker:SID,includeRetired:true,includeTurns:false});
  assert.equal(adminCalls().length,0);
});

test('send takes the room lease before it resolves the worker',async()=>{
  reset();
  mock.broker=()=>list();
  mock.admin=()=>({workers:[worker({state:'busy',activeOpId:OP1})],operations:[{opId:OP1,outcome:'queued'}]});
  assert.equal((await dot(['send',...ref,'--brief-file',brief()])).next,'wait');
  const status=mock.calls.findIndex(c=>c.kind==='rpc'&&c.name==='mail_status');
  const resolve=mock.calls.findIndex(c=>c.kind==='broker'&&c.action==='dot-worker-list');
  assert(status>=0&&resolve>status,'the lease is checked before the worker is resolved');
});

test('--scope prefixes exactly one header line on spawn and first send, and is refused otherwise',async()=>{
  reset();
  const H='MADANG-SCOPE-V1: ';
  // spawn with an inline brief or a brief file: the trimmed scope and one LF go before the unchanged brief.
  for(const [flag,value] of [['--brief','one-shot'],['--brief-file',brief('\uFEFFone-shot')]]){
    reset();
    const args=[...single,flag,value,'--scope','  parser review  '];
    mock.admin=p=>p.apply?{workers:[worker({state:'busy'})],operations:[{opId:OP1,outcome:'sent'}]}:preview;
    mock.broker=()=>list({operations:[{opId:OP1,outcome:'done',resultId:'m7'}]});
    const {request}=await dot(args);
    await dot([...args,'--yes','--request',request,'--wait','1']);
    assert.equal(adminCalls()[0].args.brief,H+'parser review\none-shot');
    assert.equal(adminCalls()[1].args.brief,H+'parser review\none-shot');
  }
  // send: first delivery only, 512 UTF-8 bytes is the limit.
  reset();
  mock.broker=()=>list();
  mock.admin=()=>({workers:[worker({state:'busy',activeOpId:OP1})],operations:[{opId:OP1,outcome:'queued'}]});
  const wide='가'.repeat(170)+'ab';
  assert.equal(Buffer.byteLength(wide),512);
  assert.equal((await dot(['send',...ref,'--brief-file',brief('body\n'),'--scope',wide])).next,'wait');
  assert.equal(adminCalls()[0].args.body,H+wide+'\nbody\n');
  // Without --scope the brief and body are sent unchanged.
  reset();
  mock.broker=()=>list();
  mock.admin=()=>({workers:[worker({state:'busy',activeOpId:OP1})],operations:[{opId:OP1,outcome:'queued'}]});
  await dot(['send',...ref,'--brief-file',brief('plain')]);
  assert.equal(adminCalls()[0].args.body,'plain');
  // Local refusals happen before any request.
  reset();
  const near=brief('a'.repeat(16384-H.length-1));
  for(const [args,error] of [
    [[...single,'--scope','x'],'usage'],
    [['send',...ref,'--brief-file',brief(),'--answer','m9','--scope','x'],'usage'],
    [[...single,'--brief','b','--scope','a\nb'],'invalid_scope'],
    [[...single,'--brief','b','--scope','a\rb'],'invalid_scope'],
    [[...single,'--brief','b','--scope','a\u2028b'],'invalid_scope'],
    [[...single,'--brief','b','--scope','a\u2029b'],'invalid_scope'],
    [[...single,'--brief','b','--scope','a\tb'],'invalid_scope'],
    [[...single,'--brief','b','--scope','a\x7fb'],'invalid_scope'],
    [[...single,'--brief','b','--scope','a\x85b'],'invalid_scope'],
    [[...single,'--brief','b','--scope','x\n'],'invalid_scope'],
    [[...single,'--brief','b','--scope','   '],'usage'],
    [[...single,'--brief','b','--scope','가'.repeat(171)],'invalid_scope'],
    [['send',...ref,'--brief-file',brief('a'.repeat(513)),'--scope','a'.repeat(513)],'invalid_scope'],
    [[...single,'--output-file',brief('{}')],'usage'],
    [[...single,'--name','Parser'],'usage'],
    [[...single,'--name','parser','--count','1'],'usage'],
    [['spawn','--dot','dot1','--job',job,'--pool','max:1','--name','parser'],'usage'],
    [[...single,'--brief','b','--output-file',brief('{')],'invalid_output'],
    [['send',...ref,'--brief',brief('b')],'usage'],
    [['send',...ref,'--brief-file',brief('b'),'--answer','m5','--output-file',brief('{}')],'usage'],
    [['send',...ref,'--brief-file',brief('b'),'--add','--output-file',brief('{}')],'usage'],
    [[...single,'--brief','MADANG-SCOPE-V1: other\nbody','--scope','x'],'invalid_brief'],
    [['send',...ref,'--brief-file',brief('\uFEFF  madang-scope-v1: other\nbody'),'--scope','x'],'invalid_brief'],
    [['send',...ref,'--brief-file',near,'--scope','x'],'invalid_brief'],
    [[...single,'--brief-file',near,'--scope','x'],'invalid_brief'],
  ]) assert.equal((await dot(args,2)).error,error,args.join(' '));
  assert.equal(mock.calls.length,0);
  // What a lead says a task is for: Madang writes the line, with the tools and the behaviour.
  reset();
  mock.broker=()=>list();
  mock.admin=()=>({workers:[worker({state:'busy',activeOpId:OP1})],operations:[{opId:OP1,outcome:'queued'}]});
  const what=['--purpose',' Fix the parser at blank lines. ','--material','parser.mjs and its test'];
  await dot(['send',...ref,'--brief-file',brief('body'),...what,'--needs','edit']);
  assert.equal(adminCalls()[0].args.body,H+'Purpose: Fix the parser at blank lines. Material: parser.mjs and its test. Tools: file read, '+
    'edits and local checks in the whole project, also reading other paths the task names, and Ilson\'s skills and MCP tools with their files. Change all that the purpose needs, also beyond the material, and nothing else. Report in Madang, then end.\nbody');
  reset();
  mock.admin=()=>(preview);
  await dot([...single,'--brief','b',...what,'--needs','read']);
  assert.match(adminCalls()[0].args.brief,/^MADANG-SCOPE-V1: Purpose: .*No edits, no commands\.\nb$/);
  reset();
  for(const [args,error] of [
    [what,'usage'],[[...what,'--needs','write'],'usage'],[['--needs','edit'],'usage'],[[...what,'--needs','edit','--scope','x'],'usage'],
    [['--purpose','.','--material','a','--needs','read'],'usage'],[['--purpose','a\nb','--material','a','--needs','read'],'invalid_scope'],
    [['--purpose','가'.repeat(120),'--material','a','--needs','edit'],'invalid_scope'],
  ]) assert.equal((await dot([...single,'--brief','b',...args],2)).error,error,args.join(' '));
  assert.equal((await dot([...single,...what,'--needs','edit'],2)).error,'usage');
  assert.equal((await dot(['send',...ref,'--brief-file',brief(),'--answer','m9',...what,'--needs','edit'],2)).error,'usage');
  assert.equal(mock.calls.length,0);
  // A brief exactly at the limit with its header is still accepted.
  reset();
  mock.broker=()=>list();
  mock.admin=()=>({workers:[worker({state:'busy',activeOpId:OP1})],operations:[{opId:OP1,outcome:'queued'}]});
  const fit='a'.repeat(16384-H.length-2);
  await dot(['send',...ref,'--brief-file',brief(fit),'--scope','x']);
  assert.equal(Buffer.byteLength(adminCalls()[0].args.body),16384);
});

const taskOp = (over = {}) => ({ opId: OP1, kind: 'spawn', workerId: SID, taskId: 'm2', outcome: 'queued', ...over });
const lastAdmin = () => adminCalls().at(-1).args;

test('spawn with a brief, its question and the answer to it',async()=>{
  reset();
  const args=[...single,'--brief','Check summary','--scope','summary only'];
  mock.admin=p=>p.apply?{workers:[worker({state:'busy'})],operations:[taskOp({request:p.request})]}:preview;
  const pv=await dot(args);
  mock.broker=()=>list({workers:[worker({state:'busy',activeOpId:OP1,attention:'question',attentionMessageId:'m9'})],operations:[taskOp({outcome:'sent'})]});
  const asked=await dot([...args,'--yes','--request',pv.request,'--wait','2'],1);
  assert.deepEqual([asked.error,asked.answerTo],['question','m9']);
  assert.equal(lastAdmin().expectedBindingHash,BINDING);
  const answer=taskOp({opId:OP2,kind:'answer'});
  mock.admin=()=>({workers:[worker({state:'busy',activeOpId:OP2})],operations:[answer]});
  mock.broker=(_,p)=>!p.includeTurns?list():list({operations:[taskOp({outcome:'sent'}),{...answer,outcome:'done',resultId:'m12'}]});
  const sent=await dot(['send',...ref,'--brief-file',brief('Yes.'),'--answer','m9','--wait','2']);
  assert.deepEqual([sent.next,sent.workers[0].resultId],['none','m12']);
});

test('a request that may already be applied keeps its preview, and is repeated with --yes',async()=>{
  reset();
  mock.admin=p=>p.apply?{status:503}:preview;
  const {request}=await dot(single),apply=[...single,'--yes','--request',request];
  await dot(apply,4);
  const sent=lastAdmin();
  assert.equal(mock.intentsAtCall.at(-1).state,'applying','a run that is cut off counts as sent too');
  const again=await dot([...single,'--request',request],2);
  assert.equal(again.error,'request_conflict');
  assert.match(again.hint,/Repeat it with --yes/);
  assert.equal(adminCalls().length,2);
  mock.admin=()=>({workers:[worker()],operations:[taskOp({outcome:'done'})]});
  assert.equal((await dot(apply)).next,'none');
  assert.deepEqual(lastAdmin(),sent);
  // A refused apply did nothing, and neither did a preview without an answer: both can be previewed again.
  reset();
  mock.admin=p=>p.apply?{refuse:'dot_not_single'}:preview;
  const second=(await dot(single)).request;
  await dot([...single,'--yes','--request',second],1);
  await dot([...single,'--request',second]);
  mock.admin=()=>({status:503});
  await dot([...single,'--request',second],4);
  mock.admin=()=>preview;
  assert.equal((await dot([...single,'--request',second])).next,'apply');
  // What was previewed is what starts. Anything else is previewed first.
  const calls=adminCalls().length,other=await dot([...spawn,'--effort','low','--yes','--request',second],2);
  assert.equal(other.error,'request_conflict');
  assert.match(other.hint,/leave out --request and --yes to preview/);
  assert.equal(adminCalls().length,calls);
});

test('--name gives the one new worker its name',async()=>{
  reset();
  mock.admin=()=>preview;await dot([...single,'--name','parser']);
  assert.deepEqual(mock.calls.find(c=>c.args?.action==='dot-worker-spawn').args.workers,[{model:'gpt-6.2-astra',effort:'max',count:1,name:'parser'}]);
  mock.admin=()=>({refuse:'worker_name_taken'});
  assert.match((await dot([...single,'--name','parser2'],1)).hint,/has that name/);
});

test('--output-file ends the task with the shape of its result, and a schema the server refuses is named',async()=>{
  reset();
  const schema='{\n  "type": "object",\n  "properties": {"ok": {"type": "boolean"}}\n}\n',args=[...single,'--brief','List them.\n','--scope','Read only','--output-file',brief(schema)];
  mock.admin=()=>preview;await dot(args);
  const sent=mock.calls.find(c=>c.args?.action==='dot-worker-spawn').args.brief;
  assert.match(sent,/^MADANG-SCOPE-V1: Read only\nList them\.\n\nMADANG-OUTPUT-V1: [^\n]+\n\{"type":"object","properties":\{"ok":\{"type":"boolean"\}\}\}$/);
  mock.admin=()=>({refuse:'output_refused',data:{reason:'output.ok: "format" is not supported'}});
  const r=await dot(args,2);
  assert.deepEqual([r.error,r.hint],['invalid_output','Nothing was sent. output.ok: "format" is not supported']);
});

test('commands and flags that no longer exist are refused before any request',async()=>{
  reset();
  for(const args of [['attach','--job',job,'--dot','dot1','--path',PATH],['warm',...ref],['off',...ref],[...single,'--service'],[...single,'--new-service'],
    [...single,'--via-service',SID],[...single,'--no-wake'],[...single,'--listen-minutes','5'],['send',...ref,'--brief-file',brief(),'--no-wake']])
    await dot(args,2);
  assert.equal(mock.calls.length,0);
});

test('the handover names the workers that its lead may list, and is there without them',async()=>{
  reset();
  const row=(seq,from,to,kind)=>({seq,id:'m'+seq,job,principal:from==='pc'?'pc':'cloud',from,to,kind,supersedes:null,replyTo:null,superseded:false,body:'x'});
  mock.page={messages:[row(1,'pc',SID,'INSTRUCTION'),row(2,SID,'pc','REPORT'),row(3,W(2),'pc','REPORT')],nextSeq:3,more:true,gap:false};
  const names=async()=>(await run(['read','--job',job,'--view','handover'],0)).out.messages.map(m=>m.alias);
  mock.broker=()=>list();
  assert.deepEqual(await names(),['astra3','astra3',undefined]);
  assert.deepEqual(brokerCalls().map(c=>[c.action,c.payload]),[['dot-worker-list',{job,includeRetired:true,includeTurns:false}]]);
  for(const answer of [{ok:false,error:'worker_controller_refused'},{status:500}]){
    mock.broker=()=>answer;
    assert.deepEqual(await names(),[undefined,undefined,undefined]);
  }
});

// ---------- watch ----------

// What becomes of the workers is Madang's to say (dot-watch-test). Here is what the command makes of it, in this process and on a
// clock of its own. looks: what Madang answers after so many minutes at each look, the last one for good.
// off: by how much the clock of this PC is wrong after so many minutes. Nothing may depend on it.
const W=n=>'dw'+String(n).repeat(24),OP=n=>`${n}f0e3a52-6c1e-4f7a-9d2b-3e4f5a6b7c8d`;
async function watching(args,looks,{code=0,mail={},off=()=>0}={}){
  const start=Date.parse('2026-12-27T01:00:00Z');
  let at=start,n=0;
  const clocks=[fake.method(performance,'now',()=>at-start),fake.method(Date,'now',()=>at+off((at-start)/60000)*60000)];
  const r=await dotWorkerCommand(['watch','--job',job,...args],{home:client,leadSession:()=>LEAD_SESSION,checkLead:async()=>({cred:{},status:{}}),
    sleep:async ms=>{at+=ms;},call:async(name,q)=>{
      assert.deepEqual([name,q.job,q.view,q.limit],['mail_read',job,'room',1]);
      const [id,body]=mail[q.afterSeq+1]??[];
      return {messages:id?[{id,body}]:[]};
    },broker:async({action,payload})=>{
      assert.deepEqual([action,Object.keys(payload)],['dot-worker-list',['job','afterSeq']]);
      let look=looks[Math.min(n++,looks.length-1)];
      if(look instanceof Error)throw look;
      if(typeof look==='function')look=look((at-start)/60000);
      return {ok:true,events:[],nextSeq:50,more:false,...look,working:(look.working??[]).map(w=>({job,dot:'dot1',alias:'w'+w.id[2],state:'busy',attention:null,...w}))};
    }}).finally(()=>{for(const clock of clocks)clock.mock.restore();});
  assert.equal(r.exit,code,JSON.stringify(r.out));
  return {...r.out,looks:n,minutes:(at-start)/60000};
}
const doneBy=(n,over={})=>({seq:20+n,reason:'done',worker:W(n),alias:'w'+n,dot:'dot1',taskId:'m1'+n,resultId:'m2'+n,words:{id:'m2'+n,seq:20+n},...over});

test('watch brings what the worker wrote with it, and the command to read what is cut or left out',async()=>{
  const busy={working:[{id:W(1)}]},at=seq=>`read --job ${job} --view room --after ${seq-1} --limit 1`;
  const done=await watching([],[busy,{events:[doneBy(1)]}],{mail:{21:['m21','All 12 checks pass.']}});
  assert.deepEqual([done.events,done.after,done.next,done.minutes],
    [[{reason:'done',alias:'w1',dot:'dot1',taskId:'m11',resultId:'m21',text:'All 12 checks pass.'}],'m50','none',1]);
  const long=await watching([],[{events:[doneBy(1)]}],{mail:{21:['m21','가'.repeat(6001)]}});
  assert.deepEqual([long.events[0].text.length,long.events[0].read,long.next],[6001,[at(21)],'read']);
  // Only three are read at once. The fourth was let through late, and the result it leaves standing counts.
  const four=await watching([],[{events:[1,2,3].map(n=>doneBy(n)).concat(doneBy(4,{words:{id:'m24',seq:31},keepsResult:{id:'m15',seq:30}}))}],{mail:{21:['m21','a'],22:['m22','b']}});
  assert.deepEqual(four.events.map(e=>[e.text,e.keepsResult,e.read]),[['a',undefined,undefined],['b',undefined,undefined],[undefined,undefined,[at(23)]],[undefined,'m15',[at(31),at(30)]]]);
  assert.equal(four.next,'read');
  // The one that looked again changed nothing: the result it looked at comes along.
  const kept=await watching([],[{events:[doneBy(1,{words:{id:'m21',seq:31},keepsResult:{id:'m15',seq:30}})]}],{mail:{31:['m21','UNCHANGED\nIt holds.'],30:['m15','The table has 12 rows.']}});
  assert.deepEqual([kept.events[0].text,kept.events[0].keepsResult,kept.events[0].result],['UNCHANGED\nIt holds.','m15','The table has 12 rows.']);
});

test('a wrong or changed clock of this PC neither ends nor prolongs a watch, and says nothing of who is silent',async()=>{
  const at=(off,silent,...args)=>watching(['--for','5',...args],[minutes=>({working:[{id:W(1),quietMinutes:silent+minutes}]})],{off});
  for(const off of [120,-120])assert.equal((await at(minutes=>minutes&&off,0)).minutes,5);
  assert.deepEqual((await at(()=>12,0,'--quiet','10')).events,[]);
  assert.deepEqual((await at(()=>-12,8,'--quiet','10')).events.map(e=>e.reason),['quiet']);
});

test('watch outlasts a short loss of the connection, and does not take what it could not read for nothing',async()=>{
  const gone=Object.assign(new Error('gone'),{transport:true}),busy=Object.assign(new Error('busy'),{bindingError:'server_busy'}),work={working:[{id:W(1)}]};
  // A server that refuses requests for a while is such a loss as well.
  for(const loss of [gone,busy]){
    const back=await watching([],[work,loss,loss,{events:[doneBy(1)]}]);
    assert.deepEqual([back.events.length,back.minutes],[1,3]);
  }
  const lost=await watching([],[work,gone],{code:4});
  assert.deepEqual([lost.ok,lost.error,lost.request,lost.next,lost.minutes],[false,'outcome_unknown',null,'check',11]);
  const refused=await watching([],[busy],{code:1});
  assert.deepEqual([refused.error,refused.minutes],['server_busy',10]);
  for(const looks of [[gone],[work,gone]]){
    const blind=await watching(['--for','2'],looks,{code:4});
    assert.deepEqual([blind.ok,blind.error,blind.minutes,/not known/.test(blind.hint)],[false,'outcome_unknown',2,true]);
  }
  // The first page is told, although the second was lost for a while.
  const pages=await watching([],[{events:[doneBy(1)],more:true,nextSeq:21},gone,{events:[doneBy(2)]}]);
  assert.deepEqual([pages.events.map(e=>e.alias),pages.after],[['w1','w2'],'m50']);
});

test('a start may name several Dots, and the answer says how each of them stands',async()=>{
  reset();
  const args=['spawn','--job',job,'--dot','dot1,dot3','--effort','max'];
  mock.admin=p=>p.apply?{workers:[worker({choice:{dots:['dot1','dot3'],skipped:{}}})],operations:[taskOp({outcome:'done'})]}:{...preview,dot:'dot1',dots:{dot1:'ready',dot3:'silent'}};
  const pv=await dot(args);
  // dot is the one that gets the worker, dots says how each named one stands: both are needed.
  assert.deepEqual([pv.dots,pv.dot,lastAdmin().dots,'dot' in lastAdmin()],[{dot1:'ready',dot3:'silent'},'dot1',['dot1','dot3'],false]);
  await dot([...args,'--yes','--request',pv.request]);
  assert.deepEqual(lastAdmin().dots,['dot1','dot3']);
  // None can take it: each is listed with its reason.
  mock.admin=()=>({refuse:'no_dot_usable',data:{dots:{dot1:'unreachable',dot3:'not_connected'}}});
  const none=await dot(args,1);
  assert.deepEqual([none.error,none.dots],['no_dot_usable',{dot1:'unreachable',dot3:'not_connected'}]);
  assert.match(none.hint,/Nothing was started/);
  // Only a start may, and each is named once.
  const before=mock.calls.length;
  for(const bad of ['dot1,dot1','dot1,','dot1, dot3',Array.from({length:10},(_,i)=>'dot'+i).join(',')])await dot(['spawn','--job',job,'--dot',bad,'--effort','max'],2);
  await dot(['list','--job',job,'--dot','dot1,dot3'],2);
  assert.equal(mock.calls.length,before);
});

const NOTE={dot:'dot1',state:'silent',since:'2026-12-27T00:50:00Z',nextTryAt:'2026-12-27T01:05:00Z',waiting:2,sign:'m30'};
test('list and watch say in words what a silent Dot may mean and how to find out',async()=>{
  reset();
  const dots=[NOTE,{...NOTE,dot:'dot2',state:'unreachable'}],working=['dot1','dot2'].map((dot,i)=>({id:W(i+1),dot}));
  mock.broker=()=>list({workers:[worker()],dots});
  for(const [silent,refusing] of [(await dot(['list','--job',job])).dots,(await watching([],[{dots,working}])).events]){
    assert.match(silent.meaning,/may have reached its daily limit.*write one line in the Dot's chat/);
    assert.match(refusing.meaning,/This is the connection, not the daily limit/);
  }
});

test('watch checks its arguments, and runs from the command line',async()=>{
  reset();
  for(const args of [['--quiet','0'],['--for','1441'],['--after','40'],['--all']])await dot(['watch','--job',job,...args],2);
  assert.match((await dot(['watch','--job',job,'--only','finished'],2)).hint,/--only takes one or more of: done,/);
  await dot(['watch'],2);
  assert.equal(mock.calls.length,0);
  const w=worker({state:'busy',attention:'question',attentionMessageId:'m40',activeTaskId:'m39'});
  mock.broker=()=>({ok:true,events:[{...doneBy(1),reason:'question',worker:SID,resultId:undefined,answerTo:'m40'}],working:[w],nextSeq:40,more:false});
  const r=await dot(['watch','--job',job]);
  assert.deepEqual([r.events[0].answerTo,r.working,r.next],['m40',[],'answer']);
  assert.ok(mock.calls.filter(c=>c.kind==='broker').every(c=>c.action==='dot-worker-list'));
});

// Fixed server records: both output modes use the same requested workers, operation IDs,
// timestamps and response shapes. The byte count includes the newline written by print.
test('Dot output on nine representative receipts',async()=>{
  reset();
  const at='2026-12-27T00:00:00.000Z',rid=n=>`2f0e3a52-6c1e-4f7a-9d2b-3e4f5a6b7c${n.toString().padStart(2,'0')}`;
  const row=(n=0,over={})=>{const id=n?W(n):SID;return worker({id,rootId:'dr'+'2'.repeat(24),
    alias:n?'astra'+(3+n):'astra3',path:'/root/worker'+n,controlledBy:'lead',
    model:{requested:'gpt-6.2-astra'},effort:{requested:'max'},
    attentionMessageId:null,activeTaskId:null,activeOpId:null,runtimeStatus:null,lastSeenAt:null,createdAt:at,retiredAt:null,retireReason:null,declineReason:null,...over});};
  const available=[{dot:'dot1',state:'ready'},{dot:'dot2',state:'silent'}];
  const pv={preview:true,bindingHash:BINDING,room:{job,note:'출력 점검',state:'open',project:'CLI',name:null,continues:null,lead:'you',createdAt:at,lastAt:at},
    dot:'dot1',workers:[{model:'gpt-6.2-astra',effort:'max',count:1}],liveCount:1};
  const receipt=(w,kind,outcome,request,taskId=null)=>{const op={opId:OP1,kind,workerId:w.id,rootId:w.rootId,job,request,ordinal:0,controlId:'m10',claimId:null,
    reportId:null,taskId,answerId:null,resultId:null,outcome,createdAt:at,updatedAt:at};return {ok:true,request,workers:[w],operations:[op]};};
  const busy=row(0,{state:'busy',activeTaskId:'m15',activeOpId:OP1});
  const file=brief('Read the note.');
  const sizes={};

  const measure=async(name,args)=>{
    const short=await run(['dot',...args],0),full=await run(['dot',...args,'--full'],0);
    assert.equal(full.bytes,Buffer.byteLength(JSON.stringify(full.out)+'\n'),name+' full is one line');
    sizes[name]=short.bytes;assert.equal(short.bytes,Buffer.byteLength(JSON.stringify(short.out)+'\n'),name+' compact is one line');
    assert.ok(short.bytes<full.bytes,name);
    return short.out;
  };
  for(const n of [1,4]){
    mock.broker=()=>list({workers:Array.from({length:n},(_,i)=>row(i)),available});
    await measure('list'+n,['list','--job',job]);
  }
  mock.admin=p=>p.apply?{...receipt(row(0,{state:'spawning'}),'spawn','queued',p.request),preview:false}:pv;
  await measure('preview',[...single,'--request',rid(1)]);await measure('spawn',[...single,'--request',rid(1),'--yes']);
  mock.broker=()=>list({workers:[busy]});mock.admin=p=>p.addition?{workers:[busy],taskId:'m15',addedId:'m20'}:receipt(busy,'dispatch','sent',p.request,'m15');
  await measure('send',['send',...ref,'--brief-file',file,'--request',rid(2)]);await measure('add',['send',...ref,'--brief-file',file,'--add','--request',rid(3)]);
  mock.broker=()=>({ok:true,events:[{seq:21,reason:'done',worker:SID,alias:'astra3',dot:'dot1',taskId:'m15',resultId:'m21',words:{id:'m21',seq:21}}],working:[],nextSeq:21,more:false});
  await measure('watch',['watch','--job',job,'--after','m20']);
  mock.broker=(action,p)=>action==='dot-worker-list'?list():receipt(action==='dot-worker-retire'?row(0,{state:'retired',retiredAt:at,retireReason:'retired'}):row(0,{runtimeStatus:'running'}),
    action==='dot-worker-retire'?'retire':'check',action==='dot-worker-retire'?'retired':'done',p.request);
  await measure('check',['check',...ref,'--request',rid(4)]);await measure('retire',['retire',...ref,'--request',rid(5)]);
  assert.deepEqual(sizes,{list1:167,list4:404,preview:222,spawn:226,send:304,add:372,watch:168,check:280,retire:324});
});

test('unknown values and all worker, operation and Dot signals survive the compact view',async()=>{
  reset();
  const extra={nested:{state:'unseen',off:false,zero:0,empty:[],nil:null}},at='2026-12-27T01:00:00Z';
  const signals={accessReused:true,attention:'question',attentionMessageId:'m45',taskHeardAt:at,stoppedAt:at,
    rechecks:'m2',partOf:'m3',waitsForParts:true,waitsForSeat:{reason:'full'},waitsForDot:{nextTryAt:at},
    choice:{dots:['dot1','dot2'],skipped:{dot2:'unreachable'}},declineReason:'seat unavailable',retireReason:'forced'};
  const takeover={worker:W(3),task:'m40'},operation=taskOp({takesOver:'m2',takenOverBy:takeover,declineReason:'unavailable',extra});
  const w=worker({...signals,state:'new-state',activeTaskId:'m39',extra,model:{requested:'gpt-6.2-astra',extra},controlledBy:'owner'});
  mock.broker=()=>list({workers:[w,worker({id:W(3),job:'other/room',alias:'another'})],operations:[operation],dots:[NOTE],
    available:[{dot:'dot2',state:'a-new-state',extra}],extra});
  const v=await dot(['list','--job',job,'--turns']),r=v.workers[0];
  assert.deepEqual(v.extra,extra);assert.equal(v.job,job);assert.ok(!('job' in r));assert.equal(v.workers[1].job,'other/room');
  for(const [k,value] of Object.entries(signals))assert.deepEqual(r[k==='attentionMessageId'?'answerTo':k],value,k);
  assert.deepEqual([r.id,r.state,r.task,r.requested,r.model.extra,r.controlledBy,r.extra],[SID,'new-state','m39','gpt-6.2-astra max',extra,'owner',extra]);
  assert.match(r.stopped,/turn has ended/);assert.match(v.dots[0].meaning,/may have reached its daily limit/);
  assert.deepEqual(v.available,[{dot:'dot2',state:'a-new-state',extra}]);
  assert.deepEqual([v.operations.length,v.operations[0].takesOver,v.operations[0].takenOverBy,v.operations[0].extra],[1,'m2',takeover,extra]);
  assert.equal(v.workers[1].id,takeover.worker);
  mock.broker=()=>list({workers:[worker({state:'busy',taskHeardAt:new Date(Date.now()-3600e3).toISOString(),quietMinutes:60})]});
  const [still]=(await dot(['list','--job',job])).workers;
  assert.match(still.quiet,/No word on this task/);assert.equal(still.quietMinutes,undefined,'said in words');
});

test('aliases are enough only when unique; collisions, exceptions and explicit selectors keep IDs',async()=>{
  reset();
  const rows=['shared','shared',null,'failed','forced','clean'].map((alias,i)=>worker({id:W(i+1),alias,
    ...(i===3&&{state:'failed'}),...(i===4&&{retireReason:'forced'})}));
  mock.broker=()=>list({workers:rows});
  assert.deepEqual((await dot(['list','--job',job])).workers.map(w=>w.id),[1,2,3,4,5].map(W).concat(undefined));
  assert.equal((await dot(['list','--job',job,'--worker','clean'])).workers.at(-1).id,W(6));
  const bad=await dot(['send','--job',job,'--worker','shared','--brief-file',brief()],2);
  assert.deepEqual([bad.ok,bad.error,bad.workers.map(w=>w.id)],[false,'worker_alias_conflict',[W(1),W(2)]]);assert.ok(bad.hint);
});

test('different operations on the same task remain distinct; preview keeps its own details',async()=>{
  reset();const other={nested:['unchanged',false]};
  const first=taskOp({outcome:'sent',kind:'dispatch',extra:other}),second={...first,kind:'answer',opId:OP2,outcome:'queued',answerId:'m8'};
  mock.broker=()=>list({workers:[worker({state:'busy',activeTaskId:'m2'})],operations:[first,second]});
  const v=await dot(['list','--job',job,'--turns']);
  assert.deepEqual(v.operations.map(o=>[o.opId,o.task,o.outcome,o.kind,o.extra]),[[OP1,'m2','sent','dispatch',other],[OP2,'m2','queued','answer',other]]);
  mock.admin=()=>({...preview,room:{job,note:'keep',state:'closed',lead:'another',extra:other}});
  const pv=await dot(single);
  assert.deepEqual(pv.room,{note:'keep',state:'closed',lead:'another',extra:other});
});

test('--full changes no call, input hash, preview, fence, exit code or journal column',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-27T00:05:00Z'));
  const file=brief('Check the parser.'),requests=Array.from({length:5},()=>randomUUID());
  const checkMode=async flag=>{
    const home=mkdtempSync(join(root,'mode-')),calls=[],records=[];
    const w=worker({state:'busy',activeTaskId:'m15',activeOpId:OP1});
    const response=(a,p)=>{
      calls.push([a,structuredClone(p)]);
      if(a==='dot-worker-list')return list({workers:[w]});
      if(a==='dot-worker-spawn'&&!p.apply)return {...preview,extra:TOKEN};
      if(a==='dot-worker-spawn')return {workers:[worker({state:'spawning'})]};
      if(a==='dot-worker-send'&&p.addition)return {workers:[w],addedId:'m16',taskId:'m15'};
      if(a==='dot-worker-send')return {workers:[w],operations:[taskOp({taskId:'m15',outcome:'sent'})],token:TOKEN};
      if(a==='dot-worker-retire')return {ok:true,workers:[worker({state:'retired'})]};
      return {ok:false,error:'outcome_unknown'};
    };
    const api={home,leadSession:()=>LEAD_SESSION,checkLead:()=>({cred:{session:SUBJECT},status:{protocols:{dotWorkers:4},job,lead:{automatic:true}}}),
      broker:({action,payload})=>({ok:true,...response(action,payload)}),call:(_name,p)=>response(p.action,p)};
    for(const [args,id,exit] of [[['list','--job',job],null,0],[single,0,0],[[...single,'--yes'],0,0],
        [['send',...ref,'--brief-file',file],1,0],[['send',...ref,'--add','--brief-file',file],2,0],
        [['check','--job',job],3,4],[['retire',...ref,'--force'],4,0]]){
      const request=id==null?null:requests[id];
      const r=await dotWorkerCommand([...args,...(request?['--request',request]:[]),...flag],api);
      assert.equal(r.exit,exit,JSON.stringify(r.out.error));for(const privateValue of SECRETS)assert.ok(!JSON.stringify(r.out).includes(privateValue));
      if(request){
        assert.equal(r.out.request,request);const j=getIntent(home,ORIGIN,SUBJECT,request);
        assert.match(j.inputHash,/^[a-f0-9]{64}$/);records.push({exit:r.exit,journal:j,preview:getPreview(home,ORIGIN,SUBJECT,request),fence:getRetireTarget(home,ORIGIN,SUBJECT,request)});
      }
    }
    return {calls,records};
  };
  const short=await checkMode([]),full=await checkMode(['--full']);
  assert.deepEqual(full,short);assert.ok(!short.calls.some(([,p])=>Object.hasOwn(p,'full')));
});

test('both displays redact worker access codes in a refusal explanation',async()=>{
  reset();
  const codes=['dc','dk'].map(prefix=>prefix+hex(16)),reason='Refused '+codes.join(' ');
  mock.broker=()=>list({workers:[worker({state:'failed',declineReason:reason})],operations:[taskOp({outcome:'failed',reportSummary:reason})]});
  for(const flags of [[],['--full']]){
    const {out}=await run(['dot','list','--job',job,'--turns',...flags],0,{},[...SECRETS,...codes]);
    assert.equal(out.workers[0].declineReason,'Refused [redacted] [redacted]');
    assert.equal(out.operations[0].reportSummary,out.workers[0].declineReason);
  }
});

test('watch names the worker by its ID where the name is not enough, and never what only the command needs',async()=>{
  const watch=(flags,over)=>watching(flags,[{events:[doneBy(1,{took:[W(2)],...over})]}]),[full]=(await watch(['--full'])).events;
  assert.deepEqual([full.worker,(await watch([])).events],[W(1),[full]],'after a take-over');
  assert.deepEqual((await watch([],{took:undefined,gone:true})).events,[full],'when it is gone');
  const {worker:id,...event}=full;
  assert.deepEqual((await watch([],{took:undefined})).events,[event]);
  assert.deepEqual(Object.keys(event),['reason','alias','dot','taskId','resultId','read']);
});

test('list --turns associates every operation with its displayed worker',async()=>{
  reset();
  const people=[worker({alias:'left',id:W(1)}),worker({alias:'right',id:W(2)})],ops=[2,1].map(n=>({opId:OP(n),workerId:W(n),taskId:'m1'+n,outcome:'done',resultId:'m2'+n}));
  mock.broker=()=>list({workers:people,operations:ops});
  const out=await dot(['list','--job',job,'--turns']);
  assert.deepEqual(out.workers.map(w=>w.id),[undefined,undefined]);
  assert.deepEqual(out.operations.map(o=>[o.worker,o.workerId,o.opId]),[['right',undefined,OP(2)],['left',undefined,OP(1)]]);
});
