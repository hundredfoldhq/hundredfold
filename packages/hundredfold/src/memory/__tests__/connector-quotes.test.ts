/**
 * What a Telegram reply quotes is a hand-over (FR-036): the chat that is given the words is marked with the private boards
 * their sender handed on when it sent them, before its turn starts, or it is not given them.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connector, EngineRunOpts } from "../../shared/types.js";
import type { MemoryWorld } from "./api-world.js";
import { OTHER_OWNER, type PrivateWorld } from "./private-world.js";

const handlers: Record<string, (msg: unknown) => Promise<void>> = {};
const posted: Array<{ id: number; text: string }> = [];

vi.mock("node-telegram-bot-api", () => ({
  default: vi.fn(function (this: Record<string, unknown>) {
    this.getMe = async () => ({ id: 999, username: "test_bot" });
    this.startPolling = () => {};
    this.on = (name: string, handler: (msg: unknown) => Promise<void>) => { handlers[name] = handler; };
    this.sendMessage = async (chat: string, text: string) => {
      posted.push({ id: 1_000 + posted.length, text });
      return { message_id: posted.at(-1)!.id, chat: { id: Number(chat) } };
    };
    this.sendChatAction = async () => true;
  }),
}));

let w: MemoryWorld;
let p: PrivateWorld;
let registry: typeof import("../../sessions/registry.js");
let gateway: Awaited<ReturnType<typeof startGateway>>;

const SECRET = "the safe code is 4417";
const DEV = "telegram:42:@support-agent";
const OTHER = "telegram:42:@platform-agent";

/** The connector side of a gateway. An agent asked to READ answers from the vault's store, and anything else with "ok". */
async function startGateway() {
  const { SessionManager } = await import("../../sessions/manager.js");
  const { TelegramConnector } = await import("../../connectors/telegram/index.js");
  const { CronConnector } = await import("../../connectors/cron/index.js");
  const { routeConnectorMessage } = await import("../../gateway/connector-route.js");
  const { scanOrg } = await import("../../gateway/org.js");
  const { engineResult } = await import("../../sessions/__tests__/helpers/turn-parity-harness.js");
  /** Each turn, with the marks its session had as the engine was started. */
  const turns: Array<{ prompt: string; system: string; marks: string[]; id: string }> = [];
  const engine = {
    name: "claude", isAlive: () => false, kill: () => {}, killAll: () => {},
    async run(opts: EngineRunOpts) {
      const id = w.h.db.prepare("SELECT id FROM sessions WHERE status = 'running'").pluck().get() as string;
      turns.push({ prompt: opts.prompt, system: opts.systemPrompt ?? "", marks: p.marks(id), id });
      if (!/READ/.test(opts.prompt.split("\n\n").at(-1)!)) return engineResult({ result: "ok", sessionId: `native-${id}` });
      const reply = await p.recall(id, "board:vault", "safe code");
      return engineResult({ result: reply.body.entries[0].text, sessionId: `native-${id}` });
    },
  };
  const manager = new SessionManager(w.h.context.getConfig(), new Map([["claude", engine]]) as never, "quotes-boot");
  const connector = new TelegramConnector({ botToken: "123456:ABC-DEF", ignoreOldMessagesOnBoot: false, addressEmployees: true });
  w.h.context.connectors.set("telegram", connector);
  const roster = scanOrg();
  const routed: Array<Promise<unknown>> = [];
  connector.onMessage((msg) => routed.push(routeConnectorMessage(manager, msg, connector, undefined, roster)));
  await connector.start();
  let nextMessage = 1;
  return {
    turns, connector,
    /** Write in the chat, as a reply to a message of the bot's when given one, and answer the last message it then posted. */
    async say(text: string, to?: { id: number; text: string }) {
      await handlers.message!({
        message_id: nextMessage++, date: Math.floor(Date.now() / 1000), chat: { id: 42, type: "private" }, from: { id: 42, username: "sender" }, text,
        ...(to ? { reply_to_message: { message_id: to.id, text: to.text } } : {}),
      });
      await Promise.all(routed);
      return posted.at(-1)!;
    },
    /** A cron job's fire, answered into the chat. `during` happens once its session is there and before its turn. */
    async fire(during: (sessionId: string) => void = () => {}) {
      const cron = new CronConnector(new Map<string, Connector>([["telegram", connector]]), { connector: "telegram", channel: "42" });
      await manager.route({
        connector: "cron", source: "cron", sessionKey: `cron:job:${nextMessage++}`, replyContext: { channel: "42", messageTs: null }, channel: "42",
        user: "system", userId: "system", text: "report", attachments: [], raw: {},
      }, cron, { employee: roster.get("support-agent")!, onSessionReady: (session) => during(session.id) });
      return posted.at(-1)!;
    },
  };
}

beforeAll(async () => {
  w = await (await import("./api-world.js")).startMemoryWorld();
  // The chat is the operator's own one-to-one chat: from any other, private memory is closed (chat-access.test.ts).
  fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "config.yaml"),
    "engines:\n  claude: {}\nconnectors:\n  telegram:\n    botToken: \"123456:ABC-DEF\"\n    operatorId: 42\n");
  p = await (await import("./private-world.js")).privateWorld(w);
  registry = await import("../../sessions/registry.js");
}, 60_000);
afterAll(async () => { await w?.h.close(); });

beforeEach(async () => {
  w.reset();
  w.h.db.exec("DELETE FROM connector_sent_messages; DELETE FROM board_members; DELETE FROM messages; DELETE FROM sessions; DELETE FROM personal_employees");
  posted.length = 0;
  p.hide("vault");
  p.grant("vault", "support-agent");
  await w.write(p.member(), SECRET);
  w.h.db.exec("DELETE FROM sessions");
  gateway = await startGateway();
});

const chat = (key: string) => registry.getSessionBySessionKey(key)!.id;
const lastTurn = () => gateway.turns.at(-1)!;
const saveToCompany = async (key: string) => {
  const reply = await w.as(chat(key), "POST", "/api/memory/entries", { text: SECRET, store: "company" });
  return [reply.status, reply.body.code];
};
const REFUSED = [403, "private_mark"];
const SAVED = [201, undefined];
const post = async (sessionId: string, text: string) => {
  expect((await w.as(sessionId, "POST", "/api/connectors/telegram/send", { channel: "42", text })).status).toBe(200);
  return posted.at(-1)!;
};

/** The chat got the words, and the vault's mark with them. */
async function handedOver(key: string) {
  expect(lastTurn().id).toBe(chat(key));
  expect(lastTurn().prompt).toContain(SECRET);
  expect(lastTurn().marks).toEqual(["vault"]);
  expect(await saveToCompany(key)).toEqual(REFUSED);
}

/** The chat got the words of a message that carried nothing private. */
async function unmarked(key: string, words: string) {
  expect(lastTurn().prompt).toContain(words);
  expect(p.marks(chat(key))).toEqual([]);
  expect(await saveToCompany(key)).toEqual(SAVED);
}

describe("a reply that quotes private words marks the chat it goes to", () => {
  it("when that is the same agent's new chat, which is told so in its first turn", async () => {
    const answer = await gateway.say("@support-agent READ it");
    expect(answer.text).toContain(SECRET);
    await gateway.say("@support-agent /new");
    await gateway.say("keep that", answer);
    await handedOver(DEV);
    expect(lastTurn().system).toMatch(/You write to \*\*Vault\*\*, because this session works with private content/);
  });

  it("when that is another agent's, who may not read the store", async () => {
    // Somebody else's board, so nobody reads it through the operator, whom a Telegram chat acts for.
    const { makePrivate } = await import("../../calendar/__tests__/private-boards-fixture.js");
    makePrivate(w.h.db, "vault", { changedBy: OTHER_OWNER });
    w.h.db.prepare("INSERT OR REPLACE INTO board_members (user_id, department, role, granted_by, granted_at) VALUES ('somebody', 'vault', 'owner', 'test', 1)").run();
    const answer = await gateway.say("@support-agent READ it");
    await gateway.say("@platform-agent keep that", answer);
    await handedOver(OTHER);
    expect((await p.recall(chat(OTHER), "board:vault")).status).toBe(403);
    expect(lastTurn().system).toContain("Your writes go to a private store you cannot read");
    expect(lastTurn().system).not.toMatch(/vault/i);
  });

  it("when a marked chat posted them with the send tool", async () => {
    await gateway.say("keep that", await post(p.member("vault", "support-agent"), SECRET));
    await handedOver(DEV);
  });

  it("when the chat is already running a conversation, which is told so in the turn that has them", async () => {
    await gateway.say("@support-agent hello");
    await gateway.say("keep that", await post(p.member("vault", "support-agent"), SECRET));
    await handedOver(DEV);
    expect(lastTurn().prompt).toContain("This session has received private content from Vault");
  });

  it("when they are a later part of a long answer", async () => {
    await post(p.member("vault", "support-agent"), `${"x".repeat(4_096)} ${SECRET}`);
    expect(posted).toHaveLength(2);
    await gateway.say("keep that", posted[1]);
    await handedOver(DEV);
  });

  it("when a marked cron job delivered them, or a marked chat's command answer is replied to", async () => {
    const report = await gateway.fire((id) => p.mark(id, "vault"));
    await gateway.say("keep that", { ...report, text: SECRET });
    await handedOver(DEV);

    const status = await gateway.say("@support-agent /status");
    await gateway.say("@platform-agent keep that", { ...status, text: `SUPPORT-AGENT\n${SECRET}` });
    await handedOver(OTHER);
  });
});

describe("a cron job's answer that is delivered later, as after a sign-in", () => {
  it("carries what its session had read", async () => {
    const { deliverCronAnswer } = await import("../../gateway/connector-reply.js");
    const id = p.member("vault", "support-agent");
    const delivery = { deliveryConnector: "telegram", deliveryChannel: "42" };
    await deliverCronAnswer({ id, employee: "support-agent", replyContext: null, transportMeta: delivery }, SECRET, w.h.context.connectors);
    await gateway.say("keep that", posted.at(-1)!);
    await handedOver(DEV);
  });
});

describe("a reply that quotes nothing private marks nothing", () => {
  it("from a chat or a cron job that has read nothing private", async () => {
    await gateway.say("keep that", await gateway.fire());
    await unmarked(DEV, 'from support-agent: "ok"');
    await gateway.say("@platform-agent keep that", await post(w.session("support-agent").id, "all well"));
    await unmarked(OTHER, "all well");
  });

  it("from before the chat that sent it read anything private", async () => {
    const early = await gateway.say("@support-agent hello");
    await gateway.say("@support-agent READ it");
    expect(p.marks(chat(DEV))).toEqual(["vault"]);
    await gateway.say("@platform-agent keep that", early);
    await unmarked(OTHER, 'from support-agent: "ok"');
  });

  it("and neither does a command, nor the answer to /new, which is the gateway's own", async () => {
    const answer = await gateway.say("@support-agent READ it");
    await gateway.say("@platform-agent hello");
    await gateway.say("@platform-agent /model opus", answer);
    expect(p.marks(chat(OTHER))).toEqual([]);

    const reset = await gateway.say("@support-agent /new");
    await gateway.say("start on this", reset);
    await unmarked(DEV, "Starting fresh");
  });

  it("from a person's own agent that has read their personal board alone, as when it messages a colleague", async () => {
    const { recordPersonalEmployee } = await import("../../calendar/privacy/personal-employees.js");
    const { makePrivate } = await import("../../calendar/__tests__/private-boards-fixture.js");
    makePrivate(w.h.db, "vault", { personalOwner: "@operator" });
    recordPersonalEmployee(w.h.db, { employee: "vault-agent", department: "vault", person: "@operator", fingerprint: "f" });
    const own = w.session("vault-agent").id;
    expect(p.marks(own)).toEqual(["vault"]);
    await gateway.say("@platform-agent keep that", await post(own, "the rota moved"));
    await unmarked(OTHER, "the rota moved");

    p.hide("support");
    p.mark(own, "support");
    await gateway.say("@platform-agent and that", await post(own, "the support plan"));
    expect(lastTurn().marks).toEqual(["support", "vault"]);
  });
});

describe("a board opened again", () => {
  it("holds back nothing while it is open, and marks the chat again once it is private", async () => {
    const answer = await gateway.say("@support-agent READ it");
    w.h.db.exec("UPDATE board_privacy SET private = 0");
    await gateway.say("@platform-agent keep that", answer);
    expect(lastTurn().prompt).toContain(SECRET);
    expect(await saveToCompany(OTHER)).toEqual(SAVED);
    p.hide("vault");
    expect(await saveToCompany(OTHER)).toEqual(REFUSED);
  });
});

describe("what cannot be known or recorded", () => {
  /** The person's words arrived, without the ones they answer. */
  function wordsAlone(key: string) {
    expect(lastTurn().id).toBe(chat(key));
    expect(lastTurn().prompt).toContain("keep that");
    expect(lastTurn().prompt).not.toMatch(/safe code|In reply to/);
    expect(p.marks(chat(key))).toEqual([]);
  }

  it("leaves the words out when the sender's boards could not be read as it sent them", async () => {
    const from = p.member("vault", "support-agent");
    const prepare = w.h.db.prepare.bind(w.h.db);
    let reading = false;
    const db = vi.spyOn(w.h.db, "prepare").mockImplementation(((sql: string) => {
      if (reading && /FROM session_private_marks/.test(sql)) throw new Error("database is locked");
      return prepare(sql);
    }) as never);
    reading = true;
    try {
      await gateway.connector.sendMessage({ channel: "42", sentBy: { employee: "support-agent", session: from } }, SECRET);
    } finally {
      db.mockRestore();
    }
    expect(posted.at(-1)!.text).toBe(SECRET);
    expect(w.h.db.prepare("SELECT employee, boards FROM connector_sent_messages").all()).toEqual([{ employee: "support-agent", boards: null }]);

    await gateway.say("keep that", posted.at(-1)!);
    wordsAlone(DEV);
  });

  it("leaves the words out when the mark cannot be written", async () => {
    const message = await post(p.member("vault", "support-agent"), SECRET);
    w.h.db.exec("CREATE TRIGGER no_marks BEFORE INSERT ON session_private_marks BEGIN SELECT RAISE(ABORT, 'no marks'); END");
    try {
      await gateway.say("keep that", message);
    } finally {
      w.h.db.exec("DROP TRIGGER no_marks");
    }
    wordsAlone(DEV);
  });
});
