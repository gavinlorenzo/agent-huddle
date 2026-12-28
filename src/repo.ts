// Finds the repository from the file system, without starting git, because hooks run after every tool call.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, resolve } from "node:path";

export type Repo = {
  readonly root: string;
  /** Shared by every worktree of this clone. */
  readonly common: string;
  /** Huddle's local files, inside the git folder so they are never committed. */
  readonly home: string;
  /** This worktree's agent id. It lasts as long as the worktree. */
  readonly id: string;
};

export const MARKER = ".huddle.json";
export const OUTBOX = ".huddle-outbox";

export class UserError extends Error {}

function gitFolders(start: string): { root: string; private: string } | null {
  let folder = resolve(start);
  for (;;) {
    const entry = join(folder, ".git");
    if (existsSync(entry)) {
      if (statSync(entry).isDirectory()) return { root: folder, private: entry };
      const target = readFileSync(entry, "utf8").replace(/^gitdir:\s*/, "").trim();
      return { root: folder, private: isAbsolute(target) ? target : resolve(folder, target) };
    }
    const parent = dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
}

export function findRepo(start: string): Repo | null {
  const found = gitFolders(start);
  if (!found) return null;
  const pointer = join(found.private, "commondir");
  const common = existsSync(pointer) ? resolve(found.private, readFileSync(pointer, "utf8").trim()) : found.private;
  const home = join(common, "huddle");
  const idFile = join(found.private, "huddle-id");
  let id = existsSync(idFile) ? readFileSync(idFile, "utf8").trim() : "";
  if (!/^[0-9a-f]{12}$/.test(id)) {
    if (!isEnabled(found.root, home, common)) return { root: found.root, common, home, id: "" };
    id = randomBytes(6).toString("hex");
    writeFileSync(idFile, id);
  }
  return { root: found.root, common, home, id };
}

/** A repository uses huddle when it has the marker file, or once any branch of this clone has had it. */
function isEnabled(root: string, home: string, common: string): boolean {
  if (existsSync(join(home, "on"))) return true;
  if (!existsSync(join(root, MARKER))) return false;
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "on"), "");
  mkdirSync(join(common, "info"), { recursive: true });
  appendFileSync(join(common, "info", "exclude"), `\n${OUTBOX}/\n`);
  return true;
}

/** False inside a sandbox that protects the git folder, as Codex's does. */
export function canWrite(repo: Repo): boolean {
  const probe = join(repo.home, `probe-${process.pid}`);
  try {
    writeFileSync(probe, "");
    rmSync(probe);
    return true;
  } catch {
    return false;
  }
}

export function requireRepo(start = process.cwd()): Repo {
  const repo = findRepo(start);
  if (!repo) throw new UserError("This is not a git repository.");
  if (!repo.id) throw new UserError("This repository does not use huddle yet. Run: huddle setup");
  return repo;
}

type GitOptions = { input?: string; seconds?: number };

export function git(cwd: string, args: readonly string[], options: GitOptions = {}): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    input: options.input ?? "",
    timeout: (options.seconds ?? 20) * 1000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      // Never stop to ask for a password: nobody is watching.
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
      GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
      // The commits that carry messages have no personal details.
      GIT_AUTHOR_NAME: "huddle",
      GIT_AUTHOR_EMAIL: "huddle@localhost",
      GIT_COMMITTER_NAME: "huddle",
      GIT_COMMITTER_EMAIL: "huddle@localhost",
    },
  });
}

export function tryGit(cwd: string, args: readonly string[], options?: GitOptions): string | null {
  try {
    return git(cwd, args, options).trim();
  } catch {
    return null;
  }
}
