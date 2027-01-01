**English** | [한국어](dot-commands.ko.md)

# Dot worker commands

[madang](../README.md) · [Lead CLI](lead-cli.md) · [When a lead is stuck](lead-stuck.md) · **Dot worker commands** · [When a worker is done](dot-results.md) · [Agents, keys and the room check](lead-agents.md) · [Reference](reference.md)

What the options, states and answers of `madang dot` mean. `node madang.mjs help dot spawn` prints the whole line of a command.
`dot enable` and `dot disable` are in [Client commands](reference.md#client-commands).

| Option of several commands | Meaning |
|---|---|
| `--job <job>` | The room. Only `list` works without it |
| `--worker <alias\|id>` | One worker. The ID (`dw…`) is needed only when several have this alias |
| `--request <uuid>` | The number of a change, in lower case. Given again with the same input, the change is made only once and you are told how it stands. Without it the command makes one and prints it |
| `--wait <0..300>` | Seconds to wait for the end of this one task or change. If time runs out and all is well: exit code 0 and `next: "wait"` |
| `--full` | Prints the complete answer, still without secrets |

## dot list

Shows your workers, without `--job` those in all your rooms, and the owner's workers in a room you lead. Changes nothing.
`helpers` shows the worker's own agents at the last check. When a start waits for a seat, `others` can show who else was running. A check older than ten minutes gives no seat counts.

| Option | Meaning |
|---|---|
| `--dot <dot>`, `--state <state>` | Only these |
| `--turns` | Adds `operations`: the last 50 starts, tasks and answers of each worker. With `--worker` they are there anyway |
| `--include-retired` | Adds the 50 workers that ended last. With `--worker <id>` also an older one |

For an open room, without `--worker`, `available` tells how each connected Dot stands, as in `"dot1 ready"`: label and
[state](#several-dots), or an object if there is more to say. `dots` names each Dot that [does not
answer](lead-stuck.md#when-the-whole-dot-is-silent) or has just come back, with `since`, `nextTryAt` and `waiting`, how much waits for it.

## dot spawn

Starts workers. Without `--yes` it is a preview, and nothing starts.

| Option | Meaning |
|---|---|
| `--dot <dot>` | The Dot, or [several in order](#several-dots) |
| `--model <model>` | `gpt-6.2-astra` (default) or `gpt-6.2-sol`. `gpt-6.3-astra` cannot be started |
| `--effort <effort>` | `low`, `medium`, `high`, `xhigh`, `max` (default) or `ultra` |
| `--count <1..8>` | How many. They are called `<effort>-<n>`; a number can come back after its worker has ended |
| `--name <name>` | A name for one worker, such as `parser`, that no other open worker of the room has |
| `--pool <[model:]effort:count,...>` | A mix of up to eight instead, as in `max:1,gpt-6.2-sol:ultra:1,high:2` |
| `--brief-file <file>` or `--brief <text>` | The task. It starts at once and needs exactly one worker. Without a task each worker reports `READY` and is `idle` |
| `--purpose`, `--material`, `--needs` | The [scope](lead-cli.md#task-scope) of the task. Without a scope: `task_scope_required` |
| `--scope <line>` | The whole scope in your own words instead. Say in it also how far the worker may read and whether it may use Ilson's skills and MCP tools: what it leaves out is forbidden |
| `--tasks <file>` | Up to eight workers at once, each with a name and a task of its own: [several tasks from one file](#several-tasks-from-one-file) |
| `--output-file <file>` | [A result of a given shape](#a-result-of-a-given-shape) |
| `--no-recheck` | The first `DONE` of this task counts; [nobody looks again](dot-results.md#without-a-second-look) |
| `--yes` | Carries out the preview with exactly these arguments, under its request ID. Another `--request` gives `preview_required`, a Dot connected anew since then `binding_drift` |

The preview shows the room with its note, the Dot or all named ones with their states, the workers, `liveCount` (open workers of this Dot),
`request` and `next: "apply"`. `room` has `state` only if the room is not open, and `lead` only if it is not you.

## dot send

A next task for an idle worker, or something for one at work.

| Option | Meaning |
|---|---|
| `--brief-file <file>` | The text: UTF-8, at most 16 KiB |
| `--purpose`, `--material`, `--needs`, `--scope`, `--output-file`, `--no-recheck` | As in `dot spawn` |
| `--tasks <file>` | The next tasks of up to eight idle workers: [several tasks from one file](#several-tasks-from-one-file) |
| `--answer <messageId>` | Answers the open question of the worker, which goes on with its task |
| `--add` | Up to 4 KiB more for the task at work, without scope flags; the answer has `addedId`. Nothing wakes the worker. One at work gets the text with the reply to its next report, at the latest when it says it is done, before that counts. If it is done already, asks something or has stopped: `worker_not_at_work` |

## dot check

Asks the Dot once for the list of its agents and notes `runtimeStatus`, for one worker or the room. `completed` says that the turn in
ChatGPT has ended, not that the task is done. The check ends, repeats and withdraws nothing, and a check already on its way is shared.
ChatGPT may leave idle workers out of the list, so one that is missing is not gone.

## dot watch

Waits until a worker needs you or a Dot falls silent, and ends with the reasons in `events`. It looks once a minute and changes nothing.

| Option | Meaning |
|---|---|
| `--after <id>` | Only what is newer than this: at first the `task` of your start (of several the earliest), later the `after` of the last answer. Each thing is told once, and none is passed over. Without it you miss a result that is already there |
| `--worker <alias\|id>` | Only this worker, and whoever takes its work over. Without `--after` it is about its last task, also when that is over |
| `--only <reason,...>` | Only these reasons end it; `dot` stands for the three about a Dot. It also ends when nobody left goes on by itself |
| `--quiet <minutes>` | From when on silence counts (30) |
| `--for <minutes>` | How long to wait, up to 1440 (240) |

| `reason` | Meaning | Also has |
|---|---|---|
| `done` | The result is there | `resultId`, `text`; `keepsResult` and `result`, the earlier one, when a new worker changed nothing |
| `question`, `blocked` | It waits for an answer | `answerTo`, `text` |
| `not_started`, `ended` | The start failed, or the Dot refused a `dot send`; it is gone without a result | `why` |
| `uncertain` | It is not known whether it has the task | |
| `stopped` | Its turn ended without a `DONE` | `lastHeardAt`; `text`, its last report; `meaning`, what to do now; `neverStarted` if it had not opened the task; `stopReason`, the error from ChatGPT, if the Dot saw one |
| `quiet` | No word for `--quiet` minutes | `lastHeardAt` |
| `dot_silent`, `dot_unreachable`, `dot_back` | The Dot does not answer; does not get the signals; answers again (only with `--after`) | `waiting`, `since` or `backAt`; once for each Dot, without a worker |

- `text` is what the worker wrote. It is cut after 6,000 characters (`…`), and of more than three results only three bring theirs. `read`
  then has the commands that show all of it.
- `working` lists who is still at work, waits for a place or its Dot, or needs you as you were told before: `answerTo` for your answer,
  `attention: "uncertain"` for a `dot check`.
- `leftOut` names what `--only` or `--worker` leaves out, because `after` goes past it. With `gap`, mail after your `--after` has been
  archived since, and what ended in that time may be missing: see `dot list --include-retired`.
- Work that a new worker takes over is followed. Workers on parts of a Dot lead's task are left to that lead. Of a worker
  that you end yourself only a watch hears that was waiting for it.
- With nothing to read, answer or check, `next` is `retire` for one that has stopped, else `watch` while somebody is at work and `none`
  when nobody is. Ten minutes without a connection, or with a server that refuses requests for now (HTTP 429), are bridged. If the workers
  still cannot be read at the end, it ends with `outcome_unknown` or `server_busy`: run the same command again.

## dot retire

Madang revokes access immediately and asks the Dot to interrupt the worker and its running helpers. Check what is still running before reassigning the task. The request can fail, programs on the PC may continue and files already written remain.

| Option | Meaning |
|---|---|
| `--worker <alias\|id>` or `--all` | One worker, or all that you started in this room. The owner's stay |
| `--force` | With `--worker`: also one that is starting or at work. Its task is cut off. If it has moved on meanwhile: `worker_changed` |

## Several tasks from one file

`dot spawn --tasks <file>` starts up to eight workers, each with a task of its own. `dot send --tasks <file>` gives up to eight idle
workers their next one. The file is a JSON array in UTF-8:

```json
[
  { "name": "parser", "purpose": "Fix the crash on blank lines", "material": "demo/parser.mjs and its tests", "needs": "edit",
    "brief": "A blank line ends the parser with a TypeError. Find the cause, correct it and add a test." },
  { "name": "manual", "purpose": "Find options the manual leaves out", "material": "demo/cli.mjs and demo/docs", "needs": "read",
    "brief": "Compare the options in demo/cli.mjs with the manual. List what is missing or wrong, with file and line.", "effort": "high" }
]
```

- **Every task** has `name` (for `dot send` `worker`, an alias or ID), `purpose`, `material` and `needs` for its [scope](lead-cli.md#task-scope),
  and `brief`, the text itself. For `dot spawn` it may also have `model` and `effort`. Without them `--model` and `--effort` of the command count.
- **Of the options**, `--output-file` and `--no-recheck` hold for all tasks. Those about a single one, such as `--count`, `--pool`, `--wait`,
  `--add` and `--answer`, do not go with `--tasks`.
- **All are checked first.** If one is wrong, nothing is sent, and `hint` says which. `dot spawn` shows a preview here too, and `--yes`
  carries it out. `dot send` has none, so it first looks whether every worker is there and `idle`.
- **They go in order, and the first that fails ends it.** What was accepted stays. Once the first has gone out, `tasks` says how each stands:

| `status` | Meaning |
|---|---|
| `accepted` | Madang has it, and `task` is its number |
| `refused` | It was not carried out; `error` and `hint` say why |
| `unknown` | It may have been accepted, but no clear answer came back |
| `not_attempted` | It was not sent |

- **To go on**, repeat the command with the same tasks and the same `--request`, for `dot spawn` also with `--yes`. What was accepted is not
  sent again, and the rest follows. One number stands for these tasks in this order; any others give `request_conflict`. To change something,
  put what is left in a new file and leave out `--request`.
- **Without `--request`** a `dot send` gives the tasks out anew. Only when an earlier run was cut off before it could answer does the same
  command go on with that one, and `hint` says so if it may have sent something. If an answer may have been lost on its way to you, look with
  `dot list --job <job>` first.
- **`dot send` keeps to the workers it found first.** If one has ended since, its task does not go to another that got its name. This PC keeps a
  hash of the tasks for all this, their numbers, workers and states, and none of the text.
- **`watch`** is there as soon as one task was accepted: the `dot watch` command for all of them. Run it once, then go on with `after`.

## Several Dots

`--dot dot1,dot3` names up to nine Dots in the order you prefer. The worker goes to the first that is connected and
not silent. Until somebody takes it up, it moves on, with the same task, when that Dot falls silent or loses its connection; the Dot
before can no longer start it. If all are silent, it goes to the one that is back first.

- It never goes to a Dot you did not name. Once started, a worker stays with its Dot.
- States: `ready`, `silent` (no answer), `unreachable` (signals refused), `not_connected`. `choice` on the worker says which Dots were passed over and why.
- If none can take it, nothing starts: `no_dot_usable`, with the reasons in `dots`.

## A result of a given shape

`--output-file` names a JSON schema. The `DONE` then has to be one JSON object of that shape. Another one is not stored: the worker is told
the place and sends it again. A new worker that takes over keeps the shape, after its line `CHANGED`.

- The schema has `"type": "object"`, at most 2,048 bytes and 6 levels, and only `type`, `properties`, `required`, `items`, `enum`,
  `additionalProperties` and `description`. Otherwise nothing starts (`invalid_output`).
- Madang checks the shape, not the content.

## What the answers show

- **States:** `spawning`, `idle`, `busy`, `failed`, `retired`; `attention` is `question`, `blocked` or `uncertain`. A worker has one task at
  a time: a second gives `worker_busy`, also when the first came from the [Work Console](console.md#dot-workers-from-the-console).
- **A worker** has `alias`, `dot`, `state`, `task` and `requested`, such as `"gpt-6.2-astra max"`: what was asked for, not what was
  observed. The ID appears where the alias is not enough and on workers that ended or were taken over.
- **Signs** are there only when they apply: `quiet`, `stopped` with `neverStarted` and `stopReason` ([silent or ended](lead-stuck.md#a-quiet-worker)), `waitsForSeat`, `waitsForDot` (for a
  place, for its Dot), `rechecks`, `takenOverBy` ([a new worker](dot-results.md#the-new-worker)), `partOf` (it works for a Dot lead), `waitsForParts` (for
  the workers of that lead), `accessReused`, `declineReason`, `retireReason`. A missing one proves nothing: only the `DONE` of a worker for its
  current task completes it.
- **After a change** you get `request`, each worker with `task`, `outcome` and, if there is one, `resultId`, and `next` (`wait`: under way).
- **A refusal** has `ok: false`, `error` and often `hint`. Fields and states you do not know are shown, not hidden.

| Exit code | Meaning |
|---|---|
| 0 | Done, accepted, shown, or still under way (`next: "wait"`) |
| 1 | Refused, or the task waits for an answer (`next: "answer"`) |
| 2 | Wrong usage, or it no longer fits: `binding_drift`, `preview_required`, `request_conflict`, `worker_changed`, `invalid_tasks`, `invalid_output` |
| 4 | [Not known](lead-stuck.md#it-is-not-known-what-happened): the same `--request` again, or `dot check` |
