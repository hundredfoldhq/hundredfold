import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { REFUSED_ROUTES } from "../department-scope/rules.js";
import { call, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/** FR-078: what a session carrying private content may not write, and what it still may. */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let privateTodo: string;
let openTodo: string;
let marked: string;
let parent: string;

const newSession = (employee: string, parentSessionId?: string): string => registry.createSession({
  engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee, ...(parentSessionId ? { parentSessionId } : {}),
} as never).id;

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

const createTodo = async (body: Record<string, unknown>): Promise<string> =>
  (await call("POST", "/api/work-items", body)).body.workItem.id as string;

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  privateTodo = await createTodo({ title: "roof", department: "home" });
  openTodo = await createTodo({ title: "release", department: "platform" });
}, 60_000);
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
  parent = newSession("route-worker");
  marked = newSession("insider", parent);
  markSession(db, marked, "home");
});

type Write = [string, string, () => Record<string, unknown>];

const send = ([method, url, body]: Write, from = marked) =>
  call(method, url.replace(":private", privateTodo).replace(":open", openTodo), body(), asSession(from));

const refused = async (write: Write, from?: string): Promise<boolean> => (await send(write, from)).body?.code === "private_mark";

const REFUSED: Write[] = [
  ["POST", "/api/notes", () => ({ path: "knowledge/roof.md", content: "quote" })],
  ["POST", "/api/work-items/:open/comments", () => ({ body: "the quote is in" })],
  ["PATCH", "/api/work-items/:open", () => ({ title: "quote" })],
  ["PATCH", "/api/work-items/:open/schedule", () => ({ estimateMin: 60, reason: "the quote is in" })],
  ["POST", "/api/work-items", () => ({ title: "quote", department: "platform" })],
  ["POST", "/api/work-items", () => ({ title: "quote" })],
  ["POST", "/api/work-items", () => ({ title: "quote", parentId: openTodo })],
  ["PUT", "/api/work-items/:private/parent", () => ({ parentId: openTodo })],
  ["POST", "/api/work-items/:private/relations", () => ({ dstId: openTodo, type: "blocks" })],
  ["POST", "/api/work-items/:private/department", () => ({ department: "platform" })],
  ["POST", "/api/work-items/:private/assign", () => ({ assignee: "route-worker" })],
  ["POST", "/api/sessions", () => ({ prompt: "quote", employee: "route-worker" })],
  ["POST", "/api/sessions", () => ({ prompt: "quote", employee: "insider", workItemId: openTodo })],
  ["POST", "/api/delegations", () => ({ employee: "route-worker", task: "quote" })],
  ["POST", "/api/delegations", () => ({ employee: "insider", task: "quote", workItemId: openTodo })],
  ["POST", "/api/delegations", () => ({ employee: "insider", task: "quote" })],
  ["POST", "/api/calendar/blocks", () => ({ todoId: openTodo, reason: "roofer first" })],
  ["PATCH", "/api/calendar/blocks/nothing", () => ({ reason: "roofer first" })],
  ["POST", "/api/calendar/events/primary/evt/todo", () => ({ board: "platform" })],
  ["POST", "/api/connectors/telegram/send", () => ({ text: "quote" })],
  ["POST", "/api/cron", () => ({ name: "quote", prompt: "quote" })],
  ["POST", "/api/labels", () => ({ name: "quote" })],
  ["POST", "/api/sprints", () => ({ name: "quote" })],
  ["PUT", "/api/skills/quote", () => ({ content: "quote" })],
  ["POST", "/api/a-route-nobody-classified", () => ({})],
];

const ALLOWED: Write[] = [
  ["POST", "/api/work-items/:private/comments", () => ({ body: "the quote is in" })],
  ["PATCH", "/api/work-items/:private", () => ({ title: "roof quote" })],
  ["PATCH", "/api/work-items/:open/schedule", () => ({ estimateMin: 60 })],
  ["PATCH", "/api/work-items/:private/schedule", () => ({ estimateMin: 60, reason: "the quote is in" })],
  ["POST", "/api/work-items", () => ({ title: "gutter", department: "home" })],
  ["POST", "/api/work-items", () => ({ title: "gutter", parentId: privateTodo })],
  ["POST", "/api/sessions", () => ({ prompt: "quote", employee: "insider", workItemId: privateTodo })],
  ["POST", "/api/delegations", () => ({ employee: "insider", task: "quote", workItemId: privateTodo })],
  // The calendar's own words are kept as private words (plan call C56), not refused.
  ["POST", "/api/calendar/busy", () => ({ owner: "@operator", title: "roofer", reason: "the quote is in" })],
  ["POST", "/api/calendar/time-off", () => ({ owner: "@operator", from: "2027-02-01", to: "2027-02-02", reason: "roofer" })],
  ["PUT", "/api/calendar/overrides/2027-02-03", () => ({ owner: "@operator", kind: "off", reason: "roofer" })],
  ["POST", "/api/calendar/replan-from-now", () => ({ owner: "@operator", reason: "roofer first" })],
  ["POST", "/api/calendar/blocks", () => ({ todoId: privateTodo, reason: "roofer first" })],
  ["POST", "/api/calendar/blocks", () => ({ todoId: openTodo })],
  ["POST", "/api/calendar/events/primary/evt/todo", () => ({ board: "home" })],
  ["POST", "/api/calendar/events/primary/evt/todo", () => ({})],
  ["POST", "/api/heartbeats", () => ({})],
  ["POST", "/api/compactions", () => ({})],
];

const label = ([method, url, body]: Write) => `${method} ${url} ${body.toString().replace(/^\(\) => /, "")}`;

describe("a session carrying private content", () => {
  it.each(REFUSED.map((write) => [label(write), write] as const))("may not %s", async (_name, write) => {
    const reply = await send(write);
    expect(reply.status, JSON.stringify(reply.body)).toBe(403);
    expect(reply.body.code).toBe("private_mark");
    expect(reply.body.error).toContain("private board (home)");
  });

  it.each(ALLOWED.map((write) => [label(write), write] as const))("may %s", async (_name, write) => {
    expect(await refused(write)).toBe(false);
  });

  it("messages itself, its requester and members, and nobody else", async () => {
    const [member, outsider] = [newSession("insider"), newSession("route-worker")];
    const to = (id: string): Write => ["POST", `/api/sessions/${id}/message`, () => ({ message: "the quote is in" })];
    for (const id of [marked, parent, member]) expect(await refused(to(id)), id).toBe(false);
    expect(await refused(to(outsider))).toBe(true);
  });

  it("is not refused a request that writes nothing", async () => {
    for (const method of ["HEAD", "OPTIONS"]) {
      const reply = await call(method, `/api/work-items/${openTodo}`, undefined, asSession(marked));
      expect(reply.body?.code, method).not.toBe("private_mark");
    }
  });

  // The board a Todo lands on is its parent's, the company board included, whatever department the body names.
  it("may not file a Todo under a company-board one by naming the private board beside it", async () => {
    const company = await createTodo({ title: "company work" });
    expect(await refused(["POST", "/api/work-items", () => ({ title: "quote", parentId: company, department: "home" })])).toBe(true);
  });

  // The block is on the Todo stored for it: a Todo named in the body does not change that.
  it("may not write a reason on an open Todo's block by naming a private Todo beside it", async () => {
    const at = "2027-01-04T09:00:00.000Z";
    db.prepare(`INSERT OR IGNORE INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, reason, created_at, updated_at)
      VALUES ('blk_open', ?, '@operator', ?, '2027-01-04T10:00:00.000Z', 'person', '', ?, ?)`).run(openTodo, at, at, at);
    for (const method of ["DELETE", "PATCH"]) {
      expect(await refused([method, "/api/calendar/blocks/blk_open", () => ({ todoId: privateTodo, reason: "roofer first" })]), method).toBe(true);
    }
  });

  it("may reply to whoever sent what it is answering, and to nobody else off the board", async () => {
    const [asker, other] = [newSession("route-worker"), newSession("route-worker")];
    db.prepare("UPDATE sessions SET attempt_token = 'turn-1', transport_meta = ? WHERE id = ?")
      .run(JSON.stringify({ turnRequester: { attempt: "turn-1", sessionId: asker } }), marked);
    const say = (to: string) => refused(["POST", `/api/sessions/${to}/message`, () => ({ message: "done" })]);
    expect([await say(asker), await say(other)]).toEqual([false, true]);
  });

  it("records each refusal where the session and the operator can read it", async () => {
    await send(REFUSED[0]);
    const notices = registry.getMessages(marked).filter((message) => message.role === "notification");
    expect(notices.map((message) => message.content).join()).toContain("Refused: POST /api/notes");
  });

  it("writes to another private board only while all of its readers are members", async () => {
    makePrivate(db, "vault");
    grantEmployee(db, "vault", "insider");
    const write: Write = ["POST", "/api/work-items", () => ({ title: "deed", department: "vault" })];
    expect(await refused(write)).toBe(false);
    grantEmployee(db, "vault", "route-worker");
    expect(await refused(write)).toBe(true);
  });
});

describe("a session carrying nothing private", () => {
  it("is refused none of it", async () => {
    const plain = newSession("insider");
    for (const write of REFUSED) expect(await refused(write, plain), label(write)).toBe(false);
  });

  it("nor is any session once no board is private", async () => {
    clearPrivacy(db);
    markSession(db, marked, "home");
    for (const write of REFUSED) expect(await refused(write), label(write)).toBe(false);
  });
});

describe("the write classification", () => {
  it("names every route the department-scope table refuses", async () => {
    const { WRITES_BY_REFUSED_ROUTE } = await import("../private-mark-rules.js");
    expect(Object.keys(WRITES_BY_REFUSED_ROUTE).sort()).toEqual(Object.keys(REFUSED_ROUTES).sort());
  });
});
