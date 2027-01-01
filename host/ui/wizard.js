// 마당 PC 설정 — the first-run wizard.
import {$, KIND_NAME, PAIR_TTL, SERVER_KINDS, WORKER, add, baseName, clamp, confirmDialog, en, focusOn, h, icon, isLoopback, kindInfo, label, modeName, normOrigin, plural, refill, str, toast, tr} from './core/dom.js';
import {S, T, changed, connected, draftFrom, frag, invalid, knownServers, mergeStored, nameError, ownerBlocking, ownerOf, page, providersError, rebased, rootsError, serverError, showError, snapshot, textField} from './core/store.js';
import {api, busy, change, clearDraft, cloudSignIn, errText, know, openConsole, openExternal, persistWizard, readStatus, refreshStatus, save, syncLocks} from './core/api.js';
import {confirmAccess, permissionPanel} from './tabs/access.js';
import {detect, providersPanel} from './tabs/agents.js';
import {openPassword} from './tabs/security.js';
import {autoStartRow, checkOwner, drawOwner, hostControl, ownerSet, rootsPanel} from './tabs/server.js';
import {checksBlock} from './tabs/home.js';

// ---------- wizard ----------

const STEPS = [
  {id: 'welcome', title: tr('마당을 이 PC에 연결합니다', 'Connect Madang to this PC'), nav: tr('시작', 'Start'),
    lede: tr('작업 콘솔에서 이 PC의 Codex·Claude Code·Antigravity·Pi에 일을 맡기도록 준비합니다.', 'Let the Madang console hand work to Codex, Claude Code, Antigravity and Pi on this PC.'),
    render: welcomeStep, validate: nameError},
  {id: 'server', title: tr('어떤 서버를 쓸까요?', 'Which server do you want to use?'), nav: tr('서버', 'Server'),
    lede: tr('지시와 결과가 오가는 곳입니다. 나중에 바꿀 수 있습니다.', 'Where instructions and results travel. You can change it later.'),
    render: serverStep, validate: serverError},
  {id: 'providers', title: tr('이 PC 에이전트를 등록합니다', 'Register this PC’s agents'), nav: tr('이 PC 에이전트', 'This PC agents'),
    lede: tr('이 PC에서 지시를 실행할 도구와 모델입니다. 찾은 도구를 확인하고 필요하면 로그인하세요. ChatGPT Dot은 저장한 뒤 따로 연결합니다.', 'The tools and models on this PC that run your instructions. Check what was found and sign in if needed. A ChatGPT Dot is connected separately after saving.'),
    render: () => { const el = providersPanel(); maybeAutoDetect(el); return el; }, validate: providersError},
  {id: 'roots', title: tr('작업 공간을 정합니다', 'Set up workspaces'), nav: tr('작업 공간', 'Workspaces'),
    lede: tr('에이전트가 일을 시작하는 곳입니다. 무엇을 해도 되는지는 다음 단계에서 이 PC 전체에 한 번 정합니다.', 'Where agents start work. What they may do is set once for this whole PC, in the next step.'),
    render: rootsPanel, validate: rootsError},
  {id: 'policy', title: tr('이 PC 권한을 정합니다', 'Choose this PC’s permission'), nav: tr('이 PC 권한', 'This PC’s permission'),
    lede: tr('이 PC의 에이전트가 무엇을 해도 되는지 여기서 한 번 고릅니다. 이 PC의 모든 프로젝트와 방에 똑같이 적용되고, 나중에 바꿀 수 있습니다.', 'Choose once what the agents on this PC may do. It holds for all projects and rooms of this PC, and you can change it later.'),
    render: permissionPanel, validate: () => null},
  {id: 'finish', title: tr('확인하고 저장합니다', 'Review and save'), nav: tr('저장과 확인', 'Save and check'),
    lede: tr('저장하면 서버에 등록되고 에이전트가 시작됩니다.', 'Saving registers this PC and starts the agents.'),
    render: finishStep, validate: () => null},
];
const FINISH = STEPS.length - 1;

function maybeAutoDetect(panel) {
  if (S.autoDetected || S.draft.providers.length) return;
  S.autoDetected = true;
  setTimeout(() => { if (panel.isConnected) detect(); }, 150);
}

let base = '';   // what was saved when this setup began, or when its review was drawn anew
// From management: a look at moving to another server, with a copy of what is being edited there (S.held).
// own: straight to making this PC the owner PC of the server it is connected to.
export function startWizard(prog, {own = false} = {}) {
  S.held = S.mode === 'manage' ? S.draft : null;
  S.mode = 'wizard';
  clearInterval(T.poll);
  S.switching = !!S.held || prog?.switching === true;
  S.draft = S.held ? JSON.parse(JSON.stringify(S.held)) : draftFrom(S.status);
  base = snapshot(draftFrom(S.status));
  // What was allowed for one server is not allowed for another.
  S.draft.permission = 'read';
  S.draft.origin = '';
  S.phase = 'review';
  S.serverKind = '';
  S.origins = {local: '', cloud: '', pair: ''};
  S.cloud = {accounts: [], accountId: '', name: 'madang', note: null, own, found: null};
  if (own) S.serverKind = 'cloud';
  S.pair = {origin: '', code: '', hostId: '', codeOrigin: '', expires: 0, approved: false, confirming: false, note: null};
  S.knownOrigin = '';
  S.checks = null;
  S.autoDetected = S.switching;
  if (prog) {
    if (prog.draft && typeof prog.draft === 'object') mergeStored(prog.draft);
    if (SERVER_KINDS.some(k => k[0] === prog.serverKind)) S.serverKind = prog.serverKind;
    if (typeof prog.deployName === 'string') S.cloud.name = prog.deployName;
    if (typeof prog.pairOrigin === 'string') S.pair.origin = prog.pairOrigin;
    if (prog.pairApproved === true && typeof prog.origin === 'string' && prog.origin) {
      S.pair.approved = true;
      S.pair.hostId = str(prog.pairHostId);
      S.origins.pair = prog.origin;
    }
    // The Host's own record wins: an approval it verified, even when this draft predates it. A code that still waits for one goes on,
    // with the time it has left.
    const {pairing} = S.status;
    if (!S.pair.approved && pairing) {
      const {origin, hostId, code, expiresAt} = pairing;
      if (code) Object.assign(S.pair, {code, hostId, codeOrigin: origin, expires: expiresAt});
      else if (pairing.approved && normOrigin(S.pair.origin) === origin) {
        Object.assign(S.pair, {approved: true, hostId});
        S.origins.pair = origin;
      }
    }
    const known = knownServers().find(k => k.origin === prog.known);
    if (known && known.kind === S.serverKind) { S.origins[known.kind] = known.origin; S.knownOrigin = known.origin; }
  }
  const pending = str(S.status.pendingOrigin);
  if (pending && pending !== S.origins.pair) {
    const kind = isLoopback(pending) ? 'local' : 'cloud';
    S.origins[kind] = pending;
    if (!S.serverKind) S.serverKind = kind;
  }
  const accounts = S.status.cloud && Array.isArray(S.status.cloud.accounts) ? S.status.cloud.accounts : [];
  S.cloud.accounts = accounts.filter(a => a && typeof a.id === 'string');
  if (S.cloud.accounts.length === 1) S.cloud.accountId = S.cloud.accounts[0].id;
  S.draft.origin = S.origins[S.serverKind] || '';

  S.furthest = clamp(prog ? prog.furthest : S.switching ? FINISH : 0, 0, FINISH);
  S.step = clamp(prog ? prog.step : S.switching ? 1 : 0, 0, S.furthest);
  if (!S.draft.origin && S.step > 1) S.step = 1;
  if (!S.draft.origin && !S.switching) S.furthest = Math.min(S.furthest, 1);
  // A created server without its master password resumes where the password is made.
  if (ownerBlocking() && S.step > 1) S.step = 1;
  S.resumed = !!prog && (S.step > 0 || S.furthest > 0);
  $('#wiz-cancel').hidden = !S.switching;
  $('#wiz-stop').hidden = !hostControl();
  document.body.classList.remove('has-savebar');
  $('#wiz-heading').textContent = S.switching ? tr('다른 서버로 옮기기', 'Move to another server') : tr('처음 설정', 'First-time setup');
  persistWizard();

  $('#boot').hidden = true;
  $('#manage').hidden = true;
  $('#wizard').hidden = false;
  showStep(S.step, {focus: false});
  if (S.resumed) toast(tr('하던 설정을 이어서 진행합니다.', 'Continuing the setup where you left off.'));
}

export async function cancelSwitch() {
  if (S.op) return;
  const ok = await confirmDialog({title: tr('서버 옮기기를 그만둘까요?', 'Cancel the server move?'), body: tr('지금 연결된 서버를 그대로 씁니다. 이 화면에서 바꾼 내용은 저장되지 않습니다.', 'The server connected now stays in use. Changes made on this screen are not saved.'), ok: tr('옮기기 그만두기', 'Cancel move')});
  if (!ok) return;
  clearDraft();
  S.switching = false;
  await busy(tr('이 PC 설정 화면을 불러오는 중…', 'Loading This PC settings…'), readStatus);
  page.startManage();
}

function renderRail() {
  const ol = $('#wiz-steps');
  const locked = S.phase !== 'review';
  ol.replaceChildren(...STEPS.map((s, i) => {
    const state = i === S.step ? 'current' : i < S.furthest || locked ? 'done' : i === S.furthest ? 'open' : 'todo';
    const lock = locked || i > S.furthest;
    return h('li', {class: state},
      h('button', {type: 'button', 'aria-current': i === S.step ? 'step' : null, disabled: lock || !!S.op, dataset: {locked: String(lock)},
        on: {click: () => goTo(i)}},
        h('span', {class: 'num', 'aria-hidden': 'true'}, state === 'done' ? icon('check', 14) : String(i + 1)),
        h('span', {class: 'rail-label'}, s.nav),
        state === 'done' && h('span', {class: 'sr'}, tr(' (완료)', ' (done)'))));
  }));
  $('#wiz-bar').style.width = `${Math.round(((S.step + 1) / STEPS.length) * 100)}%`;
  $('#wiz-count').textContent = `${S.step + 1} / ${STEPS.length}`;
  ol.querySelector('[aria-current="step"]')?.scrollIntoView({block: 'nearest', inline: 'nearest'});
}

function goTo(i) {
  if (S.op || i === S.step) return;
  // Moving forward from the rail still validates the steps in between.
  for (let k = S.step; k < i; k++) {
    const err = STEPS[k].validate();
    if (err) { if (k !== S.step) showStep(k); invalid(err); return; }
  }
  showStep(i);
}

export function showStep(i, {focus = true} = {}) {
  S.step = i;
  S.furthest = Math.max(S.furthest, i);
  clearInterval(T.pair);
  const s = STEPS[i];
  const after = i === FINISH && S.phase !== 'review';
  $('#wiz-title').textContent = after ? tr('연결을 확인합니다', 'Checking the connection') : s.title;
  $('#wiz-lede').textContent = after ? '' : s.lede;
  showError('');
  $('#wiz-body').replaceChildren(s.render());
  renderRail();
  updateFooter();
  persistWizard();
  if (focus) {
    window.scrollTo({top: 0});
    $('#wiz-title').focus({preventScroll: true});
  }
}

function updateFooter() {
  const foot = $('#wiz-foot');
  const back = $('#wiz-back');
  const next = $('#wiz-next');
  const finishLocked = S.step === FINISH && S.phase !== 'review';
  foot.hidden = finishLocked;
  back.hidden = S.step === 0;
  if (S.step === FINISH) next.replaceChildren(tr('저장하고 연결', 'Save and connect'));
  else next.replaceChildren(tr('다음', 'Next'), icon('chevron', 18));
  syncLocks();
}

export async function next() {
  if (S.op) return;
  const err = STEPS[S.step].validate();
  if (err) { invalid(err); return; }
  if (S.step === FINISH) { await saveWizard(); return; }
  showStep(S.step + 1);
}

function welcomeStep() {
  const items = [
    ['server', tr('서버와 마스터 비밀번호', 'Server and master password'), tr('새 서버 만들기 · 기존 서버에 참여 · 이 PC에서만', 'Create a new server · join an existing one · this PC only')],
    ['bot', tr('이 PC 에이전트', 'This PC agents'), tr('도구 찾기와 로그인', 'Find tools and sign in')],
    ['folder', tr('작업 공간', 'Workspaces'), tr('작업을 시작할 곳을 고릅니다.', 'Choose where work starts.')],
    ['shield', tr('이 PC 권한과 확인', 'This PC’s permission, and check'), tr('에이전트가 해도 되는 일, 시작 방식, 저장, 점검, 다음 할 일', 'What agents may do, startup, save, check, next steps')],
  ];
  return frag(
    S.resumed && h('p', {class: 'callout soft'}, tr('하던 설정을 불러왔습니다.', 'Your earlier setup was restored.')),
    h('ol', {class: 'intro'}, items.map(([ic, t, d]) => h('li', {},
      h('span', {class: 'intro-ic'}, icon(ic, 20)),
      h('span', {}, h('strong', {}, t), h('span', {class: 'hint'}, d))))),
    textField({id: 'pc-name', labelText: tr('이 PC의 이름', 'Name of this PC'), value: S.draft.name, maxlength: 40,
      hint: tr('콘솔에 보이는 이름. 예) 집 데스크톱', 'Shown in the console, e.g. Home desktop'), set: v => { S.draft.name = v; }}));
}

const readyMark = () => [icon('check', 16), tr('준비됨', 'Ready')];
function serverStep() {
  const detail = h('div', {class: 'server-detail'});
  const choices = h('fieldset', {class: 'choices'},
    h('legend', {class: 'sr'}, tr('서버 종류', 'Server type')),
    SERVER_KINDS.map(([v, t, d, ic, badge]) => h('label', {class: 'choice', dataset: {kind: v}},
      h('input', {type: 'radio', name: 'server-kind', value: v, checked: S.serverKind === v,
        on: {change: () => { S.serverKind = v; S.draft.origin = S.origins[v] || ''; showError(''); changed(); persistWizard(); drawDetail(); }}}),
      h('span', {class: 'choice-ic'}, icon(ic, 22)),
      h('span', {class: 'choice-text'},
        h('span', {class: 'choice-title'}, t, badge && h('span', {class: 'choice-badge'}, badge)),
        h('span', {class: 'choice-desc'}, d)),
      h('span', {class: 'choice-done'}, S.origins[v] ? readyMark() : null))));

  // What the part of the chosen kind draws into and reports to.
  const step = {detail, setOrigin, created, afterCreate};
  function setOrigin(kind, origin) {
    S.origins[kind] = origin;
    S.knownOrigin = '';
    if (S.serverKind === kind) S.draft.origin = origin;
    changed();
    persistWizard();
    drawDetail();
    const mark = choices.querySelector(`input[value="${kind}"]`)?.closest('label')?.querySelector('.choice-done');
    if (mark) mark.replaceChildren(...readyMark());
    // A server made here gets its master password first.
    focusOn($('#owner-pw') || $('#wiz-next'), detail);
  }
  // A created server, then its master password (step 2 of this panel).
  function created(text, origin) {
    T.ownerSlot = h('div', {class: 'owner-slot'});
    refill(detail, h('div', {class: 'owner-step done'},
      h('h3', {class: 'owner-head'}, h('span', {class: 'owner-num done', 'aria-hidden': 'true'}, icon('check', 14)), text),
      h('p', {class: 'mono owner-origin'}, origin)), T.ownerSlot);
    drawOwner();
    // Back on this step after a reload or from another step: ask the server once.
    const o = ownerOf(origin);
    if (!o.checked && ownerBlocking()) setTimeout(checkOwner, 0);
  }
  function afterCreate(kind, origin, text) {
    setOrigin(kind, origin);
    toast(text);
  }

  function drawDetail() {
    clearInterval(T.pair);
    T.ownerSlot = null;
    const k = S.serverKind;
    if (!k) { refill(detail, h('p', {class: 'hint'}, tr('위에서 하나를 고르세요. 처음이라면 ‘새 서버 만들기’를 권합니다.', 'Choose one above. If you are new, ‘Create a new server’ is recommended.'))); return; }
    ({local: drawLocal, cloud: drawCloud, pair: drawPair})[k](step);
  }

  drawDetail();
  // Waits, as the steps do, while a server is being made or asked (core/api.js syncLocks): the answer is for the one chosen here.
  const kinds = (...above) => h('div', {class: 'stack loose', id: 'server-kinds'}, above, choices);
  const known = knownServers();
  if (!known.length) return frag(kinds(), detail);
  const useKnown = k => {
    S.serverKind = k.kind;
    S.origins[k.kind] = k.origin;
    S.knownOrigin = k.origin;
    if (k.kind === 'pair') { S.pair.origin = k.origin; S.pair.approved = true; S.pair.code = ''; }
    S.draft.origin = k.origin;
    showError('');
    changed();
    persistWizard();
    $('#wiz-body').replaceChildren(serverStep());
    $('#wiz-next').focus();
    toast(tr('전에 쓰던 서버를 골랐습니다.', 'Chose a server you used before.'));
  };
  return frag(kinds(
    h('div', {class: 'stack tight'},
      h('h2', {class: 'sub'}, tr('전에 연결했던 서버', 'Previously connected servers')),
      h('ul', {class: 'known'}, known.map(k => {
        const sel = S.draft.origin === k.origin;
        const [, , , ic] = kindInfo(k.kind), kt = KIND_NAME[k.kind];
        return h('li', {class: sel ? 'selected' : null},
          h('span', {class: 'known-ic'}, icon(ic, 18)),
          h('span', {class: 'known-text'}, h('strong', {}, kt), h('span', {class: 'mono'}, k.origin)),
          h('button', {type: 'button', class: sel ? 'sm primary' : 'sm', 'aria-pressed': String(sel), 'aria-label': en ? `Use server ${k.origin}` : `${k.origin} 서버 사용`,
            on: {click: () => useKnown(k)}}, sel ? icon('check', 14) : null, sel ? tr('선택됨', 'Selected') : tr('이 서버 사용', 'Use this server')));
      }))),
    h('p', {class: 'or'}, h('span', {}, tr('또는 새로 연결', 'Or connect a new one')))), detail);
}

function ready(text, origin, extra) {
  return h('div', {class: 'ready'},
    h('span', {class: 'ready-ic'}, icon('check', 18)),
    h('span', {class: 'ready-text'}, h('strong', {}, text), h('span', {class: 'mono'}, origin)),
    extra);
}

function drawLocal({detail, created, afterCreate}) {
  if (S.origins.local && S.knownOrigin !== S.origins.local) { created(tr('이 PC에 서버를 만들었습니다', 'The server on this PC is created'), S.origins.local); return; }
  if (S.origins.local) { refill(detail, ready(tr('이 PC 전용 서버를 씁니다', 'Using the server on this PC'), S.origins.local)); return; }
  const btn = h('button', {type: 'button', id: 'local-create', class: 'primary', on: {click: async () => {
    const r = await change(null, 'local', {wait: {text: tr('이 PC에 서버를 만드는 중…', 'Creating a server on this PC…'), btn}});
    if (r) afterCreate('local', r.origin, tr('이 PC에 서버를 만들었습니다.', 'The server on this PC is created.'));
  }}}, icon('monitor'), tr('이 PC에 서버 만들기', 'Create a server on this PC'));
  refill(detail, h('div', {class: 'stack'},
    h('p', {}, tr('인터넷 계정 없이 이 PC 안에 서버를 만듭니다. 만든 뒤 바로 마스터 비밀번호를 정합니다.', 'Creates a server inside this PC, no online account needed. Right after, you set the master password.')),
    h('p', {class: 'hint'}, tr('Dot과 휴대폰을 쓰려면 나중에 ‘이 PC 설정 → 연결과 시작 → 서버 옮기기’에서 Cloudflare 서버로 옮길 수 있습니다.', 'To use the Dot or a phone later, move to a Cloudflare server in ‘This PC settings → Connection and startup → Move servers’.')),
    h('div', {class: 'actions'}, btn)));
}

function drawCloud(step) {
  const {detail, created, afterCreate} = step;
  if (S.origins.cloud && S.knownOrigin !== S.origins.cloud) { created(tr('Cloudflare에 서버를 만들었습니다', 'The server is created on Cloudflare'), S.origins.cloud); return; }
  if (S.origins.cloud) { refill(detail, ready(tr('전에 쓰던 Cloudflare 서버를 씁니다', 'Using a Cloudflare server from before'), S.origins.cloud)); return; }
  const c = S.cloud;
  const signedIn = c.accounts.length > 0;
  const loginBtn = h('button', {type: 'button', id: 'cf-login', class: signedIn ? null : 'primary', on: {click: async () => {
    const r = await cloudSignIn(loginBtn);
    if (!r) return;
    c.accounts = (Array.isArray(r.accounts) ? r.accounts : []).filter(a => a && typeof a.id === 'string');
    c.found = null;
    c.accountId = c.accounts.length === 1 ? c.accounts[0].id : c.accounts.some(a => a.id === c.accountId) ? c.accountId : '';
    if (c.note?.kind === 'login') c.note = null;
    drawCloud(step);
    if (!c.accounts.length) showError(tr('이 Cloudflare 로그인에서 쓸 수 있는 계정을 찾지 못했습니다. 계정 권한을 확인하고 다시 로그인하세요.', 'No usable account was found for this Cloudflare sign-in. Check the account permissions and sign in again.'));
    else focusOn(detail.querySelector('input[name="cf-account"]:checked') || detail.querySelector('input[name="cf-account"]') || detail.querySelector('#cf-name'), loginBtn);
  }}}, icon('cloud'), signedIn ? tr('다시 로그인', 'Sign in again') : tr('Cloudflare 로그인', 'Sign in to Cloudflare'));
  const deployBtn = h('button', {type: 'button', id: 'cf-create', class: 'primary', disabled: !signedIn, on: {click: deploy}},
    icon('server'), c.note && c.note.kind !== 'taken' ? tr('다시 시도', 'Try again') : tr('서버 만들기', 'Create server'));
  const address = h('span', {class: 'mono'});
  const showAddress = () => {
    const n = c.name.trim().toLowerCase();
    address.textContent = `https://${WORKER.test(n) ? n : '…'}.${tr('<내-하위도메인>', '<your-subdomain>')}.workers.dev`;
  };
  showAddress();
  async function deploy() {
    if (!c.accountId) { showError(tr('서버를 만들 Cloudflare 계정을 고르세요.', 'Choose the Cloudflare account for the server.')); detail.querySelector('input[name="cf-account"]')?.focus(); return; }
    const name = c.name.trim();
    if (!WORKER.test(name)) { invalid({msg: tr('서버 이름은 영문 소문자·숫자·하이픈(-)으로 63자 이내이고, 하이픈으로 시작하거나 끝날 수 없습니다.', 'The server name uses lowercase letters, digits and hyphens (-), up to 63 characters, and cannot start or end with a hyphen.'), sel: '#cf-name'}); return; }
    let err = null;
    const r = await change(null, 'deploy', {body: {accountId: c.accountId, name}, wait: {btn: deployBtn, quiet: true, failed: e => { err = e; }, hold: detail,
      text: tr('Cloudflare에 서버를 만드는 중… 몇 분 걸릴 수 있으니 창을 닫지 마세요.', 'Creating the server on Cloudflare… This can take minutes; keep this window open.')}});
    if (r) {
      c.note = null;
      afterCreate('cloud', r.origin, tr('Cloudflare에 서버를 만들었습니다.', 'The server is created on Cloudflare.'));
      return;
    }
    if (!err) return;
    c.note = {kind: cloudFailure(err), text: errText(err)};
    drawCloud(step);
    focusOn(detail.querySelector(c.note.kind === 'taken' ? '#cf-name' : c.note.kind === 'login' ? '#cf-login' : '#cf-create'), detail);
  }
  const accounts = signedIn
    ? h('fieldset', {class: 'accounts'}, h('legend', {class: 'field'}, tr('Cloudflare 계정', 'Cloudflare account')),
      c.accounts.map(a => h('label', {class: 'radio-row'},
        h('input', {type: 'radio', name: 'cf-account', id: `cf-account-${a.id}`, value: a.id, checked: c.accountId === a.id,
          on: {change: () => { c.accountId = a.id; if (c.found) { c.found = null; drawCloud(step); } }}}),
        h('span', {}, str(a.name) || a.id))))
    : null;
  refill(detail, h('ol', {class: 'sub-steps'},
    h('li', {class: signedIn ? 'done' : ''},
      h('strong', {}, tr('Cloudflare에 로그인', 'Sign in to Cloudflare')),
      h('p', {class: 'hint'}, signedIn
        ? tr('로그인했습니다. 다른 계정을 쓰려면 다시 로그인하세요.', 'Signed in. To use another account, sign in again.')
        : tr('브라우저에서 로그인하고 마당의 접근을 허용합니다. 계정이 없으면 그 화면에서 무료로 만들 수 있습니다.', 'Sign in in the browser and allow Madang access. No account? You can sign up for free there.')),
      h('div', {class: 'actions'}, loginBtn)),
    h('li', {class: signedIn ? '' : 'todo'},
      h('strong', {}, tr('계정과 서버 이름', 'Account and server name')),
      accounts,
      textField({id: 'cf-name', labelText: tr('서버 이름', 'Server name'), value: c.name, maxlength: 63, mono: true,
        hint: tr('영문 소문자·숫자·하이픈. 서버 주소의 앞부분이 됩니다.', 'Lowercase letters, digits and hyphens. It becomes the start of the server address.'),
        set: v => { c.name = v; if (c.note?.kind === 'taken') c.note = null; showAddress(); }, onEnter: () => deploy()}),
      h('p', {class: 'cf-address hint'}, h('span', {}, tr('서버 주소: ', 'Server address: ')), address),
      h('p', {class: 'hint', id: 'cf-free'}, tr('Cloudflare가 주는 무료 주소입니다. 터널을 설치할 필요가 없습니다.', 'Cloudflare gives you this address for free. There is no tunnel to install.'))),
    h('li', {class: signedIn ? '' : 'todo'},
      h('strong', {}, tr('서버 만들기', 'Create the server')),
      h('p', {class: 'hint'}, tr('몇 분 걸릴 수 있습니다. 만든 뒤 바로 여기서 마스터 비밀번호를 정합니다.', 'This can take a few minutes. Right after, you set the master password here.')),
      h('p', {class: 'hint', id: 'cf-pc-off'}, tr('이 PC를 꺼도 서버는 계속 돌아갑니다. 이 PC에 맡긴 일은 PC가 켜질 때까지 최대 하루 기다립니다.', 'The server keeps running while this PC is off. Work for this PC waits up to a day for it to come back.')),
      c.note && cloudNote(c.note),
      h('div', {class: 'actions'}, deployBtn))), existingServers(step));
}

// A server that is there already, whose owner PC lost its key or is to be replaced: whoever holds the Cloudflare account decides.
function existingServers(step) {
  const {detail, setOrigin} = step, c = S.cloud, signedIn = c.accounts.length > 0;
  const findBtn = h('button', {type: 'button', id: 'cf-find', disabled: !signedIn, on: {click: async () => {
    if (!c.accountId) { showError(tr('서버가 있는 Cloudflare 계정을 고르세요.', 'Choose the Cloudflare account the server is in.')); detail.querySelector('input[name="cf-account"]')?.focus(); return; }
    const r = await busy(tr('이 계정에서 마당 서버를 찾는 중…', 'Looking for Madang servers in this account…'), () => api('cloud-workers', {accountId: c.accountId}), findBtn, {hold: detail});
    if (!r) return;
    c.own = true;
    c.found = (Array.isArray(r.workers) ? r.workers : []).filter(w => w && typeof w.name === 'string' && typeof w.origin === 'string');
    drawCloud(step);
    focusOn(detail.querySelector('[data-own]') || detail.querySelector('#cf-find'), detail);
  }}}, icon('search', 16), tr('마당 서버 찾기', 'Find Madang servers'));
  async function own(w, btn) {
    const r = await change(null, 'cloud-recover', {body: {accountId: c.accountId, name: w.name}, wait: {text: tr('이 PC를 주인 PC로 등록하는 중…', 'Making this PC the owner PC…'), btn, hold: detail},
      ask: () => confirmDialog({
        title: tr('이 PC를 주인 PC로 등록할까요?', 'Make this PC the owner PC?'),
        body: [en ? `This PC takes over ${w.origin}. The former owner PC can no longer manage it.` : `이 PC가 ${w.origin} 의 주인 PC가 됩니다. 전 주인 PC에서는 더 이상 관리할 수 없습니다.`,
          tr('작업 콘솔의 로그인이 모두 끝나고 등록한 브라우저가 지워집니다. Dot 연결, 방, 마스터 비밀번호는 그대로입니다.', 'Every work console sign-in ends and registered browsers are removed. Dot connections, rooms and the master password stay.')],
        ok: tr('주인 PC로 등록', 'Make it the owner PC'), danger: true,
      })});
    if (!r) return;
    if (r.configured === true) ownerSet(r.origin);
    setOrigin('cloud', r.origin);
    toast(tr('이 PC를 주인 PC로 등록했습니다. 끝까지 진행해 저장하세요.', 'This PC is the owner PC now. Go on to the end and save.'));
  }
  return h('details', {class: 'adv', id: 'cf-existing', open: c.own, on: {toggle: e => { c.own = e.currentTarget.open; }}},
    h('summary', {}, tr('이미 만든 서버의 주인 PC로 등록', 'Take over a server that is already there')),
    h('div', {class: 'stack tight'},
      h('p', {class: 'hint'}, tr('PC를 바꿨거나 설정을 지웠을 때 씁니다. 서버를 만든 Cloudflare 계정으로 로그인하면 이 PC에서 다시 관리할 수 있습니다.',
        'For a new PC, or after the settings were deleted. Sign in with the Cloudflare account that created the server to manage it from this PC again.')),
      !signedIn && h('p', {class: 'hint'}, tr('먼저 위에서 Cloudflare에 로그인하세요.', 'First sign in to Cloudflare above.')),
      h('div', {class: 'actions'}, findBtn),
      c.found && (c.found.length ? h('ul', {class: 'known', id: 'cf-found'}, c.found.map(w => {
        const btn = h('button', {type: 'button', class: 'sm', 'data-own': w.name, 'data-key': `own:${w.name}`, 'aria-label': en ? `Make this PC the owner PC of ${w.origin}` : `${w.origin} 의 주인 PC로 등록`, on: {click: () => own(w, btn)}}, tr('주인 PC로 등록', 'Make it the owner PC'));
        return h('li', {}, h('span', {class: 'known-ic'}, icon('cloud', 18)), h('span', {class: 'known-text'}, h('strong', {}, w.name), h('span', {class: 'mono'}, w.origin)), btn);
      })) : h('p', {class: 'hint', id: 'cf-none', role: 'status'}, tr('이 계정에는 마당 서버가 없습니다. 다른 계정을 고르거나 다시 로그인하세요.', 'This account has no Madang server. Choose another account or sign in again.')))));
}

function drawPair({detail, setOrigin}) {
  const p = S.pair;
  if (S.origins.pair) {
    const again = h('button', {type: 'button', class: 'quiet', on: {click: () => {
      S.origins.pair = '';
      S.draft.origin = '';
      p.approved = false;
      S.knownOrigin = '';
      changed();
      persistWizard();
      drawPair({detail, setOrigin});
      $('#pair-origin', detail).focus();
    }}}, tr('다른 서버로 연결', 'Connect to another server'));
    refill(detail, ready(tr('기존 서버에 연결을 승인했습니다', 'The connection to the existing server is approved'), S.origins.pair, again));
    return;
  }
  const getBtn = h('button', {type: 'button', id: 'pair-get', on: {click: getCode}});
  const form = h('div', {class: 'stack'},
    textField({id: 'pair-origin', labelText: tr('기존 서버 주소', 'Existing server address'), value: p.origin, mono: true, placeholder: 'https://madang.example.workers.dev',
      hint: tr('다른 PC 작업 콘솔의 주소입니다.', 'The address of the other PC’s work console.'), set: v => { p.origin = v; if (mine() !== shown) show(); }, onEnter: () => getCode()}),
    h('div', {class: 'actions'}, getBtn));
  // The code, or why the last one ended, belongs to one server: it stands below the address only while the address is that server's.
  const mine = () => !!p.codeOrigin && normOrigin(p.origin) === p.codeOrigin;
  let shown = false, below = null;
  function show() {
    clearInterval(T.pair);
    if (p.code && p.expires <= Date.now()) Object.assign(p, {code: '', note: {kind: 'expired'}});
    shown = mine();
    below?.remove();
    below = !shown ? null : p.code ? codeCard({mine, show, expire, approved}) : p.note && pairNote(p.note);
    if (below) form.after(below);
    getBtn.classList.toggle('primary', !(shown && p.code));
    getBtn.replaceChildren(icon('link'), shown ? tr('새 코드 받기', 'Get a new code') : tr('연결 코드 받기', 'Get connection code'));
  }
  // The code ran out, here or on the server.
  function expire(note = {kind: 'expired'}) {
    const lost = below.contains(document.activeElement);
    Object.assign(p, {code: '', note});
    show();
    if (lost) getBtn.focus();
  }
  async function getCode() {
    const origin = normOrigin(p.origin);
    if (!origin) { invalid({msg: tr('서버 주소를 https://로 시작하는 전체 주소로 입력하세요.', 'Enter the full server address starting with https://.'), sel: '#pair-origin'}); return; }
    const nameErr = nameError();
    if (nameErr) { showStep(0); invalid(nameErr); return; }
    $('#pair-origin', form).value = p.origin = origin;
    const r = await change(null, 'pair', {body: {origin, name: S.draft.name.trim()}, wait: {text: tr('서버에 연결 코드를 요청하는 중…', 'Requesting a connection code from the server…'), btn: getBtn}});
    if (!r) return;
    const code = String(r.code || '').replace(/\D/g, ''), hostId = str(r.hostId);
    // The server already accepts this PC (an earlier code was approved): no new code, nothing to type.
    if (r.approved === true && hostId) {
      if (normOrigin(p.origin) !== origin) return;
      approved(origin, hostId);
      toast(tr('이 서버가 이미 이 PC를 승인했습니다. 저장하면 이 PC가 등록됩니다.', 'This server has already approved this PC. This PC registers when you save.'));
      return;
    }
    if (!code || !hostId) { showError(tr('연결 코드를 받지 못했습니다. 다시 시도해 주세요.', 'No connection code was received. Please try again.')); return; }
    Object.assign(p, {code, hostId, codeOrigin: origin, expires: Date.now() + PAIR_TTL, note: null});
    persistWizard();
    show();
    focusOn(detail.querySelector('.code'), getBtn);
  }
  // Approved by the server (a confirmed code, or an earlier approval the Host found).
  function approved(origin, hostId) {
    Object.assign(p, {approved: true, hostId, code: '', codeOrigin: '', note: null});
    S.knownOrigin = '';
    setOrigin('pair', origin);
  }
  refill(detail, form);
  show();
}

// The code of this PC with its time left, and the button that asks the server whether it was approved there.
function codeCard({mine, show, expire, approved}) {
  const p = S.pair, {codeOrigin: origin, hostId} = p;
  const left = h('span', {class: 'code-left'});
  const tick = () => {
    const s = Math.max(0, Math.ceil((p.expires - Date.now()) / 1000)), time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    left.textContent = p.confirming ? tr('서버에 확인하는 중…', 'Checking with the server…') : en ? `${time} left` : `${time} 남음`;
  };
  const digits = p.code.replace(/(\d{4})(?=\d)/g, '$1 ');
  const consoleBtn = h('button', {type: 'button', on: {click: () => openExternal(`${origin}/console`)}}, icon('external', 16), tr('기존 작업 콘솔 열기', 'Open the existing work console'));
  const noteBox = h('div', {class: 'pair-note-box'}, p.note && pairNote(p.note));
  const okBtn = h('button', {type: 'button', class: 'primary', id: 'pair-confirm', on: {click: confirm}}, icon('check'), tr('승인했습니다', 'I approved it'));
  // Only the server's answer marks this PC approved; pressing the button alone records nothing.
  async function confirm() {
    if (S.op) return;
    p.note = null;
    noteBox.replaceChildren();
    p.confirming = true;
    tick();
    let failure = null;
    const r = await change(null, 'pair-confirm', {body: {origin, hostId}, wait: {text: tr('서버에서 승인을 확인하는 중…', 'Checking the approval with the server…'), btn: okBtn, quiet: true, failed: e => { failure = e; }}});
    p.confirming = false;
    // Another address was written while the server answered. The Host keeps an approval; asking for a code there finds it.
    if (!mine()) return;
    if (r) {
      // The server may have accepted an earlier code of this PC; its PC ID is the one that registers.
      approved(origin, str(r.hostId) || hostId);
      toast(tr('서버가 승인을 확인했습니다. 저장하면 이 PC가 등록됩니다.', 'The server confirmed the approval. This PC registers when you save.'));
      return;
    }
    const kind = pairFailure(failure);
    if (kind === 'expired' || kind === 'missing') { expire({kind, text: kind === 'missing' ? errText(failure) : ''}); return; }
    p.note = {kind, text: kind === 'error' || kind === 'stale' ? errText(failure) : ''};
    show();
    // The code may have run out while the server answered.
    focusOn($('#pair-confirm') || $('#pair-get'));
  }
  const card = h('div', {class: 'code-card'},
    h('div', {class: 'code-pair'},
      h('div', {class: 'stack tight'},
        h('p', {class: 'field'}, 'PC ID'),
        h('p', {class: 'code-id mono'}, hostId)),
      h('div', {class: 'stack tight'},
        h('p', {class: 'field'}, tr('연결 코드', 'Connection code')),
        h('p', {class: 'code', tabindex: '-1', 'aria-label': en ? `PC ID ${hostId}, connection code ${p.code.split('').join(' ')}` : `PC ID ${hostId}, 연결 코드 ${p.code.split('').join(' ')}`}, digits))),
    left,
    h('ol', {class: 'steps'},
      h('li', {}, tr('기존 작업 콘솔에 로그인합니다.', 'Sign in to the existing work console.')),
      h('li', {}, tr('‘콘솔 설정 → PC 연결’에 PC ID와 코드를 넣고 승인합니다.', 'Enter the PC ID and code in ‘Console settings → Connect a PC’ and approve.')),
      h('li', {}, tr('‘승인했습니다’를 누르면 마당이 서버에 확인합니다.', 'Press ‘I approved it’. Madang checks with the server.'))),
    noteBox,
    h('div', {class: 'actions'}, consoleBtn, okBtn));
  tick();
  // The server decides while it is being asked; the local countdown never cuts that answer off.
  T.pair = setInterval(() => { if (p.confirming || p.expires > Date.now()) tick(); else expire(); }, 1000);
  return card;
}

// Why a pairing confirmation failed: the server has not seen the approval yet, the code ran out,
// or anything else (shown as the server's own words).
// The kinds are the keys of host/control.mjs pairErrors.
const PAIR_KINDS = {missing: 'missing', stale: 'stale', waiting: 'unapproved', expired: 'expired'};
const pairFailure = e => Object.hasOwn(PAIR_KINDS, e?.kind || '') ? PAIR_KINDS[e.kind] : 'error';
function pairNote({kind, text}) {
  const [title, body] = kind === 'unapproved'
    ? [tr('아직 승인되지 않았습니다', 'Not approved yet'),
      tr('서버가 이 PC의 승인을 받지 못했습니다. 기존 작업 콘솔의 ‘콘솔 설정 → PC 연결’에 위의 PC ID와 연결 코드를 넣어 승인한 뒤 다시 누르세요.',
        'The server has not received an approval for this PC. In the existing work console, enter the PC ID and connection code above under ‘Console settings → Connect a PC’, approve it, then press the button again.')]
    : kind === 'expired'
    ? [tr('연결 코드가 만료되었습니다', 'The connection code expired'),
      tr('코드는 15분 동안만 쓸 수 있습니다. 새 코드를 받아 기존 작업 콘솔에서 다시 승인하세요. 만료 직전에 이미 승인했다면 ‘새 코드 받기’가 그 승인을 찾아 바로 연결합니다.',
        'A code works for 15 minutes. Get a new code and approve it again in the existing work console. If you approved just before it expired, ‘Get a new code’ finds that approval and connects right away.')]
    : kind === 'missing'
    ? [tr('새 연결 코드가 필요합니다', 'A new connection code is needed'), text || tr('이전 연결 요청이 남아 있지 않습니다. 새 코드를 받으세요.', 'The earlier connection request is gone. Get a new code.')]
    : kind === 'stale'
    ? [tr('연결 요청이 바뀌었습니다', 'The connection request changed'), text || tr('화면을 새로 고친 뒤 다시 확인하세요.', 'Reload this page and check again.')]
    : [tr('승인을 확인하지 못했습니다', 'Could not check the approval'), text || tr('잠시 뒤 다시 시도해 주세요.', 'Please try again in a moment.')];
  return h('div', {class: ['error', 'stale'].includes(kind) ? 'callout danger pair-note' : 'callout pair-note', role: 'alert', dataset: {kind}},
    icon('alert', 18),
    h('div', {class: 'stack tight'}, h('strong', {}, title), h('span', {}, body)));
}

// Why creating the Cloudflare server stopped (the kinds of host/cloud.mjs CloudError), and what to do.
// Only a different name creates a different server; trying again with the same name continues the same one.
const cloudFailure = e => ['subdomain', 'taken', 'login'].includes(e?.kind) ? e.kind : 'retry';
function cloudNote({kind, text}) {
  const [title, body] = kind === 'subdomain'
    ? [tr('workers.dev 하위 도메인이 필요합니다', 'A workers.dev subdomain is needed'),
      tr('Cloudflare 대시보드의 Workers & Pages에서 계정의 workers.dev 하위 도메인을 한 번 정하세요. 그런 다음 ‘다시 시도’를 누르면 같은 이름으로 이어서 만듭니다.',
        'In the Cloudflare dashboard, open Workers & Pages and choose the account’s workers.dev subdomain once. Then press ‘Try again’ to continue with the same name.')]
    : kind === 'taken'
    ? [tr('이 이름은 쓸 수 없습니다', 'This name cannot be used'),
      tr('이 계정에 같은 이름의 다른 Worker가 있습니다. 서버 이름을 바꾼 뒤 서버 만들기를 누르세요. 전에 만든 마당 서버라면 아래 ‘이미 만든 서버의 주인 PC로 등록’을 쓰세요.', 'Another Worker in this account already uses this name. Change the server name, then press Create server. If it is a Madang server you made before, use ‘Take over a server that is already there’ below.')]
    : kind === 'login'
    ? [tr('Cloudflare에 다시 로그인하세요', 'Sign in to Cloudflare again'),
      tr('로그인이 끝났거나 계정 권한이 바뀌었습니다. ‘다시 로그인’ 뒤 같은 계정과 이름으로 다시 시도하세요.', 'The sign-in ended or the account permissions changed. Press ‘Sign in again’, then try again with the same account and name.')]
    : [tr('서버를 다 만들지 못했습니다', 'The server was not finished'),
      [text, tr('같은 계정과 이름으로 ‘다시 시도’를 누르면 멈춘 곳부터 이어서 만듭니다. 서버가 두 개 생기지 않습니다.', 'Press ‘Try again’ with the same account and name to continue where it stopped. No second server is created.')].filter(Boolean).join(' ')];
  const dash = kind === 'subdomain' && h('div', {class: 'actions'},
    h('button', {type: 'button', class: 'sm', on: {click: () => openExternal('https://dash.cloudflare.com/?to=/:account/workers-and-pages')}},
      icon('external', 16), tr('Cloudflare 대시보드 열기', 'Open the Cloudflare dashboard')));
  return h('div', {class: kind === 'retry' || kind === 'subdomain' ? 'callout cloud-note' : 'callout danger cloud-note', role: 'alert', dataset: {kind}},
    icon('alert', 18), h('div', {class: 'stack tight'}, h('strong', {}, title), h('span', {}, body), dash));
}

function finishStep() {
  const wrap = h('div', {class: 'stack loose'});
  if (S.phase === 'review') {
    const d = S.draft;
    const on = d.providers.filter(p => p.enabled);
    const kind = SERVER_KINDS.find(k => k[0] === S.serverKind);
    const row = (t, v, step) => h('div', {class: 'sum-row'},
      h('dt', {}, t),
      h('dd', {}, v),
      h('dd', {class: 'sum-edit'}, h('button', {type: 'button', class: 'quiet sm', 'data-key': `edit-${step}`, 'aria-label': en ? `Edit ${t}` : `${t} 고치기`, on: {click: () => showStep(step)}}, tr('고치기', 'Edit'))));
    const later = t => h('span', {class: 'later'}, t, h('span', {class: 'hint'}, tr(' · 나중에 추가 가능', ' · can add later')));
    const folderText = d.roots.length ? h('span', {}, en ? `${plural(d.roots.length, 'folder', 'folders')} · ` : `폴더 ${d.roots.length}개 · `, d.roots.slice(0, 3).map(baseName).join(', '), d.roots.length > 3 ? tr(' 외', ' and more') : '') : null;
    const wsParts = [d.pcWorkspace && tr('폴더를 정하지 않고 시작 가능', 'Can start without choosing a folder'), folderText].filter(Boolean);
    const wsValue = wsParts.length ? (wsParts.length === 1 ? wsParts[0] : h('span', {}, wsParts[0], ' · ', wsParts[1])) : later(tr('작업 공간 없음', 'No workspace'));
    // add() skips null; Element.append would print it as the text ‘null’.
    add(wrap, [
      h('dl', {class: 'summary'},
        row(tr('PC 이름', 'PC name'), d.name.trim(), 0),
        row(tr('서버', 'Server'), h('span', {}, kind ? KIND_NAME[kind[0]] : '', h('span', {class: 'mono block'}, d.origin)), 1),
        row(tr('이 PC 에이전트', 'This PC agents'), on.length ? on.map(label).join(', ') : later(tr('켜 둔 도구 없음', 'No tools turned on')), 2),
        row(tr('작업 공간', 'Workspaces'), wsValue, 3),
        row(tr('이 PC 권한', 'This PC’s permission'), [modeName(d.permission), S.switching && S.status.permission !== d.permission && h('span', {class: 'hint block', id: 'review-now'}, en ? `It is ‘${modeName(S.status.permission)}’ now.` : `지금은 ‘${modeName(S.status.permission)}’입니다.`)], 4)),
      // Startup is its own choice; Connection and startup changes it later.
      h('section', {class: 'stack tight', id: 'wiz-startup', 'aria-labelledby': 'wiz-startup-title'},
        h('h2', {class: 'sub', id: 'wiz-startup-title'}, icon('power', 18), tr('시작 방식', 'Startup')),
        h('div', {class: 'switches'}, autoStartRow())),
      S.switching
        ? h('p', {class: 'hint'}, tr('지금 서버는 ‘전에 연결했던 서버’에 남아 돌아갈 수 있습니다.', 'The current server stays under ‘Previously connected servers’ so you can return.'))
        : S.serverKind === 'pair' || S.knownOrigin
          ? null
          : h('p', {class: 'hint'}, tr('저장하면 이 PC가 새 서버에 등록되고 연결을 점검합니다.', 'Saving registers this PC on the new server and checks the connection.'))]);
  } else {
    const done = h('button', {type: 'button', class: 'primary', on: {click: finishWizard}}, tr('이 PC 설정으로', 'Go to This PC settings'));
    const consoleBtn = h('button', {type: 'button', on: {click: () => openConsole(consoleBtn)}}, icon('external', 16), tr('작업 콘솔 열기', 'Open the work console'));
    const banner = h('p', {class: 'callout ok'}, icon('check', 18), tr('저장했습니다. 연결을 확인합니다.', 'Saved. Checking the connection.'));
    const block = checksBlock(() => {
      const bad = !connected() || S.checks.some(c => !c.ok);
      banner.className = bad ? 'callout' : 'callout ok';
      banner.replaceChildren(icon(bad ? 'alert' : 'check', 18), bad
        ? tr('확인할 항목이 있습니다. 고친 뒤 다시 확인하거나 ‘이 PC 설정’에서 고치세요.', 'Some items need attention. Fix them and check again, or later in ‘This PC settings’.')
        : isLoopback(str(S.draft.origin))
          ? tr('연결했습니다. 이제 작업 콘솔에서 일을 맡기세요.', 'Connected. Hand work to this PC from the work console.')
          : tr('연결했습니다. 이제 작업 콘솔이나 Dot에서 일을 맡기세요.', 'Connected. Hand work to this PC from the work console or the Dot.'));
    });
    wrap.append(banner, block, nextSteps(consoleBtn, done));
  }
  return wrap;
}

// What to do after a successful save, as a checklist: the console, the master password while there is none, the Dot
// (the Dot tab) and settings later. A done item says so; nothing here changes anything.
function nextSteps(consoleBtn, done) {
  const origin = str(S.draft.origin);
  const remote = /^https:\/\//i.test(origin) && !isLoopback(origin);
  const joined = S.serverKind === 'pair';
  // The console is the next thing to open; settings stay one press away.
  consoleBtn.className = 'primary';
  done.className = '';
  const go = (id, text, tab) => h('button', {type: 'button', class: 'sm', id, on: {click: () => finishWizard(tab)}}, text, icon('chevron', 14));
  const item = (key, ic, title, todo, body, ...more) => h('li', {'data-next': key}, h('span', {class: 'next-ic'}, icon(ic, 18)),
    h('div', {class: 'stack tight'}, h('strong', {}, title, todo && [' ', h('span', {class: 'badge next-state need', 'data-next-state': 'todo'}, tr('할 일', 'To do'))]), h('p', {class: 'hint'}, body), ...more));
  return h('section', {class: 'next-steps', 'aria-labelledby': 'next-title'},
    h('h2', {class: 'sub', id: 'next-title'}, tr('다음 할 일 체크리스트', 'Next steps checklist')),
    h('ol', {class: 'next-list'},
      item('console', 'browser', tr('작업 콘솔 열기', 'Open the work console'), null,
        joined ? tr('기존 서버의 비밀번호로 로그인해 이 PC가 목록에 있는지 확인합니다.', 'Sign in with the existing server’s password and check that this PC is listed.')
          : tr('마스터 비밀번호로 로그인하면 이 브라우저가 저절로 등록됩니다. 방을 만들고 이 PC에 일을 맡깁니다.', 'Sign in with the master password and this browser is registered by itself. Then create a room and hand work to this PC.'),
        h('div', {class: 'actions'}, consoleBtn)),
      S.status?.ownerPending === true && item('password', 'key', tr('마스터 비밀번호', 'Master password'), true,
        tr('아직 정하지 않았습니다. 작업 콘솔에 로그인하려면 먼저 정하세요.', 'Not set yet. Set it first: signing in to the work console needs it.'),
        h('div', {class: 'actions'}, go('next-password', tr('보안과 기기 열기', 'Open Security and devices'), 'security'))),
      remote
        ? item('dot', 'plug', tr('Dot 연결 (선택)', 'Connect a Dot (optional)'), null,
          [joined && tr('Dot이 이미 이 서버에 연결되어 있다면 더 할 일이 없습니다. ', 'If the Dot already uses this server, nothing more is needed. '),
            tr('Dot 탭의 ‘새 연결’이 주소 넣기부터 구독까지 차례로 안내합니다.', '‘New connection’ in the Dot tab takes you from the address to the subscription, step by step.')],
          h('div', {class: 'actions'}, go('next-dot', tr('Dot 탭 열기', 'Open the Dot tab'), 'dots')))
        : item('dot', 'monitor', tr('Dot은 이 서버에 연결할 수 없습니다', 'The Dot cannot reach this server'), null,
          tr('이 PC 전용 서버는 이 PC의 브라우저에서만 열립니다. Dot이나 휴대폰을 쓰려면 ‘이 PC 설정 → 연결과 시작 → 서버 옮기기’에서 Cloudflare 서버를 만드세요.', 'A this-PC-only server opens only in a browser on this PC. To use the Dot or a phone, create a Cloudflare server in ‘This PC settings → Connection and startup → Move servers’.')),
      item('settings', 'shield', tr('설정은 언제든 바꿀 수 있습니다', 'Change settings any time'), null,
        tr('이 PC 에이전트, 작업 공간, 이 PC 권한은 ‘이 PC 설정’에서 바꿉니다.', 'This PC agents, workspaces and this PC’s permission are in ‘This PC settings’.'),
        h('div', {class: 'actions'}, done))));
}

async function saveWizard() {
  for (const v of [nameError, serverError, providersError, rootsError]) {
    const err = v();
    if (err) { if (err.step !== S.step) showStep(err.step); invalid(err); return; }
  }
  if (!(await confirmAccess())) { showStep(STEPS.findIndex(x => x.id === 'policy')); return; }
  const r = await save(S.draft, base, {agreed: true, apply: know,
    wait: {text: tr('설정을 저장하고 서버에 등록하는 중…', 'Saving settings and registering on the server…'), btn: $('#wiz-next'), hold: $('#wiz-body')}});
  if (!r) {
    // What another window has saved meanwhile comes into the review, for the next try. The server and the
    // permission are this setup's own.
    const {origin, permission} = S.draft;
    base = rebased(S.draft, base, S.status);
    Object.assign(S.draft, {origin, permission});
    refill($('#wiz-body'), finishStep());
    persistWizard();
    return;
  }
  // The last step says what is still to be done on this server.
  await refreshStatus();
  S.held = null;
  clearDraft();
  $('#wiz-cancel').hidden = true;
  S.phase = 'verify';
  S.checks = null;
  showStep(FINISH);
}

async function finishWizard(tab) {
  if (!await busy(tr('이 PC 설정 화면을 불러오는 중…', 'Loading This PC settings…'), readStatus)) return;
  clearDraft();
  S.switching = false;
  S.tab = typeof tab === 'string' ? tab : 'home';
  page.startManage();
  // Straight to the master password when that is what was chosen.
  if (S.tab === 'security' && S.status?.ownerPending === true) openPassword();
}
