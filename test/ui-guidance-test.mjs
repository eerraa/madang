// UI guidance text points at places that exist: Madang.exe in the app folder (no
// Start menu or installed copy assumed), real console menu items and real This PC
// settings sections.
// Reads the shipped UI sources only; nothing is started.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {read as consoleFile} from './console-source.mjs';

const root=join(import.meta.dirname,'..');
const read=path=>path.startsWith('src/console/')?consoleFile(path.slice(12)):readFileSync(join(root,path),'utf8');
// The manual of a lead, a page for each kind of question.
const LEAD=['docs/lead-cli','docs/lead-stuck','docs/dot-commands','docs/dot-results','docs/lead-agents'];
const nav=read('src/console/navigation.js.txt'), trust=read('src/console/trust.js.txt');
// This PC settings may be one setup.js or native ES modules (core/, tabs/, wizard.js, shell.js): read them all,
// apart from the separate local page and the error translations, which are checked on their own.
const setup=readdirSync(join(root,'host/ui'),{recursive:true}).map(f=>f.replaceAll('\\','/'))
  .filter(f=>f.endsWith('.js')&&!['local.js','errors.js'].includes(f)).sort().map(f=>read('host/ui/'+f)).join('\n');
const app=read('src/console/app.js.txt');

const SETTINGS_CMD='Madang.exe --settings madang://settings/home';
const html=read('src/console/index.html.txt'), local=read('host/ui/local.js'), errors=read('host/ui/errors.js');

test('security paths name This PC settings on the PC that created the server', ()=>{
  for (const [name,src] of [['navigation',nav],['trust',trust]]) {
    // New browsers are let in there or on a registered device: both places are named together.
    assert.ok(src.includes('이 PC 설정 → 보안과 기기') && src.includes('콘솔 설정 → 브라우저와 휴대폰'),name+' ko');
    assert.ok(src.includes('This PC settings → Security and devices') && src.includes('Console settings → Browsers and phones'),name+' en');
    assert.doesNotMatch(src,/Madang Host → |보안 및 기기/,name);
  }
  assert.ok(trust.includes('서버를 만든 PC의 ‘') && trust.includes(' on the PC that created the server'));
});

test('no UI text assumes a Start menu entry or an installed copy', ()=>{
  for (const [name,src] of [['navigation',nav],['trust',trust],['app',app],['index',html],['setup',setup],['local',local]])
    assert.doesNotMatch(src,/Start menu|시작 메뉴|Madang Settings|Windows installation|설치본/,name);
  assert.doesNotMatch(errors,/Start menu|시작 메뉴|설치본/);
});

test('where madang:// links may not open, the console falls back to Madang.exe --settings and This PC settings to a double-click', ()=>{
  // Madang.exe accepts exactly this argument (packaging/Tray.cs SettingsSections).
  assert.match(read('packaging/Tray.cs'),/SettingsSections = \{ "home", "providers", "policy", "roots", "server", "security", "permissions", "dots", "automation" \}/);
  assert.ok(nav.includes('브라우저가 앱을 열지 못하면 이 PC의 마당 앱 폴더에서 '+SETTINGS_CMD+' 을 실행하세요.'));
  assert.ok(nav.includes('If the browser cannot open the app, run '+SETTINGS_CMD+' in the Madang app folder on this PC.'));
  assert.ok(html.includes('If nothing opens, run '+SETTINGS_CMD+' in the Madang app folder.'));
  // Madang.exe on its own opens This PC settings, so the settings page names the double-click and the bare quoted path.
  assert.ok(setup.includes("const SETTINGS_ARGS = '--settings madang://settings/home';"));
  assert.ok(setup.includes("const settingsCommand = () => appDir() ? `\"${appDir()}\\\\Madang.exe\"` : '';"));
  assert.ok(setup.includes("'If nothing opens, double-click Madang.exe in the Madang app folder.'"));
  assert.ok(setup.includes("'아무것도 열리지 않으면 마당 앱 폴더의 Madang.exe를 두 번 클릭하세요.'"));
  assert.ok(local.includes("'To open This PC settings, double-click Madang.exe in the Madang app folder.'"));
  assert.ok(local.includes("'이 PC 설정을 열려면 마당 앱 폴더의 Madang.exe를 두 번 클릭하세요.'"));
  // No settings text still says Madang.exe alone opens the work console; the section argument remains for one section.
  for (const [name,src] of [['setup',setup],['local',local]])
    assert.doesNotMatch(src,/opens the work console once setup|the work console after|설정 후에는 작업 콘솔|설정을 마친 뒤에는 작업 콘솔/,name);
  assert.ok(setup.includes("tr('한 섹션을 바로 열려면: ', 'To open one section directly: '), h('code', {class: 'mono'}, 'Madang.exe ' + SETTINGS_ARGS)"));
  assert.doesNotMatch(local,/--settings/);
  // Backend refusals shown in Korean have English translations in the settings page.
  for (const ko of ['설정 링크가 만료되었습니다. 마당 앱 폴더에서 '+SETTINGS_CMD+' 을 실행하세요.',
    '이렇게 실행한 마당은 여기서 다시 시작할 수 없습니다. 중지한 뒤 마당 앱 폴더의 Madang.exe로 다시 켜세요.']) {
    assert.ok(read('host/main.mjs').includes("'"+ko+"'"),ko);
    assert.ok(errors.includes("'"+ko+"': '"),ko);
  }
  for (const ko of ['자동 시작은 Windows에서 Madang.exe로 실행할 때만 설정할 수 있습니다.','브라우저가 열리지 않았습니다. 마당 앱 폴더의 Madang.exe를 다시 실행하세요.']) {
    assert.ok(read('host/platform.mjs').includes("'"+ko+"'"),ko);
    assert.ok(errors.includes("'"+ko+"': '"),ko);
  }
});

test('Connection and startup shows the app and data folders and how to move or delete the app', ()=>{
  assert.match(setup,/function serverPanel\(\)[\s\S]*?hostCard\(\),\s*locationCard\(\),/);
  for (const s of ["tr('앱과 데이터 위치', 'App and data locations')","tr('앱 폴더', 'App folder')","tr('데이터 폴더', 'Data folder')",
    "First turn off automatic startup above and save, then choose ‘Stop Madang’.","그 전에 위의 자동 시작을 끄고 저장한 뒤 ‘마당 중지’를 누르세요.",
    "Double-click Madang.exe in the app folder, or paste this command into Win+R, to open This PC settings. The work console opens from ‘Open the work console’.",
    "앱 폴더의 Madang.exe를 두 번 클릭하거나 이 명령을 Win+R에 붙여 넣으면 이 PC 설정이 열립니다. 작업 콘솔은 ‘작업 콘솔 열기’로 엽니다.",
    // Archived mail lies inside the app folder unless MADANG_ARCHIVE_DIR says otherwise (cli/archive.mjs), so deleting that folder deletes it.
    "앱 폴더를 지울 때는, 안에 archive 폴더가 있으면 먼저 다른 곳으로 옮기세요. 보관한 메일입니다.",
    "Before you delete the app folder, move its archive folder elsewhere if there is one: it holds archived mail."])
    assert.ok(setup.includes(s),s);
  // Only the two absolute folders from status; nothing else about the data is read or shown.
  assert.ok(setup.includes('const appDir = () => absDir(S.status?.programDir);'));
  assert.ok(setup.includes('const dataDir = () => absDir(S.status?.hostDataDir);'));
  // Startup is optional, off by default and turned off before the folder moves.
  assert.ok(setup.includes("autoStart: st.autoStart === true,"));
  assert.ok(setup.includes('Optional and off by default.'));
  assert.ok(setup.includes('선택 사항이며 기본은 꺼짐입니다.'));
});

// Madang 0.5 This PC settings: eight tabs, with Dot, keys and security each in one place on the server PC.
const TABS=[['개요','Overview'],['이 PC 에이전트','This PC agents'],['작업 공간','Workspaces'],['권한','Permissions'],
  ['Dot','Dot'],['자동화와 키','Automation and keys'],['보안과 기기','Security and devices'],['연결과 시작','Connection and startup']];
test('This PC settings has the 0.5 tabs and no retired tab names', ()=>{
  for (const [ko,en] of TABS) assert.ok(setup.includes(`tr('${ko}', '${en}')`),en);
  for (const [ko,en] of [['로컬 리드 키(24시간)','Local lead keys (24h)'],['에이전트·리드 키','Agent and lead keys']])
    assert.ok(setup.includes(`tr('${ko}', '${en}')`),en);
  // The setup wizard has its own steps; only the settings tabs themselves are checked here.
  const tabs=read('host/ui/shell.js')+readdirSync(join(root,'host/ui/tabs')).map(f=>read('host/ui/tabs/'+f)).join('\n');
  for (const [ko,en] of [['작업 기록','Work history'],['에이전트 및 모델','Agents and models'],['보안 및 기기','Security and devices']])
    assert.ok(!tabs.includes(`tr('${ko}', '${en}')`),en);
});

test('Instructions and texts sits in the Dot tab', ()=>{
  assert.ok(read('host/ui/tabs/dots.js').includes("tr('지침과 문구', 'Instructions and texts')"),'the named button exists');
  assert.ok(setup.includes("tr('Dot 공통 지침', 'Shared Dot instructions')"));
  assert.doesNotMatch(setup,/START-ilson|START-cloud/);
});

test('every Dot gets one shared text and the Duet instruction texts are gone', ()=>{
  assert.deepEqual(Object.keys(JSON.parse(read('host/instructions.json'))),['dot/START.md','dot/SUBSCRIBE.md']);
  assert.ok(setup.includes("'dot/START.md'") && setup.includes("'dot/SUBSCRIBE.md'"));
  assert.doesNotMatch(setup,/'duet\/(?:BATCH|START)\.md'/);
});

test('the Dot tab has a binary ‘Use this Dot’ switch, not a choice of three roles', ()=>{
  assert.ok(setup.includes("tr('Dot 사용', 'Use this Dot')"));
  // The earlier name stays only where it leads from a Dot's installed instructions to this switch.
  assert.doesNotMatch(setup+app+nav+errors,/Dot 작업 받기|Receive work/);
  assert.ok(setup.includes('지침에 나오는 ‘Receive Dot work’가 바로 이 스위치입니다'));
  assert.ok(read('host/instructions.json').includes('Receive Dot work'),'installed instructions are unchanged');
  assert.doesNotMatch(setup,/씨앗|\bSeed\b|dot-seed-/,'no Seed layer in 0.7.0');
  assert.ok(!setup.includes("tr('스레드 세션', 'Thread sessions')"));
  assert.doesNotMatch(setup,/ROLE_KEYS = \['ilson', 'review', 'shell'\]/);
  for (const [ko,en] of [['일손 Dot','Ilson Dot'],['검토 전용 Dot','Review-only Dot'],['셸 Dot','Shell Dot']])
    assert.ok(!setup.includes(`tr('${ko}', '${en}')`),en);
  // One place sends the switch, for the revision that was shown.
  assert.equal(setup.split("dotChange('dot-role'").length-1,1);
});

test('the work console no longer offers a cloud review or a Dot team', ()=>{
  assert.doesNotMatch(app,/cloudPair|cloud review|클라우드 검토/i);
  assert.doesNotMatch(app,/console_team|team-end/);
});

test('no legacy upgrade notice or retired thread naming is left in This PC settings or the work console', ()=>{
  assert.doesNotMatch(setup,/upgradeNotice|dot-upgrade|ins-upgrade|insUpdate|0\.3\.x/);
  assert.doesNotMatch(app,/isThreadTarget|dot-thread/);
  assert.ok(app.includes('isDotWorkerTarget'));
});

test('Console settings has one section for everything that comes in, and the passkey steps name My sign-in', ()=>{
  for (const [ko,en] of [['이 프로젝트와 방','This project and room'],['연결과 기기','Connections and devices'],['Dot 연결','Connect a Dot'],['브라우저와 휴대폰','Browsers and phones'],['PC 연결','Connect a PC'],['PC 연결 해제','Disconnect PC'],['내 로그인','My sign-in'],['휴대폰에서 열기','Open on a phone'],['환경','Preferences'],['이 PC 설정 열기','Open This PC settings']])
    assert.ok(nav.includes(`t('${ko}', '${en}')`),en);
  for (const src of [app,html]) {
    if (src===app) assert.ok(src.includes('콘솔 설정 → 내 로그인') && src.includes('Console settings → My sign-in'));
    assert.doesNotMatch(src,/콘솔 설정 → (?:보안과 로그인|기기와 로그인|내 기기와 보안|PC와 연결|기기[^와])|Console settings → (?:Security and sign-in|Devices|My device and security|PCs and connection)|보안 설정에서 새 QR|in the security settings of a signed-in device/);
  }
});

test('the live room offers Inbox, Participants, Permissions and approvals and a handover draft', ()=>{
  for (const [ko,en] of [['받은 일','Inbox'],['전체 기록','Full history'],['참여자','Participants'],['권한과 승인','Permissions and approvals'],['인계 초안 쓰기','Write handover draft']])
    assert.ok((app+nav).includes(`t('${ko}', '${en}')`),en);
  assert.ok(app.includes('#/room/'));
});

test('console docs use the real room, phone and security labels', ()=>{
  const fleet=read('src/console/fleet.js.txt');
  for (const label of ["t('프로젝트 없음', 'No project')","t('폴더를 정하지 않고 시작합니다', 'Starts without choosing a folder')",
      "t('방', 'Rooms') : t('새 방', 'New room')","t('새 방 만들기', 'Create room')"])
    assert.ok(fleet.includes(label),label);
  const en=read('docs/console.md'), ko=read('docs/console.ko.md');
  for (const [doc, label, old] of [[en,'No project','PC workspace'],[ko,'프로젝트 없음','PC 작업 공간']]) {
    assert.ok(doc.includes(label),label);
    assert.ok(!doc.includes(old),old);
  }
  assert.ok(en.includes('To start a separate conversation, choose **New room** on the card, enter a name and choose **Create room**. Once there are named rooms, the card’s button reads **Rooms**.'));
  assert.ok(ko.includes('다른 대화가 필요하면 카드의 **새 방**을 누르고 이름을 입력한 뒤 **새 방 만들기**를 누르세요. 이름을 붙인 방이 생기면 카드의 버튼이 **방**으로 바뀝니다.'));
  assert.ok(en.includes('**No project** is the first project card for each PC that has this option turned on. The line below the title reads “Starts without choosing a folder”. Select the card to open it. Work runs in a separate folder that Madang prepares.'));
  assert.ok(ko.includes('**프로젝트 없음**을 켠 PC에서는 이 카드가 프로젝트 카드 중 맨 앞에 나옵니다. 제목 아래에는 ‘폴더를 정하지 않고 시작합니다’라고 표시됩니다. 카드를 누르면 열리고, 작업은 마당이 준비한 별도 폴더에서 실행됩니다.'));
  assert.ok(en.includes('choose **New room** (**Rooms** once named rooms exist), enter a name and choose **Create room**.'));
  assert.ok(ko.includes('**새 방**(추가 방이 있으면 **방**)을 누르고 이름을 넣은 뒤 **새 방 만들기**를 누르세요.'));
  assert.ok(en.includes('**Console settings → Connections and devices → Browsers and phones**') && en.includes('**Console settings → Browsers and phones**'));
  assert.ok(ko.includes('**콘솔 설정 → 연결과 기기 → 브라우저와 휴대폰**') && ko.includes('**콘솔 설정 → 브라우저와 휴대폰**'));
  assert.ok(en.includes('**Console settings → My sign-in**'));
  assert.ok(ko.includes('**콘솔 설정 → 내 로그인**'));
  for (const [doc,words] of [[en,['**Inbox**','**Participants**','**Permissions and approvals**','**Write handover draft**','#/room/<job>','**Disconnect PC**']],
      [ko,['**받은 일**','**참여자**','**권한과 승인**','**인계 초안 쓰기**','#/room/<job>','**PC 연결 해제**']]])
    for (const w of words) assert.ok(doc.includes(w),w);
  assert.doesNotMatch(en,/cloud review \(2 reviewers\)|Optional Dot team/);
  assert.doesNotMatch(ko,/클라우드 검토 요청|선택 기능인 Dot 팀/);
  assert.doesNotMatch(en,/\*\*Rooms → Create room\*\*|Open the default room or choose \*\*Create room\*\*/);
  assert.doesNotMatch(ko,/\*\*방 → 새 방 만들기\*\*|\*\*기본 방\*\*을 열거나/);
});

test('moving servers goes through Connection and startup', ()=>{
  assert.ok(setup.includes("nav: tr('연결과 시작', 'Connection and startup')"));
  assert.ok(setup.includes("tr('서버 옮기기', 'Move servers')"));
  assert.equal(setup.split('‘이 PC 설정 → 연결과 시작 → 서버 옮기기’').length-1,2);
  assert.equal(setup.split('‘This PC settings → Connection and startup → Move servers’').length-1,2);
  assert.doesNotMatch(setup,/이 PC 설정 → 서버 옮기기|This PC settings → Move servers/);
});

test('the Madang skill is optional for local chats and not needed for the console', ()=>{
  assert.ok(setup.includes("'Optional, for your chats with coding tools on this PC. Not needed to hand work off in the work console.'"));
  assert.ok(setup.includes("'이 PC 코딩 도구와의 대화에서 쓰는 선택 기능입니다. 작업 콘솔에서 일을 맡길 때는 필요 없습니다.'"));
  assert.doesNotMatch(setup,/console agents use|콘솔 에이전트는 별도의 스킬/);
});

test('halted screen: restart falls back to double-clicking Madang.exe, a stopped app starts from Madang.exe', ()=>{
  assert.ok(setup.includes('If no tab opens, double-click Madang.exe in the app folder.'));
  assert.ok(setup.includes('새 탭이 열리지 않으면 앱 폴더의 Madang.exe를 두 번 클릭하세요.'));
  assert.ok(setup.includes('To start Madang again, run Madang.exe in the app folder.'));
  assert.ok(setup.includes('다시 켜려면 앱 폴더의 Madang.exe를 실행하세요.'));
});

test('bilingual setup and onboarding docs name the ‘Use this Dot’ switch and the 0.5 settings paths', ()=>{
  for (const file of ['START-HERE','docs/setup','docs/console','docs/console-host','skills/README']) {
    assert.ok(read(file+'.md').includes('**Use this Dot**'),file+'.md');
    assert.ok(read(file+'.ko.md').includes('**Dot 사용**'),file+'.ko.md');
  }
  // No user document or skill page still points at a retired This PC settings or Console settings place.
  const pages=readdirSync(join(root,'skills/madang/references')).map(f=>'skills/madang/references/'+f).concat('skills/madang/SKILL.md');
  for (const file of [...['README','START-HERE','INSTALL-AGENT','skills/README','docs/start','docs/setup','docs/connect-agents','docs/usage',
      ...LEAD,'docs/reference','docs/console','docs/console-host','docs/development'].flatMap(f=>[f+'.md',f+'.ko.md']),...pages])
    assert.doesNotMatch(read(file),
      /Agents and models|에이전트 및 모델|Work history|작업 기록 →|Dot connections →|Overview → (?:Dot|Management port)|개요 → (?:Dot|관리 화면 포트)|보안 및 기기|Security and sign-in|보안과 로그인|Room permissions and approvals|방 권한과 승인|All room history|전체 방 기록|Dot workers switch|Dot 작업자 스위치|enable Dot workers/,
      file);
  // Madang 0.4 retired thread sessions outright: no user document still teaches them.
  for (const file of ['README','START-HERE','INSTALL-AGENT','skills/README','docs/start','docs/setup','docs/connect-agents',
      'docs/usage',...LEAD,'docs/reference','docs/console','docs/console-host','docs/development'])
    for (const suffix of ['.md','.ko.md'])
      assert.doesNotMatch(read(file+suffix),
        /Thread sessions?\b|스레드 세션|session (?:open|send|list|retire|reconcile)|thread-intents|thread-session|create_thread|threadStopped|room-thread`?,? (?:for|에)|role[`=: ]+sessions|`sessions`|threadSessions|sessions\.md/i,
        file+suffix);
  for (const file of ['START-HERE','docs/setup','docs/console','docs/console-host','skills/README','docs/connect-agents',...LEAD])
    for (const suffix of ['.md','.ko.md'])
      assert.doesNotMatch(read(file+suffix),/Ilson Dot|Review-only Dot|Shell Dot|일손 Dot|검토 전용 Dot|셸 Dot/,file+suffix);
});

test('there is one way in: no page, program or manual names a security mode to turn on', ()=>{
  const docs=['README','START-HERE','INSTALL-AGENT','skills/README','docs/start','docs/setup','docs/connect-agents','docs/usage',...LEAD,
    'docs/reference','docs/console','docs/console-host','docs/development','docs/managed-host','docs/for-agents','docs/ways-to-use'].flatMap(f=>[f+'.md',f+'.ko.md']);
  for (const [name,src] of [...docs.map(f=>[f,read(f)]),['settings',setup],['settings errors',errors],['console',app+nav+trust+html],['madang.mjs',read('madang.mjs')]])
    assert.doesNotMatch(src,/보안 모드|secured? mode|security mode|신뢰 기기|신뢰 브라우저|trusted (?:devices?|browsers?)\b/i,name);
});

test('manuals omit retired upgrade and migration archaeology while keeping Refresh guidance', ()=>{
  for (const file of ['START-HERE','docs/setup']) {
    for (const suffix of ['.md','.ko.md']) {
      const doc=read(file+suffix);
      assert.match(doc,/\*\*Refresh\*\*/,file+suffix);
    }
  }
  for (const file of ['README','START-HERE','INSTALL-AGENT','skills/README',
      'docs/start','docs/setup','docs/connect-agents','docs/usage',...LEAD,'docs/reference','docs/console','docs/console-host'])
    for (const suffix of ['.md','.ko.md'])
      assert.doesNotMatch(read(file+suffix),
        /Madang-Setup\.exe|0\.0\.20|1\.7\.0|Upgrading to 0\.[34]|0\.[34]으로 업그레이드|0\.[34]으로 업데이트|Migrating from earlier|이전 버전에서 전환|manager\/README|dot-sessions\.sqlite|thread-intents\.sqlite|\bDuet\b|\bv11\b/,
        file+suffix);
});

test('the manuals and the Dot text send work to workers, never to a Dot itself', ()=>{
  for (const file of ['README','START-HERE','docs/start','docs/setup','docs/connect-agents','docs/usage',...LEAD,'docs/reference','docs/console','docs/managed-host'])
    for (const suffix of ['.md','.ko.md'])
      assert.doesNotMatch(read(file+suffix),
        /Ordinary mail to a Dot|Dot으로 보내는 일반 메일|Ask a Dot from the console|콘솔에서 Dot에게 묻기|`ordinary`|send --job \S+ --to dot\d/,file+suffix);
  // Installed Dot texts say "Receive Dot work"; the page and the manual say which switch that is.
  for (const [file,name] of [['docs/setup.md','Use this Dot'],['docs/setup.ko.md','Dot 사용']])
    assert.ok(read(file).split('\n').some(l=>l.includes('Receive Dot work') && l.includes(`**${name}**`)),file);
  const start=JSON.parse(read('host/instructions.json'))['dot/START.md'];
  assert.ok(start.includes('guide:"dot-workers"') && start.includes('role=workers'));
  assert.doesNotMatch(start,/guide:"ordinary"|room-thread|role=sessions/);
});

test('console and setup manuals preserve warnings in both languages', ()=>{
  assert.match(read('docs/console.ko.md'), /두 도구 모두 사용자에게 묻지 않고/);
  assert.match(read('docs/console.md'), /Both tools can perform actions without prompting/);
  assert.match(read('docs/setup.ko.md'), /PC 권한을 추가로 부여하지 마세요/);
  assert.match(read('docs/setup.md'), /Never grant extra PC access/);
  for (const file of ['docs/reference.md','docs/reference.ko.md']) {
    const reference=read(file);
    assert.match(reference, /mail_status.*`guide`.*diagnose: true/);
    assert.match(reference, /agent  add <label> --job <job> \[--bind first\|/);
    assert.match(reference, /dot    enable \| disable <label> --root/);
    assert.doesNotMatch(reference, /guide_retired|field_retired/);
    assert.match(reference, /dot    list \| spawn \| send \| check \| watch \| retire/);
    assert.doesNotMatch(reference, /dot    (?:seed|attach|warm|off) |--workers <effort|persistent/);
    assert.match(reference, /protocols\.dotWorkers: 4/);
    assert.match(reference, /POST \/console\/api\/dot-worker/);
    assert.doesNotMatch(reference, /doctor --ilson <|team   prepare|task   collect|room   finish|legacy sessions list|session open|protocols\.threadSessions/);
  }
  // The models and efforts a worker can be started with, and the two ways to say how many.
  for (const file of ['docs/dot-commands.md','docs/dot-commands.ko.md']) {
    const commands=read(file), row=flag=>commands.split('\n').find(l=>l.startsWith('| `'+flag));
    assert.match(row('--model <model>'), /`gpt-6\.2-astra`.*`gpt-6\.2-sol`.*`gpt-6\.3-astra`/,file);
    assert.match(row('--effort <effort>'), /`low`, `medium`, `high`, `xhigh`, `max`.*`ultra`/,file);
    assert.ok(row('--count <1..8>') && row('--pool <[model:]effort:count,...>'),file);
  }
});

test('the console login help sends a password not set yet to the first setup, and a forgotten one to Security and devices', ()=>{
  const help=html.slice(html.indexOf('id="help-title"'),html.indexOf('</ol>',html.indexOf('id="help-title"')));
  assert.ok(help.includes('<code>Madang.exe</code>'),'Madang.exe');
  // Each case in a clause of its own: before the first setup is done there is no such tab.
  const ko=help.replace(/<[^>]*>/g,''), en=[...help.matchAll(/data-en="([^"]*)"|<code>([^<]*)<\/code>/g)].map(m=>m[1]??m[2]).join('');
  assert.match(ko,/아직 정하지 않았다면 처음 설정 → 마스터 비밀번호 정하기에서 정하고, 잊었다면 이 PC 설정 → 보안과 기기에서/);
  assert.match(en,/If no password has been set yet, set it in First-time setup → Set the master password\. If you forgot it, set a new one in This PC settings → Security and devices\./);
  // A sign-in that finds no password sends to the same place, under the names the app uses for it.
  const missing=/'setup_required'\) return [^;]*;/.exec(read('src/console/app/signin.js.txt'))[0];
  assert.ok(missing.includes('‘처음 설정 → 마스터 비밀번호 정하기’')&&missing.includes('‘First-time setup → Set the master password’'),missing);
  assert.doesNotMatch(missing,/보안과 기기|Security and devices/);
  assert.ok(read('host/ui/wizard.js').includes("tr('처음 설정', 'First-time setup')")&&read('host/ui/tabs/server.js').includes("tr('마스터 비밀번호 정하기', 'Set the master password')"),'the names in the app');
  assert.doesNotMatch(help,/시작 메뉴|Start menu|Madang Settings|보안 및 기기|연결과 시작|Connection and startup|Reset master password|마스터 비밀번호 다시 설정</);
});

test('Dot workers: no Seed, in the card of their Dot, and each can be ended', ()=>{
  const dots=read('host/ui/tabs/dots.js'), work=read('host/ui/tabs/work.js'), consoleErrors=read('src/console/errors.js.txt');
  // No Seed section, routes, codes or wording remain anywhere in This PC settings or the error texts.
  for (const [name,src] of [['dots.js',dots],['work.js',work],['host errors',errors],['console errors',consoleErrors]])
    assert.doesNotMatch(src,/씨앗|\bseeds?\b|dot-seed-|seed_(?:creating|uncertain|not_found)/i,name);
  for (const s of ["tr('작업자 끝내기…', 'End worker…')","tr('작업자 모두 끝내기…', 'End all workers…')"])
    assert.ok(work.includes(s),s);
});

test('the Work Console names the place of a Dot’s settings', ()=>{
  assert.ok(app.includes("place('dot', '이 PC 설정 → Dot', 'This PC settings → Dot')"));
  assert.doesNotMatch(app,/dot-worker-attach|dot-seed-/,'the console never attaches or seeds');
});

test('the Work Console gives Dot workers explicit rows and sends through POST dot-worker', ()=>{
  const fleet=read('src/console/fleet.js.txt'), consoleErrors=read('src/console/errors.js.txt'), page=read('src/console/index.html.txt');
  // One row, one meaning under each Dot, in both languages.
  for (const s of ["t('＋ 새 작업자에게 맡기기', '+ New worker')","t('일은 작업자 한 명에게 바로 갑니다. 고르면 다른 선택은 해제됩니다.', 'A task goes straight to one worker; picking one clears other targets.')",
      "t('상태 묻기', 'Ask status')","t('수신함 코드가 두 번 쓰임', 'Inbox code used twice')",
      "t(' · Dot 응답 대기', ' · waiting for Dot')","t('질문에 답하기', 'Answer')","t('리드가 관리', 'Managed by lead')",
      "t('새 작업자 소환하고 보내기', 'Spawn worker and send')","t('같은 요청 다시 보내기', 'Retry same request')",
      "t('다른 받는 대상을 해제했습니다', 'Cleared other recipients')","'Target availability changed. Pick a target again.'",
      "t('끝내기', 'End')"])
    assert.ok(app.includes(s),s);
  // Nobody writes to the Dot itself.
  assert.doesNotMatch(app,/본체에 직접 메시지|Direct message to/);
  // Requested values are disclosed as unverified in plain words, with the shared connection.
  assert.ok(app.includes('실제로 그 값으로 실행됐는지는 마당이 확인하지 못합니다')&&app.includes('Madang cannot verify what actually runs')&&
    app.includes('의 ChatGPT 연결을 함께 쓰며')&&app.includes('’s ChatGPT connection, managed in '));
  // The saved payload is what a retry sends; a refusal reads its own code first.
  assert.ok(app.includes("request('dot-worker', pending.payload)")&&app.includes('codeText(err.code) || (err.status === 409'));
  assert.ok(fleet.includes('!c.dot &&'),'presets hide while a Dot worker is chosen');
  assert.ok(page.includes('id="dot-config"')&&page.includes('id="dot-model"')&&page.includes('id="dot-effort"'));
  for (const code of ['room_closed','invalid_brief','invalid_body','invalid_workers','policy_changed'])
    assert.ok(consoleErrors.includes("['"+code+"'"),code);
  for (const [file,anchor] of [['docs/console.md','## Dot workers from the console'],['docs/console.ko.md','## 콘솔에서 Dot 작업자에게 맡기기']])
    assert.ok(read(file).includes(anchor)&&/미확인|not verified/.test(read(file)),file);
  for (const file of ['docs/lead-cli.md','docs/lead-cli.ko.md','docs/usage.md','docs/usage.ko.md'])
    assert.match(read(file),/console(?:\.ko)?\.md#/,file);
  assert.match(read('skills/madang/references/dot.md'),/One task per idle worker, (?:Work )?Console ones included/);
});

test('the participants panel lists only who took part in the room', ()=>{
  assert.ok(app.includes('p.engagedIds')&&app.includes('engaged.has(x.id)'));
  assert.ok(app.includes('participantsBox.hidden = !total'));
});
