import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, BoardReply, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-chat-owners-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));

/**
 * T117, what the owners see and do (call C97): for each member's employee its name, engine, model, how many chats, when last used, whether
 * one runs, what each cost and whether a hold failed, and never a title, a word, the persona or the personal Todo a chat is about, by any
 * list, search, feed or socket. Stop one, or all. Turned off, disabled and removed, each while a turn runs: it ends, and nothing starts.
 * A member made an owner, whose chats stop and open in the ordinary list for them alone; an owner made a member, whose chats stop and close.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let w: typeof import("./personal-world.js");
let s: PersonalWorld;
let cleo: Member;
let registry: typeof import("../../sessions/registry.js");
let feed: typeof import("../../calendar/privacy/feed.js");
const kills: string[] = [];

const PLANNER = "owners-cleos-planner";
const SCRIBE = "owners-cleos-scribe";
// What a member's chat holds that an owner is not told. The same words are in a chat that is not a member's, with its own ending, so that
// a search that finds the one and not the other is shown to have found what it is told to.
const MARK = "-of-the-member";
const SECRET_TITLE = `Heron-merger-title${MARK}`;
const SECRET_WORDS = `Otter-surgery-words${MARK}`;
const SECRET_PERSONA = `Kestrel-persona-text${MARK}`;
const SECRET_TODO = `Wren-todo-title${MARK}`;
const SECRETS = [SECRET_TITLE, SECRET_WORDS, SECRET_PERSONA, SECRET_TODO];
const OPEN_TITLE = "Heron-merger-title-of-nobody";
const OPEN_WORDS = "Otter-surgery-words-of-nobody";
const MADE_UP = "11111111-2222-4333-8444-555555555555";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  feed = await import("../../calendar/privacy/feed.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-owners@example.test", "viewer", "ops", "Cleo");
  registry = await import("../../sessions/registry.js");
  const board = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  // The employees, with a persona nobody but their person may read.
  const { fingerprintOf, recordPersonalEmployee } = await import("../../calendar/privacy/personal-employees.js");
  for (const name of [PLANNER, SCRIBE]) {
    w.writeEmployee(board, name, { persona: SECRET_PERSONA });
    recordPersonalEmployee(h.db, { employee: name, department: board, person: `user:${cleo.userId}`, fingerprint: fingerprintOf({ persona: SECRET_PERSONA, engine: "claude", model: "sonnet" }) });
  }
  await w.reloadOrg(h);
  for (const engine of h.context.sessionManager.getEngines().values()) (engine as { kill: (id: string) => void }).kill = (id: string) => { kills.push(id); };
  await allow(true);
}, 120_000);
afterAll(async () => { await h?.close(); });

const owner = (who: "op" | "other", method: string, url: string, body?: unknown) => world.asOwner(h, who === "op" ? s.op : s.other, method, url, body);
const count = (sql: string, ...args: unknown[]): number => h.db.prepare(sql).pluck().get(...args) as number;
const mine = (method: string, url: string, body?: unknown) => h.as(cleo, method, url, body);
const CHATS = () => `/api/people/${cleo.userId}/employee-chats`;
const allow = async (on: boolean): Promise<void> => {
  const put = await owner("op", "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] });
  expect(put.status, put.text).toBe(200);
  if (!on) expect((await owner("op", "DELETE", `/api/people/${cleo.userId}/employee-allowance`)).status).toBe(200);
};

/** The chat as it would be if nothing else hid it: the personal board's mark that every chat of a personal employee is made with is gone. */
function unmarked(id: string): string {
  h.db.prepare("DELETE FROM session_private_marks WHERE session_id = ?").run(id);
  h.db.prepare("DELETE FROM personal_employee_sessions WHERE session_id = ?").run(id);
  return id;
}

function heldChat(employee: string, extra: { title?: string; words?: string; todo?: string } = {}): string {
  const id = registry.createSession({
    engine: "claude", source: "web", sourceRef: `owners:${Math.random()}`, sessionKey: `owners:${Math.random()}`, employee, model: "sonnet", people: [`user:${cleo.userId}`],
    title: extra.title ?? SECRET_TITLE,
  } as never).id;
  registry.insertMessage(id, "user", extra.words ?? SECRET_WORDS);
  if (extra.todo) h.db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(extra.todo, id);
  return id;
}
const setStatus = (id: string, status: "idle" | "running"): void => { registry.updateSession(id, { status }); };
const cost = (session: string, usd: number): void => {
  h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'claude', 'sonnet', 'web', ?, 1, ?, 10, 1)")
    .run(`owners-${Math.random()}`, session, Date.now(), usd);
};

describe("what the owners see of a member's employees", () => {
  it("is each employee's name, engine, model, chats, last use, whether one runs, the month's cost and failed holds, and each chat's own figures", async () => {
    const board = (await mine("GET", "/api/member/boards/personal")).body.department as string;
    const todo = (await mine("POST", `/api/member/boards/${board}/todos`, { title: SECRET_TODO })).body.workItem.id as string;
    const a = heldChat(PLANNER, { todo });
    const b = heldChat(PLANNER);
    const c = heldChat(SCRIBE);
    cost(a, 1.25); cost(b, 0.5); cost(c, 2);
    setStatus(b, "running");
    h.db.prepare("UPDATE held_sessions SET closed_at = ?, closed_reason = 'the tool list was not the one it was held to' WHERE session_id = ?").run(new Date().toISOString(), c);
    const read = await owner("op", "GET", CHATS());
    expect(read.status, read.text).toBe(200);
    const planner = read.body.employees.find((e: { name: string }) => e.name === PLANNER);
    const scribe = read.body.employees.find((e: { name: string }) => e.name === SCRIBE);
    expect(planner).toMatchObject({ name: PLANNER, displayName: PLANNER, engine: "claude", model: "sonnet", chats: 1, todoWork: 1, running: true, costUsd: 1.75, holdFailures: 0, removed: false });
    expect(scribe).toMatchObject({ chats: 1, todoWork: 0, running: false, costUsd: 2, holdFailures: 1 });
    const chatC = read.body.chats.find((chat: { id: string }) => chat.id === c);
    expect(chatC).toMatchObject({ employee: SCRIBE, running: false, costUsd: 2, hold: { failed: true } });
    expect(read.body.chats.find((chat: { id: string }) => chat.id === b)).toMatchObject({ running: true, costUsd: 0.5, hold: null, stopped: null });
    // Every owner sees the same, and not a word of what is said, how it is titled, who the employee is or what it is about.
    const other = await owner("other", "GET", CHATS());
    expect(other.body).toEqual(read.body);
    for (const secret of SECRETS) expect(read.text, secret).not.toContain(secret);
    // Each entry says whether it is a chat or the work on a Todo, and never which Todo: not its id, not its title.
    expect(read.body.chats.find((chat: { id: string }) => chat.id === a)).toMatchObject({ kind: "todo-work" });
    expect(read.body.chats.find((chat: { id: string }) => chat.id === b)).toMatchObject({ kind: "chat" });
    expect(read.text).not.toContain(todo);
    setStatus(b, "idle");
  });

  it("is for an owner in the app and nobody else: not the member, not an agent's session, not a stranger", async () => {
    expect((await mine("GET", CHATS())).status).toBe(403);
    expect((await mine("POST", `${CHATS()}/stop`, {})).status).toBe(403);
    expect((await h.request("GET", CHATS())).status).toBe(401);
  });
});

/** Every owner and the gateway's own token, asking one question of the gateway. */
const askers = (): Array<{ who: string; ask: (method: string, url: string, body?: unknown) => Promise<BoardReply> }> => [
  { who: "the first owner", ask: (method, url, body) => owner("op", method, url, body) },
  { who: "the other owner", ask: (method, url, body) => owner("other", method, url, body) },
  { who: "the gateway's own token", ask: (method, url, body) => h.operator(method, url, body) },
];

describe("what the owners never see of a member's chats, by any list, search or route", () => {
  /** Whether the same words in a chat that is not a member's are found by it: the proof that what is left out was there to find. */
  it.each([
    ["the session list", "GET", "/api/sessions", true],
    ["the session list for the employee", "GET", `/api/sessions?group=${PLANNER}`, false],
    ["the session list by id", "GET", "/api/sessions?idPrefix=00", false],
    ["a search of sessions", "GET", "/api/search/sessions?text=Heron-merger-title", true],
    ["a search of sessions by the employee", "GET", `/api/search/sessions?employee=${PLANNER}`, false],
    ["a search of sessions by the engine", "GET", "/api/search/sessions?engine=claude&limit=50", true],
    ["a search of messages", "GET", "/api/search/messages?q=Otter-surgery-words", true],
    ["a global search", "GET", "/api/search/global?q=Otter-surgery-words", false],
    ["a global search for the title", "GET", "/api/search/global?q=Heron-merger-title", false],
    ["the engine limits", "GET", "/api/engine-limits", false],
    ["the organisation, which holds each employee's persona", "GET", "/api/org", false],
    ["the employee's own page", "GET", `/api/org/employees/${PLANNER}`, false],
    ["the cost report", "GET", "/api/cost/report", false],
  ])("%s", async (_name, method, url, finds) => {
    const chat = heldChat(PLANNER, { words: SECRET_WORDS });
    const bare = unmarked(heldChat(PLANNER, { words: SECRET_WORDS }));
    const control = registry.createSession({ engine: "claude", source: "web", sourceRef: `control:${Math.random()}`, sessionKey: `control:${Math.random()}`, employee: "alice", title: OPEN_TITLE } as never).id;
    registry.insertMessage(control, "user", OPEN_WORDS);
    for (const { who, ask } of askers()) {
      const reply = await ask(method, url);
      expect([200, 404], who).toContain(reply.status);
      expect(reply.text, `${who}: the member's chat`).not.toContain(chat);
      expect(reply.text, `${who}: the member's chat, with no board's mark on it`).not.toContain(bare);
      if (finds) expect(reply.text, `${who}: the control chat is found`).toContain(control);
      // Nothing of what is said or how it is titled comes back.
      expect(reply.text, who).not.toContain(MARK);
    }
  });

  it.each([
    ["open it", "GET", (id: string) => `/api/sessions/${id}`],
    ["read its words", "GET", (id: string) => `/api/sessions/${id}/messages`],
    ["its children", "GET", (id: string) => `/api/sessions/${id}/children`],
    ["what it waits on", "GET", (id: string) => `/api/sessions/${id}/waits`],
    ["write in it", "POST", (id: string) => `/api/sessions/${id}/message`],
    ["write in it, later", "POST", (id: string) => `/api/sessions/${id}/scheduled-messages`],
    ["rename it", "PATCH", (id: string) => `/api/sessions/${id}`],
    ["delete it", "DELETE", (id: string) => `/api/sessions/${id}`],
    ["copy it", "POST", (id: string) => `/api/sessions/${id}/duplicate`],
    ["archive it", "POST", (id: string) => `/api/sessions/${id}/archive`],
    ["reset it", "POST", (id: string) => `/api/sessions/${id}/reset`],
    ["pause its queue", "POST", (id: string) => `/api/sessions/${id}/queue/pause`],
    ["read its files", "GET", (id: string) => `/api/sessions/${id}/files/read?path=x`],
  ])("%s: answered as for an id nobody made", async (_name, method, url) => {
    const [chat, bare] = [heldChat(PLANNER), unmarked(heldChat(PLANNER))];
    for (const { who, ask } of askers()) {
      const body = method === "GET" || method === "DELETE" ? undefined : { message: "hello", title: "x" };
      const unknown = await ask(method, url(MADE_UP), body);
      for (const id of [chat, bare]) {
        const reply = await ask(method, url(id), body);
        expect({ status: reply.status, text: reply.text }, `${who}: ${id === bare ? "with no board's mark" : "marked"}`).toEqual({ status: unknown.status, text: unknown.text });
      }
    }
    for (const id of [chat, bare]) {
      expect(registry.getSession(id)?.archivedAt ?? null).toBeNull();
      expect(registry.getMessages(id)).toHaveLength(1);
    }
  });

  it.each([["marked", false], ["with no board's mark on it", true]])("goes to no owner's socket, whoever the owner is, and to the member alone: %s", (_name, bare) => {
    const chat = bare ? unmarked(heldChat(PLANNER)) : heldChat(PLANNER);
    const person = `user:${cleo.userId}`;
    const readers = [
      { who: "the operator", reader: { kind: "person" as const, slots: ["@operator"], owner: true } },
      { who: "another owner", reader: { kind: "person" as const, slots: [s.other.slot], owner: true } },
      { who: "a session", reader: { kind: "session" as const, sessionId: s.openChat, employee: "alice", boards: [] } as never },
      { who: "nobody", reader: { kind: "nobody" as const } },
    ];
    for (const event of ["session:updated", "session:started", "session:completed", "session:delta", "queue:updated", "session:notification", "session:stopped"]) {
      const messages = feed.operatorMessages(() => h.db, event, { sessionId: chat, title: SECRET_TITLE, content: SECRET_WORDS, type: "text" });
      for (const { who, reader } of readers) expect(messages(() => reader), `${who}: ${event}`).toBeNull();
      // The person themselves, once they are an owner, are sent it.
      expect(messages(() => ({ kind: "person", slots: [person], owner: true })), event).not.toBeNull();
    }
  });
});

/**
 * What makes a chat a member's chat is the hold: a chat held from the start for a member's own employee. A person of the form `user:<id>`
 * on an ordinary chat is not that: a connector's user, an account that is gone, a member who is not an owner and a chat with no person
 * recorded are read by the owners and the operator exactly as before.
 */
describe("an ordinary chat is not closed because of who it names", () => {
  it("stays readable by every owner whatever person it carries, and is found by every list and search that finds the control", async () => {
    const { createUser, deleteUser } = await import("../users.js");
    const gone = createUser(h.db, { email: "gone-chat@example.test", displayName: "Gone", passwordHash: null, createdBy: "test" });
    deleteUser(h.db, gone.id);
    const stillAMember = await h.join("plain-member@example.test", "viewer", "ops", "Plain");
    const people: Array<[string, string[]]> = [
      ["a user id nobody made", ["user:no-such-account"]],
      ["an account that was deleted", [`user:${gone.id}`]],
      ["a member who is not an owner", [`user:${stillAMember.userId}`]],
      ["the member who has chats of their own", [`user:${cleo.userId}`]],
      ["no person at all", []],
    ];
    for (const [label, who] of people) {
      const words = `Plain-words-${Math.random().toString(36).slice(2)}`;
      const id = registry.createSession({ engine: "claude", source: "web", sourceRef: `plain:${Math.random()}`, sessionKey: `plain:${Math.random()}`, employee: "alice", title: `Plain title ${words}`, people: who } as never).id;
      registry.insertMessage(id, "user", words);
      // No hold, and nothing that closes it: this is the chat as it was before there were members' chats.
      expect(count("SELECT COUNT(*) FROM held_sessions WHERE session_id = ?", id), label).toBe(0);
      for (const { who: asker, ask } of askers()) {
        const opened = await ask("GET", `/api/sessions/${id}`);
        expect(opened.status, `${asker}: ${label}: open`).toBe(200);
        expect((await ask("GET", `/api/sessions/${id}/messages`)).text, `${asker}: ${label}: words`).toContain(words);
        expect((await ask("GET", "/api/sessions?limit=500")).text, `${asker}: ${label}: list`).toContain(id);
        expect((await ask("GET", `/api/search/sessions?text=${words}`)).text, `${asker}: ${label}: search`).toContain(id);
        expect((await ask("GET", `/api/search/messages?q=${words}`)).text, `${asker}: ${label}: message search`).toContain(id);
      }
      const messages = feed.operatorMessages(() => h.db, "session:updated", { sessionId: id, title: "t" });
      expect(messages(() => ({ kind: "person", slots: ["@operator"], owner: true })), `${label}: socket`).not.toBeNull();
      expect(feed.operatorMessages(() => h.db, "session:updated", { sessionId: id, title: "t" })(() => ({ kind: "session", sessionId: s.openChat, employee: "alice", boards: [] } as never)), `${label}: socket to a session`).not.toBeNull();
    }
  });

  it("is closed only by a hold of the chat toolset: the same chat held to it is closed, and held to anything else is not a chat of anyone", async () => {
    const person = `user:${cleo.userId}`;
    const make = (held?: { person: string; toolset: string }): string => registry.createSession({
      engine: "claude", source: "web", sourceRef: `hold:${Math.random()}`, sessionKey: `hold:${Math.random()}`, employee: "alice", title: "Hold title", people: [person],
      ...(held ? { held: { ...held, tools: ["x"] } } : {}),
    } as never).id;
    const open = async (id: string): Promise<number> => (await owner("op", "GET", `/api/sessions/${id}`)).status;
    expect(await open(make())).toBe(200);
    expect(await open(make({ person, toolset: "held-chat" }))).toBe(404);
    // A hold of another toolset, or of a person who is no account, is not a member's chat.
    expect(await open(make({ person, toolset: "some-other-toolset" }))).toBe(200);
    expect(await open(make({ person: "held-check", toolset: "held-chat" }))).toBe(200);
    expect(await open(make({ person: "not-a-user-id", toolset: "held-chat" }))).toBe(200);
  });
});

describe("the Todo that work is about is never sent to an owner", () => {
  it("is in nothing an owner reads or is sent about the work: not its id, not its title, by any route or frame", async () => {
    const board = (await mine("GET", "/api/member/boards/personal")).body.department as string;
    const todoTitle = `Cormorant-todo-title${MARK}`;
    const todo = (await mine("POST", `/api/member/boards/${board}/todos`, { title: todoTitle })).body.workItem.id as string;
    const work = heldChat(PLANNER, { todo });
    const bare = unmarked(heldChat(PLANNER, { todo }));
    setStatus(work, "running");
    // What each reads, whether it may name the chat (the owners' list does, as it names every chat), and the words it echoes back from the request.
    const urls: Array<{ url: string; name: string; namesChat: boolean; echoes?: string }> = [
      { url: CHATS(), name: "the owners' list", namesChat: true },
      { url: "/api/sessions?limit=500", name: "the session list", namesChat: false },
      { url: `/api/sessions?workItemId=${todo}`, name: "the session list for the Todo", namesChat: false, echoes: todo },
      { url: `/api/search/sessions?text=${todo}`, name: "a search for the Todo", namesChat: false, echoes: todo },
      { url: `/api/search/global?q=${todoTitle}`, name: "a global search for the title", namesChat: false, echoes: todoTitle },
      { url: "/api/cost/report", name: "the cost report", namesChat: false },
      { url: "/api/org", name: "the organisation", namesChat: false },
    ];
    for (const { who, ask } of askers()) {
      for (const { url, name, namesChat, echoes } of urls) {
        const reply = await ask("GET", url);
        const text = echoes ? reply.text.split(echoes).join("") : reply.text;
        expect(text, `${who}: ${name}: the Todo's id`).not.toContain(todo);
        expect(text, `${who}: ${name}: the Todo's title`).not.toContain(todoTitle);
        if (!namesChat) expect(text, `${who}: ${name}: the chat`).not.toContain(work);
      }
      const stopped = await ask("POST", `${CHATS()}/${work}/stop`, {});
      expect(stopped.text, `${who}: the stop`).not.toContain(todo);
      expect((await ask("POST", `/api/sessions/${bare}/stop`, {})).text, `${who}: the general stop`).not.toContain(todo);
      setStatus(work, "running");
    }
    expect((await owner("op", "POST", `${CHATS()}/stop`, {})).text).not.toContain(todo);
    // What is sent over the socket about it, whichever event and whoever the reader is among the owners.
    for (const event of ["session:updated", "session:started", "session:completed", "session:delta", "queue:updated", "session:notification", "session:stopped"]) {
      for (const id of [work, bare]) {
        const messages = feed.operatorMessages(() => h.db, event, { sessionId: id, workItemId: todo, title: todoTitle, content: todoTitle });
        for (const reader of [{ kind: "person" as const, slots: ["@operator"], owner: true }, { kind: "person" as const, slots: [s.other.slot], owner: true }]) {
          expect(messages(() => reader), event).toBeNull();
        }
      }
    }
    setStatus(work, "idle");
  });
});

describe("an owner stops a chat, or all of them", () => {
  it("stops one that runs, and the member is told an owner did it", async () => {
    const chat = heldChat(PLANNER);
    const quiet = heldChat(PLANNER);
    setStatus(chat, "running");
    kills.length = 0;
    const stopped = await owner("op", "POST", `${CHATS()}/${chat}/stop`, {});
    expect(stopped.status, stopped.text).toBe(200);
    expect(kills).toContain(chat);
    expect(kills).not.toContain(quiet);
    const opened = await mine("GET", `/api/member/chats/${chat}`);
    expect(opened.body.chat.stopped).toMatchObject({ by: "owner", reason: "stopped" });
    expect((await mine("GET", `/api/member/chats/${quiet}`)).body.chat.stopped).toBeNull();
    // The member may write in it again, which starts it as any stop is ended.
    expect((await mine("POST", `/api/member/chats/${chat}/message`, { message: "Back again" })).status).toBe(200);
    expect((await mine("GET", `/api/member/chats/${chat}`)).body.chat.stopped).toBeNull();
  });

  it("records nothing and tells the member nothing when nothing runs or waits, and says so", async () => {
    const idleChat = heldChat(PLANNER);
    kills.length = 0;
    const stopped = await owner("op", "POST", `${CHATS()}/${idleChat}/stop`, {});
    expect(stopped.status, stopped.text).toBe(200);
    expect(stopped.body).toMatchObject({ status: "nothing-running", id: idleChat, wasStopped: false });
    expect(kills).not.toContain(idleChat);
    expect(count("SELECT COUNT(*) FROM member_chat_stops WHERE session_id = ?", idleChat)).toBe(0);
    expect((await mine("GET", `/api/member/chats/${idleChat}`)).body.chat.stopped).toBeNull();
    // The general route, which an owner has for any chat: the same.
    const general = await owner("op", "POST", `/api/sessions/${idleChat}/stop`, {});
    expect(general.status, general.text).toBe(200);
    expect(count("SELECT COUNT(*) FROM member_chat_stops WHERE session_id = ?", idleChat)).toBe(0);
    expect((await mine("GET", `/api/member/chats/${idleChat}`)).body.chat.stopped).toBeNull();
    // A word that waits is something to stop.
    registry.enqueueQueueItem(idleChat, `owners-idle-waiting:${idleChat}`, "a word waiting");
    const waiting = await owner("op", "POST", `${CHATS()}/${idleChat}/stop`, {});
    expect(waiting.body).toMatchObject({ status: "stopped", wasStopped: true });
    expect(count("SELECT COUNT(*) FROM member_chat_stops WHERE session_id = ? AND by = 'owner'", idleChat)).toBe(1);
  });

  it("stops every chat of theirs that runs or has a word waiting, and leaves the rest", async () => {
    const [a, b, c, rest] = [heldChat(PLANNER), heldChat(SCRIBE), heldChat(PLANNER), heldChat(SCRIBE)];
    setStatus(a, "running"); setStatus(b, "running");
    registry.enqueueQueueItem(c, `owners-waiting:${c}`, "a word waiting");
    kills.length = 0;
    // What it reports is the chats it stopped: those that run or have a word waiting, counted before.
    const busyBefore = count(`SELECT COUNT(*) FROM held_sessions h JOIN sessions s ON s.id = h.session_id WHERE h.person = ? AND h.toolset = 'held-chat' AND s.employee IS NOT NULL
      AND (s.status IN ('running', 'waiting') OR EXISTS (SELECT 1 FROM queue_items q WHERE q.session_id = s.id AND q.status = 'pending'))`, `user:${cleo.userId}`);
    const all = await owner("op", "POST", `${CHATS()}/stop`, {});
    expect(all.status, all.text).toBe(200);
    expect(all.body.stopped).toBe(busyBefore);
    expect(busyBefore).toBeGreaterThanOrEqual(3);
    for (const id of [a, b]) expect(kills).toContain(id);
    expect(count("SELECT COUNT(*) FROM member_chat_stops WHERE session_id = ? AND by = 'owner'", rest)).toBe(0);
    for (const id of [a, b, c]) expect(count("SELECT COUNT(*) FROM member_chat_stops WHERE session_id = ? AND by = 'owner'", id)).toBe(1);
  });

  it("is refused for a chat that is not theirs, in the words for one that does not exist", async () => {
    const unknown = await owner("op", "POST", `${CHATS()}/${MADE_UP}/stop`, {});
    expect(unknown.status).toBe(404);
    for (const id of [s.opChat, s.otherChat, s.opRun, heldChat(PLANNER, {})]) {
      if (id === s.opRun || id === s.opChat || id === s.otherChat) {
        const reply = await owner("op", "POST", `${CHATS()}/${id}/stop`, {});
        expect({ status: reply.status, text: reply.text }).toEqual({ status: unknown.status, text: unknown.text });
      }
    }
  });

  it("is the general stop route too, which an owner has for any chat they may not read, and the member is told as well", async () => {
    const chat = heldChat(PLANNER);
    setStatus(chat, "running");
    kills.length = 0;
    const stopped = await owner("op", "POST", `/api/sessions/${chat}/stop`, {});
    expect(stopped.status, stopped.text).toBe(200);
    for (const secret of SECRETS) expect(stopped.text).not.toContain(secret);
    expect(kills).toContain(chat);
    expect((await mine("GET", `/api/member/chats/${chat}`)).body.chat.stopped).toMatchObject({ by: "owner" });
  });
});

describe("turned off, disabled and removed, each while a turn runs", () => {
  it("turning their employees off ends a running chat, and starts nothing: not a chat, not a word", async () => {
    await allow(true);
    const chat = heldChat(PLANNER);
    setStatus(chat, "running");
    kills.length = 0;
    expect((await owner("op", "DELETE", `/api/people/${cleo.userId}/employee-allowance`)).status).toBe(200);
    expect(kills).toContain(chat);
    expect((await mine("GET", `/api/member/chats/${chat}`)).body.chat.stopped).toMatchObject({ by: "owner", reason: "turned-off" });
    // They are kept and can still be read, and nothing is started.
    const sessions = count("SELECT COUNT(*) FROM sessions");
    const started = await mine("POST", "/api/member/chats", { employee: PLANNER, prompt: "Hello" });
    expect(started.status, started.text).toBe(409);
    expect(started.body.code).toBe("not-allowed");
    expect(count("SELECT COUNT(*) FROM sessions")).toBe(sessions);
    const queued = count("SELECT COUNT(*) FROM queue_items WHERE session_id = ?", chat);
    const written = await mine("POST", `/api/member/chats/${chat}/message`, { message: "More" });
    expect(written.status, written.text).toBe(409);
    expect(count("SELECT COUNT(*) FROM queue_items WHERE session_id = ?", chat)).toBe(queued);
    expect(registry.getMessages(chat).map((m) => m.content)).toEqual([SECRET_WORDS]);
    expect((await mine("GET", `/api/member/chats/${chat}`)).status).toBe(200);
    await allow(true);
  });

  it("disabling the account ends what runs, their scheduler run included, and switching it on again finds everything as it was", async () => {
    await allow(true);
    const chat = heldChat(PLANNER);
    setStatus(chat, "running");
    const person = `user:${cleo.userId}`;
    const run = registry.createSession({
      engine: "claude", source: "calendar", sourceRef: `owners-run:${Math.random()}`, sessionKey: `owners-run:${Math.random()}`, employee: PLANNER,
      held: { person, toolset: "calendar-run", tools: ["calendar_run_context", "calendar_run_submit"] }, people: [person],
    } as never).id;
    h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES ('run_owners', ?, 'manual', 'running', 'f', ?, ?)")
      .run(person, new Date().toISOString(), run);
    setStatus(run, "running");
    kills.length = 0;
    expect((await owner("op", "PATCH", `/api/people/${cleo.userId}`, { status: "disabled" })).status).toBe(200);
    expect(kills).toEqual(expect.arrayContaining([chat, run]));
    expect((await mine("GET", "/api/member/chats")).status).toBe(401);
    expect((await owner("op", "PATCH", `/api/people/${cleo.userId}`, { status: "active" })).status).toBe(200);
    const login = await h.request("POST", "/api/auth/login", { body: { email: "cleo-owners@example.test", password: (await import("./accounts-harness.js")).GOOD_PASSWORD } });
    cleo = { ...cleo, cookie: login.cookies.map((c) => c.split(";")[0]).join("; ") };
    const opened = await mine("GET", `/api/member/chats/${chat}`);
    expect(opened.status, opened.text).toBe(200);
    expect(opened.body.chat.stopped).toMatchObject({ by: "owner", reason: "disabled" });
    expect(opened.body.messages.map((m: { content: string }) => m.content)).toEqual([SECRET_WORDS]);
    h.db.prepare("DELETE FROM calendar_runs WHERE id = 'run_owners'").run();
  });

  it("removing the account ends what runs, takes the employees away, and leaves the chats stored for nobody to open", async () => {
    const doomed = await h.join("doomed-owners@example.test", "viewer", "ops", "Doomed");
    const board = (await h.as(doomed, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, `user:${doomed.userId}`, "doomeds-planner");
    await w.reloadOrg(h);
    const chat = registry.createSession({ engine: "claude", source: "web", sourceRef: "doomed", sessionKey: "doomed", employee: "doomeds-planner", model: "sonnet", people: [`user:${doomed.userId}`], title: SECRET_TITLE } as never).id;
    registry.insertMessage(chat, "user", SECRET_WORDS);
    setStatus(chat, "running");
    kills.length = 0;
    const removed = await owner("op", "DELETE", `/api/people/${doomed.userId}`);
    expect(removed.status, removed.text).toBe(200);
    expect(kills).toContain(chat);
    expect(count("SELECT COUNT(*) FROM personal_employees WHERE person = ?", `user:${doomed.userId}`)).toBe(0);
    expect(fs.existsSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", board, "doomeds-planner.yaml"))).toBe(false);
    // Stored, and nobody can open it: not an owner, and not an account with the same name.
    expect(registry.getMessages(chat).map((m) => m.content)).toEqual([SECRET_WORDS]);
    expect(count("SELECT COUNT(*) FROM held_sessions WHERE session_id = ?", chat)).toBe(1);
    for (const { who, ask } of askers()) {
      const reply = await ask("GET", `/api/sessions/${chat}`);
      expect(reply.status, who).toBe(404);
    }
    expect((await h.as(doomed, "GET", "/api/member/chats")).status).toBe(401);
  });

  it("removing the account takes the employee off its Todos as the own-employee delete does, and stops every session of it, held or not (call C88)", async () => {
    const leaver = await h.join("leaver-owners@example.test", "viewer", "ops", "Leaver");
    const person = `user:${leaver.userId}`;
    const board = (await h.as(leaver, "GET", "/api/member/boards/personal")).body.department as string;
    const name = "leavers-planner";
    await w.makePersonalEmployee(h, board, person, name);
    await w.reloadOrg(h);
    // One Todo for each status the employee can hold. The statuses are written as the own-employee route's own test writes them.
    const todo = async (status: string): Promise<string> => {
      const id = (await h.as(leaver, "POST", `/api/member/boards/${board}/todos`, { title: `Leaver ${status}` })).body.workItem.id as string;
      h.db.prepare("UPDATE work_items SET assignee = ?, status = ? WHERE id = ?").run(name, status, id);
      return id;
    };
    const [backlog, blocked, executing, review] = [await todo("backlog"), await todo("blocked"), await todo("executing"), await todo("in_review")];
    const session = (extra: { todo?: string; held: boolean }): string => {
      const id = registry.createSession({
        engine: "claude", source: "web", sourceRef: `leaver:${Math.random()}`, sessionKey: `leaver:${Math.random()}`, employee: name, model: "sonnet", people: [person],
      } as never).id;
      if (extra.todo) h.db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(extra.todo, id);
      // A session of the employee from before holds existed, or from when its person was an owner: it has no hold row.
      if (!extra.held) h.db.prepare("DELETE FROM held_sessions WHERE session_id = ?").run(id);
      setStatus(id, "running");
      return id;
    };
    const work = session({ todo: executing, held: true });
    const unheld = session({ held: false });
    expect(count("SELECT COUNT(*) FROM held_sessions WHERE session_id = ?", unheld)).toBe(0);
    kills.length = 0;
    const removed = await owner("op", "DELETE", `/api/people/${leaver.userId}`);
    expect(removed.status, removed.text).toBe(200);
    // Nothing runs.
    expect(kills).toEqual(expect.arrayContaining([work, unheld]));
    // The first three come off it; the one in review keeps it as its history.
    const assignee = (id: string) => h.db.prepare("SELECT assignee FROM work_items WHERE id = ?").pluck().get(id);
    expect([backlog, blocked, executing].map(assignee)).toEqual([null, null, null]);
    // What it was working on is no longer being worked on; the others stay where they were.
    const statusOf = (id: string) => h.db.prepare("SELECT status FROM work_items WHERE id = ?").pluck().get(id);
    expect([backlog, blocked, executing, review].map(statusOf)).toEqual(["backlog", "blocked", "backlog", "in_review"]);
    expect(assignee(review)).toBe(name);
    // The history reads as the removal's own move, not as the member moving their own Todo.
    expect(count("SELECT COUNT(*) FROM work_item_events WHERE work_item_id = ? AND kind = 'note' AND actor = 'policy:account-removal'", backlog)).toBeGreaterThan(0);
    expect(count("SELECT COUNT(*) FROM work_item_events WHERE work_item_id IN (?, ?, ?) AND actor = ?", backlog, blocked, executing, person)).toBe(0);
    // The run it stopped is interrupted, and the next reconcile must not block the Todo on that attempt.
    const { reconcileWorkItem } = await import("../../work-items/reconcile.js");
    reconcileWorkItem(executing);
    expect(statusOf(executing)).toBe("backlog");
    // The employee is gone, its row and its file.
    expect(count("SELECT COUNT(*) FROM personal_employees WHERE employee = ?", name)).toBe(0);
    expect(fs.existsSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", board, `${name}.yaml`))).toBe(false);
  });

  it("removing a member's employees releases a calendar that names one, before the account's own calendar goes", async () => {
    const caller = await h.join("caller-owners@example.test", "viewer", "ops", "Caller");
    const person = `user:${caller.userId}`;
    const board = (await h.as(caller, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, person, "callers-planner");
    await w.reloadOrg(h);
    const calendar = await import("../../calendar/runs/config.js");
    calendar.writeConfigText(person, "---\nemployee: callers-planner\n---\nMornings are for writing.\n");
    expect(calendar.readConfigText(person)).toContain("employee: callers-planner");
    // The account is still there when the employees go (the route removes it after), so the file can be read in between.
    const { endMemberChatsOf } = await import("../../gateway/member-chat-ends.js");
    endMemberChatsOf(h.context, person, "removed");
    expect(calendar.readConfigText(person)).toContain("employee: null");
    expect(calendar.readConfigText(person)).not.toContain("callers-planner");
    expect(count("SELECT COUNT(*) FROM personal_employees WHERE employee = 'callers-planner'")).toBe(0);
  });

  it("removing the account leaves an employee that cannot be taken off a Todo where it is, whole, and removes the others", async () => {
    const stuck = await h.join("stuck-owners@example.test", "viewer", "ops", "Stuck");
    const person = `user:${stuck.userId}`;
    const board = (await h.as(stuck, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, person, "stucks-planner");
    await w.makePersonalEmployee(h, board, person, "stucks-scribe");
    await w.reloadOrg(h);
    const id = (await h.as(stuck, "POST", `/api/member/boards/${board}/todos`, { title: "Stuck" })).body.workItem.id as string;
    h.db.prepare("UPDATE work_items SET assignee = 'stucks-planner' WHERE id = ?").run(id);
    h.db.exec(`CREATE TRIGGER refuse_stuck_release BEFORE UPDATE ON work_items WHEN NEW.id = '${id}' AND NEW.assignee IS NULL BEGIN SELECT RAISE(ABORT, 'held'); END`);
    try {
      expect((await owner("op", "DELETE", `/api/people/${stuck.userId}`)).status).toBe(200);
    } finally {
      h.db.exec("DROP TRIGGER refuse_stuck_release");
    }
    expect(h.db.prepare("SELECT assignee FROM work_items WHERE id = ?").pluck().get(id)).toBe("stucks-planner");
    expect(count("SELECT COUNT(*) FROM personal_employees WHERE employee = 'stucks-planner'")).toBe(1);
    expect(count("SELECT COUNT(*) FROM personal_employees WHERE employee = 'stucks-scribe'")).toBe(0);
  });

  it("removing an owner's account leaves their own employees, which could otherwise be left holding Todos", async () => {
    const leaving = await h.join("leaving-owners@example.test", "viewer", "ops", "Leaving");
    const board = (await h.as(leaving, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, `user:${leaving.userId}`, "leavings-planner");
    await w.reloadOrg(h);
    const made = await h.operator("PATCH", `/api/people/${leaving.userId}`, { instanceRole: "owner" });
    expect(made.status, made.text).toBe(200);
    const removed = await owner("op", "DELETE", `/api/people/${leaving.userId}`);
    expect(removed.status, removed.text).toBe(200);
    expect(count("SELECT COUNT(*) FROM personal_employees WHERE employee = ?", "leavings-planner")).toBe(1);
    expect(fs.existsSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", board, "leavings-planner.yaml"))).toBe(true);
  });
});

describe("a member made an owner, and an owner made a member", () => {
  it("a member made an owner has their held chats stopped, and reads them, in the ordinary list, alone", async () => {
    await allow(true);
    const promoted = await h.join("promoted-owners@example.test", "viewer", "ops", "Promoted");
    const board = (await h.as(promoted, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, `user:${promoted.userId}`, "promoteds-planner");
    await w.reloadOrg(h);
    expect((await owner("op", "PUT", `/api/people/${promoted.userId}/employee-allowance`, { limitUsd: 10, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
    const chat = registry.createSession({ engine: "claude", source: "web", sourceRef: "promoted", sessionKey: "promoted", employee: "promoteds-planner", model: "sonnet", people: [`user:${promoted.userId}`], title: SECRET_TITLE } as never).id;
    registry.insertMessage(chat, "user", SECRET_WORDS);
    setStatus(chat, "running");
    kills.length = 0;
    const made = await h.operator("PATCH", `/api/people/${promoted.userId}`, { instanceRole: "owner" });
    expect(made.status, made.text).toBe(200);
    expect(kills).toContain(chat);
    const cookie = await world.signIn(h, { email: "promoted-owners@example.test" });
    const theirs = (method: string, url: string, body?: unknown) => world.asOwner(h, { cookie }, method, url, body);
    // Their own list shows it, and they read it.
    expect(JSON.stringify((await theirs("GET", "/api/sessions")).body)).toContain(chat);
    const opened = await theirs("GET", `/api/sessions/${chat}`);
    expect(opened.status, opened.text).toBe(200);
    expect(opened.text).toContain(SECRET_WORDS);
    // Nobody else's does, and nobody else opens it.
    for (const { who, ask } of askers()) {
      expect(JSON.stringify((await ask("GET", "/api/sessions")).body), who).not.toContain(chat);
      expect((await ask("GET", `/api/sessions/${chat}`)).status, who).toBe(404);
    }
    // Read-only: nothing they send is taken, and a new chat is free.
    const before = count("SELECT COUNT(*) FROM messages WHERE session_id = ?", chat);
    const written = await theirs("POST", `/api/sessions/${chat}/message`, { message: "More" });
    expect([404, 409]).toContain(written.status);
    expect(count("SELECT COUNT(*) FROM messages WHERE session_id = ?", chat)).toBe(before);
    expect(count("SELECT COUNT(*) FROM queue_items WHERE session_id = ?", chat)).toBe(0);
    // Their old chat is no longer a member route: the cookie is an owner's.
    expect((await h.as({ ...promoted, cookie }, "GET", "/api/member/chats")).status).toBe(404);
  });

  it("an owner made a member has what runs of theirs stopped, and the chats made as an owner are closed to them as a member", async () => {
    const lapsed = await world.makeOwner(h, "lapsed-owners@example.test");
    const board = (await world.asOwner(h, lapsed, "GET", "/api/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, lapsed.slot, "lapseds-planner");
    await w.reloadOrg(h);
    const chat = registry.createSession({ engine: "claude", source: "web", sourceRef: "lapsed", sessionKey: "lapsed", employee: "lapseds-planner", model: "sonnet", people: [lapsed.slot] } as never).id;
    expect(count("SELECT COUNT(*) FROM held_sessions WHERE session_id = ?", chat)).toBe(0);
    setStatus(chat, "running");
    kills.length = 0;
    const demoted = await h.operator("PATCH", `/api/people/${lapsed.id}`, { instanceRole: "member" });
    expect(demoted.status, demoted.text).toBe(200);
    expect(kills).toContain(chat);
    const cookie = await world.signIn(h, lapsed);
    const asMember = { cookie, userId: lapsed.id, email: lapsed.email, sessionId: "" } as Member;
    const unknown = await h.as(asMember, "GET", `/api/member/chats/${MADE_UP}`);
    const reply = await h.as(asMember, "GET", `/api/member/chats/${chat}`);
    expect({ status: reply.status, text: reply.text }).toEqual({ status: unknown.status, text: unknown.text });
    expect((await h.as(asMember, "POST", `/api/member/chats/${chat}/message`, { message: "Hello" })).status).toBe(404);
    expect(registry.getMessages(chat)).toEqual([]);
  });
});
