import { describe, expect, it } from "vitest";
import { withInterruptedPrompts, withoutInterruptedPrompts } from "../interrupted-prompts.js";

describe("withoutInterruptedPrompts", () => {
  it("gives back the current message from a prompt that carries one unread message", () => {
    expect(withoutInterruptedPrompts(withInterruptedPrompts("queued third", ["typed second"]))).toBe("queued third");
  });

  it("gives back the current message from a prompt that carries several, and keeps its own layout", () => {
    expect(withoutInterruptedPrompts(withInterruptedPrompts("line one\n\n  line two", ["a", "b\n\nmore of b"]))).toBe("line one\n\n  line two");
  });

  it("gives back nothing when the prompt carried only unread messages, which are stored already", () => {
    expect(withoutInterruptedPrompts(withInterruptedPrompts("  ", ["typed second"]))).toBe("");
  });

  it("leaves text that is not the gateway's wrapper as it was", () => {
    for (const text of ["hello", "CURRENT MESSAGE:\nhello", "You were interrupted, so what now?", "EARLIER MESSAGE:\nx\n\nCURRENT MESSAGE:\ny"]) {
      expect(withoutInterruptedPrompts(text)).toBe(text);
    }
  });
});
