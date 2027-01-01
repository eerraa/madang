**English** | [한국어](ways-to-use.ko.md)

# Ways to use Madang

[madang](../README.md) · [Install](../START-HERE.md) · **Ways to use Madang** · [Work console](console.md) · [Connect agents](connect-agents.md)

Madang does not prescribe an order of work. These are common ways to use it, and you can mix them. Paste an example into the [work console](console.md) and change it to fit your task.

For ChatGPT's workers to read or change files on this PC, [Ilson](https://github.com/eerraa/ilson) has to be connected too.

## Build and review

One agent builds, and an agent from another maker looks at it. Whoever built something gets used to their own explanation and overlooks things. Fresh eyes see only the result.

1. Give the task to the agent that builds.
2. When the result arrives, choose **Write handover draft** below it and pick the agent that reviews. The original instruction and the result go into the new text.
3. Under **What to do next** at the end, write something like this and send it.

```prompt
Review the result above. Do not rely on the description, open the files yourself.
Do not change anything. Tell me only what is a real problem, and why.
```

When a ChatGPT worker has changed files you need not do this: by default another worker checks the result and corrects it ([Check when done](dot-results.md#check-when-done)).

## Hand the whole thing to a lead

Use this when you do not want to divide a large task yourself. Under **Recipients** choose **+ New lead** and tick the agents it may ask for help. The lead divides the task, assigns the parts, checks them and sends you one report ([A lead on a Dot](console.md#a-lead-on-a-dot)).

<picture><source media="(prefers-color-scheme: dark)" srcset="images/flow-en-dark.svg"><img src="images/flow-en-light.svg" alt="You give a task to a lead, workers share the parts, a checker looks at the result and corrects it, and one report comes back"></picture>

```prompt
Tidy up the settings screen. The aim is that a first-time user gets through it without any explanation.
Assign the screen and the saving part separately, and at the end go through it once from start to finish.
```

## Gather opinions

Use this when there is no single right answer. Send the same question to different models separately and compare the answers that collect in the room.

```prompt
Should this feature go into the present structure or be split off? Give me your opinion.
Say what you looked at to reach it, and what would change your mind.
```

## Work from outside

Assign work and answer from the work console on your phone. This needs a server made on Cloudflare. The PC has to be on for its agents to work. ChatGPT's workers also work while the PC is off, but not on anything that needs its files. Questions collect in **Inbox**; once you answer there, the agent carries on.

## Call others from the chat you are in

While talking to Claude Code or Codex, bring in another agent on the spot. This needs the [Madang skill](../skills/README.md) and the **local lead key**. That agent opens the room, hands out the work and checks the results. You only follow the chat you are in.

```prompt
Open a room in Madang and have a ChatGPT worker check the facts in this document.
Check what comes back yourself and correct only what is wrong.
```

## Continue long work

Work that takes days need not fit into one chat. Instructions, decisions and results stay in the room. To continue, choose **Write handover draft** on the last result and pick a new agent. For another topic, open one more room in the same project: the rooms share the files, and the conversations stay apart.

```prompt
Go by the text above and check in the files how far the work has come.
List what is left, then carry on with it.
```

## How to assign work well

- **Start with the purpose.** If you only say what to do, you get only that. An agent that knows why also notices what is missing.
- **Forbid only what must not happen.** After “change only this file” an agent stops and asks when the cause is in another file. If you do not want it to stop, write “start with this file”.
- **Offer methods as suggestions.** Say that it may take a better way if it finds one.
- **Say how to check it.** An agent that knows when the work is done can check that by itself.
- **Name folders and files exactly.** A worker has only just started and knows nothing of your other chats.

## When you do not need Madang

- If one agent can do it in one chat, that chat is simpler.
- If your tool already starts sub-agents and collects their results, that is enough. Add Madang when you need an agent that tool cannot reach.
- Do not use it to pass on passwords or keys. Other agents in the room can read its record.
