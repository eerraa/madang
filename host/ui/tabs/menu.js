// 마당 PC 설정 — what the parts of the Dot tab (dots.js, connect.js, work.js) share: the ⋯ menu and its actions, windows, memos, and
// the window with the Dot instructions.
import {$, backTo, h, icon, idle, normOrigin, toast, tr, writeClipboard} from '../core/dom.js';
import {S, own} from '../core/store.js';
import {api, change, errText, know, reads, refreshStatus} from '../core/api.js';

// What connect.js and work.js need from the tab they are drawn in; dots.js, which imports both, fills it in.
export const dotTab = {
  drawTab: null, drawDot: null, loadDot: null,
  at: null,                  // (data-dot-key) -> the control with it
  openDotHub: null, showConnect: null, forgetDot: null,
};

// An action: {key, text, icon, cls, attrs, off, busy, run}. key is its data-dot-key; off is true, or the reason it cannot be
// done now, which a press says. The same action can be a button in a card and an item behind ⋯.
function press(a) {
  if (a.off) { if (typeof a.off === 'string') toast(a.off); return; }
  a.run();
}
const face = a => [icon(a.icon, 14), a.text];
export const actButton = (a, who = '') => h('button', {type: 'button', class: `sm ${a.cls || ''}`.trim(), 'data-dot-key': a.key, ...a.attrs,
  'aria-disabled': a.off ? 'true' : null, 'aria-busy': a.busy ? 'true' : null, on: {click: () => press(a)}}, face(a), who && h('span', {class: 'sr'}, `, ${who}`));

// One menu at a time, outside the parts that are redrawn, so a poll never takes it away. Its items are made when it opens.
let shown = null;   // {key, el}
const opener = key => document.querySelector(`[data-menu="${CSS.escape(key)}"]`);
export const menuKey = key => `menu:${key}`;
function closeMenu(focus = false) {
  if (!shown) return;
  const {key, el} = shown;
  shown = null;
  el.remove();
  document.removeEventListener('pointerdown', away, true);
  removeEventListener('resize', resized);
  const b = opener(key);
  b?.setAttribute('aria-expanded', 'false');
  if (focus) b?.focus({preventScroll: true});
}
// A press on its own ⋯ is that button's to handle.
const away = e => { if (!shown.el.contains(e.target) && !opener(shown.key)?.contains(e.target)) closeMenu(); };
const resized = () => closeMenu();
function keys(e) {
  const items = [...shown.el.children], i = items.indexOf(document.activeElement);
  const to = {ArrowDown: i + 1, ArrowUp: i - 1 + items.length, Home: 0, End: items.length - 1}[e.key];
  if (to !== undefined) { e.preventDefault(); items[to % items.length].focus(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
  else if (e.key === 'Tab') closeMenu(true);
}
function openMenu(btn, key, name, items) {
  const again = shown?.key === key;
  closeMenu();
  if (again) return;
  const acts = items();
  if (!acts.length) { toast(tr('지금 할 수 있는 동작이 없습니다.', 'There is nothing to do here right now.')); return; }
  const el = h('div', {class: 'dot-menu', id: 'dot-menu', role: 'menu', 'aria-label': name, on: {keydown: keys}}, acts.map(a => h('button', {type: 'button', role: 'menuitem', tabindex: '-1',
    class: a.cls === 'danger' ? 'danger' : null, ...a.attrs, 'aria-disabled': a.off ? 'true' : null, on: {click: () => { closeMenu(true); press(a); }}}, face(a))));
  document.body.append(el);
  const r = btn.getBoundingClientRect(), up = r.bottom + el.offsetHeight + 12 > innerHeight && r.top > el.offsetHeight + 12;
  el.style.left = `${Math.max(8, r.right - el.offsetWidth) + scrollX}px`;
  el.style.top = `${(up ? r.top - el.offsetHeight - 4 : r.bottom + 4) + scrollY}px`;
  shown = {key, el};
  btn.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', away, true);
  addEventListener('resize', resized);
  el.firstElementChild.focus({preventScroll: true});
}
export const menuButton = (key, name, items) => h('button', {type: 'button', class: 'dot-menu-btn', 'data-dot-key': menuKey(key), 'data-menu': key, 'aria-haspopup': 'menu',
  'aria-expanded': String(shown?.key === key), 'aria-label': tr(`${name} 동작 더 보기`, `More actions for ${name}`), on: {click: e => openMenu(e.currentTarget, key, name, items)}},
  h('span', {'aria-hidden': 'true'}, '⋯'));

// What a window shows. It is drawn again as a whole (patch), so that a button that goes from the text to the foot keeps the focus.
export const sheetOf = (id, title, kids, foot) => h('div', {class: 'sheet'},
  h('header', {class: 'sheet-head', 'data-part': 'head'}, h('h2', {id: `${id}-title`, tabindex: '-1'}, title),
    h('button', {type: 'button', class: 'icon', 'data-sheet-close': '', 'aria-label': tr('닫기', 'Close'), on: {click: e => e.currentTarget.closest('dialog').close()}}, icon('x', 20))),
  h('div', {class: 'sheet-body stack', 'data-part': 'body'}, kids), foot && h('footer', {class: 'sheet-foot', 'data-part': 'foot'}, foot));
// A window on the page. `close` runs after it is gone; focus goes back to what opened it.
export function sheet(id, title, kids, {foot = null, close} = {}) {
  const d = h('dialog', {id, class: 'dot-sheet', 'aria-labelledby': `${id}-title`}, sheetOf(id, title, kids, foot));
  const from = document.activeElement;
  d.addEventListener('close', () => {
    d.remove();
    close?.();
    if (idle()) backTo(from);
  }, {once: true});
  document.body.append(d);
  d.showModal();
  d.querySelector(`#${CSS.escape(id)}-title`).focus();
  return d;
}

// ---------- a Dot’s name and memo ----------

export const dotOrigin = () => normOrigin(S.status?.origin);

// What the owner noted about a Dot, such as its account: S.status.dotMemos {label: text}, kept on this PC only and never sent to
// the server. It goes with a Dot that is deleted here. When ChatGPT ends a connection, or all Dots are disconnected at once, it stays, so
// that connecting that name again shows it.
const MEMO_MAX = 60;
export const dotMemo = label => S.status?.dotMemos?.[label] || '';
export const withMemo = label => dotMemo(label) ? `${label} · ${dotMemo(label)}` : label;
/** 'dot-memo' {origin, label, memo, was} -> {memos} saves one; an empty text removes it. was: the memo it is written over. Should another
  * window have saved one meanwhile, nothing is saved, and changed says so in the answer. how: where to say that it did not work
  * (change() in core/api.js); the answer is null then. */
const memos = reads(dotOrigin);
export const saveMemo = (v, how) => change(memos, 'dot-memo', {seen: v, now: () => ({...v, origin: S.status.origin}), body: v,
  apply(r) { know({dotMemos: r.memos}); return true; }, check: async () => await refreshStatus() ? dotMemo(v.label) === v.memo : undefined, ...how});
export const memoInput = (id, value, input) => h('input', {type: 'text', id, value, maxLength: MEMO_MAX, autocomplete: 'off', spellcheck: 'false', 'data-dot-key': id,
  'data-part': id, 'aria-describedby': `${id}-hint`, placeholder: tr('예: 회사 계정', 'e.g. work account'), on: {input: e => input(e.target.value)}});
export const memoHint = id => h('p', {class: 'hint', id: `${id}-hint`}, tr('이 PC에만 저장하고 서버로 보내지 않습니다.', 'Kept on this PC only, never sent to the server.'));

// ---------- Dot instructions ----------

// Copies one bundled instruction text per explicit click, exactly as the Host returns it.
// 'instructions' ({texts: {path: text}}) is read when the dialog first opens, and again only on
// 'Try again' after a failure; the answer is kept for this page. Nothing polls, and nothing here
// touches the draft, the save bar or the open section, so unsaved values stay as they are.
// Openers carry data-open-instructions; each copy button carries data-copy="<path>".
// Every ChatGPT Dot gets the same one fixed text (dot/START.md); whether a Dot takes work comes from its
// Dot workers switch in Dot connections, never from a different copy.
export const INS = {shared: 'dot/START.md', subscribe: 'dot/SUBSCRIBE.md'};
export const SHARED_NAME = tr('Dot 공통 지침', 'Shared Dot instructions');
export let insTexts = null;    // {path: text} after a successful read
export let insErr = '';
let insLoading = null;  // the read in flight, if any
export let insDialog = null;
let insOpener = null;
const insItems = [];

function readInstructions(r) {
  const t = r && typeof r === 'object' ? own(r, 'texts') : null;
  if (!t || typeof t !== 'object') return null;
  const out = {};
  for (const p of Object.values(INS)) { const v = own(t, p); if (typeof v === 'string' && v.trim()) out[p] = v; }
  return Object.keys(out).length ? out : null;
}

export function loadInstructions() {
  if (insLoading) return insLoading;
  insErr = '';
  insLoading = api('instructions', {}).then(r => {
    const t = readInstructions(r);
    if (t) insTexts = t;
    else insErr = tr('받은 지침이 비어 있습니다.', 'The instructions came back empty.');
  }, e => { insErr = errText(e); }).finally(() => { insLoading = null; syncInstructions(); });
  syncInstructions();
  return insLoading;
}

function syncInstructions() {
  if (!insDialog) return;
  const st = $('.ins-status', insDialog);
  const hadFocus = st.contains(document.activeElement);
  if (insTexts) { st.replaceChildren(); delete st.dataset.tone; }
  else if (insLoading) { st.replaceChildren(h('span', {class: 'spin', 'aria-hidden': 'true'}), h('span', {}, tr('지침을 불러오는 중…', 'Loading the instructions…'))); delete st.dataset.tone; }
  else if (insErr) {
    st.dataset.tone = 'bad';
    st.replaceChildren(h('span', {}, tr('지침을 불러오지 못했습니다. ', 'Could not load the instructions. '), insErr),
      h('button', {type: 'button', class: 'sm', 'data-ins-retry': '', on: {click: () => loadInstructions()}}, icon('refresh', 14), tr('다시 시도', 'Try again')));
  }
  st.hidden = !st.childNodes.length;
  for (const it of insItems) {
    const ok = !!insTexts && typeof insTexts[it.path] === 'string';
    it.btn.disabled = !ok;
    it.view.disabled = !ok;
    if (insTexts && !ok) setInsMsg(it, 'bad', tr('이 버전의 앱에는 이 본문이 없습니다.', 'This app version does not include this text.'));
  }
  if (hadFocus && !st.contains(document.activeElement)) {
    const first = insItems.find(it => !it.btn.disabled);
    (first ? first.btn : $('#ins-title', insDialog)).focus();
  }
}

function setInsMsg(it, tone, ...kids) {
  if (tone) it.msg.dataset.tone = tone; else delete it.msg.dataset.tone;
  it.msg.replaceChildren(...kids.flat().filter(Boolean).map(k => k instanceof Node ? k : document.createTextNode(String(k))));
}

function drawCopyBtn(it, done) {
  it.btn.classList.toggle('done', done);
  it.btn.replaceChildren(icon(done ? 'check' : 'copy', 16), h('span', {}, done ? tr('복사했습니다', 'Copied') : it.label), h('span', {class: 'sr'}, `, ${it.context}`));
}

function showInsBox(it, on) {
  if (on) it.box.value = insTexts?.[it.path] ?? '';
  it.box.hidden = !on;
  it.view.setAttribute('aria-expanded', String(on));
}

async function copyItem(it) {
  const text = insTexts?.[it.path];
  if (typeof text !== 'string' || it.busy) return;
  it.busy = true;
  let ok = false;
  try { ok = await writeClipboard(text); } finally { it.busy = false; }
  clearTimeout(it.timer);
  if (ok) { insCopied(it); return; }
  drawCopyBtn(it, false);
  it.failed = true;
  showInsBox(it, true);
  setInsMsg(it, 'bad', h('span', {}, tr('복사가 막혔습니다. 아래 선택된 글을 Ctrl+C로 복사하세요.', 'Copying was blocked. Press Ctrl+C to copy the selected text below.')),
    h('button', {type: 'button', class: 'sm', dataset: {retryCopy: it.path}, on: {click: () => copyItem(it)}}, icon('refresh', 14), tr('다시 시도', 'Try again')));
  it.box.focus();
  it.box.select();
}

function insCopied(it) {
  clearTimeout(it.timer);
  const moveFocus = it.msg.contains(document.activeElement) || it.box === document.activeElement;
  if (it.failed) { it.failed = false; showInsBox(it, false); }
  drawCopyBtn(it, true);
  setInsMsg(it, 'ok', tr('복사했습니다. ', 'Copied. '), it.where);
  if (moveFocus) it.btn.focus();
  it.timer = setTimeout(() => { drawCopyBtn(it, false); if (it.msg.dataset.tone === 'ok') setInsMsg(it, ''); }, 4000);
}

function insItem(path, labelText, where, context) {
  const n = insItems.length;
  const it = {path, label: labelText, where, context, timer: 0, failed: false, busy: false};
  it.btn = h('button', {type: 'button', class: 'primary ins-copy', dataset: {copy: path}, disabled: true, on: {click: () => copyItem(it)}});
  it.box = h('textarea', {class: 'mono ins-box', id: `ins-box-${n}`, readOnly: true, hidden: true, rows: 8, spellcheck: 'false',
    'aria-label': `${context} · ${path}`, dataset: {fallback: path},
    on: {focus: e => e.target.select(),
      copy: e => { const b = e.target; if (b.selectionStart === 0 && b.selectionEnd === b.value.length) setTimeout(() => insCopied(it)); }}});
  it.view = h('button', {type: 'button', class: 'sm quiet', 'aria-expanded': 'false', 'aria-controls': it.box.id, dataset: {view: path}, disabled: true,
    on: {click: () => showInsBox(it, it.box.hidden)}}, tr('보기', 'View'), h('span', {class: 'sr'}, `, ${context}`));
  it.msg = h('p', {class: 'ins-msg', 'aria-live': 'polite', dataset: {msg: path}});
  drawCopyBtn(it, false);
  insItems.push(it);
  return h('div', {class: 'ins-item'},
    h('div', {class: 'ins-actions'}, it.btn, it.view, h('code', {class: 'ins-file'}, path)),
    h('p', {class: 'hint'}, where),
    it.msg, it.box);
}

function insKind(cls, tag, name, facts, ...items) {
  return h('section', {class: `ins-kind ${cls}`, 'aria-labelledby': `ins-${cls}-h`},
    tag ? h('span', {class: 'badge'}, tag) : null,
    h('h3', {id: `ins-${cls}-h`}, name),
    facts.length ? h('ul', {class: 'ins-facts'}, facts.map(([k, v]) => h('li', {}, h('span', {class: 'ins-k'}, k), h('span', {}, v)))) : null,
    items);
}

function buildInstructions() {
  const field = tr('이 Dot의 지침 입력란에 그대로 붙입니다.', "Paste unchanged into this Dot's instructions field.");
  const close = h('button', {type: 'button', class: 'icon', 'data-close-instructions': '', 'aria-label': tr('닫기', 'Close'),
    on: {click: () => insDialog.close()}}, icon('x', 20));
  insDialog = h('dialog', {id: 'instructions', class: 'ins', 'aria-labelledby': 'ins-title', 'aria-describedby': 'ins-lede'},
    h('div', {class: 'ins-sheet'},
      h('header', {class: 'ins-head'},
        h('h2', {id: 'ins-title', tabindex: '-1'}, icon('copy', 20), tr('지침 복사', 'Copy instructions')),
        close),
      h('div', {class: 'ins-body'},
        h('p', {class: 'lede', id: 'ins-lede'}, tr('모든 ChatGPT Dot에 같은 Dot 공통 지침 하나만 넣습니다. Dot이 일을 받는지는 지침이 아니라 Dot 탭의 ‘Dot 사용’ 스위치로 정해집니다. 지침에 나오는 ‘Receive Dot work’가 바로 이 스위치입니다. 복사한 지침은 저절로 바뀌지 않습니다.',
          'Every ChatGPT Dot gets the same one text, the shared Dot instructions. Whether a Dot takes work comes from its ‘Use this Dot’ switch in the Dot tab, not from its instructions. The instructions call that switch ‘Receive Dot work’. Copies never update by themselves.')),
        h('p', {class: 'ins-status', 'aria-live': 'polite', hidden: true}),
        h('div', {class: 'ins-pair'},
          insKind('shared', tr('모든 Dot', 'Every Dot'), SHARED_NAME, [],
            h('p', {}, tr('모든 Dot이 이 본문 하나를 씁니다. ‘Dot 사용’이나 ‘완료 후 확인’를 바꿔도 지침은 그대로 둡니다. 줄바꿈까지 그대로 붙이세요.',
              'Every Dot uses this one text. It stays as it is when you change ‘Use this Dot’ or ‘Check when done’. Paste it with its line breaks.')),
            insItem(INS.shared, tr('공통 지침 복사', 'Copy shared instructions'), field, SHARED_NAME)),
          insKind('sub', tr('처음 한 번', 'Once'), tr('구독 요청', 'Subscription request'), [],
            h('p', {}, tr('지침을 넣은 뒤 그 Dot과의 같은 대화에 메시지로 한 번만 보내세요. 이미 구독 중이면 건너뜁니다. 지침이나 스위치를 바꿔도 구독은 유지됩니다.', 'After the instructions are in, send it once as a message in the same conversation with that Dot. Skip it if already subscribed. Changing the instructions or the switch keeps the subscription.')),
            insItem(INS.subscribe, tr('구독 요청 복사', 'Copy subscription request'), tr('지침 입력란이 아니라 대화의 메시지 입력란에 붙입니다.', 'Paste into the message box of the conversation, not the instructions field.'), tr('구독 요청', 'Subscription request')))))));
  insDialog.addEventListener('close', () => backTo(insOpener));
  document.body.append(insDialog);
}

export function openInstructions(e) {
  if (!insDialog) buildInstructions();
  if (insDialog.open) return;
  insOpener = e?.currentTarget instanceof Element ? e.currentTarget : document.activeElement;
  insDialog.showModal();
  $('#ins-title', insDialog).focus();
  if (!insTexts && !insLoading) loadInstructions();
  else syncInstructions();
}

export function instructionsButton(cls) {
  return h('button', {type: 'button', class: cls, 'data-dot-key': 'instructions', 'data-open-instructions': '', 'aria-haspopup': 'dialog', on: {click: openInstructions}},
    icon('copy', 16), tr('지침 복사…', 'Copy instructions…'));
}
