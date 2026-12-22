import { describe, expect, it } from "vitest";
import { resumableConversationId } from "../claude-conversation-id.js";

describe("resumableConversationId", () => {
  it.each([
    ["a new conversation that has taken no prompt", { hook_event_name: "SessionStart", source: "startup" }, undefined],
    ["a conversation that was resumed", { hook_event_name: "SessionStart", source: "resume" }, { id: "c1" }],
    ["the one that replaces a cleared conversation", { hook_event_name: "SessionStart", source: "clear" }, { id: "c1" }],
    ["a compacted conversation", { hook_event_name: "SessionStart", source: "compact" }, { id: "c1" }],
    ["a start that does not say what it is", { hook_event_name: "SessionStart" }, { id: "c1" }],
    ["a prompt taken", { hook_event_name: "UserPromptSubmit", prompt: "hi" }, { id: "c1" }],
    ["a turn finished", { hook_event_name: "Stop" }, { id: "c1" }],
    ["a tool call", { hook_event_name: "PreToolUse" }, { id: "c1", backup: true }],
    ["a tool that finished", { hook_event_name: "PostToolUse" }, { id: "c1", backup: true }],
    ["a tool that failed", { hook_event_name: "PostToolUseFailure" }, { id: "c1", backup: true }],
    ["an API error", { hook_event_name: "StopFailure" }, { id: "c1", backup: true }],
    ["a sub-agent's tool call", { hook_event_name: "PreToolUse", agent_id: "a1" }, undefined],
    ["a notification", { hook_event_name: "Notification" }, undefined],
  ])("%s", (_name, hook, expected) => {
    expect(resumableConversationId({ ...hook, session_id: "c1" })).toEqual(expected);
  });

  it("is nothing for a hook that names no conversation", () => {
    expect(resumableConversationId({ hook_event_name: "Stop" })).toBeUndefined();
    expect(resumableConversationId({ hook_event_name: "Stop", session_id: "" })).toBeUndefined();
  });
});
