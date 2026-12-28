import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startCommand, withHooks } from "../dist/setup.js";
import { CLI, context, env, hook, huddle, project } from "./helpers.mjs";

/** Listens as Claude Code would when session s1 of this clone has just finished. */
function listen(cwd, extra = {}) {
  const child = spawn(process.execPath, [CLI, "watch", "claude"], { cwd, env: { ...env, ...extra } });
  let text = "";
  child.stderr.setEncoding("utf8").on("data", (part) => (text += part));
  child.stdin.end(JSON.stringify({ hook_event_name: "Stop", session_id: "s1", cwd }));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, text })));
}
const seconds = (count) => new Promise((resolve) => setTimeout(() => resolve("still listening"), count * 1000));

test("any message wakes an idle agent, as often as they come", async () => {
  const { ana, ben } = project("wake");
  hook(ben, "claude", "SessionStart");
  const quiet = listen(ben);
  assert.equal(await Promise.race([quiet, seconds(4)]), "still listening");
  const words = ["ben", "all", "ben/ben-work", "ben", "all", "ben", "all"];
  let listening = quiet;
  for (const [count, who] of words.entries()) {
    huddle(ana, "tell", who, `message ${count}`);
    const { code, text } = await listening;
    assert.equal(code, 2);
    assert.match(text, new RegExp(`message ${count}`));
    if (count > 0) assert.doesNotMatch(text, new RegExp(`message ${count - 1}`));
    listening = listen(ben);
  }
  // A prompt from the developer stops the listener, because the agent is working again.
  await seconds(1);
  hook(ben, "claude", "UserPromptSubmit");
  assert.equal((await listening).code, 0);
});

test("a one-off run does not listen", async () => {
  const { ben } = project("oneoff");
  assert.equal((await Promise.race([listen(ben, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), seconds(3)])).code, 0);
});

test("hook commands start in the shell that each tool uses on Windows", { skip: process.platform !== "win32" }, () => {
  const path = process.execPath.replaceAll("\\", "/");
  for (const tool of ["codex", "gemini", "cursor"]) {
    const run = spawnSync("powershell.exe", ["-NoProfile", "-Command", `${startCommand(tool, true, false, path)} --version`], { encoding: "utf8" });
    assert.match(run.stdout, /^v\d/, run.stderr);
  }
  assert.equal(startCommand("claude", true, false, path), `"${path}"`);
});

test("reconnecting replaces the hooks of an older version", () => {
  const old = { hooks: { Stop: [{ hooks: [{ type: "command", command: '"C:/x/.rokit/bin/huddle.exe" hook codex', timeout: 40 }] }] } };
  const now = withHooks("codex", old, true);
  assert.equal(now.hooks.Stop.length, 2);
  assert.deepEqual(withHooks("codex", now, true), now);
  assert.deepEqual(withHooks("codex", now, false), {});
});
