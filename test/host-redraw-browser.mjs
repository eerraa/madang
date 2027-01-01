// Opt-in Edge/Chrome check of This PC settings (host/ui), all its tabs at once, for two kinds of defects: what is drawn anew takes away what
// the owner has in hand, and an answer that comes late brings something old back. The Host is the one of page-fixture.mjs.
//   hands    every control of a tab is taken in hand once, with all folds open and text in its fields. Then the tab is drawn anew, or the
//            reads it makes by itself bring news. The focus, the selection, the folds and the text stay.
//   late     an answer is held while the same is read again, and comes last; or it comes while another tab is open, or while the owner
//            looks at the setup of another server and gives it up.
//   change   every read of a tab is held while something is changed there, and comes last.
// After the last two the page has to show what one shows that is opened then.
// What is new on a tab: a control gets a name (core/dom.js), a read goes into READS and a change into CHANGES.
//   node test/host-redraw-browser.mjs [part of a line, such as ‘hands dots’]
import assert from 'node:assert/strict';
import { PC, openPages } from './page-fixture.mjs';

const TABS = ['home', 'providers', 'roots', 'policy', 'dots', 'automation', 'security', 'server'];

// ---------- in the page: what the owner does, what it shows ----------

function inPage(H) {
  const { M, q, press, type, yes, turn, no } = H, st = M.status, sec = M.sec;

  // What happens elsewhere meanwhile, as far as only names it.
  H.news = only => {
    const is = k => !only || only.includes(k);
    if (is('status')) {
      M.rev++;
      Object.assign(st, { name: 'Den', autoStart: true, online: false, permission: 'access', roots: [...st.roots, 'D:\\Projects\\gamma'], missing: ['D:\\Projects\\beta'], partial: true, projects: 41,
        requests: [st.requests.at(-1), { id: 'rq3', section: 'server', createdAt: M.base }], settingsPort: { port: 25000, active: 24024, attempted: 24024 },
        providers: st.providers.map(p => p.id === 'codex-2' ? { ...p, name: 'Second', enabled: false } : p) });
      M.memos = { dot1: 'home account', dot2: 'new memo' };
    }
    if (is('security')) {
      sec.requests.shift();
      sec.devices.push({ id: 'q1', name: 'iPhone Safari', access: 'work', createdAt: M.base, lastUsed: 0 });
      Object.assign(sec, { confirmPasskey: true, events: [{ at: M.base + 1, action: 'approve', name: 'iPhone Safari' }, ...sec.events] });
    }
    if (is('dot-status')) {
      M.dots = M.dots.map(d => d.label === 'dot1' ? { ...d, role: 'off', roleRevision: 'e'.repeat(64) } : { ...d, subscriptions: 1, dotLook: 'again' });
      M.workers = M.workers.filter(w => w.dot !== 'dot1');
    }
    if (is('dot-workers')) M.workers.push({ ...M.workers.at(-1), id: 'dw' + '9'.repeat(24), alias: 'fresh', dot: 'dot2', state: 'busy', retiredAt: null });
    if (is('lead-policy')) M.lead = { enabled: true, revision: 'r2' };
    if (is('keys-list')) { M.keys[0].state = 'revoked'; M.keys.push({ ...M.keys[1], id: 'keydddd4', label: 'newcomer' }); }
    if (is('archive-status')) Object.assign(M.archive, { totalBytes: 9e7, dueCount: 12, dueBytes: 3e6 });
    if (is('browsers')) M.browsers = 1;
    if (is('skills')) M.skills = M.skills.map(s => ({ ...s, state: 'installed' }));
    if (is('check')) M.checks = [{ name: '작업 공간', ok: false, message: '‘프로젝트 없음’을 켜거나 프로젝트 폴더를 추가하세요.' }];
  };

  const again = tab => () => { H.show(tab === 'roots' ? 'policy' : 'roots'); H.show(tab); };
  // [the tabs that make the read, how it is asked for there]
  const READS = H.READS = {
    status: [['home', 'providers', 'roots', 'policy', 'dots', 'automation', 'security', 'server'], () => H.look()],
    security: [['home', 'security'], () => H.tick(60)],
    'dot-status': [['home', 'dots'], () => press('[data-dot-refresh]')],
    'dot-workers': [['dots'], () => press('[data-dot-refresh]')],
    'lead-policy': [['automation'], again('automation')],
    'keys-list': [['automation'], () => press('#keys-refresh')],
    'archive-status': [['server'], () => press('#archive-refresh')],
    browsers: [['server'], again('server')],
    skills: [['providers'], () => press('[data-key="skill-recheck"]')],
    // Off while it checks.
    check: [['home'], () => q('#checks-again').click()],
  };
  // [the tab, what the owner does there]
  const CHANGES = H.CHANGES = {
    dismiss: ['home', () => press('[data-key="d-rq1"]')],
    skill: ['providers', () => press('[data-key="skill-agents"]')],
    'a skill of its own': ['providers', async () => { await press('[data-key="skill-copy-claude"]'); await yes(); }],
    'an agent off': ['providers', async () => { await press('details.provider:nth-of-type(2) input[role="switch"]'); await press('#m-save'); }],
    'a folder out': ['roots', async () => { await press('[data-key="root-x:d:\\\\projects\\\\beta"]'); await press('#m-save'); }],
    'a permission': ['policy', async () => { await press('#permission-develop'); await press('#m-save'); }],
    'full access': ['policy', async () => { await press('#permission-access'); await press('#m-save'); await yes(); }],
    'a Dot off': ['dots', async () => { await press('[data-role-switch="dot1"]'); await yes(); }],
    'a Dot away': ['dots', async () => { await press('[data-label="dot2"] [data-dot-remove]'); await yes(); }],
    handover: ['dots', () => press('[data-dot-key="look-until:dot1"]')],
    memo: ['dots', async () => { await press('[data-menu="dot:dot1"]'); await press('#dot-menu [role="menuitem"]'); await type('#dot-memo-text', 'mine'); await press('#dot-memo button[type="submit"]'); }],
    'a worker ends': ['dots', async () => { await press(`[data-menu="dw:dw${'2'.padStart(24, '0')}"]`); await press('[data-dw-retire]'); await yes(); }],
    'all workers of a room end': ['dots', async () => { await press('[data-dw-bulk-open="dot1"]'); await press('[data-dw-bulk="console/two"]'); await yes(); }],
    'local leads': ['automation', async () => { await press('#lead-switch'); await yes(); }],
    'a key out': ['automation', async () => { await press('[data-key-revoke="keyaaaa1"]'); await yes(); }],
    'a browser in': ['security', () => press('[data-key="ra-q1"]')],
    'a browser out': ['security', async () => { await press('[data-key="dv-d2"]'); await yes(); }],
    lock: ['security', async () => { await press('[data-key="sec-lock"]'); await yes(); }],
    'all Dots away': ['security', async () => { await press('#sec-revoke-all'); await yes(); }],
    password: ['security', async () => { for (const s of ['#sec-pw', '#sec-pw2']) await type(s, 'a long enough password'); await press('#sec-pw-reset'); await yes(); }],
    name: ['server', async () => { await type('#pc-name', 'Mine'); await press('#m-save'); }],
    port: ['server', async () => { q('#port-card').open = true; await type('#port-input', '24099'); await press('#port-save'); }],
    'browsers forgotten': ['server', async () => { await press('#browsers-forget'); await yes(); }],
  };

  // One line for everything on the page that says something or has a state. What was just done is said in its own place and passes, and
  // times and the numbers of the cards differ from page to page.
  const plain = s => s.replace(/\s+/g, ' ').trim().replace(/(오전|오후|AM|PM)?\s?\d{1,2}:\d{2}(\s?(AM|PM))?/g, '<time>').replace(/방금|\d+분 전|Just now|\d+ min ago/g, '<ago>').replace(/\d+분 \d+초|\d+ min \d+ s/g, '<left>').replace(/\bp\d+-/g, 'p-');
  H.view = () => {
    const out = [];
    const walk = el => {
      if (el.hidden || el.matches('svg, .ins-msg, .port-msg, #m-msg, #skill-tile')) return;
      const said = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim();
      const state = ['aria-checked', 'aria-pressed', 'aria-expanded', 'aria-busy', 'aria-disabled', 'data-tone', 'data-state'].filter(a => el.hasAttribute(a)).map(a => `${a}=${el.getAttribute(a)}`);
      if (el.matches('input, select, textarea')) state.push(/checkbox|radio/.test(el.type) ? `checked=${el.checked}` : `value=${el.value}`);
      if (el.disabled) state.push('off');
      if (said || state.length) out.push(plain([el.tagName.toLowerCase() + (el.id && '#' + el.id), ...state, '|', said].join(' ')));
      for (const c of el.children) walk(c);
    };
    walk(q('#manage'));
    return out;
  };

  const elsewhere = tab => tab === 'roots' ? 'server' : 'roots';
  const shot = () => ({ tab: H.S.tab, model: JSON.stringify(M), view: H.view(), lost: document.activeElement === document.body });
  H.late = async (op, tab, how) => {
    const [, ask] = READS[op];
    H.show(tab); await H.quiet(); H.ahead(61000);
    H.hold(op); await ask(); await turn(5);
    if (how === 'away') { H.show(elsewhere(tab)); await turn(5); await H.go(); const there = shot(); H.show(tab); await H.quiet(); return [there, shot()]; }
    if (how === 'moved') {
      H.show('server'); await press('#server-move'); await turn(5);
      // Not while something runs.
      if (H.S.mode !== 'wizard') return [];
      await H.go(); await press('#wiz-cancel'); await yes(); await H.quiet(); H.show(tab); await H.quiet();
      return [shot()];
    }
    const was = H.sent[op];
    H.news([op]); await ask(); await turn(20);
    // One that is read once at a time shows its news with the next one.
    if (H.sent[op] === was) return [];
    await H.go();
    return [shot()];
  };
  H.change = async name => {
    // The switch for local leads waits for its own read.
    const [tab, act] = CHANGES[name], mine = Object.keys(READS).filter(op => READS[op][0].includes(tab) && op !== 'lead-policy');
    H.show(tab); await H.quiet(); H.ahead(61000);
    H.hold(...mine);
    // The Dots are read by themselves, as when the page comes back into view: while the owner has them read, nothing can be changed.
    for (const op of mine) if (!op.startsWith('dot-')) await READS[op][1]();
    document.dispatchEvent(new Event('visibilitychange')); await turn(5);
    if (!H.held()) no('Nothing is late');
    await act(); await turn(30); await H.go();
    return [shot()];
  };

  // ---------- what the owner has in hand ----------

  const NAMES = ['id', 'data-key', 'data-dot-key', 'data-ops-key'];
  const nameOf = el => { const k = NAMES.find(k => el.getAttribute(k)); if (k) return `[${k}="${CSS.escape(el.getAttribute(k))}"]`; const fold = el.matches('details > summary') && nameOf(el.parentElement); return fold ? fold + ' > summary' : ''; };
  const what = el => `${el.tagName.toLowerCase()}${nameOf(el)} “${plain(el.getAttribute('aria-label') || el.textContent).slice(0, 40)}”`;
  H.hands = async (tab, how) => {
    H.show(tab); await H.quiet();
    const box = q('#m-body'), out = new Set(), tried = new Set(), field = el => el.matches('textarea, select, input:not([type="checkbox"], [type="radio"])');
    const controls = () => [...box.querySelectorAll('button, input, select, textarea, summary, a[href]')].filter(el => !el.closest('[aria-hidden]')), folds = () => [...box.querySelectorAll('details')];
    const unfold = async () => { for (const d of folds()) d.open = true; await H.quiet(); for (const d of folds()) d.open = true; };
    await unfold();
    const states = [JSON.stringify(M)];
    H.news(); states.push(JSON.stringify(M)); H.set(states[0]);
    for (let i = 0; ; i++) {
      for (const d of folds()) d.open = true;
      const el = controls().find(el => !el.disabled && el.offsetWidth && !tried.has(nameOf(el)));
      if (!el) break;
      const name = nameOf(el), me = what(el);
      tried.add(name);
      if (!name || box.querySelectorAll(name).length > 1) { out.add(`${me} has no name of its own`); continue; }
      const loose = [...box.querySelectorAll('[data-loose]')], write = how === 'whole' || el.matches('[data-loose]');
      for (const f of loose) f.value = write ? 'so far' : '';
      el.focus({ preventScroll: true });
      if (document.activeElement !== el) { out.add(`${me} takes no focus`); continue; }
      const caret = () => document.activeElement.selectionStart == null ? '' : [document.activeElement.selectionStart, document.activeElement.selectionEnd, document.activeElement.selectionDirection].join();
      if (el.selectionStart != null) el.setSelectionRange(1, 3, 'backward');
      const was = caret(), open = folds().map(nameOf);
      H.set(states[(i + 1) % 2]); H.ahead(61000);
      // A tab that is drawn anew as a whole has been read before.
      if (how === 'whole') H.page.showTab(tab, { focus: false, keepMsg: true }); else { H.look(); H.tick(60); await H.quiet(); }
      await turn();
      const now = document.activeElement, still = box.querySelector(name);
      if (now === document.body) out.add(`${me} loses the focus`);
      else if (still && still !== now && !still.disabled) out.add(`${me} loses the focus to ${what(now)}`);
      else if (still === now && was && caret() !== was) out.add(`${me} loses its selection`);
      for (const d of folds()) if (!d.open && open.includes(nameOf(d))) out.add(`${nameOf(d)} is folded up (${me} in hand)`);
      if (write) for (const f of loose) { const again = box.querySelector(nameOf(f)); if (again && again.value !== 'so far') out.add(`${nameOf(f)} loses its text (${me} in hand)`); }
      // Whatever has the focus, but a field that is being filled in: the news show.
      if (how === 'reads' && !field(el)) {
        const shown = H.view(); H.page.showTab(tab, { focus: false, keepMsg: true }); await turn();
        const old = H.view().filter(l => !shown.includes(l));
        if (old.length) out.add(`${me} in hand keeps the news out: ${old.slice(0, 2).join(' / ')}`);
      }
      await H.quiet();
    }
    return { out: [...out], controls: tried.size, sent: Object.keys(H.sent) };
  };
}

// ---------- the run ----------

const { inside, close } = await openPages(inPage), problems = [], began = Date.now();
try {
  const fresh = new Map(), opened = (lang, tab, model) => {
    const k = lang + tab + model;
    if (!fresh.has(k)) fresh.set(k, inside(lang, tab, JSON.parse(model), () => window.__h.view()));
    return fresh.get(k);
  };
  const { reads, changes } = await inside('ko', 'home', PC(), () => ({ reads: Object.entries(window.__h.READS).flatMap(([op, [tabs]]) => tabs.map(tab => [op, tab])), changes: Object.keys(window.__h.CHANGES) }));
  // Korean and English pages take turns.
  const jobs = [...TABS.flatMap(tab => ['whole', 'reads'].map(how => ['hands', tab, how])), ...reads.flatMap(([op, tab]) => ['again', 'away', 'moved'].map(how => ['late', op, tab, how])), ...changes.map(c => ['change', c])]
    .filter(j => j.join(' ').includes(process.argv[2] || ''));
  assert.ok(jobs.length, 'no line has ' + process.argv[2]);
  const count = { hands: 0, late: 0, change: 0 };
  await Promise.all([0, 1].map(async turn => {
    for (let job; job = jobs.shift();) {
      const [kind, ...args] = job, lang = turn ? 'en' : 'ko', tell = lines => problems.push(...lines.slice(0, 8).map(l => `${job.join(' ')} (${lang}): ${l}`));
      try {
        const r = await inside(lang, 'home', PC(), ([kind, args]) => window.__h[kind](...args), kind, args);
        if (kind === 'hands') {
          count.hands += r.controls;
          tell(r.out);
          tell(r.sent.filter(op => !['exchange', 'remember', 'ilson-connect', 'models', ...reads.map(([op]) => op)].includes(op)).map(op => `‘${op}’ is read here, but is not in READS`));
          continue;
        }
        if (r.length) count[kind]++;
        for (const { tab, model, view, lost } of r) {
          if (lost) tell(['the focus is nowhere']);
          const want = await opened(lang, tab, model);
          tell([...view.filter(l => !want.includes(l)).map(l => `shows on ${tab}  ${l}`), ...want.filter(l => !view.includes(l)).map(l => `should show on ${tab}  ${l}`)]);
        }
      } catch (e) { tell([e.message]); }
    }
  }));
  for (const l of problems) console.log('✖', l);
  assert.equal(problems.length, 0, 'see the lines above');
  console.log(`PASS ${count.hands} times something in hand while a tab is drawn anew, ${count.late} late reads and ${count.change} changes with late reads (${Math.round((Date.now() - began) / 1000)} s)`);
} finally { await close(); }
