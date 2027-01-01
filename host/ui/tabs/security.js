// 마당 PC 설정 — Security and devices: browsers that wait, registered devices, the master password and emergency
// actions (owner PC only).
import {$, MODES, confirmDialog, dates, en, focusOn, h, icon, plural, redrawOne, refill, str, tr, when, writeClipboard} from '../core/dom.js';
import {S, fieldError, fieldFixed, page} from '../core/store.js';
import {api, change, errText, know, reads} from '../core/api.js';
import {dotOrigin, dotTab} from './menu.js';

// ---------- security and registered devices (owner PC only) ----------

// POST /local/security returns one snapshot; every action returns the updated snapshot. Only the
// fields below are ever sent, and passwords live only in the two inputs until the request is made.
const ACCESS = [
  // The same four, in the same words, as in the work console (src/console/trust.js.txt).
  ['approve', tr('작업 지시와 승인', 'Assign and approve'), tr('승인하고, 새 기기와 Dot을 허용하고, 프로젝트와 방을 관리합니다.', 'Approves, lets new devices and Dots in, and manages projects and rooms.')],
  ['work', tr('작업 지시', 'Assign tasks'), tr('파일 수정도 맡깁니다. 승인은 다른 기기에서 합니다.', 'Can assign file changes too. Approvals happen on another device.')],
  ['read', tr('질문·분석', 'Ask and analyze'), tr('질문과 분석만 맡깁니다. 파일은 바꾸지 못합니다.', 'Questions and analysis only. No file changes.')],
  ['view', tr('기록만 보기', 'View only'), tr('기록과 결과만 봅니다.', 'Sees history and results only.')],
];
const accessName = v => (ACCESS.find(a => a[0] === v) || [v, v])[1];
const SEC_EVENTS = {
  approve: tr('허용', 'Allowed'), deny: tr('거절', 'Denied'), remove: tr('기기 삭제', 'Device removed'), disconnect: tr('커넥터 연결 해제', 'Connector disconnected'), 'remove-passkey': tr('패스키 삭제', 'Passkey deleted'),'require-passkey':tr('승인 시 패스키 확인 켬', 'Passkey check on approval turned on'),'optional-passkey':tr('승인 시 패스키 확인 끔', 'Passkey check on approval turned off'),
  accept: tr('새 연결 요청 받기 시작', 'New connection opened'), lock: tr('원격 접속 잠금', 'Remote access locked'), unlock: tr('잠금 해제', 'Unlocked'), 'logout-all': tr('모든 기기 로그아웃', 'All devices signed out'),
  recover: tr('마스터 비밀번호 설정', 'Master password set'), login: tr('로그인', 'Signed in'), logout: tr('로그아웃', 'Signed out'), request: tr('등록 요청', 'Registration requested'),
};
// How often an open tab reads the snapshot again: a new registration request shows promptly. The overview asks oftener while it
// waits for the first browser to sign in.
const secEvery = () => S.tab === 'security' ? 6000 : S.sec && !S.sec.devices.length ? 10000 : 60000;
let secTimer = 0;
let secTick = 0;
// What is drawn anew with every snapshot stands above (secBox) and below (secEnd) the password form, which is not.
let secBox = null, secEnd = null;
const snaps = reads(() => S.status?.origin);
let secReading = 0;
// Nothing could be read yet. Until then there is no word about it but that it is being read.
let secMissed = false;
const secPick = new Map();   // request id -> chosen access (browser), kept across redraws

// ---------- the snapshot ----------

const arr =v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && typeof x.id === 'string') : [];
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : 0;
function readSec(r) {
  if (!r || typeof r !== 'object' || !Array.isArray(r.requests)) return null;
  return {
    locked: r.locked === true, confirmPasskey:r.confirmPasskey === true,
    // Browsers that wait to be let in.
    requests: arr(r.requests)
      .map(q => ({id: q.id, name: str(q.name), code: str(q.code).replace(/\D/g, ''), createdAt: num(q.createdAt), expiresAt: num(q.expiresAt)})),
    // Dots that wait, which are answered in the ‘New connection’ window.
    dots: arr(r.accept?.requests).map(q => ({id: q.id, app: str(q.app), code: str(q.code).replace(/\D/g, '')})),
    devices: arr(r.devices).map(d => ({id: d.id, name: str(d.name), access: str(d.access), createdAt: num(d.createdAt), lastUsed: num(d.lastUsed)})),
    // The connected Dots by label.
    connectors: arr(r.connectors).map(c => ({id: c.id, name: str(c.name)})),
    passkeys: arr(r.passkeys).map(p => ({id: p.id, name: str(p.name)})),
    events: (Array.isArray(r.events) ? r.events : []).filter(e => e && typeof e === 'object').slice(0, 30)
      .map(e => ({at: num(e.at), action: str(e.action), name: str(e.name)})),
  };
}
/** How many browsers and Dots wait to be let in. */
export const secWaiting = () => S.sec ? S.sec.requests.filter(q => q.expiresAt > Date.now()).length + S.sec.dots.length : 0;
const ago = ms => ms ? when(new Date(ms)) : '';
export const codeText = c => c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c;
export function leftText(ms) {
  const s = Math.ceil((ms - Date.now()) / 1000);
  if (s <= 0) return tr('만료됨', 'Expired');
  if (en) return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s left` : `${s} s left`;
  return s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초 남음` : `${s}초 남음`;
}

function takeSecurity(r) {
  const snap = readSec(r);
  if (!snap) return false;
  const shown = () => JSON.stringify([S.sec, S.secErr]), before = shown(), locked = S.sec?.locked;
  Object.assign(S, {sec: snap, secErr: '', secLost: false});
  const live = new Set(snap.requests.map(q => q.id));
  for (const id of [...secPick.keys()]) if (!live.has(id)) secPick.delete(id);
  page.syncRequestBadges();
  if (shown() !== before) drawSnapshot();
  // A lock holds every Dot up as well.
  if (locked !== undefined && locked !== snap.locked) dotTab.loadDot({quiet: true});
  return true;
}
// Whatever shows the snapshot.
function drawSnapshot() {
  drawSecurity();
  page.drawConsoleWay();
  redrawOne('sec-tile', securityTile);
}
// The snapshot is about one server: another one starts without.
let secOrigin = '';
export function secStatusChanged() {
  const {origin} = S.status, known = !!(S.sec || S.secErr);
  if (origin === secOrigin) return;
  secOrigin = origin;
  if (!known) return;
  Object.assign(S, {sec: null, secErr: '', secLost: false});
  secMissed = false;
  secPick.clear();
  drawSnapshot();
  loadSecurity({quietErr: true});
}

/** The answer: whether it could be read, by this one or by one that was asked for after it. */
export async function loadSecurity({quietErr = false} = {}) {
  if (!page.ownerSecurity()) return true;
  secReading++;
  const fail = (text, lost = false) => { S.secErr = text; S.secLost = lost; drawSecurity(); };
  try {
    const r = await snaps.ask(() => api('security', {}));
    if (r === undefined || takeSecurity(r)) return true;
    if (!quietErr) fail(tr('보안 상태를 읽지 못했습니다.', 'Could not read the security status.'));
  } catch (e) {
    // Another PC has become the owner PC: said also when nobody asked, as nothing else here works any more.
    const lost = e?.kind === 'not_owner';
    if (lost) S.sec = null;
    if (lost || !quietErr) fail(errText(e), lost);
  } finally {
    secReading--;
  }
  if (!S.sec) { secMissed = true; redrawOne('sec-tile', securityTile); }
  return false;
}

// Polls only while a tab that shows the snapshot is open and the window is visible; the countdown ticks each second.
const polls = () => S.mode === 'manage' && page.ownerSecurity() && ['home', 'security'].includes(S.tab);
export function syncSecurityPoll() {
  secTick = 0;
  if (!polls()) { clearInterval(secTimer); secTimer = 0; return; }
  if (secTimer) return;
  secTimer = setInterval(() => {
    if (!polls()) { syncSecurityPoll(); return; }
    for (const el of document.querySelectorAll('[data-expires]')) {
      const ms = Number(el.dataset.expires);
      el.textContent = leftText(ms);
      if (ms <= Date.now()) el.closest('.sec-req')?.querySelectorAll('button[data-approve]').forEach(b => { b.disabled = true; });
    }
    secTick += 1;
    if (secTick * 1000 >= secEvery() && !S.op && !secReading && document.visibilityState === 'visible') { secTick = 0; loadSecurity({quietErr: true}); }
  }, 1000);
}

/** One action for the server the snapshot is about, which is answered with the new one. shows(): whether the snapshot tells that it was
  * done. The rest is for change() in core/api.js. */
export const secAction = (body, {shows, ...how}) => change(snaps, 'security', {seen: {origin: S.status.origin}, now: () => ({origin: S.status.origin}),
  body: ({origin}) => ({...(typeof body === 'function' ? body() : body), origin}),
  apply(r) {
    if (!takeSecurity(r)) throw new Error(tr('보안 상태를 받지 못했습니다. 다시 확인해 주세요.', 'No security status was received. Please check again.'));
    return true;
  },
  check: async () => await loadSecurity({quietErr: true}) ? !!shows?.() : undefined, ...how});

// Same look as the overview tiles; replaced in place when a snapshot arrives.
export function securityTile() {
  const s = S.sec;
  const pending = secWaiting();
  const value = !s ? (secMissed ? tr('확인 필요', 'Needs checking') : tr('읽는 중…', 'Reading…')) : s.locked ? tr('잠김', 'Locked') : (en ? plural(s.devices.length, 'registered browser', 'registered browsers') : `등록한 브라우저 ${s.devices.length}대`);
  const sub = pending ? (en ? `${pending} waiting to be let in` : `허용 대기 ${pending}건`) : s ? (s.locked ? tr('원격 접속이 막혀 있습니다', 'Remote access is blocked') : tr('원격 접속 열림', 'Remote access open')) : null;
  return h('button', {type: 'button', class: 'tile', id: 'sec-tile', on: {click: () => page.openRequested('security')}},
    h('span', {class: 'tile-head'}, icon('lock', 18), tr('보안과 기기', 'Security and devices')),
    h('span', {class: 'tile-value'}, value),
    sub && h('span', {class: 'tile-sub'}, sub));
}

// The master password section: one home for making it and for setting a new one when it is forgotten.
let pwSlot = null, pwKind = '';
export function drawPassword() {
  if (!pwSlot) return;
  const kind = !S.sec ? '' : S.status?.ownerPending === true ? 'new' : 'reset';
  if (kind === pwKind) return;
  pwKind = kind;
  // Rebuilt only when what it offers changes, so typed passwords are never wiped by a poll.
  pwSlot.hidden = !kind;
  refill(pwSlot, kind && [h('h2', {class: 'sub', id: 'sec-pw-title', tabindex: '-1'}, icon('key', 18), tr('마스터 비밀번호', 'Master password')),
    h('p', {class: 'hint'}, tr('작업 콘솔에 로그인할 때와, 패스키가 없는 기기에서 새 기기나 Dot을 허용할 때 씁니다.', 'For signing in to the work console, and for letting in a device or a Dot from a device without a passkey.')),
    passwordCard()]);
}

/** Straight to the field of the master password, as soon as the tab has it. */
let toPassword = false;
export function openPassword() {
  toPassword = true;
  page.openRequested('security');
  showPassword();
}
function showPassword() {
  const field = toPassword && $('#sec-pw');
  if (!field) return;
  toPassword = false;
  field.scrollIntoView({block: 'center'});
  focusOn(field, $('#tab-security'));
}

// Emergency, from the mildest: sign every browser out, lock remote access, disconnect every Dot at once.
function emergencyCard(s) {
  const lockBtn = !s.locked && h('button', {type: 'button', class: 'danger', 'data-key': 'sec-lock', on: {click: () => secAction({action: 'lock'}, {
    ask: () => confirmDialog({
      title: tr('원격 접속을 잠글까요?', 'Lock remote access?'),
      body: [tr('작업 콘솔(웹) 접속을 막고 모든 로그인을 끝냅니다. 이 PC에서만 풀 수 있습니다. 기기 분실이나 이상한 접속 때 쓰세요.', 'Blocks the work console (web) and ends every sign-in. Only this PC can unlock it. Use it for a lost device or suspicious access.'),
        tr('잠긴 동안 모든 Dot과 ChatGPT 커넥터(OAuth) 접근도 멈춥니다. 연결과 승인은 지우지 않으므로 잠금을 풀면 그대로 돌아옵니다.', 'While locked, every Dot and ChatGPT connector (OAuth) access pauses too. Connections and approvals are kept, so they come back when you unlock.')],
      ok: tr('원격 접속 잠그기', 'Lock remote access'), danger: true,
    }),
    wait: {text: tr('원격 접속을 잠그는 중…', 'Locking remote access…'), btn: lockBtn}, shows: () => S.sec.locked, done: () => tr('원격 접속을 잠갔습니다.', 'Remote access is locked.')})}},
    icon('lock', 16), tr('원격 접속 잠그기', 'Lock remote access'));
  const outBtn = !s.locked && h('button', {type: 'button', class: 'danger', 'data-key': 'sec-logout', on: {click: () => secAction({action: 'logout-all'}, {
    ask: () => confirmDialog({
      title: tr('모든 기기에서 로그아웃할까요?', 'Sign out on all devices?'),
      body: tr('열려 있는 작업 콘솔 로그인을 모두 끝냅니다. 각 기기에서 다시 로그인해야 합니다.', 'Ends every open work console sign-in. Each device must sign in again.'),
      ok: tr('모든 기기 로그아웃', 'Sign out all devices'), danger: true,
    }),
    wait: {text: tr('모든 기기에서 로그아웃하는 중…', 'Signing out on all devices…'), btn: outBtn}, done: () => tr('모든 기기에서 로그아웃했습니다.', 'Signed out on all devices.')})}},
    icon('logout', 16), tr('모든 기기 로그아웃', 'Sign out all devices'));
  const allBtn = h('button', {type: 'button', class: 'danger', id: 'sec-revoke-all', 'data-key': 'sec-revoke-all', on: {click: () => revokeAllDots(allBtn)}},
    icon('x', 16), tr('모든 Dot 연결 해제', 'Disconnect all Dots'));
  return h('section', {class: 'card danger-zone stack tight', id: 'sec-emergency', 'aria-labelledby': 'sec-emergency-title'},
    h('h2', {class: 'sub', id: 'sec-emergency-title'}, icon('alert', 18), tr('비상 조치', 'Emergency')),
    !s.locked && h('p', {}, tr('모든 기기 로그아웃: 작업 콘솔 로그인을 모두 끝냅니다. 등록은 남으므로 다시 로그인하면 됩니다.', 'Sign out all devices: ends every work console sign-in. Registrations stay, so signing in again is enough.')),
    h('p', {}, s.locked
      ? tr('원격 접속이 잠겨 있습니다. 위의 ‘잠금 풀기’로 풀면 기기와 Dot 연결이 그대로 돌아옵니다.', 'Remote access is locked. Unlock above and devices and Dot connections come back as they were.')
      : tr('원격 접속 잠금: 작업 콘솔과 모든 Dot·ChatGPT 커넥터(OAuth) 접근을 잠시 멈춥니다. 연결과 승인은 지우지 않아, 이 PC에서 풀면 그대로 돌아옵니다.',
        'Lock remote access: pauses the work console and every Dot and ChatGPT connector (OAuth) access. Connections and approvals are kept and come back when you unlock on this PC.')),
    h('p', {}, tr('모든 Dot 연결 해제: 이 서버의 모든 Dot 연결과 구독을 끊고, Dot 작업자를 모두 끝냅니다. 되돌릴 수 없으며, 다시 쓰려면 ChatGPT에서 하나씩 다시 연결해야 합니다.',
      'Disconnect all Dots: ends every Dot connection and subscription on this server and ends Dot workers on Madang’s side. It cannot be undone; to use a Dot again, reconnect each one in ChatGPT.')),
    h('div', {class: 'actions'}, outBtn, lockBtn, allBtn));
}
const revokeAllDots = btn => change(null, 'dot-revoke-all', {seen: {origin: dotOrigin()}, now: () => ({origin: dotOrigin()}), body: v => v,
  ask: () => confirmDialog({
    title: tr('모든 Dot 연결을 해제할까요?', 'Disconnect all Dots?'),
    body: [tr('이 서버에 연결된 모든 Dot의 연결과 구독, 대기 중인 전달이 끝납니다. Dot 작업자는 모두 종료되고, 작업 중이던 일은 결과 없이 끝납니다. Dot 안에서 멈췄는지는 확인할 수 없습니다.',
      'Every Dot connected to this server loses its connection, subscriptions and pending deliveries. Dot workers all end, and busy ones end without a result; whether they stopped inside the Dot cannot be checked.'),
      tr('되돌릴 수 없습니다. 다시 쓰려면 ChatGPT에서 하나씩 다시 연결하고 승인해야 합니다.', 'This cannot be undone. To use one again, reconnect and approve each in ChatGPT.'),
      tr('잠시 멈추기만 하려면 ‘원격 접속 잠그기’를 쓰세요.', 'To pause only, use ‘Lock remote access’.')],
    ok: tr('모든 Dot 연결 해제', 'Disconnect all Dots'), danger: true,
  }),
  wait: {text: tr('모든 Dot의 연결을 해제하는 중…', 'Disconnecting all Dots…'), btn},
  async check() { dotTab.forgetDot(); return await loadSecurity({quietErr: true}) ? !S.sec?.connectors.length : undefined; },
  done: () => tr('모든 Dot의 연결을 해제했습니다. Dot 탭에서 상태를 확인하세요.', 'All Dots were disconnected. Check the status in the Dot tab.')});

export function securityPanel() {
  secBox = h('div', {class: 'stack loose'});
  secEnd = h('div', {class: 'stack loose', hidden: true});
  pwSlot = h('section', {class: 'card stack tight sec-pw', id: 'sec-pw-card', 'aria-labelledby': 'sec-pw-title', hidden: true});
  pwKind = '';
  drawSecurity();
  loadSecurity();
  return h('div', {class: 'stack loose'}, secBox, pwSlot, secEnd);
}

function drawSecurity() {
  if (!secBox) return;
  drawPassword();
  const s = S.sec;
  secEnd.hidden = !s;
  if (!s) {
    refill(secBox, S.secErr
      ? h('div', {class: 'callout'}, icon('alert', 18), h('div', {class: 'stack tight'},
        h('span', {}, S.secErr),
        h('div', {class: 'actions'}, h('button', {type: 'button', class: 'sm', 'data-key': 'sec-retry', on: {click: () => loadSecurity()}}, icon('refresh', 14), tr('다시 확인', 'Check again')),
          S.secLost && /^https:/.test(str(S.status?.origin)) && h('button', {type: 'button', class: 'sm primary', id: 'sec-own', 'data-key': 'sec-own', on: {click: () => { if (!S.op) page.startWizard(null, {own: true}); }}},
            icon('cloud', 14), tr('이 PC를 주인 PC로 등록', 'Make this PC the owner PC')))))
      : h('p', {class: 'hint'}, tr('보안 상태를 불러오는 중…', 'Loading the security status…')));
  } else {
    // In the order of use: what waits, who is in, the password, then what is seldom needed.
    refill(secBox, s.locked && lockedCard(), waitingCard(s), devicesCard(s));
    refill(secEnd, eventsCard(s), emergencyCard(s));
  }
  showPassword();
}

function lockedCard() {
  const btn = h('button', {type: 'button', class: 'primary', 'data-key': 'sec-unlock', on: {click: () => unlock(btn)}}, icon('unlock', 16), tr('잠금 풀기', 'Unlock'));
  return h('div', {class: 'card sec-state locked stack tight'},
    h('h2', {class: 'sub'}, icon('lock', 18), tr('원격 접속이 잠겨 있습니다', 'Remote access is locked')),
    h('p', {}, tr('작업 콘솔(웹)과 모든 Dot·ChatGPT 커넥터가 들어올 수 없습니다. 연결과 승인은 그대로이므로 풀면 돌아옵니다. 이 화면은 그대로 씁니다.', 'The work console (web) and every Dot and ChatGPT connector cannot get in. Connections and approvals are kept and come back when you unlock. This screen still works.')),
    h('div', {class: 'actions'}, btn));
}

export const unlock = btn => secAction({action: 'unlock'}, {wait: {text: tr('잠금을 푸는 중…', 'Unlocking…'), btn}, shows: () => !S.sec.locked,
  done: () => tr('잠금을 풀었습니다. 등록한 기기에서 다시 로그인할 수 있습니다.', 'Unlocked. Registered devices can sign in again.')});

// Whatever is new shows six digits: a browser is allowed here, a Dot in the ‘New connection’ window, where it also gets its name.
function waitingCard(s) {
  const n = s.requests.length + s.dots.length;
  if (!n) return h('section', {class: 'card stack tight', id: 'sec-waiting', 'aria-labelledby': 'sec-req-title'},
    h('h2', {class: 'sub', id: 'sec-req-title'}, icon('shield', 18), tr('새로 들어오는 것은 번호를 확인하고 허용합니다', 'Everything new is let in by its number')),
    h('p', {}, tr('지금 기다리는 것이 없습니다. 새 브라우저에서 작업 콘솔에 로그인하거나 새 Dot을 연결하면 여기에 여섯 자리 번호가 나타납니다.',
      'Nothing is waiting. When a new browser signs in to the work console or a new Dot connects, its six digits appear here.')),
    h('p', {class: 'hint'}, tr('‘작업 지시와 승인’ 권한으로 등록한 기기에서도 허용할 수 있습니다. 이 PC의 브라우저는 ‘작업 콘솔 열기’로 열면 저절로 등록됩니다.',
      'A device registered with ‘Assign and approve’ can allow it too. On this PC, ‘Open the work console’ registers the browser by itself.')));
  return h('section', {class: 'requests stack tight', id: 'sec-waiting', 'aria-labelledby': 'sec-req-title'},
    h('h2', {class: 'sub', id: 'sec-req-title'}, icon('alert', 18), en ? `Waiting to be let in: ${n}` : `허용을 기다리는 것 ${n}건`),
    h('p', {class: 'hint'}, tr('그 화면의 번호와 같으면 허용하세요. 직접 요청하지 않았다면 거절하세요.', 'Allow it if its own screen shows the same number. If you did not ask for it, deny it.')),
    s.dots.length > 0 && h('ul', {class: 'sec-items', id: 'sec-dots'}, s.dots.map(q => h('li', {},
      h('span', {class: 'req-ic'}, icon('plug', 18)),
      h('span', {class: 'req-text'}, h('strong', {}, tr('새 Dot · ', 'New Dot · '), h('span', {class: 'mono'}, codeText(q.code))), q.app && h('span', {class: 'hint'}, q.app)),
      h('span', {class: 'req-actions'}, h('button', {type: 'button', class: 'sm primary', 'data-key': `dc-${q.id}`, on: {click: () => dotTab.showConnect()}},
        tr('확인하고 허용', 'Check and allow'), icon('chevron', 14)))))),
    s.requests.length > 0 && h('ul', {class: 'sec-list'}, s.requests.map(q => requestItem(q))));
}

function requestItem(q) {
  const name = q.name || tr('이름 없는 브라우저', 'Unnamed browser');
  const level = () => secPick.get(q.id) || 'approve';
  const allowBtn = h('button', {type: 'button', class: 'sm primary', 'data-key': `ra-${q.id}`, 'data-approve': '', disabled: q.expiresAt <= Date.now(), 'aria-label': en ? `Allow ${name}` : `${name} 허용`,
    on: {click: () => {
      const access = level();
      secAction({action: 'approve', id: q.id, access}, {wait: {text: tr('허용하는 중…', 'Allowing…'), btn: allowBtn, hold: item},
        done: () => en ? `Allowed ‘${name}’ with ‘${accessName(access)}’ access.` : `‘${name}’에 ‘${accessName(access)}’ 권한을 허용했습니다.`});
    }}}, icon('check', 14), tr('허용', 'Allow'));
  const denyBtn = h('button', {type: 'button', class: 'sm', 'data-key': `rd-${q.id}`, 'aria-label': en ? `Deny ${name}` : `${name} 거절`, on: {click: () => secAction({action: 'deny', id: q.id}, {
    wait: {text: tr('요청을 거절하는 중…', 'Denying the request…'), btn: denyBtn}, done: () => tr('요청을 거절했습니다.', 'The request was denied.')})}}, tr('거절', 'Deny'));
  // What the chosen level means on this PC, where its permission lets something run without asking.
  const note = h('div', {class: 'sec-impact', id: 'impact-' + q.id, role: 'status', 'aria-live': 'polite', 'data-tone': 'warn'});
  const sync = () => {
    const mode = S.status.permission, direct = ['agent', 'access'].includes(mode), [, title, effect] = MODES.find(m => m[0] === mode);
    const text = !['work', 'approve'].includes(level()) || !direct && !['develop', 'full'].includes(mode) ? null
      : direct && level() === 'work' ? tr(`이 PC 권한이 ‘${title}’인 동안 이 브라우저에서는 이 PC의 에이전트에게 일을 맡길 수 없습니다. 맡기려면 ‘작업 지시와 승인’을 고르세요.`,
        `While this PC’s permission is ‘${title}’, this browser cannot give work to the agents on this PC. Choose ‘Assign and approve’ if it should.`)
      : tr(`이 PC 권한은 ‘${title}’입니다. 이 브라우저에서 맡긴 일에도 적용됩니다: ${effect}`, `This PC’s permission is ‘${title}’. It also holds for work given from this browser: ${effect}`);
    note.hidden = !text;
    note.replaceChildren(...(text ? [icon('alert', 17), h('span', {}, text)] : []));
  };
  sync();
  allowBtn.setAttribute('aria-describedby', note.id);
  const item = h('li', {class: 'sec-req'},
    h('div', {class: 'sec-req-head'},
      h('span', {class: 'req-ic'}, icon('browser', 18)),
      h('span', {class: 'req-text'}, h('strong', {class: 'sec-name'}, name), h('span', {class: 'hint'}, ago(q.createdAt))),
      h('span', {class: 'code-left', 'data-expires': String(q.expiresAt)}, leftText(q.expiresAt))),
    h('p', {class: 'code sec-code', 'aria-label': `${tr('확인 번호', 'Confirmation number')} ${q.code.split('').join(' ')}`}, codeText(q.code)),
    h('fieldset', {class: 'sec-access'},
      h('legend', {}, tr('이 브라우저가 할 수 있는 일', 'What this browser may do')),
      ACCESS.map(([v, t, desc]) => h('label', {class: 'mode-card'},
        h('input', {type: 'radio', name: `acc-${q.id}`, value: v, checked: level() === v, 'data-key': `rp-${q.id}-${v}`,
          on: {change: () => { secPick.set(q.id, v); sync(); }}}),
        h('span', {class: 'mode-text'}, h('span', {class: 'mode-title'}, t), h('span', {class: 'mode-desc'}, desc))))),
    note,
    h('div', {class: 'actions'}, denyBtn, allowBtn));
  return item;
}

function itemRow({key, ic, name, meta, btnText, confirm, body, shows, done}) {
  const btn = h('button', {type: 'button', class: 'sm danger', 'data-key': key, 'aria-label': en ? `${btnText} ${name}` : `${name} ${btnText}`, on: {click: () => secAction(body, {
    ask: () => confirmDialog({...confirm, danger: true}), wait: {text: tr('처리하는 중…', 'Working…'), btn}, shows, done: () => done})}}, btnText);
  return h('li', {},
    h('span', {class: 'req-ic'}, icon(ic, 18)),
    h('span', {class: 'req-text'}, h('strong', {class: 'sec-name'}, name), meta && h('span', {class: 'hint'}, meta)),
    h('span', {class: 'req-actions'}, btn));
}

function devicesCard(s) {
  const empty = t => h('p', {class: 'hint'}, t);
  const verify = h('button', {type: 'button', class: 'sm', 'data-key': 'sec-passkey-confirm', on: {click: () => secAction({action: s.confirmPasskey ? 'optional-passkey' : 'require-passkey'}, {
    wait: {text: tr('승인 설정을 저장하는 중…', 'Saving the approval setting…'), btn: verify}, shows: () => S.sec.confirmPasskey !== s.confirmPasskey,
    done: () => tr('승인 설정을 저장했습니다.', 'The approval setting is saved.')})}},
    s.confirmPasskey ? tr('승인 시 패스키 확인 끄기', 'Turn off passkey check on approval') : tr('승인 시 패스키 확인 켜기', 'Turn on passkey check on approval'));
  return h('section', {class: 'card stack', 'aria-labelledby': 'sec-dev-title'},
    h('h2', {class: 'sub', id: 'sec-dev-title'}, icon('monitor', 18), tr('등록한 브라우저와 패스키', 'Registered browsers and passkeys')),
    h('div', {class: 'stack tight'},
      h('h3', {class: 'field'}, en ? `Browsers: ${s.devices.length}` : `브라우저 ${s.devices.length}대`),
      s.devices.length ? h('ul', {class: 'sec-items'}, s.devices.map(d => itemRow({
        key: `dv-${d.id}`, ic: 'browser', name: d.name || tr('이름 없는 브라우저', 'Unnamed browser'), btnText: tr('삭제', 'Remove'),
        meta: (en
          ? [`${accessName(d.access)} access`, d.createdAt && `registered ${ago(d.createdAt)}`, d.lastUsed ? `last used ${ago(d.lastUsed)}` : 'not used yet']
          : [`${accessName(d.access)} 권한`, d.createdAt && `${ago(d.createdAt)} 등록`, d.lastUsed ? `마지막 사용 ${ago(d.lastUsed)}` : tr('아직 쓰지 않음', 'Not used yet')]).filter(Boolean).join(' · '),
        confirm: {title: tr('이 기기를 삭제할까요?', 'Remove this device?'), body: en ? `‘${d.name || 'Unnamed browser'}’ will be signed out. To use it again, it has to be let in by its number.` : `‘${d.name || '이름 없는 브라우저'}’ 기기는 곧바로 로그아웃되며, 다시 쓰려면 로그인한 뒤 번호를 확인받아야 합니다.`, ok: tr('삭제', 'Remove')},
        body: {action: 'remove', id: d.id}, shows: () => !S.sec.devices.some(x => x.id === d.id), done: tr('기기를 삭제했습니다.', 'The device was removed.'),
      }))) : empty(tr('등록한 브라우저가 없습니다.', 'No browsers registered.')),
      s.devices.length > 0 && empty(tr('권한을 바꾸려면 여기서 삭제한 뒤 그 브라우저에서 다시 로그인하고, 허용할 때 새 권한을 고르세요.', 'To change its access, remove it here, sign in again in that browser and choose the new access when you allow it.'))),
    h('div', {class: 'stack tight'},
      h('h3', {class: 'field'}, en ? `Passkeys: ${s.passkeys.length}` : `패스키 ${s.passkeys.length}개`),
      s.passkeys.length ? h('ul', {class: 'sec-items'}, s.passkeys.map(p => itemRow({
        key: `pk-${p.id}`, ic: 'key', name: p.name || tr('이름 없는 패스키', 'Unnamed passkey'), btnText: tr('삭제', 'Delete'),
        confirm: {title: tr('패스키를 삭제할까요?', 'Delete this passkey?'), body: en ? `‘${p.name || 'Unnamed passkey'}’ can no longer be used to sign in. Signing in with the master password still works.` : `‘${p.name || '이름 없는 패스키'}’로는 더 이상 로그인할 수 없습니다. 마스터 비밀번호 로그인은 그대로 됩니다.`, ok: tr('삭제', 'Delete')},
        body: {action: 'remove-passkey', id: p.id}, shows: () => !S.sec.passkeys.some(x => x.id === p.id), done: tr('패스키를 삭제했습니다.', 'The passkey was deleted.'),
      }))) : empty(tr('패스키가 없습니다. ‘작업 지시와 승인’ 브라우저에서 작업 콘솔의 ‘콘솔 설정 → 패스키 추가’로 등록하세요.', 'No passkeys. Add one with ‘Console settings → Add a passkey’ in the work console, in a browser with ‘Assign and approve’ access.')),
      // A setting without a passkey to ask for would lock the console's approvals.
      (s.passkeys.length > 0 || s.confirmPasskey) && [
        empty(tr('승인 시 패스키 확인을 켜면 콘솔에서 승인할 때마다 패스키를 묻고, 새 기기나 Dot을 허용할 때도 비밀번호 대신 패스키만 받습니다. 자동 허용된 작업에는 적용되지 않습니다.',
          'With the passkey check on, every approval in the console asks for your passkey, and letting in a device or Dot there takes only the passkey, not the password. Auto-allowed tasks are not affected.')),
        h('div', {class: 'actions'}, verify)]));
}

function eventsCard(s) {
  if (!s.events.length) return null;
  return h('details', {class: 'card find sec-events', id: 'sec-events'},
    h('summary', {}, icon('clock', 18), h('span', {}, en ? `Recent security events: ${s.events.length}` : `최근 보안 기록 ${s.events.length}건`), icon('chevron', 18)),
    h('ul', {class: 'sec-log find-body'}, s.events.map(e => h('li', {},
      h('span', {class: 'sec-log-at'}, e.at ? dates.stamp(e.at) : ''),
      h('span', {}, SEC_EVENTS[e.action] || tr('기록', 'Event'), e.name && h('span', {class: 'hint'}, ` · ${e.name}`))))));
}

// The two fields of a new master password, and a made-up one for whoever wants it. What is in them lives here only until it is sent.
export function passwordFields(id) {
  // Two that differ are the fault of both, and one that is edited is not the one that was made and copied.
  const fixed = () => { [first, again].forEach(fieldFixed); made.textContent = ''; };
  const field = (suffix, text) => {
    const input = h('input', {type: 'password', id: id + suffix, 'data-loose': '', autocomplete: 'new-password', maxlength: 256, spellcheck: 'false', autocapitalize: 'off',
      'aria-describedby': `${id}-hint ${id}-made`, on: {input: fixed}});
    return [input, h('div', {class: 'stack tight'}, h('label', {class: 'field', for: id + suffix}, text), input)];
  };
  const [first, firstBox] = field('', tr('새 마스터 비밀번호', 'New master password'));
  const [again, againBox] = field('2', tr('한 번 더 입력', 'Enter it again'));
  const made = h('p', {class: 'hint', id: `${id}-made`, role: 'status'});
  const makeBtn = h('button', {type: 'button', class: 'sm', id: `${id}-make`, on: {click: async () => {
    // 64 letters, so every one is as likely as the others.
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789-_.+*';
    first.value = again.value = [...crypto.getRandomValues(new Uint8Array(32))].map(n => letters[n % 64]).join('');
    first.type = 'text';
    fixed();
    made.textContent = await writeClipboard(first.value) ? tr('만들어서 복사했습니다. 비밀번호 관리자에 저장하세요. 마당은 다시 보여 주지 않습니다.', 'Made and copied. Save it in your password manager. Madang does not show it again.')
      : tr('만들었습니다. 위의 비밀번호를 비밀번호 관리자에 저장하세요. 마당은 다시 보여 주지 않습니다.', 'Made. Save the password above in your password manager. Madang does not show it again.');
  }}}, icon('key', 14), tr('무작위 비밀번호 만들기', 'Make a random password'));
  const bad = (el, msg) => { fieldError(el, msg); return null; };
  return {
    el: h('div', {class: 'stack tight'}, h('div', {class: 'grid2'}, firstBox, againBox),
      h('p', {class: 'hint', id: `${id}-hint`}, tr('16자 이상. 이 PC에 저장하지 않고 서버로 바로 보냅니다.', 'At least 16 characters. Sent straight to the server and not stored on this PC.')),
      h('div', {class: 'actions'}, makeBtn), made),
    /** {password, confirmation}, or null after saying what is wrong. */
    read() {
      const length = [...first.value].length;
      if (!first.value.trim() || length < 16 || length > 128) return bad(first, tr('마스터 비밀번호는 16~128자로 입력하세요.', 'Enter a master password of 16 to 128 characters.'));
      if (first.value !== again.value) return bad(again, tr('두 칸에 입력한 비밀번호가 다릅니다.', 'The two passwords do not match.'));
      return {password: first.value, confirmation: again.value};
    },
    clear() { first.value = again.value = made.textContent = ''; first.type = 'password'; },
    focus: () => first.focus(),
  };
}

function passwordCard() {
  const first = S.status?.ownerPending === true;
  const fields = passwordFields('sec-pw');
  const btn = h('button', {type: 'submit', class: first ? 'primary' : 'danger', id: first ? 'sec-pw-set' : 'sec-pw-reset'}, icon('key', 16), first ? tr('비밀번호 정하기', 'Set the password') : tr('새 비밀번호로 재설정', 'Reset to a new password'));
  return h('form', {class: `stack ${first ? '' : 'danger-zone'}`, novalidate: true, autocomplete: 'off', on: {submit: ev => {
    ev.preventDefault();
    const typed = fields.read();
    if (typed) secAction({action: 'recover', ...typed}, {
      ask: !first && (async () => await confirmDialog({title: tr('마스터 비밀번호를 재설정할까요?', 'Reset the master password?'), body: tr('모든 기기가 로그아웃되고 패스키와 등록한 브라우저가 모두 지워집니다. 다시 로그인해 새로 등록해야 합니다. Dot 연결은 그대로입니다.', 'Every device is signed out, and all passkeys and registered browsers are removed. They have to sign in and be let in again. Dot connections stay.'), ok: tr('새 비밀번호로 재설정', 'Reset to a new password'), danger: true})
        || fields.focus()),
      wait: {text: first ? tr('비밀번호를 정하는 중…', 'Setting the password…') : tr('비밀번호를 바꾸는 중…', 'Changing the password…'), btn, hold: fields.el},
      done() {
        fields.clear();
        know({ownerPending: false});
        return first ? tr('마스터 비밀번호를 정했습니다.', 'The master password is set.') : tr('마스터 비밀번호를 재설정했습니다. 모든 기기가 로그아웃되었습니다.', 'The master password was reset. All devices are signed out.');
      }});
  }}},
    h('h3', {class: 'field'}, first ? tr('마스터 비밀번호 정하기', 'Set the master password') : tr('마스터 비밀번호 재설정', 'Reset the master password')),
    !first && h('p', {}, tr('잊었을 때 새로 정합니다. 모든 기기가 로그아웃되고 패스키와 등록한 브라우저가 지워집니다.', 'Forgot it? Set a new one. Every device is signed out; passkeys and registered browsers are removed.')),
    fields.el,
    h('div', {class: 'actions'}, btn));
}
