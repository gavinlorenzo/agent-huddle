import assert from "node:assert/strict";
import { test } from "node:test";
import { hook, huddle, project } from "./helpers.mjs";

test("each agent tool gets the format it expects", () => {
  const { ana, ben } = project("formats");
  const next = (tool, event) => {
    huddle(ana, "tell", "all", `for ${tool} ${event}`);
    huddle(ben, "sync");
    return hook(ben, tool, event, "s1", tool === "cursor" ? { session_id: undefined, conversation_id: "s1" } : {});
  };
  hook(ben, "codex", "SessionStart");
  assert.match(next("codex", "PostToolUse").hookSpecificOutput.additionalContext, /for codex/);
  assert.deepEqual(Object.keys(next("claude", "Stop")), ["decision", "reason"]);
  assert.equal(next("codex", "Stop").decision, "block");
  assert.equal(next("gemini", "AfterAgent").decision, "deny");
  assert.match(next("gemini", "AfterTool").hookSpecificOutput.additionalContext, /for gemini/);
  assert.match(next("cursor", "postToolUse").additional_context, /for cursor/);
  assert.match(next("cursor", "stop").followup_message, /for cursor/);
  // Nothing new: the agent may stop.
  assert.equal(hook(ben, "claude", "Stop"), null);
});

