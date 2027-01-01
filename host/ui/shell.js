// 마당 PC 설정 — first-run wizard and management for the local host. Entry module (no bundler).
// Talks only to window.madangLocal (from /local.js). Never stores or shows secrets:
// the one-time password setup link lives in memory until it is opened, then is dropped.
import {$, confirmDialog, en, h, icon, plural, refill, str, toast, tr} from './core/dom.js';
import {S, T, connected, dirty, draftFrom, invalid, nameError, onlineText, page, payload, providersError, rebaseDraft, rootsError, savedParsed, showError, snapshot, unsaved} from './core/store.js';
import {api, clearDraft, errText, know, openConsole, openIlson, persistSoon, persistWizard, readStatus, refreshStatus, save, settingsCommand} from './core/api.js';
import {insDialog} from './tabs/menu.js';
import {drawPassword, loadSecurity, secStatusChanged, secWaiting, securityPanel, syncSecurityPoll} from './tabs/security.js';
import {automationPanel, dwStatusChanged, opsOwner, opsStatusChanged} from './tabs/work.js';
import {dotStatusChanged, dotsPanel, dotsTabShown, maybeLoadDot, readQuietly, showConnect} from './tabs/dots.js';
import {confirmAccess, permissionPanel} from './tabs/access.js';
import {agentsSaved, providersPanel} from './tabs/agents.js';
import {drawFolderNotes, drawPort, hostAction, primeOwner, rootsPanel, serverPanel} from './tabs/server.js';
import {autoCheck, drawChecks, drawConsoleWay, drawProblem, drawRequests, homePanel, readRequests, tabName} from './tabs/home.js';
import {cancelSwitch, next, showStep, startWizard} from './wizard.js';

// ---------- manage ----------

// Tab IDs are deep links (madang://settings/<id>, console requests) and never change; only order and words do.
// Order follows what the owner does: status, this PC's tools, folders and permissions, then the external Dot
// connection, automation keys, security and the server connection.
const TABS = [
  {id: 'home', nav: tr('개요', 'Overview'), icon: 'home', title: tr('개요', 'Overview'),
    lede: tr('연결 상태, 점검 결과, 받은 요청과 할 일입니다. 바꾸는 곳은 각 탭에 있습니다.', 'Connection status, checks, requests and what needs doing. Changes are made in each tab.'), render: homePanel},
  {id: 'providers', nav: tr('이 PC 에이전트', 'This PC agents'), icon: 'bot', title: tr('이 PC 에이전트', 'This PC agents'),
    lede: tr('이 PC에서 실행할 도구, 로그인, 모델, 추론 수준과 마당 스킬입니다. 바꾼 뒤 저장하세요.', 'The tools this PC runs, sign-in, models, reasoning and the Madang skill. Save after changes.'), render: providersPanel},
  {id: 'roots', nav: tr('작업 공간', 'Workspaces'), icon: 'folder', title: tr('작업 공간', 'Workspaces'),
    lede: tr('에이전트가 일을 시작하는 곳입니다. 무엇을 해도 되는지는 ‘권한’에서 이 PC 전체에 한 번 정합니다.', 'Where agents start work. What they may do is set once for this whole PC, under ‘Permissions’.'), render: rootsPanel},
  {id: 'policy', nav: tr('권한', 'Permissions'), icon: 'shield', title: tr('권한', 'Permissions'),
    lede: tr('이 PC의 에이전트가 무엇을 해도 되는지 여기서 한 번 고릅니다. 이 PC의 모든 프로젝트와 방에 똑같이 적용됩니다.', 'Choose once what the agents on this PC may do. It holds for all projects and rooms of this PC.'), render: permissionPanel},
  // Page tabs (pageOnly): no launcher section yet, nothing to save; their actions apply right away.
  {id: 'dots', nav: 'Dot', icon: 'plug', title: tr('Dot', 'Dot'), show: () => dotsTabShown(), pageOnly: true,
    lede: tr('Dot은 ChatGPT에 있는 에이전트입니다. 콘솔에서 일을 맡기면 작업자를 띄우고, 작업자가 그 방에 결과를 보고합니다. 여기서 켜고 끄면 바로 적용됩니다. Dot이 이 PC에서 해도 되는 일은 일손에서 정합니다.',
      'A Dot is an agent in ChatGPT. Give it work in the console: it starts a worker, and the worker reports its result in that room. Turning a Dot on or off here applies right away. What a Dot may do on this PC is set in Ilson.'), render: dotsPanel},
  {id: 'automation', nav: tr('자동화와 키', 'Automation and keys'), icon: 'key', title: tr('자동화와 키', 'Automation and keys'), show: () => opsOwner(), pageOnly: true,
    lede: tr('서버 PC에서만 보입니다. 로컬 리드 키(24시간)와 에이전트·리드 키입니다. 여기의 동작은 누르는 즉시 적용됩니다.', 'Only on the server PC. Local lead keys (24h) and agent and lead keys. Actions here apply right away.'), render: automationPanel},
  {id: 'security', nav: tr('보안과 기기', 'Security and devices'), icon: 'lock', title: tr('보안과 기기', 'Security and devices'), show: () => ownerSecurity(),
    lede: tr('새로 들어오는 것을 허용하고, 등록한 브라우저, 마스터 비밀번호, 비상 조치를 다룹니다. 서버 PC에서만 보이며, 누르는 즉시 적용됩니다.', 'Let in whatever is new, and manage registered browsers, the master password and emergency actions. Only on the server PC; actions apply right away.'), render: securityPanel},
  {id: 'server', nav: tr('연결과 시작', 'Connection and startup'), icon: 'server', title: tr('연결과 시작', 'Connection and startup'),
    lede: tr('서버, PC 이름, 서버 옮기기, 자동 시작, 관리 화면 포트, 앱과 데이터 위치입니다.', 'Server, PC name, moving servers, automatic startup, the management port and app and data locations.'), render: serverPanel},
];
// Section names of launchers and console requests that are no tab: another name of Permissions.
const TAB_ALIAS = {permissions: 'policy'};
const tabId = id => Object.hasOwn(TAB_ALIAS, id) ? TAB_ALIAS[id] : id;
// Whether this PC is the owner PC of its server: only there is the security tab.
const ownerSecurity = () => S.status?.canReset === true;
const shownTabs = () => TABS.filter(t => !t.show || t.show());
// Sections a launcher (window.madangSection), a remote settings request or the kept tab may point at: every tab and alias.
const SECTION_TABS = new Set([...TABS.map(t => t.id), ...Object.keys(TAB_ALIAS)]);

function startManage() {
  S.mode = 'manage';
  S.switching = false;
  clearInterval(T.pair);
  // Back from a look at moving to another server: what was being edited before it goes on, over what is saved now.
  if (S.held) {
    S.draft = S.held;
    S.held = null;
    rebaseDraft(S.status);
  } else {
    S.draft = draftFrom(S.status);
    S.saved = snapshot();
  }
  S.tab = tabId(S.tab);
  if (!shownTabs().some(t => t.id === S.tab)) S.tab = 'home';
  $('#boot').hidden = true;
  $('#wizard').hidden = true;
  $('#manage').hidden = false;
  secStatusChanged();
  renderHeader();
  renderTabs();
  showTab(S.tab, {focus: false});
  syncSavebar();
  startPolling();
  // Ilson is another program: only the way to it, and only where it is installed.
  api('ilson-connect', {}).then(r => { for (const b of document.querySelectorAll('#m-ilson, #permission-ilson')) b.hidden = r?.found !== true; }, () => {});
  // One read for the badges and the overview; security.js repeats it on the tabs that show it.
  if (ownerSecurity() && S.tab !== 'security') loadSecurity({quietErr: true});
}

function renderHeader() {
  const name = str(S.status.name) || tr('이 PC', 'This PC');
  $('#m-name').textContent = name;
  // The tab title starts with the screen's name, so this window is never mistaken for the work console.
  document.title = `${tr('이 PC 설정', 'This PC settings')} · ${name}`;
  drawConnection();
}
// The connection, everywhere it is shown at once: in the header, on the Overview and in its checks.
function drawConnection() {
  const on = connected(), pill = $('#m-online');
  for (const el of document.querySelectorAll('[data-online]')) el.textContent = onlineText();
  pill.className = `pill ${on ? 'on' : 'off'}`;
  pill.title = on ? tr('서버와 연결되어 지시를 받을 수 있습니다', 'Connected to the server and able to take instructions')
    : S.silent || tr('서버에 닿지 않습니다. 개요에서 점검하세요', 'Cannot reach the server. Run the checks in Overview');
  drawChecks();
}
// Another message that has the line keeps it; the notice then shows once that one goes.
function silentChanged(was) {
  if (S.mode !== 'manage') return;
  drawConnection();
  if (['', was].includes($('#m-msg').textContent)) showError('');
}

function renderTabs() {
  refill($('#m-tabs'), shownTabs().map(t => h('button', {
    type: 'button', role: 'tab', id: `tab-${t.id}`, 'aria-controls': 'm-panel',
    'aria-selected': String(t.id === S.tab), tabindex: t.id === S.tab ? '0' : '-1',
    // The language picker reads this: a page tab has no link section and comes back through history instead.
    'data-page-tab': t.pageOnly ? '' : null,
    on: {click: () => showTab(t.id)},
  }, icon(t.icon, 18), h('span', {}, t.nav),
    h('span', {class: 'tab-dirty', hidden: true, 'aria-hidden': 'true', title: tr('저장하지 않은 변경', 'Unsaved changes')}, '●'),
    h('span', {class: 'tab-badge', hidden: true, 'aria-hidden': 'true'}))));
  syncRequestBadges();
  syncSavebar();
}

function showTab(id, {focus = true, keepMsg = false} = {}) {
  const tabs = shownTabs();
  const t = tabs.find(x => x.id === tabId(id)) || tabs[0];
  S.tab = t.id;
  syncSecurityPoll();
  for (const b of document.querySelectorAll('#m-tabs [role="tab"]')) {
    const sel = b.id === `tab-${t.id}`;
    b.setAttribute('aria-selected', String(sel));
    b.tabIndex = sel ? 0 : -1;
  }
  $('#m-panel').setAttribute('aria-labelledby', `tab-${t.id}`);
  $(`#tab-${t.id}`)?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  $('#m-title').textContent = t.title;
  $('#m-lede').textContent = t.lede;
  if (!keepMsg) showError('');
  refill($('#m-body'), t.render());
  behind = false;
  syncSavebar();
  keepTab(t.id);
  if (focus) $('#m-title').focus({preventScroll: false});
}

let dirtyTabs = new Set();
function syncSavebar() {
  if (S.mode !== 'manage') return;
  const waits = dirty();
  const list = unsaved();
  const total = list.reduce((s, x) => s + x.n, 0) || (waits ? 1 : 0);
  dirtyTabs = new Set(list.map(x => x.tab));
  // The focus does not go away with the bar.
  if (!waits && $('#savebar').contains(document.activeElement)) $('#m-title').focus({preventScroll: true});
  $('#savebar').hidden = !waits;
  document.body.classList.toggle('has-savebar', waits);
  const text = $('#savebar-text');
  if (text) text.textContent = waits ? (en
    ? `${plural(total, 'unsaved change', 'unsaved changes')}${list.length ? ' · ' + list.map(x => tabName(x.tab)).join(', ') : ''}`
    : `저장하지 않은 변경 ${total}개${list.length ? ' · ' + list.map(x => tabName(x.tab)).join(', ') : ''}`) : '';
  const save = $('#m-save-text');
  if (save) save.textContent = waits ? (en ? `Save ${total}` : `변경 ${total}개 저장`) : tr('저장', 'Save');
  for (const t of TABS) {
    const dot = document.getElementById(`tab-${t.id}`)?.querySelector('.tab-dirty');
    if (dot) dot.hidden = !dirtyTabs.has(t.id);
  }
  // Rows that edit one saved field show a dot while they differ from it.
  const was = waits ? savedParsed.value : null, now = waits ? payload() : null;
  for (const el of document.querySelectorAll('#m-body [data-draft-key]')) {
    const k = el.dataset.draftKey;
    const diff = !!was && JSON.stringify(was[k]) !== JSON.stringify(now[k]);
    if (diff) el.dataset.changed = ''; else delete el.dataset.changed;
  }
  syncRequestBadges();
}

function syncRequestBadges() {
  const counts = new Map();
  for (const r of readRequests(S.status?.requests)) counts.set(r.section, (counts.get(r.section) || 0) + 1);
  if (ownerSecurity()) counts.set('security', secWaiting());
  for (const t of TABS) {
    const b = document.getElementById(`tab-${t.id}`);
    const badge = b?.querySelector('.tab-badge');
    if (!badge) continue;
    const n = counts.get(t.id) || 0;
    badge.hidden = !n;
    badge.textContent = n ? String(n) : '';
    const dirty = dirtyTabs.has(t.id) ? tr(', 저장하지 않은 변경 있음', ', unsaved changes') : '';
    b.setAttribute('aria-label', (n ? (en ? `${t.nav}, ${n} ${t.id === 'security' ? 'waiting to be let in' : `settings request${n === 1 ? '' : 's'}`}` : `${t.nav}, ${t.id === 'security' ? '허용 대기' : '설정 요청'} ${n}건`) : t.nav) + dirty);
  }
}
function openRequested(section) {
  showTab(section);
  for (const b of document.querySelectorAll('#m-tabs [role="tab"]')) if (b.getAttribute('aria-selected') === 'true') b.focus();
}

async function saveManage() {
  if (S.op) return;
  for (const v of [nameError, providersError, rootsError]) {
    const err = v();
    if (err) {
      if (err.tab !== S.tab) showTab(err.tab, {focus: false});
      invalid(err);
      return;
    }
  }
  if (!await confirmAccess()) return;
  // The draft goes on while a save takes its time. What was sent is what it is measured by from now on, before anything is drawn from it:
  // an agent that was added in this save and taken out again meanwhile would come back otherwise.
  const r = await save(S.draft, S.saved, {apply(values) { S.saved = JSON.stringify(values); S.checks = null; know(values); agentsSaved(values.providers); },
    done: () => tr('저장했습니다.', 'Saved.'), wait: {text: tr('설정을 저장하는 중…', 'Saving settings…'), btn: $('#m-save')}});
  if (!r) return;
  // Drawn as saved, unless the owner went on in this tab.
  if (unfinished() || writing() && dirty()) behind = true;
  else showTab(S.tab, {focus: false});
}

// What is known of this PC, read again. Everything that shows it follows here and nowhere else, the draft included. The open tab itself
// is only marked: it is drawn anew when nobody fills in a field of it (catchUp).
let behind = false;
function takeStatus(st) {
  // The setup has a draft of its own, and management follows when it is back (startManage).
  if (S.mode !== 'manage') { S.status = st; return; }
  const requests = () => JSON.stringify(readRequests(S.status.requests).map(r => r.id));
  const was = requests(), saved = S.saved, {ownerPending, origin} = S.status;
  S.status = st;
  // What was checked was the way to the last server.
  if (st.origin !== origin) S.checks = null;
  secStatusChanged();
  rebaseDraft(st);
  behind ||= S.saved !== saved || st.ownerPending !== ownerPending || st.origin !== origin;
  if (shownTabs().map(t => `tab-${t.id}`).join() !== [...$('#m-tabs').children].map(b => b.id).join()) {
    renderTabs();
    behind = true;
    if (!shownTabs().some(t => t.id === S.tab)) showTab('home', {focus: false});
  }
  renderHeader();
  drawProblem();
  drawFolderNotes();
  drawPassword();
  drawPort();
  if (requests() !== was) drawRequests();
  dotStatusChanged();
  opsStatusChanged();
  syncSavebar();
}

// Never under the owner's hands: an operation, a question that is open, text that is kept nowhere else yet (data-loose), or a field of the
// tab that is being filled in. Whatever else has the focus has it again afterwards (core/dom.js).
const unfinished = () => !!document.querySelector('dialog[open]') || [...document.querySelectorAll('#m-body [data-loose]')].some(f => f.value);
const writing = () => document.hasFocus() && document.activeElement.matches('#m-body :is(textarea, select, input:not([type="checkbox"], [type="radio"]))');
function catchUp() {
  if (behind && S.mode === 'manage' && !S.op && !unfinished() && !writing()) showTab(S.tab, {focus: false, keepMsg: true});
}

async function revertManage() {
  if (S.op) return;
  const ok = await confirmDialog({title: tr('변경 사항을 되돌릴까요?', 'Revert changes?'), body: tr('저장하지 않은 변경을 모두 버립니다.', 'Discards all unsaved changes.'), ok: tr('되돌리기', 'Revert'), danger: true});
  if (!ok) return;
  S.draft = draftFrom(S.status);
  showTab(S.tab, {focus: false});
  toast(tr('되돌렸습니다.', 'Reverted.'));
}

// A look at what is saved now. One that an operation holds up is made right after it.
let owed = false;
async function look() {
  if (S.mode !== 'manage' || document.visibilityState !== 'visible') return;
  owed = !!S.op;
  if (owed) return;
  await refreshStatus();
  catchUp();
}
function rested() {
  if (S.mode === 'halted') return;
  if (owed) look(); else catchUp();
  autoCheck();
}
function startPolling() {
  clearInterval(T.poll);
  T.poll = setInterval(look, 20000);
}

// ---------- access recovery ----------

// local.js holds the session in memory only. When it cannot get one (opened without a launcher link,
// expired, or Madang restarted) this shows one notice: a page when nothing has loaded, otherwise a
// banner over the wizard or settings so unsaved edits stay. Nothing launches by itself; the link
// opens Madang's own settings link only when clicked. Access comes back without a reload when this
// tab is focused again after a new launch, or on ‘Check again’.
const LAUNCH_SECTIONS = new Set(['home', 'providers', 'roots', 'policy', 'dots', 'automation', 'security', 'server']);
let launching = false;
function keepTab(id) {
  try { if (SECTION_TABS.has(id) && history.state?.madangTab !== id) history.replaceState({madangTab: id}, ''); } catch {}
}
function keptTab() {
  try { const v = history.state?.madangTab; return typeof v === 'string' && SECTION_TABS.has(v) ? v : ''; } catch { return ''; }
}
const editing = () => S.mode === 'manage' || S.mode === 'wizard';
const unsavedHere = () => S.mode === 'wizard' || dirty();

function showAuth(kind, {focus = false} = {}) {
  if (S.mode === 'halted') return;
  const box = $('#auth');
  const banner = editing();
  const was = !box.hidden;
  const missing = kind === 'missing';
  if (!banner) for (const id of ['boot', 'fatal', 'wizard', 'manage']) $('#' + id).hidden = true;
  box.classList.toggle('is-banner', banner);
  if (banner) box.setAttribute('role', 'region'); else box.removeAttribute('role');
  $('#auth-title').textContent = missing ? tr('이 PC 설정 열기', 'Open This PC settings') : tr('이 PC 설정 접속이 끝났습니다', 'Your access to This PC settings ended');
  $('#auth-msg').textContent = missing
    ? tr('이 브라우저에서는 처음이므로 마당이 여는 링크로 시작해야 합니다. 아래 버튼을 누르면 새 탭에서 열립니다. 그 뒤로는 즐겨찾기나 이 주소로 바로 열 수 있습니다.',
      'This browser is new here, so start from a link Madang opens. Choose the button below to open it in a new tab. After that, a bookmark or this address opens it directly.')
    : tr('이 브라우저를 더 이상 기억하지 않습니다. 30일 동안 쓰지 않았거나 기억한 브라우저를 모두 잊게 한 경우입니다. 아래 버튼으로 이 PC 설정을 다시 여세요.',
      'This browser is no longer remembered: it was not used for 30 days, or all remembered browsers were forgotten. Open This PC settings again with the button below.');
  const keep = $('#auth-keep');
  keep.hidden = !banner;
  keep.textContent = !banner ? '' : unsavedHere()
    ? tr('입력한 내용은 이 탭에 그대로 있습니다. 설정을 다시 연 뒤 이 탭으로 돌아오면 이어서 저장할 수 있습니다.',
      'What you entered is still in this tab. After you open settings again, come back here to save it.')
    : tr('설정을 다시 연 뒤 이 탭으로 돌아오면 그대로 이어집니다.', 'After you open settings again, come back here to carry on.');
  const section = S.mode === 'manage' && LAUNCH_SECTIONS.has(S.tab) ? S.tab : 'home';
  const open = $('#auth-open');
  open.href = 'madang://settings/' + section;
  open.textContent = missing ? tr('이 PC 설정 열기', 'Open This PC settings') : tr('이 PC 설정 다시 열기', 'Open This PC settings again');
  $('#auth-retry').textContent = tr('다시 확인', 'Check again');
  // An unzipped copy has no madang:// link; Madang.exe opens This PC settings either way (full path once status was read).
  $('#auth-hint').textContent = settingsCommand()
    ? (en ? `If nothing opens, double-click Madang.exe in the Madang app folder, or press Win+R and run ${settingsCommand()}`
      : `아무것도 열리지 않으면 마당 앱 폴더의 Madang.exe를 두 번 클릭하거나 Win+R을 누르고 ${settingsCommand()} 를 실행하세요.`)
    : tr('아무것도 열리지 않으면 마당 앱 폴더의 Madang.exe를 두 번 클릭하세요.',
      'If nothing opens, double-click Madang.exe in the Madang app folder.');
  if (!was) $('#auth-status').textContent = '';
  box.hidden = false;
  if (!banner) $('#auth-title').focus();
  else {
    if (!was) { const live = $('#auth-live'); live.textContent = ''; requestAnimationFrame(() => { live.textContent = $('#auth-title').textContent + '. ' + $('#auth-msg').textContent; }); }
    if (focus) open.focus();
  }
}

function hideAuth() {
  const box = $('#auth');
  const inside = box.contains(document.activeElement);
  box.hidden = true;
  $('#auth-status').textContent = '';
  $('#auth-live').textContent = '';
  return inside;
}

async function authBack() {
  const box = $('#auth');
  if (box.hidden) return;
  const banner = box.classList.contains('is-banner');
  if (!banner || !editing()) { hideAuth(); boot(); return; }
  if (hideAuth()) (S.mode === 'manage' ? $('#m-title') : $('#wiz-title'))?.focus({preventScroll: true});
  toast(unsavedHere() ? tr('다시 연결했습니다. 입력한 내용은 그대로입니다.', 'Access is back. What you entered is still here.') : tr('다시 연결했습니다.', 'Access is back.'));
  look();
}

async function authRetry(btn) {
  if (typeof window.madangAuth?.regain !== 'function') { boot(); return; }
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  $('#auth-status').textContent = '';
  let r;
  try { r = await window.madangAuth.regain({force: true}); } finally { btn.disabled = false; btn.removeAttribute('aria-busy'); }
  if (r?.ok) { if (!$('#auth').hidden) authBack(); return; }
  $('#auth-status').textContent = r?.error?.offline ? r.error.message
    : tr('아직 접속할 수 없습니다. 위 버튼을 누르거나 마당 앱 폴더의 Madang.exe를 두 번 클릭하세요.', 'Still no access. Use the button above, or double-click Madang.exe in the Madang app folder.');
}

// ---------- boot ----------

function fatal(msg) {
  $('#boot').hidden = true;
  $('#auth').hidden = true;
  $('#wizard').hidden = true;
  $('#manage').hidden = true;
  $('#fatal-msg').textContent = msg;
  $('#fatal').hidden = false;
  $('#fatal-retry').focus();
}

// Set by the launcher before this script runs (madang://settings/<section>); used once, when configured.
let launched = false;
function launchSection() {
  if (launched) return '';
  launched = true;
  const v = window.madangSection;
  return typeof v === 'string' && SECTION_TABS.has(v) ? v : '';
}

async function boot() {
  $('#fatal').hidden = true;
  $('#boot').hidden = false;
  if (typeof window.madangLocal !== 'function') {
    fatal(tr('설정 도우미와 연결되지 않았습니다. 마당 앱을 다시 실행해 설정 화면을 열어 주세요.', 'Not connected to the setup helper. Restart the Madang app and open the settings screen.'));
    return;
  }
  try { await readStatus(); } catch (e) { if (e?.auth) showAuth(e.auth); else fatal(errText(e)); return; }
  if (!$('#auth').hidden) hideAuth();
  const st = S.status;
  if (!st || typeof st !== 'object') { fatal(tr('PC 상태를 읽지 못했습니다.', 'Could not read the PC status.')); return; }
  const prog = st.wizard && typeof st.wizard === 'object' && st.wizard.v === 1 ? st.wizard : null;
  T.lastDraft = JSON.stringify(prog);
  if (st.wizardLost) toast(tr('쓰다 만 설정 초안이 손상되어 버렸습니다.', 'The unfinished setup draft was damaged and has been dropped.'));
  // A server created before a reload: ask it about the master password before the wizard is drawn.
  if (!st.configured || prog?.switching === true) await primeOwner(st);
  if (st.configured && prog && prog.switching === true) startWizard(prog);
  else if (st.configured) {
    if (prog) clearDraft();
    // A launcher section or the kept tab.
    S.tab = launchSection() || keptTab() || S.tab;
    startManage();
    // Another program asked for the window of a new connection. Once; a reload shows only the tab.
    const name = window.madangConnect;
    delete window.madangConnect;
    if (typeof name === 'string') showConnect(name);
  }
  else startWizard(prog);
}

function wire() {
  $('#fatal-retry').addEventListener('click', boot);
  $('#auth-open').addEventListener('click', () => {
    // Only the navigation this click starts, in this same task; a later reload or Back still asks.
    launching = true;
    setTimeout(() => { launching = false; }, 0);
    $('#auth-status').textContent = tr('새 탭에서 이 PC 설정을 여는 중입니다. 브라우저가 묻는다면 ‘열기’를 고르세요.',
      'Opening This PC settings in a new tab. If your browser asks, choose Open.');
  });
  $('#auth-retry').addEventListener('click', e => authRetry(e.currentTarget));
  window.addEventListener('madang-auth', e => {
    if (e.detail?.state === 'lost') showAuth(e.detail.reason);
    else if (e.detail?.state === 'restored') authBack();
  });
  $('#wiz-form').addEventListener('submit', e => { e.preventDefault(); next(); });
  $('#wiz-back').addEventListener('click', () => { if (!S.op && S.step > 0 && S.phase === 'review') showStep(S.step - 1); });
  $('#m-save').addEventListener('click', saveManage);
  $('#m-revert').addEventListener('click', revertManage);
  $('#m-console').addEventListener('click', e => openConsole(e.currentTarget));
  $('#m-ilson').addEventListener('click', e => openIlson(e.currentTarget));
  $('#wiz-cancel').addEventListener('click', cancelSwitch);
  $('#wiz-stop').addEventListener('click', e => hostAction('stop', e.currentTarget));

  $('#m-tabs').addEventListener('keydown', e => {
    const tabs = [...document.querySelectorAll('#m-tabs [role="tab"]')];
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    const keys = {ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1};
    if (!(e.key in keys)) return;
    e.preventDefault();
    const t = tabs[(keys[e.key] + tabs.length) % tabs.length];
    t.focus();
    showTab(t.id.slice(4), {focus: false});
  });

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's' && insDialog && insDialog.open) {
      e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's' && S.mode === 'manage') {
      e.preventDefault();
      if (!$('#savebar').hidden) saveManage();
      else toast(tr('저장할 변경 사항이 없습니다.', 'There are no changes to save.'));
    }
  });

  window.addEventListener('beforeunload', e => {
    if (launching) return;
    if (dirty() || S.op) { e.preventDefault(); e.returnValue = ''; }
  });
  // Back from the browser's password page: check the master password by itself.
  // A Dot status read waits for a visible page. Coming back, as from connecting in ChatGPT, the cards are read again at once.
  document.addEventListener('visibilitychange', () => { if (S.mode === 'manage') { look(); maybeLoadDot(); readQuietly(); if (S.tab === 'dots') dwStatusChanged(); } });
  window.addEventListener('pagehide', () => { if (S.mode === 'wizard') persistWizard(); });
}

Object.assign(page, {showAuth, ownerSecurity, startManage, startWizard, takeStatus, rested, silentChanged, showTab, openRequested,
  tabOf: id => TABS.find(t => t.id === tabId(id)), syncSavebar, persistSoon, syncRequestBadges, drawConsoleWay});
wire();
boot();
