// Opt-in Edge/Chrome check of what This PC settings (host/ui) does with a change: that what was shown is sent and nothing else, that what was
// confirmed shows at once, and that an answer which never came is said as such. Here are the buttons that go through change()
// (host/ui/core/api.js), each while something else happens in between. The Host is the one of page-fixture.mjs, and what the page
// reads by itself stands still unless a case asks for it.
//   node test/host-change-browser.mjs [part of a name]
import assert from 'node:assert/strict';
import { PC, openPages } from './page-fixture.mjs';

const OTHER = 'https://other.example.invalid', HERE = 'https://madang.example.invalid';
const id = n => 'dw' + String(n).padStart(24, '0');

// What several cases do.
function inPage(H) {
  const { M, press, quiet, look, until } = H, st = M.status;
  Object.assign(H, {
    st, id: n => 'dw' + String(n).padStart(24, '0'),
    /** Another window of this PC moves it to another server, and this one gets to know of it. */
    async elsewhere(origin = 'https://other.example.invalid') { st.origin = origin; M.rev++; look(); await quiet(); },
    async news() { look(); await quiet(); },
    async menu(key, entry) { await press(`[data-menu="${key}"]`); await press(`#dot-menu ${entry}`); },
    end: n => H.menu('dw:' + H.id(n), '[data-dw-retire]'),
    memo: label => H.menu('dot:' + label, '[role="menuitem"]'),
    /** Whether the button stood in plain view, and not behind ⋯. */
    async remove(label) {
      const beside = !!H.$(`[data-label="${label}"] .dot-fix [data-dot-remove]`);
      await (beside ? press(`[data-label="${label}"] [data-dot-remove]`) : H.menu('dot:' + label, '[data-dot-remove]'));
      return beside;
    },
    /** The list of the workers is read again now, as a minute later by itself. */
    async crew() { H.ahead(61000); look(); await quiet(); },
    /** A Dot asks to be let in, and the window for it is open. */
    async asking() {
      await press('[data-dot-connect]'); await quiet();
      M.door.requests = [{ id: 'link-a', code: '123456', app: 'ChatGPT', verified: true, to: 'https://chatgpt.example.invalid' }];
      H.tick(2); await until(() => H.$('[data-con-allow]')?.getAttribute('aria-disabled') !== 'true' && H.$('[data-con-allow]'), 'the request');
    },
  });
}

// name: [the tab, what happens, what comes of it, what the PC is like before]
const CASES = {

  // ---------- only what was shown is sent ----------

  'the setup saves what its review shows, and shows first what another window has changed': ['server', async ({ st, M, press, quiet, text, changes }) => {
    await press('#server-move'); await press('#wiz-body .known button');
    await press('#wiz-steps li:last-child button'); await quiet();
    const before = text('#wiz-body .summary');
    st.permission = 'access'; st.roots = [...st.roots, 'D:\\Private']; M.rev++;
    await press('#wiz-next'); await quiet();
    const sent = changes('save').length, after = text('#wiz-body .summary'), said = text('#wiz-msg');
    await press('#wiz-next'); await quiet();
    // The permission starts at ‘Read only’ here, whatever it is on this PC.
    const shows = (text, now, folders) => text.includes(`읽기 전용지금은 ‘${now}’입니다.`) && text.includes(`폴더 ${folders}개`);
    return { before: shows(before, '수정 전 승인', 2), sent, after: shows(after, '전체 액세스', 3), said, then: [changes('save').length, st.permission, st.roots.length] };
  }, { before: true, sent: 0, after: true, said: '그 사이 바뀌어 아무것도 하지 않았습니다. 지금 상태를 보고 다시 하세요.', then: [1, 'read', 3] }],

  'a permission that another window has saved is in force here, too, and the one being chosen waits; it is not saved over one that comes that moment': ['policy', async ({ $, st, M, press, news, quiet, route, text, changes }) => {
    const shown = () => [$('#permission input:checked').value, $('#permission .badge:not(.mode-waits)').closest('.mode-card').dataset.mode, $('#savebar').hidden];
    st.permission = 'full'; M.rev++; await news();
    const followed = shown();
    await press('#permission-develop'); st.permission = 'read'; M.rev++; await news();
    const waits = shown();
    route('save', (b, usual) => { route('save'); st.permission = 'agent'; M.rev++; return usual(); });
    await press('#m-save'); await quiet();
    return { followed, waits, then: [st.permission, ...shown()], tries: changes('save').length, said: text('#m-msg') };
  }, { followed: ['full', 'full', true], waits: ['develop', 'read', false], then: ['agent', 'develop', 'agent', false], tries: 1, said: '다른 창에서 같은 설정을 바꿔 저장하지 않았습니다. 바뀐 내용을 보고 다시 저장하세요.' }],

  'a name of another server is not released': ['automation', async ({ $, press, type, yes, quiet, elsewhere, text, changes }) => {
    $('#keys-release').open = true;
    await type('#keys-label', 'leader'); await press('#keys-label-release'); await elsewhere(); await yes(); await quiet();
    return { sent: changes('label-release'), said: text('#keys-msg') };
  }, { sent: [], said: '그 사이 바뀌어 아무것도 하지 않았습니다. 지금 상태를 보고 다시 하세요.' }],

  'a memo is kept for the server its window was opened for': ['dots', async ({ M, memo, press, type, quiet, elsewhere, text, changes }) => {
    await memo('dot2'); await type('#dot-memo-text', 'work A');
    M.memos = {}; await elsewhere();
    await press('#dot-memo button[type="submit"]'); await quiet();
    return { sent: changes('dot-memo'), memos: M.memos, said: text('#dot-memo [role="alert"]') };
  }, { sent: [], memos: {}, said: '그 사이 바뀌어 아무것도 하지 않았습니다. 지금 상태를 보고 다시 하세요.' }],

  'a worker of another server is not ended': ['dots', async ({ M, end, yes, quiet, elsewhere, changes }) => {
    await end(2); M.workers = []; await elsewhere(); await yes(); await quiet();
    return changes('dot-worker-retire');
  }, []],

  'a key of another server is not revoked': ['automation', async ({ press, yes, quiet, elsewhere, changes }) => {
    await press('[data-key-revoke="keyaaaa1"]'); await elsewhere(); await yes(); await quiet();
    return changes('key-revoke');
  }, []],

  'whoever ends a lead is asked again when more end with it by then': ['dots', async ({ M, end, press, asks, quiet, crew, delay, go, changes }) => {
    // The list with the news is under way while the question is read.
    delay('dot-workers'); M.workers[0].ends = { workers: 2, busy: 1, mark: 'two' }; await crew();
    await end(1); const first = await asks(); await go();
    await press('#dw-retire-force'); await press('#dw-retire-ok'); await quiet();
    const again = await asks(), sent = changes('dot-worker-retire').length;
    await press('#dw-retire-force'); await press('#dw-retire-ok'); await quiet();
    return { first: /함께 끝나는 작업자: 1명 \(일하는 중 0명\)/.test(first), sent, again: /^이 작업자를 끝낼까요\?그 사이 바뀌었습니다. 다시 확인하세요./.test(again) && /함께 끝나는 작업자: 2명 \(일하는 중 1명\)/.test(again),
      then: changes('dot-worker-retire'), left: M.workers[0].state };
  }, { first: true, sent: 0, again: true, then: [{ origin: HERE, worker: id(1), expectedState: 'busy', expectedOpId: 'op-1', expectedEnds: 'two', force: true }], left: 'retired' },
  M => { Object.assign(M.workers[0], { attention: null, attentionMessageId: null, ends: { workers: 1, busy: 0, mark: 'one' } }); }],

  'as many others end with a lead by then: it is asked again, too': ['dots', async ({ M, end, press, asks, quiet, changes }) => {
    await end(1); await asks();
    M.workers[0].ends.mark = 'others';
    await press('#dw-retire-force'); await press('#dw-retire-ok'); await quiet();
    // The page did not know. The server ends nobody, and the page asks with what is there now.
    const again = await asks(), left = M.workers[0].state;
    await press('#dw-retire-force'); await press('#dw-retire-ok'); await quiet();
    return { again: /그 사이 바뀌었습니다/.test(again), left, sent: changes('dot-worker-retire').map(b => b.expectedEnds), then: M.workers[0].state };
  }, { again: true, left: 'busy', sent: ['some', 'others'], then: 'retired' }, M => { Object.assign(M.workers[0], { ends: { workers: 2, busy: 1, mark: 'some' } }); }],

  'a Dot is turned off with as many workers as were named': ['dots', async ({ M, press, asks, yes, quiet, crew, delay, go, changes }) => {
    delay('dot-workers'); M.workers[1].state = 'busy'; await crew();
    await press('[data-role-switch="dot1"]'); const first = await asks(); await go(); await yes(); await quiet();
    const again = await asks(), sent = changes('dot-role').length;
    await yes(); await quiet();
    return { first: /작업 중 1명/.test(first), sent, again: /그 사이 바뀌었습니다/.test(again) && /작업 중 2명/.test(again), then: changes('dot-role').length, role: M.dots[0].role };
  }, { first: true, sent: 0, again: true, then: 1, role: 'off' }],

  'workers that came while the question was open are read before a Dot is turned off': ['dots', async ({ M, press, asks, yes, quiet, changes, id }) => {
    await press('[data-role-switch="dot1"]'); await asks();
    M.workers.push({ ...M.workers[1], id: id(8), alias: 'late' });
    await yes(); await quiet();
    const again = await asks(), sent = changes('dot-role').length;
    await press('#confirm-cancel'); await quiet();
    return { again: /작업자 5명/.test(again), sent, then: changes('dot-role').length, role: M.dots[0].role };
  }, { again: true, sent: 0, then: 0, role: 'workers' }],

  'a Dot is not turned off over an old list when the workers cannot be read again': ['dots', async ({ M, press, asks, yes, quiet, fail, changes }) => {
    M.workers.length = 0; await press('#dots-panel [data-dot-key="refresh"]'); await quiet();
    await press('[data-role-switch="dot1"]'); const first = await asks();
    fail('dot-workers'); await yes(); await quiet();
    const again = await asks(), sent = changes('dot-role').length;
    await press('#confirm-cancel'); await quiet();
    return { first: /작업자가 있으면/.test(first), again: /작업자가 있으면 모두 지워지고/.test(again), sent, role: M.dots[0].role };
  }, { first: false, again: true, sent: 0, role: 'workers' }],

  'Madang is not stopped over more tasks than were named': ['server', async ({ st, press, asks, yes, quiet, route, changes, text }) => {
    await press('#host-stop'); const first = await asks();
    st.active = 2; await yes(); await quiet();
    const again = await asks(), sent = changes('host').length;
    // One more starts in the moment it is sent: the Host refuses, and it is asked again.
    route('host', (b, usual) => { route('host'); st.active = 3; return usual(); });
    await yes(); await quiet();
    const third = await asks(); await yes(); await quiet();
    return { first: /작업 1개/.test(first), sent, again: /그 사이 바뀌었습니다.*작업 2개/.test(again), third: /작업 3개/.test(third), then: changes('host').at(-1), halted: !!text('#halted-title') };
  }, { first: true, sent: 0, again: true, third: true, then: { action: 'stop', active: 3, busy: false }, halted: true }, M => { M.status.active = 1; }],

  'what another settings tab is doing is named before Madang is stopped over it': ['server', async ({ M, press, asks, yes, quiet, changes, text }) => {
    await press('#host-stop'); const first = await asks(); M.busy = true; await yes(); await quiet();
    const again = await asks(); await yes(); await quiet();
    return { first: /다른 설정 탭/.test(first), again: /다른 설정 탭에서 진행 중인 작업도 취소됩니다/.test(again), sent: changes('host').map(b => b.busy), halted: !!text('#halted-title') };
  }, { first: false, again: true, sent: [false, true], halted: true }],

  'while a Dot is being let in its name stands still, and its memo goes with it': ['dots', async ({ M, asking, $, press, type, quiet, delay, go, turn, changes }) => {
    await asking(); await type('#con-memo', 'for dot3');
    delay('security'); await press('[data-con-allow]'); await turn(20);
    const still = !!$('#con-name').closest('[inert]');
    await go(); await quiet();
    return { still, sent: changes('security').filter(b => b.action === 'approve').map(b => b.dot), memos: M.memos };
  }, { still: true, sent: ['dot3'], memos: { dot1: 'work account', dot3: 'for dot3' } }],

  'a memo written for a new Dot does not go over one from another window': ['dots', async ({ M, asking, press, type, quiet, news, changes, text }) => {
    await asking(); await type('#con-memo', 'mine');
    M.memos.dot3 = 'theirs'; await news();
    await press('[data-con-allow]'); await quiet();
    return { was: changes('dot-memo')[0].was, memo: M.memos.dot3, said: text('#dot-connect [data-con-note]') };
  }, { was: '', memo: 'theirs', said: '메모: 다른 창이 먼저 바꾸었습니다. 지금 메모: “theirs”' }],

  // ---------- deleting a Dot ----------

  'a Dot can be deleted in whatever state it is, and its name is free again at once': ['dots', async ({ $, remove, asks, yes, quiet, changes, asking }) => {
    const out = {};
    for (const label of ['dot1', 'dot2', 'dot3', 'dot4', 'dot5']) {
      const beside = await remove(label), said = await asks();
      await yes(); await quiet();
      out[label] = [beside ? 'beside' : 'menu', ['더 이상 이 서버에 들어오지 못합니다', '끝나지 않은 로그인을 취소합니다', '이미 끊긴 연결입니다'].filter(t => said.includes(t)).join(), !$(`[data-label="${label}"]`)];
    }
    await asking();
    return { out, sent: changes('dot-disconnect').map(b => b.label).join(), free: [...$('#con-name').options].map(o => o.value).join() };
  }, { out: { dot1: ['menu', '더 이상 이 서버에 들어오지 못합니다', true], dot2: ['beside', '더 이상 이 서버에 들어오지 못합니다', true], dot3: ['beside', '끝나지 않은 로그인을 취소합니다', true],
    dot4: ['beside', '이미 끊긴 연결입니다', true], dot5: ['beside', '더 이상 이 서버에 들어오지 못합니다', true] }, sent: 'dot1,dot2,dot3,dot4,dot5', free: 'dot1,dot2,dot3,dot4,dot5' },
  M => {
    const row = (label, connections, subscriptions, pending, role) => ({ label, connections, subscriptions, pending, role, roleRevision: label.at(-1).repeat(64), dotLook: 'new' });
    M.dots = [row('dot1', 1, 1, 0, 'workers'), row('dot2', 1, 0, 0, 'workers'), row('dot3', 0, 0, 1), row('dot4', 0, 0, 0), row('dot5', 2, 1, 0), row('dot6', 1, 1, 0, 'workers')];
  }],

  'a Dot is deleted while the server is locked': ['dots', async ({ $, M, text, remove, asks, yes, quiet }) => {
    const word = text('[data-label="dot1"] .dot-word'), beside = await remove('dot1'), said = await asks();
    await yes(); await quiet();
    return { word, beside, connected: said.includes('더 이상 이 서버에 들어오지 못합니다'), gone: !$('[data-label="dot1"]'), left: M.dots.map(d => d.label) };
  }, { word: '잠김', beside: true, connected: true, gone: true, left: ['dot2'] }, M => { M.sec.locked = true; }],

  'the workers of a Dot that was deleted show as ended, also when nothing can be read any more': ['dots', async ({ $, remove, asks, yes, quiet, fail, text, id }) => {
    await remove('dot1'); await asks(); fail('dot-workers'); fail('dot-status'); await yes(); await quiet(); await asks(); await yes(); await quiet();
    $('[data-dw-fold="gone:"]').click();
    return { card: !!$('[data-label="dot1"]'), worker: $(`[data-dw-id="${id(1)}"]`)?.dataset.dwState, said: text('#dot-msg') };
  }, { card: false, worker: 'retired', said: 'dot1 연결을 삭제했습니다. 이 이름을 다시 쓰려면 ‘새 연결’을 누르세요. 목록은 갱신하지 못했습니다.' },],

  'the memo of a Dot goes with it, as the question says': ['dots', async ({ M, remove, asks, yes, quiet, changes, text }) => {
    await remove('dot1'); const said = await asks(); await yes(); await quiet();
    await remove('dot2'); const none = await asks(); await yes(); await quiet();
    return { said: said.includes('메모: work account') && said.includes('메모도 함께 지워집니다.'), none: none.includes('메모'), sent: changes('dot-memo'), memos: M.memos };
  }, { said: true, none: false, sent: [{ origin: HERE, label: 'dot1', memo: '', was: 'work account' }], memos: {} }],

  'a deletion that was refused keeps the memo': ['dots', async ({ $, M, remove, asks, yes, quiet, fail, changes, text }) => {
    await remove('dot1'); await asks(); fail('dot-disconnect', 'Dot 연결을 삭제하지 못했습니다. 상태를 새로 고친 뒤 다시 시도하세요.'); await yes(); await quiet();
    return { card: !!$('[data-label="dot1"]'), said: text('#dot-msg'), sent: changes('dot-memo'), memos: M.memos };
  }, { card: true, said: 'Dot 연결을 삭제하지 못했습니다. 상태를 새로 고친 뒤 다시 시도하세요.', sent: [], memos: { dot1: 'work account' } }],

  'a deletion without an answer keeps the memo until it is known that the Dot is gone': ['dots', async ({ $, M, remove, asks, yes, quiet, lose, fail, route, press, changes, text }) => {
    await remove('dot1'); await asks(); lose('dot-disconnect'); fail('dot-status'); await yes(); await quiet();
    const said = text('#dot-msg'), kept = { ...M.memos }, sent = changes('dot-memo').length;
    route('dot-status'); await press('[data-dot-refresh]'); await quiet();
    return { said: said.startsWith('처리됐는지 확인하지 못했습니다. '), kept, sent, times: changes('dot-disconnect').length, card: !!$('[data-label="dot1"]'), then: M.memos };
  }, { said: true, kept: { dot1: 'work account' }, sent: 0, times: 1, card: false, then: {} }],

  'the memo stays when the name was connected again before it was known that the Dot is gone': ['dots', async ({ $, M, remove, asks, yes, quiet, lose, fail, route, press, changes }) => {
    await remove('dot1'); await asks(); lose('dot-disconnect'); fail('dot-status'); await yes(); await quiet();
    M.dots.push({ label: 'dot1', connections: 1, subscriptions: 1, pending: 0, role: 'workers', roleRevision: 'f'.repeat(64), dotLook: 'new' });
    route('dot-status'); await press('[data-dot-refresh]'); await quiet();
    return { card: !!$('[data-label="dot1"]'), sent: changes('dot-memo').length, memos: M.memos };
  }, { card: true, sent: 0, memos: { dot1: 'work account' } }],

  'a memo that another window has written meanwhile stays, and so does one that cannot be removed': ['dots', async ({ M, remove, asks, yes, quiet, delay, go, fail, until, changes, text }) => {
    await remove('dot1'); await asks(); delay('dot-disconnect'); await yes(); await until(() => changes('dot-disconnect').length);
    M.memos.dot1 = 'theirs'; await go(); await quiet();
    const first = [M.memos.dot1, text('#dot-msg')];
    await remove('dot2'); await asks(); fail('dot-memo'); await yes(); await quiet();
    return { first, second: [M.memos.dot2, text('#dot-msg')] };
  }, { first: ['theirs', 'dot1 연결을 삭제했습니다. 이 이름을 다시 쓰려면 ‘새 연결’을 누르세요. 메모는 남아 있습니다.'],
    second: ['home', 'dot2 연결을 삭제했습니다. 이 이름을 다시 쓰려면 ‘새 연결’을 누르세요. 메모는 남아 있습니다.'] }, M => { M.memos.dot2 = 'home'; }],

  'all Dots disconnected at once, or one that ChatGPT has ended, keep their memos': ['security', async ({ $, M, press, yes, quiet, changes, show, news }) => {
    show('dots'); await quiet(); M.dots.shift(); M.workers = []; await news();
    const gone = !$('[data-label="dot1"]');
    show('security'); await quiet(); await press('#sec-revoke-all'); await yes(); await quiet();
    show('dots'); await quiet();
    return { gone, cards: document.querySelectorAll('[data-label]').length, sent: changes('dot-memo').length, memos: M.memos };
  }, { gone: true, cards: 0, sent: 0, memos: { dot1: 'work account' } }],

  // ---------- a list with something in it that this version does not know ----------

  'workers of a model that this version does not know are listed like the others': ['dots', async ({ $, press, text, id }) => {
    const rows = [1, 2, 3, 4].map(n => !!$(`[data-dw-id="${id(n)}"]`));
    await press(`[data-dw-open="${id(1)}"]`);
    $('[data-dw-fold="gone:dot1"]').click();
    return { rows, model: text(`[data-dw-more="${id(1)}"] [data-dw-model]`), effort: text(`[data-dw-more="${id(1)}"] [data-dw-effort] dd`), past: !!$(`[data-dw-id="${id(6)}"]`), err: $('#dot-status').dataset.tone ?? null };
  }, { rows: [true, true, true, true], model: 'gpt-7-new · 요청한 값(실제는 미확인)', effort: 'newest (미확인)', past: true, err: null },
  M => { for (const n of [0, 5]) Object.assign(M.workers[n], { model: { requested: 'gpt-7-new' }, effort: { requested: 'newest' } }); }],
};

const began = Date.now(), only = process.argv[2] || '', jobs = Object.entries(CASES).filter(([name]) => name.includes(only)), problems = [];
assert.ok(jobs.length, 'no case is called ' + only);
const count = jobs.length, { inside, close } = await openPages(inPage);
try {
  await Promise.all([0, 1].map(async () => {
    for (let job; job = jobs.shift();) {
      const [name, [tab, run, expected, prepare]] = job, model = PC();
      prepare?.(model);
      try {
        const got = await inside('ko', tab, model, `(${run})(window.__h)`);
        assert.deepEqual(got, expected);
      } catch (e) { problems.push(`${name}\n    ${e.message.replaceAll('\n', '\n    ')}`); }
    }
  }));
} finally { await close(); }
for (const p of problems) console.log('✖', p);
assert.equal(problems.length, 0, 'see the lines above');
console.log(`PASS ${count} changes while something else happens (${Math.round((Date.now() - began) / 1000)} s)`);
