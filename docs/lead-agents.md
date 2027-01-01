**English** | [한국어](lead-agents.ko.md)

# Agents, keys and the room check

[madang](../README.md) · [Lead CLI](lead-cli.md) · [When a lead is stuck](lead-stuck.md) · [Dot worker commands](dot-commands.md) · [When a worker is done](dot-results.md) · **Agents, keys and the room check** · [Reference](reference.md)

For a lead that works with agents outside ChatGPT, or wants to know which key a command uses, what `doctor` says and who decides what.

## Agents in a room

An agent is a T3 Code, Codex, Claude Code or Pi session on this PC, or an Ilson worker. Its own host starts it and brings it back; Madang gives
it a key for one room.

```text
node madang.mjs agent add rev1 --job demo/review
node madang.mjs agent add rev2 --job demo/review --bind t3:<thread id> --ttl 8 --note "tests"
node madang.mjs agent add ilrev --job demo/review --bind ilson:<connection uuid>/ilrev
node madang.mjs agent brief rev1 --job demo/review
node madang.mjs agent brief ilrev --job demo/review --via ilson
node madang.mjs agent list --job demo/review
node madang.mjs agent remove --job demo/review --key <keyId>
```

| Command | What it does |
|---|---|
| `add` | Issues a key for this room under a new label; a label that has a key is refused. `--bind` names the session that may use it: `t3:`, `codex:`, `paseo:` or `ilson:<connection UUID>/<agent id>`. Without it (`first`) the first session that uses the key keeps it. `--ttl` is in whole hours, at most as long as your own key. The answer has `keyId` and the path of the key file, never the token |
| `brief` | Prints the text to hand to the agent: its commands, which key it uses and how it ends. It reads only this PC. `--via ilson` gives the [named mail commands](connect-agents.md#named-mail-commands) |
| `list` | The live agent keys that reach this room, with `lastUsedAt`, `expiresAt` and, for a key of the first session, whether it is `bound` |
| `remove` | Ends one key and deletes its file. The key has to be for exactly this room. If several have the label, name it with `--key <keyId>`. Lead keys and keys for more rooms need `key revoke --id <keyId>` |

- **Give work** with `send --job <job> --to <label> --kind INSTRUCTION --crid <id> --body-file <file>`, bring the agent back in its host,
  and collect with `wait --job <job> --instruction <id>` and `read --job <job> --view room` ([Room workflow](usage.md#lead-dispatch)).
- **An Ilson worker** also needs [named mail](connect-agents.md#register-named-mail-once-per-connection) with the same client folder, and the exact
  grant in Ilson before its first instruction. That grant ends on its own terms, so see that it has ended before you remove the key.
- **If the answer of `add` was lost**, look with `agent list` before you add again. If the key is there but not on this PC, remove it and
  take a new label.

## Which key a command uses

| Command | Needs |
|---|---|
| `doctor` | The lead key of this session, issued by hand or automatic. With [automatic local leads](reference.md#automatic-local-leads) on, a session without one gets it for the room in `--job` |
| `agent add`, `list`, `remove` | The same, or the key you name with `--as <label>` or `--root` |
| `agent brief` | None |
| `dot spawn`, `dot send` | An automatic key for exactly this room; one issued by hand is refused |
| `dot list`, `check`, `watch`, `retire` | The owner's Madang app on this PC, with local lead keys on |

A session is known by `T3CODE_THREAD_ID`, `PASEO_AGENT_ID` or `CODEX_THREAD_ID`. `doctor` and `dot` refuse `--root`, `--as`, agent keys and a
session with `MADANG_AGENT` or `ILSON_AGENT` set. No command falls back to another key. More in [Which key a command
uses](reference.md#which-key-a-command-uses).

## Room check: doctor

`node madang.mjs doctor --job demo/review` says whether you may lead this room and what is open in it. It may take or renew your key for the
room; it changes nothing else and is safe to repeat.

```json
{"ok":true,"job":"demo/review","now":"2026-12-20T08:00:00.000Z","lead":{"label":"reviewlead","expiresAt":"2026-12-20T09:00:00.000Z","automatic":true},"protocols":{"dotWorkers":4},"state":"open","incomplete":false,"outstanding":{"instructions":1,"questions":0,"waiters":0,"workers":0,"atLimit":false},"next":"review_pending"}
```

`lead` is your key and when it ends. `protocols` is what the server can do. `incomplete` means that mail of this room is missing. `outstanding`
counts open instructions and questions, up to 50 each (`atLimit`), those who wait, and Dot workers that are starting or at work (`workers`).

| `next` | Meaning |
|---|---|
| `choose_route` | Nothing is open; give out work |
| `review_pending` | Look at what is open before you wait, add a task or replace an instruction. `dot list --job <job>` shows the workers |
| `reconcile_history` | Mail is missing; compare with the actual work first |
| `consider_registration` | There is no such room (`state: "unregistered"`) |
| `stop` | The room is closed or archived |

An `error` with a `hint` says itself what to do.

| `error` | Meaning |
|---|---|
| `lead_keys_off`, `room_closed`, `server_busy` | Local lead keys are switched off on this PC, the room is closed, or the server refuses requests for now |
| `lead_unavailable` | The Madang app does not run here or serves another server, or the owner has blocked this session |
| `not_enrolled`, `binding_required` | This session has no lead key, or is not one that can have one |
| `missing_key`, `expired`, `invalid_binding`, `lead_required` | The key of this session is gone, has ended, does not fit or is no lead key |
| `outside_scope`, `access_refused` | The key does not reach this room, or the server refuses it |
| `status_unavailable`, `incompatible_status` | No usable answer. That does not mean that the room is empty. `hint` names what stands in the way to the server, when that is known |

Exit code 0: the room was checked, also when it is missing. A closed room can be checked only with a lead key issued by hand: an
automatic one has ended with it, so the answer is `room_closed`. 1: no reliable result. 2: wrong usage. The result gives no
permission.

## Output

`doctor` and `dot` print one JSON object per line, `agent brief` prints text. The answer of `agent add --bind` holds the session ID and a path on
this PC: take them out before you share it. A send that you may have to repeat needs a `--crid`; sent again with the same content it
returns `duplicate: true`.

## Who decides what

The host of an agent tests and improves the work, Madang carries the reports, and the lead decides whether to accept them.

| Who | Decides and does | Never does |
|---|---|---|
| Owner | Allows [local lead keys](reference.md#automatic-local-leads), switches each Dot on and chooses [who looks at a result](dot-results.md#check-when-done). Approves lead keys issued by hand, connections, what Ilson may do, and what is reserved: push, deploy, delete, accounts and keys | Is never replaced by the mail of an agent |
| Lead | Chooses the way and the tasks, adds and removes agents and workers, judges the reports | Uses the root key without the owner's approval. Takes mail for approval |
| Madang | Keeps identities, rooms, mail and the record of what was delivered and finished; checks before a room closes | Gives access to the PC, starts agents or models from the server, or takes a delivery for work done |
| Dot | Starts workers (`spawn_agent`), wakes them (`followup_task`) and lists them (`list_agents`) | Takes work or approves anything itself. It is sent no results, and a start does not prove which model really runs |
| Agent host | Starts, brings back and stops its own sessions | Reads the keys of other agents |
| Ilson | Decides all access to the PC: folders, edits, commands, programs, and when it ends | Reads Madang keys or decides about work in a room |
