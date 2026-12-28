import assert from "node:assert/strict";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { context, hook, huddle, project } from "./helpers.mjs";

test("a message reaches the other developer's agent after its next tool call, once", () => {
  const { ana, ben } = project("deliver");
  hook(ben, "claude", "SessionStart");
  assert.match(huddle(ana, "tell", "ben", "renaming Shop.Offers, pull first").out, /Sent to ben/);
  huddle(ben, "sync");
  const text = context(hook(ben, "claude", "PostToolUse"));
  assert.match(text, /ana\/ana-work to ben, just now: renaming Shop\.Offers/);
  assert.equal(hook(ben, "claude", "PostToolUse"), null);
  // A session that starts later does not handle it again.
  assert.doesNotMatch(context(hook(ben, "claude", "SessionStart", "s2")), /renaming/);
});


test("an agent without hooks gets messages with any command", () => {
  const { ana, ben } = project("no-hooks");
  huddle(ana, "tell", "ben-work", "hello from ana");
  assert.match(huddle(ben, "status").out, /hello from ana/);
  assert.doesNotMatch(huddle(ben, "status").out, /hello from ana/);
});


test("wait returns when a message comes, and gives up on time", () => {
  const { ana, ben } = project("wait");
  assert.equal(huddle(ben, "wait", "--minutes", "0.01").code, 3);
  huddle(ana, "tell", "ben", "now");
  const got = huddle(ben, "wait");
  assert.equal(got.code, 0);
  assert.match(got.out, /now/);
});


test("a question stays open in new sessions until someone answers it", () => {
  const { ana, ben } = project("question");
  huddle(ana, "ask", "ben", "Is the island map yours?");
  const first = context(hook(ben, "claude", "SessionStart"));
  const id = /huddle answer ([0-9a-f]+)/.exec(first)[1];
  assert.match(context(hook(ben, "claude", "SessionStart", "s2")), /still open[^]*island map/);
  huddle(ben, "answer", id, "Yes, until Friday");
  assert.doesNotMatch(context(hook(ben, "claude", "SessionStart", "s3")), /island map/);
  assert.match(huddle(ana, "status").out, /answers, just now: Yes, until Friday/);
});


test("a message sent without a connection arrives later", () => {
  const { folder, ana, ben } = project("offline");
  huddle(ana, "sync");
  renameSync(join(folder, "remote.git"), join(folder, "gone.git"));
  assert.match(huddle(ana, "tell", "ben", "written offline").out, /has not left this computer/);
  renameSync(join(folder, "gone.git"), join(folder, "remote.git"));
  assert.equal(huddle(ana, "sync").code, 0);
  assert.match(huddle(ben, "status").out, /written offline/);
});

