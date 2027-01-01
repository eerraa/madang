# Recovery

Use `error`, `hint` and `next` for the command that failed. More: `./docs/lead-stuck.md`. Neither refusal nor timeout is completion. Get the owner's approval before replacing a missing, failed or retired worker.

- Never resend to a silent Dot or spawn a replacement just because it is quiet. A queued start or task resumes by itself. For an uncertain worker use `dot check --job <job> --worker <alias|id>`; do not overlap work until you have checked the actual effects.
- `quiet` means it may still be working. Read its latest `REPORT` in the handover. `stopped` means the turn ended without a result, and nothing wakes it, not even `--add`: inspect the work, [retire it](dot.md), then hand over only what remains.
- ChatGPT at times refuses a harmless worker call. The worker itself decides on another try or another way. If it stops all the same, correct what caused it (a clash in the brief, a missing path, another tool) and answer it, or do that step yourself. Ask the owner only if it needs more permission.
- For a local agent, withdraw with `send --job <job> --to <label> --kind NOTICE --supersedes <id> --crid <id> --body "<why>"`. Withdrawal does not stop running work; verify it stopped before reassigning. A Dot task must instead be fenced by retirement.
- If close fails, its answer lists what is open. Settle the mail and waits, wait for the `workers` that are starting or at work, and retry the close.
