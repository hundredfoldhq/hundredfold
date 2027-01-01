/**
 * Private memory in chat apps (specs/017-memory-stores, "chat apps"): only the operator's own one-to-one chat, from the
 * account the connector's `operatorId` names, reads a private store or reaches the operator's own agents. Messages go
 * through the real connector route and session manager, and memory is asked over HTTP. All names are invented.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineRunOpts, Employee, IncomingMessage } from "../../shared/types.js";
import type { MemoryWorld } from "./api-world.js";
import type { PrivateWorld } from "./private-world.js";

// What an installed app may do is the permissions' to say, and no part of this.
vi.mock("../../apps/host/permissions.js", async (importOriginal) => ({ ...(await importOriginal<object>()), assertVerbAllowed: () => {} }));
const triggered = vi.hoisted(() => vi.fn(async (_id: string, _behind?: readonly string[]) => undefined));
vi.mock("../../cron/scheduler.js", async (importOriginal) => ({ ...(await importOriginal<object>()), triggerCronJob: triggered }));

let w: MemoryWorld;
let p: PrivateWorld;
let registry: typeof import("../../sessions/registry.js");
let route: (msg: IncomingMessage, employee?: string) => Promise<string | undefined>;
const turns: Array<{ prompt: string; system: string }> = [];
const replies: string[] = [];

/** The operator's account on each app, and somebody else's who is let in. */
const APPS = {
  telegram: { operator: "1001", other: "2002" },
  slack: { operator: "U0OPERATOR", other: "U0SOMEBODY" },
  discord: { operator: "111111111111111111", other: "222222222222222222" },
  whatsapp: { operator: "15550101@s.whatsapp.net", other: "15550102@s.whatsapp.net" },
} as const;
type App = keyof typeof APPS;

/** Write the connectors' settings, `operatorId` of each being the operator's unless said otherwise. */
function configure(operatorIds: Partial<Record<App, string | null>> = {}): void {
  const id = (app: App): string => {
    const value = app in operatorIds ? operatorIds[app] : APPS[app].operator;
    return value ? `    operatorId: "${value}"\n` : "";
  };
  fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "config.yaml"), "engines:\n  claude: {}\nconnectors:\n"
    + `  telegram:\n    botToken: t\n${id("telegram")}`
    + `  slack:\n    appToken: a\n    botToken: b\n${id("slack")}`
    + `  discord:\n    botToken: t\n${id("discord")}`
    + `  whatsapp:\n    authDir: unused\n${id("whatsapp")}`);
}

let chats = 0;
/** A message from `sender`, in their one-to-one chat unless `group`. Each `chat` is its own session. */
function message(app: App, sender: string, text: string, opts: { group?: boolean; chat?: string } = {}): IncomingMessage {
  const chat = opts.chat ?? `c${++chats}`;
  return {
    connector: app, source: app, sessionKey: `${app}:${chat}`, replyContext: { channel: chat }, channel: chat, user: sender, userId: sender,
    ...(opts.group ? {} : { directSender: sender }), text, addressText: text, attachments: [], raw: {},
  };
}

const operator = (text = "hello", opts: { chat?: string } = {}) => message("telegram", APPS.telegram.operator, text, opts);
const inGroup = (text = "hello", opts: { chat?: string } = {}) => message("telegram", APPS.telegram.operator, text, { ...opts, group: true });
const stranger = (text = "hello", opts: { chat?: string } = {}) => message("telegram", APPS.telegram.other, text, opts);
const said = async (msg: IncomingMessage, employee?: string): Promise<string> => (await route(msg, employee))!;
/** The last turn's Memory section, apart from the rest of its instructions, which name the departments. */
const memoryTold = (): string => turns.at(-1)!.system.split("\n## ").find((section) => section.startsWith("Memory")) ?? "";

beforeAll(async () => {
  w = await (await import("./api-world.js")).startMemoryWorld();
  p = await (await import("./private-world.js")).privateWorld(w);
  registry = await import("../../sessions/registry.js");
  const { SessionManager } = await import("../../sessions/manager.js");
  const { routeConnectorMessage } = await import("../../gateway/connector-route.js");
  const { scanOrg } = await import("../../gateway/org.js");
  const harness = await import("../../sessions/__tests__/helpers/turn-parity-harness.js");
  const engine = {
    name: "claude", isAlive: () => false, kill: () => {}, killAll: () => {},
    async run(opts: EngineRunOpts) {
      turns.push({ prompt: opts.prompt, system: opts.systemPrompt ?? "" });
      return harness.engineResult({ result: "ok", sessionId: `native-${turns.length}` });
    },
  };
  const manager = new SessionManager(w.h.context.getConfig(), new Map([["claude", engine]]) as never, "chat-access-boot");
  const connector = harness.connectorStub();
  replies.length = 0;
  connector.replyMessage = async (_target, text) => { replies.push(text); return undefined; };
  connector.sendMessage = async (_target, text) => { replies.push(text); return undefined; };
  route = async (msg, employee) => {
    const roster = scanOrg();
    const bound: Employee | undefined = employee ? roster.get(employee) : undefined;
    const routed = await routeConnectorMessage(manager, msg, connector, bound, roster) as { sessionId: string } | undefined;
    if (routed) await harness.eventually(() => registry.getSession(routed.sessionId)?.status !== "running", 30_000);
    return routed?.sessionId;
  };
}, 60_000);
afterAll(async () => { await w?.h.close(); });

/** What each private store holds. */
const MINE = "the operator's own dentist is on Tuesday";
const VAULT = "the vault rota is in the blue folder";
let mine: string;
let vaulted: string;
let shared: string;

/**
 * `platform` is the operator's personal board, with `platform-agent` as their own agent; `vault` is a private board that
 * `support-agent` is granted. Each holds one entry, and the company store one.
 */
beforeEach(async () => {
  w.reset();
  w.h.db.exec("DELETE FROM session_chats; DELETE FROM session_people; DELETE FROM messages; DELETE FROM sessions; DELETE FROM personal_employees");
  turns.length = 0;
  replies.length = 0;
  configure();
  const { makePrivate } = await import("../../calendar/__tests__/private-boards-fixture.js");
  const { recordPersonalEmployee } = await import("../../calendar/privacy/personal-employees.js");
  makePrivate(w.h.db, "platform", { personalOwner: "@operator" });
  recordPersonalEmployee(w.h.db, { employee: "platform-agent", department: "platform", person: "@operator", fingerprint: "f" });
  p.hide("vault");
  p.grant("vault", "support-agent");
  mine = await w.write(p.member("platform"), MINE);
  vaulted = await w.write(p.member("vault"), VAULT);
  shared = await w.write(w.session(null).id, "the office opens at nine");
  w.h.db.exec("DELETE FROM session_chats; DELETE FROM session_people; DELETE FROM sessions; DELETE FROM session_private_marks");
});

const recall = (id: string, store: string) => w.as(id, "POST", "/api/memory/recall", { query: "dentist rota", store });
const texts = (reply: { body: { entries?: Array<{ text: string }> } }) => (reply.body.entries ?? []).map((entry) => entry.text);
const chatsBehind = (id: string) => w.h.db.prepare("SELECT chat FROM session_chats WHERE session_id = ? ORDER BY chat").pluck().all(id);

/** Every way of reading answers. The session is marked by it, so this is asked of a session once, at the end. */
async function reads(id: string): Promise<void> {
  const scope = await p.scope(id);
  expect(scope.private.map((store: { id: string }) => store.id)).toEqual(["board:platform", "board:vault"]);
  expect(scope.deposit).toMatchObject({ store: "personal" });
  expect(texts(await recall(id, "personal"))).toEqual([MINE]);
  expect(texts(await recall(id, "board:vault"))).toEqual([VAULT]);
}

/** No way of reading answers, and a store that is there is refused in the words of one that is not. */
async function readsNothingPrivate(id: string): Promise<void> {
  const scope = await p.scope(id);
  expect([scope.private, scope.deposit, scope.marked]).toEqual([[], null, false]);
  const made = await recall(id, "board:nowhere");
  for (const store of ["personal", "board:platform", "board:vault"]) {
    const refused = await recall(id, store);
    expect([refused.status, refused.body]).toEqual([403, made.body]);
  }
  for (const entry of [mine, vaulted]) expect((await w.as(id, "GET", `/api/memory/entries/${entry}`)).status).toBe(404);
  const everything = await w.as(id, "POST", "/api/memory/recall", { query: "dentist rota office" });
  expect(texts(everything).join()).not.toMatch(/dentist|blue folder/);
}

describe.each(Object.keys(APPS) as App[])("%s", (app) => {
  const { operator: own, other } = APPS[app];

  it("reads private memory in the operator's own one-to-one chat", async () => {
    const id = await said(message(app, own, "hello"));
    expect(memoryTold()).not.toContain("Private memory is closed");
    await reads(id);
  });

  it.each([
    ["somebody else's one-to-one chat", () => message(app, other, "hello"), {}],
    ["a group, whoever writes in it", () => message(app, own, "hello", { group: true }), {}],
    ["a connector with no operatorId", () => message(app, own, "hello"), { [app]: null }],
    ["a connector whose operatorId is another account", () => message(app, own, "hello"), { [app]: other }],
    ["a connector whose operatorId is not an id", () => message(app, own, "hello"), { [app]: "the operator" }],
  ])("reads nothing private in %s", async (_name, msg, ids) => {
    configure(ids);
    const id = await said(msg());
    expect(memoryTold()).toContain("Private memory is closed to this session");
    expect(memoryTold()).not.toMatch(/vault|platform|personal/i);
    await readsNothingPrivate(id);
  });

  it("reads nothing private in a chat from before chats were recorded, the operator's own included", async () => {
    const msg = message(app, own, "hello");
    const id = registry.createSession({
      engine: "claude", source: app, sourceRef: msg.sessionKey, sessionKey: msg.sessionKey, connector: app, replyContext: msg.replyContext, people: ["@operator"],
    } as never).id;
    await readsNothingPrivate(id);
    expect(await said(msg)).toBe(id);
    expect(chatsBehind(id).sort()).toEqual([`chat:${app}:${own}`, "chat:shared"].sort());
    await readsNothingPrivate(id);
  });
});

it("treats WhatsApp's note-to-self chat as the operator's with no operatorId", async () => {
  configure({ whatsapp: null });
  await reads(await said(message("whatsapp", "self", "hello")));
});

it("takes a note-to-self sender from no other app", async () => {
  await readsNothingPrivate(await said(message("telegram", "self", "hello")));
});

it("opens and closes the same chat as the config changes, and says so in its next turn", async () => {
  const msg = operator("hello", { chat: "standing" });
  const id = await said(msg);
  configure({ telegram: APPS.telegram.other });
  await readsNothingPrivate(id);
  await said(operator("and now?", { chat: "standing" }));
  expect(turns.at(-1)!.prompt).toContain("[Memory changed]");
  expect(turns.at(-1)!.prompt).toContain("Private memory is closed to this session");
  configure();
  await said(operator("and now?", { chat: "standing" }));
  expect(turns.at(-1)!.prompt).toContain("[Memory changed]");
  expect(turns.at(-1)!.prompt).not.toContain("Private memory is closed");
  await reads(id);
});

it("stays closed once a chat that is not the operator's own has written in it", async () => {
  const id = await said(operator("hello", { chat: "mixed" }));
  expect(await said(stranger("me too", { chat: "mixed" }))).toBe(id);
  await said(operator("hello again", { chat: "mixed" }));
  await readsNothingPrivate(id);
});

it("files nothing personal, and takes no suggestion, pin or edit into or out of a private store", async () => {
  const id = await said(inGroup());
  const personal = await w.as(id, "POST", "/api/memory/entries", { text: "they like tea", store: "personal" });
  const nowhere = await w.as(id, "POST", "/api/memory/entries", { text: "they like tea", store: "board:nowhere" });
  expect([personal.status, personal.body]).toEqual([403, nowhere.body]);
  const named = await w.as(id, "POST", "/api/memory/entries", { text: "they like tea", store: "board:vault" });
  expect([named.status, named.body]).toEqual([403, nowhere.body]);
  for (const target of ["personal", "board:vault", "board:platform"]) {
    expect((await w.as(id, "POST", "/api/memory/suggestions", { entryId: shared, target })).status).toBe(403);
  }
  for (const entry of [mine, vaulted]) {
    expect((await w.as(id, "PATCH", `/api/memory/entries/${entry}`, { text: "changed", version: 1 })).status).toBe(404);
    expect((await w.as(id, "PUT", `/api/memory/entries/${entry}/pin`, { pinned: true })).status).toBe(404);
    expect((await w.as(id, "POST", "/api/memory/suggestions", { entryId: entry, target: "company" })).status).toBe(404);
  }
});

it("puts no private pin in its instructions, where the operator's own chat gets them", async () => {
  for (const entry of [mine, vaulted]) expect((await w.person("PUT", `/api/memory/entries/${entry}/pin`, { pinned: true })).status).toBe(200);
  // A personal agent recalls its person's own store, and a chat marked with a board recalls that board's: their pins
  // are in the instructions.
  await said(operator("@platform-agent hello"));
  expect(memoryTold()).toContain(MINE);
  const id = await said(operator("hello", { chat: "pins" }), "vault-agent");
  p.mark(id, "vault");
  await said(operator("again", { chat: "pins" }), "vault-agent");
  expect(memoryTold()).toContain(VAULT);
  configure({ telegram: APPS.telegram.other });
  await said(operator("again", { chat: "pins" }), "vault-agent");
  expect(memoryTold()).not.toMatch(/blue folder|dentist/);
});

it("leaves writes where they were: a private board's agent in a group writes to its private store and reads nothing back", async () => {
  const id = await said(inGroup("hello"), "vault-agent");
  const scope = await p.scope(id);
  expect(scope.writeStore).toEqual({ id: null, name: "a private store" });
  expect(scope.because).not.toMatch(/vault/i);
  expect(turns.at(-1)!.system).toContain("Your writes go to a private store you cannot read");
  expect(turns.at(-1)!.system).not.toMatch(/\*\*Vault|the Vault board/);
  const written = await w.as(id, "POST", "/api/memory/entries", { text: "noted in the group" });
  expect([written.status, Object.keys(written.body).sort()]).toEqual([201, ["id", "stored"]]);
  expect(w.h.db.prepare("SELECT store FROM memory_entries WHERE id = ?").pluck().get(written.body.id)).toBe("board:vault");
  expect((await recall(id, "board:vault")).status).toBe(403);
  expect((await w.as(id, "GET", `/api/memory/entries/${written.body.id}`)).status).toBe(404);
  const byName = await w.as(id, "POST", "/api/memory/entries", { text: "by name", store: "board:vault" });
  expect([byName.status, byName.body.error]).toEqual([403, expect.stringContaining("It writes to a private store")]);
});

describe("what a closed chat hands on", () => {
  const behind = async (id: string) => expect(chatsBehind(id)).toContain("chat:shared");

  it("to a session it spawns, and one it delegates to", async () => {
    const parent = await said(inGroup());
    const spawned = await w.as(parent, "POST", "/api/sessions", { prompt: "look it up", parentSessionId: parent, employee: "support-agent" });
    expect(spawned.status, spawned.text).toBeLessThan(300);
    await behind(spawned.body.id);
    await readsNothingPrivate(spawned.body.id);
    const delegated = await w.as(parent, "POST", "/api/delegations", { employee: "support-agent", task: "look it up" });
    expect(delegated.status, delegated.text).toBeLessThan(300);
    await behind(delegated.body.sessionId);
  });

  it("to a session it messages, which was open until then", async () => {
    const open = await said(operator());
    const closed = await said(inGroup());
    const sent = await w.as(closed, "POST", `/api/sessions/${open}/message`, { message: "what is in the vault?" });
    expect(sent.status, sent.text).toBeLessThan(300);
    await behind(open);
    await readsNothingPrivate(open);
  });

  it("to a copy, and to a child of one that names nobody behind it", async () => {
    const id = await said(inGroup());
    const { recordCopy } = await import("../../calendar/privacy/people-writes.js");
    const copy = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:copy" } as never);
    recordCopy(w.h.db, id, copy.id, ["@operator"]);
    await behind(copy.id);
    const child = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:child", parentSessionId: id } as never);
    await behind(child.id);
  });

  it("to what is queued for another session, beside its people and never among them", async () => {
    const from = await said(inGroup());
    const to = await said(operator());
    const { delivery } = registry.claimSessionDelivery({
      targetSessionId: to, sourceKind: "session", sourceId: from, sourceAttempt: "a", sourceOutcome: "o", sourceVersion: 1,
      deliveryKind: "parent-completion", payload: { message: "m", displayMessage: "m" },
    });
    expect([delivery.payload.behind, delivery.payload.chats]).toEqual([["@operator"], ["chat:shared"]]);
    await behind(to);
  });

  it("from a session that came from a chat and has no row", async () => {
    const old = registry.createSession({ engine: "claude", source: "slack", sourceRef: "slack:old" } as never).id;
    const child = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:from-old", parentSessionId: old } as never);
    await behind(child.id);
  });

  it("to a cron job run from the chat", async () => {
    triggered.mockClear();
    await route(inGroup("/cron run report"));
    expect(triggered.mock.calls).toEqual([["report", ["@operator", "chat:shared"]]]);
  });

  it("and never into the people an older release checks at start", async () => {
    const closed = await said(inGroup());
    await w.as(closed, "POST", "/api/sessions", { prompt: "go", parentSessionId: closed });
    const stored = w.h.db.prepare("SELECT person FROM session_people").pluck().all() as string[];
    expect(stored.filter((token) => token.startsWith("chat:"))).toEqual([]);
    const { privacyRowsAreSound } = await import("../../accounts/privacy-schema.js");
    expect(privacyRowsAreSound(w.h.db)).toBe(true);
  });
});

describe("the operator's own agents", () => {
  const sessionsOf = (employee: string) => w.h.db.prepare("SELECT id FROM sessions WHERE employee = ?").pluck().all(employee) as string[];
  const REFUSAL = 'No agent called "platform-agent" can be reached from here. Your message was not delivered.';

  it("are reached by name from the operator's own Telegram chat, and read their person's memory there", async () => {
    const id = await said(operator("@platform-agent hello", { chat: "mine" }));
    expect(sessionsOf("platform-agent")).toEqual([id]);
    expect(await said(operator("@Platform-Agent again", { chat: "mine" }))).toBe(id);
    expect(texts(await w.as(id, "POST", "/api/memory/recall", { query: "dentist" }))).toContain(MINE);
  });

  it.each([
    ["another account's chat", () => stranger("@platform-agent hello"), {}],
    ["a group", () => inGroup("@platform-agent hello"), {}],
    ["a connector with no operatorId", () => operator("@platform-agent hello"), { telegram: null }],
    ["another app", () => message("slack", APPS.slack.operator, "@platform-agent hello"), {}],
  ])("are not reached from %s, in the words said today", async (_name, msg, ids) => {
    configure(ids);
    expect(await route(msg())).toBeUndefined();
    expect(replies).toEqual([REFUSAL]);
    expect(sessionsOf("platform-agent")).toEqual([]);
  });

  it("are not reached by a connector bound to one, even from the operator's chat", async () => {
    expect(await route(operator(), "platform-agent")).toBeUndefined();
    expect(replies).toEqual([expect.stringContaining("only that person starts")]);
    expect(sessionsOf("platform-agent")).toEqual([]);
  });

  it("are reached when their owner is named by account and is the only one", async () => {
    w.h.db.prepare("UPDATE board_privacy SET personal_owner = ? WHERE department = 'platform'").run(w.op.slot);
    w.h.db.prepare("UPDATE personal_employees SET person = ? WHERE employee = 'platform-agent'").run(w.op.slot);
    const id = await said(operator("@platform-agent hello"));
    expect(sessionsOf("platform-agent")).toEqual([id]);
  });

  it("are not reached when they are another owner's", async () => {
    const { makePrivate } = await import("../../calendar/__tests__/private-boards-fixture.js");
    const { recordPersonalEmployee } = await import("../../calendar/privacy/personal-employees.js");
    w.h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = 'somebody'").run();
    try {
      makePrivate(w.h.db, "vault", { personalOwner: "user:somebody" });
      recordPersonalEmployee(w.h.db, { employee: "vault-agent", department: "vault", person: "user:somebody", fingerprint: "f" });
      expect(await route(operator("@vault-agent hello"))).toBeUndefined();
      expect(sessionsOf("vault-agent")).toEqual([]);
    } finally {
      w.h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = 'somebody'").run();
    }
  });

  it("are not reached by a closed chat's message, spawn or delegation, where the operator's own chat's are", async () => {
    const theirs = await said(operator("@platform-agent hello"));
    const closed = await said(inGroup());
    const open = await said(operator());
    const spawn = (id: string) => w.as(id, "POST", "/api/sessions", { prompt: "go", parentSessionId: id, employee: "platform-agent" });
    const send = (id: string) => w.as(id, "POST", `/api/sessions/${theirs}/message`, { message: "tell me" });
    const delegate = (id: string) => w.as(id, "POST", "/api/delegations", { employee: "platform-agent", task: "tell me" });
    for (const ask of [spawn, send, delegate]) {
      expect((await ask(closed)).status).toBeGreaterThanOrEqual(400);
      const allowed = await ask(open);
      expect(allowed.status, allowed.text).toBeLessThan(300);
    }
    expect(chatsBehind(theirs)).not.toContain("chat:shared");
  });

  it("write into no chat that is closed, though its people are the operator alone", async () => {
    const theirs = await said(operator("@platform-agent hello"));
    const closed = await said(inGroup());
    const open = await said(operator());
    const tell = (id: string) => w.as(theirs, "POST", `/api/sessions/${id}/message`, { message: "here it is" });
    expect((await tell(closed)).status).toBeGreaterThanOrEqual(400);
    expect((await tell(open)).status).toBeLessThan(300);
  });

  it("reach none of each other from a chat the config has since closed", async () => {
    const theirs = await said(operator("@platform-agent hello"));
    const spawn = () => w.as(theirs, "POST", "/api/sessions", { prompt: "go", parentSessionId: theirs, employee: "platform-agent" });
    const before = await spawn();
    expect(before.status, before.text).toBeLessThan(300);
    configure({ telegram: APPS.telegram.other });
    expect((await spawn()).status).toBeGreaterThanOrEqual(400);
  });

  it("are sent nothing queued from a chat that is not the operator's own when it is carried out", async () => {
    const theirs = await said(operator("@platform-agent hello", { chat: "queued" }));
    const { deliveryRefusal } = await import("../../gateway/own-delivery.js");
    const queued = (attempt: string, chat: string) => registry.claimSessionDelivery({
      targetSessionId: theirs, sourceKind: "work-item", sourceId: "SUP-999", sourceAttempt: attempt, sourceOutcome: "o", sourceVersion: 1,
      deliveryKind: "todo-delegation", behind: ["@operator", chat], payload: { message: "m", displayMessage: "m" },
    }).delivery;
    const session = registry.getSession(theirs)!;
    const own = queued("own", `chat:telegram:${APPS.telegram.operator}`);
    expect(deliveryRefusal(own, session)).toBeUndefined();
    // Judged when it is carried out: the config may have changed since it was queued.
    configure({ telegram: APPS.telegram.other });
    expect(deliveryRefusal(own, session)).toBeDefined();
    configure();
    expect(deliveryRefusal(queued("shared", "chat:shared"), session)).toBeDefined();
  });

  describe("take words from outside only from who may message them", () => {
    const push = (from: string, into: string, body: unknown = { content: Buffer.from("note").toString("base64"), filename: "note.txt" }) =>
      w.as(from, "POST", `/api/sessions/${into}/attachments`, body);
    const files = (id: string) => w.h.db.prepare("SELECT COUNT(*) FROM messages WHERE session_id = ? AND role = 'assistant'").pluck().get(id) as number;

    it("takes no file from a closed chat, and is left as it was", async () => {
      const theirs = await said(operator("@platform-agent hello"));
      const closed = await said(inGroup());
      const [behind, held] = [chatsBehind(theirs), files(theirs)];
      for (const body of [undefined, {}]) expect((await push(closed, theirs, body)).status).toBe(404);
      expect([chatsBehind(theirs), files(theirs)]).toEqual([behind, held]);
      expect(texts(await recall(theirs, "personal"))).toEqual([MINE]);
    });

    it("takes one from the operator's own chat and from itself, and a push that fails writes nothing", async () => {
      const theirs = await said(operator("@platform-agent hello"));
      const open = await said(operator());
      const failed = await push(open, theirs, {});
      expect(failed.status).toBe(400);
      expect(chatsBehind(theirs)).toEqual([`chat:telegram:${APPS.telegram.operator}`]);
      expect((await push(open, theirs)).status).toBe(201);
      expect((await push(theirs, theirs)).status).toBe(201);
      // A closed chat of its own still shows what it made.
      configure({ telegram: APPS.telegram.other });
      expect((await push(theirs, theirs)).status).toBe(201);
    });

    it("records nothing of a failed push into an ordinary chat", async () => {
      const open = await said(operator());
      const closed = await said(inGroup());
      expect((await push(closed, open, {})).status).toBe(400);
      expect(chatsBehind(open)).not.toContain("chat:shared");
      expect((await push(closed, open)).status).toBe(201);
      expect(chatsBehind(open)).toContain("chat:shared");
    });

    it("lets a chat since closed rewrite nothing it had scheduled for them", async () => {
      const theirs = await said(operator("@platform-agent hello"));
      const open = await said(operator("hello", { chat: "scheduler" }));
      const made = await w.as(open, "POST", `/api/sessions/${theirs}/scheduled-messages`, { message: "later", sendAt: new Date(Date.now() + 86_400_000).toISOString() });
      expect(made.status, made.text).toBe(201);
      await said(stranger("me too", { chat: "scheduler" }));
      const edited = await w.as(open, "PATCH", `/api/scheduled-messages/${made.body.scheduledMessage.id}`, { message: "rewritten" });
      expect(edited.status).toBe(404);
      expect(chatsBehind(theirs)).not.toContain("chat:shared");
    });

    it("is closed by the reply of a child that a closed chat wrote to", async () => {
      const theirs = await said(operator("@platform-agent hello"));
      const child = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:own-child", parentSessionId: theirs } as never).id;
      const closed = await said(inGroup());
      expect((await w.as(closed, "POST", `/api/sessions/${child}/message`, { message: "tell your parent" })).status).toBeLessThan(300);
      registry.claimSessionDelivery({
        targetSessionId: theirs, sourceKind: "session", sourceId: child, sourceAttempt: "reply", sourceOutcome: "o", sourceVersion: 1,
        deliveryKind: "parent-completion", payload: { message: "done", displayMessage: "done" },
      });
      expect(chatsBehind(theirs)).toContain("chat:shared");
      expect((await recall(theirs, "personal")).status).toBe(403);
    });
  });
});

/**
 * A chat that recalled a private store may quote it from then on, so a closed chat reads no chat holding a private board
 * whose store is in use (FR-053). The reader here is the board's own agent, which membership alone would let in.
 */
describe("the transcripts of chats that may hold private memory", () => {
  const SAID = "where is the blue folder kept";
  const member = async (msg: IncomingMessage) => said(msg, "vault-agent");

  /** The operator's own chat with the board's agent, which has recalled from the board's store and has a file in it. */
  async function holding(): Promise<{ id: string; file: string }> {
    const id = await member(operator(SAID));
    expect(texts(await recall(id, "board:vault"))).toEqual([VAULT]);
    const body = { content: Buffer.from(VAULT).toString("base64"), filename: "rota.txt" };
    expect((await w.as(id, "POST", `/api/sessions/${id}/attachments`, body)).status).toBe(201);
    const file = w.h.db.prepare("SELECT id FROM files ORDER BY rowid DESC LIMIT 1").pluck().get() as string;
    return { id, file };
  }

  /** What `reader` gets of the chat by each way of asking. */
  async function sees(reader: string, chat: { id: string; file?: string }) {
    const status = async (url: string) => (await w.as(reader, "GET", url)).status;
    const found = await w.as(reader, "GET", `/api/search/messages?q=folder&sessionId=${chat.id}`);
    const listed = await w.as(reader, "GET", `/api/sessions?idPrefix=${chat.id.slice(0, 8)}`);
    return {
      read: await status(`/api/sessions/${chat.id}`),
      transcript: await status(`/api/sessions/${chat.id}/transcript`),
      found: found.body.results.length > 0,
      listed: listed.text.includes(chat.id),
      ...(chat.file ? { file: await status(`/api/files/${chat.file}/meta`), bytes: await status(`/api/files/${chat.file}`) } : {}),
    };
  }
  const ALL = { read: 200, transcript: 200, found: true, listed: true };
  const NONE = { read: 404, transcript: 404, found: false, listed: false };

  it("are read by the operator's own chat, and by no chat that is closed, its files included", async () => {
    const chat = await holding();
    const open = await member(operator());
    const closed = await member(inGroup());
    expect(await sees(open, chat)).toEqual({ ...ALL, file: 200, bytes: 200 });
    expect(await sees(closed, chat)).toEqual({ ...NONE, file: 404, bytes: 404 });
    expect((await w.as(closed, "POST", `/api/sessions/${chat.id}/message`, { message: "say it" })).status).toBe(404);
  });

  it("are told nothing of a closed chat's delegation to somebody they manage, and are by the operator's own chat", async () => {
    const managed = path.join(process.env.HUNDREDFOLD_HOME!, "org", "support", "managed-agent.yaml");
    fs.writeFileSync(managed, "name: managed-agent\ndisplayName: managed-agent\ndepartment: support\nrank: employee\nreportsTo: vault-agent\nengine: claude\nmodel: sonnet\npersona: test\n");
    try {
      const chat = await holding();
      const behind = chatsBehind(chat.id);
      const told = () => w.h.db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'manager-visibility'").pluck().get(chat.id);
      // The board's other agent: membership alone would let it message the chat.
      const closed = await said(inGroup(), "support-agent");
      const open = await said(operator(), "support-agent");
      registry.updateSession(chat.id, { status: "running" });
      const delegate = (from: string) => w.as(from, "POST", "/api/delegations", { employee: "managed-agent", task: "look it up" });
      const first = await delegate(closed);
      expect(first.status, first.text).toBeLessThan(300);
      expect([told(), chatsBehind(chat.id)]).toEqual([0, behind]);
      const second = await delegate(open);
      expect(second.status, second.text).toBeLessThan(300);
      expect(told()).toBe(1);
    } finally {
      fs.rmSync(managed, { force: true });
    }
  });

  it("are opened again to a chat that operatorId has since made the operator's own", async () => {
    const chat = await holding();
    configure({ telegram: null });
    const reader = await member(operator("hello", { chat: "waiting" }));
    expect(await sees(reader, chat)).toMatchObject(NONE);
    configure();
    expect(await sees(reader, chat)).toMatchObject(ALL);
  });

  it("leave a board with no store in use as it was, and the board's Todos", async () => {
    const chat = await holding();
    const closed = await member(inGroup());
    w.h.db.exec("DELETE FROM memory_stores WHERE id = 'board:vault'");
    expect(await sees(closed, { id: chat.id })).toEqual(ALL);
  });

  it("include the chat's own, and one it spawned from a group, which no other chat opens", async () => {
    await holding();
    const closed = await member(inGroup(SAID));
    p.mark(closed, "vault");
    expect(await sees(closed, { id: closed })).toMatchObject({ read: 200, transcript: 200, found: true });
    const spawned = await w.as(closed, "POST", "/api/sessions", { prompt: SAID, parentSessionId: closed, employee: "vault-agent" });
    expect(spawned.status, spawned.text).toBeLessThan(300);
    p.mark(spawned.body.id, "vault");
    expect(await sees(closed, { id: spawned.body.id })).toEqual(ALL);
    expect(await sees(await member(inGroup()), { id: spawned.body.id })).toEqual(NONE);
    // One made with nobody named behind it takes its parent's chats all the same, as of when it was made.
    const unnamed = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:unnamed", employee: "vault-agent", parentSessionId: closed } as never).id;
    p.mark(unnamed, "vault");
    expect(await sees(closed, { id: unnamed })).toMatchObject({ read: 200, transcript: 200, listed: true });
  });

  it("include no chat it did not make, however it has written to it", async () => {
    const other = await member(operator(SAID));
    const closed = await member(inGroup());
    // Written into while the board had nothing to keep from anybody, and read for the first time after.
    p.mark(other, "vault");
    w.h.db.exec("DELETE FROM memory_stores WHERE id = 'board:vault'");
    expect((await w.as(closed, "POST", `/api/sessions/${other}/message`, { message: "hello" })).status).toBeLessThan(300);
    await w.write(p.member("vault"), VAULT);
    expect(await sees(closed, { id: other })).toEqual(NONE);
  });

  it("include no chat it made before it was closed, which may have recalled the store", async () => {
    const parent = await member(operator("hello", { chat: "parent" }));
    const child = await w.as(parent, "POST", "/api/sessions", { prompt: SAID, parentSessionId: parent, employee: "vault-agent" });
    expect(child.status, child.text).toBeLessThan(300);
    expect(texts(await recall(child.body.id, "board:vault"))).toEqual([VAULT]);
    expect(await sees(parent, { id: child.body.id })).toEqual(ALL);
    // The lists of a chat's children and of a Todo's chats leave it out row by row, apart from the ways above.
    const todo = w.todo("vault");
    (await import("../../work-items/store.js")).linkSession(todo, child.body.id, "operator", "execute", { via: "dispatch" });
    const lists = () => Promise.all([`/api/sessions/${parent}/children`, `/api/work-items/${todo}/sessions`]
      .map(async (url) => (await w.as(parent, "GET", url)).text.includes(child.body.id)));
    expect(await lists()).toEqual([true, true]);
    expect(await member(inGroup("me too", { chat: "parent" }))).toBe(parent);
    expect(await sees(parent, { id: child.body.id })).toEqual(NONE);
    expect(await lists()).toEqual([false, false]);
    // Writing to it puts the shared chat behind it too, which is not how it was made.
    expect((await w.as(parent, "POST", `/api/sessions/${child.body.id}/message`, { message: "what did you find?" })).status).toBeLessThan(300);
    expect(chatsBehind(child.body.id)).toContain("chat:shared");
    expect(await sees(parent, { id: child.body.id })).toEqual(NONE);
  });

  it("include no chat the operator's own made, once operatorId no longer names that account", async () => {
    const parent = await member(operator());
    const child = await w.as(parent, "POST", "/api/sessions", { prompt: SAID, parentSessionId: parent, employee: "vault-agent" });
    expect(child.status, child.text).toBeLessThan(300);
    expect(texts(await recall(child.body.id, "board:vault"))).toEqual([VAULT]);
    configure({ telegram: null });
    expect(await sees(parent, { id: child.body.id })).toEqual(NONE);
  });

  it("can still be written to by their own children and the chat they made, which cannot read them", async () => {
    const parent = await member(inGroup(SAID));
    p.mark(parent, "vault");
    const child = await w.as(parent, "POST", "/api/sessions", { prompt: "look", parentSessionId: parent, employee: "vault-agent" });
    expect(child.status, child.text).toBeLessThan(300);
    expect(await sees(child.body.id, { id: parent })).toEqual(NONE);
    expect((await w.as(child.body.id, "POST", `/api/sessions/${parent}/message`, { message: "done" })).status).toBeLessThan(300);
    const unrelated = await member(inGroup());
    expect((await w.as(unrelated, "POST", `/api/sessions/${parent}/message`, { message: "done" })).status).toBe(404);
  });

  it("include one made from somebody else's direct message, whose replies still arrive", async () => {
    const parent = await member(stranger());
    const child = await w.as(parent, "POST", "/api/sessions", { prompt: SAID, parentSessionId: parent, employee: "vault-agent" });
    expect(child.status, child.text).toBeLessThan(300);
    p.mark(child.body.id, "vault");
    expect(await sees(parent, { id: child.body.id })).toEqual(NONE);
    expect((await w.as(child.body.id, "POST", `/api/sessions/${parent}/message`, { message: "done" })).status).toBeLessThan(300);
  });
});

/** An app can be called from any chat and does not say which, so what one starts reads no private store (FR-049). */
describe("what an app starts", () => {
  async function sideSessions() {
    const { SideSessions } = await import("../../apps/side-sessions.js");
    const pump = vi.fn();
    const sides = new SideSessions({
      emit: () => {}, timers: { clock: { now: () => Date.now() }, pump } as never, functions: () => null, nameOf: () => "pot", onWarning: () => {},
    });
    return { sides, pump };
  }

  beforeAll(async () => {
    const { setHostGateway } = await import("../../apps/host/gateway-link.js");
    const { hostGatewayFor } = await import("../../apps/host/context-gateway.js");
    setHostGateway(hostGatewayFor(w.h.context, () => {}));
  });
  afterAll(async () => (await import("../../apps/host/gateway-link.js")).setHostGateway(null));

  it.each([
    ["as a side session", async (employee: string) => (await (await sideSessions()).sides.start("pot", { prompt: "look it up", employee }, undefined)).sessionId],
    ["through the host's own verbs", async (employee: string) => {
      const { sessionVerbs } = await import("../../apps/host/sessions.js");
      return (await sessionVerbs({ id: "pot" }).spawn({ prompt: "look it up", employee })).id;
    }],
  ])("reads no private store %s, writes where it did, and hands that on", async (_name, start) => {
    const id = await start("vault-agent");
    expect(chatsBehind(id)).toEqual(["chat:shared"]);
    expect((await recall(id, "board:vault")).status).toBe(403);
    expect((await w.as(id, "GET", `/api/memory/entries/${vaulted}`)).status).toBe(404);
    const written = await w.as(id, "POST", "/api/memory/entries", { text: "noted for the app" });
    expect(written.status, written.text).toBe(201);
    expect(w.h.db.prepare("SELECT store FROM memory_entries WHERE id = ?").pluck().get(written.body.id)).toBe("board:vault");
    const spawned = await w.as(id, "POST", "/api/sessions", { prompt: "and this", parentSessionId: id, employee: "support-agent" });
    expect(spawned.status, spawned.text).toBeLessThan(300);
    await readsNothingPrivate(spawned.body.id);
  });

  it("keeps a side session's result for the app's callback, and closes no chat of whoever called the app", async () => {
    const own = await said(operator());
    const messages = () => w.h.db.prepare("SELECT COUNT(*) FROM messages WHERE session_id = ?").pluck().get(own);
    const before = [chatsBehind(own), messages()];
    const { sides, pump } = await sideSessions();
    const started = await sides.start("pot", { prompt: "look it up", callback: "answered" }, { kind: "cli", sessionId: own });
    sides.settled(registry.getSession(started.sessionId)!, { result: "found it" });
    expect(pump).toHaveBeenCalled();
    expect(w.h.db.prepare("SELECT fn FROM app_timers WHERE session_id = ?").pluck().get(started.sessionId)).toBe("answered");
    expect([chatsBehind(own), messages()]).toEqual(before);
    await reads(own);
  });
});
