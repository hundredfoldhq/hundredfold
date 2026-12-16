import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry, type WorkItems } from "./todo-route-harness.js";

/** FR-078: a session handed private content is marked with its board, for good. */

// Copying a session forks the engine's transcript, which no test session has.
vi.mock("../../sessions/fork.js", () => ({ forkEngineSession: vi.fn(async () => ({ engineSessionId: "forked-thread" })) }));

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

  it("the title of one a sign-out stopped, as the Engines page lists it to a member", async () => {
    const [stopped, member, other] = [newSession("insider"), newSession("insider"), newSession("route-worker")];
    markSession(db, stopped, "home");
    db.prepare("UPDATE sessions SET title = 'The roof quote', attempt_token = 'a1', attempt_outcome = 'failed' WHERE id = ?").run(stopped);
    db.prepare("INSERT INTO login_stops (session_id, login_key, attempt_token, prompt, attachments, operator_turn, stopped_at) VALUES (?, 'codex', 'a1', 'go on', '[]', 0, ?)")
      .run(stopped, new Date().toISOString());
    const sessions = context.sessionManager;
    Object.assign(context, { sessionManager: { ...sessions, getQueue: () => ({ isPaused: () => false }) } });
    try {
      const [told, untold] = [await call("GET", "/api/engine-limits", undefined, asSession(member)), await call("GET", "/api/engine-limits", undefined, asSession(other))];
      expect(JSON.stringify(told.body)).toContain("The roof quote");
      expect(marksOf(member)).toEqual(["home"]);
      expect(JSON.stringify(untold.body)).toContain("stoppedHidden");
      expect(JSON.stringify(untold.body)).not.toContain("The roof quote");
      expect(marksOf(other)).toEqual([]);
    } finally {
      Object.assign(context, { sessionManager: sessions });
      db.prepare("DELETE FROM login_stops WHERE session_id = ?").run(stopped);
    }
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
      for (const url of [`/api/work-items/${todoId}`, "/api/work-items?department=home"]) {
        const reply = await call("GET", url, undefined, asSession(session)).catch((error: Error) => ({ status: 500, body: { error: error.message } }));
        expect(JSON.stringify(reply.body), url).not.toContain("roof");
        expect(reply.body.error, url).toBeTruthy();
      }
    } finally {
      db.exec("DROP TRIGGER no_marks");
    }
  });

  it("onto the copy of a session", async () => {
    const source = newSession("insider");
    markSession(db, source, "home");
    db.prepare("UPDATE sessions SET engine_session_id = 'thread-1' WHERE id = ?").run(source);
    const copy = await call("POST", `/api/sessions/${source}/duplicate`, {});
    expect(copy.status, JSON.stringify(copy.body)).toBeLessThan(300);
    expect(marksOf(copy.body.id)).toEqual(["home"]);
  });

  it("no delivery it cannot mark: the claim and the mark are one write", () => {
    const target = newSession("route-worker");
    const rows = () => db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?").pluck().get(target);
    db.exec("CREATE TRIGGER no_marks BEFORE INSERT ON session_private_marks BEGIN SELECT RAISE(ABORT, 'no marks'); END");
    try {
      expect(() => registry.claimSessionDelivery({
        targetSessionId: target, sourceKind: "work-item", sourceId: todoId, sourceAttempt: "1", sourceOutcome: "completed",
        deliveryKind: "parent-completion", sourceVersion: 1, payload: { message: "done", displayMessage: "done" },
      } as never)).toThrow("no marks");
    } finally {
      db.exec("DROP TRIGGER no_marks");
    }
    expect(rows()).toBe(0);
  });

  /** What the recorder does with a reply to `path`, by a member's session. */
  async function receive(path: string) {
    const { recordReceived } = await import("../private-mark-recorder.js");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const session = newSession("insider");
    const res = { statusCode: 200, writeHead: () => res, end: (_body?: unknown) => res, getHeader: () => undefined };
    const url = new URL(path, "http://gateway.test");
    recordReceived(res as never, { method: "GET", pathname: url.pathname, url }, { kind: "session", callerId: session } as never,
      () => new Visibility(db, { kind: "session", sessionId: session, employee: "insider" }));
    return { session, res };
  }

  it("a file as its reply starts, before any byte of it is streamed", async () => {
    const { session, res } = await receive(`/api/work-items/${todoId}/attachments/att_1`);
    res.writeHead();
    expect(marksOf(session)).toEqual([]);
    (res.writeHead as (status: number) => unknown)(200);
    expect(marksOf(session)).toEqual(["home"]);
  });

  it("nothing for a session id in a reply that holds nothing of the session", async () => {
    const source = newSession("insider");
    markSession(db, source, "home");
    const body = JSON.stringify([{ lastRun: { sessionId: source } }]);
    for (const [path, expected] of [["/api/cron", []], ["/api/sessions", ["home"]]] as const) {
      const { session, res } = await receive(path);
      (res as { getHeader: () => string | undefined }).getHeader = () => "application/json";
      res.end(body);
      expect(marksOf(session), path).toEqual(expected);
    }
  });

  it("nothing while no board is private", async () => {
    clearPrivacy(db);
    const session = newSession("route-worker");
    await call("GET", `/api/work-items/${todoId}`, undefined, asSession(session));
    expect(db.prepare("SELECT COUNT(*) FROM session_private_marks").pluck().get()).toBe(0);
  });
});
