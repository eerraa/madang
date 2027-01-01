**English** | [한국어](dot-results.ko.md)

# When a worker is done

[madang](../README.md) · [Lead CLI](lead-cli.md) · [When a lead is stuck](lead-stuck.md) · [Dot worker commands](dot-commands.md) · **When a worker is done** · [Agents, keys and the room check](lead-agents.md) · [Reference](reference.md)

A Dot worker ends its task with a `DONE`. Whether the result is right, you decide: Madang does not judge it. Before that `DONE` counts,
somebody can look at the result once more. This page says who, and how you recognize the last word.

## Check when done

The owner chooses for each Dot under **This PC settings → Dot → Check when done**. There is no command for it. It works without
Ilson too, and the Work Console shows the choice when you pick a Dot worker.

| Choice | After the first `DONE` |
|---|---|
| **Another worker checks it** (default) | A new worker gets the task and the report, checks the result and puts right what is wrong. Its `DONE` is the last word |
| **Check until nothing is left to fix** | The same, but after a new worker has changed something, another one takes over. The first that finds nothing to put right has the last word, or the fifth |
| **The same worker looks again** | The first `DONE` is kept as a `REPORT` and goes back to the same worker once. Its next `DONE` is the last word |
| **No check** | The first `DONE` is the last word |

**Which one to choose?**

- **Another worker checks it** suits most work that makes or changes files. A worker that did not see how the result came about looks only at
  the result, and so easily finds what the one before overlooked.
- **Check until nothing is left to fix** is for work where a fault that stays is expensive. Each check takes more time and usage.
- **The same worker looks again** suits work with a clear standard to compare with, such as code from a written specification. It takes less
  time than a new worker.
- **No check** is right when you check the result yourself, or when you give work at a high reasoning level and want it soon.

**Nobody looks again** when there is nothing to put right: the task only reads (`--needs read`), the
worker changed nothing and begins its result with `UNCHANGED`, or it is a [managed assignment](reference.md#managed-assignments).

## Without a second look

`--no-recheck` on `dot spawn` or `dot send`, also with `--answer`, makes the first `DONE` of this one task the last word. Use it when you
check the result yourself, or when the checks run for minutes: a new worker would run them all again.

## The new worker

- **Send the next task to the original worker.** Its alias, ID and conversation stay the same. While it has `checkedBy`, wait before giving it a new task.
  Additions, answers and status checks addressed to it reach the checker. The next task carries the check reports and additions once.
- **The checker** has its own ID and names the original worker in `checks`. It ends after its last report. Ending just the checker keeps the result so far.
  Ending the original worker ends the check too. Madang asks the Dot to interrupt work in progress. Files already written stay in place.
- An `ultra` checker may start its own helpers under the same limits. Send follow-ups to the original worker.
- **It may correct** what the one before made or changed within the scope, also when that says "new files only". Nothing else is added.
- **While it looks**, `rechecks` names the finished task on it. It may change the same files. `dot send --add` gives it something more
  to look at.
- **Its report** begins with `CHANGED` or `UNCHANGED`, and with `NOT CHECKED` on the same line if the checks could not run. How much it
  checks is its own judgement.
- **If it does not start**, the last completed result stands. If none can be started at all, the same
  worker looks again.

## The last word

A `DONE` with `takenOverBy: { task, worker }` is not the last word yet: the worker named there works on under that task.

- **`dot watch` and `--wait`** go on by themselves until the last result is there. After `UNCHANGED` the earlier result stays the answer:
  `dot watch` gives it as `result`, and what the new worker saw as `text`.
- **`wait --instruction`** does not: it ends with the `DONE` of the instructions you named. Wait again for `takenOverBy.task` as long
  as there is one.
- **To look it up later**, use `read --view room`, `status --instruction`, or `dot list --job <job> --worker <old id> --include-retired`. The
  instruction of a new worker has `takesOver`.
