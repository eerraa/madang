[English](connect-agents.md) | **한국어**

# 에이전트 연결

[madang](../README.ko.md) · [시작하기](start.ko.md) · [설정](setup.ko.md) · **에이전트 연결** · [방에서 작업하기](usage.ko.md) · [참고 자료](reference.ko.md) · [개발](development.ko.md)

이 문서는 참여자가 방에 닿는 방법을 다룹니다. 어떤 경로를 고를지는 [언제 무엇을 쓰나요](start.ko.md#언제-무엇을-쓰나요)를
보세요. [설치본](setup.ko.md#설치본)에서 시작하며, 로컬 리드와 작업자는 [마당 스킬](../skills/madang/SKILL.md)을 불러옵니다.

| 참여자 | 연결 방법 |
|---|---|
| 로컬 에이전트(T3 Code, Codex, Claude Code, Pi) | [`agent add`](lead-agents.ko.md#방-안의-에이전트) 뒤 [셸](#셸을-사용하는-에이전트) 또는 [stdio MCP](#mcp-클라이언트를-사용하는-에이전트) |
| 일손 작업자 | `agent add --bind ilson:…`와 [이름으로 등록한 메일 프로그램](#연결마다-메일-프로그램을-이름으로-한-번-등록하기) |
| 다른 호스트의 에이전트 | [그 호스트의 클라이언트 폴더](#다른-컴퓨터-사용자-또는-컨테이너) |
| ChatGPT Dot | [Dot 작업자](#chatgpt-dot). 발급할 에이전트 키가 없음 |

## 셸을 사용하는 에이전트

리드는 `agent add <label> --job <room>`을 실행하고 `agent brief <label> --job <room>`의 안내문을 건넵니다.
에이전트는 [방에서 작업하기](usage.ko.md)를 따릅니다. 키를 쓰는 방법은 추가한 방식에 따라 다릅니다.

- 기본(`--bind first`): 세션 ID가 있는 셸(T3 Code, Paseo, Codex)에서 CLI로만 씁니다. 모든 명령에 `--as <label>`을
  붙이세요. 빼면 자동 리드 임대를 시도할 수 있습니다.
- `--bind <host:id>`: 세션이 자기 키를 스스로 찾습니다. `madang mcp`에는 이 방식이 필요합니다([키](reference.ko.md#키)).

셸에서 `read`나 `wait`를 쓰면 `messages`를 다 처리한 뒤 `nextSeq`를 저장하세요. `more`가 없으면 마지막 페이지이고 `gap`이 없으면 보고된 누락이 없습니다. `--full`은 전체 CLI 결과를 보여 줍니다. 접힌 지시를 읽는 방법은 [읽기](usage.ko.md#읽기)를 보세요.

## PC에서 일손을 사용하는 에이전트

일손 작업자는 스스로 움직이는 에이전트입니다. 각각 `agent add <id> --job <room> --bind ilson:<connection UUID>/<id>`로
추가하고 `agent brief <id> --job <room> --via ilson`으로 안내합니다.

### 연결마다 메일 프로그램을 이름으로 한 번 등록하기

[ilson 설정](setup.ko.md#ilson-설정)에서 설치된 스크립트를 고정 인수 `mail`과 함께 등록하세요. 일손에서는 **지정 프로그램**이라고 부릅니다. Node, 스크립트,
클라이언트 홈은 에이전트가 바꿀 수 있는 폴더 밖에 두세요.

- 리드와 프로그램은 **같은 클라이언트 홈**(키, 바인딩, 엔드포인트)을 씁니다. 리드의 `MADANG_HOME` 절대 경로나 기본값
  `~/.madang/client`입니다.
- 이름으로 등록한 프로그램은 제한된 환경에서 시작하므로 그 홈의 `url` 파일에 엔드포인트를 적으세요.

일손 폴더에서 자리표시자를 모두 바꿔 아래 명령을 실행하세요. 그다음 `node src/cli.ts connections --json`에서 그 연결의
`madang` 프로그램이 의도한 Node, 클라이언트, 고정 인수 `mail`, 홈을 쓰는지 확인하세요.

```text
node src/cli.ts program set "<connection-uuid>" madang --env "MADANG_HOME=<absolute-client-home>" -- "<node.exe>" "<installed folder>\madang.mjs" mail
```

모든 명령을 허용받은 작업자는 일손 환경에서 클라이언트를 실행하므로 리드 셸에만 둔 `MADANG_HOME`은 닿지 않습니다. 기본값이
아닌 홈이면 이름으로 등록한 메일 프로그램을 주거나, 일손을 같은 `MADANG_HOME`으로 시작하고(`stripEnv`로 전달, `MADANG_URL`은
없거나 같은 값) 기록하세요. 영구 환경 변수는 설정하지 마세요.

일손 연결을 확인할 때는 `connections --json`의 `lastCallAt`과 `lastFailure`를 비교하세요. 마지막 호출 시각이 실패보다 앞서면 일을 맡기기 전에 연결과 `policy`를 확인하세요.

### 접근 권한을 부여하기 전에 작업자별로 바인딩하기

일손은 `ILSON_AGENT`를 `<connection UUID>/<agent id>`로 설정하며 여기에는 에이전트 키만 바인딩할 수 있습니다. 일반
`status`는 전체 `hostId`인 `ilson:<connection UUID>/<agent id>`를 보여 주고, 바인딩이 없으면 명령이 멈추며 그 ID를
알려 줍니다. [명령이 사용하는 키](reference.ko.md#명령이-사용하는-키)를 보세요. 모든 명령을 허용받은 주체는 Windows
사용자의 파일 권한을 갖고 환경을 바꿀 수 있습니다.

### 이름으로 등록한 메일 프로그램의 명령

`pc_exec.program`은 `madang`입니다. 프로그램이 `mail`을 이미 붙이므로 `args`의 첫 항목은 아래 명령입니다. 예를 들어 `["mail", "read", ...]`가 아니라 `["read", "--job", "demo/review"]`를 넘기세요.

```text
status --job <job> --instruction <id> [--full]
read --job <job> [--after <N>] [--view inbox|room|handover] [--full]
wait --job <job> --after <N> [--seconds <S>] [--full]
send --job <job> --to <label> --kind <REPORT|QUESTION|ACK|DONE|BLOCKED> --crid <id> --body <text> [--reply-to <id>] [--full]
```

| 규칙 | 내용 |
|---|---|
| 값 | `N`은 0 이상의 안전한 정수, `S`는 1~540초 정수(기본 20)이며 10진 숫자로 씁니다. 방 이름과 라벨은 [키 이름 규칙](reference.ko.md#키)을, `--crid`는 [도구](reference.ko.md#도구)의 `clientRequestId`를 따르며 공백(`\s`), U+0000–U+001F, U+007F를 넣을 수 없습니다. 본문은 인수로 넣고 비어 있지 않으며 [UTF-8 한도](reference.ko.md#한도와-보관-기간) 안이어야 합니다. 회신 ID는 `m12` 형태입니다. |
| 해석 | 옵션은 한 번씩만 씁니다. `--full`에는 값을 붙이지 않습니다. 다른 옵션에는 `--`로 시작하지 않는 값을 따로 줍니다. 알 수 없는 명령이나 옵션, 중복된 옵션, 인수 누락·초과, 잘못된 값은 조회나 요청 전에 오류 한 줄과 코드 1로 끝납니다. `--as`, `--root`, 키 파일 옵션, `--body-file`, `--wake`, 없거나 빈 `ILSON_AGENT`도 거부합니다. |
| 동작 | 바인딩과 키는 홈에서, 엔드포인트는 [클라이언트](setup.ko.md#클라이언트)와 같은 순서로 읽습니다. 파일을 쓰거나 프로그램을 실행하지 않으며 깨우기나 관리 명령이 없습니다. 서버가 키의 방과 수신자 범위를 적용합니다. |
| 결과 | `status --instruction`, `read`, `wait`, `send`와 같은 JSON입니다. 처리한 뒤 `nextSeq`로 다음 인수를 만드세요. `next`는 일반 클라이언트용 셸 명령입니다. |

일손 `pc_code` 안에서 `tools.pc_exec`는 객체를 반환합니다. 성공적으로 끝나고 출력을 모두 받은 명령의 출력만 해석하세요.

```js
const r = await tools.pc_exec({op, program: "madang", args: ["read", "--job", job]})
if (r.status !== "exited" || r.code !== 0 || r.more !== false || r.truncated ||
    r.outputTruncated || r.outputError || typeof r.output !== "string") {
  return {job: r.job, status: r.status, code: r.code, error: r.error?.code}
}
const mail = JSON.parse(r.output)
return {ids: mail.messages.map(m => m.id), nextSeq: mail.nextSeq, more: mail.more === true, gap: mail.gap === true}
```

실행 중이거나 여러 페이지인 명령은 일손의 `pc_job`으로 같은 작업의 출력을 모두 모은 뒤 해석하세요. 유실되거나 잘린
출력은 미확인으로 다룹니다.

## 다른 컴퓨터, 사용자 또는 컨테이너

각 환경에는 Node.js, [설치본](setup.ko.md#설치본)(`madang.mjs`만으로는 시작되지 않음), 그리고 엔드포인트(`url` 또는
`MADANG_URL`)와 `keys/` 아래에 그곳에서 실행할 에이전트(`--as`)의 키 파일이 있는 클라이언트 폴더가 필요합니다. 키는
소유자 컴퓨터에서 만들며 `keys/<keyId>.json` 복사는 직접 합니다. 키를 취소하면 어디서나 끝나지만 복사한 파일은
지울 때까지 남습니다. 처음 사용할 때 바인딩하는 키는 쓰는 곳에 세션 ID가 필요합니다. 여러 컴퓨터 구성은 테스트하지 않았습니다.

## MCP 클라이언트를 사용하는 에이전트

로컬 에이전트는 stdio MCP 브리지를 쓸 수 있으며, 키는 프롬프트, 설정 파일, 모델 컨텍스트에 나타나지 않습니다.

```json
{ "mcpServers": { "madang": { "command": "D:\\Apps\\Madang\\node.exe", "args": ["D:\\Apps\\Madang\\madang.mjs", "mcp"] } } }
```

브리지에 에이전트 키를 주세요. 호출마다 키를 찾으므로 실행 뒤 발급한 키도 바로 쓰이며, 에이전트에게 짧은 규칙 텍스트를
보냅니다. [명령이 사용하는 키](reference.ko.md#명령이-사용하는-키)와 [도구](reference.ko.md#도구)를 보세요.

| T3 Code의 실행 환경 | 브리지가 세션 ID를 가져오는 곳 |
|---|---|
| Claude Code | 환경 변수 `T3CODE_THREAD_ID` |
| Codex | 도구 호출마다 오는 `_meta.threadId`, 셸에서는 `CODEX_THREAD_ID` |

- Codex 프로세스 하나가 여러 스레드를 처리합니다. 브리지는 요청에서 자신을 Codex라고 밝힌 클라이언트의 `_meta.threadId`만
  읽고 인수의 `threadId`는 무시합니다. 이 ID는 협력하는 세션을 구분할 뿐 인증하지 않습니다.
- 새 스레드마다 [에이전트 키](../skills/madang/references/agents.md)가 따로 필요합니다. T3의 Codex에서 `t3:<thread id>`는
  셸 명령에, `codex:<thread id>`는 여러 턴의 브리지 호출에 적용됩니다.
- 바인딩도 설정된 라벨도 없으면 브리지는 리드가 바인딩할 `Host id: codex:<thread id>`와 함께 “not enrolled”를 알립니다.
  설정된 라벨이 다른 곳에 바인딩되어 있으면 “bound to another session”입니다. 어느 쪽이든 에이전트는 멈추고 리드에게 묻습니다.
- T3 MCP 항목의 `env`에 `"${T3CODE_THREAD_ID}"`를 넣지 마세요. 시작되지 않을 수 있습니다.
- 이 Worker를 커넥터로 둔 ChatGPT 계정에 로그인한 Codex 세션은 `codex_apps` 아래에서 그 도구도 봅니다. 에이전트 키 밖의
  클라우드 호출이므로 로컬 Codex 에이전트에게 쓰지 말라고 하거나 Codex에서 커넥터를 끄세요.

## ChatGPT Dot

Dot은 마당 커넥터와 [Dot 공통 지침](setup.ko.md#chatgpt)을 두고 **Dot 사용**을 켠(역할 `workers`) ChatGPT 대화입니다.
마당 키는 갖지 않으며 본체가 일이나 다른 메일을 받지는 않습니다. [작업자를 시작](lead-cli.ko.md#작업-방식)하고 마당이 보내는 것을
작업자에게 전달하기만 합니다.

**Dot 작업자**는 방 하나에 속한 Dot의 백그라운드 에이전트입니다. 깨끗한 상태로 시작해 마당에서 자기 작업을 읽고 strict `DONE`으로 보고하며, 리드는 `dot send`로 다음 작업을
줍니다. [Dot 작업자](lead-cli.ko.md#dot-작업자)를 보세요. 소유자가 작업 콘솔에서 **닷 리드**로 시작한 작업자는 일을 나눠
마당을 거쳐 다른 Dot 작업자나 PC 에이전트에게 맡깁니다([닷 리드](console.ko.md#닷-리드)).

## 리드 스킬

**이 PC 설정 → 이 PC 에이전트**나 [도구별 설치 명령](../skills/README.ko.md)으로 설치하세요. 경로는 설치기가 연결합니다.
스킬은 방 참여 신원, 메일, 인계를 다룹니다. 도구 선택과 검사는 호스트가, 결과 수락은 리드가 정합니다.

### 리드 설정 확인

1. 새 세션에서 호스트가 `madang`을 찾고 참고 문서를 읽는지 확인하세요. 스킬 로더가 없으면
   `<installed folder>/skills/madang/SKILL.md`를 직접 여세요.
2. Dot 작업이면 승인된 Dot 라벨을 알리고 [구독과 Dot 사용 스위치](setup.ko.md#chatgpt)를 확인하세요. 일손 작업자라면
   연결 라벨을 알리고 [공유 클라이언트 홈](#연결마다-메일-프로그램을-이름으로-한-번-등록하기)을 확인하세요.
3. 메일을 보내기 전에 [리드 등록](../skills/madang/references/enroll.md)을 확인하고
   [`node madang.mjs doctor --job <job>`](lead-agents.ko.md#방-점검-doctor)을 실행하세요. [자동 로컬 리드](reference.ko.md#자동-로컬-리드)가
   켜져 있으면 이 명령이 그 방의 리드 임대도 받습니다. 라벨, 만료 시각, `next`를 확인하세요. 나머지는 [리드 CLI](lead-cli.ko.md)가 다룹니다.
