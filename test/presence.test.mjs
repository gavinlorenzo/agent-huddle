import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openAddress } from "../dist/repo.js";
import { context, git, hook, huddle, project } from "./helpers.mjs";

test("an agent hears nothing about huddle until another one is online", () => {
  const { ana, ben } = project("alone");
  huddle(ben, "leave");
  assert.equal(hook(ana, "claude", "SessionStart", "s1"), null);
  assert.equal(hook(ana, "claude", "PostToolUse", "s1"), null);
  assert.equal(huddle(ana, "news").out, "");
  huddle(ben, "on", "the crate screen");
  huddle(ana, "sync");
  // Meeting someone is no reason to keep an agent from finishing.
  assert.equal(hook(ana, "claude", "Stop", "s1"), null);
  const text = context(hook(ana, "claude", "PostToolUse", "s1"));
  assert.match(text, /huddle tell[^]*Online now:\n- ben\/ben-work, active just now: the crate screen/);
  assert.equal(hook(ana, "claude", "PostToolUse", "s1"), null);
  // The same news for an agent whose tool has no hooks, through devflow's commands.
  assert.match(huddle(ana, "news").out, /Online now/);
  assert.equal(huddle(ana, "news").out, "");
});

test("a message needs someone online, and a question does not", () => {
  const { ana, ben } = project("away");
  huddle(ben, "leave");
  for (const who of ["ben", "all"]) {
    const refused = huddle(ana, "tell", who, "hello");
    assert.equal(refused.code, 1);
    assert.match(refused.out, /online, so nothing was sent/);
  }
  assert.match(huddle(ana, "wait").out, /Nobody else is online/);
  assert.equal(huddle(ana, "ask", "ben", "Is the map done?").code, 0);
  huddle(ana, "leave");
  const text = context(hook(ben, "claude", "SessionStart"));
  assert.match(text, /Is the map done/);
  assert.doesNotMatch(text, /Online now/);
});

test("a devflow game uses huddle without setup, unless strangers can read it", () => {
  const { ana } = project("game");
  git(ana, "rm", "-q", ".huddle.json");
  const home = join(ana, ".git", "huddle");
  rmSync(join(home, "on"));
  assert.match(huddle(ana, "status").out, /does not use huddle/);
  writeFileSync(join(ana, "devflow.json"), "{}\n");
  assert.equal(huddle(ana, "status").code, 0);
  assert.equal(readFileSync(join(home, "visibility"), "utf8"), "private");

  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "visibility"), "public");
  const refused = huddle(ana, "status");
  assert.equal(refused.code, 1);
  assert.match(refused.out, /anyone can read it/);
  assert.equal(huddle(ana, "news").out, "");
  // The developer can still choose it.
  writeFileSync(join(ana, ".huddle.json"), "{}\n");
  assert.equal(huddle(ana, "status").code, 0);
});

test("the public check uses an address without anyone's sign-in", () => {
  assert.equal(openAddress("git@github.com:ana/game.git"), "https://github.com/ana/game.git");
  assert.equal(openAddress("ssh://git@github.com:22/ana/game.git"), "https://github.com/ana/game.git");
  assert.equal(openAddress("https://ana:secret@github.com/ana/game"), "https://github.com/ana/game");
  assert.equal(openAddress("C:\\repos\\game.git"), null);
  assert.equal(openAddress("/srv/game.git"), null);
});
