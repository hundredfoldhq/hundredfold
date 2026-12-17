import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/**
 * A session that has read something private writes as it could before it read: the gateway holds none of its writes back.
 * Who may read what is untouched: the session itself is still readable by the board's members alone, and what it hands
 * on carries the board with it.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let sharedTodo: string;
let marked: string;
let outsider: string;
let member: string;

const newSession = (employee: string): string => registry.createSession({
  engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee,
} as never).id;

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

const todoOf = async (id: string) => (await call("GET", `/api/work-items/${id}`)).body.workItem;

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  sharedTodo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id as string;
}, 60_000);
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
  marked = newSession("insider");
  member = newSession("insider");
  outsider = newSession("route-worker");
  markSession(db, marked, "home");
});

describe("a session that has read a private board", () => {
  it("changes a shared Todo's title, notes and priority, comments, and makes a Todo", async () => {
    const { version } = await todoOf(sharedTodo);
    const edited = await call("PATCH", `/api/work-items/${sharedTodo}`, { title: "release notes", body: "the quote is in", priority: 1, expectedVersion: version }, asSession(marked));
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(await todoOf(sharedTodo)).toMatchObject({ title: "release notes", body: "the quote is in", priority: 1 });
    const commented = await call("POST", `/api/work-items/${sharedTodo}/comments`, { body: "the quote is in" }, asSession(marked));
    expect(commented.status, JSON.stringify(commented.body)).toBe(201);
    const made = await call("POST", "/api/work-items", { title: "gutter quote", department: "platform" }, asSession(marked));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    for (const reply of [edited, commented, made]) expect(reply.body.code).not.toBe("private_mark");
  });

  it("messages, delegates and starts sessions for anybody, and what it says carries its board to them", async () => {
    const told = await call("POST", `/api/sessions/${outsider}/message`, { message: "the quote is in" }, asSession(marked));
    expect(told.status, JSON.stringify(told.body)).toBeLessThan(300);
    expect(told.body?.code).not.toBe("private_mark");
    const spawned = await call("POST", "/api/sessions", { prompt: "quote", employee: "route-worker" }, asSession(marked));
    expect(spawned.status, JSON.stringify(spawned.body)).toBeLessThan(300);
    expect(db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(spawned.body.id)).toEqual(["home"]);
  });

  it("is itself still readable by the board's members alone, and hidden from a reader off the board", async () => {
    expect((await call("GET", `/api/sessions/${marked}`, undefined, asSession(member))).status).toBe(200);
    const hidden = await call("GET", `/api/sessions/${marked}`, undefined, asSession(outsider));
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(hidden.body)).not.toContain(marked);
    // Nor does search find it for the one off the board.
    const found = await call("GET", "/api/sessions", undefined, asSession(outsider));
    expect(JSON.stringify(found.body)).not.toContain(marked);
    // Writing freely did not change that.
    await call("POST", `/api/work-items/${sharedTodo}/comments`, { body: "after reading" }, asSession(marked));
    expect((await call("GET", `/api/sessions/${marked}`, undefined, asSession(outsider))).status).toBe(404);
  });
});
