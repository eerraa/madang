// Loaded in a fixture child in place of Miniflare, never by the launcher itself.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const convertV4MiniflareOptions = opts => opts;
export const Log = class {};
export const LogLevel = { NONE: 0 };
export const Response = globalThis.Response;

export class Miniflare {
  constructor(options) {
    this.storage = options.resourcePersistencePath;
    if (new URL(import.meta.url).search === '?stall') {
      this.restarting = new Promise(() => {});
      process.send('starting');
    }
  }
  get ready() {
    if (this.failed) return Promise.reject(new Error('private failure detail'));
    if (this.stalledAt !== undefined) {
      if (this.probed) writeFileSync(join(this.storage, 'rechecked'), String(Date.now() - this.stalledAt));
      this.probed = true;
    }
    return this.restarting;
  }
  async dispatchFetch(url, options) {
    switch (new URL(url).pathname) {
      case '/recover':
        this.restarting = new Promise(resolve => { this.resume = resolve; });
        throw new Error('interrupted dispatch');
      case '/resume':
        this.resume();
        this.restarting = undefined;
        return new Response('ok');
      case '/hang':
        this.stalledAt = Date.now();
        this.restarting = new Promise(() => {});
        throw new Error('stalled restart');
      case '/delayed':
        this.restarting = sleep(11000).then(() => { this.restarting = undefined; });
        throw new Error('slow restart');
      case '/fail':
        this.failed = true;
        throw new Error('private dispatch detail');
      case '/idle':
        this.failed = true;
        return new Response('ok');
      case '/slow': {
        const value = await new Response(options.body).text();
        process.send('in flight');
        await sleep(400);
        if (this.disposed) throw new Error('disposed before write');
        writeFileSync(join(this.storage, 'written'), value);
        return new Response('finished');
      }
      case '/read':
        return new Response(readFileSync(join(this.storage, 'written')));
      case '/poll':
        process.send('polling');
        return new Promise(() => {});
      case '/stuck-dispose':
        this.stuck = true;
        return new Response('ok');
    }
    return this.restarting ? new Response(null, { status: 503 }) : new Response('madang\n');
  }
  async dispose() {
    this.disposed = true;
    if (this.stuck) return new Promise(() => {});
    writeFileSync(join(this.storage, 'disposed'), 'yes');
  }
}
