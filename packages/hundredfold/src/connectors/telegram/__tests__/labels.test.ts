import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestHome } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import type { TelegramConnectorConfig } from "../../../shared/types.js";

const handlers: Record<string, (msg: unknown) => Promise<void>> = {};
const posted: Array<{ text: string; markdown: boolean }> = [];
const edited: string[] = [];
let refuseMarkdown = false;
let nextId = 100;

vi.mock("node-telegram-bot-api", () => ({
  default: vi.fn(function (this: any) {
    this.getMe = async () => ({ id: 999, username: "test_bot" });
    this.startPolling = () => {};
    this.on = (name: string, handler: (msg: unknown) => Promise<void>) => { handlers[name] = handler; };
    this.sendMessage = async (chat: string, text: string, opts: { parse_mode?: string }) => {
      if (refuseMarkdown && opts.parse_mode) throw new Error("can't parse entities");
      posted.push({ text, markdown: !!opts.parse_mode });
      return { message_id: nextId++, chat: { id: chat === "@news" ? -100 : Number(chat) } };
    };
    this.editMessageText = async (text: string) => { edited.push(text); };
  }),
}));

createTestHome("hundredfold-telegram-labels-");
const { TelegramConnector } = await import("../index.js");
const { senderOf } = await import("../../shared/sent-by.js");

beforeEach(() => { posted.length = 0; edited.length = 0; refuseMarkdown = false; });

async function open(extra: Partial<TelegramConnectorConfig> = { addressEmployees: true }) {
  const connector = new TelegramConnector({ botToken: "123456:ABC-DEF", ignoreOldMessagesOnBoot: false, ...extra });
  await connector.start();
  return connector;
}

const record = (id: string, channel = "42") => senderOf({ connector: "telegram", bot: "999", channel }, id);
const to = (label?: string) => ({ channel: "42", sentBy: "dev", ...(label ? { label } : {}) });
/** Lines that fill several messages, with nothing Markdown would change. */
const long = Array.from({ length: 300 }, (_, line) => `line ${line} ${"x".repeat(40)}`).join("\n");

describe("Telegram: the name heading an employee's answer", () => {
  it("is on the first message of a long answer only, and keeps each within the limit", async () => {
    const connector = await open();
    const first = nextId;
    await connector.replyMessage(to("Dev"), long);

    expect(posted.length).toBeGreaterThan(2);
    expect(posted[0]!.text.startsWith("Dev\nline 0 ")).toBe(true);
    expect(posted.slice(1).some((message) => message.text.startsWith("Dev\n"))).toBe(false);
    for (const message of posted) expect(message.text.length).toBeLessThanOrEqual(4096);
    expect(posted.map((message) => message.text).join("\n")).toBe(`Dev\n${long}`);
    expect(record(String(first))).toEqual({ employee: "dev", labelled: true });
    expect(record(String(first + 1))).toEqual({ employee: "dev", labelled: false });
  });

  it("takes no message over the limit with a long name and an answer that just fits without it", async () => {
    const connector = await open();
    await connector.sendMessage(to("N".repeat(64)), "y".repeat(4096));
    expect(posted.map((message) => message.text.length)).toEqual([4096, 65]);
  });

  it("is escaped for Markdown, and sent as it is when the message has to go as plain text", async () => {
    const connector = await open();
    await connector.sendMessage(to("Dev_[QA] *1* `x`"), "**done**");
    expect(posted[0]).toEqual({ text: "Dev\\_\\[QA] \\*1\\* \\`x\\`\n*done*", markdown: true });

    refuseMarkdown = true;
    const id = await connector.sendMessage(to("Dev_[QA] *1*"), "**done**");
    expect(posted[1]).toEqual({ text: "Dev_[QA] *1*\ndone", markdown: false });
    expect(record(id!)).toEqual({ employee: "dev", labelled: true });
  });

  it("stays on a message that is edited", async () => {
    const connector = await open();
    await connector.editMessage({ ...to("Dev_1"), messageTs: "5" }, "z".repeat(5_000));
    expect(edited[0]!.startsWith("Dev\\_1\nzzz")).toBe(true);
    expect(edited[0]!.length).toBe(4096);
  });

  it.each([
    ["with the setting off", {}],
    ["on a connector bound to an employee", { addressEmployees: true, employee: "dev" }],
  ])("changes not a byte %s", async (_, settings) => {
    const connector = await open(settings);
    await connector.replyMessage(to(), long);
    const plain = posted.splice(0);
    await connector.replyMessage(to("Dev"), long);
    await connector.editMessage({ ...to("Dev"), messageTs: "5" }, "done");

    expect(posted).toEqual(plain);
    expect(edited).toEqual(["done"]);
  });

  it("records the chat Telegram names, when a channel is asked for by its public name", async () => {
    const connector = await open();
    const id = await connector.sendMessage({ channel: "@news", sentBy: "dev" }, "posted");
    expect(record(id!, "-100")?.employee).toBe("dev");
  });
});
