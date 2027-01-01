# Self-driving agents

Use “Agents in a room” in `./docs/lead-agents.md` for host-specific syntax. Keep each agent in one room under a fresh label.

1. `node "./madang.mjs" agent add <label> --job <job> --bind <host:id>`. Never guess an ID. Without `--bind`, start only the intended agent until its first CLI call with `--as <label>` claims the key. If the add receipt is lost, check `agent list`; do not issue again.
2. Give its host `agent brief <label> --job <job>`. For Ilson, bind `ilson:<connection UUID>/<agent id>`, add `--via ilson`, confirm the exact grant and use the same client home (“Named mail commands” in `./docs/connect-agents.md`).
3. `send --job <job> --to <label> --kind INSTRUCTION --crid <id> --body-file <file>`; resume that session in its host. A host wait proves nothing.
4. After acceptance or withdrawal, confirm any Ilson access ended. Remove only the single-room agent key (`agent remove --job <job> --key <keyId>`); verify `revoked: true`. Do not widen a key. A refused or revoked key needs owner review, not a new identity.
