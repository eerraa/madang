// The modules of This PC settings (host/ui) without a browser, for tests of how the page asks its Host. ask stands in for that Host
// (window.madangLocal). Every tab gets its own copy of them, as every open window has its own.
import {registerHooks} from 'node:module';

export function pageModules(t, ask) {
  globalThis.window = Object.assign(new EventTarget(), {madangLocal: ask});
  // Only a browser takes these files for modules by themselves.
  const hooks = registerHooks({
    resolve(name, context, next) {
      const found = next(name, context), tab = /\?tab=.+$/.exec(context.parentURL ?? '')?.[0];
      return tab ? {...found, url: found.url + tab} : found;
    },
    load: (url, context, next) => next(url, url.includes('/host/ui/') ? {...context, format: 'module'} : context),
  });
  t.after(() => { hooks.deregister(); delete globalThis.window; });
  return (path, tab = 'a') => import(`../host/ui/${path}?tab=${tab}`);
}
