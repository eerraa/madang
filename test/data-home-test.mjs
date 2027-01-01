import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataRoot, hostHome, serverHome, clientHome, startHostHome } from '../data-home.mjs';

// Run each case in a different process. Never probe or initialize this user's
// actual home, even when a parent test runner has configured a custom client.
const cases = {
  'path queries leave the profile empty and separate the client and two servers'() {
    const root = join(homedir(), '.madang');
    assert.equal(dataRoot(), root);
    assert.equal(clientHome(), join(root, 'client'));
    assert.equal(serverHome(), join(root, 'server'));
    assert.equal(hostHome(), join(root, 'host'));
    assert.equal(startHostHome(app), hostHome());
    assert(!existsSync(root));
    mkdirSync(root);
    writeFileSync(join(root, 'pc-key'), 'key');
    assert.equal(clientHome(), join(root, 'client'));
    assert(!existsSync(clientHome()));
  },
  'folders named in the environment are used as they are'() {
    const custom = join(homedir(), 'override');
    process.env.MADANG_HOST_HOME = process.env.MADANG_SERVER_HOME = process.env.MADANG_HOME = custom;
    for (const home of [startHostHome(app), hostHome(), serverHome(), clientHome()]) assert.equal(home, custom);
    assert(!existsSync(custom));
  },
  'a Host folder inside the program, which an update replaces, is refused'() {
    for (const inside of [app, join(app, 'data')]) {
      process.env.MADANG_HOST_HOME = inside;
      assert.throws(() => startHostHome(app), /outside the Madang program/);
    }
    assert(!existsSync(join(app, 'data')));
    process.env.MADANG_HOST_HOME = app + '-data';
    assert.equal(startHostHome(app), app + '-data');
  },
  async 'the managed mailbox still starts with the original origin and keys again'() {
    const { localServer } = await import('../host/platform.mjs');
    const first = localServer(hostHome());
    let before;
    try { before = await first.start(); } finally { await first.stop(); }
    const file = join('local', 'secrets.json');
    const original = readFileSync(join(hostHome(), file));
    const second = localServer(startHostHome(app));
    try {
      const after = await second.start();
      assert.equal(before.origin, after.origin);
      assert(before.key && before.key === after.key);
      assert(original.equals(readFileSync(join(hostHome(), file))));
      assert(!existsSync(serverHome()));
    } finally { await second.stop(); }
  },
  async 'the app starts its local server only for this PC'() {
    const { localServer } = await import('../host/platform.mjs');
    const dir = hostHome(), server = localServer(dir), file = join(dir, 'local', 'settings.json');
    let first;
    try { first = await server.start(); } finally { await server.stop(); }
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(kept.bind, '127.0.0.1');
    assert.equal(first.origin, 'http://localhost:' + kept.port);
    for (const change of [{ PUBLIC_ORIGIN: 'https://pc.example.ts.net' }, { PUBLIC_ORIGIN: 'https://madang.example.com' }, { bind: '0.0.0.0' }]) {
      writeFileSync(file, JSON.stringify({ ...kept, ...change }));
      await assert.rejects(localServer(dir).start(), /로컬 서버 설정/);
    }
    const long = join(dir, 'x'.repeat(140));
    if (process.platform === 'win32') await assert.rejects(localServer(long).start(), /경로가 너무 길어/);
    assert(!existsSync(long));
  },
  'the data folder is no link and the app stays outside it'() {
    const other = join(homedir(), 'other');
    mkdirSync(other);
    symlinkSync(other, dataRoot(), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => startHostHome(app), /regular data folder/);
    assert(!existsSync(join(other, 'host')));
    rmSync(dataRoot());
    const inside = join(dataRoot(), 'program');
    mkdirSync(inside, { recursive: true });
    assert.throws(() => startHostHome(inside), /Extract Madang/);
  },
};

const app = import.meta.dirname;
if (process.argv[2] === '--isolated-home') {
  assert.equal(homedir(), process.argv[3]);
  assert(homedir().startsWith(join(tmpdir(), 'madang-home-')));
  await cases[process.argv[4]]();
} else for (const name of Object.keys(cases)) test(name, () => {
  const dir = mkdtempSync(join(tmpdir(), 'madang-home-'));
  try {
    const env = { ...process.env, USERPROFILE: dir, HOME: dir, LOCALAPPDATA: join(dir, 'Local'),
      DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false', DOTNET_CLI_HOME: join(dir, 'sdk') };
    for (const k of ['MADANG_HOME', 'MADANG_HOST_HOME', 'MADANG_SERVER_HOME']) delete env[k];
    const result = spawnSync(process.execPath, [import.meta.filename, '--isolated-home', dir, name],
      { env, windowsHide: true, encoding: 'utf8', timeout: 90000 });
    assert.equal(result.status, 0, result.stderr);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});
