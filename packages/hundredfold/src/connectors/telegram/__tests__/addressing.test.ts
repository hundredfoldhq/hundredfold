import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createTestHome } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import type { IncomingMessage, TelegramConnectorConfig } from "../../../shared/types.js";

const handlers: Record<string, (msg: unknown) => Promise<void>> = {};
let nextId = 100;
const dictation = { transcript: "" };

vi.mock("node-telegram-bot-api", () => ({
  default: vi.fn(function (this: any) {
    this.getMe = async () => ({ id: 999, username: "test_bot" });
    this.startPolling = () => {};
    this.on = (name: string, handler: (msg: unknown) => Promise<void>) => { handlers[name] = handler; };
    this.sendMessage = async () => ({ message_id: nextId++ });
    this.sendChatAction = async () => true;
    this.downloadFile = async (fileId: string, dir: string) => {
      const file = path.join(dir, `${fileId}.jpg`);
      fs.writeFileSync(file, "file contents");
      return file;
    };
  }),
}));

vi.mock("../../../voice/dictation.js", () => ({
  DictationError: class extends Error {},
  liveDictationUnavailableReason: () => undefined,
  transcribeAudioFile: async () => dictation.transcript,
}));

createTestHome("hundredfold-telegram-addressing-");
const { initDb } = await import("../../../shared/db.js");
const { TelegramConnector } = await import("../index.js");
const { senderOf } = await import("../../shared/sent-by.js");

beforeEach(() => { initDb().prepare("DELETE FROM connector_sent_messages").run(); });

async function open(extra: Partial<TelegramConnectorConfig> = { addressEmployees: true }) {
  const connector = new TelegramConnector({ botToken: "123456:ABC-DEF", ignoreOldMessagesOnBoot: false, ...extra });
  const received: IncomingMessage[] = [];
  connector.onMessage((msg) => received.push(msg));
  await connector.start();
  return { connector, received };
}

const incoming = (messageId: number, extra: Record<string, unknown>) => handlers.message!({
  message_id: messageId,
  date: Math.floor(Date.now() / 1000),
  chat: { id: 42, type: "group" },
  from: { id: 1, username: "sender" },
  ...extra,
});

const who = (id: string, channel = "42") => senderOf({ connector: "telegram", bot: "999", channel }, id)?.employee;

const target = (employee?: string) => ({ channel: "42", ...(employee ? { sentBy: { employee, session: "s" } } : {}) });

describe("Telegram: who sent what", () => {
  it("is recorded for every message of a long answer, sent or replied", async () => {
    const { connector } = await open();
    const first = nextId;
    await connector.sendMessage(target("dev"), "a".repeat(9_000));
    const last = nextId - 1;
    expect(last).toBeGreaterThan(first);
    for (let id = first; id <= last; id += 1) expect(who(String(id))).toBe("dev");

    const replied = await connector.replyMessage(target("writer"), "done");
    expect(who(replied!)).toBe("writer");
  });

  it("is not recorded for a message no employee sent", async () => {
    const { connector } = await open();
    const id = await connector.sendMessage(target(), "hello");
    expect(who(id!)).toBeUndefined();
  });

  it.each([
    ["with the setting off", {}],
    ["on a connector bound to an employee", { addressEmployees: true, employee: "dev" }],
  ])("is neither recorded nor looked up %s", async (_, extra) => {
    const on = await open();
    const earlier = await on.connector.sendMessage(target("dev"), "earlier");

    const { connector, received } = await open(extra);
    const id = await connector.sendMessage(target("dev"), "hello");
    expect(who(id!)).toBeUndefined();
    await incoming(1, { text: "@writer hi", reply_to_message: { message_id: Number(earlier) } });
    expect(received[0]).not.toHaveProperty("answersEmployee");
    expect(received[0]).not.toHaveProperty("addressText");
  });
});

describe("Telegram: what a message replies to", () => {
  it("is still known to a connector started afresh", async () => {
    const before = await open();
    const sent = await before.connector.sendMessage(target("dev"), "Built.");

    const { received } = await open();
    await incoming(2, { text: "ship it", reply_to_message: { message_id: Number(sent) } });
    expect(received[0]).toMatchObject({ answersEmployee: "dev", addressText: "ship it" });
  });

  it("is never guessed from the text of the message replied to", async () => {
    const { received } = await open();
    await incoming(3, { text: "yes", reply_to_message: { message_id: 7, text: "@dev says: shall I?" } });
    expect(received[0]!.answersEmployee).toBeUndefined();
  });

  it("is kept to the chat it was sent to", async () => {
    const { connector, received } = await open();
    const sent = await connector.sendMessage(target("dev"), "Built.");
    await incoming(4, { text: "ok", chat: { id: 43, type: "group" }, reply_to_message: { message_id: Number(sent) } });
    expect(received[0]!.answersEmployee).toBeUndefined();
  });
});

describe("Telegram: where an address is looked for", () => {
  it("is nowhere in forwarded words", async () => {
    const { received } = await open();
    await incoming(5, { text: "@dev do this", forward_origin: { type: "user" } });
    expect(received[0]).toMatchObject({ addressText: "", text: "@dev do this" });
  });

  it("is not in the transcript of a recording", async () => {
    dictation.transcript = "@dev do this";
    const { received } = await open();
    await incoming(6, { voice: { file_id: "note", duration: 2 } });
    expect(received[0]).toMatchObject({ addressText: "", text: "@dev do this" });
  });

  it("is in the caption of a recording, ahead of its transcript", async () => {
    dictation.transcript = "the words said";
    const { received } = await open();
    await incoming(7, { audio: { file_id: "clip", duration: 2 }, caption: "@dev listen" });
    expect(received[0]).toMatchObject({ addressText: "@dev listen", text: "@dev listen\n\nthe words said" });
  });

  it("is, for every part of an album, the caption that one part carries", async () => {
    const { received } = await open();
    await Promise.all([
      incoming(8, { media_group_id: "g", photo: [{ file_id: "one" }] }),
      incoming(9, { media_group_id: "g", photo: [{ file_id: "two" }], caption: "@dev compare" }),
    ]);
    expect(received.map((msg) => [msg.addressText, msg.album, msg.attachments.length]))
      .toEqual([["@dev compare", "42:g", 1], ["@dev compare", "42:g", 1]]);
  });
});
