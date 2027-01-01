// 마당 PC 설정 — page state, the saved draft and its validation.
import {$, EFFORTS, HOSTS, ID, MAX_MODELS, MAX_PROVIDERS, MAX_ROOTS, MODEL, MODES, SERVER_KINDS, add, en, h, hostName, isAbs, label, str, strs, toast, tr} from './dom.js';

// ---------- state ----------

export const S = {
  status: null,
  silent: '',          // what to say while Madang on this PC does not answer; '' while it does (core/api.js)
  mode: null,          // 'wizard' | 'manage' | 'halted' (after stop or restart; nothing polls any more)
  draft: null,
  held: null,          // management's draft while a move to another server is looked at
  saved: '',           // manage: snapshot of the last saved draft
  disc: new Map(),     // discovery per tool + settings folder + executable (see discKey)
  cardOpen: new WeakMap(),
  op: null,            // label of the running long operation (one at a time)
  step: 0, furthest: 0,
  serverKind: '',
  origins: {local: '', cloud: '', pair: ''},
  cloud: {accounts: [], accountId: '', name: 'madang', note: null, own: false, found: null},
  pair: {origin: '', code: '', hostId: '', codeOrigin: '', expires: 0, approved: false, confirming: false, note: null},
  phase: 'review',     // finish step: review | verify
  checks: null,
  switching: false,     // wizard started from management to move this PC to another server
  tab: 'home',
  sec: null,            // last security snapshot (owner PC only); never holds a password
  secErr: '',
  secLost: false,       // another PC has become the owner PC
  autoDetected: false,
  resumed: false,
};
// Timers, counters and slots that more than one module sets (an imported binding cannot be assigned).
export const T = {persist: 0, pair: 0, poll: 0, lastDraft: '', ownerSlot: null};
// What shell.js keeps and the parts below it need: it fills this in once, before the first request. Everything else is imported.
export const page = {
  showAuth: null,            // (kind, {focus}) the notice that access ended
  ownerSecurity: null,       // whether this PC is the owner PC of its server
  startManage: null, startWizard: null,
  takeStatus: null,          // (status) makes a status that was read what the page shows
  rested: null,              // after an operation: what was held up by it is done now
  silentChanged: null,       // (what S.silent was) Madang on this PC stopped answering, or answers again
  showTab: null,             // (id, {focus, keepMsg})
  openRequested: null,       // (section) showTab, with the focus on the tab itself
  tabOf: null,               // (section) -> {nav, icon}
  syncSavebar: null, persistSoon: null,   // after an edit, in management and in the wizard
  syncRequestBadges: null,
  drawConsoleWay: null,      // the Overview shows the security snapshot too (tabs/security.js)
};

const errorLine = () => S.mode === 'manage' ? $('#m-msg') : $('#wiz-msg');
export function showError(msg, tone) {
  const el = errorLine();
  if (!el) return;
  // A Madang that does not answer is named on every tab until it does, below whatever else has to be said.
  el.textContent = msg || (S.mode === 'manage' ? S.silent : '');
  if (tone) el.dataset.tone = tone; else delete el.dataset.tone;
  if (msg) el.scrollIntoView({block: 'nearest', behavior: 'smooth'});
}

// An error about one field is read out with it, and goes once the field is edited or filled in, or another field has one.
let fault = null;
export function fieldError(el, msg) {
  if (fault) fieldFixed(fault.el);
  const line = errorLine(), hints = el.getAttribute('aria-describedby');
  fault = {el, msg, line, hints};
  showError(msg);
  el.setAttribute('aria-describedby', hints ? `${hints} ${line.id}` : line.id);
  el.setAttribute('aria-invalid', 'true');
  el.focus();
  // A field that had the focus already does not come into view by itself.
  el.scrollIntoView({block: 'nearest'});
}
export function fieldFixed(el) {
  if (fault?.el !== el) return;
  const {msg, line, hints} = fault;
  fault = null;
  el.removeAttribute('aria-invalid');
  if (hints) el.setAttribute('aria-describedby', hints); else el.removeAttribute('aria-describedby');
  if (line.textContent === msg) showError('');
}

export function invalid(err) {
  let el = null;
  if (err.p) {
    const card = [...document.querySelectorAll('details.provider')].find(c => c.__p === err.p);
    if (card) {
      card.open = true;
      S.cardOpen.set(err.p, true);
      if (err.field === 'id' || err.field === 'args' || err.field === 'executable') { const adv = card.querySelector('details.adv'); if (adv) adv.open = true; }
      el = card.querySelector(`[data-field="${err.field}"]`);
    }
  } else if (err.sel) el = $(err.sel);
  if (el) fieldError(el, err.msg); else showError(err.msg);
}

// ---------- draft ----------

export const byLevel = list => EFFORTS.filter(e => list.includes(e));
export const byModel = (a, b) => a.localeCompare(b, 'en', {numeric: true, sensitivity: 'base'}) || (a < b ? -1 : a > b ? 1 : 0);
export const own = (o, k) => o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined;
// Levels this tool accepts, from the PC.
export const hostLevels = host => byLevel(strs(own(S.status?.providerLevels, host)));
export const defaultHome = host => str(own(S.status?.defaultHomes, host));
export const effHome = p => p.home.trim() || defaultHome(p.host);
export const discKey = p => JSON.stringify([p.host, effHome(p).toLowerCase().replace(/[\\/]+$/, ''),
  p.executable.trim().toLowerCase(), p.args]);
export const savedModels = p => new Set([p.model, ...p.models, ...Object.keys(p.modelEfforts)].filter(Boolean));
// Model ID → ascending levels, in a null-prototype object: arbitrary model IDs never reach inherited keys.
// An empty list means the model runs with the tool's default level only.
export function levelMap(v) {
  const out = Object.create(null);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  let n = 0;
  for (const k of Object.keys(v)) {
    if (n >= MAX_MODELS) break;
    if (!MODEL.test(k) || !Array.isArray(v[k])) continue;
    out[k] = byLevel(strs(v[k]));
    n++;
  }
  return out;
}

function normProvider(p) {
  p = p && typeof p === 'object' ? p : {};
  return {
    id: str(p.id), name: str(p.name), host: HOSTS[p.host] ? p.host : 'codex',
    executable: str(p.executable), home: str(p.home), args: strs(p.args),
    models: [...new Set(strs(p.models))].slice(0, MAX_MODELS),
    model: str(p.model), effort: EFFORTS.includes(p.effort) ? p.effort : '',
    modelEfforts: levelMap(p.modelEfforts), manualOnly: p.manualOnly === true,
    enabled: p.enabled !== false,
  };
}
export function draftFrom(st) {
  return {
    name: str(st.name),
    origin: str(st.origin),
    providers: (Array.isArray(st.providers) ? st.providers : []).map(normProvider),
    roots: strs(st.roots),
    // A general workspace with no folder (starts in its own dedicated empty folder). A new install turns
    // it on; a configured PC keeps what the Host reports.
    pcWorkspace: typeof st.pcWorkspace === 'boolean' ? st.pcWorkspace : st.configured !== true,
    // Find Git repositories nested inside the selected folders. Off for a new install.
    discoverGit: st.discoverGit === true,
    permission: st.permission,
    autoStart: st.autoStart === true,
  };
}
export function cleanProvider(p) {
  const keys = Object.keys(p.modelEfforts).filter(k => MODEL.test(k)).sort(byModel).slice(0, MAX_MODELS);
  const out = {
    id: p.id.trim(), name: p.name.trim(), host: p.host,
    executable: p.executable.trim(), home: p.home.trim(),
    args: p.args.map(a => a.trim()).filter(Boolean),
    models: p.models.slice(0, MAX_MODELS), model: p.model.trim(), effort: p.effort,
    enabled: !!p.enabled,
  };
  // Only when used.
  if (keys.length) out.modelEfforts = Object.fromEntries(keys.map(k => [k, byLevel(p.modelEfforts[k])]));
  if (p.manualOnly) out.manualOnly = true;
  return out;
}
export function payload(d = S.draft) {
  return {
    origin: d.origin, name: d.name.trim(), providers: d.providers.map(cleanProvider), roots: d.roots.slice(),
    permission: d.permission, autoStart: d.autoStart,
    // The folderless workspace and nested-Git discovery.
    pcWorkspace: d.pcWorkspace, discoverGit: d.discoverGit,
  };
}
export const snapshot = (d = S.draft) => JSON.stringify(payload(d));
// Something was saved past a draft, as in another window: the draft follows the saved values, and what is edited but
// not saved yet stays as it is. Changed in place, down to each agent: what is on screen goes on editing this same draft.
// base: what was saved when the draft last followed. The answer is the next one.
const ITEM = {roots: r => r.toLowerCase(), providers: p => p.id};
export function rebased(draft, base, st) {
  const was = JSON.parse(base), mine = payload(draft), next = draftFrom(st), now = payload(next);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // A list, folder by folder, and agent by agent with each of its fields.
  const merged = k => {
    const list = draft[k], key = ITEM[k], taken = new Set(), before = x => was[k].find(y => key(y) === key(x));
    const both = (m, i) => {
      const d = list[m], my = mine[k][m], old = before(my);
      if (k === 'roots') return old && old !== my ? d : next[k][i];
      if (old) for (const f of Object.keys(d)) if (same(my[f], old[f])) d[f] = next[k][i][f];
      return d;
    };
    const saved = now[k].flatMap((x, i) => {
      const m = mine[k].findIndex((y, m) => !taken.has(m) && key(y) === key(x));
      if (m < 0) return before(x) ? [] : [next[k][i]];
      taken.add(m);
      return [both(m, i)];
    });
    return [...saved, ...list.filter((_, m) => !taken.has(m) && !same(mine[k][m], before(mine[k][m])))];
  };
  for (const k of Object.keys(mine)) if (!same(was[k], now[k])) {
    if (ITEM[k]) draft[k] = merged(k);
    else if (same(mine[k], was[k])) draft[k] = next[k];
  }
  return JSON.stringify(now);
}
export const rebaseDraft = st => { S.saved = rebased(S.draft, S.saved, st); };
// While something is being written a tab is not drawn anew, so it may still show a folder or an agent that another window has removed.
// Whatever is pressed or written there then changes nothing, no other entry above all: the list is drawn as it is now.
export function entryGone() {
  page.showTab(S.tab, {focus: false, keepMsg: true});
  toast(tr('다른 창에서 이미 뺀 항목입니다.', 'Another window has already removed this entry.'));
}
// el: the row or card of one entry. there(): whether the draft still has that entry.
export function draftEntry(el, there) {
  const guard = e => {
    if (there() || e.type === 'keydown' && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    entryGone();
  };
  for (const type of ['click', 'input', 'keydown']) el.addEventListener(type, guard, true);
  return el;
}

export function changed() {
  if (S.mode === 'manage') page.syncSavebar();
  else page.persistSoon();
}

export function mergeStored(sd) {
  const d = S.draft;
  if (typeof sd.name === 'string') d.name = sd.name;
  if (Array.isArray(sd.roots)) d.roots = strs(sd.roots).slice(0, MAX_ROOTS);
  for (const k of ['autoStart', 'pcWorkspace', 'discoverGit']) if (typeof sd[k] === 'boolean') d[k] = sd[k];
  if (MODES.some(m => m[0] === sd.permission)) d.permission = sd.permission;
  if (Array.isArray(sd.providers)) {
    const byId = new Map(d.providers.map(p => [p.id, p]));
    d.providers = sd.providers.slice(0, MAX_PROVIDERS).map(p => {
      const n = normProvider(p);
      n.args = byId.get(n.id)?.args || [];
      return n;
    });
  }
}

function uniqueId(base) {
  const taken = new Set(S.draft.providers.map(p => p.id));
  base = (base || 'agent').toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[^a-z]+/, '') || 'agent';
  base = base.slice(0, 28);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}
export function newProvider(host) {
  const same = S.draft.providers.filter(p => p.host === host).length;
  return normProvider({
    id: uniqueId(host), name: same ? `${HOSTS[host].name} ${same + 1}` : HOSTS[host].name,
    host, enabled: true, models: [], args: [],
  });
}
export function mergeDetected(list) {
  let added = 0;
  for (const raw of Array.isArray(list) ? list : []) {
    const p = normProvider(raw);
    const exe = p.executable.toLowerCase();
    const same = S.draft.providers.find(q => (p.id && q.id === p.id) || (exe && q.host === p.host && q.executable.toLowerCase() === exe));
    if (same) {
      if (!same.executable && p.executable) same.executable = p.executable;
      if (!same.home && p.home) same.home = p.home;
      for (const m of p.models) if (!same.models.includes(m) && same.models.length < MAX_MODELS) same.models.push(m);
      continue;
    }
    // The Host lists every tool it knows; one that is not on this PC is not an agent here.
    if (!p.executable) continue;
    if (S.draft.providers.length >= MAX_PROVIDERS) break;
    if (!ID.test(p.id) || S.draft.providers.some(q => q.id === p.id)) p.id = uniqueId(p.id || p.host);
    if (!p.name) p.name = hostName(p);
    S.draft.providers.push(p);
    S.cardOpen.set(p, true);
    added++;
  }
  return added;
}

// ---------- the connection ----------

// Whether this PC is connected to its server. Everything that shows it asks here and is drawn by shell.js drawConnection. What
// Madang on this PC said last no longer counts once it does not answer.
export const connected = () => !S.silent && S.status?.online === true;
export const onlineText = () => connected() ? tr('연결됨', 'Connected') : tr('연결 안 됨', 'Not connected');

// ---------- servers of this PC ----------

// Servers this PC was connected to before, other than the current one: [{origin, kind}].
export function knownServers() {
  const cur = S.mode === 'wizard' && !S.switching ? '' : str(S.status.origin);
  const seen = new Set();
  return (Array.isArray(S.status.servers) ? S.status.servers : []).filter(k => {
    if (!k || typeof k.origin !== 'string' || !k.origin || !SERVER_KINDS.some(x => x[0] === k.kind)) return false;
    if (k.origin === cur || seen.has(k.origin)) return false;
    seen.add(k.origin);
    return true;
  });
}
// A cloud or local server made in this wizard gets its master password before anything else, typed here and sent by the Host
// ('owner-setup'). Only the server's own answer lets the wizard continue. Nothing here is put in the draft: after a reload the
// server is asked again ('owner-status').
const owners = new Map();   // created origin -> what the server last said
export function ownerOf(origin) {
  let o = owners.get(origin);
  if (!o) owners.set(origin, o = {configured: false, checked: false, note: ''});
  return o;
}
// The server this PC created in this setup (cloud or local), unless it is one chosen from earlier servers.
export function createdOrigin() {
  const k = S.serverKind;
  if (k !== 'cloud' && k !== 'local') return '';
  const o = S.origins[k];
  return o && o !== S.knownOrigin ? o : '';
}
export function ownerBlocking() {
  const origin = createdOrigin();
  return !!origin && !ownerOf(origin).configured;
}

// ---------- unsaved changes in management ----------

// The draft of management, also while a move to another server is looked at with a copy of it.
const manageDraft = () => S.mode === 'manage' ? S.draft : S.mode === 'wizard' ? S.held : null;
export const dirty = () => { const d = manageDraft(); return !!d && snapshot(d) !== S.saved; };
// Which tab each saved draft field lives on (management), for the unsaved dots and counts. In tab order.
const FIELD_TAB = {providers: 'providers', roots: 'roots', pcWorkspace: 'roots', discoverGit: 'roots',
  permission: 'policy', name: 'server', origin: 'server', autoStart: 'server'};
// Unsaved changes, counted per setting: one per changed switch or field, one per agent or folder added,
// removed or edited. Returns [{tab, n}] in tab order.
export let savedParsed = {json: '', value: null};
export function unsaved() {
  if (!dirty()) return [];
  if (savedParsed.json !== S.saved) savedParsed = {json: S.saved, value: JSON.parse(S.saved)};
  const was = savedParsed.value, now = payload(manageDraft());
  const per = new Map();
  const bump = (k, n = 1) => { const t = FIELD_TAB[k]; if (t && n) per.set(t, (per.get(t) || 0) + n); };
  for (const k of Object.keys(FIELD_TAB)) {
    if (k === 'providers') {
      const a = new Map((was.providers || []).map(p => [p.id, JSON.stringify(p)]));
      const b = new Map((now.providers || []).map(p => [p.id, JSON.stringify(p)]));
      let n = 0;
      for (const [id, v] of b) if (a.get(id) !== v) n++;
      for (const id of a.keys()) if (!b.has(id)) n++;
      if (!n && JSON.stringify([...a.keys()]) !== JSON.stringify([...b.keys()])) n = 1;
      bump(k, n);
    } else if (k === 'roots') {
      const a = new Set(was.roots || []), b = new Set(now.roots || []);
      bump(k, [...b].filter(x => !a.has(x)).length + [...a].filter(x => !b.has(x)).length);
    } else if (JSON.stringify(was[k]) !== JSON.stringify(now[k])) bump(k);
  }
  return [...per].map(([tab, n]) => ({tab, n}));
}

// ---------- validation ----------

export function nameError() {
  const n = S.draft.name.trim();
  if (!n) return {msg: tr('이 PC의 이름을 입력하세요.', 'Enter a name for this PC.'), sel: '#pc-name', tab: 'server', step: 0};
  if (n.length > 40) return {msg: tr('PC 이름은 40자 이내로 입력하세요.', 'Keep the PC name to 40 characters or fewer.'), sel: '#pc-name', tab: 'server', step: 0};
  return null;
}
export function serverError() {
  if (!S.draft.origin) return {msg: tr('서버를 만들거나 기존 서버에 참여한 뒤 다음으로 넘어가세요.', 'Create a server or join an existing one before you continue.'), step: 1};
  // A server created here needs its master password before anything else; only the server's answer counts.
  if (ownerBlocking()) return {msg: tr('먼저 마스터 비밀번호를 입력하고 ‘비밀번호 정하기’를 누르세요.', 'First enter the master password and press ‘Set the password’.'), sel: '#owner-pw', step: 1};
  return null;
}
export function providersError() {
  const ps = S.draft.providers;
  const base = {tab: 'providers', step: 2};
  const seen = new Set();
  for (const p of ps) {
    if (!p.name.trim()) return {...base, msg: tr('에이전트의 표시 이름을 입력하세요.', 'Enter a display name for the agent.'), p, field: 'name'};
    if (!ID.test(p.id.trim())) return {...base, msg: en ? `The ID of ‘${label(p)}’ must start with a lowercase letter and use only lowercase letters, digits, _ and -, up to 32 characters.` : `‘${label(p)}’의 ID는 영문 소문자로 시작하고, 영문 소문자·숫자·_·-로 32자 이내여야 합니다.`, p, field: 'id'};
    if (seen.has(p.id.trim())) return {...base, msg: en ? `ID ‘${p.id}’ is already used. Give each agent a different ID.` : `‘${p.id}’ ID가 겹칩니다. 에이전트마다 다른 ID를 쓰세요.`, p, field: 'id'};
    seen.add(p.id.trim());
    if (p.executable.trim() && !isAbs(p.executable.trim())) return {...base, msg: en ? `Enter the full path of the executable for ‘${label(p)}’, or choose it with Browse.` : `‘${label(p)}’의 실행 파일은 전체 경로로 입력하거나 찾아보기로 고르세요.`, p, field: 'executable'};
    if (/^[a-z]:[\\/]/i.test(p.executable.trim()) && !/\.exe$/i.test(p.executable.trim()) && !(p.host === 'pi' && /\.(?:m?js|cjs)$/i.test(p.executable.trim())))
      return {...base, msg: p.host === 'pi'
        ? en ? `The executable of ‘${label(p)}’ must be an .exe file or the JavaScript file of the Pi CLI.` : `‘${label(p)}’의 실행 파일은 .exe 파일이나 Pi의 CLI JS 파일이어야 합니다.`
        : en ? `The executable of ‘${label(p)}’ must be an .exe file.` : `‘${label(p)}’의 실행 파일은 .exe 파일이어야 합니다.`, p, field: 'executable'};
    if (p.home.trim() && !isAbs(p.home.trim())) return {...base, msg: en ? `Enter the full path of the settings folder for ‘${label(p)}’, or choose it with Browse.` : `‘${label(p)}’의 설정 폴더는 전체 경로로 입력하거나 찾아보기로 고르세요.`, p, field: 'home'};
    if (p.model && !MODEL.test(p.model)) return {...base, msg: en ? `The default model ID of ‘${label(p)}’ is not valid.` : `‘${label(p)}’의 기본 모델 ID가 올바르지 않습니다.`, p, field: 'model'};
    if (savedModels(p).size > MAX_MODELS) return {...base, msg: tr('기본 모델과 수준을 직접 지정한 모델을 포함해 에이전트당 64개까지 저장할 수 있습니다.', 'Each agent can save up to 64 models, including the default model and models with custom levels.'), p, field: 'model'};
  }
  return null;
}
// Zero roots is allowed: the PC can be saved now and folders added later (the check reports it).
export function rootsError() {
  return null;
}

// ---------- shared fields ----------

export function textField({id, labelText, value, set, hint, placeholder, maxlength, readOnly, field, mono, onEnter, key}) {
  const input = h('input', {
    type: 'text', id, value, placeholder, maxlength, readOnly, class: mono ? 'mono' : null,
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    'data-field': field, 'aria-describedby': hint ? `${id}-hint` : null,
    on: {
      input: e => { fieldFixed(e.target); set(e.target.value); changed(); },
      keydown: onEnter ? e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onEnter(); } } : null,
    },
  });
  return h('div', {class: 'stack tight', dataset: key ? {draftKey: key} : null},
    h('label', {class: 'field', for: id}, labelText, key && changedMark()),
    input,
    hint && h('p', {class: 'hint', id: `${id}-hint`}, hint));
}

// key: the draft field this row edits; management marks the row while it differs from the saved value.
export function switchRow({id, title, desc, checked, set, disabled, key}) {
  return h('label', {class: 'switch-row', for: id, dataset: key ? {draftKey: key} : null},
    h('span', {class: 'switch-text'},
      h('span', {class: 'switch-title'}, title, key && changedMark()),
      desc && h('span', {class: 'switch-desc', id: `${id}-desc`}, desc)),
    h('input', {type: 'checkbox', role: 'switch', id, checked, disabled, 'aria-describedby': desc ? `${id}-desc` : null,
      on: {change: e => { set(e.target.checked); changed(); }}}));
}

// ‘Changed, not saved’ dot beside a label; shown by CSS only when its [data-draft-key] holder has data-changed.
function changedMark() {
  return h('span', {class: 'changed-mark'}, h('span', {'aria-hidden': 'true'}, ' ●'), h('span', {class: 'sr'}, tr(' (저장 안 한 변경)', ' (unsaved change)')));
}

export function frag(...kids) { return add(document.createDocumentFragment(), kids); }

// Optional detail, closed by default: a short summary line that opens to the longer notes. By its id it stays open when it is drawn again.
export function more(id, summary, ...lines) {
  return h('details', {class: 'more', id},
    h('summary', {}, summary),
    h('div', {class: 'stack tight'}, lines.filter(Boolean).map(l => typeof l === 'string' ? h('p', {class: 'hint'}, l) : l)));
}
