// 마당 PC 설정 — Automation and keys (local lead keys, agent and lead keys) and the Dot workers in the cards of the Dot tab.
import {$, WORDS, add, againText, backTo, confirmDialog, dates, driveName, en, focusOn, h, icon, isLoopback, normOrigin, plural, redrawOne, refill, toast, tr, writeClipboard} from '../core/dom.js';
import {S, connected, page} from '../core/store.js';
import {api, appDir, change, reads, wsName} from '../core/api.js';
import {actButton, dotTab, menuButton} from './menu.js';

// ---------- Automation and keys (owner PC only) ----------

// Shown only in management on the PC that created the server: status.canReset === true and
// status.localOperationsAvailable === true. That includes a this-PC-only server on http://localhost. 'Automation and keys' (ID 'automation')
// holds the switch for Local lead keys (24h), and the one list of agent and lead keys with Revoke and
// Release label. The Dot workers below are drawn in the Dot tab. Nothing here touches the draft or the save bar.
// Issuing new keys stays in the CLI.
//
// 'lead-policy' ({origin} to read; {origin, revision, enabled} to write) is read when the card is shown and again after a
// write. The switch itself writes: turning on asks once first and is refused unless this page runs on this PC.
const JOB_ARG = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/;
const DOT_ARG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const opsOrigin = () => normOrigin(S.status?.origin);
export const opsOwner = () => S.status?.canReset === true && !!opsOrigin() && S.status?.localOperationsAvailable === true;
// What is read belongs to a server and to what this PC is to it, whatever screen shows: one that is under way while the setup of another
// server is opened and given up again counts as well.
const opsKey = () => `${opsOrigin()}|${opsOwner()}`;
// Enabling local leads is offered only on a page served by this PC (loopback), never from anywhere else.
const localPage = () => isLoopback(location.origin);
const txt = (v, max = 4000) => typeof v === 'string' ? v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, max) : '';

const lead = {key: '', data: null, err: '', loading: false, busy: '', tried: false, at: 0, note: null};
const leads = reads(opsKey);
let leadEl = null;

function opsSync() {
  const k = opsKey();
  if (k !== lead.key) Object.assign(lead, {key: k, data: null, err: '', loading: false, busy: '', tried: false, at: 0, note: null});
}

// Status changes from polling or a reload: forget the old server's answers and read the new one once.
export function opsStatusChanged() {
  dwStatusChanged();
  keysStatusChanged();
  if (opsKey() === lead.key) return;
  opsSync();
  drawOps();
  maybeLoadLead();
}

function drawOps() {
  opsSync();
  if (leadEl?.isConnected) {
    refill(leadEl, buildLead());
    if (lead.note) lead.note.read = true;
  }
  redrawOne('lead-tile', leadTile);
}

// A time as the Host may send it: epoch milliseconds or an ISO string. Anything else is unknown.
function opsTime(v) {
  const t = typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
}
const unknownText = () => tr('알 수 없음', 'Unknown');
const timeText = v => { const t = opsTime(v); return t === null ? unknownText() : dates.stamp(t); };

const shortId = v => v.length > 16 ? `${v.slice(0, 8)}…${v.slice(-6)}` : v;
// The whole of Automation and keys: the switch for Local lead keys (24h), then the agent and lead keys. What a lead is, said once on top.
export function automationPanel() {
  const scope = h('p', {class: 'hint hist-scope', id: 'auto-scope'},
    tr('리드는 방에서 일을 나눠 주고 결과를 모으는 AI 대화입니다. 리드도 에이전트도 키가 있어야 방에 들어올 수 있습니다. 여기서는 리드가 키를 스스로 받게 할지 정하고, 이미 나간 키를 취소합니다. Dot 작업자는 ',
      'A lead is the AI conversation that hands out work in a room and collects the results. Leads and agents both need a key to enter a room. Here you decide whether leads may get one by themselves, and revoke keys already issued. Dot workers are in '),
    h('button', {type: 'button', class: 'linkish', id: 'auto-dot', on: {click: () => dotTab.openDotHub()}}, tr('이 PC 설정 → Dot', 'This PC settings → Dot')),
    tr('에 있습니다.', '.'));
  return h('div', {class: 'stack loose'}, scope, leadCard(), keysCard());
}

// ----- Dot workers (owner PC only) -----
//
// Read with 'dot-workers' {origin, includeRetired: true} -> {ok, origin, workers}. A worker belongs to its Dot and is a line in
// that Dot's card (dots.js): its alias, its room, its state and ⋯. Pressing it opens the rest. Those at work or waiting for
// something come first, resting ones and retired ones are folded behind their number. A worker's model and
// effort are only requested, never observed. The change offered is Retire ('dot-worker-retire' {origin, worker, expectedState,
// expectedOpId, expectedEnds, force}) from an explicit click in a confirmation that says whether it stopped cannot be checked. expectedEnds
// is the mark that came with the count of those that end with it ('' without one). A busy or spawning worker needs an explicit force choice
// first. No state badge is ever green: green is kept for a DONE the server verified in a room.
const DW_ID = /^dw[0-9a-f]{24}$/;
const DW_STATES = ['spawning', 'idle', 'busy', 'failed', 'retired'];
const DW_ATTN = ['question', 'blocked', 'uncertain'];
const GONE_SHOWN = 100, FEW = 5;
const DW_KEPT = 1000;
// open: what is unfolded, by worker ID or `rest:`, `gone:` and `bulk:` with the Dot. busy, note: the last change (change() in core/api.js),
// the note with the Dot it is about.
export const dw = {sig: '', readAt: 0, quiet: false, missed: false, key: '', q: '', open: new Set(), data: null, err: '', loading: false, tried: false, at: 0, note: null, busy: ''};
export const dwOn = () => opsOwner() && (S.status?.dotWorkersAvailable === true || !!dw.data?.workers.length);
const dwKey = () => `${opsKey()}|${S.status?.dotWorkersAvailable === true}`;
const crews = reads(dwKey);

function dwSync() {
  const k = dwKey();
  if (k === dw.key) return;
  Object.assign(dw, {key: k, data: null, err: '', missed: false, loading: false, tried: false, at: 0, note: null, busy: ''});
  dw.open.clear();
}
const tabOpen = () => S.mode === 'manage' && S.tab === 'dots' && !!$('#dots-panel');
export function dwStatusChanged() {
  dwSync();
  if (!tabOpen()) return;
  dotTab.drawTab();
  maybeLoadDw();
  dwAuto();
}
// While the Dot tab is open and visible, the list is read again when the number of connected or enabled Dots changed,
// and at least once a minute. Never during a change, a check or an open dialog or menu, and quietly (no spinner). One such
// read that fails says nothing new about the workers: what the server said last stands, its time stays on the page, and the next
// status poll tries again. A read the owner asked for that fails is shown as a failure.
const DW_EVERY = 60e3;
const dwSig = () => { const {checkedAt, ...v} = S.status?.dotCounts || {}; return JSON.stringify(v); };
export function dwAuto() {
  if (!dwOn() || dw.loading || !dw.tried || dw.busy || S.op || document.visibilityState !== 'visible'
    || !tabOpen() || $('dialog[open], #dot-menu')) return;
  if (!dw.missed && dw.sig === dwSig() && Date.now() - dw.readAt < DW_EVERY) return;
  loadDw({quiet: true});
}
// Neutral, live or amber only; never the green 'ok' tone.
const DW_TONE = {spawning: 'amber', idle: 'neutral', busy: 'live', failed: 'amber', retired: 'neutral'};
// What retiring a worker (‘작업자 정리’; dot retire in the CLI) does, said the same way in every confirmation.
const goneText = () => tr('마당에서 더 쓰지 않으며 되돌릴 수 없습니다. Dot 안에서 멈췄는지는 확인할 수 없습니다.',
  'Madang stops using it for good; this cannot be undone. Whether it stopped inside the Dot cannot be checked.');
const modelText = w => w.model
  ? (en ? `${w.model} · requested (not verified)` : `${w.model} · 요청한 값(실제는 미확인)`)
  : tr('요청값 없음 · 실제는 미확인', 'Not requested · not verified');
const dwOp = v => typeof v === 'string' && v.length <= 200 && /^[\x21-\x7e]+$/.test(v) ? v : '';
const dwPath = v => typeof v === 'string' && /^\/root(?:\/[a-z0-9_]{1,48}){0,3}$/.test(v) ? v : '';
// A sentence the Dot wrote: one line of plain text, without control or direction characters.
const dwSaid = v => typeof v === 'string' ? v.slice(0, 300).replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim() : '';
function readDwRow(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || !DW_ID.test(r.id) || !DW_STATES.includes(r.state)) return null;
  return {
    id: r.id, alias: txt(r.alias, 32).trim(), dot: txt(r.dot, 64).trim(),
    job: txt(r.job, 96).trim(), path: dwPath(r.path), state: r.state,
    attention: DW_ATTN.includes(r.attention) ? r.attention : '', attentionMessageId: dwOp(r.attentionMessageId),
    opId: dwOp(r.activeOpId),
    model: txt(r.model?.requested, 120).trim(),
    effort: txt(r.effort?.requested, 40).trim(),
    controlledBy: r.controlledBy === 'owner' || r.controlledBy === 'lead' ? r.controlledBy : '', runtimeStatus: txt(r.runtimeStatus, 80).trim(), lastSeenAt: opsTime(r.lastSeenAt), createdAt: opsTime(r.createdAt),
    retiredAt: opsTime(r.retiredAt), retireReason: txt(r.retireReason, 40), declineReason: dwSaid(r.declineReason),
    accessReused: r.accessReused === true, checked: !!r.checkedBy, ends: r.ends || null, doubt: false,
    room: r.room && typeof r.room === 'object' ? {project: driveName(txt(r.room.project, 200).trim()), workspace: r.room.workspace === true, unlisted: r.room.unlisted === true, name: txt(r.room.name, 60).trim()} : null,
  };
}
function readDw(r) {
  if (!r || r.ok !== true || !Array.isArray(r.workers)) return null;
  const rows = r.workers.map(readDwRow).filter(Boolean);
  // Everything that is not retired, and the newest retired ones as far as there is room, in the server's order.
  const old = rows.filter(w => w.state === 'retired').sort((a, b) => (b.retiredAt || 0) - (a.retiredAt || 0));
  const dropped = new Set(old.slice(Math.max(0, DW_KEPT - (rows.length - old.length))));
  return {workers: rows.filter(w => !dropped.has(w))};
}

/** The answer: whether it could be read. */
export function loadDw({quiet = false} = {}) {
  dwSync();
  if (!dwOn()) return Promise.resolve(true);
  Object.assign(dw, {sig: dwSig(), readAt: Date.now()});
  return crews.load(dw, async () => {
    const r = await api('dot-workers', {origin: opsOrigin(), includeRetired: true}), data = readDw(r);
    if (!data) throw new Error(typeof r?.error === 'string' ? window.madangWorkerError(r.error) : tr('받은 Dot 작업자 목록이 올바르지 않습니다.', 'The Dot worker list came back invalid.'));
    return data;
  }, dotTab.drawTab, quiet);
}
export function maybeLoadDw() {
  dwSync();
  if (!dwOn() || dw.loading || dw.tried || !tabOpen() || document.visibilityState !== 'visible') return;
  loadDw();
}

// Always the immutable worker ID: an alias is unique only per room and Dot, and can be reused after retirement.
const workerArg = w => w.id;
const jobArg = w => JOB_ARG.test(w.job) ? w.job : '<job>';
// The mail that waits for an answer.
const asksIn = w => w.attention && w.state === 'busy' ? w.attentionMessageId : '';
const dwCmd = {
  send: w => `node madang.mjs dot send --job ${jobArg(w)} --worker ${workerArg(w)} --brief-file <file>${asksIn(w) ? ` --answer ${asksIn(w)}` : ''}`,
  retire: w => `node madang.mjs dot retire --job ${jobArg(w)} --worker ${workerArg(w)}`,
};

// ----- the workers in a Dot's card -----

const all = () => dw.data?.workers || [];
const live = w => w.state !== 'retired';
// The server ends these only by force; one whose result is being checked ends its check with it.
const atWork = w => w.checked || w.state === 'busy' || w.state === 'spawning';
const nameOf = w => w.alias || w.id;
export const dwLabels = () => dwOn() ? [...new Set(all().filter(w => live(w) && w.dot).map(w => w.dot))].sort() : [];
export const dwCount = () => dwOn() ? all().length : 0;
const found = w => { const q = dw.q.trim().toLowerCase(); return !q || [w.alias, w.id, w.job, roomOf(w), w.path].some(v => v.toLowerCase().includes(q)); };
const retired = keep => all().filter(w => !live(w) && keep(w) && found(w)).sort((a, b) => (b.retiredAt || 0) - (a.retiredAt || 0));
export const dwNoMatch = () => dwOn() && dw.q.trim() && !all().some(found)
  ? h('p', {class: 'hint', id: 'dw-none', role: 'status'}, tr('찾는 작업자가 없습니다.', 'No worker matches.')) : null;
// As a person calls it. The room's own ID stands in only where the server gave no name.
const roomOf = w => {
  if (!w.job) return tr('방 없음', 'No room');
  const place = w.room?.workspace ? wsName() : w.room?.unlisted ? tr('목록에 없는 프로젝트', 'A project no longer listed') : w.room?.project;
  return place ? place + (w.room.name ? ` › ${w.room.name}` : '') : w.room?.name || w.job;
};
const toggle = key => { if (!dw.open.delete(key)) dw.open.add(key); dotTab.drawTab(); };

// The last change's outcome: in its Dot's card, or above the cards where that Dot has none.
const noteLine = () => h('p', {class: 'ins-msg dw-note', id: 'dw-note', role: 'status', 'data-tone': dw.note.tone || null}, dw.note.text);
export const dwNote = labels => dw.note && !labels.includes(dw.note.dot) ? noteLine() : null;

const fold = (key, text, items) => {
  const open = !!dw.q.trim() || dw.open.has(key);
  return h('li', {class: 'dw-fold', 'data-part': key}, h('button', {type: 'button', class: 'dw-fold-btn', 'data-dot-key': key, 'data-dw-fold': key, 'aria-expanded': String(open), on: {click: () => toggle(key)}}, icon('chevron', 14), text),
    open && h('ul', {class: 'dw-list', 'data-part': 'list'}, items()));
};
const goneFold = (key, gone, withDot) => gone.length > 0 && fold(key, en ? `Ended workers ${gone.length}` : `종료된 작업자 ${gone.length}`, () => [
  gone.slice(0, GONE_SHOWN).map(w => dwItem(w, withDot)),
  gone.length > GONE_SHOWN && h('li', {class: 'hint'}, en ? `Only the last ${GONE_SHOWN} are listed. Search to find others.` : `마지막 ${GONE_SHOWN}개만 보입니다. 나머지는 검색으로 찾으세요.`)]);

// A Dot that is off shows only what is still there.
export function dotCrew(label, off) {
  if (!dwOn() || !dw.data) return null;
  const mine = all().filter(w => w.dot === label && live(w)), here = mine.filter(found), gone = off ? [] : retired(w => w.dot === label);
  // What needs a look is never folded away.
  const calls = here.filter(w => w.attention || w.checked || w.state !== 'idle' || w.accessReused || w.declineReason || w.doubt), rest = here.filter(w => !calls.includes(w));
  const few = mine.length <= FEW, last = goneFold(`gone:${label}`, gone);
  const items = [calls.map(w => dwItem(w)), few ? rest.map(w => dwItem(w)) : rest.length > 0 && fold(`rest:${label}`, en ? `Resting workers ${rest.length}` : `쉬는 작업자 ${rest.length}`, () => [rest.map(w => dwItem(w)), last]),
    (few || !rest.length) && last].flat(2).filter(Boolean);
  const kids = [dw.note?.dot === label && noteLine(), bulkBox(label) || bulkButton(label),
    items.length > 0 ? h('ul', {class: 'dw-list', 'data-part': 'workers', 'aria-label': tr(`${label} 작업자`, `Workers of ${label}`)}, items)
      : !off && !dw.err && !mine.length && !dw.q.trim() && h('p', {class: 'hint'}, tr('작업자가 없습니다. 작업 콘솔이나 리드가 새 작업자에게 일을 맡기면 여기에 보입니다.', 'No workers. They show here once the work console or a lead gives a new worker a task.'))].filter(Boolean);
  return kids.length > 0 && h('div', {class: 'dot-part dot-crew', 'data-part': 'crew', 'data-crew': label}, kids);
}
// The retired ones of Dots that are off or no longer connected.
export function goneCrew(labels) {
  const li = dwOn() && goneFold('gone:', retired(w => !labels.includes(w.dot)), true);
  return li ? h('ul', {class: 'dw-list dw-gone', 'data-part': 'gone'}, li) : null;
}

const checkAct = w => ({key: `dw-check:${w.id}`, text: tr('Dot에 상태 묻기', 'Ask Dot for status'), icon: 'search', cls: w.attention === 'uncertain' ? 'primary' : '', attrs: {'data-dw-check': w.id}, off: !!dw.busy, busy: dw.busy === `check:${w.id}`, run: () => dwCheck(w.id)});
const copyAct = w => {
  const asked = asksIn(w);
  return {key: `dw-copy-send:${w.id}`, text: asked ? tr('답변 명령 복사', 'Copy answer command') : tr('send 명령 복사', 'Copy send command'), icon: 'copy', attrs: {'data-dw-copy': 'send', 'data-dw-asked': asked || null},
    run() {
      // What the button says is what it copies: a menu stays open while the question behind it is settled.
      const is = rowNow(w.id);
      if (!usable(is) || asksIn(is) !== asked) toast(tr('그 사이 작업자의 상태가 바뀌어 복사하지 않았습니다. 다시 여세요.', 'The worker has changed meanwhile, so nothing was copied. Open it again.'));
      else copyText(dwCmd.send(is), tr('명령을 복사했습니다. 터미널에서 실행하세요.', 'Copied the command. Run it in a terminal.'));
    }};
};
const retireAct = w => ({key: `dw-retire:${w.id}`, text: tr('작업자 끝내기…', 'End worker…'), icon: 'x', cls: 'danger', attrs: {'data-dw-retire': w.id}, off: !!dw.busy, run: () => dwRetire(w.id)});
// Whether one still works is not known while it may have ended together with its lead: nothing is offered for it then.
const usable = w => !!w && live(w) && !w.doubt;
const dwActs = w => usable(w) ? [checkAct(w), copyAct(w), retireAct(w)] : [];
const rowNow = id => all().find(w => w.id === id);

// The part of a line that opens it: what it is called and where it belongs.
const dwOpen = (w, title, sub) => h('button', {type: 'button', class: 'dw-open', 'data-dot-key': `dw:${w.id}`, 'data-dw-open': w.id, 'aria-expanded': String(dw.open.has(w.id)), on: {click: () => toggle(w.id)}},
  h('span', {class: 'dw-title'}, h('strong', {}, title), sub && h('span', {class: 'dw-sub'}, sub)));

function dwItem(w, withDot = false) {
  if (w.doubt) return h('li', {class: 'dw-item', 'data-part': w.id, 'data-dw-id': w.id, 'data-dw-state': 'doubt'}, h('div', {class: 'dw-line'},
    h('span', {class: 'dw-title'}, h('strong', {}, nameOf(w)), h('span', {class: 'dw-sub'}, roomOf(w))), h('span', {class: 'dw-state', 'data-tone': 'amber'}, tr('다시 확인 필요', 'Check again'))));
  const gone = !live(w), name = nameOf(w), open = dw.open.has(w.id);
  const word = w.attention ? WORDS.attention[w.attention] : w.checked ? tr('일을 마침 · 확인 작업자가 보는 중', 'Done · its result is being checked') : WORDS.worker[w.state];
  return h('li', {class: 'dw-item', 'data-part': w.id, 'data-dw-id': w.id, 'data-dw-state': w.state, 'data-dw-attn': w.attention || null},
    h('div', {class: 'dw-line'}, dwOpen(w, name, withDot ? `${w.dot} › ${roomOf(w)}` : roomOf(w)),
      h('span', {class: 'dw-state', 'data-tone': w.attention ? 'amber' : DW_TONE[w.state]}, word), !gone && menuButton(`dw:${w.id}`, name, () => dwActs(rowNow(w.id)))),
    !gone && w.attention === 'uncertain' && h('div', {class: 'dot-fix'}, h('p', {class: 'hint dw-uncertain'}, tr('결과가 확인되지 않았습니다. 상태를 물어본 뒤 다시 보낼지 정하세요.', 'The outcome was not confirmed. Ask for its status, then decide whether to send it again.')), actButton(checkAct(w), name)),
    !gone && ['question', 'blocked'].includes(w.attention) && h('p', {class: 'hint dw-answer'}, tr('작업 콘솔에서 이 방을 열어 답하세요.', 'Open this room in the work console to answer.')),
    !gone && w.declineReason && saidRow(w), !gone && w.accessReused && reusedNote(),
    open && dwMore(w));
}
const saidRow = w => h('p', {class: 'dw-said', 'data-dw-declined': ''}, h('span', {class: 'dw-said-by'}, w.attention === 'uncertain' ? tr('Dot이 남긴 설명', 'What the Dot said') : tr('Dot이 거절한 이유', 'Why the Dot declined')), ' ', h('q', {dir: 'auto'}, w.declineReason));

// This worker's one-time code was offered again after its use and refused.
const reusedNote = () => h('p', {class: 'hint dw-reused', 'data-tone': 'warn', 'data-access-reused': ''},
  tr('이 작업자의 일회용 코드를 누군가 한 번 더 쓰려 했습니다. 마당이 막았습니다. 계속 보이면 끝낸 뒤 새로 시작하세요.',
    'Someone tried to use this worker’s one-time code again, and Madang refused it. If this keeps showing, end the worker and start a new one.'));

// Everything else about one worker, opened by a press on its line.
function dwMore(w) {
  const row = (k, v, attrs = {}) => h('div', attrs, h('dt', {}, k), h('dd', {}, v));
  const no = text => h('span', {class: 'sess-unknown'}, text), when = (t, none) => t !== null ? dates.stamp(t) : no(none);
  const gone = !live(w), name = nameOf(w), id = w.id;
  return h('div', {class: 'dw-more', 'data-part': 'more', 'data-dw-more': id},
    h('dl', {class: 'sess-grid'},
      row(tr('방', 'Room'), w.job ? roomOf(w) : no(tr('없음', 'None')), {'data-dw-job': ''}),
      w.job && roomOf(w) !== w.job && row(tr('방 ID', 'Room ID'), h('code', {class: 'mono'}, w.job)),
      row(tr('모델', 'Model'), h('span', {'data-dw-model': ''}, modelText(w))),
      row(tr('추론 수준', 'Reasoning level'), !w.effort ? unknownText() : `${WORDS.effort[w.effort] || w.effort} ${tr('(미확인)', '(not verified)')}`, {'data-dw-effort': w.effort}),
      row(tr('런타임 (Dot 보고)', 'Runtime (Dot reported)'), w.runtimeStatus ? [w.runtimeStatus, w.lastSeenAt !== null ? ` · ${dates.stamp(w.lastSeenAt)}` : ''] : no(tr('아직 보고 없음', 'Not reported yet')), {'data-dw-runtime': ''}),
      row(tr('경로 (Dot 내부)', 'Path (inside the Dot)'), w.path ? h('code', {class: 'mono'}, w.path) : no(tr('아직 없음', 'Not yet')), {'data-dw-path': ''}),
      gone && row(tr('종료된 때', 'Ended at'), when(w.retiredAt, unknownText())),
      row(tr('작업자 ID', 'Worker ID'), h('code', {class: 'mono'}, id))),
    gone && w.declineReason && saidRow(w),
    !gone && h('p', {class: 'hint'}, tr('7일 동안 쓰지 않으면 저절로 종료됩니다.', 'It ends by itself after 7 days without use.')),
    h('div', {class: 'actions'},
      !gone && [w.attention !== 'uncertain' && actButton(checkAct(w), name), actButton(copyAct(w), name)],
      actButton({key: `dw-copy-id:${id}`, text: tr('ID 복사', 'Copy ID'), icon: 'copy', cls: 'quiet', attrs: {'data-dw-copy': 'id'}, run: () => copyText(id, tr('작업자 ID를 복사했습니다.', 'Copied the worker ID.'))}, name),
      !gone && actButton({key: `dw-copy-retire:${id}`, text: tr('끝내기 명령 복사', 'Copy end command'), icon: 'copy', cls: 'quiet', attrs: {'data-dw-copy': 'retire'},
        run: () => copyText(dwCmd.retire(w), tr('retire 명령을 복사했습니다. 터미널에서 실행하세요.', 'Copied the retire command. Run it in a terminal.'))}, name),
      !gone && actButton(retireAct(w), name)),
    !gone && h('p', {class: 'hint'}, tr('모델은 요청값이고 경로와 런타임은 Dot이 알려 준 값이라 마당이 확인할 수 없습니다.', 'The model is what was requested, and the path and runtime are what the Dot reported: Madang cannot check them.'),
      appDir() && (en ? [' Run copied commands in ', h('code', {class: 'mono'}, appDir()), '.'] : [' 복사한 명령은 ', h('code', {class: 'mono'}, appDir()), ' 폴더에서 실행합니다.'])));
}
async function copyText(value, done) { toast(await writeClipboard(value) ? done : tr('복사하지 못했습니다.', 'Could not copy.')); }

// What turning this Dot off would delete, from a current list only; null when that is not known. leads: some of them have given work to
// others, which would end as well.
const DW_OLD = 3 * 60e3;
export function dwEnds(label) {
  if (!dwOn() || !dw.data || dw.err || dw.missed || !connected() || Date.now() - dw.at >= DW_OLD) return null;
  const mine = all().filter(w => w.dot === label && live(w));
  return mine.some(w => w.doubt) ? null : {workers: mine.length, busy: mine.filter(w => w.state === 'busy').length, leads: mine.some(w => w.ends)};
}
/** What has ended shows as ended at once. Which workers went with a lead is not known before the list is read again: those that a lead has
  * started say so until then. */
export function tookEnd(gone, team) {
  crews.pass();
  if (dw.data) dw.data = {workers: all().map(w => !live(w) ? w : gone(w) ? {...w, state: 'retired', attention: '', opId: '', accessReused: false, ends: null, retiredAt: Date.now()}
    : team && w.controlledBy === 'lead' ? {...w, doubt: true} : w)};
}

// The Retire confirmation: its own dialog, because a busy or spawning worker needs an explicit force choice
// before the confirm button turns on. Resolves to {force} or null.
function dwRetireDialog(w, again) {
  document.getElementById('dw-retire')?.remove();
  const active = atWork(w);
  // The same words as in the work console (stopText in src/console/app/workers.js.txt).
  const whom = w.checked ? tr('확인 작업자', 'the checker') : w.ends.busy > 0 ? tr('일하는 작업자', 'the workers at work') : tr('이 작업자', 'this worker');
  const helped = w.effort === 'ultra' && !w.ends.workers;
  const stops = en ? ` ChatGPT is asked to stop ${whom}${helped ? ' and its subagents' : ''} too. Files already written stay.`
    : ` ChatGPT에도 ${whom}${helped ? '와 서브에이전트' : ''}를 멈추라고 요청합니다. 이미 쓴 파일은 남습니다.`;
  const force = active && h('input', {type: 'checkbox', id: 'dw-retire-force', 'data-dw-force': ''});
  const ok = h('button', {type: 'submit', value: 'ok', id: 'dw-retire-ok', class: 'danger-fill', disabled: active}, tr('작업자 끝내기', 'End worker'));
  const d = h('dialog', {id: 'dw-retire', class: 'ts-retire dw-retire', 'aria-labelledby': 'dw-retire-title', 'aria-describedby': 'dw-retire-body'},
    h('form', {method: 'dialog', class: 'sheet'},
      h('header', {class: 'sheet-head'}, h('h2', {id: 'dw-retire-title'}, tr('이 작업자를 끝낼까요?', 'End this worker?'))),
      h('div', {class: 'sheet-body stack tight'},
        h('p', {id: 'dw-retire-body'}, again && h('span', {class: 'confirm-line'}, againText()), h('span', {class: 'confirm-line'}, `${w.dot} · ${w.name} · ${w.room}`), h('span', {class: 'confirm-line', id: 'dw-retire-unverified'}, goneText()),
          // The same words as in the work console (askEnd in src/console/app/workers.js.txt).
          w.ends.workers > 0 && h('span', {class: 'confirm-line'}, en ? `The parts this lead asked for end with it. Workers that end with it: ${w.ends.workers} (${w.ends.busy} at work).`
            : `이 닷 리드가 맡긴 일도 함께 끝납니다. 함께 끝나는 작업자: ${w.ends.workers}명 (일하는 중 ${w.ends.busy}명).`)),
        active && h('p', {class: 'callout soft', 'data-tone': 'warn', id: 'dw-retire-live'},
          w.checked ? tr('진행 중인 결과 확인도 함께 끝나고, 지금까지의 결과는 남습니다.', 'The check of its result ends with it; the result so far stays.') + stops
            : w.state === 'busy' ? tr('이 작업자는 지금 일하고 있습니다. 하던 일은 결과 없이 끊깁니다.', 'This worker is busy. Its work is cut off without a result.') + stops
            : tr('이 작업자는 아직 시작 중입니다. Dot 안에 에이전트가 이미 생겼을 수 있습니다.', 'This worker is still starting. The agent may already exist inside the Dot.')),
        active && h('label', {class: 'check-row', for: 'dw-retire-force'}, force,
          h('span', {}, w.checked ? tr('확인을 끊고 끝냅니다', 'Cut off the check and end it') : tr('하던 일을 끊고 끝냅니다', 'Cut off its work and end it')))),
      h('footer', {class: 'sheet-foot'},
        h('button', {type: 'submit', value: 'cancel', id: 'dw-retire-cancel', class: 'quiet'}, tr('취소', 'Cancel')), ok)));
  if (force) force.addEventListener('change', () => { ok.disabled = !force.checked; });
  document.body.append(d);
  const from = document.activeElement;
  return new Promise(resolve => {
    d.addEventListener('close', () => {
      const yes = d.returnValue === 'ok' && !ok.disabled;
      const f = !!force && force.checked;
      d.remove();
      backTo(from);
      resolve(yes ? {force: f} : null);
    }, {once: true});
    d.returnValue = '';
    d.showModal();
    (force || $('#dw-retire-cancel', d)).focus();
  });
}

// Where a change of the workers is said, and what it reads again: so() tells whether the list then shows it.
const dwChange = (op, dot, how, so = () => false) => change(crews, op, {at: dw, draw: dotTab.drawTab, mark: {dot}, check: async v => await loadDw({quiet: true}) ? so(v) : undefined, ...how});
function dwRetire(id) {
  const now = () => {
    const w = rowNow(id);
    return usable(w) ? {origin: opsOrigin(), worker: id, dot: w.dot, name: nameOf(w), room: roomOf(w), state: w.state, checked: w.checked, effort: w.effort, opId: w.opId, ends: w.ends || {workers: 0, busy: 0, mark: ''}} : undefined;
  };
  const w = now();
  if (!w) return;
  if (!w.opId && atWork(w)) {
    dw.note = {tone: 'warn', dot: w.dot, text: tr('이 작업자의 현재 작업 번호를 받지 못해 끝낼 수 없습니다. 새로 고침 뒤 다시 시도하세요.', 'The worker’s current operation was not reported, so it cannot be ended. Refresh and try again.')};
    dotTab.drawTab();
    return;
  }
  return dwChange('dot-worker-retire', w.dot, {key: `end:${id}`, seen: w, now, ask: dwRetireDialog,
    body: (v, {force}) => ({origin: v.origin, worker: id, expectedState: v.state, ...(v.opId && {expectedOpId: v.opId}), expectedEnds: v.ends.mark, force}),
    // It, or those that end with it, are at something else by now: nobody has ended, and it is asked again with how it is.
    retry: async (e, n) => n === 1 && e.code === 'worker_changed' && await loadDw({quiet: true}),
    apply: (r, v) => tookEnd(w => w.id === id, v.ends.workers > 0),
    done: () => ({tone: '', text: en ? `Ended ${w.name}. Whether it stopped inside the Dot cannot be checked.` : `${w.name} 작업자를 끝냈습니다. Dot 안에서 멈췄는지는 확인할 수 없습니다.`}),
  }, () => !rowNow(id) || !live(rowNow(id)));
}

// Check: one 'dot-worker-check' {origin, worker, job, dot} from a click; never resent. Then the list is read again.
function dwCheck(id) {
  const w = rowNow(id);
  if (!usable(w)) return;
  return dwChange('dot-worker-check', w.dot, {key: `check:${id}`, body: {origin: opsOrigin(), worker: id, ...(w.job && {job: w.job}), ...(w.dot && {dot: w.dot})}, done(r) {
    const said = txt(r.workers?.[0]?.runtimeStatus, 80).trim();
    return {tone: '', text: (en ? `Asked the Dot about ${nameOf(w)}. Refresh in a moment to see what it reported.`
      : `${nameOf(w)}의 상태를 Dot에 물었습니다. 잠시 뒤 새로 고치면 Dot이 알린 결과가 보입니다.`) + (said ? ` (${said})` : '')};
  }});
}

// Bulk retire per (room job, Dot): 'dot-worker-retire' {origin, job, dot, all: true} retires every non-retired worker of
// that Dot in that room. The server refuses it while any of them is busy or spawning, so the button is there only when
// none is; the count shown and confirmed is every non-retired worker of the group. There is no force here.
function bulkGroups(label) {
  const groups = new Map();
  for (const w of all()) {
    if (!live(w) || w.dot !== label || !JOB_ARG.test(w.job) || !DOT_ARG.test(w.dot)) continue;
    const g = groups.get(w.job) || {job: w.job, dot: w.dot, name: roomOf(w), workers: 0, busy: 0};
    g.workers++;
    if (w.state === 'busy' || w.state === 'spawning') g.busy++;
    groups.set(w.job, g);
  }
  return [...groups.values()];
}
const bulkCount = n => en ? plural(n, 'worker', 'workers') : `작업자 ${n}명`;
// Next to the workers themselves. One room without anyone at work needs no list to pick from.
function bulkButton(label) {
  if (bulkGroups(label).reduce((n, g) => n + g.workers, 0) < 2) return null;
  return h('div', {class: 'actions', 'data-part': 'bulk-open'}, actButton({key: `dw-bulk-open:${label}`, text: tr('작업자 모두 끝내기…', 'End all workers…'), icon: 'x', cls: 'quiet', attrs: {'data-dw-bulk-open': label}, off: !!dw.busy,
    run: () => { const [g, more] = bulkGroups(label); if (g && !more && !g.busy) return dwRetireRoom(g); dw.open.add(`bulk:${label}`); dotTab.drawTab(); dotTab.at('dw-bulk')?.focus({preventScroll: true}); }}, label));
}
function bulkBox(label) {
  if (!dw.open.has(`bulk:${label}`)) return null;
  const groups = bulkGroups(label);
  return h('section', {class: 'dw-bulk stack tight', id: 'dw-bulk', tabindex: '-1', 'data-dot-key': 'dw-bulk', 'aria-label': tr('방을 골라 작업자 모두 끝내기', 'End all workers in a room')},
    h('p', {class: 'hint'}, tr('고른 방에 있는 이 Dot의 작업자를 모두 끝냅니다.', 'Ends every worker of this Dot in the room you pick.')),
    h('ul', {class: 'dw-bulk-list'}, groups.map(g => h('li', {'data-dw-bulk-job': g.job}, h('span', {}, g.name), h('span', {class: 'hint'}, bulkCount(g.workers)),
      g.busy > 0 ? h('span', {class: 'hint', 'data-dw-bulk-blocked': g.job}, en ? `${g.busy} working or starting. Wait until idle, or end them one by one.` : `작업 중이거나 시작 중인 것이 ${g.busy}개 있습니다. 끝난 뒤에 하거나 하나씩 끝내세요.`)
        : actButton({key: `dw-bulk:${g.job}`, text: tr('모두 끝내기…', 'End all…'), icon: 'x', cls: 'danger', attrs: {'data-dw-bulk': g.job}, off: !!dw.busy, run: () => dwRetireRoom(g)}, g.name)))),
    actButton({key: 'dw-bulk-close', text: tr('닫기', 'Close'), icon: 'x', cls: 'quiet', run: () => { dw.open.delete(`bulk:${label}`); dotTab.drawTab(); dotTab.at(`dw-bulk-open:${label}`)?.focus({preventScroll: true}); }}, label));
}
function dwRetireRoom({job, dot, name}) {
  const inRoom = () => all().filter(w => live(w) && w.job === job && w.dot === dot).map(w => w.id).sort();
  const now = () => { const ids = inRoom(); return ids.length ? {origin: opsOrigin(), ids} : undefined; };
  const where = en ? `of ${dot} in ${name}` : `${name}에 있던 ${dot}의`;
  return dwChange('dot-worker-retire', dot, {key: `room:${job}|${dot}`, seen: now(), now,
    // The server ends whatever is there by then.
    async fresh() { if (!await loadDw()) throw new Error(dw.err); },
    ask: ({ids}, again) => confirmDialog({again,
      title: en ? `End all workers ${where}?` : `${name}에 있는 ${dot}의 작업자를 모두 끝낼까요?`,
      body: [en ? `Ends ${bulkCount(ids.length)}. Madang refuses if any of them started or took work meanwhile.`
        : `${bulkCount(ids.length)}을 끝냅니다. 그사이 작업 중이거나 시작 중이 된 것이 있으면 마당이 거절합니다.`,
        goneText()],
      ok: tr('모두 끝내기', 'End all'), danger: true}),
    body: ({origin}) => ({origin, job, dot, all: true}),
    apply: (r, {ids}) => tookEnd(w => ids.includes(w.id)),
    done(r, {ids}) {
      dw.open.delete(`bulk:${dot}`);
      return {tone: '', text: en ? `Ended ${bulkCount(ids.length)} ${where}. Whether they stopped inside the Dot cannot be checked.`
        : `${where} ${bulkCount(ids.length)}을 끝냈습니다. Dot 안에서 멈췄는지는 확인할 수 없습니다.`};
    },
  }, ({ids}) => !inRoom().some(id => ids.includes(id)));
}

// ----- local leads -----

function readLead(r) {
  return r && typeof r === 'object' && typeof r.origin === 'string' && typeof r.enabled === 'boolean' && typeof r.revision === 'string'
    && r.revision && r.revision.length <= 200 ? {origin: r.origin, enabled: r.enabled, revision: r.revision} : null;
}

// The Overview tile: whether local leads may get a key now, read once when the tile first shows.
export function leadTile() {
  opsSync();
  queueMicrotask(maybeLoadLead);
  const d = lead.data;
  return h('button', {type: 'button', class: 'tile', id: 'lead-tile', on: {click: () => page.openRequested('automation')}},
    h('span', {class: 'tile-head'}, icon('key', 18), tr('자동화와 키', 'Automation and keys')),
    h('span', {class: 'tile-value'}, !d ? (lead.err ? tr('확인 필요', 'Needs checking') : tr('읽는 중…', 'Reading…')) : d.enabled ? tr('로컬 리드 키 켜짐', 'Local lead keys on') : tr('로컬 리드 키 꺼짐', 'Local lead keys off')),
    h('span', {class: 'tile-sub'}, tr('에이전트·리드 키 보기와 취소', 'See and revoke agent and lead keys')));
}

function maybeLoadLead() {
  opsSync();
  if (!opsOwner() || lead.loading || lead.busy || lead.tried || !(leadEl?.isConnected || document.getElementById('lead-tile')) || document.visibilityState !== 'visible') return;
  loadLead();
}

// What 'lead-policy' answers with, after a read and after a change alike.
function leadOf(answer) {
  const data = readLead(answer);
  if (!data) throw new Error(tr('받은 로컬 리드 설정이 올바르지 않습니다.', 'The local lead settings came back invalid.'));
  if (normOrigin(data.origin) !== opsOrigin()) throw new Error(tr('다른 서버의 답을 받았습니다.', 'The answer came from a different server.'));
  return data;
}
/** The answer: whether it could be read. */
function loadLead() {
  opsSync();
  return opsOwner() ? leads.load(lead, async () => leadOf(await api('lead-policy', {origin: opsOrigin()})), drawOps) : Promise.resolve(true);
}

// The switch writes at once. Turning on lets every program of this Windows user ask for a key, so that is asked first.
function setLead(on) {
  const now = () => lead.data && !lead.err ? {origin: opsOrigin(), revision: lead.data.revision} : undefined;
  if (!opsOwner() || !now() || lead.loading || lead.data.enabled === on || on && !localPage()) return;
  return change(leads, 'lead-policy', {at: lead, draw: drawOps, seen: now(), now,
    ask: on && ((v, again) => confirmDialog({again,
      title: tr('로컬 리드 키를 켤까요?', 'Turn on local lead keys?'),
      body: [tr('이 Windows 사용자로 실행되는 프로그램은 무엇이든 방을 이끄는 키를 받을 수 있게 됩니다.', 'Any program running as this Windows user will be able to get a key that leads a room.'),
        tr('믿을 수 없는 프로그램이나 스크립트를 이 사용자로 실행한다면 켜지 마세요.', 'Do not turn it on if you run programs or scripts you do not trust as this user.')],
      ok: tr('켜기', 'Turn on')})),
    body: v => ({...v, enabled: on}),
    // The answer is the whole setting.
    apply(r) { Object.assign(lead, {data: leadOf(r), err: '', at: Date.now()}); return true; },
    check: async () => await loadLead() ? lead.data.enabled === on : undefined,
    done: () => lead.data.enabled !== on ? {tone: 'bad', text: tr('바꾸지 못했습니다. 지금 설정을 확인하고 다시 시도하세요.', 'Could not change it. Check the current setting and try again.')}
      : on ? tr('켰습니다. 이제 이 PC의 대화가 방을 이끌 때 키를 스스로 받습니다.', 'Turned on. Conversations on this PC now get a key by themselves when they lead a room.')
        : tr('껐습니다. 새 키는 나가지 않습니다. 이미 받은 키는 만료될 때까지 쓸 수 있으니, 바로 막으려면 아래 목록에서 취소하세요.',
          'Turned off. No new keys. Keys already issued work until they expire; to stop one now, revoke it in the list below.'),
  });
}

function buildLead() {
  const d = lead.data, on = d?.enabled === true, away = !on && !localPage(), waits = !d || lead.err || lead.loading || lead.busy;
  const sw = h('input', {type: 'checkbox', role: 'switch', id: 'lead-switch', 'data-ops-key': 'lead-switch', checked: on,
    // While it cannot be used for a moment it keeps the focus.
    disabled: away, 'aria-disabled': waits ? 'true' : null, 'aria-describedby': 'lead-switch-desc',
    // The switch shows what is saved; it moves when the Host has answered.
    on: {change: e => { const want = e.target.checked; e.target.checked = on; setLead(want); }}});
  return [
    h('div', {class: 'dot-head'},
      h('span', {class: 'dot-ic'}, icon('key', 20)),
      h('div', {class: 'dot-title'},
        h('div', {class: 'dot-title-row'},
          h('h2', {class: 'sub', id: 'lead-title', tabindex: '-1'}, tr('로컬 리드 키(24시간)', 'Local lead keys (24h)')),
          h('span', {class: 'badge dot-ext'}, tr('서버 PC 전용 · 선택', 'Server PC only · optional'))))),
    add(h('div', {class: 'dot-body stack', id: 'lead-body'}), [
      h('div', {class: 'switches'}, h('label', {class: 'switch-row', for: 'lead-switch'},
        h('span', {class: 'switch-text'},
          h('span', {class: 'switch-title'}, tr('로컬 리드 키 허용', 'Allow local lead keys')),
          h('span', {class: 'switch-desc', id: 'lead-switch-desc'},
            tr('이 PC의 Codex, T3 Code, Paseo 대화가 방을 이끌 때 필요한 키를 스스로 받습니다. 꺼 두면 키를 직접 만들어 줘야 합니다.',
              'Codex, T3 Code and Paseo conversations on this PC get the key they need to lead a room by themselves. While off, you make each key yourself.'),
            away && d ? tr(' 이 PC에서 연 설정 화면에서만 켤 수 있습니다.', ' It can be turned on only from settings opened on this PC.') : '')),
        sw)),
      h('p', {class: 'hint', id: 'lead-scope'}, tr('키 하나는 방 하나에서 24시간 동안 메시지를 주고받는 데만 쓰입니다. PC 폴더를 보거나 명령을 실행할 수는 없습니다.',
        'One key works for one room, for 24 hours, and only for its messages. It cannot see folders or run commands on the PC.')),
      h('p', {class: 'ins-msg', id: 'lead-msg', role: 'status', 'data-tone': lead.err && !lead.loading ? 'bad' : lead.note?.tone || null},
        lead.busy || lead.loading && !lead.note ? [h('span', {class: 'spin', 'aria-hidden': 'true'}), ' ', lead.busy ? tr('바꾸는 중…', 'Changing…') : tr('읽는 중…', 'Reading…')]
          : lead.err ? `${tr('설정을 읽지 못했습니다. ', 'Could not read the setting. ')}${lead.err}` : lead.note?.text || ''),
      lead.err && !lead.loading && h('div', {class: 'actions'}, h('button', {type: 'button', class: 'sm', id: 'lead-retry', 'data-ops-key': 'lead-retry',
        on: {click: () => loadLead()}}, icon('refresh', 14), tr('다시 읽기', 'Read again')))])];
}

function leadCard() {
  opsSync();
  leadEl = h('section', {class: 'card dot-hub ops-hub', id: 'lead-hub', 'aria-labelledby': 'lead-title'});
  // What came while another tab was open is still to be read.
  if (lead.note?.read) lead.note = null;
  add(leadEl, buildLead());
  // The setting can change outside this page, so whoever comes back sees it as it is now.
  if (Date.now() - lead.at > 10000) lead.tried = false;
  queueMicrotask(maybeLoadLead);
  return leadEl;
}

// ----- Agent and lead keys -----

// 'keys-list' {origin} -> {ok, keys: [{id, label, kind, rooms, bound, createdAt, lastUsedAt, expiresAt, state}]} lists the
// server's non-root keys; read once when the card is shown, on Refresh and after a change. Revoke is one confirmed 'key-revoke'
// {origin, keyId}; Release label is one confirmed 'label-release' {origin, label}. Key values never come here; issuing keys stays in the CLI.
const KEY_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const LABEL_ARG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const keys = {key: '', data: null, err: '', loading: false, tried: false, at: 0, busy: '', note: null, showOld: false, showRelease: false, label: '', labelErr: ''};
const keyLists = reads(opsKey);
let keysEl = null;
function keysSync() {
  const k = opsKey();
  if (k === keys.key) return;
  Object.assign(keys, {key: k, data: null, err: '', loading: false, tried: false, at: 0, busy: '', note: null, labelErr: ''});
}
function keysStatusChanged() {
  if (opsKey() === keys.key) return;
  keysSync();
  drawKeys();
  maybeLoadKeys();
}
function readKeys(r) {
  if (!r || r.ok !== true || !Array.isArray(r.keys)) return null;
  return r.keys.slice(0, 500).filter(k => k && typeof k === 'object' && KEY_ID.test(String(k.id ?? ''))).map(k => ({
    id: String(k.id), label: txt(k.label, 64).trim(), kind: txt(k.kind, 40).trim(),
    rooms: (Array.isArray(k.rooms) ? k.rooms : typeof k.rooms === 'string' ? [k.rooms] : []).slice(0, 20).map(x => txt(x, 96).trim()).filter(Boolean),
    bound: typeof k.bound === 'string' ? txt(k.bound, 96).trim() : k.bound === true,
    createdAt: opsTime(k.createdAt), lastUsedAt: opsTime(k.lastUsedAt), expiresAt: opsTime(k.expiresAt), state: KEY_STATES.has(k.state) ? k.state : 'unknown'}));
}
// The server's state decides: 'active', 'revoked' or 'expired'. An active key past its expiry, or a state this page
// does not know, is never shown as active.
const KEY_STATES = new Set(['active', 'revoked', 'expired']);
const keyLive = k => k.state === 'active' && (k.expiresAt === null || k.expiresAt > Date.now());
const keyState = k => keyLive(k) ? 'active' : k.state === 'revoked' ? 'revoked' : 'expired';
function maybeLoadKeys() {
  keysSync();
  if (!opsOwner() || keys.loading || keys.tried || !keysEl?.isConnected || document.visibilityState !== 'visible') return;
  loadKeys();
}
/** The answer: whether it could be read. */
function loadKeys() {
  keysSync();
  return opsOwner() ? keyLists.load(keys, async () => {
    const data = readKeys(await api('keys-list', {origin: opsOrigin()}));
    if (!data) throw new Error(tr('받은 키 목록이 올바르지 않습니다.', 'The key list came back invalid.'));
    return data;
  }, drawKeys) : Promise.resolve(true);
}
const drawKeys = () => { if (keysEl?.isConnected) refill(keysEl, buildKeys()); };
// A key a local lead got by itself carries a made-up label; its room says what it is.
const localKey = k => k.kind === 'lead' && /^auto_[0-9a-f]{24}$/.test(k.label);
const keyName = k => localKey(k) && k.rooms[0] || k.label || tr('라벨 없는 키', 'Unlabeled key');
const kindName = k => localKey(k) ? tr('로컬 리드 키', 'Local lead key') : KIND_TEXT[k.kind] || k.kind;
async function revokeKey(id) {
  const found = () => keys.data?.find(k => k.id === id && keyLive(k));
  const now = () => { const k = found(); return k && {origin: opsOrigin(), name: keyName(k), local: localKey(k)}; };
  await change(keyLists, 'key-revoke', {at: keys, draw: drawKeys, key: `key-revoke:${id}`, seen: now(), now,
    ask: ({name, local}, again) => confirmDialog({again,
      title: en ? `Revoke the key for ${name}?` : `${name}의 키를 취소할까요?`,
      body: [tr('이 키는 바로 쓸 수 없게 되며 되돌릴 수 없습니다. 이 키를 쓰던 리드나 에이전트는 방에 더 보내거나 읽지 못합니다.',
        'This key stops working right away, and this cannot be undone. The lead or agent using it can no longer send or read in its rooms.'),
      local ? tr('그 대화는 앞으로도 키를 스스로 받지 못합니다. 다른 대화에는 영향이 없습니다.', 'That conversation will not get a key by itself again. Other conversations are not affected.')
        : tr('다시 쓰려면 코딩 도구에서 새 키를 만드세요.', 'To use it again, make a new key in a coding tool.')],
      ok: tr('키 취소', 'Revoke key'), danger: true}),
    body: ({origin}) => ({origin, keyId: id}),
    apply() { const k = found(); if (k) k.state = 'revoked'; },
    check: async () => await loadKeys() ? !found() : undefined,
    done: (r, {name}) => en ? `Revoked the key for ${name}.` : `${name}의 키를 취소했습니다.`});
  // What was pressed was off meanwhile.
  focusOn($('#keys-refresh'));
}
async function releaseLabel() {
  const label = keys.label.trim();
  if (!LABEL_ARG.test(label)) {
    keys.labelErr = tr('라벨은 영문·숫자로 시작하고 영문·숫자·밑줄·마침표·하이픈 64자 이내로 적으세요.', 'Start the label with a letter or digit, using up to 64 letters, digits, underscores, dots or hyphens.');
    drawKeys();
    $('#keys-label').focus({preventScroll: true});
    return;
  }
  keys.labelErr = '';
  const now = () => ({origin: opsOrigin(), label});
  const r = await change(keyLists, 'label-release', {at: keys, draw: drawKeys, seen: now(), now,
    ask: () => confirmDialog({
      title: en ? `Release the label ${label}?` : `${label} 라벨을 해제할까요?`,
      body: [tr('수동으로 잡혀 남아 있는 라벨을 풀어 다시 쓸 수 있게 합니다.', 'Frees a manually held label that was left behind so it can be used again.'),
        tr('그 라벨을 지금 쓰는 세션이 있다면 그 세션은 더 이상 이 라벨로 보낼 수 없습니다.', 'A session still using that label can no longer send under it.')],
      ok: tr('라벨 해제', 'Release label'), danger: true}),
    body: v => v,
    // The list does not tell which labels are held.
    check: async () => await loadKeys() ? false : undefined,
    // {ok: true, released: false} means nothing was held: say so plainly, neither an error nor a release.
    done: r => r.released === false ? {tone: 'info', text: en ? `That label was already free: ${label}.` : `이미 비어 있는 라벨입니다: ${label}.`}
      : en ? `Released the label ${label}.` : `${label} 라벨을 해제했습니다.`});
  // What was written meanwhile is the next one.
  if (r && keys.label.trim() === label) { keys.label = ''; drawKeys(); }
  focusOn($('#keys-label'));
}
const KIND_TEXT = {agent: tr('에이전트 키', 'Agent key'), lead: tr('리드 키', 'Lead key')};
function keyItem(k) {
  const live = keyLive(k);
  const name = keyName(k);
  const row = (dt, dd, attrs = {}) => h('div', attrs, h('dt', {}, dt), h('dd', {}, dd));
  const state = keyState(k);
  return h('li', {'data-key-id': k.id, 'data-state': state},
    h('div', {class: 'dot-label-head'},
      h('strong', {class: 'lease-label'}, name),
      k.kind && h('span', {class: 'badge', 'data-key-kind': k.kind}, kindName(k)),
      h('span', {class: `badge ${live ? 'state-active' : 'state-ended'}`}, live ? tr('사용 중', 'Active') : state === 'revoked' ? tr('취소됨', 'Revoked') : tr('만료됨', 'Expired'))),
    h('dl', {class: 'sess-grid'},
      !localKey(k) && row(tr('방', 'Rooms'), k.rooms.length ? k.rooms.map((r, i) => [i ? ', ' : '', h('code', {class: 'mono'}, r)]) : tr('모든 방 또는 정하지 않음', 'Any room or not set')),
      k.bound && row(tr('바인드', 'Bound'), typeof k.bound === 'string' ? h('code', {class: 'mono'}, k.bound) : tr('예', 'Yes')),
      row(tr('만든 때', 'Created'), timeText(k.createdAt)),
      row(tr('마지막 사용', 'Last used'), k.lastUsedAt === null ? tr('아직 없음', 'Not yet') : [dates.stamp(k.lastUsedAt), h('span', {class: 'hint'}, tr(' · 1시간마다 적음', ' · noted once an hour'))]),
      row(tr('만료', 'Expires'), k.expiresAt === null ? tr('만료 없음', 'No expiry') : dates.stamp(k.expiresAt)),
      row(tr('키 ID', 'Key ID'), h('code', {class: 'mono', title: tr('키 값이 아닌 ID입니다.', 'An ID, not the key value.')}, shortId(k.id)))),
    live && h('div', {class: 'actions'},
      h('button', {type: 'button', class: 'sm danger', 'data-ops-key': `key-revoke:${k.id}`, 'data-key-revoke': k.id,
        'aria-busy': keys.busy === `key-revoke:${k.id}` ? 'true' : null, disabled: !!keys.busy, on: {click: () => revokeKey(k.id)}},
        icon('x', 14), tr('키 취소…', 'Revoke key…'), h('span', {class: 'sr'}, `, ${name}`))));
}
function buildKeys() {
  const all = keys.data || [];
  const live = all.filter(keyLive), old = all.filter(k => !keyLive(k));
  const head = h('div', {class: 'dot-head'},
    h('span', {class: 'dot-ic'}, icon('key', 20)),
    h('div', {class: 'dot-title'},
      h('div', {class: 'dot-title-row'},
        h('h2', {class: 'sub', id: 'keys-title', tabindex: '-1'}, tr('에이전트·리드 키', 'Agent and lead keys')),
        h('span', {class: 'badge dot-ext'}, tr('서버 PC 전용', 'Server PC only'))),
      h('p', {class: 'hint dot-line', id: 'keys-line'}, keys.data
        ? (en ? `${plural(live.length, 'active key', 'active keys')}` : `사용 중인 키 ${live.length}개`)
        : tr('루트 키를 뺀 에이전트 키와 리드 키입니다. 새어 나갔거나 더 쓰지 않으면 여기서 취소합니다.', 'Agent and lead keys, without the root key. Revoke one here if it leaked or is no longer used.'))));
  const body = h('div', {class: 'dot-body stack', id: 'keys-body'},
    h('p', {class: 'hint', id: 'keys-cli'}, tr('새 키는 코딩 도구가 만듭니다. 위의 로컬 리드 키를 켜고 ‘이 PC 에이전트’에서 마당 스킬을 설치한 뒤, Codex나 T3 Code, Paseo 대화에서 “마당 방에 에이전트를 등록해 줘”라고 하세요.',
      'A coding tool makes new keys. Turn on local lead keys above, install the Madang skill under This PC agents, then ask in a Codex, T3 Code or Paseo conversation: “Enroll an agent in a Madang room.”')),
    h('div', {class: 'dot-status-row'},
      h('h3', {class: 'field'}, tr('키', 'Keys')),
      h('p', {class: 'hint dot-status', id: 'keys-status', role: 'status', 'data-tone': keys.err ? 'bad' : null},
        keys.loading ? h('span', {}, h('span', {class: 'spin', 'aria-hidden': 'true'}), ' ', tr('읽는 중…', 'Reading…'))
          : keys.err ? h('span', {}, tr('읽지 못했습니다. ', 'Could not read. '), keys.err)
            : keys.at ? (en ? `Read at ${dates.clock(keys.at)}` : `${dates.clock(keys.at)}에 읽음`) : null),
      h('button', {type: 'button', class: 'sm quiet', 'data-ops-key': 'keys-refresh', id: 'keys-refresh', 'aria-busy': keys.loading ? 'true' : null,
        on: {click: () => { if (!keys.loading) loadKeys(); }}}, icon('refresh', 14), tr('새로 고침', 'Refresh'))),
    keys.note && h('p', {class: 'ins-msg', id: 'keys-msg', role: 'status', 'data-tone': keys.note.tone || null}, keys.note.text),
    keys.data && (live.length ? h('ul', {class: 'dot-labels lead-leases', id: 'keys-list'}, live.map(keyItem))
      : h('p', {class: 'hint', id: 'keys-none'}, tr('사용 중인 에이전트·리드 키가 없습니다.', 'No agent or lead key is in use.'))),
    old.length > 0 && h('details', {class: 'more', id: 'keys-old', open: keys.showOld, on: {toggle: e => { keys.showOld = e.target.open; }}},
      h('summary', {'data-ops-key': 'keys-old'}, en ? `Revoked or expired: ${old.length}` : `취소되었거나 만료된 키 ${old.length}개`),
      h('ul', {class: 'dot-labels lead-leases'}, old.map(keyItem))),
    h('details', {class: 'more', id: 'keys-release', open: keys.showRelease || !!keys.labelErr, on: {toggle: e => { keys.showRelease = e.target.open; }}},
      h('summary', {'data-ops-key': 'keys-release'}, tr('이름이 이미 쓰이고 있다고 나올 때', 'When a name is said to be taken')),
      h('p', {class: 'hint', id: 'keys-label-hint'}, tr('끝난 리드의 이름(라벨)이 풀리지 않아 다시 쓸 수 없을 때, 여기에 그 이름을 적고 해제하세요.', 'If the name (label) of a lead that ended is still held and cannot be reused, enter it here and release it.')),
      h('div', {class: 'row'},
        h('input', {type: 'text', id: 'keys-label', class: 'mono', value: keys.label, maxlength: 64, autocomplete: 'off', spellcheck: 'false',
          placeholder: tr('라벨', 'Label'), 'aria-label': tr('해제할 라벨', 'Label to release'), 'data-ops-key': 'keys-label',
          'aria-invalid': keys.labelErr ? 'true' : null, 'aria-describedby': keys.labelErr ? 'keys-label-hint keys-label-err' : 'keys-label-hint',
          on: {input: e => { keys.label = e.target.value; }, keydown: e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); releaseLabel(); } }}}),
        h('button', {type: 'button', class: 'sm', id: 'keys-label-release', 'data-ops-key': 'keys-label-release', disabled: !!keys.busy,
          'aria-busy': keys.busy === 'label-release' ? 'true' : null, on: {click: releaseLabel}}, tr('라벨 해제…', 'Release label…'))),
      keys.labelErr && h('p', {class: 'hint', id: 'keys-label-err', 'data-tone': 'bad'}, keys.labelErr)));
  return [head, body];
}
function keysCard() {
  keysSync();
  keysEl = h('section', {class: 'card dot-hub ops-hub', id: 'keys-hub', 'aria-labelledby': 'keys-title'});
  add(keysEl, buildKeys());
  // Keys are made outside this page, so whoever comes back sees the list as it is now.
  if (Date.now() - keys.at > 10000) keys.tried = false;
  queueMicrotask(maybeLoadKeys);
  return keysEl;
}
