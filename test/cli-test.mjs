// Self-contained test of the PC client (madang.mjs): credentials, key files, bindings, the stdio bridge
// and the mail_admin actions each command sends. A small HTTP server stands in for the Worker; it records
// every Authorization header and tool call and answers with canned JSON-RPC results.
// Run: node test/cli-test.mjs   (no network beyond 127.0.0.1, no wrangler, temp MADANG_HOME removed at the end)

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { META, PROTOCOL, mcpRequest } from '../mcp-call.mjs';

const cli = fileURLToPath(new URL('../madang.mjs', import.meta.url));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const ROOT = `ROOTKEY-FAKE-${'z'.repeat(40)}`;

let failures = 0;
let passes = 0;
function ok(cond, name, detail = '') {
  if (cond) passes++;
  else failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` :: ${detail}` : ''}`);
}

// ---------- fake Worker ----------
const requests = [];
const paths = [];
let rootAllowed = false;
let rootLeaks = 0;
const canned = {}; // "mail_admin:<action>" or "<tool>" -> result object or function(args)
function answer(name, a) {
  const key = name === 'mail_admin' ? `mail_admin:${a.action}` : name;
  const c = canned[key];
  if (typeof c === 'function') return c(a);
  if (c) return c;
  if (key === 'mail_admin:key-issue' || key === 'mail_admin:key-issue-unused')
    return { keyId: a.keyId, label: a.label, rooms: a.rooms, expiresAt: new Date(Date.now() + (a.ttlHours ?? 24) * 3600e3).toISOString(), replaced: 0, dot: a.dot };
  return { ok: true, echo: key };
}
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const auth = req.headers.authorization ?? '';
    if (auth.includes(ROOT) && !rootAllowed) rootLeaks++;
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const name = msg.params?.name;
    const a = msg.params?.arguments ?? {};
    paths.push(req.url);
    requests.push({ auth, method: msg.method, name, args: a, session: req.headers['madang-session'], wakeTarget: msg.params?._meta?.['madang/wakeTarget'] });
    const data = answer(name, a);
    if (data.__raw) {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(data.__raw);
      return;
    }
    if (data.__http) {
      const refuse = () => res.writeHead(data.__http).end(data.description && JSON.stringify({ error_description: data.description }));
      if (data.__delay) setTimeout(refuse, data.__delay);
      else refuse();
      return;
    }
    const result = data.__result ?? (data.__toolError
      ? { content: [{ type: 'text', text: JSON.stringify(data.__toolError) }], isError: true }
      : { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
    const send = () => res.writeHead(200, { 'Content-Type': 'application/json', ...(data.__elapsed !== undefined && { 'X-Test-Elapsed': data.__elapsed }) }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    if (data.__delay) setTimeout(send, data.__delay);
    else send();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${server.address().port}/mcp`;

const home = mkdtempSync(join(tmpdir(), 'madang-cli-test-'));
const archiveDir = join(home, 'arch');
const baseEnv = () => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(MADANG_|T3CODE_|PASEO_|CODEX_THREAD_ID$|ILSON_AGENT$)/i.test(k)) delete e[k];
  return { ...e, MADANG_HOME: home, MADANG_URL: URL_, MADANG_ARCHIVE_DIR: archiveDir };
};

const preload = body => ['--import', 'data:text/javascript,' + encodeURIComponent(body)];
const withTimers = body => preload("const { mock } = await import('node:test');\n" + body);
function run(argv, env = {}, script = cli) {
  return runNode([script, ...argv], { ...baseEnv(), ...env });
}
function runNode(argv, env, advanceWhen) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, { env, stdio: ['ignore', 'pipe', 'pipe', ...(advanceWhen ? ['ipc'] : [])] });
    let stdout = '';
    let stderr = '';
    const advance = () => {
      if (!advanceWhen?.(stdout, stderr)) return;
      advanceWhen = null;
      child.send(1000);
    };
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; advance(); });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; advance(); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
async function runRoot(argv, env) {
  rootAllowed = true;
  try {
    return await run([...argv, '--root'], env);
  } finally {
    rootAllowed = false;
  }
}
/** Run a command and return the requests it made. */
async function sent(argv, env, root = false) {
  const n = requests.length;
  const r = root ? await runRoot(argv, env) : await run(argv, env);
  return { ...r, reqs: requests.slice(n) };
}
const lastArgs = (s) => s.reqs.at(-1)?.args;
// Only these negative page flags disappear; false release and timedOut are still different outcomes.
const tersePage = page => Object.fromEntries(Object.entries(page).filter(([k, v]) => !(['gap','more','incomplete'].includes(k) && v === false)));
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const keyFiles = () => (existsSync(join(home, 'keys')) ? readdirSync(join(home, 'keys')) : []);
const readKey = (id) => JSON.parse(readFileSync(join(home, 'keys', `${id}.json`), 'utf8'));
const mkToken = (id) => `mdg_${id}_${randomBytes(32).toString('base64url')}`;
const writeKey = (k) => {
  mkdirSync(join(home, 'keys'), { recursive: true });
  writeFileSync(join(home, 'keys', `${k.keyId}.json`), JSON.stringify(k));
};
const writeBinding = (host, id, keyId) => {
  mkdirSync(join(home, 'bindings'), { recursive: true });
  writeFileSync(join(home, 'bindings', `${sha256(`${host}:${id}`)}.json`), JSON.stringify({ host, id, keyId }));
};
const future = () => new Date(Date.now() + 3600e3).toISOString();

try {
  writeFileSync(join(home, 'pc-key'), ROOT);

  // Local help and usage errors do not contact the mailbox, even with a usable root key.
  for (const [argv, needle] of [
    [['help'], 'docs/start.md'], [['--help'], 'madang help read'], [['-h'], 'watch'],
    [['help','read'], '--after N'], [['read','--help','--job','p/x','--root'], '--view inbox|room|handover'],
    [['help','room','register'], '--continues'], [['room','close','p/x','--force','--root','--help'], 'room close <room>'],
    [['key','issue','--label','sample','--rooms','p/x','--root','--help'], 'key issue --label'],
    [['agent','brief','--help'], '--via ilson'], [['help','mail','read'], 'mail read --job'],
    [['key','list','--help'], 'not a room filter'], [['help','key','revoke'], 'agent remove --job <room> --key <keyId>'],
    [['run','--help'], '-- <command>'], [['doctor','--help'], '--job <room>'],
    [['help','work','read'], '--max-bytes'], [['dot','spawn','--help'], '--brief-file'],
    [['dot','spawn','--help'], '--tasks <json file>'], [['dot','send','--help'], '[{"worker":"parser"'],
    [['help','work','answer'], "PowerShell: cmd.exe /d /c 'node madang.mjs work answer --job <job> --request <id> < input.json'"],
    [['help','admin','audit'], '--limit'], [['room','status','-h'], 'room status <room>'],
  ]) {
    const r = await sent(argv);
    ok(r.code === 0 && r.stdout.includes(needle) && !r.stderr && !r.reqs.length,
      'local help: ' + argv.join(' '), r.stderr);
  }
  for (const [argv, expected] of [
    [['read','--lmit','1'], '--lmit'], [['read','--limit'], '--limit needs a value'],
    [['read','--after','3','--after','4'], 'Repeated option --after'], [['read','--full','--full'], 'Repeated option --full'],
    [['read','stray'], 'Unexpected positional'], [['read','--limit','51'], '1 to 50'],
    [['read','--after','-1'], '--after must be a number such as 57'], [['read','--view','bad'], 'inbox, room or handover'],
    [['status','--jbo','p/x'], '--jbo'], [['read','--job',''], '--job needs a value'],
    [['room','status','p/x','--ntoe','x'], '--ntoe'], [['room','close','p/x','spare'], 'Unexpected positional'],
    [['key','list','--lable','x'], '--lable'], [['watch','--intervl','5'], '--intervl'],
    [['key','list','--job','p/x'], 'agent list --job'],
    [['key','revoke','--job','p/x','--id','abcdefgh'], 'agent remove --job'],
    [['wait','--jbo','p/x','--timeout','1'], '--jbo'],
    [['send','--job','p/x','--to','pc','--kind','REPORT','--body','a','--crId','typo'], '--crId'],
    [['send','--to','pc','--kind','REPORT','--body','text'], 'needs --job'],
    [['send','--job','p/x','--kind','REPORT','--body','text'], 'needs --to'],
    [['send','--job','p/x','--to','pc','--kind','REPORT'], 'exactly one of --body and --body-file'],
    [['send','--job','p/x','--to','pc','--kind','REPORT','--body','inline','--body-file','not-read'], 'exactly one of --body and --body-file'],
    [['send','--job','p/x','--to','pc','--kind','REPORT','--body-file',''], '--body-file needs a file path'],
    ...['0','241'].map(v => [['send','--to','pc','--job','p/x','--kind','REPORT','--body','text','--wait','--idle',v], '--idle must be a whole number from 1 to 240']),
    [['wait','--job','p/x','--idle','241'], '--idle must be a whole number from 1 to 240'],
    ...['','banana','Infinity','-1','2147484'].map(v => [['watch','--interval',v], '--interval must be seconds']),
    // Taken as 1, or left out, these would do something else without a word.
    [['agent','add','w1','--job','p/x','--ttl'], '--ttl needs a value'],
    [['agent','add','w1','--job','p/x','--ttl','12','--ttl','1'], 'Repeated option --ttl'],
    [['lead','issue','--label','l1','--rooms','p/x','--ttl'], '--ttl needs a value'],
    [['admin','audit','--lmit','2'], '--lmit'], [['admin','audit','--limit'], '--limit needs a value'],
    [['admin','deliveries','--limit','two'], '--limit must be a whole number from 1 to 200'],
    [['admin','counters','--limit','2'], 'Unknown option for admin counters: --limit'], [['admin','audits'], 'Expected madang admin audit|deliveries|'],
    [['archive','--up-to'], '--up-to needs a value'], [['archive','--up-to','typo'], '--up-to must be a whole number'],
    [['mcp','--as'], '--as needs a value'], [['run','--job','p/x','--after','1','--after','2','--','node'], 'Repeated option --after'],
  ]) {
    const r = await sent([...argv,'--root']);
    ok(r.code !== 0 && !r.stdout && !r.reqs.length && r.stderr.includes(expected) && /Try madang help /.test(r.stderr) &&
      r.stderr.trim().split('\n').length === 1, 'local usage error: ' + argv.join(' '), r.stderr);
  }
  for (const args of [['list'], ['revoke','--label','a1']]) {
    const r = await sent(['key', ...args, '--job','p/x','--as','a1']);
    ok(r.code === 1 && !r.stdout && !r.reqs.length && /not a room filter/.test(r.stderr),
      'key ' + args[0] + ' never ignores --job with an explicit key');
  }
  for (const argv of [['reed'], ['help','unknown'], ['help','room','unknown']]) {
    const r = await sent(argv);
    ok(r.code === 2 && !r.stdout && !r.reqs.length && /madang help/.test(r.stderr), 'unknown command or topic: ' + argv.join(' '));
  }
  // A stopped local server is not an enrollment problem. Point at the check, not a destructive re-init.
  const stoppedServer = createServer();
  await new Promise(resolve => stoppedServer.listen(0, '127.0.0.1', resolve));
  const stoppedURL = 'http://127.0.0.1:' + stoppedServer.address().port + '/mcp';
  await new Promise(resolve => stoppedServer.close(resolve));
  const unreachable = await sent(['status'], { MADANG_URL: stoppedURL }, true);
  ok(unreachable.code === 1 && !unreachable.stdout && /connection refused/.test(unreachable.stderr) &&
    /node server\.mjs status --home/.test(unreachable.stderr) && !unreachable.reqs.length, 'stopped loopback mailbox gives its status check', unreachable.stderr);
  const childHelp = await sent(['run','--job','p/x','--','node','--help']);
  ok(childHelp.code !== 0 && !childHelp.stdout && !childHelp.reqs.length && !/usage: madang run/.test(childHelp.stderr),
    'help belonging to a child after -- is not consumed by Madang');

  // ---------- no credential: nothing reaches the network ----------
  const noCred = [
    ['status'],
    ['send', '--to', 'pc', '--kind', 'REPORT', '--job', 'p/x', '--body', 'b'],
    ['read'],
    ['wait', '--job', 'p/x'],
    ['room', 'list'],
    ['room', 'register', 'p/x'],
    ['key', 'list'],
    ['key', 'issue', '--label', 'a1', '--rooms', 'p/x'],
    ['admin', 'audit'],
  ];
  for (const argv of noCred) {
    const s = await sent(argv, {});
    ok(s.code !== 0 && s.reqs.length === 0, `no credential: "${argv.slice(0, 2).join(' ')}" fails before the network`, s.stderr.trim());
  }
  const ne = await sent(['status'], { T3CODE_THREAD_ID: 'thr-unknown' });
  ok(
    ne.code !== 0 && ne.reqs.length === 0 && ne.stderr.includes('t3:thr-unknown') && /ask the lead to enroll this session/i.test(ne.stderr) && !ne.stderr.includes('--root') && !ne.stderr.includes('pc-key'),
    'not enrolled: names the host id, asks for the lead, shows no root command',
    ne.stderr.trim(),
  );
  const nep = await sent(['status'], { PASEO_AGENT_ID: 'pz-unknown' });
  ok(nep.code !== 0 && nep.stderr.includes('paseo:pz-unknown'), 'not enrolled under Paseo names paseo:<id>', nep.stderr.trim());

  // Root-only commands refuse without --root and do not fall back to the root key.
  for (const argv of [['archive'], ['room', 'archive', 'p/x'], ['label', 'release', '--label', 'a1'], ['lead', 'issue', '--label', 'l1', '--rooms', '*'], ['lead', 'revoke', '--label', 'l1']]) {
    const s = await sent(argv, {});
    ok(s.code !== 0 && s.reqs.length === 0, `"${argv.slice(0, 2).join(' ')}" without --root fails locally`, s.stderr.trim());
  }

  // ---------- key files without a valid token are errors, never a fallback ----------
  writeKey({ keyId: 'notok0001', kind: 'agent', label: 'notok', rooms: ['p/x'], expiresAt: future() });
  writeKey({ keyId: 'badtok0001', kind: 'agent', label: 'badtok', rooms: ['p/x'], expiresAt: future(), token: 'not-a-token' });
  writeKey({ keyId: 'mismatch01', kind: 'agent', label: 'mism', rooms: ['p/x'], expiresAt: future(), token: mkToken('otherid01') });
  writeBinding('t3', 'thr-notok', 'notok0001');
  for (const [what, argv, env] of [
    ['--as with a tokenless key file', ['status', '--as', 'notok'], {}],
    ['MADANG_AGENT with a malformed token', ['status'], { MADANG_AGENT: 'badtok' }],
    ['a token whose id does not match the key id', ['status', '--as', 'mism'], {}],
    ['a binding to a tokenless key file', ['status'], { T3CODE_THREAD_ID: 'thr-notok' }],
  ]) {
    const s = await sent(argv, env);
    ok(s.code !== 0 && s.reqs.length === 0 && /no valid token/.test(s.stderr), `${what}: refused before the network`, s.stderr.trim());
  }
  const unknownAs = await sent(['status', '--as', 'nobody'], { T3CODE_THREAD_ID: 'thr-notok' });
  ok(unknownAs.code !== 0 && unknownAs.reqs.length === 0 && /No madang key for label nobody/.test(unknownAs.stderr), '--as an unknown label fails (no fallback to the binding)', unknownAs.stderr.trim());

  // ---------- root key only with --root ----------
  const rs = await sent(['status'], {}, true);
  ok(rs.code === 0 && rs.reqs.length === 1 && rs.reqs[0].auth === `Bearer ${ROOT}`, '--root sends the root key', rs.stderr);

  // ---------- lead issue, bound to a 129-character T3 delegated-session id with ":" and "%" ----------
  let longId = 'deleg:00000000-1111-4222-8333-444444444444:child%3Areview%2F';
  while (longId.length < 129) longId += 'x';
  ok(longId.length === 129 && longId.includes(':') && longId.includes('%'), 'long session id fixture is 129 chars with ":" and "%"');
  const li = await sent(['lead', 'issue', '--label', 'lead1', '--rooms', '*', '--ttl', '2', '--note', 'lead for p', '--bind', `t3:${longId}`], {}, true);
  const liArgs = lastArgs(li) ?? {};
  ok(li.code === 0 && li.reqs.length === 1 && li.reqs[0].auth === `Bearer ${ROOT}`, 'lead issue uses the root key', li.stderr);
  ok(
    liArgs.action === 'key-issue' && liArgs.kind === 'lead' && liArgs.label === 'lead1' && same(liArgs.rooms, ['*']) && liArgs.ttlHours === 2 && liArgs.note === 'lead for p' && /^[a-z0-9]{8,32}$/.test(liArgs.keyId) && /^[0-9a-f]{64}$/.test(liArgs.tokenHash),
    'lead issue sends key-issue with kind lead and the contract fields',
    JSON.stringify(liArgs),
  );
  ok(!li.stdout.includes('mdg_') && !li.stderr.includes('mdg_') && !JSON.stringify(li.reqs).includes('mdg_'), 'issuing prints and sends no token');
  const leadId = liArgs.keyId;
  const leadKey = readKey(leadId);
  ok(
    leadKey.kind === 'lead' && leadKey.label === 'lead1' && leadKey.keyId === leadId && same(leadKey.rooms, ['*']) && leadKey.expiresAt && sha256(leadKey.token) === liArgs.tokenHash && leadKey.token.startsWith(`mdg_${leadId}_`),
    'lead key file is keys/<keyId>.json with kind, label, rooms, expiresAt and the token behind tokenHash',
  );
  const liOut = JSON.parse(li.stdout);
  ok(liOut.bound === `t3:${longId}`, 'lead issue reports the binding of the long session id', li.stdout.trim().slice(0, 200));
  const bfile = join(home, 'bindings', `${sha256(`t3:${longId}`)}.json`);
  ok(existsSync(bfile) && same(JSON.parse(readFileSync(bfile, 'utf8')), { host: 't3', id: longId, keyId: leadId }), 'binding file is bindings/<sha256(host:id)>.json with {host, id, keyId}');
  const LEAD = { T3CODE_THREAD_ID: longId };
  const ls = await sent(['status'], LEAD);
  ok(ls.code === 0 && ls.reqs[0]?.auth === `Bearer ${leadKey.token}`, 'the long session id resolves to the lead key through its binding', ls.stderr);

  // One scoped snapshot. Older servers can ignore diagnose and return ordinary status.
  {
    const snapshot = { keyId: leadId, label: 'lead1', expiresAt: leadKey.expiresAt, now: new Date().toISOString() };
    const diagnosis = { job: 'p/x', covered: true, state: 'open', incomplete: true,
      outstanding: { questions: 50, instructions: 0, waiters: 0, workers: 0 } };
    for (const [reply, expected, hint] of [
      [{ ...snapshot, diagnosis }, 'reconcile_history'],
      [{ ...snapshot, diagnosis: { ...diagnosis, incomplete: false, outstanding: { questions: 0, instructions: 50, waiters: 0, workers: 0 } } }, 'review_pending'],
      [{ ...snapshot, diagnosis: { ...diagnosis, incomplete: false, outstanding: { questions: 0, instructions: 0, waiters: 0, workers: 1 } } }, 'review_pending'],
      [{ ...snapshot, room: { note: 'private-note' } }, 'incompatible_status'],
      [{ ...snapshot, diagnosis: { ...diagnosis, outstanding: {} } }, 'incompatible_status'],
      [{ ...snapshot, diagnosis: { ...diagnosis, job: 'p/y' } }, 'incompatible_status'],
      [{ ...snapshot, diagnosis, label: 'different' }, 'incompatible_status'],
      [{ ...snapshot, diagnosis: { ...diagnosis, covered: false } }, 'outside_scope', /name after --job/],
      [{ __http: 401 }, 'access_refused', /new one/],
      [{ __http: 429 }, 'server_busy'],
      [{ __toolError: { error: 'private-note' } }, 'status_unavailable'],
      [{ __raw: '<html>private-note</html>' }, 'status_unavailable', /sign-in page/],
    ]) {
      canned.mail_status = reply;
      const r = await sent(['doctor', '--job', 'p/x'], LEAD);
      const data = JSON.parse(r.stdout);
      ok(r.reqs.length === 1 && r.reqs[0].name === 'mail_status' && r.reqs[0].auth === `Bearer ${leadKey.token}` &&
        same(lastArgs(r), { job: 'p/x', diagnose: true }) && !r.stderr && !/private-note|keyId|mdg_/.test(r.stdout) &&
        (data.ok ? r.code === 0 && (data.outstanding.atLimit || data.outstanding.workers === 1) && data.next === expected :
          r.code === 1 && data.error === expected && (hint ? hint.test(data.hint) : expected !== 'status_unavailable' || !data.hint)),
        'doctor checks only scoped status and reports ' + expected);
    }
    delete canned.mail_status;
  }

  // ---------- agent key issued by the lead ----------
  const fresh = await sent(['key', 'issue-unused', '--label', 'newworker', '--rooms', 'p/x'], LEAD);
  ok(fresh.code === 0 && lastArgs(fresh)?.action === 'key-issue-unused', 'conditional issuance uses a distinct server action');
  const unsafeFlag = await sent(['key', 'issue', '--label', 'newworker', '--rooms', 'p/x', '--if-unused'], LEAD);
  ok(unsafeFlag.code !== 0 && unsafeFlag.reqs.length === 0 && unsafeFlag.stderr.includes('issue-unused'),
    'conditional issuance flag cannot silently fall back to ordinary key replacement');
  const ki = await sent(['key', 'issue', '--label', 'a1', '--rooms', 'p/x,p/y', '--ttl', '3', '--note', 'n1'], LEAD);
  const kiArgs = lastArgs(ki) ?? {};
  ok(ki.code === 0 && ki.reqs[0]?.auth === `Bearer ${leadKey.token}`, 'key issue acts with the session\'s lead key', ki.stderr);
  ok(kiArgs.action === 'key-issue' && kiArgs.kind === 'agent' && kiArgs.label === 'a1' && same(kiArgs.rooms, ['p/x', 'p/y']) && kiArgs.ttlHours === 3 && kiArgs.note === 'n1', 'key issue sends key-issue with kind agent', JSON.stringify(kiArgs));
  ok(!ki.stdout.includes('mdg_'), 'key issue prints no token', ki.stdout.trim());
  const a1 = readKey(kiArgs.keyId);
  ok(a1.kind === 'agent' && a1.label === 'a1', 'agent key file written');

  const asS = await sent(['status', '--as', 'a1'], LEAD);
  ok(asS.reqs[0]?.auth === `Bearer ${a1.token}`, '--as picks the labelled key over the session binding');
  const envS = await sent(['status'], { ...LEAD, MADANG_AGENT: 'a1' });
  ok(envS.reqs[0]?.auth === `Bearer ${a1.token}`, 'MADANG_AGENT picks the labelled key over the session binding');
  const asOverEnv = await sent(['status', '--as', 'lead1'], { MADANG_AGENT: 'a1' });
  ok(asOverEnv.reqs[0]?.auth === `Bearer ${leadKey.token}`, '--as wins over MADANG_AGENT');

  const kb = await sent(['key', 'bind', '--label', 'a1', '--to', 'paseo:pz1'], {});
  ok(kb.code === 0 && kb.reqs.length === 0 && JSON.parse(kb.stdout).bound === 'paseo:pz1', 'key bind works offline', kb.stderr + kb.stdout);
  const pzS = await sent(['status', '--job', 'p/x'], { PASEO_AGENT_ID: 'pz1' });
  ok(pzS.reqs[0]?.auth === `Bearer ${a1.token}` && same(pzS.reqs[0].args, { job: 'p/x' }), 'the Paseo binding resolves; status passes job');
  const both = await sent(['status'], { T3CODE_THREAD_ID: longId, PASEO_AGENT_ID: 'pz1' });
  ok(both.reqs[0]?.auth === `Bearer ${leadKey.token}`, 'T3CODE_THREAD_ID binding is looked up before PASEO_AGENT_ID');

  // ---------- ilson identity and named program ----------
  const connection = '00000000-1111-4222-8333-444444444444';
  const agent = `${connection}/review-7`;
  const host = `ilson:${agent}`;
  for (const suffix of ['bad/id', connection + '/bad_id', connection + '/' + 'x'.repeat(41)]) {
    const check = await sent(['key', 'issue', '--rooms', 'p/x', '--label', 'agent', '--bind', 'ilson:' + suffix], LEAD);
    ok(check.code === 1 && !check.reqs.length, 'invalid ilson binding refused before issuing key');
  }
  for (const argv of [
    ['lead', 'issue', '--label', 'badlead', '--rooms', '*', '--bind', host, '--root'],
    ['key', 'bind', '--label', 'lead1', '--to', host],
  ]) {
    const refused = await sent(argv, LEAD);
    ok(refused.code === 1 && !refused.reqs.length && /requires an agent key/.test(refused.stderr),
      `${argv[0]} ${argv[1]} refuses a lead binding to ilson before making a request`);
  }
  const usage = await sent(['lead', 'issue']);
  ok(usage.code === 1 && usage.stderr.includes('codex:') && !usage.stderr.includes('ilson:'), 'lead usage lists only supported hosts');
  canned['mail_admin:key-issue'] = { kind: 'lead' };
  const inconsistent = await sent(['key', 'issue', '--label', 'review-7', '--rooms', 'p/x', '--bind', host], LEAD);
  delete canned['mail_admin:key-issue'];
  ok(inconsistent.code === 1 && /requires an agent key/.test(inconsistent.stderr) && !keyFiles().includes(lastArgs(inconsistent).keyId + '.json'),
    'key issue refuses to store or bind a non-agent result for ilson');
  const wrongId = 'unknownkind1';
  writeKey({ keyId: wrongId, kind: 'unknown', label: 'unknown1', sessions: [], token: mkToken(wrongId), expiresAt: future() });
  for (const [kind, id] of [['lead', leadId], ['unknown', wrongId]]) {
    const badSession = `${connection}/${kind}`;
    writeBinding('ilson', badSession, id);
    for (const argv of [['status'], ['mail', 'read', '--job', 'p/x']]) {
      const refused = await sent(argv, { ...LEAD, ILSON_AGENT: badSession });
      ok(refused.code === 1 && !refused.reqs.length && /requires an agent key/.test(refused.stderr),
        `${argv[0]} refuses an existing ilson binding to a ${kind} key`);
    }
  }
  writeBinding('codex', 'inherited', leadId);
  const engine = { ...LEAD, PASEO_AGENT_ID: 'pz1', CODEX_THREAD_ID: 'inherited', MADANG_AGENT: 'a1', ILSON_AGENT: agent };
  const stranger = await sent(['status'], engine);
  ok(stranger.code === 1 && !stranger.reqs.length && stranger.stderr.trim() ===
    `madang: This session is not enrolled in madang. Host id: ${host}. Ask the lead to enroll this session.`,
    'ilson without a binding names only its own host id and ignores inherited identities');
  const issued = await sent(['key', 'issue', '--label', 'review-7', '--rooms', 'p/x', '--bind', host], LEAD);
  const connector = readKey(lastArgs(issued).keyId);
  ok(issued.code === 0 && JSON.parse(issued.stdout).bound === host && same(connector.sessions, [sha256(host)]),
    'ilson binding includes the connection, slash and agent id');
  const ilsonAuth = `Bearer ${connector.token}`;
  const connected = await sent(['status'], engine);
  ok(connected.code === 0 && connected.reqs[0]?.auth === ilsonAuth && JSON.parse(connected.stdout).hostId === host,
    'ilson overrides T3, Paseo, Codex and MADANG_AGENT in status');
  await sent(['key', 'issue', '--label', 'review-7', '--rooms', 'p/x'], LEAD);
  const confirmed = await sent(['status', '--as', 'review-7'], engine);
  ok(confirmed.reqs[0]?.auth === ilsonAuth, 'matching --as confirms the binding even with a newer key for that label');
  for (const argv of [['status', '--as', 'a1'], ['status', '--root'], ['mcp', '--root'], ['status', '--as', '']]) {
    const refused = await sent(argv, engine);
    ok(refused.code === 1 && !refused.reqs.length && /--as|--root/.test(refused.stderr), `ilson refuses ${argv.join(' ')}`);
  }
  const claim = `${connection}/claim-1`;
  await sent(['key', 'issue', '--label', 'claim-1', '--rooms', 'p/x', '--bind', 'first'], LEAD);
  const unbound = await sent(['status', '--as', 'claim-1'], { ...engine, ILSON_AGENT: claim });
  ok(unbound.code === 1 && !unbound.reqs.length, '--as cannot choose a first-use key without an ilson binding');
  const assigned = await sent(['key', 'bind', '--label', 'claim-1', '--to', `ilson:${claim}`], LEAD);
  const claimed = await sent(['status'], { ...engine, ILSON_AGENT: claim });
  ok(assigned.code === 0 && claimed.code === 0 && claimed.reqs[0]?.session === sha256(`ilson:${claim}`),
    'a first-use key claims only the ilson session, even with inherited ids');
  // A connection that was deleted in Ilson and made again has a new id. Its workers are refused until they are bound to it.
  const [old, anew] = [connection, randomUUID()].map(id => `${id}/moved-1`);
  await sent(['key', 'issue', '--label', 'moved-1', '--rooms', 'p/x', '--bind', `ilson:${old}`], LEAD);
  const atOld = await sent(['status'], { ...engine, ILSON_AGENT: old }), unknown = await sent(['status'], { ...engine, ILSON_AGENT: anew });
  ok(atOld.code === 0 && unknown.code === 1 && !unknown.reqs.length && unknown.stderr.includes(`ilson:${anew}.`),
    'a worker of a new ilson connection is refused and told its id');
  const again = await sent(['key', 'bind', '--label', 'moved-1', '--to', `ilson:${anew}`], LEAD);
  const back = await sent(['status'], { ...engine, ILSON_AGENT: anew });
  ok(again.code === 0 && back.code === 0 && back.reqs[0]?.auth === atOld.reqs[0]?.auth, 'binding it again brings back the same key');

  const fileURL = URL_ + '?from=file';
  writeFileSync(join(home, 'url'), fileURL + '\n');
  const cleanEnv = {
    SystemRoot: process.env.SystemRoot ?? '/', SystemDrive: process.env.SystemDrive ?? 'C:',
    PATH: join(process.env.SystemRoot ?? '/', 'System32'), TEMP: home, TMP: home, MADANG_HOME: home, MADANG_URL: URL_, ILSON_AGENT: agent,
  };
  // On Windows libuv restores USERPROFILE and other variables even with a custom env.
  // Remove those extras in the child before Node evaluates the client.
  async function namedMail(argv, env = cleanEnv, preload = []) {
    assert(home && env.MADANG_HOME === home && existsSync(home));
    assert.equal(readFileSync(join(home, 'url'), 'utf8').trim(), fileURL);
    const clear = `
      const expected = ${JSON.stringify(env)};
      for (const k of Object.keys(process.env)) if (!Object.hasOwn(expected, k)) delete process.env[k];
      if (!process.env.MADANG_HOME || Object.keys(process.env).length !== Object.keys(expected).length ||
          Object.keys(expected).some(k => process.env[k] !== expected[k])) throw Error('unexpected child environment');
      const send = globalThis.fetch;
      globalThis.fetch = (url, options) => {
        if (url !== ${JSON.stringify(env.MADANG_URL ?? fileURL)}) throw Error('unexpected endpoint');
        return send(url, options);
      };
    `;
    const n = requests.length;
    const result = await runNode(['--import', 'data:text/javascript,' + encodeURIComponent(clear), ...preload, cli, 'mail', ...argv], env);
    return { ...result, reqs: requests.slice(n) };
  }
  const page = { messages: [{ id: 'm3', seq: 3 }], nextSeq: 3, more: false, release: false };
  canned.mail_read = canned.mail_wait = page;
  canned.mail_send = { id: 'm4', seq: 4, recipient: { state: 'asleep' } };
  const read = ['read', '--job', 'p/x'];
  // The only client without an override. Both URLs terminate at this loopback fake.
  const fileEnv = { ...cleanEnv };
  delete fileEnv.MADANG_URL;
  const fromFile = await namedMail(read, fileEnv);
  ok(fromFile.code === 0 && fromFile.reqs.length === 1 && fromFile.reqs[0].name === 'mail_read' && fromFile.reqs[0].auth === ilsonAuth &&
    paths.at(-1) === '/mcp?from=file', 'cleared child sends mail_read to the temporary url file endpoint');
  const overridden = await namedMail(read);
  ok(overridden.code === 0 && overridden.reqs.length === 1 && paths.at(-1) === '/mcp', 'MADANG_URL takes precedence over the url file');
  const namedFull = await namedMail([...read, '--view', 'room', '--full']);
  ok(namedFull.code === 0 && same(JSON.parse(namedFull.stdout), page) && !Object.hasOwn(lastArgs(namedFull), 'full'),
    'restricted mail --full keeps the raw page without forwarding the flag');
  const wait = ['wait', '--job', 'p/x', '--after', '2'];
  const send = ['send', '--job', 'p/x', '--to', 'pc', '--kind', 'REPORT', '--crid', 'result-1', '--body', 'line 1\n--root'];
  for (const argv of [read, [...read, '--after', '2', '--view', 'inbox'], [...read, '--view', 'room'], [...read, '--view', 'handover'],
    wait, [...wait, '--seconds', '540'], [...send, '--reply-to', 'm3']]) {
    const normal = await sent(argv[0] === 'wait' ? [...wait, '--timeout', argv[6] ?? '20'] : argv, engine);
    const result = await namedMail(argv);
    ok(result.code === 0 && result.stdout === normal.stdout && result.reqs.length === 1 && result.reqs[0].auth === ilsonAuth &&
      same(result.reqs, normal.reqs), `cleared environment: mail ${argv[0]} matches ordinary JSON and request`, result.stderr);
  }
  delete canned.mail_read;
  // The fake Worker reports the time it spent polling. Advance only this client's
  // clock at the real HTTP response, including its actual requested deadline.
  // Otherwise one test sleeps for 18 s and a busy PC can lose even a zero-second poll.
  const pollClock = withTimers(`
    mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
    // AbortSignal.timeout uses a native timer that MockTimers does not replace.
    AbortSignal.timeout = ms => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException('Timed out', 'TimeoutError')), ms);
      return c.signal;
    };
    let passed = 0;
    performance.now = () => passed;
    const fetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const response = await fetch(url, options);
      const elapsed = Number(response.headers.get('X-Test-Elapsed'));
      if (elapsed) {
        passed += elapsed;
        mock.timers.tick(elapsed);
        options.signal.throwIfAborted();
      }
      mock.timers.setTime(Date.now() + 86400e3); // Somebody sets the clock of the PC ahead. No time has passed for the wait.
      return response;
    };
  `);
  canned.mail_wait = ({ timeoutSeconds }) => ({
    messages: [], nextSeq: 2, timedOut: true, release: true, releaseReason: 'idle', __elapsed: timeoutSeconds * 1000 + 50,
  });
  for (const seconds of ['20', '1', '2']) {
    const start = requests.length;
    const results = await Promise.all([runNode([...pollClock, cli, ...wait, '--timeout', seconds], { ...baseEnv(), ...engine }),
      namedMail([...wait, '--seconds', seconds], cleanEnv, pollClock)]);
    const polls = requests.slice(start);
    ok(polls.length === 2 && polls.every(r => r.args.timeoutSeconds === (seconds === '20' ? 18 : Number(seconds) - 1)),
      `both forms leave time to inspect the first poll in a ${seconds}-second wait`);
    for (const [index, result] of results.entries()) {
      const response = result.code === 0 && JSON.parse(result.stdout);
      ok(response.release && response.releaseReason === 'idle' && response.next === null,
        `${index ? 'mail wait' : 'wait'} returns an idle release in one ${seconds}-second wait`, result.stderr);
    }
  }
  const validId = await namedMail(send.with(8, '😀'.repeat(63) + 'x\u0080'));
  ok(validId.code === 0 && lastArgs(validId).clientRequestId.length === 128, 'mail accepts 128 UTF-16 units including U+0080');
  delete canned.mail_wait;
  delete canned.mail_send;
  for (const env of [LEAD, { ...engine, ILSON_AGENT: '' }]) {
    const missing = await sent(['mail', ...read], env);
    ok(missing.code === 1 && !missing.reqs.length && missing.stderr.trim() === 'madang: mail requires ILSON_AGENT',
      'mail requires nonempty ILSON_AGENT despite other credentials');
  }
  const invalid = await sent(['mail', ...read, '--root'], { ILSON_AGENT: 'unbound', MADANG_HOME: join(home, 'absent') });
  ok(invalid.code === 1 && !invalid.reqs.length && invalid.stderr.trim() === 'madang: unknown option for mail read',
    'mail checks the entire suffix before looking up the binding');
  for (const [argv, error] of [
    ...[[], ['run'], ['key'], ['room'], ['constructor'], ['__proto__']].map(args => [args, 'usage: madang mail read|wait|send|status ...']),
    ...['--root', '--as', '--key-file', '--for', '--limit', '--seconds', '--__proto__', '--constructor', '--bad\noption', '--']
      .map(flag => [[...read, flag, 'a1'], 'unknown option for mail read']),
    ...['--timeout', '--idle', '--view'].map(flag => [[...wait, flag, '1'], 'unknown option for mail wait']),
    ...['--body-file', '--wake', '--wait', '--wait-reply', '--from', '--supersedes', '--after']
      .map(flag => [[...send, flag, 'x'], 'unknown option for mail send']),
    [[...read, 'extra'], 'mail takes no extra positional arguments'],
    [[...read, '--job', 'p/x'], 'repeated option --job'],
    [[...read, '--full', '--full'], 'repeated option --full'], [[...read, '--full', 'yes'], 'mail takes no extra positional arguments'],
    [[...send, '--body', 'two'], 'repeated option --body'],
    [[...wait, '--seconds'], '--seconds needs a value'],
    [['read', '--job', '--view', 'room'], '--job needs a value'],
    [['read'], 'mail read needs --job'], [wait.slice(0, 3), 'mail wait needs --after'],
    ...[1, 3, 5, 7, 9].map(i => [send.filter((_, j) => j !== i && j !== i + 1), 'mail send needs ' + send[i]]),
    [['read', '--job', '../x'], 'invalid --job'], [['read', '--job', 'x'.repeat(97)], 'invalid --job'],
    ...['-1', '1.5', '1e2', '9007199254740992'].map(n => [[...read, '--after', n], '--after must be a whole number >= 0']),
    [[...read, '--view', 'other'], '--view must be inbox, room or handover'],
    ...['0', '541', '3.5', 'NaN'].map(n => [[...wait, '--seconds', n], '--seconds must be a whole number from 1 to 540']),
    [send.with(4, 'bad/label'), 'invalid --to label'],
    [send.with(6, 'INSTRUCTION'), '--kind must be one of REPORT, QUESTION, ACK, DONE, BLOCKED'],
    [send.with(8, 'x'.repeat(129)), 'invalid --crid'], [send.with(8, 'bad id'), 'invalid --crid'],
    ...['😀'.repeat(65), 'x\u001f', 'x\u007f', 'x\u00a0'].map(id => [send.with(8, id), 'invalid --crid']),
    [send.with(10, '---\nreport'), '--body needs a value'],
    [send.with(10, ''), '--body needs a value'], [send.with(10, '界'.repeat(5462)), '--body exceeds 16384 bytes'],
    [[...send, '--reply-to', 'm0'], 'invalid --reply-to message id'],
  ]) {
    const result = await namedMail(argv);
    ok(result.code === 1 && !result.stdout && !result.reqs.length && result.stderr.trimEnd() === 'madang: ' + error,
      `mail refuses before sending: ${error} (${JSON.stringify(argv).slice(0, 90)})`, result.stderr);
  }

  // An agent key belongs to no Dot.
  ok(!('dot' in kiArgs) && !('dot' in JSON.parse(ki.stdout)), 'key issue sends and prints no dot');

  // ---------- a re-issued label does not move an old session's binding ----------
  const r1 = await sent(['key', 'issue', '--label', 'a2', '--rooms', 'p/x', '--bind', 't3:sessA'], LEAD);
  const r2 = await sent(['key', 'issue', '--label', 'a2', '--rooms', 'p/x', '--bind', 't3:sessB'], LEAD);
  const kA = readKey(lastArgs(r1).keyId);
  const kB = readKey(lastArgs(r2).keyId);
  ok(kA.keyId !== kB.keyId && r1.code === 0 && r2.code === 0, 'two keys issued for label a2');
  const sa = await sent(['status'], { T3CODE_THREAD_ID: 'sessA' });
  const sb = await sent(['status'], { T3CODE_THREAD_ID: 'sessB' });
  ok(sa.reqs[0]?.auth === `Bearer ${kA.token}` && sb.reqs[0]?.auth === `Bearer ${kB.token}`, 'each session keeps the key it was bound to after the label is re-issued');
  const asNew = await sent(['status', '--as', 'a2'], {});
  ok(asNew.reqs[0]?.auth === `Bearer ${kB.token}`, '--as picks the newest key for the label');
  // A label from standing configuration (MADANG_AGENT) must not carry the old session over to the new key.
  const envOld = await sent(['status'], { T3CODE_THREAD_ID: 'sessA', MADANG_AGENT: 'a2' });
  ok(envOld.code !== 0 && envOld.reqs.length === 0 && /bound to another session/.test(envOld.stderr), 'MADANG_AGENT in the old session does not get the key re-issued for another session', envOld.stderr.trim());
  const envNone = await sent(['status'], { MADANG_AGENT: 'a2' });
  ok(envNone.code !== 0 && envNone.reqs.length === 0, 'MADANG_AGENT without a session id does not get a key bound to sessions');
  const envNew = await sent(['status'], { T3CODE_THREAD_ID: 'sessB', MADANG_AGENT: 'a2' });
  ok(envNew.reqs[0]?.auth === `Bearer ${kB.token}`, 'MADANG_AGENT in the session the key is bound to works');
  // The sessions are part of the key file (one write with the token), so a missing binding file changes nothing.
  ok(same(kB.sessions, [sha256('t3:sessB')]) && same(readKey(a1.keyId).sessions, [sha256('paseo:pz1')]), 'the key file records the sessions it was issued for or bound to');
  const bB = join(home, 'bindings', `${sha256('t3:sessB')}.json`);
  const bBText = readFileSync(bB, 'utf8');
  rmSync(bB);
  const envGap = await sent(['status'], { T3CODE_THREAD_ID: 'sessA', MADANG_AGENT: 'a2' });
  ok(envGap.code !== 0 && envGap.reqs.length === 0 && /bound to another session/.test(envGap.stderr), 'a key issued with --bind is refused to the old session even while its binding file is missing', envGap.stderr.trim());
  writeFileSync(bB, bBText);
  // A key file that does not say which sessions it is for is refused, also in the session its binding file names.
  writeKey({ ...kB, sessions: undefined });
  for (const [host, env] of [['sessA', { MADANG_AGENT: 'a2' }], ['sessB', { MADANG_AGENT: 'a2' }], ['sessB', {}]]) {
    const r = await sent(['status'], { T3CODE_THREAD_ID: host, ...env });
    ok(r.code !== 0 && r.reqs.length === 0 && /does not say which sessions/.test(r.stderr), 'a key file without a sessions list is refused', r.stderr.trim());
  }
  writeKey(kB);
  ok(same(readKey(a1.keyId).sessions?.length, 1) && Array.isArray(readKey(leadId).sessions), 'an issued key carries the sessions list in its key file');

  // ---------- expired keys are reported ----------
  writeKey({ keyId: 'expired001', kind: 'agent', label: 'old1', rooms: ['p/x'], expiresAt: new Date(Date.now() - 60e3).toISOString(), token: mkToken('expired001'), issuedAt: new Date().toISOString() });
  writeBinding('t3', 'sessE', 'expired001');
  const ex1 = await sent(['status'], { T3CODE_THREAD_ID: 'sessE', PASEO_AGENT_ID: 'pz1' });
  ok(ex1.code !== 0 && ex1.reqs.length === 0 && /expired/.test(ex1.stderr), 'a bound expired key is reported as expired (no fallback to the Paseo binding)', ex1.stderr.trim());
  const ex2 = await sent(['status', '--as', 'old1'], {});
  ok(ex2.code !== 0 && ex2.reqs.length === 0 && /expired/.test(ex2.stderr), '--as with only an expired key reports it expired', ex2.stderr.trim());

  // ---------- atomic writes leave no temp files ----------
  const temps = [...keyFiles(), ...readdirSync(join(home, 'bindings'))].filter((f) => f.startsWith('.') || f.endsWith('.tmp'));
  ok(temps.length === 0, 'key and binding writes leave no temp files', temps.join(','));

  // ---------- stdio bridge ----------
  const bridges = [];
  const startBridge = (env, extra = [], client = 'other-client') => {
    const child = spawn(process.execPath, [cli, 'mcp', ...extra], { env: { ...baseEnv(), MADANG_KEY_FILE: join(home, 'pc-key'), ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    bridges.push(child);
    const waiting = new Map();
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        const m = JSON.parse(buf.slice(0, i));
        waiting.get(m.id)?.(m);
      }
    });
    let n = 0;
    return (method, params) =>
      new Promise((resolve) => {
        const rid = ++n;
        waiting.set(rid, resolve);
        child.stdin.write(mcpRequest(method, params, rid, client).body + '\n');
      });
  };
  try {
    const br = startBridge({ T3CODE_THREAD_ID: 'sessA' }, ['--root']);
    const init = await br('server/discover');
    const about = init.result?._meta?.[META.server];
    const instr = init.result?.instructions ?? '';
    ok(same(init.result?.supportedVersions, [PROTOCOL]) && instr.includes('owner_instruction') && instr.includes('owner_answer'), 'bridge answers server/discover');
    const root = join(cli, '..');
    const pkgVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    const version = await sent(['--version']);
    ok(version.code === 0 && version.stdout.trim() === pkgVersion && !version.reqs.length &&
      JSON.parse(connected.stdout).clientVersion === pkgVersion, '--version works offline and agrees with the client version in status');
    const lockVersion = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).version;
    const serverVersion = /const SERVER_VERSION = '([^']+)'/.exec(readFileSync(join(root, 'src', 'mcp', 'server.ts'), 'utf8'))?.[1];
    ok(
      about?.version === pkgVersion && serverVersion === pkgVersion && lockVersion === pkgVersion,
      'one version everywhere: the bridge, the server source, package.json and package-lock.json',
      JSON.stringify({ bridge: about?.version, server: serverVersion, package: pkgVersion, lock: lockVersion }),
    );
    ok(/per room and per view/.test(instr) && /authorization error/.test(instr) && /final/.test(instr) && !/from a lead/.test(instr) && !/If mail_wait fails, retry/.test(instr), 'bridge instructions: read positions per room and view, authorization errors final, no "lead is material" claim');
    ok(/not enrolled, room closed\) is final: report it to whoever launched you and stop\./.test(instr) && !/exception|your shell|\blink\b/i.test(instr), 'bridge instructions: "not enrolled" is final and no command is to be run in a shell');
    const tl = await br('tools/list', {});
    const tools = tl.result?.tools ?? [];
    ok(tools.map((t) => t.name).join(',') === 'mail_send,mail_read,mail_wait,mail_status', 'bridge lists its four tools');
    ok('job' in (tools[3]?.inputSchema?.properties ?? {}) && !('for' in tools[1].inputSchema.properties) && !('fromLabel' in tools[0].inputSchema.properties), 'bridge schemas: mail_status takes job; no for or fromLabel');
    ok(tools[2].inputSchema.properties.busy?.type === 'boolean' && tools[3].description.includes('running'), 'the bridge describes busy waits and running agents');

    const firstArgs = ['key', 'issue', '--label', 'shell1', '--rooms', 'p/x', '--bind', 'first'];
    const firstIssue = await sent(firstArgs, LEAD);
    const shellKey = readKey(lastArgs(firstIssue).keyId);
    ok(firstIssue.code === 0 && lastArgs(firstIssue).firstUse && shellKey.firstUse && !shellKey.sessions.length &&
      !firstIssue.stdout.includes(shellKey.token), '--bind first issues a first-use key without a local binding');
    for (const invalid of [[...firstArgs, '--bind', 't3:other'], ['key', '--bind', 'codex:other', ...firstArgs.slice(1)], ['lead', ...firstArgs.slice(1)]]) {
      const refused = await sent(invalid, LEAD);
      ok(refused.code === 1 && !refused.reqs.length && /--bind first/.test(refused.stderr), `refused before sending: ${invalid.join(' ')}`);
    }
    const shellStatus = ['status', '--as', 'shell1'];
    const noSession = await sent(shellStatus);
    ok(noSession.code === 1 && !noSession.reqs.length && /needs a session id/.test(noSession.stderr), 'a first-use key needs a session before any request');
    const shellEnv = { CODEX_THREAD_ID: 'thread-one' };
    const codexStatus = await sent(shellStatus, shellEnv);
    const t3Status = await sent(shellStatus, { ...shellEnv, T3CODE_THREAD_ID: 't3-one', PASEO_AGENT_ID: 'pz-one' });
    const paseoStatus = await sent(['status'], { ...shellEnv, MADANG_AGENT: 'shell1', PASEO_AGENT_ID: 'pz-one' });
    ok(codexStatus.reqs[0]?.session === sha256('codex:thread-one') && t3Status.reqs[0]?.session === sha256('t3:t3-one') &&
      paseoStatus.reqs[0]?.session === sha256('paseo:pz-one') &&
      requests.every((req) => !req.session || req.auth === `Bearer ${shellKey.token}` || req === claimed.reqs[0]),
      'only first-use credentials send Madang-Session, in T3, Paseo, Codex order');
    canned.mail_status = { __http: 403, description: 'this key is bound to another session' };
    const otherSession = await sent(shellStatus, shellEnv);
    delete canned.mail_status;
    ok(otherSession.code === 1 && /bound to another session/.test(otherSession.stderr), 'the CLI explains a server session refusal');
    const shellBridge = startBridge(shellEnv, ['--as', 'shell1']);
    const beforeBridge = requests.length;
    const bridgeRefusal = await shellBridge('tools/call', { name: 'mail_status', arguments: {} });
    ok(bridgeRefusal.result?.isError && /command-line client/.test(bridgeRefusal.result.content[0].text) && requests.length === beforeBridge,
      'the bridge refuses a first-use key locally');

    let n = requests.length;
    const bad = await br('tools/call', { name: 'mail_send', arguments: { to: 'pc', kind: 'INSTRUCTION', job: 'p/x', body: 'x' } });
    ok(bad.result?.isError === true && requests.length === n, 'bridge refuses a non-material kind locally');

    n = requests.length;
    const snd = await br('tools/call', { name: 'mail_send', arguments: { to: 'pc', kind: 'REPORT', job: 'p/x', body: 'hi', fromLabel: 'pc', for: 'pc' } });
    const sReq = requests.slice(n)[0];
    ok(snd.result?.isError !== true && sReq?.name === 'mail_send' && !('fromLabel' in sReq.args) && !('for' in sReq.args) && sReq.args.clientRequestId, 'bridge mail_send drops the agent\'s fromLabel and for', JSON.stringify(sReq?.args));
    ok(sReq?.auth === `Bearer ${kA.token}`, 'bridge sends with the key bound to its session, even with --root');
    // The server refuses it. A number made in its place would store the same message again with each retry.
    n = requests.length;
    await br('tools/call', { name: 'mail_send', arguments: { to: 'pc', kind: 'REPORT', job: 'p/x', body: 'hi', clientRequestId: '' } });
    ok(requests.slice(n)[0]?.args.clientRequestId === '', 'bridge passes an empty clientRequestId on');
    n = requests.length;
    canned.mail_send = { __http: 502 };
    const lost = await br('tools/call', { name: 'mail_send', arguments: { to: 'pc', kind: 'REPORT', job: 'p/x', body: 'hi' } });
    delete canned.mail_send;
    ok(lost.result?.isError && lost.result.content[0].text.includes(`may have been sent. Send the same again with clientRequestId "${requests.slice(n)[0].args.clientRequestId}"`),
      'bridge names the request ID of a send whose answer was lost', lost.result?.content?.[0]?.text);

    n = requests.length;
    await br('tools/call', { name: 'mail_read', arguments: { job: 'p/x', for: 'pc', view: 'room' } });
    const rReq = requests.slice(n)[0];
    ok(rReq?.args?.for === 'a2' && rReq.args.view === 'room', 'bridge mail_read sends the key\'s label as for, not the agent\'s', JSON.stringify(rReq?.args));

    n = requests.length;
    await br('tools/call', { name: 'mail_status', arguments: { job: 'p/x' } });
    ok(same(requests.slice(n)[0]?.args, { job: 'p/x' }), 'bridge mail_status passes job through');

    const stray = startBridge({ T3CODE_THREAD_ID: 'thr-stray' });
    n = requests.length;
    const sres = await stray('tools/call', { name: 'mail_status', arguments: {} });
    const stext = sres.result?.content?.[0]?.text ?? '';
    ok(
      sres.result?.isError === true && requests.length === n && stext.includes('t3:thr-stray') && /ask the lead to enroll this session/i.test(stext) && !/madang (key|lead)|--root|--bind|--as/.test(stext),
      'unenrolled bridge reports only its host id and to ask the lead',
      stext,
    );

    for (const [what, env, extra] of [['MADANG_AGENT', { T3CODE_THREAD_ID: 'sessA', MADANG_AGENT: 'a2' }, []], ['--as', { T3CODE_THREAD_ID: 'sessA' }, ['--as', 'a2']]]) {
      const carried = startBridge(env, extra);
      n = requests.length;
      const cres = await carried('tools/call', { name: 'mail_status', arguments: {} });
      ok(cres.result?.isError === true && requests.length === n && /bound to another session/.test(cres.result?.content?.[0]?.text ?? ''), `bridge with ${what} for a label re-issued to another session sends nothing`, cres.result?.content?.[0]?.text);
    }
    const ownBridge = startBridge({ T3CODE_THREAD_ID: 'sessB', MADANG_AGENT: 'a2' });
    n = requests.length;
    await ownBridge('tools/call', { name: 'mail_status', arguments: {} });
    ok(requests.slice(n)[0]?.auth === `Bearer ${kB.token}`, 'bridge with MADANG_AGENT in the bound session uses that key');

    // ---------- Codex: the session id comes with each tool call, not from the environment ----------
    const CODEX = 'codex-mcp-client';
    const asThread = (threadId) => ({ name: 'mail_status', arguments: {}, _meta: { threadId, sessionId: `session-of-${threadId}`, 'x-codex-turn-metadata': { thread_id: `turn-of-${threadId}` } } });
    const engineBridge = startBridge(engine, [], CODEX);
    await engineBridge('tools/call', asThread('inherited'));
    ok(requests.at(-1).auth === ilsonAuth, 'ilson also overrides Codex metadata in the bridge');
    const wrongBridge = startBridge({ ...engine, ILSON_AGENT: `${connection}/lead` });
    n = requests.length;
    const wrongCall = await wrongBridge('tools/call', asThread('inherited'));
    ok(wrongCall.result?.isError && /requires an agent key/.test(wrongCall.result.content[0].text) && requests.length === n,
      'the bridge refuses an ilson binding to a lead key');
    const cx = startBridge({}, [], CODEX);
    n = requests.length;
    const cxNo = await cx('tools/call', asThread('cx-thread-1'));
    const cxNoText = cxNo.result?.content?.[0]?.text ?? '';
    ok(
      cxNo.result?.isError === true && requests.length === n && cxNoText === 'This session is not enrolled in madang. Host id: codex:cx-thread-1. Ask the lead to enroll this session.',
      'Codex bridge, not enrolled: names codex:<thread id> and the lead, and no command to run; nothing sent',
      cxNoText,
    );
    const cxIssue = await sent(['key', 'issue', '--label', 'cx1', '--rooms', 'p/x', '--bind', 'codex:cx-thread-1'], {}, true);
    const kCx = readKey(JSON.parse(cxIssue.stdout).keyId);
    ok(cxIssue.code === 0 && JSON.parse(cxIssue.stdout).bound === 'codex:cx-thread-1', 'key issue --bind codex:<thread id>', cxIssue.stderr);
    n = requests.length;
    const cxYes = await cx('tools/call', asThread('cx-thread-1'));
    ok(cxYes.result !== undefined && cxYes.error === undefined && cxYes.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kCx.token}`, 'Codex bridge uses the key bound to the thread id of the call (bound after the bridge started)', cxYes.result?.content?.[0]?.text);
    n = requests.length;
    const cxOther = await cx('tools/call', asThread('cx-thread-2'));
    ok(cxOther.result?.isError === true && requests.length === n && (cxOther.result?.content?.[0]?.text ?? '').includes('codex:cx-thread-2'), 'the same bridge process refuses a call that carries another thread id');
    n = requests.length;
    const cxBare = await cx('tools/call', { name: 'mail_status', arguments: {} });
    ok(cxBare.result?.isError === true && requests.length === n && (cxBare.result?.content?.[0]?.text ?? '').includes('none found'), 'a Codex call without a thread id is not enrolled');
    n = requests.length;
    const cxArg = await cx('tools/call', { name: 'mail_status', arguments: { threadId: 'cx-thread-1', _meta: { threadId: 'cx-thread-1' } } });
    ok(cxArg.result?.isError === true && requests.length === n, 'a thread id inside the tool arguments (what a model can write) is ignored');
    n = requests.length;
    const cxSess = await cx('tools/call', { name: 'mail_status', arguments: {}, _meta: { sessionId: 'cx-thread-1', 'x-codex-turn-metadata': { thread_id: 'cx-thread-1' } } });
    ok(cxSess.result?.isError === true && requests.length === n && (cxSess.result?.content?.[0]?.text ?? '').includes('none found'), 'only _meta.threadId counts: the enrolled id in sessionId or in the turn metadata is not used');

    // The bridge's own CODEX_THREAD_ID (inherited, not the caller's) is never a session id.
    const inherited = startBridge({ CODEX_THREAD_ID: 'cx-thread-1' }, [], CODEX);
    n = requests.length;
    const inhOther = await inherited('tools/call', asThread('cx-thread-2'));
    const inhOtherText = inhOther.result?.content?.[0]?.text ?? '';
    const inhBare = await inherited('tools/call', { name: 'mail_status', arguments: {} });
    ok(
      inhOther.result?.isError === true && inhOtherText.includes('Host id: codex:cx-thread-2.') && !inhOtherText.includes('cx-thread-1') && inhBare.result?.isError === true && (inhBare.result?.content?.[0]?.text ?? '').includes('none found') && requests.length === n,
      'a Codex bridge that inherited an enrolled CODEX_THREAD_ID does not use it: another thread, or a call without one, is not enrolled',
      inhOtherText,
    );
    const inhPlain = startBridge({ CODEX_THREAD_ID: 'cx-thread-1' });
    n = requests.length;
    const inhPlainRes = await inhPlain('tools/call', asThread('cx-thread-1'));
    ok(inhPlainRes.result?.isError === true && requests.length === n && (inhPlainRes.result?.content?.[0]?.text ?? '').includes('none found'), 'a bridge for a client that is not Codex does not use an inherited CODEX_THREAD_ID either');
    const inhAmbient = startBridge({ CODEX_THREAD_ID: 'cx-thread-1', MADANG_AGENT: 'cx1' }, [], CODEX);
    n = requests.length;
    const inhAmbOther = await inhAmbient('tools/call', asThread('cx-thread-2'));
    const inhAmbBare = await inhAmbient('tools/call', { name: 'mail_status', arguments: {} });
    ok(
      [inhAmbOther, inhAmbBare].every((r) => r.result?.isError === true && /bound to another session/.test(r.result?.content?.[0]?.text ?? '')) && requests.length === n,
      'MADANG_AGENT for a key bound to a Codex thread: an inherited CODEX_THREAD_ID does not let another call through',
    );

    const notCodex = startBridge({});
    n = requests.length;
    const ncRes = await notCodex('tools/call', asThread('cx-thread-1'));
    ok(ncRes.result?.isError === true && requests.length === n && (ncRes.result?.content?.[0]?.text ?? '').includes('none found'), '_meta.threadId from a client that is not Codex is ignored');
    const cxAmbient = startBridge({ MADANG_AGENT: 'cx1' }, [], CODEX);
    n = requests.length;
    const caOther = await cxAmbient('tools/call', asThread('cx-thread-2'));
    ok(caOther.result?.isError === true && requests.length === n && /bound to another session/.test(caOther.result?.content?.[0]?.text ?? ''), 'MADANG_AGENT for a key bound to a Codex thread: another thread sends nothing');
    n = requests.length;
    const caOwn = await cxAmbient('tools/call', asThread('cx-thread-1'));
    ok(caOwn.result !== undefined && caOwn.error === undefined && caOwn.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kCx.token}`, 'MADANG_AGENT for a key bound to a Codex thread: that thread uses it');

    // The lead enrolls a Codex thread: the first call names the id, key bind carries it to the agent's key.
    const bindingPath = (host, id) => join(home, 'bindings', `${sha256(`${host}:${id}`)}.json`);
    const readBinding = (host, id) => JSON.parse(readFileSync(bindingPath(host, id), 'utf8'));
    const errText = (r) => (r.result?.isError === true ? (r.result.content?.[0]?.text ?? '') : '');
    const lkIssue = await sent(['key', 'issue', '--label', 'cx2', '--rooms', 'p/x', '--bind', 't3:sessCx'], {}, true);
    const kLk = readKey(JSON.parse(lkIssue.stdout).keyId);
    n = requests.length;
    const lbNo = await cx('tools/call', asThread('cx-thread-3'));
    const lb = await sent(['key', 'bind', '--label', 'cx2', '--to', 'codex:cx-thread-3'], {});
    ok(
      lkIssue.code === 0 && errText(lbNo).includes('Host id: codex:cx-thread-3.') && lb.code === 0 && lb.reqs.length === 0 && requests.length === n && JSON.parse(lb.stdout).keyId === kLk.keyId && JSON.parse(lb.stdout).bound === 'codex:cx-thread-3',
      'the lead binds the Codex thread named by the "not enrolled" answer to the agent\'s key, without a network call',
      lb.stderr || errText(lbNo),
    );
    ok(
      readKey(kLk.keyId).token === kLk.token && same(readKey(kLk.keyId).sessions, [sha256('t3:sessCx'), sha256('codex:cx-thread-3')]) && same(readBinding('codex', 'cx-thread-3'), { host: 'codex', id: 'cx-thread-3', keyId: kLk.keyId }),
      'key bind records exactly the Codex thread in the key file, keeps the token and writes the binding',
      JSON.stringify(readKey(kLk.keyId).sessions),
    );
    n = requests.length;
    const lbYes = await cx('tools/call', asThread('cx-thread-3'));
    ok(lbYes.result !== undefined && lbYes.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kLk.token}`, 'after key bind the same Codex bridge uses that key on the next call');
    // The link command is gone: running it changes nothing. (key bind is still a local command; see the README.)
    n = requests.length;
    const noLink = await run(['link'], { T3CODE_THREAD_ID: 'sessCx', CODEX_THREAD_ID: 'cx-thread-4' });
    const noLinkCall = await cx('tools/call', asThread('cx-thread-4'));
    ok(
      noLink.code === 2 && /^usage: madang /.test(noLink.stderr) && !/link/.test(noLink.stderr) && !existsSync(bindingPath('codex', 'cx-thread-4')) && same(readKey(kLk.keyId).sessions, [sha256('t3:sessCx'), sha256('codex:cx-thread-3')]) && errText(noLinkCall).includes('Host id: codex:cx-thread-4.') && requests.length === n,
      'there is no link command: a shell with an enrolled T3 session and a Codex thread id changes nothing, and the thread stays not enrolled',
      noLink.stderr.trim(),
    );
    // A thread whose earlier key was revoked: the call says so, and key bind gives it the new key.
    const cxdIssue = await sent(['key', 'issue', '--label', 'cxd', '--rooms', 'p/x', '--bind', 'codex:cx-thread-8'], {}, true);
    const cxdId = cxdIssue.code === 0 ? JSON.parse(cxdIssue.stdout).keyId : '';
    const cxdBound = cxdIssue.code === 0 && readBinding('codex', 'cx-thread-8').keyId === cxdId;
    const cxdRevoke = await sent(['key', 'revoke', '--label', 'cxd'], {}, true);
    n = requests.length;
    const goneCall = await cx('tools/call', asThread('cx-thread-8'));
    const reBind = await sent(['key', 'bind', '--label', 'cx2', '--to', 'codex:cx-thread-8'], {});
    const reCall = await cx('tools/call', asThread('cx-thread-8'));
    ok(
      cxdBound && cxdRevoke.code === 0 && !existsSync(join(home, 'keys', `${cxdId}.json`)) && /no longer on this PC \(revoked\)/.test(errText(goneCall)) && reBind.code === 0 && readBinding('codex', 'cx-thread-8').keyId === kLk.keyId && reCall.result !== undefined && reCall.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kLk.token}`,
      'a Codex thread whose key was revoked sends nothing until the lead binds it again; then it uses the new key',
      reBind.stderr || errText(goneCall),
    );
    // key bind moves a thread to another key: the binding decides, so the key it left stops accepting it.
    const mvIssue = await sent(['key', 'issue', '--label', 'cxm', '--rooms', 'p/x', '--bind', 'codex:cx-thread-9'], {}, true);
    const kMv = readKey(JSON.parse(mvIssue.stdout).keyId);
    const mvAmbient = startBridge({ MADANG_AGENT: 'cxm' }, [], CODEX);
    n = requests.length;
    const mvBefore = await mvAmbient('tools/call', asThread('cx-thread-9'));
    const mvBeforeOk = mvBefore.result !== undefined && mvBefore.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kMv.token}`;
    const mv = await sent(['key', 'bind', '--label', 'cx2', '--to', 'codex:cx-thread-9'], {});
    n = requests.length;
    const mvAfter = await mvAmbient('tools/call', asThread('cx-thread-9'));
    const mvRefused = /bound to another session/.test(errText(mvAfter)) && requests.length === n;
    const mvPlain = await cx('tools/call', asThread('cx-thread-9'));
    ok(
      mvIssue.code === 0 && mvBeforeOk && mv.code === 0 && readKey(kMv.keyId).sessions.includes(sha256('codex:cx-thread-9')) && mvRefused && mvPlain.result !== undefined && mvPlain.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kLk.token}`,
      'after key bind moves a Codex thread, the key it left refuses it through MADANG_AGENT although its file still lists it; the thread uses the new key',
      JSON.stringify({ mvBeforeOk, mvRefused, after: errText(mvAfter) }),
    );
    // A bind that stopped between its two writes: the key file lists the thread, the binding still names the other key.
    writeKey({ ...readKey(kMv.keyId), sessions: [...readKey(kMv.keyId).sessions, sha256('codex:cx-thread-3')] });
    n = requests.length;
    const halfAmbient = await mvAmbient('tools/call', asThread('cx-thread-3'));
    const halfPlain = await cx('tools/call', asThread('cx-thread-3'));
    ok(
      /bound to another session/.test(errText(halfAmbient)) && halfPlain.result !== undefined && halfPlain.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kLk.token}`,
      'a thread that one key file lists while its binding names another key is on the key its binding names, and only there',
      errText(halfAmbient),
    );
    // A damaged binding is an error on every path, never a reason to fall back to a key that lists the thread.
    const goodBinding = readFileSync(bindingPath('codex', 'cx-thread-9'), 'utf8');
    writeFileSync(bindingPath('codex', 'cx-thread-9'), '{ not json');
    n = requests.length;
    const dmgPlain = await cx('tools/call', asThread('cx-thread-9'));
    const dmgAmbient = await mvAmbient('tools/call', asThread('cx-thread-9'));
    ok(
      [dmgPlain, dmgAmbient].every((r) => /The binding of codex:cx-thread-9 is damaged/.test(errText(r))) && requests.length === n,
      'a damaged binding of a Codex thread: nothing is sent, with or without MADANG_AGENT',
      `${errText(dmgPlain)} | ${errText(dmgAmbient)}`,
    );
    const oddBindings = [{ host: 'codex', id: 'cx-thread-9', keyId: [kLk.keyId] }, { host: 'codex', id: 'cx-thread-9' }];
    const oddTexts = [];
    n = requests.length;
    for (const b of oddBindings) {
      writeFileSync(bindingPath('codex', 'cx-thread-9'), JSON.stringify(b));
      oddTexts.push(errText(await cx('tools/call', asThread('cx-thread-9'))));
    }
    ok(oddTexts.every((t) => /The binding of codex:cx-thread-9 is damaged/.test(t)) && requests.length === n, 'a binding whose keyId is a list or is missing is damaged; nothing sent', oddTexts.join(' | '));
    writeFileSync(bindingPath('codex', 'cx-thread-9'), goodBinding);
    // The binding names a key id; a file under that name that holds another key is refused.
    const swIssue = await sent(['key', 'issue', '--label', 'cxs', '--rooms', 'p/x', '--bind', 'codex:cx-thread-12'], {}, true);
    const kSw = readKey(JSON.parse(swIssue.stdout).keyId);
    writeFileSync(join(home, 'keys', `${kSw.keyId}.json`), JSON.stringify(readKey(kLk.keyId)));
    n = requests.length;
    const swCall = await cx('tools/call', asThread('cx-thread-12'));
    const swShell = await sent(['status'], { CODEX_THREAD_ID: 'cx-thread-12' });
    ok(
      swIssue.code === 0 && /holds another key/.test(errText(swCall)) && swShell.code !== 0 && /holds another key/.test(swShell.stderr) && requests.length === n,
      'a key file whose content is another key is not used for the thread bound to its name; nothing sent',
      `${errText(swCall)} | ${swShell.stderr.trim()}`,
    );
    writeKey(kSw);
    n = requests.length;
    const swBack = await cx('tools/call', asThread('cx-thread-12'));
    ok(swBack.result !== undefined && swBack.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kSw.token}`, 'with the right key file back, the thread uses its own key');
    // --as in the bridge's launch arguments, with an inherited CODEX_THREAD_ID of the enrolled thread.
    const inhAs = startBridge({ CODEX_THREAD_ID: 'cx-thread-1' }, ['--as', 'cx1'], CODEX);
    n = requests.length;
    const inhAsOther = await inhAs('tools/call', asThread('cx-thread-2'));
    const inhAsBare = await inhAs('tools/call', { name: 'mail_status', arguments: {} });
    const inhAsRefused = [inhAsOther, inhAsBare].every((r) => /bound to another session/.test(errText(r))) && requests.length === n;
    const inhAsOwn = await inhAs('tools/call', asThread('cx-thread-1'));
    ok(
      inhAsRefused && inhAsOwn.result !== undefined && inhAsOwn.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kCx.token}`,
      'bridge --as for a key bound to a Codex thread: an inherited CODEX_THREAD_ID lets no other call through; the bound thread uses the key',
      `${errText(inhAsOther)} | ${errText(inhAsBare)}`,
    );

    // A Codex bridge that finds a T3 or Paseo session in its environment: one process serves every thread, so
    // the variable says nothing about the caller and is not used.
    const kSessB = JSON.parse(readFileSync(bindingPath('t3', 'sessCx'), 'utf8'));
    const cxEnv = startBridge({ T3CODE_THREAD_ID: 'sessCx', PASEO_AGENT_ID: 'pz1' }, [], CODEX);
    n = requests.length;
    const envOwn = await cxEnv('tools/call', asThread('cx-thread-1'));
    const envOwnOk = envOwn.result !== undefined && envOwn.error === undefined && envOwn.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kCx.token}`;
    n = requests.length;
    const envStray = await cxEnv('tools/call', asThread('cx-thread-77'));
    const envBare = await cxEnv('tools/call', { name: 'mail_status', arguments: {} });
    ok(
      kSessB.keyId === kLk.keyId && envOwnOk && errText(envStray) === 'This session is not enrolled in madang. Host id: codex:cx-thread-77. Ask the lead to enroll this session.' && /Host id: none found\./.test(errText(envBare)) && requests.length === n,
      'Codex bridge with an enrolled T3CODE_THREAD_ID in its environment: each call uses the key of its own thread id; an unbound thread, or a call without one, is not enrolled',
      `${envOwnOk} | ${errText(envStray)} | ${errText(envBare)}`,
    );
    const cxEnvAmbient = startBridge({ T3CODE_THREAD_ID: 'sessCx', MADANG_AGENT: 'cx2' }, [], CODEX);
    n = requests.length;
    const envAmbStray = await cxEnvAmbient('tools/call', asThread('cx-thread-77'));
    const envAmbRefused = /bound to another session/.test(errText(envAmbStray)) && requests.length === n;
    const envAmbOwn = await cxEnvAmbient('tools/call', asThread('cx-thread-3'));
    ok(
      envAmbRefused && envAmbOwn.result !== undefined && envAmbOwn.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kLk.token}`,
      'Codex bridge with MADANG_AGENT: the T3 session in its environment does not let an unbound thread use the key; a bound thread does',
      errText(envAmbStray),
    );
    // The same environment for a client that is not Codex is the session, as before.
    const plainEnv = startBridge({ T3CODE_THREAD_ID: 'sessCx' });
    n = requests.length;
    const plainRes = await plainEnv('tools/call', asThread('cx-thread-77'));
    ok(plainRes.result !== undefined && plainRes.result.isError !== true && requests.length === n + 1 && requests[n].auth === `Bearer ${kLk.token}`, 'a bridge for another client still finds its key through T3CODE_THREAD_ID');

    // Calls on one bridge run side by side; each keeps the key of its own thread id.
    canned.mail_wait = (a) => (a.job === 'p/hold' ? { __delay: 500, messages: [], nextSeq: 0, timedOut: true } : { messages: [], nextSeq: 0, timedOut: true });
    n = requests.length;
    let slowDone = false;
    const slow = cx('tools/call', { name: 'mail_wait', arguments: { job: 'p/hold' }, _meta: { threadId: 'cx-thread-1' } }).then((r) => ((slowDone = true), r));
    const fast = await cx('tools/call', asThread('cx-thread-3'));
    const fastFirst = !slowDone;
    const slowRes = await slow;
    delete canned.mail_wait;
    const made = requests.slice(n);
    const waitReq = made.find((r) => r.name === 'mail_wait');
    const statusReq = made.find((r) => r.name === 'mail_status');
    ok(
      fastFirst && [fast, slowRes].every((r) => r.result !== undefined && r.error === undefined && r.result.isError !== true) && fast.result.structuredContent?.echo === 'mail_status' && slowRes.result.structuredContent?.timedOut === true && made.length === 2 && waitReq?.auth === `Bearer ${kCx.token}` && waitReq.args.for === 'cx1' && statusReq?.auth === `Bearer ${kLk.token}`,
      'two overlapping calls with different thread ids each use their own key',
      JSON.stringify({ fastFirst, wait: waitReq?.args, made: made.length }),
    );

    const shell = await sent(['status'], { CODEX_THREAD_ID: 'cx-thread-1' });
    ok(shell.code === 0 && shell.reqs[0]?.auth === `Bearer ${kCx.token}`, 'a command in a Codex shell without a T3 id finds the key through CODEX_THREAD_ID', shell.stderr);

    writeKey({ keyId: 'brnotok01', kind: 'agent', label: 'brn', rooms: ['p/x'], expiresAt: future() });
    const tokless = startBridge({ MADANG_AGENT: 'brn' }, ['--root']);
    n = requests.length;
    const tres = await tokless('tools/call', { name: 'mail_status', arguments: {} });
    ok(tres.result?.isError === true && requests.length === n, 'bridge with a tokenless key file sends nothing (no root fallback)', tres.result?.content?.[0]?.text);
  } finally {
    for (const c of bridges) c.kill();
  }

  // ---------- commands send the contract's actions and arguments ----------
  const cases = [
    ['key list', ['key', 'list'], { action: 'key-list' }],
    ['key rooms', ['key', 'rooms', '--label', 'a2', '--add', 'p/z,p/w', '--remove', 'p/x'], { action: 'key-rooms', label: 'a2', add: ['p/z', 'p/w'], remove: ['p/x'] }],
    ['room register', ['room', 'register', 'j/1', '--note', 'first', '--continues', 'j/0'], { action: 'room-register', job: 'j/1', note: 'first', continues: 'j/0' }],
    ['room update', ['room', 'update', 'j/1', '--note', 'second'], { action: 'room-update', job: 'j/1', note: 'second' }],
    ['room list --state', ['room', 'list', '--state', 'closed'], { action: 'room-list', state: 'closed' }],
    ['the next page of room list', ['room', 'list', '--cursor', '50'], { action: 'room-list', cursor: 50 }],
    ['room list', ['room', 'list'], { action: 'room-list' }],
    ['room close --force', ['room', 'close', 'j/1', '--force'], { action: 'room-close', job: 'j/1', force: true }],
    ['room reopen', ['room', 'reopen', 'j/1'], { action: 'room-reopen', job: 'j/1' }],
    ['admin', ['admin', 'audit', '--limit', '5'], { action: 'audit', limit: 5 }],
  ];
  for (const [what, argv, want] of cases) {
    const s = await sent(argv, LEAD);
    ok(s.code === 0 && s.reqs.length === 1 && s.reqs[0].name === 'mail_admin' && same(s.reqs[0].args, want) && s.reqs[0].auth === `Bearer ${leadKey.token}`, `${what} sends ${want.action}`, JSON.stringify(s.reqs[0]?.args) + s.stderr);
  }
  canned['mail_admin:key-rooms'] = { keyId: kB.keyId, label: 'a2', rooms: ['p/z', 'p/w'] };
  await sent(['key', 'rooms', '--label', 'a2', '--add', 'p/z,p/w', '--remove', 'p/x'], LEAD);
  ok(same(readKey(kB.keyId).rooms, ['p/z', 'p/w']) && readKey(kB.keyId).token === kB.token, 'key rooms updates the local room list and keeps the token');
  ok(same(readKey(kB.keyId).sessions, [sha256('t3:sessB')]), 'key rooms keeps the sessions list of the key file it rewrites');
  writeKey({ ...kB, rooms: ['p/z', 'p/w'] });

  canned['mail_admin:room-close'] = { job: 'j/2', closed: false, openQuestions: ['m3'], openInstructions: [] };
  const rc = await sent(['room', 'close', 'j/2'], LEAD);
  ok(rc.code !== 0 && same(lastArgs(rc), { action: 'room-close', job: 'j/2' }) && rc.stdout.includes('openQuestions'), 'room close without --force reports open items and exits non-zero', rc.stderr);

  const rst = await sent(['room', 'status', 'j/1'], LEAD);
  ok(rst.reqs[0]?.name === 'mail_status' && same(rst.reqs[0].args, { job: 'j/1' }), 'room status sends mail_status with job');

  const sd = await sent(['send', '--to', 'pc', '--kind', 'REPORT', '--job', 'j/1', '--body', 'b', '--as', 'a2'], {});
  ok(sd.reqs[0]?.name === 'mail_send' && sd.reqs[0].auth === `Bearer ${kB.token}` && sd.reqs[0].args.kind === 'REPORT' && sd.reqs[0].args.clientRequestId, 'send keeps its arguments and uses the chosen key');
  for (const [reply, lost] of [[{ __raw: '<html>sign in</html>' }, true], [{ __http: 503 }, true], [{ __http: 429 }, false], [{ __http: 401 }, false]]) {
    canned.mail_send = reply;
    const r = await sent(['send', '--to', 'pc', '--kind', 'REPORT', '--job', 'j/1', '--body', 'b', '--as', 'a2'], {});
    ok(r.code === 1 && r.reqs.length === 1 && lost === r.stderr.includes(`may have been sent. Send the same again with --crid ${r.reqs[0].args.clientRequestId}`),
      'send names the request ID when the answer was lost, and only then', r.stderr);
  }
  delete canned.mail_send;

  const blank = await sent(['send', '--to', 'pc', '--kind', 'REPORT', '--job', 'j/1', '--body', 'b', '--crid', '', '--as', 'a2'], {});
  ok(blank.reqs[0]?.args.clientRequestId === '', 'send passes an empty --crid on', JSON.stringify(blank.reqs[0]?.args));

  // A file in another encoding would be sent with other characters in it. A BOM is no part of the text.
  const bodyFile = join(home, 'body.txt'), sendFile = ['send', '--to', 'pc', '--kind', 'REPORT', '--job', 'j/1', '--body-file', bodyFile, '--as', 'a2'];
  for (const [name, bytes] of [['CP949', Buffer.from([0xc7, 0xd1, 0xb1, 0xdb])], ['UTF-16', Buffer.from('\uFEFF한글', 'utf16le')], ['UTF-16 without a BOM', Buffer.from('ab', 'utf16le')]]) {
    writeFileSync(bodyFile, bytes);
    const r = await sent(sendFile, {});
    ok(r.code === 1 && r.reqs.length === 0 && /--body-file must be UTF-8 text/.test(r.stderr), `send refuses a body file in ${name} and sends nothing`, r.stderr);
  }
  writeFileSync(bodyFile, '\uFEFF한글\n둘째 줄');
  const utf8 = await sent(sendFile, {});
  ok(utf8.code === 0 && lastArgs(utf8).body === '한글\n둘째 줄', 'send takes a UTF-8 body file as it is, without its BOM', utf8.stderr);
  const waitCmd = `node "${cli}" wait`; // Without the quotes Git Bash drops the backslashes.
  const inbox = { messages: [], nextSeq: 17, more: false, gap: false };
  canned.mail_read = inbox;
  const rd = await sent(['read', '--job', 'j/1', '--as', 'a2', '--limit', '2', '--after', '6'], {});
  ok(rd.reqs[0]?.name === 'mail_read' && rd.reqs[0].args.for === 'a2', 'read defaults --for to the key\'s label');
  ok(same(JSON.parse(rd.stdout), { ...tersePage(inbox), next: `${waitCmd} --as a2 --job j/1 --after 17` }), 'read appends the next wait with --as and the new position, without --limit');
  const rdl = await sent(['read', '--job', 'j/1', '--as', 'lead1'], {});
  ok(rdl.reqs[0]?.args?.for === 'pc' && rdl.reqs[0].auth === `Bearer ${leadKey.token}`, 'read with a lead key defaults --for to pc');
  const rdf = await sent(['read', '--job', 'j/1', '--as', 'lead1', '--for', 'lead1'], {});
  ok(rdf.reqs[0]?.args?.for === 'lead1', 'read --for overrides the default');
  const rdr = await sent(['read'], {}, true);
  ok(rdr.reqs[0]?.args?.for === 'pc' && rdr.reqs[0].auth === `Bearer ${ROOT}`, 'read --root defaults --for to pc');
  ok(JSON.parse(rdr.stdout).next === `${waitCmd} --root --after 17`, 'read --root adds neither --for nor --job by default');
  const ambient = await sent(['read', '--view', 'inbox', '--job', 'p/x'], { MADANG_AGENT: 'a1', PASEO_AGENT_ID: 'pz1' });
  const fromZero = await sent(['read', '--as', 'a1', '--job', 'p/x', '--after', '0']);
  ok(!('afterSeq' in lastArgs(ambient)) && !('afterSeq' in lastArgs(rdr)) && lastArgs(fromZero).afterSeq === 0 && lastArgs(rd).afterSeq === 6,
    'read omits an unspecified afterSeq and preserves explicit positions including zero');
  const byId = await sent(['read', '--as', 'a1', '--job', 'p/x', '--after', 'm57']);
  ok(lastArgs(byId).afterSeq === 57, 'a message ID counts as a position too');
  ok(JSON.parse(ambient.stdout).next === `${waitCmd} --job p/x --after 17`, 'read --view inbox repeats neither the view nor a label from MADANG_AGENT');
  for (const view of ['room', 'handover']) {
    const history = await sent(['read', '--view', view, '--job', 'p/x'], LEAD);
    ok(lastArgs(history).view === view && same(JSON.parse(history.stdout), tersePage(inbox)), `read --view ${view} omits only negative page flags`);
  }
  const copy = join(home, 'a copy'), spaced = join(copy, 'madang.mjs');
  for (const name of ['madang.mjs', 'data-home.mjs', 'mcp-call.mjs', 'network.mjs', 'cli']) cpSync(join(dirname(cli), name), join(copy, name), { recursive: true });
  const quoted = await run(['read', '--for', 'a1', '--job', 'p/x'], LEAD, spaced);
  ok(JSON.parse(quoted.stdout).next === `node "${spaced}" wait --for a1 --job p/x --after 17`, 'read quotes a script path with spaces and keeps an explicit --for');
  // The Windows app brings its own node.exe. Git Bash and PowerShell both start it unquoted, and a quoted one each in its own way.
  if (process.platform === 'win32') {
    const { execPath } = process, { MSYSTEM } = process.env;
    const bundled = async (script, shell) => {
      process.execPath = join(dirname(script), 'node.exe');
      if (shell) process.env.MSYSTEM = shell; else delete process.env.MSYSTEM;
      const { nextWait } = await import(pathToFileURL(join(dirname(script), 'cli', 'wait.mjs')));
      return nextWait({ as: 'a1' }, { nextSeq: 3 }).replace(process.execPath.replaceAll('\\', '/'), 'NODE').replace(script, 'SCRIPT');
    };
    const found = [await bundled(cli), await bundled(cli, 'MINGW64'), await bundled(spaced), await bundled(spaced, 'MINGW64')];
    process.execPath = execPath;
    if (MSYSTEM === undefined) delete process.env.MSYSTEM; else process.env.MSYSTEM = MSYSTEM;
    const command = '"SCRIPT" wait --as a1 --after 3';
    ok(same(found, ['NODE ', 'NODE ', '& "NODE" ', '"NODE" '].map(program => program + command)), 'the next command of the Windows app runs in Git Bash and in PowerShell', found);
  }
  canned.mail_read = { ...inbox, release: true };
  const readRelease = await sent(['read'], LEAD);
  ok(same(JSON.parse(readRelease.stdout), { ...tersePage(inbox), release: true, next: null }), 'read on release gives no next command');
  delete canned.mail_read;

  const revokeAll = await sent(['admin', 'revoke-cloud'], {}, true);
  ok(revokeAll.code === 0 && same(lastArgs(revokeAll), { action: 'revoke-cloud' }), 'revoke-cloud without a label still resets all connections');
  for (const dot of ['dot', 'dot2', 'dot9', 'dot1', 'Team_01.x-y']) {
    const one = await sent(['admin', 'revoke-cloud', '--dot', dot], {}, true);
    ok(one.code === 0 && one.reqs.length === 1 && same(lastArgs(one), { action: 'revoke-dot', dot }) &&
      one.reqs[0].auth === `Bearer ${ROOT}`, `revoke-cloud --dot ${dot} sends only the scoped action`);
  }
  for (const bad of [['--dot'], ['--dot', ''], ['--dot', 'dot/1'], ['--dot', 'dot2', '--dot', 'dot3'], ['--dot=dot2'], ['--dots', 'dot2'], ['dot2']]) {
    const result = await sent(['admin', 'revoke-cloud', ...bad], {}, true);
    ok(result.code !== 0 && !result.reqs.length, `revoke-cloud refuses ${bad.join(' ')} before any request`);
  }

  // ---------- dot enable|disable: root status revision, then one root mail_admin ----------
  {
    const REV = 'a'.repeat(64), NEXT = 'b'.repeat(64), HIDDEN = 'grant_HIDDEN_x1';
    const row = (over = {}) => ({ label: 'dot', connections: 1, subscriptions: 1, pending: 0, role: 'off', roleRevision: REV, grantId: HIDDEN, ...over });
    const statusWith = (dots) => ({ now: 'x', principal: 'pc', subscriptions: [{ id: 'sub_' + HIDDEN }], dots });
    canned.mail_status = statusWith([row(), row({ label: 'dot1', connections: 0, role: undefined, roleRevision: undefined })]);
    canned['mail_admin:dot-role'] = (a) => ({ dot: a.dot, role: a.role, roleRevision: NEXT, grantId: HIDDEN });
    // A PC security key in the home folder is never used by the CLI.
    writeFileSync(join(home, 'management-x.pk8'), 'not a key');
    for (const [verb, role] of [['enable', 'workers'], ['disable', 'off']]) {
      const r = await sent(['dot', verb, 'dot'], {}, true);
      ok(r.code === 0 && r.reqs.length === 2 && r.reqs.every((q) => q.auth === `Bearer ${ROOT}`) &&
        r.reqs[0].name === 'mail_status' && same(r.reqs[0].args, {}) &&
        r.reqs[1].name === 'mail_admin' && same(r.reqs[1].args, { action: 'dot-role', dot: 'dot', role, roleRevision: REV }),
        `dot ${verb} reads the root status, then sends one unsigned dot-role ${role} with its revision`, r.stderr);
      ok(same(JSON.parse(r.stdout), { dot: 'dot', role }) && !r.stdout.includes('grant') && !r.stdout.includes('sub_'),
        `dot ${verb} prints only the Dot and role`, r.stdout);
    }
    // Refused before any request: wrong shape, a worker or lead credential, an ilson session.
    const use = /usage: madang dot enable\|disable|Try madang help dot/;
    const refusals = [
      [['dot', 'enable', 'dot'], LEAD, false, /needs the root key/],
      [['dot', 'enable', 'dot', '--as', 'a1'], {}, true, use],
      [['dot', 'role', 'dot', 'shell'], {}, true, use],
      [['dot', 'enable'], {}, true, use],
      [['dot'], {}, true, use],
      [['dot', 'on', 'dot'], {}, true, use],
      [['dot', 'enable', 'dot', 'extra'], {}, true, use],
      [['dot', 'enable', 'pc'], {}, true, use],
      [['dot', 'disable', 'all'], {}, true, use],
      [['dot', 'enable', 'dot/1'], {}, true, use],
      [['dot', 'enable', 'dot', '--revision', REV], {}, true, use],
      [['dot', 'disable', 'dot', '--dot', 'dot1'], {}, true, use],
      [['dot', 'enable', 'dot'], { ILSON_AGENT: '00000000-0000-0000-0000-000000000000/a1' }, true, /--root is not allowed/],
    ];
    for (const [argv, env, root, message] of refusals) {
      const r = await sent(argv, env, root);
      ok(r.code !== 0 && r.reqs.length === 0 && message.test(r.stderr), `dot refuses ${argv.slice(1).join(' ')}${root ? ' --root' : ''} before any request`, r.stderr);
    }
    ok((await sent(['dot', 'role', 'dot', 'shell'], {}, true)).code === 2, 'a malformed dot command exits 2');
    // The status decides; nothing is changed when it cannot name the revision.
    const statusCases = [
      ['an unknown Dot', statusWith([row()]), 'dot9', /no connected Dot named dot9/],
      ['no connection', statusWith([row({ connections: 0, role: undefined, roleRevision: undefined })]), 'dot', /exactly one active connection/],
      ['two connections', statusWith([row({ connections: 2, role: undefined, roleRevision: undefined })]), 'dot', /exactly one active connection/],
      ['no revision', statusWith([row({ role: undefined, roleRevision: undefined })]), 'dot', /has just changed; try again/],
      ['a malformed revision', statusWith([row({ roleRevision: 'A'.repeat(64) })]), 'dot', /has just changed; try again/],
      ['a pending second connection', statusWith([row({ pending: 1, role: undefined, roleRevision: undefined })]), 'dot', /pending connection/],
      ['a non-root status', { principal: 'local', label: 'x' }, 'dot', /no Dot list/],
      ['a refused status', { __toolError: { error: HIDDEN, code: -32012 } }, 'dot', /could not read the root status.*\(-32012\)/],
    ];
    for (const [name, status, label, message] of statusCases) {
      canned.mail_status = status;
      const r = await sent(['dot', 'enable', label], {}, true);
      ok(r.code !== 0 && r.reqs.length === 1 && r.reqs[0].name === 'mail_status' && message.test(r.stderr) && !r.stderr.includes(HIDDEN),
        `dot enable with ${name} stops after the status`, r.stderr);
    }
    canned.mail_status = statusWith([row()]);
    // A refusal points to This PC settings; an unknown outcome is never retried.
    const adminCases = [
      ['a refusal', { __toolError: { error: `Change Dot roles in This PC settings ${HIDDEN}`, code: -32012 } }, /refused the change\. On a server made with the Windows app, change it in This PC settings/],
      ['a stale revision', { __toolError: { error: HIDDEN, code: -32009 } }, /refused the change.*madang status --root/],
      ['an HTTP 403', { __http: 403 }, /refused the change/],
      ['a server error', { __http: 500 }, /outcome is unknown/],
      ['a malformed reply', { __raw: '<html>' }, /outcome is unknown/],
      ['another role', { dot: 'dot', role: 'off', roleRevision: NEXT }, /outcome is unknown/],
      ['another Dot', { dot: 'dot1', role: 'workers', roleRevision: NEXT }, /outcome is unknown/],
      ['no revision', { dot: 'dot', role: 'workers' }, /outcome is unknown/],
    ];
    for (const [name, answer, message] of adminCases) {
      canned['mail_admin:dot-role'] = answer;
      const r = await sent(['dot', 'enable', 'dot'], {}, true);
      ok(r.code !== 0 && r.reqs.length === 2 && r.reqs.filter((q) => q.name === 'mail_admin').length === 1 &&
        message.test(r.stderr) && !r.stderr.includes(HIDDEN) && !r.stdout.includes(HIDDEN),
        `dot enable reports ${name} once without server text`, r.stderr);
    }
    rmSync(join(home, 'management-x.pk8'));
    delete canned.mail_status;
    delete canned['mail_admin:dot-role'];
  }
  const subExt = await sent(['admin', 'subscription-extend', '--id', 'sub_x', '--days', '7'], {}, true);
  ok(subExt.code === 0 && same(lastArgs(subExt), { action: 'subscription-extend', subscriptionId: 'sub_x', ttlDays: 7 }) && subExt.reqs[0].auth === `Bearer ${ROOT}`, 'admin subscription-extend sends the id and the days with the root key');
  const subDef = await sent(['admin', 'subscription-extend', '--id', 'sub_x'], {}, true);
  ok(subDef.code === 0 && same(lastArgs(subDef), { action: 'subscription-extend', subscriptionId: 'sub_x' }), 'admin subscription-extend without --days sends no lifetime');
  for (const bad of [['--days'], ['--days', '0'], ['--days', '31'], ['--days', '1.5']]) {
    const subBad = await sent(['admin', 'subscription-extend', '--id', 'sub_x', ...bad], {}, true);
    ok(subBad.code !== 0 && subBad.reqs.length === 0, `admin subscription-extend refuses ${bad.join(' ')} before any request`);
  }
  const subStop = await sent(['admin', 'subscription-stop', '--id', 'sub_x'], {}, true);
  ok(subStop.code === 0 && same(lastArgs(subStop), { action: 'subscription-stop', subscriptionId: 'sub_x' }), 'admin subscription-stop sends the id only');
  const subStopDays = await sent(['admin', 'subscription-stop', '--id', 'sub_x', '--days', '7'], {}, true);
  ok(subStopDays.code !== 0 && subStopDays.reqs.length === 0, 'admin subscription-stop with --days is refused before any request');
  const subNoId = await sent(['admin', 'subscription-stop'], {}, true);
  ok(subNoId.code !== 0 && subNoId.reqs.length === 0, 'admin subscription-stop needs --id');
  for (const action of ['subscription-stop', 'subscription-extend']) {
    const subEmpty = await sent(['admin', action, '--id', ''], {}, true);
    ok(subEmpty.code !== 0 && subEmpty.reqs.length === 0, `admin ${action} refuses an empty --id`);
  }
  const subOtherDays = await sent(['admin', 'audit', '--limit', '5', '--days', '7'], {}, true);
  ok(subOtherDays.code !== 0 && subOtherDays.reqs.length === 0, 'another admin action with --days is refused before any request');
  const subOtherId = await sent(['admin', 'audit', '--limit', '5', '--id', 'x'], {}, true);
  ok(subOtherId.code !== 0 && subOtherId.reqs.length === 0, 'another admin action with --id is refused before any request');
  const subOther = await sent(['admin', 'audit', '--limit', '5'], {}, true);
  ok(subOther.code === 0 && same(lastArgs(subOther), { action: 'audit', limit: 5 }), 'other admin actions send neither an id nor days');
  const lr = await sent(['label', 'release', '--label', 'a1'], {}, true);
  ok(lr.code === 0 && same(lastArgs(lr), { action: 'label-release', label: 'a1' }) && lr.reqs[0].auth === `Bearer ${ROOT}`, 'label release sends label-release with the root key');

  // room archive: two pages, file written and verified, then confirmed with the count
  const roomMsgs = [1, 2, 3].map((seq) => ({ seq, id: `m${seq}`, job: 'j/1', kind: 'REPORT', body: `b${seq}` }));
  canned['mail_admin:room-archive-export'] = (a) => {
    const rest = roomMsgs.filter((m) => m.seq > (a.afterSeq ?? 0));
    const page = rest.slice(0, 2);
    return { messages: page, nextSeq: page.at(-1)?.seq ?? a.afterSeq, more: rest.length > page.length };
  };
  canned['mail_admin:room-archive-confirm'] = (a) => ({ job: a.job, deleted: a.count, state: 'archived' });
  const dry = await sent(['room', 'archive', 'j/1', '--dry-run'], {}, true);
  ok(dry.code === 0 && dry.reqs.every((r) => r.args.action === 'room-archive-export') && dry.reqs.length === 2, 'room archive --dry-run exports without confirming', dry.stderr);
  const ra = await sent(['room', 'archive', 'j/1'], {}, true);
  const raFile = join(archiveDir, 'rooms', 'j~1.jsonl');
  const raLines = existsSync(raFile) ? readFileSync(raFile, 'utf8').split('\n').filter(Boolean) : [];
  ok(ra.code === 0 && raLines.length === 3 && same(ra.reqs[0].args, { action: 'room-archive-export', job: 'j/1', afterSeq: 0, limit: 100 }), 'room archive writes rooms/<job>.jsonl with every message', ra.stderr);
  ok(same(lastArgs(ra), { action: 'room-archive-confirm', job: 'j/1', count: 3, fromSeq: 1, toSeq: 3 }) && ra.reqs.every((r) => r.auth === `Bearer ${ROOT}`), 'room archive confirms with job, count and the first and last seq it saved, using the root key', JSON.stringify(lastArgs(ra)));
  ok(readdirSync(join(archiveDir, 'rooms')).length === 1, 'room archive leaves no partial file');
  // A file that already holds other content (another room on a folder that ignores case, an older export) is kept.
  const taken = join(archiveDir, 'rooms', 'J~1.jsonl');
  const takenText = existsSync(taken) && readFileSync(taken, 'utf8');
  roomMsgs.push({ seq: 4, id: 'm4', job: 'j/1', kind: 'REPORT', body: 'b4' });
  const ra2 = await sent(['room', 'archive', 'j/1'], {}, true);
  const ra2File = join(archiveDir, 'rooms', 'j~1@1-4.jsonl');
  ok(ra2.code === 0 && existsSync(ra2File) && readFileSync(ra2File, 'utf8').split('\n').filter(Boolean).length === 4 && readFileSync(raFile, 'utf8') === raLines.join('\n') + '\n', 'room archive never replaces a file that holds other content: the new export gets <job>@<first>-<last>', ra2.stderr + readdirSync(join(archiveDir, 'rooms')).join(','));
  ok(takenText === false || takenText === raLines.join('\n') + '\n', '(on a folder that ignores case, J~1.jsonl is the same file and was kept)');
  // Two archives at once for jobs that differ only in case: each keeps its own file, neither replaces the other.
  canned['mail_admin:room-archive-export'] = (a) => ({ messages: a.afterSeq ? [] : [{ seq: a.job === 'k/A' ? 11 : 12, id: 'x', job: a.job, kind: 'REPORT', body: a.job }], nextSeq: 12, more: false });
  rootAllowed = true;
  const [pa, pb] = await Promise.all([run(['room', 'archive', 'k/A', '--root']), run(['room', 'archive', 'k/a', '--root'])]);
  rootAllowed = false;
  const kFiles = readdirSync(join(archiveDir, 'rooms')).filter((f) => f.toLowerCase().startsWith('k~a'));
  const kBodies = kFiles.map((f) => JSON.parse(readFileSync(join(archiveDir, 'rooms', f), 'utf8')).body).sort();
  ok(pa.code === 0 && pb.code === 0 && same(kBodies, ['k/A', 'k/a']), 'two rooms archived at once whose names differ only in case both keep their own file', `${kFiles.join(',')} ${pa.stderr}${pb.stderr}`);

  // ---------- watch: one cursor per (label, job); a refused key ends it ----------
  let watchReads = 0;
  canned.mail_read = () => (++watchReads === 1 ? { messages: [], nextSeq: 7, more: true, gap: false } : { __toolError: { error: 'agent key revoked or expired', code: -32012 } });
  const w1 = await sent(['watch', '--as', 'a1', '--job', 'p/x', '--interval', '5'], {});
  ok(w1.code !== 0 && w1.reqs.length === 2 && same(w1.reqs[0].args, { for: 'a1', job: 'p/x', afterSeq: 0, limit: 50 }) && /STOPPED/.test(w1.stdout), 'watch passes --job and stops when the key is refused (no retry loop)', `${w1.reqs.length} requests :: ${w1.stderr.trim()}`);
  const cursorOf = (label, job, prefix = 'cursor') => join(home, `${prefix}-${label}@${job.replace(/\//g, '~')}.${sha256(`${label}\n${job}`).slice(0, 10)}`);
  ok(readFileSync(cursorOf('a1', 'p/x'), 'utf8') === '7' && w1.reqs[1].args.afterSeq === 7, 'watch keeps its cursor in cursor-<label>@<job>.<hash>');
  canned.mail_read = () => ({ __http: 401 });
  const w2 = await sent(['watch', '--as', 'a1', '--job', 'p/X'], {});
  ok(w2.code !== 0 && w2.reqs.length === 1 && w2.reqs[0].args.afterSeq === 0 && cursorOf('a1', 'p/X').toLowerCase() !== cursorOf('a1', 'p/x').toLowerCase(), 'watch stops on HTTP 401; a job that differs only in case has its own cursor', w2.stderr.trim());
  canned.mail_read = () => ({ __toolError: { error: 'invalid job', code: -32602 } });
  const w3 = await sent(['watch', '--as', 'a1', '--job', 'p/y'], {});
  ok(w3.code !== 0 && w3.reqs.length === 1, 'watch stops when the server rejects the request itself (no retry of a permanent error)', w3.stderr.trim());
  const w4 = await sent(['watch', '--as', 'a1'], {});
  ok(w4.code !== 0 && w4.reqs.length === 0 && /--job/.test(w4.stderr), 'watch with an agent key and no --job fails before the network', w4.stderr.trim());
  let retryReads = 0;
  // The second answer is a page of the network, such as its sign-in.
  canned.mail_read = () => [{ __http: 503 }, { __raw: '<html>sign in</html>' }][retryReads++] ?? { __http: 401 };
  // Count only sleeps actually completed between the transient response and its retry.
  // Real requests still go to the Worker; a final 401 stops the watcher without killing it.
  const watchClock = preload(`
    const fetch = globalThis.fetch, wait = setTimeout;
    let backingOff = false, elapsed = 0;
    globalThis.fetch = async (...args) => {
      if (backingOff) console.log('retry-after-ms:' + elapsed);
      backingOff = false;
      const response = await fetch(...args);
      backingOff = response.status !== 401;
      return response;
    };
    globalThis.setTimeout = (fn, ms, ...args) => !backingOff ? wait(fn, ms, ...args)
      : wait(() => { elapsed += ms; fn(...args); }, 0);
  `);
  const w5 = await runNode([...watchClock, cli, 'watch', '--as', 'a1', '--job', 'p/z'], baseEnv());
  const waited = Number(/^retry-after-ms:(\d+)$/m.exec(w5.stdout)?.[1]);
  ok(w5.code === 1 && retryReads === 3 && waited >= 1500 && /READ-ERROR HTTP 503[^]*READ-ERROR A web page answered/.test(w5.stdout) && /STOPPED HTTP 401/.test(w5.stdout),
    'watch keeps running after a server failure or a web page and waits before it retries', w5.stdout + w5.stderr);
  delete canned.mail_read;

  // ---------- wait: one result, no file written, one deadline across calls and retries ----------
  const waitArgs = ['wait', '--as', 'a1', '--job', 'p/x'];
  const waitFiles = () => readdirSync(home).filter((f) => f.startsWith('wait-'));
  const empty = { messages: [], nextSeq: 3, more: false, gap: false, timedOut: true, release: false, releaseReason: null };
  const mail = { ...empty, messages: [{ seq: 9, body: 'hello' }], nextSeq: 9, more: true, timedOut: false };
  const release = { ...empty, nextSeq: 12, timedOut: false, release: true, releaseReason: 'idle' };
  const waitReplies = (...replies) => {
    canned.mail_wait = () => replies.shift() ?? { __http: 401 };
  };
  waitReplies({ ...empty, gap: true });
  const lostPage = await sent(waitArgs);
  ok(lostPage.code === 0 && JSON.parse(lostPage.stdout).gap && lostPage.reqs.length === 1,
    'ordinary wait returns an empty page with a gap immediately');
  waitReplies(empty, { ...empty, nextSeq: 5 }, mail);
  const arrived = await sent(waitArgs);
  const nextMail = { ...tersePage(mail), next: `${waitCmd} --as a1 --job p/x --after 9` };
  ok(arrived.code === 0 && same(JSON.parse(arrived.stdout), nextMail) && arrived.reqs.length === 3, 'wait prints only the first answer with mail, even with more=true', arrived.stderr);
  ok(arrived.reqs.every((req, index) => req.name === 'mail_wait' && same(req.args, { for: 'a1', job: 'p/x', ...(index ? { afterSeq: [3, 5][index - 1] } : {}), timeoutSeconds: 40 })),
    'wait leaves the first position to the server, then confirms each nextSeq, and omits maxIdleMinutes by default');
  waitReplies(empty, mail);
  const waitedFromZero = await sent([...waitArgs, '--after', '0']);
  ok(waitedFromZero.reqs[0].args.afterSeq === 0 && lastArgs(waitedFromZero).afterSeq === 3, 'wait preserves explicit zero and follows nextSeq');
  ok(waitFiles().length === 0 && readFileSync(cursorOf('a1', 'p/x'), 'utf8') === '7', 'wait writes no file and leaves the cursor of watch alone');

  waitReplies(release);
  const released = await sent([...waitArgs, '--after', '4', '--idle', '15', '--timeout', '8']);
  ok(released.code === 0 && released.reqs.length === 1 && same(JSON.parse(released.stdout), { ...tersePage(release), next: null }), 'wait exits on release without mail or a next command', released.stderr);
  ok(lastArgs(released).afterSeq === 4 && lastArgs(released).maxIdleMinutes === 15 && lastArgs(released).timeoutSeconds === 6 && waitFiles().length === 0,
    'wait starts at --after and leaves two seconds to receive an idle decision');
  waitReplies({ ...empty, nextSeq: 14 }, { __toolError: { error: 'room closed', code: -32012 } });
  const refused = await sent(waitArgs);
  ok(refused.code === 1 && refused.stdout === '' && /room closed/.test(refused.stderr) && refused.reqs.length === 2 && !('afterSeq' in refused.reqs[0].args) && refused.reqs[1].args.afterSeq === 14,
    'wait without --after omits the first position and never treats a refusal as a release', refused.stderr);
  const mailboxFailed = (data) => ({ __toolError: { error: 'mailbox_wait_failed', code: -32603, data: { source: 'mailbox', ...data } } });
  waitReplies(mailboxFailed({ reason: 'unknown', retryable: false }));
  const givenUp = await sent(waitArgs);
  ok(givenUp.code === 1 && givenUp.stdout === '' && givenUp.reqs.length === 1 && /mailbox_wait_failed/.test(givenUp.stderr),
    'wait ends at once when the server says that trying again is no use', givenUp.stderr);
  for (const data of [{ reason: 'reset', retryable: true }, { reason: 'unknown' }]) {
    waitReplies(mailboxFailed(data));
    const again = await sent([...waitArgs, '--timeout', '1']);
    ok(again.code === 0 && again.reqs.length === 1 && JSON.parse(again.stdout).lastError === 'mailbox_wait_failed' && JSON.parse(again.stdout).timedOut,
      `wait goes on after a failure of the mailbox that may pass (${data.reason})`, again.stderr);
  }
  // The clock of the command moves by 30 s once it pauses: to just before the end of the pause, then over it.
  // Waiting for the message keeps the command alive while its clock stands; a real timer ends one that is never told.
  const overloadClock = withTimers(`
    setTimeout(() => process.exit(9), 30000).unref();
    mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
    const fetch = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (...request) => { asked++; return fetch(...request); };
    process.once('message', () => {
      mock.timers.tick(29999);
      setImmediate(() => {
        console.error('asked ' + asked + ' before 30 s');
        mock.timers.tick(1);
        process.disconnect();
      });
    });
  `);
  waitReplies(mailboxFailed({ reason: 'overloaded', retryable: false }), mail);
  const overloadStart = requests.length;
  const overloaded = await runNode([...overloadClock, cli, ...waitArgs, '--timeout', '120'], baseEnv(), (out, err) => /mailbox_wait_failed/.test(err));
  ok(overloaded.code === 0 && requests.length === overloadStart + 2 && /asked 1 before 30 s/.test(overloaded.stderr) && same(JSON.parse(overloaded.stdout), nextMail),
    'wait goes on when the mailbox is overloaded, after 30 seconds from the first time on', overloaded.stderr);
  waitReplies({ __http: 401 });
  const revoked = await sent(['wait', '--as', 'a1', '--job', 'p/X', '--after', '25']);
  ok(revoked.code === 1 && revoked.reqs.length === 1 && revoked.stdout === '' && revoked.reqs[0].args.afterSeq === 25 &&
    /HTTP 401.*key missing, revoked or expired.*url host.*PUBLIC_ORIGIN/.test(revoked.stderr),
    'wait stops on 401 and reports both key and host causes', revoked.stderr);

  waitReplies(empty, { ...release, __elapsed: 1500 });
  const expiredStart = requests.length;
  const expired = await runNode([...pollClock, cli, 'wait', '--timeout', '1'], { ...baseEnv(), ...LEAD });
  expired.reqs = requests.slice(expiredStart);
  ok(expired.code === 0 && expired.reqs.length === 2 && same(JSON.parse(expired.stdout), { ...tersePage(empty), next: `${waitCmd} --after 3` }) && same(lastArgs(expired), { for: 'pc', afterSeq: 3, timeoutSeconds: 1 }),
    'wait with an unrestricted lead waits for pc without --job and times out normally during a stalled call', expired.stderr);
  waitReplies({ __http: 503 }, mail);
  const retried = await sent(['wait', '--for', 'a1', '--job', 'p/X', '--timeout', '12'], {}, true);
  ok(retried.code === 0 && retried.reqs.length === 2 && /^madang wait: HTTP 503$/.test(retried.stderr.trim()) && lastArgs(retried).for === 'a1' && !('afterSeq' in lastArgs(retried)) && lastArgs(retried).timeoutSeconds <= 7 && same(JSON.parse(retried.stdout), { ...tersePage(mail), next: `${waitCmd} --root --for a1 --job p/X --after 9` }),
    'wait --root --for retries a server failure once and keeps case-distinct jobs separate', retried.stderr);
  waitReplies({ ...empty, nextSeq: 18 }, { __http: 429 });
  const failedWait = await sent([...waitArgs, '--timeout', '1']);
  ok(failedWait.code === 0 && failedWait.reqs.length === 2 && same(JSON.parse(failedWait.stdout), { ...tersePage(empty), nextSeq: 18, lastError: 'HTTP 429', next: `${waitCmd} --as a1 --job p/x --after 18` }),
    'wait times out during backoff with the last position and error', failedWait.stderr);

  for (const bad of [['--timeout'], ['--timeout', '0'], ['--timeout', '86401'], ['--timeout', '1.5'], ['--idle'], ['--idle', 'abc'], ['--idle', '1.2'], ['--after'], ['--after', '-1'], ['--after', '2.5']]) {
    const invalid = await sent([...waitArgs, ...bad]);
    ok(invalid.code === 1 && invalid.reqs.length === 0 && invalid.stderr.includes(bad[0]), `wait refuses ${bad.join(' ')} before any request`);
  }
  writeKey({ ...leadKey, keyId: 'scopedlead1', token: mkToken('scopedlead1'), label: 'scoped', rooms: ['p/*'] });
  // UTF-8 display fixtures: the same public IDs, dates, payloads and next command on every run.
  // These use the temporary scoped fixture above; neither the real client home nor a remote service is used.
  {
    const job = 'p/x', keyId = 'scopedlead1', at = '2026-01-02T03:04:05.000Z', expiresAt = '2090-01-01T00:00:00.000Z';
    writeBinding('t3', 'display-fixture', keyId);
    const env = { T3CODE_THREAD_ID: 'display-fixture' };
    const prefix = 'MADANG-SCOPE-V1: Read the example.\n', cut = '가'.repeat(159) + '👩🏽‍💻';
    const leadBody = prefix + cut + 'a'.repeat(4096 - Buffer.byteLength(prefix + cut));
    const instruction = { seq: 7, id: 'm7', job, principal: 'pc', from: 'pc', to: 'w1',
      deliveredAt: at, kind: 'INSTRUCTION', provenance: 'owner_instruction', keyId, supersedes: null, replyTo: null,
      superseded: false, at, body: leadBody };
    const done = { ...instruction, seq: 8, id: 'm8', principal: 'agent', from: 'w1', to: 'pc', kind: 'DONE',
      provenance: 'material', keyId: 'worker0001', connectionId: 'conn-1', senderDot: 'dot1', replyTo: 'm7', body: '완료: 입력 3개를 확인했습니다.' };
    const readPage = messages => ({ messages, nextSeq: messages.at(-1)?.seq ?? 0, more: false, gap: false, incomplete: false });
    const list = { rooms: ['p/x','p/y','p/z'].map((job, i) => ({ job, state: i === 2 ? 'closed' : 'open',
      project: [null, 'No project', 'Demo'][i], note: ['Review mail', 'Review rooms', 'Finished'][i], createdAt: at, closedAt: i === 2 ? at : null,
      messages: 8, lastSeq: 8, continues: i === 1 ? 'p/x' : null, incomplete: false })), more: false };
    const registration = { job, state: 'open', existing: false, continues: null, console: '/console#/room/p%2Fx' };
    const member = { label: 'w1', principal: null, state: 'never', waiting: false, lastContactAt: null,
      firstContactAt: null, lastSentAt: null, deliveredSeq: 0, confirmedSeq: 0, reads: 0, sends: 0,
      open: ['m7'], undelivered: ['m7'] };
    const status = { now: at, principal: 'pc', protocols: { dotWorkers: 4 }, kind: 'lead', label: 'scoped', keyId,
      rooms: ['p/*'], expiresAt, room: { job, state: 'open', note: 'Review mail', continues: null, lastSeq: 8,
        incomplete: false, members: { local: ['w1'], assigned: ['w1'], cloud: [] }, agents: [member] } };
    canned['mail_admin:room-list'] = list;
    canned['mail_admin:room-register'] = registration;
    canned.mail_status = a => a.diagnose ? { ...status, diagnosis: { job, covered: true, state: 'open',
      incomplete: false, outstanding: { instructions: 1, questions: 0, waiters: 0, workers: 0 } } } : status;
    canned.mail_read = a => readPage(a.view === 'room' ? [instruction, done].filter(m => m.seq > (a.afterSeq ?? 0)).slice(0, a.limit) : [done]);
    // One poll on each run: the read is still outstanding at the one-second local deadline.
    const quiet = { __delay: 1200, messages: [], nextSeq: 0, more: false, gap: false, timedOut: true, release: false };
    canned.mail_wait = quiet;
    const cases = [
      ['room list', ['room','list']], ['room register', ['room','register',job]],
      ['room status', ['room','status',job]], ['read room', ['read','--job',job,'--view','room']],
      ['read inbox', ['read','--job',job]], ['wait timeout', ['wait','--job',job,'--after','0','--timeout','1']],
      ['status job', ['status','--job',job]], ['doctor', ['doctor','--job',job]],
    ];
    const counts = {}, short = {}, raw = {};
    for (const [label, argv] of cases) {
      const r = await sent(argv, env), full = await sent([...argv, '--full'], env);
      ok(r.code === 0 && r.code === full.code && !r.stderr && full.stderr === r.stderr &&
        r.reqs.length === 1 && same(r.reqs, full.reqs), label + ': display flag does not change request or exit');
      ok([r.stdout, full.stdout].every(s => s.trimEnd().split(/\r?\n/).length === 1), label + ': both outputs are a single JSON line');
      short[label] = JSON.parse(r.stdout);
      raw[label] = JSON.parse(full.stdout);
      counts[label] = Buffer.byteLength(r.stdout);
    }
    if (process.env.MADANG_TEST_VIEW_BYTES) console.log('CLI-VIEW-BYTES ' + JSON.stringify(counts));
    const firstFull = await sent(['doctor','--full','--job',job],env);
    ok(firstFull.code === 0 && same(JSON.parse(firstFull.stdout),raw.doctor), 'doctor accepts a leading display flag');
    for (const bad of [['--job','--full',job], ['--full','--job',job,'--full']]) {
      const invalid = await sent(['doctor',...bad],env);
      ok(invalid.code === 2 && !invalid.reqs.length && /usage: madang doctor/.test(JSON.parse(invalid.stdout).error),
        'doctor rejects a misplaced or repeated display flag before lookup: ' + bad.join(' '));
    }
    const get = async (argv, root = false) => JSON.parse((await sent(argv, root ? {} : env, root)).stdout);
    const roomRead = ['read','--job',job,'--view','room'];
    const row = short['read room'].messages[0];
    ok(!['connectionId','senderDot'].some(k => k in short['read room'].messages[1]) && raw['read room'].messages[1].senderDot === 'dot1',
      'a cloud message shows its connection fields only with --full');
    ok(short['read room'].job === job && !('job' in row) && row.from === 'pc' && row.provenance === 'owner_instruction' &&
      !['body','keyId','principal','deliveredAt','superseded','supersedes','replyTo'].some(k => k in row) &&
      row.bodyPreview === cut && row.bodyBytes === 4096 && row.truncated === true,
      'own room instruction: skip scope, keep 160 whole graphemes including Korean and emoji, and count original UTF-8');
    ok(same(raw['read room'], readPage([instruction,done])) && short['read room'].messages[1].body === done.body &&
      short['read room'].messages[1].principal === 'agent' && same(raw['read inbox'].messages[0], done),
      'full room and inbox preserve the source rows, and the short room read keeps a worker DONE');
    const back = await get([...roomRead,'--after',String(instruction.seq-1),'--limit','1','--full']);
    ok(back.messages.length === 1 && same(back.messages[0], instruction), 'documented one-row reread returns every original byte');
    ok(same(raw['room list'], list) && !('more' in short['room list']) &&
      short['room list'].rooms.every(r => !['createdAt','closedAt','messages','lastSeq','incomplete'].some(k => k in r)) &&
      !('continues' in short['room list'].rooms[0]) && short['room list'].rooms[1].continues === job &&
      !('project' in short['room list'].rooms[0]) && same(short['room list'].rooms.slice(1).map(r => r.project), ['No project', 'Demo']),
      'short room list keeps the project distinction and predecessor');
    ok(same(raw['room register'],registration) && !('continues' in short['room register']) && short['room register'].existing === false &&
      short['room register'].console === registration.console, 'new registration keeps existing:false and the console link');
    for (const label of ['room status','status job']) {
      const v = short[label], m = v.room.agents[0];
      ok(['label','kind','expiresAt','protocols'].every(k => !(k in v)) && v.job === job && !('job' in v.room) &&
        v.room.state === 'open' && v.room.lastSeq === 8 && m.state === 'never' && m.lastContactAt === null &&
        same(m.open,['m7']) && same(m.undelivered,['m7']) && !['reads','sends','deliveredSeq','confirmedSeq'].some(k => k in m) &&
        same(raw[label].room,status.room) && raw[label].label === status.label, label + ': keep undelivered work and never-contacted state');
    }
    ok(short['wait timeout'].timedOut && short['wait timeout'].release === false && short['wait timeout'].nextSeq === 0 &&
      !('gap' in short['wait timeout']) && !('more' in short['wait timeout']) && raw['wait timeout'].gap === false,
      'timeout retains cursor, release and next command; false flags are optional only in the short view');
    ok(same(short.doctor,raw.doctor) && short.doctor.lead.label === 'scoped' && short.doctor.protocols.dotWorkers === 4,
      'doctor still displays the same identity, protocols and outstanding work');

    const future = { ids: [], ok: false, zero: 0, nested: { detail: null } };
    const variations = [
      { ...instruction, deliveredAt: null, superseded: true, supersedes: 'm1', future },
      { ...instruction, kind: 'ANSWER', body: 'x'.repeat(401), replyTo: 'm4' },
      { ...instruction, keyId: 'otherlead', body: leadBody }, { ...instruction, keyId: null },
      { ...instruction, kind: 'ANSWER', body: 'é'.repeat(200) },
      ...['REPORT','DONE','QUESTION','BLOCKED','NEW_KIND'].map(kind => ({ ...done, kind, keyId, body: leadBody })),
      { ...instruction, job: 'other/room', keyId: undefined, body: 'elsewhere' },
      { ...instruction, principal: 'pc', from: 'lead-label', keyId: undefined, body: 'not pc/pc' },
      { ...instruction, bodyPreview: { future: 1 } },
    ];
    canned.mail_read = () => ({ ...readPage(variations), more: true, gap: true, incomplete: true, future });
    const scoped = await get(roomRead), v = scoped.messages;
    ok(scoped.more && scoped.gap && scoped.incomplete && same(scoped.future, future) && same(v[0].future, future) &&
      v[0].deliveredAt === null && v[0].superseded && v[0].supersedes === 'm1' && v[0].truncated, 'keep pending delivery, supersession, paging, gaps and future objects');
    ok(v[1].bodyPreview === 'x'.repeat(160) && v[1].bodyBytes === 401 && v[1].replyTo === 'm4' &&
      v[4].body === 'é'.repeat(200) && !v[4].truncated, 'own ANSWER is folded above, not at, 400 UTF-8 bytes');
    ok(v[2].body === leadBody && v[3].body === leadBody && v.slice(5,10).every(m => m.body === leadBody) &&
      v[10].job === 'other/room' && v[11].principal === 'pc' && v[12].body === leadBody && same(v[12].bodyPreview,{future:1}),
      'different/missing key, material and unknown kind or pre-existing future preview are not folded; a different room and principal stay');
    const inboxRead = await get(['read','--job',job,'--view','inbox']);
    ok(same(inboxRead.messages.map(m => m.body), variations.map(m => m.body)), 'inbox never cuts a body');
    const rootRead = await get(roomRead,true);
    ok(rootRead.messages.every((m,i) => m.body === variations[i].body), 'root with no matching key proof does not cut a body');
    // A server-generated takeover repeats the prior brief and result. It is not necessarily signed by this lead.
    const foreign = {...instruction,keyId:'differentlead'}, keyless = {...foreign};
    delete keyless.keyId;
    const history = [
      {...foreign,takesOver:'m1'}, {...keyless,takesOver:'m2'}, foreign, {...keyless,takenOverBy:{task:'m2'}},
      {...foreign,takesOver:null}, {...foreign,takesOver:'m2',kind:'ANSWER'},
      ...['REPORT','DONE','QUESTION','BLOCKED'].map(kind=>({...foreign,kind,takesOver:'m2'})),
      {...keyless,takesOver:'m2',body:'é'.repeat(200)}, {...keyless,takesOver:'m2',body:'é'.repeat(200)+'x'},
      {...keyless,body:'takesOver: m2\n'+leadBody},
    ].map((m,i)=>({...m,seq:30+i,id:'m'+(30+i)}));
    canned.mail_read = a => readPage(history.filter(m=>m.seq>(a.afterSeq??0)).slice(0,a.limit));
    for (const [view,useRoot] of [['room',false],['room',true],['handover',false]]) {
      const page=(await get(['read','--job',job,'--view',view],useRoot)).messages;
      ok([0,1].every(i=>page[i].truncated===true && page[i].bodyBytes===4096 && page[i].bodyPreview===`Looks at m${i+1} again.` &&
        page[i].takesOver===history[i].takesOver && !('body' in page[i])),
        view+' folds the takeover INSTRUCTION to one line, regardless of key proof and of its end, and keeps its prior task ('+(useRoot?'root':'lead')+')');
      ok(page.every((m,i)=>[0,1,11].includes(i) || (m.body===history[i].body && !m.truncated)) &&
        page[11].truncated && page[11].bodyBytes===401, 'takeover proof does not apply to other kinds, body text, or 400 bytes');
    }
    const inboxPage=(await get(['read','--job',job,'--view','inbox'])).messages;
    ok(inboxPage.every((m,i)=>m.body===history[i].body && !m.truncated),'inbox preserves the whole takeover instruction');
    // The handover gives whole what still has to be done. What a DONE has finished is told by its beginning, also when that DONE
    // stands on a later page.
    {
      const dw = 'dw' + '1'.repeat(24), told = (seq, kind, to, fields) => ({ ...(kind === 'DONE' ? done : instruction), seq, id: 'm' + seq, kind, to, replyTo: null, body: leadBody, ...fields });
      const rows = [told(40,'INSTRUCTION',dw), told(41,'INSTRUCTION','w2',{keyId:'otherlead'}), told(42,'INSTRUCTION','w2'), told(43,'INSTRUCTION','w3'),
        told(44,'ANSWER','w2',{replyTo:'m9'}), told(39,'INSTRUCTION','w4',{takesOver:'m40'}), told(45,'DONE','pc',{from:dw,replyTo:'m40'}), told(46,'DONE','pc',{replyTo:'m43'})];
      const view = ['read','--job',job,'--view','handover'], cutIn = r => JSON.parse(r.stdout).messages.filter(m => m.truncated).map(m => m.id).join();
      const kept = [canned.mail_read, canned.mail_status];
      canned.mail_read = () => ({ ...readPage(rows), more: true });
      canned.mail_status = a => ({ instructions: a.instructions.map(id => ({ id, state: id === 'm41' ? 'done' : 'open' })) });
      canned['mail_admin:dot-worker-list'] = { workers: [{ id: dw, alias: 'scout' }] };
      const first = await sent(view, env), page = JSON.parse(first.stdout).messages;
      ok(cutIn(first) === 'm40,m41,m39' && page[0].bodyPreview === cut && page[0].bodyBytes === 4096 && !('body' in page[0]) &&
        page.slice(2).every(m => m.takesOver || m.body === leadBody), 'handover folds the instructions that a DONE has finished and those that repeat one', first.stdout);
      ok(same(first.reqs.map(r => r.name), ['mail_read','mail_status']) && same(first.reqs[1].args, { job, instructions: ['m41','m42','m43'] }),
        'and asks only about those whose DONE is not on this page');
      const whole = await sent([...view,'--full'], env);
      ok(whole.reqs.length === 1 && same(JSON.parse(whole.stdout), { ...readPage(rows), more: true }), 'handover --full asks and folds nothing');
      canned.mail_status = () => ({ __http: 503 });
      const unknown = await sent(view, env);
      ok(unknown.code === 0 && cutIn(unknown) === 'm40,m39', 'what could not be asked stays whole', unknown.stderr);
      // The last page holds every DONE there is. One that names nothing finishes what its sender had before it.
      canned.mail_read = () => readPage([...rows, told(47,'DONE','pc',{from:'w2'})]);
      const last = await sent(view, {}, true);
      ok(cutIn(last) === 'm40,m41,m42,m39' && same(last.reqs.map(r => r.args.action ?? r.name), ['mail_read','dot-worker-list']) &&
        JSON.parse(last.stdout).messages.flatMap(m => m.alias ? [m.id, m.alias] : []).join() === 'm40,scout,m45,scout', 'a Dot worker has its name where the caller may list it', last.stdout);
      delete canned['mail_admin:dot-worker-list'];
      [canned.mail_read, canned.mail_status] = kept;
    }
    const takeoverFull=await get([...roomRead,'--after',String(history[0].seq-1),'--limit','1','--full']);
    ok(same(takeoverFull.messages,[history[0]]),'documented one-row --full reread restores the exact foreign-key takeover');
    // A name known to a different command does not make its nested object a mail row or instruction here.
    const extensionRow = {job,keyId,principal:'pc',from:'pc',deliveredAt:null,superseded:false};
    const extensions = {reply:extensionRow,others:[extensionRow],instructions:[extensionRow]};
    canned.mail_read = canned.mail_wait = {...readPage([done]),...extensions};
    for (const argv of [roomRead,['wait','--job',job]]) {
      const page = await get(argv);
      ok(Object.entries(extensions).every(([k,v]) => same(page[k],v)), argv[0] + ': extensions from another result type stay whole');
    }
    canned.mail_status = {...status,instruction:extensionRow};
    ok(same((await get(['status','--job',job])).instruction,extensionRow),
      'room status leaves a same-named instruction extension untouched');
    canned['mail_admin:room-list'] = { rooms:[{job, state:'future-state', project:'P', name:'N', note:null, lastAt:at,
      continues:'p/z', lead:'another', incomplete:true, future}], more:true, cursor:50, future };
    const listed = await get(['room','list','--state','open']);
    ok(listed.more && listed.next === 'room list --state open --cursor 50' && same(listed.future,future) && same(listed.rooms[0],canned['mail_admin:room-list'].rooms[0]),
      'room list passes through activity, optional selectors, history loss and unknown state or object');
    canned.mail_status = { ...status, future, room:{...status.room, incomplete:true, agents:[{ ...member, state:'new-state', reads:2, open:[], undelivered:[], future }]} };
    const changed = await get(['status','--job',job]), changedMember = changed.room.agents[0];
    ok(changed.room.incomplete && same(changed.future,future) && same(changedMember.future,future) && changedMember.reads === 2 &&
      changedMember.state === 'new-state' && !('open' in changedMember) && !('undelivered' in changedMember),
      'status preserves unknown state, nonzero counters and history loss; named empty work lists disappear');
    const close = { job, state:'open', closed:false, questions:['m5'], instructions:['m7'], waiters:[] };
    canned['mail_admin:room-close'] = close;
    const refused = await sent(['room','close',job],env), fullRefused = await sent(['room','close',job,'--full'],env);
    ok(refused.code === 1 && fullRefused.code === 1 && refused.stderr === fullRefused.stderr && /room not closed/.test(refused.stderr) &&
      refused.stdout === fullRefused.stdout && same(JSON.parse(refused.stdout),close) && same(refused.reqs,fullRefused.reqs),
      'closed:false leaves open items, stderr and exit 1 intact in either view');
    canned.mail_send = {id:'m9',seq:9};
    canned.mail_wait = {...readPage([done]),timedOut:false,release:false};
    const sendWait = ['send','--job',job,'--to','w1','--kind','REPORT','--body','fixture','--crid','display-check','--wait'];
    const sr = await sent(sendWait,env), sf = await sent([...sendWait,'--full'],env);
    const [receipt, page] = sr.stdout.trimEnd().split(/\r?\n/).map(JSON.parse);
    ok(sr.code === 0 && sf.code === 0 && same(sr.reqs,sf.reqs) && sr.stdout.trimEnd().split(/\r?\n/).length === 2 &&
      sf.stdout.trimEnd().split(/\r?\n/).length === 2 && same(receipt,canned.mail_send) && !('keyId' in page.messages[0]) &&
      same(JSON.parse(sf.stdout.trimEnd().split(/\r?\n/)[1]).messages[0],done), 'send --wait emits a receipt then exactly one JSON page in either mode');
    for (const name of ['mail_admin:room-close','mail_send']) delete canned[name];
    for (const name of ['mail_admin:room-list','mail_admin:room-register','mail_status','mail_read','mail_wait']) delete canned[name];
  }
  for (const label of ['a1', 'scoped']) {
    const noJob = await sent(['wait', '--as', label]);
    ok(noJob.code === 1 && noJob.reqs.length === 0 && /--job/.test(noJob.stderr), `wait --as ${label} needs --job before any request`);
  }

  const runArgs = ['run', '--as', 'a1', '--job', 'p/x'];
  const execute = async (script, options = [], preload = [], advanceWhen) => {
    const start = requests.length;
    const child = await runNode([...preload, cli, ...runArgs, ...options, '--', process.execPath, '-e', script, '--', '--job', 'child value'], baseEnv(), advanceWhen);
    return { ...child, reqs: requests.slice(start), result: JSON.parse(child.stdout.trimEnd().split(/\r?\n/).at(-1)) };
  };
  const slow = 'setTimeout(() => process.exit(8), 3000)';
  const ordinary = [
    { seq: 4, principal: 'pc', kind: 'INSTRUCTION', supersedes: null },
    { seq: 5, principal: 'local', kind: 'INSTRUCTION', supersedes: 'm4' },
    { seq: 6, principal: 'cloud', kind: 'RELEASE' },
    { seq: 7, principal: 'pc', kind: 'NOTICE', supersedes: 'm3' },
  ];
  waitReplies({ ...mail, messages: ordinary, nextSeq: 7 }, mail, release, { ...empty, __delay: 1800 });
  const natural = await execute("process.stdout.write(process.argv.slice(1).join('|')); process.stderr.write('err'); setTimeout(() => process.exit(7), 600)");
  ok(natural.code === 7 && natural.stdout.startsWith('--job|child value\n') && natural.stderr === 'err' && natural.result.run.exitCode === 7 &&
    natural.result.run.signal === null && natural.result.run.seconds > 0 && !natural.result.run.interrupted && !natural.result.run.timedOut &&
    !natural.result.release && natural.result.releaseReason === null && !natural.result.watchError && same(natural.result.messages, [...ordinary, ...mail.messages]) &&
    natural.result.nextSeq === 12 && natural.result.next === `${waitCmd} --as a1 --job p/x --after 12`,
    'run passes through child args, output and exit code, collects ordinary mail and ignores idle release', natural.stderr + natural.stdout);
  ok(natural.reqs.length === 4 && natural.reqs.every((req, index) => req.name === 'mail_wait' && req.args.busy === true &&
    req.args.maxIdleMinutes === 240 && req.args.timeoutSeconds === 40 && req.args.for === 'a1' && req.args.job === 'p/x' &&
    (index ? req.args.afterSeq === [7, 9, 12][index - 1] : !('afterSeq' in req.args))), 'run polls busy at the maximum idle time and follows every page');
  const superseder = [{ seq: 9, principal: 'pc', kind: 'INSTRUCTION', supersedes: 'm1' }];
  waitReplies({ ...mail, messages: superseder });
  const superseded1 = await execute(slow, ['--after', '4']);
  ok(superseded1.code === 3 && superseded1.result.run.interrupted && !superseded1.result.run.timedOut && same(superseded1.result.messages, superseder) &&
    superseded1.result.nextSeq === 9 && superseded1.reqs[0].args.afterSeq === 4 && superseded1.result.release === false && superseded1.result.releaseReason === null &&
    superseded1.result.next === `${waitCmd} --as a1 --job p/x --after 9`, 'run stops on a current superseding PC instruction, which is not a release', superseded1.stdout);
  // A release is the server's answer: a RELEASE the server does not report (superseded, or followed by a newer instruction) is mail.
  const pcMail = (seq, kind, more = {}) => ({ seq, principal: 'pc', kind, supersedes: null, ...more });
  canned.mail_status = { instruction: { job: 'p/x', id: 'm3', to: 'a1', roomState: 'open', state: 'open' } };
  const unrelated = pcMail(8, 'NOTICE', { supersedes: 'm1' });
  const withdrawal = pcMail(9, 'NOTICE', { supersedes: 'm3' });
  waitReplies({ ...mail, messages: [unrelated], nextSeq: 8 }, { ...mail, messages: [withdrawal], nextSeq: 9 });
  const stoppedById = await execute(slow, ['--instruction', 'm3', '--after', '4']);
  ok(stoppedById.code === 3 && stoppedById.result.run.interrupted &&
    same(stoppedById.result.messages, [unrelated, withdrawal]), 'run --instruction interrupts only on a matching withdrawal');
  delete canned.mail_status;
  const flagged = { release: true, releaseReason: 'released_by_pc' };
  const pages = (list, first = {}) => list.map((messages, index) =>
    ({ ...mail, messages, nextSeq: messages.at(-1).seq, more: index < list.length - 1, ...(index ? {} : first) }));
  const withdrawn = [pcMail(9, 'INSTRUCTION', { superseded: true }), pcMail(10, 'NOTICE', { supersedes: 'm9' })];
  for (const [name, list, first] of [
    ['a RELEASE that a newer instruction follows', [[pcMail(8, 'RELEASE'), pcMail(9, 'INSTRUCTION')]]],
    ['a RELEASE the server does not report as a release', [[pcMail(8, 'RELEASE')]]],
    ['superseded mail', [[pcMail(8, 'RELEASE', { superseded: true }), pcMail(9, 'INSTRUCTION', { supersedes: 'm1', superseded: true })]]],
    ['a RELEASE whose newer instruction was withdrawn', [[pcMail(8, 'RELEASE'), ...withdrawn]]],
    ['a RELEASE whose newer instruction is on the next page', [[pcMail(8, 'RELEASE')], [pcMail(9, 'INSTRUCTION')]]],
    ['a withdrawal NOTICE after a gap', [[pcMail(8, 'NOTICE', { supersedes: 'm3' })]], { gap: true }],
  ]) {
    waitReplies(...pages(list, first), { ...empty, nextSeq: list.at(-1).at(-1).seq, __delay: 1800 });
    const kept = await execute("setTimeout(() => process.exit(5), 500)", ['--after', '4']);
    ok(kept.code === 5 && !kept.result.run.interrupted && kept.result.release === false && kept.result.releaseReason === null &&
      kept.result.gap === Boolean(first?.gap) && kept.result.more === false && same(kept.result.messages, list.flat()) && kept.reqs.length === list.length + 1 &&
      kept.result.next === `${waitCmd} --as a1 --job p/x --after ${list.at(-1).at(-1).seq}`, `run does not stop on ${name}`, kept.stdout);
  }
  for (const [name, list] of [
    ['a RELEASE the server reports', [[pcMail(8, 'INSTRUCTION'), pcMail(9, 'RELEASE')]]],
    ['a reported RELEASE at once, also when more mail follows it', [[pcMail(8, 'RELEASE')], [{ seq: 9, principal: 'local', kind: 'REPORT' }]]],
  ]) {
    waitReplies(...pages(list, flagged));
    const ended = await execute(slow, ['--after', '4']);
    ok(ended.code === 3 && ended.result.run.interrupted && ended.result.release === true && ended.result.releaseReason === 'released_by_pc' &&
      ended.result.next === null && same(ended.result.messages, list[0]) && ended.result.nextSeq === list[0].at(-1).seq && ended.reqs.length === 1 &&
      ended.result.more === list.length > 1, `run stops on ${name}, and says whether mail is still to be read`, ended.stdout);
  }
  waitReplies({ ...release, releaseReason: 'removed_from_room' });
  const lostRoom = await execute(slow);
  ok(lostRoom.code === 3 && lostRoom.result.release && lostRoom.result.releaseReason === 'removed_from_room' &&
    lostRoom.result.next === null, 'run interrupts on a non-idle release even without mail');
  waitReplies({ __http: 503 });
  const tree = `
    const { spawn } = require('node:child_process');
    spawn(process.execPath, ['-e', "console.log('started'); setTimeout(() => console.log('survived'), 30000)"], { stdio: 'inherit' });
  `;
  // Start-up and receipt of the 503 can take longer than the one second under test.
  // Advance the CLI's timer only after the grandchild itself is alive and retry has started.
  // Its real 30 s timer bounds a broken kill; a passing run never waits for it.
  const runClock = withTimers(`
    mock.timers.enable({apis: ['setTimeout']});
    const fetch = globalThis.fetch;
    let watch;
    globalThis.fetch = (url, init) => { watch = init.signal; return fetch(url, init); };
    process.once('message', ms => {
      mock.timers.tick(ms - 1);
      if (watch && !watch.aborted) console.error('watch active just before deadline');
      mock.timers.tick(1);
      process.disconnect();
    });
    process.channel.unref();
  `);
  const runTimeout = await execute(tree, ['--timeout', '1'], runClock,
    (out, err) => out.startsWith('started') && /HTTP 503/.test(err));
  ok(runTimeout.code === 124 && runTimeout.result.run.timedOut && !runTimeout.result.run.interrupted && runTimeout.result.nextSeq === null &&
    runTimeout.result.next === `${waitCmd} --as a1 --job p/x` &&
    runTimeout.stdout.startsWith('started') && !runTimeout.stdout.includes('survived') && !runTimeout.result.watchError &&
    /HTTP 503/.test(runTimeout.stderr) && runTimeout.stderr.includes('watch active just before deadline'),
    'run timeout kills the command and its descendant and cancels transient retry backoff',
    JSON.stringify({ code: runTimeout.code, seconds: runTimeout.result.run.seconds, started: runTimeout.stdout.startsWith('started'),
      survived: runTimeout.stdout.includes('survived'), killFailed: runTimeout.stderr.includes('cannot stop process tree'),
      retryObserved: /HTTP 503/.test(runTimeout.stderr), stderr: runTimeout.stderr.slice(0, 400) }));
  waitReplies({ __http: 401 });
  const unobserved = await execute("setTimeout(() => console.log('finished'), 400)", ['--after', '17']);
  ok(unobserved.code === 0 && unobserved.stdout.startsWith('finished') && /HTTP 401/.test(unobserved.result.watchError) &&
    unobserved.result.nextSeq === 17 && !unobserved.result.run.interrupted && unobserved.reqs.length === 1, 'run lets the command finish after a final watch error');
  for (const invalid of [runArgs, [...runArgs, '--'], [...runArgs, 'node', '--version'], ['run', '--as', 'a1', '--', process.execPath, '-v'],
    [...runArgs, '--for', 'a2', '--', process.execPath, '-v'], [...runArgs, '--idle', '1', '--', process.execPath, '-v'],
    ...['0', '1.5', '86401'].map((value) => [...runArgs, '--timeout', value, '--', process.execPath, '-v'])]) {
    const refused = await sent(invalid);
    ok(refused.code === 1 && !refused.reqs.length && /usage|--timeout|Unknown option/.test(refused.stderr), `run refuses invalid arguments before polling: ${invalid.join(' ')}`);
  }

  const report = ['send', '--to', 'pc', '--kind', 'REPORT', '--body', 'ready', '--job', 'p/x', '--wait'];
  const target = ['--job', 'p/x', '--to', 'a1'];
  const instruction = ['send', '--kind', 'INSTRUCTION', '--body', 'review', ...target, '--wait-reply'];
  const receipt = { id: 'm6', seq: 6, recipient: { state: 'never', waiting: false, lastContactAt: null } };
  const sendLine = JSON.stringify(receipt);
  const sentThen = (result, expected) => {
    const [first, ...rest] = result.stdout.trim().split(/\r?\n/);
    return result.code === 0 && first === sendLine && rest.length === 1 && same(JSON.parse(rest[0]), expected);
  };
  const unknownKind = await sent(['send', '--kind', 'NOTE', '--body', 'progress', ...target], LEAD);
  ok(unknownKind.code === 1 && !unknownKind.reqs.length && /--kind must be one of .*NOTICE/.test(unknownKind.stderr),
    'invalid message kind suggests NOTICE without contacting the Worker');
  for (const isError of [true, false]) {
    canned.mail_send = { __result: { isError, content: [{ type: 'text', text: 'Input validation error: hidden-value' }] } };
    const bad = await sent(instruction, LEAD);
    ok(bad.code === 1 && bad.reqs.length === 1 && !bad.stdout && !/hidden-value|Unexpected token/.test(bad.stderr) &&
      (isError ? /mail_send refused/.test(bad.stderr) : /Invalid mail_send reply/.test(bad.stderr)),
    'plain text tool reply stops send before wait, isError=' + isError);
  }
  canned.mail_send = receipt;
  const plainSend = await sent(instruction.slice(0, -1), LEAD);
  ok(plainSend.stdout.trim() === sendLine, 'plain send preserves the recipient snapshot');
  waitReplies(mail);
  const reportDefault = await sent([...report, '--as', 'a1']);
  ok(!('afterSeq' in lastArgs(reportDefault)) && sentThen(reportDefault, nextMail), 'send --wait omits the agent position by default');
  waitReplies(mail);
  const reported = await sent([...report, '--as', 'a1', '--after', '4', '--timeout', '8', '--idle', '15']);
  ok(sentThen(reported, nextMail) && same(reported.reqs.map((req) => req.name), ['mail_send', 'mail_wait']) && reported.reqs.every((req) => req.auth === `Bearer ${a1.token}`),
    'send --wait prints the send line then the usual wait result with the same key', reported.stderr + reported.stdout);
  ok(same(lastArgs(reported), { for: 'a1', job: 'p/x', maxIdleMinutes: 15, afterSeq: 4, timeoutSeconds: 6 }), 'send --wait uses the agent inbox and --after, not the sent seq');
  waitReplies(release);
  const reportedLead = await sent(report, LEAD);
  ok(sentThen(reportedLead, { ...tersePage(release), next: null }) && lastArgs(reportedLead).for === 'pc' && !('afterSeq' in lastArgs(reportedLead)), 'send --wait with a lead key defaults to pc without an explicit position');

  const others = [{ seq: 7, from: 'a2', kind: 'DONE' }, { seq: 8, from: 'a1', kind: 'REPORT' }, { seq: 10, from: 'a1', kind: 'ACK' }];
  const firstPage = { ...mail, messages: others.slice(0, 2) };
  for (const kind of ['DONE', 'BLOCKED', 'QUESTION']) {
    const reply = { seq: 11, from: 'a1', kind, body: 'answer' };
    waitReplies(firstPage, { ...empty, messages: [others[2], reply, { seq: 12, from: 'a2', kind: 'REPORT' }], nextSeq: 12, timedOut: false });
    const answered = await sent(instruction, LEAD);
    ok(sentThen(answered, { reply, others, nextSeq: 11, timedOut: false }), `send --wait-reply stops at the first ${kind} from a1 and keeps earlier mail in order`, answered.stderr + answered.stdout);
    ok(same(answered.reqs.map((req) => req.name), ['mail_send', 'mail_wait', 'mail_wait']) && answered.reqs.slice(1).every((req, index) =>
      req.args.for === 'pc' && req.args.job === 'p/x' && req.args.afterSeq === [6, 9][index] && req.auth === `Bearer ${leadKey.token}`),
      `send --wait-reply for ${kind} starts after the sent seq and follows more using nextSeq`);
  }
  const elsewhere = [{ seq: 7, from: 'a1', kind: 'DONE', replyTo: 'm3' }, { seq: 8, from: 'a1', kind: 'DONE', replyTo: 'm6', superseded: true }];
  for (const reply of [{ seq: 9, from: 'a1', kind: 'DONE', replyTo: 'm6' }, { seq: 9, from: 'a1', kind: 'DONE', replyTo: null }]) {
    waitReplies({ ...empty, messages: [...elsewhere, reply], nextSeq: 9, timedOut: false });
    const matched = await sent(instruction, LEAD);
    ok(sentThen(matched, { reply: reply.replyTo === null ? { seq: reply.seq, from: reply.from, kind: reply.kind } : reply, others: elsewhere, nextSeq: 9, timedOut: false }),
      `send --wait-reply passes over a DONE to another instruction and a superseded DONE, and stops at ${reply.kind} replying to ${reply.replyTo}`, matched.stderr + matched.stdout);
  }
  // Only a sent INSTRUCTION narrows the DONE that counts: after an ANSWER, the agent's DONE to its own instruction is the reply.
  const ownWork = [{ seq: 7, from: 'a1', kind: 'DONE', replyTo: 'm3', superseded: true }, { seq: 8, from: 'a1', kind: 'DONE', replyTo: 'm3' }];
  waitReplies({ ...empty, messages: ownWork, nextSeq: 8, timedOut: false });
  const answeredWork = await sent(['send', '--kind', 'ANSWER', '--body', 'yes', '--reply-to', 'm5', ...target, '--wait-reply'], LEAD);
  ok(sentThen(answeredWork, { reply: ownWork[1], others: [ownWork[0]], nextSeq: 8, timedOut: false }),
    'send --wait-reply after an ANSWER takes the agent\'s first DONE that is not superseded, whatever it replies to', answeredWork.stderr + answeredWork.stdout);
  for (const kind of ['BLOCKED', 'QUESTION']) {
    const reply = { seq: 9, from: 'a1', kind, replyTo: 'm6' };
    waitReplies({ ...empty, messages: [{ ...reply, seq: 8, superseded: true }, reply], nextSeq: 9, timedOut: false });
    const current = await sent(instruction, LEAD);
    ok(sentThen(current, { reply, others: [{ ...reply, seq: 8, superseded: true }], nextSeq: 9, timedOut: false }), `send --wait-reply passes over a superseded ${kind}`, current.stderr + current.stdout);
  }
  for (const kind of ['QUESTION', 'BLOCKED']) {
    const old = { seq: 7, from: 'a1', kind, replyTo: 'm3' };
    const reply = { ...old, seq: 8, replyTo: 'm6' };
    waitReplies({ ...empty, gap: true }, { ...empty, messages: [old, reply], nextSeq: 8 });
    const actual = await sent([...instruction, '--timeout', '3'], LEAD);
    ok(sentThen(actual, { reply, others: [old], nextSeq: 8, timedOut: false, gap: true }),
      'earlier gap survives and unrelated ' + kind + ' is retained as other mail', actual.stdout);
  }
  const recipient = { label: 'a1', state: 'working', waiting: false, open: ['m6'], undelivered: ['m6'] };
  const status = { room: { agents: [{ label: 'a2', undelivered: ['m6'] }, recipient] } };
  canned.mail_status = status;
  waitReplies({ ...firstPage, more: false }, { ...empty, nextSeq: 10 }, { __delay: 1500, ...release });
  const noReply = await sent([...instruction, '--timeout', '1'], {}, true);
  ok(sentThen(noReply, { reply: null, others: others.slice(0, 2), nextSeq: 10, timedOut: true, recipient }) &&
    noReply.reqs.at(-2).args.afterSeq === 10 && noReply.reqs.at(-1).name === 'mail_status' && same(lastArgs(noReply), { job: 'p/x' }),
    'timeout before the first check keeps other mail and the latest position and adds the roster entry', noReply.stderr + noReply.stdout);
  canned.mail_status = { __http: 503 };
  waitReplies({ ...empty, __delay: 1500 });
  const noStatus = await sent([...instruction, '--timeout', '1', '--undelivered-after', '3600'], LEAD);
  ok(sentThen(noStatus, { reply: null, others: [], nextSeq: 6, timedOut: true, recipient: null }), 'timeout reports null when the status call fails');
  const checks = [];
  canned.mail_status = () => {
    checks.push(Date.now());
    if (checks.length === 1) return { __http: 503 };
    if (checks.length === 2) return { room: { agents: [status.room.agents[0], { ...recipient, undelivered: ['m5'] }] } };
    return status;
  };
  let polls = 0;
  canned.mail_wait = () => (++polls === 1 ? { ...firstPage, more: false, __delay: 50 } : { ...empty, nextSeq: 10, __delay: 50 });
  const fast = { ...LEAD, MADANG_TEST_STATUS_SECOND_MS: '5' };
  const early = await sent([...instruction, '--undelivered-after', '30', '--timeout', '4'], fast);
  ok(sentThen(early, { reply: null, others: others.slice(0, 2), nextSeq: 10, timedOut: false, undelivered: true, recipient }) &&
    checks.length === 3 && early.reqs.filter((req) => req.name === 'mail_status').every((req) => req.auth === `Bearer ${leadKey.token}` && same(req.args, { job: 'p/x' })),
    'early stop needs this label and id; failed status and unrelated undelivered mail do not stop the wait', early.stderr + early.stdout);
  ok(checks[1] - checks[0] >= 280 && checks[2] - checks[1] >= 280 && polls > 3, 'status calls are at least a scaled minute apart, even on failure');
  canned.mail_status = status;
  waitReplies({ ...release, __delay: 1200 });
  const stalled = await sent([...instruction, '--undelivered-after', '30', '--timeout', '1'], fast);
  ok(sentThen(stalled, { reply: null, others: [], nextSeq: 6, timedOut: false, undelivered: true, recipient }) &&
    stalled.reqs.map((req) => req.name).join() === 'mail_send,mail_wait,mail_status', 'a stalled wait does not postpone a delivery check until timeout');
  // The roster answer is on its way while the agent reads the instruction and answers: the reply the poll has
  // already brought comes before a roster that still says undelivered.
  const inTime = { seq: 7, from: 'a1', kind: 'DONE', replyTo: 'm6' };
  canned.mail_status = { ...status, __delay: 700 };
  canned.mail_wait = () => ({ ...empty, messages: [inTime], nextSeq: 7, timedOut: false, __delay: 400 });
  const staleRoster = await sent([...instruction, '--undelivered-after', '30', '--timeout', '30'], fast);
  ok(sentThen(staleRoster, { reply: inTime, others: [], nextSeq: 7, timedOut: false }) &&
    staleRoster.reqs.map((req) => req.name).join() === 'mail_send,mail_wait,mail_status',
    'a reply that arrived while the roster was read wins over that roster saying undelivered', staleRoster.stderr + staleRoster.stdout);
  // Other mail in that page is kept, and the roster's answer then stands.
  canned.mail_wait = () => ({ ...firstPage, more: false, __delay: 400 });
  const staleOthers = await sent([...instruction, '--undelivered-after', '30', '--timeout', '30'], fast);
  ok(sentThen(staleOthers, { reply: null, others: others.slice(0, 2), nextSeq: firstPage.nextSeq, timedOut: false, undelivered: true, recipient }) &&
    staleOthers.reqs.map((req) => req.name).join() === 'mail_send,mail_wait,mail_status',
    'other mail that arrived while the roster was read is kept in an undelivered result', staleOthers.stderr + staleOthers.stdout);
  canned.mail_wait = () => ({ __http: 401, __delay: 400 });
  const staleRefused = await sent([...instruction, '--undelivered-after', '30', '--timeout', '30'], fast);
  ok(staleRefused.code === 1 && staleRefused.stdout.trim() === sendLine && /HTTP 401/.test(staleRefused.stderr) &&
    staleRefused.reqs.map((req) => req.name).join() === 'mail_send,mail_wait,mail_status',
    'a final refusal that arrived while the roster was read is an error, not an undelivered result', staleRefused.stderr + staleRefused.stdout);
  canned.mail_status = status;
  waitReplies({ ...empty, nextSeq: 6, __delay: 300 }, release);
  const defaultDelay = await sent(instruction, fast);
  ok(!defaultDelay.reqs.some((req) => req.name === 'mail_status') && defaultDelay.code === 0, 'default first check is later than a scaled minute');
  // The sent instruction is no longer open. Only its own superseded flag ends the wait, and only when a poll
  // then ends the inbox mail without a reply. The look at the instruction never holds up the poll.
  const gone = { ...recipient, open: [], undelivered: [] };
  const sentRow = (superseded, more = {}) => ({ messages: [{ seq: 6, id: 'm6', kind: 'INSTRUCTION', to: 'a1', superseded }], nextSeq: 6, more: true, view: 'room', ...more });
  const quiet = () => ({ ...empty, nextSeq: 6, __delay: 50 });
  const checked = ['--undelivered-after', '30', '--timeout', '2'];
  const names = (result) => result.reqs.map((req) => req.name);
  const lookups = (result) => result.reqs.filter((req) => req.name === 'mail_read');
  let asked = 0;
  canned.mail_status = () => (++asked, { room: { agents: [gone] } });
  // One poll is parked across the check and the look; when it ends empty, the wait ends.
  canned.mail_read = sentRow(true);
  let parkedPolls = 0;
  canned.mail_wait = () => (++parkedPolls === 1 ? { ...empty, nextSeq: 6, __delay: 600 } : quiet());
  const replaced = await sent([...instruction, ...checked], fast);
  ok(sentThen(replaced, { reply: null, others: [], nextSeq: 6, timedOut: false, superseded: true, recipient: gone }) && asked === 1 &&
    same(names(replaced), ['mail_send', 'mail_wait', 'mail_status', 'mail_read', 'mail_wait']) &&
    same(lookups(replaced)[0].args, { for: 'pc', job: 'p/x', view: 'room', afterSeq: 5, limit: 1 }),
    'send --wait-reply ends with superseded when the sent instruction is superseded and the poll parked across the look brings no reply', replaced.stderr + replaced.stdout);
  // Superseded, but a reply is in the inbox behind other mail and on a second page: the reply wins.
  asked = 0;
  const lateMail = [{ seq: 7, from: 'a2', kind: 'REPORT' }, { seq: 8, from: 'a1', kind: 'DONE', replyTo: 'm3' }];
  const lateReply = { seq: 9, from: 'a1', kind: 'BLOCKED', replyTo: 'm6' };
  canned.mail_wait = (args) => (args.afterSeq < 8 ? { ...empty, messages: lateMail, nextSeq: 8, more: true, timedOut: false, __delay: 600 }
    : { ...empty, messages: [lateReply], nextSeq: 9, timedOut: false });
  const drained = await sent([...instruction, ...checked], fast);
  ok(sentThen(drained, { reply: lateReply, others: lateMail, nextSeq: 9, timedOut: false }) && asked === 1 && lookups(drained).length === 1 &&
    same(drained.reqs.filter((req) => req.name === 'mail_wait').map((req) => req.args.afterSeq), [6, 8]),
    'a reply in the inbox wins over the withdrawal, also behind other mail and on a later page', drained.stderr + drained.stdout);
  // The page of a poll asked before the look may be older than a reply: the server built it, with other mail and
  // no more to come, before the agent's DONE and the withdrawal, and it arrives after the look. It is mail; only a
  // poll asked after the look, which here brings that DONE, can end the wait.
  asked = 0;
  const stale = [{ seq: 7, from: 'a2', kind: 'REPORT' }];
  const before = { seq: 8, from: 'a1', kind: 'DONE', replyTo: 'm6' };
  canned.mail_wait = (args) => (args.afterSeq < 7 ? { ...empty, messages: stale, nextSeq: 7, timedOut: false, __delay: 600 }
    : { ...empty, messages: [before], nextSeq: 8, timedOut: false });
  const inTransit = await sent([...instruction, '--undelivered-after', '30', '--timeout', '30'], fast);
  ok(sentThen(inTransit, { reply: before, others: stale, nextSeq: 8, timedOut: false }) && asked === 1 && lookups(inTransit).length === 1 &&
    same(inTransit.reqs.filter((req) => req.name === 'mail_wait').map((req) => [req.args.afterSeq, req.args.timeoutSeconds]), [[6, 1], [7, 1]]),
    'a page asked for before the look does not end the wait: the reply the next poll brings wins', inTransit.stderr + inTransit.stdout);
  // The same page, and then nothing: the wait ends on the poll asked after the look.
  canned.mail_wait = (args) => (args.afterSeq < 7 ? { ...empty, messages: stale, nextSeq: 7, timedOut: false, __delay: 600 } : { ...empty, nextSeq: 7 });
  asked = 0;
  const afterStale = await sent([...instruction, '--undelivered-after', '30', '--timeout', '30'], fast);
  ok(sentThen(afterStale, { reply: null, others: stale, nextSeq: 7, timedOut: false, superseded: true, recipient: gone }) &&
    asked === 1 && afterStale.reqs.filter((req) => req.name === 'mail_wait').length === 2,
    'after such a page the wait ends with superseded on the next poll that brings no reply', afterStale.stderr + afterStale.stdout);
  // The look answers while the client sleeps before a retry: the retry is asked after it, so it is the poll that counts.
  asked = 0;
  let retryPolls = 0;
  canned.mail_read = sentRow(true, { __delay: 400 });
  canned.mail_wait = () => (++retryPolls === 1 ? { __http: 503, __delay: 800 }
    : retryPolls === 2 ? { ...empty, messages: stale, nextSeq: 7, timedOut: false } : { ...empty, nextSeq: 7, __delay: 50 });
  const duringRetry = await sent([...instruction, '--undelivered-after', '30', '--timeout', '30'], { ...LEAD, MADANG_TEST_STATUS_SECOND_MS: '20' });
  ok(sentThen(duringRetry, { reply: null, others: stale, nextSeq: 7, timedOut: false, superseded: true, recipient: gone }) && asked === 1 &&
    same(duringRetry.reqs.filter((req) => req.name === 'mail_wait').map((req) => [req.args.afterSeq, req.args.timeoutSeconds]), [[6, 1], [6, 1]]),
    'a withdrawal confirmed while the client waits to retry a failed poll ends the wait on that retry', duringRetry.stderr + duringRetry.stdout);
  // A slow look must not cost a reply that the poll in flight brings before the deadline, nor keep the command alive.
  asked = 0;
  canned.mail_read = sentRow(false, { __delay: 4000 });
  const timely = { seq: 7, from: 'a1', kind: 'DONE', replyTo: 'm6' };
  canned.mail_wait = () => ({ ...empty, messages: [timely], nextSeq: 7, timedOut: false, __delay: 1000 });
  const beganAt = Date.now();
  const kept = await sent([...instruction, '--undelivered-after', '30', '--timeout', '30'], fast);
  const keptFor = Date.now() - beganAt;
  ok(sentThen(kept, { reply: timely, others: [], nextSeq: 7, timedOut: false }) && keptFor < 3000 && lookups(kept).length === 1,
    'a slow look at the instruction neither holds up the poll that brings the reply nor outlives the command', `${keptFor} ms ` + kept.stderr + kept.stdout);
  // A reply that came while the last roster check ran is not lost at the deadline.
  canned.mail_read = sentRow(false);
  canned.mail_status = { room: { agents: [gone] }, __delay: 1300 };
  canned.mail_wait = () => ({ ...empty, messages: [timely], nextSeq: 7, timedOut: false, __delay: 400 });
  const atDeadline = await sent([...instruction, '--undelivered-after', '30', '--timeout', '1'], fast);
  ok(sentThen(atDeadline, { reply: timely, others: [], nextSeq: 7, timedOut: false }),
    'a reply that arrived during a slow roster check is printed, also when the check outlasts the deadline', atDeadline.stderr + atDeadline.stdout);
  canned.mail_wait = () => ({ __http: 401, __delay: 400 });
  const refusedLate = await sent([...instruction, '--undelivered-after', '30', '--timeout', '1'], fast);
  ok(refusedLate.code === 1 && refusedLate.stdout.trim() === sendLine && /HTTP 401/.test(refusedLate.stderr) &&
    refusedLate.reqs.map((req) => req.name).join() === 'mail_send,mail_wait,mail_status',
    'a final refusal that arrived during that check is an error, not a timeout', refusedLate.stderr + refusedLate.stdout);
  canned.mail_status = () => (++asked, { room: { agents: [gone] } });
  // A DONE to the room closes the instruction too, and this inbox never shows it: not a withdrawal, the wait goes on.
  canned.mail_wait = quiet;
  for (const [name, answer] of [['shows it not superseded', sentRow(false)], ['fails', { __http: 503 }],
    ['shows another message', { ...sentRow(true), messages: [{ seq: 7, id: 'm7', superseded: true }] }], ['shows nothing', { messages: [], nextSeq: 5, more: false }]]) {
    asked = 0;
    canned.mail_read = answer;
    const unsure = await sent([...instruction, ...checked], fast);
    ok(sentThen(unsure, { reply: null, others: [], nextSeq: 6, timedOut: true, recipient: gone }) && asked >= 2 && lookups(unsure).length >= 2,
      `the wait goes on, and looks again at the next check, when the look at the instruction ${name}`, unsure.stderr + unsure.stdout);
  }
  asked = 0;
  canned.mail_read = sentRow(true);
  const answerKept = await sent(['send', '--kind', 'ANSWER', '--body', 'yes', '--reply-to', 'm5', ...target, '--wait-reply', ...checked], fast);
  ok(sentThen(answerKept, { reply: null, others: [], nextSeq: 6, timedOut: true, recipient: gone }) && asked >= 2 && !lookups(answerKept).length,
    'only a sent INSTRUCTION is watched for being open', answerKept.stderr + answerKept.stdout);
  delete canned.mail_read;
  delete canned.mail_status;
  delete canned.mail_wait;
  delete canned.mail_status;
  canned.mail_send = receipt;
  waitReplies({ ...release, messages: others });
  const stopped = await sent(instruction, LEAD);
  ok(sentThen(stopped, { reply: null, others, nextSeq: 12, timedOut: false, released: true }) && stopped.reqs.length === 2,
    'send --wait-reply returns other mail on release without a reply', stopped.stderr + stopped.stdout);
  waitReplies({ __http: 401 });
  const failedReply = await sent(instruction, LEAD);
  ok(failedReply.code === 1 && failedReply.stdout.trim() === sendLine && failedReply.reqs.length === 2 && /HTTP 401/.test(failedReply.stderr), 'send --wait-reply stops on a final wait failure after printing the send line');
  canned.mail_send = { __toolError: { error: 'send refused', code: -32012 } };
  for (const argv of [report, instruction]) {
    const failed = await sent(argv, LEAD);
    ok(failed.code === 1 && failed.stdout === '' && /send refused/.test(failed.stderr) && failed.reqs.length === 1, `send ${argv.at(-1)} never waits after a failed send`);
  }
  for (const bad of [
    ['--wait', '--to', 'pc'], ['--wait-reply', '--to', 'a1'], ['--wait-reply', '--job', 'p/x'],
    ['--wait-reply', '--job', 'p/x', '--to', 'all'], ['--wait-reply', '--job', 'p/x', '--to', 'room'],
    [...target, '--wait', '--wait-reply'], [...target, '--for', 'pc'],
    [...target, '--after', '1'], [...target, '--idle', '2'], [...target, '--timeout', '3'],
    [...target, '--wait', '--for', 'pc'], [...target, '--wait', '--idle', 'bad'],
    [...target, '--wait', '--after', '-1'], [...target, '--wait', '--timeout', '0'],
    [...target, '--wait-reply', '--for', 'pc'], [...target, '--wait-reply', '--idle', '2'],
    [...target, '--wait-reply', '--after', '1'], [...target, '--wait-reply', '--timeout', '86401'],
    [...target, '--undelivered-after', '30'], [...target, '--wait', '--undelivered-after', '30'],
    ...['29', '3601', '30.5', 'abc', undefined].map((value) => [...target, '--wait-reply', '--undelivered-after', ...(value ? [value] : [])]),
  ]) {
    const invalid = await sent(['send', '--kind', 'REPORT', '--body', 'b', ...bad], LEAD);
    ok(invalid.code === 1 && invalid.reqs.length === 0, `send refuses ${bad.join(' ')} before any request`, invalid.stderr);
  }
  delete canned.mail_send;
  delete canned.mail_wait;

  // ---------- revoking removes the local key files and their bindings ----------
  writeBinding('paseo', 'pz2', kB.keyId);
  // While the revoke is on its way another process issues a new key for the label: that file must stay.
  const lateKey = { keyId: 'latekey0001', kind: 'agent', label: 'a2', rooms: ['p/x'], expiresAt: future(), token: mkToken('latekey0001'), issuedAt: new Date().toISOString() };
  canned['mail_admin:key-revoke'] = () => {
    writeKey(lateKey);
    return { revoked: [kB.keyId] };
  };
  const kr = await sent(['key', 'revoke', '--label', 'a2'], LEAD);
  delete canned['mail_admin:key-revoke'];
  ok(kr.code === 0 && same(lastArgs(kr), { action: 'key-revoke', label: 'a2' }), 'key revoke sends key-revoke with the label', kr.stderr);
  ok(!existsSync(join(home, 'keys', `${kA.keyId}.json`)) && !existsSync(join(home, 'keys', `${kB.keyId}.json`)), 'key revoke removes the label\'s local key files');
  ok(existsSync(join(home, 'keys', 'latekey0001.json')), 'key revoke keeps a key issued for the label while the revoke was running');
  rmSync(join(home, 'keys', 'latekey0001.json'));
  const afterRevoke = await sent(['status'], { T3CODE_THREAD_ID: 'sessA' });
  ok(afterRevoke.code !== 0 && afterRevoke.reqs.length === 0 && /no longer on this PC/.test(afterRevoke.stderr), 'a session bound to a revoked key sends nothing and is told to ask the lead again', afterRevoke.stderr.trim());

  canned['mail_admin:key-revoke'] = {revoked:[],ambiguous:2};
  const uncertain = await sent(['lead', 'revoke', '--label', 'lead1'], {}, true);
  delete canned['mail_admin:key-revoke'];
  ok(uncertain.code === 1 && /Nothing was revoked/.test(uncertain.stderr) && existsSync(join(home,'keys',leadId+'.json')),
    'an ambiguous label preserves the key and directs the owner to the exact id');
  const lrv = await sent(['lead', 'revoke', '--label', 'lead1'], {}, true);
  ok(lrv.code === 0 && same(lastArgs(lrv), { action: 'key-revoke', label: 'lead1' }) && lrv.reqs[0].auth === `Bearer ${ROOT}`, 'lead revoke sends key-revoke with the root key');
  const leadGone = await sent(['status'], { T3CODE_THREAD_ID: longId });
  ok(!existsSync(join(home, 'keys', `${leadId}.json`)) && leadGone.code !== 0 && leadGone.reqs.length === 0, 'lead revoke removes the lead key file; its session can no longer act');

  // ---------- root key never left the PC without --root ----------
  ok(rootLeaks === 0, 'the root key was sent only by commands run with --root', `leaks: ${rootLeaks}`);
  const syntaxOk = await new Promise((resolve) => spawn(process.execPath, ['--check', cli], { env: baseEnv(), stdio: 'ignore' }).on('close', (c) => resolve(c === 0)));
  ok(syntaxOk, 'node --check madang.mjs');
} catch (e) {
  failures++;
  console.log(`FAIL test crashed :: ${e.stack}`);
} finally {
  server.close();
  rmSync(home, { recursive: true, force: true });
  ok(!existsSync(home), 'temp MADANG_HOME removed');
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
