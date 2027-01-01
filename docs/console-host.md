**English** | [한국어](console-host.ko.md)

# Host PC

[madang](../README.md) · [Work Console](console.md) · [Setup](setup.md) · [Connect agents](connect-agents.md)

Madang Host (`Madang.exe`) runs your installed agent CLIs on a Windows PC and **This PC settings** configures it. Rooms and review are in the [Work Console](console.md), what an AI may do under [Permissions](console.md#permissions).

## Install and update

Under the Windows account that will run the agents, download [`Madang-Windows-x64.zip`](https://github.com/eerraa/madang/releases/latest/download/Madang-Windows-x64.zip), extract it into a new, empty folder such as `%USERPROFILE%\Apps\Madang` (outside `%USERPROFILE%\.madang`) and start `Madang.exe`. The ZIP bundles Node.js and the server tools; install agent CLIs separately. It adds no Start menu entries and no `madang://` link. Sign-in startup stays off until you turn it on under **Connection and startup**, which also holds **Restart Madang** and **Stop Madang** (stopping Host also stops the local server it started).

`Madang.exe` always opens **This PC settings**; **Work console** at the top opens the connected server in another tab. Closing a tab leaves Host running. `Madang.exe` starts a Host again that ended unexpectedly; when it keeps failing, it stops and says so in a message box.

| Task | Steps |
|---|---|
| **Update** | Extract the new ZIP into another new folder. Save settings, let active work finish and choose **Connection and startup → Stop Madang**. Rename the current app folder as a backup, give the new folder the old name and start its `Madang.exe`. Startup, skills, settings and history carry over (they live outside the app folder). Keep the backup until you have checked your projects, and preserve any `archive` folder inside it (the CLI archive default unless `MADANG_ARCHIVE_DIR` points elsewhere). |
| **Move or remove** | Turn off automatic startup, save and choose **Stop Madang**. **Connection and startup → App and data locations** shows both folders. Preserve any `archive` folder inside the app folder before removing it, remove the skill from your tools or reinstall it from the new folder, and update any Ilson `madang` program registered with the old path. If automatic startup was still on when you moved the folder, turn it on again from the new one. |

- **The Madang skill is optional**, for your chats with coding tools on this PC. Install it per tool under **This PC agents → Madang skill** ([Install the Madang skill](../skills/README.md)). Installing it changes no permission.
- **Folder link** means the skill folder points elsewhere. **Use a copy** installs the bundled skill there and leaves the original alone ([Check and refresh](../skills/README.md#check-and-refresh)).

## First-time setup

The PC that creates the server becomes the owner (server) PC.

1. **Name the PC and choose a server.** Choose **Use on this PC only → Create a server on this PC** for this PC’s browser; phones and Dots cannot reach it ([Local server](setup.md#local-server)). **Create a new server** works from anywhere: register a Workers subdomain in Cloudflare, sign in, select the account and an unused Worker name, then choose **Create server**. Host connects out to the Worker, so no inbound port is needed. If you already have a console, [connect this PC](#connect-another-pc) instead.
2. **Set the master password** in the step that follows on the same page ([Password and recovery](console.md#password-and-recovery)). If the server does not answer yet, wait a moment and choose **Check again**. If server creation stopped, follow the note there: **Try again** with the same account and name continues the same server.
3. **Choose workspaces and this PC’s permission.** Sign in to your agents and choose **Workspaces**; leave **No project** on to start without choosing a folder. Madang prepares a separate empty folder. **This PC’s permission** is what this PC’s agents may do in every project and room, Read only at first ([PC permission](console.md#pc-permission)). Review automatic startup, then **Save and connect**. The first PC needs no code. Connect ChatGPT afterwards under **Dot → New connection**.
4. **Open the first room** in the Work Console under **Projects and rooms** ([Projects and rooms](console.md#projects-and-rooms)).

## Addresses, and when the PC is off

| | Address | Reachable from the internet |
|---|---|---|
| **This PC settings** | `127.0.0.1:24024` | No. Do not publish this port through a tunnel |
| Server on this PC | `localhost` with a port of its own | No |
| Server on Cloudflare | `https://….workers.dev`, free with the account | Yes, with a sign-in |
| Ilson, if you use it | The address you set up in Ilson; none with OpenAI’s Secure MCP Tunnel | Yes. Madang does not use it |

**Cloudflare Workers** runs the server itself at Cloudflare. **Cloudflare Tunnel** and **Tailscale Funnel** only lead from the internet to a program on your PC. Madang uses Workers, so it needs neither of the two, takes no Funnel port and does not depend on how Ilson is reached.

A server on Cloudflare keeps running while the PC is off:

- **Goes on:** rooms, records and mail, the work console in browsers you have already approved, and Dots, including new workers you start from the console.
- **Waits for the PC:** instructions for its agents, for up to a day.
- **Needs the PC on:** its files, folders and Ilson, and changing its permission. A phone registered with **Assign and approve** lets in new browsers and Dots without it.

A server on this PC stops with the PC.

## Data folders

Madang keeps data apart from the program, in `.madang` in your user folder.

| Folder | Contents |
|---|---|
| `.madang\host` | Host settings `host.json`, servers `servers.json`, the owner key `owner.pk8`, `cloudflare\` and `local\`, the local server Host manages |
| `.madang\host\host.log` | What happened in the PC app, without the text of tasks and results |
| `.madang\server` | A standalone server started with `server.mjs` ([Local server](setup.md#local-server)) |
| `.madang\client` | The command-line client |

`MADANG_HOST_HOME`, `MADANG_SERVER_HOME` and `MADANG_HOME` choose other folders. Keep project folders outside `.madang` and never grant an agent access to it. Delete data only on purpose and after a backup: `.madang\host` holds the key that makes this the owner PC ([Password and recovery](console.md#password-and-recovery)). Deleting local files leaves a Cloudflare Worker, its storage and history in place.

## Open settings

| Tab | What it holds |
|---|---|
| **Overview** | Status, checks, settings requests; summary tiles only link to other tabs |
| **This PC agents** | [Tools, sign-in, models and reasoning](#tools-models-and-profiles), Madang skill |
| **Workspaces** | Choose project folders or allow work to start without choosing a folder. |
| **Permissions** | **This PC’s permission**: what this PC’s agents may do in every project and room ([PC permission](console.md#pc-permission)) |
| **Dot** | [Connection instructions](#dot-connections-and-dot-workers) on PCs using a public HTTPS server; switch and worker status on the server PC |
| **Automation and keys** | Server PC: [local lead keys, agent and lead keys](#automation-and-keys) |
| **Security and devices** | Server PC: [new browsers and registered devices](console.md#devices), passkeys, [master password](console.md#password-and-recovery), security log, emergency lock and Dot disconnect |
| **Connection and startup** | Server, PC name, move servers, startup, stop and restart, management port, data folders, storage |

- **Console settings → Open This PC settings** opens the settings of the PC you are using; **Section shortcuts** jumps to one section. It uses a `madang://` link, so it works only where Windows has a handler. If the browser asks, check the site address and choose **Open Madang**; pick **Always allow** only for a site you trust.
- If the server is offline or the link does nothing, double-click `Madang.exe`, or paste the command from **Connection and startup → App and data locations** into Win+R. From a phone, **Console settings → Connections and devices → Ask for a change at the PC** only adds a reminder under **Overview**.
- A browser that `Madang.exe` opened once is remembered for 30 days from its last use. Until then a bookmark of `http://127.0.0.1:24024` opens the settings while Madang is running. If you share the browser profile, use **Connection and startup → Forget all remembered browsers**. Other browsers, other Windows accounts and other PCs cannot open them.
- **Connection and startup → Management port** shows the port (default `127.0.0.1:24024`). To change it, save a port from 1024 to 65535 and choose **Restart Madang**; a busy port gets a free one for this run. Console, server and connector addresses stay the same.
- **Display language** follows Windows here and the browser in the Work Console (Korean, otherwise English); switch in the header or **Console settings → Preferences**. In the Work Console each browser keeps its own choice.
- Changes apply on **Save**. What you confirm in a dialog applies at once.
- **When something does not work**, look at the top of **Overview**. It gives the reason and what to do, and names a file that is damaged or cannot be used. If another program has taken the port of the server on this PC, choose **Move to another port** there. Rooms, history and this PC’s leads and agents stay as they are; only the console’s address changes, so open it again with **Work console** and sign in. Only agents with a client folder of their own (`MADANG_HOME`) need a new key.

For scripts, `Madang.exe` takes one option: `--open` (default, same as double-click), `--settings madang://settings/home`, `--connect [name]` (opens **New connection**; the name is only a suggestion), `--background` (no tab), `--status`, `--quit-idle` (exit 3 if busy) or `--quit` (can interrupt work). When Madang runs but does not answer, the last three print `{"running":true,"error":"unresponsive"}` and exit 1.

## Tools, models and profiles

Under **This PC agents**, each detected tool has a local profile: executable, home, arguments and model defaults. If detection misses a tool, select its trusted local `.exe` by absolute path (Pi also accepts its CLI JavaScript entry point). The home folder selects the account: use distinct names and homes per account. Detection does not verify a login: sign in through the provider, then **Find models**.

- **Settings folder** sets the home; blank uses the default: Codex `CODEX_HOME` or `~/.codex`, Claude Code `CLAUDE_CONFIG_DIR` or `~/.claude`, Pi `PI_CODING_AGENT_DIR` or `~/.pi/agent`, Antigravity `~/.gemini/antigravity-cli`. **Find again** also refreshes the published catalog.
- **Models and reasoning levels:** enter a model ID and **Add**. **Levels → Custom** overrides detected levels, **Default only** leaves reasoning to the tool, **Auto** clears the override. Manual entries survive a failed lookup. **Use only my own list** stops discovery; **Find and add to list** then imports new models once. **Save** to use changes in rooms and presets.
- Model IDs are exact, up to 120 characters, no spaces. Pi needs `provider/model` or `--provider`. **Enter manually…** in the console sets a one-off ID. Adding a model or level never grants account access.
- **Advanced settings → Extra launch arguments** accepts only the arguments below, one per line (for example `--color`, then `never`). Keep credentials out.

| Tool | Allowed examples |
|---|---|
| Codex | `--color never`, `--disable plugins` (`hooks`, `apps`, `multi_agent`, `multi_agent_v2`, `skill_mcp_dependency_install`), `--config mcp_servers.dev.enabled=false` |
| Claude Code | `--max-budget-usd 2.50`, `--strict-mcp-config`, `--no-chrome` |
| Antigravity (`agy`) | `--disable-telemetry` |
| Pi | `--offline`, `--provider openai` |

### Receiving progress reports

Local Pi keeps its own system instructions and model settings. Madang forwards public notes when present. It neither injects Ilson guidance into the local CLI nor starts extra turns to request reports.

Madang receives public text Pi writes alongside tool calls and completed Codex messages marked `commentary`. The host limits each note to 500 characters. An accepted note stays in the room as a `REPORT` linked to the instruction, so the lead can read it after completion. Generic activity appears only while running. The host excludes reasoning blocks, tool arguments and tool results. Completion and verification are separate decisions. Models may omit updates, and connectivity or quota limits can prevent delivery.

## Connect another PC

On the new PC, choose **Join an existing server**, enter the trusted Worker’s HTTPS origin without `/console` and choose **Get connection code**. In the owner console’s **Console settings → Connections and devices → Connect a PC**, enter the PC ID and eight-digit code within 15 minutes, and approve only a request you started. Choose **I approved it** on the new PC and finish at your own pace.

Pairing grants access to this PC’s assigned projects. It needs no root key copy, cannot replace an existing registration and does not change the owner password. Each PC has its own permission, set at that PC. To add several project folders, hold Ctrl in the Explorer dialog, or choose **Enter a path**. To cut off a lost or retired PC, use **Disconnect PC** in the console ([what it does](console.md#devices)).

A server that you deployed with commands only takes its first password from `node console-admin.mjs setup` ([Servers without the Windows app](console.md#servers-without-the-windows-app)). It needs the server address and root key on that PC (bundled `node.exe` on Windows; on Linux Node.js 24.2+, `xdg-open` and a default browser).

## Dot connections and Dot workers

To connect a Dot, check worker status or change **Use this Dot**, open that tab on the PC that created the server. Each connected Dot has one card, those turned on first. A connection with nothing wrong says **OK**; a problem always shows on the card. The memo and **Delete connection…** are behind its **⋯**; on a card with a problem **Delete connection…** stands right beside the advice. One **Refresh** reads the connections and the workers together.

1. Press **New connection** and follow its three steps: put the copied address into ChatGPT, press the button with the name (such as **Allow as dot1**) when both screens show the same number, then copy the instructions and the subscription request. With no Dot connected the steps are on the page itself. Details: [ChatGPT setup](setup.md#chatgpt). Dots cannot reach a local-only server.
   - Away from the PC, a device registered with **Assign and approve** has the same steps under **Console settings → Connections and devices → Connect a Dot**.
   - It accepts sign-ins for five minutes and at most five at once; allowing one refuses the others and ends the time, and so does closing the window when nobody waits. Deny a request you did not make. The app’s name is what the app says, unless its web address vouches for it.
   - With Ilson on this PC, **Connect Ilson too** opens the same steps there.
2. **Use this Dot** is already on. To move a Dot to another chat, send the subscription request there; the earlier subscription ends by itself.
3. The Dot’s card then says **OK**. Choose the [**Check when done**](dot-results.md#check-when-done).
4. Assign work in the [Work Console](console.md#dot-workers-from-the-console). To use a local CLI lead instead, leave the owner Host running, enable [local lead keys](#automation-and-keys) only on a trusted PC and obtain a lease for the room.

| Use this Dot | The Dot takes |
|---|---|
| **On** | Only the [controls for its workers](lead-cli.md#how-work-starts). Tasks go to its [Dot workers](lead-cli.md#dot-workers), from leads and the Work Console |
| **Off** | No room work, mail or webhooks. The ChatGPT connection and subscription stay, and it can still check its own status |

Every Dot uses the same instructions. They call this switch “Receive Dot work”. The Work Console only shows it. Any successful switch change, even to the same value, ends that Dot’s workers for good ([ChatGPT setup](setup.md#chatgpt)): settle active tasks first, then spawn again. A Dot worker needs no agent key from you: Madang gives it a key that opens only its own inbox. Madang grants no PC access; Ilson governs that separately.

When a Dot stops answering, its card says **no answer**, **being checked** or **signals refused** in the place of **OK**, and below it since when, how many tasks wait and what to do. The **Overview** says it in short. That is apart from the connection: when there is no answer, write one line in the Dot’s ChatGPT chat; when signals are refused, send its subscription request again. Once it answers, the card says **answers again** for an hour. An open page changes by itself within a minute ([When the whole Dot is silent](lead-stuck.md#when-the-whole-dot-is-silent)).

**Workers** have a line each in the card of their Dot: alias, room and state. Those working or needing attention come first; many resting ones fold into **Resting workers** and ended ones into **Ended workers**. Pressing a line opens its ID, path, effort, last use and the requested model, marked **not verified**. No state is ever drawn green. With more than 20 workers there is a search field. A note marks a worker whose one-time inbox code was offered again after its first use: end this worker and use a new one ([Dot connections](reference.md#dot-connections-oauth)). Workers show only when the server supports Dot workers.

- **Ask Dot for status** (`dot check` in the CLI) asks the Dot for the runtime status. Inspect the original instruction and reply for completion.
- **End worker…** (`dot retire` in the CLI) makes Madang stop using a worker for good. Whether it stopped inside the Dot cannot be checked. For a worker that is busy or whose result is being checked, tick the box that says its work is cut off; Madang then asks ChatGPT to stop it too. Files already written stay. Ending a Dot lead also ends the parts it asked for and their workers, and the window first says how many.
- With two or more workers, **End all workers…** above the list ends those of that Dot in one room at once. With several rooms you pick one first. It is unavailable while any worker there is `busy` (Working) or `spawning` (Starting): end those one by one or wait until idle. The CLI’s `dot retire --job <job> --all` covers every Dot at once, but only that lead’s own workers.
- This page has no send button: open a worker to copy its commands ([Dot workers](lead-cli.md#dot-workers)).

A **memo** tells which account a Dot belongs to. Write it while connecting or later with **⋯ → Add memo…**; the card and the list of names show it. It is kept only on this PC, in `.madang\host\dot-memos.json`, and never goes to the server. Deleting the connection of that Dot deletes it too; it stays when ChatGPT ended the connection or all Dots were disconnected at once.

**Delete connection…** works in whatever state a Dot is: with a sign-in that was not finished, without a subscription, with several connections or while the server is locked. Once confirmed, that Dot’s workers, subscriptions and pending deliveries end, and its name is free for **New connection** right away. Other Dots stay as they are. If anything changes while you confirm, you are asked once more with how it is now. A Dot that was disconnected in ChatGPT first may still say **OK** here: delete it the same way. To cut off every Dot at once, use **Disconnect all Dots** under **Emergency** in **Security and devices** ([Lost device](console.md#devices)).

## Automation and keys

On the server PC, **This PC settings → Automation and keys** holds the keys that let agents act without you.

**Local lead keys (24h).** **Allow local lead keys** (turn it on and confirm the warning) lets a lead in a local T3 Code, Paseo or Codex session take a 24-hour lead for one room without asking you for a key. It is off by default and no update turns it on. Keys already issued are in **Agent and lead keys** below it: revoking one stops it at once and that conversation gets no key by itself again. Turning the setting off stops such a lead at its next command; a wait already running goes on until it ends. When to allow keys is in [Automatic local leads](reference.md#automatic-local-leads).

**Agent and lead keys.** Lists standalone agent and lead keys by label, room, expiry and state (`active`, `revoked`, `expired`). Internal Console PC device keys (`device-only`) are hidden, so PC agents cannot be broken here. **Revoke key** ends a key everywhere at once (copied key files stay until deleted). **Release a stuck label → Release label…** frees a label for reuse; releasing a label that is already free is a safe no-op. Issuing stays in the CLI ([Keys](reference.md#keys)).

## The way to Ilson

Ilson is a separate program. Where it is installed, **Go to Ilson** stands at the top of **This PC settings** and opens Ilson Manager in a new window. What Ilson lets others do with this PC’s files and programs is seen and changed only there ([Ilson setup](setup.md#ilson-setup)). Changing **This PC’s permission** in Madang does not change what Ilson allows. If the button is missing right after installing Ilson, start Ilson once and reload this page.
