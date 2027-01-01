import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkOpenPage } from './open-page-check.mjs';

const script = join(import.meta.dirname, '..', 'server.mjs');
if (import.meta.main) {
  const { startFixture } = await import('../server.mjs');
  await startFixture();
}
export const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(MADANG_|CLOUDFLARE_|T3CODE_|PASEO_|CODEX_THREAD_ID$|ILSON_AGENT$)/i.test(key)));

async function bind(port) {
  const socket = createServer().listen(port, '127.0.0.1');
  await once(socket, 'listening');
  const selected = socket.address().port;
  socket.close();
  await once(socket, 'close');
  return selected;
}

export async function fixture() {
  checkOpenPage();
  let port = await bind(0);
  const root = mkdtempSync(join(tmpdir(), 'madang-server-'));
  const home = join(root, 'server');
  const client = join(root, 'client');
  const base = () => 'http://127.0.0.1:' + port;
  let disposable;
  function command(verb, ...args) {
    if (verb === 'start') disposable = undefined;
    return spawnSync(process.execPath, [script, verb, ...args], {
      env: { ...env, MADANG_SERVER_HOME: home }, encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
  }
  function identity() {
    const { dev, ino } = statSync(home, { bigint: true });
    return { path: realpathSync.native(home), dev, ino };
  }
  function initDisposable(publicOrigin, withClient = false) {
    const args = publicOrigin ? ['--public-origin', publicOrigin] : [];
    if (withClient) args.push('--client-home', client);
    const result = command('init', '--port', String(port), ...args);
    assert.equal(result.status, 0, result.stderr);
    disposable = identity();
  }
  function authorize(launcher, requested) {
    let authorized = null;
    try {
      const current = identity();
      if (launcher === child && disposable && requested === disposable.path && current.path === requested &&
          current.dev === disposable.dev && current.ino === disposable.ino) authorized = requested;
    } catch { /* Removed or replaced home. */ }
    launcher.send({ authorized }, () => {}); // A child that already exited cannot be authorized.
  }

  let child, exited, stderr;
  async function start({ test = false, preload, waitForStartup = true } = {}) {
    if (!test) disposable = undefined;
    // ChildProcess.kill() on Windows terminates without running JS signal handlers.
    const relay = 'process.on("message", s => { if (s === "SIGTERM" || s === "SIGINT") { process.disconnect(); process.emit(s); } }); process.channel.unref()';
    const execArgv = process.platform === 'win32' ? ['--import', 'data:text/javascript,' + encodeURIComponent(relay)] : [];
    if (preload) execArgv.push('--import', preload);
    for (let attempt = 0; ; attempt++) {
      assert(!child || child.exitCode !== null || child.signalCode !== null);
      child = fork(test ? import.meta.filename : script, test ? [home] : ['start', '--home', home], {
        env, silent: true, windowsHide: true, execArgv,
      });
      if (test) child.once('message', function (message) { authorize(this, message?.fixture); });
      stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      exited = once(child, 'close');
      if (!waitForStartup) return child;
      const listening = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 35000);
        child.stdout.on('data', chunk => {
          if (chunk.toString().includes('Listening on ' + base())) { clearTimeout(timeout); resolve(true); }
        });
        exited.then(() => { clearTimeout(timeout); resolve(false); }, reject);
      });
      if (listening) return child;
      if (attempt >= 3 || !stderr.includes('Port already in use')) throw new Error('Server failed to start: ' + stderr);
      // Another process won the bind after selection. Only edit this fixture's own files.
      const old = base();
      port = await bind(0);
      const file = join(home, 'settings.json');
      const settings = JSON.parse(readFileSync(file, 'utf8'));
      settings.port = port;
      if (settings.PUBLIC_ORIGIN === old) settings.PUBLIC_ORIGIN = base();
      writeFileSync(file, JSON.stringify(settings));
      if (existsSync(join(client, 'url'))) writeFileSync(join(client, 'url'), base() + '/mcp\n');
    }
  }
  async function waitForExit(expected, timeoutMs = 15000) {
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    try { assert.deepEqual(await exited, [expected, null], 'Unexpected server exit: ' + stderr); }
    finally { clearTimeout(timer); }
    await bind(port); // Must be immediately reusable, even after a failed restart.
    return stderr;
  }
  async function stop(signal = 'SIGTERM', expected = 0, timeoutMs) {
    assert(child && child.exitCode === null && child.signalCode === null, 'Server exited before stop');
    if (process.platform === 'win32') child.send(signal);
    else assert(child.kill(signal));
    return waitForExit(expected, timeoutMs);
  }
  async function cleanup() {
    disposable = undefined;
    try {
      if (child && child.exitCode === null && child.signalCode === null) await stop();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
  return { root, home, client, get port() { return port; }, get base() { return base(); },
    command, initDisposable, start, stop, waitForExit, cleanup };
}
