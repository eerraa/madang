# Windows release

The portable ZIP `Madang-Windows-x64.zip` is the Windows release. `Madang-Setup.exe` is a developer-only legacy installer, built and checked only on request with `-Portable` and `-IncludeSetup`.

Use a clean Windows checkout with the Windows Node.js 24.18.0 runtime and a full `npm ci`. The ZIP ships that `node.exe` with the Windows binaries npm selected. When changing Node.js versions, copy the matching LICENSE to `licenses/node-v<version>.txt` and update the [notices](../licenses/README.md). Wrangler is needed at runtime for cloud setup. The build uses the Windows .NET Framework compiler and the existing Madang icon. It also needs Visual Studio or its Build Tools with C++: `vc-runtime.mjs` puts Microsoft's Visual C++ runtime beside `workerd.exe`, because a new Windows has none.

## Scripts

| Script | Role |
|---|---|
| `build.ps1 -Output <zip>` | Compile `Madang.exe` and write the portable ZIP. With `-Portable` and a `Madang-Setup.exe` output it also compiles Setup and writes the identical ZIP beside it. |
| `payload.mjs` | The packaged file list. Fails the build when a packaged module imports an unpackaged relative file. |
| `instructions.mjs` | Source of the two built-in Dot instructions; `--write` regenerates `host/instructions.json`. |
| `portable.mjs <zip> [<Madang-Setup.exe>]` | Read-only check that the ZIP (and Setup) hold exactly this checkout's payload. |
| `check-portable.mjs <zip>` | Run the built ZIP for real in a disposable profile. |
| `release.ps1` | Verify and assemble a release folder. |
| `check.mjs`, `check-update.ps1` | Legacy Setup checks. |

## Portable release

Keep published packages in `archive/releases/v<version>/` and local verification records in `archive/exchange/`; Git ignores both. Stage in a temporary directory.

```powershell
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
$version = (Get-Content -LiteralPath .\package.json -Raw | ConvertFrom-Json).version
$out = Join-Path $PWD.Path "archive\releases\v$version"
& .\packaging\build.ps1 -Output (Join-Path $out 'Madang-Windows-x64.zip')
node .\packaging\check-portable.mjs (Join-Path $out 'Madang-Windows-x64.zip')
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
& .\packaging\release.ps1 -OutputDirectory $out -Stage (Join-Path $env:TEMP ('madang-archives-' + [guid]::NewGuid().ToString('N')))
```

`release.ps1` steps, in order:

1. Refuse an output folder holding anything but `Madang-Windows-x64.zip` (a stray `Madang-Setup.exe` included), or a stage inside it.
2. Check the built-in Dot instructions, then run `portable.mjs`: the ZIP must hold exactly this checkout's payload with identical bytes — version, sources, console, CLI, manuals, skill, built-in Dot instructions, `data-home.mjs` and `node.exe` — and `Madang.exe` must report the same version. Rebuild after any change.
3. Install the lead CLI and standalone skill in the stage, and check documentation links separately in the Windows, Lead and Skill ZIPs, the installed CLI and the four loose documents.
4. Add the Lead and Skill ZIPs, the bilingual [reader](../START-HERE.md) and [agent](../INSTALL-AGENT.md) entry points and `SHA256SUMS.txt` to the output folder. Publish that folder only.

`check-portable.mjs` sets `USERPROFILE`, `LOCALAPPDATA`, `APPDATA`, `TEMP` and a fresh `DOTNET_CLI_HOME` for its children and clears `MADANG_HOST_HOME`. It extracts to a folder with a non-ASCII name, checks that `--status` creates no data, starts with `--background` only (no browser), moves the folder and starts the moved copy against the same data, checks that a second copy hands over to the running Host and that a copy inside the data folder is refused. Afterwards no shortcut, Start menu entry, skill folder or `madang:` link may exist, and the real `HKEY_CURRENT_USER` keys and user PATH must be unchanged.

## Runtime behavior

Every extracted copy uses `%USERPROFILE%\.madang\host`, or `MADANG_HOST_HOME` (relative values resolve from the program folder and must lead out of it). The ZIP registers nothing: extracting, starting, moving or updating creates no Start menu entry, sign-in shortcut, `madang:` link or skill. When Host cannot start, `Madang.exe` shows a message box, also after `--background`. The reason in it is what Host marks with `MADANG_DATA: ` on standard error, line by line: a data folder that it refuses or cannot write, a damaged settings file.

`Madang.exe` starts a Host again that ended unexpectedly, after a pause that doubles each time, and gives up with a message when it ends again and again within a short time. A Host that was stopped stays stopped. The message comes after the mutexes are free, so an unread one does not hold up the next start.

| `Madang.exe` argument | Result |
| --- | --- |
| None, `--open` | Open **This PC settings**; **Work console** there opens the server. |
| `--settings <madang link>` | Open one settings page (see below). |
| `--background` | Start Host without a window; used by the sign-in shortcut. |
| `--status` | Print JSON status; exit 1 when no Host runs. |
| `--quit-idle` | Stop when idle; exit 3 if busy. |
| `--quit` | Stop, interrupting work. |

A Host that runs but does not answer gives `{"running":true,"error":"unresponsive"}` and exit 1 for the last three.

In **Connection and startup**, **Restart** relaunches the supervised Host and **Stop Madang** shuts it down.

## Windows settings links

The console can open `madang://settings/` + `home`, `providers`, `roots`, `policy`, `dots`, `automation`, `security`, `server` or `permissions`, another name of `policy`. Windows starts `Madang.exe --settings "<link>"`, which accepts only these exact strings, with no decoding or case folding. A running Host gets the request over loopback without starting Node; otherwise Host starts first. Host issues a single-use page link valid for ten minutes, opens at most one link every two seconds, and no credential travels in the `madang://` address. The page opens in a new tab the console cannot read.

The browser asks before opening a `madang://` link; Chrome and Edge offer **Always allow** per console address. Madang writes no browser policy and never suppresses the prompt.

Links are registered only by the legacy Setup or explicitly with `node.exe -- host\main.mjs --register-links`, which writes `HKEY_CURRENT_USER\Software\Classes\madang` and leaves other associations intact. Run `node --test test/host-links-test.mjs` to verify the protocol without changing Windows settings or opening a browser.

## Legacy installer

Developer-only. Build Setup with `-Portable`, run its checks and a release with `-IncludeSetup`.

```powershell
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
$output = Join-Path $env:TEMP ('madang-release-' + [guid]::NewGuid().ToString('N') + '\Madang-Setup.exe')
& .\packaging\build.ps1 -Output $output -Portable
node .\packaging\check.mjs $output
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
& .\packaging\check-update.ps1 -Installer $output
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
& .\packaging\release.ps1 -OutputDirectory (Split-Path -Parent $output) -Stage (Join-Path $env:TEMP ('madang-archives-' + [guid]::NewGuid().ToString('N'))) -IncludeSetup
```

With `-IncludeSetup` the output folder must hold exactly the ZIP and `Madang-Setup.exe`; Setup must report the checkout's version, embed the same ZIP byte for byte and is listed in `SHA256SUMS.txt`. `check-update.ps1` loads Setup into its own PowerShell process, so delete the output folder only after it exits. The checks use temporary installations and data folders, start and stop a local Worker and an unconfigured Host, and verify update, repair, removal and rollback; the dialog test runs the English and Korean chooser on an isolated desktop. No browser opens and no Windows setting changes.

Setup installs into `%LOCALAPPDATA%\Programs\Madang`, stages updates beside the current folder, restores it if the swap fails and keeps Host data. It returns 0 on success, 1 on failure and 2 on invalid arguments or cancellation; script it with `Start-Process -Wait -PassThru -WindowStyle Hidden`.

| Setup argument | Result |
| --- | --- |
| None | Interactive install, update, repair or confirmed removal. |
| `--install-current-user` | Silent install with shortcut and settings links; no launch. |
| `--update-current-user` | Update after Madang has quit; keep a sibling backup. |
| `--repair-current-user` | Reinstall the same version. |
| `--remove-current-user` | Move the program folder to a sibling backup and remove shortcuts and links; keep Host data. |
| `--test-install`, `--test-update`, `--test-repair`, `--test-remove` `"<absolute path under %TEMP%>"` | Exercise the operation on a disposable copy without OS integration. |
