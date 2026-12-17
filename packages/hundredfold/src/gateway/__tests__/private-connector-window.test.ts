import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/**
 * C34: a remote connector anchor is one row for every conversation a person has through the connector, so its marks are
 * handed on to the sessions it messages for a window after the last private read, and no longer. It has no write held back at
 * any time: a mark limits no write. Who reads the anchor never lapses.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

const START = Date.parse("2027-01-04T09:00:00.000Z");
const MINUTE = 60_000;

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let principal: typeof import("../remote-mcp/principal.js");
let privateTodo: string;
let openTodo: string;
let anchor: string;

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

const createTodo = async (body: Record<string, unknown>): Promise<string> =>
  (await call("POST", "/api/work-items", body)).body.workItem.id as string;

const at = (minutes: number): void => { vi.setSystemTime(START + minutes * MINUTE); };
const get = async (url: string, from = anchor) => (await call("GET", url, undefined, asSession(from))).status;
const readPrivate = async (from = anchor) => expect(await get(`/api/work-items/${privateTodo}`, from)).toBe(200);
const write = (from = anchor) => call("POST", `/api/work-items/${openTodo}/comments`, { body: "the quote is in" }, asSession(from));
const refused = async (from = anchor): Promise<boolean> => (await write(from)).body?.code === "private_mark";
const handsOn = async (target: string): Promise<string[]> => {
  await call("POST", `/api/sessions/${target}/message`, { message: "the release is out" }, asSession(anchor));
  return db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(target) as string[];
};

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  principal = await import("../remote-mcp/principal.js");
  privateTodo = await createTodo({ title: "roof", department: "home" });
  openTodo = await createTodo({ title: "release", department: "platform" });
}, 60_000);
afterAll(stopRouteHarness);

let people = 0;
beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  anchor = principal.ensureRemoteMcpAnchor(`person${++people}@example.com`, "codex").id;
});
afterEach(() => { vi.useRealTimers(); });

describe("a connector anchor that has read a private board", () => {
  it("may write within the window as at any other time", async () => {
    await readPrivate();
    at(59);
    const reply = await write();
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    expect(reply.body.code).not.toBe("private_mark");
  });

  it("may write once the window has passed, whatever else it read meanwhile", async () => {
    await readPrivate();
    at(30);
    expect(await get(`/api/work-items/${openTodo}`)).toBe(200);
    expect(await get("/api/sessions")).toBe(200);
    expect(await get(`/api/sessions/${anchor}/children`)).toBe(200);
    const found = await call("GET", "/api/search/sessions?text=connector", undefined, asSession(anchor));
    expect(JSON.stringify(found.body)).toContain(anchor);
    at(61);
    expect((await write()).status).toBe(201);
  });

  it("hands its mark on within the window, and starts the window again with each private read", async () => {
    const target = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:window", employee: "route-worker" } as never).id;
    await readPrivate();
    at(40);
    await readPrivate();
    at(99);
    expect(await handsOn(target)).toEqual(["home"]);
    const later = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:window-later", employee: "route-worker" } as never).id;
    at(101);
    expect(await handsOn(later)).toEqual([]);
    expect(await refused()).toBe(false);
  });

  it("starts it again by reading itself, where results delivered to it are read back", async () => {
    const target = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:self", employee: "route-worker" } as never).id;
    await readPrivate();
    at(61);
    expect(await get(`/api/sessions/${anchor}`)).toBe(200);
    expect(await handsOn(target)).toEqual(["home"]);
  });

  it("stays closed to those off the board after the window", async () => {
    await readPrivate();
    at(24 * 60);
    const outsider = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:outsider", employee: "route-worker" } as never).id;
    expect(await get(`/api/sessions/${anchor}`, outsider)).toBe(404);
  });

  it("hands no mark, once it may write again, to a session it messages", async () => {
    const outsider = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:told", employee: "route-worker" } as never).id;
    await readPrivate();
    at(61);
    const reply = await call("POST", `/api/sessions/${outsider}/message`, { message: "the release is out" }, asSession(anchor));
    expect(reply.body?.code).not.toBe("private_mark");
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    expect(db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").all(outsider)).toEqual([]);
  });

  it("marks the session a message is scheduled for as it is written, since it may go out after the window", async () => {
    const target = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:later", employee: "route-worker" } as never).id;
    await readPrivate();
    at(10);
    const marks = () => db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(target);
    const made = await call("POST", `/api/sessions/${target}/scheduled-messages`,
      { message: "the roof quote is in", sendAt: new Date(START + 120 * MINUTE).toISOString() }, asSession(anchor));
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    expect(marks()).toEqual(["home"]);
    // Edited once the window has passed: the words are written now, with nothing read since.
    const later = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:later-edit", employee: "route-worker" } as never).id;
    at(5);
    await readPrivate();
    const second = await call("POST", `/api/sessions/${later}/scheduled-messages`,
      { message: "ok", sendAt: new Date(START + 300 * MINUTE).toISOString() }, asSession(anchor));
    expect(second.status, JSON.stringify(second.body)).toBeLessThan(300);
    at(100);
    const edit = await call("PATCH", `/api/scheduled-messages/${second.body.scheduledMessage?.id ?? second.body.id}`,
      { message: "ok, and the quote is 4200" }, asSession(anchor));
    expect(edit.status, JSON.stringify(edit.body)).toBeLessThan(300);
    expect(db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(later)).toEqual(["home"]);
  });
});

describe("any other session", () => {
  const ordinary = (ref: string) => {
    grantEmployee(db, "home", "insider");
    return registry.createSession({ engine: "codex", source: "web", sourceRef: ref, employee: "insider" } as never).id;
  };

  it("writes long after its last private read, as it did before it, and keeps its marks for good", async () => {
    const session = ordinary("web:ordinary");
    await readPrivate(session);
    at(24 * 60);
    expect((await write(session)).status).toBe(201);
    expect(db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(session)).toEqual(["home"]);
  });
});
