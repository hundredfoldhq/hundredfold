import { describe, expect, it } from "vitest";
import { resumableConversationId } from "../claude-conversation-id.js";

describe("resumableConversationId", () => {
  it.each([
    ["a new conversation that has taken no prompt", { hook_event_name: "SessionStart", source: "startup" }, undefined],
    ["a conversation that was resumed", { hook_event_name: "SessionStart", source: "resume" }, "c1"],
    ["the one that replaces a cleared conversation", { hook_event_name: "SessionStart", source: "clear" }, "c1"],
    ["a compacted conversation", { hook_event_name: "SessionStart", source: "compact" }, "c1"],
    ["a start that does not say what it is", { hook_event_name: "SessionStart" }, "c1"],
    ["a prompt taken", { hook_event_name: "UserPromptSubmit", prompt: "hi" }, "c1"],
    ["a turn finished", { hook_event_name: "Stop" }, "c1"],
    ["a tool call", { hook_event_name: "PreToolUse" }, undefined],
  ])("%s", (_name, hook, expected) => {
    expect(resumableConversationId({ ...hook, session_id: "c1" })).toBe(expected);
  });

  it("is nothing for a hook that names no conversation", () => {
    expect(resumableConversationId({ hook_event_name: "Stop" })).toBeUndefined();
    expect(resumableConversationId({ hook_event_name: "Stop", session_id: "" })).toBeUndefined();
  });
});
