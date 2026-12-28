// Finds the repository from the file system, without starting git, because hooks run after every tool call.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";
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

/** How to start huddle again: as its own program, or as a script that Node runs. */
export const SELF: readonly [string, ...string[]] = isSea() ? [process.execPath] : [process.execPath, fileURLToPath(new URL("./cli.js", import.meta.url))];

export const MARKER = ".huddle.json";
/** Repositories with this file use huddle without any setup, as long as strangers cannot read them. */
const AUTOMATIC = "devflow.json";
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
  if (!isEnabled(found.root, home, common)) return { root: found.root, common, home, id: "" };
  let id = existsSync(idFile) ? readFileSync(idFile, "utf8").trim() : "";
  if (!/^[0-9a-f]{12}$/.test(id)) {
    id = randomBytes(6).toString("hex");
    writeFileSync(idFile, id);
  }
  return { root: found.root, common, home, id };
}

type Visibility = "public" | "private" | "unknown";

/** The address that anyone could try without signing in, or null for a remote that has none. */
export function openAddress(remote: string): string | null {
  const web = /^https?:\/\/(?:[^/@]*@)?(.+)$/.exec(remote);
  const ssh = /^ssh:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(remote) ?? /^(?:[^/@\\]+@)([^/:\\]+):(.+)$/.exec(remote);
  if (web) return `https://${web[1]}`;
  return ssh ? `https://${ssh[1]}/${ssh[2]}` : null;
}

function checkVisibility(root: string): Visibility {
  const names = (tryGit(root, ["remote"]) ?? "").split(/\s+/).filter(Boolean);
  const remote = names.includes("origin") ? "origin" : names[0];
  const address = remote ? openAddress(tryGit(root, ["remote", "get-url", remote]) ?? "") : null;
  if (!address) return "private";
  const { status, stderr } = spawnSync("git", ["-c", "credential.helper=", "-c", "core.askPass=", "ls-remote", address, "HEAD"], {
    cwd: root, encoding: "utf8", timeout: 8000, windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", LC_ALL: "C" },
  });
  if (status === 0) return "public";
  return /could not read Username|terminal prompts disabled|Authentication failed|not found|\b40[134]\b/i.test(stderr ?? "") ? "private" : "unknown";
}

/** Whether strangers can read the repository. Asks the git host about once a day. */
export function visibility(root: string, home: string): Visibility {
  const file = join(home, "visibility");
  if (existsSync(file)) {
    const known = readFileSync(file, "utf8") as Visibility;
    const minutes = known === "unknown" ? 5 : 24 * 60;
    if (Date.now() - statSync(file).mtimeMs < minutes * 60000) return known;
  }
  const found = checkVisibility(root);
  mkdirSync(home, { recursive: true });
  writeFileSync(file, found);
  return found;
}

/**
 * A repository uses huddle when it has the marker file, or once any branch of this clone has
 * had it. A game that uses devflow needs no marker unless strangers could read the messages.
 */
function isEnabled(root: string, home: string, common: string): boolean {
  if (existsSync(join(home, "on"))) return true;
  const chosen = existsSync(join(root, MARKER));
  if (!chosen && !(existsSync(join(root, AUTOMATIC)) && visibility(root, home) === "private")) return false;
  mkdirSync(home, { recursive: true });
  if (chosen) writeFileSync(join(home, "on"), "");
  const exclude = join(common, "info", "exclude");
  if (!existsSync(exclude) || !readFileSync(exclude, "utf8").includes(OUTBOX)) {
    mkdirSync(join(common, "info"), { recursive: true });
    appendFileSync(exclude, `\n${OUTBOX}/\n`);
  }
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
  if (!repo.id) {
    const reason = existsSync(join(repo.root, AUTOMATIC)) && visibility(repo.root, repo.home) === "public" ? " because anyone can read it, and could read the messages. If your developer is fine with that, run: huddle setup" : ". Run: huddle setup";
    throw new UserError(`This repository does not use huddle${reason}`);
  }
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

/** True after `huddle uninstall`, so that nothing connects it again unasked. */
export const isOff = (cwd: string): boolean => setting(cwd, "huddle.off") === "true";

/** One of this computer's huddle settings, or null. */
export const setting = (cwd: string, name: string): string | null => tryGit(cwd, ["config", "--global", name]);

export function tryGit(cwd: string, args: readonly string[], options?: GitOptions): string | null {
  try {
    return git(cwd, args, options).trim();
  } catch {
    return null;
  }
}
