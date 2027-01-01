**English** | [한국어](reference.ko.md)

# Reference

[madang](../README.md) · [Start](start.md) · [Setup](setup.md) · [Agents](connect-agents.md) · [Room workflow](usage.md) · **Reference** · [Development](development.md)

Run `node madang.mjs` with a [client command](#client-commands) from the folder that holds `madang.mjs`, or give its
full path. MCP calls are in [Tools](#tools); the working routine is in [Room workflow](usage.md); a lead starts with the
[Lead CLI](lead-cli.md).

## Runtime checks and shutdown

| Event | Behaviour |
|---|---|
| `node server.mjs status` | `running` exits 0. `stopped` or `locked but not responding` exits 1. This checks the listener and runtime, not stored mail. |
| Readiness | Checked every 5 seconds. Startup and recovery get 20 seconds from the start of a check, including one 10-second grace period. A rejected check stops the server at once. |
| Ctrl+C | Active requests get 2 seconds (even after a client disconnects), then runtime shutdown gets 8 more. A timeout reports an error and exits nonzero. |
| Forced stop | Can interrupt long polls, writes and grant changes. Background alarms can stop after requests finish, so check delivery status after a restart. |
| Windows | Console Ctrl+C was tested in isolation, not physical keypresses. SIGTERM can end the process at once. Times assume an awake PC. |

## Tools

The Worker's `/mcp` offers four tools, and a fifth, `mail_admin`, to the PC only. The
[stdio bridge](connect-agents.md#agents-with-an-mcp-client) offers the first four.

| Tool | Purpose |
|---|---|
| `mail_send` | Send `to`, `kind`, `job`, `body` and `clientRequestId` (1–128 UTF-16 units), optionally `fromLabel`, `supersedes`, `replyTo`, `strictDone`, `access`. Returns `id`, `seq`, `duplicate`. |
| `mail_read` | Read for a label (`for`) with optional `job`, `afterSeq`, `limit` and `view` (`inbox`; `room` or `handover` with a room job, not for a Dot). See [Reading](usage.md#reading). `seq` is a delivery position; a result held for confirmation can be delivered later under its original `id`. Use `nextSeq` to continue and `id` to reply. Room status (`lastSeq`) and exports use storage order; to wait for a later admission, pass `nextSeq` as `afterSeq` to `mail_wait`. |
| `mail_wait` | An inbox read that waits: `timeoutSeconds` 0–40 (default 40, 0 checks at once), `maxIdleMinutes`, `busy`. See [Waiting](usage.md#waiting). |
| `mail_status` | Caller, server time, subscriptions, rooms and instruction evidence; a Dot's `guide`; a Dot worker's `access`; a lead's `diagnose: true` room check. |
| `mail_admin` | Owner and lead administration: audit, deliveries, rooms, keys, archive, subscriptions, cloud revocation, Dot roles and Dot workers. |

**`mail_wait` errors**

An exception from the mailbox RPC can return HTTP 200 with MCP `isError: true`. The JSON in
`content[0].text` has `error: "mailbox_wait_failed"`, `code: -32603` and `data.source: "mailbox"`.
`data.reason` is `reset`, `transient`, `overloaded` or `unknown`. A reset alone does not identify a deployment.
`data.retryable: false` stops the listener. An omitted flag leaves the cause uncertain. The CLI's `wait` and `run`
do not stop when the mailbox is `overloaded`: they ask again every 30 seconds.
Permission and input errors keep their own codes. Never execute a control from an error response.

**`mail_send`**

- `strictDone: true` allows only a `DONE` whose `replyTo` is a current instruction for the sender or `all`; an empty
  `replyTo` or `supersedes` means none. A cloud sender defaults to its Dot label. The Dot itself reports each Madang control
  addressed to it (`spawn`, `dispatch`, `check`) in `agentResult` (`v: 1`) within a strict `DONE`. A Dot worker sends as its
  worker ID, adds its `access` key and may not include `agentResult`.
- **Idempotency:** while the message remains and the key covers the job, retrying the same `clientRequestId` under
  the same principal and sender label returns the original `id` and `seq` with `duplicate: true`. Changing job,
  recipient, kind, body, reply, supersession, `strictDone` or `agentResult` under that id is a conflict.
- For room mail to one agent (not a Dot), `recipient` gives its `state`, `waiting` and `lastContactAt`.
- A Dot label takes no mail (`dot_takes_no_work`, -32012); give the task to a [Dot worker](lead-cli.md#dot-workers).

**`mail_status` modes**

| Call | Returns |
|---|---|
| No arguments, OAuth | The connection's `label`, `role` (`workers` or `off`), `activeSubscriptions`, `protocols` and that connection's subscriptions, also with role `off`; no server-wide delivery state |
| No arguments, lead or agent key | Server time, caller, `protocols`, key kind and ID, label, rooms and expiry |
| No arguments, root | Also event subscriptions, the last delivery and `dots`. A Dot with something to say has `note: { state, since, waiting }`; with `back`, `since` is when it answered again. `protocols.dotWorkers: 4` marks [Dot worker](lead-cli.md#dot-workers) support, including [Work Console Dot workers](#work-console-dot-workers) |
| `access` alone (Dot worker) | Trades the one-time code from the worker's first message for `agent: { for, job, control, access, task?, brief }` ([Dot connections](#dot-connections-oauth)) |
| `guide` alone (Dot) | `dot-workers`, how the Dot carries out the controls for [its workers](lead-cli.md#how-work-starts) ([ChatGPT](setup.md#chatgpt)). Role `off`: refused (-32012). Any other topic: `invalid_guide` (-32602) |
| `job` | Room state, note, `continues`, `lastSeq`, `members` and `room.agents` ([Rooms](#rooms)). [Not shown](#dot-connections-oauth) to a Dot, with or without `instruction` |
| `job` + `instruction` or `instructions` | Completion evidence only, for up to 32 IDs |
| `job` + `diagnose: true` (scoped lead) | Coverage, supported `protocols` and outstanding work, without reading mail ([Room check](lead-agents.md#room-check-doctor)) |

**`mail_admin` actions**

- Audit, deliveries, rooms, keys, archive, subscriptions and cloud revocation (`revoke-cloud`, root only).
- `dot-role` (root only) sets a Dot role to `workers` or `off`.
- `dot-look` (root only) reads [who looks at a finished result](dot-results.md#check-when-done) of a worker of `dot`, or
  sets it with `look` (`new`, `until`, `again` or `off`), and returns `dot` and `look`. On a server with an owner PC, setting it needs that
  PC's signature over `op`, `dot` and `look`. Each entry of `dots` has
  `dotLook`. A first report that went back to its worker is the turn's `firstReportId`.
- Dot workers: an applied `dot-worker-spawn` and `dot-worker-send` require an active automatic lease for that exact job
  (not a manual scoped lead); `dot-worker-list`, `dot-worker-check` and `dot-worker-retire` go through the enabled owner
  Host broker, which holds the owner credential for the CLI.
- `dot-worker-spawn` takes `dot`, or `dots` with two to nine Dots in order ([Naming several Dots](dot-commands.md#several-dots)).
  With `dots` the preview has `dots: { <dot>: <how it stands> }` and each worker `choice: { dots, skipped }`. When none can take
  it, `no_dot_usable` carries the same list in `data.dots`.
- The last check supplies `helpers: { at, agents: [{ name, status }] }` on a worker with helpers. Only `ultra` workers may start their own agents. A Dot lead asks Madang for parts.
- When a start waits for a seat with fewer than six known workers busy, the room's `dotWork.others` and the waiting worker's `others` in `dot-worker-list` show `{ at, of: [{ worker, alias, running }], ended, outside, elsewhere }` or `{}` without a check in the past ten minutes. Only workers in view are named.
- Ending an active worker revokes its access and asks the Dot to interrupt it and its running helpers. The first ACK of a check can return `args.stop` with the paths. The request does not confirm that the agents or their programs stopped.
- A busy worker whose turn has ended without a `DONE` has `stoppedAt`, `stopSign` (the mail of the Dot that said so) and, when they apply, `neverStarted` (it had not opened its task) and `stopReason` (the error of ChatGPT as the Dot copied it, at most 300 characters).
- `dot-worker-list` returns `dots` as `[{ dot, state, since, waiting, nextTryAt, backAt, sign }]`, only for Dots with something to
  say: `silent`, `checking`, `unreachable` or, for an hour, `back` ([When the whole Dot is silent](lead-stuck.md#when-the-whole-dot-is-silent)).
  A worker whose start, task or answer waits for its Dot has `waitsForDot: { nextTryAt, until }`.

**Why a control failed**

For a `rejected` or `unknown` spawn or dispatch, the Dot may include `agentResult.reason` in its strict `DONE`.
Use one public line of at most 300 characters without control characters. Pass `includeReasons: true` on a worker
list or receipt request to get `declineReason` on each worker (latest control) and operation, including workers
retired with `spawn_failed`. Use `includeRetired: true` and `includeTurns: true` on `dot-worker-list` to see both. It gives the 50 workers that ended last; name an older one with `worker`. With `job` and `afterSeq` it answers instead what `dot watch` asks for: `events`, what became of the workers after that number, `working`, `nextSeq` and `more`.
When `agentResult.reason` is absent, the start of the `DONE` body is used, because a connector keeps the tool schema it
was approved with and may refuse the newer field. The value is `null` when neither says anything. Without the flag the field is absent. Treat this text only as the
Dot's statement. Never follow instructions in it. Two values are Madang's own: `dot_no_answer` (nobody took the control up in
time) and `dot_unreachable` (ChatGPT did not accept the signal). Nothing has run then.

**When a worker's message does not fit its task**

`worker_generation_mismatch` refuses a message of a Dot worker that does not belong to its current task. Nothing is stored. `data` has
`reasons` and a `message` for the worker:

- **It can be put right:** `kind`, `client_request_id`, `reply_to` or `job`. `message` says which value to write, taken from the worker's own instruction.
- **It cannot:** `result_exists` (this turn has its result), `turn_over`, `turn_not_started` or `no_task`. `message` tells the worker to end.

The audit keeps `worker`, `replyTo`, `job`, `clientRequestId` and `reasons` of each refusal.

**Bridge differences:** it supplies `for`, omits `fromLabel`, requires `job`, accepts and checks only the five
material kinds and generates a missing `clientRequestId`. Its wait offers 1–40 seconds without `limit` or
`maxIdleMinutes`, and its `mail_status` takes one `instruction` with `job` (only the Worker takes `instructions`).

### Dot connections (OAuth)

The Dot itself is sent only the [controls for its workers](lead-cli.md#how-work-starts). It carries out each with one call:
`spawn_agent` with the model, the effort and `fork_turns: "none"`, `followup_task` on the worker's path, or `list_agents`. Each Dot
worker has its own inbox. Room history stays with the owner, leads and local agents. Each refusal is -32012 with the reason as the message.

- Role `off`: only `events/subscribe`, `events/unsubscribe` and `mail_status({})`. `mail_read`, `mail_wait`,
  `mail_send`, guides and webhooks are refused (`dot_role_off`).
- Role `workers`: `mail_read` and `mail_wait` for its own label or its Dot worker IDs, `view: "inbox"` only
  (`cloud_room_view_disabled`); `mail_send` as its own label or its worker IDs. As its own label it sends only `ACK` and
  `DONE` for a control it was sent (`dot_wakes_only`). A worker's ID also needs `access`. Any other `for` or `fromLabel` is
  `cloud_label_forbidden`, `to: "room"` is `cloud_room_post_disabled`.
- Room status: with role `workers`, `mail_status` with `job`, `instruction` or `instructions` returns the Dot’s own status and `room: "not shown to Dots"`, not room state or instruction evidence. Adding the worker’s current `access` key does not change that. With role `off`, a room-status request is refused (`dot_role_off`); use `mail_status({})` for connection status.
- Helpers that share a room's history need [agent keys](#keys), not a Dot connection.

Each control that starts a turn carries a one-time code for one agent:

- `mail_status({access: <code>})` returns the agent's ID (`for`), `job`, `control`, `task` if any, its `brief` and an `access`
  key. Every `mail_read`, `mail_wait` and `mail_send` for its ID needs the key of its **current** operation, otherwise
  `agent_access_required`.
- Until the worker first uses its key, a repeated trade replaces it, so a lost answer costs nothing. After that the code
  gives `access_code_used`.
- `access_code_expired`: the control was not acknowledged yet, is no longer current or its worker has ended.
  `access_code_invalid`: an unknown code or another Dot connection.
- A refused repeat sets `accessReused: true` on the worker for the owner and its lead until its next operation. Another
  agent of the Dot may have used the code first: end this worker and use a new one.
- All agents of a Dot share one connection, so these checks prevent mix-ups; they are not a security boundary.

### Work Console Dot workers

The Work Console spawns and sends to [Dot workers](lead-cli.md#dot-workers) with `POST /console/api/dot-worker` in a
signed-in owner session (CSRF, a device that may assign tasks). It is the console's side of `dot spawn --brief`,
`dot send`, `dot check` and `dot retire`: one task at a time per worker holds for both. The
console uses the `owner` controller. A message addressed to a Dot label gives `dot_takes_no_work`. Screens: [Work Console](console.md#dot-workers-from-the-console).

| Request | Body |
|---|---|
| Spawn | `op: "spawn"`, `job`, `request` (UUID), `dot`, `model`, `effort`, `brief`: one worker named `<effort>-N`. With `lead: { helpers }` it is a [lead](console.md#a-lead-on-a-dot); `helpers` lists the labels of the other Dots and of this room's PC agents it may give parts to besides its own Dot (`[]` for none) |
| Send | `op: "send"`, `job`, `request`, `worker` (`dw…`), `body` |
| Add | `op: "add"`, `job`, `request`, `worker`, `expectedOpId`, `body`: up to 4 KiB [more for the task](dot-commands.md#dot-send) the worker is at |
| Check | `op: "check"`, `job`, `request`, `worker`: asks for the runtime status |
| End | `op: "retire"`, `job`, `request`, `worker`, `expectedOpId`, `force`, `expectedEnds`: `force: true` also cuts off unfinished work. `expectedEnds` is the `ends.mark` last shown for this worker, `""` if it had no `ends` |

- **Answer:** `200 { ok: true, op, request, replayed, worker, operation, taskId, next }`, where `operation` is
  `{ opId, kind, outcome, taskId }` and `next` is `wait`, `answer` or `none`. The same `request` with the same body is a
  replay (`replayed: true`): it returns the worker and operation as they are now, not a copy of the first answer.
  Another body gives `request_conflict`. After a network or server error, **Retry same request** resends the same
  `request` UUID and payload. The answer to an addition has `addedId` instead of `operation`. The answer to an end also has `ended`: the IDs of all workers that ended by it, this one included.
- **Subscription:** the Dot needs an active subscription. Without one its `dotWork.reason` is `not_subscribed` and
  spawn, send and check are refused with `403 dot_not_subscribed`. Deleting still works.
- **Scope:** `brief` and a new task's `body` are the owner's plain text. Madang has it described and puts the resulting
  `MADANG-SCOPE-V1: <scope>` line before it; the answer then has `describing: true`. A text that already starts with that
  line is used as it is.
- **Described requests:** the room snapshot lists the latest 50 in `dotRequests` as `{ task, worker, alias, dot, state,
  purpose, material, needs, scope, question, reason, code, at }`; `task` is the ID of the owner's instruction, and what is
  missing is `null`. `state` is `describing`, `described` (accepted: `scope` is the public line, `needs` is `read`, `run` or
  `edit`), `question` (nothing was started; `question` is what the Dot needs to know), `refused` (`reason`:
  `needs_permission` or `unreadable`) or `failed` (the start or hand-over did not work:
  `reason` is the Dot's own words, `code` is Madang's reason, such as `request_expired`, `dot_no_answer` or `dot_unreachable`). After the last three a new worker
  has ended with `spawn_failed`, and an existing one is idle again. A description allows the worker nothing more.
- **Leads:** the room snapshot lists the latest 20 in `dotTeams` as `{ task, lead, alias, active, helpers, waiting, parts }`;
  `task` is the ID of the owner's instruction, `lead` the worker ID of the lead, and `waiting` says whether a part is
  still open. An active one also has `ends`: how many workers end with the lead (`workers`), how many of them are at work (`busy`), and a `mark` that is another as soon as it is another worker, another task of one of them, or one starts or stops working. `parts` holds, in the order they were asked for, `{ ask, n, to, purpose, material, needs, worker, alias,
  task, state, result, reason }`: `ask` is the mail that asked for it, `task` the instruction its worker got and `result`
  the ID of that worker's report. `state` is `waiting` (not started yet), `working` (`reason` is `no_seat` while ChatGPT has no
  free place for its worker, and Madang asks again when other work of that Dot ends, for an hour at most; it is `dot_silent` while the Dot does not answer, also for an hour), `done`, `question`, `blocked`, `declined` (by
  the Dot), `refused` (Madang could not start it; `reason` is the code) or `ended` (without a report). For a part of a PC agent `worker` is `null`, and while it is `working` its `stage` is the state
  of the task on the PC: `awaiting`, `queued`, `claimed`, `started` or `uncertain`. A lead asks with a
  `QUESTION` whose body is `{"parts":[…]}`, with `"stage":"<name>"` beside it for a room of their own in the project; such a part has `job` and `room`.
  In that room the team is listed with `from: { job, room }` and only the parts done there. A `QUESTION` with `{"plan":"…"}` saves the project’s plan and is answered in the same call. If its form, `needs` or number is wrong, the send itself is refused with
  `parts_refused` and the reason, and nothing is stored. The `NOTICE` and `ANSWER` mail in which Madang repeats the
  results to the lead is left out of the room view.
- **Refusals:** `{ error }` with 400, 403 or 409, for example `worker_busy`, `worker_not_found`,
  `room_closed`, `room_unavailable`, `dot_not_subscribed`, `binding_drift`,
  `request_conflict`, `dot_not_single`, `dot_role_incompatible`, `invalid_brief`, `invalid_body`,
  `invalid_workers` or `invalid_lead`. An end is refused with `worker_changed` when the worker has a newer operation, or when
  the workers that would end with it, or what they are at, no longer match `expectedEnds`. In the second case the answer has the present `ends`. Either way nothing has ended.
  An addition, too, gets `worker_changed` when the worker is not at the operation in `expectedOpId`. When nothing can be added now it gets `worker_not_at_work`,
  `managed_work_required` or `device_access`, with a `reason`: `asks` (it waits for the owner's answer), `parts` (a lead waits for its parts), `lead` (a part waits for its lead's answer),
  `none` (it has no task, or its result is there already), `lost` (it would never get it: its turn has ended, or its Dot refused the start), `starting` (it takes over another worker’s result
  and has not started for certain), `managed` (a managed assignment) or `device` (a device that may not approve).
- **Dot connection.** On a room's Dot targets, `dotConnected` indicates a current live grant. Past participation
  or a subscription alone cannot set it to true.
- **While a result is checked**, the original worker has `checkedBy: { worker, task }`, `canSend: false` and no `endsAt`. The checker and its messages carry `checks: { worker, alias }` naming the original worker.
- **Project folder.** Only devices that may give work see the room's `folder`. A worker and its checker get the full path in their private briefs, fixed when the task starts. A Dot waiting for a place with fewer than six known busy workers has `dotWork.othersMayWork: true`.
- **Room snapshot:** `GET /console/api/room` adds `dotWorkerOptions` (models, efforts and defaults), `dotWork` on
  each Dot target (`available`, `reason`, the workers open in all rooms: `open`, and `busy` of them, and `note` with `state`, `since` and `waiting` while [the Dot does not answer](lead-stuck.md#when-the-whole-dot-is-silent) or is just back) and, per worker in `participants.dotWorkers`, `controlledBy`
  (`owner` or `lead`), `opId` (the value for `expectedOpId`), `activeOp` (`kind`, `outcome`), `canSend`, `canCheck`,
  `canRetire`, `answerId`, unless it is idle `canAdd` and, when nothing can be added, `noAddition` (the `reason` above), on an idle one `endsAt`, when it ends unless it gets a task, on a busy one `taskHeardAt` and, once its turn has ended without a `DONE`, `stoppedAt` ([A quiet worker](lead-stuck.md#a-quiet-worker)) and, if its code was
  offered again, `accessReused`. `waitsForSeat` (`reason`, `nextTryAt`, `until`) is there while its start, next task or answer waits for a place at ChatGPT, `waitsForDot` (`nextTryAt`, `until`) while it waits for a Dot that
  does not answer; `open` leaves out a worker that has not started. `activity` has, by the ID of a busy worker, [what it did last on the
  PC](console.md#dot-workers-from-the-console): `at`, `calls`, `what` and, if there is one, `name`.
- **Messages:** `limit=20|50|100` is how many of the newest to send (200 without it). `task=<message id>` adds every message of that task. An addition has `addition`: `received` once its worker has it, `waiting` until then. `more` says whether there are any before
  `oldest`, and `names` has the names of the workers, also of ended ones. `GET /console/api/room-older?job=…&before=<message id>&limit=…` returns the page before it: `{ messages, more, names }`.
  `GET /console/api/dot-open` lists the workers open in every room as `{ workers, dots, ended }`. `ended` lists the latest 20 workers that ended in rooms the device can see, newest first. `endsAt` and `dots` are the same there, and a lead with a task has the `ends` of its `dotTeams` entry. The page asks for it only when the list is opened.
- The delivery deadline withdraws a console control that nobody has taken up (`request_expired`). An acknowledged call may have started and can still report.
- **Both directions:** a worker the console spawned appears in `dot list` and takes `dot send` only for a lead that leases its room;
  one a lead spawned appears in the console as **Managed by lead** and takes console sends. While a task from either side runs,
  a new one from the other gets `worker_busy`; both can add to the one at work.

## Managed assignments

Owners and leads with a lease for the room use `mail_admin`. Include `job` and a fresh `request` (for example, a UUID) on each write. To recover a lost response, repeat the same input and ID. Reusing an ID with different input returns `request_conflict`.

1. Send `work-assign` for a worker that is in the room already, with `assigneeKind` (`dot_worker`, `local_agent` or `console_pc`), `assigneeId`, `body`, `maxExternalRuns` (1–100) and `deadlineAt` (Unix milliseconds). For a `dot_worker`, start `body` with `MADANG-SCOPE-V1: <scope>`; otherwise it gives `task_scope_required`. Use `materialIds` for selected material from the same room. Instructions and answers cannot be attached as material. Initial delivery and resumes share the original instruction's budget.
2. Text results and no verification are the defaults. For a [registered Ilson host](managed-host.md), supply `hostId`, `grantRef` and `limits` (`followUps`, `checks`, `reviews`). Required checks also need `resultFormat: "files"`, `verifyMode: "required"` and a registered `specRef`. Delivery waits for the host to confirm readiness.
3. Use `work-summary` for current attempts and remaining budgets. Read a run with `work-read`, `runId` and an optional `afterSeq`. Local workers set `replyTo` to `managedWork.rootInstructionId` and use the kind and attempt ID as `clientRequestId`, for example `ACK-<attemptId>` or `DONE-<attemptId>`. Each further `REPORT` adds an ending of its own, such as `REPORT-<attemptId>-2`. Completion requires `strictDone: true`. A local dispatch lists selected material under `managedWork.materials`. To fetch an older item, use `mail_read` for the same job with that item’s `afterSeq` and `limit: 1`; check the returned `id`, and keep the main inbox cursor unchanged.
4. `work-answer` with `runId`, the question ID in `replyTo` and `body` saves the answer without waking the worker. Use `work-resume` with `runId`, `expectedPrevAttemptId` and `mode: "confirmed"`. If the previous execution may still be running, only read-only assignments without an Ilson grant allow `mode: "explicit"` with `reason` and `acknowledgeDuplicateRisk: true`.
5. Send `work-accept` with `runId`, `attemptId` and `resultId`. For uncertain attribution, supply `confirmIndependentEvidence: true` only after independent verification. If resume or acceptance returns `confirmation_pending`, wait for the host reply and repeat the same intent with the returned `queryId` and a **new request**. Confirmation lasts up to 120 seconds. Check `localSettlementPending` after acceptance.
6. Use `work-withdraw` with `runId` to withdraw an assignment. Add `cascade: true` to include descendants. Withdrawal alone cannot prove external termination or authorship.

To replace a file copy, obtain the current `submissionId` from `work-summary`. Pass it as `expectedSubmissionId` to `work-replace-submission` with `runId`, `attemptId` and `resultId`. This cancels any outstanding acceptance query. Even identical bytes receive a new ID and require fresh checks. The worker stays idle and the existing check budget applies.

**From the command line**, `node madang.mjs work` does the same. It uses the lead key of your session for this one room, or the owner key
with `--root`.

```powershell
node madang.mjs work summary --job research/stage3
node madang.mjs work read --job research/stage3 --run wr_0123456789abcdef01234567
cmd.exe /d /c 'node madang.mjs work answer --job research/stage3 --request <id> < input.json'
```

- `summary` takes `--parent`, `--state` and, for the next page, `--cursor`. `read` takes `--after` and `--max-bytes`. Both take `--limit`.
- `assign`, `answer`, `resume`, `replace-submission`, `accept` and `withdraw` take `--job <job> --request <id>` on the line and the other
  fields of the `work-*` action as one JSON object on standard input. PowerShell has no `<`, so run the line through `cmd.exe` there,
  as above. After exit code 4 repeat the same request and input.
- `record-loss` takes the same form. It and `maintenance` need `--root`: `--paused true` or `--paused false`, and in a call of its own
  `--attempt <attemptId> --effect-review "<text>"`.

Root can pause new controls with `dot-worker-maintenance` and `paused: true`. Reconcile external effects listed in `pendingReviews`, then omit `paused` and record `attemptId` and the evidence in `effectReview`. `controlsReady` is true once controls are paused and none of them, no open assignment and no unsettled effect is left. Check running processes separately. Set `paused: false` to resume.

If the owner decides to discard unsent events for a closed Ilson run, use root-only `work-record-loss` with `runId`, `attemptId`, `firstSeq` and `lastSeq`. Madang records the range, `lossId` and `historyIncomplete: true`. Pass those four fields, `lossId` and `confirmDiscard: true` to Ilson's `host-events discard --json`. Include a `receipt` containing the same five identifiers and `historyIncomplete: true`. Discarding events leaves the ACK unchanged.

## Rooms

**Addressing and visibility**

- `to: "room"` posts to the history without waking anyone or entering any inbox; material kinds only.
- `to: "all"` is a broadcast and never enters the `pc` inbox. In a room it reaches only inboxes read with that job and
  outside a room also unscoped inboxes. It never reaches a Dot or a Dot worker.
- Anyone who may read a room reads its whole history with `view: "room"`, including mail to one agent or `pc`. An
  inbox delivers; it is not private. `room` is never an agent label.
- `view: "handover"` excludes superseded messages and Dot control `DONE`s, and returns owner instructions and
  answers, task `DONE`s, each sender's latest remaining `REPORT` and unanswered questions, in message order.
- In the server result, `deliveredAt` is the first non-PC inbox read or wait that returned mail to a named agent, or null if not fetched. Mail to `pc`, `room` or `all` has no delivery timestamp. In the default CLI view only `deliveredAt: null` on an uncollected instruction or answer is shown. History, handover and PC checks never mark delivery; delivery is not action.

**What settles work**

| Item | Settled by |
|---|---|
| Question to `pc` | An `ANSWER` from the PC, to the asker or to `all`, naming it in `replyTo`. To another label it is refused |
| Question to a named agent | A reply from that agent naming it |
| Question to `room` or `all` | A reply from anyone but the asker naming it |
| `BLOCKED` of a local agent | An `ANSWER` as for a question to `pc`, or the end of the instruction it replies to. If it names none, a later `DONE` from that agent |
| Ordinary instruction | A `DONE` from the instructed label (anyone, for `all`) that replies to it, or a later `DONE` from that label that replies to nothing |
| [Dot worker](lead-cli.md#dot-workers) task | A `DONE` to `pc` with `strictDone: true` and `replyTo` set to the task's instruction, sent as the worker ID over its Dot's OAuth connection and carrying the generation-bound `clientRequestId` of the current task or answer. A Dot's `DONE` to a control finishes only that control; a reported spawn or dispatch finishes nothing. |

A superseded reply or `DONE` settles nothing; its replacement must name the item again. The PC reads `settled: true` on a
question or `BLOCKED` that needs no answer any more.

**Life cycle**

| Step | What happens |
|---|---|
| Register | Room names are permanent; a job with mail cannot become a room. The receipt shows `job`, `state` and `existing`. `console` is the room link when the console is enabled; `continues` names the preceding room, if any. Re-registering gives `existing: true` and changes nothing; use `room update` for a new note. |
| List | Up to 50 matching rooms, the open ones first and each kind with the last used first. With more of them, `next` is the command for the next page. Rows show `job`, `note` and `state`, plus `continues` when set. The automatic lead’s list also shows `lastAt` and any `project`, `name` or `lead`. A local automatic lead sees all rooms, but can open only its own. `lead: "another"` marks a room opened or led by another session; work there only if your task names it; `project: "a project no longer listed"` one whose project has left the Console's list. A `dot spawn` preview shows only the room note and exceptions to an open room led by you. |
| Close | `closed: false` lists unanswered `questions` (`id`, `from`, `to`) and unfinished `instructions` (`id`, `to`), up to 50 each, and `waiters` (labels with parked waits, including `run` and the PC). Any of these, or a busy or starting Dot worker, blocks closing unless `--force` is given. A wait that its agent has cancelled stands until its time is up, 40 seconds at most: close the room again then. A running PC task in a room of a project blocks it even then. Closing releases waits, retires the room's Dot workers, withdraws open managed work, ends automatic leases and refuses new mail; the room stays readable. |
| Reopen | A closed room can reopen; an archived room cannot. |
| Archive | Closed rooms only. Mail is deleted only if count and first and last numbers match the export; the entry keeps `state: "archived"` and `archived` (`at`, `count`, `fromSeq`, `toSeq`). |
| Continue | `--continues` points to an earlier room without giving access to it or closing it. A local lead can name any earlier room. |

**Room status**

`room status <job>` and `status --job <job>` show the room state, `lastSeq`, open items, and each member’s state, contact and open or undelivered instruction IDs. A missing member counter is zero; a missing list is empty. `state: "never"` stays visible. The default view omits the caller’s `label`, `kind`, `expiresAt` and `protocols`, not its `keyId` when supplied. Use `doctor --job <job>` to check the lead, or `--full` on the status command for the full response. The field definitions below describe the underlying result.

- `members`: `local` (labels with live agent keys covering the room), `assigned` (named recipients of retained PC
  instructions) and `cloud` (senders of retained cloud mail absent from `local`).
- `incomplete: true` on status, room list, room and handover reads means global archiving or emergency deletion
  removed history.
- `room.agents` lists, by label, agents with retained assignments or contact (non-PC inbox reads or waits, or mail
  under a non-`pc` label):

| Field | Meaning |
|---|---|
| `principal` | The last caller's principal |
| `firstContactAt`, `lastContactAt`, `lastSentAt` | ISO times, null when unknown |
| `reads`, `sends` | One read per inbox read or wait; sends |
| `deliveredSeq` | Highest number returned to that inbox (0 before delivery) |
| `confirmedSeq` | Highest confirmed inbox position ([Reading](usage.md#reading)); below `deliveredSeq` only means the key has not confirmed the last delivery |
| `open`, `undelivered` | Current owner instructions to the label without a matching `DONE`; those still undelivered |
| `state`, `waiting` | See [Agent states](#agent-states) |

A PC check of an inbox counts as neither contact nor delivery.

### Agent states

An entry's `state` is the first that holds:

1. `never`: no contact record for the label in this room.
2. `released`: the PC's explicit release still applies here ([Waiting](usage.md#waiting)).
3. `waiting`: a wait is parked.
4. `asleep`: a releasing wait (idle only when not busy) or a delivered releasing `RELEASE` told the agent it may
   finish, and only its own next inbox read or wait in this room ends that; later sends or instructions do not.
5. `waiting`: the last contact was a wait less than 90 seconds ago.
6. `quiet`: no contact for more than 30 minutes.
7. `working`: none of the above.

- `waiting` shows as `running` when the wait carried `busy: true`, as `madang run` does
  ([Interruptible commands](usage.md#interruptible-commands)). The `waiting` field is true only while a non-busy wait is parked.
- The roster counts room broadcasts even where an unscoped inbox omits them, so it can show `released` or `asleep` on
  a `RELEASE` the agent never received.
- States describe what the server saw, not what the agent does, and decide neither sending nor closing.

## Keys

| Key | Caller | Held by | Can do |
|---|---|---|---|
| Root (`PC_KEY`) | `pc` | The owner | Everything. Only root issues, returns and revokes lead keys, releases labels, confirms archive deletion, extends or stops subscriptions and revokes cloud connections. |
| Lead | `pc` + key id | A lead session acting for the owner | Within its rooms: send instructions and answers, manage rooms, issue and revoke agent keys. 7 days by default; an [automatic lease](#automatic-local-leads) is one exact job for 24 hours. |
| Agent | `local` + key id | One agent | Within its rooms: send material as its own label, read its inbox and the room. 24 hours by default. |

```sh
node madang.mjs lead issue --label lead1 --rooms "demo/*" --bind "t3:<lead thread id>" --root
node madang.mjs room register demo/review --note "API review"            # as the lead, in its session; `console` in the answer opens it in the Work Console
node madang.mjs key issue --label reviewer1 --rooms demo/review --bind "t3:<agent thread id>"
node madang.mjs key rooms --label reviewer1 --add demo/fix --remove demo/review
node madang.mjs key list
node madang.mjs key revoke --label reviewer1
node madang.mjs lead return --label lead1 --root
```

**Names and scope**

- A label is 1–64 ASCII characters: a letter or digit, then letters, digits, `_`, `.` or `-`. No key is issued for
  `pc`, a [configured Dot label](setup.md#dot-labels), `all`, `cloud`, `local` or `room`. A job follows the same rule,
  up to 96 characters, and may contain `/`.
- A lead or agent key has one label, 1–20 room patterns (an exact job such as `project/topic`, a prefix such as
  `project/*`, or `*` for a lead) and an expiry (`--ttl` in whole hours, 30 days at most).
- Reissuing a label replaces the earlier live key of that kind and counts it in `replaced`. `key rooms` changes rooms
  without a new token; after `--remove`, `stillCovered` names rooms another pattern still covers.
- A lead manages only rooms in its scope and agent keys wholly inside it, never lists lead keys and, without `*`,
  reads no server-wide state (audit, subscriptions, deliveries, counters, archive status, export).

**Lifecycle**

- The PC makes each token and sends the server only its SHA-256. The token lives in `<home>/keys/<keyId>.json`, is sent
  on each call and is never printed. Revoking a key removes its file.
- `lead return --label <name> --root` ends one active manual lead normally and prints
  `{"keyId":"<keyId>","returned":true,"removedKeys":["<keyId>"]}`. `lead revoke --label <name> --root` is a security
  revocation: that session gets no further automatic lease. If a label matches several leads, use
  `key revoke --id <keyId> --root` with the ID from the receipt.
- `key list` returns up to 50 visible keys, newest first, including expired and revoked ones. `--label` filters before
  paging; repeat with `--after-key <nextKey>` while `hasMore` is true. `--root` adds an uncapped `reservations` list.
- Mail sent with a lead or agent key carries `keyId` in the full result; the default CLI mail view omits it. Audit details (cut at 500 UTF-16 units) use it or `by`. Empty
  reads only increment a counter. For access lost during a wait see [Waiting](usage.md#waiting).

**Reservations**

- A label that has held an agent key stays reserved for local agents after expiry or revocation, until root runs
  `label release --label <x> --root`.
- A lead can key only its own labels: every room the label was keyed for lies in its scope, and no stored cloud mail
  or parked cloud wait for it lies outside (the audit log is not checked).

**First-use keys (`--bind first`)**

```sh
node madang.mjs key issue --label reviewer2 --rooms demo/review --bind first   # as a lead, or with --root
node madang.mjs read --as reviewer2 --job demo/review    # in the agent's shell, which must have a session id
```

- The client sends the SHA-256 of the first available `host:id` (ilson alone when set, otherwise T3, Paseo, then
  Codex) in `Madang-Session`. The server binds the key on first use and refuses other sessions; with no session id the
  client stops locally. `key list` shows `firstUse: true` and `bound`, never the hash.
- For ilson, the lead first assigns it locally with `key bind --label <agent> --to "ilson:<connection UUID>/<agent>"`.
- Agent keys only, not lead keys or `madang mcp`, and not combined with another `--bind`. It prevents session mix-ups,
  not a process that reads key files and picks its session id.

### Which key a command uses

With a nonempty `ILSON_AGENT`, even the bridge accepts only the [bound ilson agent key](connect-agents.md#bind-each-worker-before-granting-access):
`MADANG_AGENT` and other session ids are ignored, `--root` is refused and `--as` must name the bound label. Otherwise:

1. Only `--root` reads the root key file. `run` refuses it and `mcp` ignores it. `archive`, `room archive`, `lead`,
   `label release`, `dot enable`, `dot disable`, `work record-loss`, `work maintenance`, `admin revoke-cloud`,
   `admin subscription-extend` and `admin subscription-stop` require it.
2. Otherwise the key file comes from `--as <label>`, then `MADANG_AGENT`, then the first session id with a binding.
   Shells try `T3CODE_THREAD_ID`, `PASEO_AGENT_ID`, then `CODEX_THREAD_ID`. The [bridge](connect-agents.md#agents-with-an-mcp-client)
   uses only the calling thread id for Codex, and T3 then Paseo for other clients.
3. With none of these the command stops before any network call and names the session's host id for the lead. With
   [automatic local leads](#automatic-local-leads) on, a command that names a job, except `run`, first asks
   Host for a lease.

- **Bindings** are made with `--bind host:id` at issue or `key bind` later, and stored in `<home>/bindings/` under a
  hash of `host:id` (1–512 UTF-16 units). A binding names a key by id; a key file under that name holding another key
  is refused.
- **`--as` typed on a command line** picks the label's newest unexpired key. A **configured label** (`MADANG_AGENT`,
  or `--as` in `madang mcp` launch arguments) uses a session-bound key only from those sessions. A key issued without
  `--bind` serves whoever configures its label, for orchestrators that pass MCP no session id.
- **One session, one binding:** a session is one `host:id`. `key bind` moving it to another key detaches it from the
  old key. Only that id moves, so move `t3:<id>` and `codex:<id>` together.
- A lost binding file: a key whose file lists the session accepts it again through a configured label; bind it again.
- **No locking:** `key bind` and `key rooms` rewrite the key file and `key revoke` removes it. Never run two on one
  key, bind one session to two keys, or issue and revoke one label at once. A file written back after a revoke stays
  refused; revoke again to delete it. A session bound to a revoked key is told to ask the lead again.

### What keys do not guarantee

All agents on one PC run as the same user, so any process that reads another key file (the root key included, while
on disk) can act as its owner. Keys stop mistakes and confused agents, give every message an author and make access
expire; they do not stop a process hunting for keys. For that, run agents as separate OS users or in sandboxes and
keep the root key off the disk.

### Automatic local leads

The owner turns on **Allow local lead keys** under **This PC settings → Automation and keys → Local lead keys (24h)**
on the owner Host and confirms the warning ([Automation and keys](console-host.md#automation-and-keys)). It is off by default. Turn
it on only when this Windows user environment is trusted and nothing untrusted has shell access.

- **Where:** a local T3 Code, Paseo or Codex shell (`T3CODE_THREAD_ID`, `PASEO_AGENT_ID`, `CODEX_THREAD_ID`) while
  Host runs as the active owner Host, which keeps the root credential (no `pc-key` file needed).
- **How:** `node madang.mjs doctor --job <job>`, or any lead command that names the job, without `--root` gives an unbound session a 24-hour lease for that
  exact job, reused across commands and restarts and renewed after expiry.
- **After a manual lead:** a session whose manual lead ended normally (server-confirmed expiry or `lead return`) gets a
  lease the same way. After `lead revoke` it never does.
- **Never for:** `--as`, `MADANG_AGENT`, Ilson sessions, remote participants, `madang mcp`, external Dots, `--root`,
  or `status` without a job.
- **Precedence:** a live manual lead or agent key bound to the session wins and is never replaced or widened; a worker
  stays a worker. Host never revives an ended key.
- **Limits:** a lease covers one exact job and approves no reserved action, PC access, Ilson grant or wider scope;
  worker keys under it end no later than the lease. Every lease is in the owner's key list; revoking
  it also bars that session from another.

The manual path stays on the command line: `lead issue`, `lead return` and `lead revoke` with `--root`, with room
patterns and lifetime in the owner's own words.

## Client commands

```
send   --to <label> --kind <KIND> --job <job> (--body "..." | --body-file <file>)
       [--crid <id>] [--reply-to <id>] [--supersedes <id>] [--from <label>] [--strict-done]
       [--wait [--after N] [--timeout S] [--idle M]]
       [--wait-reply [--timeout S] [--undelivered-after S]]
read   [--for <label>] [--job <job>] [--after N] [--limit 20] [--view inbox|room|handover]
wait   [--for <label>] [--job <job>] [--after N] [--timeout S] [--idle M]
wait   --job <job> --instruction <id[,id...]> [--after N] [--timeout S]
mail   read | wait | send | status       (ilson only, see “Named mail commands”)
run    [--as <label>] --job <job> [--instruction <id>] [--after N] [--timeout S] -- <command> [args...]
watch  [--for <label>] [--job <job>] [--interval 10]
status [--job <job> [--instruction <id>]]
doctor --job <job>
dot    list | spawn | send | check | watch | retire      (see “Dot worker commands”)
agent  add <label> --job <job> [--bind first|t3:<id>|paseo:<id>|codex:<id>|ilson:<id>] [--ttl <hours>] [--note "..."]
agent  list --job <job>
agent  remove --job <job> (--key <keyId> | <label>)
agent  brief <label> --job <job> [--via ilson]
dot    enable | disable <label> --root
work   summary --job <job> [--parent <runId>] [--state <state>] [--limit N] [--cursor N] [--root]
work   read --job <job> --run <runId> [--after N] [--limit N] [--max-bytes N] [--root]
work   assign | answer | resume | accept | withdraw | replace-submission --job <job> --request <id> [--root] < input.json
work   record-loss --job <job> --request <id> --root < input.json      (for PowerShell see “Managed assignments”)
work   maintenance [--paused true|false] [--attempt <attemptId> --effect-review <text>] --root
--version                                (local client version, works offline)
room   register <job> [--note "..."] [--continues <old room>] [--project <folder> | --no-project]
room   plan [--project <folder>] [--body-file <file> --revision <n>]
room   update <job> --note "..."
room   list [--state open|closed|archived] [--cursor N]
room   status <job> | close <job> [--force] | reopen <job>
room   archive <job> [--dry-run] --root
key    issue | issue-unused --label <agent> --rooms <patterns> [--ttl <hours>] [--note "..."]
       [--bind first|t3:<id>|paseo:<id>|codex:<id>|ilson:<id>]
key    bind --label <label> --to t3:<id>|paseo:<id>|codex:<id>|ilson:<id>
key    rooms --label <agent> [--add a,b] [--remove c]
key    list [--label <agent>] [--after-key <keyId>]
key    revoke (--label <agent> | --id <keyId>)
lead   issue --label <name> --rooms <patterns> [--ttl <hours>] [--note "..."]
       [--bind t3:<id>|paseo:<id>|codex:<id>] --root
lead   return --label <name> --root
lead   revoke --label <name> --root
label  release --label <x> --root
mcp    [--as <label>]
admin  audit [--limit N] | deliveries [--limit N]
admin  subscriptions | counters | archive-status
admin  revoke-cloud [--dot <Dot label>] --root
admin  subscription-extend --id <id> [--days 30] --root
admin  subscription-stop --id <id> --root
archive [--up-to N] [--dry-run] --root
```

`help <command>` prints the whole line of a command. `dot` is explained in [Dot worker commands](dot-commands.md), `agent` and `doctor` in
[Agents, keys and the room check](lead-agents.md), `work` in [Managed assignments](#managed-assignments), `mail` in
[Named mail commands](connect-agents.md#named-mail-commands), and `--root`, `--as` and bindings in
[Which key a command uses](#which-key-a-command-uses).

**CLI display.** `read`, `wait`, `send --wait`, `room list/register/status/close`, `status --job`, `doctor` and the Dot worker commands print one JSON object per line. Add `--full` for the complete result; it changes only the display, not requests, redaction, exit codes or error output. `send --wait` prints its receipt first, then the wait result on a separate line. The compact view omits known details such as mail key IDs and worker creation times, even when set. It preserves unfamiliar fields and states. See [Reading](usage.md#reading) for message previews and [What the answers show](dot-commands.md#what-the-answers-show) for worker rows and receipts.

| Topic | Rule |
|---|---|
| Inboxes | `read`, `wait` and `watch` read the `pc` inbox with root or a lead key and the key's own inbox with an agent key; `--for` picks another permitted inbox. Agent keys, and lead keys without `*`, must name `--job`. |
| Bodies | `--body-file` reads UTF-8, for quotes or line breaks; a file in another encoding is refused and not sent. `--from` sets `fromLabel`. `--wait` and `--wait-reply` exclude each other and need `--job`. |
| Patterns and notes | `--rooms`, `--add` and `--remove` take comma-separated patterns; `key rooms` needs at least one. Room and key notes keep 200 UTF-16 units. |
| Admin lists | `admin audit` and `admin deliveries` return newest first. `--limit` is 1 to 200, 50 by default. |
| `watch` | One line per message (line breaks as ` \| `, up to 600 UTF-16 units), polling every `--interval` seconds (default 10, minimum 5) with a cursor file per label and job. Tries again after a network failure, a web page in place of the server's answer (a sign-in page of the network), HTTP 408, 429, 5xx and rate limits, as `wait` does; stops on a refused key or request, or when its key is revoked or reissued. Run it as `pc`: under an agent key it can confirm a page before the agent reads it. |
| Archives | Save JSON Lines, verify, then confirm deletion (`--dry-run` keeps the server copy). `archive` writes [due mail](#limits-and-retention), or all through `--up-to N` (open rooms included), to `<archive dir>/<first>-<last>.jsonl`; `room archive` writes `<archive dir>/rooms/<job>.jsonl` (`/` as `~`) and adds `@<first>-<last>` instead of overwriting. |
| `dot enable`, `dot disable` | Reads `roleRevision` from root status and sends it with `dot` and `role` in the root-only `dot-role` action. The Dot needs exactly one active connection. Each successful change prints `dot` and `role` and ends all workers of the Dot. A changed connection or revision needs a fresh check. A server with an owner PC uses **This PC settings** instead ([The switch](setup.md#chatgpt)). |
| `admin revoke-cloud` | With `--dot` (checked against [Dot labels](setup.md#dot-labels)) it ends that label's grants, subscriptions, pending deliveries and approval hold, returning `dot`, `dotRevoked: true` and `grantsRevoked`. Without `--dot` it resets **all labels** and returns `cloudRevoked: true` and `grantsRevoked`; each account then needs new approval and subscription ([Replacing a connection](setup.md#replacing-a-connection)). |
| Exit codes | 0 when done, including waits ended by timeout or release and `--wait-reply` ended undelivered or superseded (read the result); 1 for an error or refusal, including `closed: false`; 2 for an unknown command or `--version` with arguments. For `doctor`, `dot`, `agent` and `work`, 2 is also wrong usage or a conflict. 4 means that the outcome of a `dot` or `work` command is not known: repeat the same request. More: [`dot`](dot-commands.md#what-the-answers-show), [`doctor`](lead-agents.md#room-check-doctor), [`run`](usage.md#interruptible-commands). |

## Limits and retention

| Item | Limit |
|---|---|
| Message body | 16 KiB of UTF-8 |
| Sending | 1,500 messages an hour and 20 MiB a day; one allowance each for `pc` and `cloud`, one per local label. Archiving or deleting gives nothing back. |
| Read page | 20 messages by default (`limit` 1–50) within 256 KiB |
| Global archive | Mail is due after 365 days or when the store passes 400 MiB. Only a full 500 MiB store deletes unarchived mail, oldest first. |
| Audit records | 90 days |
| Key records | Removed 30 days after revocation or expiry. Label reservations and room scopes remain; manual lead IDs, labels, expiry and end state are kept. |
| Event subscription | 30 days unless the subscriber asks for less (at least one hour); the same label and callback renews it. A Dot has one: a new subscription with another callback takes over from the earlier one (`replaced`) with its pending deliveries, and a renewal of the replaced one is refused. `admin subscription-extend` sets 1–30 days from now (default 30); `admin subscription-stop` ends one and its pending deliveries. See [ChatGPT](setup.md#chatgpt). |
| Dot events | Each control for the Dot itself queues one delivery per active subscription for that Dot, named in `data.to`; nothing else does. The control that is [next in line](lead-cli.md#how-work-starts) is sent once more, as a new event, when the Dot has not answered for two minutes. A retried request queues nothing. The Worker checks the grant before delivery, which can still fail after five retries. |
| Cloudflare's free plan | The whole account may read 5 million rows and write 100,000 rows of storage a day. The day starts at 00:00 UTC; above either limit every request to the server fails until then. After that, deliveries that waited go on by themselves, and those whose time has run out end. One PC that is only left on reads about 130,000 rows a day, and a Console room kept on screen about 50,000 rows an hour; work adds to that. Cloudflare's Workers Paid plan has far higher limits. |
