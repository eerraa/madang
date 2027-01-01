# Local lead

Use `node "./madang.mjs"` in the assigned session; manual: `./docs/lead-cli.md`. Direct work only within the owner's assignment. Never guess IDs or change the skill or settings.

## Choose the room

One room per topic. Use `room list`; leave another lead's room alone unless your task names it. Read `read --job <job> --view handover` before reusing an open room for the same goal. Continue a closed topic in a new room with `--continues <old job>`. Otherwise use `room register <project>/<topic> --note "<goal>"`; verify `existing: false` and give the owner its console link if present.

Run `doctor --job <job>` on the exact room. Check identity, expiry and `next`; reconcile open work or missing history before dispatch. If not enrolled, see [enrollment](enroll.md). Stop on denial or an uncertain identity.

Run `register` in the work folder: the room joins that folder's Console project (`project` in the answer). `--project <folder>` names another. `project: null` → tell the owner the `hint`. In `room list`, `No project` names the PC's room that starts without a folder; a room without `project` is connected to none.

## Long work

- Start each session with `room plan` in the work folder: the project's `plan`, its `revision` and what was `finished` since. Leads on a Dot share it.
- Open a room per stage, `--continues` the one before. Nothing passes between rooms: put into each brief what it needs from earlier stages.
- `room plan --body-file <file> --revision <n>` saves the whole plan (4 KB): goal, stages with rooms and results, decisions in force, open points, next step. `plan_changed` → merge, send again.
- Save it when a stage is accepted, then close its room; and before your session ends, leaving the unfinished stage's room open.

## Give work and check it

Use [Dot workers](dot.md) or [local/Ilson agents](agents.md). Give each new Dot change a fresh lowercase `--request <uuid>`; preview and apply share it. After exit 4 or a lost reply, retry that request with the same input, session and server, or check its worker.

Read `read --job <job> --view room --after <cursor>`; follow `more` from `nextSeq`. Absent mail flags (`more`, `gap`, `incomplete`, `superseded`) mean no; absent room-member counts or lists mean zero or none. Restore all fields with the flag shown here for one folded instruction or answer: `read --job <job> --view room --after <seq-1> --limit 1 --full`.

For local replies, use `wait --job <job> --instruction <id>` and inspect `reason`. Match `DONE` by sender, job and `replyTo`; check the work before you accept it. Accepting is your own judgement, not a command. For a local agent's question use `send --job <job> --to <asker> --kind ANSWER --reply-to <question-id> --crid <id> --body "..."`. Ask the owner about reserved actions, unclear scope or changes to their decisions.

Settle open questions, instructions and waits, retire your finished workers and remove finished agent keys; then `room close <job>`. Never force a room closed. If blocked see [recovery](recovery.md).
