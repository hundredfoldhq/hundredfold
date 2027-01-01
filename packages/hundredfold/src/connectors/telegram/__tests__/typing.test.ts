import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatTyping, TurnTyping } from "../typing.js";
import { TelegramConnector } from "../index.js";

vi.mock("node-telegram-bot-api", () => ({
  default: vi.fn(function (this: { sendChatAction: () => Promise<boolean> }) { this.sendChatAction = async () => true; }),
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const shown: string[] = [];
const slow = (chat: string) => { shown.push(chat); return new Promise((resolve) => setTimeout(resolve, 30)); };
beforeEach(() => { shown.length = 0; });

describe("TurnTyping", () => {
  it("leaves nothing running after turns that start together all end", async () => {
    const typing = new TurnTyping(slow);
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
    const typing = new TurnTyping(async (chat) => { shown.push(chat); });
    await typing.set("42", "1", true);
    await typing.set("42", "2", true);
    await typing.set("42", "1", false);
    await typing.set("42", "1", false);
    shown.length = 0;
    await vi.advanceTimersByTimeAsync(8_000);
    expect(shown).toEqual(["42", "42"]);
  });

  it("ends with a turn that never said it had stopped", async () => {
    const typing = new TurnTyping(slow);
    void typing.set("42", "1", true);
    typing.turnEnded("42", "1");
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is cleared for every chat at once", async () => {
    const typing = new TurnTyping(async () => { throw new Error("chat not found"); });
    await typing.set("42", "1", true);
    await typing.set("43", "1", true);
    typing.clear();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("ChatTyping", () => {
  it("does what was said last, whichever turn said it, and only the next one ends what a stopped turn left", async () => {
    const typing = new ChatTyping(async (chat) => { shown.push(chat); });
    await typing.set("42", "1", true);
    typing.turnEnded();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(shown).toEqual(["42", "42", "42"]);

    await typing.set("42", "2", true);
    await typing.set("42", "2", false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows nothing further in a chat that refused it", async () => {
    const typing = new ChatTyping(async () => { throw new Error("chat not found"); });
    await typing.set("42", "1", true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a Telegram turn that was stopped", () => {
  it.each([
    ["takes its indicator down when employees are addressed", { addressEmployees: true }, 0],
    ["leaves it as before when they are not", {}, 1],
    ["leaves it as before on a connector bound to an employee", { addressEmployees: true, employee: "dev" }, 1],
  ])("%s", async (_, settings, timers) => {
    const connector = new TelegramConnector({ botToken: "123456:ABC-DEF", ...settings });
    const target = { channel: "42", messageTs: "7" };
    await connector.setTypingStatus(target.channel, target.messageTs, "is thinking...");
    connector.turnEnded(target);
    expect(vi.getTimerCount()).toBe(timers);
  });
});
