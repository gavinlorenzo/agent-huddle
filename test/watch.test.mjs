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
const wakes = (cwd) => JSON.parse(readFileSync(join(cwd, ".git", "huddle", "listening", "s1.json"), "utf8")).wakes;

test("only a message to this agent wakes it, and it arrives once", async () => {
  const { ana, ben } = project("wake");
  hook(ben, "claude", "SessionStart");
  huddle(ana, "tell", "all", "for everyone");
  const listening = listen(ben);
  assert.equal(await Promise.race([listening, seconds(4)]), "still listening");
  huddle(ana, "tell", "ben", "for ben");
  const { code, text } = await listening;
  assert.equal(code, 2);
  assert.match(text, /to ben, just now: for ben[^]*woke you/);
  assert.doesNotMatch(text, /for everyone/);
  const next = context(hook(ben, "claude", "UserPromptSubmit", "s1", { prompt: "[huddle] x" }));
  assert.match(next, /for everyone/);
  assert.doesNotMatch(next, /for ben/);
  assert.equal(wakes(ben), 1);
  hook(ben, "claude", "UserPromptSubmit", "s1", { prompt: "from the developer" });
  assert.equal(wakes(ben), 0);
});

test("a prompt stops the listener, and five wakes are the limit", async () => {
  const { ana, ben } = project("limit");
  const stopped = listen(ben);
  await seconds(1);
  hook(ben, "claude", "UserPromptSubmit", "s1", { prompt: "next task" });
  assert.equal((await stopped).code, 0);
  for (let count = 0; count < 5; count++) {
    huddle(ana, "tell", "ben", `message ${count}`);
    assert.equal((await listen(ben)).code, 2);
  }
  huddle(ana, "tell", "ben", "one too many");
  assert.equal((await listen(ben)).code, 0);
  // It still arrives the usual way.
  assert.match(context(hook(ben, "claude", "UserPromptSubmit", "s1", { prompt: "hi" })), /one too many/);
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
