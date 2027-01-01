**English** | [한국어](setup.ko.md)

# Set up

[madang](../README.md) · [Start](start.md) · **Setup** · [Agents](connect-agents.md) · [Room workflow](usage.md) · [Reference](reference.md) · [Development](development.md)

**Using the Windows app?** Follow [First-time setup](console-host.md#first-time-setup) to create a local or Cloudflare server, or to join an existing server, without shell commands. This page covers a manual install from source. For a short
local trial, follow [the walkthrough](start.md).

Both source routes below need Node.js 24.2 or later and `npm ci` in the source folder. The Windows app bundles Node.js and does not need `npm ci`. An npm warning that `allowScripts` does
not cover the esbuild postinstall is harmless if the Worker dry run or local server build succeeds.

| | [Worker](#worker) on Cloudflare | [Local server](#local-server) |
|---|---|---|
| Needs | A Cloudflare account (Workers Free is enough) and Bash. On Windows use Git Bash with the Windows Node.js, not WSL. | No account for PC use alone |
| When the PC is off | Mail and wake events continue ([what needs the PC](console-host.md#addresses-and-when-the-pc-is-off)) | Unavailable; queued deliveries resume only while subscription and grant stay valid |
| Mailbox and grants live in | Cloudflare | The server's `storage` folder |
| Public address | A free workers.dev address; your own domain is optional | None. ChatGPT cannot reach it unless you [make it public](#public-local-server-advanced) |

## What to check first

If you help someone else, let the owner sign in and type secrets themselves.

- **Cloudflare:** the account name and ID (the owner signs in through the browser), the workers.dev subdomain
  or custom domain, the Worker name, [Dot labels](#dot-labels), the owner passphrase and where the root key lives
  in the [client](#client) folder.
- **Local:** new server and client folders, the port, [Dot labels](#dot-labels) and, for ChatGPT, the hostname,
  a private tunnel token, outbound HTTPS and whether to start at login.
- **Both:** an [installation folder](#installed-copy); for each ChatGPT account or workspace one Dot label, an
  approved [connector](#chatgpt) and one subscription; for PC access, a separate [Ilson connection](#ilson-setup).
- **On a company network:** Madang trusts the certificates that Windows trusts, also one with which the company reads
  HTTPS. A proxy or a network that asks for a sign-in has to be dealt with first: This PC settings and the commands say
  which of these is in the way.

## Dot labels

The owner picks a **Dot label** for each connection when allowing it. The label names the
target of that connection’s control events and subscription. Send tasks to a worker, not the Dot label: the server refuses ordinary mail to the label with `dot_takes_no_work`. Numbers in a label carry no permissions. The first free number
(`dot1`, `dot2`, …) is suggested: keep it or pick another free label. A label cannot be changed once connected. When reconnecting the same account, see
[Replacing a connection](#replacing-a-connection). Ilson workers use their own agent IDs, not Dot labels.

- `DOT_LABELS` is a comma-separated string of 1–100 distinct labels, such as `"DOT_LABELS": "dot1,team"`. The connection
  window and the sign-in page offer them in this order. `dots` in `status --root` lists only labels that have a connection.
- Labels follow the [agent label syntax](reference.md#keys), are case-sensitive and exclude the reserved names there.
- Absent or empty means `dot1` to `dot99`, then `dot`; most servers leave it empty. Spaces around labels are ignored. An empty
  item or invalid value stops local startup and makes the Worker refuse requests.
- To change the list on a running server, follow [Updating](#updating).

## Worker

Work in Bash in the source folder. `wr.sh` drops the shell's Cloudflare token and account variables; Wrangler
keeps its saved sign-in.

```sh
npm ci
bash wr.sh login
bash wr.sh whoami
```

Confirm the account name and ID with the owner before anything else; stop if the account is missing. If the
sign-in covers several accounts, put the confirmed ID in `wrangler.local.json` as top-level `"account_id"`.
Find the workers.dev subdomain under Workers & Pages and set `vars.PUBLIC_ORIGIN` to
`https://<worker-name>.<subdomain>.workers.dev` or your custom HTTPS origin, without a path or trailing slash.

```sh
cp -n wrangler.local.example.json wrangler.local.json
# Edit the local file. Set name, account_id if needed, and vars.PUBLIC_ORIGIN.
# Follow “Dot labels” above for vars.DOT_LABELS. Temporarily set "kv_namespaces": [].
bash wr.sh kv namespace create OAUTH_KV --no-update-config
```

Replace `[]` with `[{"binding":"OAUTH_KV","id":"<kv-namespace-id>"}]` using the printed ID. `wr.sh` merges the
untracked local file over `wrangler.jsonc` on each run (arrays are replaced, leftover angle-bracket placeholders are
refused) and passes `.wrangler.merged.json` to Wrangler. Edit only the local file.

Build offline and check the listed bindings, including `OAUTH_KV`, `PUBLIC_ORIGIN` and `DOT_LABELS`. This uses the
installed Wrangler with telemetry and update prompts off. For a local Wrangler trial see [Tests](development.md#tests).

```sh
node wr-config.mjs &&
  WRANGLER_HIDE_BANNER=true WRANGLER_SEND_METRICS=false \
  WRANGLER_SEND_ERROR_REPORTS=false WRANGLER_NO_SKILLS_UPDATE_PROMPTS=true \
  node node_modules/wrangler/bin/wrangler.js deploy --dry-run --config .wrangler.merged.json
```

The owner types a strong passphrase at the prompt and keeps it for ChatGPT approvals until the master password is
set. If Wrangler offers to create the Worker, confirm the name first.

```sh
bash wr.sh secret put OWNER_PASSPHRASE
```

Create the two [client](#client) files now, then set `client` to that folder. The redirect passes the root key
without printing it.

```sh
client="$HOME/.madang/client"
bash wr.sh secret put PC_KEY < "$client/pc-key" && bash wr.sh deploy
```

If the printed URL differs from the address you will use, correct `vars.PUBLIC_ORIGIN` and the client's `url` and
deploy again. Check that `issuer` equals `PUBLIC_ORIGIN` exactly, then run the [client check](#client).

```sh
curl -fsS "<PUBLIC_ORIGIN>/.well-known/oauth-authorization-server"
```

## Local server

Use PowerShell in the source folder; the server always runs from there.

1. Run `npm ci`.
2. Run `node server.mjs init --client-home "$HOME\.madang\client"`. Both folders must be new; init prints paths only.
   The server home defaults to `~/.madang/server`. Inside `~/.madang` use only these two exact folders; any other
   server or client folder lies outside it, and the two never overlap. Use `--home <dir>` on every server command
   or `MADANG_SERVER_HOME` for another server home, and `--port <port>` at init for another port (replace 8787 below).
   On Windows keep the server folder and the source folder at short paths: the server cannot run at a very long one.
   Set `DOT_LABELS` in the printed `settings.json` before the first start if needed.
3. Run `node server.mjs start` in the foreground, in a console the owner can reach for Ctrl+C (there is no
   `server.mjs stop` or PID file). In a second window `node server.mjs status` checks the listener and runtime, not
   storage health; `node server.mjs --help` lists commands. See [Runtime checks and shutdown](reference.md#runtime-checks-and-shutdown).
4. In a second shell opened by the owner (not an Ilson worker), first select the client that `init` created. For a non-default `--client-home`, set `MADANG_HOME` to that same folder in every client shell. Leave `MADANG_URL` and `MADANG_KEY_FILE` unset, then run the [client check](#client):

   ```powershell
   node madang.mjs status --root
   ```

   Keep the generated loopback URL (by default `http://127.0.0.1:8787/mcp`), even if you [make the server public](#public-local-server-advanced). Ilson workers need
   [named mail](connect-agents.md#register-named-mail-once-per-connection).
5. To back up or move, stop the server and copy the whole server home (`settings.json`, `secrets.json`, `storage`)
   to a private folder that does not exist yet, for example
   `Copy-Item -Recurse "$HOME\.madang\server" "$HOME\madang-server-$(Get-Date -Format yyyyMMdd-HHmmss)"`. Copied onto
   an existing backup, the new one would land in a folder inside it, and the server would start with the older one.
   On the new PC run `npm ci` and `node server.mjs start --home <copied-folder>`, then check that your latest mail is
   there. Move the client folder separately and set
   `MADANG_HOME` if needed. A public server also needs its tunnel token there and the tunnel pointed at the new listener. Run only one copy.

### Public local server (advanced)

Only for running Madang from source with a domain and a tunnel that you look after yourself. The Windows app neither
needs nor offers this. For ChatGPT or a phone, a [Worker](#worker) is simpler: it needs no domain and no tunnel.

**Use Cloudflare Tunnel.** Madang limits wrong passwords for each caller by the caller address that Cloudflare adds. Through
another tunnel it cannot tell callers apart reliably, so that limit does not hold.

1. Pick a stable public HTTPS address. In the Cloudflare Zero Trust
   dashboard create a remotely managed **Cloudflared** tunnel, save its token to the private file
   `$HOME\madang-tunnel-token` (secured like the [client](#client) folder) and add a public hostname such as
   `mail.example.com`, service **HTTP** to `127.0.0.1:8787`, with **HTTP Host Header** empty. Any tunnel must keep
   the original Host header and forward all paths.
   Stop the server, set `PUBLIC_ORIGIN` to `https://mail.example.com` in `settings.json` (which also takes `bind`,
   `port`, `ALLOWED_CLIENT_DOMAINS`, `CALLBACK_HOSTS`, `DCR_ENABLED`, `CONSOLE_ENABLED` and [`DOT_LABELS`](#dot-labels);
   leave `bind` on loopback) and restart. Run `cloudflared tunnel run --token-file "$HOME\madang-tunnel-token"` in
   another window and check that `(Invoke-RestMethod https://mail.example.com/.well-known/oauth-authorization-server).issuer` is your origin.
2. The owner copies `OWNER_PASSPHRASE` from the server's `secrets.json`; an agent never prints it. To choose another,
   stop the server, replace that value with a strong nonempty JSON string and restart. Keep server and tunnel
   running with outbound HTTPS allowed, then follow [ChatGPT](#chatgpt) with `https://mail.example.com/mcp`.
3. To start at login on Windows, add shortcuts in `shell:startup` with full quoted paths (add `--home` if needed):

   ```text
   "C:\Program Files\nodejs\node.exe" "C:\Projects\madang\server.mjs" start
   "C:\Tools\cloudflared.exe" tunnel run --token-file "C:\Users\Alex\madang-tunnel-token"
   ```

## Client

`madang.mjs` uses `MADANG_HOME` when set, otherwise `~/.madang/client`. After `init --client-home`, keep the
generated files and skip to the client check. For a Worker, create a **new** folder with two private one-line files:

- `url`: `PUBLIC_ORIGIN` plus `/mcp`, such as `https://<name>.<account>.workers.dev/mcp`. Its host must equal the
  `PUBLIC_ORIGIN` host exactly, or the Worker answers HTTP 401.
- `pc-key`: the same value as `PC_KEY`, at least 32 characters.

On Windows, create the folder readable only by your account (replace the origin):

```powershell
$origin = 'https://mail.example.com'
$client = "$HOME\.madang\client"
& {
  New-Item -ItemType Directory -Path $client -ErrorAction Stop | Out-Null
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  icacls.exe $client /inheritance:r /grant:r "*$($sid):(OI)(CI)F"
  if ($LASTEXITCODE -ne 0) { throw 'Cannot secure client folder' }
}
```

On macOS or Linux:

```sh
origin='https://mail.example.com'
client="$HOME/.madang/client"
mkdir -p -m 700 "$HOME/.madang"
mkdir -m 700 "$client"
```

Stop if that failed. In the same window, create both files (32 random bytes as base64url; existing files are
never overwritten), then return to the [Worker](#worker) to set `PC_KEY` and deploy.

```powershell
node -e "
const [dir, origin] = process.argv.slice(1)
const save = (name, value) => require('node:fs').writeFileSync(
  require('node:path').join(dir, name), value + '\n', {flag: 'wx', mode: 0o600})
save('url', origin + '/mcp')
save('pc-key', require('node:crypto').randomBytes(32).toString('base64url'))
" "$client" "$origin"
```

**Client check.** Use the owner's own shell, not an Ilson worker session: the CLI refuses `--root` there. With `MADANG_URL` and `MADANG_KEY_FILE` unset, run `node madang.mjs status --root` and look for
`principal: "pc"`. Keys are read from files only, never from arguments, and never
printed. `node madang.mjs` in these docs means the client by its path.

| Variable | Meaning | Default |
|---|---|---|
| `MADANG_HOME` | The client folder: `url`, `pc-key`, `keys/`, `bindings/`, watch cursors, `dot-intents.sqlite` (requests of `dot` commands, for repeating them) | `~/.madang/client` |
| `MADANG_URL` | The endpoint, instead of the `url` file | |
| `MADANG_KEY_FILE` | The root key file | `<home>/pc-key` |
| `MADANG_AGENT` | Configured label ([Which key a command uses](reference.md#which-key-a-command-uses)) | |
| `MADANG_ARCHIVE_DIR` | Where `archive` and `room archive` save mail | `archive` beside `madang.mjs` |

## Installed copy

For a first install, use an absolute path outside the repository that does not yet exist. The dry run checks for the same file conflicts as the installation but writes nothing. Reuse a path only to update that installation.

```sh
node install.mjs --target "/absolute/path/to/madang" --dry-run
node install.mjs --target "/absolute/path/to/madang"
```

`node install.mjs --config install.local.json` reads the folder from `target`; keep that file private.

- The folder holds the CLI, the manuals, the [Madang skill](../skills/README.md) in `skills/madang` and
  `INSTALLED.json` (version and file hashes). The installer checks for conflicting files before writing. If a file differs from both the release
  and its last installed copy, use a new target, or move the conflicting file to a backup location before retrying. Leave an unrecognized `INSTALLED.json` in place and choose a new target. Unrelated files,
  skill links and edited skill copies stay in place; unmodified managed skill copies can be refreshed.
- Installing a skill issues no room key. The local MCP bridge is `node "<installed folder>/madang.mjs" mcp`. With
  the Windows app, use its bundled `"<app folder>/node.exe"` instead of `node`.
- Installing or updating leaves Ilson permissions alone. Manage rooms in the [Work Console](console.md). A
  manual server starts with it off: set `CONSOLE_ENABLED` to `"1"` in `settings.json` (on Cloudflare, under `vars`) and
  restart or redeploy.

## ChatGPT

Set up the [installed copy](#installed-copy) first. Use one Dot conversation per account; treat each workspace as a
separate account (a team workspace admin must allow custom connectors). Record each account's Dot label and, if it
uses Ilson, the matching Ilson connection label.

1. **Connect.** On the PC that created the server, press **This PC settings → Dot → New connection**. For five minutes
   it accepts sign-ins, copies `<PUBLIC_ORIGIN>/mcp` and leads through the steps. In ChatGPT, under
   **Settings → Plugins**, enable developer mode and add a custom connector (we suggest the name `madang`) with
   **OAuth**. Leave `DCR_ENABLED` at `0`; ChatGPT signs in with a client metadata document from a domain in
   `ALLOWED_CLIENT_DOMAINS`. The sign-in page shows a number; when the window shows the same one, keep or choose the
   **Connection name** (a free [Dot label](#dot-labels)) and press the button that names it, such as **Allow as dot1**. A **Memo** can say which account it is; it stays on this PC.
   While the window is closed the page refuses the sign-in: press **New connection** and try again. A phone or browser registered with
   **Assign and approve** can do the same under **Console settings → Connections and devices → Connect a Dot**. A server
   [without the Windows app](console.md#servers-without-the-windows-app) asks for the label and the master password instead. Menu
   names can change; a missing setting means the plan or workspace forbids it.
2. **Instruct and subscribe.** Copy **Instructions and texts → Shared Dot instructions** into the standing instructions of every Dot (without
   the app, copy the `dot/START.md` text from `host/instructions.json`; the subscription request is
   `dot/SUBSCRIBE.md` there). Send the **subscription request** once in the chat that is to be the Dot: `mail_status({})`
   returns `principal=cloud` and a `label` (the connection name), and the Dot subscribes to `mail.received` with `to` set to that label. A Dot has
   one subscription: a new one replaces the earlier one, so sending the request in another chat moves the Dot there.
3. **Check.** Refresh **This PC settings → Dot** on the server PC, or run `node madang.mjs status --root`. Each label in `dots`
   needs one live grant (`connections`) and one active subscription (`subscriptions`); a label without a connection is not listed.
   `pending` counts approvals awaiting code exchange. KV can lag; check after each account.
4. **Assign work.** If the [Work Console](console.md#dot-workers-from-the-console) is enabled and set up, use it to start a worker. For [`dot spawn`](lead-cli.md#dot-workers), the owner Host must be running and allow local lead keys, and the lead needs an automatic lease for this room. The standalone CLI and a root key alone cannot start a worker. Preview first, then repeat with `--yes` to apply.

**The switch.** The shared Dot instructions call **Use this Dot** “Receive Dot work”. Each new approval starts with it on,
even for a label that was off before; a token refresh keeps the setting. On a server without the Windows app the owner runs
`node madang.mjs dot enable <label> --root` or
`node madang.mjs dot disable <label> --root`; everywhere else, use **This PC settings → Dot**. Every successful role write
(including reapplying the same role) permanently retires that Dot's workers, withdraws their operations and cancels
pending deliveries, so settle active tasks first, avoid redundant `dot enable` calls and spawn again.
While the switch is off, only `events/subscribe`, `events/unsubscribe` and `mail_status({})` are available: reads, waits, sends, guides and
webhooks are refused with `dot_role_off` ([Dot connections](reference.md#dot-connections-oauth)).

**Guides.** `mail_status({})` returns the connection's `role`: `workers` (on) or `off`. With `workers` the Dot
requests `guide: "dot-workers"`. When guidance is missing, copy the current shared
text, **Refresh** the connector and check the switch and server version. The role grants no external tool access.
Never grant extra PC access to fix missing guidance.

### Replacing a connection

The Worker refuses a label held by a grant, including a pending approval, and holds a new approval's label for ten
minutes while the grant reaches KV. Stopping a subscription does not free the grant. Run `node madang.mjs admin revoke-cloud --dot <label> --root`, check
`status --root`, approve the label again and resubscribe. Keep `--dot` to touch one
account ([Client commands](reference.md#client-commands)).

The grant fixes the Dot label. The server accepts only that label or one of that Dot's worker IDs, and refuses room
history, handover and `to: "room"`. It does not show room status. The Dot is sent only
the [controls for its workers](lead-cli.md#how-work-starts). Workers register with one-time codes ([Dot connections](reference.md#dot-connections-oauth)). `ALLOWED_CLIENT_DOMAINS` and
`CALLBACK_HOSTS` limit OAuth clients and webhook hosts: `settings.json` locally, `vars` in `wrangler.local.json` on Cloudflare.

### ilson setup

Install [ilson](https://github.com/eerraa/ilson) separately and match the connection label to its active UUID. For
named mail, register [the madang program](connect-agents.md#register-named-mail-once-per-connection) on that connection.
Madang talks to Ilson only on this PC, so it does not matter how Ilson is reached from the internet. If you
delete a connection in Ilson and make a new one, register its named mail and [bind its workers](connect-agents.md#bind-each-worker-before-granting-access) again. A key issued with
`--bind first` keeps its old session, so issue a new one instead. Check PC access in Ilson: Madang enrollment and key or connector revocation leave Ilson grants unchanged. Dot
workers need no PC access to take tasks and report.

## Updating

1. Finish open work: `node madang.mjs room list --state open --root` (`next` in the answer is the command for
   the rest). Deploying or restarting interrupts waits.
2. When changing `DOT_LABELS`, finish Dot worker tasks first, keep the old labels while updating,
   then resolve conflicts with `node madang.mjs key list --root` (repeat with `--after-key` while `hasMore` is true).
   Dropped labels become ordinary agent names; their grants, subscriptions and queued deliveries are cleared.
3. Update the server first, then this PC. With [managed work](managed-host.md), Ilson comes before the server. Deploy (`bash wr.sh deploy`) or stop, back up, update, run `npm ci` and restart the [local server](#local-server)
   with the same home (skip init). Refresh the [installed copy](#installed-copy), then check
   that `node madang.mjs status --root` answers. The server, the app and the CLI (`node madang.mjs --version`) must be the same version.
4. If MCP tool input schemas changed (such as `guide`, `agentResult` or `access`), select **Refresh** on the Madang connector
   in ChatGPT settings once. If the [Shared Dot instructions](#chatgpt) changed, replace them in each Dot. Behaviour-only changes need no refresh or new subscription. Resume once every active
   label shows one connection and one subscription.

## Security

Keep the server home, client folder, tunnel token and backups private: the server home holds the owner key,
passphrase, mail and grants. Expose only the configured loopback port through HTTPS. Test actions and loopback
callbacks require a disposable fixture. Miniflare is a development runtime; check backups and availability before
unattended use. Review [what keys do not guarantee](reference.md#what-keys-do-not-guarantee) before sharing a PC, and
report security problems in an issue.
