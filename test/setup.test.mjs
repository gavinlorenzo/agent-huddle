import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ONLY_WHERE_USED, withHooks } from "../dist/setup.js";
import { CLI, context, env, git, hook, huddle, project, root } from "./helpers.mjs";

test("damaged or hostile data from the remote is ignored or cleaned", () => {
  const { ana, ben } = project("hostile");
  const tree = git(ana, "mktree").trim();
  const put = (id, message) => git(ana, "push", "-q", "origin", `${git(ana, "commit-tree", tree, "-m", message).trim()}:refs/huddle/${id}`);
  put("aaaaaaaaaaaa", "not json");
  put("bbbbbbbbbbbb", JSON.stringify({ developer: 5, messages: "x" }));
  put("cccccccccccc", JSON.stringify({ developer: "eve", branch: "b", seen: Date.now(), messages: [null, { kind: "note", id: "1", at: Date.now(), to: { kind: "all" }, text: "\u001b[31mred" + "x".repeat(20000) }] }));
  const { code, out } = huddle(ben, "status");
  assert.equal(code, 0);
  assert.match(out, /eve\/b/);
  assert.ok(!out.includes("\u001b") && out.length < 10000);
});


test("nothing happens in a repository that does not use huddle", () => {
  const plain = join(root, "plain");
  mkdirSync(plain);
  git(plain, "init", "-q");
  const input = JSON.stringify({ hook_event_name: "PostToolUse", session_id: "s", cwd: plain });
  const result = spawnSync(process.execPath, [CLI, "hook", "claude"], { cwd: plain, env, input, encoding: "utf8" });
  assert.equal(result.stdout + result.stderr, "");
  assert.throws(() => readFileSync(join(plain, ".git", "huddle-id")));
});


test("connecting keeps other settings, and disconnecting restores them", () => {
  const mine = { model: "x", hooks: { PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "mine" }] }], Empty: [] } };
  for (const tool of ["claude", "codex", "gemini"]) {
    const once = withHooks(tool, mine, true);
    assert.deepEqual(withHooks(tool, once, true), once);
    assert.deepEqual(withHooks(tool, once, false), mine);
  }
});

test("connecting and disconnecting keep other hooks in a shared matcher", () => {
  const personal = { type: "command", command: "personal-check" };
  const huddle = { type: "command", command: 'node "/old/cli.js" hook claude' };
  const matcher = { matcher: "Bash", hooks: [personal] };
  const settings = { hooks: { PostToolUse: [{ ...matcher, hooks: [personal, huddle] }] } };
  const connected = withHooks("claude", settings, true);
  assert.deepEqual(connected.hooks.PostToolUse[0], matcher);
  const expected = { hooks: { PostToolUse: [matcher] } };
  assert.deepEqual(withHooks("claude", settings, false), expected);
  assert.deepEqual(withHooks("claude", connected, false), expected);
});


test("setup writes one section and records where things are kept", () => {
  const { ana } = project("setup");
  writeFileSync(join(ana, "AGENTS.md"), "# Mine\n\nRule one.\n");
  assert.match(huddle(ana, "setup").out, /Next, for the agent/);
  huddle(ana, "records", "plans=GitHub issues");
  huddle(ana, "records", "--create");
  const written = readFileSync(join(ana, "AGENTS.md"), "utf8");
  assert.match(written, /^# Mine\n\nRule one\.\n/);
  assert.equal(written.split("huddle:start").length, 2);
  assert.match(written, /\*\*Plans:\*\* GitHub issues\n- \*\*Decisions:\*\* docs\/decisions\.md/);
  assert.doesNotMatch(huddle(ana, "setup").out, /Next, for the agent/);
});

test("a sandboxed command waits in the outbox until the hook sends it", async () => {
  const { ana, ben } = project("sandbox");
  hook(ana, "codex", "SessionStart");
  mkdirSync(join(ana, ".huddle-outbox"));
  writeFileSync(join(ana, ".huddle-outbox", "1.json"), JSON.stringify(["tell", "ben", "from the sandbox"]));
  writeFileSync(join(ana, ".huddle-outbox", "2.json"), JSON.stringify(["setup"]));
  assert.equal(git(ana, "status", "--porcelain"), "");
  assert.equal(context(hook(ana, "codex", "PostToolUse")), "huddle tell: Sent to ben");
  assert.match(huddle(ben, "status").out, /from the sandbox/);
});

test("the Claude Code hook starts huddle only where it is used", () => {
  const starts = (cwd) => spawnSync("bash", ["-c", `${ONLY_WHERE_USED}echo started`], { cwd, encoding: "utf8" }).stdout.trim() === "started";
  const folder = join(root, "guard");
  const inside = join(folder, "game", "src", "deep");
  mkdirSync(inside, { recursive: true });
  assert.equal(starts(inside), false);
  git(join(folder, "game"), "init", "-q");
  assert.equal(starts(inside), false);
  writeFileSync(join(folder, "game", "devflow.json"), "{}");
  assert.equal(starts(inside), true);
  const worktree = join(folder, "worktree");
  mkdirSync(worktree);
  writeFileSync(join(worktree, ".git"), "gitdir: elsewhere");
  assert.equal(starts(worktree), true);
});
