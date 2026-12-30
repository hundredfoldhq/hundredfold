import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TypingIndicators } from "../typing.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const shown: string[] = [];
const slow = (chat: string) => { shown.push(chat); return new Promise((resolve) => setTimeout(resolve, 30)); };
beforeEach(() => { shown.length = 0; });

describe("TypingIndicators", () => {
  it("leaves nothing running after turns that start together all end", async () => {
    const typing = new TypingIndicators(slow);
    void typing.set("42", "1", true);
    void typing.set("42", "2", true);
    await vi.advanceTimersByTimeAsync(100);
    await typing.set("42", "1", false);
    await typing.set("42", "2", false);
    shown.length = 0;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(shown).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stays up while any turn of the chat is working, however often one says it has stopped", async () => {
    const typing = new TypingIndicators(async (chat) => { shown.push(chat); });
    await typing.set("42", "1", true);
    await typing.set("42", "2", true);
    await typing.set("42", "1", false);
    await typing.set("42", "1", false);
    shown.length = 0;
    await vi.advanceTimersByTimeAsync(8_000);
    expect(shown).toEqual(["42", "42"]);
  });

  it("is cleared for every chat at once", async () => {
    const typing = new TypingIndicators(async () => { throw new Error("chat not found"); });
    await typing.set("42", "1", true);
    await typing.set("43", "1", true);
    typing.clear();
    expect(vi.getTimerCount()).toBe(0);
  });
});
