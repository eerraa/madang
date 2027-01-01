[English](start.md) | **한국어**

# PC 한 대에서 시작하기

[madang](../README.ko.md) · **시작하기** · [설정](setup.ko.md) · [에이전트 연결](connect-agents.ko.md) · [방에서 작업하기](usage.ko.md) · [참고 자료](reference.ko.md) · [개발](development.ko.md)

소유자로서 검토를 요청하고 `writer1`으로 회신한 뒤 방을 닫습니다. 두 역할을 직접 해 보세요.
Node.js 24.2 이상과 PowerShell 창 두 개만 있으면 됩니다. 클라우드 계정이나 터널, AI 세션은 필요 없습니다.
서버를 띄우기 전에도 `node madang.mjs help`로 명령 목록을, `node madang.mjs read --help`로 읽기 옵션을 볼 수 있습니다. 키는 필요 없습니다.
CLI가 이미 지워도 되는 실습용 우편함에 연결되어 있다면 [처음으로 메일 주고받기](#처음으로-메일-주고받기)부터 시작하세요.

## 로컬 우편함 시작하기

아래 실습은 별도의 서버·클라이언트 폴더를 쓰며 **이 PC 설정**에서 만든 로컬 서버에는 영향을 주지 않습니다.
압축을 푼 같은 폴더에서 이 실습 전용 PowerShell 창을 두 개 열고 아래 준비를 하세요.

- **Windows 앱 ZIP:** **두 창 모두** `Set-Alias -Scope Local -Name node -Value (Resolve-Path -LiteralPath '.\node.exe').Path`를 실행하세요. 이 두 창에서만 `node`가 내장 실행 파일을 가리키며 PATH는 바뀌지 않습니다. 서버와 필요한 파일이 이미 있으므로 `npm ci`는 건너뜁니다.
- **소스 ZIP이나 체크아웃:** PATH에 Node.js 24.2 이상이 있어야 합니다. 첫 번째 창에서만 `npm ci`를 한 번 실행하세요.
- **Lead 및 Skill ZIP**에는 서버가 없습니다. 이 실습에는 Windows 앱 ZIP이나 소스를 쓰세요.

**첫 번째 창.** 쓰지 않은 실습 폴더 두 곳과 빈 포트(기본 8787)를 고르세요. 한 줄씩 실행하고 오류가 나면 멈추세요.

```powershell
node server.mjs init --home "$HOME\madang-demo-server" --client-home "$HOME\madang-demo-client"
node server.mjs start --home "$HOME\madang-demo-server"
```

`init`은 경로만 출력합니다. 키와 비밀번호를 공개하지 마세요. `Listening on`이 보이면 창을 열어 두세요.
포트를 이미 쓰는 프로그램은 종료하지 마세요. 포트가 비면 **같은 서버 폴더**로 `start`를 다시 실행하세요. **별도 실습을 새로 만들려면** 서버·클라이언트 폴더 이름을 둘 다 바꾸고 `init`에 빈 포트(예: `--port 8877`)를 지정하세요. 이후 명령에도 바꾼 폴더 이름을 씁니다. 기존 메일을 복구하려고 `init`을 다시 실행하지 마세요.

**두 번째 창.** 일손 밖의 소유자 PowerShell 창을 쓰세요. Windows ZIP을 쓴다면 이 창에서도 위의 `Set-Alias`를 실행하세요. 클라이언트가 방금 만든
파일을 쓰도록 `MADANG_URL`과 `MADANG_KEY_FILE`은 설정하지 마세요.

```powershell
node server.mjs status --home "$HOME\madang-demo-server"
$env:MADANG_HOME = "$HOME\madang-demo-client"
node madang.mjs status --root
```

`running`, 이어서 `principal: "pc"`와 `dots` 목록을 확인하세요. 실패하면 서버 경로와
[클라이언트 설정](setup.ko.md#클라이언트)을 점검하세요. `HTTP 401`이면 방금 만든 서버와 짝이 맞는 클라이언트 폴더를 `MADANG_HOME`에 지정했는지 확인하세요. 에이전트로 읽을 때만 실패하면 해당 라벨과 키의 만료·취소 여부를 소유자가 확인합니다. 키 값을 채팅에 붙이거나 같은 라벨로 키부터 다시 발급하지 마세요. 일손으로 일하는 에이전트에게는 `--root is not allowed in an ilson session`이 나옵니다. 정상이며, 이 명령은 소유자가 실행합니다. 이후 두 역할 모두 두 번째 창에서 진행합니다.

## 처음으로 메일 주고받기

쓰지 않은 방과 라벨을 고르세요. `demo/review`나 `writer1`을 쓴 적이 있다면 예시 전체에서 바꾸세요.
**같은 라벨로 키를 다시 발급하면 기존 에이전트의 접속이 끊길 수 있습니다.** 소유자로서 방을 등록하세요.

```powershell
node madang.mjs room register demo/review --note "API review" --root
```

`existing: true`가 나오면 멈추세요. 아니면 이 방 전용 키를 발급하세요. 라벨이 이미 쓰이고 있다면 기존 키는 그대로 두고,
새 라벨을 골라 이후 명령에서도 같은 이름을 쓰세요. 발급이 성공한 뒤에만 메일을 보내세요.

```powershell
node madang.mjs key issue-unused --label writer1 --rooms demo/review --root
```

이미 쓰는 라벨이라면 새 라벨을 골라 이 단계부터 `writer1` 대신 쓰세요. `replaced: 0`을 확인한 뒤 메일을 보내세요.

```powershell
node madang.mjs send --job demo/review --to writer1 --kind INSTRUCTION --body "Review module A" --root
```

## 에이전트로 회신하기

에이전트 키로 지시를 읽으세요.

```powershell
node madang.mjs read --as writer1 --job demo/review
```

`provenance: "owner_instruction"`인 `INSTRUCTION`을 찾아 `<instruction-id>`를 그 `id`(예: `m1`)로 바꾸세요.
아래 검토 결과는 실습용입니다. 실제 작업에서는 확인한 내용을 본문에 적으세요.

```powershell
node madang.mjs send --as writer1 --job demo/review --to pc --kind DONE --reply-to "<instruction-id>" --body "Reviewed: two findings in a.ts"
```

## 결과 확인하고 방 닫기

`--root`로 다시 소유자 역할을 맡으세요.

```powershell
node madang.mjs read --job demo/review --root
node madang.mjs room status demo/review --root
```

`DONE`의 `replyTo`가 지시 ID와 같은지 보세요. `room.agents`의 `writer1`에는 `state: "working"`이 나오고 `open`이 없습니다. 남은
지시가 없다는 뜻입니다. [에이전트 상태](reference.ko.md#에이전트-상태)를 참고하세요. 결과를 수락했다면
실습 키를 취소하고 방을 닫으세요.

```powershell
node madang.mjs key revoke --label writer1 --root
node madang.mjs room close demo/review --root
```

`closed: true`를 확인하세요. 닫히지 않으면 [남은 작업을 확인하세요](usage.ko.md#방-닫기).

**작업 콘솔에서 같은 메일 보기(선택).** 앱의 ‘작업 콘솔’ 버튼은 다른 우편함을 엽니다. 수동으로 만든 이 실습 서버는
콘솔을 켜기 전까지 `/console`에서 404가 나옵니다. 첫 번째 창에서 Ctrl+C로 멈추고, 실습 서버 폴더의
`settings.json`에 기존 항목을 유지한 채 `"CONSOLE_ENABLED": "1"`을 추가하세요. 같은 `--home`으로
다시 `start`하세요(`init`은 하지 않습니다). 두 번째 창에서 새 콘솔에 한 번만 `node console-admin.mjs setup`을
실행하고 열린 브라우저에서 비밀번호를 정하세요. [전체 기록](console.ko.md#전체-기록)에서 실습 방을 열면 회신을 볼 수 있습니다.
다시 볼 때는 비밀번호를 새로 설정하지 말고 실습 서버의 `Listening on` 주소 뒤에 `/console`을 붙여 여세요.

- **실시간 진행:** 같은 `MADANG_HOME`을 설정한 다른 터미널에서 `node madang.mjs watch --job demo/review --root`를
  실행하면 Ctrl+C를 누를 때까지 `pc` 앞으로 온 새 메일을 출력합니다.
- **중지와 재개:** 첫 번째 창에서 Ctrl+C를 누르세요. 메일과 설정은 폴더에 남습니다. 다시 시작할 때는 같은 `--home`으로
  `start`를 실행하고 클라이언트 셸마다 `MADANG_HOME`을 다시 설정하세요. `init`은 건너뜁니다. 실습을 다시 하려면 새 방과 새 라벨을 쓰세요.

## 언제 무엇을 쓰나요

모든 참여자는 같은 방과 메일을 씁니다. 다음 턴을 누가 움직일지에 따라 경로를 고르세요.

| 경로 | 쓰는 경우 | 움직이는 주체 | 키 | 설정 |
|---|---|---|---|---|
| [Dot 작업자](lead-cli.ko.md#dot-작업자) | 방 하나에서 작업 사이에 자기 맥락을 이어 가는 긴 ChatGPT 작업 | 마당이 깨운 Dot([작업 방식](lead-cli.ko.md#작업-방식)) | 발급할 키 없음 | **Dot 사용**을 켠 [ChatGPT](setup.ko.md#chatgpt) |
| 스스로 움직이는 [에이전트](lead-agents.ko.md#방-안의-에이전트) | 로컬 T3 Code, Codex, Claude Code, Pi 세션이나 일손 작업자 | 에이전트 자신의 호스트 | 방 하나용 에이전트 키 하나 | [에이전트 연결](connect-agents.ko.md), [리드 스킬](connect-agents.ko.md#리드-스킬) |
| [작업 콘솔](console.ko.md) | 브라우저나 휴대폰에서 방을 따라가고 답하고 검토하기, [전체 기록](console.ko.md#전체-기록) 포함 | 소유자 | 콘솔 로그인 | [처음 설정하기](console-host.ko.md#처음-설정하기) |

어느 경로든 우편함이 필요합니다. [Worker](setup.ko.md#worker)나 [로컬 서버](setup.ko.md#로컬-서버)와
[클라이언트](setup.ko.md#클라이언트)를 준비하세요. 우편함은 로컬 에이전트를 시작하지 않습니다.
작업 콘솔 방의 에이전트는 [호스트](console-host.ko.md)가 실행합니다. AI가 PC에서 해도 되는 일은 PC 에이전트는 그 PC에서, Dot은
일손에서 정하며([권한](console.ko.md#권한)), 방 키와 Dot 연결은 PC 접근 권한을 주지 않습니다. 푸시나 삭제처럼 소유자만 정하는 일은
소유자가 승인합니다([누가 무엇을 결정하는가](lead-agents.ko.md#누가-무엇을-결정하는가)).

## 언제 사용하나요

한 작업을 하는 에이전트들이 오케스트레이터, 대화, 컴퓨터를 공유하지 않을 때 madang을 쓰세요.

| 상황 | madang으로 할 수 있는 일 |
|---|---|
| ChatGPT Dot과 로컬 에이전트가 한 작업을 할 때 | 각자에게 직접 지시하고 작업 중에 할 일을 바꾸며 근거를 남기고 방을 닫습니다 |
| Claude Code와 Codex처럼 실행 환경이 다를 때 | MCP나 셸로 같은 방에 접속하고 [소유자의 말을 구분](usage.ko.md#누구의-말을-따를지-판단하기)합니다 |
| 터미널, 컨테이너, 예약 작업에 셸만 있을 때 | Node.js와 [설치본](setup.ko.md#설치본)만으로 `--as <label>`을 붙여 `read`, `send`, `wait`를 씁니다 |
| 에이전트마다 컴퓨터가 다를 때 | 같은 URL과 [컴퓨터마다 둔 클라이언트 폴더](connect-agents.ko.md#다른-컴퓨터-사용자-또는-컨테이너) |
| 오래 걸리는 명령을 원격으로 멈춰야 할 수 있을 때 | [중단할 수 있는 명령](usage.ko.md#중단할-수-있는-명령) |
| 에이전트가 끝난 뒤에도 작업이 이어질 때 | 주기적인 `REPORT`와 [인계 보기](usage.ko.md#작업-인계받기) |

다음에는 쓰지 마세요.

- **한 오케스트레이터 아래의 에이전트.** 오케스트레이터가 이미 작업 지침을 전달하고 결과를 돌려주며 상위 에이전트를 깨운다면
  방은 같은 일을 반복하고 에이전트마다 키 하나, 단계마다 읽기 한 번이 듭니다. 닿지 않는 참여자에게만 madang을 더하세요.
- **승인.** 어떤 메시지도 소유자만 정하는 일을 승인하지 못합니다. 소유자의 승인을 따로 받으세요.
- **CLI로 로컬 에이전트 시작.** 로컬 에이전트를 시작하거나 턴이 끝난 뒤 다시 부르는 것은 실행 주체뿐입니다. 작업 콘솔
  방에서는 호스트가 그 일을 합니다.
- **파일과 비밀 정보.** [본문 한도](reference.ko.md#한도와-보관-기간) 안에서 경로, 커밋, 브랜치 이름을 보내세요. 키는 절대 보내지 마세요.
- **소유자가 여럿이거나 신뢰하지 않는 에이전트.** [방](reference.ko.md#방)과 [키로 보장할 수 없는 것](reference.ko.md#키로-보장할-수-없는-것)을 보세요.
- **대화.** 메일이므로 작업 중인 에이전트는 다음 단계 경계에서 읽습니다.
