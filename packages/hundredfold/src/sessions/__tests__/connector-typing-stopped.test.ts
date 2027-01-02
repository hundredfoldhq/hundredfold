import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connector, IncomingMessage } from "../../shared/types.js";
import { apiContext, connectorMessage, createTestHome, engineResult, eventually, testConfig } from "./helpers/turn-parity-harness.js";

/** What each platform was asked to show, by the fakes below. */
const platform = vi.hoisted(() => ({ typing: [] as string[], sent: [] as string[], whatsappEvents: new Map<string, (event: unknown) => void>() }));

vi.mock("node-telegram-bot-api", () => ({
  default: vi.fn(function (this: Record<string, unknown>) {
    this.sendChatAction = async (_chat: string, action: string) => { platform.typing.push(action); return true; };
    this.sendMessage = async (_chat: string, text: string) => { platform.sent.push(text); return { message_id: 1 }; };
  }),
}));

vi.mock("discord.js", () => ({
  Client: vi.fn(function (this: Record<string, unknown>) {
    const channel = {
      isTextBased: () => true,
      sendTyping: async () => { platform.typing.push("typing"); },
      send: async (text: string) => { platform.sent.push(text); return { id: "m1" }; },
      messages: { fetch: async () => ({ react: async () => {}, reactions: { cache: new Map() } }) },
    };
    this.channels = { fetch: async () => channel };
  }),
  GatewayIntentBits: {},
  Partials: {},
}));

vi.mock("@whiskeysockets/baileys", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: () => ({
    ev: { on: (event: string, handler: (event: unknown) => void) => { platform.whatsappEvents.set(event, handler); } },
    end: async () => {},
    sendMessage: async (_jid: string, { text }: { text: string }) => { platform.sent.push(text); return { key: { id: "m1" } }; },
    sendPresenceUpdate: async (presence: string) => { platform.typing.push(presence); },
  }),
  fetchLatestWaWebVersion: async () => ({ version: undefined }),
  useMultiFileAuthState: async () => ({ state: {}, saveCreds: async () => {} }),
}));

createTestHome("hundredfold-connector-typing-stopped-");
const { initDb } = await import("../../shared/db.js");
const { SessionManager } = await import("../manager.js");
const { getSessionBySessionKey } = await import("../registry.js");
const { interruptSessionTurn } = await import("../../gateway/session-interrupt.js");
const { TelegramConnector } = await import("../../connectors/telegram/index.js");
const { DiscordConnector } = await import("../../connectors/discord/index.js");
const { WhatsAppConnector } = await import("../../connectors/whatsapp/index.js");

const telegram = (settings: object) => async () => new TelegramConnector({ botToken: "123456:ABC-DEF", ...settings });
const telegramChat = { chatId: 42, messageId: 7 };

interface Case {
  name: string;
  connect: () => Promise<Connector>;
  replyContext: IncomingMessage["replyContext"];
  shown: string;
  /** What the platform is told when typing stops. The others are told nothing: theirs runs out. */
  takenDown: string[];
}

const cases: Case[] = [
  { name: "Telegram", connect: telegram({}), replyContext: telegramChat, shown: "typing", takenDown: [] },
  { name: "Telegram bound to an employee", connect: telegram({ addressEmployees: true, employee: "dev" }), replyContext: telegramChat, shown: "typing", takenDown: [] },
  { name: "Telegram addressing employees", connect: telegram({ addressEmployees: true }), replyContext: telegramChat, shown: "typing", takenDown: [] },
  { name: "Discord", connect: async () => new DiscordConnector({}), replyContext: { channel: "c1", messageTs: "7" }, shown: "typing", takenDown: [] },
  {
    name: "WhatsApp",
    connect: async () => {
      const connector = new WhatsAppConnector({});
      await connector.start();
      platform.whatsappEvents.get("connection.update")!({ connection: "open" });
      return connector;
    },
    replyContext: { channel: "15550100@s.whatsapp.net", messageTs: "7" },
    shown: "composing",
    takenDown: ["paused"],
  },
];

beforeEach(() => {
  initDb().exec("DELETE FROM messages; DELETE FROM sessions");
  platform.typing.length = 0;
  platform.sent.length = 0;
  // Only the refresh is faked: the turn itself runs in real time.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(() => { vi.useRealTimers(); });

describe.each(cases)("typing on $name", ({ connect, replyContext, shown, takenDown }) => {
  /** A turn that is working until `release`, or until its engine is killed. */
  async function working() {
    let release: (() => void) | undefined;
    const engine = {
      name: "claude",
      run: () => new Promise((resolve) => { release = () => resolve(engineResult({ result: "answer" })); }),
      isAlive: () => true,
      kill: () => release?.(),
      killAll: () => {},
    };
    const manager = new SessionManager(testConfig(), new Map([["claude", engine]]) as never, "typing-boot");
    const connector = await connect();
    const idle = vi.getTimerCount();
    const say = (text: string) => manager.route({ ...connectorMessage("chat:1", text), replyContext }, connector);
    const turn = say("a long job");
    await eventually(() => platform.typing.length > 0 && release !== undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(platform.typing.length).toBeGreaterThan(1);
    expect(new Set(platform.typing)).toEqual(new Set([shown]));
    platform.typing.length = 0;
    /** What the platform was told from the turn's end on, once nothing is left refreshing. */
    const afterwards = async () => {
      await turn;
      expect(vi.getTimerCount()).toBe(idle);
      await vi.advanceTimersByTimeAsync(60_000);
      return platform.typing;
    };
    return { manager, say, afterwards, release: () => release?.() };
  }

  it("goes away once when the turn answers", async () => {
    const { afterwards, release } = await working();
    release();
    expect(await afterwards()).toEqual(takenDown);
    expect(platform.sent).toEqual(["answer"]);
  });

  it("goes away when /new ends the turn", async () => {
    const { say, afterwards } = await working();
    await say("/new");
    expect(await afterwards()).toEqual(takenDown);
  });

  it("goes away when the turn is stopped", async () => {
    const { manager, afterwards } = await working();
    interruptSessionTurn(apiContext(manager, testConfig()) as never, getSessionBySessionKey("chat:1")!, "Interrupted: stopped", "Stopped");
    expect(await afterwards()).toEqual(takenDown);
  });
});
