// Translate host messages at the point of display. Never scan the page or
// substitute substrings in a path, account name, model ID or diagnostic.
(() => {
  'use strict';
  const messages = {
    '작업 공간': 'Workspaces',
    '작업 공간을 사용할 수 있습니다.': 'Your workspaces are ready.',
    '‘프로젝트 없음’을 켜거나 프로젝트 폴더를 추가하세요.': 'Turn on “No project” or add a project folder.',
    '프로젝트 검색 설정을 확인하세요.': 'Check the project discovery settings.',
    '마당 스킬이 이미 최신입니다.': 'The Madang skill is up to date.',
    '이 스킬 폴더는 마당이 관리하지 않습니다. 상태를 새로 고친 뒤 다시 확인하세요.': 'Madang does not manage this skill folder. Refresh the status and check again.',
    '마당 스킬 링크가 아닙니다. 상태를 새로 고친 뒤 다시 확인하세요.': 'This is not a Madang skill link. Refresh the status and check again.',
    '마당 스킬을 복사하지 못했습니다. 스킬 폴더를 확인하세요.': 'Could not copy the Madang skill. Check the skill folder.',
    '마당 스킬을 설치하지 못했습니다. 스킬 폴더를 확인하세요.': 'Could not install the Madang skill. Check the skill folder.',
    '홈 폴더를 확인하세요.': 'Check your home folder.',
    '지침 파일을 찾을 수 없습니다. 마당을 다시 설치하세요.': 'Could not find the instruction files. Reinstall Madang.',
    '지침 파일이 올바르지 않습니다. 마당을 다시 설치하세요.': 'The instruction files are invalid. Reinstall Madang.',
    '설정 링크가 만료되었습니다. 마당 앱 폴더에서 Madang.exe --settings madang://settings/home 을 실행하세요.': 'This settings link has expired. Run Madang.exe --settings madang://settings/home in the Madang app folder.',
    '실행 중인 작업이 있습니다. 작업을 중단해도 되는지 확인한 뒤 다시 시도하세요.': 'Tasks are running. Check that they can be interrupted, then try again.',
    '이렇게 실행한 마당은 여기서 다시 시작할 수 없습니다. 중지한 뒤 마당 앱 폴더의 Madang.exe로 다시 켜세요.': 'Madang started this way cannot restart from here. Stop it, then start it again with Madang.exe in the Madang app folder.',
    '설정 용량을 줄이세요.': 'The settings are too large. Remove some entries and try again.',
    '요청을 처리할 수 없습니다.': 'Could not process the request.',
    '알 수 없는 항목이 있습니다.': 'Unknown setting.',
    '사용할 수 없는 포트입니다.': 'Choose a different port. This one cannot be used in a browser.',
    '설정을 완료하지 못했습니다.': 'Could not finish setup.',
    '요청을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.': 'Could not process the request. Try again shortly.',
    '설정 도우미와 연결되지 않았습니다. 마당 앱에서 설정 화면을 다시 열어 주세요.': 'Could not connect to the setup helper. Reopen Settings from Madang.',
    '지원하지 않는 요청입니다.': 'This request is not supported.',
    '진행 중인 설정이 끝난 뒤 다시 시도하세요.': 'Wait for the current setup step to finish, then try again.',
    '설정을 처리하지 못했습니다. 서버 연결과 입력한 값을 확인하세요.': 'Could not apply the settings. Check the server connection and the values you entered.',
    '설정 내용을 확인하세요.': 'Check your settings.',
    '설정 폴더 경로를 확인하세요.': 'Check the path to the settings folder.',
    '마당 설정 링크를 등록하지 못했습니다. 기존 연결과 설치 경로를 확인하세요.': 'Could not register Madang settings links. Check the existing link association and installation path.',
    '마당 호스트를 시작하지 못했습니다.': 'Could not start Madang Host.',
    '경로를 직접 입력하세요.': 'Enter the path manually.',
    '파일 또는 폴더를 선택하세요.': 'Select a file or folder.',
    '선택 창을 열 수 없거나 대기 시간이 지났습니다. 다시 시도하세요.': 'Could not open the picker, or it timed out. Try again.',
    '자동 시작은 Windows에서 Madang.exe로 실행할 때만 설정할 수 있습니다.': 'Automatic startup is available only when Madang runs from Madang.exe on Windows.',
    '시작프로그램 폴더에 같은 이름의 다른 Madang Host 바로 가기가 있어 자동 시작을 켜지 않았습니다. 그 바로 가기를 직접 확인하세요.': 'Automatic startup is off. Check the existing Madang Host shortcut in the Startup folder. It belongs to another installation or has changed.',
    '시작프로그램 폴더가 링크이거나 찾을 수 없어 자동 시작을 켜지 않았습니다.': 'Automatic startup is off. The Startup folder is a link or is unavailable.',
    '자동 시작 바로 가기를 만들지 못했습니다.': 'Could not create the sign-in shortcut.',
    '브라우저가 열리지 않았습니다. 마당 앱 폴더의 Madang.exe를 다시 실행하세요.': 'The browser did not open. Run Madang.exe in the Madang app folder again.',
    '로컬 서버 설정을 확인하세요.': 'Check your local server settings.',
    '이 PC의 로컬 서버 설정을 확인하세요.': 'Check the local server settings on this PC.',
    '폴더 경로가 너무 길어 로컬 서버를 시작할 수 없습니다. 마당 앱과 데이터 폴더를 경로가 짧은 곳에 두세요.': 'The folder path is too long to start the local server. Keep the Madang app and its data folder at a short path.',
    'Windows 사용자 계정을 확인하세요.': 'Check your Windows user account.',
    'PC 보안 키 파일의 권한을 확인하세요.': 'Check the file permissions for the PC security key.',
    'PC 이름을 확인하세요.': 'Check the PC name.',
    '마당 서버의 HTTPS 주소를 입력하세요.': 'Enter the HTTPS address of your Madang server.',
    '마당 설정 폴더는 프로젝트로 쓸 수 없습니다.': 'The Madang settings folder cannot be used as a project.',
    '요청이 많습니다. 잠시 후 다시 시도하세요.': 'Too many requests. Try again shortly.',
    // Dot status (host/owner-rpc.mjs dotStatusErrors).
    '이 PC에서는 Dot 상태를 확인할 수 없습니다. 주인 계정을 설정한 HTTPS 서버를 저장하세요.': 'This PC cannot check the Dot status. Save an HTTPS server with the owner account set up.',
    '서버 설정이 바뀌었습니다. 화면을 새로 고친 뒤 다시 확인하세요.': 'The server settings changed. Reload this page and check again.',
    'Dot 상태 응답을 확인할 수 없습니다. 서버 버전을 확인하세요.': 'Could not read the Dot status answer. Check the server version.',
    // Dot role changes (host/dots.mjs dotRoleErrors).
    'Dot 역할을 바꾸지 못했습니다. 상태를 새로 고친 뒤 다시 시도하세요.': 'Could not change the Dot role. Refresh the status, then try again.',
    // Deleting a Dot connection (host/dots.mjs dotDisconnectErrors).
    'Dot 연결이나 역할이 바뀌었습니다. 상태를 새로 고친 뒤 다시 확인하세요.': 'The Dot’s connection or role changed. Refresh the status, then check again.',
    '서버가 Dot 연결 삭제를 거절했습니다. 주인 PC 보안 키를 확인하세요.': 'The server refused to delete this Dot connection. Check the owner PC security key.',
    'Dot 연결을 삭제하지 못했습니다. 상태를 새로 고친 뒤 다시 시도하세요.': 'Could not delete the Dot connection. Refresh the status, then try again.',
    'Dot 연결 삭제가 일부만 처리됐을 수 있습니다. 상태를 새로 고쳐 확인하세요.': 'The Dot connection may have been deleted only in part. Refresh the status to check.',
    '주인 PC의 키와 시간을 확인하세요.': 'Check the key and clock on the owner PC.',
    '메모는 60자까지 넣을 수 있습니다.': 'A memo can have up to 60 characters.',
    '그 사이 다른 연결이 이 이름을 썼습니다. 다른 이름을 고르세요.': 'Another connection has taken this name meanwhile. Choose another one.',
    '일손을 열지 못했습니다. 일손 폴더의 Ilson.exe를 실행하세요.': 'Could not open Ilson. Run Ilson.exe in the Ilson folder.',
    '일손을 열지 못했습니다. 일손을 직접 열어 ‘새 연결’을 누르세요.': 'Could not open Ilson. Open Ilson yourself and press ‘New connection’.',
    '보안 상태가 변경되었습니다. 새로 고침 후 다시 확인하세요.': 'Security settings have changed. Refresh and check again.',
    '기존과 다른 비밀번호를 16~128자로 입력하고 다시 확인하세요.': 'Enter and confirm a new password of 16–128 characters. Choose a different password from the current one.',
    '웹 콘솔에서 PC 연결을 승인한 뒤 다시 저장하세요.': 'Approve this PC in the web console, then save again.',
    // Pairing outcomes (host/control.mjs pairErrors).
    '이 서버에 진행 중인 PC 연결 요청이 없습니다. 연결 코드를 다시 받으세요.': 'This server has no pending connection request from this PC. Get a new connection code.',
    '이 PC의 현재 연결 요청과 PC ID가 맞지 않습니다. 화면을 새로 고친 뒤 다시 확인하세요.': 'The PC ID does not match this PC’s current connection request. Reload this page and check again.',
    '아직 서버에서 이 PC 연결이 승인되지 않았습니다. 기존 작업 콘솔에서 PC ID와 연결 코드로 승인한 뒤 다시 확인하세요.': 'The server has not approved this PC yet. Approve it with the PC ID and connection code in the existing work console, then check again.',
    '연결 코드가 승인되지 않은 채 만료되었습니다. 새 연결 코드를 받으세요.': 'The connection code expired before it was approved. Get a new connection code.',
    '마당 서버에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.': 'Could not reach the Madang server. Check the address and your network.',
    '도구 설정을 확인하세요.': 'Check the tool settings.',
    '서버가 요청을 거절했습니다. 연결 권한을 확인하세요.': 'The server rejected the request. Check your connection permissions.',
    '마당 서버 응답을 확인할 수 없습니다. 주소와 서버 버전을 확인하세요. 회사나 호텔의 네트워크라면 브라우저에서 서버 주소를 열어 로그인 페이지가 나오는지 보세요.': 'Could not verify the Madang server response. Check the address and server version. On the network of a company or a hotel, open the server address in a browser and see whether a sign-in page appears.',
    '보안 요청을 확인하세요.': 'Check the security request.',
    '마당 콘솔이 관리하는 PC 에이전트 키는 키 관리에서 취소할 수 없습니다.': 'PC agent keys managed by the Madang console cannot be revoked in Key management.',
    '로컬 리드 설정 또는 접근 권한을 확인하세요.': 'Check the local lead settings or access permissions.',
    '이 PC가 이 서버의 주인 PC로 등록되어 있지 않습니다. Cloudflare에 로그인해 다시 등록하세요.': 'This PC is not registered as the owner PC of this server. Sign in to Cloudflare and register it again.',
    '이 PC가 이 서버의 주인 PC로 등록되어 있지 않습니다. Cloudflare에 로그인해 다시 등록하세요. 이 PC의 시계가 맞는지도 확인하세요.': 'This PC is not registered as the owner PC of this server. Sign in to Cloudflare and register it again. Check that this PC’s clock is right, too.',
    '서버를 다시 선택하세요.': 'Choose the server again.',
    '이 Worker는 마당 서버가 아닙니다. 서버를 다시 선택하세요.': 'This Worker is not a Madang server. Choose the server again.',
    '서버가 새 키를 아직 받지 못했습니다. 잠시 뒤 다시 시도하세요.': 'The server has not taken the new key yet. Try again in a moment.',
    '주인 계정을 설정한 PC에서 진행하세요.': 'Use the PC where you set up the owner account.',
    '현재 서버 주소를 확인하세요.': 'Check the current server address.',
    // Master password handoff (host/control.mjs ownerErrors).
    '서버 설정이 바뀌었습니다. 화면을 새로 고친 뒤 다시 시도하세요.': 'The server settings changed. Reload this page and try again.',
    '서버가 변경되었습니다. 보안 설정을 다시 여세요.': 'The server has changed. Reopen Security settings.',
    '서버를 다시 선택하고 연결하세요.': 'Select the server again and reconnect.',
    '도구와 프로젝트를 확인하세요.': 'Check the tools and projects.',
    '이 PC 권한을 확인하세요.': 'Check this PC’s permission.',
    '도구 이름 또는 중복된 ID를 확인하세요.': 'Check the tool names and make sure each ID is unique.',
    '실행 중인 작업이 끝난 뒤 설정을 저장하세요.': 'Wait for running tasks to finish before saving settings.',
    '설정이 다른 창에서 바뀌었습니다. 화면을 새로 고친 뒤 다시 저장하세요.': 'The settings were changed in another window. Reload this page and save again.',
    'PC 연결에 실패했습니다. 서버와 도구 설정을 확인하세요.': 'Could not connect this PC. Check the server and tool settings.',
    '이미 연결된 서버입니다. 저장한 서버를 선택하세요.': 'This server is already connected. Select it from your saved servers.',
    '이미 처리됐거나 만료된 요청입니다.': 'This request has already been handled or has expired.',
    '먼저 서버를 선택하세요.': 'Select a server first.',
    '먼저 PC 설정을 저장하세요.': 'Save the PC settings first.',
    '서버가 이 PC의 연결을 받지 않습니다. ‘연결과 시작 → 서버 옮기기’에서 서버에 다시 참여하세요.': 'The server does not accept this PC. Join the server again under ‘Connection and startup → Move servers’.',
    '마당 서버에 연결할 수 없습니다. 인터넷 연결과 서버가 켜져 있는지 확인하세요. 저절로 다시 시도합니다.': 'Cannot reach the Madang server. Check the internet connection and that the server is running. Madang keeps trying by itself.',
    '프로젝트': 'Projects',
    '실행 파일을 찾았습니다. 로그인은 첫 작업에서 확인됩니다.': 'The program was found. Its sign-in is checked on the first task.',
    '실행 파일과 홈 폴더를 확인하세요.': 'Check the executable and home folder.',
    '에이전트': 'Agents',
    '이 PC에서 일할 에이전트가 없습니다. ‘이 PC 에이전트’에서 추가하고 켜세요.': 'No agent works on this PC yet. Add one under ‘This PC agents’ and turn it on.',
    '일할 에이전트가 없습니다. ‘이 PC 에이전트’에서 추가하거나 ChatGPT Dot을 연결하세요.': 'No agent to do the work yet. Add one under ‘This PC agents’ or connect a ChatGPT Dot.',
    '실행 인자 목록이 올바르지 않습니다.': 'The launch arguments are invalid.',
    '도구 이름과 ID를 확인하세요.': 'Check the tool name and ID.',
    '실행 파일과 홈은 PC의 절대 경로로 지정하세요.': 'Use absolute paths on this PC for the executable and home folder.',
    '실행 파일(.exe) 또는 Pi의 CLI JS 파일을 선택하세요.': 'Choose an executable (.exe) or the JavaScript file for the Pi CLI.',
    '모델 ID와 목록을 확인하세요. 최대 64개까지 등록할 수 있습니다.': 'Check the model IDs and list. You can add up to 64 models.',
    '수동 모델 설정을 확인하세요.': 'Check your manual model settings.',
    '기본 모델과 추론 수준을 직접 지정한 모델을 포함해 최대 64개까지 등록할 수 있습니다.': 'You can add up to 64 models, including the default model and models with custom reasoning levels.',
    '실행 파일 또는 홈 폴더를 찾을 수 없습니다.': 'Could not find the executable or home folder.',
    'Pi 로그인에는 제공자/모델 형식의 모델 ID 또는 --provider 인자가 필요합니다.': 'To sign in to Pi, use a model ID in provider/model format or set the --provider argument.',
    '로그인 프로그램을 시작할 수 없습니다.': 'Could not start the sign-in program.',
    '로그인 프로그램이 오류로 바로 끝났습니다. 터미널에서 이 도구에 직접 로그인해 까닭을 확인하세요.': 'The sign-in program ended at once with an error. Sign in to this tool from a terminal to see why.',
    '로그인을 시작했습니다. 브라우저에서 완료한 뒤 모델을 다시 불러오세요.': 'Sign-in started. Finish in your browser, then reload the models.',
    '로그인했습니다.': 'Signed in.',
    '에이전트 시작 중': 'Starting the agent',
    '에이전트가 올바른 형식의 결과를 반환하지 않았습니다.': 'The agent returned a result in an unexpected format.',
    '실행 제한 시간을 초과했습니다.': 'The task exceeded its time limit.',
    '에이전트 실행에 실패했습니다. PC에서 도구 설치, 로그인, 모델과 추론 수준을 확인하세요.': 'Could not run the agent. On the PC, check the tool installation, sign-in, model and reasoning level.',
    'Claude Code 도구 사용 중': 'Claude Code is using a tool',
    'Claude Code 추론 중': 'Claude Code is reasoning',
    'Claude Code 응답 작성 중': 'Claude Code is writing a response',
    'Claude Code 작업 중': 'Claude Code is working',
    'Codex 작업 중': 'Codex is working',
    'Pi 파일 확인 중': 'Pi is checking files',
    'Antigravity 파일 확인 중': 'Antigravity is checking files',
    '먼저 Cloudflare에 로그인하세요.': 'Sign in to Cloudflare first.',
    'Cloudflare 로그인을 완료하지 못했습니다. 브라우저에서 승인을 마친 뒤 다시 시도하세요.': 'Could not sign in to Cloudflare. Finish approval in your browser and try again.',
    '같은 이름의 Worker가 이미 있습니다. 다른 이름을 선택하세요.': 'A Worker with this name already exists. Choose another name.',
    'Cloudflare 대시보드의 Workers & Pages에서 workers.dev 하위 도메인을 설정한 뒤 다시 시도하세요.': 'Set up a workers.dev subdomain under Workers & Pages in the Cloudflare dashboard, then try again.',
    'Cloudflare 작업이 진행 중입니다. 잠시 후 다시 시도하세요.': 'A Cloudflare operation is in progress. Try again shortly.',
    'Cloudflare 작업을 취소했습니다.': 'Cloudflare operation canceled.',
    'Cloudflare 설정을 준비하지 못했습니다. 설치 파일과 설정 폴더를 확인하세요.': 'Could not prepare Cloudflare setup. Check the installation files and settings folder.',
    '사용할 수 있는 Cloudflare 계정이 없습니다. 계정 권한을 확인하세요.': 'No Cloudflare accounts are available. Check your account permissions.',
    'Cloudflare 계정 권한을 확인하고 다시 로그인하세요.': 'Check your Cloudflare account permissions and sign in again.',
    'Worker 빌드에 실패했습니다. 설치 파일을 확인하세요.': 'Could not build the Worker. Check the installation files.',
    'Worker 번들을 확인할 수 없습니다.': 'Could not verify the Worker bundle.',
    '배포 기록을 읽지 못했습니다. 다른 Worker 이름을 선택하세요.': 'Could not read the deployment history. Choose a different Worker name.',
    'Cloudflare 계정을 선택하세요.': 'Select a Cloudflare account.',
    'Worker 이름은 영문 소문자, 숫자, 하이픈으로 1~63자로 입력하세요. 앞뒤 하이픈은 사용할 수 없습니다.': 'Use 1–63 lowercase letters, digits or hyphens for the Worker name. Start and end with a letter or digit.',
    '배포용 보안 키를 다시 생성하세요.': 'Generate a new deployment key.',
    '로그인한 Cloudflare 계정을 다시 선택하세요.': 'Reselect the Cloudflare account you used to sign in.',
    '첫 배포가 활성화되지 않았습니다. Cloudflare 대시보드에서 Worker 배포 상태를 확인하세요.': 'The first deployment is not active. Check the Worker deployment status in the Cloudflare dashboard.',
    'Cloudflare KV 저장소를 확인할 수 없습니다.': 'Could not verify the Cloudflare KV namespace.',
  };

  // Dot worker refusals arrive as codes. Each code has one Korean text and one English text.
  const workerCodes = {
    room_closed: ['방이 닫혔습니다. 열린 방을 고르세요.', 'The room is closed. Choose an open room.'],
    worker_busy: ['작업자가 작업 중이거나 시작 중입니다. 끝난 뒤 다시 시도하거나, 멈춰야 하면 하던 일을 끊고 끝내세요.', 'The worker is working or still starting. Try again after it finishes, or cut off its work and end it if it must stop.'],
    worker_changed: ['그 사이 작업자 상태가 바뀌었습니다. 새로 고침 뒤 다시 확인하세요.', 'The worker changed in the meantime. Refresh and check again.'],
    worker_not_found: ['작업자를 찾지 못했습니다. 새로 고침 뒤 다시 확인하세요.', 'The worker was not found. Refresh and check again.'],
    worker_expected_required: ['하던 일을 끊고 끝내려면 확인한 작업자 상태와 현재 작업 ID가 함께 필요합니다. 목록을 새로 고친 뒤 다시 시도하세요.', 'Ending a busy worker needs the worker state and current operation ID it was decided on. Refresh the list and try again.'],
    worker_id_required: ['끝낼 작업자 ID가 필요합니다.', 'A worker ID is needed to end it.'],
    worker_selector_required: ['작업자 하나를 고르거나 방 전체를 지정하세요.', 'Choose one worker, or name the whole room.'],
    worker_limit: ['이 서버의 보내기 한도(시간당 보내기 수, 하루 바이트 수, 저장 공간 상한)에 닿았습니다. 한도가 풀린 뒤 다시 시도하세요.', 'The owner PC’s send quota on this server is reached (sends per hour, bytes per day or the storage cap). Try again once the quota frees up.'],
    worker_controller_refused: ['이 작업자를 다룰 권한이 없습니다.', 'You are not allowed to manage this worker.'],
    worker_lease_required: ['이 방의 리드 키(24시간)가 필요합니다. 리드 세션에서 doctor --job으로 다시 확인하세요.', 'This needs a lead key (24h) for the room. Check again with doctor --job in the lead session.'],
    worker_answer_invalid: ['답할 질문이나 차단이 이 작업자의 현재 작업에 없습니다.', 'The worker’s current task has no question or block to answer.'],
    worker_generation_mismatch: ['현재 전달 세대와 맞지 않는 응답입니다.', 'The reply does not match the current dispatch.'],
    dot_not_single: ['Dot 연결이 정확히 하나이고 대기 중인 승인이 없어야 합니다.', 'The Dot needs exactly one connection and no pending approval.'],
    dot_role_incompatible: ['이 Dot은 ‘Dot 사용’이 꺼져 있습니다. 서버 PC의 이 PC 설정 → Dot에서 켜세요.', 'This Dot is turned off. Turn on ‘Use this Dot’ in This PC settings → Dot on the server PC.'],
    dot_required: ['Dot 라벨이 필요합니다.', 'A Dot label is needed.'],
    binding_drift: ['그 사이 Dot 연결이나 역할이 바뀌었습니다. 이 PC 설정 → Dot에서 상태를 새로 고친 뒤 다시 시도하세요.', 'The Dot connection or role changed in the meantime. Refresh This PC settings → Dot and try again.'],
    task_scope_required: ['작업 범위가 없어 맡기지 않았습니다. 목적, 볼 자료, 허용할 도구와 행동을 한 줄로 적으세요.', 'Nothing was sent: the task states no scope. Give its purpose, material, allowed tools and actions in one line.'],
    dot_unknown: ['이 서버에 없는 Dot입니다. 새로 고침 뒤 다시 확인하세요.', 'This server has no such Dot. Refresh and check again.'],
    dot_takes_no_work: ['Dot 본체에는 일을 보낼 수 없습니다. Dot 작업자에게 맡기세요.', 'A Dot itself takes no work. Give it to a Dot worker.'],
    worker_control_pending: ['앞선 요청을 Dot이 아직 처리하고 있습니다. 끝난 뒤 다시 시도하세요.', 'The Dot is still handling an earlier request. Try again once it finishes.'],
    worker_controls_paused: ['서버에서 Dot 작업이 잠시 멈춰 있습니다. 풀린 뒤 다시 시도하세요.', 'Dot work is paused on the server. Try again once it resumes.'],
    quota_insufficient_for_reservation: ['서버의 보내기 한도가 부족합니다. 한도가 풀린 뒤 다시 시도하세요.', 'The server’s send quota is too low right now. Try again once it frees up.'],
    invalid_request: ['요청이 올바르지 않습니다. 새로 고침 뒤 다시 시도하세요.', 'The request is not valid. Refresh and try again.'],
    outside_scope: ['이 작업자의 방 밖입니다.', 'This is outside the worker’s room.'],
    request_conflict: ['같은 요청 번호에 다른 내용이 이미 있습니다. 새 요청 번호를 쓰거나 처음과 같은 내용으로 다시 시도하세요.', 'The same request ID already carries different content. Use a new request ID or retry with exactly the same content.'],
    owner_proof_required: ['이 PC의 소유자 확인이 필요합니다. 설정을 새로 고친 뒤 다시 시도하세요.', 'Owner proof from this PC is required. Refresh Settings and try again.'],
    outcome_unknown: ['결과를 확인하지 못했습니다. 다시 보내지 말고 새로 고침해 상태를 확인하세요.', 'The outcome could not be confirmed. Do not resend; refresh and check the state.'],
  };
  for (const [ko, enText] of Object.values(workerCodes)) if (!Object.hasOwn(messages, ko)) messages[ko] = enText;
  window.madangWorkerError = code => {
    const pair = typeof code === 'string' && Object.hasOwn(workerCodes, code) ? workerCodes[code] : null;
    if (!pair) return window.madangEnglish === true ? 'Madang could not handle the request.' + (typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? ' (' + code + ')' : '')
      : '마당이 요청을 처리하지 못했습니다.' + (typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? ' (' + code + ')' : '');
    return window.madangEnglish === true ? pair[1] : pair[0];
  };

  window.madangError = text => {
    if (typeof text !== 'string') return text;
    if (window.madangEnglish !== true) return text;
    if (Object.hasOwn(messages, text)) return messages[text];
    let match = /^(\d+)개 프로젝트를 찾았습니다\.$/.exec(text);
    if (match) return 'Found ' + match[1] + (match[1] === '1' ? ' project.' : ' projects.');
    match = /^([^\p{Cc}\p{Cf}\\/]{1,100}) 실행 중$/u.exec(text);
    if (match) return 'Running ' + match[1];
    match = /^Cloudflare 요청에 실패했습니다( \(-?\d+\))?\. 잠시 후 같은 이름으로 다시 시도하세요\.$/.exec(text);
    if (match) return 'Cloudflare request failed' + (match[1] || '') + '. Try again shortly with the same name.';
    match = /^(Codex|Claude Code|Antigravity|Pi)(.*)$/.exec(text);
    if (!match) return text;
    const [, tool, detail] = match;
    if (detail === '에서 지원하는 추론 수준을 선택하세요.') return 'Choose a reasoning level supported by ' + tool + '.';
    if (detail === '의 모델별 추론 수준을 확인하세요.') return 'Check the reasoning levels for each ' + tool + ' model.';
    const args = /^에서 허용하는 실행 인자와 값을 확인하세요\. (--[a-z-]+(?:, --[a-z-]+)*)$/.exec(detail);
    return args ? 'Check the launch arguments and values for ' + tool + '. Allowed options include ' + args[1] + '.' : text;
  };
})();
