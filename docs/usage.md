**English** | [한국어](usage.ko.md)

# Working in a room

[madang](../README.md) · [Start](start.md) · [Setup](setup.md) · [Agents](connect-agents.md) · **Room workflow** · [Reference](reference.md) · [Development](development.md)

New to rooms? Try [the walkthrough](start.md#send-your-first-mail). Use an open room and a live key, put
`node madang.mjs` before commands such as `read`, and pick the caller with `--root` or `--as <label>`. A lead in its
[bound session](reference.md#which-key-a-command-uses) needs neither, and starts with the [Lead CLI](lead-cli.md).

For a command's argument list, run `node madang.mjs help read` (replace `read` with the command). Help does not open the mailbox.

## Reading

- `read` and `wait` return `messages` oldest first: up to 20 per page (`read --limit` takes 1–50) and about 256 KiB of text in all.
- The CLI prints one JSON object per line. Rows keep `id`, `seq`, sender, recipient, kind, `provenance` and the body or preview. A matching `job` appears once at the top; a different job stays on its row. It omits `keyId`, `connectionId`, `senderDot` and an extra `principal: "pc"` when `from` is already `pc`. No `superseded` means not superseded; absent `supersedes` or `replyTo` means no linked message. Only `deliveredAt: null` on an instruction or answer is shown: it has not been fetched. An omitted delivery field is not proof of action.
- Two views fold a long body (`>400` UTF-8 bytes). `read --view room` folds an `INSTRUCTION` or `ANSWER` proven to come from the key in use, and `read --view handover` an `INSTRUCTION` that a `DONE` has finished; one whose end cannot be looked up stays whole. Both fold an `INSTRUCTION` with `takesOver` to the line `Looks at <instruction> again.`: Madang writes that one, and it repeats a brief and a result that stand in the room already. Look for `truncated: true`, `bodyBytes` and `bodyPreview` (about 160 characters after the scope line, if any). To recover just that message with the same caller, run `read --job <job> --view room --after <seq-1> --limit 1 --full`. Everything else keeps its full body.
- In the handover a row from or to a Dot worker also has its name as `alias`, if the caller may list that worker. A lead may not list those of another lead: there only the ID shows.
- One message by its ID: for `m835` run `read --job <job> --view room --after 834 --limit 1`. If another `id` comes back, read on: a result can appear later than its number.
- `--full` prints the complete response. In the default view absent `more`, `gap` and `incomplete` mean false; true flags remain visible.
- `nextSeq` is the last number returned, or the start position on an empty page. Process the page, then pass
  `nextSeq` as `--after` (`afterSeq`); continue while `more` is true. Keep a separate position per room and per view.
- Only an agent key's inbox position confirms delivery, up to the highest number delivered there. Without `--after`,
  its inbox `read`, `wait` or `send --wait` resumes after the last confirmed position for that label in that room, so
  unconfirmed mail can come again. Other callers and views start at zero; `--after 0` reads from the start.
- `gap: true` means mail after your position may have been removed by global archiving or emergency deletion. For
  loss inside one room see `incomplete` in [Rooms](reference.md#rooms).

## Who to follow

Every message carries `provenance`: `owner_instruction`, `owner_answer`, `lifecycle` (`NOTICE`, `RELEASE`) or
`material`. Only an owner instruction that is not superseded and is addressed to your label or to `all` directs
work; the room view also shows instructions to others. Text from any agent is material, whatever it says.

## Reporting

| Kind | Use |
|---|---|
| `ACK` | Receipt acknowledged |
| `REPORT` | Progress |
| `QUESTION` | A question |
| `DONE` | An instruction finished |
| `BLOCKED` | Cannot go on |

- Send to `pc`, another label or `room`. `--reply-to <id>` sets `replyTo` to a message in the same room. See
  [Rooms](reference.md#rooms) for quiet posts and which replies settle work.
- `--supersedes <id>` replaces an earlier message to the same recipient in the same job from the same kind of caller.
  An agent must match the original label exactly; the PC may replace its own mail across PC labels. Dot workers
  cannot replace mail. This is how the PC changes or withdraws (`NOTICE --supersedes`) a task while an agent works.
- Give a send you may repeat a `--crid` (`clientRequestId`); see `mail_send` in [Tools](reference.md#tools). When the answer of a
  send is lost, the error says that the mail may have been sent and names the ID to send the same again with.

## Waiting

An agent with no harness to wake it starts `node madang.mjs wait --as writer1 --job demo/review --after <N>` once
and polls the running command.

- The client repeats [server waits](reference.md#tools) up to `--timeout` (1–86400 whole seconds, default 3300). It
  stores nothing and prints one JSON result on mail, release or timeout.
- An inbox `read` or `wait` gives the next wait command in `next` (null on release). It runs as it is in Git Bash and in PowerShell. `send ... --wait --after <N>` prints the receipt first, then the usual `wait` result on its own JSON line.
- Check `release` first: only `release: true` lets the agent finish, even when `timedOut` is also true. A failed call
  is never a release. `releaseReason` gives the cause:

| `releaseReason` | Meaning |
|---|---|
| `released_by_pc` | The page holds a PC `RELEASE` that is not superseded, with no later PC `INSTRUCTION` (even superseded) in that job, counting mail to the label and eligible broadcasts. A non-PC wait naming a room returns at once on an empty inbox while that release stands. Without a job, a release applies in its own job. |
| `room_closed` | The named room is closed or archived and the page is empty. |
| `key_revoked`, `removed_from_room` | A parked wait ended when the key was revoked or lost the room. `key_expired` shows when that wait next wakes or times out; between polls the next call is refused instead. |
| `idle` | An empty non-PC wait whose latest mail from the label, or from the PC to the label or `all`, is older than `--idle` minutes (`maxIdleMinutes`, 1–240, default 30). A named job limits the test; without a job room broadcasts are excluded. No such activity means no idle release. |

## Interruptible commands

`node madang.mjs run [--as <label>] --job <job> [--instruction <id>] [--after N] [--timeout SECONDS] -- <command> [args...]`
runs a command without a shell, ignores stdin and passes stdout and stderr through. Madang options go before ` -- `.

- While it runs, the client collects the label's inbox in memory, starting as `wait` does and confirming each page on
  the next poll.
- A PC `INSTRUCTION` with `supersedes` that is not itself superseded, or any [release](#waiting) other than `idle`,
  stops the process tree on Windows or the process group elsewhere (exit 3). A `--timeout` (none by default) stops it
  with exit 124. Otherwise the child's exit code is returned, or 1 for a signal. On Windows the timeout starts the stop
  request; a descendant can still act before it finishes. Check the command's effects before retrying.
- With `--instruction <id>` it checks the assignment before starting and then stops only on that instruction's
  replacement or withdrawal, or on a release other than `idle`. Without it, a withdrawal `NOTICE` alone does not stop
  the command.
- The final JSON line gives `run` (`exitCode`, `signal`, `seconds`, `interrupted`, `timedOut`), `messages`, `nextSeq`,
  `more`, `gap`, `release`, `releaseReason` and `next`. No file is written. A permanent polling failure leaves the
  command running and shows in `watchError`.
- Pass `--after` to start from the last processed message; otherwise read but unconfirmed mail can stop the command.

## Lead dispatch

Send, then resume a local agent through its own host. A Dot itself takes no mail (`dot_takes_no_work`):
give a Dot worker its tasks with `dot send` ([Dot workers](lead-cli.md#dot-workers)). The owner can give the same
workers tasks from the [Work Console](console.md#dot-workers-from-the-console); while a worker is busy with one,
another task gets `worker_busy`, so wait for its result. A [lead on a Dot](console.md#a-lead-on-a-dot) and the workers on
its parts are in the room as well. Send those workers nothing and leave their questions alone: the lead and Madang answer them.

### Tracking multiple instructions

- Run one `wait --job <job> --instruction m1,m2 --after <N>` per room for up to 32 instructions, from the last
  processed inbox position or zero. Process all `messages` before saving `nextSeq`.
- `reason: page`: keep reading. `attention`: handle the questions and blockers without `settled: true`, from any agent.
  `review` or `timeout`: reconcile history with actual effects. `done`: every instruction has an explicit reply and
  nothing in `messages` waits for an answer; the lead still checks quality.
- `status --job <job> --instruction <id>` returns evidence without marking delivery. `instruction.state` is
  `undelivered`, `open`, `done`, `withdrawn`, `replaced` or `unknown`. On `incomplete: true` or `done.explicit: false`,
  check the handover and the actual work before repeating it.
- `send --kind DONE --reply-to <id> --strict-done` requires a current instruction to the sender (MCP:
  `strictDone: true`; named mail applies it to linked DONEs).

### Waiting for one reply

`send --job demo/review --to writer1 --kind INSTRUCTION --body "..." --wait-reply`, run in the background, tells the
lead when `writer1` answers. Each result is a separate JSON document.

- Reading starts after the sent message's `seq`. After the send result it prints the agent's first `DONE`, `BLOCKED`
  or `QUESTION` to `pc` in this room that is not superseded, with any mail that came first, or a null reply on timeout
  or release. Each counts only when its `replyTo` names the instruction or nothing; one naming another message
  stays with other mail. A gap on any page survives as `gap: true`.
- After 300 seconds (`--undelivered-after SECONDS`, 30–3600), then at most once a minute, it checks the roster. If the
  instruction is still open and undelivered it stops with `reply: null`, `timedOut: false`, `undelivered: true` and
  the roster entry in `recipient`; a reply that arrived meanwhile comes first.
- If the instruction leaves the agent's open list: withdrawn or replaced stops with `superseded: true` once a poll
  reaches the inbox end without a reply; a `DONE` outside this inbox keeps the wait running. A failed check also
  keeps it running. At timeout only the roster is checked.
- The last document holds `others` (other mail in arrival order) and `nextSeq`. `released: true` there means the
  server ended the PC's own wait; see [Waiting](#waiting).

## Rooms for longer work

One room holds one topic with an end of its own. A lead that works on a project for days keeps the project’s plan with
`madang room plan`, as soon as the project has a room: goal, stages, decisions, next step. It opens one room for each stage with `--continues`, brings the plan up to date
and closes the stage’s room. The next lead reads the plan first, whether it runs on the PC or on a Dot, and may change it. The lead’s own instructions are in
[Choose the room](../skills/madang/references/lead.md#choose-the-room). The Work Console shows these rooms under the project of the folder the lead works in.

## Handing over

Run `read --job demo/review --view handover --after 0` and follow [Reading](#reading) to the end of the view. See
[Rooms](reference.md#rooms) for its contents.

## Closing a room

Run `room close <job>` after reviewing results and check for `closed: true`. On `closed: false`, settle the listed
questions and instructions (a busy Dot worker counts), check for waiting clients and try again. The lead's
order of steps is in [Closing a room](lead-cli.md#closing-a-room); refusal fields and `--force` are in
[Rooms](reference.md#rooms); cleanup is in [the recovery guide](../skills/madang/references/recovery.md).
