// Runs inside an agent tool at the start of a session, on each prompt, after each tool call and
// before the agent stops, and hands new messages to the model. It must be quick and never fail loudly.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describeAge, describeAgent, describeMessage, describeNews, isAround, isOnline, online, openQuestions, take } from "./inbox.js";
import { type Agent, nameOf } from "./model.js";
import { flush } from "./outbox.js";
import { canWrite, findRepo, isOff, type Repo } from "./repo.js";
import { agents, checkIn, writeFile } from "./store.js";
import { stopListening, type Waker, watch } from "./watch.js";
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
const SYNC_EVERY_ALONE = 20;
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

export function describeTeam(all: Map<string, Agent>, me: Agent): string {
  const present = online(all, me.id);
  const away = [...all.values()].filter((agent) => agent.id !== me.id && !isOnline(agent) && isAround(agent, 86400000));
  return [
    present.length > 0 ? `Online now:\n${present.map(describeAgent).join("\n")}` : "Nobody else is online.",
    ...(away.length > 0 ? [`Earlier today:\n${away.map(describeAgent).join("\n")}`] : []),
  ].join("\n");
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
    ...handoffs(all, me.branch).map(describeHandoff),
    waiting.length > 0 ? `Questions that are still open. Answer them, or show them to your developer:\n${waiting.map(describeMessage).join("\n")}` : "",
    describeNews(news),
  ].filter(Boolean).join("\n\n");
}

function run(input: Input, moment: Moment): string {
  if (input.subagent) return "";
  const repo = findRepo(input.cwd);
  if (!repo?.id) return "";
  if (moment === "prompt" && input.session) stopListening(repo, input.session);
  const sent = flush(repo);
  const news = check(repo, input, moment);
  return [sent, news].filter(Boolean).join("\n\n");
}

/** For other tools, such as devflow, that show an agent its news after their own commands. Quick and silent when there is none. */
export function news(session: string | null): string {
  const repo = findRepo(process.cwd());
  if (!repo?.id || !canWrite(repo) || isOff(repo.root)) return "";
  syncInBackground(repo, SYNC_EVERY);
  if (due(repo, "check-in", CHECK_IN_EVERY)) checkIn(repo);
  const all = agents(repo);
  return describeNews(take(repo, all, all.get(repo.id) ?? checkIn(repo), session));
}

function check(repo: Repo, input: Input, moment: Moment): string {
  switch (moment) {
    case "start":
      const me = checkIn(repo);
      sync(repo);
      return atStart(repo, me, input.session);
    case "tool":
      if (!due(repo, "check", CHECK_EVERY)) return "";
      syncInBackground(repo, online(agents(repo), repo.id).length > 0 ? SYNC_EVERY : SYNC_EVERY_ALONE);
      break;
    case "prompt":
    case "stop":
      // Never makes the developer wait for the network. What arrives comes with the next tool call, or wakes the agent.
      syncInBackground(repo, SYNC_EVERY);
      break;
  }
  if (due(repo, "check-in", CHECK_IN_EVERY)) checkIn(repo);
  const all = agents(repo);
  const self = all.get(repo.id) ?? checkIn(repo);
  // An agent that is about to finish goes on only for a message.
  return describeNews(take(repo, all, self, input.session, moment === "stop" ? "messages" : "everything"));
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

/** Listens until a message comes for this idle agent. Returns the exit code that its tool acts on. */
export function listen(tool: Waker): number {
  try {
    const input = readInput();
    return input.subagent || !input.session ? 0 : watch(tool, input.cwd, input.session);
  } catch (error) {
    if (process.env.HUDDLE_DEBUG) process.stderr.write(`huddle: ${String(error)}\n`);
    return 0;
  }
}
