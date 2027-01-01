// 마당 PC 설정 — DOM, words and small helpers shared by every part of the page. Imports nothing.
// English when the parent page sets window.madangEnglish before this script; Korean otherwise.
export const en = window.madangEnglish === true;
export const tr = (ko, english) => en ? english : ko;
export const LOCALE = window.madangLocale || (en ? 'en-US' : 'ko-KR');
// Same date shapes as the work console (language.js); the fallbacks only run without it.
export const dates = window.madangDate || {
  clock: v => new Date(v).toLocaleTimeString(LOCALE, {hour: 'numeric', minute: '2-digit'}),
  stamp: v => new Date(v).toLocaleString(LOCALE, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})
};
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** How long ago, for a Date. */
export function when(d) {
  if (!d || Number.isNaN(d.getTime())) return '';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return tr('방금', 'Just now');
  if (mins < 60) return en ? `${mins} min ago` : `${mins}분 전`;
  if (mins < 24 * 60) return en ? `${Math.floor(mins / 60)} h ago` : `${Math.floor(mins / 60)}시간 전`;
  return dates.stamp(d);
}

// ---------- constants ----------

// What the agents of this PC may do, from the narrowest to the widest: the value, its name and its effect.
export const MODES = [
  ['read', tr('읽기 전용', 'Read only'), tr('PC 에이전트는 읽기만 합니다. 파일 첨부와 폴더 만들기는 콘솔에서 직접 할 수 있습니다.', 'PC agents only read. You can still attach files and make folders yourself in the console.')],
  ['ask-read', tr('시작 전 승인', 'Ask before starting'), tr('작업을 시작할 때와 파일을 고칠 때마다 승인을 받습니다.', 'You approve each task before it starts and each file change.')],
  ['ask-write', tr('수정 전 승인', 'Ask before editing'), tr('읽기는 바로 하고, 파일을 고칠 때마다 승인을 받습니다.', 'Reads right away; you approve each file change.')],
  ['develop', tr('중요 작업만 승인', 'Approve key actions only'), tr('파일은 바로 고치고, 삭제·git push·배포에만 승인을 받습니다.', 'Edits right away; you approve only deletions, git pushes and deploys.')],
  ['full', tr('마당 확인 · 승인 없이 실행', 'Madang-checked · runs without approval'), tr('삭제·git push·배포까지 승인 없이 합니다. 요청하지 않은 일이 섞여 있어도 묻지 않습니다.', 'Even deletions, git pushes and deploys run without approval, possibly ones you never asked for.')],
  ['agent', tr('에이전트 기본 권한', 'Agent default permissions'), tr('도구마다 자기 규칙대로 일하고, 도구가 묻는 일만 콘솔에서 승인을 받습니다.', 'Each tool works by its own rules; you approve in the console only what it asks about.')],
  ['access', tr('전체 액세스', 'Full access'), tr('이 Windows 사용자로 할 수 있는 모든 일을 승인 없이 합니다. 콘솔에서 이 PC의 어느 폴더든 열 수 있습니다.', 'Anything your Windows user can do, without approval. The console can open any folder on this PC.')],
];
export const HOSTS = {
  codex: {name: 'Codex', get: 'https://developers.openai.com/codex/cli', home: tr('비워 두면 기본 위치(~/.codex)를 씁니다.', 'Empty uses the default (~/.codex).')},
  claude: {name: 'Claude Code', get: 'https://code.claude.com/docs/en/setup', home: tr('비워 두면 기본 위치(~/.claude)를 씁니다.', 'Empty uses the default (~/.claude).')},
  agy: {name: 'Antigravity', get: 'https://antigravity.google/docs/cli', home: tr('비워 두면 기본 위치를 씁니다.', 'Empty uses the default location.')},
  pi: {name: 'Pi', get: 'https://pi.dev', home: tr('비워 두면 기본 위치를 씁니다.', 'Empty uses the default location.')},
};
// Every reasoning level in ascending order; lists are always shown in this order.
export const EFFORTS = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
// The names of worker states, attention and levels, shared with the work console (language.js).
export const WORDS = window.madangWords;
// What is said about a Dot that does not answer, from there too.
export const ANSWERS = window.madangDotNote;
// [kind, choice title, choice description, icon, badge]. A first-time owner creates a Cloudflare server, so it
// comes first; joining an existing server and the account-free local server follow.
export const SERVER_KINDS = [
  ['cloud', tr('새 서버 만들기', 'Create a new server'), tr('내 Cloudflare 계정에 마당 서버를 만듭니다. 무료 요금제로 충분하고 도메인은 필요 없습니다. 휴대폰과 Dot에서도 접속합니다. 처음이라면 이것을 고르세요.', 'Creates a Madang server in your Cloudflare account. The free plan is enough, and you need no domain. Phones and the Dot can reach it. Choose this if you are new.'), 'cloud', tr('추천', 'Recommended')],
  ['pair', tr('기존 서버에 참여', 'Join an existing server'), tr('다른 PC에서 이미 만든 마당 서버에 이 PC를 추가합니다. 그 서버의 작업 콘솔에서 승인합니다.', 'Adds this PC to a Madang server already made on another PC. You approve it in that server’s work console.'), 'link'],
  ['local', tr('이 PC에서만 쓰기', 'Use on this PC only'), tr('계정 없이 이 PC 안에 서버를 만듭니다. 이 PC의 브라우저에서만 열리고, Dot과 휴대폰은 연결할 수 없습니다.', 'Creates a server inside this PC, no account needed. It opens only in a browser on this PC; the Dot and phones cannot connect.'), 'monitor'],
];
// Short names for a server that already exists (review, previously connected servers).
export const KIND_NAME = {cloud: tr('Cloudflare 서버', 'Cloudflare server'), pair: tr('기존 서버', 'Existing server'), local: tr('이 PC 전용 서버', 'This-PC-only server')};
export const kindInfo = kind => SERVER_KINDS.find(k => k[0] === kind) || ['', '', '', 'server'];
export const ID = /^[a-z][a-z0-9_-]{0,31}$/;
export const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,119}$/;
export const WORKER = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const MAX_PROVIDERS = 16, MAX_MODELS = 64, MAX_ROOTS = 200, PAIR_TTL = 15 * 60 * 1000;

const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M10.9 12.1 20 3M16.5 6.5l3 3M14 9l2 2"/>',
  alert: '<path d="M12 4 2.5 20h19z"/><path d="M12 10v4.5M12 17.3v.2"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.25 4.25 0 0 1-.5 8.5z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  home: '<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
  bot: '<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13v1.5M15 13v1.5"/>',
  shield: '<path d="M12 3 5 6v6c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9V6z"/><path d="M9 12l2 2 4-4"/>',
  server: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01"/>',
  power: '<path d="M12 3v8M7 6.3a7 7 0 1 0 10 0"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>',
  browser: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M6.5 6.5h.01M9.5 6.5h.01"/>',
  plug: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10"/>',
  access: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/><circle cx="9.5" cy="10" r="2"/><path d="M11.5 10H16M14.5 10v1.8"/>',
  pencil: '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/><path d="M14 7l3 3"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/>',
};

// ---------- helpers ----------

export const $ = (sel, root = document) => root.querySelector(sel);
// ---------- a press in progress ----------

// A button that is replaced between pointer down and pointer up gets no click: the press is lost without a trace. So an
// answer (api.js) or a change that comes by itself waits for `released()` before it changes the page. A press the owner makes
// is never held up, and nothing waits longer than PRESS_MAX. The space bar works on key up in the same way.
const PRESS_MAX = 2000;
let press = null;
function letGo() {
  if (!press) return;
  const {resolve, timer} = press;
  press = null;
  clearTimeout(timer);
  resolve();
}
function hold() {
  if (press) return;
  press = {};
  press.done = new Promise(resolve => { press.resolve = resolve; });
  press.timer = setTimeout(letGo, PRESS_MAX);
}
// After the click that belongs to this release.
const afterClick = () => setTimeout(letGo, 0);
window.addEventListener('pointerdown', hold, true);
window.addEventListener('pointerup', afterClick, true);
window.addEventListener('pointercancel', afterClick, true);
window.addEventListener('keydown', e => { if (e.key === ' ') hold(); }, true);
window.addEventListener('keyup', e => { if (e.key === ' ') afterClick(); }, true);
window.addEventListener('blur', letGo);
export const released = () => press ? press.done : Promise.resolve();

const PROPS = new Set(['value', 'checked', 'disabled', 'readOnly', 'selected', 'open', 'hidden', 'required']);

/** A name with the Korean ending for ‘as’: dot5로, dot3으로. */
export function asName(name) {
  const c = name.charCodeAt(name.length - 1) - 0xac00, end = c >= 0 && c < 11172 ? c % 28 : /[036]$|dot$/i.test(name) ? 1 : 0;
  return name + (end && end !== 8 ? '으로' : '로');
}
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  add(el, kids);
  return el;
}
export function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}
// ---------- drawing again ----------

// An answer, or a read that came by itself, draws a part of the page anew while the owner may be at work in it. Every such place goes
// through refill() or patch(): the same control keeps the focus with its caret and selection, what was opened stays open, and text that
// is kept nowhere else yet (data-loose) stays in its field. A control is the same one when it has the same name: its id, or one of these.
const NAMES = ['id', 'data-key', 'data-dot-key', 'data-ops-key'];
function nameOf(el) {
  const k = el && NAMES.find(k => el.getAttribute(k));
  if (k) return `[${k}="${CSS.escape(el.getAttribute(k))}"]`;
  // The line of a fold goes by the name of the fold.
  const fold = el?.matches('details > summary') && nameOf(el.parentElement);
  return fold ? `${fold} > summary` : '';
}
const foldOf = d => nameOf(d) || nameOf(d.querySelector('summary'));
/** The heading of the screen that shows: where the focus goes when what had it is gone. */
const title = () => ['#m-title', '#wiz-title'].map(x => $(x)).find(x => x?.offsetWidth);
/** What the owner has in hand inside box. The answer puts it back once box has been drawn anew. lost(): where the focus goes when the
  * control that had it is gone, or off; otherwise to the nearest heading. */
function inHand(box, lost) {
  const at = document.activeElement, had = at !== box && box.contains(at), name = had ? nameOf(at) : '';
  const caret = had && at.selectionStart != null ? [at.selectionStart, at.selectionEnd, at.selectionDirection] : null;
  const open = new Set([...box.querySelectorAll('details[open]')].map(foldOf));
  const loose = [...box.querySelectorAll('[data-loose]')].filter(f => f.value).map(f => [nameOf(f), f.value]);
  return () => {
    for (const d of box.querySelectorAll('details')) if (!d.open && open.has(foldOf(d))) d.open = true;
    for (const [n, text] of loose) { const f = box.querySelector(n); if (f && !f.value) f.value = text; }
    if (!had || box.contains(document.activeElement)) return;
    const again = name && box.querySelector(name);
    again?.focus?.({preventScroll: true});
    if (again && document.activeElement === again) { if (caret) again.setSelectionRange(...caret); }
    else (lost?.() || box.querySelector('h2[tabindex], h3[tabindex]') || title())?.focus({preventScroll: true});
  };
}
/** Shows kids in box, in the place of what it shows now. */
export function refill(box, ...kids) {
  const back = inHand(box);
  box.replaceChildren();
  add(box, kids);
  back();
  return box;
}
/** Brings el to look like next by replacing only what differs. A child with the same data-part stays on the page and is brought up to
  * date from the inside, so a field, a selection or a press in another part is left alone. What looks the same is not made again: its
  * buttons look up what they are about when they are pressed. */
export function patch(el, next, lost) {
  const back = inHand(el, lost);
  settle(el, next);
  back();
}
function settle(el, next) {
  if (el.innerHTML === next.innerHTML) return;
  const old = new Map([...el.children].filter(c => c.dataset.part).map(c => [c.dataset.part, c]));
  put(el, [...next.childNodes].map(n => {
    const was = n.dataset?.part && old.get(n.dataset.part);
    if (!was || was.tagName !== n.tagName) return n;
    for (const {name} of [...was.attributes]) if (!n.hasAttribute(name)) was.removeAttribute(name);
    for (const {name, value} of n.attributes) if (was.getAttribute(name) !== value) was.setAttribute(name, value);
    settle(was, n);
    return was;
  }));
}
function put(box, kids) {
  for (const c of [...box.childNodes]) if (!kids.includes(c)) c.remove();
  kids.forEach((k, i) => { if (box.childNodes[i] !== k) box.insertBefore(k, box.childNodes[i] || null); });
}
/** Shows kids in box, one below the other. One that is there already stays as it is. */
export function place(box, kids) {
  const back = inHand(box);
  put(box, kids);
  back();
}
/** What stands in the place of el, should it have been drawn anew. */
export const standIn = el => !el || el.isConnected ? el : nameOf(el) && $(nameOf(el)) || null;
/** A window or an operation is over: the focus goes back to what began it. */
export function backTo(el) {
  const to = standIn(el);
  to?.focus({preventScroll: true});
  if (el !== document.body && document.activeElement !== to && idle()) title()?.focus({preventScroll: true});
}
/** One control that shows a state, such as a tile of the Overview, as it is now. */
export function redrawOne(id, make) {
  const old = document.getElementById(id), had = document.activeElement === old;
  if (!old) return;
  const next = make();
  old.replaceWith(next);
  if (had) next.focus({preventScroll: true});
}

// The focus goes on by itself only while nobody has gone on to something else: it is nowhere, waits on a heading, or is still in one of these.
export const idle = (...els) => document.activeElement.matches('body, h1, h2, h3') || els.some(el => standIn(el)?.contains(document.activeElement));
/** After an answer: on to el. from: what was pressed, or the part it belongs to. */
export const focusOn = (el, ...from) => { if (idle(...from)) el?.focus(); };

export function icon(name, size = 18) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('focusable', 'false');
  s.setAttribute('class', 'ic');
  s.innerHTML = ICONS[name] || '';
  return s;
}
export const str = v => typeof v === 'string' ? v : '';
export const strs = v => Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number.isInteger(n) ? n : lo));
export const isAbs = p => /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(p);
// A drive goes by its letter, as a folder and as a project.
export const driveName = name => /^[A-Z]:$/.test(name) ? tr(`${name[0]} 드라이브`, `Drive ${name[0]}`) : name;
export const baseName = p => driveName(p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p);
export const isLoopback = o => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(o).hostname); } catch { return false; } };
export function normOrigin(v) {
  let s = str(v).trim();
  if (!s) return '';
  if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopback(u.origin))) return u.origin;
  } catch {}
  return '';
}
export const dotPublic = o => /^https:\/\//i.test(o) && !isLoopback(o);
// What ChatGPT connects to: the server address with /mcp.
export const dotMcp = o => `${normOrigin(o)}/mcp`;
export const hostName = p => HOSTS[p.host]?.name || p.host;
export const label = p => p.name.trim() || hostName(p);
export const modeName = v => MODES.find(m => m[0] === v)[1];

let toastTimer = 0;
export function toast(msg) {
  const t = $('#toast');
  t.textContent = '';
  clearTimeout(toastTimer);
  requestAnimationFrame(() => { t.textContent = msg; });
  toastTimer = setTimeout(() => { t.textContent = ''; }, 3600);
}

// body: one string, or several strings shown as separate lines (plain text only).
// Each showing answers only for itself, with the button pressed in it (or Escape), once the dialog has really
// closed. The 'close' event can come late, even after the next showing has opened, so it is only a fallback;
// a new showing first settles an earlier one that is still waiting, with that showing's own answer (Cancel
// when it has none). An answer is never carried over from one showing to another.
let confirmPending = null;
// ack: a sentence the owner has to tick before the confirm button works, for work that would be cut off.
// again: it is asked anew, because what it is about has changed since (change() in core/api.js).
export const againText = () => tr('그 사이 바뀌었습니다. 다시 확인하세요.', 'This has changed meanwhile. Check it once more.');
export function confirmDialog({title, body, ok = tr('확인', 'OK'), danger = false, ack = '', again = false}) {
  const d = $('#confirm');
  const form = d.querySelector('form');
  confirmPending?.();
  $('#confirm-title').textContent = title;
  if (again) body = [againText(), body].flat();
  if (Array.isArray(body)) $('#confirm-body').replaceChildren(...body.filter(Boolean).map(t => h('span', {class: 'confirm-line'}, t)));
  else $('#confirm-body').textContent = body;
  const okBtn = $('#confirm-ok');
  okBtn.textContent = ok;
  okBtn.className = danger ? 'danger-fill' : 'primary';
  $('#confirm-ack')?.remove();
  okBtn.disabled = !!ack;
  const tick = ack && h('input', {type: 'checkbox', id: 'confirm-ack-box', on: {change: () => { okBtn.disabled = !tick.checked; }}});
  if (tick) $('#confirm-body').after(h('label', {class: 'check-row', id: 'confirm-ack', for: 'confirm-ack-box'}, tick, h('span', {}, ack)));
  const back = document.activeElement;
  return new Promise(resolve => {
    let answer = null, done = false;
    // refocus: false when a newer showing settles this one; focus then belongs to the newer one.
    const finish = (refocus = true) => {
      if (done) return;
      done = true;
      if (confirmPending === settle) confirmPending = null;
      form.removeEventListener('submit', onSubmit);
      d.removeEventListener('cancel', onCancel);
      d.removeEventListener('close', onClose);
      resolve(answer === true);
      if (refocus) backTo(back);
    };
    const settle = () => finish(false);
    const closed = () => { if (done) return; if (!d.open) finish(); else setTimeout(closed, 30); };
    const onSubmit = e => { answer = e.submitter?.value === 'ok'; setTimeout(closed); };
    const onCancel = () => { answer = false; setTimeout(closed); };
    const onClose = () => { if (d.open) return; if (answer === null) answer = d.returnValue === 'ok'; finish(); };
    d.returnValue = '';
    form.addEventListener('submit', onSubmit);
    d.addEventListener('cancel', onCancel);
    d.addEventListener('close', onClose);
    confirmPending = settle;
    d.showModal();
    (tick || (danger ? $('#confirm-cancel') : okBtn)).focus();
  });
}

// ---------- copying ----------

// The fallback textarea sits inside an open dialog: a modal dialog makes the rest of the page inert.
function legacyCopy(text) {
  const back = document.activeElement;
  const ta = h('textarea', {class: 'ins-offscreen', readOnly: true, tabindex: '-1', 'aria-hidden': 'true'});
  ta.value = text;
  ($('dialog[open]') || document.body).append(ta);
  let ok = false;
  try { ta.focus({preventScroll: true}); ta.select(); ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  if (back && back.isConnected && typeof back.focus === 'function') back.focus({preventScroll: true});
  return ok;
}
export async function writeClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
  }
  return legacyCopy(text);
}
