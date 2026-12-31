import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry, type WorkItems } from "./todo-route-harness.js";
import type { Reader } from "../../calendar/privacy/readable.js";

/** FR-078: a session handed words is marked before the first frame of them, in the write that stores them. */

const employee = (name: string, department: string, extra = ""): void => fs.writeFileSync(path.join(home, "org", `${name}.yaml`),
  `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: ${extra ? "employee" : "manager"}\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n${extra}`);
employee("insider", "platform", "reportsTo: platform-lead\n");
employee("platform-lead", "platform");
employee("ops-lead", "ops");
employee("ops-worker", "ops", "reportsTo: ops-lead\n");
employee("mine-agent", "mine", "\n");

const WORDS = "the roof quote is 4200";

let registry: Registry;
let workItems: WorkItems;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let feed: typeof import("../../calendar/privacy/feed.js");
let access: typeof import("../../calendar/privacy/session-access.js");
let readable: typeof import("../../calendar/privacy/readable.js");

/** An owner on the private board, and a second one who is not: each has the app open. */
const MEMBER: Reader = { kind: "person", slots: ["@operator"], owner: true };
const OUTSIDER: Reader = { kind: "person", slots: ["user:second-owner"], owner: true };
let memberFrames: string[] = [];
let outsiderFrames: string[] = [];

const newSession = (name = "insider"): string =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: name, people: ["@operator"] } as never).id;
const marked = (name?: string): string => {
  const id = newSession(name);
  markSession(db, id, "home");
  return id;
};
const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const marksOf = (sessionId: string): string[] =>
  db.prepare("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY 1").pluck().all(sessionId) as string[];
const openTodo = (assignee = "insider", department = "platform"): string =>
  workItems.createWorkItem({ title: "release", department, assignee, source: "human" } as never).id;
const count = (sql: string, ...params: unknown[]): number => db.prepare(sql).pluck().get(...params) as number;

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  feed = await import("../../calendar/privacy/feed.js");
  access = await import("../../calendar/privacy/session-access.js");
  readable = await import("../../calendar/privacy/readable.js");
  Object.assign(context, {
    emit: (event: string, payload: unknown) => {
      const send = feed.operatorMessages(() => db, event, payload);
      const [toMember, toOutsider] = [send(() => MEMBER), send(() => OUTSIDER)];
      if (toMember) memberFrames.push(toMember);
      if (toOutsider) outsiderFrames.push(toOutsider);
    },
  });
  // What accepting a delivery asks of the queue, which the harness's queue does not have.
  Object.assign(context.sessionManager.getQueue(), { releaseCallbackDrain: () => {}, holdForCallbackDrain: () => {}, hasInFlightItem: () => false });
  // The gateway's own delivery is a request to itself: it is answered here, never by whatever else listens on this host.
  vi.stubGlobal("fetch", async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    const reply = await call(init.method, new URL(url).pathname, JSON.parse(init.body), init.headers);
    return { ok: reply.status < 300, status: reply.status };
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await stopRouteHarness();
});

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
  memberFrames = [];
  outsiderFrames = [];
});

/** The second owner got no frame of `target` and none with the words, and cannot open it; the member can. */
function closedToTheOutsider(target: string): void {
  expect(outsiderFrames.filter((frame) => frame.includes(WORDS) || JSON.parse(frame).payload?.sessionId === target)).toEqual([]);
  const session = registry.getSession(target)!;
  expect(access.canReadSession(new readable.Visibility(db, OUTSIDER), session)).toBe(false);
  expect(access.canReadSession(new readable.Visibility(db, MEMBER), session)).toBe(true);
  expect(marksOf(target)).toEqual(["home"]);
}

/** The control: the words did go out live, to the owner who may read them. */
const sentToTheMember = (): void => expect(memberFrames.some((frame) => frame.includes(WORDS))).toBe(true);

const withNoMarks = (): void => void db.exec("CREATE TRIGGER test_no_marks BEFORE INSERT ON session_private_marks BEGIN SELECT RAISE(ABORT, 'no marks'); END");

async function push(target: string, from: string, shape: "multipart" | "json"): Promise<{ status: number }> {
  if (shape === "json") {
    return call("POST", `/api/sessions/${target}/attachments`, { content: Buffer.from(WORDS).toString("base64"), filename: "note.txt", text: WORDS }, asSession(from));
  }
  const part = (disposition: string, value: string): string => `--edge\r\nContent-Disposition: form-data; ${disposition}\r\n\r\n${value}\r\n`;
  const body = `${part('name="text"', WORDS)}${part('name="file"; filename="note.txt"', "quote")}--edge--\r\n`;
  const request = Object.assign(Readable.from([Buffer.from(body)]), {
    method: "POST", url: `/api/sessions/${target}/attachments`,
    headers: { host: "localhost", authorization: "Bearer test-token", "content-type": "multipart/form-data; boundary=edge", ...asSession(from) },
  });
  let status = 200;
  const res = { writeHead(next: number) { status = next; return this; }, setHeader() { return this; }, end() {} } as unknown as ServerResponse;
  const api = await import("../api.js");
  await api.handleApiRequest(request as never, res, context);
  return { status };
}

describe("the session handed words is marked before they are shown", () => {
  it("a message", async () => {
    const [from, to] = [marked(), newSession()];
    expect((await call("POST", `/api/sessions/${to}/message`, { message: WORDS }, asSession(from))).status).toBe(200);
    sentToTheMember();
    closedToTheOutsider(to);
  });

  it("a spawn", async () => {
    const reply = await call("POST", "/api/sessions", { prompt: WORDS, employee: "route-worker" }, asSession(marked()));
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    expect(memberFrames.some((frame) => JSON.parse(frame).payload?.sessionId === reply.body.id)).toBe(true);
    closedToTheOutsider(reply.body.id);
  });

  it("a delegation that starts a session", async () => {
    const reply = await call("POST", "/api/delegations", { workItemId: openTodo(), employee: "route-worker", task: WORDS }, asSession(marked()));
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    expect(memberFrames.some((frame) => JSON.parse(frame).payload?.sessionId === reply.body.sessionId)).toBe(true);
    closedToTheOutsider(reply.body.sessionId);
  });

  it("a delegation that lands in the delegate's live session: nothing without the mark, and closed as the brief goes out", async () => {
    const [from, todo] = [marked("ops-lead"), openTodo("ops-lead", "ops")];
    const first = await call("POST", "/api/delegations", { workItemId: todo, employee: "ops-worker", task: "start" });
    const target = first.body.sessionId as string;
    const land = (): ReturnType<typeof call> => call("POST", "/api/delegations", { workItemId: todo, employee: "ops-worker", task: WORDS }, asSession(from));
    const stored = (): number => count("SELECT COUNT(*) FROM callback_deliveries WHERE payload LIKE ?", `%${WORDS}%`)
      + count("SELECT COUNT(*) FROM messages WHERE content LIKE ?", `%${WORDS}%`);
    const before = stored();
    withNoMarks();
    try {
      expect((await land()).status).toBe(500);
    } finally {
      db.exec("DROP TRIGGER test_no_marks");
    }
    expect(stored()).toBe(before);
    memberFrames = [];
    outsiderFrames = [];
    const landed = await land();
    expect(landed.body, JSON.stringify(landed.body)).toMatchObject({ reused: true, sessionId: target });
    await vi.waitFor(() => expect(memberFrames.some((frame) => frame.includes(WORDS) && JSON.parse(frame).payload?.sessionId === target)).toBe(true));
    closedToTheOutsider(target);
  });

  it.each(["multipart", "json"] as const)("a file pushed into it, %s", async (shape) => {
    const [from, to] = [marked(), newSession()];
    expect((await push(to, from, shape)).status).toBe(201);
    sentToTheMember();
    closedToTheOutsider(to);
  });

  it("a message set to go later, and an edit of one", async () => {
    const [from, to, edited] = [marked(), newSession(), newSession()];
    const sendAt = new Date(Date.now() + 3_600_000).toISOString();
    expect((await call("POST", `/api/sessions/${to}/scheduled-messages`, { message: WORDS, sendAt }, asSession(from))).status).toBe(201);
    closedToTheOutsider(to);
    const unmarked = newSession();
    const waiting = await call("POST", `/api/sessions/${edited}/scheduled-messages`, { message: "later", sendAt }, asSession(unmarked));
    markSession(db, unmarked, "home");
    // Told of the message while its writer had read nothing private: what counts from here is the edit.
    memberFrames = [];
    outsiderFrames = [];
    expect((await call("PATCH", `/api/scheduled-messages/${waiting.body.scheduledMessage.id}`, { message: WORDS }, asSession(unmarked))).status).toBe(200);
    closedToTheOutsider(edited);
  });

  it("the delegate of a private Todo keeps its board when the answer is where the delegator first had it", async () => {
    const reply = await call("POST", "/api/delegations", { workItemId: openTodo("insider", "home"), employee: "insider", task: "start" }, asSession(newSession()));
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    expect(marksOf(reply.body.sessionId)).toEqual(["home"]);
  });

  it("the manager told of a delegation, and another session named to have its card", async () => {
    const [from, parent, manager] = [marked(), newSession(), newSession("ops-lead")];
    registry.updateSession(manager, { status: "running" });
    const reply = await call("POST", "/api/delegations",
      { workItemId: openTodo(), employee: "ops-worker", task: WORDS, parentSessionId: parent }, asSession(from));
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    expect(memberFrames.some((frame) => JSON.parse(frame).payload?.sessionId === parent)).toBe(true);
    expect([marksOf(parent), marksOf(manager)]).toEqual([["home"], ["home"]]);
    expect(outsiderFrames.filter((frame) => frame.includes(WORDS))).toEqual([]);
  });
});

describe("a session is handed nothing by one that may not message it, and is not marked", () => {
  /** A chat on another private board, one of that board's own, and a sender whose marks are not that board's. */
  function elsewhere() {
    makePrivate(db, "vault");
    grantEmployee(db, "vault", "ops-worker");
    grantEmployee(db, "vault", "ops-lead");
    const [from, chat, colleague] = [marked(), newSession("ops-lead"), newSession("ops-worker")];
    markSession(db, chat, "vault");
    const stillRead = (): boolean => access.canReadSession(new readable.Visibility(db, { kind: "session", sessionId: colleague, employee: "ops-worker" }), registry.getSession(chat)!);
    expect(stillRead()).toBe(true);
    const untouched = (): void => {
      expect(marksOf(chat)).toEqual(["vault"]);
      expect(stillRead()).toBe(true);
      expect(registry.getMessages(chat)).toEqual([]);
    };
    return { from, chat, untouched };
  }

  it("a message, and a pushed file", async () => {
    const { from, chat, untouched } = elsewhere();
    expect((await call("POST", `/api/sessions/${chat}/message`, { message: WORDS }, asSession(from))).status).toBe(404);
    expect((await push(chat, from, "json")).status).toBe(404);
    expect((await push(chat, from, "multipart")).status).toBe(404);
    untouched();
  });

  it("a spawn and a delegation that name it as parent: the sender stays the parent", async () => {
    const { from, chat, untouched } = elsewhere();
    const spawned = await call("POST", "/api/sessions", { prompt: WORDS, employee: "route-worker", parentSessionId: chat }, asSession(from));
    expect(registry.getSession(spawned.body.id)!.parentSessionId).toBe(from);
    const delegated = await call("POST", "/api/delegations", { workItemId: openTodo(), employee: "route-worker", task: WORDS, parentSessionId: chat }, asSession(from));
    expect(registry.getSession(delegated.body.sessionId)!.parentSessionId).toBe(from);
    untouched();
  });

  it("the delegate's manager, whose live chat it may not message: the Todo is told instead", async () => {
    const { from, chat, untouched } = elsewhere();
    registry.updateSession(chat, { status: "running" });
    const todo = openTodo();
    expect((await call("POST", "/api/delegations", { workItemId: todo, employee: "ops-worker", task: WORDS }, asSession(from))).status).toBe(201);
    untouched();
    expect(count("SELECT COUNT(*) FROM work_item_events WHERE work_item_id = ? AND detail LIKE '%managerVisibility%'", todo)).toBe(1);
  });
});

describe("what is not handed anything is not marked", () => {
  it("a refused request leaves no mark", async () => {
    const [from, to] = [marked(), newSession()];
    const refused: Array<[string, string, unknown]> = [
      ["POST", `/api/sessions/${to}/message`, { message: "" }],
      ["POST", `/api/sessions/${to}/attachments`, { text: WORDS }],
      ["POST", `/api/sessions/${to}/attachments`, { content: "aGk=", text: WORDS }],
      ["POST", `/api/sessions/${to}/scheduled-messages`, { message: WORDS, sendAt: "yesterday" }],
      ["POST", "/api/sessions", { prompt: WORDS, employee: "nobody-by-that-name" }],
      ["POST", "/api/delegations", { employee: "route-worker" }],
    ];
    const sessions = count("SELECT COUNT(*) FROM sessions");
    for (const [method, url, body] of refused) {
      expect((await call(method, url, body, asSession(from))).status, `${method} ${url}`).toBeGreaterThanOrEqual(400);
    }
    expect(marksOf(to)).toEqual([]);
    expect(count("SELECT COUNT(*) FROM sessions")).toBe(sessions);
  });

  it("nothing is handed over when the mark cannot be written", async () => {
    const [from, to, todo] = [marked(), newSession(), openTodo()];
    const sendAt = new Date(Date.now() + 3_600_000).toISOString();
    const rows = (): number[] => [
      count("SELECT COUNT(*) FROM sessions"),
      count("SELECT COUNT(*) FROM messages WHERE content LIKE ?", `%${WORDS}%`),
      count("SELECT COUNT(*) FROM queue_items WHERE prompt LIKE ?", `%${WORDS}%`),
      count("SELECT COUNT(*) FROM scheduled_messages WHERE message LIKE ?", `%${WORDS}%`),
      count("SELECT COUNT(*) FROM files"),
      count("SELECT COUNT(*) FROM callback_deliveries WHERE payload LIKE ?", `%${WORDS}%`),
    ];
    const before = rows();
    withNoMarks();
    try {
      const attempts: Array<() => Promise<{ status: number }>> = [
        () => call("POST", `/api/sessions/${to}/message`, { message: WORDS }, asSession(from)),
        () => call("POST", "/api/sessions", { prompt: WORDS, employee: "route-worker" }, asSession(from)),
        () => call("POST", "/api/delegations", { workItemId: todo, employee: "route-worker", task: WORDS }, asSession(from)),
        () => push(to, from, "json"),
        () => push(to, from, "multipart"),
        () => call("POST", `/api/sessions/${to}/scheduled-messages`, { message: WORDS, sendAt }, asSession(from)),
      ];
      for (const [index, attempt] of attempts.entries()) expect((await attempt()).status, `attempt ${index}`).toBeGreaterThanOrEqual(500);
    } finally {
      db.exec("DROP TRIGGER test_no_marks");
    }
    expect(rows()).toEqual(before);
    expect(outsiderFrames.filter((frame) => frame.includes(WORDS))).toEqual([]);
    expect(memberFrames.filter((frame) => frame.includes(WORDS))).toEqual([]);
  });

  it("an edit that changes only when a message goes", async () => {
    const [sender, to] = [newSession(), newSession()];
    const sendAt = new Date(Date.now() + 3_600_000).toISOString();
    const waiting = await call("POST", `/api/sessions/${to}/scheduled-messages`, { message: "later", sendAt }, asSession(sender));
    markSession(db, sender, "home");
    const later = new Date(Date.now() + 7_200_000).toISOString();
    expect((await call("PATCH", `/api/scheduled-messages/${waiting.body.scheduledMessage.id}`, { sendAt: later }, asSession(sender))).status).toBe(200);
    expect(marksOf(to)).toEqual([]);
  });

  it("a person's own agent whose only mark is its own board", async () => {
    makePrivate(db, "mine", { personalOwner: "@operator" });
    db.prepare("INSERT OR REPLACE INTO personal_employees (employee, department, person, fingerprint, created_at) VALUES ('mine-agent', 'mine', '@operator', 'f', ?)")
      .run(new Date().toISOString());
    const [from, filed, later] = [newSession("mine-agent"), newSession(), newSession()];
    expect(marksOf(from)).toEqual(["mine"]);
    expect((await push(filed, from, "json")).status).toBe(201);
    const sendAt = new Date(Date.now() + 3_600_000).toISOString();
    expect((await call("POST", `/api/sessions/${later}/scheduled-messages`, { message: WORDS, sendAt }, asSession(from))).status).toBe(201);
    expect([filed, later].map(marksOf)).toEqual([[], []]);
  });

  it("a session pushing a file into its own chat, whose marks are not renewed by it", async () => {
    const from = marked();
    const lastAt = (): unknown => db.prepare("SELECT last_at FROM session_private_marks WHERE session_id = ?").pluck().get(from);
    const before = lastAt();
    expect((await push(from, from, "json")).status).toBe(201);
    expect(lastAt()).toBe(before);
  });
});
