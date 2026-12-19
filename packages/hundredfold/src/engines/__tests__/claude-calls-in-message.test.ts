import { describe, expect, it } from "vitest";
import { CallsInMessage } from "../claude-calls-in-message.js";
import { viewportShowsQueuedMessage } from "../claude-soft-interrupt.js";

const toolUse = (id: string) => ({ type: "content_block_start", content_block: { type: "tool_use", id, name: "Bash" } }) as never;
const event = (type: string) => ({ type }) as never;
const ended = (id: string, hook_event_name = "PostToolUse") => ({ hook_event_name, tool_use_id: id });

describe("CallsInMessage", () => {
  it("has more to come while the message is being written, and until each of its calls has ended", () => {
    const calls = new CallsInMessage();
    expect(calls.moreToCome()).toBe(false);
    for (const e of [event("message_start"), toolUse("t1"), toolUse("t2")]) calls.onEvent(e);
    // The first call can end before the message is complete.
    calls.onHook(ended("t1"));
    expect(calls.moreToCome()).toBe(true);
    calls.onEvent(event("message_stop"));
    expect(calls.moreToCome()).toBe(true);
    calls.onHook(ended("t2", "PostToolUseFailure"));
    expect(calls.moreToCome()).toBe(false);
  });

  it("forgets a call that fired no hook once the next message starts", () => {
    const calls = new CallsInMessage();
    for (const e of [event("message_start"), toolUse("refused"), event("message_stop"), event("message_start"), event("message_stop")]) calls.onEvent(e);
    expect(calls.moreToCome()).toBe(false);
  });
});

describe("viewportShowsQueuedMessage", () => {
  it("is true once the newest message is queued, not while its hook runs", () => {
    const sent = "❯ also add a word";
    expect(viewportShowsQueuedMessage([sent, "✽ Effecting… (running UserPromptSubmit hook · 24s)", "❯ Press up to edit queued messages"])).toBe(false);
    expect(viewportShowsQueuedMessage([sent, "  ⎿  Queued · ctrl+x ctrl+s to send now", "✽ Effecting… (24s)"])).toBe(true);
  });
});
