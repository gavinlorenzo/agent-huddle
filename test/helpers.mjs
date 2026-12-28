import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

export const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
export const root = mkdtempSync(join(tmpdir(), "huddle-test-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

export const env = { ...process.env, HUDDLE_DEBUG: "1", CLAUDE_CONFIG_DIR: join(root, "no-claude"), CODEX_HOME: join(root, "no-codex"), HOME: join(root, "home"), USERPROFILE: join(root, "home") };
for (const name of ["CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_PID", "CODEX_THREAD_ID", "GEMINI_SESSION_ID"]) delete env[name];
mkdirSync(env.HOME);

export const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

export function huddle(cwd, ...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

// Clears the time limits so that a hook checks now, as it would a few seconds later.
export function hook(cwd, tool, event, session = "s1", extra = {}) {
  const home = join(cwd, ".git", "huddle");
  const id = readFileSync(join(cwd, ".git", "huddle-id"), "utf8");
  for (const name of ["check", "turn", "check-in"]) rmSync(join(home, `${name}-${id}`), { force: true });
  const input = JSON.stringify({ hook_event_name: event, session_id: session, cwd, ...extra });
  const result = spawnSync(process.execPath, [CLI, "hook", tool], { cwd, env, input, encoding: "utf8" });
  assert.equal(result.stderr, "");
  return result.stdout ? JSON.parse(result.stdout) : null;
}
export const context = (reply) => reply?.hookSpecificOutput?.additionalContext ?? "";

export function project(name, developers = ["ana", "ben"]) {
  const folder = join(root, name);
  mkdirSync(folder);
  git(folder, "init", "-q", "--bare", "-b", "main", "remote.git");
  const clones = {};
  for (const developer of developers) {
    git(folder, "clone", "-q", "remote.git", developer);
    const clone = join(folder, developer);
    git(clone, "config", "user.name", developer);
    git(clone, "config", "user.email", `${developer}@example.com`);
    if (developer === developers[0]) {
      writeFileSync(join(clone, "shop.txt"), "shop\n");
      writeFileSync(join(clone, ".huddle.json"), "{}\n");
      git(clone, "add", "-A");
      git(clone, "commit", "-qm", "start");
      git(clone, "push", "-q", "-u", "origin", "HEAD:main");
    } else git(clone, "pull", "-q", "origin", "main");
    git(clone, "switch", "-qc", `${developer}-work`);
    assert.equal(huddle(clone, "sync").code, 0);
    huddle(clone, "on", `${developer}'s task`);
    clones[developer] = clone;
  }
  return { folder, ...clones };
}
