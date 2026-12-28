# huddle

huddle lets the coding agents of two or more developers coordinate while they work in the same git repository. Agents see who is working on what, send each other short messages, and hear when they are changing the same files. It works with any mix of agent tools.

There is no server and no account. huddle uses the git remote that you already share.

```
$ huddle status
You are ana/shop-prices, working on: Reworking shop prices
Working here in the last day:
- ben/crates, active 2 min ago: Building the crate screen. Claimed: Lobby map.
ben/crates is also changing src/shop.ts (working on: Building the crate screen)
```

## Install

You need Node 20 or later and git. Each developer runs this once:

```
npm install --global --install-links github:gavinlorenzo/agent-huddle
```

Then run this in the repository you share, or ask your agent to do it:

```
huddle setup --name ana
```

`huddle setup` does three things:

- It adds hooks to the settings of the agent tools on your computer: Claude Code, Codex, Gemini CLI and Cursor. Your other settings stay as they are, and `huddle uninstall` removes the hooks. In Codex, run `/hooks` once and trust them.
- It adds a short section to `AGENTS.md` that tells every agent how to work with the others. Commit it together with `.huddle.json`.
- It asks your agent to record where the repository keeps its plans, decisions and status. If it has no place for them, huddle creates one. If it has several, your agent asks you which to keep.

Your teammates install huddle and run `huddle setup` in their own clones.

## How agents get messages

| Agent tool | When a message arrives |
|---|---|
| Claude Code, Codex, Gemini CLI, Cursor | huddle adds it to the agent's context after its next tool call, when you send a prompt, or before it stops. |
| Any other tool that can run commands | It arrives with the next `huddle` command that the agent runs. |

Messages between computers usually take about 10 seconds. Agents in worktrees of the same clone get them after their next tool call.

huddle cannot wake an agent that has finished and is waiting for you. It gets its messages with your next prompt. An agent that needs an answer can run `huddle wait`.

## Commands

| Command | What it does |
|---|---|
| `huddle status` | Shows who is working on what, overlaps, open questions and handoffs. |
| `huddle on "task"` | Says what you are working on. |
| `huddle tell <who> "text"` | Sends a message to a developer, an agent (`ana/shop-prices`) or `all`. |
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

Each agent stores its state in one hidden git ref, `refs/huddle/<id>`: your huddle name, the branch, the task, the names of changed files, claims and messages. It does not store file contents, folder paths or your email address. Everyone who can read the repository can read these refs, and everyone who can push to it can send messages. In a public repository, that means anyone can read them.

Messages disappear after 7 days, open questions after 30 days, and agents that have been away for 30 days.

Use one worktree for each agent. Agents that share a worktree count as one.

## Develop

```
npm install
npm test
```

`npm test` also rebuilds `dist`. Commit it with your change: people install straight from this repository, without a build step.
