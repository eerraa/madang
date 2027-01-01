import childProcess from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify, stripVTControlCharacters } from 'node:util';
import { createInterface } from 'node:readline';
import { plain } from '../jsonc.mjs';
import { InputError, openBrowser } from './platform.mjs';

const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'node_modules', 'wrangler', 'wrangler-dist', 'cli.js');
const busy = new Set();
const validId = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const validLabel = value => typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
const loginError = 'Cloudflare 로그인을 완료하지 못했습니다. 브라우저에서 승인을 마친 뒤 다시 시도하세요.';
const conflict = '같은 이름의 Worker가 이미 있습니다. 다른 이름을 선택하세요.';
const subdomainError = 'Cloudflare 대시보드의 Workers & Pages에서 workers.dev 하위 도메인을 설정한 뒤 다시 시도하세요.';
// kind: what the wizard can do about it: 'login', 'taken' (another name) or 'subdomain'.
class CloudError extends InputError {}
// A Worker created moments ago can read as missing (10007) until Cloudflare propagates it.
const settling = [500, 1000, 2000, 4000, 8000];

// Never use the user's Wrangler profile, keychain, project .env, CLI hooks or debug logs.
function environment(home, cwd) {
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATH', 'PATHEXT', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return {
    ...env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home,
    TEMP: cwd, TMP: cwd, TMPDIR: cwd, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false',
    CLOUDFLARE_AUTH_USE_KEYRING: 'false', WRANGLER_WRITE_LOGS: 'false',
    WRANGLER_SEND_METRICS: 'false', WRANGLER_SEND_ERROR_REPORTS: 'false',
    WRANGLER_HIDE_BANNER: 'true', WRANGLER_NO_SKILLS_UPDATE_PROMPTS: 'true',
    NODE_USE_SYSTEM_CA: '1', // As trustSystem does for Madang's own programs.
  };
}

// Wrangler must never launch the browser itself: its private USERPROFILE and
// LOCALAPPDATA would create a second browser profile inside the Host folder.
// Read the bundled CLI's one login prompt while it waits for its callback.
// Neither the prompt nor the OAuth state is returned to the settings page.
function login(argv, options, opener) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(process.execPath, argv, {
      ...options, timeout: 180_000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let opened = false, failed = false;
    const fail = () => {
      failed = true;
      lines.close();
      child.kill();
    };
    child.once('error', () => reject(new CloudError(loginError, 'login')));
    child.once('close', code => {
      lines.close();
      if (code === 0 && opened && !failed) resolve();
      else reject(new CloudError(loginError, 'login'));
    });
    lines.on('error', fail);
    lines.on('line', line => {
      if (failed || opened || options.signal?.aborted) return;
      const prompt = 'Visit this link to authenticate: ';
      const text = stripVTControlCharacters(line).trim();
      if (!text.startsWith(prompt)) return;
      try {
        const url = new URL(text.slice(prompt.length));
        const params = url.searchParams;
        if (url.origin !== 'https://dash.cloudflare.com' || url.pathname !== '/oauth2/auth' ||
            url.username || url.password || url.hash ||
            params.getAll('redirect_uri').length !== 1 ||
            params.get('redirect_uri') !== 'http://localhost:8976/oauth/callback' ||
            params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' ||
            !params.get('client_id') || !params.get('state') || !params.get('code_challenge')) return fail();
        opened = true;
        opener(url.href);
      } catch { fail(); }
    });
  });
}

async function isolated(stateDir, signal, operation) {
  if (!isAbsolute(stateDir)) throw new CloudError('설정 폴더 경로를 확인하세요.');
  const home = resolve(stateDir, 'cloudflare');
  if (busy.has(home)) throw new CloudError('Cloudflare 작업이 진행 중입니다. 잠시 후 다시 시도하세요.');
  busy.add(home);
  let cwd;
  try {
    signal?.throwIfAborted();
    await mkdir(home, { recursive: true, mode: 0o700 });
    cwd = await mkdtemp(join(home, 'run-'));
    const config = join(cwd, 'wrangler.json');
    await writeFile(config, '{}');
    const argv = args => ['--no-warnings', cli, ...args, '--config', config];
    const options = { env: environment(home, cwd), cwd, windowsHide: true, shell: false, signal };
    async function wrangler(args, message = loginError) {
      try {
        // Invoke the CLI entry point directly so cancelling kills the actual Wrangler process.
        const { stdout } = await promisify(childProcess.execFile)(process.execPath,
          argv(args), { ...options, timeout: 90_000, maxBuffer: 2 ** 20 });
        return args.includes('--json') ? JSON.parse(stdout) : undefined;
      } catch {
        // execFile errors include captured output, possibly OAuth data.
        throw new CloudError(message);
      }
    }
    return await operation({ home, cwd, config, wrangler,
      signIn: (opener, origin) => {
        const args = argv(['login', '--browser=false', '--scopes', 'account:read', 'user:read',
          'workers:write', 'workers_kv:write', 'workers_scripts:write']);
        if (!origin) return login(args, options, opener);
        args.splice(1, 0, '--import', new URL('./cloud-landing.mjs', import.meta.url).href);
        return login(args, { ...options, env: { ...options.env, MADANG_LOGIN_ORIGIN: origin } }, opener);
      } });
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Cloudflare 작업을 취소했습니다.', 'AbortError');
    if (error instanceof CloudError) throw error;
    throw new CloudError('Cloudflare 설정을 준비하지 못했습니다. 설치 파일과 설정 폴더를 확인하세요.');
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    busy.delete(home);
  }
}

async function accounts(wrangler) {
  const user = await wrangler(['whoami', '--json']);
  if (!user?.loggedIn || user.authType !== 'OAuth Token' || !Array.isArray(user.accounts)) throw new CloudError(loginError, 'login');
  const list = user.accounts.filter(a => validId(a?.id) && typeof a.name === 'string').map(({ id, name }) => ({ id, name }));
  if (!list.length) throw new CloudError('사용할 수 있는 Cloudflare 계정이 없습니다. 계정 권한을 확인하세요.');
  return list;
}

export async function cloudLogin(stateDir, { signal, opener = openBrowser, completionOrigin } = {}) {
  return isolated(stateDir, signal, async ({ wrangler, signIn }) => {
    await signIn(opener, completionOrigin);
    return { accounts: await accounts(wrangler) };
  });
}

function cloudflare(accountId, token, signal) {
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + accountId;
  // `settle` waits out a transient 10007 on reads of a Worker this wizard already verified.
  async function request(path, body, { settle = false, method = body ? 'POST' : 'GET' } = {}) {
    // Never blindly retry a creation. A lost POST response is reconciled on the next wizard attempt.
    for (let attempt = 0, waits = 0; ; ) {
      const timeout = AbortSignal.timeout(body ? 90_000 : 20_000);
      let response, data;
      try {
        response = await fetch(base + path, {
          method, redirect: 'error',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        data = await response.json();
      } catch {
        signal?.throwIfAborted();
      }
      if (response?.ok && data?.success === true && data.result != null) return data;
      const status = response?.status;
      const code = data?.errors?.[0]?.code;
      if (status === 401 || status === 403 || code === 10000)
        throw new CloudError('Cloudflare 계정 권한을 확인하고 다시 로그인하세요.', 'login');
      if (path === '/workers/subdomain' && code === 10007) throw new CloudError(subdomainError, 'subdomain');
      if (path === '/workers/workers' && status === 409) throw new CloudError(conflict, 'taken');
      if (!body && settle && code === 10007 && waits < settling.length) {
        await delay(settling[waits++], undefined, { signal });
        continue;
      }
      if (!body && attempt < 2 && (!data || status >= 500 || status === 429)) {
        await delay(500 * ++attempt, undefined, { signal });
        continue;
      }
      const reason = Number.isInteger(code) ? ' (' + code + ')' : '';
      throw new CloudError('Cloudflare 요청에 실패했습니다' + reason + '. 잠시 후 같은 이름으로 다시 시도하세요.');
    }
  }
  async function find(path, matches) {
    for (let page = 1; ; page++) {
      const data = await request(path + '?per_page=100&page=' + page);
      const found = data.result.find(matches);
      if (found || page >= (data.result_info?.total_pages ?? 1)) return found;
    }
  }
  return { request, find };
}

// Wrangler emits its multipart upload without secrets. Keep its module names, MIME types,
// bindings and flags. Dry runs omit migrations, so supply the initial migration chain below.
async function build({ config, cwd, wrangler }, name, origin) {
  const base = JSON.parse(plain(await readFile(join(root, 'wrangler.jsonc'), 'utf8')));
  const { ALLOWED_CLIENT_DOMAINS, CALLBACK_HOSTS, DOT_LABELS, DCR_ENABLED } = base.vars;
  const settings = {
    name, main: join(root, 'src', 'index.ts'),
    compatibility_date: base.compatibility_date, compatibility_flags: base.compatibility_flags,
    durable_objects: base.durable_objects, migrations: base.migrations,
    kv_namespaces: [{ binding: 'OAUTH_KV', id: '0'.repeat(32) }],
    vars: { ALLOWED_CLIENT_DOMAINS, CALLBACK_HOSTS, DOT_LABELS, DCR_ENABLED,
      PUBLIC_ORIGIN: origin, CONSOLE_ENABLED: '1', DEV_MODE: '0' },
  };
  await writeFile(config, JSON.stringify(settings));
  const file = join(cwd, 'worker.bundle');
  await wrangler(['deploy', '--dry-run', '--outfile', file], 'Worker 빌드에 실패했습니다. 설치 파일을 확인하세요.');
  const bytes = await readFile(file);
  const boundary = bytes.subarray(2, bytes.indexOf('\r\n')).toString();
  const form = await new Response(bytes, {
    headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary },
  }).formData();
  const { main_module, compatibility_date, compatibility_flags, bindings } = JSON.parse(form.get('metadata'));
  const modules = [];
  for (const [key, value] of form) {
    if (key === 'metadata') continue;
    modules.push({ name: key, content_type: value.type, content_base64: Buffer.from(await value.arrayBuffer()).toString('base64') });
  }
  if (!main_module || !modules.some(m => m.name === main_module)) throw new CloudError('Worker 번들을 확인할 수 없습니다.');
  const migrations = { new_tag: base.migrations.at(-1).tag, steps: base.migrations.map(({ tag, ...step }) => step) };
  return { version: { main_module, modules, compatibility_date, compatibility_flags, bindings, migrations },
    observability: base.observability };
}

// A private per-name nonce lets a retry identify this installation's reservations even
// if a successful POST was interrupted. Never adopt a similarly named Worker or namespace.
async function reservation(home, accountId, name, origin, ...keys) {
  const file = join(home, accountId + '-' + name + '.nonce');
  let nonce = randomBytes(32);
  let retry = false;
  try {
    await writeFile(file, nonce, { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    nonce = await readFile(file);
    if (nonce.length !== 32) throw new CloudError('배포 기록을 읽지 못했습니다. 다른 Worker 이름을 선택하세요.', 'taken');
    retry = true;
  }
  const tag = (...values) => createHmac('sha256', nonce).update(JSON.stringify(values)).digest('hex').slice(0, 24);
  // A deleted Worker name can be reused. Its replacement must get an empty OAuth store.
  return { retry, workerTag: tag('worker'), namespaceTitle: id => name + '-' + tag('kv', id),
    versionTag: tag(origin, ...keys) };
}

const checkOwnerKey = key => { if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new CloudError('배포용 보안 키를 다시 생성하세요.'); };
async function authorized({ wrangler }, accountId, signal) {
  if (!validId(accountId)) throw new CloudError('Cloudflare 계정을 선택하세요.');
  if (!(await accounts(wrangler)).some(a => a.id === accountId)) throw new CloudError('로그인한 Cloudflare 계정을 다시 선택하세요.', 'login');
  const auth = await wrangler(['auth', 'token', '--json']);
  if (auth?.type !== 'oauth' || !auth.token) throw new CloudError(loginError, 'login');
  return cloudflare(accountId, auth.token, signal);
}

// The origin of a Madang server, or null for any other Worker of the account.
async function madangOrigin(request, name) {
  const { result: { bindings } } = await request('/workers/scripts/' + name + '/settings');
  const has = (name, type) => bindings?.find(b => b.name === name && b.type === type);
  const origin = has('PUBLIC_ORIGIN', 'plain_text')?.text;
  return has('MAILBOX', 'durable_object_namespace') && has('OAUTH_KV', 'kv_namespace') && has('PC_KEY', 'secret_text') &&
    /^https:\/\/[^/]+$/.test(origin) ? origin : null;
}
/** The Madang servers in this account, for a PC that is to become the owner PC of one. */
export async function cloudWorkers(stateDir, { accountId, signal }) {
  return isolated(stateDir, signal, async context => {
    const { request } = await authorized(context, accountId, signal);
    const names = (await request('/workers/scripts')).result.map(w => w.id).filter(validLabel).sort();
    const found = [];
    for (let i = 0; i < names.length; i += 8)
      found.push(...await Promise.all(names.slice(i, i + 8).map(async name => ({ name, origin: await madangOrigin(request, name) }))));
    return found.filter(w => w.origin);
  });
}
/** Gives a Madang server new keys: this PC becomes its owner PC. The server ends all sign-ins by itself (src/access/trust.ts). */
export async function recoverCloud(stateDir, { accountId, name, pcKey, ownerKey, signal }) {
  if (!validLabel(name)) throw new CloudError('서버를 다시 선택하세요.');
  checkOwnerKey(ownerKey);
  return isolated(stateDir, signal, async context => {
    const { request } = await authorized(context, accountId, signal);
    const origin = await madangOrigin(request, name);
    if (!origin) throw new CloudError('이 Worker는 마당 서버가 아닙니다. 서버를 다시 선택하세요.');
    // The former PC stays the owner until both are there; trying again sets both anew.
    for (const [key, text] of [['OWNER_KEY', ownerKey], ['PC_KEY', pcKey]])
      await request('/workers/scripts/' + name + '/secrets', { name: key, text, type: 'secret_text' }, { method: 'PUT' });
    return { origin };
  });
}

export async function deployCloud(stateDir, { accountId, name, pcKey, ownerPassphrase, ownerKey, signal }) {
  if (!validId(accountId)) throw new CloudError('Cloudflare 계정을 선택하세요.');
  checkOwnerKey(ownerKey);
  if (!validLabel(name)) throw new CloudError('Worker 이름은 영문 소문자, 숫자, 하이픈으로 1~63자로 입력하세요. 앞뒤 하이픈은 사용할 수 없습니다.');
  if (![pcKey, ownerPassphrase].every(v => typeof v === 'string' && v.length >= 32) || pcKey === ownerPassphrase)
    throw new CloudError('배포용 보안 키를 다시 생성하세요.');
  return isolated(stateDir, signal, async context => {
    const { home } = context;
    const { request, find } = await authorized(context, accountId, signal);
    const { result: { subdomain } } = await request('/workers/subdomain');
    if (!validLabel(subdomain)) throw new CloudError(subdomainError, 'subdomain');
    const origin = 'https://' + name + '.' + subdomain + '.workers.dev';
    const workers = '/workers/workers';
    const namespaces = '/storage/kv/namespaces';
    const { retry, workerTag, namespaceTitle, versionTag } = await reservation(home, accountId, name, origin, pcKey, ownerPassphrase, ownerKey);
    let worker = await find(workers, w => w.name === name);
    if (worker && (!retry || !worker.tags?.includes(workerTag))) throw new CloudError(conflict, 'taken');
    const { version, observability } = await build(context, name, origin);
    // Create-only Workers API. No PUT by name, even after a network timeout.
    if (!worker) {
      worker = (await request(workers, {
        name, tags: [workerTag], observability, subdomain: { enabled: true, previews_enabled: false },
      })).result;
    }
    if (worker.name !== name || !Array.isArray(worker.tags) || !worker.tags.includes(workerTag) ||
        !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(worker.id))
      throw new CloudError(conflict, 'taken');
    if (!worker.subdomain?.enabled) throw new CloudError(subdomainError, 'subdomain');
    const versions = workers + '/' + worker.id + '/versions';
    const existing = (await request(versions, undefined, { settle: true })).result;
    if (!Array.isArray(existing)) throw new CloudError(conflict, 'taken');
    async function activated(id) {
      // A successful upload can precede promotion. Only repeat the read,
      // never the write, while Cloudflare propagates the first deployment.
      for (const wait of [0, 500, 1500, 3000]) {
        if (wait) await delay(wait, undefined, { signal });
        const { result } = await request('/workers/scripts/' + name + '/deployments', undefined, { settle: true });
        const current = result.deployments?.[0]?.versions;
        if (id && current?.length === 1 && current[0].version_id === id && current[0].percentage === 100)
          return { origin };
        if (!id || current?.length) break;
      }
      throw new CloudError('첫 배포가 활성화되지 않았습니다. Cloudflare 대시보드에서 Worker 배포 상태를 확인하세요.');
    }
    if (existing.length) {
      if (existing.length !== 1 || existing[0].number !== 1 || existing[0].annotations?.['workers/tag'] !== versionTag)
        throw new CloudError(conflict, 'taken');
      return activated(existing[0].id);
    }
    const kvTitle = namespaceTitle(worker.id);
    let kv = retry && await find(namespaces, k => k.title === kvTitle);
    if (!kv) kv = (await request(namespaces, { title: kvTitle })).result;
    if (kv.title !== kvTitle || !validId(kv.id)) throw new CloudError('Cloudflare KV 저장소를 확인할 수 없습니다.');
    version.bindings.find(b => b.name === 'OAUTH_KV' && b.type === 'kv_namespace').namespace_id = kv.id;
    version.bindings.push({ type: 'secret_text', name: 'PC_KEY', text: pcKey },
      { type: 'secret_text', name: 'OWNER_PASSPHRASE', text: ownerPassphrase },
      // Which PC the server belongs to: see src/access/trust.ts. A secret, because a later deployment keeps those and replaces plain ones.
      { type: 'secret_text', name: 'OWNER_KEY', text: ownerKey });
    version.annotations = { 'workers/tag': versionTag };
    const { result } = await request(versions + '?deploy=true', version);
    return activated(result.id);
  });
}
