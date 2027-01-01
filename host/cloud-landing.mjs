// Loaded only in the bundled "wrangler login" process. Wrangler exposes
// --callback-port but no option for the page displayed *after* a successful
// exchange. Keep its OAuth callback, browser consent and validation intact.
// Substitute just the public completion URL in memory, never on disk.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cli = new URL('../node_modules/wrangler/wrangler-dist/cli.js', import.meta.url);
const marker = 'granted: { url: "https://welcome.developers.workers.dev/wrangler-oauth-consent-granted" }';

export function withLanding(source, origin) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
      Number(origin.split(':').at(-1)) > 65535 ||
      !source.includes(marker) || source.indexOf(marker) !== source.lastIndexOf(marker)) return source;
  return source.replace(marker, 'granted: { url: "' + origin + '/cloud-done" }');
}

const origin = process.env.MADANG_LOGIN_ORIGIN;
if (origin && process.argv[2] === 'login' && process.argv[1] === fileURLToPath(cli)) {
  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (url !== cli.href) return nextLoad(url, context);
      hook.deregister();
      return { format: 'commonjs', shortCircuit: true, source: withLanding(readFileSync(cli,'utf8'), origin) };
    },
  });
}
