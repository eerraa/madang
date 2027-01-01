// A Dot's ‘Use this Dot’ switch in the work console's recipient picker (src/console/app.js.txt): static
// checks, then an opt-in headless browser run against the real console page. The same stub also drives the
// 0.5 information-architecture changes: the cross-room inbox, #/room/<job> addresses, the participants panel,
// an always-reachable (even empty) permissions panel, in-app confirmation, task and history links, disabling a
// connected PC from Console settings and keeping an unsent draft across a language switch.
//   node test/console-dot-role-browser.mjs
// The browser part needs Edge or Chrome and is skipped without one. Everything is disposable: a loopback
// stub of the /console/api contract written here, serving the shipped console files unchanged, and a fresh
// temporary browser profile. No Madang server, PC, Dot or account is used, and nothing leaves loopback.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { findBrowser, launchBrowser, openPage, overflowReport } from './console-browser.mjs';
import { read } from './console-source.mjs';

const app = read('app.js.txt');

// ---------- static checks ----------

// The console reads a Dot's switch but has no way to change it: no request names a role.
const code = app.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
assert.doesNotMatch(code, /request\([^)]*role/i, 'the console never sends a role');
assert.doesNotMatch(code, /dot-role|roleRevision/, 'the console never asks for a role change');
// Retired: cloud review, the optional Dot team and its follow-ups.
assert.doesNotMatch(code, /cloudPair|canCloudPair|cloud-pair|teamState|team-note|followUp|launchId/, 'no cloud review or Dot team code');
assert.doesNotMatch(read('index.html.txt') + read('app.css.txt') + read('sessions.css.txt'), /cloud-pair|team-note|task-team|target-pair/);
// The way out names the real place on the owner's PC, in both languages, from one shared copy (errors.js).
const errors = read('errors.js.txt');
assert.ok(errors.includes("dot: place('이 PC 설정 → Dot', 'This PC settings → Dot')"));
assert.ok(errors.includes("dotSwitch: place('Dot 사용', 'Use this Dot')"));
assert.ok(app.includes("place('dot', '이 PC 설정 → Dot', 'This PC settings → Dot')"));
// The retired pointer is gone everywhere in the console.
for (const name of ['app.js.txt', 'errors.js.txt', 'navigation.js.txt', 'permissions.js.txt'])
  assert.doesNotMatch(read(name), /개요 → Dot 연결|Overview → Dot connections/, name);
// Errors that send the owner to the PC say where: the switch to Dot, the lead key to Automation and keys.
for (const code of ['dot_role_incompatible'])
  assert.match(errors.split('\n').find(l => l.includes("['" + code + "'")) + errors.split("['" + code + "'")[1].split('\n')[1], /이 PC 설정 → Dot[\s\S]*This PC settings → Dot/, code);
assert.match(errors, /worker_lease_required[^\]]*자동화와 키 → 로컬 리드 키[^\]]*Automation and keys → Local lead keys/);
// No seed is left in the console: no seed error codes, fields or wording.
for (const name of ['app.js.txt', 'errors.js.txt', 'history.js.txt', 'navigation.js.txt'])
  assert.doesNotMatch(read(name), /씨앗|seed_|seedPath|seedClaim|inheritedFrom|Seed’s claim/, name);
console.log('ok static checks');

// ---------- browser ----------

const executable = findBrowser();
if (!executable) { console.log('SKIP browser part: CONSOLE_BROWSER names no browser'); process.exit(0); }

const JOB = 'console/roles';
const dot = (id, role, extra = {}) => ({
  id, kind: 'dot', providerId: null, host: 'Dot', online: true, disabled: false,
  ...(role !== undefined && { role }), ...extra
});
// Both switch positions the server may report, an off Dot that is still marked usable,
// an unknown role and a Dot worker the picker never lists.
const TARGETS = () => [
  dot('dOn', 'workers'),
  dot('dOn2', 'workers'),
  dot('dOff', 'off', { disabled: true, online: false }),
  dot('dOffStale', 'off'),
  dot('dFuture', 'someday'),
  dot('dw' + '0a'.repeat(12), 'workers'),
  { id: 'coder', kind: 'pc', providerId: null, host: 'codex', online: true, disabled: false }
];
const state = { posts: [], targets: TARGETS(), revision: 1, messages: [], extraRooms: [], msgs2: [], rev2: 1, hosts: null, disabled: [], hostReads: [] };
const JOB2 = 'console/inbox';
const CODER = { id: 'coder', kind: 'pc', providerId: 'codex', host: 'codex', online: true, disabled: false };
const WORKER = 'dw' + '1e'.repeat(12);
const IDLE_PC = { id: 'idle-pc', kind: 'pc', providerId: null, host: 'claude', online: true, disabled: false };
// A room with no approvals, more than 200 messages, an unconfirmed task, one waiting for approval, an open question and a
// result to accept.
const snapshot2 = () => ({
  job: JOB2, revision: state.rev2, targets: [CODER, IDLE_PC, dot('dOn', 'workers'), dot('dEngaged', 'off'), dot('dot7', 'off', { online: false, disabled: true })],
  messages: state.msgs2, more: true, oldest: state.msgs2[0].id, permission: 'develop', approvals: [],
  participants: {
    // dOn took part earlier (server-side); dEngaged appears only in a message below; IDLE_PC and dot7 never took part.
    engagedIds: ['dOn'],
    dotWorkers: [{ id: WORKER, alias: 'scout', dot: 'dOn', path: '/root/w_scout', effort: { requested: 'high' },
      model: { requested: 'gpt-6.2-astra' }, state: 'busy', attention: 'question',
      attentionMessageId: 'q2', lastContactAt: Date.now() - 120000 }],
    agents: [{ id: 'k1', label: 'lead-cli', lastUsedAt: Date.now() - 60000 }]
  }
});
// A room where only a Dot worker took part: its task, the dispatch bell to the Dot and the Dot's ACK/DONE replies
// to that bell. The replies are control traffic, so the Dot itself is not a participant.
const JOB3 = 'console/dispatch';
const WORKER3 = 'dw' + '3f'.repeat(12);
const snapshot3 = () => ({
  job: JOB3, revision: 1, targets: [dot('dOn', 'workers'), CODER], permission: 'full', approvals: [],
  messages: [
    m('t9', 'INSTRUCTION', 'pc', WORKER3, 'Collect the logs.', { state: 'started' }),
    m('c9', 'INSTRUCTION', 'pc', 'dOn', 'Madang worker: your instruction is t9.', { dotControl: true, state: 'done' }),
    m('k9', 'ACK', 'dOn', 'pc', 'Dispatched.', { replyTo: 'c9' }),
    m('d9', 'DONE', 'dOn', 'pc', 'Dispatch done.', { replyTo: 'c9' })
  ],
  participants: {
    engagedIds: [],
    dotWorkers: [{ id: WORKER3, alias: 'runner', dot: 'dOn', path: '/root/high_2', effort: { requested: null },
      model: { requested: null }, state: 'busy', attention: null, attentionMessageId: null, lastContactAt: Date.now() - 60000 }],
    agents: []
  }
});
const snapshot = () => ({
  job: JOB, revision: state.revision, targets: state.targets, messages: state.messages,
  permission: 'full', approvals: []
});

// Dot worker tasks as the server projects them (src/console.ts): each worker INSTRUCTION carries the worker's
// task state, and the dispatch bell to the Dot is marked dotControl. A QUESTION and a BLOCKED wait for the owner.
const WQ = 'dw' + '0b'.repeat(12), WB = 'dw' + '0c'.repeat(12), WR = 'dw' + '0d'.repeat(12);
let seq = 0;
const at = () => Date.UTC(2026, 11, 19, 9, 0, 0) + ++seq * 60000;
const m = (id, kind, from, to, body, extra = {}) => ({ id, kind, from, to, body, at: at(), replyTo: null, state: '', actions: [], ...extra });
const control = (id, task) => m(id, 'INSTRUCTION', 'pc', 'dOn', 'Madang worker: your instruction is ' + task + '.', { dotControl: true, state: 'done' });
const IA_ROOM = () => {
  const list = [];
  for (let i = 0; i < 200; i++) list.push(m('n' + i, 'NOTE', 'pc', 'room', 'Old note ' + i));
  list.push(m('u1', 'INSTRUCTION', 'pc', 'coder', 'Run the checks.', { state: 'uncertain', actions: ['withdraw'] }));
  list.push(m('u2', 'INSTRUCTION', 'pc', 'coder', 'Run them again.', { state: 'queued' }));
  list.push(m('u3', 'INSTRUCTION', 'pc', 'coder', 'Tidy the docs.', { state: 'blocked', actions: ['replace', 'withdraw'] }));
  list.push(m('b3', 'BLOCKED', 'coder', 'pc', 'The program exited with code 23.', { replyTo: 'u3' }));
  list.push(m('w1', 'INSTRUCTION', 'pc', 'coder', 'Deploy the site.', { state: 'awaiting' }));
  list.push(m('i2', 'INSTRUCTION', 'pc', 'coder', 'Pick a branch.', { state: 'question' }));
  list.push(m('q2', 'QUESTION', 'coder', 'pc', 'Which branch?', { replyTo: 'i2', actions: ['answer'] }));
  list.push(m('a1', 'INSTRUCTION', 'pc', 'coder', 'Write the summary.', { state: 'done' }));
  list.push(m('r1', 'DONE', 'coder', 'pc', 'Summary written.', { replyTo: 'a1', actions: ['accept'] }));
  list.push(m('e1', 'NOTE', 'dEngaged', 'room', 'Notes from the off Dot.'));
  // A dispatch bell (dotControl) never counts as taking part.
  list.push(m('k1', 'INSTRUCTION', 'pc', 'idle-pc', 'Madang worker: bell.', { dotControl: true, state: 'done' }));
  return list;
};
const WORKER_ROOM = () => [
  m('t1', 'INSTRUCTION', 'pc', WQ, 'Review the API.', { state: 'question' }), control('c1', 't1'),
  m('q1', 'QUESTION', WQ, 'pc', 'Which version?', { replyTo: 't1', actions: ['answer'] }),
  m('t2', 'INSTRUCTION', 'pc', WB, 'Fix the build.', { state: 'blocked' }), control('c2', 't2'),
  m('b2', 'BLOCKED', WB, 'pc', 'Need the token scope.', { replyTo: 't2', actions: ['answer'] }),
  m('t3', 'INSTRUCTION', 'pc', WR, 'Write the notes.', { state: 'started' }), control('c3', 't3'),
];
// The server's answer: the owner's ANSWER, the question closed, a new dispatch bell and the task back to sent.
function answered(body) {
  const ask = state.messages.find(x => x.id === body.relatedId);
  if (!ask) return;
  ask.actions = [];
  const task = state.messages.find(x => x.id === ask.replyTo);
  task.state = 'sent';
  state.messages.push(m('a-' + ask.id, 'ANSWER', 'pc', ask.from, body.body, { replyTo: ask.id }), control('c-' + ask.id, task.id));
}

function api(url, body) {
  const path = url.pathname.slice('/console/api/'.length);
  if (path === 'session') return [200, { csrf: 'csrf-token', trustEnabled: false }];
  if (path === 'rooms') return [200, { rooms: [{ job: JOB, questions: [] }, ...state.extraRooms] }];
  if (path === 'room' && url.searchParams.get('job') === JOB) return [200, snapshot()];
  if (path === 'room' && url.searchParams.get('job') === JOB2 && state.extraRooms.length) return [200, snapshot2()];
  if (path === 'room' && url.searchParams.get('job') === JOB3 && state.extraRooms.length) return [200, snapshot3()];
  if (path === 'hosts') state.hostReads.push(state.disabled.length);
  if (path === 'hosts' && state.hosts) return [200, { ok: true, hosts: state.hosts }];
  if (path === 'host-disable' && body) {
    state.disabled.push(body);
    state.hosts = (state.hosts || []).filter(h => h.hostId !== body.hostId);
    return [200, { ok: true, hostId: body.hostId, disabled: true }];
  }
  if (path === 'actions' && body) {
    state.posts.push(body);
    if (body.job === JOB2) {
      const r = state.msgs2.find(x => x.id === body.relatedId);
      if (body.op === 'accept' && r) Object.assign(r, { actions: [], state: 'accepted' });
      state.rev2++;
      return [200, { ok: true, receipt: { sent: [] } }];
    }
    if (body.op === 'answer') answered(body);
    state.revision++;
    return [200, { ok: true, receipt: { sent: [] } }];
  }
  return [404, { error: 'not_found' }];
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, data) => { res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(data); };
  if (url.pathname === '/console' || url.pathname === '/console/') return send(200, 'text/html', read('index.html.txt'));
  const asset = /^\/console\/([a-z-]+)\.(js|css)$/.exec(url.pathname);
  if (asset) return send(200, asset[2] === 'js' ? 'text/javascript' : 'text/css', read(asset[1] + '.' + asset[2] + '.txt'));
  if (url.pathname.startsWith('/console/api/')) {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const [status, data] = api(url, raw ? JSON.parse(raw) : null);
      send(status, 'application/json', JSON.stringify(data));
    });
    return;
  }
  send(404, 'text/plain', 'not found');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;

// The recipient row of one target: its name line and its fact chips.
const rowOf = id => {
  const input = [...document.querySelectorAll('#targets input[type=checkbox]')].find(i => i.value === id);
  const row = input?.closest('.target-row');
  if (!row) return null;
  return {
    hidden: row.hidden || !!row.closest('[hidden]'), unavailable: input.dataset.unavailable === 'true', disabled: input.disabled,
    name: row.querySelector('.target-name').textContent,
    facts: [...row.querySelectorAll('.target-facts li')].map(li => ({ text: li.textContent, tone: li.dataset.tone, title: li.title }))
  };
};
const problem = () => document.getElementById('compose-problem').textContent;
// Dialogs slide in; a click aimed mid-animation can miss its button. Wait for finite animations.
const settled = () => Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))).then(() => true);
const submitOff = () => document.getElementById('submit').disabled;

const hashOf = job => '#/room/' + encodeURIComponent(job);
const inPermissions = () => { const s = document.getElementById('permissions'); return !!s && !s.hidden && s.contains(document.activeElement); };

// Dispatch ACK/DONE replies from the Dot never make the Dot a participant; the worker it carried is one.
async function dispatchParticipants(p, L) {
  state.extraRooms = [{ job: JOB3, questions: [] }];
  await p.click('#refresh');
  await p.waitFor(j => [...document.getElementById('rooms').options].some(o => o.value === j), JOB3, { what: 'dispatch room listed' });
  await p.evaluate(h => { location.hash = h; }, hashOf(JOB3));
  await p.waitFor(j => document.getElementById('rooms').value === j && !document.getElementById('participants').hidden
    && document.querySelectorAll('#participants .pt-row').length > 0, JOB3, { what: 'dispatch room participants' });
  const pt = await p.evaluate(() => ({
    groups: [...document.querySelectorAll('#participants .pt-group h3')].map(h => h.textContent),
    names: [...document.querySelectorAll('#participants .pt-row .pt-name')].map(n => n.textContent)
  }));
  assert.deepEqual(pt.groups, [L('Dot 작업자 · dOn · 1', 'Dot workers · dOn · 1')], 'only the worker group, with its Dot: ' + JSON.stringify(pt));
  assert.ok(pt.names.includes('runner'), 'the worker is a participant: ' + pt.names);
  // A worker without a requested model or effort: the model unverified, no effort chip. That it is a worker of this Dot stands above it.
  const runner = await p.evaluate(() => [...[...document.querySelectorAll('#participants .pt-row')].find(r => r.querySelector('.pt-name').textContent === 'runner')
    .querySelectorAll('.pt-chip')].map(c => [c.textContent, c.dataset.tone || '']));
  assert.ok(!runner.some(([x]) => x === L('Dot 작업자', 'Dot worker') || x === 'dOn'), JSON.stringify(runner));
  assert.ok(runner.some(([x, tone]) => x === L('모델 미확인', 'Model not verified') && tone === 'unknown'), JSON.stringify(runner));
  assert.ok(!runner.some(([x]) => /요청 추론|Requested effort/.test(x)), 'no effort chip without a requested effort');
  assert.ok(!pt.names.some(n => n === 'dOn' || n.startsWith('dOn')), 'the Dot is not a participant from its dispatch replies: ' + pt.names);
  state.extraRooms = [];
  await p.evaluate(h => { location.hash = h; }, hashOf(JOB));
  await p.waitFor(j => document.getElementById('rooms').value === j, JOB, { what: 'back to the first room' });
}

async function informationArchitecture(p, L, en) {
  // ----- Inbox: all four kinds from every open room; a server without the new counts reports none. -----
  state.extraRooms = [{ job: JOB2, questions: [{ id: 'q2', from: 'coder', body: 'Which branch?' }], pendingApprovals: 2, pendingAccepts: 1, uncertainTasks: 1 }];
  state.msgs2 = IA_ROOM();
  await p.click('#refresh');
  await p.waitFor(() => !document.getElementById('inbox').hidden && document.querySelectorAll('#inbox-rooms li').length === 1, null, { what: 'inbox' });
  const inbox = await p.evaluate(j => ({
    count: document.getElementById('inbox-count').textContent, label: document.getElementById('inbox-toggle').getAttribute('aria-label'),
    chips: [...document.querySelectorAll('#inbox-rooms .inbox-chip')].map(b => b.dataset.kind + ':' + b.textContent),
    option: [...document.getElementById('rooms').options].find(o => o.value === j).textContent, hash: location.hash
  }), JOB2);
  assert.equal(inbox.count, '5');
  assert.match(inbox.label, /5/);
  assert.deepEqual(inbox.chips, ['questions:' + L('질문 1', 'Questions 1'), 'approvals:' + L('승인 대기 2', 'Approvals 2'),
    'accepts:' + L('수락 대기 1', 'To accept 1'), 'uncertain:' + L('확인 필요 1', 'Unconfirmed 1')]);
  assert.ok(inbox.option.includes(L('승인 2', 'approvals 2')), inbox.option);
  assert.equal(inbox.hash, hashOf(JOB), 'the open room is in the address');

  // ----- One click: the approvals chip opens that room at the PC's permission, which shows with nothing to approve too. -----
  await p.click('#inbox-rooms .inbox-chip[data-kind="approvals"]');
  await p.waitFor(([j, h]) => document.getElementById('rooms').value === j && location.hash === h, [JOB2, hashOf(JOB2)], { what: 'inbox jump' });
  await p.waitFor(inPermissions, null, { what: 'permissions panel focused' });
  assert.deepEqual(await p.evaluate(() => [document.querySelector('#perm-title').textContent, document.querySelector('#permissions .perm-name').textContent, document.querySelector('#approvals').hidden]),
    [L('권한과 승인', 'Permissions and approvals'), L('중요 작업만 승인', 'Approve key actions only'), true]);
  // Console settings reach the same panel; no ‘open a room first’.
  await p.evaluate(() => document.activeElement.blur());
  await p.click('#nav-open');
  await p.click(await p.button('#nav-settings', L('권한과 승인', 'Permissions and approvals')));
  await p.waitFor(() => !document.getElementById('nav-settings').open, null, { what: 'settings closed' });
  await p.waitFor(inPermissions, null, { what: 'permissions from settings' });

  // ----- Participants: recipients, Dot workers (claims, never green) and room agents, on every access level. -----
  await p.waitFor(() => !document.getElementById('participants').hidden, null, { what: 'participants' });
  // A poll can move the summary under the pointer; click until the panel is really open.
  for (let i = 0; i < 3 && !(await p.evaluate(() => document.getElementById('participants').open)); i++) {
    await p.click('#participants > summary');
    await p.waitFor(() => document.getElementById('participants').open, null, { what: 'participants open', timeout: 2000 }).catch(() => {});
  }
  assert.equal(await p.evaluate(() => document.getElementById('participants').open), true, 'participants open');
  const pt = await p.evaluate(() => {
    const rows = [...document.querySelectorAll('#participants .pt-row')];
    const chipsOf = name => [...(rows.find(r => r.querySelector('.pt-name').textContent === name)?.querySelectorAll('.pt-chip') || [])]
      .map(c => ({ text: c.textContent, tone: c.dataset.tone || '', title: c.title, color: getComputedStyle(c).color }));
    return { groups: [...document.querySelectorAll('#participants .pt-group h3')].map(h => h.textContent),
      worker: chipsOf('scout'), agent: chipsOf('lead-cli'), ok: getComputedStyle(document.documentElement).getPropertyValue('--ok').trim(),
      names: rows.map(r => r.querySelector('.pt-name').textContent), count: document.getElementById('participants-count').textContent };
  });
  // Only who took part: coder (messages), dOn (engagedIds) and dEngaged (a message); never idle-pc or the unused dot7.
  assert.deepEqual(pt.groups, [L('PC 에이전트와 Dot · 3', 'PC agents and Dots · 3'), L('Dot 작업자 · dOn · 1', 'Dot workers · dOn · 1'), L('에이전트 · 1', 'Agents · 1')]);
  for (const id of ['idle-pc', 'dot7']) assert.ok(!pt.names.some(n => n === id || n.includes(id)), id + ' is not a participant: ' + pt.names);
  assert.match(pt.count, en ? /^5 · \d+ online/ : /^5명 · 온라인 \d+/);
  assert.ok(!pt.worker.some(c => c.text.includes('/root/')), 'the made-up path of a new worker is no name: ' + JSON.stringify(pt.worker));
  assert.ok(pt.worker.some(c => c.text === L('요청 추론 high', 'Requested effort high') && c.tone === 'claim'));
  const model = pt.worker.find(c => c.tone === 'unknown');
  assert.equal(model.text, L('gpt-6.2-astra · 요청한 값(실제는 미확인)', 'gpt-6.2-astra · requested (not verified)'), 'only the requested model, marked UNVERIFIED');
  assert.ok(pt.worker.every(c => !['on', 'ok'].includes(c.tone)), 'nothing a Dot reports is green');
  assert.ok(pt.agent.some(c => c.text.startsWith(L('마지막 사용', 'Last used'))));

  // ----- Until the owner stops what may have run, the PC starts nothing else of that agent. Both cards say so, and what to press. -----
  const step = id => p.evaluate(id => document.querySelector('#tasks > [data-key="' + id + '"] .task-next').textContent, id);
  assert.match(await step('u1'), new RegExp(L('작업 중지를 누르세요', 'Then press Stop work')));
  // An agent that stopped waits for no answer, so none is asked for.
  assert.match(await step('u3'), new RegExp(L('지시 교체를 눌러 다시 맡기세요', 'press Replace instruction')));
  assert.match(await step('u2'), new RegExp(L('#u1 지시에서 작업 중지를 누르면 시작합니다', 'press Stop work on #u1 and this one starts')));

  // ----- Tasks: an awaiting task opens the permissions panel; an unconfirmed one opens Full history. -----
  await p.evaluate(() => document.activeElement.blur());
  await p.click('#tasks li.task .task-approve:not([hidden])');
  await p.waitFor(inPermissions, null, { what: 'permissions from an awaiting task' });
  assert.match(await p.evaluate(() => [...document.querySelectorAll('#tasks .task-next')].map(n => n.textContent).join(' ')),
    en ? /Full history/ : /전체 기록/);
  // More messages than one page: the end of the list offers the page before it, and all of them in Full history.
  assert.equal(await p.evaluate(() => document.querySelector('.history-end-next:not([hidden])').textContent), L('이전 기록 20개 더 보기', 'Show 20 older messages'));
  assert.equal(await p.evaluate(() => !document.querySelector('.history-end-more').hidden), true, 'older messages link');
  await p.click('#tasks li.task .task-history:not([hidden])');
  await p.waitFor(() => !document.getElementById('room-history').hidden, null, { what: 'Full history opened' });
  await p.key('Escape');
  await p.waitFor(() => document.getElementById('room-history').hidden, null, { what: 'history closed' });

  // ----- Accept: an in-app dialog, never window.confirm(); Cancel sends nothing. -----
  const dialogs = p.dialogs.length, posts = state.posts.length;
  const acceptButton = '#history article[data-key="r1"] footer button[data-action="accept"]';
  await p.click(acceptButton);
  await p.waitFor(() => document.getElementById('app-confirm').open, null, { what: 'accept dialog' });
  await p.evaluate(settled);
  assert.match(await p.evaluate(() => document.getElementById('app-confirm-where').textContent), /#r1/);
  await p.click('#app-confirm-cancel');
  await p.waitFor(() => !document.getElementById('app-confirm').open, null, { what: 'accept cancelled' });
  assert.equal(state.posts.length, posts, 'cancel sends nothing');
  await p.click(acceptButton);
  await p.waitFor(() => document.getElementById('app-confirm').open, null, { what: 'accept dialog again' });
  await p.evaluate(settled);
  await p.click('#app-confirm-ok');
  for (let i = 0; state.posts.length === posts && i < 100; i++) await new Promise(r => setTimeout(r, 50));
  assert.deepEqual([state.posts.at(-1).op, state.posts.at(-1).relatedId, state.posts.at(-1).job], ['accept', 'r1', JOB2]);
  assert.equal(p.dialogs.length, dialogs, 'no browser confirm');

  // ----- Room addresses: a reload restores the room; Back/hash changes switch; an unknown room falls back. -----
  await p.goto('about:blank');
  await p.goto(origin + '/console' + hashOf(JOB2));
  await p.waitFor(j => !document.getElementById('app').hidden && document.getElementById('rooms').value === j && !!document.querySelector('#history article'), JOB2, { what: 'room from the address' });
  await p.evaluate(h => { location.hash = h; }, hashOf(JOB));
  await p.waitFor(j => document.getElementById('rooms').value === j, JOB, { what: 'hashchange to another room' });
  await p.goto('about:blank');
  await p.goto(origin + '/console' + hashOf('console/missing'));
  await p.waitFor(([j, h]) => !document.getElementById('app').hidden && document.getElementById('rooms').value === j && location.hash === h,
    [JOB, hashOf(JOB)], { what: 'unknown room falls back to the first' });

  // ----- Console settings: four groups plus This room, no navigation item; approvers disable a PC after confirming. -----
  const folder = { id: 'docs', name: 'Docs' };
  state.hosts = [{ hostId: 'desk', name: 'Desk PC', online: true, permission: 'access', providers: [], projects: [folder, { id: 'pc-workspace', name: L('프로젝트 없음','No project') }] }];
  await p.click('#nav-open');
  await p.waitFor(() => document.querySelector('#nav-settings .nav-host'), null, { what: 'connected PC' });
  const hostMeta = () => document.querySelector('#nav-settings .nav-host-meta')?.textContent;
  const startWithoutFolder = L('온라인 · PC 권한: 전체 액세스 · 에이전트 0개 · 폴더 없이 시작 가능 · 프로젝트 1개', 'Online · PC permission: Full access · 0 agents · Can start without a folder · 1 project');
  assert.equal(await p.evaluate(hostMeta), startWithoutFolder);
  state.hosts[0].projects = [folder];
  await p.click('#nav-settings .nav-reload');
  const folderOnly = L('온라인 · PC 권한: 전체 액세스 · 에이전트 0개 · 프로젝트 1개', 'Online · PC permission: Full access · 0 agents · 1 project');
  await p.waitFor(text => document.querySelector('#nav-settings .nav-host-meta')?.textContent === text, folderOnly, { what: 'no folder-free capability' });
  assert.equal(await p.evaluate(hostMeta), folderOnly);
  assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#nav-settings .nav-sec h3')].map(h => h.textContent)),
    [L('이 프로젝트와 방', 'This project and room'), L('연결과 기기', 'Connections and devices'), L('내 로그인', 'My sign-in'), L('환경', 'Preferences'), L('이 PC 설정 열기', 'Open This PC settings')]);
  assert.equal(await p.evaluate(t => [...document.querySelectorAll('#nav-settings .nav-item-title')].some(n => n.textContent === t), L('프로젝트와 방', 'Projects and rooms')), false);
  assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#nav-settings .nav-shortcuts a')].map(a => a.getAttribute('href').split('/').pop())),
    ['home', 'providers', 'roots', 'policy', 'dots', 'automation', 'security', 'server']);
  await p.click('#nav-settings .nav-host > summary');
  await p.click('#nav-settings .nav-disable');
  await p.waitFor(() => document.getElementById('nav-disable')?.open, null, { what: 'disable dialog' });
  await p.evaluate(settled);
  assert.match(await p.evaluate(() => document.getElementById('nav-disable-title').textContent), /Desk PC/);
  // Every side effect is named: tasks cancelled, projects deactivated, server presets and folder registrations deleted, local files kept.
  const offFacts = await p.evaluate(() => document.getElementById('nav-disable').innerText);
  assert.match(offFacts, en ? /Active tasks on that PC are cancelled on this server, and its projects are deactivated/ : /진행 중인 작업은 이 서버에서 취소되고, 그 PC의 프로젝트는 비활성화됩니다/);
  assert.match(offFacts, en ? /presets and folder registrations this server keeps for that PC are deleted/ : /프리셋과 폴더 등록은 삭제됩니다/);
  assert.match(offFacts, en ? /Files, folders and This PC settings on that PC are not deleted or changed/ : /파일, 폴더, 이 PC 설정은 지우거나 바꾸지 않습니다/);
  await p.click('#nav-disable-cancel');
  await p.waitFor(() => !document.getElementById('nav-disable').open, null, { what: 'disable cancelled' });
  assert.equal(state.disabled.length, 0, 'cancel sends nothing');
  await p.click('#nav-settings .nav-disable');
  await p.waitFor(() => document.getElementById('nav-disable')?.open, null, { what: 'disable dialog again' });
  await p.evaluate(settled);
  // Cancel, reopen and cancel again within one task: two queued close events; focus ends on the opener once.
  const twice = await p.evaluate(async () => {
    const off = document.getElementById('nav-disable'), opener = document.querySelector('#nav-settings .nav-disable');
    let closes = 0;
    const both = new Promise(resolve => off.addEventListener('close', function seen() {
      if (++closes === 2) { off.removeEventListener('close', seen); resolve(); }
    }));
    document.getElementById('nav-disable-cancel').click();
    opener.click();
    document.getElementById('nav-disable-cancel').click();
    await both;
    await new Promise(resolve => setTimeout(resolve, 0));
    return { closes, open: off.open, onOpener: document.activeElement === opener };
  });
  assert.deepEqual(twice, { closes: 2, open: false, onOpener: true }, 'two late closes return focus to the opener');
  assert.equal(state.disabled.length, 0, 'cancel twice sends nothing');
  await p.click('#nav-settings .nav-disable');
  await p.waitFor(() => document.getElementById('nav-disable')?.open, null, { what: 'disable dialog a third time' });
  await p.evaluate(settled);
  // Cancel and reopen within one task: dialog.close() queues its close event, so the first opening's close
  // fires while the second is already open. That late event must not clear the second opening's PC or pull
  // focus back to the opener behind the modal; confirming afterwards still disables exactly that PC.
  const rapid = await p.evaluate(async () => {
    const off = document.getElementById('nav-disable');
    let closes = 0;
    const late = new Promise(resolve => off.addEventListener('close', () => { closes++; resolve(); }, { once: true }));
    document.getElementById('nav-disable-cancel').click();
    const closedNow = !off.open;
    document.querySelector('#nav-settings .nav-disable').click();
    const reopenedNow = off.open, firedBeforeReopen = closes;
    await late;
    await new Promise(resolve => setTimeout(resolve, 0));
    return { closedNow, reopenedNow, firedBeforeReopen, closes, open: off.open, focusInside: off.contains(document.activeElement),
      active: document.activeElement?.id || document.activeElement?.className, title: document.getElementById('nav-disable-title').textContent,
      okEnabled: !document.getElementById('nav-disable-ok').disabled };
  });
  assert.deepEqual({ closedNow: rapid.closedNow, reopenedNow: rapid.reopenedNow, firedBeforeReopen: rapid.firedBeforeReopen, closes: rapid.closes },
    { closedNow: true, reopenedNow: true, firedBeforeReopen: 0, closes: 1 }, 'the close event is queued past the reopen');
  assert.equal(rapid.open, true, 'the late close leaves the reopened dialog open');
  assert.equal(rapid.focusInside, true, 'the late close does not move focus out of the reopened dialog: ' + rapid.active);
  assert.equal(rapid.active, 'nav-disable-cancel', 'focus stays on Cancel of the reopened dialog');
  assert.match(rapid.title, /Desk PC/);
  assert.equal(rapid.okEnabled, true);
  assert.equal(state.disabled.length, 0, 'cancel and reopen send nothing');
  await p.click('#nav-disable-ok');
  await p.waitFor(() => !document.getElementById('nav-disable').open && !document.querySelector('#nav-settings .nav-host'), null, { what: 'PC disabled' });
  assert.deepEqual(state.disabled, [{ hostId: 'desk' }]);
  // Console settings and the project chooser show one and the same list, and it was read again after the change.
  assert(state.hostReads.includes(1), 'the PCs are read again after disabling: ' + state.hostReads);
  assert.deepEqual(await p.evaluate(() => window.madangFleet.latestHosts()), [], 'the project chooser has no PC left either');
  await p.key('Escape');
  await p.waitFor(() => !document.querySelector('dialog[open]'), null, { what: 'settings closed' });

  // ----- Phone width: inbox, participants and the permissions panel fit. -----
  await p.evaluate(h => { location.hash = h; }, hashOf(JOB2));
  await p.waitFor(j => document.getElementById('rooms').value === j && !document.getElementById('participants').hidden, JOB2, { what: 'back to the inbox room' });
  await p.evaluate(() => { document.getElementById('participants').open = true; });
  for (const width of [360, 320]) {
    await p.resize(width, 800, true);
    const report = await p.evaluate(overflowReport);
    assert.equal(report.scroll, false, 'no page scroll at ' + width);
    assert.deepEqual(report.out, [], 'nothing sticks out at ' + width);
  }
  await p.resize(1280, 900, false);

  // ----- A language switch keeps the unsent draft (sessionStorage) without a browser confirm. -----
  const draftText = 'Draft kept across the language switch.';
  await p.type('#body', draftText);
  const stored = await p.evaluate(() => { window.madangKeepDraft(); return JSON.parse(sessionStorage.getItem('madang.console.drafts')); });
  assert.deepEqual(stored.rooms, [[JOB2, [['compose', draftText]], 'send', true, '', false]], 'kept per room under each text key, with how it is sent');
  assert.match(stored.mark, /^[0-9a-f]{32}$/);
  assert(!JSON.stringify(stored).includes('csrf-token'), 'the CSRF value itself is never stored');
  const before = p.dialogs.length;
  await p.evaluate(next => {
    const s = document.querySelector('#login [data-language-picker] select');
    s.value = next;
    s.dispatchEvent(new Event('change'));
  }, en ? 'ko' : 'en');
  await p.waitFor(([lang, j, text]) => document.readyState === 'complete' && document.documentElement.lang === lang &&
    !document.getElementById('app').hidden && document.getElementById('rooms').value === j && document.getElementById('body').value === text,
  [en ? 'ko' : 'en', JOB2, draftText], { what: 'draft restored after the language switch' });
  assert.equal(p.dialogs.length, before, 'no browser confirm for a kept draft');
  await p.evaluate(() => localStorage.removeItem('madang.language'));
  console.log('ok information architecture ' + (en ? 'en' : 'ko') + ': inbox, room address, permission of the PC, participants, task links, in-app accept, PC disable, draft kept');
}

const browser = await launchBrowser(executable);
try {
  for (const [locale, en] of [['en-US', true], ['ko-KR', false]]) {
    const L = (ko, english) => en ? english : ko;
    const WHERE = L('이 PC 설정 → Dot', 'This PC settings → Dot');
    Object.assign(state, { posts: [], targets: TARGETS(), revision: 1, messages: [], extraRooms: [], msgs2: [], rev2: 1, hosts: null, disabled: [], hostReads: [] });
    const p = await openPage(browser.cdp, { locale });
    const check = id => p.click(`#targets input[value="${id}"]`).then(() => p.waitFor(i => {
      const el = [...document.querySelectorAll('#targets input')].find(x => x.value === i);
      return el?.checked;
    }, id, { what: 'checked ' + id }));
    const uncheck = id => p.click(`#targets input[value="${id}"]`).then(() => p.waitFor(i => {
      const el = [...document.querySelectorAll('#targets input')].find(x => x.value === i);
      return el && !el.checked;
    }, id, { what: 'unchecked ' + id }));
    const write = async text => {
      await p.type('#body', text);
      await p.evaluate(() => document.getElementById('body').dispatchEvent(new Event('input')));
    };
    try {
      await p.goto(origin + '/console');
      await p.waitFor(() => !document.getElementById('app').hidden, null, { what: 'console opens with the stubbed session' });
      await p.waitFor(rowOf, 'dOn', { what: 'recipient rows' });
      // A brand-new room with nine recipients but no message: no participant took part yet, so the panel stays hidden.
      assert.equal(await p.evaluate(() => document.getElementById('participants').hidden), true, 'an empty room hides the participants panel');

      // Switch chips, in the page's language, with where to change it in the hover text.
      const chip = async id => (await p.evaluate(rowOf, id)).facts.find(f => f.title.includes(WHERE));
      assert.deepEqual([(await chip('dOn'))?.text, (await chip('dOn'))?.tone], [L('Dot 사용 켜짐', 'Dot turned on'), '']);
      assert.ok((await chip('dOn')).title.startsWith(L('이 Dot의 작업자에게 일을 맡길 수 있습니다.', 'Its workers can take work.')));
      // An unknown role shows no chip and fails closed (unselectable until role === 'workers').
      for (const id of ['dFuture']) {
        const row = await p.evaluate(rowOf, id);
        assert.deepEqual(row.facts, [], id + ' has no chip');
        assert.equal(row.unavailable, true, id);
        assert.equal(row.hidden, true, id);
      }
      // A Dot worker target the server might list is never an ordinary recipient; worker rows come only from
      // participants.dotWorkers under a Dot that reports dotWork (test/console-dot-worker-browser.mjs).
      assert.equal(await p.evaluate(() => [...document.querySelectorAll('#targets input')].some(i => /^dw[0-9a-f]{24}$/.test(i.value))), false, 'no Dot worker row');
      // A Dot without dotWork keeps the plain Dot group: no ＋ New worker and no exclusive row.
      assert.equal(await p.evaluate(() => !!document.querySelector('#targets input[data-exclusive], #targets .target-group[data-dot]')), false, 'no Dot worker rows without dotWork');
      // No cloud review option and no Dot team note exist any more.
      assert.equal(await p.evaluate(() => !!document.querySelector('#cloud-pair, #team-note, .target-group[data-kind="team"]')), false);

      // An off Dot is unselectable and folded with the others, even when it is marked usable.
      for (const id of ['dOff', 'dOffStale']) {
        const row = await p.evaluate(rowOf, id);
        assert.equal(row.unavailable, true, id);
        assert.equal(row.hidden, true, id);
      }
      assert.equal(await p.evaluate(() => {
        const n = document.querySelector('#targets .target-group[data-kind="dot"] .target-group-note');
        return !!n && !n.hidden;
      }), false, 'the folded off Dots are not described yet');
      await p.click('.targets-more');
      await p.waitFor(() => {
        const input = [...document.querySelectorAll('#targets input')].find(i => i.value === 'dOff');
        return input && !input.closest('[hidden]');
      }, null, { what: 'off Dot shown' });
      for (const id of ['dOff', 'dOffStale']) {
        const shown = await p.evaluate(rowOf, id);
        assert.equal(shown.disabled, true, id);
        assert.deepEqual(shown.facts.map(f => [f.text, f.tone]), [[L('Dot 사용 꺼짐 · 구독만', 'Dot turned off · subscribed only'), 'off']], id);
        assert.ok(shown.facts[0].title.includes(L('작업 콘솔에서는 바꿀 수 없습니다', 'can’t be changed in the work console')), id);
      }
      const note = await p.evaluate(() => document.querySelector('#targets .target-group[data-kind="dot"] .target-group-note').textContent);
      assert.ok(note.includes(L('‘Dot 사용’이 꺼진 Dot은 구독만 되어 있어 아무것도 받지 않습니다.', 'A Dot with ‘Use this Dot’ off is only subscribed and takes nothing.')), note);
      assert.ok(note.includes(WHERE), note);
      await p.click('.targets-more');

      // A Dot itself is never a recipient, its switch on or not. A PC agent takes the message: one send, no cloud or team fields.
      await write('Please check the plan.');
      await p.click('.targets-more');
      for (const id of ['dOn', 'dOn2']) {
        const shown = await p.evaluate(rowOf, id);
        assert.deepEqual([shown.disabled, shown.unavailable, shown.hidden], [true, true, false], id);
      }
      await p.evaluate(() => [...document.querySelectorAll('#targets input')].find(i => i.value === 'dOn').click());
      assert.equal(await p.evaluate(() => [...document.querySelectorAll('#targets input')].some(i => i.checked)), false, 'a Dot cannot be picked');
      assert.equal(await p.evaluate(submitOff), true);
      await p.click('.targets-more');
      await check('coder');
      await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'send to the PC agent' });
      assert.equal(await p.evaluate(problem), '');
      assert.equal(await p.evaluate(() => document.getElementById('submit').textContent), L('지시 보내기', 'Send instruction'));
      await p.click('#submit');
      await p.waitFor(() => document.getElementById('body').value === '', null, { what: 'sent' });
      assert.equal(state.posts.length, 1);
      assert.deepEqual([state.posts[0].op, state.posts[0].targetIds], ['send', ['coder']]);
      assert.ok(!('cloudPair' in state.posts[0]), 'no cloud review flag');
      await uncheck('coder');

      // An unknown role remains disabled even when unfolded.
      await p.click('.targets-more');
      for (const id of ['dFuture']) {
        const shown = await p.evaluate(rowOf, id);
        assert.equal(shown.disabled, true, id);
      }
      await p.click('.targets-more');

      // A recipient that becomes unavailable while chosen drops out of the draft; nothing is sent to it.
      await write('Next step.');
      await check('coder');
      state.targets = state.targets.map(x => x.id === 'coder' ? { ...x, disabled: true } : x);
      state.revision++;
      await p.click('#refresh');
      await p.waitFor(() => document.getElementById('submit').disabled && ![...document.querySelectorAll('#targets input')].some(i => i.checked),
        null, { what: 'unavailable recipient dropped' });
      assert.equal(state.posts.length, 1);
      // Ctrl+Enter does not slip anything through either.
      await p.key('Enter', 2);
      assert.equal(state.posts.length, 1);
      assert.equal(await p.evaluate(submitOff), true);

      // Dot worker tasks: dispatch bells are never tasks; a QUESTION and a BLOCKED need the owner, the started one runs.
      state.messages = WORKER_ROOM();
      state.revision++;
      const summary = () => document.getElementById('tasks-summary').textContent;
      const tasks = () => [...document.querySelectorAll('#tasks li.task')].map(li => li.querySelector('.task-title').textContent.split(' ')[0] + '=' + li.dataset.tone);
      await p.click('#refresh');
      await p.waitFor(() => !document.getElementById('tasks-panel').hidden && document.querySelectorAll('#tasks li.task').length === 3, null, { what: 'worker tasks' });
      assert.equal(await p.evaluate(summary), L('확인 필요 2 · 진행 중 1', '2 need you · 1 running'), 'no control counted as finished');
      assert.deepEqual(await p.evaluate(tasks), ['#t2=attention', '#t1=attention', '#t3=running']);
      assert.equal(await p.evaluate(() => document.getElementById('tasks-more').hidden), true, 'nothing finished');
      // Answer the QUESTION from its task card: the continuation goes out and the task runs again.
      const answer = async (ask, text) => {
        await p.click(`#tasks .task-actions button[aria-label="${L('답변 · 질문 #', 'Answer · question #')}${ask}"]`);
        await p.waitFor(() => document.activeElement?.id === 'body', null, { what: 'answer draft ' + ask });
        await write(text);
        await p.waitFor(() => !document.getElementById('submit').disabled, null, { what: 'answer ready ' + ask });
        assert.equal(await p.evaluate(() => document.getElementById('submit').textContent), L('답변 보내기', 'Send answer'));
        const before = state.posts.length;
        await p.click('#submit');
        for (let i = 0; state.posts.length === before && i < 100; i++) await new Promise(r => setTimeout(r, 50));
        // The answer draft closes; the compose draft comes back.
        await p.waitFor(t => document.getElementById('submit').textContent !== t, L('답변 보내기', 'Send answer'), { what: 'answer sent ' + ask });
        assert.equal(state.posts.length, before + 1);
        assert.deepEqual([state.posts.at(-1).op, state.posts.at(-1).relatedId, state.posts.at(-1).body], ['answer', ask, text]);
      };
      await answer('q1', 'Version 2.');
      await p.click('#refresh');
      await p.waitFor(t => document.getElementById('tasks-summary').textContent === t, L('확인 필요 1 · 진행 중 2', '1 need you · 2 running'), { what: 'question answered' });
      assert.deepEqual(await p.evaluate(tasks), ['#t2=attention', '#t3=running', '#t1=running']);
      // Answer the worker's BLOCKED the same way.
      await answer('b2', 'Use read-only scope.');
      await p.click('#refresh');
      await p.waitFor(t => document.getElementById('tasks-summary').textContent === t, L('진행 중 3', '3 running'), { what: 'blocked answered' });
      assert.deepEqual((await p.evaluate(tasks)).map(x => x.split('=')[1]), ['running', 'running', 'running']);
      assert.equal(await p.evaluate(() => [...document.querySelectorAll('#tasks .task-actions button[data-write]')].filter(b => !b.hidden).length), 0, 'no Answer left');

      // The switch chips and the Dot group note fit a phone screen too.
      for (const width of [1280, 360]) {
        await p.resize(width, 800, width < 600);
        await p.click('.targets-more');
        await p.waitFor(() => document.querySelector('.targets-more').getAttribute('aria-expanded') === 'true');
        const report = await p.evaluate(overflowReport);
        assert.equal(report.scroll, false, 'no page scroll at ' + width);
        assert.deepEqual(report.out, [], 'nothing sticks out at ' + width);
        await p.click('.targets-more');
      }
      await p.resize(1280, 900, false);
      await dispatchParticipants(p, L);
      await informationArchitecture(p, L, en);
      assert.deepEqual(p.errors, []);
      console.log('ok browser ' + locale);
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log('ok console-dot-role-browser');
