[English](dot-commands.md) | **한국어**

# Dot 작업자 명령

[madang](../README.ko.md) · [리드 CLI](lead-cli.ko.md) · [리드가 막혔을 때](lead-stuck.ko.md) · **Dot 작업자 명령** · [작업자가 끝났을 때](dot-results.ko.md) · [에이전트, 키, 방 점검](lead-agents.ko.md) · [참고 자료](reference.ko.md)

`madang dot`의 옵션, 상태, 답의 뜻입니다. `node madang.mjs help dot spawn`은 그 명령의 전체 형식을 보여 줍니다. `dot enable`과
`dot disable`은 [클라이언트 명령](reference.ko.md#클라이언트-명령)에 있습니다.

| 여러 명령에 쓰는 옵션 | 뜻 |
|---|---|
| `--job <job>` | 방. `list`만 없어도 됩니다 |
| `--worker <alias\|id>` | 작업자 하나. ID(`dw…`)는 같은 별칭이 여럿일 때만 필요합니다 |
| `--request <uuid>` | 변경의 번호(소문자). 같은 번호와 입력으로 다시 실행해도 변경은 한 번뿐이고, 지금 상태를 알려 줍니다. 없으면 명령이 만들어 보여 줍니다 |
| `--wait <0..300>` | 이 과제나 변경 하나가 끝나기를 기다리는 초. 문제없이 시간이 다 되면 종료 코드 0과 `next: "wait"`입니다 |
| `--full` | 답 전체를 보여 줍니다. 비밀은 그대로 가립니다 |

## dot list

내 작업자를 보여 줍니다. `--job`이 없으면 모든 방의 작업자이고, 내가 리드인 방에서는 소유자의 작업자도 나옵니다. 바꾸는 것은 없습니다.
`helpers`는 마지막으로 확인한 서브에이전트 목록입니다. 자리를 기다릴 때는 `others`에서 누가 더 일하고 있었는지 볼 수 있습니다. 확인한 지 10분이 지나면 자리 수는 표시하지 않습니다.

| 옵션 | 뜻 |
|---|---|
| `--dot <dot>`, `--state <state>` | 이것만 |
| `--turns` | 작업자마다 최근의 시작, 과제, 답 50건을 `operations`로 더합니다. `--worker`를 주면 없어도 나옵니다 |
| `--include-retired` | 최근에 끝난 작업자 50명을 더합니다. 더 오래된 작업자는 `--worker <id>`를 함께 쓰세요 |

열린 방이고 `--worker`가 없으면 `available`에 연결된 Dot마다 `"dot1 ready"`처럼 라벨과 [상태](#여러-dot)가 나옵니다(더 알릴 것이 있으면
객체). `dots`에는 [답이 없거나](lead-stuck.ko.md#dot-전체가-답이-없을-때) 막 돌아온 Dot이 `since`, `nextTryAt`, `waiting`(기다리는 건수)과 함께
나옵니다.

## dot spawn

작업자를 시작합니다. `--yes`가 없으면 미리보기이고 아무것도 시작하지 않습니다.

| 옵션 | 뜻 |
|---|---|
| `--dot <dot>` | Dot 하나, 또는 [순서대로 여러 개](#여러-dot) |
| `--model <model>` | `gpt-6.2-astra`(기본) 또는 `gpt-6.2-sol`. `gpt-6.3-astra`는 시작할 수 없습니다 |
| `--effort <effort>` | `low`, `medium`, `high`, `xhigh`, `max`(기본), `ultra` |
| `--count <1..8>` | 몇 명인지. 이름은 `<effort>-<n>`이며, 번호는 그 작업자가 끝난 뒤 다시 쓰일 수 있습니다 |
| `--name <name>` | 작업자 한 명의 이름(예: `parser`). 방에 열려 있는 다른 작업자와 겹치면 안 됩니다 |
| `--pool <[model:]effort:count,...>` | 대신 섞어서 여덟 명까지. 예: `max:1,gpt-6.2-sol:ultra:1,high:2` |
| `--brief-file <file>`나 `--brief <text>` | 과제. 바로 시작하며 작업자가 정확히 한 명이어야 합니다. 과제가 없으면 작업자마다 `READY`를 보고하고 `idle`이 됩니다 |
| `--purpose`, `--material`, `--needs` | 과제의 [범위](lead-cli.ko.md#작업-범위). 범위가 없으면 `task_scope_required`입니다 |
| `--scope <line>` | 대신 범위 전체를 직접 씁니다. 어디까지 읽을지, 일손의 스킬과 MCP 도구를 써도 되는지도 적으세요. 적지 않은 것은 금지입니다 |
| `--tasks <file>` | 한 번에 여덟 명까지, 저마다 이름과 과제를 주어 시작합니다: [파일 하나로 여러 과제](#파일-하나로-여러-과제) |
| `--output-file <file>` | [정해진 모양의 결과](#정해진-모양의-결과) |
| `--no-recheck` | 이 과제의 첫 `DONE`이 마지막입니다. [아무도 더 보지 않습니다](dot-results.ko.md#다시-보지-않게-하기) |
| `--yes` | 인자가 똑같은 미리보기를 그 요청 번호로 실행합니다. 다른 `--request`를 주면 `preview_required`, 그사이 Dot이 새로 연결됐으면 `binding_drift`입니다 |

미리보기에는 방과 메모, Dot(여럿이면 각각의 상태), 작업자, `liveCount`(이 Dot의 열린 작업자 수), `request`, `next: "apply"`가 나옵니다.
`room`의 `state`는 방이 열려 있지 않을 때만, `lead`는 내가 리드가 아닐 때만 나옵니다.

## dot send

대기 중인 작업자에게 다음 과제를 주거나, 일하는 작업자에게 더 보냅니다.

| 옵션 | 뜻 |
|---|---|
| `--brief-file <file>` | 보낼 글. UTF-8, 최대 16 KiB |
| `--purpose`, `--material`, `--needs`, `--scope`, `--output-file`, `--no-recheck` | `dot spawn`과 같습니다 |
| `--tasks <file>` | 대기 중인 작업자 여덟 명까지 저마다 다음 과제를 줍니다: [파일 하나로 여러 과제](#파일-하나로-여러-과제) |
| `--answer <messageId>` | 작업자의 열린 질문에 답합니다. 작업자는 하던 과제를 이어 갑니다 |
| `--add` | 하는 중인 과제에 범위 옵션 없이 4 KiB까지 덧붙입니다. 답에 `addedId`가 있습니다. 작업자를 깨우지는 않습니다. 작업자는 다음 보고의 답에서, 늦어도 끝났다고 말해 완료로 치기 전에 받습니다. 이미 끝났거나 묻고 있거나 멈췄으면 `worker_not_at_work`입니다 |

## dot check

Dot에게 에이전트 목록을 한 번 물어 작업자 하나나 방 전체의 `runtimeStatus`를 적어 둡니다. `completed`는 ChatGPT에서 차례가 끝났다는 뜻이지
과제를 마쳤다는 뜻이 아닙니다. 무엇도 끝내거나 반복하거나 거두지 않으며, 이미 가고 있는 확인은 함께 씁니다. ChatGPT가 대기 중인 작업자를
목록에서 뺄 수 있으니, 없다고 사라진 것은 아닙니다.

## dot watch

작업자에게 리드가 필요해지거나 Dot이 답이 없어지면 이유를 `events`에 담아 끝납니다. 1분마다 보며 아무것도 바꾸지 않습니다.

| 옵션 | 뜻 |
|---|---|
| `--after <id>` | 이보다 새로운 소식만. 처음에는 시작할 때의 `task`(여럿이면 가장 이른 것), 다음부터는 지난 답의 `after`입니다. 소식은 한 번씩만, 빠짐없이 알립니다. 없으면 이미 나온 결과를 놓칩니다 |
| `--worker <alias\|id>` | 이 작업자와, 그 일을 이어받은 작업자만. `--after`가 없으면 이미 끝났더라도 마지막 과제에 대해 알립니다 |
| `--only <reason,...>` | 이 이유로만 끝납니다. `dot`은 Dot에 대한 세 가지입니다. 저절로 이어서 일하는 작업자가 남지 않았을 때도 끝납니다 |
| `--quiet <minutes>` | 몇 분부터 조용한 것으로 볼지(30) |
| `--for <minutes>` | 얼마나 기다릴지, 1440까지(240) |

| `reason` | 뜻 | 함께 오는 값 |
|---|---|---|
| `done` | 결과가 나왔음 | `resultId`, `text`. 새 작업자가 고친 것이 없으면 앞의 결과인 `keepsResult`, `result`도 |
| `question`, `blocked` | 답을 기다림 | `answerTo`, `text` |
| `not_started`, `ended` | 시작하지 못했거나 Dot이 `dot send`를 거절함, 결과 없이 끝남 | `why` |
| `uncertain` | 과제를 받았는지 알 수 없음 | |
| `stopped` | `DONE` 없이 차례가 끝남 | `lastHeardAt`, 마지막 보고인 `text`, 이제 할 일인 `meaning`, 과제를 열지도 못했으면 `neverStarted`, Dot이 본 오류가 있으면 ChatGPT의 원문인 `stopReason` |
| `quiet` | `--quiet` 분 동안 소식이 없음 | `lastHeardAt` |
| `dot_silent`, `dot_unreachable`, `dot_back` | Dot이 답이 없음, 신호를 받지 못함, 다시 답함(`--after`를 줬을 때만) | `waiting`, `since`나 `backAt`. 작업자 없이 Dot마다 한 번 |

- `text`는 작업자가 쓴 글입니다. 6,000자를 넘으면 잘려 `…`로 끝나고, 결과가 네 건 이상이면 네 번째부터는 글이 빠집니다. 그럴 때는 `read`에 전문을 읽는
  명령이 나옵니다.
- `working`은 아직 일하거나 자리나 Dot을 기다리는 작업자, 그리고 전에 알린 대로 리드를 기다리는 작업자입니다. `answerTo`가 있으면 답을,
  `attention: "uncertain"`이면 `dot check`를 기다립니다.
- `leftOut`에는 `--only`나 `--worker`로 뺀 소식의 이름이 나옵니다. `after`는 그 소식도 지나가기 때문입니다. `gap`이 있으면 `--after` 뒤의 메일이
  그사이 보관되어 그때 끝난 일이 빠졌을 수 있습니다. `dot list --include-retired`로 보세요.
- 새 작업자가 이어받은 일은 따라가고, 닷 리드가 나눠 맡긴 일은 그 리드에게 맡겨 둡니다. 직접 끝낸 작업자는 그
  작업자를 기다리던 감시에만 알립니다.
- 읽거나 답하거나 확인할 것이 없으면 `next`는 멈춘 작업자에게는 `retire`, 그 밖에는 일하는 작업자가 있을 때 `watch`, 없을 때 `none`입니다. 연결이 끊기거나 서버가 잠시 요청을
  받지 않아도(HTTP 429) 10분은 견딥니다. 끝날 때까지 작업자를 읽지 못하면 `outcome_unknown`이나 `server_busy`로 끝나니 같은 명령을 다시 실행하세요.

## dot retire

마당은 즉시 권한을 거두고 Dot에 일하는 작업자와 서브에이전트를 멈추라고 요청합니다. 다른 작업자에게 맡기기 전에 무엇이 아직 실행 중인지 확인하세요. 요청이 실패하거나 PC에서 시작한 프로그램이 계속 실행될 수 있습니다. 이미 쓴 파일은 남습니다.

| 옵션 | 뜻 |
|---|---|
| `--worker <alias\|id>`나 `--all` | 작업자 하나, 또는 이 방에서 내가 시작한 모두. 소유자의 작업자는 남습니다 |
| `--force` | `--worker`와 함께: 시작하는 중이거나 일하는 중이어도 끝냅니다. 하던 과제는 끊깁니다. 그사이 바뀌었으면 `worker_changed`입니다 |

## 파일 하나로 여러 과제

`dot spawn --tasks <file>`은 작업자를 여덟 명까지, 저마다 다른 과제로 시작합니다. `dot send --tasks <file>`은 대기 중인 작업자 여덟 명까지 다음
과제를 줍니다. 파일은 UTF-8 JSON 배열입니다.

```json
[
  { "name": "parser", "purpose": "Fix the crash on blank lines", "material": "demo/parser.mjs and its tests", "needs": "edit",
    "brief": "A blank line ends the parser with a TypeError. Find the cause, correct it and add a test." },
  { "name": "manual", "purpose": "Find options the manual leaves out", "material": "demo/cli.mjs and demo/docs", "needs": "read",
    "brief": "Compare the options in demo/cli.mjs with the manual. List what is missing or wrong, with file and line.", "effort": "high" }
]
```

- **과제마다** `name`(`dot send`는 `worker`, 별칭이나 ID), [범위](lead-cli.ko.md#작업-범위)가 되는 `purpose`, `material`, `needs`, 그리고 과제의
  글인 `brief`가 있어야 합니다. `dot spawn`은 `model`과 `effort`도 적을 수 있고, 없으면 명령의 `--model`과 `--effort`를 따릅니다.
- **옵션** 가운데 `--output-file`과 `--no-recheck`는 모든 과제에 적용됩니다. `--count`, `--pool`, `--wait`, `--add`, `--answer`처럼 과제 하나에 대한
  것은 `--tasks`와 함께 쓰지 못합니다.
- **모두 먼저 검사합니다.** 하나라도 틀리면 아무것도 보내지 않고, 어느 것인지 `hint`가 알려 줍니다. `dot spawn`은 여기서도 미리보기를 보여 주고
  `--yes`로 실행합니다. 미리보기가 없는 `dot send`는 먼저 모든 작업자가 있고 대기 중(`idle`)인지 봅니다.
- **순서대로 보내고 첫 실패에서 멈춥니다.** 이미 접수된 것은 그대로 둡니다. 보내기 시작하면 `tasks`에 과제마다 어떻게 됐는지 나옵니다.

| `status` | 뜻 |
|---|---|
| `accepted` | 마당이 접수했습니다. `task`가 그 번호입니다 |
| `refused` | 실행하지 않았습니다. 이유는 `error`와 `hint`에 있습니다 |
| `unknown` | 접수됐을 수 있지만 분명한 답이 오지 않았습니다 |
| `not_attempted` | 보내지 않았습니다 |

- **이어서 하려면** 같은 과제와 같은 `--request`로 다시 실행하세요. `dot spawn`에는 `--yes`도 붙입니다. 접수된 것은 다시 보내지 않고 나머지를 이어서
  합니다. 번호 하나는 이 과제들과 이 순서에만 쓰며, 다르면 `request_conflict`입니다. 무엇을 바꾸려면 남은 과제를 새 파일에 적고 `--request` 없이
  실행하세요.
- **`--request` 없이** 실행한 `dot send`는 과제를 처음부터 새로 맡깁니다. 다만 앞선 실행이 답하기 전에 끊겼으면 같은 명령이 거기서 이어집니다.
  그 실행이 무언가를 이미 보냈을 수 있으면 `hint`에 그렇다고 나옵니다. 답이 나왔는데 전달되지 않았을 수도 있으면 먼저 `dot list --job <job>`으로
  확인하세요.
- **`dot send`는 처음 찾은 작업자에게만 보냅니다.** 그사이 그 작업자가 끝났어도, 그 별칭을 새로 받은 작업자에게는 가지 않습니다. 이 모두를 위해 이
  PC에 남는 것은 과제의 해시, 번호, 작업자, 상태이고 글은 남지 않습니다.
- **`watch`**는 하나라도 접수되면 나옵니다. 이 과제들을 모두 지켜볼 `dot watch` 명령입니다. 한 번 실행하고, 그다음은 `after`로 이어 가세요.

## 여러 Dot

`--dot dot1,dot3`처럼 원하는 순서대로 아홉 개까지 지정합니다. 연결되어 있고 답이 없는 상태가 아닌 첫 Dot으로 갑니다. 아무도 받아 가지 않은 동안 그 Dot이 답이 없어지거나 연결이 끊기면 과제를 그대로 들고 다음 Dot으로 옮기고, 앞의 Dot은 더는 시작할 수 없습니다. 모두
답이 없으면 먼저 돌아온 Dot으로 갑니다.

- 지정하지 않은 Dot으로는 가지 않습니다. 시작한 작업자는 그 Dot에 머뭅니다.
- 상태: `ready`, `silent`(답 없음), `unreachable`(신호를 받지 않음), `not_connected`. 작업자의 `choice`에 건너뛴 Dot과 이유가 남습니다.
- 맡을 수 있는 Dot이 없으면 아무것도 시작하지 않고, `no_dot_usable`과 이유(`dots`)가 나옵니다.

## 정해진 모양의 결과

`--output-file`에 JSON 스키마를 주면 `DONE`은 그 모양의 JSON 객체 하나여야 합니다. 맞지 않으면 저장하지 않고 틀린 곳을 알려 주며, 작업자가 다시
보냅니다. 이어받은 새 작업자도 `CHANGED` 줄 다음에 같은 모양으로 씁니다.

- 스키마는 `"type": "object"`이고 최대 2,048바이트, 6단계이며 `type`, `properties`, `required`, `items`, `enum`, `additionalProperties`,
  `description`만 씁니다. 아니면 아무것도 시작하지 않습니다(`invalid_output`).
- 마당은 내용이 아니라 모양만 확인합니다.

## 답에 나오는 것

- **상태:** `spawning`, `idle`, `busy`, `failed`, `retired`. `attention`은 `question`, `blocked`, `uncertain`입니다. 작업자는 과제를 하나씩만
  맡습니다. 하나 더 보내면 `worker_busy`입니다. [작업 콘솔](console.ko.md#콘솔에서-dot-작업자에게-맡기기)에서 온 과제를 할 때도 같습니다.
- **작업자**에는 `alias`, `dot`, `state`, `task`, `requested`가 있습니다. `"gpt-6.2-astra max"` 같은 `requested`는 요청한 값이지 확인한 값이
  아닙니다. ID는 별칭만으로 모자랄 때와, 끝났거나 넘겨준 작업자에 나옵니다.
- **표시**는 해당할 때만 나옵니다. `quiet`, `stopped`와 그 `neverStarted`, `stopReason`([조용하거나 멈춤](lead-stuck.ko.md#소식이-없는-작업자)), `waitsForSeat`, `waitsForDot`(자리나 Dot을
  기다림), `rechecks`, `takenOverBy`([새 작업자](dot-results.ko.md#새-작업자)), `partOf`(닷 리드의 일을 나눠 맡음), `waitsForParts`(나눠 맡긴 일을 기다림),
  `accessReused`, `declineReason`, `retireReason`입니다. 없다고 무엇이 증명되지는 않습니다. 과제를 끝내는 것은 지금 과제에 보낸 `DONE`뿐입니다.
- **변경한 뒤**에는 `request`, 작업자마다 `task`, `outcome`, 있으면 `resultId`, 그리고 `next`(`wait`는 진행 중)가 나옵니다.
- **거절**에는 `ok: false`, `error`, 대개 `hint`가 있습니다. 모르는 필드와 상태도 보여 줍니다.

| 종료 코드 | 뜻 |
|---|---|
| 0 | 끝남, 접수함, 보여 줌, 또는 아직 진행 중(`next: "wait"`) |
| 1 | 거절, 또는 과제가 답을 기다림(`next: "answer"`) |
| 2 | 잘못 쓴 명령, 또는 더는 맞지 않음: `binding_drift`, `preview_required`, `request_conflict`, `worker_changed`, `invalid_tasks`, `invalid_output` |
| 4 | [알 수 없음](lead-stuck.ko.md#무슨-일이-있었는지-모를-때): 같은 `--request`로 다시, 또는 `dot check` |
