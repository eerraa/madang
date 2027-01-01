**English** | [한국어](connect-agents.ko.md)

# Connecting agents

[madang](../README.md) · [Start](start.md) · [Setup](setup.md) · **Agents** · [Room workflow](usage.md) · [Reference](reference.md) · [Development](development.md)

This page covers how each participant reaches a room. For which route to choose, see
[When to use what](start.md#when-to-use-what). Start from the [installed copy](setup.md#installed-copy); local leads
and workers load [the Madang skill](../skills/madang/SKILL.md).

| Participant | Connection |
|---|---|
| Local agent (T3 Code, Codex, Claude Code, Pi) | [`agent add`](lead-agents.md#agents-in-a-room), then a [shell](#agents-with-a-shell) or [stdio MCP](#agents-with-an-mcp-client) |
| Ilson worker | `agent add --bind ilson:…` and [named mail](#register-named-mail-once-per-connection) |
| Agent on another host | A [client folder on that host](#another-computer-user-or-container) |
| ChatGPT Dot | [Dot workers](#chatgpt-dot); no agent key to issue |

## Agents with a shell

The lead runs `agent add <label> --job <room>` and hands over the text of `agent brief <label> --job <room>`.
The agent follows [the room workflow](usage.md). How the key was added decides how the agent uses it:

- Default (`--bind first`): CLI only, in a shell with a session ID (T3 Code, Paseo, Codex). Pass `--as <label>` on every
  command; without it the command may try to take a lead lease.
- `--bind <host:id>`: the session finds its key by itself. `madang mcp` needs this ([Keys](reference.md#keys)).

For a shell `read` or `wait`, process `messages` before saving `nextSeq`. Absent `more` means the page ends the result; absent `gap` means no gap was reported. `--full` gives the complete CLI response. The [room workflow](usage.md#reading) shows how to read a folded instruction.

## Agents on the PC with ilson

Ilson workers are self-driving agents. Add each with `agent add <id> --job <room> --bind ilson:<connection UUID>/<id>`
and brief it with `agent brief <id> --job <room> --via ilson`.

### Register named mail once per connection

During [ilson setup](setup.md#ilson-setup), register the installed script with the fixed argument `mail`. Keep Node,
the script and the client home outside folders agents can change.

- The lead and the program use the **same client home** (keys, bindings, endpoint): the absolute path of the lead's
  `MADANG_HOME`, or the default `~/.madang/client`.
- Named programs start with a restricted environment, so put the endpoint in that home's `url` file.

From the ilson folder, replace every placeholder and run the command below. Then confirm in
`node src/cli.ts connections --json` that the connection's `madang` program has the intended Node, client, fixed
`mail` argument and home.

```text
node src/cli.ts program set "<connection-uuid>" madang --env "MADANG_HOME=<absolute-client-home>" -- "<node.exe>" "<installed folder>\madang.mjs" mail
```

A worker granted all commands runs the client in ilson's own environment, so a `MADANG_HOME` set only in the lead's
shell never reaches it. With a non-default home, give workers named mail, or start ilson itself with the same
`MADANG_HOME` (passed through `stripEnv`, with `MADANG_URL` unset or equal) and record that in the setup. Never set a
permanent environment variable for this.

For Ilson diagnostics, compare `lastCallAt` with `lastFailure` in `connections --json`. If the last call predates a failure, verify the connection and its `policy` before assigning work.

### Bind each worker before granting access

Ilson sets `ILSON_AGENT` to `<connection UUID>/<agent id>`, and only an agent key can be bound to it. Ordinary
`status` shows the full `hostId`, `ilson:<connection UUID>/<agent id>`; without a binding the command stops and names
it. See [Which key a command uses](reference.md#which-key-a-command-uses). Anyone with all commands has the Windows
user's file access and can change the environment.

### Named mail commands

Set `pc_exec.program` to `madang`. Since the program already supplies `mail`, the first item in `args` is the command below. For example, use `["read", "--job", "demo/review"]`, not `["mail", "read", ...]`:

```text
status --job <job> --instruction <id> [--full]
read --job <job> [--after <N>] [--view inbox|room|handover] [--full]
wait --job <job> --after <N> [--seconds <S>] [--full]
send --job <job> --to <label> --kind <REPORT|QUESTION|ACK|DONE|BLOCKED> --crid <id> --body <text> [--reply-to <id>] [--full]
```

| Rule | Detail |
|---|---|
| Values | `N` is a nonnegative safe integer; `S` is 1–540 whole seconds (default 20), decimal digits. Jobs and labels follow the [key naming rules](reference.md#keys); `--crid` follows `clientRequestId` in [Tools](reference.md#tools) and may not contain whitespace (`\s`), U+0000–U+001F or U+007F. Bodies are inline, nonempty and within the [UTF-8 limit](reference.md#limits-and-retention); reply ids look like `m12`. |
| Parsing | Use each option once. `--full` takes no value; every other option takes a separate nonempty value not starting with `--`. Unknown commands or options, repeats, missing or extra arguments and invalid values give one error line and exit 1 before any lookup or request. `--as`, `--root`, key file options, `--body-file` and `--wake` are refused, and so is a missing or empty `ILSON_AGENT`. |
| Behaviour | Binding and key come from the home; the endpoint as in [Client](setup.md#client). No files written, no programs started, no wake or management commands. The server enforces the key's rooms and recipients. |
| Results | The same JSON as `status --instruction`, `read`, `wait` and `send`. Build the next arguments from `nextSeq` after processing; `next` is a shell command for the ordinary client. |

Inside ilson `pc_code`, `tools.pc_exec` returns an object. Decode only the output of a complete, successful command:

```js
const r = await tools.pc_exec({op, program: "madang", args: ["read", "--job", job]})
if (r.status !== "exited" || r.code !== 0 || r.more !== false || r.truncated ||
    r.outputTruncated || r.outputError || typeof r.output !== "string") {
  return {job: r.job, status: r.status, code: r.code, error: r.error?.code}
}
const mail = JSON.parse(r.output)
return {ids: mail.messages.map(m => m.id), nextSeq: mail.nextSeq, more: mail.more === true, gap: mail.gap === true}
```

For a running or paged command, collect the same job's full output with Ilson's `pc_job` first. Treat lost or
truncated output as unverified.

## Another computer, user or container

Each place needs Node.js, an [installed copy](setup.md#installed-copy) (`madang.mjs` alone does not start) and a client
folder with the endpoint (`url` or `MADANG_URL`) and, under `keys/`, the key file of the agent that runs there
(`--as`). Keys are made on the owner's machine; copying `keys/<keyId>.json` is manual. Revoking the key ends it
everywhere, but copied files stay until deleted. A first-use key needs a session id where it is used. The cross-machine
setup is untested.

## Agents with an MCP client

A local agent can use the stdio MCP bridge, so the key never appears in a prompt, config file or model context:

```json
{ "mcpServers": { "madang": { "command": "D:\\Apps\\Madang\\node.exe", "args": ["D:\\Apps\\Madang\\madang.mjs", "mcp"] } } }
```

Give the bridge an agent key. It looks the key up on every call, so a key issued after launch works at once, and it
sends the agent a short rule text. See [Which key a command uses](reference.md#which-key-a-command-uses) and [Tools](reference.md#tools).

| Harness in T3 Code | Where the bridge gets the session id |
|---|---|
| Claude Code | `T3CODE_THREAD_ID` in its environment |
| Codex | `_meta.threadId` on each tool call; `CODEX_THREAD_ID` in its shell |

- One Codex process serves several threads. The bridge reads `_meta.threadId` only when the request names
  Codex as its client and ignores `threadId` in tool arguments. The id is client-reported: it separates cooperating
  sessions without authenticating them.
- Each new thread needs its own [agent key](../skills/madang/references/agents.md). For Codex in T3, `t3:<thread id>`
  covers shell commands and `codex:<thread id>` covers bridge calls across turns.
- Without a binding or configured label the bridge reports “not enrolled” with `Host id: codex:<thread id>` for the
  lead to bind. A configured label bound elsewhere gives “bound to another session”. On either error the agent stops
  and asks the lead.
- Do not put `"${T3CODE_THREAD_ID}"` in the `env` of the T3 MCP entry; it can prevent startup.
- A Codex session signed in to a ChatGPT account with this Worker as a connector also sees its tools under
  `codex_apps`. Those are cloud calls outside any agent key: tell local Codex agents not to use them, or switch the
  connector off for Codex.

## ChatGPT Dot

A Dot is a ChatGPT conversation with the Madang connector, the [shared Dot instructions](setup.md#chatgpt) and
**Use this Dot** switched on (role `workers`). It holds no Madang key and takes no tasks or other mail
itself. It only [starts its workers](lead-cli.md#how-work-starts) and passes them what Madang sends.

A **Dot worker** is a background agent of the Dot in one room. It starts clean, reads its task in
Madang and reports with a strict `DONE`; the lead gives further tasks with `dot send`. See
[Dot workers](lead-cli.md#dot-workers). One that the owner starts as a **lead** in the Work Console divides its task and
has other Dot workers or PC agents do the parts, all through Madang ([A lead on a Dot](console.md#a-lead-on-a-dot)).

## Lead skill

Install it from **This PC settings → This PC agents** or with the [commands for your tool](../skills/README.md);
the installer resolves paths. The skill covers room identity, mail and handovers; the host chooses tools and runs
checks, and the lead decides whether to accept results.

### Verify the lead setup

1. In a fresh session, confirm the host finds `madang` and loads its references. Without a skill loader, open
   `<installed folder>/skills/madang/SKILL.md` directly.
2. For Dot work, name the approved Dot label and check its [subscription and Use this Dot switch](setup.md#chatgpt).
   For Ilson workers, name the connection label and check the [shared client home](#register-named-mail-once-per-connection).
3. Before sending mail, check [lead enrollment](../skills/madang/references/enroll.md) and run
   [`node madang.mjs doctor --job <job>`](lead-agents.md#room-check-doctor). With [automatic local leads](reference.md#automatic-local-leads)
   on, this also takes the room's lead lease. Check the label, expiry and `next`; the [Lead CLI](lead-cli.md) covers the rest.
