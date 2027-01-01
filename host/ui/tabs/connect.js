// 마당 PC 설정 — ‘New connection’: the one window in which a ChatGPT Dot is connected, in three steps that move on by themselves.
import {$, asName, dotMcp, dotPublic, en, h, icon, patch, released, toast, tr, writeClipboard} from '../core/dom.js';
import {S, page} from '../core/store.js';
import {api, change, openConsole, reads, underWay} from '../core/api.js';
import {INS, SHARED_NAME, dotMemo, dotOrigin, dotTab, insErr, insTexts, loadInstructions, memoHint, memoInput, saveMemo, sheet, sheetOf, withMemo} from './menu.js';
import {codeText, leftText, secAction, unlock} from './security.js';

// Opening the window (or pressing ‘New connection’ in its place on the page) lets sign-ins ask this PC for five minutes:
// 'security' {action: 'accept'} -> {accept: {left, requests: [{id, code, app, verified, to}]}, free: [labels]}, signed by the Host.
// {action: 'accept-status'} reads the same, and for {request} whether that approval's Dot is connected and subscribed; it writes nothing on the
// server, and is asked only while the steps are on a visible page. Allowing one names the request and the label together, ends
// the time and refuses the others. A PC that did not create the server cannot do any of it, and shows where it is done.
const POLL = 2;           // seconds
const POLL_FINISH = 4;
const LOW = 60_000;       // from here on the time can be started again, before it has run out
const REST = 1000;        // milliseconds the buttons rest after they changed or moved: a press meant for one never lands on another
const LATE = 180_000;     // an allowed sign-in that has not come through by then does not come any more
const CONNECTOR = 'madang';
const NEW = tr('새 연결', 'New connection');
// One window, or one run of the steps on the page: what is asked for in it is said in it and nowhere else. door: the start of the time.
// memo: what is typed for the new Dot, whichever name it gets; was: the memos on this PC from when that began, so that one written
// meanwhile in another window stays. maybe: {request, label, at}, an approval whose answer was lost.
const anew = () => ({on: false, name: '', pick: '', memo: null, was: {}, until: 0, requests: [], seen: null, rest: 0, free: [], locked: false, busy: '', note: null, maybe: null, done: null,
  sent: {}, ilson: null, tick: 0, low: false, asking: false, door: {busy: '', note: null, looking: false}});
let con = anew();
// What this PC says about the time and the requests, for this window only.
const asks = reads(() => con);
let timer = 0, dialog = null, opening = null, closing = null;
const place = () => dialog || $('#dot-hub #dot-connect');

const left = () => con.until - Date.now();
const resting = () => performance.now() < con.rest;
const starting = () => !!con.door.busy || con.door.looking;
const drawn = my => () => { if (my === con) draw(); };
export const connecting = () => con.on;
/** The steps keep their place on the page until they are closed, and are never there and in the window at once. */
export const connectHere = none => !dialog && (none || con.on);

// ---------- the time and the requests ----------

function rest(my) {
  my.rest = performance.now() + REST;
  setTimeout(async () => { await released(); drawn(my)(); }, REST + 20);
}
function show(my, requests) {
  const was = my.seen, ids = requests.map(q => q.id);
  Object.assign(my, {requests, seen: ids});
  if (!was || was.join() === ids.join()) return;
  rest(my);
  if (ids.some(id => !was.includes(id))) my.note = {came: true, text: tr('연결 요청이 왔습니다.', 'A connection request arrived.')};
  else if (my.note?.came && !ids.length) my.note = null;
}
function take(my, r) {
  const a = r.accept, label = pick(my);
  my.locked = r.locked === true;
  my.until = a.left > 0 ? Date.now() + a.left : 0;
  show(my, a.requests.filter(q => typeof q?.id === 'string' && /^\d{6}$/.test(q.code)));
  if (Array.isArray(r.free)) my.free = r.free.filter(l => typeof l === 'string');
  // The name on the button is another one now.
  if (label && pick(my) !== label) rest(my);
}
// Starts the five minutes, or starts them again. Only that answer names the free names, so one that was lost is asked for once more by
// the owner, unless they are known and the time shows that it has been started.
function accept() {
  const my = con, {origin} = S.status;
  my.low = false;
  return opening = change(null, 'security', {at: my.door, draw: drawn(my), seen: {origin}, now: () => ({origin: S.status.origin}), fresh: () => closing, body: {action: 'accept', origin},
    apply(r) { asks.pass(); take(my, r); return true; },
    // Locked is the one refusal that can be ended here.
    async check() {
      my.door.looking = true;
      try { take(my, await api('security', {action: 'accept-status'})); return my.free.length > 0 && my.until - Date.now() > LOW; }
      finally { my.door.looking = false; drawn(my)(); }
    }});
}
function start(name = '') {
  clearInterval(timer);
  const my = con = Object.assign(anew(), {on: true, name});
  timer = setInterval(second, 1000);
  // Without a press just before, as when Ilson opens this window, the browser would ask first.
  if (navigator.userActivation?.isActive) writeClipboard(dotMcp(dotOrigin())).then(ok => { if (my === con) { if (ok) copied('address'); draw(); } });
  api('ilson-connect', {}).then(r => { my.ilson = r?.found === true; drawn(my)(); }, () => {});
  accept();
}
// Nobody waits any more: stop accepting. With a request still open the time runs on, and opening the window shows it again. Closed while
// the time was being started, it is stopped once it has, unless a window is open again by then.
function stop() {
  if (!con.on) return;
  const was = con, {origin} = S.status;
  clearInterval(timer);
  con = anew();
  closing = (async () => {
    if (was.door.busy) { await opening; if (con.on) return; }
    if (!was.done && was.until > Date.now() && !was.requests.length)
      await change(null, 'security', {seen: {origin}, now: () => ({origin: S.status.origin}), body: {action: 'accept-close', origin}});
  })();
  dotTab.drawDot();
}
async function second() {
  const box = place(), my = con;
  // Another tab is open. Nothing else is sent while something runs.
  if (!box) { if (!S.op) stop(); return; }
  if (document.visibilityState !== 'visible') return;
  for (const el of box.querySelectorAll('[data-left]')) el.textContent = leftText(my.until);
  if (!my.done && my.until && left() <= 0) { my.until = 0; show(my, []); draw(); }
  if (!my.done && my.until && !my.low && left() <= LOW) { my.low = true; rest(my); draw(); }   // ‘Start again’ comes in and moves the other buttons.
  const every = my.done ? POLL_FINISH : POLL, maybe = my.maybe && Date.now() - my.maybe.at < LATE ? my.maybe : null;
  if (++my.tick % every || my.asking || starting() || my.busy || (my.done ? my.done.subscribed : !my.until && !maybe)) return;
  const {request, label} = my.done || maybe || {};
  my.asking = true;
  try {
    const r = await asks.ask(() => api('security', {action: 'accept-status', ...(request && {request})}));
    if (!r || my.busy) return;
    if (!my.done && maybe && r.dot?.label === label) allowed(my, maybe);
    if (!my.done) take(my, r);
    else if (r.dot?.label === my.done.label) {
      const was = my.done;
      my.done = {...was, connected: r.dot.connected === true, subscribed: r.dot.subscribed === true};
      if (was.connected !== my.done.connected || was.subscribed !== my.done.subscribed) dotTab.loadDot();
    }
    draw();
  } catch { /* The next question tries again. */ } finally { my.asking = false; }
}
async function allow(q) {
  const my = con, label = pick(), it = {request: q.id, label};
  if (my.busy || resting() || !label) return;
  asks.pass();
  const r = await secAction({action: 'approve', id: q.id, dot: label}, {at: my, draw: drawn(my), key: tr('허용하는 중…', 'Allowing…'),
    // The time is not started once more for an approval that may have gone through: its own request tells.
    check: async () => (await api('security', {action: 'accept-status', request: q.id})).dot?.label === label,
    done() { allowed(my, it); }});
  if (r || my !== con) return;
  if (my.note?.unsure) { my.maybe = {...it, at: Date.now()}; return; }
  if (my.note?.tone !== 'bad') return;
  // Somebody took the name, or the request ended: show what there is now.
  await accept();
  if (my !== con || my.door.note || my.requests.some(x => x.id === q.id)) return;
  my.note = {tone: 'bad', text: tr('이 요청은 이미 끝났습니다. ChatGPT에서 ‘연결’을 다시 누르세요.', 'This request has ended. Press “Connect” in ChatGPT again.')};
  draw();
}
// It is let in, and what was written for it belongs to it, also when the window was closed meanwhile. How that went is said apart.
async function allowed(my, {request, label}) {
  Object.assign(my, {until: 0, requests: [], maybe: null, note: null, done: {request, label, connected: false, subscribed: false, at: Date.now()}});
  const memo = my.memo?.trim(), was = my.was[label] || '', place = {busy: '', note: null};
  if (my.memo === null || memo === was) return;
  const r = await saveMemo({origin: S.status.origin, label, memo, was}, {at: place, draw() {}});
  if (r && !r.changed) return;
  const why = tr('메모: ', 'Memo: ') + (!r ? place.note?.text || '' : tr('다른 창이 먼저 바꾸었습니다. 지금 메모: ', 'Another window changed it first. Memo now: ') + (dotMemo(label) ? `“${dotMemo(label)}”` : tr('없음', 'None')));
  if (my !== con) { toast(why); return; }
  my.note = {tone: 'warn', text: why};
  draw();
}
function deny(q) {
  const my = con;
  if (my.busy || resting()) return;
  asks.pass();
  return secAction({action: 'deny', id: q.id}, {at: my, draw: drawn(my), key: tr('거절하는 중…', 'Denying…'), shows: () => !S.sec.dots.some(x => x.id === q.id),
    done() { show(my, my.requests.filter(x => x.id !== q.id)); return {text: tr('거절했습니다.', 'Denied.')}; }});
}
const pick = (my = con) => [my.pick, my.name].find(l => my.free.includes(l)) || my.free[0] || '';
// The memo on this PC for the chosen name, until something is typed.
const memoNow = () => con.memo ?? dotMemo(pick());

// ---------- copying ----------

// The check stands on the button whose text the clipboard holds.
function copied(key) {
  for (const k of Object.keys(con.sent)) if (con.sent[k].tone === 'ok') delete con.sent[k];
  con.sent[key] = {tone: 'ok'};
}
async function copyText(key, path) {
  let text = path ? insTexts?.[path] : key === 'name' ? CONNECTOR : dotMcp(dotOrigin());
  if (path && !text) { await loadInstructions(); text = insTexts?.[path]; }
  if (!text) con.sent[key] = {tone: 'bad', text: tr('글을 불러오지 못했습니다. ', 'Could not load the text. ') + (insErr || '')};
  else if (await writeClipboard(text)) copied(key);
  else con.sent[key] = {tone: 'bad', text: tr('복사가 막혔습니다. 아래 글을 Ctrl+C로 복사하세요.', 'Copying was blocked. Press Ctrl+C to copy the text below.'), box: text};
  draw();
  if (con.sent[key].box) { const box = $(`[data-con-box="${key}"]`, place()); box?.focus(); box?.select(); }
}
function copyButton(key, text, path) {
  const ok = con.sent[key]?.tone === 'ok';
  return h('button', {type: 'button', class: `sm${ok ? ' done' : ''}`, 'data-dot-key': `con-copy-${key}`, 'data-con-copy': key, on: {click: () => copyText(key, path)}},
    icon(ok ? 'check' : 'copy', 16), ok ? tr('복사했습니다', 'Copied') : text);
}
function copyTrouble(key) {
  const s = con.sent[key];
  if (s?.tone !== 'bad') return null;
  const box = s.box && h('textarea', {class: 'mono ins-box', readOnly: true, rows: 5, spellcheck: 'false', 'data-con-box': key, 'aria-label': tr('복사할 글', 'Text to copy')});
  if (box) box.value = s.box;
  return [h('p', {class: 'ins-msg', role: 'status', 'data-tone': 'bad'}, s.text), box];
}

// ---------- the three steps ----------

// off: it cannot be pressed now, but keeps the focus.
const button = (key, text, run, {cls = '', off, attrs} = {}) => h('button', {type: 'button', class: cls, 'data-dot-key': `con-${key}`, 'data-con': key, ...attrs,
  'aria-disabled': off ? 'true' : null, on: {click: e => { if (e.currentTarget.getAttribute('aria-disabled') !== 'true') run(e); }}}, text);
const actions = (...kids) => h('div', {class: 'actions'}, kids);
const warn = text => h('p', {class: 'callout', role: 'alert'}, text);
const step = (n, state, title, ...kids) => stepWith(n, state, title, null, ...kids);
// aside: what stands at the right end of the head.
function stepWith(n, state, title, aside, ...kids) {
  const body = h('div', {class: 'con-body', 'data-part': 'body'}, kids);
  return h('li', {class: 'con-step', 'data-part': `step${n}`, 'data-con-step': n, 'data-state': state, 'aria-current': state === 'now' ? 'step' : null},
    h('div', {class: 'con-head', 'data-part': 'head'}, h('span', {class: 'con-mark', 'aria-hidden': 'true'}, state === 'done' ? icon('check', 16) : n),
      h('h3', {tabindex: '-1', 'data-part': 'title'}, title, state === 'done' && h('span', {class: 'sr'}, tr(' (끝남)', ' (done)'))), aside),
    body.childNodes.length > 0 && body);
}

// What keeps this PC from accepting, in one sentence with the button that ends it.
function blocker() {
  const fix = (key, text, run) => button(key, text, run, {cls: 'primary'}), again = () => fix('again', tr('다시 시도', 'Try again'), accept);
  if (!dotPublic(dotOrigin())) return [tr('이 PC 전용 서버는 이 PC에서만 열려 ChatGPT가 들어올 수 없습니다. Cloudflare 서버로 옮기세요.', 'A this-PC-only server opens only on this PC, so ChatGPT cannot reach it. Move to a Cloudflare server.'),
    fix('server', tr('연결과 시작 열기', 'Open Connection and startup'), () => { closeWindow(); page.openRequested('server'); })];
  if (!page.ownerSecurity()) return [tr('새 Dot은 서버를 만든 PC의 ‘새 연결’이나, 등록한 기기의 작업 콘솔에서 ‘콘솔 설정 → Dot 연결’로 연결합니다.', 'A new Dot is connected with “New connection” on the PC that created the server, or with “Console settings → Connect a Dot” in the work console on a registered device.'),
    fix('console', tr('작업 콘솔 열기', 'Open the work console'), e => openConsole(e.currentTarget))];
  if (!con.on) return null;
  if (con.locked) return [tr('원격 접속이 잠겨 있어 연결할 수 없습니다.', 'Remote access is locked, so nothing can connect.'),
    fix('unlock', tr('잠금 풀기', 'Unlock'), async e => { const my = con; if (await unlock(e.currentTarget) && my === con) accept(); })];
  if (starting() || con.done) return null;
  if (con.door.note) return [con.door.note.text, again()];
  if (!con.free.length) return [tr('빈 이름이 없습니다. Dot 탭에서 쓰지 않는 Dot의 연결을 삭제한 뒤 다시 시도하세요.', 'No name is free. Delete the connection of a Dot you no longer use in the Dot tab, then try again.'), again()];
  return null;
}
const copyLine = (text, id, name, ...btn) => h('span', {class: 'con-copy'}, h('code', {id, 'aria-label': name}, text), btn);
function address(blocked) {
  const title = tr('ChatGPT에 주소 넣기', 'Add the address in ChatGPT');
  if (blocked) return step(1, 'now', title, warn(blocked[0]), actions(blocked[1]));
  if (con.done || con.requests.length) return step(1, 'done', title);
  return step(1, 'now', title,
    copyLine(dotMcp(dotOrigin()), 'dot-mcp', tr('커넥터 주소', 'Connector address'), copyButton('address', tr('주소 복사', 'Copy address'))), copyTrouble('address'),
    h('p', {}, tr('ChatGPT의 플러그인 → 추가에서 사용자 지정 MCP 서버를 고르고 이름과 이 주소를 넣으세요. 인증은 OAuth입니다. ‘플러그인으로 생성’을 누르면 로그인 화면이 열립니다.',
      'In ChatGPT, choose Plugins → Add → custom MCP server and enter the name and this address. Authentication is OAuth. “Create as a plugin” opens the sign-in page.')),
    h('div', {class: 'con-connector'}, h('span', {}, tr('커넥터 이름', 'Connector name')), copyLine(CONNECTOR, null, null, copyButton('name', tr('이름 복사', 'Copy name')))), copyTrouble('name'),
    h('p', {class: 'con-small'}, tr('이미 만들어 둔 커넥터가 있으면 ‘연결’만 누르세요.', 'If you already have this connector, just press “Connect”.')));
}
const number = q => h('p', {class: 'con-number', 'aria-label': `${tr('확인 번호', 'Confirmation number')} ${q.code.split('').join(' ')}`}, codeText(q.code));
const facts = q => h('dl', {class: 'con-who'},
  h('dt', {}, tr('요청한 앱', 'Requested by')), h('dd', {}, q.app || '—', !q.verified && [' ', h('span', {class: 'con-small'}, tr('앱이 밝힌 이름', 'the name it gave'))]),
  h('dt', {}, tr('로그인 뒤 돌아갈 곳', 'Returns to')), h('dd', {class: 'mono'}, q.to || '—'));
function nameField() {
  const label = pick();
  return h('div', {class: 'con-name', 'data-part': 'name', inert: !!con.busy}, h('label', {for: 'con-name'}, tr('연결 이름', 'Connection name')),
    h('select', {id: 'con-name', 'data-dot-key': 'con-name', 'data-con-name': '', on: {change: e => { con.pick = e.target.value; draw(); }}}, con.free.map(l => h('option', {value: l, selected: l === label}, withMemo(l)))),
    h('label', {for: 'con-memo'}, tr('메모 (선택)', 'Memo (optional)')), memoInput('con-memo', memoNow(), v => { if (con.memo === null) con.was = S.status.dotMemos || {}; con.memo = v; }), memoHint('con-memo'));
}
// The name stands on the button itself: it is what cannot be changed afterwards.
const allowText = label => !label ? tr('허용', 'Allow') : en ? `Allow as ${label}` : `${asName(label)} 허용`;
const decide = q => [button(`deny-${q.id}`, tr('거절', 'Deny'), () => deny(q), {off: con.busy || resting()}),
  button(`allow-${q.id}`, allowText(pick()), () => allow(q), {cls: 'primary', off: con.busy || resting() || !pick(), attrs: {'data-con-allow': ''}})];
function allowing(blocked) {
  const title = tr('이 PC에서 허용', 'Allow on this PC');
  if (con.done) return step(2, 'done', title, h('p', {}, en ? `Allowed the connection “${con.done.label}”.` : `‘${con.done.label}’ 연결을 허용했습니다.`));
  if (blocked) return step(2, 'later', title);
  const live = con.on && con.until > 0, several = con.requests.length > 1;
  if (con.on && !live) return starting() ? step(2, 'later', title, h('p', {}, h('span', {class: 'spin', 'aria-hidden': 'true'}), ' ', tr('요청을 받을 준비를 하는 중…', 'Getting ready for requests…')))
    : step(2, 'now', title, h('p', {}, tr('시간이 지나 새 연결을 받지 않습니다.', 'The time ran out, so no connection is accepted.')), actions(renew('primary')));
  return stepWith(2, con.requests.length ? 'now' : 'later', title, live && h('span', {class: 'con-left', 'data-left': '', 'data-part': 'left'}, leftText(con.until)),
    several && [warn(tr('요청이 여러 건입니다. 로그인 화면과 번호가 같은 것만 허용하세요. 나머지는 거절됩니다.', 'There are several requests. Allow only the one with the number on your sign-in page. The others are denied.')),
      nameField(), con.requests.map(q => h('section', {class: 'con-req', 'data-part': `req:${q.id}`, 'data-request': q.id, 'aria-label': codeText(q.code)}, number(q), facts(q), h('div', {class: 'actions end'}, decide(q))))],
    con.requests.length === 1 && [h('div', {class: 'con-one', 'data-part': 'one', 'data-request': con.requests[0].id}, number(con.requests[0]),
      h('p', {}, tr('로그인 화면의 번호와 같으면 아래에서 허용하세요.', 'If the sign-in page shows the same number, allow it below.')), facts(con.requests[0])), nameField()],
    !con.requests.length && h('p', {}, tr('로그인 화면이 열리면 요청이 여기에 나타납니다.', 'When the sign-in page opens, the request appears here.')),
    live && left() <= LOW && actions(renew('')));
}
const renew = cls => button('renew', tr('시간 다시 시작', 'Start again'), () => { con.note = null; accept(); }, {cls, off: starting() || con.busy});
// done: only what the server tells is ever ticked, and only that has a ring. null: the owner does it in ChatGPT and nobody tells.
const todo = (key, done, text, btn, trouble) => h('li', {class: btn ? 'con-act' : null, 'data-part': `todo-${key}`, 'data-todo': key, 'data-done': done ? '' : null, 'data-own': done === null ? '' : null},
  done && icon('check', 16), h('div', {class: 'con-line'}, h('span', {}, text, done && h('span', {class: 'sr'}, tr(' (끝남)', ' (done)'))), btn), trouble);
function finishing() {
  const title = tr('마무리', 'Finish'), d = con.done;
  if (!d) return step(3, 'later', title);
  if (!d.connected && Date.now() - d.at > LATE) return step(3, 'now', title,
    warn(tr('ChatGPT 로그인이 끝나지 않았습니다. 이 창을 닫고 ‘새 연결’을 다시 누르세요.', 'The sign-in in ChatGPT did not finish. Close this window and press “New connection” again.')));
  return step(3, d.subscribed ? 'done' : 'now', title, h('ul', {class: 'con-todos', 'data-part': 'todos'},
    todo('sign-in', d.connected, d.connected ? tr('ChatGPT 로그인이 끝났습니다.', 'Signed in to ChatGPT.') : tr('ChatGPT 로그인이 저절로 끝나기를 기다리는 중…', 'Waiting for the sign-in in ChatGPT to finish by itself…')),
    todo('shared', null, en ? `Paste the ${SHARED_NAME} into this Dot’s instructions field in ChatGPT.` : `${SHARED_NAME}을 ChatGPT에서 이 Dot의 지침 입력란에 붙여 넣으세요.`,
      copyButton('shared', tr('지침 복사', 'Copy instructions'), INS.shared), copyTrouble('shared')),
    d.subscribed ? todo('subscribe', true, en ? `Subscribed. You can give “${d.label}” work now.` : `구독을 마쳤습니다. 이제 ‘${d.label}’에 일을 맡길 수 있습니다.`)
      : todo('subscribe', false, tr('구독 요청을 그 Dot과의 대화에 한 번 보내세요.', 'Send the subscription request once in that Dot’s chat.'),
        copyButton('subscribe', tr('구독 요청 복사', 'Copy subscription request'), INS.subscribe), copyTrouble('subscribe'))));
}
const openIlson = () => change(null, 'ilson-connect', {at: con, draw: drawn(con), key: tr('일손을 여는 중…', 'Opening Ilson…'), body: {connect: con.done?.label},
  done: () => tr('일손 창에서 이어서 하세요.', 'Go on in the Ilson window.')});
// The end of the window: one line about what just happened, and the buttons. One request is decided here, several in their frames.
function foot(blocked) {
  const note = con.busy ? {text: con.busy} : con.note, one = !blocked && !con.done && con.requests.length === 1;
  const close = cls => button('close', tr('닫기', 'Close'), closeWindow, {cls, off: !con.done && resting()});
  return [h('p', {class: 'con-note', role: 'status', 'data-con-note': '', 'data-part': 'note', 'data-tone': note?.tone || null}, note?.text),
    h('div', {class: 'actions end', 'data-part': 'buttons'}, !con.on ? !blocked && button('start', NEW, () => { if (!underWay()) start(); }, {cls: 'primary'})
      : one ? decide(con.requests[0])
      : con.done ? [close(con.ilson ? '' : 'primary'), con.ilson && button('ilson', tr('일손도 연결하기', 'Connect Ilson too'), openIlson, {cls: 'primary', off: con.busy})]
      : close(''))];
}
function parts() {
  const blocked = blocker();
  return [h('ol', {class: 'con-steps', 'data-part': 'steps'}, address(blocked), allowing(blocked), finishing()),
    h('div', {class: 'con-foot', 'data-part': 'foot'}, foot(blocked))];
}
/** The steps on the page while no Dot is connected, where they wait for a press on ‘New connection’. */
export const connectSteps = parts;

// ---------- where it shows ----------

function draw() {
  if (dialog) drawDialog(); else dotTab.drawTab();
  // What a field holds is no part of the page's text, so it is brought up to date here. Something typed is already the same.
  for (const [id, value] of [['con-name', pick()], ['con-memo', memoNow()]]) {
    const field = $('#' + id, place());
    if (field && field.value !== value) field.value = value;
  }
}
/** Where the owner goes on: the step that is next. */
export const nowStep = box => box.querySelector('[data-con-step][data-state="now"] h3');
function drawDialog() {
  patch($('.sheet', dialog), sheetOf('dot-connect', NEW, ...parts()), () => nowStep(dialog));
}
function closeWindow() { if (dialog) dialog.close(); else stop(); }
/** The window. `name`: what another program suggests as the name. Steps begun on the page go on in it. */
export function openConnect(name = '') {
  if (dialog || underWay()) return;
  dialog = sheet('dot-connect', NEW, [], {foot: [], close: () => { dialog = null; stop(); dotTab.drawDot(); }});
  dotTab.drawTab();
  if (con.on) { con.name = name || con.name; draw(); } else if (dotPublic(dotOrigin()) && page.ownerSecurity()) start(name); else draw();
}
