import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { context, git, hook, huddle, project, root } from "./helpers.mjs";

test("agents hear once that they are changing the same file", () => {
  const { ana, ben } = project("overlap");
  hook(ben, "claude", "SessionStart");
  writeFileSync(join(ana, "shop.txt"), "ana\n");
  huddle(ana, "status");
  writeFileSync(join(ben, "shop.txt"), "ben\n");
  huddle(ben, "sync");
  assert.match(context(hook(ben, "claude", "PostToolUse")), /ana\/ana-work is also changing shop\.txt \(working on: ana's task\)/);
  assert.equal(hook(ben, "claude", "PostToolUse"), null);
});


test("only one agent can claim a thing", () => {
  const { ana, ben } = project("claim");
  assert.equal(huddle(ana, "claim", "Lobby island").code, 0);
  const refused = huddle(ben, "claim", "lobby island");
  assert.equal(refused.code, 1);
  assert.match(refused.out, /ana\/ana-work has already claimed/);
  huddle(ana, "release");
  assert.equal(huddle(ben, "claim", "Lobby island").code, 0);
});


test("a handoff greets whoever continues the branch", () => {
  const { ana, ben } = project("handoff");
  huddle(ana, "handoff", "Prices are done. Next: the crate screen.");
  huddle(ana, "leave");
  git(ben, "switch", "-qc", "ana-work");
  assert.match(context(hook(ben, "codex", "SessionStart")), /Handoff from ana\/ana-work[^]*crate screen/);
});


test("agents in worktrees of one clone reach each other without a remote", () => {
  const { ana } = project("worktree");
  git(ana, "remote", "remove", "origin");
  const other = join(root, "worktree", "ana-second");
  git(ana, "worktree", "add", "-q", "-b", "second", other);
  huddle(other, "on", "the second task");
  huddle(ana, "tell", "second", "hi neighbour");
  assert.match(huddle(other, "status").out, /hi neighbour/);
});

