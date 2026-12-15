import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, home, startRouteHarness, stopRouteHarness, type Registry, type WorkItems } from "./todo-route-harness.js";

/** FR-078: a session handed private content is marked with its board, for good. */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Registry;
let workItems: WorkItems;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let todoId: string;
let openId: string;

const newSession = (employee: string): string =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never).id;

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

const marksOf = (sessionId: string): string[] =>
  db.prepare("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY 1").pluck().all(sessionId) as string[];

const linkTo = (sessionId: string, todo: string | null): void =>
  void db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo, sessionId);

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  todoId = (await call("POST", "/api/work-items", { title: "roof", department: "home" })).body.workItem.id;
  openId = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id;
});
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
});

describe("what a session is handed is recorded against it", () => {
  it("a private Todo read by a member, and nothing for one read by nobody on the board", async () => {
    const [member, other] = [newSession("insider"), newSession("route-worker")];
    expect((await call("GET", `/api/work-items/${todoId}`, undefined, asSession(member))).status).toBe(200);
    expect((await call("GET", `/api/work-items/${todoId}`, undefined, asSession(other))).status).toBe(404);
    await call("GET", `/api/work-items/${openId}`, undefined, asSession(member));
    expect(marksOf(member)).toEqual(["home"]);
    expect(marksOf(other)).toEqual([]);
  });

  it("a list or a search that returns one", async () => {
    const [named, unnamed] = [newSession("insider"), newSession("insider")];
    await call("GET", "/api/work-items?department=home", undefined, asSession(named));
    await call("GET", "/api/work-items", undefined, asSession(unnamed));
    expect(marksOf(named)).toEqual(["home"]);
    expect(marksOf(unnamed)).toEqual([]);
  });

  it("another session's private content, read from its transcript", async () => {
    const [source, reader] = [newSession("insider"), newSession("insider")];
    markSession(db, source, "home");
    await call("GET", `/api/sessions/${source}/messages`, undefined, asSession(reader));
    expect(marksOf(reader)).toEqual(["home"]);
  });

  it("what its own linked Todo gave it, kept when the link goes", async () => {
    const session = newSession("insider");
    linkTo(session, todoId);
    workItems.linkSession(openId, session, "operator", "worker" as never);
    expect(marksOf(session)).toEqual(["home"]);
  });

  it("a reply pushed to a parent, and a Todo delivered into a session", () => {
    const [child, parent, told] = [newSession("insider"), newSession("route-worker"), newSession("route-worker")];
    markSession(db, child, "home");
    const deliver = (targetSessionId: string, sourceKind: "session" | "work-item", sourceId: string) => registry.claimSessionDelivery({
      targetSessionId, sourceKind, sourceId, sourceAttempt: "1", sourceOutcome: "completed", deliveryKind: "parent-completion",
      sourceVersion: 1, payload: { message: "done", displayMessage: "done" },
    } as never);
    deliver(parent, "session", child);
    deliver(told, "work-item", todoId);
    expect(marksOf(parent)).toEqual(["home"]);
    expect(marksOf(told)).toEqual(["home"]);
  });

  it("what a marked session sends on, to the session it messages", async () => {
    const [sender, target] = [newSession("insider"), newSession("insider")];
    markSession(db, sender, "home");
    const sent = await call("POST", `/api/sessions/${target}/message`, { message: "the quote is in" }, asSession(sender));
    expect(sent.status).toBeLessThan(300);
    expect(marksOf(target)).toEqual(["home"]);
  });

  it("content it could not be recorded against is not handed out", async () => {
    const session = newSession("insider");
    db.exec("CREATE TRIGGER no_marks BEFORE INSERT ON session_private_marks BEGIN SELECT RAISE(ABORT, 'no marks'); END");
    try {
      const reply = await call("GET", `/api/work-items/${todoId}`, undefined, asSession(session));
      expect(JSON.stringify(reply.body)).not.toContain("roof");
      expect(reply.body.error).toBe("The private-board record could not be written");
    } finally {
      db.exec("DROP TRIGGER no_marks");
    }
  });

  it("nothing while no board is private", async () => {
    clearPrivacy(db);
    const session = newSession("route-worker");
    await call("GET", `/api/work-items/${todoId}`, undefined, asSession(session));
    expect(db.prepare("SELECT COUNT(*) FROM session_private_marks").pluck().get()).toBe(0);
  });
});
