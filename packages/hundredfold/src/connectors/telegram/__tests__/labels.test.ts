import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestHome } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import type { IncomingMessage, TelegramConnectorConfig } from "../../../shared/types.js";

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
    // The sign-in messages are sent with no options at all.
    this.sendMessage = async (chat: string, text: string, opts: { parse_mode?: string } = {}) => {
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
const { formatAndChunk } = await import("../../shared/format.js");
const { markdownToTelegram } = await import("../format.js");

beforeEach(() => { posted.length = 0; edited.length = 0; refuseMarkdown = false; });

async function open(extra: Partial<TelegramConnectorConfig> = { addressEmployees: true }) {
  const connector = new TelegramConnector({ botToken: "123456:ABC-DEF", ignoreOldMessagesOnBoot: false, ...extra });
  await connector.start();
  return connector;
}

const record = (id: string, channel = "42") => senderOf({ connector: "telegram", bot: "999", channel }, id);
const to = (label?: string) => ({ channel: "42", sentBy: { employee: "dev", session: "s" }, ...(label ? { label } : {}) });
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
    expect(record(String(first))).toEqual({ employee: "dev", labelled: true, boards: [] });
    expect(record(String(first + 1))).toEqual({ employee: "dev", labelled: false, boards: [] });
  });

  it("leaves an answer just under the limit whole, over two messages once the name is added", async () => {
    const connector = await open();
    const answer = `${"y".repeat(4000)} ${"z".repeat(94)}`;
    await connector.sendMessage(to("Dev Lead"), answer);
    expect(posted.map((message) => message.text)).toEqual([`Dev Lead\n${"y".repeat(4000)}`, "z".repeat(94)]);
  });

  it("takes no message over the limit with a long name and an answer that just fits without it", async () => {
    const connector = await open();
    await connector.sendMessage(to("N".repeat(64)), "y".repeat(4096));
    expect(posted.map((message) => message.text.length)).toEqual([4096, 65]);
  });

  it("heads the first words of an answer that opens with blank lines, within the limit", async () => {
    const connector = await open();
    await connector.replyMessage(to("Dev"), "\n\nhello");
    expect(posted.map((message) => message.text)).toEqual(["Dev\nhello"]);

    for (const opening of ["\n\n", "  "]) {
      posted.length = 0;
      await connector.replyMessage(to("Dev"), opening + "y".repeat(5_000));
      expect(posted.map((message) => message.text)).toEqual([`Dev\n${"y".repeat(4_092)}`, "y".repeat(908)]);
    }
  });

  it("is escaped for Markdown, and sent as it is when the message has to go as plain text", async () => {
    const connector = await open();
    await connector.sendMessage(to("Dev_[QA] *1* `x`"), "**done**");
    expect(posted[0]).toEqual({ text: "Dev\\_\\[QA] \\*1\\* \\`x\\`\n*done*", markdown: true });

    refuseMarkdown = true;
    const id = await connector.sendMessage(to("Dev_[QA] *1*"), "**done**");
    expect(posted[1]).toEqual({ text: "Dev_[QA] *1*\ndone", markdown: false });
    expect(record(id!)).toEqual({ employee: "dev", labelled: true, boards: [] });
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
    await connector.replyMessage(to("Dev"), long);
    await connector.editMessage({ ...to("Dev"), messageTs: "5" }, "done");

    // What went to Telegram before there were labels: the converted text, cut at its own limit.
    expect(posted.map((message) => message.text)).toEqual(formatAndChunk(long, 4096, markdownToTelegram));
    expect(edited).toEqual(["done"]);
  });

  it("is on no sign-in message", async () => {
    await open({ addressEmployees: true, telegramAuth: { enabled: true, ownerUserIds: [1] }, allowFrom: [1] });
    await handlers.message!({
      message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: 1, type: "private" }, from: { id: 1 }, text: "/auth_cancel",
    });
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(0));
    expect(posted[0]!.text.startsWith("Dev")).toBe(false);
    expect(record(String(nextId - 1), "1")).toBeUndefined();
  });

  it("records the chat Telegram names, when a channel is asked for by its public name", async () => {
    const connector = await open();
    const id = await connector.sendMessage({ channel: "@news", sentBy: { employee: "dev", session: "s" } }, "posted");
    expect(record(id!, "-100")?.employee).toBe("dev");
  });
});

describe("Telegram: the words of a replied-to message", () => {
  /** What the gateway is told was said, when the bot's message `id`, reading `text`, is replied to. */
  async function replied(id: string, text: string): Promise<string | undefined> {
    const connector = await open();
    const received: IncomingMessage[] = [];
    connector.onMessage((msg) => received.push(msg));
    await handlers.message!({
      message_id: 9_000, date: Math.floor(Date.now() / 1000), chat: { id: 42, type: "group" }, from: { id: 1 }, text: "ok",
      reply_to_message: { message_id: Number(id), text },
    });
    return received[0]!.answeredText;
  }

  it("lose the line the gateway added, and only that one, whatever the name has since become", async () => {
    const connector = await open();
    const id = await connector.sendMessage(to("Old Name"), "Old Name\nis what I was called");
    expect(await replied(id!, "Old Name\nOld Name\nis what I was called")).toBe("Old Name\nis what I was called");
  });

  it("keep a first line that reads like a name on a message nothing was added to", async () => {
    const connector = await open();
    const id = await connector.sendMessage(to(), "Dev Lead\nwrote this itself");
    expect(await replied(id!, "Dev Lead\nwrote this itself")).toBe("Dev Lead\nwrote this itself");
  });

  it("lose nothing from a later part of a long answer", async () => {
    const connector = await open();
    const id = await connector.sendMessage(to("Dev"), long);
    const part = posted[posted.length - 1]!.text;
    expect(await replied(id!, part)).toBe(part);
  });
});
