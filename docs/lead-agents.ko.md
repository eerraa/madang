[English](lead-agents.md) | **한국어**

# 에이전트, 키, 방 점검

[madang](../README.ko.md) · [리드 CLI](lead-cli.ko.md) · [리드가 막혔을 때](lead-stuck.ko.md) · [Dot 작업자 명령](dot-commands.ko.md) · [작업자가 끝났을 때](dot-results.ko.md) · **에이전트, 키, 방 점검** · [참고 자료](reference.ko.md)

ChatGPT 밖의 에이전트와 일하거나, 명령이 어느 키를 쓰는지, `doctor`의 답이 무슨 뜻인지, 누가 무엇을 정하는지 알고 싶은 리드를 위한 페이지입니다.

## 방 안의 에이전트

에이전트는 이 PC의 T3 Code, Codex, Claude Code, Pi 세션이나 일손 작업자입니다. 시작하고 다시 깨우는 것은 각자의 호스트이고, 마당은 방 하나에
쓰는 키를 줍니다.

```text
node madang.mjs agent add rev1 --job demo/review
node madang.mjs agent add rev2 --job demo/review --bind t3:<thread id> --ttl 8 --note "tests"
node madang.mjs agent add ilrev --job demo/review --bind ilson:<connection uuid>/ilrev
node madang.mjs agent brief rev1 --job demo/review
node madang.mjs agent brief ilrev --job demo/review --via ilson
node madang.mjs agent list --job demo/review
node madang.mjs agent remove --job demo/review --key <keyId>
```

| 명령 | 하는 일 |
|---|---|
| `add` | 새 라벨로 이 방의 키를 발급합니다. 이미 키가 있는 라벨은 거절합니다. `--bind`는 키를 쓸 세션을 정합니다. `t3:`, `codex:`, `paseo:`, `ilson:<connection UUID>/<agent id>` 가운데 하나입니다. 없으면(`first`) 처음 쓴 세션의 키가 됩니다. `--ttl`은 시간 단위이고 내 키보다 길 수 없습니다. 답에는 `keyId`와 키 파일 경로가 있고 토큰은 없습니다 |
| `brief` | 에이전트에게 건넬 글을 출력합니다. 쓸 명령, 쓰는 키, 끝내는 법이 들어 있습니다. 이 PC만 읽습니다. `--via ilson`이면 [이름으로 등록한 메일 프로그램의 명령](connect-agents.ko.md#이름으로-등록한-메일-프로그램의-명령)을 씁니다 |
| `list` | 이 방에 쓸 수 있는 유효한 에이전트 키입니다. `lastUsedAt`, `expiresAt`과, 처음 쓴 세션에 묶이는 키라면 이미 묶였는지(`bound`)가 나옵니다 |
| `remove` | 키 하나를 끝내고 파일을 지웁니다. 정확히 이 방만 쓰는 키여야 합니다. 라벨이 같은 키가 여럿이면 `--key <keyId>`로 고르세요. 리드 키나 여러 방을 쓰는 키에는 `key revoke --id <keyId>`가 필요합니다 |

- **일 맡기기:** `send --job <job> --to <label> --kind INSTRUCTION --crid <id> --body-file <file>`로 보내고, 호스트에서 에이전트를 이어 가게 한 뒤,
  `wait --job <job> --instruction <id>`와 `read --job <job> --view room`으로 모읍니다([방에서 작업하기](usage.ko.md#리드의-발송)).
- **일손 작업자**에게는 같은 클라이언트 폴더를 쓰는 [이름으로 등록한 메일 프로그램](connect-agents.ko.md#연결마다-메일-프로그램을-이름으로-한-번-등록하기)과, 첫
  지시 전에 정확한 일손 권한이 필요합니다. 그 권한은 따로 끝나므로, 키를 제거하기 전에 끝났는지 확인하세요.
- **`add`의 답을 잃었다면** 다시 만들기 전에 `agent list`로 확인하세요. 키가 있는데 이 PC에 없으면 그 키를 제거하고 새 라벨을 쓰세요.

## 명령이 쓰는 키

| 명령 | 필요한 것 |
|---|---|
| `doctor` | 이 세션의 리드 키. 직접 발급한 것도 자동으로 받은 것도 됩니다. [자동 로컬 리드](reference.ko.md#자동-로컬-리드)가 켜져 있으면 키가 없는 세션은 `--job`의 방에 쓸 키를 받습니다 |
| `agent add`, `list`, `remove` | 위와 같거나, `--as <label>`이나 `--root`로 고른 키 |
| `agent brief` | 없음 |
| `dot spawn`, `dot send` | 바로 이 방의 자동 키. 직접 발급한 키는 거절합니다 |
| `dot list`, `check`, `watch`, `retire` | 로컬 리드 키를 허용한, 이 PC의 소유자 마당 앱 |

세션은 `T3CODE_THREAD_ID`, `PASEO_AGENT_ID`, `CODEX_THREAD_ID`로 알아봅니다. `doctor`와 `dot`은 `--root`, `--as`, 에이전트 키, `MADANG_AGENT`나
`ILSON_AGENT`가 설정된 세션을 거절합니다. 어느 명령도 다른 키로 바꿔 쓰지 않습니다. 자세한 것은 [명령이 사용하는
키](reference.ko.md#명령이-사용하는-키)에 있습니다.

## 방 점검: doctor

`node madang.mjs doctor --job demo/review`는 이 방의 리드가 될 수 있는지와 방에 무엇이 남아 있는지 알려 줍니다. 이 방에 쓸 키를 받거나 갱신할 수
있지만 다른 것은 바꾸지 않으므로 몇 번이든 실행해도 됩니다.

```json
{"ok":true,"job":"demo/review","now":"2026-12-20T08:00:00.000Z","lead":{"label":"reviewlead","expiresAt":"2026-12-20T09:00:00.000Z","automatic":true},"protocols":{"dotWorkers":4},"state":"open","incomplete":false,"outstanding":{"instructions":1,"questions":0,"waiters":0,"workers":0,"atLimit":false},"next":"review_pending"}
```

`lead`는 내 키와 끝나는 때입니다. `protocols`는 서버가 할 수 있는 것입니다. `incomplete`는 이 방의 메일이 빠졌다는 뜻입니다. `outstanding`은
열린 지시와 질문(각각 50까지, 50이면 `atLimit`), 기다리는 쪽, 시작하거나 일하는 Dot 작업자(`workers`)의 수입니다.

| `next` | 뜻 |
|---|---|
| `choose_route` | 남은 일이 없습니다. 일을 맡기세요 |
| `review_pending` | 기다리거나 과제를 더하거나 지시를 바꾸기 전에 남은 일을 보세요. 작업자는 `dot list --job <job>`에 나옵니다 |
| `reconcile_history` | 메일이 빠졌습니다. 실제로 된 일과 먼저 맞춰 보세요 |
| `consider_registration` | 그런 방이 없습니다(`state: "unregistered"`) |
| `stop` | 닫혔거나 보관된 방입니다 |

`hint`가 있는 `error`는 할 일을 직접 알려 줍니다.

| `error` | 뜻 |
|---|---|
| `lead_keys_off`, `room_closed`, `server_busy` | 이 PC에서 로컬 리드 키가 꺼져 있거나, 방이 닫혔거나, 서버가 지금은 요청을 받지 않습니다 |
| `lead_unavailable` | 마당 앱이 이 PC에서 실행되지 않거나, 다른 서버를 쓰거나, 소유자가 이 세션을 막았습니다 |
| `not_enrolled`, `binding_required` | 이 세션에 리드 키가 없거나, 리드 키를 가질 수 없는 세션입니다 |
| `missing_key`, `expired`, `invalid_binding`, `lead_required` | 이 세션의 키가 없어졌거나, 끝났거나, 맞지 않거나, 리드 키가 아닙니다 |
| `outside_scope`, `access_refused` | 키가 이 방에 닿지 않거나 서버가 거절했습니다 |
| `status_unavailable`, `incompatible_status` | 쓸 만한 답을 받지 못했습니다. 방이 비었다는 뜻은 아닙니다. 서버로 가는 길을 무엇이 막는지 알면 `hint`가 말합니다 |

종료 코드 0은 방을 점검했다는 뜻이며, 없는 방도 그렇습니다. 닫힌 방은 직접 발급한 리드 키로만 점검할 수 있습니다. 자동 리드 키는 방과
함께 끝나므로 `room_closed`가 나옵니다. 1은 믿을 결과가 없음, 2는 잘못 쓴 명령입니다. 이 결과가 권한을 주지는 않습니다.

## 출력

`doctor`와 `dot`은 JSON 객체를 한 줄에 하나씩, `agent brief`는 글을 출력합니다. `agent add --bind`의 답에는 세션 ID와 이 PC의 경로가 있으니
공유하기 전에 빼세요. 다시 보낼 수도 있는 메일에는 `--crid`를 붙이세요. 같은 내용으로 다시 보내면 `duplicate: true`가 옵니다.

## 누가 무엇을 결정하는가

결과물은 에이전트의 호스트가 검사하고 고치며, 마당은 보고를 전달하고, 받아들일지는 리드가 정합니다.

| 누가 | 정하고 하는 일 | 하지 않는 일 |
|---|---|---|
| 소유자 | [로컬 리드 키](reference.ko.md#자동-로컬-리드)를 허용하고, Dot마다 켜고 끄고, [누가 결과를 더 볼지](dot-results.ko.md#완료-후-확인) 고릅니다. 직접 발급하는 리드 키, 연결, 일손이 해도 되는 일, 그리고 푸시, 배포, 삭제, 계정과 키처럼 소유자만 정하는 일을 승인합니다 | 에이전트의 메일이 소유자를 대신하지 않습니다 |
| 리드 | 방법과 과제를 고르고, 에이전트와 작업자를 넣고 빼고, 보고를 평가합니다 | 소유자의 승인 없이 루트 키를 쓰지 않습니다. 메일을 승인으로 보지 않습니다 |
| 마당 | 신원, 방, 메일, 전달과 완료의 기록을 지키고, 방을 닫기 전에 점검합니다 | PC 접근 권한을 주거나, 서버에서 에이전트나 모델을 시작하거나, 전달됐다고 일이 됐다고 보지 않습니다 |
| Dot | 작업자를 시작하고(`spawn_agent`), 깨우고(`followup_task`), 목록을 알려 줍니다(`list_agents`) | 직접 일하거나 승인하지 않습니다. 결과는 받지 않으며, 시작했다고 해서 실제로 도는 모델이 증명되지는 않습니다 |
| 에이전트 호스트 | 자기 세션을 시작하고, 다시 깨우고, 멈춥니다 | 다른 에이전트의 키를 읽지 않습니다 |
| 일손 | PC 접근을 모두 정합니다. 폴더, 편집, 명령, 프로그램, 그리고 언제 끝나는지 | 마당 키를 읽거나 방의 일을 결정하지 않습니다 |
