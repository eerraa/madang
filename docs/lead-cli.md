**English** | [한국어](lead-cli.ko.md)

# Lead CLI

[madang](../README.md) · **Lead CLI** · [When a lead is stuck](lead-stuck.md) · [Dot worker commands](dot-commands.md) · [When a worker is done](dot-results.md) · [Agents, keys and the room check](lead-agents.md) · [Reference](reference.md)

A lead checks a room, gives out work, takes the results and closes the room. This page shows it with a ChatGPT Dot, from the
first command to the closed room. What to do at each step is in the [Madang skill](../skills/README.md). Other questions
have a page each:

| Question | Page |
|---|---|
| A worker asks, is silent or was refused something; a command fails; two workers need the same files | [When a lead is stuck](lead-stuck.md) |
| What does an option, a state or an exit code of `dot` mean? | [Dot worker commands](dot-commands.md) |
| Who looks at a result before it counts? | [When a worker is done](dot-results.md) |
| How do T3 Code, Codex, Claude Code, Pi and Ilson agents join? What does `doctor` say? | [Agents, keys and the room check](lead-agents.md) |
| Is a Dot worker the right way for this work? | [When to use what](start.md#when-to-use-what) |
| How is work over several stages divided? | [Rooms for longer work](usage.md#rooms-for-longer-work) |
| How is work given with a fixed number of runs? | [Managed assignments](reference.md#managed-assignments) |

## What has to be there

- The owner's Madang app runs on this PC with **Allow local lead keys** on. A T3 Code, Paseo or Codex session then gets its key
  for a room by itself ([Automatic local leads](reference.md#automatic-local-leads)). A key issued by hand cannot start Dot workers.
- The Dot has **Use this Dot** on and holds the present [Shared Dot instructions](setup.md#chatgpt).
- Client and server are the same release. `node madang.mjs --version` shows only the client's.

## A first task

An example, not a script. `dot1` is the label of the first Dot connected; use your own room, files and message numbers.

```text
node madang.mjs room register demo/parser --note "Parser crashes on blank lines"
node madang.mjs doctor --job demo/parser
node madang.mjs dot spawn --job demo/parser --dot dot1 --purpose "Fix the crash on blank lines" --material "demo/parser.mjs and its tests" --needs edit --brief-file brief.md
node madang.mjs dot spawn --job demo/parser --dot dot1 --purpose "Fix the crash on blank lines" --material "demo/parser.mjs and its tests" --needs edit --brief-file brief.md --yes
node madang.mjs dot watch --job demo/parser --after m57
node madang.mjs dot send --job demo/parser --worker max-1 --purpose "Read tabs as blanks" --material "demo/parser.mjs and its tests" --needs edit --brief-file next.md
node madang.mjs dot retire --job demo/parser --all
node madang.mjs room close demo/parser
```

1. `room register` opens the room. `doctor` says in `next` whether something is still open there; with `choose_route` you can begin.
2. The first `dot spawn` is a preview: it shows the room, the Dot and the worker, and starts nothing. The same line with `--yes`
   starts the worker with the task in `brief.md`.
3. The answer has the `dot watch` line ready in `watch`. Run it in the background. It ends when the worker is done, asks something or
   needs you for another reason; `text` is what the worker wrote.
4. Look at the result yourself. `DONE` means that the worker says it has finished. Madang does not judge the work.
5. `dot send` gives the same worker its next task.
6. `dot retire` ends your workers and `room close` closes the room.

To hand out several tasks at once, write them into one file and give it with `--tasks`: one preview and one `--yes` start a worker for
[each task](dot-commands.md#several-tasks-from-one-file).

## Dot workers

A Dot worker is an agent in the background of a ChatGPT Dot. It belongs to one room, needs no key from you, and reads its task and
reports in Madang itself.

- **It starts clean**, with the model and effort you ask for and no earlier context. From task to task in this room it keeps its context.
- **It reports** when it starts, finds something important or changes direction. `replyTo` names the instruction. Only its
  `DONE` ends the task.
- **The Dot itself takes no task.** Mail to its label is refused with `dot_takes_no_work`.
- **An `ultra` worker may start helpers.** They work within the same limits, take a seat each and must finish before the worker reports its result. Send follow-ups to the worker. A Dot lead continues to request parts through Madang.
- **Six can work at once.** Every refusal by ChatGPT so far came with six at work in one Dot; idle ones did not count. What finds no
  place keeps its worker and task, waits for up to a day and starts by itself (`waitsForSeat`).

### How work starts

Madang keeps tasks, workers and results. For a start, a next task or an answer it signals the Dot, and the Dot starts or
wakes the worker.

- **The Dot is sent** the model and effort, the public [scope](#task-scope), whether the task may only read, and a one-time code with
  which the worker gets its task from Madang. It is not sent the task, and of an answer only the number. One exception: what the owner writes in the
  Work Console has no scope yet, so the Dot reads it and describes it in one line, and the text stays in its conversation.
- **For a room with a project folder**, the PC sends its full path to Madang. The worker and its checker receive the path as it was when the task began in their private briefs. Madang leaves it out of the public scope.
- **In the Dot's conversation** you see every start, next task and answer, and the last words of its workers.
- **If the Dot does not take it up**, Madang signals again after two minutes and withdraws it after 15, unless
  [the whole Dot is silent](lead-stuck.md#when-the-whole-dot-is-silent): then it waits.
- **A worker without a task** ends after 7 days (`worker_expired`). The week begins after any check ends. `dot list` says when, as `endsAt`.

## Task scope

Each new task has a scope: one public line that the Dot is sent instead of the task. Keep secrets out of it. Give three things, the
same in the preview and with `--yes`, and the command writes the line:

| Flag | What it says | Example |
|---|---|---|
| `--purpose` | What the work is for | `"Fix the crash on blank lines"` |
| `--material` | The files, folders or text it is about | `"demo/parser.mjs and its tests"` |
| `--needs` | `read`, `run` for commands and tests without edits, or `edit` | `edit` |

The command adds what the worker may do: read the whole project, use Ilson's skills and MCP tools and, with `edit`, change
whatever the purpose needs, also in files that `--material` does not name, and nothing else. A limit on that belongs in the task. Name in
`--material` any folder outside the project that the worker is to use.

The scope gives no permission. What a Dot may do on the PC [is set in Ilson](console.md#permissions); a worker refused there stops with
`BLOCKED`. The scope also forbids passing the work on, access to the outside and changes to settings. An answer keeps the
scope of its task. Madang writes the line at the head of the task, as `MADANG-SCOPE-V1: <scope>`: at most 512 bytes of UTF-8 with what
the command adds, and 16 KiB for the whole task. A worker that finds another scope than the Dot was sent does not act.

If code will run on real data, say in the task how much there is, how often it runs and how long it may take. Check scripts that
the worker is to run belong inside the project.

## The project of a room

`room register` puts a new room into the Work Console project of the folder you work in: its Git repository, for a linked worktree the
main one, else the folder. A project that is missing is made. `--project <folder>` names another folder, `--no-project` none.

- **A project the owner closed or removed** is never joined by itself. The answer then has `project: null`, and the owner can
  [connect the room](console.md#rooms-a-lead-made).
- **A room stays without a project** if it was registered with `--root` or a key issued by hand. Registering a room again changes nothing.
- **Agents on this PC** get no new folder by this. In a folder that the owner did not choose under **This PC settings → Workspaces** only
  Dots work, unless the PC permission is **Full access**.

## Closing a room

`room close` refuses while a question, an instruction or a wait is open or a Dot worker is starting or at work, and names what is
open. It needs no `--force` in normal work.

1. Settle what is open, and wait until the workers listed in `workers` have started or are done. Idle Dot workers end with the room.
2. Remove the [agents you added](lead-agents.md#agents-in-a-room) before you close, since closing also ends your own key for the
   room. For an Ilson worker, first see in Ilson that its access has ended for good.
