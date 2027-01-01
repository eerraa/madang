// The browser tests in ego lite instead of a headless Edge or Chrome: the same protocol calls, passed on through its
// ego-browser command into a task space of this run's own. Used when CONSOLE_BROWSER is ‘ego’.
//
// Its pages share one profile, so pages that sign in as different people cannot run side by side. ego lite lets nobody
// read its cookies: only those the tested pages were given are removed again, by name, and with them what they stored.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {PATIENCE} from './patience.mjs';

// Runs inside ego-browser. It fetches calls from the test and answers each on its own, so a page that waits in a dialog
// does not hold up the call that answers it. When the test is gone, so is the task space.
async function bridge({base, name}) {
  const post = (path, value) => fetch(base + path, {method: 'POST', body: JSON.stringify(value)}).then(r => r.json());
  const task = await createTaskSpace(name), pages = new Map(), origins = new Set();
  const first = task.page('p1'), given = new Map(), intercepted = new Set();
  const forget = async () => {
    for (const [key, cookie] of given) { await first.cdp('Network.deleteCookies', cookie); given.delete(key); }
  };
  // A cookie belongs to the host whatever its port. The answer that sets it is told apart from its address: both hosts are cleared.
  const note = headers => {
    for (const [key, value] of Object.entries(headers ?? {})) if (/^set-cookie$/i.test(key)) for (const line of value.split('\n')) {
      const name = line.split('=')[0].trim(), path = /;\s*path=([^;]+)/i.exec(line)?.[1].trim() ?? '/';
      for (const domain of ['127.0.0.1', 'localhost']) given.set([domain, path, name].join(), {name, domain, path});
    }
  };
  const adopt = async label => {
    if (!pages.has(label)) pages.set(label, task.page(label));
    return pages.get(label);
  };
  const wipe = async () => {
    for (const origin of origins) await first.cdp('Storage.clearDataForOrigin', {origin, storageTypes: 'local_storage,indexeddb,cache_storage,service_workers'}).catch(() => {});
  };
  const calls = {
    // A new visitor finds nothing of the one before. What pages that are still open have stored stays.
    'Target.createBrowserContext': async () => { await forget(); if (!pages.size) await wipe(); return {browserContextId: 'shared'}; },
    'Target.createTarget': async ({url}) => {
      const page = await task.newPage();
      await page.goto('about:blank');
      pages.set(page.label, page);
      if (url && url !== 'about:blank') await page.goto(url);
      return {targetId: page.label};
    },
    'Target.attachToTarget': async ({targetId}) => { await adopt(targetId); return {sessionId: targetId}; },
    'Target.closeTarget': async ({targetId}) => { await (await adopt(targetId)).close(); pages.delete(targetId); return {success: true}; },
    'Target.getTargets': async () => ({targetInfos: (await task.tabs()).filter(t => t.label && t.label !== 'p1').map(t => ({type: 'page', targetId: t.label, url: t.url, title: t.title}))}),
    'Browser.getVersion': async () => ({userAgent: await first.evaluate(() => navigator.userAgent)}),
  };
  const call = async ({method, params, session}) => {
    if (!session) {
      if (!calls[method]) throw new Error(`${method} is not available in ego lite`);
      return calls[method](params);
    }
    const page = await adopt(session);
    if (method === 'Page.navigate' && /^http:\/\/(?:127\.0\.0\.1|localhost):/.test(params.url)) origins.add(new URL(params.url).origin);
    // Without it, ego lite keeps the page's console messages and errors to itself.
    if (method === 'Runtime.enable') await page.cdp('egoAutomated.disable');
    if (method === 'Fetch.enable') intercepted.add(session);
    // ego lite does one thing at a time per page. Where the test answers the page's requests itself, a navigation must
    // not be waited for in one call, or the request it makes would never be heard of.
    if (method === 'Page.navigate' && intercepted.has(session)) {
      const mark = 'at' + Math.random(), at = expression => page.cdp('Runtime.evaluate', {expression, returnByValue: true}).then(r => r.result.value, () => mark);
      await at(`window[${JSON.stringify(mark)}] = true; setTimeout(() => { location.href = ${JSON.stringify(params.url)} }); 0`);
      for (const end = Date.now() + 60000; Date.now() < end && await at(`window[${JSON.stringify(mark)}] ? ${JSON.stringify(mark)} : ''`) === mark;) await new Promise(done => setTimeout(done, 40));
      return {};
    }
    let result;
    for (const end = Date.now() + 20000; !result;) try { result = await page.cdp(method, params, {timeout: 60000}); } catch (error) {
      // The test's listener answers a dialog. What opened it has had its effect; what came meanwhile is sent again.
      if (/ dialog \(.*\) opened while /s.test(error.message)) result = {result: {type: 'undefined'}};
      else if (/ cannot run while a JavaScript /.test(error.message) && Date.now() < end) await new Promise(done => setTimeout(done, 30));
      else throw error;
    }
    // Nothing leaves the PC, unless the test itself answers for the outside.
    if (method === 'Network.enable') await page.cdp('Network.setBlockedURLs', {urls: ['https://*', 'wss://*']});
    if (method === 'Fetch.enable') await page.cdp('Network.setBlockedURLs', {urls: []});
    return result;
  };
  let open = true;
  const events = (async () => {
    while (open) {
      const found = [];
      for (const [label, page] of pages) for (const e of await page.events().catch(() => [])) {
        if (e.method === 'Network.responseReceivedExtraInfo') note(e.params.headers);
        // The owner's extensions work in these pages too. Their files are no request of the page.
        if (/^chrome-extension:/.test(e.params?.request?.url ?? '')) continue;
        if (e.method === 'Runtime.exceptionThrown' && /A listener indicated an asynchronous response by returning true/.test(e.params.exceptionDetails.exception?.description)) continue;
        found.push({method: e.method, params: e.params, sessionId: label});
      }
      if (found.length) await post('/events', found).catch(() => { open = false; });
      await new Promise(done => setTimeout(done, 40));
    }
  })();
  while (open) {
    let batch;
    try { batch = await post('/next', null); } catch { break; }
    if (batch.close) break;
    for (const c of batch.calls) call(c).then(result => ({id: c.id, result}), e => ({id: c.id, error: String(e?.message ?? e)}))
      .then(answer => post('/answer', answer)).catch(() => {});
  }
  open = false;
  await events;
  await wipe();
  await forget().catch(() => {});
  await task.finish({keep: []});
  await post('/closed', null).catch(() => {});
}

// What run.mjs hands on, because each test file has a user profile of its own and ego lite belongs to the real one.
const env = process.env.MADANG_TEST_EGO_ENV ? {...process.env, ...JSON.parse(process.env.MADANG_TEST_EGO_ENV)} : process.env;

export async function launchEgo() {
  const secret = randomBytes(16).toString('hex'), listeners = new Set(), waiting = new Map(), queue = [];
  let next = 0, poll = null, closing = false, gone;
  const closed = new Promise(resolve => { gone = resolve; });
  const flush = () => {
    if (!poll || !(queue.length || closing)) return;
    const answer = poll;
    poll = null;
    answer.end(JSON.stringify(queue.length ? {calls: queue.splice(0)} : {close: true}));
  };
  const server = createServer(async (request, response) => {
    if (!request.url.startsWith(`/${secret}/`)) return response.writeHead(404).end();
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'), path = request.url.slice(secret.length + 1);
    if (path === '/next') { poll = response; return flush(); }
    response.end('{}');
    if (path === '/events') for (const e of value) for (const l of listeners) l(e);
    else if (path === '/answer') {
      const w = waiting.get(value.id);
      waiting.delete(value.id);
      if (value.error) w?.reject(new Error(value.error)); else w?.resolve(value.result ?? {});
    } else if (path === '/closed') gone();
  });
  // A page that is slow to answer must not lose the call that waits for it.
  server.requestTimeout = server.headersTimeout = 0;
  server.keepAliveTimeout = 60000;
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const input = JSON.stringify({base: `http://127.0.0.1:${server.address().port}/${secret}`, name: `madang tests ${process.pid} ${secret.slice(0, 4)}`});
  const child = spawn('ego-browser nodejs', {shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env});
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  child.stdin.end(`const run = ${bridge};\nawait run(${input});\n`);
  child.once('close', () => {
    for (const w of waiting.values()) w.reject(new Error('ego-browser ended: ' + output.slice(-600)));
    waiting.clear();
    gone();
  });
  const cdp = {
    send(method, params = {}, session) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        if (child.exitCode !== null) return reject(new Error('ego-browser ended: ' + output.slice(-600)));
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout: ' + method)); }, 30000 * PATIENCE);
        waiting.set(id, {resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); }});
        queue.push({id, method, params, session});
        flush();
      });
    },
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  return {cdp, profile: null, async close() {
    closing = true;
    flush();
    await Promise.race([closed, new Promise(done => setTimeout(done, 20000).unref())]);
    server.closeAllConnections();
    server.close();
  }};
}
