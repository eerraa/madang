[English](lead-cli.md) | **한국어**

# 리드 CLI

[madang](../README.ko.md) · **리드 CLI** · [리드가 막혔을 때](lead-stuck.ko.md) · [Dot 작업자 명령](dot-commands.ko.md) · [작업자가 끝났을 때](dot-results.ko.md) · [에이전트, 키, 방 점검](lead-agents.ko.md) · [참고 자료](reference.ko.md)

리드는 방을 점검하고, 일을 맡기고, 결과를 받고, 방을 닫습니다. 이 페이지는 ChatGPT Dot에게 일을 맡기는 과정을 첫 명령부터
방을 닫을 때까지 보여 줍니다. 단계마다 무엇을 할지는 [마당 스킬](../skills/README.ko.md)에 있습니다. 그 밖의 궁금증은 페이지가
따로 있습니다.

| 궁금한 것 | 페이지 |
|---|---|
| 작업자가 묻거나, 소식이 없거나, 거절을 당했을 때. 명령이 실패했을 때. 두 작업자가 같은 파일을 고쳐야 할 때 | [리드가 막혔을 때](lead-stuck.ko.md) |
| `dot`의 옵션, 상태, 종료 코드의 뜻 | [Dot 작업자 명령](dot-commands.ko.md) |
| 결과로 치기 전에 누가 더 보는지 | [작업자가 끝났을 때](dot-results.ko.md) |
| T3 Code, Codex, Claude Code, Pi, 일손의 에이전트를 방에 넣는 법과 `doctor`의 답 | [에이전트, 키, 방 점검](lead-agents.ko.md) |
| 이 일에 Dot 작업자가 맞는지 | [언제 무엇을 쓰나요](start.ko.md#언제-무엇을-쓰나요) |
| 여러 단계로 이어지는 일을 나누는 법 | [긴 작업의 방 나누기](usage.ko.md#긴-작업의-방-나누기) |
| 실행 횟수를 정해 두고 맡기는 법 | [관리형 배정](reference.ko.md#관리형-배정) |

## 먼저 있어야 할 것

- 이 PC에서 소유자의 마당 앱이 실행 중이고 **로컬 리드 키 허용**이 켜져 있어야 합니다. 그러면 T3 Code, Paseo, Codex 세션은
  방에 쓸 키를 스스로 받습니다([자동 로컬 리드](reference.ko.md#자동-로컬-리드)). 직접 발급한 키로는 Dot 작업자를 시작할 수 없습니다.
- Dot은 **Dot 사용**이 켜져 있고 지금의 [Dot 공통 지침](setup.ko.md#chatgpt)이 들어 있어야 합니다.
- 클라이언트와 서버는 같은 릴리스여야 합니다. `node madang.mjs --version`은 클라이언트의 버전만 보여 줍니다.

## 첫 과제

그대로 실행하는 스크립트가 아니라 예시입니다. `dot1`은 처음 연결한 Dot의 라벨입니다. 방, 파일, 메시지 번호는 실제 것으로 바꾸세요.

```text
node madang.mjs room register demo/parser --note "Parser crashes on blank lines"
node madang.mjs doctor --job demo/parser
node madang.mjs dot spawn --job demo/parser --dot dot1 --purpose "Fix the crash on blank lines" --material "demo/parser.mjs and its tests" --needs edit --brief-file brief.md
node madang.mjs dot spawn --job demo/parser --dot dot1 --purpose "Fix the crash on blank lines" --material "demo/parser.mjs and its tests" --needs edit --brief-file brief.md --yes
node madang.mjs dot watch --job demo/parser --after m57
node madang.mjs dot send --job demo/parser --worker max-1 --purpose "Read tabs as blanks" --material "demo/parser.mjs and its tests" --needs edit --brief-file next.md
node madang.mjs dot retire --job demo/parser --all
node madang.mjs room close demo/parser
```

1. `room register`가 방을 엽니다. `doctor`의 `next`는 그 방에 남은 일이 있는지 알려 줍니다. `choose_route`이면 시작해도 됩니다.
2. 첫 `dot spawn`은 미리보기입니다. 방과 Dot과 작업자를 보여 줄 뿐 아무것도 시작하지 않습니다. 같은 줄에 `--yes`를 붙이면
   작업자가 `brief.md`의 과제로 시작합니다.
3. 답의 `watch`에 `dot watch` 명령이 그대로 들어 있습니다. 백그라운드로 실행하세요. 작업자가 끝냈거나, 묻거나, 다른 이유로 리드가
   필요해지면 끝납니다. `text`는 작업자가 쓴 글입니다.
4. 결과는 직접 확인하세요. `DONE`은 작업자가 끝났다고 말했다는 뜻입니다. 결과가 맞는지 마당은 판단하지 않습니다.
5. `dot send`로 같은 작업자에게 다음 과제를 줍니다.
6. `dot retire`로 작업자를 끝내고 `room close`로 방을 닫습니다.

여러 과제를 한 번에 맡기려면 파일 하나에 적어 `--tasks`로 주세요. 미리보기 한 번과 `--yes` 한 번으로
[과제마다 작업자 한 명](dot-commands.ko.md#파일-하나로-여러-과제)이 시작합니다.

## Dot 작업자

Dot 작업자는 ChatGPT Dot의 백그라운드에서 일하는 에이전트입니다. 방 하나에 속하고, 키를 발급해 주지 않아도 마당에서 직접 과제를
읽고 보고합니다.

- **깨끗하게 시작합니다.** 요청한 모델과 추론 수준으로, 이전 맥락 없이 시작합니다. 같은 방의 과제 사이에는 맥락이 이어집니다.
- **중간에 보고합니다.** 착수할 때, 중요한 사실을 찾았을 때, 방향을 바꿀 때 보고하며, `replyTo`가 어느 지시에 대한 것인지 알려
  줍니다. 과제를 끝내는 것은 `DONE`뿐입니다.
- **Dot 본체는 과제를 받지 않습니다.** Dot 라벨로 보낸 메일은 `dot_takes_no_work`로 거절됩니다.
- **`ultra` 작업자는 서브에이전트를 부를 수 있습니다.** 서브에이전트는 같은 제한을 지키고 한 자리씩 쓰며 작업자가 결과를 보내기 전에 끝나야 합니다. 다음 과제는 작업자에게 보내세요. 닷 리드는 계속 마당을 통해 일을 나눕니다.
- **동시에 여섯 명이 일할 수 있습니다.** 지금까지 ChatGPT의 거절은 모두 한 Dot에서 여섯 명이 일하고 있을 때였고, 대기 중인 작업자는
  세지 않았습니다. 자리가 없으면 작업자와 과제를 그대로 둔 채 하루까지 기다렸다가 저절로 시작합니다(`waitsForSeat`).

### 작업 방식

과제, 작업자, 결과는 모두 마당이 관리합니다. 시작, 다음 과제, 답이 있으면 마당이 Dot에 신호를 보내고, Dot이 작업자를
시작하거나 깨웁니다.

- **Dot이 받는 것**은 모델과 추론 수준, 공개된 [범위](#작업-범위), 읽기만 하는 과제인지, 그리고 작업자가 마당에서 과제를 받아 갈 때
  쓰는 일회용 코드입니다. 과제는 받지 않고, 답은 번호만 받습니다. 예외가 하나 있습니다. 소유자가 작업 콘솔에서 쓴 지시에는 아직 범위가 없으므로
  Dot이 읽고 한 줄로 정리하며, 그 글은 Dot의 대화에 남습니다.
- **프로젝트 폴더**가 있는 방에서는 PC가 전체 경로를 마당에 보냅니다. 과제를 맡을 때의 경로를 작업자와 확인 작업자가 각자 받습니다. 공개 범위 줄에는 마당이 경로를 넣지 않습니다.
- **Dot의 대화에는** 시작, 다음 과제, 답이 모두 보이고, 작업자의 마지막 말도 보입니다.
- **Dot이 받아 가지 않으면** 마당이 2분 뒤 다시 알리고 15분 뒤 거둡니다. [Dot 전체가 답이 없을
  때](lead-stuck.ko.md#dot-전체가-답이-없을-때)는 거두지 않고 기다립니다.
- **과제가 없는 작업자**는 7일 뒤 끝납니다(`worker_expired`). 확인 중에는 이 기간이 시작되지 않습니다. 언제인지는 `dot list`의 `endsAt`에 나옵니다.

## 작업 범위

새 과제마다 범위가 필요합니다. Dot이 과제 대신 받는 공개된 한 줄이니 비밀을 적지 마세요. 미리보기와 `--yes` 양쪽에 똑같이 세 가지를
적으면 명령이 그 줄을 만듭니다.

| 옵션 | 적는 것 | 예 |
|---|---|---|
| `--purpose` | 무엇을 하려는 일인지 | `"빈 줄에서 멈추는 오류 수정"` |
| `--material` | 대상이 되는 파일, 폴더, 글 | `"demo/parser.mjs와 그 테스트"` |
| `--needs` | `read`(읽기), `run`(편집 없이 명령과 테스트 실행), `edit`(편집) | `edit` |

해도 되는 일은 명령이 덧붙입니다. 작업자는 프로젝트 전체를 읽고 일손의 스킬과 MCP 도구를 쓸 수 있습니다. `edit`이면 `--material`에
적지 않은 파일이라도 목적에 필요하면 고치고, 그 밖의 것은 건드리지 않습니다. 고칠 곳을 더 제한하려면 과제에 적으세요.
작업자가 쓰는 프로젝트 밖 폴더는 `--material`에 적으세요.

범위가 권한을 주지는 않습니다. Dot이 PC에서 해도 되는 일은 [일손이 정합니다](console.ko.md#권한). 일손이 막으면 작업자는
`BLOCKED`로 멈춥니다. 다른 곳에 다시 맡기는 일, 외부 접근, 설정 변경도 범위가 막습니다. 답변은 그 과제의 범위를 그대로
따릅니다. 이 줄은 과제의 맨 앞에 `MADANG-SCOPE-V1: <scope>`로 들어가며, 명령이 덧붙이는 말까지 UTF-8 512바이트, 과제 전체는
16 KiB까지입니다. 작업자는 Dot이 받은 것과 범위가 다르면 일하지 않습니다.

실제 데이터로 실행할 코드라면 데이터 크기, 실행 주기, 제한 시간을 과제에 적으세요. 작업자가 실행할 검사 스크립트는 프로젝트 안에
두세요.

## 방의 프로젝트

`room register`는 새 방을 지금 일하는 폴더의 작업 콘솔 프로젝트에 넣습니다. Git 저장소 안이면 그 저장소(연결된 작업 트리면 본
저장소), 아니면 그 폴더이며, 프로젝트가 없으면 새로 만듭니다. `--project <폴더>`로 다른 폴더를 고르고, `--no-project`면 연결하지
않습니다.

- **소유자가 닫거나 삭제한 프로젝트**에는 저절로 들어가지 않습니다. 그때는 답에 `project: null`이 오고, 소유자가
  [방을 연결](console.ko.md#리드가-만든-방)할 수 있습니다.
- **프로젝트 없이 남는 방**은 `--root`나 직접 발급한 키로 등록한 방입니다. 이미 있는 방은 다시 등록해도 바뀌지 않습니다.
- **이 PC의 에이전트**에게 새 폴더가 열리지는 않습니다. 소유자가 **이 PC 설정 → 작업 공간**에서 고르지 않은 폴더에서는 Dot만
  일합니다. PC 권한이 **전체 액세스**이면 PC 에이전트도 일할 수 있습니다.

## 방 닫기

질문, 지시, 대기가 남아 있거나 Dot 작업자가 시작하는 중이거나 일하는 중이면 `room close`는 거절하고 무엇이 남았는지 알려 줍니다.
평소에는 `--force`가 필요 없습니다.

1. 남은 일을 정리하고, 답의 `workers`에 나온 작업자는 시작하거나 끝낼 때까지 기다립니다. 대기 중인 Dot 작업자는 방과 함께 끝납니다.
2. [직접 넣은 에이전트](lead-agents.ko.md#방-안의-에이전트)는 방을 닫기 전에 제거합니다. 방을 닫으면 이 방에 쓰던 리드 키도 끝나기
   때문입니다. 일손 작업자는 먼저 일손에서 접근이 완전히 끝났는지 확인하세요.
