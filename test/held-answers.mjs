// An answer that comes late, inside the page: the server answers at once, and the page gets that answer when the test lets it go. So what
// is held is an old answer, as on a slow network, and once let() returns the page has dealt with it. The other way round, the question can be
// slow to get to the server, whose answer is new then.
// The page reads nothing by itself meanwhile, which could hide what a late answer does: its own polls run only when the test asks for them.

// The pace of the room list (reader.js), of the PC list (pcs.js) and of the registration screen and window (trust.js).
const POLLS = [6000, 15000, 60000, 30000, 3000];
// After this the page gives up an answer that does not come (device-proof.js).
const LIMIT = 20000;

function inPage(polls, limit) {
  const real = window.fetch.bind(window), later = window.setTimeout.bind(window), never = window.clearTimeout.bind(window), waits = [];
  // open: what is on its way, but for what is held.
  const state = window.__answers = { open: 0, polls: new Map(), limits: new Map() };
  window.setTimeout = (run, ms, ...more) => {
    if (polls.includes(ms)) {
      state.polls.set(ms, () => run(...more));
      return 0;
    }
    if (ms !== limit) return later(run, ms, ...more);
    const id = later(() => { state.limits.delete(id); run(...more); }, ms);
    state.limits.set(id, () => run(...more));
    return id;
  };
  window.clearTimeout = id => {
    state.limits.delete(id);
    never(id);
  };
  const settle = () => new Promise(done => later(done, 30));
  state.hold = (path, question) => {
    const wait = { path, question };
    wait.here = new Promise(done => { wait.arrived = done; });
    wait.gone = new Promise(done => { wait.let = done; });
    waits.push(wait);
    return wait;
  };
  state.settle = settle;
  state.expire = () => { for (const [id, run] of [...state.limits]) { window.clearTimeout(id); run(); } };
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init), url = new URL(request.url);
    const path = (url.pathname + url.search).replace('/console/api/', ''), wait = waits.find(w => !w.taken && path.startsWith(w.path));
    const whole = async () => { const answer = await real(request); return new Response(await answer.text(), { status: answer.status, headers: answer.headers }); };
    if (wait) wait.taken = true;
    state.open++;
    try {
      if (!wait) return await real(request);
      const old = wait.question ? null : await whole();
      state.open--;
      wait.arrived(true);
      let how;
      try {
        how = await Promise.race([wait.gone, new Promise((_, no) => {
          const stop = () => no(new DOMException('aborted', 'AbortError'));
          if (request.signal.aborted) stop();
          else request.signal.addEventListener('abort', stop);
        })]);
      } finally {
        wait.over = true;
        state.open++;
      }
      // As when the connection breaks before the answer is there.
      if (how === 'fail') throw new TypeError('Failed to fetch');
      return old || await whole();
    } finally {
      state.open--;
    }
  };
}

/** Before the first goto. hold(path) holds the next answer whose path begins so, or with question the next question; here() waits for it, let()
 *  lets it go on, fail() loses it, and waits() tells whether the page still waits for it. quiet() waits until nothing is on its way but what is held. */
export async function holding(p) {
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})(${JSON.stringify(POLLS)}, ${LIMIT})` });
  let count = 0;
  const quiet = () => p.waitFor(async () => { const a = window.__answers; if (a.open) return false; await a.settle(); return !a.open; }, null, { what: 'every answer' });
  return {
    quiet,
    async hold(path, question = false) {
      const name = '__held' + ++count;
      await p.evaluate(([name, path, question]) => { window[name] = window.__answers.hold(path, question); }, [name, path, question]);
      return {
        here: () => p.evaluate(([name, path]) => Promise.race([window[name].here, new Promise((_, no) => setTimeout(() => no(new Error('It never asked: ' + path)), 8000))]), [name, path]),
        let: () => p.evaluate(async name => { window[name].let(); await window.__answers.settle(); }, name),
        fail: () => p.evaluate(async name => { window[name].let('fail'); await window.__answers.settle(); }, name),
        waits: () => p.evaluate(name => !window[name].over, name),
      };
    },
    /** What the page would read by itself after ms, now. */
    poll: async ms => { await p.evaluate(ms => { const run = window.__answers.polls.get(ms); window.__answers.polls.delete(ms); return void run?.(); }, ms); await quiet(); },
    /** The time for every answer is up. */
    expire: async () => { await p.evaluate(async () => { window.__answers.expire(); await window.__answers.settle(); }); await quiet(); },
  };
}
