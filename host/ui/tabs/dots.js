// 마당 PC 설정 — the Dot tab: a card per Dot with the ‘Use this Dot’ switch, the check when a worker is done and its workers; connecting one and deleting its connection.
import {$, ANSWERS, backTo, confirmDialog, dates, dotPublic, en, focusOn, h, icon, normOrigin, patch, plural, released, toast, tr, writeClipboard} from '../core/dom.js';
import {S, page} from '../core/store.js';
import {api, change, reads, underWay} from '../core/api.js';
import {INS, SHARED_NAME, actButton, dotMemo, dotOrigin, dotTab, insErr, insTexts, instructionsButton, loadInstructions, memoHint, memoInput, menuButton, menuKey, openInstructions, saveMemo, sheet} from './menu.js';
import {dotCrew, dw, dwAuto, dwCount, dwEnds, dwLabels, dwNoMatch, dwNote, dwOn, goneCrew, loadDw, maybeLoadDw, opsOwner, tookEnd} from './work.js';
import {connectHere, connecting, connectSteps, nowStep, openConnect} from './connect.js';

// ---------- Dot ----------

// The one place for ChatGPT Dots: the 'Dot' tab of This PC settings. A Dot is an external connection made in
// ChatGPT, not an agent this PC runs: nothing here touches the draft, the save bar or the agent count. Overview
// shows one read-only summary and a way here; Security and devices keeps only the emergency actions.
// Connecting and signing in happen only in ChatGPT; this page never links there.
//
// 'dot-status' ({} -> {origin, locked?, dots: [{label, connections, subscriptions, pending, roleRevision, role?, note?}]}) is read only in
// management while status.dotStatusAvailable === true: once per server when Overview or the Dot tab is
// shown on a visible page, on Refresh, and quietly when the page comes back into view and when the mark in the polled status differs from the mark of the answer on the page: something changed
// since. An answer for another server, or one that
// arrives after the server changed, is dropped. A count that is not a whole number stays unknown, never 0.
//
// Every Dot that was ever allowed under a name has a row until it is deleted, in whatever state ChatGPT has left it. roleRevision (64
// lowercase hex) says which one it is: deleting ('dot-disconnect') and the switch ('dot-role') name it, so another one that has taken the
// name since is left alone. role ('workers' | 'off') is there only with exactly one active connection and nothing pending.
//
// busy: the change that runs, as `role-workers:`, `role-off:`, `look-…:` or `remove:` with the label. note: {label, part, tone, text, box}
// what the last one came to, or a copy.
const dot = {key: '', data: null, err: '', loading: false, quiet: false, tried: false, at: 0, busy: '', note: null};
const ROLE_ANY = ['workers', 'off'];
const ROLE_REV = /^[0-9a-f]{64}$/;
let dotHeadEl = null;            // the Dot tab: its top line, the search and the cards
let dotFindEl = null;
let dotHubEl = null;
let dotSumEl = null;
let memoShown = null;            // brings the open memo window up to date

const dotAvailable = () => S.status?.dotStatusAvailable === true && dotPublic(dotOrigin());
const dotKey = () => `${dotOrigin()}|${dotAvailable()}`;
const dotCount = v => Number.isInteger(v) && v >= 0 ? v : null;
const dotNum = v => v === null ? '?' : String(v);

const answers = reads(dotKey);
const rowOf = label => dot.data?.dots.find(d => d.label === label);

// A new server or availability forgets the old answer.
function dotSync() {
  const k = dotKey();
  if (k !== dot.key) Object.assign(dot, {key: k, data: null, err: '', loading: false, tried: false, at: 0, busy: '', note: null});
}
// After something outside this tab changed every Dot (Disconnect all Dots): read the status again when next shown.
function forgetDot() {
  answers.pass();
  dot.key = '';
  dotSync();
  loadDw({quiet: true});
  if (dotHubEl?.isConnected || dotSumEl?.isConnected) { drawDot(); maybeLoadDot(); }
}

function readDotStatus(r) {
  if (!r || typeof r !== 'object' || typeof r.origin !== 'string' || !Array.isArray(r.dots)) return null;
  const seen = new Set();
  const dots = [];
  for (const d of r.dots.slice(0, 64)) {
    if (!d || typeof d !== 'object' || typeof d.label !== 'string') continue;
    const label = d.label.trim();
    if (!label || label.length > 64 || seen.has(label)) continue;
    seen.add(label);
    const roleRevision = ROLE_REV.test(d.roleRevision) ? d.roleRevision : '', connections = dotCount(d.connections);
    dots.push({label, connections, subscriptions: dotCount(d.subscriptions), pending: dotCount(d.pending), roleRevision,
      role: roleRevision && connections === 1 && ROLE_ANY.includes(d.role) ? d.role : '', dotLook: readLook(d.dotLook), note: ANSWERS.read(d.note)});
  }
  return {origin: r.origin, locked: r.locked === true, mark: typeof r.mark === 'string' ? r.mark : '', dots};
}
// The window follows what is saved on the server it was opened for. A memo that another window has saved over the one being written is
// shown, and the owner chooses: below the buttons, which stay where they are.
function editMemo(label) {
  const origin = S.status.origin, place = {busy: '', note: null}, saved = () => S.status.origin === origin ? dotMemo(label) : was;
  let was = dotMemo(label), text = was;
  const said = h('div', {role: 'alert'});
  const field = memoInput('dot-memo-text', text, v => { text = v; draw(); });
  const save = async () => {
    const sent = text.trim(), r = sent === was ? {} : await saveMemo({origin, label, memo: sent, was}, {at: place, draw});
    if (!r || r.changed) return;
    was = sent;
    toast(sent ? tr('메모를 저장했습니다.', 'Memo saved.') : tr('메모를 지웠습니다.', 'Memo removed.'));
    // What was written on meanwhile stays, for the next save.
    if (text.trim() === sent) d.close();
  };
  const go = h('button', {type: 'submit', class: 'primary', form: 'dot-memo-form'}, tr('저장', 'Save'));
  const news = now => h('div', {class: 'callout', id: 'dot-memo-news'}, icon('alert', 18), h('div', {class: 'stack tight'},
    h('p', {}, tr('쓰는 사이 메모가 바뀌었습니다. 지금 메모: ', 'The memo changed while you were writing. Memo now: '), now ? `“${now}”` : tr('없음', 'None')),
    h('div', {class: 'actions'},
      h('button', {type: 'button', class: 'sm', 'data-dot-key': 'memo-keep', 'data-memo': 'keep', on: {click: () => { if (!place.busy) d.close(); }}}, tr('지금 메모 두기', 'Keep the new memo')),
      h('button', {type: 'button', class: 'sm', 'data-dot-key': 'memo-mine', 'data-memo': 'mine', on: {click: () => { if (!place.busy) { was = saved(); save(); } }}}, tr('내 메모로 바꾸기', 'Replace with mine')))));
  const changed = () => saved() !== was && saved() !== text.trim();
  function draw() {
    // Nothing of the owner's is at stake.
    if (!place.busy && text === was && was !== saved()) field.value = text = was = saved();
    if (changed()) go.setAttribute('aria-disabled', 'true'); else go.removeAttribute('aria-disabled');
    patch(said, h('div', {}, !place.busy && changed() && news(saved()), place.note && h('p', {class: 'ins-msg', 'data-tone': place.note.tone}, place.note.text)), () => field);
  }
  const d = sheet('dot-memo', en ? `Memo for ${label}` : `${label} 메모`,
    h('form', {id: 'dot-memo-form', class: 'con-name', on: {submit: e => { e.preventDefault(); if (!changed()) save(); }}}, h('label', {for: 'dot-memo-text'}, tr('메모', 'Memo')), field, memoHint('dot-memo-text')),
    {close: () => { memoShown = null; }, foot: h('div', {class: 'con-foot'},
      h('div', {class: 'actions end'}, h('button', {type: 'button', on: {click: () => d.close()}}, tr('취소', 'Cancel')), go), said)});
  memoShown = draw;
  field.focus();
}
const memoAct = label => ({key: `memo:${label}`, icon: 'pencil', text: dotMemo(label) ? tr('메모 바꾸기…', 'Change memo…') : tr('메모 넣기…', 'Add memo…'), run: () => editMemo(label)});
const dotUsed = d => d.connections !== 0 || d.subscriptions !== 0 || d.pending !== 0 || !!d.roleRevision;
// A used label that needs the owner: its connection is not in order.
const dotNeeds = d => dotLabelState(d).tone !== 'ok';
// What is on the page may be changed: it was read, and the last read did not fail.
const dotKnown = () => dotAvailable() && !!dot.data && !dot.err;

// Per used label: one connection with one active subscription is the normal state. A Dot that is in order and on may still not
// answer (note: {state, since, waiting}). That is said in its place, never as a fault of the connection.
function dotLabelState(d) {
  const c = d.connections, s = d.subscriptions, p = d.pending;
  if (c === null || s === null || p === null) return {tone: 'unknown', text: tr('확인 불가', 'Unknown'),
    hint: tr('수를 받지 못했습니다. 새로 고침하세요.', 'Counts not reported. Refresh.')};
  if (dot.data.locked) return {tone: 'warn', text: tr('잠김', 'Locked'),
    hint: tr('서버가 잠겨 있어 이 Dot은 일하지 않습니다. ‘보안과 기기’에서 잠금을 풀면 그대로 다시 씁니다.', 'The server is locked, so this Dot does no work. Unlock it under ‘Security and devices’ and the Dot goes on as before.')};
  if (c === 0 && p > 0) return {tone: 'wait', text: tr('로그인 마무리 대기', 'Finishing sign-in'),
    hint: tr('ChatGPT의 로그인 창을 마치세요. 그 창을 닫았으면 삭제하고 다시 연결하세요.', 'Finish the sign-in window in ChatGPT. If you closed it, delete this connection and connect again.')};
  if (c === 0) return {tone: 'bad', text: tr('연결 없음', 'Not connected'),
    hint: tr('연결이 끊겼습니다. 다시 쓰려면 ‘새 연결’을 누르고 ChatGPT에서 연결하세요. 더 쓰지 않으면 삭제하세요.', 'It is disconnected. To use it again, press ‘New connection’ and connect in ChatGPT. If you no longer need it, delete it.')};
  if (s === 0) return {tone: 'warn', text: tr('구독 안 됨', 'Not subscribed'), action: 'subscribe',
    hint: tr('Dot 대화에 구독 요청을 한 번 보내세요. ChatGPT에서 이미 연결을 끊었으면 삭제하세요.', 'Send the subscription request once in the Dot’s chat. If you already disconnected it in ChatGPT, delete it.')};
  if (s > 1) return {tone: 'warn', text: en ? `${s} subscriptions` : `구독 중복 ${s}개`, action: 'subscribe',
    hint: tr('쓸 Dot 대화에 구독 요청을 보내세요. 그 대화만 남습니다.', 'Send the subscription request in the Dot chat you use. Only that chat stays.')};
  if (c > 1) return {tone: 'warn', text: en ? `${c} connections` : `연결 ${c}개`,
    hint: tr('한 이름에 연결이 여럿입니다. 삭제한 뒤 하나만 다시 연결하세요.', 'This name has more than one connection. Delete it, then connect just one again.')};
  if (d.note && d.role !== 'off') return {tone: {back: 'ok', checking: 'wait'}[d.note.state] || 'warn', text: ANSWERS.word(d.note), note: d.note};
  return {tone: 'ok', text: tr('연결 정상', 'Connected')};
}

// One line for the section head and Overview: {tone, text}.
function dotSummaryLine() {
  const o = dotOrigin();
  if (!dotPublic(o)) return {tone: 'warn', text: tr('이 서버에 공개 HTTPS 주소가 없어 Dot이 연결할 수 없습니다.', 'This server has no public HTTPS address, so a Dot cannot connect.')};
  if (!dotAvailable()) return {tone: '', text: S.status?.canReset !== true
    ? tr('Dot 연결과 상태는 서버를 만든 PC에서 봅니다.', 'Dots are connected and seen on the PC that created the server.')
    : tr('ChatGPT에서 연결합니다. 이 PC에서는 연결 상태를 확인할 수 없습니다.', 'Connect in ChatGPT. This PC cannot check the status.')};
  if (dot.loading) return {tone: '', text: tr('연결 상태를 확인하는 중…', 'Checking the status…')};
  // A failed read is never shown as the current state, even with an older answer kept below.
  if (dot.err) return {tone: 'bad', text: tr('연결 상태를 확인하지 못했습니다.', 'Could not check the status.')};
  if (!dot.data) {
    return {tone: '', text: tr('ChatGPT에서 연결합니다. 상태는 새로 고침으로 확인합니다.', 'Connect in ChatGPT. Press Refresh to check the status.')};
  }
  const used = dot.data.dots.filter(dotUsed);
  if (!used.length) return {tone: 'warn', text: tr('연결된 Dot이 없습니다. ChatGPT에서 연결하세요.', 'No Dot is connected. Connect one in ChatGPT.')};
  if (dot.data.locked) return {tone: 'warn', text: tr('서버가 잠겨 있어 Dot이 일하지 않습니다.', 'The server is locked, so no Dot works.')};
  const sum = k => used.some(d => d[k] === null) ? null : used.reduce((n, d) => n + d[k], 0);
  // Dots that do not answer by their word, the others together.
  const needs = used.filter(dotNeeds).map(dotLabelState), issues = needs.filter(s => !s.note).length;
  const words = [...new Set(needs.filter(s => s.note).map(s => s.text))].map(w => `${w} ${needs.filter(s => s.text === w).length}`);
  const counts = en ? `Connections ${dotNum(sum('connections'))} · active subscriptions ${dotNum(sum('subscriptions'))}` : `연결 ${dotNum(sum('connections'))} · 활성 구독 ${dotNum(sum('subscriptions'))}`;
  return needs.length
    ? {tone: 'warn', text: [counts, ...words, issues && (en ? `${issues} to check` : `확인 필요 ${issues}`)].filter(Boolean).join(' · ')}
    : {tone: 'ok', text: `${counts} · ${tr('정상', 'working')}`};
}

// The Dot tab: on the PC that created the server (where status and changes work), and anywhere a Dot can connect.
export const dotsTabShown = () => S.status?.canReset === true || dotPublic(dotOrigin());

export function maybeLoadDot() {
  dotSync();
  if (!dotAvailable() || dot.loading || dot.tried || document.visibilityState !== 'visible') return;
  if (dotShown()) loadDot();
}
const dotShown = () => S.tab === 'home' && dotSumEl?.isConnected || S.tab === 'dots' && dotHubEl?.isConnected;

/** The answer: whether it could be read. */
function loadDot({quiet = false} = {}) {
  dotSync();
  if (!dotAvailable()) return Promise.resolve(true);
  return answers.load(dot, async () => {
    const data = readDotStatus(await api('dot-status', {}));
    if (!data) throw badAnswer();
    if (normOrigin(data.origin) !== dotOrigin()) throw new Error(tr('다른 서버의 상태를 받았습니다. 새로 고침을 눌러 다시 확인하세요.', 'The status came from a different server. Press Refresh to check again.'));
    return data;
  }, drawDot, quiet).then(read => { if (read) memoLeaves(); return read; });
}

// The polled status knows about a change: read the cards again without a spinner. Never during a change or under an open
// menu or dialog other than the connection steps, which someone keeps open while connecting. Any read or change that
// starts meanwhile wins, and a read that fails leaves the page as it is; the next poll tries again.
function dotAuto() {
  const now = S.status?.dotCounts?.mark;
  if (now && dot.data?.mark && dot.data.mark !== now) readQuietly();
}
// Also asked without a mark: when the page comes back into view, as from ChatGPT.
export function readQuietly() {
  if (dotKnown() && !dot.loading && !dot.busy && !S.op && document.visibilityState === 'visible' && dotShown()
    && !$('dialog[open]:not(#dot-connect), #dot-menu')) loadDot({quiet: true});
}

// Status changes from polling or a reload: forget the old server's answer and read the new one once. A memo from another window comes this way too.
export function dotStatusChanged() {
  drawDot();
  maybeLoadDot();
  dotAuto();
}

function drawDot() {
  dotSync();
  drawTab();
  if (dotSumEl?.isConnected) drawDotSum();
  memoShown?.();
  fade();
}

// ---------- changing a Dot ----------

// The switch, the check and deleting all go the same way (change() in core/api.js), one at a time, and say what they came to in the
// Dot's card, or above the cards once it has none. The Host signs each with this PC's owner key; no other PC can make one.
const dotChange = (op, doing, label, how) => change(answers, op, {at: dot, draw: drawDot, key: `${doing}:${label}`, mark: {label}, ...how});
// What runs for this Dot just now.
const doing = label => dot.busy.endsWith(`:${label}`) ? dot.busy.slice(0, -label.length - 1) : '';
const DOING = {'role-workers': tr('켜는 중…', 'Turning on…'), 'role-off': tr('끄는 중…', 'Turning off…'), remove: tr('연결을 삭제하는 중…', 'Deleting the connection…')};
const badAnswer = () => new Error(tr('받은 Dot 상태가 올바르지 않습니다.', 'The Dot status came back invalid.'));
// Its workers go with a Dot that is off or gone: what is left of the list says so, also where it cannot be read again.
const crewEnds = label => ({ends}) => tookEnd(w => w.dot === label, ends?.leads !== false);
const readAgain = (so, went) => async v => {
  const crew = loadDw({quiet: true}), yes = await loadDot({quiet: true}) ? so(v) : undefined;
  if (yes && went && !await crew) went(v);
  return yes;
};
/** part: what belongs to the check stands there. */
function dotSays(label, part = '') {
  const now = doing(label);
  if (now && now.startsWith('look-') === !!part) return h('p', {class: 'ins-msg dot-note', id: 'dot-msg', role: 'status'}, h('span', {class: 'spin', 'aria-hidden': 'true'}), DOING[now] || tr('바꾸는 중…', 'Changing…'));
  return dot.note?.label === label && (dot.note.part || '') === part && noteLine();
}
function noteLine() {
  const {tone, text, box} = dot.note, line = h('p', {class: 'ins-msg dot-note', id: 'dot-msg', role: 'status', 'data-tone': tone}, text);
  if (!box) return line;
  const field = h('textarea', {class: 'mono ins-box', id: 'dot-sub-box', 'data-dot-key': 'sub-box', readOnly: true, rows: 6, spellcheck: 'false',
    'aria-label': tr('구독 요청', 'Subscription request'), on: {focus: e => e.target.select()}});
  field.value = box;
  return [line, field];
}
function say(note) { dot.note = note; drawDot(); }
// What went well has been read after a while.
let fading = null;
function fade() {
  if (dot.note === fading || dot.note?.tone !== 'ok') return;
  const mine = fading = dot.note;
  setTimeout(async () => { await released(); if (dot.note === mine) say(null); }, 12000);
}

// What else ends when a Dot goes off or away. Without the number nothing is made up: the owner can always turn a Dot off.
const alsoEnds = ends => [
  !ends ? tr('이 Dot의 작업자가 있으면 모두 지워지고, 하던 일은 결과 없이 끊깁니다.', 'Any workers of this Dot are deleted, and what they are doing is cut off without a result.')
    : ends.workers > 0 && (en
      ? `Deleted with it: ${plural(ends.workers, 'worker', 'workers')}${ends.busy ? `, ${ends.busy} of them busy. Their work is cut off without a result` : ''}.`
      : `함께 지워지는 것: 작업자 ${ends.workers}명${ends.busy ? `(작업 중 ${ends.busy}명의 일은 결과 없이 끊깁니다)` : ''}.`),
  ends?.leads && tr('이 Dot의 리드가 다른 Dot에 맡긴 일이 있으면 그 작업자도 함께 끝납니다.', 'If a lead of this Dot gave work to other Dots, those workers end too.'),
  ends?.workers !== 0 && tr('되돌릴 수 없으며, Dot 안에서 멈췄는지는 확인할 수 없습니다.', 'This cannot be undone, and whether they stopped inside the Dot cannot be checked.'),
];

// ----- the Use this Dot switch -----

// One switch per Dot with exactly one connection: whether Madang may use that Dot at all, for Dot worker work and direct
// owner mail. On ('workers') or Off ('off'); off keeps the connection and the subscription. Dots call it ‘Receive Dot
// work’ in their installed instructions, the earlier name of this switch.
const SWITCH_NAME = tr('Dot 사용', 'Use this Dot');

// The switch of one Dot, in its card's first line.
function dotSwitch(d) {
  if (!d.role) return null;
  // aria-disabled, never disabled: focus stays on the switch through a save, a failure and the re-read after it.
  return h('span', {class: 'dot-use'}, h('span', {class: 'dot-use-name', 'aria-hidden': 'true'}, SWITCH_NAME),
    h('button', {type: 'button', role: 'switch', class: 'dot-switch', 'aria-checked': String(d.role === 'workers'),
      'aria-label': `${SWITCH_NAME}, ${d.label}`, 'data-dot-key': `role:${d.label}`, 'data-role-switch': d.label,
      'aria-disabled': !dotKnown() || dot.busy || S.op ? 'true' : null, 'aria-busy': doing(d.label).startsWith('role-') ? 'true' : null, on: {click: () => toggleRole(d.label)}},
      h('span', {class: 'dot-switch-track', 'aria-hidden': 'true'}, h('span', {class: 'dot-switch-thumb'}))));
}
// 'dot-role' {origin, label, role, roleRevision} -> {origin, label, role, roleRevision}, for the revision that was shown.
async function toggleRole(label) {
  const now = () => {
    const d = dotKnown() && rowOf(label);
    return d?.role ? {origin: dot.data.origin, role: d.role, roleRevision: d.roleRevision, ends: d.role === 'workers' ? dwEnds(label) : null} : undefined;
  };
  const seen = now();
  if (!seen || dot.busy || underWay()) return;
  const off = seen.role === 'workers', to = off ? 'off' : 'workers', went = off && crewEnds(label);
  if (!off) {
    const may = await instructed(label);
    if (may !== true) return may && say({label, tone: 'bad', text: may});
  }
  return dotChange('dot-role', `role-${to}`, label, {seen, now,
    ...(off && {fresh: () => loadDw({quiet: true}), ask: ({ends}, again) => confirmDialog({again, danger: true,
      title: en ? `Turn off ${label}?` : `${label} 사용을 끌까요?`,
      body: [en ? `${label} no longer starts workers. It can only subscribe.` : `${label}은(는) 작업자를 더 부르지 않습니다. 구독만 됩니다.`,
        ...alsoEnds(ends), tr('연결과 구독은 그대로입니다.', 'The connection and subscription stay.')],
      ok: en ? `Turn off ${label}` : `${label} 사용 끄기`})}),
    body: ({origin, roleRevision}) => ({origin, label, role: to, roleRevision}),
    apply(r, v) {
      if (r.label !== label || r.role !== to || !ROLE_REV.test(r.roleRevision)) throw badAnswer();
      const d = rowOf(label);
      if (d) Object.assign(d, {role: to, roleRevision: r.roleRevision});
      if (off) went(v);
    },
    check: readAgain(() => rowOf(label)?.role === to, went),
    done: () => off ? (en ? `${label} is off: it starts no worker. Its connection and subscription stay.` : `${label} 사용을 껐습니다. 작업자를 부르지 않습니다. 연결과 구독은 그대로입니다.`)
      : (en ? `${label} is on: its workers can be used.` : `${label} 사용을 켰습니다. 작업자를 쓸 수 있습니다.`)});
}

function roleBadge(d) {
  if (!d.role) return null;
  const on = d.role === 'workers';
  return h('span', {class: `badge dot-role-badge ${on ? 'set' : 'need'}`, 'data-role-badge': d.role},
    en ? `Dot turned ${on ? 'on' : 'off'}` : `Dot 사용 ${on ? '켜짐' : '꺼짐'}`);
}

// ---------- the instructions, before a Dot is turned on ----------

// A Dot starts its workers itself, and its instructions in ChatGPT have to allow it: the first time it is turned on, the page
// shows the text and asks once.
// The Dots whose owner said the text is in ChatGPT, in this browser. Forgotten, it only asks once more.
const pasteKey = label => `madang-dot-instructions:${normOrigin(dot.data.origin)}|${label}`;
function pasted(label, done) {
  try { if (done) localStorage.setItem(pasteKey(label), '1'); return localStorage.getItem(pasteKey(label)) === '1'; } catch { return false; }
}
// Resolves to true when the owner says the text is in ChatGPT.
function useStep(label, text) {
  const box = h('textarea', {class: 'mono ins-box', id: 'use-step-text', readOnly: true, rows: 12, spellcheck: 'false', 'aria-label': SHARED_NAME});
  box.value = text;
  const msg = h('p', {class: 'ins-msg', id: 'use-step-msg', role: 'status'});
  const copy = h('button', {type: 'button', class: 'sm', id: 'use-step-copy', autofocus: '', on: {click: async () => {
    const ok = await writeClipboard(text);
    msg.dataset.tone = ok ? 'ok' : 'bad';
    msg.textContent = ok ? tr('복사했습니다. 이 Dot의 지침 입력란에 붙이세요.', 'Copied. Paste it into this Dot’s instructions field.')
      : tr('복사가 막혔습니다. 선택된 글을 Ctrl+C로 복사하세요.', 'Copying was blocked. Press Ctrl+C to copy the selected text.');
    if (!ok) { box.focus(); box.select(); }
  }}}, icon('copy', 16), tr('지침 복사', 'Copy instructions'));
  const d = h('dialog', {id: 'use-step', 'aria-labelledby': 'use-step-title', 'aria-describedby': 'use-step-what'},
    h('form', {method: 'dialog', class: 'sheet'},
      h('header', {class: 'sheet-head'}, h('h2', {id: 'use-step-title'}, en ? `First replace the instructions of ${label} in ChatGPT` : `먼저 ChatGPT에서 ${label}의 지침을 바꾸세요`)),
      h('div', {class: 'sheet-body stack tight'},
        h('p', {id: 'use-step-what'}, tr('이 글에는 Dot이 작업자를 직접 불러도 된다는 허락이 들어 있습니다. 지침 입력란의 글을 모두 지우고 이 글을 붙이세요.',
          'This text gives the Dot your permission to start workers itself. Clear the instructions field and paste this text.')),
        box, h('div', {class: 'actions'}, copy), msg,
        h('p', {class: 'field'}, tr('ChatGPT에 붙여 넣었나요?', 'Have you pasted it into ChatGPT?'))),
      h('footer', {class: 'sheet-foot'},
        h('button', {type: 'submit', value: 'cancel', id: 'use-step-cancel', class: 'quiet'}, tr('취소', 'Cancel')),
        h('button', {type: 'submit', value: 'ok', id: 'use-step-ok', class: 'primary'}, tr('네, 켜기', 'Yes, turn it on')))));
  const from = document.activeElement;
  document.body.append(d);
  return new Promise(resolve => {
    d.addEventListener('close', () => { d.remove(); backTo(from); resolve(d.returnValue === 'ok'); }, {once: true});
    d.showModal();
  });
}
// true when the Dot may start workers itself: the owner says so now or has in this browser before. false when the owner went
// back or another server came up meanwhile, else what went wrong.
async function instructed(label) {
  if (pasted(label)) return true;
  const key = dot.key;
  if (!insTexts) await loadInstructions();
  const text = insTexts?.[INS.shared];
  if (dot.key !== key || $('dialog[open]')) return false;
  if (!text) return tr('지침을 불러오지 못해 바꾸지 않았습니다. ', 'Nothing changed: the instructions could not be loaded. ') + insErr;
  if (!await useStep(label, text) || dot.key !== key) return false;
  pasted(label, true);
  return true;
}

// ---------- a worker that is done ----------

// Per connected Dot: who looks at a worker's result before it counts: dotLook on its row. Choosing sends 'dot-look' {origin, dot, look}
// -> {ok, dot, look} | {ok: false, error}. Each choice says what it does before it is pressed: they differ in time and in what the
// owner gets.
const DOT_LOOKS = {
  new: {name: tr('확인 작업자가 확인', 'Another worker checks it'),
    what: tr('끝나면 마당이 확인 작업자를 불러 결과를 확인하고 고치게 합니다. 시간과 사용량이 두세 배 듭니다.', 'When it is done, Madang calls a worker that checks the result and fixes it. It takes two to three times the time and usage.'),
    done: tr('확인을 켰습니다. 이제부터 끝난 일은 확인 작업자가 확인하고 고칩니다.', 'The check is on. From now on another worker checks what is done and fixes it.')},
  until: {name: tr('고칠 것이 없을 때까지 확인', 'Check until nothing is left to fix'),
    what: tr('고친 것이 있으면 다른 확인 작업자가 또 봅니다. 많아야 다섯 번이며, 그만큼 시간과 사용량이 늘어납니다.', 'If the check fixed something, another worker checks it again: five times at most, each adding time and usage.'),
    done: tr('확인을 켰습니다. 이제부터 끝난 일은 고칠 것이 없을 때까지 확인 작업자가 차례로 봅니다.', 'The check is on. From now on workers check what is done, one after the other, until one finds nothing to fix.')},
  again: {name: tr('같은 작업자가 다시 확인', 'The same worker looks again'),
    what: tr('확인 작업자를 부르지 않고, 첫 결과를 하던 작업자에게 한 번 돌려보냅니다. 시간과 사용량이 절반쯤 더 듭니다.', 'No other worker is called: the first result goes back to its worker once. It takes about half as much time and usage again.'),
    done: tr('바꿨습니다. 이제부터 첫 결과는 하던 작업자에게 한 번 돌아갑니다.', 'Changed. From now on the first result goes back to its worker once.')},
  off: {name: tr('확인 끄기', 'No check'),
    what: tr('작업자의 첫 결과를 그대로 받습니다. 가장 빠릅니다.', 'You get the first result of a worker as it is. This is the fastest.'),
    done: tr('확인을 껐습니다. 이제부터 첫 결과를 그대로 받습니다.', 'The check is off. From now on you get the first result as it is.')},
};
const readLook = v => typeof v === 'string' && Object.hasOwn(DOT_LOOKS, v) ? v : null;
function dotLookSection(d) {
  if (!d.connections || d.role === 'off') return null;
  const id = `dot-look-${d.label}`, off = !dotKnown() || dot.busy || S.op;
  return h('div', {class: 'dot-part dot-look', role: 'group', 'aria-labelledby': id, 'data-part': 'look', 'data-look': d.dotLook},
    h('p', {class: 'dot-part-name', id}, tr('완료 후 확인', 'Check when done'), h('span', {class: 'sr'}, `, ${d.label}`)),
    h('p', {class: 'hint'}, tr('마당으로 맡긴 일을 이 Dot의 작업자가 끝냈을 때, 결과를 누가 다시 볼지 정합니다. 바꾸면 그 뒤에 끝나는 일부터 적용됩니다.',
      'When a worker of this Dot finishes work you gave through Madang: who looks at the result again. A change applies to work that finishes after it.')),
    h('div', {class: 'dot-look-opts'}, Object.entries(DOT_LOOKS).map(([k, t]) => h('button', {type: 'button', class: 'dot-look-opt', 'data-dot-key': `look-${k}:${d.label}`, 'data-look-set': k,
      'aria-pressed': String(d.dotLook === k), 'aria-disabled': off ? 'true' : null, 'aria-busy': doing(d.label) === `look-${k}` ? 'true' : null, on: {click: () => chooseLook(d.label, k)}},
      h('span', {class: 'dot-opt-name'}, t.name, d.dotLook === k && h('span', {class: 'dot-opt-now', 'aria-hidden': 'true'}, tr(' · 지금 설정', ' · current'))), h('span', {class: 'dot-opt-what'}, t.what)))),
    h('p', {class: 'hint'}, tr('읽기만 하는 일과 아무것도 바꾸지 않았다고 보고한 일은 다시 확인하지 않고 바로 받습니다.',
      'Work that only reads, or whose worker reports that it changed nothing, is not checked again: you get it at once.')),
    dotSays(d.label, 'look'));
}
function chooseLook(label, to) {
  const now = () => { const d = dotKnown() && rowOf(label); return d?.dotLook ? {origin: dot.data.origin, look: d.dotLook} : undefined; }, seen = now();
  if (!seen || seen.look === to) return;
  return dotChange('dot-look', `look-${to}`, label, {mark: {label, part: 'look'}, seen, now,
    body: ({origin}) => ({origin, dot: label, look: to}),
    apply(r) {
      if (r.dot !== label || r.look !== to) throw badAnswer();
      const d = rowOf(label);
      if (d) d.dotLook = to;
    },
    check: readAgain(() => rowOf(label)?.dotLook === to),
    done: () => DOT_LOOKS[to].done});
}

// ---------- deleting a connection ----------

// Whatever state a Dot is in, its card can delete it: behind ⋯ while nothing is wrong, and beside what is said about it otherwise.
const orderly = d => { const s = dotLabelState(d); return s.tone === 'ok' || s.note?.state === 'checking'; };
const removeAct = label => ({key: `remove:${label}`, text: tr('연결 삭제…', 'Delete connection…'), icon: 'trash', cls: 'danger', attrs: {'data-dot-remove': label},
  off: !dotKnown() || !!dot.busy || !!S.op, busy: doing(label) === 'remove', run: () => removeDot(label)});
// 'dot-disconnect' {origin, label, roleRevision} -> {origin, label, disconnected}, for the revision that was shown. What it says fits the
// state that Dot is in.
async function removeDot(label) {
  const now = () => {
    const d = dotKnown() && rowOf(label);
    return d?.roleRevision ? {origin: dot.data.origin, roleRevision: d.roleRevision, state: dot.data.locked || d.connections ? 'connected' : d.pending ? 'pending' : 'gone', ends: dwEnds(label), memo: dotMemo(label)} : undefined;
  };
  const seen = now(), went = crewEnds(label);
  if (!seen) return;
  let sent = null;
  const r = await dotChange('dot-disconnect', 'remove', label, {seen, now, fresh: () => loadDw({quiet: true}),
    ask: ({state, ends, memo}, again) => confirmDialog({again, danger: true,
      title: en ? `Delete the connection of ${label}?` : `${label} 연결을 삭제할까요?`,
      body: [memo && (en ? `Memo: ${memo}` : `메모: ${memo}`),
        {connected: tr('ChatGPT의 이 Dot은 더 이상 이 서버에 들어오지 못합니다. 구독과 대기 중인 전달도 끝납니다.', 'This Dot in ChatGPT can no longer reach this server. Its subscription and pending deliveries end.'),
          pending: tr('끝나지 않은 로그인을 취소합니다.', 'The sign-in that is not finished is canceled.'),
          gone: tr('이미 끊긴 연결입니다. 여기에 남은 기록을 지웁니다.', 'It is disconnected already. What is left of it here is removed.')}[state],
        ...alsoEnds(ends), memo && tr('메모도 함께 지워집니다.', 'Its memo is deleted too.'),
        tr('다른 Dot은 그대로입니다. 이 이름은 ‘새 연결’에서 바로 다시 쓸 수 있습니다.', 'Other Dots stay as they are. This name is free for ‘New connection’ right away.')],
      ok: tr('연결 삭제', 'Delete connection')}),
    body(v) { sent = {origin: S.status.origin, label, roleRevision: v.roleRevision, was: v.memo}; return {origin: v.origin, label, roleRevision: v.roleRevision}; },
    apply(r, v) {
      if (r.label !== label) throw badAnswer();
      dot.data = {...dot.data, dots: dot.data.dots.filter(d => d.label !== label)};
      went(v);
    },
    check: readAgain(v => rowOf(label)?.roleRevision !== v.roleRevision, went),
    done: () => en ? `Deleted the connection of ${label}. To use this name again, press ‘New connection’.` : `${label} 연결을 삭제했습니다. 이 이름을 다시 쓰려면 ‘새 연결’을 누르세요.`});
  if (!sent?.was || !r && !dot.note?.unsure) return;
  leaving = sent;
  memoLeaves();
}
// The memo of a Dot goes with it, once it is certain that the Dot is gone, which the next read may be the first to tell. Only the memo
// that was shown goes: one written since stays, and so does that of a name that has been connected again.
let leaving = null;   // {origin, label, roleRevision, was}
async function memoLeaves() {
  if (!leaving || !dotKnown() || rowOf(leaving.label)?.roleRevision === leaving.roleRevision) return;
  const {label, was, origin} = leaving;
  leaving = null;
  if (rowOf(label)) return;
  const r = await saveMemo({origin, label, memo: '', was});
  if ((!r || r.changed) && dot.note?.label === label) say({...dot.note, tone: 'warn', text: `${dot.note.text} ${tr('메모는 남아 있습니다.', 'Its memo is still there.')}`});
}

// The one refresh. In the Dot tab it reads the connections and the workers together.
function dotRefreshBtn(cls) {
  // Never disabled while reading, so focus stays on it; loadDot ignores a press during a read.
  const workers = S.tab === 'dots' && dwOn();
  return h('button', {type: 'button', class: cls, 'data-dot-key': 'refresh', 'data-dot-refresh': '',
    'aria-busy': spins(dot) || workers && spins(dw) ? 'true' : null, on: {click: () => { if (!spins(dot)) loadDot(); if (workers && !spins(dw)) loadDw(); }}}, icon('refresh', 14), tr('새로 고침', 'Refresh'));
}
const spins = x => x.loading && !x.quiet;

// When what is on the page was read: the older of the two reads, and either one that failed.
function dotStatusText() {
  if (spins(dot) || dwOn() && spins(dw)) return [h('span', {class: 'spin', 'aria-hidden': 'true'}), ' ', tr('확인하는 중…', 'Checking…')];
  const bad = [dot.err && tr('연결을 확인하지 못했습니다. ', 'Could not check the connections. ') + dot.err, dwOn() && dw.err && tr('작업자를 읽지 못했습니다. ', 'Could not read the workers. ') + dw.err].filter(Boolean);
  if (bad.length) return bad.join(' ');
  // The polled status with the same mark says that the connections are still as shown.
  const counts = S.status?.dotCounts, same = counts?.mark && counts.mark === dot.data?.mark ? Date.parse(counts.checkedAt) || 0 : 0;
  const at = dates.clock(Math.min(...[Math.max(dot.at, same), dwOn() && dw.at].filter(Boolean)));
  return dot.at || dw.at ? (en ? `Checked at ${at}` : `${at} 확인`) + (dw.missed ? tr(' · 자동 확인에 실패해 곧 다시 확인합니다', ' · an automatic check failed; checking again shortly') : '') : null;
}

// The window with the instructions, named after both texts in it.
const TEXTS = tr('지침과 문구', 'Instructions and texts');
const textsButton = (key, before) => h('button', {type: 'button', class: 'sm', 'data-dot-key': key, 'data-open-instructions': '', 'aria-haspopup': 'dialog', on: {click: e => {
  before?.();
  openInstructions(e);
  const d = $('#instructions'), title = $('#ins-title', d).lastChild, was = title.textContent;
  title.textContent = TEXTS;
  d.addEventListener('close', () => { title.textContent = was; }, {once: true});
}}}, icon('copy', 14), TEXTS);

// From another tab or another program, as if its button had been pressed: there the focus is after it.
export function showConnect(name) {
  openDotHub();
  $('[data-dot-connect]')?.focus();
  openConnect(name);
}

// ---------- one card per Dot ----------

// The Dots with a card: those in use, and any other one that still has something running. Those that are on come first.
function cardRows() {
  const used = (dot.data?.dots || []).filter(dotUsed);
  const rest = dwLabels().filter(l => !used.some(d => d.label === l)).map(l => rowOf(l) || {label: l, connections: null, subscriptions: null, pending: null, role: '', unread: true});
  const rank = d => d.role === 'workers' ? 0 : d.role === 'off' ? 2 : 1;
  return [...used, ...rest].sort((a, b) => rank(a) - rank(b));
}
function dotCard(d) {
  const s = dotLabelState(d), ok = s.tone === 'ok', off = d.role === 'off', label = d.label;
  const word = d.unread && dot.loading ? tr('확인하는 중…', 'Checking…') : !ok || s.note ? s.text : off ? tr('꺼짐', 'Off') : tr('정상', 'OK');
  const counts = en
    ? `Connections ${dotNum(d.connections)} · subscriptions ${dotNum(d.subscriptions)}${d.pending !== 0 ? ` · waiting ${dotNum(d.pending)}` : ''}`
    : `연결 ${dotNum(d.connections)} · 구독 ${dotNum(d.subscriptions)}${d.pending !== 0 ? ` · 대기 ${dotNum(d.pending)}` : ''}`;
  return h('li', {class: 'dot-card', 'data-part': `dot:${label}`, 'data-label': label, 'data-state': s.tone, 'data-role': d.role || null},
    h('div', {class: 'dot-card-head'},
      h('h3', {class: 'dot-label'}, label),
      dotMemo(label) && h('span', {class: 'dot-memo'}, dotMemo(label)),
      h('span', {class: 'dot-word', 'data-tone': ok && off ? 'off' : s.tone}, word),
      !ok && !s.note && !d.unread && h('span', {class: 'dot-counts'}, counts),
      dotSwitch(d), menuButton(`dot:${label}`, label, () => dotActs(label))),
    (ok || s.note) && !off && dotAnswers(d, s.note, counts),
    !d.unread && s.hint && h('div', {class: 'dot-fix'}, h('p', {class: 'hint dot-hint'}, s.hint),
      !dot.err && s.action === 'subscribe' && subscribeButton(label), d.roleRevision && !orderly(d) && actButton(removeAct(label), label)),
    dotSays(label), dotLookSection(d), dotCrew(label, off));
}
// Whether the Dot answers. The place is kept at its largest, with the longest texts under it unseen: this changes by itself, and
// nothing below may move while someone is about to press it.
function dotAnswers(d, note, counts) {
  const link = (a, shown) => [' ', h('button', {type: 'button', class: 'linkish', ...(shown && {'data-dot-key': a.key, ...a.attrs, 'aria-disabled': a.off ? 'true' : null, on: {click: () => { if (!a.off) a.run(); }}})}, a.text)];
  const says = (n, shown) => h('p', {class: 'hint', ...(shown ? {role: 'status', 'data-part': 'says'} : {'aria-hidden': 'true'})},
    h('span', {class: 'dot-since'}, `${ANSWERS.since(n)} · ${n.state === 'unreachable' ? counts : tr('연결은 정상', 'connected')}`), ANSWERS.advice(n),
    n.state === 'unreachable' && !dot.err && link({key: `sub:${d.label}`, text: COPY_SUB, attrs: {'data-dot-sub': d.label}, run: () => copySubscribe(d.label)}, shown),
    ['silent', 'unreachable'].includes(n.state) && link(removeAct(d.label), shown));
  return h('div', {class: 'dot-answers', 'data-part': 'answers', 'data-answers': note?.state || null},
    note ? says(note, true) : h('p', {class: 'hint', role: 'status', 'data-part': 'says'}, `${counts}. `,
      tr('이 Dot이 답을 멈추면 언제부터인지와 할 일을 여기에 알립니다.', 'If this Dot stops answering, it says here since when and what to do.')),
    ['silent', 'unreachable'].map(state => says({state, since: new Date(2025, 11, 28, 22, 58), waiting: 99}, false)));
}
// Behind a Dot's ⋯.
const dotActs = label => { const d = rowOf(label); return [memoAct(label), d?.roleRevision && orderly(d) && removeAct(label)].filter(Boolean); };

const COPY_SUB = tr('구독 요청 복사', 'Copy subscription request');
const subscribeButton = label => h('button', {type: 'button', class: 'sm primary', 'data-dot-key': `sub:${label}`, 'data-dot-sub': label, on: {click: () => copySubscribe(label)}},
  icon('copy', 14), COPY_SUB, h('span', {class: 'sr'}, `, ${label}`));
// The bundled SUBSCRIBE.md text, exactly as the dialog copies it. Read once, the first time it is needed.
async function copySubscribe(label) {
  if (!insTexts) await loadInstructions();
  const text = insTexts?.[INS.subscribe];
  if (typeof text !== 'string') say({label, tone: 'bad', text: tr('구독 요청 글을 불러오지 못했습니다. ', 'Could not load the subscription request. ') + (insErr || '')});
  else if (await writeClipboard(text)) say({label, tone: 'ok', text: tr('구독 요청을 복사했습니다. 그 Dot과의 대화 메시지 입력란에 붙여 한 번만 보내세요.', 'Copied the subscription request. Paste it into the message box of that Dot’s chat and send it once.')});
  else {
    say({label, tone: 'bad', text: tr('복사가 막혔습니다. 아래 선택된 글을 Ctrl+C로 복사하세요.', 'Copying was blocked. Press Ctrl+C to copy the selected text below.'), box: text});
    focusOn($('#dot-sub-box'), at(`sub:${label}`));
  }
}

// ---------- the page ----------

// The steps lie on the page while no Dot is connected; behind ‘+ New connection’ otherwise.
const guideOpen = () => !dotAvailable() || !!dot.data && !dot.err && !cardRows().length;
function buildHead() {
  const open = dotPublic(dotOrigin());
  return [
    h('h2', {class: 'sr', id: 'dot-hub-title', tabindex: '-1'}, tr('Dot 연결과 작업자', 'Dots and their workers')),
    dotAvailable() && h('p', {class: 'hint dot-status', id: 'dot-status', role: 'status', 'data-tone': dot.err || dwOn() && dw.err ? 'bad' : null}, dotStatusText()),
    dotAvailable() && dotRefreshBtn('sm quiet'),
    open && h('div', {class: 'dot-head-act'},
      !connectHere(guideOpen()) && h('button', {type: 'button', class: 'sm', 'data-dot-key': 'connect', 'data-dot-connect': '', 'aria-haspopup': 'dialog', on: {click: () => openConnect()}}, icon('plus', 14), tr('새 연결', 'New connection')),
      textsButton('texts'))];
}
function buildHub() {
  if (!dotPublic(dotOrigin())) return [h('p', {class: 'callout', id: 'dot-local'}, icon('alert', 18), h('span', {},
    tr('이 PC 전용 서버는 이 PC의 브라우저에서만 열립니다. Dot을 쓰려면 ‘연결과 시작 → 서버 옮기기’에서 Cloudflare 서버를 만드세요.', 'A this-PC-only server opens only in a browser on this PC. To use a Dot, create a Cloudflare server in ‘Connection and startup → Move servers’.'),
    h('span', {class: 'dot-step-act'}, h('button', {type: 'button', class: 'sm', 'data-dot-key': 'server',
      on: {click: () => page.openRequested('server')}}, tr('연결과 시작 열기', 'Open Connection and startup'), icon('chevron', 14)))))];
  const rows = cardRows(), labels = rows.map(d => d.label), none = guideOpen(), guide = connectHere(none);
  return [
    !dotAvailable() && h('p', {class: 'hint', id: 'dot-unavailable'}, dotSummaryLine().text),
    // After a failed refresh the older answer stays visible only under this note, never as the current state.
    dot.err && dot.data && h('p', {class: 'hint', id: 'dot-stale', 'data-tone': 'warn'},
      en ? `Earlier result from ${dates.clock(dot.at)}. It may be out of date.` : `${dates.clock(dot.at)}에 확인한 이전 결과입니다. 지금과 다를 수 있습니다.`),
    dot.note && !labels.includes(dot.note.label) && noteLine(), dwNote(labels), dwNoMatch(),
    dotAvailable() && none && !connecting() && h('p', {class: 'callout', id: 'dot-none'}, icon('alert', 18), h('span', {},
      h('strong', {}, tr('아직 연결된 Dot이 없습니다. ', 'No Dot is connected yet. ')), tr('‘새 연결’을 누르고 순서대로 하세요.', 'Press ‘New connection’ and follow the steps.'))),
    guide && h('div', {class: 'con', id: 'dot-connect', 'data-part': 'guide'}, connectSteps()),
    rows.length > 0 && dotAvailable() && h('p', {class: 'hint', id: 'dot-left'}, tr('ChatGPT에서 이미 끊은 Dot도 여기에는 정상으로 보일 수 있습니다. 그때는 그 Dot의 ⋯ → ‘연결 삭제’를 누르세요.',
      'A Dot you already disconnected in ChatGPT may still look fine here. Then press its ⋯ → ‘Delete connection’.')),
    rows.length > 0 && h('ul', {class: `dot-cards${dot.err ? ' stale' : ''}`, id: 'dot-labels', 'data-part': 'cards'}, rows.map(dotCard)),
    dotAvailable() && opsOwner() && !dwOn() && // The server did not answer yet.
      h('p', {class: 'hint', id: 'dw-wait', role: 'status'}, tr('서버에서 Dot 작업자를 확인하는 중입니다. 곧 다시 확인합니다.', 'Asking the server about Dot workers. Checking again shortly.')),
    goneCrew(rows.filter(d => d.role !== 'off').map(d => d.label))];
}
// Search, only once there is much to look through. It is no part of what is redrawn, so typing in it is never cut short.
const FIND_FROM = 20;
function findBox() {
  return h('div', {class: 'dot-find', role: 'search', hidden: true}, h('label', {class: 'sr', for: 'dw-q'}, tr('작업자 찾기', 'Find workers')),
    h('input', {type: 'text', id: 'dw-q', value: dw.q, maxlength: 200, autocomplete: 'off', spellcheck: 'false', placeholder: tr('작업자 찾기: 별칭, 방, ID, 경로', 'Find workers: alias, room, ID, path'),
      on: {input: e => { dw.q = e.target.value; drawTab(); }}}));
}

// The whole tab, from what was read last. Only what differs is replaced.
const at = key => $(`#dots-panel [data-dot-key="${CSS.escape(key)}"]`);
function fillTab() {
  const had = document.activeElement, steps = !!had?.closest('#dot-hub #dot-connect'), label = had?.closest('#dot-hub [data-label]')?.dataset.label;
  // A control that is gone leaves the focus near it: on the step that is next, or on the ⋯ of its card.
  const lost = () => steps && nowStep(dotHubEl) || at(menuKey(`dot:${label}`)) || at('refresh') || $('#dot-hub-title');
  patch(dotHeadEl, h('div', {}, buildHead()), lost);
  patch(dotHubEl, h('div', {}, buildHub()), lost);
  dotFindEl.hidden = !dw.q && dwCount() <= FIND_FROM;
}
function drawTab() { if (dotHubEl?.isConnected) fillTab(); }

// Overview: one line, each used label's state as read-only badges, Refresh, the instructions dialog and the way
// to the Dot tab. Nothing here changes a Dot: the switch and deleting are only in the Dot tab.
function buildDotSum() {
  const line = dotSummaryLine();
  const labels = dotAvailable() && dot.data && !dot.err ? dot.data.dots.filter(dotUsed) : [];
  return [
    h('span', {class: 'dot-ic'}, icon('plug', 22)),
    h('div', {class: 'console-text'},
      h('strong', {id: 'dot-sum-title'}, tr('Dot 연결', 'Dot connections'), h('span', {class: 'badge dot-ext'}, 'ChatGPT')),
      h('span', {class: 'hint dot-line', id: 'dot-sum-line', role: 'status', 'data-tone': line.tone || null}, line.text,
        dotAvailable() && dot.err ? [' ', dot.err] : null),
      labels.length > 0 && h('ul', {class: 'dot-rows', id: 'dot-rows'}, labels.map(d => {
        const s = dotLabelState(d);
        return h('li', {'data-label': d.label, 'data-state': s.tone},
          h('span', {class: 'dot-row-head'},
            h('span', {class: `badge dot-state ${s.tone}`, 'data-dot-chip': ''}, `${d.label} · ${s.text}`),
            dotMemo(d.label) && h('span', {class: 'dot-memo'}, dotMemo(d.label)),
            s.note ? h('span', {class: 'hint dot-row-since', title: `${ANSWERS.since(s.note)}. ${ANSWERS.advice(s.note)}`.trim()}, ANSWERS.since(s.note)) : roleBadge(d)));
      }))),
    h('div', {class: 'dot-sum-act'},
      dotAvailable() && dotRefreshBtn('sm quiet'),
      dotPublic(dotOrigin()) && instructionsButton('sm'),
      dotsTabShown() && h('button', {type: 'button', class: 'sm primary', id: 'dot-open', 'data-dot-key': 'open', on: {click: openDotHub}},
        tr('Dot 탭 열기', 'Open the Dot tab'), icon('chevron', 14))),
  ];
}
const drawDotSum = () => patch(dotSumEl, h('div', {}, buildDotSum()));

export function dotSummary() {
  dotSync();
  dotSumEl = h('section', {class: 'dot-sum', id: 'dot-sum', 'aria-labelledby': 'dot-sum-title'});
  drawDotSum();
  queueMicrotask(() => { maybeLoadDot(); dotAuto(); });
  return dotSumEl;
}

const scrollUnderBar = el => scrollTo({top: Math.max(0, el.getBoundingClientRect().top + scrollY - ($('#manage > .bar')?.getBoundingClientRect().bottom || 0) - 12),
  behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
// From Overview, This PC agents or Security and devices: open the Dot tab and move focus to its top.
export function openDotHub() {
  if (S.mode !== 'manage') return;
  if (S.tab !== 'dots') page.showTab('dots', {focus: false});
  drawDot();
  if (dotHeadEl?.isConnected) { scrollUnderBar(dotHeadEl); $('#dot-hub-title').focus({preventScroll: true}); }
  maybeLoadDot();
}
export function dotsPanel() {
  dotSync();
  dotHeadEl = h('div', {class: 'dot-tab-head', id: 'dot-head'});
  dotFindEl = findBox();
  dotHubEl = h('section', {class: 'stack', id: 'dot-hub', 'aria-labelledby': 'dot-hub-title'});
  fillTab();
  queueMicrotask(() => { maybeLoadDot(); dotAuto(); maybeLoadDw(); dwAuto(); });
  return h('div', {class: 'stack', id: 'dots-panel'}, dotHeadEl, dotFindEl, dotHubEl);
}

Object.assign(dotTab, {drawTab, drawDot, loadDot, at, openDotHub, showConnect, forgetDot});
