// 마당 PC 설정 — This PC agents: the tools this PC runs, sign-in, models, reasoning levels and the optional Madang skill.
import {$, HOSTS, MAX_MODELS, MAX_PROVIDERS, MODEL, WORDS, confirmDialog, dates, en, focusOn, h, hostName, icon, label, patch, place, plural, redrawOne, refill, str, strs, toast, tr} from '../core/dom.js';
import {S, byLevel, byModel, changed, cleanProvider, defaultHome, discKey, draftEntry, effHome, entryGone, fieldError, fieldFixed, hostLevels, levelMap, mergeDetected, more, newProvider, page, savedModels, showError, switchRow, textField} from '../core/store.js';
import {api, busy, change, errText, pickText, reads, serverText} from '../core/api.js';
import {dotsTabShown, openDotHub} from './dots.js';

// ---------- providers ----------

// An answer goes to the agent it is about, and from there to the card that shows it then: since it was asked for, the tab may have been
// left or drawn anew. agents: the parts of the panel drawn last.
let agents = null;
let noneFound = false;         // the last search found no tool on this PC
// agent -> what its card shows besides the agent itself: {uid, editing: the model whose levels are open, signedIn, saved: its ID is registered}
const views = new WeakMap();
let seen = 0;
function viewOf(p) {
  if (!views.has(p)) views.set(p, {uid: `p${++seen}`, editing: '', signedIn: null, saved: false});
  return views.get(p);
}
const cardOf = p => [...agents?.list.children ?? []].find(c => c.__p === p);
/** Agents that have just been saved: from now on their IDs stay, also on a card that goes on being filled in. */
export function agentsSaved(list) {
  for (const p of S.draft.providers) if (list.some(q => q.id === p.id.trim())) { viewOf(p).saved = true; cardOf(p)?.__show(); }
}

export function providersPanel() {
  agents = {
    list: h('div', {class: 'provider-list'}),
    count: h('p', {class: 'hint', 'aria-live': 'polite'}),
    detectBtn: h('button', {type: 'button', id: 'pv-detect', on: {click: detect}}, icon('search'), tr('설치된 도구 찾기', 'Find installed tools')),
    addBtns: Object.entries(HOSTS).map(([host, info]) =>
      h('button', {type: 'button', class: 'chip-btn', 'data-key': `pv-add-${host}`, 'aria-label': en ? `Add ${info.name} agent` : `${info.name} 에이전트 추가`, on: {click: () => addOne(host)}}, icon('plus', 16), info.name)),
  };
  drawAgents();
  return h('div', {class: 'stack'},
    h('div', {class: 'toolbar'},
      agents.detectBtn,
      h('div', {class: 'add-group', role: 'group', 'aria-label': tr('도구 직접 추가', 'Add a tool manually')}, h('span', {class: 'hint'}, tr('직접 추가', 'Add manually')), agents.addBtns)),
    dotPointer(),
    agents.list, agents.count,
    skillsCard());
}
// The card of an agent that stays is not made again: it may be in hand.
function drawAgents() {
  const cards = S.draft.providers.map(p => cardOf(p) || providerCard(p));
  place(agents.list, cards.length ? cards : [noAgents()]);
  for (const c of cards) c.__show();
  follow();
}
// What one card says depends on the others, too: whether two share a settings folder, under which names, and how many are in use.
function follow() {
  const ps = S.draft.providers, on = ps.filter(p => p.enabled).length;
  say(agents.count, ps.length ? (en ? `${ps.length} registered · ${on} in use · up to ${MAX_PROVIDERS}` : `${ps.length}개 등록 · ${on}개 사용 중 · 최대 ${MAX_PROVIDERS}개`) : '');
  for (const b of agents.addBtns) b.disabled = ps.length >= MAX_PROVIDERS;
  for (const p of ps) cardOf(p)?.__follow();
}
// A line that is read out when it changes, and only then.
function say(el, text, warn = false) {
  if (el.textContent !== text) el.textContent = text;
  if (warn) el.dataset.tone = 'warn'; else delete el.dataset.tone;
}
const noAgents = () => h('div', {class: 'empty', id: 'pv-none'},
  icon('bot', 28),
  h('p', {}, noneFound ? tr('이 PC에 설치된 에이전트가 없습니다.', 'No agent is installed on this PC.') : tr('아직 등록된 에이전트가 없습니다.', 'No agents registered yet.')),
  noneFound ? h('p', {class: 'hint'}, tr('설치 방법: ', 'How to install: '),
    Object.values(HOSTS).flatMap((x, i) => [i ? ' · ' : '', h('a', {href: x.get, target: '_blank', rel: 'noreferrer'}, x.name)])) : null,
  noneFound ? h('p', {class: 'hint'}, tr('하나를 설치하고 로그인한 뒤 ‘설치된 도구 찾기’를 다시 누르세요. ChatGPT Dot만 쓴다면 없어도 됩니다.', 'Install one, sign in, then press ‘Find installed tools’ again. With only a ChatGPT Dot you do not need one.')) :
  h('p', {class: 'hint'}, tr('‘설치된 도구 찾기’를 누르거나 나중에 추가하세요.', 'Press ‘Find installed tools’, or add them later.')));

export async function detect() {
  const r = await busy(tr('이 PC에 설치된 도구를 찾는 중…', 'Looking for tools installed on this PC…'), () => api('detect', {}), agents.detectBtn);
  if (!r) return;
  const n = mergeDetected(r.providers);
  // The Host names every tool it knows; one that is here has its executable.
  noneFound = !(Array.isArray(r.providers) && r.providers.some(p => p?.executable));
  changed();
  drawAgents();
  if (n || S.draft.providers.length) toast(n ? (en ? `Found ${plural(n, 'new agent', 'new agents')}.` : `에이전트 ${n}개를 새로 찾았습니다.`) : tr('새로 찾은 도구가 없습니다. 직접 추가할 수 있습니다.', 'No new tools found. You can add them manually.'));
}
function addOne(host) {
  if (S.draft.providers.length >= MAX_PROVIDERS) { toast(en ? `You can register up to ${MAX_PROVIDERS} agents.` : `에이전트는 ${MAX_PROVIDERS}개까지 등록할 수 있습니다.`); return; }
  const p = newProvider(host);
  S.draft.providers.push(p);
  S.cardOpen.set(p, true);
  changed();
  drawAgents();
  $('[data-field="name"]', cardOf(p)).focus();
}
async function removeOne(p) {
  const wasSaved = S.mode === 'manage' && (S.status.providers || []).some(q => q && q.id === p.id);
  const ok = await confirmDialog({
    title: en ? `Delete agent ‘${label(p)}’?` : `‘${label(p)}’ 에이전트를 삭제할까요?`,
    body: wasSaved ? tr('저장하면 연결된 방의 대상에서도 빠집니다. 저장 전에는 되돌릴 수 있습니다.', 'On save it also leaves its rooms as a recipient. You can undo until you save.') : tr('목록에서 뺍니다.', 'Removes it from the list.'),
    ok: tr('삭제', 'Delete'), danger: true,
  });
  if (!ok) return;
  const i = S.draft.providers.indexOf(p);
  if (i < 0) { entryGone(); return; }
  S.draft.providers.splice(i, 1);
  changed();
  drawAgents();
  const cards = agents.list.querySelectorAll('details.provider > summary');
  (cards[Math.min(i, cards.length - 1)] || agents.detectBtn).focus();
}

// A ChatGPT Dot is not a tool this PC runs: one line says so and points at the Dot tab (management only).
function dotPointer() {
  if (S.mode !== 'manage' || !dotsTabShown()) return null;
  return h('p', {class: 'callout soft dot-pointer', id: 'dot-pointer'}, icon('plug', 18),
    h('span', {}, tr('ChatGPT Dot은 이 PC의 도구가 아니라 외부 연결입니다. Dot 연결, 켜고 끄기와 작업자는 ', 'A ChatGPT Dot is an external connection, not a tool on this PC. Dot connections, turning a Dot on or off and Dot workers are in '),
      h('button', {type: 'button', class: 'linkish', id: 'dot-jump', on: {click: openDotHub}}, tr('Dot 탭', 'the Dot tab')),
      tr('에 있습니다.', '.')));
}

// ---------- Madang skill (optional) ----------

// An optional skill that lets the owner's local coding tools use Madang from conversations the owner
// has with them directly. It is separate from the work console: the agents the console runs get their
// own isolated skill set from the Host and never read these folders. 'skills' is read once each time
// the agents section is opened (not on redraws); 'skill-install' runs only when the owner presses a
// button. Both answer {skills: [{host, state}]}.
// Codex and Pi read the same folder, so they share one row, one button and one count ('shared').
// Nothing here touches the draft, the save bar or any other setting.
const SKILL_HOSTS = {
  codex: {name: 'Codex', path: '~/.agents/skills/madang', shared: 'agents'},
  pi: {name: 'Pi', path: '~/.agents/skills/madang', shared: 'agents'},
  claude: {name: 'Claude Code', path: '~/.claude/skills/madang'},
  agy: {name: 'Antigravity CLI', path: '~/.gemini/antigravity-cli/skills/madang'},
};
const SKILL_STATES = {
  missing: {badge: tr('설치 안 됨', 'Not installed'), tone: '', act: tr('설치', 'Install'), text: ''},
  update: {badge: tr('업데이트 있음', 'Update available'), tone: 'warn', act: tr('업데이트', 'Update'),
    text: tr('이 스킬 폴더만 바뀝니다.', 'Only this skill folder changes.')},
  installed: {badge: tr('설치됨', 'Installed'), tone: 'ok', text: ''},
  linked: {badge: tr('폴더 연결', 'Folder link'), tone: 'ok', copy: tr('복사본으로 전환', 'Use a copy'),
    text: tr('다른 폴더를 연결해 씁니다. 복사본으로 전환하면 원본을 유지하고 이 위치에 복사본을 만듭니다.', 'Links to another folder. Using a copy keeps the original and puts a copy here.')},
  custom: {badge: tr('직접 수정됨', 'Customized'), tone: 'warn',
    text: tr('수정되었거나 겹치는 파일은 덮어쓰지 않습니다.', 'Edited or clashing files are never overwritten.')},
  unavailable: {badge: tr('확인 불가', 'Unavailable'), tone: '',
    text: tr('지금 확인할 수 없습니다. 미설치라는 뜻은 아닙니다.', 'Cannot check now; not necessarily missing.')},
};
const skillReads = reads(), skills = {data: null, err: '', loading: false};   // data: [{host, state}] from the last answer; null until one arrives
let skillBox = null;

function readSkills(r) {
  if (!Array.isArray(r?.skills)) throw new Error(tr('스킬 상태를 읽지 못했습니다.', 'Could not read the skill status.'));
  const by = new Map();
  for (const s of r.skills) {
    if (!s || typeof s !== 'object' || !Object.hasOwn(SKILL_HOSTS, s.host) || by.has(s.host)) continue;
    by.set(s.host, Object.hasOwn(SKILL_STATES, s.state) ? s.state : 'unavailable');
  }
  return Object.keys(SKILL_HOSTS).filter(k => by.has(k)).map(host => ({host, state: by.get(host)}));
}

// One entry per skill folder: hosts that share a folder become one group named 'Codex · Pi'. The
// folder is the same, so the states should agree; a known state wins over 'unavailable', otherwise
// the first host's state is kept. 'host' is the one sent to 'skill-install' (it installs the folder).
function skillGroups(list) {
  const out = [];
  for (const s of list || []) {
    const shared = SKILL_HOSTS[s.host].shared;
    const g = shared && out.find(x => x.key === shared);
    if (g) { g.hosts.push(s.host); if (g.state === 'unavailable') g.state = s.state; continue; }
    out.push({key: shared || s.host, hosts: [s.host], state: s.state});
  }
  return out.map(g => ({...g, host: g.hosts[0], path: SKILL_HOSTS[g.hosts[0]].path,
    name: g.hosts.map(k => SKILL_HOSTS[k].name).join(' · ')}));
}

const loadSkills = () => skillReads.load(skills, async () => readSkills(await api('skills', {})), drawSkills);

// Built each time the agents section is drawn, which is when the status is read.
function skillsCard() {
  skillBox = h('section', {class: 'card stack skill-card', id: 'skill-card', 'aria-labelledby': 'skill-title'});
  loadSkills();
  return skillBox;
}

function skillRow(g) {
  const st = SKILL_STATES[g.state];
  const btn = st.act ? h('button', {type: 'button', class: g.state === 'missing' ? 'sm primary' : 'sm', 'data-key': `skill-${g.key}`,
    'aria-label': en ? `${st.act} the Madang skill for ${g.name}` : `${g.name}에 마당 스킬 ${st.act}`,
    on: {click: () => installSkill(g, btn)}}, icon(g.state === 'update' ? 'refresh' : 'plus', 14), st.act)
    : st.copy ? h('button', {type: 'button', class: 'sm', 'data-key': `skill-copy-${g.key}`,
      'aria-label': en ? `Use a copy of the Madang skill for ${g.name}` : `${g.name} 마당 스킬을 복사본으로 전환`,
      on: {click: () => copySkill(g, btn)}}, icon('copy', 14), st.copy) : null;
  const both = g.hosts.length > 1
    ? h('span', {class: 'hint'}, tr('한 폴더를 함께 써서 두 도구에 모두 적용됩니다.', 'Shared folder: applies to both tools.'))
    : null;
  return h('li', {class: 'skill-row', dataset: {state: g.state}},
    h('span', {class: 'req-text'},
      h('span', {class: 'skill-name'}, h('strong', {}, g.name), h('span', {class: `badge${st.tone ? ` ${st.tone}` : ''}`}, st.badge)),
      h('span', {class: 'mono skill-path'}, g.path),
      st.text && h('span', {class: 'hint'}, st.text),
      both),
    btn);
}

function drawSkills() {
  redrawOne('skill-tile', skillTile);
  if (!skillBox) return;
  const groups = skillGroups(skills.data);
  let status;
  if (groups.length) status = h('ul', {class: 'skill-rows', 'aria-label': tr('도구별 마당 스킬', 'Madang skill per tool')}, groups.map(skillRow));
  else if (skills.loading) status = h('p', {class: 'hint'}, tr('설치 상태를 확인하는 중…', 'Checking the install status…'));
  else if (skills.err) status = h('p', {class: 'hint', 'data-tone': 'warn'}, tr('설치 상태를 확인하지 못했습니다. ', 'Could not check the install status. '), skills.err);
  else status = h('p', {class: 'hint'}, tr('이 PC에서 스킬을 설치할 수 있는 도구를 찾지 못했습니다.', 'No tool on this PC can take the skill.'));
  patch(skillBox, h('section', {},
    h('div', {class: 'skill-head', 'data-part': 'head'},
      h('h2', {class: 'sub', id: 'skill-title', tabindex: '-1'}, icon('plug', 18), tr('마당 스킬', 'Madang skill'), h('span', {class: 'badge'}, tr('선택', 'Optional'))),
      h('button', {type: 'button', class: 'sm quiet', 'data-key': 'skill-recheck', 'aria-busy': skills.loading ? 'true' : null, on: {click: loadSkills}},
        icon('refresh', 14), tr('다시 확인', 'Check again'))),
    h('p', {}, tr('이 PC 코딩 도구와의 대화에서 마당을 바로 씁니다. 예:', 'Use Madang straight from your chats with coding tools on this PC. Try:'),
      ' ', h('span', {class: 'skill-example'}, tr('마당에서 작업을 맡기고 답을 모아 줘', 'Hand this off in Madang and collect the answers'))),
    h('div', {'aria-live': 'polite', 'data-part': 'state'}, status,
      skills.err && groups.length ? h('p', {class: 'hint', 'data-tone': 'warn'}, tr('최근 확인에 실패해 이전 상태를 보여 줍니다. ', 'The last check failed, so the earlier state is shown. '), skills.err) : null),
    more('skill-more', tr('작업 콘솔과의 관계', 'How it relates to the work console'),
      tr('이 PC 코딩 도구와의 대화에서 쓰는 선택 기능입니다. 작업 콘솔에서 일을 맡길 때는 필요 없습니다.', 'Optional, for your chats with coding tools on this PC. Not needed to hand work off in the work console.'),
      tr('설치한 뒤 새로 시작한 대화부터 적용됩니다.', 'Takes effect in conversations started after installing.'),
      tr('앱을 업데이트하면 고치지 않은 복사본은 자동으로 새 버전이 되고, 직접 고친 파일은 그대로 둡니다.', 'App updates refresh unmodified copies automatically and keep your edits.'),
      tr('스킬은 이 PC 권한을 넓히지 않습니다.', 'The skill never widens this PC’s permission.'))));
}

// An install and a copy answer with how every tool stands after it. text: what to say once this folder stands as it should.
function changeSkill(op, g, text, wait, ask) {
  const now = () => skillGroups(skills.data).find(x => x.key === g.key)?.state, right = () => ['installed', op === 'skill-install' && 'linked'].includes(now());
  return change(skillReads, op, {body: {host: g.host}, ask, wait,
    apply(r) { Object.assign(skills, {data: readSkills(r), err: '', loading: false}); drawSkills(); return true; },
    check: async () => await loadSkills() ? right() : undefined,
    done: () => right() ? text : (en ? `Madang skill for ${g.name}: ` : `${g.name} 마당 스킬: `) + SKILL_STATES[now() || 'unavailable'].badge});
}
function installSkill(g, btn) {
  const {name} = g, updated = g.state === 'update';
  return changeSkill('skill-install', g, en ? `${updated ? 'Updated' : 'Installed'} the Madang skill for ${name}. Start a new conversation to use it.` : `${name}에 마당 스킬을 ${updated ? '업데이트' : '설치'}했습니다. 새 대화에서 쓸 수 있습니다.`,
    {text: en ? `Installing the Madang skill for ${name}…` : `${name}에 마당 스킬을 설치하는 중…`, btn});
}
// A linked folder becomes a bundled copy only after the owner confirms. The original folder and any
// edits made there stay as they are.
function copySkill(g, btn) {
  const name = g.name;
  return changeSkill('skill-copy', g, en ? `${name} now uses a copy of the Madang skill. Start a new conversation to use it.` : `${name}을(를) 마당 스킬 복사본으로 전환했습니다. 새 대화에서 쓸 수 있습니다.`,
    {text: en ? `Putting a copy of the Madang skill in place for ${name}…` : `${name}에 마당 스킬 복사본을 만드는 중…`, btn},
    () => confirmDialog({
      title: tr('복사본으로 전환할까요?', 'Use a copy instead?'),
      body: en
        ? `The folder link for ${name} is replaced by a fresh copy of the skill bundled with Madang. The original folder is not changed, and any edits you made there stay there; they are not carried into the copy. App updates refresh the copy while it is unmodified and keep your edits once you change it.`
        : `${name}의 폴더 연결을 마당에 포함된 최신 스킬 복사본으로 바꿉니다. 원본 폴더는 바꾸지 않으며, 원본에서 고친 내용은 원본에 그대로 남고 복사본으로 옮겨지지 않습니다. 앱을 업데이트하면 고치지 않은 복사본은 자동으로 새 버전이 되고, 직접 고친 내용은 유지됩니다.`,
      ok: tr('복사본으로 전환', 'Use a copy'),
    }));
}

// Overview tile: shows what is already known and never reads by itself; opening it reads the status.
// Counts skill folders, so Codex and Pi sharing one folder count once.
export function skillTile() {
  const groups = skillGroups(skills.data);
  const n = st => groups.filter(g => g.state === st).length;
  const value = !groups.length ? tr('선택 사항', 'Optional')
    : n('update') ? tr('업데이트 있음', 'Update available')
    : n('missing') ? (en ? `${n('missing')} to install` : `설치 가능 ${n('missing')}`)
    : groups.every(g => g.state === 'unavailable') ? tr('확인 불가', 'Unavailable')
    : tr('준비됨', 'Ready');
  const sub = groups.length ? groups.map(g => `${g.name} ${SKILL_STATES[g.state].badge}`).join(' / ')
    : tr('로컬 도구 대화에서 마당 사용', 'Use Madang from local tool chats');
  return h('button', {type: 'button', class: 'tile', id: 'skill-tile', on: {click: openSkills}},
    h('span', {class: 'tile-head'}, icon('plug', 18), tr('마당 스킬', 'Madang skill')),
    h('span', {class: 'tile-value'}, value),
    h('span', {class: 'tile-sub'}, sub));
}

function openSkills() {
  page.showTab('providers', {focus: false});
  const t = document.getElementById('skill-title');
  if (!t) return;
  t.scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  t.focus({preventScroll: true});
}

// ---------- models and reasoning levels ----------

// Discovery answers are kept per tool + settings folder + executable, so a list found for one
// home is never shown for another. They are never written into the provider: `models` and
// `modelEfforts` hold only what the owner entered, so a failed discovery cannot lose them.
const discPending = new Map();
function discover(p) {
  const key = discKey(p);
  if (discPending.has(key)) return discPending.get(key);
  // A temporary copy without manual entries or manualOnly, so the answer is what the tool itself reports.
  const probe = {...cleanProvider(p), models: [], model: '', effort: '', manualOnly: false};
  delete probe.modelEfforts;
  const prev = S.disc.get(key);
  const failed = error => prev && prev.ok
    ? {...prev, failed: Date.now(), error}
    : {ok: false, models: [], modelEfforts: levelMap(null), efforts: [], defaultModel: '', at: 0, failed: Date.now(), error};
  const show = () => { for (const q of S.draft.providers) if (discKey(q) === key) cardOf(q)?.__show(); };
  // No userProviders: model lookup always reads the agent's own settings folder.
  const run = api('models', {provider: probe}).then(r => {
    r = r && typeof r === 'object' ? r : {};
    const models = [...new Set(strs(r.models).filter(m => MODEL.test(m)))].sort(byModel).slice(0, MAX_MODELS);
    const ok = r.discovered === true || (r.discovered === undefined && models.length > 0);
    return ok ? {
      ok: true, models, modelEfforts: levelMap(r.modelEfforts), efforts: byLevel(strs(r.efforts)),
      defaultModel: MODEL.test(str(r.defaultModel)) ? r.defaultModel : '', at: Date.now(), failed: 0, error: '',
    } : failed('');
  }, e => failed(errText(e))).then(entry => {
    if (discPending.get(key) !== run) return;   // signed in meanwhile (signIn)
    discPending.delete(key);
    S.disc.set(key, entry);
    show();
    return entry;
  });
  discPending.set(key, run);
  show();
  return run;
}
// By itself once per settings folder, while the card is open.
function autoFind(p) {
  if (cardOf(p)?.open && !p.manualOnly && !S.disc.has(discKey(p))) discover(p);
}
// ‘Find models’. What is found for an agent that goes by its own list alone is put into that list.
async function findModels(p) {
  const key = discKey(p), own = p.manualOnly;
  if (discPending.has(key)) return;
  const d = await discover(p);
  // The setup saves what its review shows, so a step that was left takes in nothing more.
  if (!d || !S.draft.providers.includes(p) || discKey(p) !== key || S.mode === 'wizard' && !cardOf(p)?.isConnected) return;
  if (!d.ok || d.failed) { toast(tr('모델을 찾지 못했습니다. 직접 넣은 항목은 그대로입니다.', 'No models found. Your own entries are kept.')); return; }
  if (!own || !p.manualOnly) { toast(en ? `Found ${plural(d.models.length, 'model', 'models')}.` : `모델 ${d.models.length}개를 찾았습니다.`); return; }
  let n = 0;
  const saved = savedModels(p);
  for (const m of d.models) {
    if (p.models.includes(m) || (saved.size >= MAX_MODELS && !saved.has(m))) continue;
    saved.add(m);
    p.models.push(m);
    if (Object.hasOwn(d.modelEfforts, m) && !Object.hasOwn(p.modelEfforts, m)) p.modelEfforts[m] = d.modelEfforts[m].slice();
    n++;
  }
  if (n) { changed(); cardOf(p)?.__show(); }
  toast(n ? (en ? `Added ${plural(n, 'found model', 'found models')} to your own list.` : `찾은 모델 ${n}개를 직접 목록에 넣었습니다.`) : tr('새로 넣을 모델이 없습니다.', 'No new models to add.'));
}
async function signIn(p, btn) {
  const key = discKey(p), field = path => $(`[data-path="${path}"]`, cardOf(p)).value;
  // Another window may have changed the folder while the card went on being filled in: the sign-in is for what the card shows.
  const r = await change(null, 'login', {seen: {home: field('home'), executable: field('executable')}, now: () => S.draft.providers.includes(p) && {home: p.home, executable: p.executable},
    body: {provider: cleanProvider(p)}, wait: {text: en ? `Signing in to ${label(p)}… Finish in the window that opened.` : `${label(p)} 로그인 중… 열린 창에서 마친 뒤 돌아오세요.`, btn}});
  // Said of this settings folder. What an earlier try said does not stay either.
  viewOf(p).signedIn = r && {key, text: str(r.message) ? serverText(r.message) : tr('로그인했습니다.', 'Signed in.')};
  // The models looked for before the sign-in do not count any more.
  if (r) { S.disc.delete(key); discPending.delete(key); }
  cardOf(p)?.__show();
  if (r) autoFind(p);
}
const levelName = e => WORDS.effort[e] || e;
function levelText(list, all) {
  if (!list.length) return tr('기본값만', 'Default only');
  if (list.length === all.length && list.every((e, i) => e === all[i])) return en ? `All ${list.length} levels` : `전체 ${list.length}단계`;
  const i0 = all.indexOf(list[0]);
  if (list.length > 2 && i0 >= 0 && list.every((e, i) => all[i0 + i] === e)) return `${levelName(list[0])} ~ ${levelName(list[list.length - 1])}`;
  return list.map(levelName).join(' · ');
}
const clock = t => dates.clock(t);

// __show(): draws it as the agent is now, whatever changed it; __follow(): only what follows from the other cards and from its name.
function providerCard(p) {
  const view = viewOf(p), {uid} = view;
  view.saved ||= S.mode === 'manage' && S.status.providers.some(q => q.id === p.id);
  const title = h('span', {class: 'pv-name'});
  const meta = h('span', {class: 'pv-meta'});
  const open = S.cardOpen.has(p) ? S.cardOpen.get(p) : S.draft.providers.length <= 2;
  const card = h('details', {class: 'provider', id: uid, open},
    h('summary', {id: `${uid}-head`},
      h('span', {class: 'pv-dot', 'aria-hidden': 'true'}),
      h('span', {class: 'pv-head'}, title, meta),
      h('span', {class: 'badge'}, hostName(p)),
      icon('chevron', 18)));
  card.__p = p;
  card.addEventListener('toggle', () => { S.cardOpen.set(p, card.open); autoFind(p); });
  // Discovery shown for this card: only the entry of the current home, and none in manual-only mode.
  const shown = () => p.manualOnly ? null : S.disc.get(discKey(p)) || null;
  const allLevels = () => hostLevels(p.host);
  const autoLevels = m => { const d = shown(); return d && Object.hasOwn(d.modelEfforts, m) ? d.modelEfforts[m] : allLevels(); };
  const levelsOf = m => Object.hasOwn(p.modelEfforts, m) ? p.modelEfforts[m] : autoLevels(m);
  const toolDefault = () => shown()?.defaultModel || '';
  const sync = () => {
    title.textContent = label(p);
    meta.textContent = p.enabled ? [p.model || toolDefault() || tr('기본 모델', 'Default model'), p.effort ? (en ? `Reasoning ${levelName(p.effort)}` : `추론 ${levelName(p.effort)}`) : ''].filter(Boolean).join(' · ') : tr('사용 안 함', 'Not in use');
    card.classList.toggle('off', !p.enabled);
  };

  // settings folder: the resolved default shows while the field is empty
  const homeHint = h('p', {class: 'hint', id: `${uid}-home-hint`, 'aria-live': 'polite'});
  const homeReset = h('button', {type: 'button', class: 'quiet', id: `${uid}-home-reset`, 'aria-label': tr('설정 폴더를 기본 위치로 되돌리기', 'Reset settings folder to the default location'),
    on: {click: () => { setPath(p, 'home', ''); autoFind(p); $('[data-field="home"]', card).focus(); }}}, h('span', {}, tr('기본값으로', 'Use default')));
  function drawHome() {
    const def = defaultHome(p.host);
    homeReset.hidden = !p.home.trim();
    const mine = effHome(p).toLowerCase().replace(/[\\/]+$/, '');
    const twin = mine && S.draft.providers.find(q => q !== p && q.host === p.host && effHome(q).toLowerCase().replace(/[\\/]+$/, '') === mine);
    if (twin) homeHint.dataset.tone = 'warn'; else delete homeHint.dataset.tone;
    patch(homeHint, h('p', {}, twin
      ? en ? `Same folder as ‘${label(twin)}’. Pick another folder for another account.` : `‘${label(twin)}’ 에이전트와 같은 폴더입니다. 다른 계정이면 다른 폴더를 고르세요.`
      : [tr('도구의 기존 설정을 사용합니다. 별도 환경이 필요하면 설정 폴더를 변경하세요.', 'Uses the tool’s existing settings. Change the settings folder if you need a separate environment.'),
        !p.home.trim() && def && [' ', tr('기본: ', 'Default: '), h('span', {class: 'mono'}, def)]]));
  }

  // models
  const mlist = h('ul', {class: 'mlist', 'aria-label': en ? `Models and reasoning levels for ${label(p)}` : `${label(p)} 모델과 추론 수준`});
  const discMsg = h('p', {class: 'hint', 'aria-live': 'polite'});
  const modelSel = h('select', {id: `${uid}-model`, 'data-field': 'model', on: {change: e => { p.model = e.target.value; fieldFixed(e.target); changed(); sync(); drawSelects(); }}});
  const effortHint = h('p', {class: 'hint', id: `${uid}-effort-hint`, 'aria-live': 'polite'});
  const effortSel = h('select', {id: `${uid}-effort`, 'aria-describedby': `${uid}-effort-hint`, on: {change: e => { p.effort = e.target.value; changed(); sync(); drawSelects(); }}});
  const addIn = h('input', {type: 'text', id: `${uid}-add`, class: 'mono', 'data-loose': '', placeholder: tr('모델 ID 직접 입력', 'Enter a model ID'), maxlength: 120,
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': tr('추가할 모델 ID', 'Model ID to add'),
    on: {
      keydown: e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addModel(); } },
      input: e => fieldFixed(e.target),
    }});
  const findBtn = h('button', {type: 'button', class: 'sm', id: `${uid}-find`, on: {click: () => findModels(p)}}, icon('refresh', 16), h('span', {}, tr('모델 찾기', 'Find models')));
  const manualSw = switchRow({id: `${uid}-manual`, title: tr('직접 넣은 목록만 사용', 'Use only my own list'),
    desc: tr('자동 찾기 없이 직접 넣은 항목만 씁니다. 찾기가 계속 실패할 때 켜세요.', 'Skip discovery and use only your entries. Turn on if discovery keeps failing.'),
    checked: p.manualOnly, set: v => { p.manualOnly = v; view.editing = ''; drawAll(); autoFind(p); }});

  function rows() {
    const d = shown();
    const auto = new Set(d ? d.models : []);
    const manual = new Set(p.models);
    return [...new Set([...manual, ...auto, ...Object.keys(p.modelEfforts)])].sort(byModel)
      .map(m => ({m, manual: manual.has(m), auto: auto.has(m), custom: Object.hasOwn(p.modelEfforts, m)}));
  }
  function drawDisc() {
    const d = S.disc.get(discKey(p)), pending = discPending.has(discKey(p));
    if (pending) findBtn.setAttribute('aria-busy', 'true'); else findBtn.removeAttribute('aria-busy');
    findBtn.lastChild.textContent = p.manualOnly ? tr('찾아서 목록에 넣기', 'Find and add to list') : d ? tr('다시 찾기', 'Find again') : tr('모델 찾기', 'Find models');
    if (pending) say(discMsg, tr('모델을 찾는 중…', 'Finding models…'));
    else if (p.manualOnly) say(discMsg, tr('자동 찾기 꺼짐 · 직접 넣은 항목만 씁니다.', 'Discovery off · only your entries are used.'));
    else if (!d) say(discMsg, tr('도구에서 자동으로 찾습니다. 직접 넣은 항목이 우선합니다.', 'Found from the tool automatically. Your entries win.'));
    else if (d.ok && !d.failed) say(discMsg, en ? `Found ${plural(d.models.length, 'model', 'models')} (${clock(d.at)}). Your entries win.` : `${d.models.length}개 찾음 (${clock(d.at)}) · 직접 넣은 항목이 우선합니다.`);
    else say(discMsg, d.ok
      ? (en ? `Search failed; showing the list from ${clock(d.at)}. Your entries are kept.` : `찾기 실패 · ${clock(d.at)} 목록을 보여 줍니다. 직접 넣은 항목은 그대로입니다.`)
      : tr('모델을 찾지 못했습니다. 로그인과 설정 폴더를 확인하거나 직접 넣으세요.', 'No models found. Check sign-in and the settings folder, or add them below.'), true);
  }
  function drawList() {
    const list = rows(), all = allLevels();
    refill(mlist, list.length ? list.map(r => modelRow(r, all)) : h('li', {class: 'mlist-empty'},
      p.manualOnly ? tr('직접 넣은 모델이 없어 도구 기본 모델을 씁니다.', 'No models entered; the tool’s default is used.') : tr('아직 없습니다. 모델 찾기를 누르거나 직접 넣으세요.', 'None yet. Press Find models or add one.')));
  }
  function modelRow({m, manual, auto, custom}, all) {
    const open = view.editing === m;
    const id = `${uid}-${list2id(m)}`, edId = `${id}-ed`;
    const lv = h('span', {class: 'm-lv'});
    const customTag = h('span', {class: 'tag custom'}, tr('수준 직접', 'Custom levels'));
    const syncRow = () => {
      const has = Object.hasOwn(p.modelEfforts, m);
      lv.textContent = levelText(levelsOf(m), all);
      customTag.hidden = !has;
      li.toggleAttribute('data-custom', has);
    };
    const editBtn = h('button', {type: 'button', class: 'sm quiet', id: `${id}-lv`, 'aria-expanded': open ? 'true' : 'false', 'aria-controls': open ? edId : null,
      'aria-label': en ? `${open ? 'Close' : 'Edit'} reasoning levels for ${m}` : `${m} 추론 수준 ${open ? '닫기' : '편집'}`, on: {click: () => toggleEdit(m)}}, open ? tr('닫기', 'Close') : tr('수준', 'Levels'));
    const removable = manual || (custom && !auto);
    const rmBtn = removable && h('button', {type: 'button', class: 'chip-x', id: `${id}-x`,
      'aria-label': manual ? (en ? `Remove model ${m}` : `${m} 모델 빼기`) : (en ? `Clear level settings for ${m}` : `${m} 수준 설정 지우기`), title: manual ? tr('빼기', 'Remove') : tr('수준 설정 지우기', 'Clear level settings'),
      on: {click: () => removeModel(m)}}, icon('x', 14));
    const li = h('li', {class: 'mrow', dataset: {model: m}},
      h('div', {class: 'mrow-main'},
        h('span', {class: 'm-name'},
          h('span', {class: 'm-id mono'}, m),
          manual && h('span', {class: 'tag manual'}, tr('직접', 'Manual')),
          auto && h('span', {class: 'tag'}, tr('자동', 'Auto')),
          !manual && !auto && h('span', {class: 'tag'}, tr('목록에 없음', 'Not listed')),
          customTag),
        h('span', {class: 'm-act'}, lv, editBtn, rmBtn)),
      open && levelEditor(m, edId, all, syncRow));
    syncRow();
    return li;
  }
  function levelEditor(m, id, all, syncRow) {
    const has = () => Object.hasOwn(p.modelEfforts, m);
    const offered = byLevel([...new Set([...all, ...(has() ? p.modelEfforts[m] : [])])]);
    const set = levels => { if (levels) p.modelEfforts[m] = levels; else delete p.modelEfforts[m]; draw(); changed(); syncRow(); drawSelects(); };
    const boxes = offered.map(e => h('input', {type: 'checkbox', id: `${id}-${e}`, value: e, on: {change: () => set(byLevel(boxes.filter(b => b.checked).map(b => b.value)))}}));
    const autoR = h('input', {type: 'radio', id: `${id}-auto`, name: `${id}-mode`, value: 'auto', on: {change: () => set(null)}});
    const ownR = h('input', {type: 'radio', id: `${id}-own`, name: `${id}-mode`, value: 'own', on: {change: () => set(autoLevels(m).slice())}});
    const autoNote = h('span', {class: 'hint'});
    const note = h('p', {class: 'hint', id: `${id}-note`, 'aria-live': 'polite'});
    const allBtn = h('button', {type: 'button', class: 'sm', id: `${id}-all`, on: {click: () => { set(all.slice()); ownR.focus(); }}}, tr('전체 선택', 'Select all'));
    const noneBtn = h('button', {type: 'button', class: 'sm', id: `${id}-none`, on: {click: () => { set([]); ownR.focus(); }}}, tr('기본값만', 'Default only'));
    function draw() {
      const own = has(), now = levelsOf(m);
      autoR.checked = !own;
      ownR.checked = own;
      for (const b of boxes) { b.checked = now.includes(b.value); b.disabled = !own; }
      noneBtn.disabled = allBtn.disabled = !own;
      autoNote.textContent = `(${levelText(autoLevels(m), all)})`;
      say(note, !own ? tr('도구가 알려 준 수준을 따릅니다.', 'Follows the levels the tool reports.')
        : now.length ? tr('고른 수준만 콘솔에 나옵니다.', 'Only these levels are offered in the console.') : tr('기본값만 씁니다. 수준은 도구가 정합니다.', 'Default only; the tool picks the level.'));
    }
    draw();
    return h('fieldset', {class: 'm-editor', id, 'aria-describedby': `${id}-note`},
      h('legend', {class: 'sr'}, en ? `Reasoning levels for ${m}` : `${m} 추론 수준`),
      h('div', {class: 'm-mode'},
        h('label', {}, autoR, h('span', {}, tr('자동', 'Auto')), autoNote),
        h('label', {}, ownR, h('span', {}, tr('직접 지정', 'Custom')))),
      h('div', {class: 'levels', role: 'group', 'aria-label': en ? `Levels available for ${m}` : `${m}에서 고를 수 있는 수준`}, boxes.map(b => {
        const bad = !all.includes(b.value);
        return h('label', {class: bad ? 'lv-pill bad' : 'lv-pill', title: bad ? tr('이 도구가 지원하지 않는 수준입니다', 'This tool does not support this level') : null},
          b, h('span', {}, levelName(b.value), bad ? tr(' · 지원 안 함', ' · not supported') : ''));
      })),
      h('div', {class: 'm-edit-foot'}, note, h('span', {class: 'row'}, allBtn, noneBtn)));
  }
  function toggleEdit(m) {
    view.editing = view.editing === m ? '' : m;
    drawList();
    $('.m-editor input:checked', mlist)?.focus();
  }
  // A list that is the same is left alone: it may be open.
  function choose(sel, options, value) {
    patch(sel, h('select', {}, options));
    if (sel.value !== value) sel.value = value;
  }
  function drawSelects() {
    const list = rows().map(r => r.m);
    const dm = toolDefault();
    const models = !p.model || list.includes(p.model) ? list : [...list, p.model].sort(byModel);
    choose(modelSel, [
      h('option', {value: ''}, dm ? (en ? `Default (tool setting: ${dm})` : `기본값 (도구 설정: ${dm})`) : tr('기본값 (도구 설정을 따름)', 'Default (follows the tool settings)')),
      models.map(m => h('option', {value: m}, list.includes(m) ? m : (en ? `${m} · not listed` : `${m} · 목록에 없음`)))], p.model);
    // Levels follow the selected default model, ascending (off → persistent). A saved level that model
    // does not allow stays visible and is flagged; the tool then runs with its own default.
    const target = p.model || dm;
    const allowed = target ? levelsOf(target) : allLevels();
    const extra = p.effort && !allowed.includes(p.effort) ? p.effort : '';
    choose(effortSel, [
      h('option', {value: ''}, tr('기본값 (도구 설정을 따름)', 'Default (follows the tool settings)')),
      byLevel(extra ? [...allowed, extra] : allowed).map(e => h('option', {value: e}, `${levelName(e)} (${e})${e === extra ? tr(' · 지원 안 함', ' · not supported') : ''}`))], p.effort);
    const who = target || tr('기본 모델', 'Default model');
    if (extra) say(effortHint, en ? `‘${levelName(extra)}’ is not available for ${who}; the tool default is used.` : `‘${levelName(extra)}’ 수준은 ${who}에서 쓸 수 없어 도구 기본값으로 실행됩니다.`, true);
    else say(effortHint, !allowed.length ? (en ? `${who} uses the default only.` : `${who}은(는) 기본값만 씁니다.`)
      : tr('기본값입니다. 콘솔에서 지시할 때 바꿀 수 있습니다.', 'Defaults only; you can change them per instruction in the console.'));
  }
  function drawAll() {
    drawDisc();
    drawList();
    drawSelects();
    sync();
  }
  function addModel() {
    const v = addIn.value.trim();
    if (!v) return;
    if (!MODEL.test(v)) { fieldError(addIn, tr('모델 ID에는 영문, 숫자와 . _ : / @ + - 만 쓸 수 있고, 영문이나 숫자로 시작해야 합니다.', 'A model ID may contain only letters, digits and . _ : / @ + -, and must start with a letter or digit.')); return; }
    if (p.models.includes(v)) { toast(tr('이미 직접 넣은 모델입니다.', 'You have already added this model.')); return; }
    if (p.models.length >= MAX_MODELS) { toast(en ? `You can add up to ${MAX_MODELS} models.` : `모델은 ${MAX_MODELS}개까지 넣을 수 있습니다.`); return; }
    const wasAuto = !!shown()?.models.includes(v);
    p.models.push(v);
    addIn.value = '';
    showError('');
    changed();
    drawAll();
    toast(wasAuto ? (en ? `Added ${v}, found automatically, to your own list as well.` : `자동으로 찾은 ${v}을(를) 직접 목록에도 넣었습니다.`) : (en ? `Added ${v}.` : `${v}을(를) 넣었습니다.`));
    addIn.focus();
  }
  function removeModel(m) {
    const order = rows().map(r => r.m);
    const i = order.indexOf(m);
    const auto = !!shown()?.models.includes(m);
    if (p.models.includes(m)) {
      p.models = p.models.filter(x => x !== m);
      if (!auto) { delete p.modelEfforts[m]; if (p.model === m) p.model = ''; }
    } else delete p.modelEfforts[m];
    if (view.editing === m && !auto) view.editing = '';
    changed();
    drawAll();
    const rest = [...mlist.querySelectorAll('li.mrow')];
    const next = rest.find(x => x.dataset.model === m) || rest[Math.min(i, rest.length - 1)];
    (next?.querySelector('.chip-x') || next?.querySelector('.m-act button') || addIn).focus();
  }

  // login
  const loginMsg = h('p', {class: 'hint', 'aria-live': 'polite'});
  const loginBtn = h('button', {type: 'button', id: `${uid}-login`, on: {click: () => signIn(p, loginBtn)}}, icon('key'), tr('로그인', 'Sign in'));
  function drawLogin() {
    const said = view.signedIn?.key === discKey(p) && view.signedIn.text;
    say(loginMsg, said || tr('처음 쓰는 도구면 로그인하세요.', 'Sign in if this tool is new here.'));
    if (said) loginMsg.dataset.tone = 'ok';
  }

  const argsIn = h('textarea', {id: `${uid}-args`, class: 'mono', rows: 3, spellcheck: 'false', 'data-field': 'args',
    autocapitalize: 'off', autocomplete: 'off', 'aria-describedby': `${uid}-args-hint`,
    on: {input: e => { p.args = e.target.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean); changed(); drawAll(); },
      change: () => autoFind(p)}});
  argsIn.value = p.args.join('\n');

  card.append(h('div', {class: 'pv-body'},
    h('div', {class: 'grid2'},
      textField({id: `${uid}-name`, labelText: tr('표시 이름', 'Display name'), value: p.name, field: 'name', maxlength: 40,
        hint: tr('콘솔에서 받는 대상 이름', 'Recipient name in the console'), set: v => { p.name = v; follow(); }}),
      switchRow({id: `${uid}-on`, title: tr('이 에이전트 사용', 'Use this agent'), desc: tr('끄면 콘솔 받는 대상에서 빠집니다.', 'Off removes it from console recipients.'), checked: p.enabled, set: v => { p.enabled = v; follow(); }})),
    pathField(p, 'home', {id: `${uid}-home`, kind: 'folder', labelText: tr('설정 폴더', 'Settings folder'), placeholder: defaultHome(p.host) || tr('기본 위치', 'Default location'), reset: homeReset, hint: homeHint}),
    h('section', {class: 'models stack tight', 'aria-labelledby': `${uid}-mh`},
      h('div', {class: 'field-head'}, h('h3', {class: 'field', id: `${uid}-mh`}, tr('모델과 추론 수준', 'Models and reasoning levels')), findBtn),
      discMsg,
      mlist,
      h('div', {class: 'row'}, addIn, h('button', {type: 'button', id: `${uid}-add-it`, on: {click: addModel}}, icon('plus', 16), tr('추가', 'Add'))),
      manualSw),
    h('div', {class: 'grid2'},
      h('div', {class: 'stack tight'}, h('label', {class: 'field', for: `${uid}-model`}, tr('기본 모델', 'Default model')), modelSel),
      h('div', {class: 'stack tight'}, h('label', {class: 'field', for: `${uid}-effort`}, tr('추론 수준', 'Reasoning level')), effortSel)),
    effortHint,
    h('div', {class: 'login-row'}, loginBtn, loginMsg),
    h('details', {class: 'adv', id: `${uid}-adv`},
      h('summary', {}, tr('고급 설정', 'Advanced settings')),
      h('div', {class: 'stack'},
        pathField(p, 'executable', {id: `${uid}-exe`, kind: 'file', labelText: tr('실행 파일', 'Executable'), placeholder: tr('비워 두면 자동으로 찾습니다', 'Leave empty to find it automatically')}),
        textField({id: `${uid}-id`, labelText: 'ID', value: p.id, field: 'id', maxlength: 32, mono: true, hint: ' ', set: v => { p.id = v; }}),
        h('div', {class: 'stack tight'},
          h('label', {class: 'field', for: `${uid}-args`}, tr('추가 실행 인자', 'Extra launch arguments')),
          argsIn,
          h('div', {class: 'hint args-hint', id: `${uid}-args-hint`}, argsHelp(p.host))))),
    h('div', {class: 'pv-foot'},
      h('button', {type: 'button', class: 'quiet', id: `${uid}-more`, on: {click: () => addOne(p.host)}}, icon('plus', 16), en ? `Another ${hostName(p)}` : `${hostName(p)} 하나 더`),
      h('button', {type: 'button', class: 'danger', id: `${uid}-delete`, on: {click: () => removeOne(p)}}, icon('trash', 16), tr('에이전트 삭제', 'Delete agent')))));
  card.__follow = () => { sync(); drawHome(); };
  const idIn = $('[data-field="id"]', card), idHint = $(`#${uid}-id-hint`, card);
  card.__show = () => {
    for (const el of card.querySelectorAll('[data-path]')) if (el.value !== p[el.dataset.path]) { el.value = p[el.dataset.path]; fieldFixed(el); }
    idIn.readOnly = view.saved;
    idHint.textContent = view.saved ? tr('서버에 등록된 ID라 바꿀 수 없습니다. 다른 ID는 새 에이전트로 추가하세요.', 'Registered on the server, so it cannot change. Add a new agent for another ID.') : tr('영문 소문자로 시작, 소문자·숫자·_·-만. 저장하면 바꿀 수 없습니다.', 'Lowercase letter first; a–z, 0–9, _ and - only. Fixed once saved.');
    drawAll();
    drawHome();
    drawLogin();
  };
  queueMicrotask(() => autoFind(p));
  return draftEntry(card, () => S.draft.providers.includes(p));
}
// Extra launch arguments the Host accepts per tool (host/providers.mjs localArgs). One token per line, so an
// option and its value take two lines. Permissions and the output format are never set here.
const ARGS = {
  codex: [['--color', 'never'], ['--disable', 'plugins'], ['--config', 'mcp_servers.<name>.enabled=false']],
  claude: [['--strict-mcp-config'], ['--no-chrome'], ['--max-budget-usd', '5']],
  agy: [['--disable-telemetry']],
  pi: [['--offline'], ['--provider', '<name>']],
};
function argsHelp(host) {
  const note = {
    codex: tr('--config는 이 프로필의 MCP 서버 하나를 켜거나 끕니다(true 또는 false). --disable은 plugins·hooks·apps·multi_agent·multi_agent_v2·skill_mcp_dependency_install 중 하나입니다.',
      '--config turns one MCP server of this profile on or off (true or false). --disable takes plugins, hooks, apps, multi_agent, multi_agent_v2 or skill_mcp_dependency_install.'),
    claude: tr('--strict-mcp-config는 프로필의 MCP 서버를 빼고, --no-chrome은 Chrome 연동을 끕니다.',
      '--strict-mcp-config leaves out the profile’s MCP servers and --no-chrome turns off the Chrome integration.'),
    agy: '', pi: '',
  }[host] || '';
  return [
    h('p', {}, tr('한 줄에 하나씩, 옵션과 값은 따로 줄을 바꿉니다. 허용되지 않는 옵션은 저장할 때 거부됩니다. 비밀 값은 넣지 마세요.',
      'One per line; put an option and its value on separate lines. Disallowed options are rejected on save. Never enter secrets.')),
    ARGS[host] && h('p', {}, tr('쓸 수 있는 옵션: ', 'Allowed: '), ARGS[host].map((a, i) => [i ? ', ' : '', h('code', {class: 'mono'}, a.join(' '))])),
    note && h('p', {}, note),
  ];
}
// Stable, attribute-safe suffix for a model ID.
const list2id = m => m.replace(/[^a-zA-Z0-9_-]/g, c => `_${c.charCodeAt(0).toString(16)}`);

// ---------- a path with its picker ----------

// The settings folder and the executable: which models there are depends on both.
function setPath(p, key, path) {
  p[key] = path;
  changed();
  cardOf(p)?.__show();
  follow();
}
function pathField(p, key, {id, kind, labelText, placeholder, reset, hint}) {
  const input = h('input', {
    type: 'text', id, value: p[key], placeholder, class: 'mono', 'data-field': key, 'data-path': key,
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-describedby': hint?.id,
    on: {input: e => { fieldFixed(e.target); setPath(p, key, e.target.value); }, change: () => autoFind(p)},
  });
  const btn = h('button', {type: 'button', id: `${id}-browse`, 'aria-label': en ? `Browse for ${labelText.toLowerCase()}` : `${labelText} 찾아보기`, on: {click: async () => {
    const r = await busy(pickText(kind), signal => api('browse', {kind}, {signal}), btn, {pick: true});
    if (!r || !str(r.path) || !S.draft.providers.includes(p)) return;
    setPath(p, key, r.path);
    autoFind(p);
    focusOn(document.getElementById(id), btn);
  }}}, icon(kind), h('span', {class: 'hide-xs'}, tr('찾아보기', 'Browse')));
  return h('div', {class: 'stack tight'},
    h('label', {class: 'field', for: id}, labelText),
    h('div', {class: 'row'}, input, reset, btn),
    hint);
}
