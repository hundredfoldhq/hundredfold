import { describe, expect, it } from "vitest";
import { CallsInMessage } from "../claude-calls-in-message.js";
import { viewportShowsQueued } from "../claude-soft-interrupt.js";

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

describe("viewportShowsQueued", () => {
  const QUEUED = "  ⎿  Queued · ctrl+x ctrl+s to send now";

  it("is true once the message is queued, not while its hook runs", () => {
    expect(viewportShowsQueued(["❯ also add a word", "✽ Effecting… (running UserPromptSubmit hook · 24s)", "❯ Press up to edit queued messages"], "also add a word")).toBe(false);
    expect(viewportShowsQueued(["❯ also add a word", QUEUED, "", "✽ Effecting… (24s)"], "also add a word")).toBe(true);
  });

  it("is not taken in by a command's output, nor by another message's line", () => {
    const screen = ['● Bash(echo "Queued for delivery")', "  ⎿  Queued for delivery", "❯ also add a word"];
    expect(viewportShowsQueued(screen, "also add a word")).toBe(false);
    expect(viewportShowsQueued([...screen, QUEUED], "also add a word")).toBe(true);
    expect(viewportShowsQueued(["❯ the first", QUEUED, "❯ the second"], "the second")).toBe(false);
  });

  it("knows a message that is wrapped, styled, cut short or partly scrolled away", () => {
    const message = "📨 From a colleague:\n\nthe **first** line, which is long enough to wrap\nline two\nline three";
    const rows = ["❯ 📨 From a colleague:", "  the first line, which is long", "  enough to wrap"];
    expect(viewportShowsQueued([...rows, "  line two", "  line three", QUEUED], message)).toBe(true);
    expect(viewportShowsQueued([...rows, "  … +2 lines", QUEUED], message)).toBe(true);
    expect(viewportShowsQueued(["  line two", "  line three", QUEUED], message)).toBe(true);
    expect(viewportShowsQueued([...rows, QUEUED], message)).toBe(false);
  });

  it("knows a message with a code block, whose language is not drawn, and one with a line that starts with the prompt sign", () => {
    const code = "Please check with:\n```bash\npnpm test\n```\nand report";
    expect(viewportShowsQueued(["❯ Please check with:", "  pnpm test", "  and report", QUEUED], code)).toBe(true);
    expect(viewportShowsQueued(["❯ Please check with:", "  pnpm test", "  … +1 line", QUEUED], code)).toBe(true);
    const quoted = "It printed:\n❯ pnpm test\nand stopped";
    expect(viewportShowsQueued(["❯ the task", "● Bash(pnpm test)", "❯ It printed:", "  ❯ pnpm test", "  and stopped", QUEUED], quoted)).toBe(true);
  });

  it("tells two messages that begin alike apart", () => {
    const [first, second] = ["📨 From a colleague:\nuse plan one", "📨 From a colleague:\nuse plan two"];
    const screen = ["❯ the task", "❯ 📨 From a colleague:", "  use plan one", QUEUED];
    expect(viewportShowsQueued(screen, first)).toBe(true);
    expect(viewportShowsQueued(screen, second)).toBe(false);
  });
});
