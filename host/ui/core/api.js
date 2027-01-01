// 마당 PC 설정 — everything this page asks of the Host: api() reads, change() changes, and nothing else reaches window.madangLocal.
// Long operations, pickers and sign-in windows with it.
import {$, backTo, h, idle, isAbs, released, standIn, toast, tr} from './dom.js';
import {S, T, cleanProvider, draftFrom, page, payload, rebased, showError, snapshot} from './store.js';

// This page is served by the Host it talks to, so the two always match and nothing here asks whether the Host knows
// something (test/host-page-contract-test.mjs).

// Where Madang runs from and keeps this Host's data, as status reports them (programDir, hostDataDir).
// Shown as text only; nothing inside either folder is read or shown.
const absDir = v => typeof v === 'string' && v.length <= 1024 && isAbs(v) && !/["\x00-\x1f]/.test(v) ? v.replace(/(.)[\\/]+$/, '$1') : '';
export const appDir = () => absDir(S.status?.programDir);
export const dataDir = () => absDir(S.status?.hostDataDir);
// Madang.exe on its own (double-click or --open) opens This PC settings, even on a connected PC; the work
// console opens only from its explicit button. With the app folder known the quoted path is a full Win+R command.
// The section argument opens one section directly.
export const SETTINGS_ARGS = '--settings madang://settings/home';
export const settingsCommand = () => appDir() ? `"${appDir()}\\Madang.exe"` : '';
export const serverText = text => window.madangError?.(text) ?? text;
export const errText = e => e?.auth ? tr('이 PC 설정 접속이 끝났습니다. 화면의 안내에 따라 다시 여세요.', 'Access to This PC settings ended. Follow the notice on screen to open it again.')
  : (e && typeof e.message === 'string' && e.message.trim()) || tr('요청을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'The request could not be completed. Please try again in a moment.');
// The general workspace's one name on this page. Its id and the pcWorkspace key stay as they are.
export const wsName = () => tr('프로젝트 없음', 'No project');
// 32 lowercase hex characters from the platform CSPRNG; identifies one sign-in popup to the Host.
function randomWindowId() {
  const b = new Uint8Array(16);
  (window.crypto || window.msCrypto).getRandomValues(b);
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

// Wizard progress is kept by the PC (status.wizard), because this page's origin changes per launch.
export let draftChain = Promise.resolve();
function saveDraft(value) {
  const json = JSON.stringify(value);
  if (json === T.lastDraft) return;
  T.lastDraft = json;
  // One that could not be kept is sent again with the next request, the one on leaving the page included.
  draftChain = draftChain.then(async () => { if (!await change(null, 'draft', {body: {wizard: value}}) && T.lastDraft === json) T.lastDraft = ''; });
}
export const clearDraft = () => saveDraft(null);
export function persistSoon() {
  clearTimeout(T.persist);
  T.persist = setTimeout(persistWizard, 250);
}
export function persistWizard() {
  if (S.mode !== 'wizard' || S.phase !== 'review') return;
  const d = S.draft;
  saveDraft({
    v: 1, step: S.step, furthest: S.furthest, serverKind: S.serverKind, switching: S.switching,
    deployName: S.cloud.name, pairOrigin: S.pair.origin, pairApproved: S.pair.approved,
    pairHostId: S.pair.approved ? S.pair.hostId : '',
    origin: S.pair.approved ? S.origins.pair : '',
    known: S.knownOrigin || '',
    // Arguments can carry private values, so they are not kept in the browser.
    draft: {
      name: d.name, roots: d.roots, pcWorkspace: d.pcWorkspace, discoverGit: d.discoverGit, permission: d.permission, autoStart: d.autoStart,
      providers: d.providers.map(p => { const {args, ...rest} = cleanProvider(p); return rest; }),
    },
  });
}

// ---------- asking the Host ----------

// Every request of this page also says whether Madang on this PC answers: a refusal is an answer, one that was called off says nothing.
function heard(silent) {
  const was = S.silent;
  if (was === silent) return;
  S.silent = silent;
  page.silentChanged(was);
}
// How long an answer is waited for, in seconds: longer than Madang on this PC itself waits for its server. A picker is there until the
// owner has chosen.
const USUAL = 60, PATIENCE = {folder: 30, check: 120, open: 120, local: 120, 'cloud-workers': 180, 'local-port': 180, save: 240, 'cloud-login': 300, deploy: 1200, 'cloud-recover': 1200, browse: Infinity};
let requests = 0, latest = 0;
// Every answer comes this way, and none changes the page under a press (dom.js). opts.signal calls the request off; aborting it closes a
// native picker in the Host.
async function send(op, body, {signal} = {}) {
  if (typeof window.madangLocal !== 'function') throw new Error(tr('설정 도우미와 연결되지 않았습니다. 마당 앱에서 설정 화면을 다시 열어 주세요.', 'Not connected to the setup helper. Open the settings screen again from the Madang app.'));
  const my = ++requests, limit = PATIENCE[op] ?? USUAL, late = new AbortController();
  let r, err, timer;
  try {
    r = await Promise.race([window.madangLocal(op, body, {signal: signal ? AbortSignal.any([signal, late.signal]) : late.signal}), new Promise((_, no) => {
      signal?.addEventListener('abort', () => no(signal.reason), {once: true});
      if (limit < Infinity) timer = setTimeout(() => { no(new Error(tr('답이 오지 않아 기다리기를 멈췄습니다.', 'No answer came, so it is not waited for any longer.'))); late.abort(); }, limit * 1000);
    })]);
  } catch (e) { err = e; }
  clearTimeout(timer);
  await released();
  // Of two answers the one asked for last tells how it is now.
  if (err?.name !== 'AbortError' && !late.signal.aborted && my > latest) { latest = my; heard(err?.offline ? err.message : ''); }
  if (err) throw err;
  return r;
}

// What only reads, by its name and by what is sent along. Everything else changes something and goes through change().
const READS = ['status', 'dot-status', 'dot-workers', 'keys-list', 'archive-status', 'owner-status', 'cloud-workers', 'skills', 'models', 'detect', 'instructions', 'folder', 'browse', 'check'];
const bare = (body, ...keys) => Object.keys(body).every(k => keys.includes(k));
const reading = (op, body = {}) => READS.includes(op) || (op === 'security' ? bare(body) || body.action === 'accept-status' : op === 'dot-look' ? bare(body, 'origin', 'dot')
  : op === 'lead-policy' ? bare(body, 'origin') : ['browsers', 'ilson-connect'].includes(op) && bare(body));
export async function api(op, body, opts) {
  if (!reading(op, body)) throw new Error(`api() only reads: ${op} goes through change()`);
  return send(op, body, opts);
}

// Reads of one thing, in the order they were asked for: the last one asked counts. One that comes after it, or after a change made
// here, is from before, and one about another server or window than about() names now belongs to no one: ask() then answers undefined.
export function reads(about = () => '') {
  let asked = 0, known = 0, last = null;
  async function ask(read) {
    const my = ++asked, what = about();
    let answer, err;
    try { answer = await read(); } catch (e) { err = e; }
    if (my <= known || what !== about()) return undefined;
    known = my;
    if (err) throw err;
    return answer;
  }
  return {
    ask,
    /** Reads it anew for a part of the page, into state: {data, err, loading, quiet, missed, tried, at}. What is still under way is from before.
      * read() answers the data, or throws what is wrong with the answer; what was known stays then, and err says so. quiet: it shows no
      * spinner, and a failure is only missed. The answer: whether it could be read, by this one or by one that was asked for after it. */
    load(state, read, draw, quiet = false) {
      known = asked;
      Object.assign(state, {loading: true, quiet, tried: true});
      draw();
      const run = last = (async () => {
        let data, err = '';
        try { data = await ask(read); } catch (e) { err = errText(e); }
        const late = !err && data === undefined;
        if (late && last !== run) return last;
        Object.assign(state, {loading: false, quiet: false, missed: !!err && quiet && !!state.data}, data && {data, err: '', at: Date.now()});
        if (err && !state.missed) state.err = err;
        draw();
        return late ? undefined : !err;
      })();
      return run;
    },
    // What is under way is from before: something is changed here now.
    pass() { known = asked; },
    /** A change is sent. here(): it is still about the same. take(): it went through, so that whatever is under way is from before;
      * false when something asked for later is known already. */
    sent() {
      const my = ++asked, what = about();
      return {here: () => what === about(), take: () => { const last = known < my; known = asked; return last; }};
    },
  };
}

// What is known of this PC. To read it is to take it: whatever shows it follows (shell.js takeStatus).
export const statuses = reads();
export async function readStatus() {
  const st = await statuses.ask(() => api('status'));
  if (st) page.takeStatus(st);
}
// What was known before stands when it cannot be read. The answer: whether it could.
export const refreshStatus = () => readStatus().then(() => true, () => false);
// What the last server said is not true of another one. What this PC may do there comes with the next read, and the Host checks it anyway.
const OF_SERVER = {requests: [], dotMemos: {}, dotCounts: null, ownerPending: false, error: '', errorEn: '', errorKind: ''};
/** What a change made here has just made of it. */
export function know(part) {
  statuses.pass();
  page.takeStatus({...S.status, ...(part.origin !== undefined && part.origin !== S.status.origin && OF_SERVER), ...part});
}

// ---------- changing something ----------

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const warning = (text, more) => Object.assign(new Error(text), {tone: 'warn', ...more});
const moved = () => warning(tr('그 사이 바뀌어 아무것도 하지 않았습니다. 지금 상태를 보고 다시 하세요.', 'It has changed meanwhile, so nothing was done. Look at it as it is now, then try again.'), {moved: true});
// Without an answer it is not known whether it was done: none came, or Madang on this PC got none from its server.
const lost = e => !e.auth && (!e.status || ['unreachable', 'invalid', 'partial'].includes(e.kind));
const refusal = r => Object.assign(new Error(typeof r.error === 'string' ? window.madangWorkerError?.(r.error) ?? serverText(r.error) : ''), {status: 200, code: r.error});
const turns = new WeakMap();
/** Every change this page asks for. What the owner was shown is sent and nothing else, what was confirmed shows at once, and when it is not
  * known whether it was done, that is said.
  *   list     the reads() it belongs to
  *   seen     what was shown, copied when the question was asked or the review was drawn. Everything below gets this copy
  *   now()    the same as it is now; nothing when it is gone or not known. It is compared right before sending: nothing and another server
  *            send nothing, anything else that differs is asked about again, and what was agreed to before no longer counts
  *   fresh()  reads it once more after the question, where what is shown may be minutes old
  *   ask(seen, again)   the question. Its answer goes to body(). again: it is asked anew because something has changed
  *   body(seen, answer) or the body itself
  *   apply(r, seen)     writes what was confirmed into what is known, unless something newer is. true: that was all there is to read
  *   check(seen)        reads it again. true: the change shows. undefined: it could not be read
  *   done(r, seen)      what to say then, as a text or {tone, text}
  *   at, draw, key      where it is said (at.note), and which button waits meanwhile (at.busy). mark: what a note there carries along
  *   wait               {text, btn, …} instead of these: one long operation (busy), which says at the edge what it came to
  *   retry(e, n)        whether it is worth another try after n, from fresh() on
  * The answer is what the Host said, or null: then nothing came of it, and why has been said (at.note.unsure: it may have been done). */
export async function change(list, op, {seen, now, fresh, ask, body = {}, apply, check, done, at, draw, key = op, mark, wait, retry}) {
  const turn = {}, put = part => { if (at && turns.get(at) === turn) { Object.assign(at, part); draw(); } };
  const again = async v => { try { return await check?.(v); } catch { return undefined; } };
  const once = async (v, yes) => {
    for (let n = 1; ; n++) {
      try { await fresh?.(); }
      catch (e) { throw e.tone || e.auth ? e : warning(tr('지금 상태를 확인하지 못해 아무것도 하지 않았습니다. ', 'Nothing was done: the current state could not be read. ') + errText(e)); }
      if (now) {
        const is = now();
        if (!is || is.origin !== v?.origin || !ask && !same(is, v)) throw moved();
        if (!same(is, v)) return {asks: is};
      }
      const mine = list?.sent(), gone = () => mine?.here() === false;
      let r, err, whole = false;
      try {
        r = await send(op, typeof body === 'function' ? body(v, yes) : body);
        if (r?.ok === false) throw refusal(r);
      } catch (e) { err = e; }
      if (gone()) return {gone: true};
      // An answer that cannot be read tells as little as none.
      if (!err && (!mine || mine.take())) try { whole = apply?.(r, v) === true; } catch (e) { err = e; }
      if (!err) return {r: r || {}, shows: whole};
      if (await retry?.(err, n)) continue;
      if (!lost(err)) { again(v); throw err; }
      const so = await again(v);
      if (gone()) return {gone: true};
      if (so !== true) throw warning(tr('처리됐는지 확인하지 못했습니다. ', 'It could not be confirmed whether this was done. ') + errText(err), {unsure: true});
      return {r: {}, shows: true};
    }
  };
  for (let v = seen; ;) {
    // A draft is kept while something else runs; anything else would be refused.
    if (op !== 'draft' && underWay() || at?.busy) return null;
    // What is gone already is not asked about any more.
    const yes = !ask || now && !v || await ask(v, v !== seen);
    if (!yes) return null;
    let out = null, note = null;
    if (wait) out = await busy(wait.text, () => once(v, yes), wait.btn, wait);
    else {
      if (at) turns.set(at, turn);
      put({busy: key, note: null});
      try { out = await once(v, yes); } catch (e) { note = {tone: e.tone || 'bad', text: errText(e), ...(e.unsure && {unsure: true})}; }
    }
    if (out?.asks) { put({busy: ''}); v = out.asks; continue; }
    if (out?.gone) { put({busy: ''}); return null; }
    if (out) { const said = done?.(out.r, v); note = typeof said === 'string' ? {tone: 'ok', text: said} : said || null; }
    if (wait && note) toast(note.text);
    note &&= {...note, ...mark};
    put({busy: '', note});
    if (!out) return null;
    if (check && !out.shows) again(v).then(so => {
      if (so !== undefined) return;
      const went = note?.text || tr('끝냈습니다.', 'Done.');
      if (wait) showError(went + tr(' 지금 상태는 다시 읽지 못했습니다.', ' How it is now could not be read again.'));
      else if (at?.note === note) put({note: {...mark, ...note, tone: 'warn', text: went + tr(' 목록은 갱신하지 못했습니다.', ' The list could not be refreshed.')}});
    });
    return out.r;
  }
}

/** Saves a draft of the settings as it was at the press, over what is saved now: what another window saved stays, and what is edited
  * meanwhile waits for the next time.
  *   base     what was saved when the draft last followed it
  *   agreed   the owner has reviewed exactly this: when another window has changed any of it, nothing is saved
  *   apply(values)   what the answer confirms */
export function save(draft, base, {agreed = false, apply, ...how}) {
  const mine = structuredClone(draft), shown = () => ({origin: S.status.origin, ...(agreed && {values: snapshot(mine)})});
  let refused = false;
  return change(statuses, 'save', {
    seen: shown(), now: shown,
    async fresh() {
      await readStatus();
      const was = JSON.parse(base), my = payload(mine), is = payload(draftFrom(S.status));
      // The Host refused it because another window had saved in between. It goes on top of that, unless both changed the same setting.
      if (refused && Object.keys(my).some(k => !same(my[k], was[k]) && !same(is[k], was[k]) && !same(is[k], my[k])))
        throw warning(tr('다른 창에서 같은 설정을 바꿔 저장하지 않았습니다. 바뀐 내용을 보고 다시 저장하세요.', 'Another window changed the same setting, so this was not saved. Look at what changed, then save again.'));
      base = rebased(mine, base, S.status);
    },
    body: () => ({...payload(mine), revision: S.status.revision}),
    retry: (e, n) => refused = n === 1 && e.kind === 'settings_changed',
    apply: () => apply(payload(mine)),
    check: async () => await refreshStatus() ? snapshot(draftFrom(S.status)) === snapshot(mine) : undefined,
    ...how,
  });
}

/** Whether an operation runs; then it is said, too, that this one has to wait. */
export function underWay() {
  if (S.op) toast(tr('진행 중인 작업이 끝난 뒤 다시 시도해 주세요.', 'Please try again after the current operation finishes.'));
  return !!S.op;
}
// Run one long operation. Returns the result, or null after showing the error.
// pick: the operation waits on a native Windows picker that may open behind the browser.
// fn then receives an AbortSignal; Cancel (or Esc) aborts it, restores the controls at once
// and drops any late answer. failed(e) runs after a real failure, never after Cancel.
// hold: the part of the page that is being sent. Nothing in it can be changed until the answer is there, so that what it shows is
// what was sent. Only a draft may go on meanwhile: it waits for its next save.
export async function busy(text, fn, btn, {quiet = false, pick = false, failed, hold} = {}) {
  if (underWay()) return null;
  // While a question was open it may have been drawn anew.
  btn = standIn(btn);
  S.op = text;
  showError('');
  $('#working-text').textContent = text;
  const from = document.activeElement, ctl = pick ? new AbortController() : null;
  const ui = ctl && pickParts();
  let hintTimer = 0, err = null;
  const onKey = e => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); ctl.abort(); } };
  if (ui) {
    ui.hint.textContent = '';
    ui.hint.hidden = true;
    ui.cancel.hidden = false;
    ui.cancel.onclick = () => ctl.abort();
    $('#working').classList.add('picking');
    hintTimer = setTimeout(() => {
      ui.hint.textContent = tr('선택 창이 보이지 않으면 Alt+Tab을 눌러 찾으세요.', 'Can’t see it? Press Alt+Tab to find it.');
      ui.hint.hidden = false;
    }, 4000);
    document.addEventListener('keydown', onKey, true);
  }
  $('#working').hidden = false;
  document.body.classList.add('is-busy');
  if (btn) { btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
  if (hold) hold.inert = true;
  syncLocks();
  if (ui) ui.cancel.focus();
  try {
    const r = await (ctl ? Promise.race([fn(ctl.signal), new Promise((_, no) => ctl.signal.addEventListener('abort', () => no(ctl.signal.reason), {once: true}))]) : fn());
    if (ctl?.signal.aborted) return null;
    return r && typeof r === 'object' ? r : {};
  } catch (e) {
    if (ctl?.signal.aborted) { toast(tr('기다리기를 멈췄습니다.', 'Stopped waiting.')); return null; }
    if (e?.auth) page.showAuth(e.auth, {focus: true});
    else if (!quiet) showError(errText(e));
    err = e;
    return null;
  } finally {
    // A button that is off, or gone, and whatever is held have lost the focus.
    const refocus = idle(ui?.cancel);
    if (ui) {
      clearTimeout(hintTimer);
      document.removeEventListener('keydown', onKey, true);
      ui.cancel.onclick = null;
      ui.cancel.hidden = true;
      ui.hint.hidden = true;
      ui.hint.textContent = '';
      $('#working').classList.remove('picking');
    }
    S.op = null;
    $('#working').hidden = true;
    document.body.classList.remove('is-busy');
    if (btn) { btn.removeAttribute('aria-busy'); btn.disabled = false; }
    if (hold) hold.inert = false;
    syncLocks();
    const back = ui || from === btn ? btn : hold?.contains(from) && from;
    if (refocus && back) backTo(back);
    // What was held up by it, once whoever asked for it has drawn its answer.
    setTimeout(page.rested);
    if (err && failed) failed(err);
  }
}
// Cancel and Alt+Tab hint inside the working pill, built once beside #working-text.
let pickUi = null;
function pickParts() {
  if (pickUi) return pickUi;
  const w = $('#working'), text = $('#working-text');
  const hint = h('span', {id: 'working-hint', hidden: true});
  const cancel = h('button', {type: 'button', id: 'working-cancel', hidden: true}, tr('취소', 'Cancel'));
  const body = h('span', {class: 'working-body'});
  w.insertBefore(body, text);
  body.append(text, hint);
  w.append(cancel);
  return (pickUi = {hint, cancel});
}
// Waiting text for a native picker. It may not be on screen yet, so it never says it opened.
export const pickText = kind => kind === 'file' ? tr('파일 선택 창을 여는 중…', 'Opening the file picker…') : tr('폴더 선택 창을 여는 중…', 'Opening the folder picker…');

export function syncLocks() {
  const on = !!S.op;
  for (const id of ['wiz-next', 'wiz-back', 'm-save', 'm-revert']) { const b = document.getElementById(id); if (b) b.disabled = on; }
  for (const b of document.querySelectorAll('#wiz-steps button')) b.disabled = on || b.dataset.locked === 'true';
  const kinds = $('#server-kinds');
  if (kinds) kinds.inert = on;
}

// Open a URL in a new browser tab without a referrer or an opener. The URL is never shown.
export function openExternal(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) { toast(tr('주소를 받지 못했습니다.', 'No address was received.')); return; }
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noreferrer noopener';
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
}

// The language picker is shared with the work console (src/console/language.js.txt) and stands outside these modules.
window.madangSetLanguage = (language, section) => change(null, 'language', {body: {language, section}});

// On the owner PC the address carries a one-time invitation, which registers this PC's browser once it has signed in.
export async function openConsole(btn) {
  const r = await change(null, 'open', {wait: {text: tr('작업 콘솔을 여는 중…', 'Opening the work console…'), btn}});
  if (r && r.consoleUrl) openExternal(r.consoleUrl);
}

export const openIlson = btn => change(null, 'ilson-connect', {body: {open: true}, wait: {text: tr('일손을 여는 중…', 'Opening Ilson…'), btn},
  done: () => tr('일손 관리 화면을 새 창으로 엽니다.', 'Ilson Manager opens in a new window.')});

// Cloudflare sign-in. The Host serves GET /cloud-login/<id>: open a blank popup synchronously on the
// click (so a blocker lets it through), detach its opener against reverse tabnabbing, and point it at that
// Host route; the Host runs OAuth and this page never sees the URL or any secret. If detaching is refused,
// or the popup is blocked, the Host opens the system browser as before and no windowId is
// sent. The Host’s success landing closes the popup itself; closing it from here is only a best effort,
// because some browsers refuse to close a window once it navigated cross-origin.
export async function cloudSignIn(loginBtn) {
  let popup = null, windowId = '';
  try { popup = window.open('', '_blank'); } catch { popup = null; }
  if (popup) {
    let detached = true;
    try { popup.opener = null; } catch { detached = false; }
    if (!detached) { try { popup.close(); } catch {} popup = null; }
    else {
      windowId = randomWindowId();
      try { popup.location.replace('/cloud-login/' + windowId); }
      catch { try { popup.close(); } catch {} popup = null; windowId = ''; }
    }
  }
  const text = popup
    ? tr('Cloudflare 로그인 중… 열린 창에서 마친 뒤 돌아오세요.', 'Signing in to Cloudflare… Finish in the window that opened, then come back.')
    : tr('Cloudflare 로그인 중… 브라우저에서 마친 뒤 돌아오세요.', 'Signing in to Cloudflare… Finish in the browser, then come back.');
  const r = await change(null, 'cloud-login', {body: popup && windowId ? {windowId} : {}, wait: {text, btn: loginBtn}});
  if (popup) {
    try { popup.close(); } catch {}
    let closed = false;
    try { closed = popup.closed; } catch { closed = true; }
    if (closed) { try { window.focus(); } catch {} }
    else if (r) toast(tr('로그인 창이 남아 있으면 닫고 이 화면으로 돌아오세요.', 'If the sign-in window is still open, close it and come back to this screen.'));
  }
  return r;
}
