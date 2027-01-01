import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { cloudLogin, cloudWorkers, deployCloud, recoverCloud } from '../host/cloud.mjs';
import { trustedBrowser } from './trust-fixture.mjs';
import { withLanding } from '../host/cloud-landing.mjs';

const accountId = '1'.repeat(32);
const name = 'test-madang';
const options = { accountId, name, pcKey: 'p'.repeat(43), ownerPassphrase: 'o'.repeat(43), ownerKey: 'k'.repeat(43) };
const origin = 'https://test-madang.sandbox.workers.dev';
const workerId = 'a'.repeat(32);
const kvId = 'b'.repeat(32);
const oauth = 'mock-oauth-token';
const base = 'https://api.cloudflare.com/client/v4/accounts/' + accountId;
const workers = '/workers/workers';
const namespaces = '/storage/kv/namespaces';
const versions = workers + '/' + workerId + '/versions';
const ok = result => Response.json({ success: true, result });
const fail = (status, code) => Response.json({ success: false, errors: [{ code, message: oauth }] }, { status });
const execFile = promisify(childProcess.execFile);

test('only the successful Wrangler landing changes, including in the bundled Node loader', async t => {
  const cli = fileURLToPath(new URL('../node_modules/wrangler/wrangler-dist/cli.js', import.meta.url));
  const source = await readFile(cli, 'utf8');
  const local = 'http://127.0.0.1:24024';
  const page = 'https://welcome.developers.workers.dev/wrangler-oauth-consent-granted';
  const modified = withLanding(source, local);
  assert.ok(modified.includes(local + '/cloud-done'));
  assert.ok(modified.replace(local + '/cloud-done', page) === source);
  for (const invalid of ['https://example.org',local+'/other',local+'@example.org','http://127.0.0.1:65536'])
    assert.ok(withLanding(source, invalid) === source);
  assert.equal(withLanding('unknown version',local),'unknown version');
  const cwd = await mkdtemp(join(tmpdir(), 'madang-wrangler-'));
  t.after(() => rm(cwd, {recursive:true,force:true}));
  // Observe the compiled CLI source and exit before running it. The only CLI
  // arguments are login --help, even if the test loader is not supported.
  const check = `import {registerHooks} from 'node:module';
    import {pathToFileURL} from 'node:url';
    registerHooks({load(url,ctx,next){
      const loaded=next(url,ctx);
      if(url===pathToFileURL(process.argv[1]).href){
        if(!String(loaded.source).includes(process.env.MADANG_LOGIN_ORIGIN+'/cloud-done')) throw Error('missing landing');
        return {format:'commonjs',shortCircuit:true,source:'console.log("checked")'};
      }
      return loaded;
    }});`;
  const {stdout} = await execFile(process.execPath,['--import',new URL('../host/cloud-landing.mjs',import.meta.url).href,
    '--import','data:text/javascript,'+encodeURIComponent(check),cli,'login','--help'],{
    cwd,windowsHide:true,timeout:15000,env:{SystemRoot:process.env.SystemRoot, HOME:cwd, USERPROFILE:cwd, APPDATA:cwd,
      LOCALAPPDATA:cwd, WRANGLER_SEND_METRICS:'false', DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false', DOTNET_CLI_HOME:cwd, MADANG_LOGIN_ORIGIN:local}
  });
  assert.equal(stdout.trim(),'checked');
});
const prompt = 'Visit this link to authenticate: ';
const authUrl = 'https://dash.cloudflare.com/oauth2/auth?response_type=code&client_id=demo&redirect_uri=http%3A%2F%2Flocalhost%3A8976%2Foauth%2Fcallback&scope=account%3Aread&state=demo&code_challenge=demo&code_challenge_method=S256';
const promptLine = prompt + authUrl + '\n';
// The same line split across stdout reads, as a pipe may deliver it.
const split = line => [line.slice(0, 7), line.slice(7, 60), line.slice(60, 150), line.slice(150)];
const leaks = value => ['state=demo', 'code_challenge', 'oauth2/auth', oauth].some(x => String(value).includes(x));
const never = () => assert.fail('opener must not run');
let bundle;

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'Madang Host 테스트 & '));
  const original = childProcess.execFile, originalSpawn = childProcess.spawn;
  t.after(async () => {
    childProcess.execFile = original;
    childProcess.spawn = originalSpawn;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const state = { dir, calls: [], commands: [], versions: [], scripts: [], settings: {}, secrets: [], delayed: 0, kills: 0,
    accounts: [{ id: accountId, name: 'Demo', extra: oauth }], login: { chunks: split(promptLine), code: 0 } };
  // Wrangler login is a mocked process: stdout replays state.login, then close(code) after stdout ends.
  // Anything else spawned (a browser, another CLI) is refused.
  childProcess.spawn = (exe, argv, opts) => {
    // Miniflare's local workerd runtime (offline, no network) is the only real process allowed.
    if (/[\\/]node_modules[\\/].*[\\/]bin[\\/]workerd(?:\.exe)?$/.test(exe)) return originalSpawn(exe, argv, opts);
    const preloader = argv[1] === '--import' ? argv[2] : undefined;
    const [flag, cli, cmd, ...args] = preloader ? [argv[0],...argv.slice(3)] : argv;
    state.commands.push({ exe, flag, cli, cmd, args, opts, preloader, spawned: true });
    if (exe !== process.execPath || cmd !== 'login') throw Error('unexpected spawn');
    const script = state.login;
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    let killed = false, closed = false;
    const close = code => { if (!closed) { closed = true; child.emit('close', code, code === null ? 'SIGTERM' : null); } };
    child.kill = () => {
      state.kills++;
      if (killed) return false;
      killed = true;
      child.stdout.destroy();
      setImmediate(close, null);
      return true;
    };
    opts.signal?.addEventListener('abort', () => {
      // Like Node: an aborted spawn kills the child and reports an AbortError.
      if (child.kill()) child.emit('error', new DOMException('aborted', 'AbortError'));
    }, { once: true });
    (async () => {
      await new Promise(setImmediate);
      if (script.spawnError) return child.emit('error', Error(oauth));
      for (const chunk of script.chunks) {
        await new Promise(setImmediate);
        if (killed) return;
        child.stdout.write(chunk);
      }
      if (script.hang) return;
      await new Promise(setImmediate);
      if (killed) return;
      child.stdout.end();
      try { await finished(child.stdout); } catch { return; }
      if (!killed) close(script.code);
    })();
    return child;
  };
  // Only the offline bundler may start a real process. Never launch login/auth against a real account.
  childProcess.execFile = function () { throw Error('unexpected invocation'); };
  childProcess.execFile[promisify.custom] = async (exe, argv, opts) => {
    const [flag, cli, cmd, ...args] = argv;
    state.commands.push({ exe, flag, cli, cmd, args, opts });
    if (state.cliError) throw Error(oauth);
    if (cmd === 'login') throw Error('login must use spawn');
    if (cmd === 'whoami') return { stdout: JSON.stringify({
      loggedIn: true, authType: 'OAuth Token', accounts: state.accounts, email: 'private@example.com',
    }) };
    if (cmd === 'auth' && args[0] === 'token') return { stdout: JSON.stringify({ type: 'oauth', token: oauth }) };
    if (cmd !== 'deploy' || !args.includes('--dry-run')) throw Error('live invocation blocked');
    const file = args[args.indexOf('--outfile') + 1];
    state.config = JSON.parse(await readFile(args[args.indexOf('--config') + 1], 'utf8'));
    if (!bundle) {
      try {
        await execFile(exe, argv, opts);
      } catch (error) {
        // This invocation is offline, with only the public fixture config.
        t.diagnostic(error.stderr);
        throw error;
      }
      bundle = await readFile(file);
    } else await writeFile(file, bundle);
    return { stdout: '' };
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (state.dispatch && new URL(url.url ?? url).origin === origin) return state.dispatch(url, init);
    const path = url.slice(base.length);
    const body = init.body && JSON.parse(init.body);
    state.calls.push({ url, path, method: init.method, redirect: init.redirect, headers: init.headers });
    if (path === '/workers/subdomain') return state.subdomain?.() ?? ok({ subdomain: 'sandbox' });
    if (path.startsWith(workers + '?')) {
      if (state.secondPage && path.endsWith('&page=1'))
        return Response.json({ success: true, result: [{ name: 'other-worker' }], result_info: { total_pages: 2 } });
      return ok(state.worker ? [state.worker] : []);
    }
    if (path === workers) {
      if (state.worker || state.concurrentCreate) return fail(409, 123);
      state.worker = { id: state.newId ?? workerId, ...body };
      if (state.loseWorker) throw Error(oauth);
      return ok(state.worker);
    }
    const versionPath = workers + '/' + state.worker?.id + '/versions';
    // Cloudflare can report a just-created Worker as missing (10007) for a while.
    const missing = kind => {
      if (!(state.missing?.[kind] > 0)) return;
      state.missing[kind]--;
      state.onMissing?.(kind);
      return fail(404, 10007);
    };
    if (path === versionPath) return missing('versions') ?? ok(state.versions);
    if (path.startsWith(namespaces + '?')) return ok(state.kv ? [state.kv] : []);
    if (path === namespaces) {
      state.kv = { id: kvId, ...body };
      if (state.loseKV) throw Error(oauth);
      return ok(state.kv);
    }
    if (path === versionPath + '?deploy=true') {
      state.upload = body;
      state.versions.push({ id: 'v1-id', number: 1, annotations: body.annotations });
      if (state.loseUpload) throw Error(oauth);
      return ok(state.versions[0]);
    }
    if (path === '/workers/scripts') return ok(state.scripts.map(id => ({ id })));
    const [, script, what] = path.match(/^\/workers\/scripts\/([^/]+)\/(settings|secrets)$/) ?? [];
    if (what === 'settings') return ok({ bindings: (state.settings[script] ?? []).map(({ text, ...b }) => ({ ...b, ...(b.type === 'plain_text' && { text }) })) });
    if (what === 'secrets' && init.method === 'PUT') {
      if (state.failSecret === body.name) return fail(500, 1);
      state.secrets.push({ script, ...body });
      await state.onSecret?.(body);
      return ok({ name: body.name, type: body.type });
    }
    if (path === '/workers/scripts/' + name + '/deployments')
      return missing('deployments') ?? ok({ deployments: state.inactive || state.delayed-- > 0 ? [] : [{ versions: [{ version_id: 'v1-id', percentage: 100 }] }] });
    return fail(400, 12345);
  });
  return state;
}

async function signIn(s, chunks, options = {}) {
  s.login = { chunks, code: 0, ...options };
  const opened = [];
  const parent = { USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA };
  const result = cloudLogin(s.dir, { opener: link => {
    // The browser opens in the user's normal profile, not in the isolated Wrangler home.
    assert.deepEqual({ USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA }, parent);
    opened.push(link);
  } });
  return { result, opened };
}

test('the success URL customization is scoped to the one login child', async t => {
  const s = await sandbox(t);
  const opened = [];
  const completionOrigin = 'http://127.0.0.1:25981';
  const result = await cloudLogin(s.dir,{completionOrigin,opener:url=>opened.push(url)});
  const [login,who] = s.commands;
  assert.equal(login.preloader,new URL('../host/cloud-landing.mjs', import.meta.url).href);
  assert.equal(login.opts.env.MADANG_LOGIN_ORIGIN,completionOrigin);
  assert.equal(who.opts.env.MADANG_LOGIN_ORIGIN,undefined);
  assert.deepEqual(opened,[authUrl]);
  assert.deepEqual(result,{accounts:[{id:accountId,name:'Demo'}]});
});

test('login opens the Cloudflare link in the normal browser once while Wrangler stays isolated', async t => {
  const s = await sandbox(t);
  const { result, opened } = await signIn(s, split(promptLine));
  const value = await result;
  assert.deepEqual(value, { accounts: [{ id: accountId, name: 'Demo' }] });
  assert.deepEqual(opened, [authUrl]);
  assert.ok(!leaks(JSON.stringify(value)));
  assert.deepEqual(s.commands.map(c => [c.cmd, !!c.spawned]), [['login', true], ['whoami', false]]);
  const [login] = s.commands;
  assert.equal(login.flag, '--no-warnings');
  assert.ok(login.args.includes('--browser=false') && !login.args.includes('--browser'));
  assert.equal(login.args.at(-2), '--config');
  assert.deepEqual(login.opts.stdio, ['ignore', 'pipe', 'ignore']);
  assert.equal(login.opts.timeout, 180_000);
  assert.ok(login.opts.signal === undefined || login.opts.signal instanceof AbortSignal);
  for (const { exe, cli, opts } of s.commands) {
    assert.equal(exe, process.execPath);
    assert.ok(cli.endsWith(join('node_modules', 'wrangler', 'wrangler-dist', 'cli.js')));
    assert.equal(opts.shell, false);
    assert.equal(opts.windowsHide, true);
    assert.notEqual(opts.env, process.env);
    assert.equal(opts.env.USERPROFILE, join(s.dir, 'cloudflare'));
    assert.equal(opts.env.LOCALAPPDATA, opts.env.USERPROFILE);
    assert.equal(opts.env.XDG_CONFIG_HOME, opts.env.USERPROFILE);
    assert.equal(opts.env.CLOUDFLARE_AUTH_USE_KEYRING, 'false');
    assert.equal(opts.env.WRANGLER_WRITE_LOGS, 'false');
    assert.equal(opts.env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH, 'false');
    for (const key of ['CLOUDFLARE_API_TOKEN', 'CF_API_KEY', 'NODE_OPTIONS']) assert.ok(!(key in opts.env));
  }
  assert.notEqual(process.env.USERPROFILE, join(s.dir, 'cloudflare'));
  assert.deepEqual(await readdir(join(s.dir, 'cloudflare')), []);
});

test('login ignores unrelated output and opens only the first valid link', async t => {
  const s = await sandbox(t);
  const noise = 'wrangler 4.x\r\n\u001b[33mAttempting to login via OAuth...\u001b[0m\r\nVisit this page later: https://example.com/\n' +
    'Opening a link in your default browser: ' + authUrl.replace('state=demo', 'state=other') + '\n';
  const coloured = '\u001b[2m' + prompt + '\u001b[22m' + authUrl + '\r\n';
  const { result, opened } = await signIn(s, [...split(noise + coloured), promptLine, 'Successfully logged in.\n']);
  assert.deepEqual(await result, { accounts: [{ id: accountId, name: 'Demo' }] });
  assert.deepEqual(opened, [authUrl]);
  assert.equal(s.kills, 0);
});

test('login refuses links outside the Cloudflare OAuth page without opening them', async t => {
  const s = await sandbox(t);
  const bad = [
    authUrl.replace('https://dash.cloudflare.com', 'https://dash.cloudflare.com.evil.example'),
    authUrl.replace('https://dash.cloudflare.com', 'http://dash.cloudflare.com'),
    authUrl.replace('https://', 'https://user:pass@'),
    authUrl.replace('/oauth2/auth', '/oauth2/other'),
    authUrl.replace('localhost%3A8976', 'evil.example%3A8976'),
    authUrl + '&redirect_uri=http%3A%2F%2Flocalhost%3A8976%2Foauth%2Fcallback',
    authUrl.replace('code_challenge_method=S256', 'code_challenge_method=plain'),
    authUrl.replace('&state=demo', ''),
    authUrl + '#fragment',
    'javascript:alert(1)',
    'not a url',
  ];
  for (const link of bad) {
    const before = s.kills;
    const { result, opened } = await signIn(s, split(prompt + link + '\n' + promptLine));
    await assert.rejects(result, error => !leaks(error) && !leaks(error.stack) && /로그인/.test(error.message));
    assert.deepEqual(opened, [], link);
    assert.ok(s.kills > before, link);
  }
  assert.ok(!s.commands.some(c => c.cmd === 'whoami'));
  assert.deepEqual(await readdir(join(s.dir, 'cloudflare')), []);
});

test('failed logins report one message without the link or CLI output', async t => {
  const s = await sandbox(t);
  for (const [chunks, options] of [
    [split(promptLine), { code: 1 }],
    [split(promptLine + oauth + '\n'), { code: null }],
    [['Login failed: ' + oauth + '\n'], { code: 0 }],
    [[], { code: 0 }],
    [[], { spawnError: true }],
  ]) {
    const { result } = await signIn(s, chunks, options);
    await assert.rejects(result, error => !leaks(error) && !leaks(error.stack) && /로그인/.test(error.message));
  }
  assert.ok(!s.commands.some(c => c.cmd === 'whoami'));
  s.cliError = true;
  const { result, opened } = await signIn(s, split(promptLine));
  await assert.rejects(result, error => !leaks(error) && /로그인/.test(error.message));
  assert.equal(opened.length, 1);
  assert.deepEqual(await readdir(join(s.dir, 'cloudflare')), []);
});

test('cancelling a login kills Wrangler and frees the profile', async t => {
  const s = await sandbox(t);
  for (const chunks of [split(promptLine), []]) {
    const controller = new AbortController();
    const opened = [];
    s.login = { chunks, hang: true };
    const before = s.kills, started = s.commands.length;
    const result = cloudLogin(s.dir, { signal: controller.signal, opener: link => opened.push(link) });
    while (s.commands.length === started || opened.length < Math.min(chunks.length, 1)) await new Promise(setImmediate);
    controller.abort();
    await assert.rejects(result, error => error.name === 'AbortError' && !leaks(error));
    assert.equal(s.kills, before + 1);
    assert.equal(opened.length, chunks.length ? 1 : 0);
  }
  assert.ok(!s.commands.some(c => c.cmd === 'whoami'));
  const { result, opened } = await signIn(s, split(promptLine));
  assert.deepEqual(await result, { accounts: [{ id: accountId, name: 'Demo' }] });
  assert.deepEqual(opened, [authUrl]);
  assert.deepEqual(await readdir(join(s.dir, 'cloudflare')), []);
});

test('bundled Wrangler dry-run produces a complete first deployment with secrets only in the upload', async t => {
  const s = await sandbox(t);
  assert.deepEqual(await deployCloud(s.dir, options), { origin });
  assert.deepEqual(s.commands.map(c => c.cmd), ['whoami', 'auth', 'deploy']);
  assert.ok(s.calls.every(c => c.url.startsWith(base + '/') && c.redirect === 'error' && c.headers.Authorization === 'Bearer ' + oauth));
  assert.deepEqual(s.calls.filter(c => c.method === 'POST').map(c => c.path), [workers, namespaces, versions + '?deploy=true']);
  assert.equal(s.worker.subdomain.enabled, true);
  assert.equal(s.worker.name, name);
  assert.equal(s.upload.migrations.new_tag, 'v1');
  assert.deepEqual(s.upload.migrations.steps, [{ new_sqlite_classes: ['Mailbox'] }]);
  assert.ok(s.upload.modules.some(m => m.name === s.upload.main_module && m.content_type === 'application/javascript+module' && m.content_base64.length > 1000));
  const bindings = Object.fromEntries(s.upload.bindings.map(b => [b.name, b]));
  assert.equal(bindings.PUBLIC_ORIGIN.text, origin);
  assert.equal(bindings.DOT_LABELS.text, '', 'a new server offers dot1 to dot99');
  assert.equal(bindings.CONSOLE_ENABLED.text, '1');
  assert.equal(bindings.DEV_MODE.text, '0');
  assert.equal(bindings.MAILBOX.class_name, 'Mailbox');
  assert.equal(bindings.OAUTH_KV.namespace_id, kvId);
  assert.deepEqual(bindings.PC_KEY, { name: 'PC_KEY', type: 'secret_text', text: options.pcKey });
  assert.deepEqual(bindings.OWNER_KEY, { name: 'OWNER_KEY', type: 'secret_text', text: options.ownerKey });
  assert.deepEqual(bindings.OWNER_PASSPHRASE, { name: 'OWNER_PASSPHRASE', type: 'secret_text', text: options.ownerPassphrase });
  const files = await readdir(join(s.dir, 'cloudflare'), { recursive: true });
  assert.ok(!files.some(f => f.startsWith('run-') || f.endsWith('.log')));
  for (const secret of [options.pcKey, options.ownerPassphrase, oauth]) {
    assert.ok(!JSON.stringify([s.commands, s.config, s.worker, s.kv]).includes(secret));
    assert.ok(!bundle.includes(secret));
  }
});

test('first deployment waits for activation without another upload', async t => {
  const s = await sandbox(t);
  s.delayed = 1;
  assert.deepEqual(await deployCloud(s.dir, options), { origin });
  assert.equal(s.calls.filter(c => c.path.endsWith('/deployments')).length, 2);
  assert.equal(s.versions.length, 1);
});

test('a new Worker that briefly reads as missing settles with exactly one create, KV and upload', async t => {
  const s = await sandbox(t);
  s.missing = { versions: 2, deployments: 1 };
  assert.deepEqual(await deployCloud(s.dir, options), { origin });
  assert.deepEqual(s.calls.filter(c => c.method !== 'GET').map(c => c.path), [workers, namespaces, versions + '?deploy=true']);
  assert.equal(s.calls.filter(c => c.path === versions).length, 3);
  assert.equal(s.calls.filter(c => c.path.endsWith('/deployments')).length, 2);
  assert.equal(s.versions.length, 1);
});

test('missing workers.dev subdomain (10007) is still refused at once', async t => {
  const s = await sandbox(t);
  s.subdomain = () => fail(404, 10007);
  await assert.rejects(deployCloud(s.dir, options), /workers\.dev/);
  assert.deepEqual(s.calls.map(c => c.path), ['/workers/subdomain']);
});

test('an exhausted or cancelled 10007 wait writes nothing beyond the Worker', async t => {
  const s = await sandbox(t);
  s.missing = { versions: Infinity };
  await assert.rejects(deployCloud(s.dir, options), error => /10007/.test(error.message) && !leaks(error));
  assert.equal(s.calls.filter(c => c.path === versions).length, 6);
  assert.deepEqual(s.calls.filter(c => c.method !== 'GET').map(c => c.path), [workers]);
  const controller = new AbortController();
  s.onMissing = () => controller.abort();
  const before = s.calls.length;
  await assert.rejects(deployCloud(s.dir, { ...options, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(s.calls.slice(before).filter(c => c.path === versions).length, 1);
  assert.deepEqual(s.calls.filter(c => c.method !== 'GET').map(c => c.path), [workers]);
});

test('invalid inputs, inaccessible accounts and unregistered subdomains stop before any writes', async t => {
  const s = await sandbox(t);
  for (const value of ['../x', 'bad & name', '-bad', 'bad-', 'a'.repeat(64), 'x.y'])
    await assert.rejects(deployCloud(s.dir, { ...options, name: value }), /Worker/);
  await assert.rejects(deployCloud(s.dir, { ...options, accountId: '../' }), /계정/);
  await assert.rejects(deployCloud(s.dir, { ...options, pcKey: 'short' }), /키/);
  assert.equal(s.commands.length, 0);
  await assert.rejects(deployCloud(s.dir, { ...options, accountId: '2'.repeat(32) }), /계정/);
  assert.equal(s.calls.length, 0);
  s.subdomain = () => fail(404, 10007);
  await assert.rejects(deployCloud(s.dir, options), /workers\.dev/);
  s.subdomain = () => ok({ subdomain: 'evil.invalid' });
  await assert.rejects(deployCloud(s.dir, options), /workers\.dev/);
  assert.ok(s.calls.every(c => c.method === 'GET'));
});

test('never overwrite an existing Worker on first attempt or retry', async t => {
  const s = await sandbox(t);
  s.worker = { name, id: workerId, tags: ['another-install'] };
  s.secondPage = true;
  await assert.rejects(deployCloud(s.dir, options), /이미/);
  await assert.rejects(deployCloud(s.dir, options), /이미/);
  assert.ok(s.calls.every(c => c.method === 'GET'));
  s.worker = undefined;
  s.concurrentCreate = true;
  await assert.rejects(deployCloud(s.dir, options), /이미/);
  assert.deepEqual(s.calls.filter(c => c.method !== 'GET').map(c => c.path), [workers]);
});

test('lost creation replies recover by private marker without duplicate writes or replacing keys', async t => {
  const s = await sandbox(t);
  s.loseWorker = true;
  await assert.rejects(deployCloud(s.dir, options), /다시/);
  s.loseKV = true;
  await assert.rejects(deployCloud(s.dir, options), error => !String(error).includes(oauth) && /다시/.test(error.message));
  s.loseUpload = true;
  await assert.rejects(deployCloud(s.dir, options), /다시/);
  s.inactive = true;
  await assert.rejects(deployCloud(s.dir, options), /활성화/);
  s.inactive = false;
  assert.deepEqual(await deployCloud(s.dir, options), { origin });
  await assert.rejects(deployCloud(s.dir, { ...options, pcKey: 'x'.repeat(43) }), /이미/);
  s.versions.push({ number: 2 });
  await assert.rejects(deployCloud(s.dir, options), /이미/);
  assert.deepEqual(s.calls.filter(c => c.method !== 'GET').map(c => c.path), [workers, namespaces, versions + '?deploy=true']);
});

test('cancellation clears the busy state and transient reads retry safely', async t => {
  const s = await sandbox(t);
  const controller = new AbortController();
  s.subdomain = () => { controller.abort(Error(oauth)); throw Error(oauth); };
  const first = deployCloud(s.dir, { ...options, signal: controller.signal });
  await assert.rejects(cloudLogin(s.dir, { opener: never }), /진행 중/);
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual(await readdir(join(s.dir, 'cloudflare')), []);
  let attempts = 0;
  s.subdomain = () => ++attempts === 1 ? fail(503, 123) : ok({ subdomain: 'sandbox' });
  assert.deepEqual(await deployCloud(s.dir, options), { origin });
  assert.equal(attempts, 2);
});

test('recreating a deleted Worker never reuses its old OAuth store', async t => {
  const s = await sandbox(t);
  await deployCloud(s.dir, options);
  const oldTitle = s.kv.title;
  s.worker = undefined;
  s.versions = [];
  s.newId = 'c'.repeat(32);
  await deployCloud(s.dir, options);
  assert.notEqual(s.kv.title, oldTitle);
  assert.equal(s.calls.filter(c => c.method === 'POST' && c.path === namespaces).length, 2);
});

const madang = (at, more = []) => [
  { name: 'MAILBOX', type: 'durable_object_namespace' }, { name: 'OAUTH_KV', type: 'kv_namespace' },
  { name: 'PC_KEY', type: 'secret_text', text: 'hidden' }, { name: 'PUBLIC_ORIGIN', type: 'plain_text', text: at }, ...more];

test('another PC takes a server over with the Cloudflare account, and only a Madang server', async t => {
  const s = await sandbox(t), other = 'https://second.sandbox.workers.dev';
  s.scripts = ['website', 'second', name, 'Not_a_label'];
  s.settings = { website: [{ name: 'PC_KEY', type: 'secret_text' }], second: madang(other), [name]: madang(origin) };
  assert.deepEqual(await cloudWorkers(s.dir, { accountId }), [{ name: 'second', origin: other }, { name, origin }]);
  assert.ok(s.calls.every(c => c.method === 'GET'), 'looking changes nothing');
  const keys = { accountId, name, pcKey: options.pcKey, ownerKey: options.ownerKey };
  assert.deepEqual(await recoverCloud(s.dir, keys), { origin });
  assert.deepEqual(s.secrets, [{ script: name, name: 'OWNER_KEY', text: options.ownerKey, type: 'secret_text' },
    { script: name, name: 'PC_KEY', text: options.pcKey, type: 'secret_text' }]);
  s.secrets = [];
  await assert.rejects(recoverCloud(s.dir, { ...keys, name: 'website' }), /마당 서버가 아닙니다/);
  await assert.rejects(recoverCloud(s.dir, { ...keys, name: '../x' }));
  await assert.rejects(recoverCloud(s.dir, { ...keys, ownerKey: 'short' }));
  await assert.rejects(recoverCloud(s.dir, { ...keys, accountId: '2'.repeat(32) }), e => e.kind === 'login');
  assert.deepEqual(s.secrets, []);
  s.failSecret = 'PC_KEY';
  await assert.rejects(recoverCloud(s.dir, keys));
  delete s.failSecret;
  assert.deepEqual(await recoverCloud(s.dir, keys), { origin }, 'tried again it is complete');
});

test('the wizard upload runs as a Worker and the owner PC resumes after password setup without pairing', async t => {
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  const s = await sandbox(t);
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'MADANG_HOST_STARTUP_DIR'])
    process.env[key] = s.dir;
  // As on a real PC, the general workspace under the profile lives outside the folder of the Host and
  // %LOCALAPPDATA%\Madang, which are private to it.
  process.env.LOCALAPPDATA = join(s.dir, 'AppData', 'Local');
  const { controller } = await import('../host/control.mjs');
  const opened = [];
  const start = (dir = join(s.dir, 'host')) => controller(dir, { opener: link => opened.push(link), settle: 50 });
  let worker, pc = start(), heir;
  try {
    const login = await pc.handle('cloud-login', {});
    const logins = opened.splice(0);
    assert.deepEqual(logins, [authUrl]);
    assert.ok(!leaks(JSON.stringify(login)));
    assert.deepEqual(await pc.handle('deploy', { accountId, name }), { origin });
    const v = s.upload;
    const bindings = Object.fromEntries(v.bindings.filter(b => b.text !== undefined).map(b => [b.name, b.text]));
    const opts = () => ({ ...convertV4MiniflareOptions({
      host: '127.0.0.1', port: 0, cf: false,
      modules: v.modules.toSorted((a, b) => Number(b.name === v.main_module) - Number(a.name === v.main_module))
        .map(m => ({ type: m.content_type === 'text/plain' ? 'Text' : 'ESModule',
          path: m.name, contents: Buffer.from(m.content_base64, 'base64').toString() })),
      compatibilityDate: v.compatibility_date, compatibilityFlags: v.compatibility_flags,
      bindings,
      durableObjects: Object.fromEntries(v.bindings.filter(b => b.type === 'durable_object_namespace')
        .map(b => [b.name, { className: b.class_name, useSQLite: v.migrations.steps[0].new_sqlite_classes.includes(b.class_name) }])),
      kvNamespaces: v.bindings.filter(b => b.type === 'kv_namespace').map(b => b.name),
      outboundService: () => { throw Error('Unexpected external call'); },
    }), enableDevRegistry: false, telemetry: { enabled: false } });
    worker = new Miniflare(opts());
    const paths = [];
    let ready = false;
    s.dispatch = async (url, init) => {
      paths.push(new URL(url.url ?? url).pathname);
      if (!ready) return new Response('There is nothing here yet', { status: 404 });
      if (!(url instanceof Request)) return worker.dispatchFetch(url, init);
      return worker.dispatchFetch(url.url, { method: url.method, headers: url.headers, ...(url.method === 'POST' && { body: await url.text() }) });
    };
    const password = randomBytes(24).toString('base64url'), first = { origin, password, confirmation: password };
    // A moment after its deployment a server may not answer yet.
    await assert.rejects(pc.handle('owner-setup', first));
    assert.equal((await pc.handle('status')).pendingOrigin, origin);
    ready = true;
    assert.deepEqual(await pc.handle('owner-setup', first), { configured: true, set: true });
    assert.equal(s.versions.length, 1);
    await pc.stop();
    pc = start();
    assert.equal((await pc.handle('status')).pendingOrigin, origin);
    assert.equal((await pc.handle('owner-status', { origin })).configured, true);
    assert.deepEqual(await pc.handle('owner-setup', first), { configured: true, set: false });
    const settings = { origin, name: 'Main', roots: [], providers: [],
      pcWorkspace: true, discoverGit: false,
      autoStart: false, permission: 'read' };
    await pc.handle('save', settings);
    const enter = async from => {
      const browser = trustedBrowser({ base: origin }), invite = new URL((await from.handle('open')).consoleUrl).hash.slice('#enroll='.length);
      await browser.call('auth/password', { password });
      assert.deepEqual(await browser.call('auth/trust', { action: 'request', name: 'This PC', invite }), { state: 'approved' });
      await browser.call('session');
      return { browser, invite };
    };
    const { browser, invite } = await enter(pc), web = (path, body) => browser.call(path, body);
    const status = await pc.handle('status');
    assert.ok(status.online && status.configured && !status.ownerPending && !status.pendingOrigin);
    assert.ok(!paths.includes('/device/v1/pair'));
    const [main] = (await web('hosts')).hosts;
    assert.deepEqual(main.projects.map(p => p.id), ['pc-workspace']);
    const { job } = await web('project', { hostId: main.hostId, projectId: 'pc-workspace' });
    assert.equal((await web('room?job=' + job)).permission, 'read');
    for (const secret of [invite, password, oauth]) assert.ok(!JSON.stringify(status).includes(secret));

    // The PC is gone. Another one signs in to Cloudflare and becomes the owner PC of the same server.
    s.scripts = [name];
    s.settings = { [name]: v.bindings };
    s.onSecret = async ({ name, text }) => {
      bindings[name] = text;
      await worker.setOptions(opts());
    };
    const second = join(s.dir, 'second');
    heir = start(second);
    await assert.rejects(heir.handle('cloud-workers', { accountId }), e => e.kind === 'login');
    await heir.handle('cloud-login', {});
    assert.deepEqual(await heir.handle('cloud-workers', { accountId }), { workers: [{ name, origin }] });
    assert.deepEqual(await heir.handle('cloud-recover', { accountId, name }), { origin, configured: true });
    await assert.rejects(pc.handle('security', {}));
    await heir.handle('save', { ...settings, name: 'Second' });
    assert.deepEqual((await heir.handle('security', {})).devices, []);
    await browser.call('rooms', null, 401);
    await browser.call('auth/password', { password });
    assert.equal((await browser.call('session', null, 403)).error, 'device_pending');
    assert.ok((await (await enter(heir)).browser.call('rooms')).rooms.some(r => r.job === job), 'the rooms are still there');
  } finally {
    await pc.stop();
    await heir?.stop();
    await worker?.dispose();
  }
});
