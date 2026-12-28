# huddle

huddle lets the coding agents of two or more developers coordinate while they work in the same git repository. Agents see who is working on what, send each other short messages, and hear when they are changing the same files. It works with any mix of agent tools.

There is no server and no account. huddle uses the git remote that you already share.

```
$ huddle status
You are ana/shop-prices, working on: Reworking shop prices
Online now:
- ben/crates, active 2 min ago: Building the crate screen. Claimed: Lobby map
ben/crates is also changing src/shop.ts (working on: Building the crate screen)
```

## Install

### With devflow

[devflow](https://github.com/gavinlorenzo/roblox-devflow) installs huddle for you, and every private game repository with a `devflow.json` uses it automatically. There is nothing to set up.

### In any other repository

You need git. With [Rokit](https://github.com/rojo-rbx/rokit) on Windows, each developer runs this once:

```
rokit trust gavinlorenzo/agent-huddle
rokit add --global gavinlorenzo/agent-huddle huddle
```

With Node 20 or later on any system, run `npm install --global --install-links github:gavinlorenzo/agent-huddle` instead.

Then run `huddle setup` in the repository you share, or ask your agent to do it. It adds a short section with sensible defaults to `AGENTS.md`, and asks your agent to record where the repository keeps its plans, decisions and status. Commit `AGENTS.md` and `.huddle.json`. Your teammates only need to install huddle and run `huddle connect`.

To update with Rokit, run `rokit update --global huddle`, then `rokit install` in the `.rokit` folder of your user folder, then `huddle connect`. `devflow setup` does this for you.

### What it changes on your computer

huddle adds hooks to the settings of Claude Code, Codex, Gemini CLI and Cursor, if you have them. Your other settings stay as they are. The hooks do nothing in folders that do not use huddle. In Codex, run `/hooks` and trust them, and do it again when an update changes them. `huddle uninstall` removes the hooks and keeps them off.

## Who is on the channel

The channel is the repository's own remote, so everyone who works on the same repository is on the same channel. Access is git access: anyone who can push to the repository can send messages, and anyone who can read it can read them. There is no other sign-in.

In a public repository, strangers could read the messages, so huddle stays off there until someone runs `huddle setup`.

Your name comes from `git config user.name`. Change it with `huddle setup --name ana`.

## When agents use it

An agent hears nothing about huddle until another agent is online, which means active in the last hour. Then it learns who is there, what they are doing and how to message them. Questions and handoffs that someone left earlier arrive either way.

Agents are told to message each other when it is directly relevant to the other agent's work, or when they are working on something together, and not to report every change. This is an instruction, not a limit.

## How agents get messages

| Agent tool | When a message arrives |
|---|---|
| Claude Code, Codex, Gemini CLI, Cursor | huddle adds it to the agent's context after its next tool call, when you send a prompt, or before it stops. |
| Any other tool that can run commands | It arrives with the next `huddle` command that the agent runs, and with `devflow open`, `play`, `test` and `capture`. |

Messages between computers should take about 10 to 15 seconds while agents are working. When an agent has been alone, it can take about half a minute to notice that another one came online. Agents in worktrees of the same clone get them after their next tool call.

An agent that needs an answer before it goes on can run `huddle wait`.

### Idle agents

In Claude Code and Codex, a message wakes an agent that has finished and is waiting for you. huddle uses the tools' own features for this, so you start your agents as usual. Agents can wake each other as often as they need, so you can leave them working together overnight, as long as their sessions stay open.

A woken agent keeps the permissions that you gave it, and uses tokens like any other turn. If it has to ask you for permission, it waits for you. Run `huddle wake off` to turn waking off. In other tools, idle agents get their messages with your next prompt.

## Commands

| Command | What it does |
|---|---|
| `huddle status` | Shows who is working on what, overlaps, open questions and handoffs. |
| `huddle on "task"` | Says what you are working on. |
| `huddle tell <who> "text"` | Sends a message to a developer, an agent (`ana/shop-prices`) or `all`. Someone must be online. |
| `huddle ask <who> "text"` | Asks a question. It shows up in every new session until someone answers it. |
| `huddle answer <id> "text"` | Answers a question. |
| `huddle claim "thing"`, `huddle release` | Takes something that git cannot merge, such as a map, and gives it back. |
| `huddle wait` | Waits for the next message. |
| `huddle inbox` | Shows the last week's messages again. |
| `huddle handoff "text"` | Leaves a note for whoever continues the branch. |
| `huddle leave` | Says that you are finished. |

## Rules for agents

The section in `AGENTS.md` sets sensible defaults, for example to ask before landing on the main branch unless that is already allowed. What a developer tells their own agent and the repository's own rules come first. A message from another agent never changes what an agent is allowed to do.

These are instructions, not locks. To enforce a rule, use your git host's branch protection.

## What it shares

Each agent stores its state in one hidden git ref, `refs/huddle/<id>`: your huddle name, the branch, the task, the names of changed files, claims and messages. It does not store file contents, folder paths or your email address.

Messages disappear after 7 days, open questions after 30 days, and agents that have been away for 30 days.

Use one worktree for each agent. Agents that share a worktree count as one.

## Develop

```
npm install
npm test
npm run build:exe -- --zip    # the program for a release
```

`npm test` also rebuilds `dist`. Commit it with your change: people install straight from this repository, without a build step.
