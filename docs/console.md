**English** | [한국어](console.ko.md)

# Work Console

[madang](../README.md) · [Host PC](console-host.md) · [Setup](setup.md) · [Connect agents](connect-agents.md) · [Work in a room](usage.md)

The **Work Console** is the server’s `/console` page: from a browser or phone, one owner picks rooms, sends instructions, approves requests and reviews results.
Installing Madang on Windows, first-time setup and **This PC settings** are in [Host PC](console-host.md).

<picture><source media="(prefers-color-scheme: dark)" srcset="images/console-done-en-dark.webp"><img src="images/console-done-en-light.webp" alt="The Work Console after a task: assign on the left, follow progress and history on the right"></picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="images/console-running-en-dark.webp"><img src="images/console-running-en-light.webp" width="300" alt="The Work Console on a phone while a lead waits for one part"></picture>

| Top bar | Use |
|---|---|
| Room and project switcher | Opens any open room, made in the console or on the command line; each has its own `#/room/<job>` address |
| **Inbox** | Questions, pending approvals, pending accepts, uncertain tasks and Dot requests that did not start across all rooms, each linking to its room |
| **Full history** | Every room the server keeps ([below](#full-history)) |
| **⚙ Console settings** | **This project and room** (**Permissions and approvals**, room management), **Connections and devices** (**Connect a Dot**, **Browsers and phones**, **Connect a PC**, connected PCs and settings requests, **Disconnect PC**), **My sign-in** (**Add a passkey**), **Preferences**, **Open This PC settings** |
| Device badge | This browser’s access; select it for an explanation ([Devices](#devices)) |

## Full history

Host-created servers have the console on. A self-managed server needs `CONSOLE_ENABLED` set to the string `"1"` (local: server-home `settings.json`, then restart; Cloudflare: deployment `vars`, then redeploy) and a first password from `node console-admin.mjs setup` ([Connect another PC](console-host.md#connect-another-pc)). History needs no PC runner or project.

**Full history** (Alt+H) lists console, CLI, closed and archived rooms; **Closed** finds closed rooms missing from **Projects and rooms**. The room with the latest message comes first. Search matches projects, PCs, room names and notes, not bodies. In a room, **Instructions** shows replies and completion reports and **Timeline** the original messages, 50 at a time. Browsing never changes delivery status. CLI rooms can also be created, annotated, closed once outstanding work is cleared and reopened here; rooms of a project are managed under **Projects and rooms**.

- **Dot filter:** pick a label under **Dot** (those connected now or that had workers here) to keep only the rooms and messages that a worker of that Dot sent or got. Matching is exact (`dot` never includes `dot1`) and applied before paging. Mail to `all`, such as the owner’s instruction, is left out: choose **Clear Dot filter** for full context, which **Mark reviewed** needs.
- **Availability:** each server shows its own records. Cloudflare history stays readable while the PC is off; a local server must be running. Only a device with **Assign and approve** sees this view. **Archived** rooms keep counts but no bodies; permanent deletion removes the room.
- **Separate records:** a direct ChatGPT conversation with a Dot stays in ChatGPT unless the Dot sent it as Madang mail. All Dot workers are in **This PC settings → Dot**.
- **Dot workers in a room:** the header’s **Dot workers** shows each [Dot worker](lead-cli.md#dot-workers) of this room, read-only (alias, **Dot › /root/…** path, effort, and the model as requested, **not verified**); **Workers** has state, attention and task counts, **Instructions** the tasks, and messages carry the alias. `check` and `retire` add no room messages. In a live room, **New instruction → Recipients** lists each Dot’s workers as their own rows ([Dot workers from the console](#dot-workers-from-the-console)); answering a worker’s open question or block wakes it like `dot send --answer`.
- **Completion colours:** a Dot worker’s `DONE` is green once the server has verified it against the current dispatch. A Dot-relayed `REPORT`, an unverified reply or a control instruction stays grey and cannot be marked reviewed. An unverified worker `DONE` sits in **Unverified DONEs · awaiting verification** and its task reads **DONE reported · awaiting verification**, never **Done**.
- **Mark reviewed** needs one valid completion linked to a direct instruction, with no open questions or later changes. It covers the current history; review again after new mail. Final acceptance and merging stay separate.

## Projects and rooms

A room is a conversation with your agents. A project is the PC folder they work in. Rooms of one project share its files; each keeps its own history and agent sessions, and a new room or fork copies no files. To start a separate conversation, choose **New room** on the card, enter a name and choose **Create room**. Once there are named rooms, the card’s button reads **Rooms**.

**No project** is the first project card for each PC that has this option turned on. The line below the title reads “Starts without choosing a folder”. Select the card to open it. Work runs in a separate folder that Madang prepares. A Dot works where Ilson lets it.

To add a folder project:

1. In **Projects and rooms**, choose **Add project** on the target PC and browse (up to 200 folder names per level). The list starts with the folders chosen under **Workspaces** on that PC; while the PC’s permission is **Full access**, all its drives come first.
2. Pick a folder, or **New project folder here** with one name. Creation needs an online PC and a registered browser with **Assign and approve**; it makes one empty directory and never overwrites. This works under Read only too.
3. The folder becomes a project and its main room opens. Agents start in this folder. For an additional room, choose **New room** (**Rooms** once named rooms exist), enter a name and choose **Create room**. Coordinate simultaneous edits.

A folder you choose yourself under **This PC settings → Workspaces** becomes a project whatever its name. **Also find Git repositories in subfolders** does not look inside folders whose name begins with a dot or is `node_modules`, `bin`, `obj`, `vendor`, `dist`, `build` or `target`; choose a repository in one of those yourself. Folders of the same name carry the name of the folder above them. A folder on a drive or network that is not connected leaves the list, returns once it is connected again and is marked under **Workspaces** meanwhile.

What agents may do is set under [Permissions](#permissions), not by folder or room. Moving a folder changes its project ID. Limits: 16 tools per PC, 64 models per tool, 200 listed folder projects, 64 presets.

Select **⋯** beside a folder project to manage it. Renaming it leaves the folder name and path on the PC unchanged. To manage a named room, open **Rooms**, then select **⋯** beside the room’s name. The main room closes or is deleted with its project. You need **Assign and approve**.

- **Close** keeps history. Reopening a project under **Closed projects** restores the rooms open at closing; reopen others under **Closed rooms**. Let running PC tasks finish and review open questions first: closing cancels queued PC tasks for good.
- **Delete** permanently erases the room’s conversations and task history once you confirm its name. Deleting a project removes all its rooms, closed ones included. Connected rooms that a lead made are not erased: they are closed and disconnected. PC files and local tool history stay; adding the folder again starts a fresh project.

### Rooms a lead made

**Open rooms**, at the top of **Projects and rooms**, lists the open rooms: those that wait for you first, then the latest. When very many are open, those not used lately are left out, and **Find in Full history** below the list finds and opens them. A room made by a lead on the command line carries **CLI**. You open it like any other, follow the work, answer questions, send instructions and close it.

- **While a lead is directing the room,** it gets its workers’ questions first. After 30 minutes without an answer, or with no lead, they come to your **Inbox**; you can answer in the room before that. A new instruction is confirmed once per room.
- **Project:** a new room goes into the project of the repository or folder its lead works in, made if needed. **Folder not allowed for this PC’s agents** on a project means that only ChatGPT Dots can work there until you add the folder in This PC settings.
- **Not connected to a project** on a CLI room means that it cannot call PC agents, only Dots. To call them, choose **Connect to a project…**. Such a room is visible only on devices with **Assign and approve**.
- **Change project…** changes the project, or ends the connection with **Not connected**. The room keeps its record and lead.

## Protecting the console

Keep `%USERPROFILE%\.madang\host` (local settings, credentials, execution records) private and out of synced folders. The server catalog holds PC, tool and project names, IDs, the PC’s permission, model choices and availability, never executable paths, account homes, arguments or project paths. Of a folder only the name is sent: folders of the same name carry the name of the folder above them, and a drive goes out as its letter. Messages, results and proposals can still reveal file contents and read-only access can read sensitive files, so use an isolated workspace or a dedicated Windows account.

### Devices

Everything new is let in by its number: a new browser or a new Dot shows six digits, and you allow it where you already are.

| New | Where you allow it |
|---|---|
| A browser on the PC that created the server | Nowhere: **Open the work console** in **This PC settings** registers it by itself after sign-in |
| Any other browser or phone | The PC that created the server, or a device registered with **Assign and approve** |
| A Dot in ChatGPT | The same two places, while [**New connection**](console-host.md#dot-connections-and-dot-workers) is open |
| Another PC | **Console settings → Connections and devices → Connect a PC** ([Connect another PC](console-host.md#connect-another-pc)) |

To register a phone or another browser:

1. Open the server address followed by `/console` and sign in with the master password or a passkey. **Console settings → Connections and devices → Browsers and phones** shows the address as a QR code; it holds the address only.
2. Name the browser and choose **Request registration**. Even room history stays hidden until it is allowed.
3. Within five minutes, open **This PC settings → Security and devices** on the server PC, or **Console settings → Browsers and phones** on a registered device with **Assign and approve**. If the number is the same, choose the access and **Allow**. The name comes from the browser that asks, so deny a request you did not make.

A registered device confirms with a passkey or the master password. This also works while the PC is off.

| Access | Tasks for PC agents | Tasks for Dots | Also |
|---|---|---|---|
| **View only** | — | — | Viewing history and results |
| **Ask and analyze** | Read only | — | Opening a folder as a project, and rooms |
| **Assign tasks** | As far as the [PC permission](#pc-permission) goes; none while it is **Agent default permissions** or **Full access** | Read only, and no answers to a worker that may edit or run | The above, attaching files and editing presets |
| **Assign and approve** (preselected) | As far as the [PC permission](#pc-permission) goes | As far as Ilson allows | The above and approving work, adding to a task at work, new browsers and Dots, connecting and disconnecting PCs, adding passkeys, new project folders, managing projects and rooms, **Full history** |

To change access, remove the browser and register it again. On the device badge green means allowed and red unavailable; it reads **No access** before registration and **Access unknown** when the browser cannot tell.

Only the PC that created the server changes the master password, deletes passkeys, locks and unlocks remote access and turns on **Passkey check on approval**. That check asks for your passkey at every manual approval, and new browsers and Dots are then confirmed with a passkey only.

- **Browser keys:** each profile signs requests with a non-extractable key in IndexedDB. A new profile or cleared site data needs a new registration; synced passkeys alone cannot register a browser.
- **Lost device:** **Lock remote access** in **Security and devices** blocks web access and pauses Dot and OAuth access; the same tab can disconnect every Dot at once. Then remove the device or connector and check the PC for work already running. After unlocking, web clients sign in again.
- **Lost or retired PC:** **Console settings → Connections and devices → Disconnect PC** cancels that PC’s active tasks on the server, deactivates its projects and deletes the presets and folder registrations the server keeps for it. Files, folders and This PC settings on that PC stay untouched; check there whether work already running stopped.

### Password and recovery

The master password signs you in to the console and confirms a new browser or Dot that you allow on a registered device; a passkey does both as well. The PC that created the server does not ask for it. You set it once in the first-time setup, with 16–128 characters; **Make a random password** fills in and copies 32. Madang never shows it again, so save it in a password manager.

- **Forgotten password:** set a new one under **This PC settings → Security and devices** on the PC that created the server. This signs out every device and removes passkeys and registered browsers. Dots stay connected.
- **New or erased PC:** its key lies in `%USERPROFILE%\.madang\host`. Without it, a Cloudflare server can be taken over by signing in to the Cloudflare account that holds it: **Create a new server → Sign in to Cloudflare → Take over a server that is already there → Find Madang servers**. This signs out every device and removes registered browsers; Dots, rooms, passkeys and the password stay.
- **Passkeys:** add one under **Console settings → My sign-in → Add a passkey** on a device with **Assign and approve**.
- **Staying signed in:** A registered browser signs in again after 90 days without use or one year after signing in. Removing the device or **Lock remote access** ends it at once. On [servers without the Windows app](#servers-without-the-windows-app), where browsers are not registered, a sign-in ends after two hours without use or twelve hours in all.
- **Password protection:** Failed passwords are limited to five per IP per 15 minutes and 50 in all per day. The server stores a randomly salted PBKDF2-SHA256 verifier.

### Servers without the Windows app

A server that you deployed with commands only has no PC program to compare numbers on. There the master password is the only key: it signs in every browser and connects Dots, and browsers are not registered. Run `node console-admin.mjs setup` on the PC with the root key and set the password in the page that opens within ten minutes; running it again replaces a page that expired. You can choose 12–128 characters or take the 32 random ones. **Console settings → My sign-in** changes the password later. Until it is set, `OWNER_PASSPHRASE` works for connecting Dots only.

`node console-admin.mjs revoke` signs every browser out and removes their passkeys. The master password, connected Dots and running work stay. To turn the console off, set `CONSOLE_ENABLED` to `"0"` and restart or redeploy; mail and Dot connections go on working. A server made with the Windows app refuses `setup` and `revoke`.

## Permissions

What an AI may do on a PC is set in one place only, depending on who does the work.

| Who works | Where it is set | What it covers |
|---|---|---|
| PC agents | **This PC settings → Permissions** on that PC | Every project and room of that PC |
| A Dot in ChatGPT | That Dot’s connection in [Ilson](https://github.com/eerraa/ilson) | Every worker of that Dot |

A folder is only where work starts. Projects and rooms have no permission of their own.

- **A narrower PC permission does not hold a Dot.** Narrow what the Dot may do in Ilson.
- **Changing it:** save the PC permission at that PC, while no task is running. A narrower one cancels waiting tasks and unused approvals. A wider one gives nothing more to tasks already sent.
- **A device with less access** gets only that much done ([Devices](#devices)).

### PC permission

The present one stands under the name of the PC in **Projects and rooms** and in a room’s **Permissions and approvals**. It starts as Read only, and you choose again from Read only when the PC moves to another server.

| PC permission | What the agents do | What the owner approves |
|---|---|---|
| **Read only** | Read and analyze | — |
| **Ask before starting** | Propose changes, which Madang checks and then runs | Each start and every change |
| **Ask before editing** | As above | Every change |
| **Approve key actions only** | As above | Deletions, git pushes and deploys |
| **Madang-checked · runs without approval** | As above | Nothing, not even deletions, git pushes and deploys |
| **Agent default permissions** | Edit and run directly, by the rules of their own tool | What the tool asks about |
| **Full access** | Do directly whatever the Windows user can | Nothing |

- **At the four Madang-checked levels** an agent works read-only and proposes one change. With a Git repository root as the project, that can be one replacement in a source or document file that is as committed, up to 12 such files to delete, a push of the current branch’s commit to the HTTPS origin without force, or a deploy. Shell commands, builds, commits and new files need **Agent default permissions** or **Full access**.
- **To deploy**, give the PC-side setting `deploy` a `target` name and as `executable` the absolute path of a trusted program outside the projects. The program receives only the commit ID, so it must check target and commit itself.
- **Approving:** review the target, proposed change and expiry, then approve once or deny. An approval holds for that exact plan and for at most ten minutes. Summaries may include paths, commit IDs and original and replacement text, so keep sensitive values out of proposals.
- **Ask before starting** asks once per instruction or answer, including the files it reads.
- **External integrations:** MCP servers and plugins could act unchecked, so **Read only** and the four Madang-checked levels switch them off. Antigravity then works on a temporary copy, which can omit hidden files, large files and build output. **Agent default permissions** and **Full access** follow each tool’s settings and may reach outside services. To prevent that, give the agent a separate **Settings folder**, or for Codex enter `--config` and `mcp_servers.dev.enabled=false` on separate lines under **Extra launch arguments**.

### Agent default permissions and full access

The tools edit and run on the PC themselves. **Madang does not check pushes, deletions or deploys here**, and agents can reach beyond the project folder. Only a device with **Assign and approve** can give them work; a task that only reads also works from one with **Ask and analyze**. Start a new conversation after changing to or from these permissions.

| Runner | Read only | Agent default permissions | Full access |
|---|---|---|---|
| Codex | `read-only` | `workspace-write` | `danger-full-access` |
| Claude Code | `dontAsk` with only Read, Grep and Glob | `auto` | `bypassPermissions` |
| Antigravity CLI | Sandboxed `plan` on a temporary copy | Sandboxed `auto` | `auto` with `--dangerously-skip-permissions` |
| Pi | Only `read,grep,find,ls` | Built-in tools; project file edits run, other paths and `bash` go through the Madang approval extension | Direct use of built-in tools |

- **Agent default permissions:** Codex edits inside the project folder right away and asks for approval beyond it and for the network. Claude Code asks only for what its `auto` mode asks about. Both tools can perform actions without prompting. Antigravity CLI asks each time for what goes beyond its sandbox.
- **Pi** does not trust settings that a project brings along (`--no-approve`). Under Agent default permissions the Madang extension checks every `bash`, `write` or `edit` call: a regular file inside the project is edited right away; outside paths, ambiguous paths, links and every `bash` call need approval. If the extension fails to load, the task does not start.
- **What a tool asks about** is summarized to the server for display (possibly commands, arguments, paths and file changes), and the approval covers that single request. One that cannot reach the console is declined with the reason.

This is what **Full access** means. Turning it on is confirmed once more at that PC.

- Agents also read, change and delete files outside the project, saved sign-ins and Madang’s own data folder included. They can install programs and use the network, but are never elevated to administrator.
- The console can open almost any folder of that PC as a project, and a device set to **Assign and approve** sees the folder names of all drives. Other devices cannot browse folders meanwhile. Not listed are the data folders of Madang and Ilson, and network folders that you did not choose under **Workspaces**.
- Commands already run, file changes and data sent elsewhere cannot be undone.

## Instructions and review

Choose a room and recipients, then send a short request such as “Reply with your label and the project name.” Each recipient gets a separate instruction; a note wakes nobody. Neither is private from readers of room history. Dot workers, however, can read only their own inboxes.

**History** shows the newest 20 messages (or 50 or 100, as you choose). Open questions, work under way and instructions that did not start are there however old they are.

- **Long or cut messages:** a long instruction shows its title and first lines, and **Show all of it** opens the rest. For truncated messages, use **Full history**.
- **Older messages:** **Show … older messages** at the end loads one page further back at a time. What you are reading there stays in place when more than a page of new messages arrives, and **Show the messages in between** marks where some are missing.
- **One task by itself:** **Interim report #…** or **Show result** on a task card opens its instruction, reports and questions. **← Back to the room** or the browser’s Back returns.
- **One participant:** press a name on a task card or under **Participants** to keep only that participant’s messages among those loaded; for a lead they include the parts it gave out. **Show all** brings the others back.
- **What needs you:** a Dot task that could not start stays under **need you** for a day, with the reason. What needs your approval stands by itself under **Waiting for approval**.

**Participants** lists this room’s live Dot workers, room agents and PC agents or Dots that have sent or received mail here. Dot workers are grouped by Dot. A setting that most of them share is shown once beside the name of the group, and a worker’s row shows only what differs. If an `ultra` worker has started subagents, a line such as **2 subagents · 1 at work (as of 7:12 PM)** stands below it and opens to their names and states. It is the list the Dot gave when Madang last asked. An unused room hides the panel.

On a phone, switch between **Latest** and **Write**. While you read, only the rows with **Projects and rooms** and the name of the room stay at the top; scroll to the top for the other buttons. **↑ new message** returns to the top, and a reply’s **#number** opens the original.

- **Attach files** with the button below the text box, or drop or paste them into it: up to 5 at once, 10 MB each. When you send, each file is saved under `.madang-files` in the room’s project folder on the PC, and its path is added to the end of the text, where a PC agent or a Dot worker that can read the PC opens it. The text can be 16 KB long with these paths; if it is longer, the page says by how much. The server deletes its copy once the PC has the file, or after ten minutes. Git ignores the folder; delete it when you no longer need the files. This works under Read only too. It needs the PC online, a room in a project, and a device with **Assign tasks** or **Assign and approve**. For a larger file, keep it on the PC and write its path.
- **Keep the PC awake** with Host running. An idle Host checks in about every 40 seconds with a connected remote server’s wake channel, every 15 seconds without it, and every 1.5 seconds when its local server is online. Local tasks can wait up to 24 hours to start; each model turn is limited to 60 minutes.
- **Delivery vs. result:** a webhook receipt confirms delivery only; only a linked DONE from the intended agent is a result, and acceptance is separate. Answering a QUESTION resumes only the session created for that instruction, never an existing T3 conversation.
- **Continuing a PC agent:** with one PC agent selected, **Continue** is the default when its latest instruction is complete and resumable, keeping session, model and reasoning level; the picker offers its 12 most recent conversations in this room, across Host restarts. If the program no longer has the conversation, the task is done in a new one that knows only its last result, and the answer says so. Several recipients get separate new instructions. **New conversation** starts over; **Branch** opens a separate session with the same history and shared files (Claude Code streaming JSON and Codex App Server both fork).
- **Usage and drafts:** token, cache and context usage show when reported; resuming does not guarantee a cache hit. **Draft summary request**, **New from excerpt** and **Write handover draft** only prepare drafts.
- **Withdrawal** supersedes an instruction and stops queued work; Host requests cancellation of running work on sync, but completed changes remain. If execution is uncertain, check the journal and session before requesting another run. Never relaunch only because a reply is late.
- **Offline PC:** double-click `Madang.exe` in its app folder (or open `madang://settings/home` if registered) and choose **Overview → Check again**; check the project folder or the tool’s executable and home. Let active tasks finish before saving PC settings.

## Workspaces and assignees

A room keeps one task’s history; each assignee keeps its own model conversation. Work for a Dot goes to a [Dot worker](#dot-workers-from-the-console), and the PC cannot verify that its earlier cloud context survives. To hand over, choose **Write handover draft** on a result and review goal, decisions, file versions and open questions; a handover moves neither permissions nor a model session. Acceptance covers one result and review evidence only the snapshot reviewed, so check each new result.

## Dot workers from the console

You need a reachable server, a subscribed Dot with **Use this Dot** on and a device that may assign tasks ([ChatGPT](setup.md#chatgpt)). The project Host and Ilson can stay offline. The Dot itself takes no task from the console: it describes your text in one line and [starts the worker](lead-cli.md#how-work-starts), and the worker gets its task from Madang. For the workers of all rooms, open [This PC settings → Dot](console-host.md#dot-connections-and-dot-workers) on the server PC.

**New instruction** opens with two rows, and usually one is chosen already, so you can write at once.

- **Continue with ultra-1:** the worker that finished last does the next task in the same conversation. If its result was corrected in the check, it gets that report too.
- **New worker of dot1:** a worker that knows nothing of earlier tasks starts afresh. While the last worker is still at work this row is chosen, and below it you can choose **Add to the task of ultra-1**.

While a result is being checked you can already write the next task; you can send it once the check is done. If your last task went to a PC agent, nothing is chosen: pick from the list yourself.

- **Show other recipients** opens the whole list, which folds again after your choice. Each Dot has its own box with its workers and how many are open in all rooms, at work and idle. A Dot with **Use this Dot** off stays folded under **Show … unavailable**.
- **How many at once:** Madang sets no limit of its own. ChatGPT decides how many workers of a Dot may work at once (usually six), and idle ones do not count. A worker with the reasoning level `ultra` may start subagents, and each one at work takes a place too.
- **Ending workers:** **End … idle** ends those of this room. **Show Dot workers** above the record lists the workers of every room with their room, state and subagents, and you can end them there. Folded at the bottom are up to 20 workers that ended lately, with when and why.

| Row | What it does |
|---|---|
| **+ New worker** | Spawns a clean [Dot worker](lead-cli.md#dot-workers) and gives it your text as its first task. Choose the model and reasoning level in the panel below (`max` unless you choose another); it is named `<effort>-N`. When it can’t be chosen, the row says why in words: not exactly one Dot connection, connection problem, no active subscription (send the subscription request once in ChatGPT), switch off or expired room. |
| **+ New lead** | Spawns a worker that divides the task, has other Dot workers or agents on this PC do the parts, checks what comes back and reports once ([A lead on a Dot](#a-lead-on-a-dot)). |
| An idle worker of this room | Sends your text as its next task, for example `6.2-astra · high · Idle`. It takes no new task while its result is being checked. It ends after 7 days without a task, and on the last day its row says when. **Managed by lead** marks a worker controlled by a local lead. |
| A busy worker | Always shown. It takes no other task, but when its row says **takes additions** you can choose it and add to the one it is at (**Adding to a task** below). Its state reads **Working out the request**, **Starting · …**, **Dispatching**, **Working · #task** (goes to the task), **Waiting for answer** or **Blocked** with **Answer**, or **Outcome unknown** (use **Ask status**). **No word since …** is added after 30 minutes without mail about the task and without an action on the PC, here, under **Participants** and in **Tasks**. The worker may still be at work. Madang then asks the Dot itself; a worker whose turn has ended without a `DONE` shows **Stopped without a final report** or, when ChatGPT ended it before it opened the task, **Ended as it started** with **Error from ChatGPT** on the task if the Dot saw one: [A quiet worker](lead-stuck.md#a-quiet-worker). |
| **Ask status** · **End** | Asks for a worker’s runtime status, or ends the worker. Unfinished work is cut off without a result only after you confirm. When you end a worker at work, ChatGPT is asked to stop it and its subagents too. Files already written stay. |

- **One target at a time:** a worker row, new or existing, is exclusive. Choosing it clears the other recipients and hides presets; choosing any other recipient clears it. **Note to the room** never uses it.
- **Requested values only:** model and reasoning level are requests Madang cannot verify (**not verified**), and every worker shares the Dot’s ChatGPT connection (OAuth).
- **Task scope:** just write what you want done. The Dot reads your text and describes it as one line saying what the worker may read, change and run, and the worker gets your text with that line. It may read the whole project and use Ilson’s skills and MCP tools. For an edit it changes whatever the purpose needs, also in files you did not name, and nothing else; a limit such as “only this file” is kept. If you write the line yourself under **Write the task scope (optional)**, the Dot sees only that line; say in it how far the worker may read and whether it may use Ilson’s skills and MCP tools, because it takes what the line leaves out as forbidden. If your instruction names a full path that the line leaves out, the page says so before you send. Whatever the scope says, a worker can do no more than Ilson allows. Answers keep the scope of their task.
- **Folder:** if the project has a folder, the panel below shows its full path as **Project folder**, and the worker gets that path too. New files go there as well. If a worker could not put them there, the first sentence of its result says where they are. If no path is shown, write the full path in your text.
- **Check when done:** once you pick a Dot worker, the panel below shows the present [**Check when done**](dot-results.md#check-when-done) of its Dot and what it means. Tick **Take this result without a check** to leave it out for this task only. Change it on the server PC in **This PC settings → Dot → Check when done**; on a PC, **Open the setting** goes there.
- **What became of it:** **Tasks** shows **Working out the request**, then **Started**. **Task scope** on the card opens the whole line the Dot wrote. With **Question**, **Not enough permission**, **Could not work it out** or **Could not start** nothing was started and your text is kept: **Edit and send again** puts it back in the box.
- **No free place:** ChatGPT usually lets six per Dot work at once, subagents included; idle ones do not count. When it takes no more, a new worker, a next task or an answer shows **Waits for a free place** and nothing is lost. Do not send it again: Madang asks again when other work of that Dot ends, and now and then besides, for up to a day. If there is no place although Madang knows of fewer than six workers at work, the card says who has the places: subagents of a worker, workers that were ended but are still at work, or agents outside Madang. Without a recent list from the Dot it only says **An agent that Madang does not know of may have a place**.
- **A Dot that does not answer:** when ChatGPT accepts the signals for a Dot but nobody has answered for five minutes, its box says so, with the time and how many requests wait, and a task its worker was doing shows **Dot: no answer** instead of **Working**. The Dot may have reached its daily limit: write one line in its ChatGPT chat to find out. A new worker, task or answer then shows **Waits for the Dot to answer** and starts by itself once the Dot answers, so don’t send it again. When ChatGPT does not accept the signals, the box says that the connection is at fault ([When the whole Dot is silent](lead-stuck.md#when-the-whole-dot-is-silent)).
- **What it is doing now:** while a worker is at work, its card in **Tasks** and its row under **Participants** show what it did last on the PC, for example `just now · editing files (parser.ts) · 61 calls`, renewed a few times a minute while the page is open. The Madang app on the PC reads it from the log of Ilson's tools, so the worker is neither asked nor slowed down. Only the time, the number of calls, the kind of action and the bare name of a file, program, MCP server or skill leave the PC, never a path, a command or an output, and the server keeps them in memory only. Nothing is shown with a local server, when the PC with Ilson has no Madang app running, or when ChatGPT does not tell which worker a call comes from.
- **Sending:** the button reads **Spawn worker and send**, **Send to the lead**, **Send to <alias>** or **Add to the task**, and the console sends one request with its own ID ([Work Console Dot workers](reference.md#work-console-dot-workers)). If the outcome is unknown after a network or server error, **Retry same request** resends the same ID and content, so the task never runs twice; don’t write it again. A refusal such as `worker_busy`, `room_closed` or `binding_drift` says why and keeps your text.
- **Adding to a task:** choose a worker at work under **Recipients**, or press **Add to it** on the card of its task, then write up to 4 KB and send it. This neither wakes nor stops the worker. It gets your text with its next report, or before it ends at the latest, and stays within the scope of that task. **Added** on the card shows the text and whether the worker has it. If the task has ended or changed before you send, nothing is added and your text is kept. What you add while a result is being checked goes to the checker. A worker that waits for an answer or has stopped, and a checker that is only just starting, take no additions; the row says why and what to do instead. This needs a device with **Assign and approve**.
- **Result:** when [**Check when done**](dot-results.md#check-when-done) is on for this Dot (the default), the task card says **ultra-1 is done · its result is being checked** once the first result is in. **Show result so far** opens what there is until then. When the task is finished, the card says **corrected in the check** or **checked: nothing to fix**. In the record the checker is always **ultra-1’s checker**, and what Madang sent it is under **Text sent to the worker**. A task that only reads, or whose worker reports that it changed nothing, is not checked. If the check does not finish, the result so far stands, and the card says so.
- **Going on:** **Continue with ultra-1** on the card of a finished task, or on its result, chooses that worker and goes to the text box. If the worker has ended, the button reads **Give it to a new worker**. An address that begins with `https://chatgpt.com/` in a result opens in a new tab.
- **Console and lead together:** a worker a lead spawned appears here and takes tasks from here too. One spawned here appears in `dot list` and takes `dot send` only for a lead that directs this room. While a task from either side runs, a new one from the other gets `worker_busy`, but both can add to the one at work. End workers here or in [This PC settings → Dot](console-host.md#dot-connections-and-dot-workers). Madang asks for it to be stopped, but cannot verify that the runtime did.
- **Inbox code used twice:** a worker opens its inbox with a one-time code that the Dot passes on. The mark means the code was offered again after its first use; Madang refused it. Another agent on the Dot may have used the code first, so end this worker and use a new one ([Dot connections](reference.md#dot-connections-oauth)).

### A lead on a Dot

A lead is a Dot worker in charge of one task of yours. It divides the task, has other workers do the parts, checks what they return and ends with a single report. Use one for work that is large for a single worker or falls into separate parts. For a small task **+ New worker** is faster and uses fewer workers.

1. Under **Recipients**, choose **+ New lead** on a Dot.
2. Under **May ask for help**, mark whom it may give parts to. Its own Dot is always included; other Dots and the PC agents of this room (**· PC**) only when marked.
3. Write what you want done and send it.

Once the lead has asked for parts, the task card says **Waiting for 2 parts**, and **Parts** has a line for each: who does it, what for and how it stands. Open a line to read the whole report. When all parts have ended, Madang lets the lead go on.

- **How many:** three parts at a time and twelve per task. A Dot worker on a part runs with the lead’s model and reasoning level and takes one of the places ChatGPT gives the Dot. If ChatGPT has no free place for that Dot, the part waits, for an hour at most, and Madang asks again when another worker of the Dot is done. An accepted start control that the Dot never takes up is withdrawn after 15 minutes.
- **Permission:** a PC agent goes by the PC permission, a Dot worker by what Ilson allows ([Permissions](#permissions)). If the lead’s own task only reads, its parts only read too. A worker on a part cannot hand it on.
- **Results:** the lead may ask for a part’s result in [a given shape](dot-commands.md#a-result-of-a-given-shape). Madang checks that for Dot workers, not for PC agents.
- **PC agents:** the part runs on the PC like a task you send that agent yourself, with the model and reasoning level set on the PC. One agent gets one part at a time. If the PC permission is **Ask before starting**, it asks here too, and the card says **Waiting for your approval** until you decide. If the PC is offline, the part cannot start. Even on an online PC, an assigned part with no start report expires after 15 minutes or at its earlier deadline. An agent that only reads may not see beyond the project folder of this room. For files in another folder, give the task in the room of that folder’s project.
- **Stages:** a lead may have a stage of longer work done in a room of its own in the same project. Madang opens that room, the part names it, and **Open** leads there. It never uses a closed room or one that another lead directs.
- **Work plan:** in a project, a lead writes down what goes on after its task: goal, stages, decisions, next step. The next lead, on a Dot or on the PC, gets this plan and what was finished since. You read it under **Projects and rooms**, in the project’s list of rooms (needs **Assign and approve**).
- **Questions:** what a worker on a part asks is for the lead to answer and does not reach your **Inbox**. The lead asks you only what it cannot settle.
- **When the Dot declines:** if the Dot does not start a part, its line says **Declined by the Dot** and the lead hears of it. If the Dot does not continue the lead, the card asks for you: **Answer** lets the lead go on.
- **Ending:** when the lead reports, or when you end it, Madang ends its part workers and withdraws unfinished PC work. Before you confirm, it says how many workers end with it and how many of them are at work. If other workers would end with it by the time you press, or one of them is at other work, nothing ends and it asks again. Check on the PC before reassigning: cancellation does not undo changes or prove a running process stopped. A worker already on a new task of yours stays.
- **Check when done:** when it is on, a checker looks at the lead’s result as a whole and corrects it. The parts are checked by the lead, not one by one again.
- **Where it is missing:** a device with **View only** or **Ask and analyze** and a Dot with **Use this Dot** off have no such row.

## Import PC harness review

On the owner PC, check that the completed audit came from a trusted external harness and that you selected the right room, then import a compatible JSON audit such as `approved-review.json`.

```powershell
Get-Content -Raw -Encoding UTF8 -LiteralPath ./approved-review.json | node console-admin.mjs review console/demo --stdin
```

The importer checks that snapshot, round, checks, independent review and acceptance record agree, and sends the room only the snapshot and plan hashes, round and counts. It is an owner PC report: the server neither reruns checks, certifies current files nor accepts any other instruction. Use only trusted input.
