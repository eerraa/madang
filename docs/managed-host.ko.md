[English](managed-host.md) | **한국어**

# PC 호스트에서 관리형 작업 등록하기

마당 PC 호스트와 일손을 같은 Windows 사용자로 실행하세요. 관리형 연동은 기본으로 꺼져 있습니다. 아래 명령은 **소유자가 PC에서 직접** 실행합니다. 방 메시지나 서버에서 받은 설정 파일을 실행하지 마세요.

## 등록 전 준비

1. 마당에서 이 PC를 서버에 연결하세요. 로컬 호스트 데이터 폴더의 기본값은 `$HOME\.madang\host`입니다. `MADANG_HOST_HOME`을 지정했다면 그 폴더를 사용합니다. 여기에는 `host.json`과 보호할 로컬 기록이 있습니다. 작업자에게 읽기·쓰기 권한을 주지 마세요.
2. 일손의 관리형 명령을 지원하는 설치본과 Node.js 24.2 이상을 사용하세요. 작업자 연결과 에이전트를 먼저 만드세요. 연결은 **수동 권한**이어야 합니다. 일손이 새 연결에 기본으로 켜는 에이전트 정책은 지원하지 않습니다. 명령을 실행하는 계정의 `ILSON_HOME`은 호스트와 같아야 합니다.
3. 검사가 필요하면 일손 소유자 명령으로 검증기를 따로 만드세요. 검증기 작업 루트, 작업자 루트, 아래 `source.root`를 같은 폴더로 정하세요. 아래 예시는 `node-check`의 인수를 고정합니다. 프로그램 경로는 PC의 실제 승인된 경로로 바꾸세요.

```powershell
$Ilson = 'D:\Tools\Ilson'
$HostDir = if ($env:MADANG_HOST_HOME) { $env:MADANG_HOST_HOME } else { Join-Path $HOME '.madang\host' }
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@'
{"label":"review","verifierAgent":"review","folders":["D:\\Work\\demo"],"commands":"named","programs":[{"name":"node-check","path":"C:\\Program Files\\nodejs\\node.exe","args":["--check","index.js"]}],"hours":8}
'@ | node (Join-Path $Ilson 'src\cli.ts') host-verifier init --json
node (Join-Path $Ilson 'src\cli.ts') host-registration --json
```

초기화는 검증기마다 한 번만 하세요. 로컬 조회 결과에서 작업자의 `connection`·`agent`와 검증기의 `connection`·`agent`를 선택하세요. 연결 ID와 에이전트 이름은 로컬 등록에만 씁니다. 검증기 자격은 일손이 사용자 계정으로 보호합니다. 마당에 토큰이나 개인 키를 복사하지 마세요.

## 명시적으로 켜기

PC 호스트를 종료하고 마당 프로그램 폴더에서 실행하세요. 아래 예시의 주소, PC ID, 두 UUID, 파일 목록을 실제 값으로 바꾸세요. `label`과 논리 검사 ID는 서버에 공개되므로 비밀이나 경로를 쓰지 마세요.

```powershell
@'
{
  "enabled": true,
  "origin": "https://example.org",
  "hostId": "desk",
  "installation": "D:\\Tools\\Ilson",
  "grants": [{
    "label": "Syntax check",
    "connection": "11111111-1111-4111-8111-111111111111",
    "workerAgent": "author",
    "mode": "mcp",
    "verifyMode": "required",
    "verifierConnection": "22222222-2222-4222-8222-222222222222",
    "verifierAgent": "review",
    "source": {"root": "D:\\Work\\demo", "files": ["index.js"]},
    "requiredCheckIds": ["syntax"],
    "checks": [{
      "checkId": "syntax",
      "check": {"program": "node-check", "args": [], "cwd": ".", "track": ["index.js"], "timeoutSeconds": 30},
      "build": null
    }]
  }]
}
'@ | node host/work-register.mjs $HostDir
```

등록 명령은 로컬 설정 전체를 교체합니다. 기존 작업을 유지하려면 해당 항목을 함께 입력하세요. 활성 권한과 세대를 조회한 뒤 무작위 참조를 발급합니다. 같은 기기와 동일한 설정을 다시 등록하면 참조를 유지합니다. 명령이 출력하는 공개 등록 정보의 `grantRef`와 같은 항목에 대응하는 `specRef`를 배정에 쓰세요. PC 호스트를 다시 켜면 동기화됩니다. 기기 자격, 서버(이 PC의 서버를 다른 포트로 옮긴 때도), 일손 홈, 설치본이나 Node가 바뀌면 소유자가 다시 확인해 등록합니다. 기본 실행 파일은 등록 명령을 실행한 Node입니다. 별도 승인한 Node는 최상위 `executable`에 절대 경로로 지정하세요.

- `required`는 비어 있지 않은 필수 검사 목록과 충분한 검사 한도가 필요합니다. `optional`은 검증기와 명세를 유지하면서 `requiredCheckIds`를 빈 배열로 둡니다. 기본은 필수 검사만 실행합니다. `runOptional: true`를 해당 항목에 넣으면 선택 검사도 실행합니다. `none`은 검증기와 검사 설정을 생략합니다. 파일 결과라면 검사 여부와 무관하게 `source`를 넣으세요.
- `source.files`에는 지정한 루트의 상대 파일명만 넣으세요. 링크, 중복 이름, 모호한 경로를 거절합니다. 1~256개, 파일당 16 MiB, 합계 64 MiB, 매니페스트 512 KiB가 상한입니다. 원본이나 사본이 바뀌면 확인을 보류합니다. 형식이 맞아도 일손이 필수 범위를 확인하지 못하면 통과할 수 없습니다.
- 모든 검사에 `check.track`이 필요합니다. 서로 다른 입력 파일의 상대 경로를 1~16개 넣으세요. `program`과 `args` 조합 또는 `shell`과 `script` 조합 중 하나만 쓰세요. 기본값은 작업 폴더 `.`, 빈 인수와 생성 목록, 제한 시간 600초, 빌드 없음입니다. 빌드에는 `build.track`과 `build.produces`에 경로를 각각 1개 이상 16개 이하로 넣고 검사에서 산출물을 추적하세요. 인수·스크립트·로컬 경로·원문 로그·파일은 마당 서버에 보내지 않습니다.
- 일손 없이 사본만 맡으려면 먼저 `grants: []`로 등록하세요. 배정 후 같은 등록에 `copies` 배열을 추가하세요. 항목마다 배정의 정확한 `runId`, `attemptId`, `deadlineAt`(UTC epoch ms), 위와 같은 `source`가 필요합니다. 파일 요청에는 작업 폴더와 기한이 없으므로 이 값을 추정하지 않습니다. 일손을 사용하지 않는 텍스트 전용 배정은 호스트 등록이 필요 없습니다.

## 일손 Pi SDK에 관리형 PC 작업 연결하기

일손의 새 라우터와 마당 PC 호스트를 함께 사용하세요. 위 등록의 `grants` 배열에 아래와 같은 항목을 넣으세요. `console_pc` 배정에서 해당 `grantRef`를 지정하면 호스트가 일손 세션을 엽니다. PC 프로필은 배정 대상과 모델 선택을 대조하는 데 씁니다. 로컬 Pi CLI나 다른 로컬 모델로 대신 실행하지 않습니다. 일반 Dot 배정은 기존 방식으로 동작합니다.

```json
{
  "label": "Review",
  "connection": "11111111-1111-4111-8111-111111111111",
  "workerAgent": "reader",
  "mode": "pi_bridge",
  "verifyMode": "none",
  "source": {"root": "D:\\Work\\demo", "files": ["index.js"]},
  "bridge": {
    "providerId": "runner",
    "modelId": "openai/gpt-6.2-astra",
    "effort": "high",
    "exchanges": [
      {"connection": "22222222-2222-4222-8222-222222222222", "agent": "peer", "root": "D:\\Exchange\\attempt1"}
    ]
  }
}
```

- 작업 연결에는 같은 프로젝트의 읽기 전용 권한을 주세요. 교환용 연결은 작업자와 검증기와 분리하세요. 과제와 시도마다 다른 빈 폴더에 읽기·쓰기만 허용하세요. 작업자에게 마당 및 일손의 비공개 기록 폴더를 노출하지 마세요.
- **시도 종료 시 전용 교환 권한이 영구 종료됩니다.** 재개가 필요하면 등록 시 `exchanges`에 시도 순서대로 별도 권한을 준비하세요. 종료한 항목도 순서를 유지하세요. 재개 승인과 예산 대조가 필요합니다. 작업자 권한과 커넥터 연결은 이 과정에서 종료하지 않습니다.
- 실제 모델을 실행할 상대를 따로 준비하세요. 상대가 일손의 `turn-N.json`을 읽고 같은 요청 ID에 `reply-N.json`을 한 번 작성해야 합니다. 매번 `requestedModel`과 `requestedProfile`을 확인하고 수락한 값은 `acceptedModel`과 `acceptedProfile`에 씁니다. 다른 값이면 멈춥니다. 수락값으로 실제 모델 실행을 입증할 수는 없습니다.
- 도구 호출과 함께 보내는 공개 문장은 `progress`에 넣습니다. 일손은 `pc_read`, `pc_glob`, `pc_grep`만 제공합니다. 변경은 마당의 기존 제안·승인 정책을 따릅니다. 마지막 `reply`에는 요청받은 형식의 JSON 문자열을 씁니다. 형식 오류는 남은 보완 턴 안에서만 수정할 수 있습니다.
- `candidate`는 제출 가능한 응답입니다. 파일 검증과 리드 수락은 별개입니다. 검사하려면 앞의 검증기 등록을 사용하세요. 중단되거나 전달 결과가 불명확하면 `uncertain`으로 남기고 자동으로 다시 기동하지 않습니다.

## 재개, 교체와 정산

```powershell
node host/work-register.mjs $HostDir status
```

`copyProblem`은 파일 사본을 만들지 못한 까닭입니다. 예를 들어 `source_file_missing`은 파일이 없고 `submission_copy_limit_exceeded`는 너무 크다는 뜻입니다. 파일을 바로잡으면 호스트가 다음 동기화 때 사본을 만듭니다.

조회 결과에 `prior`가 있으면 해당 요청의 이전 실행, 외부 효과, 권한 격리를 독립적으로 확인하세요. 확인된 경우에만 해당 객체의 `runId`, `attemptId`, `previousAttemptId`, `decisionRef`를 복사해 등록 설정의 최상위 `approvals` 배열에 넣고 `terminationConfirmed`, `authorityIsolated`, `externalEffectsResolved`를 실제 대조 결과대로 추가하세요. 뒤 두 항목은 모두 참이어야 합니다. 일반 MCP 재개와 교체는 종료 확인도 필수입니다. 명시적인 불확실 재개는 일손의 별도 허용 조건을 충족한 경우만 가능합니다. 이전 권한이 영구 종료된 뒤에는 새 작업자 ID로 교체하세요. 이전 권한이 끝나고 남은 작업이 정리됐는지는 일손이 확인합니다. 일손의 라우터가 다시 시작되면 그 확인은 무효가 되어 호스트가 다시 요청합니다. 별도 하위·분기 바인딩은 지원하지 않습니다.

**`approvals`를 변경하면 PC 호스트를 재시작해야 합니다.** 호스트를 종료하고 변경한 전체 설정을 `node host/work-register.mjs $HostDir`의 표준 입력으로 다시 등록한 다음 호스트를 시작하세요. 같은 요청이 다시 동기화될 때 직전 세대와 최신 로컬 상태를 대조합니다. 처리 후 `status`에서 해당 `prior`가 사라졌는지 확인하세요.

사본, 요청 ID, 검사 예약과 확인 잠금은 호스트 데이터 폴더의 `rooms` 아래에 보관합니다. 사본 보관 폴더가 작업자나 검증기의 권한 루트와 같거나 서로의 상위 폴더이면 검증기 등록이 거절됩니다. 장애 후 같은 등록으로 재시작하세요. 등록·검사·수락을 정산하기 전에 이 폴더를 삭제하지 마세요. 검증기 분리 시 호스트가 수락 취소를 요청합니다. 서버가 먼저 수락을 확정했다면 수락은 유지되며 로컬 정산 미완료가 남을 수 있습니다. 원래 권한·기록을 대조할 수 없을 때 새 검사를 임의로 시작하지 마세요. 종료와 정산이 확인된 사본은 기본 7일 뒤 동기화 때 정리합니다. 최상위 `retentionDays`로 1~30일을 정할 수 있습니다.

같은 Windows 사용자로 실행되는 다른 프로그램과의 강제 격리나 Dot 프로세스 종료를 이 확인으로 증명할 수 없습니다. 외부 효과는 별도로 확인하세요.

## 끄기

유효한 배정과 미결 수락을 먼저 정산하고 PC 호스트를 종료한 다음 아래 명령을 실행하고 다시 시작하세요. 이 동작은 관리형 중계만 끕니다. 일손 권한 회수와 서버 배정 철회는 각 제품에서 별도로 처리하세요.

```powershell
'{"enabled":false}' | node host/work-register.mjs $HostDir
```
