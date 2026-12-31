/**
 * Each connector says whether a message is from a one-to-one chat, and with whom. Only that opens private memory to the
 * operator (specs/017-memory-stores, "chat apps"), so anything else must say nothing at all.
 */
import { describe, expect, it, vi } from "vitest";
import { createTestHome } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import type { IncomingMessage } from "../../../shared/types.js";

const hooks = vi.hoisted(() => ({
  telegram: {} as Record<string, (msg: unknown) => Promise<void>>,
  slack: {} as Record<string, (args: { event: Record<string, unknown> }) => Promise<void>>,
  discord: {} as Record<string, (msg: unknown) => Promise<void>>,
  whatsapp: vi.fn(),
  lidPhone: vi.fn<(lid: string) => Promise<string | null>>(),
}));

vi.mock("node-telegram-bot-api", () => ({
  default: vi.fn(function (this: Record<string, unknown>) {
    this.getMe = async () => ({ id: 999, username: "test_bot" });
    this.startPolling = () => {};
    this.on = (name: string, handler: (msg: unknown) => Promise<void>) => { hooks.telegram[name] = handler; };
    this.sendChatAction = async () => true;
  }),
}));

vi.mock("@slack/bolt", () => ({
  App: vi.fn(function (this: Record<string, unknown>) {
    this.client = {
      auth: { test: async () => ({ user_id: "UBOT" }) },
      conversations: { info: async () => ({ channel: { name: "ops" } }), replies: async () => ({ messages: [] }), history: async () => ({ messages: [{ text: "earlier" }] }) },
      reactions: { add: async () => ({}), remove: async () => ({}) },
    };
    this.message = (handler: (args: { event: Record<string, unknown> }) => Promise<void>) => { hooks.slack.message = handler; };
    this.event = (name: string, handler: (args: { event: Record<string, unknown> }) => Promise<void>) => { hooks.slack[name] = handler; };
    this.start = async () => {};
  }),
}));

vi.mock("discord.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Client: vi.fn(function (this: Record<string, unknown>) {
    this.on = (name: string, handler: (msg: unknown) => Promise<void>) => { hooks.discord[name] = handler; };
    this.login = async () => "token";
  }),
}));

vi.mock("@whiskeysockets/baileys", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: vi.fn(() => ({
    user: { id: "15550199:3@s.whatsapp.net", lid: "900:3@lid" },
    ev: { on: hooks.whatsapp },
    updateMediaMessage: vi.fn(),
    signalRepository: { lidMapping: { getPNForLID: hooks.lidPhone } },
  })),
  Browsers: { macOS: () => ["macOS", "Chrome", "test"] },
  DisconnectReason: { loggedOut: 401 },
  fetchLatestWaWebVersion: async () => ({ version: undefined }),
  useMultiFileAuthState: async () => ({ state: {}, saveCreds: vi.fn() }),
}));

createTestHome("hundredfold-direct-sender-");
const { TelegramConnector } = await import("../../telegram/index.js");
const { SlackConnector } = await import("../../slack/index.js");
const { DiscordConnector } = await import("../../discord/index.js");
const { WhatsAppConnector } = await import("../../whatsapp/index.js");
const { ChannelType } = await import("discord.js");

function collect(connector: { onMessage(handler: (msg: IncomingMessage) => void): void }): IncomingMessage[] {
  const seen: IncomingMessage[] = [];
  connector.onMessage((msg) => { seen.push(msg); });
  return seen;
}

describe("which messages are from a one-to-one chat", () => {
  it.each([
    ["a private chat", { id: 42, type: "private" }, 42, "42"],
    ["a group", { id: -100, type: "group" }, 42, undefined],
    ["a supergroup", { id: -100, type: "supergroup" }, 42, undefined],
    ["a channel", { id: -100, type: "channel" }, 42, undefined],
    ["a private chat whose sender is not its other side", { id: 42, type: "private" }, 7, undefined],
  ])("Telegram: %s", async (_name, chat, from, expected) => {
    const connector = new TelegramConnector({ botToken: "123456:ABC-DEF", ignoreOldMessagesOnBoot: false });
    const seen = collect(connector);
    await connector.start();
    await hooks.telegram.message!({ message_id: 1, date: Math.floor(Date.now() / 1000), chat, from: { id: from }, text: "hello" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.directSender).toBe(expected);
  });

  it.each([
    ["a direct message", "im", "U1AAA"],
    ["a group direct message", "mpim", undefined],
    ["a channel", "channel", undefined],
    ["a private channel", "group", undefined],
  ])("Slack: %s", async (_name, type, expected) => {
    const connector = new SlackConnector({ appToken: "xapp-test", botToken: "xoxb-test", ignoreOldMessagesOnBoot: false }, { hasSession: () => true });
    const seen = collect(connector);
    await connector.start();
    await hooks.slack.message!({ event: { user: "U1AAA", channel: "C1", channel_type: type, ts: `9.${type.length}`, thread_ts: "1.1", text: "hello" } });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.directSender).toBe(expected);
  });

  it("Slack: a mention and a reaction are never one, whoever makes them", async () => {
    const connector = new SlackConnector({ appToken: "xapp-test", botToken: "xoxb-test", ignoreOldMessagesOnBoot: false }, { hasSession: () => true });
    const seen = collect(connector);
    await connector.start();
    await hooks.slack.app_mention!({ event: { user: "U1AAA", channel: "C1", ts: "3.1", text: "<@UBOT> hello" } });
    await hooks.slack.reaction_added!({ event: { user: "U1AAA", reaction: "eyes", item: { type: "message", channel: "D1", ts: "2.1" }, event_ts: "2.2" } });
    expect(seen.map((msg) => msg.directSender)).toEqual([undefined, undefined]);
  });

  it.each([
    ["a direct message", ChannelType.DM, "111222333"],
    ["a group direct message", ChannelType.GroupDM, undefined],
    ["a server channel", ChannelType.GuildText, undefined],
    ["a thread", ChannelType.PublicThread, undefined],
  ])("Discord: %s", async (_name, type, expected) => {
    const connector = new DiscordConnector({ botToken: "token", ignoreOldMessagesOnBoot: false });
    const seen = collect(connector);
    await connector.start();
    await hooks.discord.messageCreate!({
      id: "m1", content: "hello", createdTimestamp: Date.now(), author: { id: "111222333", username: "sender", bot: false }, attachments: new Map(), guild: null,
      channel: { id: "c1", type, isDMBased: () => type === ChannelType.DM || type === ChannelType.GroupDM, isThread: () => false, isTextBased: () => true },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.directSender).toBe(expected);
  });

  it.each([
    ["a contact's chat", { remoteJid: "15550100@s.whatsapp.net", fromMe: false }, null, "15550100@s.whatsapp.net"],
    ["a contact's linked id, by their phone number", { remoteJid: "700@lid", fromMe: false }, "15550100:2@s.whatsapp.net", "15550100@s.whatsapp.net"],
    ["the note-to-self chat", { remoteJid: "15550199@s.whatsapp.net", fromMe: true }, null, "self"],
    ["the note-to-self chat by linked id", { remoteJid: "900@lid", fromMe: true }, null, "self"],
  ])("WhatsApp: %s", async (_name, key, phone, expected) => {
    hooks.whatsapp.mockClear();
    hooks.lidPhone.mockResolvedValue(phone);
    const connector = new WhatsAppConnector({ allowFrom: ["15550100@s.whatsapp.net"], ignoreOldMessagesOnBoot: false });
    const seen = collect(connector);
    await connector.start();
    const upsert = hooks.whatsapp.mock.calls.find(([event]) => event === "messages.upsert")![1] as (batch: unknown) => Promise<void>;
    await upsert({ type: "notify", messages: [{ key: { ...key, id: "w1" }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: "hello" } }] });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.directSender).toBe(expected);
  });
});
