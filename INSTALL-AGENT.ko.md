[English](INSTALL-AGENT.md) | **한국어**

# 에이전트에게 설치 맡기기

아래 글을 복사해 Claude Code나 Codex처럼 이 PC에서 명령을 실행하는 에이전트에게 붙여 넣으세요.

```prompt
https://raw.githubusercontent.com/eerraa/madang/main/INSTALL-AGENT.ko.md
위 문서를 읽고 그대로 따라서 이 PC에 마당을 설치해 줘.
끝나면 내가 직접 해야 할 일만 알려 줘.
```

에이전트가 내려받기부터 실행까지 합니다. 서버 고르기, 로그인, 비밀번호는 직접 하면 됩니다. 처음부터 직접 하려면 [마당 설치하기](START-HERE.ko.md)를 보세요.

<details>
<summary>에이전트가 따르는 절차</summary>

## 맡은 일

소유자가 위의 글로 이 Windows PC에 마당을 설치해 달라고 했습니다. 릴리스를 내려받아 새 폴더에 풀고, 당신이 실행 중인 도구에 마당 스킬을 넣고, 앱을 켜는 것까지가 맡은 일입니다. 그 안에서는 다시 묻지 말고 진행하세요. 소유자가 설치가 아니라 읽고 판단해 달라고만 했다면, 아무것도 실행하지 말고 내용만 알리세요.

서버 선택, 로그인, 비밀번호, 권한, 자동 시작, 로컬 리드 키는 소유자가 정합니다. 비밀번호나 코드를 대화에 적어 달라고 하지 마세요. 이미 있는 설치본과 설정, 스킬은 그대로 두고, 전역 지침과 MCP 설정, 환경 변수는 바꾸지 마세요. 마당에는 터널이 필요 없으니 마당 때문에 Cloudflare Tunnel이나 Tailscale을 설정하지 마세요.

마당이 무엇인지는 [에이전트를 위한 마당 소개](https://github.com/eerraa/madang/blob/main/docs/for-agents.ko.md)에 있습니다.

## 1. 이미 있는지 확인

```powershell
Get-Process Madang -ErrorAction SilentlyContinue | Select-Object Path
Test-Path -LiteralPath "$HOME\Apps\Madang", "$HOME\.madang"
```

- 실행 중이거나 앱 폴더가 있으면 이미 설치된 것입니다. 위치와 버전을 알리고 멈추세요. 소유자가 업데이트를 원하면 [업데이트](#업데이트)로 가세요.
- `.madang`만 있으면 예전 설정입니다. 새 앱이 이어서 쓰므로 그대로 두고 진행하세요.

## 2. 내려받아 풀기

```powershell
$ErrorActionPreference = 'Stop'
$app = "$HOME\Apps\Madang"
if (Test-Path -LiteralPath $app) { throw "Madang is already in ${app}. Keep it and see Update." }
$tmp = Join-Path ([IO.Path]::GetTempPath()) "madang-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $tmp | Out-Null
$from = 'https://github.com/eerraa/madang/releases/latest/download'
foreach ($file in 'SHA256SUMS.txt', 'Madang-Windows-x64.zip') {
  curl.exe -fsSL --retry 3 -o "$tmp\$file" "$from/$file"
  if ($LASTEXITCODE) { throw "Download failed: $file" }
}
$line = Get-Content -LiteralPath "$tmp\SHA256SUMS.txt" | Where-Object { $_ -match '\sMadang-Windows-x64\.zip$' }
$hash = (Get-FileHash -LiteralPath "$tmp\Madang-Windows-x64.zip" -Algorithm SHA256).Hash
if (!$line -or ($line -split '\s+')[0] -ne $hash) { throw 'The checksum does not match. Do not use this file.' }
New-Item -ItemType Directory -Path $app | Out-Null
& "$env:SystemRoot\System32\tar.exe" -xf "$tmp\Madang-Windows-x64.zip" -C $app
if ($LASTEXITCODE) { throw 'Extraction failed' }
& "$app\node.exe" "$app\madang.mjs" --version
if ($LASTEXITCODE) { throw 'The app does not run' }
Remove-Item -LiteralPath $tmp -Recurse
```

## 3. 스킬 넣기

`$target`에는 당신이 실행 중인 도구의 스킬 폴더를 넣으세요. Claude Code는 `$HOME\.claude\skills`, Codex와 Pi는 `$HOME\.agents\skills`, Antigravity CLI는 `$HOME\.gemini\antigravity-cli\skills`입니다.

```powershell
$ErrorActionPreference = 'Stop'
$app = "$HOME\Apps\Madang"
$target = "<skill-folder>"
foreach ($step in @('--dry-run'), @()) {
  & "$app\node.exe" "$app\install-skill.mjs" --target $target --client $app @step
  if ($LASTEXITCODE) { throw 'The skill was not installed. Report the message above.' }
}
```

링크나 직접 고친 사본이 있다고 멈추면 그대로 두고 위치를 보고하세요.

## 4. 켜기

탐색기를 거쳐 켜면 당신의 세션이 끝나도 마당은 계속 실행됩니다. 소유자의 브라우저에 설정 화면이 열립니다.

```powershell
explorer.exe "$HOME\Apps\Madang\Madang.exe"
Start-Sleep -Seconds 5
& "$HOME\Apps\Madang\node.exe" "$HOME\Apps\Madang\host\main.mjs" --status
```

`"running":true`가 나오면 켜진 것입니다.

## 5. 소유자에게 알리기

소유자가 쓰는 말로 짧게 알리세요.

- 설치한 버전과 폴더, 스킬을 넣은 도구. 하지 못한 일이 있으면 그것도 적습니다.
- 브라우저에 열린 화면에서 할 일: ChatGPT나 휴대전화에서도 쓰려면 **새 서버 만들기**(무료 Cloudflare 계정 필요, 도메인은 필요 없음), 이 PC에서만 쓰려면 **이 PC에서만 쓰기**를 고르고, 비밀번호를 비밀번호 관리자에 저장하고, 끝까지 가서 **저장하고 연결**을 누릅니다.
- 막히면 볼 곳: [마당 설치하기 4단계](START-HERE.ko.md#4-서버-고르기). 스킬은 새 대화부터 보입니다.

## 업데이트

소유자가 요청했을 때만 합니다. 아래의 `$app`은 지금 쓰는 앱 폴더로 맞추세요.

1. 2번의 코드에서 `$app`을 `"$HOME\Apps\Madang-new"`로 바꿔 새 버전을 옆에 풉니다.
2. 소유자에게 하던 일이 끝나면 **연결과 시작 → 마당 중지**를 눌러 달라고 하세요. 프로세스를 강제로 끝내지 마세요.
3. 멈춘 뒤 폴더 이름을 바꿉니다. 경로가 같아야 자동 시작과 스킬이 그대로 동작합니다. 실패하면 멈추고 보고하세요.

```powershell
$app = "$HOME\Apps\Madang"
$old = "$app-old-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
Move-Item -LiteralPath $app -Destination $old -ErrorAction Stop
Move-Item -LiteralPath "$app-new" -Destination $app -ErrorAction Stop
```

4. 4번처럼 다시 켜고, 이전 폴더의 위치를 알리세요. 소유자가 확인하기 전에는 지우지 마세요. 그 안에 `archive` 폴더가 있으면 보관한 메일입니다.

## 앱 없이 설치하기

소유자가 명령줄만 원하거나 Windows가 아닐 때 씁니다. 서버는 들어 있지 않으므로 이미 있는 마당 서버가 필요합니다. [릴리스](https://github.com/eerraa/madang/releases/latest)에서 파일을 받아 `SHA256SUMS.txt`와 대조하고, 푼 폴더에서 Node.js 24.2 이상으로 실행하세요.

- **Lead ZIP**은 명령줄과 스킬입니다. 아래처럼 새 폴더에 설치한 뒤, 3번에서 `$app`에 그 폴더를, `"$app\node.exe"` 자리에 `node`를 쓰세요.

```powershell
$client = "$HOME\Madang-CLI"
node install.mjs --target $client --dry-run
if ($LASTEXITCODE) { throw 'Check the destination' }
node install.mjs --target $client
```

- **Skill ZIP**은 스킬만 담고 있습니다. 푼 폴더의 `install-skill.mjs`를 3번처럼 실행하고 `--client`에 기존 명령줄 폴더를 지정하세요.

</details>
