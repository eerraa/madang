// 마당 PC 설정 — Permissions: the one permission of this PC. The tab and the step of the setup show the same choice.
import {$, MODES, confirmDialog, en, h, icon, modeName, tr} from '../core/dom.js';
import {S, changed, more} from '../core/store.js';
import {openIlson} from '../core/api.js';

// Who runs the work. Read only stands alone above them.
const GROUPS = [
  {id: 'checked', modes: ['ask-read', 'ask-write', 'develop', 'full'], title: tr('마당이 확인한 뒤 실행', 'Madang checks, then runs'),
    hint: tr('PC 에이전트는 제안만 하고, 마당이 확인해 프로젝트 폴더 안에서 실행합니다. 아래로 갈수록 덜 묻습니다.',
      'PC agents only propose. Madang checks each proposal and runs it inside the project folder. Further down asks less.')},
  {id: 'direct', modes: ['agent', 'access'], title: tr('에이전트가 직접 실행', 'Agents run directly'),
    hint: tr('도구가 이 PC에서 직접 고치고 실행합니다. 폴더는 시작하는 곳일 뿐이라 밖에도 닿을 수 있습니다. 일은 ‘작업 지시와 승인’ 기기에서만 맡길 수 있습니다. 읽기만 하는 일은 ‘질문·분석’ 기기에서도 됩니다.',
      'The tools edit and run on this PC themselves. A folder is only where they start, so they can reach beyond it. Only a device with ‘Assign and approve’ can give them work; a task that only reads also works from one with ‘Ask and analyze’.')},
];
const TONE = {full: ' mode-warn', access: ' mode-danger'};
const card = mode => {
  const [, name, effect] = MODES.find(m => m[0] === mode);
  return h('label', {class: `mode-card${TONE[mode] || ''}`, dataset: {mode}},
    h('input', {type: 'radio', name: 'permission', id: `permission-${mode}`, value: mode, checked: S.draft.permission === mode, on: {change: () => { S.draft.permission = mode; changed(); }}}),
    h('span', {class: 'mode-text'},
      h('span', {class: 'mode-title'}, name,
        S.mode === 'manage' && (mode === S.status.permission ? h('span', {class: 'badge'}, tr('지금 적용 중', 'In force now'))
          : h('span', {class: 'badge warn mode-waits'}, tr('저장하면 적용', 'Applies once saved')))),
      h('span', {class: 'mode-desc'}, effect)));
};

export function permissionPanel() {
  const ilson = h('button', {type: 'button', class: 'sm', id: 'permission-ilson', hidden: S.mode !== 'manage' || $('#m-ilson').hidden, on: {click: () => openIlson(ilson)}}, icon('external', 14), tr('일손 열기', 'Open Ilson'));
  return h('div', {class: 'stack loose', id: 'policy-panel'},
    S.switching && S.status.permission !== 'read' && h('p', {class: 'callout', id: 'permission-restart'}, icon('alert', 18),
      en ? `Moving to another server sets the permission back to ‘Read only’. It is ‘${modeName(S.status.permission)}’ now.` : `다른 서버로 옮길 때는 ‘읽기 전용’부터 다시 고릅니다. 지금은 ‘${modeName(S.status.permission)}’입니다.`),
    h('fieldset', {class: 'modes', id: 'permission', dataset: {draftKey: 'permission'}},
      h('legend', {}, tr('이 PC 권한', 'This PC’s permission'), ' ', h('span', {class: 'hint'}, tr('하나만 고릅니다.', 'Choose one.'))),
      card('read'),
      GROUPS.map(g => h('div', {class: 'mode-group', role: 'group', 'aria-labelledby': `mode-${g.id}`, 'aria-describedby': `mode-${g.id}-hint`, dataset: {group: g.id}},
        h('h3', {id: `mode-${g.id}`}, g.title), h('p', {class: 'hint', id: `mode-${g.id}-hint`}, g.hint),
        g.modes.map(card))),
      more('permission-tools', tr('에이전트 기본 권한은 도구마다 다릅니다', 'Agent default permissions differ by tool'),
        tr('Codex: 프로젝트 폴더 안은 바로 고칩니다. 그 밖과 네트워크는 승인을 받습니다.', 'Codex: edits inside the project folder right away. Anything beyond it, and the network, needs your approval.'),
        tr('Claude Code: auto 모드로 일합니다. 여기서 묻는 일은 승인을 받습니다.', 'Claude Code: works in its auto mode. What that asks about needs your approval.'),
        tr('Antigravity CLI: 샌드박스 안은 바로 합니다. 그 밖은 한 번씩 승인을 받습니다.', 'Antigravity CLI: works in its sandbox right away. Anything beyond it needs your approval each time.'),
        tr('Pi: 프로젝트 폴더 안의 파일은 바로 고칩니다. 명령과 그 밖의 파일은 하나씩 승인을 받습니다.', 'Pi: edits files inside the project folder right away. Each command and each file beyond it needs your approval.'))),
    S.mode === 'manage' && h('p', {class: 'hint', id: 'permission-change'},
      tr('실행 중인 작업이 있으면 끝난 뒤에 저장할 수 있습니다. 더 좁은 권한으로 바꾸면 기다리던 작업과 쓰지 않은 승인이 취소됩니다.',
        'While a task is running, this can be saved only after it ends. A narrower permission cancels waiting tasks and unused approvals.')),
    h('div', {class: 'callout soft', id: 'permission-dot'}, icon('plug', 18), h('div', {class: 'stack tight'},
      h('p', {}, tr('ChatGPT의 Dot에는 적용되지 않습니다. Dot이 이 PC에서 해도 되는 일은 일손에서 Dot 연결마다 정합니다.',
        'This does not apply to a Dot in ChatGPT. What a Dot may do on this PC is set in Ilson, in that Dot’s connection.')),
      ilson)));
}

/** Asked at this PC each time full access is about to be saved and is not in force there yet. */
export const confirmAccess = async () => S.draft.permission !== 'access' || S.status.permission === 'access' && S.status.origin === S.draft.origin || confirmDialog({
  title: tr('이 PC의 에이전트에게 전체 액세스를 줄까요?', 'Give the agents on this PC full access?'),
  body: [tr('모든 프로젝트와 방에서 이 Windows 사용자로 할 수 있는 모든 일을 승인 없이 합니다. 프로젝트 밖의 파일, 프로그램 설치, 네트워크도 포함됩니다. 관리자 권한으로 올리지는 않습니다.',
    'In every project and room they may do anything your Windows user can, without approval: files outside the project, installing programs, the network. Never elevated to administrator.'),
  tr('콘솔에서 이 PC의 어느 폴더든 열 수 있습니다.', 'The console can open any folder on this PC.')],
  ok: tr('전체 액세스 주기', 'Give full access'), danger: true,
});
