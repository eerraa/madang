// 마당 PC 설정 — Overview: status, checks, console requests and summary tiles. Changes live in each tab.
import {$, backTo, baseName, en, focusOn, h, icon, isLoopback, label, modeName, plural, refill, str, tr, when} from '../core/dom.js';
import {S, connected, onlineText, page, showError, unsaved} from '../core/store.js';
import {SETTINGS_ARGS, api, busy, change, know, openConsole, refreshStatus, serverText, statuses, underWay} from '../core/api.js';
import {openPassword, secWaiting, securityTile} from './security.js';
import {leadTile, opsOwner} from './work.js';
import {dotSummary, dotsTabShown} from './dots.js';
import {skillTile} from './agents.js';

// ---------- checks ----------

// The connection to the server is the one check that needs no asking: its row shows it as it is now, the others as the last check
// found them. Its three sentences take the same room, so that nothing below moves when it changes.
const CONNECTION = [tr('작업방 목록과 PC 상태를 동기화했습니다.', 'The room list and PC status are in sync.'),
  tr('주소와 PC 연결 승인을 확인하세요.', 'Check the server address and confirm that this PC has been approved.'),
  tr('이 PC의 마당이 답하지 않습니다.', 'Madang on this PC does not answer.')];
// One check at a time. Every screen that shows the checks shows it, also one that is opened, or drawn anew, while it runs.
let checking = false, checkFailed = false, shown = null;
export const drawChecks = () => shown?.draw();
async function check() {
  if (underWay()) return;
  const r = await busy(tr('서버 연결과 에이전트를 확인하는 중…', 'Checking the server connection and agents…'), async () => {
    checking = true;
    drawChecks();
    // What the check has just learned about the connection is in the status, for everything that shows it.
    try { return await api('check', {}); } finally { await refreshStatus(); checking = false; }
  }, shown.retry);
  checkFailed = !r;
  if (r) S.checks = r.checks;
  drawChecks();
  drawProblem();
  if (r) shown.checked?.();
}
/** A screen without results checks by itself, as soon as nothing else runs. After a failure it takes a press, or the screen opened again. */
export function autoCheck() {
  if (shown?.root.isConnected && !S.checks && !checkFailed && !S.op) check();
}
// checked(): after a check that went through.
export function checksBlock(checked) {
  const list = h('ul', {class: 'checks'});
  const summary = h('p', {class: 'check-summary', 'aria-live': 'polite'});
  const retry = h('button', {type: 'button', id: 'checks-again', on: {click: check}}, icon('refresh', 16), tr('다시 확인', 'Check again'));
  const say = (text, tone) => { summary.textContent = text; summary.dataset.tone = tone; };
  const row = (ok, name, msg) => h('li', {class: ok ? 'ok' : 'bad'},
    h('span', {class: 'check-ic'}, icon(ok ? 'check' : 'alert', 16)),
    h('span', {class: 'check-text'},
      h('span', {class: 'check-name'}, name, h('span', {class: 'sr'}, ok ? tr(' 정상', ' OK') : tr(' 문제 있음', ' problem'))),
      msg));
  let drawn = '';
  function draw() {
    const cs = S.checks, at = connected() ? 0 : S.silent ? 2 : 1, now = JSON.stringify([cs, at, checking, checkFailed]);
    if (drawn === now) return;
    drawn = now;
    retry.disabled = checking;
    refill(list, cs && [row(!at, tr('서버와 PC 연결', 'PC connection to the server'),
      h('span', {class: 'check-msg one-of'}, CONNECTION.map((text, i) => h('span', {class: i === at ? null : 'away'}, text)))),
    cs.map(c => row(c.ok, c.tool === true ? str(c.name) : serverText(str(c.name)), h('span', {class: 'check-msg'}, serverText(str(c.message)))))]);
    if (checking) say(tr('확인하는 중…', 'Checking…'), '');
    else if (checkFailed) say(tr('확인하지 못했습니다. 다시 시도해 주세요.', 'The check could not be completed. Please try again.'), 'bad');
    else if (!cs) say(tr('아직 확인하지 않았습니다.', 'Not checked yet.'), '');
    else {
      const bad = cs.filter(c => !c.ok).length + (at ? 1 : 0);
      say(bad ? (en ? `${plural(bad, 'item needs', 'items need')} attention.` : `${bad}개 항목을 확인해 주세요.`) : tr('찾은 문제가 없습니다.', 'No problems found.'), bad ? 'bad' : 'ok');
    }
  }
  const root = h('div', {class: 'stack tight checks-block'},
    h('div', {class: 'field-head'}, summary, retry),
    list);
  shown = {root, draw, retry, checked};
  checkFailed = false;
  draw();
  setTimeout(autoCheck);
  return root;
}

export function homePanel() {
  const st = S.status;
  const d = S.draft;
  const on = d.providers.filter(p => p.enabled);
  const tile = (tab, ic, t, v, sub) => h('button', {type: 'button', class: 'tile', 'data-key': `tile-${tab}`, on: {click: () => page.openRequested(tab)}},
    h('span', {class: 'tile-head'}, icon(ic, 18), t),
    h('span', {class: 'tile-value'}, v),
    sub && h('span', {class: 'tile-sub'}, sub));
  const pending = unsaved();
  const pendingTotal = pending.reduce((s, x) => s + x.n, 0);
  todoSlot = h('div', {class: 'stack', id: 'home-todo', hidden: true});
  consoleSlot = h('div', {id: 'home-console', hidden: true});
  wayDrawn = '';
  drawConsoleWay();
  problemSlot = h('div', {class: 'stack', hidden: true});
  problemDrawn = '';
  drawProblem();
  return h('div', {class: 'stack loose'},
    problemSlot,
    st.ownerPending === true && ownerTodo(),
    todoSlot,
    pending.length > 0 && h('section', {class: 'callout unsaved-sum', id: 'unsaved-sum', 'aria-labelledby': 'unsaved-sum-title'}, icon('alert', 18),
      h('div', {class: 'stack tight'},
        h('strong', {id: 'unsaved-sum-title'}, en ? `${plural(pendingTotal, 'unsaved change', 'unsaved changes')}` : `저장하지 않은 변경 ${pendingTotal}개`),
        h('span', {class: 'hint'}, tr('아래 ‘저장’을 누르기 전에는 적용되지 않습니다.', 'Nothing applies until you press Save below.')),
        h('div', {class: 'actions'}, pending.map(x => h('button', {type: 'button', class: 'sm', 'data-key': `unsaved-${x.tab}`, on: {click: () => page.openRequested(x.tab)}},
          en ? `${tabName(x.tab)} (${x.n})` : `${tabName(x.tab)} ${x.n}개`, icon('chevron', 14)))))),
    requestsBlock(),
    dotSummary(),
    h('div', {class: 'tiles'},
      tile('server', 'server', tr('연결과 시작', 'Connection and startup'), h('span', {'data-online': ''}, onlineText()),
        h('span', {}, h('span', {class: 'mono'}, str(st.origin)), ' · ', d.autoStart ? tr('자동 시작', 'Automatic start') : tr('수동 시작', 'Manual start'))),
      tile('providers', 'bot', tr('이 PC 에이전트', 'This PC agents'), en ? `${on.length} in use` : `${on.length}개 사용 중`,
        on.length ? on.map(label).join(', ') : d.providers.length ? (en ? `${d.providers.length} registered, all turned off` : `${d.providers.length}개 등록, 모두 꺼 둠`) : tr('등록된 도구 없음', 'No tools registered')),
      skillTile(),
      tile('roots', 'folder', tr('작업 공간', 'Workspaces'),
        en ? plural(d.roots.length, 'folder', 'folders') : `폴더 ${d.roots.length}개`,
        d.roots.length ? [d.pcWorkspace && tr('폴더 없이도 시작 가능', 'Can also start without a folder'), d.roots.slice(0, 3).map(baseName).join(', ')].filter(Boolean).join(' · ') : d.pcWorkspace ? tr('폴더를 정하지 않고 시작 가능', 'Can start without choosing a folder') : tr('고른 폴더 없음', 'No folders chosen')),
      tile('policy', 'shield', tr('권한', 'Permissions'), modeName(d.permission), tr('이 PC의 모든 프로젝트와 방', 'All projects and rooms of this PC')),
      opsOwner() && leadTile(),
      page.ownerSecurity() && securityTile()),
    consoleSlot,
    h('h2', {class: 'sub'}, tr('점검', 'Checks')),
    checksBlock(),
    findHelp());
}

// Why this PC does not work as it should, as the Host found it, and what to do.
let problemSlot = null, problemDrawn = '';
export function drawProblem() {
  if (!problemSlot) return;
  const {error, errorEn, errorKind: kind} = S.status, text = en && errorEn || serverText(str(error));
  // The check of this tab failed for the same reason: said here, not at the bottom too.
  if (text && $('#m-msg').textContent === text) showError('');
  if (problemDrawn === text) return;
  problemDrawn = text;
  const move = kind === 'local_port' && h('button', {type: 'button', class: 'sm primary', id: 'home-move', on: {click: () => moveLocal(move)}}, tr('다른 포트로 옮기기', 'Move to another port'));
  refill(problemSlot, text && h('section', {class: 'callout danger', id: 'home-problem'}, icon('alert', 18),
    h('div', {class: 'stack tight'}, h('p', {class: 'lines'}, text),
      move && h('p', {class: 'hint'}, tr('옮겨도 방과 기록, 이 PC의 리드와 에이전트는 그대로이고 콘솔 주소만 바뀝니다. MADANG_HOME으로 폴더를 따로 정한 에이전트만 키를 새로 발급하세요.',
        'Rooms, history and this PC’s leads and agents stay as they are; only the console’s address changes. Only agents with a folder of their own (MADANG_HOME) need a new key.')),
      move && h('div', {class: 'actions'}, move))));
  problemSlot.hidden = !text;
}
const moveLocal = btn => change(statuses, 'local-port', {seen: {origin: S.status.origin}, now: () => ({origin: S.status.origin}),
  apply: ({origin}) => know({origin}), check: async was => await refreshStatus() ? S.status.origin !== was.origin : undefined,
  done: () => tr('다른 포트로 옮겼습니다. 콘솔은 새 주소로 다시 열고 로그인하세요.', 'Moved to another port. Open the console again at its new address and sign in.'),
  wait: {text: tr('로컬 서버를 다른 포트로 옮기는 중…', 'Moving the local server to another port…'), btn}});

// The way to the work console. Until a browser has signed in there it is the next thing to do and stands at the top, below what waits to
// be let in; afterwards it stands below the tiles. Drawn again when a security snapshot changes it.
let todoSlot = null, consoleSlot = null, wayDrawn = '';
export function drawConsoleWay() {
  if (!todoSlot) return;
  const waiting = secWaiting(), first = page.ownerSecurity() && !!S.sec && !S.sec.locked && !S.sec.devices.length && S.status?.ownerPending !== true;
  if (wayDrawn === `${waiting} ${first}`) return;
  wayDrawn = `${waiting} ${first}`;
  const had = document.activeElement;
  const open = h('button', {type: 'button', class: 'primary', id: 'home-open-console', on: {click: () => openConsole(open)}}, icon('external', 16), tr('작업 콘솔 열기', 'Open the work console'));
  const card = h('div', {class: 'console-card'},
    h('div', {class: 'console-text'},
      h('strong', {}, first ? [tr('작업 콘솔에 한 번 로그인하세요', 'Sign in to the work console once'), ' ', h('span', {class: 'badge next-state need'}, tr('할 일', 'To do'))]
        : tr('지시와 답변은 작업 콘솔에서', 'Instructions happen in the work console')),
      h('span', {class: 'hint'}, first ? tr('일은 작업 콘솔에서 맡깁니다. 이 버튼으로 열고 마스터 비밀번호로 로그인하면 이 PC의 브라우저가 저절로 등록됩니다.',
        'You give work in the work console. Open it with this button and sign in with the master password: this PC’s browser is then registered by itself.')
        : [isLoopback(str(S.status?.origin)) ? tr('이 PC에서만 열립니다. 휴대폰에서도 쓰려면 Cloudflare 서버가 필요합니다. ', 'Opens on this PC only; a phone needs a Cloudflare server. ')
          : tr('휴대폰도 같은 주소. ', 'Same address on phones. '), page.ownerSecurity()
          ? tr('이 버튼으로 연 이 PC의 브라우저는 로그인하면 저절로 등록됩니다.', 'A browser on this PC opened with this button is registered by itself once you sign in.')
          : tr('처음 쓰는 브라우저는 서버를 만든 PC나 등록한 기기에서 번호를 확인하고 허용합니다.', 'A new browser is let in by its number, on the PC that created the server or on a registered device.')])),
    open);
  const waits = waiting > 0 && h('section', {class: 'callout', id: 'home-waiting'}, icon('alert', 18),
    h('div', {class: 'stack tight'},
      h('strong', {}, en ? `Waiting to be let in: ${waiting}` : `허용을 기다리는 것 ${waiting}건`),
      h('span', {class: 'hint'}, tr('번호를 확인하고 허용하거나 거절하세요.', 'Compare the number, then allow or deny it.')),
      h('div', {class: 'actions'}, h('button', {type: 'button', class: 'sm primary', id: 'home-waiting-open', on: {click: () => page.openRequested('security')}},
        tr('보안과 기기 열기', 'Open Security and devices'), icon('chevron', 14)))));
  todoSlot.replaceChildren(...[waits, first && card].filter(Boolean));
  consoleSlot.replaceChildren(...(first ? [] : [card]));
  todoSlot.hidden = !todoSlot.childNodes.length;
  consoleSlot.hidden = first;
  // The button may stand in the other place now.
  if (!had.isConnected) backTo(had);
}

// There is no master password yet: one line and the way to where it is set.
function ownerTodo() {
  const go = h('button', {type: 'button', class: 'sm primary', id: 'owner-go', on: {click: openPassword}},
    icon('lock', 14), tr('비밀번호 정하기', 'Set the password'), icon('chevron', 14));
  return h('section', {class: 'callout owner-todo', id: 'owner-todo', 'aria-labelledby': 'owner-todo-title'}, icon('key', 18),
    h('div', {class: 'stack tight'},
      h('strong', {id: 'owner-todo-title'}, tr('마스터 비밀번호를 아직 정하지 않았습니다', 'The master password is not set yet')),
      h('span', {class: 'hint'}, tr('작업 콘솔에 로그인할 때 씁니다.', 'You sign in to the work console with it.')),
      h('div', {class: 'actions'}, go)));
}

// ---------- settings requests from the console ----------

const REQUEST_SECTIONS = new Set(['providers', 'roots', 'policy', 'server']);
// status.requests: [{id, section, createdAt}] sent from the console through the server. A request is
// only a reminder: opening the tab changes nothing, and dismissing only removes the notice.
export function readRequests(v) {
  const seen = new Set();
  return (Array.isArray(v) ? v : []).filter(r => r && typeof r === 'object'
    && typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(r.id) && !seen.has(r.id) && seen.add(r.id)
    && REQUEST_SECTIONS.has(r.section)).slice(0, 20)
    .map(r => ({id: r.id, section: r.section, at: typeof r.createdAt === 'number' || typeof r.createdAt === 'string' ? new Date(r.createdAt) : null}));
}
export const tabName = id => page.tabOf(id)?.nav || id;
let requestBox = null;
function requestsBlock() {
  requestBox = h('section', {class: 'requests', 'aria-labelledby': 'req-title', 'aria-live': 'polite'});
  drawRequests();
  return requestBox;
}
export function drawRequests() {
  page.syncRequestBadges();
  if (!requestBox) return;
  const reqs = readRequests(S.status?.requests);
  requestBox.hidden = !reqs.length;
  refill(requestBox, reqs.length > 0 && [
    h('h2', {class: 'sub', id: 'req-title'}, icon('alert', 18), en ? `Settings requests received: ${reqs.length}` : `받은 설정 요청 ${reqs.length}건`),
    h('p', {class: 'hint'}, tr('콘솔에서 보낸 요청입니다. 요청만으로는 아무것도 바뀌거나 허용되지 않습니다.', 'Sent from the console. A request alone changes or allows nothing.')),
    h('ul', {class: 'req-list'}, reqs.map(r => {
      const name = tabName(r.section);
      const open = h('button', {type: 'button', class: 'sm primary', 'data-key': `o-${r.id}`,
        'aria-label': en ? `Open ${name}` : `${name} 열기`, on: {click: () => page.openRequested(r.section)}}, h('span', {}, tr('열기', 'Open')), icon('chevron', 16));
      const done = h('button', {type: 'button', class: 'sm quiet', 'data-key': `d-${r.id}`,
        'aria-label': en ? `Dismiss ${name} request` : `${name} 요청 지우기`, on: {click: () => dismissRequest(r, done)}}, tr('지우기', 'Dismiss'));
      return h('li', {},
        h('span', {class: 'req-ic'}, icon(page.tabOf(r.section)?.icon || 'shield', 18)),
        h('span', {class: 'req-text'}, h('strong', {}, name), h('span', {class: 'hint'}, [when(r.at), tr('PC 앞에서 처리 대기', 'Waiting for action at the PC')].filter(Boolean).join(' · '))),
        h('span', {class: 'req-actions'}, open, done));
    }))]);
}
async function dismissRequest(r, btn) {
  const others = () => S.status.requests.filter(x => x?.id !== r.id);
  await change(statuses, 'dismiss', {body: {id: r.id}, apply: () => know({requests: others()}),
    check: async () => await refreshStatus() ? others().length === S.status.requests.length : undefined,
    done: () => en ? `Dismissed the ‘${tabName(r.section)}’ request.` : `‘${tabName(r.section)}’ 요청을 지웠습니다.`,
    wait: {text: tr('요청을 지우는 중…', 'Dismissing the request…'), btn}});
  focusOn(requestBox.querySelector(`[data-key="d-${r.id}"]`) || requestBox.querySelector('button'));
}

// ---------- 'PC 설정 위치 찾기' ----------

function findHelp() {
  return h('details', {class: 'card find', id: 'find-help'},
    h('summary', {}, icon('search', 18), h('span', {}, tr('PC 설정 위치 찾기', 'Where to find PC settings')), icon('chevron', 18)),
    h('div', {class: 'stack tight find-body'},
      h('dl', {class: 'where'},
        h('div', {},
          h('dt', {}, tr('이 PC 설정 (지금 화면)', 'This PC settings (this screen)')),
          h('dd', {}, (en
            ? `This PC agents, workspaces, permissions, connection and startup${dotsTabShown() ? ', Dot' : ''}${opsOwner() ? ', automation and keys' : ''}${page.ownerSecurity() ? ', security and devices' : ''}. Changes that show the save bar apply when you press Save, the others right away.`
            : `이 PC 에이전트, 작업 공간, 권한, 연결과 시작${dotsTabShown() ? ', Dot' : ''}${opsOwner() ? ', 자동화와 키' : ''}${page.ownerSecurity() ? ', 보안과 기기' : ''}. 저장 막대가 나타나는 변경은 ‘저장’을 눌러야, 나머지는 누르는 즉시 적용됩니다.`))),
        h('div', {},
          h('dt', {}, tr('작업 콘솔 (브라우저·휴대폰)', 'Work console (browser and phone)')),
          h('dd', {}, tr('지시·답변, 승인, 새 Dot과 새 기기 허용, 모델 프리셋. 기기에 준 권한 안에서 하며, 바꾸면 바로 적용됩니다.', 'Instructions, answers, approvals, letting new Dots and devices in, model presets, within the device’s access. Changes apply right away.')))),
      h('h3', {class: 'field'}, tr('이 화면을 다시 여는 방법', 'How to open this screen again')),
      h('ol', {class: 'steps'},
        h('li', {}, en ? `Bookmark ${location.origin}. It opens in this browser while Madang is running, until you have not used it for 30 days`
          : `${location.origin} 을 즐겨찾기에 넣습니다. 마당이 켜져 있으면 이 브라우저에서 바로 열립니다. 30일 동안 쓰지 않으면 다시 Madang.exe로 엽니다`),
        h('li', {}, tr('앱 폴더의 Madang.exe를 두 번 클릭합니다. 연결된 뒤에도 이 화면이 열립니다. 전체 경로는 ‘연결과 시작 → 앱과 데이터 위치’에서 복사합니다',
          'Double-click Madang.exe in the app folder. This screen opens, even after the PC is connected. Copy its full path in ‘Connection and startup → App and data locations’')),
        h('li', {}, tr('한 섹션을 바로 열려면: ', 'To open one section directly: '), h('code', {class: 'mono'}, 'Madang.exe ' + SETTINGS_ARGS),
          tr(' — home 대신 server, security 같은 섹션 이름을 넣습니다', ' — put a section such as server or security in place of home')),
        h('li', {}, tr('이 PC의 콘솔: ‘콘솔 설정 → 이 PC 설정 열기’ (브라우저가 Madang을 열 수 있을 때)', 'This PC’s console: ‘Console settings → Open This PC settings’ (when the browser can open Madang)'))),
      h('p', {class: 'hint'}, tr('휴대폰에서는 열 수 없습니다. 콘솔의 ‘PC에서 설정 요청’이 여기 개요에 표시됩니다.', 'Not available on phones. ‘Ask for a change at the PC’ from the console shows up here in Overview.'))));
}
