import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import { createTestHome, engineResult, eventually, testConfig } from "../../sessions/__tests__/helpers/turn-parity-harness.js";
import type { Connector, Employee, EngineRunOpts, TelegramConnectorConfig } from "../../shared/types.js";

const handlers: Record<string, (msg: unknown) => Promise<void>> = {};
/** What the bot posted, in order. */
const posted: Array<{ chat: string; text: string; id: number }> = [];
let nextBotMessage = 1_000;
let botId = 999;
const recordings = { unheard: new Set<string>() };

vi.mock("node-telegram-bot-api", () => ({
  default: vi.fn(function (this: any) {
    this.getMe = async () => ({ id: botId, username: "Test_Bot" });
    this.startPolling = () => {};
    this.on = (name: string, handler: (msg: unknown) => Promise<void>) => { handlers[name] = handler; };
    this.sendMessage = async (chat: string, text: string) => {
      posted.push({ chat: String(chat), text, id: nextBotMessage });
      return { message_id: nextBotMessage++ };
    };
    this.sendChatAction = async () => true;
    this.downloadFile = async (fileId: string, dir: string) => {
      const file = path.join(dir, `${fileId}.jpg`);
      fs.writeFileSync(file, "file contents");
      return file;
    };
  }),
}));

vi.mock("../../voice/dictation.js", () => ({
  DictationError: class extends Error {},
  liveDictationUnavailableReason: () => undefined,
  transcribeAudioFile: async (file: string) => ([...recordings.unheard].some((name) => file.includes(name)) ? "" : "spoken words"),
}));

const home = createTestHome("hundredfold-connector-address-");
fs.writeFileSync(path.join(home, "org", "dev.yaml"), "name: dev\ndisplayName: Dev Lead\nengine: claude\npersona: fixture\n");
const { initDb } = await import("../../shared/db.js");
const { ORG_DIR, TMP_DIR } = await import("../../shared/paths.js");
const { scanOrg } = await import("../org.js");
const registry = await import("../../sessions/registry.js");
const { SessionManager } = await import("../../sessions/manager.js");
const { TelegramConnector } = await import("../../connectors/telegram/index.js");
const { senderOf, recordSender, REMEMBERED_PER_CHAT } = await import("../../connectors/shared/sent-by.js");
const { routeConnectorMessage } = await import("../connector-route.js");
const { deliverConnectorReply, deliverCronAnswer } = await import("../connector-reply.js");
const { recordPersonalEmployee } = await import("../../calendar/privacy/personal-employees.js");
const scope = await import("../../work-items/department-scope.js");
const identity = await import("../../mcp/identity.js");
const api = await import("../api.js");

const CHAT = { connector: "telegram", bot: "999", channel: "42" };
const sentByDev = { employee: "dev", labelled: false, boards: [] };
const who = (id: string, channel = "42") => senderOf({ ...CHAT, channel }, id)?.employee;
const employee = (name: string): Employee => ({ name, engine: "claude", persona: "fixture" }) as never;
let roster = new Map<string, Employee>();
const runs: EngineRunOpts[] = [];
const engine = {
  name: "claude",
  async run(opts: EngineRunOpts) { runs.push(opts); return engineResult({ result: `answer ${runs.length}` }); },
  isAlive: () => false,
  kill: () => {},
  killAll: () => {},
};

/** A gateway's connector side, as `server.ts` wires it. Each call is one started afresh. */
async function start(settings: Partial<TelegramConnectorConfig> = { addressEmployees: true }) {
  const manager = new SessionManager(testConfig(), new Map([["claude", engine]]) as never, "address-boot");
  const connector = new TelegramConnector({ botToken: "123456:ABC-DEF", ignoreOldMessagesOnBoot: false, ...settings });
  const routed: Array<Promise<unknown>> = [];
  const bound = settings.employee ? roster.get(settings.employee) : undefined;
  connector.onMessage((msg) => routed.push(routeConnectorMessage(manager, msg, connector, bound, roster)));
  await connector.start();
  let nextMessage = 1;
  /** One message arriving, waited for until its turn is over. */
  const send = async (text: string | undefined, extra: Record<string, unknown> = {}) => {
    const before = routed.length;
    await handlers.message!({
      message_id: nextMessage++,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 42, type: "group" },
      from: { id: 1, username: "sender" },
      ...(text === undefined ? {} : { text }),
      ...extra,
    });
    await Promise.all(routed.slice(before));
  };
  return { connector, manager, send, routed };
}

/** A reply, made with Telegram's reply feature, to the bot's message `id`. */
const replyingTo = (id: number) => {
  const original = posted.find((message) => message.id === id);
  return { reply_to_message: { message_id: id, text: original?.text ?? "earlier words" } };
};
const last = () => posted[posted.length - 1]!;
const session = (key = "telegram:42") => registry.getSessionBySessionKey(key);
const sessionKeys = () => (initDb().prepare("SELECT session_key FROM sessions ORDER BY session_key").pluck().all() as string[]);
const unreachable = (name: string) => `No agent called "${name}" can be reached from here. Your message was not delivered.`;
const UNREACHABLE_REPLY = "The agent you replied to can't be reached from here. Your message was not delivered.";

beforeAll(() => { fs.mkdirSync(TMP_DIR, { recursive: true }); initDb(); });

beforeEach(() => {
  initDb().exec("DELETE FROM connector_sent_messages; DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions; DELETE FROM personal_employees");
  roster = new Map(["dev", "writer", "locked", "mine"].map((name) => [name, employee(name)]));
  posted.length = 0;
  runs.length = 0;
  botId = 999;
  recordings.unheard.clear();
  scope.setEmployeeDepartmentResolver((name) => (name === "locked" ? "vault" : undefined));
  scope.setDepartmentScopeResolver((department) => (department === "vault" ? "scoped" : "open"));
  recordPersonalEmployee(initDb(), { employee: "mine", department: "home", person: "operator", fingerprint: "f" });
});

describe("a message that starts with @<employee>", () => {
  it("goes to that employee's own session for the chat, without the address", async () => {
    const { send } = await start();
    await send("hello");
    await send("@dev fix the build");
    await send("@DEV, and the tests");

    expect(sessionKeys()).toEqual(["telegram:42", "telegram:42:@dev"]);
    expect(session("telegram:42:@dev")!.employee).toBe("dev");
    expect(session()!.employee).toBeNull();
    expect(runs.map((run) => run.prompt)).toEqual(["hello", "fix the build", "and the tests"]);
    expect(runs[2]!.sessionId).toBe(runs[1]!.sessionId);
  });

  it("keeps each chat's session apart", async () => {
    const { send } = await start();
    await send("@dev one");
    await send("@dev two", { chat: { id: 43, type: "private" } });
    expect(sessionKeys()).toEqual(["telegram:42:@dev", "telegram:43:@dev"]);
  });

  it("carries a file named in its caption", async () => {
    const { send } = await start();
    await send(undefined, { caption: "@dev look", photo: [{ file_id: "picture" }] });
    expect(session("telegram:42:@dev")).toBeDefined();
    expect(runs[0]!.attachments).toHaveLength(1);
    expect(runs[0]!.typedText).toBe("look");
  });

  it.each([
    ["further in", { text: "ask @dev to fix it" }],
    ["in forwarded words", { text: "@dev fix it", forward_origin: { type: "user" } }],
    ["that is the bot's own username", { text: "@test_bot fix it" }],
    ["that is the bot's own username, shared by an employee", { text: "@Test_Bot fix it" }],
  ])("is routed as before for a name %s", async (_, message) => {
    roster.set("test_bot", employee("test_bot"));
    const { send } = await start();
    await send(message.text, message);
    expect(sessionKeys()).toEqual(["telegram:42"]);
    expect(runs[0]!.prompt).toBe(message.text);
  });

  it.each(["ghost", "locked", "mine", "somebody_on_telegram"])("is answered in the same words when @%s cannot be reached, and reaches no session", async (name) => {
    const { send } = await start();
    await send(`@${name} are you there`);
    expect(posted.map((message) => message.text)).toEqual([unreachable(name)]);
    expect(sessionKeys()).toEqual([]);
  });

  it("is answered once for a whole album, none of which is delivered", async () => {
    const { send } = await start();
    await Promise.all([
      send(undefined, { media_group_id: "g", photo: [{ file_id: "one" }], caption: "@ghost look" }),
      send(undefined, { media_group_id: "g", photo: [{ file_id: "two" }] }),
    ]);
    expect(posted).toHaveLength(1);
    expect(sessionKeys()).toEqual([]);
  });

  it("takes a whole album to the employee one caption names", async () => {
    const { send } = await start();
    await Promise.all([
      send(undefined, { media_group_id: "g", photo: [{ file_id: "one" }] }),
      send(undefined, { media_group_id: "g", photo: [{ file_id: "two" }], caption: "@dev look" }),
    ]);
    await eventually(() => runs.length === 2);
    expect(sessionKeys()).toEqual(["telegram:42:@dev"]);
  });
});

describe("a reply to an employee's message", () => {
  it("goes to the same employee, with the words it answers, after a restart too", async () => {
    await (await start()).send("@dev fix the build");
    const answer = last();

    const after = await start();
    await after.send("ship it", replyingTo(answer.id));

    expect(sessionKeys()).toEqual(["telegram:42:@dev"]);
    expect(runs[1]!.sessionId).toBe(runs[0]!.sessionId);
    expect(answer.text).toBe("Dev Lead\nanswer 1");
    // The words are given without the name that headed them.
    expect(runs[1]!.prompt).toBe('[In reply to this message from dev: "answer 1"]\n\nship it');
    expect(runs[1]!.typedText).toBe("ship it");
  });

  it("goes to the employee typed instead, or nowhere when that one cannot be reached", async () => {
    const { send } = await start();
    await send("@dev fix the build");
    const answer = last();
    await send("@writer describe this", replyingTo(answer.id));
    expect(runs[1]!.prompt).toContain('from dev: "answer 1"');
    expect(runs[1]!.sessionId).toBe(session("telegram:42:@writer")!.id);

    await send("@ghost describe this", replyingTo(answer.id));
    expect(runs).toHaveLength(2);
    expect(last().text).toBe(unreachable("ghost"));
  });

  it("is routed as before when no employee sent the message, a refusal included", async () => {
    const { send } = await start();
    await send("hello");
    await send("and you", replyingTo(last().id));
    await send("@ghost hi");
    await send("why not", replyingTo(last().id));
    await send("so", { reply_to_message: { message_id: 5, text: "@dev says: shall I?" } });

    expect(sessionKeys()).toEqual(["telegram:42"]);
    expect(runs.map((run) => run.prompt)).toEqual(["hello", "and you", "why not", "so"]);
  });

  it.each(["removed", "scoped", "personal"])("is answered when its employee is since %s", async (how) => {
    const { send } = await start();
    await send("@dev fix the build");
    const answer = last();
    if (how === "removed") roster.delete("dev");
    // A turn re-reads the departments, so both of what the test says of them are said again.
    if (how === "scoped") {
      scope.setEmployeeDepartmentResolver((name) => (name === "dev" ? "vault" : undefined));
      scope.setDepartmentScopeResolver(() => "scoped");
    }
    if (how === "personal") recordPersonalEmployee(initDb(), { employee: "dev", department: "home", person: "operator", fingerprint: "f" });

    await send("ship it", replyingTo(answer.id));

    expect(last().text).toBe(UNREACHABLE_REPLY);
    expect(runs).toHaveLength(1);
    expect(sessionKeys()).toEqual(["telegram:42:@dev"]);
  });
});

describe("commands", () => {
  it("act on the addressed employee's session, by name or by reply, with nothing quoted ahead", async () => {
    const { send } = await start();
    await send("hello");
    await send("@dev fix the build");
    const answer = last();

    await send("@dev /model opus");
    expect(session("telegram:42:@dev")!.model).toBe("opus");
    expect(session()!.model).not.toBe("opus");

    await send("/status", replyingTo(answer.id));
    expect(last().text).toContain(`Session: ${session("telegram:42:@dev")!.id}`);
    // What the gateway answers for that session is that employee's too.
    expect(who(String(last().id))).toBe("dev");

    await send("/new", replyingTo(last().id));
    expect(sessionKeys()).toEqual(["telegram:42"]);
    expect(runs).toHaveLength(2);
  });

  it("sends any other slash text to the employee as typed, /stop included", async () => {
    const { send } = await start();
    await send("@dev first");
    await send("/stop", replyingTo(last().id));
    expect(runs[1]!.prompt).toBe("/stop");
    expect(runs[1]!.sessionId).toBe(runs[0]!.sessionId);
  });
});

describe("with addressing off, or a connector bound to an employee", () => {
  it.each([
    ["off", {}, null],
    ["bound", { addressEmployees: true, employee: "writer" }, "writer"],
  ])("routes as before when %s", async (_, settings, to) => {
    // A record left from when it was on changes nothing.
    recordSender(CHAT, "77", sentByDev);
    const { send } = await start(settings);
    await send("@dev fix it");
    await send("@ghost hi");
    await send("go", replyingTo(77));

    expect(sessionKeys()).toEqual(["telegram:42"]);
    expect(session()!.employee).toBe(to);
    expect(runs.map((run) => run.prompt)).toEqual(["@dev fix it", "@ghost hi", "go"]);
    expect(posted.every((message) => who(String(message.id)) === undefined)).toBe(true);
  });
});

describe("what an employee sends by other ways", () => {
  const delivery = { deliveryConnector: "telegram", deliveryChannel: "42" };

  it("is theirs when a later turn's answer is relayed, or a re-run cron answer is delivered", async () => {
    const { connector } = await start();
    const connectors = new Map<string, Connector>([["telegram", connector]]);

    await deliverConnectorReply(
      { id: "s", source: "telegram", connector: "telegram", replyContext: { chatId: 42 }, employee: "dev", sourceRef: "telegram:42:@dev" }, "follow-up", connectors,
    );
    expect(who(String(last().id))).toBe("dev");

    await deliverCronAnswer({ id: "s", transportMeta: delivery, replyContext: null, employee: "writer" }, "the report", connectors);
    expect(who(String(last().id))).toBe("writer");
  });

  it("is theirs when their cron job delivers it, and nobody's when the job names no employee", async () => {
    const { connector, manager } = await start();
    const { CronConnector } = await import("../../connectors/cron/index.js");
    const cron = new CronConnector(new Map([["telegram", connector]]), { connector: "telegram", channel: "42" });
    const fire = (key: string, as?: Employee) => manager.route({
      connector: "cron", source: "cron", sessionKey: key, replyContext: { channel: "42", messageTs: null }, channel: "42",
      user: "system", userId: "system", text: "report", attachments: [], raw: {},
    }, cron, as ? { employee: as } : {});

    await fire("cron:a:1", roster.get("dev"));
    expect(who(String(last().id))).toBe("dev");
    // The job's own words, with no name above them.
    expect(last().text).toBe("answer 1");
    await fire("cron:b:1");
    expect(who(String(last().id))).toBeUndefined();
  });

  it("is theirs when their session posts through the send route, and a reply reaches them", async () => {
    const { connector, send } = await start();
    const context = {
      getConfig: () => ({ gateway: {} }),
      connectors: new Map<string, Connector>([["telegram", connector]]),
      gatewayAuthToken: "test-token-with-at-least-thirty-two-characters",
    } as unknown as import("../api.js").ApiContext;
    const post = async (headers: Record<string, string>) => {
      const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ channel: "42", text: "posted" }))]), {
        method: "POST", url: "/api/connectors/telegram/send", headers: { host: "gateway.test", "content-type": "application/json", ...headers },
      });
      const res = { writeHead() { return this; }, setHeader() { return this; }, end() {} } as unknown as ServerResponse;
      await api.handleApiRequest(req as never, res, context);
      return String(last().id);
    };
    const asSession = (id: string) => ({
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    });
    const row = (key: string, name?: string) => registry.createSession({
      engine: "claude", source: "web", sourceRef: key, sessionKey: key, ...(name ? { employee: name } : {}), prompt: "p",
    } as never).id;

    const theirs = await post(asSession(row("web:dev", "dev")));
    expect(who(theirs)).toBe("dev");
    expect(who(await post(asSession(row("web:main"))))).toBeUndefined();
    expect(who(await post({ authorization: `Bearer ${context.gatewayAuthToken}` }))).toBeUndefined();

    await send("thanks", replyingTo(Number(theirs)));
    expect(runs[0]!.sessionId).toBe(session("telegram:42:@dev")!.id);
  });

  it("is forgotten, oldest first, past what is remembered for one chat", () => {
    for (let id = 1; id <= REMEMBERED_PER_CHAT + 2; id += 1) recordSender(CHAT, String(id), sentByDev);
    recordSender({ ...CHAT, channel: "43" }, "1", sentByDev);

    expect(who("2")).toBeUndefined();
    expect(who("3")).toBe("dev");
    expect(who("1", "43")).toBe("dev");
  });
});

describe("who is named above an answer", () => {
  it("heads what an addressed employee's session answers, commands included, and not the transcript", async () => {
    const { send } = await start();
    await send("hello");
    expect(last().text).toBe("answer 1");
    await send("@dev one");
    expect(last().text).toBe("Dev Lead\nanswer 2");
    await send("@writer two");
    expect(last().text).toBe("writer\nanswer 3");
    await send("@dev /model opus");
    expect(last().text.startsWith("Dev Lead\nModel updated")).toBe(true);
    await send("/new", replyingTo(last().id));
    expect(last().text).toBe("Dev Lead\nSession reset. Starting fresh.");

    const stored = initDb().prepare("SELECT content FROM messages").pluck().all() as string[];
    expect(stored.join(" ")).not.toContain("Dev Lead");
  });

  it("heads a follow-up, and neither a cron delivery nor what the send tool posts", async () => {
    const { connector } = await start();
    const connectors = new Map<string, Connector>([["telegram", connector]]);
    const relay = { id: "s", source: "telegram", connector: "telegram", replyContext: { chatId: 42 }, employee: "dev" };

    await deliverConnectorReply({ ...relay, sourceRef: "telegram:42:@dev" }, "follow-up", connectors);
    expect(last().text).toBe("Dev Lead\nfollow-up");

    await deliverCronAnswer({ id: "s", transportMeta: { deliveryConnector: "telegram", deliveryChannel: "42" }, replyContext: null, employee: "dev" }, "the report", connectors);
    expect(last().text).toBe("the report");
  });
});

describe("a session no longer under its chat's key", () => {
  it.each(["kept after /new", "duplicated"])("still answers as its employee when %s, and a reply goes to them", async (how) => {
    const { connector, send } = await start();
    await send("@dev a long job");
    let id = session("telegram:42:@dev")!.id;
    if (how === "duplicated") {
      registry.updateSession(id, { engineSessionId: "native-1" });
      id = registry.duplicateSession(id).session.id;
    } else {
      initDb().prepare("UPDATE sessions SET work_item_id = 'TST-1' WHERE id = ?").run(id);
      await send("@dev /new");
    }
    expect(registry.getSession(id)!.sessionKey).not.toBe("telegram:42:@dev");

    await deliverConnectorReply(registry.getSession(id)!, "the job is done", new Map([["telegram", connector]]));
    expect(last().text).toBe("Dev Lead\nthe job is done");
    await send("thanks", replyingTo(last().id));
    expect(runs[1]!.sessionId).toBe(session("telegram:42:@dev")!.id);
    expect(session()).toBeUndefined();
  });
});

describe("a chat's own session that carries the employee its connector was bound to", () => {
  it("answers as nobody, directly or relayed, so a reply stays in it", async () => {
    await (await start({ employee: "writer" })).send("hello");
    const unbound = await start();
    await unbound.send("still there?");
    expect(last().text).toBe("answer 2");
    expect(who(String(last().id))).toBeUndefined();

    await deliverConnectorReply(
      { id: "s", source: "telegram", connector: "telegram", replyContext: { chatId: 42 }, employee: "writer", sourceRef: "telegram:42" },
      "a follow-up",
      new Map([["telegram", unbound.connector]]),
    );
    expect(who(String(last().id))).toBeUndefined();

    await unbound.send("and then?", replyingTo(last().id));
    expect(sessionKeys()).toEqual(["telegram:42"]);
    expect(runs[2]!.sessionId).toBe(runs[0]!.sessionId);
  });
});

describe("another bot put under the same connector", () => {
  it("finds nothing of its predecessor's, so a reply to its own message is not an employee's", async () => {
    await (await start()).send("@dev fix the build");
    const theirs = last().id;

    botId = 1_234;
    nextBotMessage = theirs;
    const other = await start();
    await other.send("hello");
    expect(last().id).toBe(theirs);
    await other.send("and you", replyingTo(theirs));

    expect(runs[2]!.sessionId).toBe(session()!.id);
    expect(runs[2]!.prompt).toBe("and you");
  });
});

describe("when who a message is for cannot be worked out", () => {
  const NOT_DELIVERED = "Who this message is for could not be worked out, so it was not delivered. Please send it again.";

  it("says so when the record cannot be read, and still delivers what names its employee", async () => {
    const { send } = await start();
    initDb().exec("ALTER TABLE connector_sent_messages RENAME TO mislaid");
    try {
      await send("yes", { reply_to_message: { message_id: 3, text: "x" } });
      expect(posted.map((message) => message.text)).toEqual([NOT_DELIVERED]);
      expect(sessionKeys()).toEqual([]);

      await send("@writer yes", { reply_to_message: { message_id: 3, text: "x" } });
      expect(sessionKeys()).toEqual(["telegram:42:@writer"]);
    } finally {
      initDb().exec("ALTER TABLE mislaid RENAME TO connector_sent_messages");
    }
  });

  it("says so when the roster cannot be asked", async () => {
    const { send } = await start();
    roster.values = () => { throw new Error("roster unreadable"); };
    await send("@nobody hi");
    expect(posted.map((message) => message.text)).toEqual([NOT_DELIVERED]);
    expect(sessionKeys()).toEqual([]);
  });

  it("says so of a file too, and keeps it, when the database cannot be read", async () => {
    const { send } = await start();
    const before = fs.readdirSync(TMP_DIR).length;
    const prepare = initDb().prepare.bind(initDb());
    const unreadable = vi.spyOn(initDb(), "prepare").mockImplementation(((sql: string) => {
      if (/^\s*SELECT/.test(sql)) throw new Error("disk I/O error");
      return prepare(sql);
    }) as never);
    try {
      await send(undefined, { caption: "yes", photo: [{ file_id: "p" }], reply_to_message: { message_id: 3, text: "x" } });
    } finally {
      unreadable.mockRestore();
    }
    expect(posted.map((message) => message.text)).toEqual([NOT_DELIVERED]);
    expect(fs.readdirSync(TMP_DIR)).toHaveLength(before + 1);
  });

  it("copes with employee files that give a number as a name or display name", async () => {
    const files = path.join(ORG_DIR, "numbers");
    fs.mkdirSync(files);
    try {
      fs.writeFileSync(path.join(files, "2024.yaml"), "name: 2024\ndisplayName: The Year\npersona: fixture\n");
      fs.writeFileSync(path.join(files, "seven.yaml"), "name: seven\ndisplayName: 7\npersona: fixture\n");
      roster = scanOrg();
    } finally {
      fs.rmSync(files, { recursive: true });
    }
    const { send } = await start();
    await send("@ghost hi");
    expect(last().text).toBe(unreachable("ghost"));

    await send("@seven hi");
    expect(last().text).toBe("7\nanswer 1");
    await send("@2024 hi");
    expect(last().text).toBe("The Year\nanswer 2");
    expect(who(String(last().id))).toBe("2024");
    await send("and then", replyingTo(last().id));
    expect(last().text).toBe("The Year\nanswer 3");
    expect(runs[2]!.sessionId).toBe(runs[1]!.sessionId);
    expect(sessionKeys()).toEqual(["telegram:42:@2024", "telegram:42:@seven"]);
  });
});

describe("names that differ only in capitals", () => {
  it("are told apart exactly, and reach nobody when neither is written exactly", async () => {
    roster.set("Writer", employee("Writer"));
    const { send } = await start();
    await send("@WRITER hi");
    expect(last().text).toBe(unreachable("WRITER"));
    await send("@Writer hi");
    expect(sessionKeys()).toEqual(["telegram:42:@Writer"]);
  });
});

describe("an album", () => {
  // Telegram never reuses an album's id, and a refusal of one is remembered.
  const audio = (id: string) => ({ media_group_id: "recordings", audio: { file_id: id, duration: 1 } });

  it("is still refused aloud when the part that carries the caption never arrives to be", async () => {
    recordings.unheard.add("broken");
    const { send } = await start();
    await Promise.all([
      send(undefined, { ...audio("broken"), caption: "@ghost listen" }),
      send(undefined, audio("fine")),
      send(undefined, audio("fine-too")),
    ]);
    expect(posted.filter((message) => message.text === unreachable("ghost"))).toHaveLength(1);
  });

  it("goes whole to the employee it answers when that could be looked up for any part", async () => {
    const { send } = await start();
    await send("@dev one");
    const answer = replyingTo(last().id);
    const prepare = initDb().prepare.bind(initDb());
    let lookups = 0;
    const flaky = vi.spyOn(initDb(), "prepare").mockImplementation(((sql: string) => {
      if (/FROM connector_sent_messages WHERE .* message_id = /.test(sql) && ++lookups === 2) throw new Error("database is locked");
      return prepare(sql);
    }) as never);
    const parts = ["one", "two", "three"].map((file) => send(undefined, { media_group_id: "flaky", photo: [{ file_id: file }], ...answer }));
    flaky.mockRestore();
    await Promise.all(parts);

    expect(lookups).toBe(3);
    expect(runs).toHaveLength(4);
    expect(sessionKeys()).toEqual(["telegram:42:@dev"]);
    expect(posted.some((message) => message.text.includes("not delivered"))).toBe(false);
  });

  it("is decided for its own chat only", async () => {
    const { send } = await start();
    await Promise.all([
      send(undefined, { media_group_id: "g", photo: [{ file_id: "one" }], caption: "@dev look" }),
      send(undefined, { media_group_id: "g", photo: [{ file_id: "two" }], chat: { id: 43, type: "group" } }),
    ]);
    await eventually(() => runs.length === 2);
    expect(sessionKeys()).toEqual(["telegram:42:@dev", "telegram:43"]);
  });

  it("takes a part that arrives late to the same employee", async () => {
    const { send } = await start();
    await send(undefined, { media_group_id: "g", photo: [{ file_id: "one" }], caption: "@dev look" });
    await send(undefined, { media_group_id: "g", photo: [{ file_id: "two" }] });
    expect(sessionKeys()).toEqual(["telegram:42:@dev"]);
    expect(runs).toHaveLength(2);
  });
});

describe("what surrounds a routed message", () => {
  it("removes the files of a refused one", async () => {
    const before = fs.readdirSync(TMP_DIR).length;
    const { send } = await start();
    await send(undefined, { caption: "@ghost look", photo: [{ file_id: "picture" }] });
    expect(fs.readdirSync(TMP_DIR)).toHaveLength(before);
  });

  it("titles a chat that a reply opens by what was written", async () => {
    recordSender(CHAT, "77", sentByDev);
    const { send } = await start();
    await send("what changed?", { reply_to_message: { message_id: 77, text: "Nightly report" } });
    expect(session("telegram:42:@dev")!.title).not.toContain("In reply");
    expect(runs[0]!.prompt).toContain("Nightly report");
  });

  it("sends a reply that starts with the bot's own name to the employee replied to", async () => {
    const { send } = await start();
    await send("@dev fix it");
    await send("@test_bot yes", replyingTo(last().id));
    expect(runs[1]!.sessionId).toBe(runs[0]!.sessionId);
    expect(runs[1]!.prompt).toContain("@test_bot yes");
  });
});
