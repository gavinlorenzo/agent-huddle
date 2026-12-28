// Some agent tools run commands in a sandbox that cannot write to the git folder or use the
// network. Their commands wait in a folder of the worktree, and huddle's hook, which runs
// outside the sandbox, carries them out after the tool call.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { OUTBOX, type Repo } from "./repo.js";

export const QUEUED_COMMANDS = ["on", "tell", "ask", "answer", "claim", "release", "handoff", "leave"] as const;
type Queued = (typeof QUEUED_COMMANDS)[number];
const isQueued = (value: unknown): value is Queued => QUEUED_COMMANDS.some((command) => command === value);

export function queue(repo: Repo, args: readonly string[]): void {
  const folder = join(repo.root, OUTBOX);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${Date.now()}-${process.pid}.json`), JSON.stringify(args));
}

/** Carries out waiting commands and returns what they printed, for the agent to read. */
export function flush(repo: Repo): string {
  const folder = join(repo.root, OUTBOX);
  if (!existsSync(folder)) return "";
  const results: string[] = [];
  for (const name of readdirSync(folder).sort()) {
    const file = join(folder, name);
    let args: unknown;
    try {
      args = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      args = null;
    }
    rmSync(file, { force: true });
    if (!Array.isArray(args) || !isQueued(args[0]) || !args.every((item) => typeof item === "string")) continue;
    const { stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("./cli.js", import.meta.url)), ...args], {
      cwd: repo.root, encoding: "utf8", windowsHide: true, timeout: 40000, env: { ...process.env, HUDDLE_QUEUED: "1" },
    });
    results.push(`huddle ${args[0]}: ${(stdout + stderr).trim()}`);
  }
  return results.join("\n");
}
