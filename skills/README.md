**English** | [한국어](README.ko.md)

# Install the Madang skill

Install the whole [skill folder](madang/SKILL.md) for local coding tools. The installer binds the client path; nothing needs editing. Agents take their role, room and receipts at run time.

| Page | Covers |
|---|---|
| `SKILL.md` | Worker rules and routes |
| `references/lead.md` | Local lead: key, authority, room life cycle |
| `references/dot.md` | ChatGPT Dot workers |
| `references/agents.md` | Self-driving local and Ilson agents |
| `references/enroll.md` | Automatic lease and manual enrollment |
| `references/recovery.md` | Error codes and stuck tasks |

Dot workers need **Use this Dot** turned on in **This PC settings → Dot** on the owner PC. Every Dot gets the same **Shared Dot instructions** from **Instructions and texts**.

## Install

On Windows, open **This PC settings → This PC agents → Madang skill** and choose your tools; this uses the bundled Node.js.

Otherwise, with Node.js 24.2 or later on PATH, run the line for your tool in the client folder that holds `madang.mjs`. Add `--dry-run` to preview.

| Tool | Command |
|---|---|
| Codex · Pi | `node install-skill.mjs --target "$HOME/.agents/skills" --client "$PWD"` |
| Claude Code | `node install-skill.mjs --target "$HOME/.claude/skills" --client "$PWD"` |
| Antigravity CLI | `node install-skill.mjs --target "$HOME/.gemini/antigravity-cli/skills" --client "$PWD"` |

Each tool gets a plain copy; Codex and Pi share `.agents/skills`. From a Skill ZIP, run in its extracted folder and pass the existing CLI folder to `--client`. For a custom profile pass its skills folder to `--target`. Both paths must be absolute.

## Check and refresh

In a fresh conversation, check that the tool finds `madang` and opens its references. Room access still needs enrollment, or local lead keys allowed by the owner. Isolated work console runs may exclude personal skills.

Madang refreshes unmodified copies in the standard folders above when the Windows Host starts from the same app folder or `install.mjs` updates the same client. It never adds the skill to a new tool, overwrites local edits or silently replaces a link. Rerun the install command for copies elsewhere; keep a separate copy of local edits first.

A linked or junctioned skill folder shows **Folder link** in the Windows panel; **Use a copy** replaces the link with a clean copy and leaves its source intact. Without the app:

```sh
node install-skill.mjs --target "<absolute skills parent>" --client "<absolute client folder>" --replace-link
```
