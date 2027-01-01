[English](development.md) | **한국어**

# 개발

[madang](../README.ko.md) · [시작하기](start.ko.md) · [설정](setup.ko.md) · [에이전트 연결](connect-agents.ko.md) · [방에서 작업하기](usage.ko.md) · [참고 자료](reference.ko.md) · **개발**

로컬과 Cloudflare에서 같은 Worker를 실행합니다. 소스 폴더에서 [기술 구성](#기술-구성)을 보거나 [테스트](#테스트)를 실행하세요. 배포한 서버를 업데이트하려면 [업데이트](setup.ko.md#업데이트)를 따르세요.

## 기술 구성

### 서버

| 구성 요소 | 구현 방식 |
|---|---|
| 런타임 | Worker 하나를 Cloudflare에서, 또는 PC에서 Miniflare와 workerd로 실행합니다. SQLite Durable Object 하나가 우편함을, KV가 OAuth 권한을 저장합니다. |
| 프로토콜 | `/mcp`의 Streamable HTTP 기반 MCP(`@modelcontextprotocol/server`)이며 규약 2026-07-28만 받습니다. 요청은 저마다 독립적이고 `initialize`는 없습니다. 도구 스키마는 `src/mcp/contracts.ts`에 있습니다. |
| 로그인 | ChatGPT는 PKCE OAuth(`@cloudflare/workers-oauth-provider`)를 쓰며 소유자가 PC의 **새 연결**(PC 키로 서명한 명령, `src/access/trust.ts`)이나 **작업 지시와 승인** 권한으로 등록한 기기에서 로그인을 허용하고 Dot 라벨을 고릅니다. `OWNER_KEY`로 등록된 소유자 공개 키가 없는 서버는 대신 마스터 비밀번호를 받습니다. PC는 같은 `/mcp`에서 Bearer 키(루트 키 하나와 발급된 리드·에이전트 키)를 씁니다. |
| 이벤트 | `mail.received`를 Standard Webhooks 서명 POST로 보내며, 일부 전송 실패는 재시도합니다. 본문 없는 요약입니다. |
| 서버 입구 | `src/index.ts`는 콘솔이 켜져 있으면 콘솔 요청을 먼저 처리하고 나머지는 OAuth 제공자에 넘깁니다. `src/mcp/`의 `handler.ts`가 `/mcp` 요청을 처리하고 `server.ts`가 도구를 등록합니다. 로그인 화면과 승인은 `src/oauth/`, 키·리드 임대·소유자 기기는 `src/access/`에 있습니다. MCP와 OAuth는 `src/mailbox-api.ts`를 통해 Durable Object를 호출합니다. |
| 우편함 | `src/mailbox.ts`에는 Durable Object인 `Mailbox`와 그 서비스인 `MailService`가 있습니다. 대부분의 RPC 메서드는 서비스를 첫 인자로 받는 함수(예: `sendMail(service, …)`)에 처리를 맡깁니다. 일부는 OAuth 권한을 조회하거나 알람도 설정합니다. 함수는 주제별로 있습니다. `src/mail/`(쓰기, 읽기, 대기, 정책, 전달과 구독), `src/rooms/`, `src/dot/`(Dot과 작업자, 리드), `src/work/`(관리 작업), `src/storage/`(표와 저장소 열기). 새 저장소를 만들 때는 `src/storage/` 아래의 표 정의만 읽고, 표를 쓰는 요청 처리기는 불러오지 않습니다. `src/admin.ts`는 `mail_admin` 명령을 넘기고 `src/alarm.ts`는 하나뿐인 알람을 맞춥니다. `src/mail/policy.ts`는 공통 접근 규칙을 제공합니다. Dot 받은 편지함을 읽을 때와 웹훅을 보낼 때 모두 같은 필터로 현재 유효한 작업자 제어 메시지만 고릅니다. |
| 콘솔 | `src/console-route.ts`가 `src/console/`의 화면 파일을 제공하고 콘솔 API 요청은 우편함으로 바로 넘깁니다. `src/console-api/service.ts`는 우편함 기능을 `index.ts`에 넘기고, `index.ts`는 각 요청을 해당 처리 함수로 보냅니다. `auth.ts`는 로그인을 확인하고 `context.ts`는 요청이 볼 수 있는 범위를 정합니다. `host-input.ts`는 PC 요청 형식을 정의하고 `host.ts`는 등록된 PC와 그 프로젝트를 관리합니다. `src/console-script.mts`는 app, fleet, navigation, history, permissions를 각각 `page.js.txt`와 함께 조립합니다. `app.js.txt`와 `fleet.js.txt`는 각각 `app/`와 `fleet/`의 조각을 연결합니다. |

### 클라이언트와 호스트 PC

| 구성 요소 | 구현 방식 |
|---|---|
| CLI | `madang.mjs`는 Node.js CLI의 진입점입니다. 관련 명령은 모듈을 공유합니다. `send`와 `read`는 `cli/mail.mjs`가 처리하고 `madang mcp`는 `cli/bridge.mjs`의 stdio 브리지를 시작합니다. [리드의 Dot 작업자 명령](lead-cli.ko.md)은 `cli/dot-worker.mjs`가 받습니다. |
| 호스트 | `host/main.mjs`가 호스트와 로컬 설정 서버를 시작합니다. `host/control.mjs`는 설정을 보관하고 화면 요청을 나눠 보냅니다. 다른 PC의 서버에 연결하는 일은 `pairing.mjs`, Dot 관리는 `dots.mjs`, 보안·키 관리와 보관 상태 조회는 `owner-admin.mjs`가 맡습니다. `owner-rpc.mjs`는 서버를 호출하고, 소유자 PC의 서명이 필요한 명령은 `owner-key.mjs`가 서명합니다. `host/runtime.mjs`는 방별 작업 실행기를 관리하고 `folders.mjs`는 프로젝트 폴더를 찾아 엽니다. `host/lead-broker.mjs`는 루트 키로 서버에 [자동 로컬 리드](reference.ko.md#자동-로컬-리드) 임대를 요청합니다. CLI는 루트 키가 아니라 방 하나에만 유효한 임대 키를 받습니다. `host/cloud.mjs`는 Cloudflare 배포를 맡고, 로컬 서버는 `host/platform.mjs`가 `server.mjs`로 시작합니다. `host/wake.mjs`는 동기화 신호를 받습니다. `host/ilson-activity.mjs`는 Dot 작업자가 마지막으로 한 일을 일손의 기록에서 읽습니다. |
| PC에서 하는 작업 | `device/`가 방의 작업을 받아 작업 ID마다 모델을 최대 한 번 실행하고 결과를 보고합니다. 모듈은 `task`, `process`, `models`, `journal`, `dispatcher`입니다. 호스트가 방마다 작업 실행기를 하나씩 띄웁니다. |
| 제공자 | `host/providers.mjs`는 도구를 감지하고 실행 방식을 고릅니다. Codex의 app-server 실행은 `codex-turn.mjs`에 맡기고 격리된 `exec` 실행은 직접 처리합니다. Claude Code는 `claude-turn.mjs`, Pi와 Antigravity 세션은 `provider-sessions.mjs`가 실행합니다. `provider-rpc.mjs`는 표준 입출력으로 JSON Lines를 주고받고, `pi-approval.mjs`는 Pi의 에이전트 모드에서 도구 승인을 처리하는 확장입니다. `agent-catalog.mjs`는 호스트가 알릴 모델과 추론 수준 목록을 만듭니다. `ilson.mjs`는 이 PC의 일손을 찾아 엽니다. |
| 설정 화면 | `host/ui/shell.js`는 **이 PC 설정**의 탭을 연결하고 `wizard.js`는 처음 설정을 맡습니다. 공통 코드는 `core/`에, 패널과 보조 모듈(`connect.js`, `menu.js` 등)은 `tabs/`에 있습니다. `test/imports-test.mjs`는 shell, wizard, tabs, core 순서에서 상위 계층으로 향하는 정적 import를 금지하고 `src/`, `cli/`, `device/`, `host/`의 정적 import에 순환이 없는지 검사합니다. 일반 스크립트인 `language.js`(원본 `src/console/language.js.txt`), `errors.js`, `local.js`는 별도로 불러옵니다. 빌드 단계는 없습니다. |
| 실행기 | `Madang.exe`(원본은 `packaging/`)가 창 없이 호스트를 시작합니다. [패키징 안내](https://github.com/eerraa/madang/blob/main/packaging/README.md)를 보세요. |

라벨, 방, 호출자, 키 권한은 [방](reference.ko.md#방)과 [키](reference.ko.md#키)에서 한 번만 정의합니다. 서버는 인증 정보로 호출자를 구분하며 메시지 내용으로 역할이 바뀌지 않습니다.

서버, Host, 콘솔, CLI는 항상 같은 버전으로 함께 설치됩니다. 옛 버전을 위한 갈래, 자료 옮기기, 옛 이름은 두지 않습니다. 무엇을 바꾸면 옛것은 지웁니다.

### 화면이 열려 있을 때의 요청

아무것도 누르지 않아도 보내는 요청입니다. 보이지 않는 탭은 아무것도 보내지 않고, 다시 보이면 곧바로 읽습니다. `test/quiet-requests-browser.mjs`가 이 주기를 검사합니다.

| 화면 | 요청 | 주기 |
|---|---|---|
| 이 PC 설정, 모든 탭 | `status` → 이 PC의 마당 | 20초. Host는 서버의 `mail_status` 답을 30초 동안 다시 쓰므로 서버에는 약 40초마다 물음 |
| Dot 탭 | `dot-workers` | 60초 |
| 보안과 기기 탭 | `security` | 6초(기다리는 브라우저를 바로 보여 주기 위함) |
| 요청을 받는 중인 **새 연결** | `security`의 `accept-status` | 2초. 마지막 단계에서는 Dot이 구독할 때까지 4초. 서버에 아무것도 쓰지 않음 |
| 서버를 만들지 않은 PC의 **새 연결** | `dot-status` | Dot이 구독할 때까지 4초. 서버에 아무것도 쓰지 않음 |
| PC의 허용을 기다리는 로그인 화면 | `/authorize/status` | 2초, 보이지 않는 탭에서도, 로그인이 유효한 길어야 10분 동안. 아무것도 쓰지 않음 |
| 개요 | `security` | 60초. 첫 브라우저가 등록될 때까지는 10초 |
| 작업 콘솔 | `rooms`, `room` | 답을 받고 6초 뒤. 1분 동안 아무도 화면을 만지지 않으면 15초, 10분이 지나면 60초이고, 다시 만지면 바로 요청함. 요청마다 지난 답을 알리고(`since`), 그사이 화면에 나오는 것이 바뀌지 않았으면 서버는 길어야 30초 동안 지난 답이 그대로라고만 답함(`answerMark()`, `src/console-api/state.mts`) |
| 작업 콘솔 | `hosts` | 30초 |
| Dot 작업자가 일하는 중인 작업 콘솔 | PC 앱의 `/device/v1/activity` | 많아야 10초에 한 번, `room` 요청이 있을 때만. 서버가 웹소켓으로 작업자를 알리면 앱이 마지막으로 한 일을 답하고, 다음 `room` 답에 나옴. 저장하는 것은 없음(`src/dot/activity.mts`) |
| 한 Dot의 작업자가 모두 메일 없이 일하는 동안 | PC 앱의 `/device/v1/activity` | 서버가 5분이나 10분에 한 번 물음(`src/dot/quiet.ts`). 일하고 있다는 답은 아무것도 쓰지 않음 |
| 콘솔 등록 대기 화면 | `auth/trust` | 3초, 실패하면 점점 길게(최대 30초) |

`host/wake.mjs`의 `nextSync()`는 열린 화면과 무관하게 다음 `/device/v1/sync`까지의 시간을 정합니다. 온라인인 로컬 서버는 대기 중에도 1.5초입니다. 그 밖에는 작업 중이면 2.5초, 대기 중인 온라인 PC에 웹소켓이 연결돼 있으면 40초, 나머지는 15초입니다. 새 작업은 웹소켓으로 바로 알리며 서버는 100초 동안 연결 소식이 없는 PC를 오프라인으로 표시합니다.

답이 와도 하던 일은 그대로 남아야 합니다. **이 PC 설정**에서는 공용 도구가 이 일을 맡으므로 새 읽기와 새 화면도 이것을 쓰세요. 모든 답은 `host/ui/core/api.js`를 지나며, 누르고 있는 동작이 끝난 뒤에 넘어옵니다. 누르는 사이에 버튼이 바뀌면 클릭이 사라지기 때문입니다. `reads()`(같은 파일)는 나중에 물은 답이 이미 왔거나 그사이 여기서 값을 바꾸었으면 앞서 물은 답을 버립니다. `refill()`과 `patch()`(`host/ui/core/dom.js`)는 다시 그린 뒤에도 초점, 고른 글자, 펼친 설명, 쓰던 글을 남깁니다. 같은 칸인지는 이름(`id`, `data-key` 등)으로 압니다. `patch()`는 겉모습이 같은 부분을 그대로 두므로, 그 안의 버튼은 누를 때 지금 값을 찾아 쓰게 하세요. `test/host-redraw-browser.mjs`가 탭마다 이것을 검사합니다.

**이 PC 설정**에서 무언가를 바꾸는 요청은 모두 `change()`(`host/ui/core/api.js`)로 보내세요. `api()`는 읽기만 하고 다른 요청은 거절합니다. `change()`는 사용자가 본 값(`seen`)을 보내기 직전에 지금 값(`now`)과 견줍니다. 다른 서버가 되었거나 대상이 없어졌으면 보내지 않고, 그 밖에 달라진 것이 있으면 다시 묻습니다. 확인된 결과는 `apply`가 화면에 바로 넣고 `check`가 다시 읽습니다. 거절된 요청과 답을 받지 못한 요청은 다르게 알리며, 답을 받지 못했다고 저절로 다시 보내지 않습니다. 설정 저장은 그 위에 있는 `save()`가 맡습니다. `test/host-change-browser.mjs`가 되돌릴 수 없는 동작에서 이것을 검사하고, 두 시험은 `test/page-fixture.mjs`의 가짜 Host를 함께 씁니다.

**작업 콘솔**에는 이 일을 하는 공용 도구가 `src/console/page.js.txt`에 따로 있습니다. `sync()`와 `redraw()`는 이미 있는 칸을 그대로 두고 내용만 새로 그리고, `whenBack()`은 그 답을 기다리던 사람에게만 초점을 옮기며, `lastOnly()`는 앞서 물은 것의 답을 버립니다. 여러 화면이 함께 쓰는 자료는 한 곳에 두고, 어느 답을 받아들일지도 그곳에서만 정합니다. PC와 그 프로젝트, 프리셋은 `fleet/pcs.js.txt`, 닫은 방은 `fleet/closed.js.txt`, 전체 기록의 방은 `history.js.txt`에 있습니다. 바꾸기에 성공하면 그 자료에 바로 넣고 `lastOnly()`의 `changed()`를 부르세요. 그때 오고 있던 답은 바꾸기 전의 것이므로 버리고 다시 묻습니다. 방의 요약은 `lastSeq`로 견주며, 작은 것이 큰 것을 덮지 않습니다. 모든 요청은 `window.madangDeviceFetch()`(`src/console/device-proof.js.txt`)를 지나갑니다. 이 함수는 서명을 붙이고, 20초가 지나면 그만 기다립니다. 두 목록을 견주는 일은 답이 올 때가 아니라 그릴 때 하세요. 답이 올 때는 다른 목록이 아직 옛것일 수 있습니다. `test/console-late-browser.mjs`는 읽기를 하나씩 붙잡아 두었다가 답을 늦게 보내고, 그 뒤 화면이 맞는지 검사합니다.

## 테스트

Node.js 24.2 이상에서 먼저 `npm ci`를 실행하세요. 테스트는 홈, 키, 루프백 수신기를 새로 만들며 Cloudflare 계정, `.dev.vars`, 터널, ChatGPT 연결이 필요 없습니다. 브라우저 테스트는 로컬 헤드리스 브라우저를 씁니다.

```sh
npm run typecheck
npm test                                # unit, browser and e2e
npm test -- unit                        # one group
npm test -- --only dot-worker           # files whose name contains the text
npm test -- --list                      # the groups and their files
npm test -- ilson                       # needs MADANG_TEST_ILSON_ROOT
```

문서만 고쳤다면 아래 두 명령으로 소스 트리와 배포 형태(낱개 안내 파일, Skill ZIP, 전체 클라이언트)를 오프라인에서 확인하세요.

```sh
node test/docs-test.mjs
node --test test/release-docs-test.mjs
```

`test/run.mjs`는 파일 이름(`*-test`, `*-browser`, `*-e2e`)으로 묶음을 정합니다. 새 테스트를 목록에 적을 필요가 없고, 어느 묶음에도 들지 않는 파일이 있으면 실행을 멈춥니다. 묶음마다 한 줄을 출력한 뒤 건너뛴 테스트와 이유, 실패와 로그 위치를 보여 줍니다. 파일마다 임시 사용자 프로필을 따로 쓰므로 격리가 필요한 파일 하나만 돌릴 때는 `--only`를 쓰세요. `--jobs 1`을 더하면 선택한 묶음도 한 파일씩 순서대로 실행합니다.

선택 입력은 `MADANG_TEST_ILSON_ROOT`(일손 체크아웃)과 `CONSOLE_BROWSER`(ego lite 브라우저는 `ego`, 아니면 창을 띄우지 않는 `electron.exe`나 Chromium 브라우저의 경로. 지정하지 않으면 브라우저를 띄우지 않습니다)입니다. 값이 없어 실행하지 못한 부분은 건너뜀으로 표시합니다. 다른 일로 바쁜 PC에서는 `MADANG_TEST_PATIENCE=4`로 돌리면 브라우저 시험의 단계와 파일마다 네 배까지 기다립니다. `node <마당 폴더>/test/run.mjs ilson`은 어느 폴더에서나 실행됩니다.

실행기와 제공자 테스트는 모델 호출을 모의합니다. Cloudflare 테스트는 Wrangler로 번들을 만들고 모의 API를 씁니다. `--local` 실행마다 전용 서버를 만들고 지우며, 공개 DNS, TLS, 터널, ChatGPT의 연결 수락은 테스트하지 않습니다.

Windows 앱은 새 사용자 프로필의 새 폴더에 ZIP을 풀고 로컬 서버를 골라 확인하세요. `Madang.exe`가 **이 PC 설정**을 열고, **작업 콘솔**이 서버를 열고, `Madang.exe --settings madang://settings/home`이 설정을 다시 열며, 종료 후 재시작해도 프로젝트의 방이 유지되는지 봅니다.

Wrangler로 테스트하려면 `.dev.vars.example`을 `.dev.vars`로 복사해 `OWNER_PASSPHRASE`와 `PC_KEY`에 테스트 값을 넣고 `PUBLIC_ORIGIN=http://localhost:8787`, `DEV_MODE=1`, `DCR_ENABLED=1`을 설정하세요. `DOT_LABELS`는 비워 두세요. 실행할 때마다 **새** 영구 저장 폴더로 Bash에서 Wrangler를 시작합니다.

```sh
store=$(mktemp -d) && bash wr.sh dev --port 8787 --persist-to "$store"
```

다른 셸에서 `node test/local-e2e.mjs`를 실행하세요. 실패했더라도 폴더를 재사용하지 마세요. `DEV_MODE=1`은 루프백 `http` 콜백과 테스트 전용 루트 작업 두 가지(`dev-age`, `dev-carry`)를 허용합니다. 운영 환경에서는 `DEV_MODE`와 `DCR_ENABLED`를 꺼 두세요.

## 라이선스

마당은 [Apache License 2.0](../LICENSE)을 따릅니다. 외부 구성 요소에는 각각의 라이선스가 적용됩니다.

## 지침 갱신

공개 Dot 지침 2개(`dot/START.md`, `dot/SUBSCRIBE.md`)의 원본은 `packaging/instructions.mjs`입니다. 아래 첫 명령으로 `host/instructions.json`을 다시 만들고 두 파일을 함께 커밋하세요. 구독은 PC 도구나 추가 지침 요청 없이 동작해야 합니다. 요청형 지침(`dot-workers`)은 `src/dot/direct.mts`에 있습니다.

```sh
node packaging/instructions.mjs --write
node packaging/instructions.mjs
npm test -- unit
```
