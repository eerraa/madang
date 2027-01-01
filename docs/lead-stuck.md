**English** | [한국어](lead-stuck.ko.md)

# When a lead is stuck

[madang](../README.md) · [Lead CLI](lead-cli.md) · **When a lead is stuck** · [Dot worker commands](dot-commands.md) · [When a worker is done](dot-results.md) · [Agents, keys and the room check](lead-agents.md) · [Reference](reference.md)

Find what you see. Each section stands by itself. If a command printed a `hint`, do what it says first.

| You see | Section |
|---|---|
| `question`, `blocked`, `answerTo` | [A question](#a-question) |
| `quiet`, `stopped`, **No word since …**, **Stopped without a final report**, **Ended as it started** | [A quiet worker](#a-quiet-worker) |
| `dot_silent`, `dot_unreachable`, `waitsForDot` | [When the whole Dot is silent](#when-the-whole-dot-is-silent) |
| `waitsForSeat` | [No free place](#no-free-place) |
| A worker writes that a call of it was refused | [A refused call](#a-refused-call) |
| Two workers need the same files | [Two workers on the same files](#two-workers-on-the-same-files) |
| `uncertain`, `outcome_unknown`, `accessReused`, exit code 4 or no answer | [It is not known what happened](#it-is-not-known-what-happened) |
| `not_started`, `ended`, `failed` or another `error` | [A start or a command failed](#a-start-or-a-command-failed) |
| `lead_keys_off`, `lead_unavailable`, `not_enrolled` | [Errors of the room check](lead-agents.md#room-check-doctor) |

## A question

`text` holds the question and `answerTo` its number. Answer with `dot send --job <job> --worker <alias|id> --answer <answerTo> --brief-file <file>`,
without scope flags. The same worker goes on with the same task and scope. An `ANSWER` sent as ordinary mail wakes nobody.

- The Dot is told only the number of your answer. The worker reads it in Madang.
- To let the worker finish with what it has, say so in the answer and add `--no-recheck`: its next `DONE` then counts.
- Leave the question of a worker with `partOf` to the Dot lead it works for.
- What is reserved for the owner, ask the owner before you answer.

## A quiet worker

**Silent.** Healthy long tasks have been silent for 13 to 20 minutes. After 30 minutes without a word `dot list` and `dot check`
show `quiet`, `dot watch` ends with it, and the Work Console shows **No word since …**. More is not known, and Madang ends nothing.

1. Ask: `dot check --job <job> --worker <alias|id> --wait 60`. A turn that has ended then shows as `stopped`. A check that nobody takes
   up does not prove that the worker has stopped.
2. Read its last `REPORT` with `read --job <job> --view handover` and look at the work itself.
3. Go on waiting with a longer `--quiet` on `dot watch`, or end the worker with `dot retire --job <job> --worker <alias|id> --force`
   before you give the work to another. Madang asks the Dot to interrupt the worker and its helpers. Check whether they and any programs they started have stopped.

**Stopped.** `stopped` means that its turn in ChatGPT has ended without a `DONE`, for example because it sent its result as a `REPORT`. It
also stands for a worker silent for 30 minutes that the Dot omits from a list of fewer than 64 agents, as after a daily limit, or lists without a known state. It does
not go on by itself, and `dot send --add` does not wake it. First look at its last `REPORT` and the work. Then end it with `--force` and give only the rest to a new worker, with what you found.

With `neverStarted` the turn ended before the worker had opened its task, so this worker did nothing. ChatGPT accepts a start at times and
ends it at once, for example with a model the account may not use. `stopReason` is its error, word for word, if the Dot saw one. End the worker
with `--force` and start again, with another model or effort if the error is about that.

**What Madang does.** `taskHeardAt` is the last word: a mail on the task, or the moment the worker took up the task or an answer. After 30
minutes without one, Madang asks the Dot how its workers stand, and then every 30 minutes for up to 4 hours. It asks once after 3
minutes when a worker has not even opened its task, and once after 5 when all the workers at work in a Dot have sent no mail and done
nothing on the PC (after 10 when there is only one). It can only tell the latter when they use Ilson and the Madang app runs there. The
Work Console also counts [what the worker did last on the PC](console.md#dot-workers-from-the-console) as a word. A stopped worker on a part of a Dot lead's task is the only one Madang ends itself; that lead is told.

## When the whole Dot is silent

A Dot at the daily limit of its ChatGPT plan does nothing, yet ChatGPT accepts every signal for it. A Dot is `silent` when two signals
were accepted and neither the Dot nor one of its workers has said anything for five minutes.

- **Is it the limit?** Write one line in the Dot's chat in ChatGPT. If it is, the answer says so and when it ends.
- **Do not send again** what the Dot has not taken up. It waits with its worker and task (`waitsForDot`). Every 10 minutes Madang asks the
  Dot one harmless question, how its workers stand.
- **When the Dot answers**, you first see which workers have stopped. Then what waits goes out, one after the other. `checking` means
  that only a worker has spoken so far.
- **It waits for a day.** A part of a Dot lead's task and a new worker that takes over a result wait for an hour. After that the start has
  failed with `dot_no_answer`.
- **What the Dot had taken up** becomes `uncertain`. It is not started again, because nobody knows how far it came.
- **`unreachable` is something else:** ChatGPT does not accept the signals, or nothing is subscribed. Send the Dot's
  [subscription request](setup.md#chatgpt) in ChatGPT again. A start sent meanwhile fails after 15 minutes with `dot_unreachable`.

You see it in `dots` of `dot list`, in `dot watch`, in the Work Console and in This PC settings on [the Dot's
card](console-host.md#dot-connections-and-dot-workers) and in the **Overview**. To be independent of one Dot, name
[several](dot-commands.md#several-dots) at the start.

## No free place

With `waitsForSeat`, six workers of this Dot are at work and ChatGPT has no place for another. There is nothing to do. Madang asks again
whenever one of them ends, for up to a day, and the worker keeps its task.

## A refused call

ChatGPT checks every tool call of a worker itself and at times refuses a harmless one because it looks risky. Such a call never
reaches this PC, so Ilson has no record of it. The answer is then plain text and not JSON: a program that parses it reports
something like `Unexpected token 'T', "This actio"...`.

- The worker decides itself whether to try again or to reach the purpose another way, and names in its result what it did
  differently. It always says truthfully what a call does.
- If it sends `BLOCKED` or a question all the same, look for the cause first: instructions that clash, a folder that was not named, a
  tool that does not fit. Correct that [in your answer](#a-question); the same worker goes on.
- Otherwise do the step on this PC or leave it open. Ask the owner if it would need more permission.
- Deleting what the worker did not make, deploying, publishing, and changes to accounts, keys, permissions or other projects need the
  owner's own words in the task.

## Two workers on the same files

Two workers must not edit the same files at once. Let them work one after the other, or give each its own Git worktree in a folder that
Ilson allows. You make the worktrees; Madang makes, merges and deletes none.

1. Check that the base commit holds what the work needs. Changes that are not committed are missing in a new worktree.
2. Name in each brief the folder, the base commit and how the result comes back, for example as a commit on a branch of its own.
3. Look at each result, merge it yourself and then remove the worktree.

## It is not known what happened

- **Exit code 4 or a command that broke off:** it may have worked. Repeat it with the same `--request` and input, in the same session. The
  change is made only once, and you are told how it stands now. `request` is in the answer; without any answer, look with
  `dot list --job <job>` first. `dot spawn --yes` finds its request by itself, and `dot send --tasks` that of a run that was cut off. With
  `--tasks` the answer says how each task stands, and [the rest follows](dot-commands.md#several-tasks-from-one-file).
- **A worker is `uncertain`:** the Dot took the work up, and for 10 minutes nothing more was heard. Ask with `dot check`. If the worker answers
  after all, that counts. Before you give the work to another, look at what has been done and end the worker with `--force`.
- **`accessReused: true` on a worker:** its one-time code was offered a second time. End this worker and use a new one.

## A start or a command failed

An error with a `hint` says itself what to do. For the others:

| Reason or `error` | What to do |
|---|---|
| `not_started`, `failed` | Nothing has run. `why` or `declineReason` is what the Dot said. If it declined the scope, say purpose and material more clearly and start again |
| `dot_no_answer`, `dot_unreachable` | Nothing has run. See [the silent Dot](#when-the-whole-dot-is-silent) |
| `ended` | The worker is gone without a result; `why` says how. Look at the work, then give the rest to a new one |
| `worker_changed` | The worker did something else meanwhile. Look at it again before you force it |
| `binding_drift` | The Dot was connected anew. Make a new preview |
| `preview_required` | Repeat the line of the preview exactly, or make a new preview |
| `worker_answer_invalid` | This worker has no open question with that number. Take `answerTo` from `dot list --job <job>` |
| `managed_work_required` | The question belongs to a [managed assignment](reference.md#managed-assignments). Answer it with `work answer` |
| `worker_limit`, `quota_insufficient_for_reservation` | The server's [limit for sending](reference.md#limits-and-retention) is reached. Try later |
| `worker_controls_paused` | The owner has stopped new work for Dots on the server. Try again when it is released |
| `dot_not_single` | The Dot needs exactly one connection and one subscription. The owner looks in **This PC settings → Dot** |
