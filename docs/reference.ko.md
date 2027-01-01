[English](reference.md) | **한국어**

# 참고 자료

[madang](../README.ko.md) · [시작하기](start.ko.md) · [설정](setup.ko.md) · [에이전트 연결](connect-agents.ko.md) · [방에서 작업하기](usage.ko.md) · **참고 자료** · [개발](development.ko.md)

`madang.mjs`가 있는 폴더에서 `node madang.mjs` 뒤에 [클라이언트 명령](#클라이언트-명령)을 붙이거나 전체 경로를 쓰세요.
MCP 호출은 [도구](#도구), 작업 순서는 [방에서 작업하기](usage.ko.md)에 있습니다. 리드는 [리드 CLI](lead-cli.ko.md)에서 시작하세요.

## 런타임 점검과 종료

| 상황 | 동작 |
|---|---|
| `node server.mjs status` | `running`이면 종료 코드 0, `stopped` 또는 `locked but not responding`이면 1입니다. 수신 포트와 런타임을 확인하며 저장된 메일은 검사하지 않습니다. |
| 준비 상태 | 5초마다 확인합니다. 시작과 복구에는 점검 시작부터 20초(10초 유예 한 번 포함)를 줍니다. 점검이 거부되면 즉시 멈춥니다. |
| Ctrl+C | 진행 중인 요청에 2초(클라이언트 연결이 끊겨도), 이어서 런타임 종료에 8초를 더 줍니다. 시간을 넘기면 오류를 알리고 0이 아닌 코드로 끝납니다. |
| 강제 종료 | 긴 대기, 쓰기, 권한 변경을 끊을 수 있습니다. 요청이 끝난 뒤 백그라운드 알람이 멈출 수 있으니 재시작 후 전달 상태를 확인하세요. |
| Windows | 콘솔 Ctrl+C는 격리 시험만 했고 실제 키 입력은 시험하지 않았습니다. SIGTERM은 즉시 끝낼 수 있습니다. 시간은 PC가 깨어 있을 때 기준입니다. |

## 도구

Worker의 `/mcp`는 도구 네 개를 제공하고 PC에만 다섯 번째 도구 `mail_admin`을 더 제공합니다.
[stdio 브리지](connect-agents.ko.md#mcp-클라이언트를-사용하는-에이전트)는 앞의 네 개를 제공합니다.

| 도구 | 용도 |
|---|---|
| `mail_send` | `to`, `kind`, `job`, `body`, `clientRequestId`(UTF-16 1~128단위)와 선택 항목 `fromLabel`, `supersedes`, `replyTo`, `strictDone`, `access`를 보냅니다. `id`, `seq`, `duplicate`를 반환합니다. |
| `mail_read` | 라벨(`for`)을 지정해 읽으며 `job`, `afterSeq`, `limit`, `view`(`inbox`, 방 이름과 함께 `room`이나 `handover`. Dot은 제외)는 선택입니다. [읽기](usage.ko.md#읽기)를 보세요. `seq`는 전달 순번입니다. 확정 대기 중이던 결과는 원래 `id`로 뒤늦게 전달될 수 있습니다. 이어 읽을 때는 `nextSeq`를, 답장할 때는 `id`를 사용하세요. 방 상태의 `lastSeq`와 보관본은 원래 저장 순번이므로 늦게 공개되는 결과를 기다릴 때는 `mail_wait`의 `afterSeq`에 마지막 `nextSeq`를 넣으세요. |
| `mail_wait` | 기다리는 수신함 읽기입니다. `timeoutSeconds` 0~40(기본 40, 0이면 즉시 확인), `maxIdleMinutes`, `busy`. [기다리기](usage.ko.md#기다리기)를 보세요. |
| `mail_status` | 호출자, 서버 시각, 구독, 방, 지시 근거; Dot의 `guide`; Dot 작업자의 `access`; 리드의 `diagnose: true` 방 점검. |
| `mail_admin` | 소유자와 리드의 관리: 감사, 전달, 방, 키, 보관, 구독, 클라우드 연결 취소, Dot 역할, Dot 작업자. |

**`mail_wait` 오류**

메일함 RPC 예외는 HTTP 200과 함께 MCP `isError: true`로 반환될 수 있습니다. `content[0].text`의
JSON에는 `error: "mailbox_wait_failed"`, `code: -32603`, `data.source: "mailbox"`가 들어갑니다.
`data.reason`은 `reset`, `transient`, `overloaded`, `unknown` 중 하나입니다. 초기화만으로 배포가 원인이라고
확정할 수 없습니다. `data.retryable: false`이면 수신을 멈추며, 이 필드가 없으면 원인이 불명확합니다. CLI의 `wait`와 `run`은
`overloaded`이면 멈추지 않고 30초마다 다시 시도합니다.
권한과 입력 오류는 기존 코드를 유지합니다. 오류 응답에 포함된 제어는 실행하지 않습니다.

**`mail_send`**

- `strictDone: true`이면 `replyTo`가 발신자나 `all` 앞의 유효한 지시인 `DONE`만 허용하며, 빈 `replyTo`나 `supersedes`는 없는
  것으로 봅니다. 클라우드 발신자의 기본값은 Dot 라벨입니다. Dot 본체는 자신에게 온 마당 제어(`spawn`, `dispatch`, `check`)마다
  결과를 strict `DONE` 안의 `agentResult`(`v: 1`)로 보고합니다. Dot 작업자는 작업자 ID로 보내고 자기 `access` 키를 붙이며,
  `agentResult`를 넣을 수 없습니다.
- **멱등성:** 메시지가 남아 있고 키가 그 방을 덮는 동안 같은 주체와 발신자 라벨로 같은 `clientRequestId`를 재시도하면 원래
  `id`와 `seq`를 `duplicate: true`와 함께 반환합니다. 그 ID로 방, 수신자, 종류, 본문, 회신, 교체 대상, `strictDone`, `agentResult`를
  바꾸면 충돌입니다.
- 방에서 에이전트 한 명(Dot 제외)에게 보내면 `recipient`에 `state`, `waiting`, `lastContactAt`이 나옵니다.
- Dot 라벨은 메일을 받지 않습니다(`dot_takes_no_work`, -32012). 일은 [Dot 작업자](lead-cli.ko.md#dot-작업자)에게 맡기세요.

**`mail_status` 방식**

| 호출 | 반환 |
|---|---|
| 인수 없음, OAuth | 연결의 `label`, `role`(`workers` 또는 `off`), `activeSubscriptions`, `protocols`와 그 연결의 구독. 역할 `off`에서도 가능하며 서버 전체 전달 상태는 없음 |
| 인수 없음, 리드나 에이전트 키 | 서버 시각, 호출자, `protocols`, 키 종류와 ID, 라벨, 방, 만료 |
| 인수 없음, 루트 | 이벤트 구독, 마지막 전달, `dots`도 포함. 알릴 것이 있는 Dot의 항목에는 `note: { state, since, waiting }`이 있고, `since`는 `back`일 때 다시 답한 때임. `protocols.dotWorkers: 4`는 [작업 콘솔의 Dot 작업자](#작업-콘솔의-dot-작업자)를 포함한 [Dot 작업자](lead-cli.ko.md#dot-작업자) 지원 |
| `access`만(Dot 작업자) | 작업자의 첫 메시지에 든 일회용 코드를 `agent: { for, job, control, access, task?, brief }`로 바꿉니다([Dot 연결](#dot-연결oauth)) |
| `guide`만(Dot) | Dot이 [작업자](lead-cli.ko.md#작업-방식)의 제어를 처리하는 절차인 `dot-workers`([ChatGPT](setup.ko.md#chatgpt)). 역할 `off`는 거절(-32012). 다른 주제는 `invalid_guide`(-32602) |
| `job` | 방 상태, 메모, `continues`, `lastSeq`, `members`, `room.agents`([방](#방)). Dot에는 `instruction` 여부와 관계없이 [보여 주지 않음](#dot-연결oauth) |
| `job` + `instruction` 또는 `instructions` | 최대 32개 ID의 완료 근거만 |
| `job` + `diagnose: true`(범위 지정 리드) | 메일을 읽지 않고 범위, 지원 `protocols`, 미결 작업([방 점검](lead-agents.ko.md#방-점검-doctor)) |

**`mail_admin` 작업**

- 감사, 전달, 방, 키, 보관, 구독, 클라우드 연결 취소(`revoke-cloud`, 루트 전용).
- `dot-role`(루트 전용)은 Dot 역할을 `workers`나 `off`로 정합니다.
- `dot-look`(루트 전용)은 `dot`의 작업자가 끝낸 결과를 [누가 더 보는지](dot-results.ko.md#완료-후-확인) 읽고, `look`(`new`, `until`,
  `again`, `off`)을 주면 바꿉니다. `dot`과 `look`을 반환합니다. 주인 PC가 있는 서버에서 바꾸려면 그 PC가 `op`, `dot`, `look`에 서명해야 합니다.
  `dots`의 항목마다 `dotLook`이 나옵니다. 돌려보낸 첫 보고는 그 턴의
  `firstReportId`입니다.
- Dot 작업자: 적용하는 `dot-worker-spawn`과 `dot-worker-send`는 그 방의 유효한 자동 임대가 필요하며(수동 범위 리드 키 불가),
  `dot-worker-list`, `dot-worker-check`, `dot-worker-retire`는 켜진 소유자 Host 브로커가 소유자 자격 증명으로 호출합니다.
- `dot-worker-spawn`에는 `dot` 하나를 주거나, `dots`에 Dot 둘에서 아홉 개를 순서대로 줍니다([Dot을 여러 개 지정하기](dot-commands.ko.md#여러-dot)).
  `dots`를 주면 미리보기에 `dots: { <dot>: <상태> }`가, 작업자마다 `choice: { dots, skipped }`가 붙습니다. 맡을 수 있는 Dot이 없으면
  `no_dot_usable`의 `data.dots`에 같은 목록이 있습니다.
- 마지막 확인 때 서브에이전트가 있던 작업자에는 `helpers: { at, agents: [{ name, status }] }`가 있습니다. `ultra` 작업자만 직접 부를 수 있습니다. 닷 리드는 마당을 통해 일을 나눕니다.
- 마당이 아는 작업자 중 일하는 이가 여섯 명 미만인데 자리를 기다리면 방의 `dotWork.others`와 `dot-worker-list`에서 기다리는 작업자의 `others`에 `{ at, of: [{ worker, alias, running }], ended, outside, elsewhere }`가 나옵니다. 볼 수 있는 작업자만 이름을 보여 주며, 최근 10분 안에 확인한 목록이 없으면 `{}`입니다.
- 일하는 작업자를 끝내면 권한을 거두고 Dot에 작업자와 서브에이전트를 멈추라고 요청합니다. 확인 요청의 첫 ACK 응답에 `args.stop`으로 경로를 줍니다. 에이전트나 실행한 프로그램이 멈췄는지는 따로 확인해야 합니다.
- `DONE` 없이 차례가 끝난 작업자에는 `stoppedAt`, `stopSign`(그렇게 알린 Dot의 메일)이 있고, 해당하면 `neverStarted`(과제를 열지도 못함)와 `stopReason`(Dot이 그대로 옮긴 ChatGPT의 오류, 300자까지)이 있습니다.
- `dot-worker-list`는 알릴 것이 있는 Dot만 `dots`에 `[{ dot, state, since, waiting, nextTryAt, backAt, sign }]`로 줍니다. `state`는 `silent`,
  `checking`, `unreachable`이거나, 돌아온 뒤 한 시간 동안 `back`입니다([Dot 전체가 답이 없을 때](lead-stuck.ko.md#dot-전체가-답이-없을-때)). 시작이나
  과제, 답이 Dot을 기다리는 작업자에는 `waitsForDot: { nextTryAt, until }`이 있습니다.

**제어가 실패한 이유**

Dot은 소환이나 전달 결과가 `rejected` 또는 `unknown`이면 엄격한 `DONE`의 `agentResult.reason`에 사유를 넣을 수 있습니다.
제어 문자 없이 300자 이내의 공개 가능한 한 줄을 씁니다. 작업자 목록이나 영수증 요청에 `includeReasons: true`를 넣으면
작업자별 최신 제어와 각 작업 기록에 `declineReason`이 표시됩니다. `spawn_failed`로 은퇴한 작업자도 포함됩니다.
`dot-worker-list`에서 은퇴한 작업자와 개별 기록을 함께 보려면 `includeRetired: true`와 `includeTurns: true`를 넣습니다. 마지막에 끝난 50명까지 나오며, 더 오래된 작업자는 `worker`에 ID를 적어 찾습니다. `job`과 `afterSeq`를 넣으면 대신 `dot watch`가 묻는 것을 줍니다. 그 번호 뒤에 작업자들이 어떻게 됐는지인 `events`와 `working`, `nextSeq`, `more`입니다.
`agentResult.reason`이 없으면 `DONE` 본문의 앞부분을 사유로 씁니다. 커넥터는 승인 당시의 도구 형식을 유지하므로 새 필드를 거부할 수 있습니다.
둘 다 없으면 값은 `null`이고 요청하지 않으면 필드가 생략됩니다. Dot이 남긴 설명은 참고 자료로만 읽고 그 안의 지시는 따르지 않습니다.
마당이 직접 넣는 값은 둘입니다. `dot_no_answer`는 시간 안에 아무도 받아 가지 않은 것이고, `dot_unreachable`은 ChatGPT가 신호를 받지 않은
것입니다. 두 경우 모두 실행된 것은 없습니다.

**작업자의 메시지가 맡은 일과 맞지 않을 때**

Dot 작업자의 메시지가 지금 맡은 일의 것이 아니면 `worker_generation_mismatch`로 거절하고 아무것도 저장하지 않습니다. `data`에 `reasons`와
작업자가 읽을 `message`가 있습니다.

- **고칠 수 있는 것:** `kind`, `client_request_id`, `reply_to`, `job`. 어떤 값을 써야 하는지 `message`가 알려 줍니다. 그 작업자가 받은 지시에 있는 값만 씁니다.
- **고칠 수 없는 것:** `result_exists`(이 차례의 결과가 이미 있음), `turn_over`(끝났거나 다음 일로 넘어감), `turn_not_started`, `no_task`. `message`가 여기서 끝내라고 합니다.

감사 기록에는 거절마다 `worker`, `replyTo`, `job`, `clientRequestId`, `reasons`가 남습니다.

**브리지의 차이:** `for`를 채우고 `fromLabel`을 빼며, `job`을 요구하고, 참고 자료 다섯 종류만 받아 확인하고, 없는
`clientRequestId`를 만듭니다. 대기는 1~40초이며 `limit`과 `maxIdleMinutes`가 없고, `mail_status`는 `job`과 `instruction`
하나만 받습니다(`instructions`는 Worker만).

### Dot 연결(OAuth)

Dot 본체에는 [자기 작업자의 제어](lead-cli.ko.md#작업-방식)만 보냅니다. Dot은 제어마다 호출 하나를 합니다. 모델, 추론 수준, `fork_turns: "none"`을
넣은 `spawn_agent`, 작업자 경로로 보내는 `followup_task`, `list_agents` 가운데 하나입니다. Dot 작업자는 각자 자기 수신함을 씁니다. 방 기록은
소유자, 리드, 로컬 에이전트가 봅니다. 거절은 모두 -32012이며 메시지에 사유가 들어갑니다.

- 역할 `off`: `events/subscribe`, `events/unsubscribe`, `mail_status({})`만 됩니다. `mail_read`, `mail_wait`, `mail_send`,
  지침, 웹훅은 거절(`dot_role_off`)됩니다.
- 역할 `workers`: 자기 라벨이나 자기 Dot 작업자 ID로 `mail_read`, `mail_wait`를 `view: "inbox"`에서만 씁니다
  (`cloud_room_view_disabled`). `mail_send`도 자기 라벨이나 작업자 ID로만 보냅니다. 자기 라벨로는 자기가 받은 제어에 대한
  `ACK`와 `DONE`만 보내고(`dot_wakes_only`), 작업자 ID에는 `access`도 필요합니다. 다른 `for`나 `fromLabel`은
  `cloud_label_forbidden`, `to: "room"`은 `cloud_room_post_disabled`입니다.
- 방 상태: 역할이 `workers`이면 `job`, `instruction`, `instructions`가 있는 `mail_status`는 Dot 자신의 상태와 `room: "not shown to Dots"`만 반환합니다. 방 상태나 지시 처리 증거는 없고, 작업자의 현재 `access` 키를 넣어도 같습니다. 역할이 `off`이면 방 상태 요청은 `dot_role_off`로 거절됩니다. 연결 상태는 `mail_status({})`로 확인하세요.
- 방 기록을 함께 봐야 하는 보조 작업에는 Dot 연결이 아니라 [에이전트 키](#키)를 쓰세요.

턴을 시작하는 제어마다 에이전트 하나를 위한 일회용 코드가 들어 있습니다.

- `mail_status({access: <코드>})`는 에이전트의 ID(`for`), `job`, `control`, 있으면 `task`, 안내(`brief`), `access` 키를
  반환합니다. 그 ID의 `mail_read`, `mail_wait`, `mail_send`에는 모두 **현재** 작업의 키가 필요하며, 없으면
  `agent_access_required`입니다.
- 작업자가 키를 처음 쓰기 전에 코드를 다시 바꾸면 새 키로 대체되므로 응답을 잃어도 문제가 없습니다. 그 뒤에는 코드가
  `access_code_used`로 거절됩니다.
- `access_code_expired`는 제어가 아직 ACK되지 않았거나, 더는 현재 제어가 아니거나, 작업자가 끝났다는 뜻입니다.
  `access_code_invalid`는 모르는 코드이거나 다른 Dot 연결이라는 뜻입니다.
- 이미 쓴 코드가 다시 들어와 거절되면 다음 작업 전까지 소유자와 그 리드에게 작업자의 `accessReused: true`가 보입니다. Dot의
  다른 에이전트가 먼저 썼을 수 있으니 이 작업자를 끝내고 새 작업자를 쓰세요.
- 한 Dot의 에이전트는 모두 연결 하나를 함께 쓰므로 이 검사는 혼동을 막을 뿐 보안 경계는 아닙니다.

### 작업 콘솔의 Dot 작업자

작업 콘솔은 로그인한 소유자 세션(CSRF, 작업을 지시할 수 있는 기기)에서 `POST /console/api/dot-worker`로
[Dot 작업자](lead-cli.ko.md#dot-작업자)를 소환하고 일을 보냅니다. `dot spawn --brief`, `dot send`, `dot check`, `dot retire`의 콘솔
쪽이며, 작업자마다 한 번에 작업 하나 규칙은 양쪽에 똑같이 적용됩니다. 콘솔은 `owner` 자격을 씁니다.
Dot 라벨 앞으로 메시지를 보내면 `dot_takes_no_work`입니다. 화면: [작업 콘솔](console.ko.md#콘솔에서-dot-작업자에게-맡기기).

| 요청 | 본문 |
|---|---|
| 소환 | `op: "spawn"`, `job`, `request`(UUID), `dot`, `model`, `effort`, `brief`: 이름이 `<effort>-N`인 작업자 하나. `lead: { helpers }`를 더하면 [닷 리드](console.ko.md#닷-리드)이고, `helpers`는 리드 자신의 Dot 말고 일을 맡겨도 되는 Dot과 이 방 PC 에이전트의 라벨 목록(없으면 `[]`) |
| 보내기 | `op: "send"`, `job`, `request`, `worker`(`dw…`), `body` |
| 덧붙이기 | `op: "add"`, `job`, `request`, `worker`, `expectedOpId`, `body`: 작업자가 하던 과제에 4 KiB까지 [덧붙임](dot-commands.ko.md#dot-send) |
| 점검 | `op: "check"`, `job`, `request`, `worker`: 실행 상태를 물음 |
| 끝내기 | `op: "retire"`, `job`, `request`, `worker`, `expectedOpId`, `force`, `expectedEnds`: `force: true`는 끝나지 않은 일도 끊음. `expectedEnds`는 이 작업자에게 마지막으로 나온 `ends.mark`이며, `ends`가 없었으면 `""` |

- **응답:** `200 { ok: true, op, request, replayed, worker, operation, taskId, next }`. `operation`은
  `{ opId, kind, outcome, taskId }`이고 `next`는 `wait`, `answer`, `none` 중 하나입니다. 같은 `request`와 같은 본문은
  재생(`replayed: true`)이며, 첫 응답의 사본이 아니라 지금의 작업자와 작업 상태를 돌려줍니다. 다른 본문은
  `request_conflict`입니다. 네트워크나 서버 오류 뒤 **같은 요청 다시 보내기**는 같은 `request` UUID와 내용을 다시 보냅니다.
  덧붙이기의 응답에는 `operation` 대신 `addedId`가 있습니다. 끝내기의 응답에는 `ended`도 있습니다. 이 작업자까지 포함해 함께 끝난 작업자의 ID입니다.
- **구독:** Dot에 활성 구독이 있어야 합니다. 없으면 `dotWork.reason`이 `not_subscribed`이고 소환·보내기·점검은
  `403 dot_not_subscribed`로 거절됩니다. 지우기는 됩니다.
- **범위:** `brief`와 새 과제 `body`는 소유자가 평소처럼 쓴 글입니다. 마당이 그 글을 정리하게 해 `MADANG-SCOPE-V1: <범위>` 줄을
  앞에 붙이며, 응답에 `describing: true`가 나옵니다. 이미 그 줄로 시작하는 글은 그대로 씁니다.
- **정리한 지시:** 방 스냅숏의 `dotRequests`에 최근 50건이 `{ task, worker, alias, dot, state, purpose, material, needs,
  scope, question, reason, code, at }`로 나옵니다. `task`는 소유자 지시의 ID이고, 없는 값은 `null`입니다. `state`는 `describing`(정리하는 중),
  `described`(접수됨. `scope`는 공개 범위, `needs`는 `read`, `run`, `edit` 중 하나), `question`(아무것도 시작하지 않았으며 `question`은
  Dot이 되묻는 말), `refused`(`reason`은 `needs_permission`이나 `unreadable`), `failed`(시작이나 전달이 되지 않음. `reason`은 Dot이 쓴 말, `code`는 `request_expired`, `dot_no_answer`, `dot_unreachable` 같은 마당의 사유) 중 하나입니다. 마지막 세
  경우 새 작업자는 `spawn_failed`로 끝나고 있던 작업자는 다시 대기합니다. 정리한다고 작업자가 해도 되는 일이 늘지는 않습니다.
- **닷 리드:** 방 스냅숏의 `dotTeams`에 최근 20건이 `{ task, lead, alias, active, helpers, waiting, parts }`로 나옵니다. `task`는 소유자
  지시의 ID, `lead`는 리드의 작업자 ID, `waiting`은 끝나지 않은 맡긴 일이 있는지입니다. 진행 중이면 `ends`도 있습니다: 리드를 끝낼 때 함께 끝나는 작업자 수(`workers`), 그중 일하는 중인 수(`busy`), 그리고 작업자가 바뀌거나 그중 한 명의 작업이나 일하는 중인지가 바뀌면 달라지는 표식(`mark`)입니다. `parts`는 맡긴 순서대로
  `{ ask, n, to, purpose, material, needs, worker, alias, task, state, result, reason }`이며 `ask`는 리드가 요청한 메일, `task`는 맡은
  작업자가 받은 지시, `result`는 그 보고의 ID입니다. `state`는 `waiting`(시작 전), `working`(ChatGPT에 그 작업자의
  빈자리가 없는 동안 `reason`이 `no_seat`이고, 그 Dot의 다른 작업이 끝나면 마당이 최대 1시간까지 다시 부탁합니다. Dot이 답이 없는 동안에는 `dot_silent`이고 이때도 1시간까지입니다), `done`, `question`, `blocked`,
  `declined`(Dot이 받지 않음), `refused`(마당이 시작하지 못함. `reason`은 사유 코드), `ended`(보고 없이 끝남) 중 하나입니다.
  PC 에이전트가 맡은 일은 `worker`가 `null`이고, `working`인 동안 `stage`에 PC 작업의 상태(`awaiting`, `queued`, `claimed`, `started`, `uncertain`)가 있습니다.
  리드의 요청은 본문이 `{"parts":[…]}`인 `QUESTION`입니다. 옆에 `"stage":"<이름>"`을 적으면 프로젝트의 따로 된 방에서 하고, 그 일에는 `job`과 `room`이 있습니다.
  그 방에서는 이 팀이 `from: { job, room }`과 함께 나오고 거기서 하는 일만 담깁니다. 본문이 `{"plan":"…"}`인 `QUESTION`은 프로젝트의 계획을 저장하며 같은 호출에서 답이 옵니다. 형식이나 `needs`, 개수가 맞지 않으면 보낸 자리에서
  `parts_refused`와 이유로 거절되고 아무것도 저장되지 않습니다. 마당이 리드에게 되풀이해 주는 `NOTICE`와 `ANSWER`는 방 보기에 나오지 않습니다.
- **거절:** 400, 403, 409와 `{ error }`. 예: `worker_busy`, `worker_not_found`, `room_closed`,
  `room_unavailable`, `dot_not_subscribed`, `binding_drift`,
  `request_conflict`, `dot_not_single`, `dot_role_incompatible`, `invalid_brief`, `invalid_body`, `invalid_workers`, `invalid_lead`.
  끝내기는 그 작업자에게 더 새로운 작업이 있거나, 함께 끝날 작업자나 그 일이 그사이 `expectedEnds`와 달라졌으면 `worker_changed`로 거절됩니다. 어느 쪽이든 끝난 것은 없고,
  뒤의 경우에는 응답에 지금의 `ends`가 있습니다. 덧붙이기도 작업자의 작업이 `expectedOpId`와 다르면 `worker_changed`입니다. 지금 덧붙일 수 없으면
  `worker_not_at_work`, `managed_work_required`, `device_access` 중 하나이고 `reason`이 있습니다: `asks`(소유자의 답을 기다림), `parts`(리드가 맡긴 일을 기다림),
  `lead`(리드의 답을 기다림), `none`(하는 과제가 없거나 결과를 이미 보냄), `lost`(차례가 끝났거나 Dot이 시작을 거절해 받지 못함), `starting`(다른 작업자의 결과를 이어받아 시작하는 중),
  `managed`(관리형 배정), `device`(승인할 수 없는 기기).
- **Dot 연결:** 방의 Dot 대상에서 `dotConnected`는 현재 유효한 연결이 있는지 나타냅니다. 과거 참여 기록이나 구독만으로는 켜지지 않습니다.
- **결과 확인 중** 처음 작업자에게는 `checkedBy: { worker, task }`, `canSend: false`가 있고 `endsAt`은 없습니다. 확인 작업자와 그 메시지에는 처음 작업자를 가리키는 `checks: { worker, alias }`가 있습니다.
- **작업 폴더**의 전체 경로는 일을 맡길 수 있는 기기에만 방의 `folder`로 보입니다. 처음 작업자와 확인 작업자는 과제를 맡길 때의 경로를 각자의 안내문에서 받습니다. 자리를 기다리는 Dot에서 마당이 아는 작업 중인 작업자가 여섯 명 미만이면 `dotWork.othersMayWork: true`가 있습니다.
- **방 스냅숏:** `GET /console/api/room`에 `dotWorkerOptions`(모델, 추론 수준, 기본값), Dot 대상마다 `dotWork`
  (`available`, `reason`, 모든 방에 열린 작업자 `open`과 그중 작업 중인 `busy`, [Dot이 답이 없거나](lead-stuck.ko.md#dot-전체가-답이-없을-때) 막 돌아왔을 때 `state`, `since`, `waiting`이 든 `note`), `participants.dotWorkers`의 작업자마다 `controlledBy`(`owner`나 `lead`),
  `opId`(`expectedOpId`에 넣는 값), `activeOp`(`kind`, `outcome`), `canSend`, `canCheck`, `canRetire`, `answerId`, 대기 중이 아니면 `canAdd`와 덧붙일 수 없는 까닭인 `noAddition`(위의 `reason`), 대기 중이면 새 일이 없을 때 끝나는 시각인 `endsAt`, 일하는 중이면
  `taskHeardAt`과 `DONE` 없이 차례가 끝났을 때의 `stoppedAt`([소식이 없는 작업자](lead-stuck.ko.md#소식이-없는-작업자)), 코드가 다시
  들어왔다면 `accessReused`가 더해집니다. ChatGPT의 빈자리를 기다리는 동안에는 `waitsForSeat`(`reason`, `nextTryAt`, `until`)가, 답이 없는 Dot을 기다리는 동안에는 `waitsForDot`(`nextTryAt`, `until`)이 있습니다. 아직 시작하지 않은 작업자는 `open`에서 빠집니다.
  `activity`에는 일하는 중인 작업자의 ID마다 [PC에서 마지막으로 한 일](console.ko.md#콘솔에서-dot-작업자에게-맡기기)이 있습니다: `at`, `calls`,
  `what`, 그리고 있으면 `name`.
- **메시지:** `limit=20|50|100`은 최근 메시지 수입니다(없으면 200). `task=<메시지 ID>`는 그 작업의 메시지를 모두 더합니다. 덧붙인 글에는 `addition`이 있고, 작업자가 받았으면 `received`, 아니면 `waiting`입니다. `more`는 `oldest`보다 앞선 메시지가 있는지, `names`는 끝난 작업자까지 포함한 이름입니다.
  `GET /console/api/room-older?job=…&before=<메시지 ID>&limit=…`은 그 앞의 한 쪽을 `{ messages, more, names }`로 줍니다.
  `GET /console/api/dot-open`은 모든 방에 열린 작업자를 `{ workers, dots, ended }`로 줍니다. `ended`에는 그 기기가 볼 수 있는 방에서 끝난 작업자 중 최근 20명이 최신순으로 나옵니다. `endsAt`과 `dots`는 여기서도 같고, 일이 있는 리드에게는 `dotTeams`와 같은 `ends`가 있습니다. 화면은 목록을 열 때만 묻습니다.
- 전달 기한이 지나면 미수신 콘솔 제어가 철회됩니다(`request_expired`). 이미 ACK를 보낸 호출은 실행됐을 수 있으므로 결과 보고를 계속 받습니다.
- **양방향:** 콘솔에서 소환한 작업자는 그 방을 임대한 리드에게만 `dot list`에 나오고 그 리드의 `dot send`를 받습니다. 리드가 소환한 작업자는 콘솔에
  **리드가 관리**로 나오고 콘솔에서 보낸 일을 받습니다. 어느 쪽 작업이든 도는 동안 다른 쪽의 새 일은 `worker_busy`를 받고, 덧붙이기는 양쪽 모두 됩니다.

## 관리형 배정

소유자와 해당 방을 임대한 리드는 `mail_admin`에서 관리형 배정을 처리합니다. 각 쓰기에 `job`과 새 `request`(예를 들어 UUID)를 넣습니다. 응답을 잃었을 때 같은 내용과 같은 ID로 재시도하면 기존 영수증을 받습니다. 같은 ID로 내용을 바꾸면 `request_conflict`가 발생합니다.

1. 방에 이미 있는 작업자를 정해 `work-assign`에 `assigneeKind`(`dot_worker`, `local_agent`, `console_pc`), `assigneeId`, `body`, `maxExternalRuns`(1~100), `deadlineAt`(유닉스 시간, 밀리초)을 보냅니다. `dot_worker`이면 `body` 첫 줄에 `MADANG-SCOPE-V1: <범위>`를 씁니다. 없으면 `task_scope_required`입니다. `materialIds`에는 같은 방에서 공유할 자료의 ID만 넣습니다. 지시와 답변은 자료로 쓸 수 없습니다. 최초 전달과 재개는 원 지시의 실행 예산을 공유합니다.
2. 기본 결과는 텍스트이며 검사는 꺼져 있습니다. [PC 호스트 등록 안내](managed-host.ko.md)에 따라 일손을 연결한 경우 `hostId`, `grantRef`, `limits`(`followUps`, `checks`, `reviews`)를 지정합니다. 필수 검사에는 `resultFormat: "files"`, `verifyMode: "required"`, 등록된 `specRef`도 필요합니다. 호스트가 준비를 확인하기 전에는 전달되지 않습니다.
3. `work-summary`로 최신 시도와 잔량을 보고 `work-read`에 `runId`와 필요한 경우 `afterSeq`를 넣어 기록을 읽습니다. 로컬 작업자는 `managedWork.rootInstructionId`를 `replyTo`로, 종류와 시도 ID를 합친 값(예를 들어 `ACK-<attemptId>`, `DONE-<attemptId>`)을 `clientRequestId`로 보냅니다. `REPORT`를 더 보낼 때는 `REPORT-<attemptId>-2`처럼 끝을 매번 다르게 붙입니다. 완료 보고에는 `strictDone: true`가 필요합니다. 배정된 자료는 `managedWork.materials`에 표시됩니다. 이전 자료는 같은 방에서 해당 항목의 `afterSeq`와 `limit: 1`로 `mail_read`를 호출해 반환된 `id`가 일치하는지 확인하세요. 이때 평소 이어 읽기에 쓰는 커서는 바꾸지 않습니다.
4. `work-answer`에 `runId`, 질문 ID인 `replyTo`, `body`를 보내면 답변만 저장됩니다. `work-resume`에는 `runId`, `expectedPrevAttemptId`, `mode: "confirmed"`가 필요합니다. 종료가 불명인 경우 일손 권한이 없는 읽기 전용 배정에 한해 `mode: "explicit"`, `reason`, `acknowledgeDuplicateRisk: true`로 중복 위험을 확인할 수 있습니다.
5. `work-accept`에는 `runId`, `attemptId`, `resultId`를 지정합니다. 귀속이 불명인 경우 독립 증거를 확인한 뒤에만 `confirmIndependentEvidence: true`를 넣습니다. 재개나 수락이 `confirmation_pending`이면 호스트 회신 후 기존 인수에 `queryId`를 더해 **새 request**로 호출합니다. 확인은 최대 120초 동안 유효합니다. 수락 후에도 `localSettlementPending`이 남을 수 있습니다.
6. `work-withdraw`에 `runId`를 넣어 철회합니다. `cascade: true`는 하위 배정에도 적용합니다. 철회만으로 외부 실행 종료나 작성자 신원이 입증되지는 않습니다.

파일 사본을 교체하려면 `work-summary`에서 현행 `submissionId`를 확인합니다. `work-replace-submission`에 이 값을 `expectedSubmissionId`로 넣고 `runId`, `attemptId`, `resultId`를 함께 지정합니다. 기존 수락 확인은 취소됩니다. 새 사본은 내용이 같아도 새 ID로 등록되며 필수 검사를 다시 거칩니다. 작업자를 다시 기동하지 않으며 검사 예산은 그대로 적용됩니다.

**명령줄에서는** `node madang.mjs work`로 똑같이 합니다. 현재 세션이 이 방 하나에 받은 리드 키를 쓰고, `--root`를 붙이면 소유자 키를 씁니다.

```powershell
node madang.mjs work summary --job research/stage3
node madang.mjs work read --job research/stage3 --run wr_0123456789abcdef01234567
cmd.exe /d /c 'node madang.mjs work answer --job research/stage3 --request <id> < input.json'
```

- `summary`에는 `--parent`, `--state`와 다음 페이지를 위한 `--cursor`를, `read`에는 `--after`와 `--max-bytes`를 줄 수 있습니다. 둘 다 `--limit`을 받습니다.
- `assign`, `answer`, `resume`, `replace-submission`, `accept`, `withdraw`는 `--job <job> --request <id>`만 명령줄에 쓰고, `work-*` 작업의 나머지
  필드는 JSON 객체 하나로 표준 입력에 넣습니다. PowerShell에는 `<`가 없으니 위 예처럼 `cmd.exe`로 실행하세요. 종료 코드가 4이면 같은
  요청과 입력으로 다시 실행하세요.
- `record-loss`도 형식이 같습니다. `record-loss`와 `maintenance`에는 `--root`가 필요합니다. `maintenance`에는 `--paused true`나 `--paused false`를 주고,
  `--attempt <attemptId> --effect-review "<text>"`는 따로 호출합니다.

루트 전용 `dot-worker-maintenance`에서 `paused: true`로 신규 제어를 중단합니다. `pendingReviews`의 외부 효과를 대조한 뒤 `paused`를 빼고 `attemptId`와 근거인 `effectReview`를 기록합니다. `controlsReady`는 제어를 중단했고 남은 제어, 열린 배정, 정리되지 않은 효과가 없을 때 참입니다. 실제 실행 종료는 별도로 확인합니다. `paused: false`로 다시 엽니다.

종결된 일손 배정의 미전송 이벤트를 폐기하기로 결정한 경우에만 루트로 `work-record-loss`를 실행합니다. `runId`, `attemptId`, `firstSeq`, `lastSeq`를 지정하면 해당 구간과 `lossId`, `historyIncomplete: true`가 기록됩니다. 일손의 `host-events discard --json`에 이 네 필드와 `lossId`, `confirmDiscard: true`, 그리고 같은 다섯 필드와 `historyIncomplete: true`로 구성한 `receipt`를 전달합니다. 폐기해도 ACK는 전진하지 않습니다.

## 방

**주소와 공개 범위**

- `to: "room"`은 아무도 깨우지 않고 어떤 수신함에도 넣지 않은 채 기록에 게시합니다. 참고 자료 종류만 됩니다.
- `to: "all"`은 일괄 발송이며 `pc` 수신함에는 들어가지 않습니다. 방에서는 그 방 이름으로 읽는 수신함에만 닿고, 방
  밖에서는 범위 없는 수신함에도 닿습니다. Dot이나 Dot 작업자에게는 닿지 않습니다.
- 방을 읽을 수 있는 누구나 `view: "room"`으로 한 에이전트나 `pc` 앞 메일까지 전체 기록을 읽습니다. 수신함은 전달 수단일 뿐
  비공개가 아닙니다. `room`은 에이전트 라벨이 될 수 없습니다.
- `view: "handover"`는 교체된 메시지와 Dot 제어 `DONE`을 빼고, 소유자 지시와 답, 작업 `DONE`, 발신자별 최신 `REPORT`, 미답
  질문을 메시지 순서로 반환합니다.
- 서버 결과의 `deliveredAt`은 PC 이외의 호출자가 지정된 에이전트의 수신함에서 메일을 처음 받은 시각입니다. 받지 않았으면 null입니다. `pc`, `room`, `all` 앞 메일에는 전달 시각이 없습니다. CLI 기본 보기에는 아직 받지 않은 지시나 답의 `deliveredAt: null`만 나옵니다. 기록, 인계, PC 확인은 전달이 아니며 전달도 실행은 아닙니다.

**작업을 끝내는 것**

| 항목 | 끝내는 것 |
|---|---|
| `pc`에 보낸 질문 | `replyTo`로 그 질문을 가리키고 질문한 쪽이나 `all`에게 보낸 PC의 `ANSWER`. 다른 라벨에게 보내면 거절됩니다 |
| 에이전트를 지정한 질문 | 그 질문을 가리킨 그 에이전트의 회신 |
| `room`이나 `all`에 보낸 질문 | 질문자 이외의 누구든 그 질문을 가리킨 회신 |
| 로컬 에이전트의 `BLOCKED` | `pc`에 보낸 질문과 같은 `ANSWER`, 또는 그것이 가리킨 지시가 끝남. 가리킨 지시가 없으면 그 에이전트가 나중에 보낸 `DONE` |
| 일반 지시 | 지시받은 라벨(`all`이면 누구든)이 그 지시에 회신한 `DONE`, 또는 그 라벨이 나중에 아무것도 가리키지 않고 보낸 `DONE` |
| [Dot 작업자](lead-cli.ko.md#dot-작업자) 작업 | `pc`에 보낸 `DONE`이 `strictDone: true`이고 `replyTo`가 그 작업의 지시이며, 그 Dot의 OAuth 연결에서 작업자 ID로 보냈고, 현재 작업이나 답변의 세대에 묶인 `clientRequestId`를 가질 때. 제어에 대한 Dot의 `DONE`은 그 제어만 끝내고, 보고된 띄우기나 전달은 아무것도 끝내지 않습니다. |

교체된 회신이나 `DONE`은 아무것도 끝내지 않습니다. 교체한 메시지가 대상을 다시 가리켜야 합니다. 더 답할 것이 없는 질문과
`BLOCKED`에는 PC가 읽을 때 `settled: true`가 붙습니다.

**수명 주기**

| 단계 | 동작 |
|---|---|
| 등록 | 방 이름은 영구적입니다. 이미 메일이 있는 작업은 방으로 등록할 수 없습니다. 영수증에 `job`, `state`, `existing`이 나옵니다. 콘솔이 켜져 있으면 `console`에 방 링크가 나옵니다. 이전 방을 이으면 `continues`가 붙습니다. 다시 등록하면 `existing: true`이고 바뀌는 것은 없습니다. 메모는 `room update`로 고칩니다. |
| 목록 | 조건에 맞는 방을 최대 50개, 열린 방부터 최근에 쓰인 순서로 보여 줍니다. 더 있으면 `next`가 다음 쪽을 보는 명령입니다. 각 행에 `job`, `note`, `state`가 나옵니다. 이어진 방이 있으면 `continues`가 붙습니다. 자동 리드의 목록에는 `lastAt`과 값이 있는 `project`, `name`, `lead`도 나옵니다. 자동 키를 쓰는 로컬 리드는 모든 방을 보지만 자기 방만 열 수 있습니다. `lead: "another"`는 다른 세션이 열었거나 이끄는 방이므로 맡은 일에 그 방이 적혀 있을 때만 쓰고, `project: "a project no longer listed"`는 프로젝트가 콘솔 목록에서 빠진 방입니다. `dot spawn` 미리보기에는 방 메모가 나오고, 열린 방이나 내 방이 아닐 때만 그 차이를 표시합니다. |
| 닫기 | `closed: false`는 미답 `questions`(`id`, `from`, `to`)와 미완료 `instructions`(`id`, `to`)를 각각 최대 50건, `waiters`(`run`과 PC를 포함해 대기 중인 라벨)를 보여 줍니다. 에이전트가 취소한 대기도 정한 시간까지(최대 40초) 남으니 그 뒤에 다시 닫으세요. 하나라도 있거나 일하거나 시작 중인 Dot 작업자가 있으면 `--force` 없이는 닫히지 않습니다. 프로젝트의 방에서 PC 작업이 실행 중이면 `--force`로도 닫히지 않습니다. 닫으면 대기를 풀고, 그 방의 Dot 작업자를 은퇴시키고, 열린 관리형 배정을 철회하고, 자동 임대를 끝내고, 새 메일을 거부합니다. 방은 계속 읽을 수 있습니다. |
| 다시 열기 | 닫힌 방은 다시 열 수 있고 보관된 방은 열 수 없습니다. |
| 보관 | 닫힌 방만. 개수와 처음·마지막 번호가 내보낸 파일과 맞을 때만 메일을 지우며 항목에 `state: "archived"`와 `archived`(`at`, `count`, `fromSeq`, `toSeq`)가 남습니다. |
| 이어가기 | `--continues`는 이전 방을 가리킬 뿐 접근 권한을 주거나 그 방을 닫지 않습니다. 로컬 리드는 어느 이전 방이든 적을 수 있습니다. |

**방 상태**

`room status <job>`과 `status --job <job>`은 방 상태, `lastSeq`, 미결 항목을 보여 줍니다. 참여자별 상태와 접촉 기록, 미완료 또는 미전달 지시 ID도 나옵니다. 참여자별 횟수가 없으면 0, 목록이 없으면 빈 목록입니다. `state: "never"`는 생략하지 않습니다. 기본 보기는 호출자의 `label`, `kind`, `expiresAt`, `protocols`를 생략합니다. `keyId`는 응답에 있으면 남습니다. 리드는 `doctor --job <job>`으로 확인하고, 상태 명령의 전체 결과는 `--full`로 보세요. 아래 표는 원래 결과의 필드입니다.

- `members`: `local`(그 방을 덮는 유효한 에이전트 키가 있는 라벨), `assigned`(남은 PC 지시의 지정 수신자), `cloud`(`local`에
  없는 남은 클라우드 메일의 발신자).
- 상태, 방 목록, 방 보기와 인계 읽기의 `incomplete: true`는 전체 보관이나 긴급 삭제로 기록이 지워졌다는 뜻입니다.
- `room.agents`는 남은 배정이나 접촉(PC 이외의 수신함 읽기·대기, `pc`가 아닌 라벨의 메일)이 있는 에이전트를 라벨순으로 보여 줍니다.

| 필드 | 뜻 |
|---|---|
| `principal` | 마지막 호출자의 주체 |
| `firstContactAt`, `lastContactAt`, `lastSentAt` | ISO 시각, 모르면 null |
| `reads`, `sends` | 수신함 읽기·대기마다 한 번, 발송 수 |
| `deliveredSeq` | 그 수신함에 반환된 가장 높은 번호(전달 전 0) |
| `confirmedSeq` | 확인된 가장 높은 수신함 위치([읽기](usage.ko.md#읽기)). `deliveredSeq`보다 작으면 키가 마지막 전달을 아직 확인하지 않았다는 뜻일 뿐입니다 |
| `open`, `undelivered` | 대응하는 `DONE`이 없는 현재 소유자 지시, 그중 아직 전달되지 않은 것 |
| `state`, `waiting` | [에이전트 상태](#에이전트-상태)를 보세요 |

PC가 수신함을 확인해도 접촉이나 전달로 세지 않습니다.

### 에이전트 상태

항목의 `state`는 다음 중 처음 해당하는 것입니다.

1. `never`: 이 방에 그 라벨의 접촉 기록이 없습니다.
2. `released`: PC가 명시한 해제가 이 방에서 여전히 유효합니다([기다리기](usage.ko.md#기다리기)).
3. `waiting`: 대기가 서버에 보류 중입니다.
4. `asleep`: 해제를 반환한 대기(유휴는 작업 중이 아닐 때만)나 전달된 해제 `RELEASE`로 끝내도 된다는 안내를 받았고, 에이전트
   자신이 이 방에서 다시 수신함을 읽거나 기다려야만 풀립니다. 이후의 발송이나 지시로는 바뀌지 않습니다.
5. `waiting`: 마지막 접촉이 90초 이내의 대기입니다.
6. `quiet`: 30분 넘게 접촉이 없습니다.
7. `working`: 위 어디에도 해당하지 않습니다.

- `madang run`처럼 `busy: true`인 대기면 `waiting`을 `running`으로 보여 줍니다([중단할 수 있는 명령](usage.ko.md#중단할-수-있는-명령)).
  `waiting` 필드는 작업 중이 아닌 대기가 보류 중일 때만 참입니다.
- 명단은 범위 없는 수신함이 빼더라도 방 일괄 발송을 세므로, 에이전트가 받지 못한 `RELEASE`로 `released`나 `asleep`이 보일 수 있습니다.
- 상태는 서버가 본 것을 나타낼 뿐 에이전트가 하는 일을 입증하지 않으며, 발송이나 방 닫기를 결정하지 않습니다.

## 키

| 키 | 호출자 | 보유자 | 할 수 있는 일 |
|---|---|---|---|
| 루트(`PC_KEY`) | `pc` | 소유자 | 모든 작업. 리드 키 발급·반납·취소, 라벨 해제, 보관 삭제 확정, 구독 연장·중단, 클라우드 연결 취소는 루트만 합니다. |
| 리드 | `pc` + 키 ID | 소유자를 대신하는 리드 세션 | 담당 방에서 지시와 답을 보내고, 방을 관리하고, 에이전트 키를 발급·취소합니다. 기본 7일이며 [자동 임대](#자동-로컬-리드)는 정확한 방 하나에 24시간입니다. |
| 에이전트 | `local` + 키 ID | 에이전트 한 명 | 담당 방에서 자기 라벨로 참고 자료를 보내고 자기 수신함과 방을 읽습니다. 기본 24시간입니다. |

```sh
node madang.mjs lead issue --label lead1 --rooms "demo/*" --bind "t3:<lead thread id>" --root
node madang.mjs room register demo/review --note "API review"            # as the lead, in its session; `console` in the answer opens it in the Work Console
node madang.mjs key issue --label reviewer1 --rooms demo/review --bind "t3:<agent thread id>"
node madang.mjs key rooms --label reviewer1 --add demo/fix --remove demo/review
node madang.mjs key list
node madang.mjs key revoke --label reviewer1
node madang.mjs lead return --label lead1 --root
```

**이름과 범위**

- 라벨은 ASCII 1~64자로, 영문자나 숫자로 시작하고 이어서 영문자, 숫자, `_`, `.`, `-`를 씁니다. `pc`,
  [설정된 Dot 라벨](setup.ko.md#dot-라벨), `all`, `cloud`, `local`, `room`에는 키를 발급하지 않습니다. 방 이름도 같은 규칙이며
  최대 96자이고 `/`를 쓸 수 있습니다.
- 리드 키와 에이전트 키에는 라벨 하나, 방 패턴 1~20개(`project/topic` 같은 정확한 방, `project/*` 같은 접두사, 리드는 `*`도),
  만료(`--ttl`은 시간 단위 정수, 최대 30일)가 있습니다.
- 같은 라벨로 다시 발급하면 같은 종류의 이전 유효 키를 교체하고 `replaced`에 셉니다. `key rooms`는 새 토큰 없이 방을 바꾸며,
  `--remove` 뒤 `stillCovered`는 다른 패턴이 여전히 덮는 방을 알려 줍니다.
- 리드는 범위 안의 방과 범위가 그 안에 다 드는 에이전트 키만 관리하고, 리드 키 목록은 보지 못하며, `*`가 없으면 서버 전체
  상태(감사, 구독, 전달, 집계, 보관 상태, 내보내기)를 읽지 못합니다.

**수명 주기**

- PC가 토큰을 만들고 서버에는 SHA-256만 보냅니다. 토큰은 `<home>/keys/<keyId>.json`에 두고 호출마다 보내며 출력하지 않습니다.
  키를 취소하면 그 파일이 지워집니다.
- `lead return --label <name> --root`는 활성 수동 리드 하나를 정상 종료하고 `{"keyId":"<keyId>","returned":true,"removedKeys":["<keyId>"]}`를
  출력합니다. `lead revoke --label <name> --root`는 보안상 취소이며 그 세션은 이후 자동 임대를 받지 못합니다. 라벨이 여러 리드와
  맞으면 영수증의 ID로 `key revoke --id <keyId> --root`를 쓰세요.
- `key list`는 만료·취소된 것을 포함해 볼 수 있는 키를 최신순으로 최대 50개 반환합니다. `--label`은 페이지 전에 거르며,
  `hasMore`가 참이면 `--after-key <nextKey>`로 계속합니다. `--root`는 한도 없는 `reservations` 목록을 더합니다.
- 리드나 에이전트 키로 보낸 메일에는 `keyId`가 있습니다. 전체 결과에서 확인할 수 있고 CLI 기본 보기에서는 생략합니다. 감사 상세(UTF-16 500단위에서 자름)는 이 값이나 `by`를 씁니다. 빈 읽기는
  횟수만 셉니다. 대기 중 접근을 잃는 경우는 [기다리기](usage.ko.md#기다리기)를 보세요.

**예약**

- 에이전트 키를 가졌던 라벨은 만료나 취소 뒤에도 루트가 `label release --label <x> --root`를 실행할 때까지 로컬 에이전트용으로
  예약됩니다.
- 리드는 자기 라벨에만 키를 발급합니다. 그 라벨에 키를 발급했던 모든 방이 범위 안에 있고, 범위 밖에 그 라벨의 저장된 클라우드
  메일이나 보류 중인 클라우드 대기가 없어야 합니다(감사 로그는 보지 않음).

**처음 사용할 때 바인딩하는 키(`--bind first`)**

```sh
node madang.mjs key issue --label reviewer2 --rooms demo/review --bind first   # as a lead, or with --root
node madang.mjs read --as reviewer2 --job demo/review    # in the agent's shell, which must have a session id
```

- 클라이언트는 사용 가능한 첫 `host:id`(ilson이 있으면 그것만, 아니면 T3, Paseo, Codex 순)의 SHA-256을 `Madang-Session`에 담아
  보냅니다. 서버는 처음 사용할 때 키를 바인딩하고 다른 세션을 거부하며, 세션 ID가 없으면 클라이언트가 로컬에서 멈춥니다.
  `key list`는 `firstUse: true`와 `bound`를 보여 주고 해시는 보여 주지 않습니다.
- ilson에서는 리드가 먼저 `key bind --label <agent> --to "ilson:<connection UUID>/<agent>"`로 로컬 배정합니다.
- 에이전트 키 전용이며 리드 키나 `madang mcp`에는 쓰지 않고 다른 `--bind`와 함께 쓸 수 없습니다. 세션 혼동은 막지만 키
  파일을 읽고 세션 ID를 고르는 프로세스는 막지 못합니다.

### 명령이 사용하는 키

`ILSON_AGENT`가 비어 있지 않으면 브리지도 [바인딩된 ilson 에이전트 키](connect-agents.ko.md#접근-권한을-부여하기-전에-작업자별로-바인딩하기)만
받습니다. `MADANG_AGENT`와 다른 세션 ID는 무시하고, `--root`는 거부하며, `--as`는 바인딩된 라벨이어야 합니다. 그 밖에는 다음과 같습니다.

1. `--root`일 때만 루트 키 파일을 읽습니다. `run`은 거부하고 `mcp`는 무시합니다. `archive`, `room archive`, `lead`,
   `label release`, `dot enable`, `dot disable`, `work record-loss`, `work maintenance`, `admin revoke-cloud`,
   `admin subscription-extend`, `admin subscription-stop`에는 필수입니다.
2. 그 외에는 `--as <label>`, `MADANG_AGENT`, 바인딩이 있는 첫 세션 ID 순으로 키 파일을 고릅니다. 셸은 `T3CODE_THREAD_ID`,
   `PASEO_AGENT_ID`, `CODEX_THREAD_ID` 순이고, [브리지](connect-agents.ko.md#mcp-클라이언트를-사용하는-에이전트)는 Codex면 호출한 스레드
   ID만, 다른 클라이언트면 T3, Paseo 순입니다.
3. 어느 것도 없으면 네트워크 호출 전에 멈추고 리드가 쓸 세션의 호스트 ID를 알려 줍니다. [자동 로컬 리드](#자동-로컬-리드)가
   켜져 있으면 `run`을 뺀, 방을 지정한 명령이 먼저 Host에 임대를 요청합니다.

- **바인딩**은 발급 때 `--bind host:id`나 나중에 `key bind`로 만들고 `<home>/bindings/`에 `host:id`(UTF-16 1~512단위)의 해시
  이름으로 저장합니다. 바인딩은 키 ID로 키를 가리키며, 그 이름의 키 파일에 다른 키가 있으면 거부됩니다.
- **명령줄에 입력한 `--as`**는 그 라벨의 만료되지 않은 최신 키를 고릅니다. **설정된 라벨**(`MADANG_AGENT`나 `madang mcp` 실행
  인수의 `--as`)은 세션에 바인딩된 키를 그 세션에서만 씁니다. `--bind` 없이 발급한 키는 그 라벨을 설정한 누구나 쓰며, MCP에 세션
  ID를 넘기지 않는 오케스트레이터용입니다.
- **세션 하나, 바인딩 하나:** 세션은 `host:id` 하나입니다. `key bind`로 다른 키에 옮기면 이전 키에서 떨어집니다. 그 ID만
  옮겨지므로 `t3:<id>`와 `codex:<id>`를 함께 옮기세요.
- 바인딩 파일을 잃으면, 키 파일에 그 세션이 적힌 키는 설정된 라벨로 그 세션을 다시 받습니다. 다시 바인딩하세요.
- **잠금 없음:** `key bind`와 `key rooms`는 키 파일을 다시 쓰고 `key revoke`는 지웁니다. 한 키에 둘을 동시에 실행하거나, 한
  세션을 두 키에 바인딩하거나, 한 라벨을 동시에 발급·취소하지 마세요. 취소 뒤 다시 쓰인 파일은 계속 거부되니 다시 취소해
  지우세요. 취소된 키에 바인딩된 세션은 리드에게 다시 물으라는 안내를 받습니다.

### 키로 보장할 수 없는 것

한 PC의 모든 에이전트는 같은 사용자로 실행되므로 다른 키 파일(디스크에 있는 루트 키 포함)을 읽는 프로세스는 그 소유자처럼
행동할 수 있습니다. 키는 실수와 혼동을 막고 모든 메시지에 작성자를 남기며 접근을 만료시키지만 키를 찾아 나서는 프로세스는 막지
못합니다. 그러려면 에이전트를 별도 운영체제 사용자나 샌드박스에서 실행하고 루트 키를 디스크에 두지 마세요.

### 자동 로컬 리드

소유자는 소유자 Host의 **이 PC 설정 → 자동화와 키 → 로컬 리드 키(24시간)**에서 **로컬 리드 키 허용**을 켜고 경고를
확인합니다([자동화와 키](console-host.ko.md#자동화와-키)). 기본값은 꺼짐입니다. 이 Windows 사용자 환경을 신뢰할 수 있고 신뢰할 수 없는 것이 셸에 접근하지 못할 때만 켜세요.

- **적용 대상:** 활성 소유자 Host가 실행 중일 때의 로컬 T3 Code, Paseo, Codex 셸(`T3CODE_THREAD_ID`, `PASEO_AGENT_ID`,
  `CODEX_THREAD_ID`). 루트 자격 증명은 Host가 가지므로 `pc-key` 파일이 필요 없습니다.
- **방법:** `--root` 없이 `node madang.mjs doctor --job <job>`이나 방을 지정한 리드 명령을 실행하면 바인딩 없는 세션이 그 방 하나에 24시간 임대를 받고, 명령과
  재시작에서 다시 쓰며 만료 뒤 갱신합니다.
- **수동 리드 뒤:** 수동 리드가 정상 종료된(서버가 확인한 만료 또는 `lead return`) 세션도 같은 방법으로 임대를 받습니다.
  `lead revoke` 뒤에는 받지 못합니다.
- **제외:** `--as`, `MADANG_AGENT`, 일손 세션, 원격 참여자, `madang mcp`, 외부 Dot, `--root`, 방 없는 `status`.
- **우선순위:** 세션에 바인딩된 유효한 수동 리드나 에이전트 키가 이기며 교체되거나 넓어지지 않습니다. 작업자는 작업자로 남습니다.
  Host는 끝난 키를 되살리지 않습니다.
- **한계:** 임대는 정확한 방 하나만 덮으며 소유자만 정하는 일, PC 접근, 일손 권한, 더 넓은 범위를 승인하지 않고, 그 아래 작업자 키는
  임대보다 늦게 끝나지 않습니다. 모든 임대는 소유자의 키 목록에 나오며, 취소하면 그 세션은
  다시 받지 못합니다.

수동 경로는 명령줄에 그대로 있습니다. `--root`와 함께 `lead issue`, `lead return`, `lead revoke`를 쓰고 방 패턴과 수명은 소유자가 직접 정합니다.

## 클라이언트 명령

```
send   --to <label> --kind <KIND> --job <job> (--body "..." | --body-file <file>)
       [--crid <id>] [--reply-to <id>] [--supersedes <id>] [--from <label>] [--strict-done]
       [--wait [--after N] [--timeout S] [--idle M]]
       [--wait-reply [--timeout S] [--undelivered-after S]]
read   [--for <label>] [--job <job>] [--after N] [--limit 20] [--view inbox|room|handover]
wait   [--for <label>] [--job <job>] [--after N] [--timeout S] [--idle M]
wait   --job <job> --instruction <id[,id...]> [--after N] [--timeout S]
mail   read | wait | send | status       (ilson only, see “Named mail commands”)
run    [--as <label>] --job <job> [--instruction <id>] [--after N] [--timeout S] -- <command> [args...]
watch  [--for <label>] [--job <job>] [--interval 10]
status [--job <job> [--instruction <id>]]
doctor --job <job>
dot    list | spawn | send | check | watch | retire      (see “Dot worker commands”)
agent  add <label> --job <job> [--bind first|t3:<id>|paseo:<id>|codex:<id>|ilson:<id>] [--ttl <hours>] [--note "..."]
agent  list --job <job>
agent  remove --job <job> (--key <keyId> | <label>)
agent  brief <label> --job <job> [--via ilson]
dot    enable | disable <label> --root
work   summary --job <job> [--parent <runId>] [--state <state>] [--limit N] [--cursor N] [--root]
work   read --job <job> --run <runId> [--after N] [--limit N] [--max-bytes N] [--root]
work   assign | answer | resume | accept | withdraw | replace-submission --job <job> --request <id> [--root] < input.json
work   record-loss --job <job> --request <id> --root < input.json      (for PowerShell see “Managed assignments”)
work   maintenance [--paused true|false] [--attempt <attemptId> --effect-review <text>] --root
--version                                (local client version, works offline)
room   register <job> [--note "..."] [--continues <old room>] [--project <folder> | --no-project]
room   plan [--project <folder>] [--body-file <file> --revision <n>]
room   update <job> --note "..."
room   list [--state open|closed|archived] [--cursor N]
room   status <job> | close <job> [--force] | reopen <job>
room   archive <job> [--dry-run] --root
key    issue | issue-unused --label <agent> --rooms <patterns> [--ttl <hours>] [--note "..."]
       [--bind first|t3:<id>|paseo:<id>|codex:<id>|ilson:<id>]
key    bind --label <label> --to t3:<id>|paseo:<id>|codex:<id>|ilson:<id>
key    rooms --label <agent> [--add a,b] [--remove c]
key    list [--label <agent>] [--after-key <keyId>]
key    revoke (--label <agent> | --id <keyId>)
lead   issue --label <name> --rooms <patterns> [--ttl <hours>] [--note "..."]
       [--bind t3:<id>|paseo:<id>|codex:<id>] --root
lead   return --label <name> --root
lead   revoke --label <name> --root
label  release --label <x> --root
mcp    [--as <label>]
admin  audit [--limit N] | deliveries [--limit N]
admin  subscriptions | counters | archive-status
admin  revoke-cloud [--dot <Dot label>] --root
admin  subscription-extend --id <id> [--days 30] --root
admin  subscription-stop --id <id> --root
archive [--up-to N] [--dry-run] --root
```

`help <명령>`은 그 명령의 전체 형식을 보여 줍니다. 설명은 `dot`이 [Dot 작업자 명령](dot-commands.ko.md)에, `agent`와 `doctor`가
[에이전트, 키, 방 점검](lead-agents.ko.md)에, `work`가 [관리형 배정](#관리형-배정)에, `mail`이
[이름으로 등록한 메일 프로그램의 명령](connect-agents.ko.md#이름으로-등록한-메일-프로그램의-명령)에, `--root`, `--as`, 바인딩이
[명령이 사용하는 키](#명령이-사용하는-키)에 있습니다.

**CLI 출력.** `read`, `wait`, `send --wait`, `room list/register/status/close`, `status --job`, `doctor`, Dot 작업자 명령은 결과 하나를 JSON 한 줄로 보여 줍니다. `--full`은 전체 결과를 표시할 뿐입니다. 요청, 비밀 정보 가림, 종료 코드, 오류 출력은 바꾸지 않습니다. `send --wait`는 영수증 한 줄을 먼저 쓰고 다음 줄에 대기 결과를 씁니다. 기본 보기는 값이 있는 메일의 `keyId`나 작업자 생성 시각도 생략합니다. 모르는 필드와 상태는 그대로 둡니다. 메일 미리보기는 [읽기](usage.ko.md#읽기), 작업자 행과 영수증은 [답에 나오는 것](dot-commands.ko.md#답에-나오는-것)을 보세요.

| 주제 | 규칙 |
|---|---|
| 수신함 | `read`, `wait`, `watch`는 루트나 리드 키로는 `pc` 수신함을, 에이전트 키로는 그 키의 수신함을 읽고 `--for`로 허용된 다른 수신함을 고릅니다. 에이전트 키와 `*` 없는 리드 키는 `--job`이 필요합니다. |
| 본문 | `--body-file`은 UTF-8 파일을 읽으며 따옴표나 줄바꿈이 있을 때 씁니다. 다른 인코딩의 파일은 보내지 않고 거절합니다. `--from`은 `fromLabel`입니다. `--wait`와 `--wait-reply`는 함께 쓸 수 없고 둘 다 `--job`이 필요합니다. |
| 패턴과 메모 | `--rooms`, `--add`, `--remove`는 쉼표로 이은 패턴이며 `key rooms`에는 하나 이상 필요합니다. 방과 키의 메모는 UTF-16 200단위까지 보관합니다. |
| 관리 목록 | `admin audit`과 `admin deliveries`는 최신순입니다. `--limit`은 1부터 200까지이며 기본은 50입니다. |
| `watch` | 메시지마다 한 줄(줄바꿈은 ` \| `, UTF-16 600단위까지)을 출력하고, `--interval`초(기본 10, 최소 5)마다 폴링하며 라벨과 방마다 커서 파일을 둡니다. 네트워크 실패, 서버 대신 온 웹 페이지(네트워크의 로그인 페이지), HTTP 408, 429, 5xx, 빈도 제한에는 `wait`처럼 다시 시도하고, 키나 요청 거부, 키 취소·재발급에는 멈춥니다. `pc`로 실행하세요. 에이전트 키로는 에이전트가 읽기 전에 페이지를 확인할 수 있습니다. |
| 보관 | JSON Lines로 저장하고 확인한 뒤 삭제를 확정합니다(`--dry-run`은 서버 사본 유지). `archive`는 [보관할 메일](#한도와-보관-기간)이나 `--up-to N`까지 전부(열린 방 포함)를 `<archive dir>/<first>-<last>.jsonl`에, `room archive`는 `<archive dir>/rooms/<job>.jsonl`(`/`는 `~`)에 쓰며 덮어쓰는 대신 `@<first>-<last>`를 붙입니다. |
| `dot enable`, `dot disable` | 루트 상태에서 `roleRevision`을 읽어 `dot`, `role`과 함께 루트 전용 `dot-role` 작업으로 보냅니다. Dot에 활성 연결이 정확히 하나 있어야 합니다. 바꿀 때마다 `dot`과 `role`을 출력하고 그 Dot의 작업자를 모두 끝냅니다. 연결이나 리비전이 바뀌면 다시 확인해야 합니다. 주인 PC가 있는 서버는 대신 **이 PC 설정**을 씁니다([스위치](setup.ko.md#chatgpt)). |
| `admin revoke-cloud` | `--dot`([Dot 라벨](setup.ko.md#dot-라벨)과 대조)이 있으면 그 라벨의 권한, 구독, 대기 중인 전달, 승인 예약을 끝내고 `dot`, `dotRevoked: true`, `grantsRevoked`를 반환합니다. `--dot`이 없으면 **모든 라벨**을 초기화하고 `cloudRevoked: true`와 `grantsRevoked`를 반환하며, 계정마다 다시 승인하고 구독해야 합니다([연결 교체](setup.ko.md#연결-교체)). |
| 종료 코드 | 수행하면 0(시간 초과나 해제로 끝난 대기, 미전달이나 교체로 끝난 `--wait-reply` 포함, 결과를 읽으세요), `closed: false`를 포함한 오류·거부는 1, 알 수 없는 명령이나 인수가 붙은 `--version`은 2입니다. `doctor`, `dot`, `agent`, `work`에서는 잘못된 사용법과 충돌도 2입니다. 4는 `dot`이나 `work` 명령의 결과를 알 수 없다는 뜻이니 같은 요청을 다시 실행하세요. 더 자세한 것은 [`dot`](dot-commands.ko.md#답에-나오는-것), [`doctor`](lead-agents.ko.md#방-점검-doctor), [`run`](usage.ko.md#중단할-수-있는-명령)에 있습니다. |

## 한도와 보관 기간

| 항목 | 한도 |
|---|---|
| 메시지 본문 | UTF-8 16 KiB |
| 발송 | 시간당 1,500건, 하루 20 MiB. `pc`와 `cloud`는 각각 하나, 로컬 라벨은 라벨마다 하나의 한도. 보관이나 삭제로 돌려받지 않습니다. |
| 읽기 페이지 | 기본 20건(`limit` 1~50), 256 KiB 이내 |
| 전체 보관 | 365일이 지나거나 저장소가 400 MiB를 넘으면 보관 대상입니다. 저장소가 500 MiB로 가득 찼을 때만 보관하지 않은 메일을 오래된 것부터 지웁니다. |
| 감사 기록 | 90일 |
| 키 기록 | 취소나 만료 30일 뒤 삭제. 라벨 예약과 방 범위는 남고, 수동 리드 ID, 라벨, 만료, 종료 상태는 보관합니다. |
| 이벤트 구독 | 더 짧게(최소 1시간) 요청하지 않으면 30일이며 같은 라벨과 콜백으로 갱신됩니다. Dot마다 하나이며, 다른 콜백의 새 구독이 이전 구독(`replaced`)과 대기 중인 전달을 이어받습니다. 대신된 구독의 갱신은 거절됩니다. `admin subscription-extend`는 지금부터 1~30일(기본 30), `admin subscription-stop`은 구독과 대기 중인 전달을 끝냅니다. [ChatGPT](setup.ko.md#chatgpt)를 보세요. |
| Dot 이벤트 | Dot 본체로 가는 제어마다 그 Dot의 활성 구독마다 전달 하나를 대기열에 넣고 `data.to`에 수신자를 적습니다. 그 밖에는 넣지 않습니다. [다음 차례인 제어](lead-cli.ko.md#작업-방식)에 Dot이 2분 동안 답하지 않으면 새 이벤트로 한 번 더 보냅니다. 재시도한 요청은 아무것도 넣지 않습니다. Worker는 전달 전에 권한을 확인하며 다섯 번 재시도해도 실패할 수 있습니다. |
| Cloudflare 무료 요금제 | 계정 전체가 하루에 저장소에서 500만 줄을 읽고 10만 줄을 쓸 수 있습니다. 매일 00:00 UTC(한국 시각 09:00)에 다시 시작하며, 넘으면 그때까지 이 서버로 가는 모든 요청이 실패합니다. 그 뒤에는 기다리던 전달이 저절로 이어지고, 기한이 지난 것은 끝납니다. 켜 두기만 한 PC 한 대는 하루 약 13만 줄을, 화면에 띄워 둔 콘솔 방은 한 시간에 약 5만 줄을 읽고, 일을 맡기면 더 늘어납니다. Cloudflare의 Workers Paid 요금제는 이 한도가 훨씬 큽니다. |
