#!/usr/bin/env node
// Run interactively on the owner's PC. Never print a token.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { readReview } from './console-review.mjs';
import { clientHome } from './data-home.mjs';

const read = (file) => readFileSync(file, 'utf8').trim();
const home = clientHome();
async function main([op, job, input, ...rest]) {
  if (!(
    (['setup', 'revoke'].includes(op) && !job) ||
    (op === 'review' && job && input === '--stdin' && !rest.length)
  )) {
    throw Error(
      'Usage: node console-admin.mjs setup | revoke | review console/<name> --stdin',
    );
  }
  const url = new URL(process.env.MADANG_URL || read(join(home, 'url')));
  if (
    url.pathname !== '/mcp' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw Error('Expected a trusted HTTPS /mcp address');
  const origin = url.origin;
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  const payload = { op, job };
  if (op === 'review') payload.review = await readReview(process.stdin);
  if (op === 'setup') payload.hash = hash;
  const key = read(process.env.MADANG_KEY_FILE || join(home, 'pc-key'));
  const res = await fetch(origin + '/console/admin', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || !result?.ok) throw Error(result?.error || 'Console unavailable (' + res.status + ')');
  if (op === 'setup') {
    // The fragment stays out of HTTP requests and is removed by the page on load.
    const link = origin + '/console#setup=' + token;
    const [file, ...args] = process.platform === 'win32'
      ? [join(process.env.SystemRoot || 'C:/Windows', 'System32', 'rundll32.exe'), 'url.dll,FileProtocolHandler', link]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', link];
    await new Promise((resolve, reject) => {
      const child = spawn(file, args, { windowsHide: true, shell: false, stdio: 'ignore' });
      const failed = () => reject(Error('Could not open the browser. Run setup again on a PC with a default browser.'));
      child.on('error', failed);
      child.on('close', code => code === 0 ? resolve() : failed());
    });
    console.log('Set your master password in the browser within 10 minutes. If it did not open, run setup again.');
  }
  else console.log(JSON.stringify(result));
}
main(process.argv.slice(2)).catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
