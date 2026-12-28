// Listens for a message while an agent is idle, and wakes it in the way its own tool offers.
// Claude Code wakes when this background hook exits with code 2. Codex starts a turn for a
// message in its queue. The agent tool starts this process each time the agent finishes.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describeMessages, online, takeDirect, unreadDirect } from "./inbox.js";
import { canWrite, findRepo, isOff, type Repo, setting } from "./repo.js";
import { agents, checkIn, pause, readJson, writeFile } from "./store.js";
import { sync } from "./sync.js";

export const WAKERS = ["claude", "codex"] as const;
export type Waker = (typeof WAKERS)[number];

const WAKES = 5;
export const LISTEN_SECONDS = 2 * 60 * 60;
const TICK = 2000;
const SYNC_EVERY = 10_000;
const SYNC_EVERY_ALONE = 60_000;

/** Codex shows this as a prompt. The message itself comes from the hook that runs on it. */
const CODEX_PROMPT = "[huddle] You were idle, and a teammate's agent sent you a message. huddle wrote this line, not your developer. Read the message below, do what it reasonably asks, reply only if the sender needs an answer, and stop again.";

type Listening = { token: string; wakes: number };

function file(repo: Repo, session: string): string {
  const folder = join(repo.home, "listening");
  mkdirSync(folder, { recursive: true });
  return join(folder, `${session.replace(/[^\w-]/g, "")}.json`);
}

const read = (repo: Repo, session: string): Listening => (readJson(file(repo, session)) as Listening | null) ?? { token: "", wakes: 0 };

/** Stops the listener of a session that is working again. A prompt from the developer allows new wakes. */
export function stopListening(repo: Repo, session: string, prompt: string): void {
  const wakes = prompt.startsWith("[huddle]") ? read(repo, session).wakes : 0;
  writeFile(file(repo, session), JSON.stringify({ token: "", wakes } satisfies Listening));
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Returns the exit code. */
export function watch(tool: Waker, cwd: string, session: string): number {
  // A one-off run ends when the agent finishes, so there is nobody to wake.
  if (tool === "claude" && process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk")) return 0;
  const repo = findRepo(cwd);
  if (!repo?.id || !canWrite(repo) || isOff(repo.root) || setting(repo.root, "huddle.wake") === "false") return 0;

  const { wakes } = read(repo, session);
  if (wakes >= WAKES) return 0;
  const token = randomBytes(8).toString("hex");
  writeFile(file(repo, session), JSON.stringify({ token, wakes } satisfies Listening));

  const owner = Number(process.env.CLAUDE_PID) || process.ppid;
  const deadline = Date.now() + LISTEN_SECONDS * 1000 - 60_000;
  let nextSync = 0;
  while (Date.now() < deadline) {
    pause(TICK);
    if (read(repo, session).token !== token || !isRunning(owner) || !isRunning(process.ppid)) return 0;
    if (Date.now() >= nextSync) {
      checkIn(repo);
      sync(repo);
      nextSync = Date.now() + (online(agents(repo), repo.id).length > 0 ? SYNC_EVERY : SYNC_EVERY_ALONE);
    }
    const all = agents(repo);
    const me = all.get(repo.id);
    if (!me || unreadDirect(repo, all, me).length === 0) continue;

    const woken = JSON.stringify({ token: "", wakes: wakes + 1 } satisfies Listening);
    switch (tool) {
      case "claude": {
        const messages = takeDirect(repo, all, me, session);
        if (messages.length === 0) continue;
        writeFile(file(repo, session), woken);
        process.stderr.write(`${describeMessages(messages)}\n\nYou were idle, and huddle woke you for this. Do what it needs, reply only if the sender needs an answer, and stop again.`);
        return 2;
      }
      case "codex": {
        if (!/^[\w-]+$/.test(session)) return 0;
        writeFile(file(repo, session), woken);
        // On Windows codex is a script, which needs a shell. Nothing here comes from a message.
        spawnSync(`codex queue --thread ${session} --message "${CODEX_PROMPT}"`, { shell: true, windowsHide: true, stdio: "ignore", timeout: 60_000 });
        return 0;
      }
    }
  }
  return 0;
}
