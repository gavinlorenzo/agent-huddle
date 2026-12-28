// Runs inside an agent tool at the start of a session, on each prompt, after each tool call and
// before the agent stops, and hands new messages to the model. It must be quick and never fail loudly.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describeAge, describeMessage, describeNews, isAround, openQuestions, take } from "./inbox.js";
import { type Agent, nameOf } from "./model.js";
import { flush } from "./outbox.js";
import { findRepo, type Repo } from "./repo.js";
import { agents, checkIn, writeFile } from "./store.js";
import { sync, syncInBackground } from "./sync.js";

export const TOOLS = ["claude", "codex", "gemini", "cursor"] as const;
export type Tool = (typeof TOOLS)[number];

type Moment = "start" | "prompt" | "tool" | "stop";
const MOMENTS: { [event: string]: Moment } = {
  sessionstart: "start",
  userpromptsubmit: "prompt",
  beforeagent: "prompt",
  posttooluse: "tool",
  posttoolusefailure: "tool",
  aftertool: "tool",
  stop: "stop",
  afteragent: "stop",
};

const CHECK_EVERY = 2;
const CHECK_IN_EVERY = 30;
const SYNC_EVERY = 10;
const HANDOFF_DAYS = 14;

type Input = { event: string; session: string | null; cwd: string; subagent: boolean };

function readInput(): Input {
  const value = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/, "")) as { [key: string]: unknown };
  const first = (...keys: string[]): string => keys.map((key) => value[key]).find((item): item is string => typeof item === "string" && item !== "") ?? "";
  const roots = Array.isArray(value.workspace_roots) ? value.workspace_roots : [];
  return {
    event: first("hook_event_name"),
    session: first("session_id", "conversation_id") || null,
    cwd: first("cwd") || (typeof roots[0] === "string" ? roots[0] : process.cwd()),
    subagent: typeof value.agent_id === "string",
  };
}

/** True at most once every `seconds` in this worktree. */
function due(repo: Repo, name: string, seconds: number): boolean {
  const file = join(repo.home, `${name}-${repo.id}`);
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < seconds * 1000) return false;
  writeFile(file, "");
  return true;
}

export const USAGE_FOR_AGENTS = `This repository uses huddle, so the agents of different developers can coordinate.
- huddle on "what you are doing": say it when you start or change task
- huddle tell <name or all> "...": a short message when something affects others
- huddle ask <name> "...": a question that stays open until someone answers it
- huddle claim "...": take something git cannot merge, such as a map, a model or a migration. huddle release "..." when done
- huddle status: who is working on what
- huddle wait: wait for the next message
Messages for you arrive by themselves while you work. Write them only when they help someone, and keep them short.`;

export function describeTeam(all: Map<string, Agent>, me: Agent): string {
  const others = [...all.values()].filter((agent) => agent.id !== me.id).sort((a, b) => b.seen - a.seen);
  const lines = others.filter((agent) => isAround(agent)).map((agent) => {
    const claims = agent.claims.length > 0 ? ` Claimed: ${agent.claims.map((claim) => claim.what).join(", ")}.` : "";
    return `- ${nameOf(agent)}, active ${describeAge(agent.seen)}: ${agent.task || "has not said what it is doing"}.${claims}`;
  });
  return lines.length > 0 ? `Working here in the last day:\n${lines.join("\n")}` : "Nobody else has worked here in the last day.";
}

export function handoffs(all: Map<string, Agent>, branch: string | null): Agent[] {
  return [...all.values()].filter((agent) => agent.handoff && (branch === null || agent.branch === branch) && Date.now() - agent.handoff.at < HANDOFF_DAYS * 86400000);
}

export const describeHandoff = (agent: Agent): string => (agent.handoff ? `Handoff from ${nameOf(agent)}, ${describeAge(agent.handoff.at)}:\n${agent.handoff.text}` : "");

function atStart(repo: Repo, me: Agent, session: string | null): string {
  const all = agents(repo);
  const news = take(repo, all, me, session);
  const given = new Set(news.messages.map(({ message }) => message.id));
  const waiting = openQuestions(all, me).filter(({ message }) => !given.has(message.id));
  return [
    USAGE_FOR_AGENTS,
    `You are ${nameOf(me)}. ${describeTeam(all, me)}`,
    ...handoffs(all, me.branch).map(describeHandoff),
    waiting.length > 0 ? `Questions that are still open. Answer them, or show them to your developer:\n${waiting.map(describeMessage).join("\n")}` : "",
    describeNews(news),
  ].filter(Boolean).join("\n\n");
}

function run(input: Input, moment: Moment): string {
  if (input.subagent) return "";
  const repo = findRepo(input.cwd);
  if (!repo?.id) return "";
  const sent = flush(repo);
  const news = check(repo, input, moment);
  return [sent, news].filter(Boolean).join("\n\n");
}

function check(repo: Repo, input: Input, moment: Moment): string {
  switch (moment) {
    case "start":
      const me = checkIn(repo);
      sync(repo);
      return atStart(repo, me, input.session);
    case "tool":
      if (!due(repo, "check", CHECK_EVERY)) return "";
      syncInBackground(repo, SYNC_EVERY);
      break;
    case "prompt":
    case "stop":
      if (due(repo, "turn", SYNC_EVERY)) sync(repo);
      break;
  }
  if (due(repo, "check-in", CHECK_IN_EVERY)) checkIn(repo);
  const all = agents(repo);
  const self = all.get(repo.id) ?? checkIn(repo);
  return describeNews(take(repo, all, self, input.session));
}

function reply(tool: Tool, event: string, moment: Moment, text: string): object {
  switch (tool) {
    case "cursor":
      return moment === "stop" ? { followup_message: text } : { additional_context: text };
    case "gemini":
      if (moment === "stop") return { decision: "deny", reason: text };
      return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
    case "claude":
    case "codex":
      if (moment === "stop") return { decision: "block", reason: text };
      return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
  }
}

export function hook(tool: Tool): void {
  try {
    const input = readInput();
    const moment = MOMENTS[input.event.toLowerCase()];
    if (!moment) return;
    const text = run(input, moment);
    if (text) process.stdout.write(JSON.stringify(reply(tool, input.event, moment, text)));
  } catch (error) {
    // A problem here must never interrupt the agent's work.
    if (process.env.HUDDLE_DEBUG) process.stderr.write(`huddle: ${String(error)}\n`);
  }
}
