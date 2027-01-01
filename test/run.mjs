// Runs every test in this folder.
//   npm test                          all groups: unit, browser, e2e
//   npm test -- unit                  one or more groups
//   npm test -- --only dot-worker     only files whose name contains the text
//   npm test -- ilson                 only the files that need an Ilson checkout; stops when MADANG_TEST_ILSON_ROOT names none
//   npm test -- --list                show the groups without running anything
//   npm test -- --jobs 4              files at the same time (default: see GROUPS)
//
// The name decides the group, so a new test needs no list. A file that is neither a test nor a known helper stops the
// run, so nothing can be left out unnoticed. Each file runs in its own temporary user profile and temp folder: the
// owner's Madang Host, its data and its keys are out of reach, and a test that writes to the default Madang folders of
// that profile fails, because run on its own it would write to the real ones.
//
// Optional inputs are passed on: MADANG_TEST_ILSON_ROOT (an Ilson checkout) and
// CONSOLE_BROWSER. Whatever is skipped without them is counted and named. On a PC that is busy with
// other work, MADANG_TEST_PATIENCE=4 waits four times as long before a browser step or a file counts as failed. The
// command works from any folder: node <Madang>/test/run.mjs ilson.
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {availableParallelism, tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {findBrowser} from './console-browser.mjs';
import {PATIENCE} from './patience.mjs';

const here = import.meta.dirname;
const cores = availableParallelism();
// Browser and end-to-end files each start servers and browsers of their own, so fewer run together.
const GROUPS = [
  {name: 'unit', match: /-test\.mjs$/, jobs: Math.max(2, Math.min(8, Math.floor(cores / 3)))},
  {name: 'browser', match: /-browser\.mjs$/, jobs: Math.max(1, Math.min(5, Math.floor(cores / 4)))},
  {name: 'e2e', match: /-e2e(?:-test)?\.mjs$/, jobs: Math.max(1, Math.min(4, Math.floor(cores / 5)))},
];
// The files that read MADANG_TEST_ILSON_ROOT, whatever their group.
const ILSON = {name: 'ilson', jobs: Math.max(1, Math.min(4, Math.floor(cores / 5)))};
// Helpers imported by tests. Folders hold helpers only.
const HELPERS = new Set(['run.mjs', 'clock-fixture.mjs', 'console-authenticator.mjs', 'console-source.mjs', 'dot-call-fixture.mjs', 'dot-fixture.mjs', 'ego-bridge.mjs', 'electron-bridge.mjs', 'electron-pages.mjs', 'held-answers.mjs', 'history-fixture.mjs', 'kv-fixture.mjs',
  'open-page-check.mjs', 'page-fixture.mjs', 'page-modules.mjs', 'patience.mjs', 'server-client.mjs', 'server-fixture.mjs', 'server-runtime-stub.mjs', 'service-calls.ts', 'trust-fixture.mjs']);
// Files that need arguments: one run per list.
const ARGS = {'console-test.mjs': [['--recovery']], 'local-e2e.mjs': [['--local']]};
// Inputs a file can do without. A file that reads one and does not get it says so, whether it skips tests or only leaves a part out.
const OPTIONAL = {MADANG_TEST_ILSON_ROOT: 'the parts with a real Ilson'};
const LIMIT = 15 * 60e3 * PATIENCE;

const source = name => readFileSync(join(here, name), 'utf8');
const groupOf = name => GROUPS.findLast(g => g.match.test(name));
function plan() {
  const names = readdirSync(here), problems = [];
  for (const name of names) if (!HELPERS.has(name) && !groupOf(name)) problems.push(`${name} is in no group: name it *-test, *-browser or *-e2e, or add it to HELPERS`);
  for (const name of [...HELPERS, ...Object.keys(ARGS)]) if (!names.includes(name)) problems.push(`${name} is listed in run.mjs but does not exist`);
  if (problems.length) throw new Error(problems.join('\n'));
  // Largest first, so a long file does not start last.
  return names.filter(n => !HELPERS.has(n)).map(name => ({name, size: statSync(join(here, name)).size, group: groupOf(name).name,
    inputs: Object.keys(OPTIONAL).filter(k => source(name).includes(k)), nodeTest: /from 'node:test'/.test(source(name))}))
    .sort((a, b) => b.size - a.size).flatMap(f => (ARGS[f.name] ?? [[]]).map(args => ({...f, args, label: [f.name, ...args].join(' ')})));
}

// The owner's environment without anything that names a real Madang, agent session, account or Node setup.
function environment(box) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^MADANG_TEST_/i.test(k) ||
    !/^(?:MADANG_|ILSON_|T3CODE_|PASEO_|CODEX_|CLAUDE|ANTHROPIC_|OPENAI_|CLOUDFLARE_|CF_|WRANGLER_|XDG_|npm_|NODE_OPTIONS$|NODE_PATH$|NODE_TEST_CONTEXT$|HOME$|HOMEDRIVE$|HOMEPATH$|USERPROFILE$|APPDATA$|LOCALAPPDATA$|TEMP$|TMP$)/i.test(k)));
  const home = join(box, 'h'), temp = join(box, 't'), roaming = join(home, 'AppData', 'Roaming'), local = join(home, 'AppData', 'Local');
  for (const dir of [roaming, local, temp]) mkdirSync(dir, {recursive: true});
  const browser = findBrowser();
  return {...env, HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp, TMPDIR: temp,
    DOTNET_CLI_HOME: home, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false', DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
    WRANGLER_SEND_METRICS: 'false', ...(browser && {CONSOLE_BROWSER: browser}),
    ...(browser === 'ego' && {MADANG_TEST_EGO_ENV: JSON.stringify(Object.fromEntries(['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR'].map(k => [k, process.env[k]])))})};
}
// Where Madang keeps data, workspaces, skills and its sign-in shortcut by default.
const DEFAULTS = ['.madang', 'Madang', '.agents', '.claude', '.gemini', 'AppData/Local/Madang', 'AppData/Local/madang',
  'AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup'];

function stop(child) {
  // Only while this child is alive, so its process ID cannot belong to anything else yet.
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
    ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'});
  else child.kill('SIGKILL');
}

// A browser outlives a test that was killed, because Edge's launcher hands it to a process of its own. Only processes
// whose command line names one of these temporary folders are stopped.
function stopIn(folders) {
  if (process.platform !== 'win32' || !folders.length) return;
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$folders = $env:MADANG_TEST_FOLDERS -split '\\|'
     Get-CimInstance Win32_Process | Where-Object { $line = $_.CommandLine; $_.ProcessId -ne $PID -and $line -and
       ($folders | Where-Object { $line.IndexOf($_ + '\\', [StringComparison]::OrdinalIgnoreCase) -ge 0 }) } |
       ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
  {windowsHide: true, stdio: 'ignore', timeout: 30000, env: {...process.env, MADANG_TEST_FOLDERS: folders.join('|')}});
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// What a run left that was itself killed. The process ID in the name says whose folder it is.
function clearKilledRuns(temp) {
  const left = readdirSync(temp).filter(n => { const pid = /^mt-(\d+)-\w{6}$/.exec(n)?.[1]; return pid && !alive(Number(pid)); }).map(n => join(temp, n));
  stopIn(left);
  for (const dir of left) try { rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); } catch { /* The next run tries again. */ }
}

async function run(file, root, index) {
  const box = join(root, String(index)), started = Date.now();
  mkdirSync(box);
  const child = spawn(process.execPath, ['--test-reporter=tap', join(here, file.name), ...file.args],
    {cwd: join(here, '..'), env: environment(box), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  const chunks = [];
  child.stdout.on('data', c => chunks.push(c));
  child.stderr.on('data', c => chunks.push(c));
  let late = false;
  const timer = setTimeout(() => { late = true; stop(child); }, LIMIT);
  const code = await new Promise(resolve => { child.once('error', () => resolve(-1)); child.once('close', c => resolve(c ?? -1)); });
  clearTimeout(timer);
  if (late) stopIn([box]);
  const output = Buffer.concat(chunks).toString('utf8');
  const total = word => Number(output.match(new RegExp(`^# ${word} (\\d+)$`, 'm'))?.[1] ?? NaN);
  const tap = Number.isFinite(total('tests'));
  const why = [];
  if (late) why.push(`no result within ${LIMIT / 60e3} minutes`);
  else if (code !== 0) why.push(`exit code ${code}`);
  if (tap && total('tests') === 0) why.push('ran no test');
  if (!tap && file.nodeTest) why.push('reported no result');
  const wrote = DEFAULTS.filter(p => existsSync(join(box, 'h', p)));
  if (wrote.length) why.push(`wrote to the default user folders: ${[...new Set(wrote.map(p => p.toLowerCase()))].join(', ')}`);
  // TAP marks a skipped test with ‘# SKIP reason’; a plain script prints a line that starts with SKIP.
  const skipped = output.split(/\r?\n/).map(l => /^\s*ok \d+ - (.*?) # SKIP ?(.*)$/.exec(l) ?? /^SKIP ()(.*)$/.exec(l)).filter(Boolean)
    .map(([, name, reason]) => ({name, reason: reason.trim() || 'no reason given'}));
  for (const key of file.inputs) if (!process.env[key]) {
    const plain = key === 'MADANG_TEST_ILSON_ROOT' ? skipped.filter(s => s.reason === 'no reason given') : [];
    for (const s of plain) s.reason = `${key} is not set`;
    if (!plain.length) skipped.push({name: '', reason: `${OPTIONAL[key]}: ${key} is not set`});
  }
  try { rmSync(box, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); } catch { /* The system clears its temp folder. */ }
  return {...file, why, skipped, output, passed: tap ? total('pass') : why.length ? 0 : 1, seconds: Math.round((Date.now() - started) / 1000)};
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true,
    options: {only: {type: 'string'}, list: {type: 'boolean'}, jobs: {type: 'string'}}});
  const unknown = positionals.find(p => p !== ILSON.name && !GROUPS.some(g => g.name === p));
  if (unknown) throw new Error(`Unknown group ${unknown}: use ${[...GROUPS, ILSON].map(g => g.name).join(', ')}`);
  const ilson = positionals.includes(ILSON.name);
  if (ilson && positionals.length > 1) throw new Error('Run ilson by itself: its files also belong to the other groups');
  if (ilson && !values.list && !existsSync(join(process.env.MADANG_TEST_ILSON_ROOT || here, 'src', 'cli.ts')))
    throw new Error('Set MADANG_TEST_ILSON_ROOT to an Ilson checkout (the folder with src/cli.ts)');
  if (values.jobs !== undefined && !/^[1-9]\d?$/.test(values.jobs)) throw new Error('--jobs needs a number from 1 to 99');
  const files = plan().filter(f => (ilson ? f.inputs.includes('MADANG_TEST_ILSON_ROOT') : !positionals.length || positionals.includes(f.group)) &&
    (!values.only || f.name.includes(values.only)));
  if (!files.length) throw new Error('No test matches');
  const groups = ilson ? [{...ILSON, files}] : GROUPS.map(g => ({...g, files: files.filter(f => f.group === g.name)})).filter(g => g.files.length);
  if (values.list) {
    for (const g of groups) console.log(`${g.name} (${g.files.length})\n${g.files.map(f => '  ' + f.label).sort().join('\n')}`);
    return;
  }
  // Several runs can share this PC. The process ID in the name says whose folder it is; never remove one that is running.
  const temp = realpathSync.native(tmpdir());
  clearKilledRuns(temp);
  const root = mkdtempSync(join(temp, `mt-${process.pid}-`)), results = [];
  let index = 0;
  for (const g of groups) {
    const started = Date.now(), queue = [...g.files], done = [];
    const worker = async () => { while (queue.length) done.push(await run(queue.shift(), root, index++)); };
    // The pages in ego lite share one profile: only one file at a time may sign in there.
    const shared = g.name !== 'unit' && findBrowser() === 'ego';
    await Promise.all(Array.from({length: shared ? 1 : Number(values.jobs ?? g.jobs)}, worker));
    const count = k => done.reduce((n, r) => n + r[k], 0), failed = done.filter(r => r.why.length).length;
    const skips = done.reduce((n, r) => n + r.skipped.length, 0), slowest = done.reduce((a, b) => b.seconds > a.seconds ? b : a);
    console.log(`${failed ? 'FAIL' : 'ok  '} ${g.name}: ${done.length} files, ${count('passed')} passed, ${failed} files failed, ${skips} skipped, ` +
      `${Math.round((Date.now() - started) / 1000)}s (slowest ${slowest.label} ${slowest.seconds}s)`);
    results.push(...done);
  }
  const skips = new Map();
  for (const r of results) for (const s of r.skipped) skips.set(`${r.label}: ${s.reason}`, (skips.get(`${r.label}: ${s.reason}`) ?? 0) + 1);
  if (skips.size) console.log('\nSkipped:\n' + [...skips].map(([k, n]) => `  ${n} in ${k}`).sort().join('\n'));
  const failed = results.filter(r => r.why.length);
  if (failed.length) {
    // The failing files' output stays; everything else is removed.
    const logs = mkdtempSync(join(realpathSync.native(tmpdir()), 'madang-test-logs-'));
    console.log('\nFailed:');
    for (const r of failed) {
      const log = join(logs, r.label.replace(/[^\w.-]+/g, '_') + '.log');
      writeFileSync(log, r.output);
      const names = r.output.split(/\r?\n/).filter(l => /^\s*not ok \d+ - /.test(l)).map(l => l.trim().replace(/^not ok \d+ - /, '')).slice(0, 5);
      console.log(`  ${r.label}: ${r.why.join('; ')}${names.map(n => '\n    ' + n).join('')}\n    ${log}`);
    }
    process.exitCode = 1;
  }
  try { rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); } catch { /* The system clears its temp folder. */ }
}

try { await main(); } catch (e) { console.error('test: ' + e.message); process.exitCode = 2; }
