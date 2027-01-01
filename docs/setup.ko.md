[English](setup.md) | **한국어**

# 설정

[madang](../README.ko.md) · [시작하기](start.ko.md) · **설정** · [에이전트 연결](connect-agents.ko.md) · [방에서 작업하기](usage.ko.md) · [참고 자료](reference.ko.md) · [개발](development.ko.md)

**Windows 앱을 쓰나요?** [처음 설정하기](console-host.ko.md#처음-설정하기)에서 셸 명령 없이 로컬 또는 Cloudflare 서버를 만들거나 기존 서버에 연결하세요. 이 문서는 소스에서 직접 설치하는 방법을 다룹니다. 짧게 시험하려면
[시작하기](start.ko.md)를 따라 하세요.

아래 두 소스 설치 방식에는 Node.js 24.2 이상과 소스 폴더에서 실행한 `npm ci`가 필요합니다. Windows 앱은 Node.js를 포함하므로 `npm ci`가 필요 없습니다. npm이 `allowScripts`에 esbuild postinstall이
없다고 경고해도 Worker 모의 배포나 로컬 서버 빌드가 성공하면 무시해도 됩니다.

| | Cloudflare의 [Worker](#worker) | [로컬 서버](#로컬-서버) |
|---|---|---|
| 필요한 것 | Cloudflare 계정(Workers Free로 충분)과 Bash. Windows에서는 Windows용 Node.js와 Git Bash를 쓰고 WSL은 피하세요. | PC에서만 쓰면 계정 불필요 |
| PC가 꺼져 있을 때 | 메일과 깨우기 이벤트가 계속 동작([PC가 필요한 일](console-host.ko.md#주소-그리고-pc가-꺼져-있을-때)) | 사용할 수 없음. 구독과 권한이 유효할 때만 대기 중인 전달을 재개 |
| 우편함과 권한 보관 위치 | Cloudflare | 서버의 `storage` 폴더 |
| 공개 주소 | 무료 workers.dev 주소. 자체 도메인은 선택 | 없음. [공개](#공개-로컬-서버고급)하지 않으면 ChatGPT가 접속할 수 없음 |

## 먼저 확인할 사항

다른 사람의 설치를 돕는다면 로그인과 비밀 값 입력은 소유자가 직접 하게 하세요.

- **Cloudflare:** 계정 이름과 ID(소유자가 브라우저로 로그인), workers.dev 하위 도메인이나 사용자 지정 도메인,
  Worker 이름, [Dot 라벨](#dot-라벨), 소유자 비밀번호, [클라이언트](#클라이언트) 폴더 안의 루트 키 위치.
- **로컬:** 새 서버·클라이언트 폴더, 포트, [Dot 라벨](#dot-라벨), ChatGPT를 쓴다면 호스트 이름, 비공개 터널 토큰,
  외부 HTTPS 허용, 로그인 시 자동 시작 여부.
- **공통:** [설치 폴더](#설치본), ChatGPT 계정이나 워크스페이스마다 Dot 라벨 하나와 승인한 [커넥터](#chatgpt)와 구독 하나,
  PC 접근이 필요하면 별도의 [일손 연결](#ilson-설정).
- **회사 네트워크라면:** 마당은 Windows가 믿는 인증서를 함께 믿습니다. 회사가 HTTPS를 읽으려고 넣은 인증서도 그렇습니다.
  로그인을 요구하는 프록시나 네트워크는 먼저 해결해야 합니다. 이 PC 설정과 명령이 그중 무엇이 막는지 알려 줍니다.

## Dot 라벨

소유자가 연결을 허용할 때 그 연결의 **Dot 라벨**을 고릅니다. 라벨은 그 연결의 제어 이벤트와 구독 대상을 가리킵니다. 일은 Dot 라벨이 아니라 작업자에게 보내세요. 라벨에 직접 보내는 일반 메일은 `dot_takes_no_work`로 거절됩니다. 숫자는 권한과 무관합니다. 비어 있는
가장 앞 번호(`dot1`, `dot2`, …)를 권하니 그대로 두거나 다른 빈 라벨을 고르면 됩니다. 연결한 뒤에는 라벨을 바꿀 수 없습니다. 같은 계정을 다시
연결할 때는 [연결 교체](#연결-교체)를 보세요. 일손 작업자는 Dot 라벨이 아닌 자기 에이전트 ID를 씁니다.

- `DOT_LABELS`는 서로 다른 라벨 1~100개를 쉼표로 이은 문자열입니다. 예: `"DOT_LABELS": "dot1,team"`. 연결 창과 로그인
  화면이 이 순서로 권합니다. `status --root`의 `dots`에는 연결이 있는 라벨만 나옵니다.
- 라벨은 [에이전트 라벨 형식](reference.ko.md#키)을 따르고 대소문자를 구분하며 그곳의 예약 이름은 쓸 수 없습니다.
- 값이 없거나 빈 문자열이면 `dot1`부터 `dot99`까지, 맨 끝에 `dot`을 씁니다. 대부분은 비워 두면 됩니다. 라벨 양쪽 공백은 무시합니다. 빈 항목이나
  잘못된 값이 있으면 로컬 서버가 시작하지 않고 Worker는 요청을 거부합니다.
- 운영 중인 서버의 목록을 바꾸려면 [업데이트](#업데이트)를 따르세요.

## Worker

소스 폴더에서 Bash로 작업하세요. `wr.sh`는 셸의 Cloudflare 토큰과 계정 변수를 지우고, Wrangler는 저장된 로그인을
계속 씁니다.

```sh
npm ci
bash wr.sh login
bash wr.sh whoami
```

다른 명령보다 먼저 소유자와 계정 이름과 ID를 확인하세요. 계정이 없으면 멈추세요. 로그인한 계정이 여럿이면 확인한 ID를
`wrangler.local.json` 최상위 `"account_id"`에 넣으세요. Workers & Pages에서 workers.dev 하위 도메인을 찾아
`vars.PUBLIC_ORIGIN`을 `https://<worker-name>.<subdomain>.workers.dev`나 사용자 지정 HTTPS 출처로 정하세요. 경로와 끝 슬래시는 넣지 않습니다.

```sh
cp -n wrangler.local.example.json wrangler.local.json
# Edit the local file. Set name, account_id if needed, and vars.PUBLIC_ORIGIN.
# Follow “Dot labels” above for vars.DOT_LABELS. Temporarily set "kv_namespaces": [].
bash wr.sh kv namespace create OAUTH_KV --no-update-config
```

출력된 ID로 `[]`를 `[{"binding":"OAUTH_KV","id":"<kv-namespace-id>"}]`로 바꾸세요. `wr.sh`는 실행할 때마다 추적하지 않는
로컬 파일을 `wrangler.jsonc` 위에 병합하고(배열은 통째로 교체, 남은 꺾쇠괄호 자리표시자는 거부)
`.wrangler.merged.json`을 Wrangler에 넘깁니다. 로컬 파일만 수정하세요.

오프라인으로 빌드해 `OAUTH_KV`, `PUBLIC_ORIGIN`, `DOT_LABELS` 등 표시된 바인딩을 확인하세요. 설치된 Wrangler를 쓰며
사용 통계와 업데이트 안내를 끕니다. 로컬 Wrangler 시험은 [테스트](development.ko.md#테스트)를 보세요.

```sh
node wr-config.mjs &&
  WRANGLER_HIDE_BANNER=true WRANGLER_SEND_METRICS=false \
  WRANGLER_SEND_ERROR_REPORTS=false WRANGLER_NO_SKILLS_UPDATE_PROMPTS=true \
  node node_modules/wrangler/bin/wrangler.js deploy --dry-run --config .wrangler.merged.json
```

소유자가 프롬프트에 강력한 비밀번호를 입력하고, 마스터 비밀번호를 정하기 전까지 ChatGPT 승인에 쓰도록 보관합니다.
Wrangler가 Worker를 만들지 물으면 먼저 이름을 확인하세요.

```sh
bash wr.sh secret put OWNER_PASSPHRASE
```

지금 [클라이언트](#클라이언트) 파일 두 개를 만들고 `client`를 그 폴더로 지정하세요. 리디렉션은 루트 키를 출력하지 않고 넘깁니다.

```sh
client="$HOME/.madang/client"
bash wr.sh secret put PC_KEY < "$client/pc-key" && bash wr.sh deploy
```

출력된 URL이 사용할 주소와 다르면 `vars.PUBLIC_ORIGIN`과 클라이언트의 `url`을 고쳐 다시 배포하세요. `issuer`가
`PUBLIC_ORIGIN`과 정확히 같은지 확인한 뒤 [클라이언트 확인](#클라이언트)을 실행하세요.

```sh
curl -fsS "<PUBLIC_ORIGIN>/.well-known/oauth-authorization-server"
```

## 로컬 서버

소스 폴더에서 PowerShell을 쓰세요. 서버는 언제나 소스 폴더에서 실행합니다.

1. `npm ci`를 실행하세요.
2. `node server.mjs init --client-home "$HOME\.madang\client"`를 실행하세요. 두 폴더 모두 새 폴더여야 하며 경로만 출력합니다.
   서버 홈 기본값은 `~/.madang/server`입니다. `~/.madang` 안에서는 이 두 폴더만 정확히 쓸 수 있고, 다른 서버·클라이언트
   폴더는 그 밖에 두며 서로 겹치지 않게 하세요. 다른 서버 홈은 모든 서버 명령에 `--home <dir>`을 붙이거나
   `MADANG_SERVER_HOME`을, 다른 포트는 init에서 `--port <port>`를 쓰세요(아래 8787을 바꿉니다). Windows에서는 서버 폴더와
   소스 폴더를 경로가 짧은 곳에 두세요. 경로가 아주 길면 서버를 실행할 수 없습니다. 필요하면 처음 시작하기
   전에 출력된 `settings.json`에서 `DOT_LABELS`를 정하세요.
3. 소유자가 Ctrl+C를 누를 수 있는 콘솔에서 `node server.mjs start`를 포그라운드로 실행하세요(`server.mjs stop`이나 PID
   파일은 없습니다). 다른 창의 `node server.mjs status`는 리스너와 런타임만 확인하고 저장소 상태는 확인하지 않습니다.
   명령 목록은 `node server.mjs --help`입니다. [런타임 점검과 종료](reference.ko.md#런타임-점검과-종료)를 보세요.
4. 일손 작업자 세션이 아니라 소유자가 직접 연 두 번째 셸에서 `init`이 만든 클라이언트를 먼저 선택하세요. `--client-home`을 기본값과 다르게 지정했다면 모든 클라이언트 셸의 `MADANG_HOME`을 그 폴더로 설정합니다. `MADANG_URL`과 `MADANG_KEY_FILE`은 설정하지 않은 채 [클라이언트 확인](#클라이언트)을 실행하세요.

   ```powershell
   node madang.mjs status --root
   ```

   생성된 루프백 URL(기본값 `http://127.0.0.1:8787/mcp`)은 [서버를 공개](#공개-로컬-서버고급)하더라도 유지하세요. 일손 작업자에게는 [이름으로 등록한 메일 프로그램](connect-agents.ko.md#연결마다-메일-프로그램을-이름으로-한-번-등록하기)이 필요합니다.
5. 백업하거나 옮기려면 서버를 멈추고 서버 홈 전체(`settings.json`, `secrets.json`, `storage`)를 아직 없는 비공개 폴더에 복사하세요.
   예: `Copy-Item -Recurse "$HOME\.madang\server" "$HOME\madang-server-$(Get-Date -Format yyyyMMdd-HHmmss)"`. 이미 있는 백업
   폴더에 복사하면 그 안에 폴더가 하나 더 생기고, 서버는 바깥쪽의 예전 백업으로 켜집니다. 새 PC에서 `npm ci`와
   `node server.mjs start --home <copied-folder>`를 실행한 뒤 최근 메일이 있는지 확인하세요. 클라이언트 폴더는 따로 옮기고, 필요하면
   `MADANG_HOME`을 설정하세요. 공개 서버라면 터널 토큰도 옮기고 터널이 새 리스너를 가리키게 하세요. 한 곳에서만 실행하세요.

### 공개 로컬 서버(고급)

소스에서 마당을 실행하고 도메인과 터널을 직접 관리하는 사람만 보세요. Windows 앱에는 필요 없고 앱에서 제공하지도 않습니다.
ChatGPT나 휴대폰을 쓰려면 [Worker](#worker)가 더 간단합니다. 도메인도 터널도 필요 없습니다.

**Cloudflare Tunnel을 쓰세요.** 마당은 Cloudflare가 붙여 주는 접속자 주소로 비밀번호 오류 횟수를 접속자마다 제한합니다.
다른 터널에서는 접속자를 확실히 구분할 수 없어 이 제한이 제대로 작동하지 않습니다.

1. 고정된 공개 HTTPS 주소를 정하세요. Cloudflare Zero Trust
   대시보드에서 원격 관리 **Cloudflared** 터널을 만들고, 토큰을 비공개 파일 `$HOME\madang-tunnel-token`에 저장하고
   ([클라이언트](#클라이언트) 폴더처럼 보호), `mail.example.com` 같은 공개 호스트 이름을 서비스 **HTTP**, 대상
   `127.0.0.1:8787`, **HTTP Host Header** 비움으로 추가하세요. 어떤 터널이든 원래 Host 헤더를 유지하고 모든 경로를 전달해야 합니다.
   서버를 멈추고 `settings.json`의 `PUBLIC_ORIGIN`을 `https://mail.example.com`으로 정한 뒤(같은 파일에 `bind`, `port`,
   `ALLOWED_CLIENT_DOMAINS`, `CALLBACK_HOSTS`, `DCR_ENABLED`, `CONSOLE_ENABLED`, [`DOT_LABELS`](#dot-라벨)도 넣을 수 있으며
   `bind`는 루프백으로 둡니다)
   다시 시작하세요. 다른 창에서 `cloudflared tunnel run --token-file "$HOME\madang-tunnel-token"`을 실행하고
   `(Invoke-RestMethod https://mail.example.com/.well-known/oauth-authorization-server).issuer`가 공개 출처인지 확인하세요.
2. 소유자가 서버의 `secrets.json`에서 `OWNER_PASSPHRASE`를 직접 복사합니다. 에이전트는 절대 출력하지 않습니다. 직접
   정하려면 서버를 멈추고 그 값만 강력하고 비어 있지 않은 JSON 문자열로 바꾼 뒤 다시 시작하세요. 외부 HTTPS를 허용한
   채 서버와 터널을 계속 실행하고 `https://mail.example.com/mcp`로 [ChatGPT](#chatgpt)를 따르세요.
3. Windows 로그인 시 시작하려면 `shell:startup`에 따옴표로 감싼 전체 경로의 바로 가기를 만드세요(필요하면 `--home` 추가).

   ```text
   "C:\Program Files\nodejs\node.exe" "C:\Projects\madang\server.mjs" start
   "C:\Tools\cloudflared.exe" tunnel run --token-file "C:\Users\Alex\madang-tunnel-token"
   ```

## 클라이언트

`madang.mjs`는 `MADANG_HOME`을 지정하면 그 폴더를, 지정하지 않으면 `~/.madang/client`를 씁니다. `init --client-home`을 썼다면
생성된 파일을 그대로 두고 클라이언트 확인으로 넘어가세요. Worker에는 **새** 폴더를 만들고 한 줄짜리 비공개 파일 두 개를 두세요.

- `url`: `PUBLIC_ORIGIN`에 `/mcp`를 붙인 주소. 예: `https://<name>.<account>.workers.dev/mcp`. 호스트가 `PUBLIC_ORIGIN`의
  호스트와 정확히 같아야 하며, 다르면 Worker가 HTTP 401로 답합니다.
- `pc-key`: `PC_KEY`와 같은 값(32자 이상).

Windows에서는 본인 계정만 읽을 수 있는 폴더를 만드세요(출처를 바꾸세요).

```powershell
$origin = 'https://mail.example.com'
$client = "$HOME\.madang\client"
& {
  New-Item -ItemType Directory -Path $client -ErrorAction Stop | Out-Null
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  icacls.exe $client /inheritance:r /grant:r "*$($sid):(OI)(CI)F"
  if ($LASTEXITCODE -ne 0) { throw 'Cannot secure client folder' }
}
```

macOS나 Linux에서는 다음과 같습니다.

```sh
origin='https://mail.example.com'
client="$HOME/.madang/client"
mkdir -p -m 700 "$HOME/.madang"
mkdir -m 700 "$client"
```

실패했다면 멈추세요. 같은 창에서 두 파일을 만들고(난수 32바이트를 base64url로 인코딩하며 기존 파일은 덮어쓰지 않음)
[Worker](#worker)로 돌아가 `PC_KEY`를 설정하고 배포하세요.

```powershell
node -e "
const [dir, origin] = process.argv.slice(1)
const save = (name, value) => require('node:fs').writeFileSync(
  require('node:path').join(dir, name), value + '\n', {flag: 'wx', mode: 0o600})
save('url', origin + '/mcp')
save('pc-key', require('node:crypto').randomBytes(32).toString('base64url'))
" "$client" "$origin"
```

**클라이언트 확인.** 일손 작업자 세션에서는 `--root`가 거절되므로 소유자가 직접 연 셸을 쓰세요. `MADANG_URL`과 `MADANG_KEY_FILE`을 설정하지 않은 채 `node madang.mjs status --root`를 실행해
`principal: "pc"`가 나오는지 확인하세요. 키는 파일에서만 읽으며 인수로 받거나 출력하지 않습니다.
이 문서들의 `node madang.mjs`는 경로로 실행하는 클라이언트를 뜻합니다.

| 변수 | 의미 | 기본값 |
|---|---|---|
| `MADANG_HOME` | `url`, `pc-key`, `keys/`, `bindings/`, 감시 커서, `dot-intents.sqlite`(다시 실행할 때 쓰는 `dot` 명령의 요청 기록)가 있는 클라이언트 폴더 | `~/.madang/client` |
| `MADANG_URL` | `url` 파일 대신 쓸 엔드포인트 | |
| `MADANG_KEY_FILE` | 루트 키 파일 | `<home>/pc-key` |
| `MADANG_AGENT` | 설정된 라벨([명령이 사용하는 키](reference.ko.md#명령이-사용하는-키)) | |
| `MADANG_ARCHIVE_DIR` | `archive`와 `room archive`가 메일을 저장하는 위치 | `madang.mjs` 옆의 `archive` |

## 설치본

처음 설치할 때는 저장소 밖의 아직 없는 절대 경로를 고르세요. 미리보기는 실제 설치와 같은 기준으로 파일 충돌을 검사하되 파일을 쓰지 않습니다. 그 위치의 설치본을 업데이트할 때만 기존 경로를 다시 쓰세요.

```sh
node install.mjs --target "/absolute/path/to/madang" --dry-run
node install.mjs --target "/absolute/path/to/madang"
```

`node install.mjs --config install.local.json`은 `target`에서 폴더를 읽습니다. 이 파일은 비공개로 두세요.

- 설치 폴더에는 CLI, 안내서, `skills/madang`의 [마당 스킬](../skills/README.ko.md), `INSTALLED.json`(버전과 파일 해시)이
  들어갑니다. 설치기는 파일을 쓰기 전에 충돌부터 검사합니다. 파일이 새 배포본과도, 마지막 설치본과도 다르면
  새 대상 폴더를 고르거나 충돌 파일을 백업 위치로 옮긴 뒤 다시 설치하세요. `INSTALLED.json`을 인식할 수 없다면 원래 폴더는 그대로 두고 새 대상을 고르세요. 관련 없는 파일, 스킬 링크, 직접 수정한 스킬 복사본은
  그대로 두며 수정하지 않은 관리 대상 스킬 복사본만 갱신합니다.
- 스킬을 설치해도 방 키는 발급되지 않습니다. 로컬 MCP 브리지는 `node "<installed folder>/madang.mjs" mcp`입니다.
  Windows 앱이라면 `node` 대신 앱에 포함된 `"<app folder>/node.exe"`를 쓰세요.
- 설치나 업데이트는 일손 권한을 바꾸지 않습니다. 방은 [작업 콘솔](console.ko.md)에서 관리합니다. 직접 만든 서버는 작업
  콘솔이 꺼져 있습니다. `settings.json`(Cloudflare는 `vars`)에 `CONSOLE_ENABLED`를 `"1"`로 넣고 다시 시작하거나 배포하세요.

## ChatGPT

먼저 [설치본](#설치본)을 준비하세요. 계정마다 Dot 대화를 하나씩 쓰고, 워크스페이스는 각각 별도 계정으로 다루세요
(팀 워크스페이스는 관리자가 사용자 지정 커넥터를 허용해야 합니다). 계정마다 Dot 라벨과, 일손을 쓴다면 대응하는 일손
연결 라벨을 기록하세요.

1. **연결.** 서버를 만든 PC에서 **이 PC 설정 → Dot → 새 연결**을 누르세요. 5분 동안 로그인을 받고, `<PUBLIC_ORIGIN>/mcp`를
   복사해 주며 차례를 안내합니다. ChatGPT의 **설정 → 플러그인**에서 개발자 모드를 켜고 **OAuth** 인증의 사용자 지정
   커넥터(이름은 `madang` 권장)를 추가하세요. `DCR_ENABLED`는 `0`으로 둡니다. ChatGPT는 `ALLOWED_CLIENT_DOMAINS`에 있는
   도메인의 클라이언트 메타데이터 문서로 로그인합니다. 로그인 화면에 번호가 나옵니다. 창에 같은 번호가 보이면 **연결 이름**(비어 있는
   [Dot 라벨](#dot-라벨))을 확인하고 **dot1로 허용**처럼 이름이 적힌 버튼을 누르세요. 어느 계정인지 **메모**를 남길 수 있으며, 메모는 이 PC에만 저장됩니다.
   창이 닫혀 있으면 로그인 화면이 요청을 거절하니 **새 연결**을 누르고 다시 시도하세요. **작업 지시와 승인** 권한으로 등록한 휴대폰이나
   브라우저에서도 **콘솔 설정 → 연결과 기기 → Dot 연결**로 똑같이 할 수 있습니다. [Windows 앱 없이 운영하는 서버](console.ko.md#windows-앱-없이-운영하는-서버)는
   번호 대신 라벨과 마스터 비밀번호를 묻습니다. 메뉴 이름은 바뀔 수 있으며, 설정이 없으면 요금제나 워크스페이스가 허용하지 않는 것입니다.
2. **지침과 구독.** **지침과 문구 → Dot 공통 지침**을
   모든 Dot의 고정 지침으로 두세요(앱이 없으면 `host/instructions.json`의 `dot/START.md` 글을 복사하세요. 구독 요청은
   같은 파일의 `dot/SUBSCRIBE.md`입니다). Dot으로 쓸 대화에 **구독 요청**을 한 번 보내세요.
   `mail_status({})`가 `principal=cloud`와 `label`(연결 이름)을 반환하고, Dot이 `to`를 그 라벨로 해 `mail.received`를 구독합니다. Dot마다
   구독은 하나이고 새 구독이 이전 구독을 대신하므로, 다른 대화에 보내면 Dot이 그 대화로 옮겨 갑니다.
3. **확인.** 서버 PC의 **이 PC 설정 → Dot**을 새로 고치거나 `node madang.mjs status --root`를 실행하세요. `dots`에 나온 라벨마다
   유효한 권한(`connections`) 하나와 활성 구독(`subscriptions`) 하나가 있어야 합니다. 연결이 없는 라벨은 나오지 않습니다. `pending`은
   코드 교환을 기다리는 승인 수입니다. KV 반영이 늦을 수 있으니 계정마다 확인하세요.
4. **작업 맡기기.** [작업 콘솔](console.ko.md#콘솔에서-dot-작업자에게-맡기기)을 켜고 초기 설정을 마쳤다면 거기에서 작업자를 시작하세요. [`dot spawn`](lead-cli.ko.md#dot-작업자)을 쓰려면 소유자 호스트가 실행 중이고 로컬 리드 키가 허용돼야 하며 리드에 해당 방의 자동 임대가 있어야 합니다. 단독 CLI와 루트 키만으로는 작업자를 시작할 수 없습니다. 먼저 미리보고 같은 명령에 `--yes`를 붙여 적용하세요.

**스위치.** Dot 공통 지침에서는 **Dot 사용** 스위치를 “Receive Dot work”라고 부릅니다. 새로 승인한 연결은 전에 꺼 둔
라벨이라도 켜진 채 시작하고, 토큰 갱신은 설정을 유지합니다.
Windows 앱 없이 운영하는 서버에서는 소유자가 `node madang.mjs dot enable <label> --root` 또는 `node madang.mjs dot disable <label> --root`를,
그 밖에는 **이 PC 설정 → Dot**을 씁니다. 같은 역할을 다시 적용하는 경우를 포함해 역할 쓰기가 성공할 때마다 그 Dot의
작업자는 모두 끝나며 되돌릴 수 없습니다. 그 작업은 철회되고 대기 중인 전달은 취소됩니다. 활성 작업을 먼저
마무리하고, 불필요한 `dot enable` 반복을 피하고, 작업자를 다시 띄우세요.
스위치가 꺼져 있으면 서버는 `events/subscribe`, `events/unsubscribe`, `mail_status({})`만 허용합니다.
읽기, 대기, 발송, 지침, 웹훅은 `dot_role_off`로 거절됩니다([Dot 연결](reference.ko.md#dot-연결oauth)).

**지침.** `mail_status({})`는 연결의 `role`을 `workers`(켜짐) 또는 `off`로 반환합니다. `workers`이면 Dot이
`guide: "dot-workers"`를 요청합니다. 지침이 보이지 않으면 현재 공통 지침을 다시 복사하고 커넥터를
**Refresh**한 뒤 스위치와 서버 버전을 확인하세요. 역할은 외부 도구 권한을 주지 않으며, 지침이 보이지 않아도
PC 권한을 추가로 부여하지 마세요.

### 연결 교체

Worker는 승인 대기를 포함해 이미 권한에 할당된 라벨을 거부하고, 새 승인의 라벨을 권한이 KV에 반영되는 10분 동안 예약합니다.
구독을 멈춰도 권한은 풀리지 않습니다. `node madang.mjs admin revoke-cloud --dot <label> --root`를 실행한 뒤 `status --root`를 확인하고, 라벨을 다시 승인하고
다시 구독하세요. 계정 하나만 다루려면 `--dot`을 유지하세요([클라이언트 명령](reference.ko.md#클라이언트-명령)).

권한은 Dot 라벨을 정합니다. 서버는 그 라벨이나 그 Dot의 작업자 ID만 받아들이고, 방 기록, 인수인계,
`to: "room"`은 거절하며 방 상태는 보여 주지 않습니다. Dot에는 [작업자의 제어](lead-cli.ko.md#작업-방식)만 보냅니다. 작업자는 일회용 코드로
등록합니다([Dot 연결](reference.ko.md#dot-연결oauth)).
`ALLOWED_CLIENT_DOMAINS`와 `CALLBACK_HOSTS`는 OAuth 클라이언트와 웹훅 호스트를 제한합니다.
로컬은 `settings.json`, Cloudflare는 `wrangler.local.json`의 `vars`에 둡니다.

### ilson 설정

[일손](https://github.com/eerraa/ilson/blob/main/README.ko.md)은 별도로 설치하고 연결 라벨을 활성 UUID와 맞추세요.
이름으로 등록한 메일 프로그램을 쓰려면 그 연결에 [madang 프로그램](connect-agents.ko.md#연결마다-메일-프로그램을-이름으로-한-번-등록하기)을
등록하세요. 마당은 이 PC 안에서만 일손과 통신하므로 일손을 어떻게 공개했는지는 상관없습니다. 일손의 연결을 지우고 새로
만들었다면 메일 프로그램 등록과 [작업자 바인딩](connect-agents.ko.md#접근-권한을-부여하기-전에-작업자별로-바인딩하기)을 다시 하세요. `--bind first`로
발급한 키는 이전 세션에 묶여 있으니 새로 발급하세요. PC 접근은 일손에서 확인하세요. 마당 등록, 키나 커넥터 취소는 일손 권한을 바꾸지 않습니다. Dot 작업자가
일을 받고 보고하는 데에는 PC 접근이 필요 없습니다.

## 업데이트

1. 진행 중인 작업을 마치세요: `node madang.mjs room list --state open --root`(답의 `next`가 나머지를 보는
   명령입니다). 배포나 재시작은 대기를 중단합니다.
2. `DOT_LABELS`를 바꿀 때는 Dot 작업자 작업을 먼저 마치고, 갱신하는 동안 이전 라벨을 유지한 뒤
   `node madang.mjs key list --root`로 충돌을 정리하세요(`hasMore`가 참이면 `--after-key`로 반복). 뺀 라벨은 일반 에이전트
   이름이 되고 그 권한, 구독, 대기 중인 전달은 정리됩니다.
3. 서버를 먼저, 이 PC를 나중에 업데이트하세요. [관리형 작업](managed-host.ko.md)을 쓴다면 일손이 서버보다 먼저입니다. 배포(`bash wr.sh deploy`)하거나 [로컬 서버](#로컬-서버)를 멈추고 백업하고 소스를 갱신한 뒤 `npm ci`를 실행하고 같은 홈으로
   다시 시작하세요(init 생략). [설치본](#설치본)을 갱신한 뒤 `node madang.mjs status --root`가 답하는지 확인하세요.
   서버, 앱, CLI(`node madang.mjs --version`)는 같은 버전이어야 합니다.
4. MCP 도구 입력 스키마가 바뀌었다면(`guide`, `agentResult`, `access` 등) ChatGPT 설정에서 마당 커넥터의 **Refresh**를 한 번 누르세요.
   [Dot 공통 지침](#chatgpt)이 바뀌었다면 Dot마다 바꿔 넣으세요. 동작만 바뀐 경우에는 새로 고침이나 재구독이 필요 없습니다. 사용 중인 모든 라벨이 연결 1·구독 1이 되면 작업을 재개하세요.

## 보안

서버 홈, 클라이언트 폴더, 터널 토큰, 백업은 비공개로 두세요. 서버 홈에는 소유자 키, 비밀번호, 메일, 권한이 있습니다.
설정한 루프백 포트만 HTTPS로 공개하세요. 테스트 작업과 루프백 콜백에는 일회용 테스트 환경이 필요합니다. Miniflare는
개발용 런타임이므로 무인 운영 전에 백업과 가용성을 확인하세요. PC를 공유하기 전에
[키로 보장할 수 없는 것](reference.ko.md#키로-보장할-수-없는-것)을 확인하고, 보안 문제는 이슈로 알려 주세요.
