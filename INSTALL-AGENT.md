**English** | [한국어](INSTALL-AGENT.ko.md)

# Let an agent install it

Copy this and paste it into an agent that runs commands on this PC, such as Claude Code or Codex.

```prompt
https://raw.githubusercontent.com/eerraa/madang/main/INSTALL-AGENT.md
Read the page above and follow it to install Madang on this PC.
When you are done, tell me only what I have to do myself.
```

The agent does everything from the download to the first start. You choose the server, sign in and set the password. To do it all yourself, see [Install Madang](START-HERE.md).

<details>
<summary>The procedure for the agent</summary>

## Your task

With the text above the owner asked you to install Madang on this Windows PC. That covers downloading the release, extracting it into a new folder, adding the Madang skill to the tool you are running in and starting the app. Go ahead with these without asking again. If the owner only asked you to read or judge this project, run nothing and report what you read.

The owner decides on the server, sign-ins, passwords, permissions, automatic startup and local lead keys. Never ask for a password or a code in the chat. Keep existing installations, settings and skills, and leave global instructions, MCP settings and environment variables alone. Madang needs no tunnel, so set up neither Cloudflare Tunnel nor Tailscale for it.

[Madang for agents](https://github.com/eerraa/madang/blob/main/docs/for-agents.md) explains what Madang is.

## 1. Check whether it is already here

```powershell
Get-Process Madang -ErrorAction SilentlyContinue | Select-Object Path
Test-Path -LiteralPath "$HOME\Apps\Madang", "$HOME\.madang"
```

- If it runs or the app folder exists, Madang is installed. Report the place and the version and stop. If the owner wants an update, go to [Update](#update).
- `.madang` alone holds earlier settings. The new app continues with them, so leave them there and go on.

## 2. Download and extract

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

## 3. Add the skill

Set `$target` to the skill folder of the tool you are running in: `$HOME\.claude\skills` for Claude Code, `$HOME\.agents\skills` for Codex and Pi, `$HOME\.gemini\antigravity-cli\skills` for Antigravity CLI.

```powershell
$ErrorActionPreference = 'Stop'
$app = "$HOME\Apps\Madang"
$target = "<skill-folder>"
foreach ($step in @('--dry-run'), @()) {
  & "$app\node.exe" "$app\install-skill.mjs" --target $target --client $app @step
  if ($LASTEXITCODE) { throw 'The skill was not installed. Report the message above.' }
}
```

If it stops because of a link or an edited copy, leave that in place and report where it is.

## 4. Start it

Started through Explorer, Madang keeps running after your session ends. The setup page opens in the owner’s browser.

```powershell
explorer.exe "$HOME\Apps\Madang\Madang.exe"
Start-Sleep -Seconds 5
& "$HOME\Apps\Madang\node.exe" "$HOME\Apps\Madang\host\main.mjs" --status
```

`"running":true` means that it is on.

## 5. Tell the owner

Keep it short and use the owner’s language.

- The version and folder, the tool that got the skill, and anything you could not do.
- What to do on the page in the browser: choose **Create a new server** to use ChatGPT or a phone too (this takes a free Cloudflare account and no domain), or **Use on this PC only**. Save the password in a password manager, go on to the end and click **Save and connect**.
- Where to look when stuck: [Install Madang, step 4](START-HERE.md#4-choose-a-server). The skill appears in new conversations.

## Update

Only when the owner asks. Set `$app` below to the app folder in use.

1. In the code of step 2, change `$app` to `"$HOME\Apps\Madang-new"` to extract the new version beside the current one.
2. Ask the owner to click **Connection and startup → Stop Madang** when work has finished. Never kill processes.
3. Once it has stopped, swap the folder names. Automatic startup and skills keep working because the path stays the same. If a move fails, stop and report.

```powershell
$app = "$HOME\Apps\Madang"
$old = "$app-old-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
Move-Item -LiteralPath $app -Destination $old -ErrorAction Stop
Move-Item -LiteralPath "$app-new" -Destination $app -ErrorAction Stop
```

4. Start it again as in step 4 and say where the earlier folder is. Do not delete it before the owner has checked. An `archive` folder inside it holds archived mail.

## Install without the app

For an owner who wants only the command line, or a system other than Windows. There is no server in these files, so an existing Madang server is needed. Download from the [release](https://github.com/eerraa/madang/releases/latest), compare with `SHA256SUMS.txt` and use Node.js 24.2 or later in the extracted folder.

- The **Lead ZIP** has the command line and the skill. Install it into a new folder as shown, then use that folder as `$app` in step 3, with `node` in place of `"$app\node.exe"`.

```powershell
$client = "$HOME\Madang-CLI"
node install.mjs --target $client --dry-run
if ($LASTEXITCODE) { throw 'Check the destination' }
node install.mjs --target $client
```

- The **Skill ZIP** has only the skill. Run its `install-skill.mjs` as in step 3 and give the existing command line folder as `--client`.

</details>
