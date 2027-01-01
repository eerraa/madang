// The browser tests in Electron, which is Chromium without a browser around it: no window ever opens, so none can be left in Alt+Tab.
// Used when CONSOLE_BROWSER is the path of an electron.exe.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {PATIENCE} from './patience.mjs';

export async function launchElectron(executable, {profile, names, args}) {
  const secret = randomBytes(16).toString('hex'), listeners = new Set(), waiting = new Map();
  let socket, output = '', next = 0;
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {ELECTRON_RUN_AS_NODE, ...env} = process.env;
  const child = spawn(executable, [...args, '--user-data-dir=' + profile, join(import.meta.dirname, 'electron-pages.mjs')], {windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], env: {...env, MADANG_TEST_PAGES: JSON.stringify({port: server.address().port, secret, names})}});
  for (const s of [child.stdout, child.stderr]) s.on('data', d => { output = (output + d).slice(-2000); });
  const exited = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); });
  exited.then(() => {
    for (const w of waiting.values()) w.reject(new Error('Electron ended: ' + output));
    waiting.clear();
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Electron did not start: ' + output)), 30000 * PATIENCE);
    exited.then(() => reject(new Error('Electron did not start: ' + output)));
    server.on('connection', s => {
      s.on('error', () => {});
      let known = false;
      createInterface({input: s}).on('line', line => {
        const m = JSON.parse(line);
        if (!known) {
          if (m.secret !== secret) return s.destroy();
          known = true; socket = s; clearTimeout(timer); resolve();
        } else if (m.id) {
          const w = waiting.get(m.id);
          waiting.delete(m.id);
          if (m.error) w?.reject(new Error(m.error)); else w?.resolve(m.result);
        } else for (const l of listeners) l(m);
      });
    });
  });
  const cdp = {
    send(method, params = {}, session) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        if (child.exitCode !== null) return reject(new Error('Electron ended: ' + output));
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout: ' + method)); }, 30000 * PATIENCE);
        waiting.set(id, {resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); }});
        socket.write(JSON.stringify({id, method, params, session}) + '\n');
      });
    },
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    close() { socket.destroy(); server.close(); },
  };
  return {cdp, exited, kill: () => child.kill()};
}
