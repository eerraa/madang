**English** | [한국어](development.ko.md)

# Development

[madang](../README.md) · [Start](start.md) · [Setup](setup.md) · [Agents](connect-agents.md) · [Room workflow](usage.md) · [Reference](reference.md) · **Development**

The same Worker serves local and Cloudflare installations. See the [architecture](#architecture) or [run the tests](#tests) from a source checkout. To update a deployed server, follow [Updating](setup.md#updating).

## Architecture

### Server

| Part | Choice |
|---|---|
| Runtime | One Worker on Cloudflare or on the PC through Miniflare and workerd. One SQLite Durable Object holds the mailbox; KV holds OAuth grants. |
| Protocol | MCP over Streamable HTTP at `/mcp` (`@modelcontextprotocol/server`), protocol 2026-07-28 only: every request stands alone, and there is no `initialize`. Tool schemas live in `src/mcp/contracts.ts`. |
| Sign-in | ChatGPT: OAuth with PKCE (`@cloudflare/workers-oauth-provider`); the owner allows the sign-in and picks a Dot label in **New connection** on the PC (commands signed with the PC's key, `src/access/trust.ts`) or on a device registered with **Assign and approve**. If no owner public key has been registered through `OWNER_KEY`, the server takes the master password instead. PC: bearer keys on the same `/mcp` (one root key plus issued lead and agent keys). |
| Events | `mail.received` as a Standard Webhooks signed POST with retries; a summary without the body. |
| Server entry | `src/index.ts` tries the console route when enabled, then passes remaining requests to the OAuth provider. In `src/mcp/`, `handler.ts` handles `/mcp` and `server.ts` registers the tools. `src/oauth/` handles sign-in pages and approvals; `src/access/` handles keys, lead leases and the owner's devices. MCP and OAuth call the Durable Object through `src/mailbox-api.ts`. |
| Mailbox | `src/mailbox.ts` defines the `Mailbox` Durable Object and its `MailService`. Most RPC methods delegate to functions that take the service first (`sendMail(service, …)`); some also load OAuth grants or schedule the alarm. The functions live by subject: `src/mail/` (writing, reading, waiting, policy, deliveries and subscriptions), `src/rooms/`, `src/dot/` (Dots, their workers and leads), `src/work/` (managed work), `src/storage/` (tables, and opening the store). Initializing a store imports only table definitions under `src/storage/`, not the request handlers that use them. `src/admin.ts` hands `mail_admin` actions on, `src/alarm.ts` sets the one alarm. `src/mail/policy.ts` provides shared access checks, including the filter that Dot inbox reads and webhook deliveries both use to select live worker controls. |
| Console | `src/console-route.ts` serves the assets in `src/console/` and forwards console API requests directly to the mailbox. `src/console-api/service.ts` connects the mailbox to the `index.ts` dispatcher; `auth.ts` checks sign-in and `context.ts` sets what a request may see. The PC request formats are in `host-input.ts`; `host.ts` manages registered PCs and their projects. `src/console-script.mts` assembles app, fleet, navigation, history and permissions separately, each with `page.js.txt`. `app.js.txt` and `fleet.js.txt` wire up the parts in `app/` and `fleet/`, respectively. |

### Clients and Host PC

| Part | Choice |
|---|---|
| CLI | `madang.mjs` is the Node.js CLI entry point. Related commands share modules: `cli/mail.mjs` handles both `send` and `read`, and `madang mcp` starts the stdio bridge in `cli/bridge.mjs`. The [lead's Dot worker commands](lead-cli.md) start in `cli/dot-worker.mjs`. |
| Host | `host/main.mjs` starts the Host and its local settings server. `host/control.mjs` keeps the settings and dispatches page requests: `pairing.mjs` connects this PC to another PC's server, `dots.mjs` handles Dots, and `owner-admin.mjs` handles security, keys and archive status. `owner-rpc.mjs` calls the server; `owner-key.mjs` signs commands that require the owner PC's signature. `host/runtime.mjs` manages one dispatcher per active room, and `folders.mjs` finds and opens projects. `host/lead-broker.mjs` uses the root key to request [automatic local lead](reference.md#automatic-local-leads) leases from the server; the CLI gets a lease for one room, not the root key. `host/cloud.mjs` deploys to Cloudflare; `host/platform.mjs` starts the local server via `server.mjs`. `host/wake.mjs` listens for sync hints. `host/ilson-activity.mjs` reads from Ilson's log what Dot workers did last. |
| Tasks on the PC | `device/` claims a room's tasks, starts at most one model turn per task ID, and reports the outcome. Its modules are `task`, `process`, `models`, `journal` and `dispatcher`. The Host starts one dispatcher per room. |
| Providers | `host/providers.mjs` detects tools and selects a runner. It uses `codex-turn.mjs` for Codex app-server turns, runs isolated Codex `exec` turns itself, and uses `claude-turn.mjs` for Claude Code. `provider-sessions.mjs` runs Pi and Antigravity sessions; `provider-rpc.mjs` handles JSON Lines over stdio. `pi-approval.mjs` is Pi's tool-approval extension for agent mode. `agent-catalog.mjs` assembles the models and effort levels the Host advertises. `ilson.mjs` finds and opens the Ilson of this PC. |
| Settings UI | `host/ui/shell.js` routes **This PC settings**; `wizard.js` implements first-time setup, `core/` holds shared helpers, and `tabs/` holds the panels and their helpers (including `connect.js` and `menu.js`). `test/imports-test.mjs` rejects upward static imports between the shell, wizard, tabs and core layers and checks `src/`, `cli/`, `device/` and `host/` for static import cycles. The page loads `language.js` (from `src/console/language.js.txt`), `errors.js` and `local.js` as classic scripts. No build step. |
| Launcher | `Madang.exe` (sources in `packaging/`) starts Host without a window. See the [packaging guide](https://github.com/eerraa/madang/blob/main/packaging/README.md). |

Labels, rooms, callers and key powers are defined once in [Rooms](reference.md#rooms) and [Keys](reference.md#keys). The server identifies each caller by its credential; message text never changes a role.

The server, Host, console and CLI are always installed together in one version. Keep no branch, data move or old name for an earlier version. When something changes, the old way goes.

### Requests while a screen is open

These go out without a press. A hidden tab sends none and reads at once when it is seen again. `test/quiet-requests-browser.mjs` checks the pace.

| Screen | Request | Pace |
|---|---|---|
| This PC settings, every tab | `status` → this PC's Madang | 20 s. The Host reuses the server's `mail_status` answer for 30 s, so the server is asked about every 40 s |
| Dot tab | `dot-workers` | 60 s |
| Security and devices tab | `security` | 6 s, so a browser that waits shows promptly |
| **New connection**, while it accepts | `security` with `accept-status` | 2 s; 4 s in its last step, until the Dot is subscribed. It writes nothing on the server |
| **New connection**, on a PC that does not own the server | `dot-status` | 4 s, until the Dot is subscribed. It writes nothing on the server |
| Sign-in page waiting for the PC | `/authorize/status` | 2 s, also in a hidden tab, for the ten minutes a sign-in lasts at most. It writes nothing |
| Overview | `security` | 60 s; 10 s until the first browser is registered |
| Work console | `rooms`, `room` | 6 s after the last answer, 15 s once nobody has touched the page for a minute, 60 s after ten minutes; a touch then asks at once. Each request names the last answer (`since`), and while nothing the page shows was written, for 30 s at most, the server only says that it still holds (`answerMark()` in `src/console-api/state.mts`) |
| Work console | `hosts` | 30 s |
| Work console with a Dot worker at work | the PC app's `/device/v1/activity` | At most every 10 s, only after a `room` request. The server names the workers over the WebSocket, the app answers with their last action, and the next `room` answer shows it. Nothing is stored (`src/dot/activity.mts`) |
| All workers of a Dot at work without mail | the PC app's `/device/v1/activity` | The server asks once in 5 or 10 minutes (`src/dot/quiet.ts`). An answer that they work writes nothing |
| Console waiting for registration | `auth/trust` | 3 s, growing to 30 s while it fails |

`nextSync()` in `host/wake.mjs` sets the delay before the next `/device/v1/sync`, independently of the screen. An online local server uses 1.5 s even when idle. Otherwise active work uses 2.5 s, an idle online PC with a WebSocket uses 40 s, and the fallback is 15 s. The WebSocket can signal new work immediately; the server marks the PC away after 100 s without a check-in.

An answer must leave alone what the owner is doing. In **This PC settings** shared tools see to that, so use them for a new read or a new screen too. Every answer comes through `host/ui/core/api.js` and is handed on only after a press in progress is over: a button replaced during a press gets no click. `reads()` (same file) drops an earlier answer once a later one has come or something was changed here meanwhile. `refill()` and `patch()` (`host/ui/core/dom.js`) draw a part anew and keep the focus, the selection, what is unfolded and the text being written. They know a control by its name (`id`, `data-key` and so on). `patch()` leaves a part that looks the same alone, so let a button in it look up the current value when it is pressed. `test/host-redraw-browser.mjs` checks this on every tab.

Send every request in **This PC settings** that changes something through `change()` (`host/ui/core/api.js`). `api()` only reads and refuses anything else. Right before sending, `change()` compares what the owner was shown (`seen`) with how it is now (`now`). When it is another server or the thing is gone, nothing is sent; when anything else differs, the owner is asked again. `apply` shows what was confirmed at once, and `check` reads it again. A refusal and an answer that never came are told apart, and a request without an answer is never sent again by itself. `save()`, built on it, saves the settings. `test/host-change-browser.mjs` checks this for what cannot be undone, and both tests share the fake Host in `test/page-fixture.mjs`.

The **Work Console** has its own tools for this in `src/console/page.js.txt`. `sync()` and `redraw()` draw a part anew in the nodes that are there already, `whenBack()` moves the focus only for someone who waited for the answer, and `lastOnly()` drops the answer to an earlier question. What several screens show is kept in one place, and that place alone decides which answer counts: `fleet/pcs.js.txt` has the PCs with their projects and presets, `fleet/closed.js.txt` the closed rooms and `history.js.txt` the rooms of the full history. When a change went through, put it into that data at once and call `changed()` of its `lastOnly()`: an answer on its way is from before the change, so it is dropped and asked for again. The summary of a room goes by its `lastSeq`, and a lower one never replaces a higher one. Every request goes through `window.madangDeviceFetch()` (`src/console/device-proof.js.txt`), which signs it and gives up after 20 s. Compare two lists when you draw them, not when one of them arrives: the other may still be an old one then. `test/console-late-browser.mjs` holds back each read in turn and checks what the page shows afterwards.

## Tests

Use Node.js 24.2 or later and run `npm ci` first. Tests create fresh homes, keys and loopback receivers and need no Cloudflare account, `.dev.vars`, tunnel or ChatGPT connection. Browser tests drive a local headless browser.

```sh
npm run typecheck
npm test                                # unit, browser and e2e
npm test -- unit                        # one group
npm test -- --only dot-worker           # files whose name contains the text
npm test -- --list                      # the groups and their files
npm test -- ilson                       # needs MADANG_TEST_ILSON_ROOT
```

For documentation-only changes, these offline checks cover the source tree and the document sets shipped separately (loose guides, Skill ZIP, and full client):

```sh
node test/docs-test.mjs
node --test test/release-docs-test.mjs
```

`test/run.mjs` groups files by name (`*-test`, `*-browser`, `*-e2e`), so a new test needs no list; a file that fits no group stops the run. It prints one line per group, then what was skipped and why, then the failures with their logs. Each file gets its own temporary user profile, so use `--only` for a single test that needs isolation. Add `--jobs 1` to run a matching group one file at a time.

Optional inputs: `MADANG_TEST_ILSON_ROOT` (an Ilson checkout) and `CONSOLE_BROWSER` (`ego` for the ego lite browser, or the path of an `electron.exe`, which opens no window, or of a Chromium browser; none is started unless you name it). The parts that need a missing one are reported as skipped. On a PC that is busy with other work, `MADANG_TEST_PATIENCE=4` waits four times as long before a browser step or a whole file counts as failed. `node <Madang folder>/test/run.mjs ilson` works from any folder.

Runtime and provider tests simulate model calls. Cloudflare tests bundle with Wrangler against a mock API. Each `--local` run creates and removes its own server; it does not test public DNS, TLS, a tunnel or ChatGPT acceptance.

For a Windows check, extract the ZIP into a new folder in a fresh user profile and choose the local server. Then check that `Madang.exe` opens **This PC settings**, **Work console** opens the server, `Madang.exe --settings madang://settings/home` reopens settings, and the rooms of a project survive quit and restart.

To test with Wrangler instead, copy `.dev.vars.example` to `.dev.vars` with test values for `OWNER_PASSPHRASE` and `PC_KEY`, and set `PUBLIC_ORIGIN=http://localhost:8787`, `DEV_MODE=1` and `DCR_ENABLED=1`. Leave `DOT_LABELS` empty. Start Wrangler from Bash with a **new** persistence folder for every run:

```sh
store=$(mktemp -d) && bash wr.sh dev --port 8787 --persist-to "$store"
```

Run `node test/local-e2e.mjs` in a second shell. Never reuse a folder, even after a failure. `DEV_MODE=1` allows `http` callbacks on loopback and two test-only root actions (`dev-age`, `dev-carry`). Keep `DEV_MODE` and `DCR_ENABLED` off in production.

## License

Madang is licensed under the [Apache License, Version 2.0](../LICENSE). Third-party components retain their own licenses.

## Updating instructions

The two public Dot texts (`dot/START.md`, `dot/SUBSCRIBE.md`) live in `packaging/instructions.mjs`. Regenerate `host/instructions.json` with the first command below and commit both files together. Subscription must work without PC tools or extra guidance requests. The on-demand guide (`dot-workers`) lives in `src/dot/direct.mts`.

```sh
node packaging/instructions.mjs --write
node packaging/instructions.mjs
npm test -- unit
```
