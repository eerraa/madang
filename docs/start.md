**English** | [한국어](start.ko.md)

# Try madang on one PC

[madang](../README.md) · **Start** · [Setup](setup.md) · [Agents](connect-agents.md) · [Room workflow](usage.md) · [Reference](reference.md) · [Development](development.md)

Send a review request as the owner, answer it as `writer1`, then close the room. You play both roles.
You need Node.js 24.2 or later and two PowerShell windows. No cloud account, tunnel or AI session is required.
You can run `node madang.mjs help` or `node madang.mjs read --help` before starting the server. Neither needs a key.
Is your CLI already connected to a mailbox you can throw away? Go to [Send your first mail](#send-your-first-mail).

## Start a local mailbox

The demo below uses its own server and client folders. It does not use or change the local server in **This PC settings**.
Open two PowerShell windows for this demo, both in the same extracted folder:

- **Windows app ZIP:** in **both windows** run `Set-Alias -Scope Local -Name node -Value (Resolve-Path -LiteralPath '.\node.exe').Path`. This makes `node` use the bundled executable for those windows only, without changing PATH. The ZIP already contains the server and its dependencies. Skip `npm ci`.
- **Source ZIP or checkout:** you need Node.js 24.2 or later on PATH. Run `npm ci` once in window 1.
- The **Lead** and **Skill** ZIPs do not contain a server. Use the Windows app ZIP or a source checkout for this walkthrough.

**Window 1.** Pick unused demo folders and a free port (8787 by default). Run one line at a time and stop on error.

```powershell
node server.mjs init --home "$HOME\madang-demo-server" --client-home "$HOME\madang-demo-client"
node server.mjs start --home "$HOME\madang-demo-server"
```

`init` prints only paths; keep the keys and passphrase private. Once you see `Listening on`, leave this window open.
If the port is in use, leave the other program alone. Retry `start` with the same home when it is free. For a **separate new demo**, pick a free port (e.g. `--port 8877` on `init`) and new server and client folder names; use those names below. Do not reinitialize a server to recover its mail.

**Window 2.** Use an owner PowerShell window outside Ilson. With the Windows ZIP, run the `Set-Alias` line in this window too. Leave `MADANG_URL` and
`MADANG_KEY_FILE` unset so the client uses the files just created.

```powershell
node server.mjs status --home "$HOME\madang-demo-server"
$env:MADANG_HOME = "$HOME\madang-demo-client"
node madang.mjs status --root
```

Look for `running`, then `principal: "pc"` and a `dots` list. If a check fails, verify the server path and
[client settings](setup.md#client). For `HTTP 401`, check that `MADANG_HOME` names the client folder created with this server. If only the agent read fails, have the owner check its label and whether its key expired or was revoked. Do not paste keys into chat or reissue a label as a first fix. An agent working through Ilson gets `--root is not allowed in an ilson session`; that is intended, and the owner runs these commands. Use window 2 for both roles from here on.

## Send your first mail

Choose an unused room and label; replace `demo/review` and `writer1` throughout if either was used.
**Reissuing a label can disconnect an existing agent.** As the owner, register the room:

```powershell
node madang.mjs room register demo/review --note "API review" --root
```

Stop on `existing: true`. Otherwise issue a key for this room only. If the label is already in use, leave its key alone,
pick a new label and use it in every remaining command. Send only after issuance succeeds:

```powershell
node madang.mjs key issue-unused --label writer1 --rooms demo/review --root
```

If the label is in use, choose a new one and substitute it for `writer1` from this step on. Send only after `replaced: 0`.

```powershell
node madang.mjs send --job demo/review --to writer1 --kind INSTRUCTION --body "Review module A" --root
```

## Reply as the agent

Read the assignment with the agent key:

```powershell
node madang.mjs read --as writer1 --job demo/review
```

Find the `INSTRUCTION` with `provenance: "owner_instruction"` and replace `<instruction-id>` with its `id`
(for example `m1`). The findings below are simulated; in real work put the actual findings in the body.

```powershell
node madang.mjs send --as writer1 --job demo/review --to pc --kind DONE --reply-to "<instruction-id>" --body "Reviewed: two findings in a.ts"
```

## Check the result and close

Switch back to the owner with `--root`:

```powershell
node madang.mjs read --job demo/review --root
node madang.mjs room status demo/review --root
```

The `DONE`'s `replyTo` matches the instruction ID. Under `room.agents`, `writer1` shows `state: "working"` and no
`open`, so no instruction is left; see [Agent states](reference.md#agent-states). After accepting the result,
revoke the demo key and close the room:

```powershell
node madang.mjs key revoke --label writer1 --root
node madang.mjs room close demo/review --root
```

Look for `closed: true`; otherwise [check for open work](usage.md#closing-a-room).

**See the same mail in the Work Console (optional).** The app’s Work console button opens a different mailbox.
This manual demo returns 404 at `/console` until enabled. Stop window 1 with Ctrl+C. In the demo server’s
`settings.json`, add `"CONSOLE_ENABLED": "1"` alongside the existing fields, then restart window 1 with the same
`--home` (do not run `init`). In window 2, run `node console-admin.mjs setup` once for this new console and set
its password in the browser that opens. In [Full history](console.md#full-history), open the demo room to see the reply.
To return later, open the demo server’s `Listening on` address followed by `/console`; do not repeat password setup.

- **Live progress:** in another terminal with the same `MADANG_HOME`, `node madang.mjs watch --job demo/review --root`
  prints new mail to `pc` until Ctrl+C.
- **Stop and resume:** press Ctrl+C in window 1. The folders keep mail and settings. To resume, run `start` with
  the same `--home` and set `MADANG_HOME` again in each client shell. Skip `init`. To repeat the exercise, use a new room and a new label.

## When to use what

Every participant shares the same rooms and mail. Pick the route by who drives the next turn.

| Route | Use it for | Driven by | Key | Set up |
|---|---|---|---|---|
| [Dot worker](lead-cli.md#dot-workers) | Longer ChatGPT work in one room, with its own context across tasks | The Dot, woken by Madang ([How work starts](lead-cli.md#how-work-starts)) | None to issue | [ChatGPT](setup.md#chatgpt) with **Use this Dot** on |
| Self-driving [agent](lead-agents.md#agents-in-a-room) | A local T3 Code, Codex, Claude Code or Pi session, or an Ilson worker | The agent's own host | One agent key for one room | [Connecting agents](connect-agents.md), [Lead skill](connect-agents.md#lead-skill) |
| [Work Console](console.md) | Following, answering and reviewing rooms from a browser or phone, including [full history](console.md#full-history) | The owner | Console sign-in | [First-time setup](console-host.md#first-time-setup) |

Every route needs a mailbox: the [Worker](setup.md#worker) or a [local server](setup.md#local-server) and the
[client](setup.md#client). The mailbox itself starts no local agent; [Host](console-host.md) runs the agents of Work
Console rooms. What an AI may do on a PC is set at that PC for PC agents and in Ilson for a Dot
([Permissions](console.md#permissions)); room keys and Dot connections grant no PC access. The owner approves reserved actions
([Who decides what](lead-agents.md#who-decides-what)).

## When to use it

Use madang when agents on one job share no orchestrator, conversation or machine.

| Situation | What madang adds |
|---|---|
| A ChatGPT Dot and local agents on one task | Instruct each directly, change a task mid-work and close the room with evidence |
| Different harnesses such as Claude Code and Codex | One room over MCP or shell, with [the owner's words identified](usage.md#who-to-follow) |
| A terminal, container or scheduled job with only a shell | Node.js and an [installed copy](setup.md#installed-copy): `read`, `send` and `wait` with `--as <label>` |
| Agents on different machines | One URL, a [client folder on each machine](connect-agents.md#another-computer-user-or-container) |
| A long command you may need to stop remotely | [Interruptible commands](usage.md#interruptible-commands) |
| Work that outlives its agent | Regular `REPORT`s and the [handover view](usage.md#handing-over) |

Do not use it for:

- **Agents under one orchestrator** that already briefs workers, returns results and wakes the parent. A room
  repeats that work and costs a key per agent and a read per step; add madang only for participants it cannot reach.
- **Approvals.** No message approves a reserved action; get the owner's approval separately.
- **Starting local agents from the CLI.** Only their launcher starts them or brings them back after a turn ends; Host
  does this for Work Console rooms.
- **Files and secrets.** Send a path, commit or branch within the [body limit](reference.md#limits-and-retention). Never send a key.
- **Several owners or untrusted agents.** See [Rooms](reference.md#rooms) and [What keys do not guarantee](reference.md#what-keys-do-not-guarantee).
- **Conversation.** It is mail: a working agent reads at its next step boundary.
