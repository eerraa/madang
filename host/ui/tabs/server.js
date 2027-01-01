// 마당 PC 설정 — Workspaces, Connection and startup (with the management port and storage status), the master password
// after a new server, and stopping the Host.
import {$, KIND_NAME, LOCALE, MAX_ROOTS, baseName, confirmDialog, dates, dotMcp, dotPublic, en, focusOn, h, icon, idle, isAbs, isLoopback, kindInfo, normOrigin, plural, refill, str, strs, toast, tr, writeClipboard} from '../core/dom.js';
import {S, T, changed, createdOrigin, dirty, draftEntry, draftFrom, fieldError, fieldFixed, knownServers, ownerOf, page, showError, snapshot, switchRow, textField, unsaved} from '../core/store.js';
import {api, appDir, busy, change, dataDir, draftChain, errText, know, persistWizard, pickText, reads, refreshStatus, save, serverText, settingsCommand, statuses, underWay, wsName} from '../core/api.js';
import {openPassword, passwordFields, syncSecurityPoll} from './security.js';
import {showConnect} from './dots.js';

// ---------- workspaces ----------

// A folder is chosen once, however its path was typed or picked: this PC says how it writes it ('folder', host/control.mjs). Its place
// in the list changes, so a row goes by the path.
const rootAt = path => S.draft.roots.findIndex(r => r.toLowerCase() === path.toLowerCase());
let folders = null;   // the parts of the panel drawn last: an answer shows there, also when the tab was left and opened again

export function rootsPanel() {
  const d = S.draft;
  const manualIn = h('input', {type: 'text', id: 'root-manual', class: 'mono', 'data-loose': '', placeholder: tr('예) D:\\Projects\\my-app', 'e.g. D:\\Projects\\my-app'),
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    on: {
      keydown: e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); typeFolder(); } },
      input: e => fieldFixed(e.target),
    }});
  const manualBtn = h('button', {type: 'button', id: 'root-manual-add', on: {click: typeFolder}}, icon('plus', 16), tr('추가', 'Add'));
  const looking = h('p', {class: 'hint root-looking', id: 'root-looking', role: 'status'});
  folders = {
    list: h('ul', {class: 'roots', 'aria-label': tr('프로젝트 폴더 목록', 'Project folder list')}),
    count: h('p', {class: 'hint', 'aria-live': 'polite'}),
    addBtn: h('button', {type: 'button', id: 'root-add', class: 'primary', on: {click: pickFolders}}, icon('folderPlus'), tr('폴더 추가', 'Add folder')),
    manualIn, manualBtn, looking,
    manualBox: h('details', {class: 'adv', id: 'root-by-path'},
      h('summary', {}, tr('경로 직접 입력', 'Enter a path')),
      h('div', {class: 'stack tight', on: {keydown: e => { if (e.key === 'Escape') for (const stop of lookingAt.values()) stop.abort(); }}},
        h('label', {class: 'field', for: 'root-manual'}, tr('폴더 경로', 'Folder path')),
        h('div', {class: 'row'}, manualIn, manualBtn),
        looking)),
  };
  drawFolders();
  drawLooking();

  return h('div', {class: 'stack loose'},
    generalWorkspace(d),
    h('section', {class: 'stack tight', 'aria-label': tr('프로젝트 폴더', 'Project folders')},
      h('h2', {class: 'sub'}, icon('folder', 18), tr('프로젝트 폴더', 'Project folders')),
      h('p', {class: 'callout soft', id: 'roots-reach'}, (S.mode === 'manage' ? S.status : d).permission === 'access'
        ? tr('이 PC 권한이 ‘전체 액세스’라 콘솔에서 어느 폴더든 열 수 있습니다. 여기서 고르면 그 폴더가 바로 프로젝트가 됩니다. 고르지 않고 연 폴더는 전체 액세스인 동안에만 쓸 수 있습니다.',
          'This PC has ‘Full access’, so the console can open any folder. Choosing one here just makes it a project right away. A folder opened without being chosen here works only while this PC has full access.')
        : tr('콘솔에서는 여기서 고른 폴더와 그 안만 열 수 있습니다. 다른 폴더는 이 PC 권한이 ‘전체 액세스’일 때만 열 수 있습니다.',
          'The console can open only the folders chosen here and what is in them; any other folder only while this PC has ‘Full access’.')),
      h('div', {class: 'toolbar'}, folders.addBtn,
        h('span', {class: 'hint', id: 'root-add-hint'}, tr('선택 창에서 Ctrl이나 Shift를 누른 채 여러 폴더를 한 번에 고를 수 있습니다.', 'In the picker, hold Ctrl or Shift to choose several folders at once.'))),
      folders.list, folders.count,
      folders.manualBox,
      discoverRows(d),
      h('p', {class: 'callout', id: 'roots-partial', hidden: S.status?.partial !== true}, partialText()),
      h('p', {class: 'hint', id: 'roots-sent'}, tr('콘솔의 ‘프로젝트와 방’에는 전체 경로가 나오지 않습니다. 작업 결과와 승인 요청에는 경로, 명령 인자, 파일 내용이 들어갈 수 있습니다.',
        '‘Projects and rooms’ in the console shows no full paths. Results and approval requests can contain paths, command arguments or file contents.'))));
}
function drawFolders() {
  const {roots: rs, pcWorkspace} = S.draft, {list, count, addBtn} = folders;
  refill(list, rs.length ? rs.map(r => draftEntry(h('li', {},
    h('span', {class: 'root-ic'}, icon('folder', 20)),
    h('span', {class: 'root-text'}, h('span', {class: 'root-name'}, baseName(r)), h('span', {class: 'root-path mono'}, r), h('span', {class: 'root-note', dataset: {path: r}})),
    h('button', {type: 'button', class: 'icon', 'data-key': `root-x:${r.toLowerCase()}`, 'aria-label': en ? `Remove folder ${r}` : `${r} 폴더 빼기`, title: tr('빼기', 'Remove'), on: {click: () => dropFolder(r)}}, icon('x'))),
  () => rootAt(r) >= 0)) : h('li', {class: 'empty'},
    icon('folder', 28),
    h('p', {}, tr('아직 고른 폴더가 없습니다.', 'No folders chosen yet.')),
    h('p', {class: 'hint'}, pcWorkspace
      ? tr('폴더를 정하지 않아도 작업을 맡길 수 있습니다. 폴더는 나중에 추가해도 됩니다.', 'You can start work without choosing a folder and add folders later.')
      : tr('고른 폴더는 콘솔에서 프로젝트가 됩니다. 나중에 추가해도 됩니다.', 'Each folder you choose becomes a project in the console. You can add them later.'))));
  count.textContent = rs.length ? (en ? `${rs.length} · up to ${MAX_ROOTS}` : `${rs.length}개 · 최대 ${MAX_ROOTS}개`) : '';
  addBtn.disabled = rs.length >= MAX_ROOTS;
  drawFolderNotes(list);
}
// Puts the folders in the list, each as this PC writes it, and says what became of them.
function addFolders(paths) {
  const added = [];
  let dup = 0, full = 0;
  for (const p of paths) {
    if (rootAt(p) >= 0) dup++;
    else if (S.draft.roots.length >= MAX_ROOTS) full++;
    else { S.draft.roots.push(p); added.push(p); }
  }
  if (added.length) { changed(); drawFolders(); }
  const n = added.length;
  toast([n === 1 ? (en ? `Added folder ‘${baseName(added[0])}’.` : `‘${baseName(added[0])}’ 폴더를 추가했습니다.`)
    : n > 0 && (en ? `Added ${n} folders.` : `폴더 ${n}개를 추가했습니다.`),
  dup > 0 && (paths.length === 1 ? tr('이미 추가한 폴더입니다.', 'This folder is already added.')
    : en ? `${plural(dup, 'folder was', 'folders were')} already added.` : `${dup}개는 이미 추가한 폴더입니다.`),
  full > 0 && (en ? `${plural(full, 'folder was', 'folders were')} left out: the limit is ${MAX_ROOTS}.` : `최대 ${MAX_ROOTS}개라 ${full}개는 넣지 않았습니다.`)].filter(Boolean).join(' '));
}
const asWritten = (path, opts) => api('folder', {path}, opts).then(r => r.path);
// The only picker that may return several folders: {paths: [...], path: first}.
async function pickFolders() {
  let refused = '';
  const r = await busy(pickText('folder'), async signal => {
    const paths = new Set();
    for (const p of strs((await api('browse', {kind: 'folder', multiple: true}, {signal})).paths)) {
      try { paths.add(await asWritten(p, {signal})); } catch (e) { refused ||= errText(e); }
    }
    return [...paths];
  }, folders.addBtn, {pick: true, failed: byPath});
  if (r?.length) addFolders(r);
  // One of several that cannot be a project does not keep out the others.
  if (r && refused) showError(refused);
}
// The picker failed or timed out: open manual entry and point the owner to it.
function byPath(e) {
  const {manualBox, manualIn, addBtn} = folders;
  if (!manualBox.isConnected) return;
  manualBox.open = true;
  showError(`${errText(e)} ${tr('아래 ‘경로 직접 입력’으로 추가할 수 있습니다.', 'You can add it below under ‘Enter a path’.')}`);
  focusOn(manualIn, addBtn);
}
// Typed paths this PC is still looking at, and how to stop it. One on a drive that does not answer holds up nothing else.
const lookingAt = new Map();
const drawLooking = () => { folders.looking.textContent = lookingAt.size ? tr('폴더를 확인하는 중… Esc를 누르면 멈춥니다.', 'Checking the folder… Press Esc to stop.') : ''; };
async function typeFolder() {
  const typed = folders.manualIn.value, path = typed.trim().replace(/^"(.*)"$/, '$1'), draft = S.draft, stop = new AbortController();
  if (!path || lookingAt.has(path)) return;
  if (!isAbs(path)) { fieldError(folders.manualIn, tr('전체 경로를 입력하세요. 예) D:\\Projects\\my-app', 'Enter the full path, e.g. D:\\Projects\\my-app')); return; }
  lookingAt.set(path, stop);
  drawLooking();
  let found = '', refused = '';
  try { found = await asWritten(path, {signal: stop.signal}); } catch (e) { refused = errText(e); }
  lookingAt.delete(path);
  drawLooking();
  const {manualIn, manualBtn} = folders, here = idle(manualBtn, manualIn), same = manualIn.value === typed;
  // The setup saves what its review shows, so a step that was left takes in nothing more.
  if (draft !== S.draft || S.mode === 'wizard' && !manualIn.isConnected) return;
  if (found) {
    addFolders([found]);
    if (same) { manualIn.value = ''; fieldFixed(manualIn); }
    if (here) manualIn.focus();
  } else if (stop.signal.aborted) toast(tr('기다리기를 멈췄습니다.', 'Stopped waiting.'));
  else if (here && same) fieldError(manualIn, refused);
  else showError(refused);
}
function dropFolder(path) {
  const {list, addBtn} = folders, i = rootAt(path), [gone] = S.draft.roots.splice(i, 1), was = strs(S.status?.roots).some(r => r.toLowerCase() === gone.toLowerCase());
  if (was) toast(en ? `Once saved, ${baseName(gone)} leaves the console’s list. Its rooms’ records stay in Full history, under its name.`
    : `저장하면 ${baseName(gone)}이(가) 콘솔 목록에서 빠집니다. 그 방들의 기록은 전체 기록에 이름과 함께 남습니다.`);
  changed();
  drawFolders();
  const xs = list.querySelectorAll('button.icon');
  (xs[Math.min(i, xs.length - 1)] || addBtn).focus();
}

// What this PC saw when it last looked: a chosen folder that it cannot open, and more below them than a search takes.
export function drawFolderNotes(list = document) {
  const away = new Set(strs(S.status?.missing).map(p => p.toLowerCase()));
  for (const note of list.querySelectorAll('.root-note')) note.textContent = away.has(note.dataset.path.toLowerCase())
    ? tr('지금은 열 수 없습니다. 드라이브나 네트워크가 연결되면 저절로 다시 나옵니다.', 'Cannot be opened now. It comes back by itself once the drive or network is connected.') : '';
  const partial = document.getElementById('roots-partial');
  if (partial) { partial.hidden = S.status?.partial !== true; partial.textContent = partialText(); }
}
const partialText = () => {
  const n = (S.status?.projects || 0) - (S.status?.pcWorkspace === true ? 1 : 0);
  return en ? `Only ${plural(n, 'project', 'projects')} found: there are more subfolders than one search takes. Add a folder that is missing in the list by itself.`
    : `하위 폴더가 많아 프로젝트를 ${n}개까지만 찾았습니다. 빠진 폴더는 직접 추가하세요.`;
};

// The folderless workspace: no folder project needed, its own separate empty folder.
const generalWorkspace = d => h('section', {class: 'card stack tight ws-general', id: 'ws-general', 'aria-label': wsName()},
  h('div', {class: 'switches'}, switchRow({id: 'opt-pc-workspace', key: 'pcWorkspace', title: tr('‘프로젝트 없음’ 사용', 'Use ‘No project’'),
    checked: d.pcWorkspace, set: v => { d.pcWorkspace = v; drawFolders(); },
    desc: tr('폴더를 정하지 않고 시작합니다. 이 PC의 에이전트는 마당이 만든 별도의 빈 폴더에서 일하고, Dot은 일손이 허용한 곳에서 일합니다.',
      'Starts without choosing a folder. This PC’s agents work in a separate, empty folder that Madang prepares; Dots work where Ilson lets them.')})),
  saveRuleHint());
// What else becomes a project of its own inside the chosen folders.
function discoverRows(d) {
  // Off by default: only the folders chosen above are registered unless the owner asks to scan for nested repos.
  return h('div', {class: 'switches'}, switchRow({id: 'opt-discover-git', key: 'discoverGit', title: tr('하위 폴더의 Git 저장소도 찾기', 'Also find Git repositories in subfolders'),
    checked: d.discoverGit, set: v => { d.discoverGit = v; },
    desc: tr('고른 폴더 안에 중첩된 Git 저장소를 각각 프로젝트로 등록합니다. 끄면 고른 폴더만 등록됩니다. 점으로 시작하는 폴더와 node_modules, bin, build 같은 폴더 안은 찾지 않으니, 그 안의 저장소는 직접 추가하세요.',
      'Registers each Git repository nested inside a chosen folder as its own project. When off, only the chosen folders are registered. Folders that begin with a dot or are named like node_modules, bin or build are not searched; add a repository inside them by itself.')}));
}

// ---------- master password right after a new server is created ----------
// Answers that will not change by asking again (the kinds of host/control.mjs); anything else, as a new deployment that is still
// starting, is worth another try.
const OWNER_FINAL = new Set(['origin', 'changed', 'not_owner', 'address', 'invalid_request', 'password']);
// A server created a moment ago can take a few seconds to answer: tried again by itself before an error shows.
async function patiently(e, n) {
  if (n > 3 || e.auth || OWNER_FINAL.has(e.kind)) return false;
  $('#working-text').textContent = tr('새 서버가 응답하기를 기다리는 중…', 'Waiting for the new server to respond…');
  await new Promise(r => setTimeout(r, 1500 * n));
  return true;
}
export function ownerSet(origin) {
  Object.assign(ownerOf(origin), {configured: true, checked: true, note: ''});
  if (createdOrigin() === origin) drawOwner();
}
async function setOwner(origin, fields, btn) {
  const typed = fields.read();
  if (!typed) return;
  let err = null;
  const r = await change(null, 'owner-setup', {body: {origin, ...typed}, retry: patiently, check: async () => (await api('owner-status', {origin})).configured === true,
    done: ({set}) => set === false ? tr('이 서버에는 이미 마스터 비밀번호가 있습니다. 그 비밀번호를 그대로 씁니다.', 'This server already has a master password. It stays in use.')
      : tr('마스터 비밀번호를 정했습니다. 다음으로 넘어가세요.', 'The master password is set. Continue to the next step.'),
    wait: {text: tr('마스터 비밀번호를 정하는 중…', 'Setting the master password…'), btn, quiet: true, failed: e => { err = e; }, hold: fields.el}});
  if (r) {
    fields.clear();
    ownerSet(origin);
    focusOn($('#wiz-next'));
    return;
  }
  if (!err) return;   // another operation was running
  // What was typed stays, so trying again is one press.
  ownerOf(origin).note = [errText(err), !OWNER_FINAL.has(err.kind) && tr('새 서버는 처음 몇 초 동안 응답이 늦을 수 있습니다. 서버는 그대로 있으니 다시 만들지 말고 버튼을 다시 누르세요.',
    'A new server can be slow to answer for its first few seconds. The server is still there: do not create it again, just press the button again.')].filter(Boolean).join(' ');
  drawOwnerNote();
}
// Back on the step after a reload or from another step: has the password been set meanwhile? Asked once, and quietly.
export async function checkOwner() {
  const origin = createdOrigin();
  if (!origin || S.op || ownerOf(origin).checked) return;
  ownerOf(origin).checked = true;
  try { if ((await api('owner-status', {origin})).configured === true) ownerSet(origin); } catch { /* Setting it says what is wrong. */ }
}
// Before a restored wizard is drawn: ask the server about the server created earlier (status.pendingOrigin).
export async function primeOwner(st) {
  const origin = str(st.pendingOrigin);
  if (!origin) return;
  try { if ((await api('owner-status', {origin})).configured === true) ownerSet(origin); }
  catch { /* The step asks again when it is on screen. */ }
}
function drawOwnerNote() {
  const box = T.ownerSlot?.querySelector('#owner-note'), text = ownerOf(createdOrigin()).note;
  if (!box) return;
  box.hidden = !text;
  box.replaceChildren(...(text ? [icon('alert', 18), h('span', {}, text)] : []));
}

// Also before the step is attached: the server step is built first, then put on the page.
export function drawOwner() {
  if (!T.ownerSlot) return;
  const origin = createdOrigin();
  if (!origin) { refill(T.ownerSlot); return; }
  const o = ownerOf(origin);
  const head = (done, text) => h('h3', {class: 'owner-head', id: 'owner-title'}, h('span', {class: done ? 'owner-num done' : 'owner-num', 'aria-hidden': 'true'}, done ? icon('check', 14) : '2'), text);
  if (o.configured) {
    refill(T.ownerSlot, h('div', {class: 'owner-step done', id: 'owner-done'},
      head(true, tr('마스터 비밀번호를 정했습니다', 'The master password is set')),
      h('p', {class: 'hint'}, tr('작업 콘솔에 로그인할 때 씁니다. 비밀번호 관리자에 저장해 두었는지 확인하세요. 잊었다면 저장한 뒤 ‘보안과 기기’에서 다시 정합니다.',
        'For signing in to the work console. Make sure it is in your password manager. If you forgot it, set a new one in ‘Security and devices’ after saving.'))));
    return;
  }
  const fields = passwordFields('owner-pw');
  const btn = h('button', {type: 'submit', id: 'owner-set', class: 'primary'}, icon('key', 16), tr('비밀번호 정하기', 'Set the password'));
  refill(T.ownerSlot, h('form', {class: 'owner-step', id: 'owner-setup', 'aria-labelledby': 'owner-title', novalidate: true, autocomplete: 'off',
    on: {submit: e => { e.preventDefault(); setOwner(origin, fields, btn); }}},
    head(false, tr('마스터 비밀번호 정하기', 'Set the master password')),
    h('p', {}, tr('작업 콘솔에 로그인할 때 쓰는 비밀번호입니다. 비밀번호 관리자나 안전한 곳에 저장하세요.', 'The password for signing in to the work console. Keep it in a password manager or another safe place.')),
    fields.el,
    h('p', {class: 'callout danger owner-note', id: 'owner-note', role: 'alert', hidden: true}),
    h('div', {class: 'actions'}, btn)));
  drawOwnerNote();
}

export const autoStartRow = () => switchRow({id: 'opt-auto', key: 'autoStart', title: tr('Windows에 로그인하면 자동으로 시작', 'Start automatically when you sign in to Windows'), checked: S.draft.autoStart,
  set: v => { S.draft.autoStart = v; },
  desc: tr('선택 사항이며 기본은 꺼짐입니다. 켜면 PC가 켜져 있는 동안 지시를 받습니다. 앱 폴더를 옮기거나 지우기 전에 끄고 저장하세요.',
    'Optional and off by default. When on, this PC takes instructions whenever it is on. Turn it off and save before you move or delete the app folder.')});
// One line under switches in management that wait for Save.
const saveRuleHint = () => S.mode === 'manage' && h('p', {class: 'hint save-rule-inline'}, tr('스위치도 아래 ‘저장’을 눌러야 적용됩니다.', 'Switches also apply only after you press Save below.'));

export function serverPanel() {
  const st = S.status;
  const items = [
    h('dl', {class: 'summary'},
      h('div', {class: 'sum-row'}, h('dt', {}, tr('서버 주소', 'Server address')), h('dd', {}, h('span', {class: 'mono'}, str(st.origin) || '—'),
        h('p', {class: 'hint'}, tr('작업 콘솔을 열거나 다른 PC를 이 서버에 연결할 때 씁니다.', 'For opening the work console and for joining another PC to this server.')))),
      // The server address alone does not sign ChatGPT in, so the address it needs stands beside it.
      dotPublic(str(st.origin)) && h('div', {class: 'sum-row'}, h('dt', {}, tr('ChatGPT 연결 주소', 'Address for ChatGPT')),
        h('dd', {}, h('span', {class: 'mono', id: 'server-mcp'}, dotMcp(st.origin)),
          h('p', {class: 'hint'}, tr('ChatGPT에서 새 Dot을 연결할 때 씁니다. ', 'For connecting a new Dot in ChatGPT. '),
            h('button', {type: 'button', class: 'linkish', id: 'server-dot-steps', on: {click: () => showConnect()}}, tr('새 연결', 'New connection')))),
        h('dd', {class: 'sum-edit'}, copyButton(dotMcp(st.origin), tr('ChatGPT 연결 주소', 'address for ChatGPT')))),
      str(st.hostId) && h('div', {class: 'sum-row'}, h('dt', {}, 'PC ID'), h('dd', {}, h('span', {class: 'mono'}, st.hostId)))),
    textField({id: 'pc-name', key: 'name', labelText: tr('이 PC의 이름', 'Name of this PC'), value: S.draft.name, maxlength: 40,
      hint: tr('콘솔에 보이는 이름', 'Shown in the console'), set: v => { S.draft.name = v; }}),
    h('div', {class: 'stack tight', id: 'startup'},
      h('h2', {class: 'sub'}, icon('power', 18), tr('자동 시작', 'Automatic start')),
      h('div', {class: 'switches'}, autoStartRow()),
      saveRuleHint()),
    hostCard(),
    locationCard(),
    portCard(),
    browsersCard(),
    archiveCard(),
  ];
  const known = knownServers();
  const moveBtn = h('button', {type: 'button', id: 'server-move', on: {click: () => {
    if (!S.op) page.startWizard(null);
  }}}, icon('server', 16), tr('다른 서버로 옮기기', 'Move to another server'));
  items.push(h('div', {class: 'card stack tight'},
    h('h2', {class: 'sub'}, icon('server', 18), tr('서버 옮기기', 'Move servers')),
    h('p', {}, tr('에이전트와 폴더 설정은 가져갑니다. 이 PC 권한은 ‘읽기 전용’으로 돌아가며, 옮기면서 다시 고를 수 있습니다.', 'Agents and folders come along. This PC’s permission goes back to ‘Read only’; you can choose it again as you move.')),
    h('div', {class: 'actions'}, moveBtn)));
  if (known.length) items.push(h('div', {class: 'stack tight'},
    h('h2', {class: 'sub'}, tr('전에 연결했던 서버', 'Previously connected servers')),
    h('ul', {class: 'known'}, known.map(k => {
      const [, , , ic] = kindInfo(k.kind), kt = KIND_NAME[k.kind];
      const btn = h('button', {type: 'button', class: 'sm', 'data-key': `return:${k.origin}`, 'aria-label': en ? `Return to server ${k.origin}` : `${k.origin} 서버로 돌아가기`, on: {click: () => returnTo(k, btn)}}, tr('이 서버로 돌아가기', 'Return to this server'));
      return h('li', {},
        h('span', {class: 'known-ic'}, icon(ic, 18)),
        h('span', {class: 'known-text'}, h('strong', {}, kt), h('span', {class: 'mono'}, k.origin)),
        btn);
    }))));
  if (page.ownerSecurity()) {
    // The master password has one home: Security and devices on the server PC (made or reset there).
    items.push(h('p', {class: 'hint pw-where', id: 'recovery-where'}, icon('key', 14),
      tr('마스터 비밀번호 만들기와 재설정은 ', 'The master password is made and reset in '),
      h('button', {type: 'button', class: 'linkish', id: 'recovery-open', on: {click: openPassword}},
        tr('보안과 기기', 'Security and devices')),
      tr('에 있습니다.', '.')));
  } else {
    items.push(h('p', {class: 'hint'}, tr('마스터 비밀번호 재설정은 서버를 만든 PC의 ‘보안과 기기’에서 합니다.', 'Reset the master password in ‘Security and devices’ on the PC that created the server.')));
  }
  return h('div', {class: 'stack loose'}, items);
}

function returnTo(k, btn) {
  if (underWay()) return;
  if (dirty()) { showError(tr('저장하지 않은 변경 사항이 있습니다. 먼저 저장하거나 되돌린 뒤 서버를 바꾸세요.', 'There are unsaved changes. Save or revert them before changing servers.')); return; }
  const saved = draftFrom(S.status);
  save({...saved, origin: k.origin, permission: 'read'}, snapshot(saved), {
    ask: () => confirmDialog({
      title: tr('이 서버로 돌아갈까요?', 'Return to this server?'),
      body: en ? `Reconnects to ${k.origin}. This PC’s permission goes back to ‘Read only’; choose it again under ‘Permissions’ afterwards. The current server stays under ‘Previously connected servers’.`
        : `${k.origin}에 다시 연결합니다. 이 PC 권한은 ‘읽기 전용’으로 돌아가니, 돌아간 뒤 ‘권한’에서 다시 고르세요. 지금 서버는 ‘전에 연결했던 서버’에 남습니다.`,
      ok: tr('돌아가기', 'Return'),
    }),
    apply: know, done: () => tr('서버를 바꿨습니다. 이 PC 권한은 ‘읽기 전용’입니다.', 'The server was changed. This PC’s permission is ‘Read only’.'), wait: {text: tr('서버를 바꾸는 중…', 'Changing servers…'), btn}});
}

// ---------- local management port ----------

// Port of this local management window (127.0.0.1) only; never the work console or the server. In Connection and startup.
// status.settingsPort is {port: preferred, active: in use now, attempted: preference read at Host startup}; 'settings-port' {port}
// saves one and answers the same. active !== attempted: the preferred port was busy and a free one is in use.
// port !== attempted: the saved value waits for the next Host restart.
// Kept apart from the draft, the save bar and Ctrl+S.
const PORT_DEFAULT = 24024;
const port = {busy: '', note: null};
let portOpen = false;
let portText = null;    // what the owner typed instead of the saved port, kept across redraws
let portBox = null;
let portDrawn = '';
// One live region for the whole page, moved into each redraw, so save results are announced.
const portMsgEl = h('p', {class: 'port-msg', id: 'port-msg', role: 'status', 'aria-live': 'polite'});

function portCard() {
  portBox = h('details', {class: 'card port', id: 'port-card', open: portOpen,
    on: {toggle: e => { if (e.target === portBox) portOpen = portBox.open; }}});
  drawPort(true);
  return portBox;
}

// About the port that stands in the field; it goes with it.
function sayPort(note = port.note) {
  port.note = note;
  const {tone, text} = port.busy ? {text: tr('저장하는 중…', 'Saving…')} : note || {}, input = $('#port-input', portBox);
  portMsgEl.textContent = text || '';
  if (tone) portMsgEl.dataset.tone = tone; else delete portMsgEl.dataset.tone;
  if (tone === 'bad') input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
}

export function drawPort(force = false) {
  const p = S.status.settingsPort, now = JSON.stringify(p), news = now !== portDrawn;
  if (!portBox || !news && !force) return;
  portDrawn = now;
  const fallback = p.active !== p.attempted;
  const pending = p.port !== p.attempted;

  const summary = h('summary', {id: 'port-summary'},
    icon('monitor', 18),
    h('span', {class: 'port-title'}, tr('관리 화면 포트', 'Management port')),
    h('span', {class: 'port-value mono', id: 'port-active'}, String(p.active)),
    fallback && h('span', {class: 'badge warn'}, tr('대체 포트', 'Fallback')),
    pending && h('span', {class: 'badge'}, tr('재시작 대기', 'Restart pending')),
    icon('chevron', 18));

  const notes = [];
  if (fallback) notes.push(h('p', {class: 'port-note', 'data-tone': 'warn', id: 'port-fallback'}, icon('alert', 16),
    h('span', {}, en ? `Port ${p.attempted} was busy, so ${p.active} is in use.` : `${p.attempted} 포트가 사용 중이라 ${p.active} 포트를 씁니다.`)));
  if (pending) notes.push(h('p', {class: 'port-note', id: 'port-pending'}, icon('clock', 16),
    h('span', {}, en ? `Port ${p.port} applies on the next Madang Host restart.` : `${p.port} 포트는 Madang Host를 다시 시작하면 적용됩니다.`)));

  const input = h('input', {type: 'text', id: 'port-input', class: 'mono', value: portText ?? String(p.port), inputmode: 'numeric', maxlength: 5,
    autocomplete: 'off', spellcheck: 'false', readOnly: !!port.busy, 'aria-describedby': 'port-rule port-scope port-msg',
    on: {
      input: e => { portText = e.target.value === String(S.status.settingsPort.port) ? null : e.target.value; sayPort(null); },
      // Enter, and Ctrl+S here, save only the port; the page's Ctrl+S (draft save) never sees it.
      keydown: e => {
        const ctrlS = (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's';
        if ((e.key === 'Enter' && !e.isComposing) || ctrlS) { e.preventDefault(); e.stopPropagation(); savePort(); }
      },
    }});
  const save = h('button', {type: 'button', class: 'primary', id: 'port-save',
    'aria-busy': port.busy ? 'true' : null, on: {click: savePort}}, tr('저장', 'Save'));
  const reset = h('button', {type: 'button', class: 'sm quiet', id: 'port-default',
    on: {click: () => { if (port.busy) return; input.value = String(PORT_DEFAULT); input.dispatchEvent(new Event('input')); input.focus(); }}},
    en ? `Fill in the default ${PORT_DEFAULT}` : `기본값 ${PORT_DEFAULT} 넣기`);
  refill(portBox, summary, h('div', {class: 'port-body stack tight'},
    notes,
    h('label', {class: 'field', for: 'port-input'}, tr('원하는 포트', 'Preferred port')),
    h('div', {class: 'row port-row'}, input, save),
    h('div', {class: 'port-foot'},
      h('p', {class: 'hint', id: 'port-rule'}, tr('Madang Host를 다시 시작하면 적용됩니다. 사용 중인 포트면 빈 포트를 자동으로 씁니다.', 'Applies on the next Madang Host restart. If the port is busy, a free port is used automatically.')),
      reset),
    h('p', {class: 'hint', id: 'port-scope'}, tr('이 PC의 관리 화면(127.0.0.1)만 바뀝니다. 작업 콘솔과 서버는 그대로입니다.', 'Changes only this PC’s management window (127.0.0.1). The work console and server stay the same.')),
    h('p', {class: 'hint', id: 'port-private'}, tr('이 포트를 Tailscale Funnel이나 Cloudflare Tunnel로 공개하지 마세요. 마당에는 둘 다 필요 없습니다.', 'Do not make this port public with Tailscale Funnel or Cloudflare Tunnel. Madang needs neither.')),
    portMsgEl));
  // What was said about the port before no longer holds.
  sayPort(news ? null : port.note);
}

// Nothing here takes the focus: it stays where the owner is, also while it is being saved.
function savePort() {
  const input = $('#port-input', portBox), raw = input.value.trim(), n = /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1024 && n <= 65535)) {
    sayPort({tone: 'bad', text: tr('1024–65535 사이의 정수를 입력하세요.', 'Enter a whole number from 1024 to 65535.')});
    input.focus({preventScroll: true});
    return;
  }
  change(statuses, 'settings-port', {at: port, draw: () => drawPort(true), body: {port: n}, apply(p) { know({settingsPort: p}); return true; },
    check: async () => await refreshStatus() ? S.status.settingsPort.port === n : undefined,
    done() {
      portText = null;
      const {port: next, attempted} = S.status.settingsPort;
      return next !== attempted ? tr('저장했습니다. 다음 재시작 때 적용됩니다.', 'Saved. Applies on the next restart.') : tr('저장했습니다.', 'Saved.');
    }});
}

// ---------- browsers that open this screen without Madang.exe ----------

// 'browsers' {} reads, {forget: true} forgets all; both return {count, days}. Read each time the tab is drawn; the
// number read last stands meanwhile.
const remembered = reads(), browsers = {data: null, err: '', busy: '', note: null};   // data: {count}
let browsersBox = null;
const loadBrowsers = () => remembered.load(browsers, () => api('browsers', {}), drawBrowsers);
function browsersCard() {
  const box = browsersBox = h('section', {class: 'card stack tight', id: 'browsers-card', 'aria-labelledby': 'browsers-title'},
    h('h2', {class: 'sub', id: 'browsers-title', tabindex: '-1'}, icon('monitor', 18), tr('이 화면을 여는 브라우저', 'Browsers that open this screen')),
    h('p', {}, en ? `A browser that Madang.exe opened once is remembered for 30 days from its last use. Until then a bookmark of ${location.origin} opens this screen while Madang is running.`
      : `Madang.exe로 한 번 연 브라우저는 마지막으로 쓴 날부터 30일 동안 기억합니다. 그동안은 마당이 켜져 있으면 ${location.origin} 즐겨찾기로 바로 열 수 있습니다.`),
    h('p', {class: 'hint', id: 'browsers-count', role: 'status'}),
    h('div', {class: 'actions'}, h('button', {type: 'button', id: 'browsers-forget', on: {click: forgetBrowsers}}, tr('기억한 브라우저 모두 잊기', 'Forget all remembered browsers'))));
  loadBrowsers();
  return box;
}
function drawBrowsers() {
  const n = browsers.data?.count;
  $('#browsers-forget', browsersBox).disabled = !n || !!browsers.busy;
  $('#browsers-count', browsersBox).textContent = browsers.note?.text || browsers.err || (n === undefined ? tr('확인하는 중…', 'Checking…')
    : !n ? tr('지금 기억한 브라우저가 없습니다.', 'No browser is remembered now.')
    : en ? `${plural(n, 'browser is', 'browsers are')} remembered now.` : `지금 브라우저 ${n}개를 기억합니다.`);
}
const forgetBrowsers = () => change(remembered, 'browsers', {at: browsers, draw: drawBrowsers, body: {forget: true},
  ask: () => confirmDialog({
    title: tr('기억한 브라우저를 모두 잊을까요?', 'Forget all remembered browsers?'),
    body: tr('이 브라우저도 포함됩니다. 다른 탭과 브라우저에 열린 이 PC 설정은 바로 끝나고, 이 탭은 닫거나 새로 고칠 때까지 쓸 수 있습니다. 다시 열려면 Madang.exe를 한 번 실행하세요.',
      'This browser too. This PC settings ends at once in other tabs and browsers; this tab works until you close or reload it. To open it again, run Madang.exe once.'),
    ok: tr('모두 잊기', 'Forget all'), danger: true}),
  apply(r) { Object.assign(browsers, {data: r, err: ''}); return true; },
  check: async () => await loadBrowsers() ? !browsers.data.count : undefined,
  done() {
    toast(tr('모두 잊었습니다.', 'All forgotten.'));
    // What was pressed is off now.
    focusOn($('#browsers-title', browsersBox), $('#browsers-forget', browsersBox));
  }});

// ---------- where the app and its data are ----------

// Madang needs no installation: the app folder can be moved or deleted, and the data folder stays. Both paths
// come from status and are only shown and copied.
function copyButton(text, what) {
  return h('button', {type: 'button', class: 'sm quiet', 'data-key': `copy:${what}`, 'aria-label': en ? `Copy ${what}` : `${what} 복사`, on: {click: async () => {
    toast(await writeClipboard(text) ? tr('복사했습니다.', 'Copied.')
      : tr('복사가 막혔습니다. 글자를 직접 선택해 복사하세요.', 'Copying was blocked. Select the text and copy it yourself.'));
  }}}, icon('copy', 14), tr('복사', 'Copy'));
}

function locationCard() {
  const app = appDir(), data = dataDir(), cmd = settingsCommand();
  if (!app && !data) return null;
  const row = (id, title, value) => value && h('div', {class: 'sum-row'},
    h('dt', {}, title),
    h('dd', {class: 'mono', id}, value),
    h('dd', {class: 'sum-edit'}, copyButton(value, title)));
  const sharedRoot = /[\\/]\.madang[\\/]host$/i.test(data);
  return h('section', {class: 'card stack tight', id: 'app-location', 'aria-labelledby': 'app-location-title'},
    h('h2', {class: 'sub', id: 'app-location-title'}, icon('folder', 18), tr('앱과 데이터 위치', 'App and data locations')),
    h('dl', {class: 'summary'},
      row('loc-app', tr('앱 폴더', 'App folder'), app),
      row('loc-data', tr('데이터 폴더', 'Data folder'), data)),
    app && h('p', {}, tr('앱 폴더는 설치 없이 쓰므로 옮기거나 지울 수 있습니다. 그 전에 위의 자동 시작을 끄고 저장한 뒤 ‘마당 중지’를 누르세요.',
      'The app folder needs no installation, so you can move or delete it. First turn off automatic startup above and save, then choose ‘Stop Madang’.')),
    app && h('p', {}, tr('앱 폴더를 지울 때는, 안에 archive 폴더가 있으면 먼저 다른 곳으로 옮기세요. 보관한 메일입니다.',
      'Before you delete the app folder, move its archive folder elsewhere if there is one: it holds archived mail.')),
    data && h('p', {}, tr('데이터 폴더에는 이 PC의 설정과 키가 있습니다. 앱 폴더를 지워도 남고, 다른 폴더의 Madang.exe도 이어서 씁니다. 다른 사람과 공유하지 마세요.',
      'The data folder holds this PC’s settings and keys. It stays when you delete the app folder, and Madang.exe in another folder picks it up. Do not share it.')),
    sharedRoot && h('p', {class: 'hint'}, tr('그 위의 .madang 폴더에는 로컬 서버와 명령줄 도구를 쓸 때 그 데이터도 함께 모입니다.',
      'The .madang folder that contains it also keeps local server and command-line data, if you use them.')),
    cmd && h('div', {class: 'stack tight', id: 'loc-open'},
      h('h3', {class: 'field'}, tr('이 화면을 여는 방법', 'How to open this screen')),
      h('div', {class: 'loc-cmd'},
        h('code', {class: 'mono', id: 'loc-cmd'}, cmd),
        copyButton(cmd, tr('명령', 'command'))),
      h('p', {class: 'hint'}, tr('앱 폴더의 Madang.exe를 두 번 클릭하거나 이 명령을 Win+R에 붙여 넣으면 이 PC 설정이 열립니다. 작업 콘솔은 ‘작업 콘솔 열기’로 엽니다.',
        'Double-click Madang.exe in the app folder, or paste this command into Win+R, to open This PC settings. The work console opens from ‘Open the work console’.'))));
}

// ---------- stop and restart this PC's background app ----------

// POST /local/host {action: 'stop' | 'restart', active, busy} names what the owner was told ends with it: how many tasks, and whether
// a settings operation in another tab. With more than that going on the Host refuses (reason 'active' or 'busy'), so nothing stops
// by surprise. restart is true only when Madang.exe supervises the Host and can start it again.
export const hostControl = () => {
  const c = S.status?.hostControl;
  return c && typeof c === 'object' && c.stop === true ? c : null;
};
const taskCount = v => Number.isInteger(v) && v > 0 ? v : 0;

function hostCard() {
  const c = hostControl();
  if (!c) return null;
  const restartBtn = c.restart === true ? h('button', {type: 'button', id: 'host-restart', on: {click: () => hostAction('restart', restartBtn)}},
    icon('refresh', 16), tr('마당 다시 시작', 'Restart Madang')) : null;
  const stopBtn = h('button', {type: 'button', class: 'danger', id: 'host-stop', on: {click: () => hostAction('stop', stopBtn)}},
    icon('power', 16), tr('마당 중지', 'Stop Madang'));
  return h('section', {class: 'card stack tight', id: 'host-card', 'aria-labelledby': 'host-card-title'},
    h('h2', {class: 'sub', id: 'host-card-title'}, icon('power', 18), tr('백그라운드 실행', 'Running in the background')),
    h('p', {}, tr('마당은 창이나 작업 표시줄 아이콘 없이 백그라운드에서 실행됩니다. 앱 폴더의 Madang.exe로 켜고, 여기서 다시 시작하거나 중지합니다.',
      'Madang runs in the background, with no window and no taskbar icon. Start it with Madang.exe in the app folder; restart or stop it here.')),
    h('p', {class: 'hint'}, c.restart === true
      ? tr('다시 시작하면 바뀐 관리 화면 포트가 적용되고 새 탭에서 이 화면이 열립니다. 중지하면 다시 켤 때까지 이 PC는 지시를 받지 않습니다.',
        'Restarting applies a changed management port and opens this screen in a new tab. Once stopped, this PC takes no instructions until you start it again.')
      : tr('중지하면 다시 켤 때까지 이 PC는 지시를 받지 않습니다.', 'Once stopped, this PC takes no instructions until you start it again.')),
    h('div', {class: 'actions'}, restartBtn, stopBtn));
}

// Unsaved management edits that a stop or restart would discard.
const pendingEdits = () => dirty() ? unsaved().reduce((n, x) => n + x.n, 0) || 1 : 0;

// One confirmation that names everything the owner loses: running tasks, unsaved edits, a busy settings tab.
function confirmHost(kind, {active, edits, busyTab}, again) {
  const restart = kind === 'restart';
  const parts = [restart
    ? tr('마당 백그라운드 앱을 끄고 다시 켭니다. 잠시 후 새 탭에서 이 PC 설정이 열리고, 이 탭은 닫아도 됩니다.',
      'Turns Madang’s background app off and on again. This PC settings opens in a new tab in a moment; you can close this tab.')
    : tr('마당 백그라운드 앱을 끕니다. 이 PC는 지시를 받지 않고, 이 설정 화면도 닫힙니다. 다시 켜려면 앱 폴더의 Madang.exe를 실행하세요.',
      'Turns off Madang’s background app. This PC takes no instructions, and this settings screen closes. To start it again, run Madang.exe in the app folder.')];
  if (isLoopback(str(S.status?.origin))) parts.push(restart
    ? tr('서버도 이 PC에 있어, 그동안 작업 콘솔과 기록도 열리지 않습니다.', 'The server is on this PC too, so the work console and its records do not open meanwhile.')
    : tr('서버도 이 PC에 있어, 다시 켤 때까지 작업 콘솔과 기록도 열리지 않습니다.', 'The server is on this PC too, so the work console and its records do not open until you start it again.'));
  // Whoever runs that server, stopping this app does not end it: a joined PC sees the same sentence as the one that made it.
  else if (!restart && dotPublic(str(S.status?.origin))) parts.push(tr('서버는 이 앱과 따로 돌아가므로 멈추지 않습니다. 작업 콘솔은 계속 열리고 Dot도 일을 이어 갑니다.',
    'The server runs apart from this app and does not stop: the work console still opens and Dots go on working.'));
  if (active) parts.push(en ? `${plural(active, 'running task', 'running tasks')} will be interrupted.` : `실행 중인 작업 ${active}개가 중단됩니다.`);
  if (busyTab) parts.push(tr('다른 설정 탭에서 진행 중인 작업도 취소됩니다.', 'A settings operation running in another tab is canceled too.'));
  if (edits) parts.push(en ? `${plural(edits, 'unsaved change', 'unsaved changes')} will be lost.` : `저장하지 않은 변경 ${edits}개는 사라집니다.`);
  const risky = !!(active || busyTab || edits);
  return confirmDialog({
    title: restart ? tr('마당을 다시 시작할까요?', 'Restart Madang?') : tr('마당을 중지할까요?', 'Stop Madang?'),
    body: parts.join(' '),
    ok: restart
      ? (active ? tr('작업을 중단하고 다시 시작', 'Interrupt and restart') : tr('마당 다시 시작', 'Restart Madang'))
      : (active ? tr('작업을 중단하고 중지', 'Interrupt and stop') : tr('마당 중지', 'Stop Madang')),
    danger: !restart || risky, again,
  });
}

export async function hostAction(kind, btn) {
  if (S.mode === 'halted' || underWay()) return;
  await refreshStatus();
  let busyTab = false;
  const now = () => ({server: S.status?.origin, active: taskCount(S.status?.active), edits: pendingEdits(), busyTab});
  const r = await change(null, 'host', {seen: now(), now, ask: (v, again) => confirmHost(kind, v, again), body: v => ({action: kind, active: v.active, busy: v.busyTab}),
    async fresh() {
      if (S.mode === 'wizard') { clearTimeout(T.persist); persistWizard(); await draftChain; }
      await refreshStatus();
    },
    // Refused: more is going on by now, which is asked about anew.
    retry: (e, n) => n < 3 && (e.reason === 'busy' ? busyTab = true : e.reason === 'active'),
    wait: {text: kind === 'restart' ? tr('다시 시작하는 중…', 'Restarting…') : tr('중지하는 중…', 'Stopping…'), btn}});
  if (r) halted(kind);
}

// The Host is going away: drop every timer and show where to go next. Nothing here calls the Host again.
function halted(kind) {
  S.mode = 'halted';
  clearInterval(T.poll);
  clearInterval(T.pair);
  clearTimeout(T.persist);
  syncSecurityPoll();
  const restart = kind === 'restart';
  for (const id of ['boot', 'fatal', 'auth', 'wizard', 'manage']) $('#' + id).hidden = true;
  document.body.classList.remove('has-savebar');
  $('#halted-title').textContent = restart ? tr('마당을 다시 시작하는 중입니다', 'Madang is restarting') : tr('마당을 중지했습니다', 'Madang is stopped');
  // The full path when the Host reported it, so the way back works without the madang:// link.
  const exe = appDir() ? `"${appDir()}\\Madang.exe"` : '';
  $('#halted-msg').textContent = restart
    ? (exe ? (en ? `This PC settings opens in a new tab in a moment. You can close this tab. If no tab opens, double-click Madang.exe in the app folder, or press Win+R and run ${exe}`
        : `잠시 후 새 탭에서 이 PC 설정이 열립니다. 이 탭은 닫아도 됩니다. 새 탭이 열리지 않으면 앱 폴더의 Madang.exe를 두 번 클릭하거나 Win+R을 누르고 ${exe} 를 실행하세요.`)
      : tr('잠시 후 새 탭에서 이 PC 설정이 열립니다. 이 탭은 닫아도 됩니다. 새 탭이 열리지 않으면 앱 폴더의 Madang.exe를 두 번 클릭하세요.',
        'This PC settings opens in a new tab in a moment. You can close this tab. If no tab opens, double-click Madang.exe in the app folder.'))
    : (exe ? (en ? `This PC takes no instructions now. To start Madang again, run ${exe}. You can close this tab.`
        : `이 PC는 지시를 받지 않습니다. 다시 켜려면 ${exe} 를 실행하세요. 이 탭은 닫아도 됩니다.`)
      : tr('이 PC는 지시를 받지 않습니다. 다시 켜려면 앱 폴더의 Madang.exe를 실행하세요. 이 탭은 닫아도 됩니다.',
        'This PC takes no instructions now. To start Madang again, run Madang.exe in the app folder. You can close this tab.'));
  document.title = `${restart ? tr('다시 시작하는 중', 'Restarting') : tr('중지됨', 'Stopped')} · ${tr('마당', 'Madang')}`;
  $('#halted').hidden = false;
  $('#halted-title').focus();
}

// ---------- storage and archive status (server PC, read only) ----------

// 'archive-status' {origin} -> {ok, status} is read once per page and server when Connection and startup shows on the
// PC that created the server, and again on Refresh. Only shown: archiving rooms stays in the CLI (room archive, archive).
const arch = {key: '', data: null, err: '', loading: false, tried: false, at: 0};   // data: the rows
let archEl = null;
const archOrigin = () => normOrigin(S.status?.origin);
const archOn = () => S.status?.canReset === true && !!archOrigin();
const archKey = () => `${archOrigin()}|${archOn()}`;
const archives = reads(archKey);
function archSync() {
  if (arch.key !== archKey()) Object.assign(arch, {key: archKey(), data: null, err: '', loading: false, tried: false, at: 0});
}
// The few numbers a person can act on, as [name, value] rows; anything else in the answer is never shown.
const size = n => n >= 1048576 ? `${(n / 1048576).toLocaleString(LOCALE, {maximumFractionDigits: 1})} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
function readArchive(v) {
  const need = ['totalBytes', 'softCapBytes', 'capBytes', 'keepDays', 'prunedUnarchivedUpTo', 'dueCount', 'dueBytes'];
  if (!need.every(k => Number.isSafeInteger(v?.[k]) && v[k] >= 0)) return null;
  return [
    [tr('사용량', 'In use'), `${size(v.totalBytes)} / ${size(v.capBytes)}`],
    [tr('보관할 때', 'When to archive'), en ? `Mail older than ${v.keepDays} days, or use above ${size(v.softCapBytes)}` : `${v.keepDays}일이 지났거나 사용량이 ${size(v.softCapBytes)}를 넘을 때`],
    [tr('지금 보관할 메일', 'Mail to archive now'), v.dueCount ? (en ? `${v.dueCount} (${size(v.dueBytes)})` : `${v.dueCount}개 (${size(v.dueBytes)})`) : tr('없음', 'None')],
    [tr('보관하지 못하고 지워진 메일', 'Mail deleted before it was archived'), v.prunedUnarchivedUpTo ? (en ? `Yes, up to number ${v.prunedUnarchivedUpTo}` : `있음, ${v.prunedUnarchivedUpTo}번까지`) : tr('없음', 'None')],
  ];
}
function loadArchive() {
  archSync();
  if (archOn() && !arch.loading) archives.load(arch, async () => {
    const r = await api('archive-status', {origin: archOrigin()}), rows = r.ok === true && readArchive(r.status);
    if (!rows) throw new Error(typeof r.error === 'string' ? serverText(r.error) : tr('받은 보관 상태가 올바르지 않습니다.', 'The archive status came back invalid.'));
    return rows;
  }, drawArchive);
}
function buildArchive() {
  return [
    h('h2', {class: 'sub', id: 'archive-title'}, icon('folder', 18), tr('저장소 및 보관 상태', 'Storage and archive status')),
    h('p', {class: 'hint'}, tr('서버의 저장 사용량과 보관 상태를 보기만 합니다. 방 보관은 CLI의 room archive와 archive로 합니다.',
      'Only shows the server’s storage use and archive status. Archive rooms with room archive and archive in the CLI.')),
    h('p', {class: 'hint'}, tr('저장소가 가득 차면 가장 오래된 메일부터, 보관하지 않았더라도 자동으로 지워지며 되돌릴 수 없습니다.', 'When storage is full, the oldest mail is deleted automatically, archived or not, and cannot be restored.')),
    h('div', {class: 'dot-status-row'},
      h('p', {class: 'hint dot-status', id: 'archive-status', role: 'status', 'data-tone': arch.err ? 'bad' : null},
        arch.loading ? [h('span', {class: 'spin', 'aria-hidden': 'true'}), ' ', tr('읽는 중…', 'Reading…')]
          : arch.err ? [tr('읽지 못했습니다. ', 'Could not read. '), arch.err]
            : arch.at ? (en ? `Read at ${dates.clock(arch.at)}` : `${dates.clock(arch.at)}에 읽음`) : null),
      h('button', {type: 'button', class: 'sm quiet', id: 'archive-refresh', 'aria-busy': arch.loading ? 'true' : null, on: {click: () => loadArchive()}},
        icon('refresh', 14), tr('새로 고침', 'Refresh'))),
    arch.data && h('dl', {class: 'summary', id: 'archive-rows'}, arch.data.map(([k, v]) => h('div', {class: 'sum-row'}, h('dt', {}, k), h('dd', {}, v)))),
  ];
}
function drawArchive() {
  if (archEl?.isConnected) refill(archEl, buildArchive());
}
function archiveCard() {
  archSync();
  if (!archOn()) return null;
  archEl = h('section', {class: 'card stack tight', id: 'archive-card', 'aria-labelledby': 'archive-title'}, buildArchive());
  queueMicrotask(() => { if (!arch.tried && archEl?.isConnected && document.visibilityState === 'visible') loadArchive(); });
  return archEl;
}
