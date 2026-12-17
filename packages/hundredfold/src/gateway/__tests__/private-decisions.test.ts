import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import type { Reader } from "../../calendar/privacy/readable.js";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry, type WorkItems } from "./todo-route-harness.js";

/**
 * Decisions under private boards (FR-073, FR-078): a question, its options and its answer are read with the Todo it is
 * asked on, or with the chat it is asked in. The board here is a member's, and the operator is not on it.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

const NOBODYS = "dec_000000000000";
const OPTIONS = [{ label: "Accept the offer" }, { label: "Ask for more" }];
const OPERATOR: Reader = { kind: "person", slots: ["@operator"] };

let registry: Registry;
let workItems: WorkItems;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let service: typeof import("../../decisions/service.js");
let port: import("../../voice/hub-types.js").VoiceDecisionPort;
let member: string;

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

const newSession = (employee: string): string => registry.createSession({
  engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee,
} as never).id;

/** A Todo on a board, and the session of `employee` executing it. */
function executing(department: string, employee = "insider"): { todo: string; session: string } {
  const todo = workItems.createWorkItem({ title: "the house", department, assignee: employee, status: "executing" }).id;
  const session = newSession(employee);
  workItems.linkSession(todo, session, null);
  registry.updateSession(session, { status: "running" });
  return { todo, session };
}

const ask = (session: string, body: Record<string, unknown> = {}) =>
  call("POST", "/api/decisions", { question: "Take the mortgage offer?", options: OPTIONS, ...body }, asSession(session));
const answer = (id: string, body: Record<string, unknown> = { option: 2, surface: "todo" }) => call("POST", `/api/decisions/${id}/answer`, body);
const answerAsMember = (id: string, body: Record<string, unknown> = { option: 2, surface: "todo" }) =>
  service.answerDecision(id, { kind: "member", userId: member }, body).row;
const stateOf = (id: string): unknown => db.prepare("SELECT state FROM decisions WHERE id = ?").pluck().get(id);
const marksOf = (session: string): unknown[] => db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(session);
const deliveriesTo = (session: string): string[] =>
  db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'decision-answer'").pluck().all(session) as string[];
const transcript = (session: string): string => JSON.stringify(registry.getMessages(session));

async function asked(session: string, body: Record<string, unknown> = {}): Promise<string> {
  const reply = await ask(session, body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.decision.id;
}

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  service = await import("../../decisions/service.js");
  port = (await import("../../voice/decision-port.js")).decisionPort();
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  member = createUser(db, { email: "hal@example.test", displayName: "Hal", passwordHash: null, createdBy: "@operator" }).id;
  for (const department of ["home", "platform"]) await call("POST", "/api/work-items", { title: "seed", department });
  upsertGrant(db, { userId: member, department: "home", role: "owner", grantedBy: "@operator" });
}, 60_000);
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home", { changedBy: `user:${member}` });
  grantEmployee(db, "home", "insider");
});

describe("a decision on a private board's Todo", () => {
  it("is unknown to the operator who is not on the board, to read and to answer", async () => {
    const { todo, session } = executing("home");
    const id = await asked(session, { workItemId: todo });

    for (const [method, tail, body] of [
      ["GET", "", {}], ["POST", "/answer", { option: 2, surface: "todo" }], ["POST", "/answer", { option: 9, surface: "todo" }], ["POST", "/answer", { surface: "todo" }],
    ] as const) {
      const [hidden, unknown] = [await call(method, `/api/decisions/${id}${tail}`, body), await call(method, `/api/decisions/${NOBODYS}${tail}`, body)];
      expect(hidden.status, `${method} ${tail} ${JSON.stringify(body)}`).toBe(unknown.status);
      expect(JSON.stringify(hidden.body).replaceAll(id, NOBODYS)).toBe(JSON.stringify(unknown.body));
    }
    expect(stateOf(id)).toBe("open");
    const lists = await Promise.all(["/api/work-items?sprint=all", "/api/work-items?needsAttentionFor=operator", `/api/work-items?ids=${todo}`, `/api/sessions/${session}/messages`].map((url) => call("GET", url)));
    expect(JSON.stringify(lists)).not.toContain("mortgage");
  });

  it("is read and answered by the operator once they are on the board, and with no board private", async () => {
    for (const open of [() => makePrivate(db, "home"), () => clearPrivacy(db)]) {
      open();
      grantEmployee(db, "home", "insider");
      const { todo, session } = executing("home");
      const id = await asked(session, { workItemId: todo });
      expect((await call("GET", `/api/decisions/${id}`)).body.decision.question).toBe("Take the mortgage offer?");
      expect((await answer(id)).status).toBe(200);
    }
  });

  it("marks the session that asked, and says who it waits on", async () => {
    const { todo, session } = executing("home");
    db.prepare("DELETE FROM session_private_marks").run();
    service.askDecision(session, { question: "Take the mortgage offer?", options: OPTIONS, workItemId: todo });
    expect(marksOf(session)).toEqual(["home"]);
    expect(db.prepare("SELECT unblock_who FROM work_item_stop_cause WHERE work_item_id = ?").pluck().get(todo)).toBe("an owner of this board");
  });

  it("cannot be asked by a session off the board, which is told the Todo does not exist", async () => {
    const { todo, session } = executing("home", "route-worker");
    for (const body of [{}, { question: "" }]) {
      const [hidden, unknown] = [await ask(session, { workItemId: todo, ...body }), await ask(session, { workItemId: "ZZZ-999", ...body })];
      expect(hidden.status).toBe(unknown.status);
      expect(JSON.stringify(hidden.body).replaceAll(todo, "ZZZ-999")).toBe(JSON.stringify(unknown.body));
    }
    markSession(db, session, "platform");
    makePrivate(db, "platform");
    expect((await ask(session, { workItemId: todo })).status).toBe(404);
  });

  it("is answered to the session that asked, with the notice", async () => {
    const { todo, session } = executing("home");
    const id = await asked(session, { workItemId: todo });
    answerAsMember(id);
    const [payload] = deliveriesTo(session);
    expect(payload).toContain("PRIVATE BOARD");
    expect(payload).toContain("Ask for more");
  });
});

describe("a session with a private board's content", () => {
  it("asks on that board's Todo, and not on an open board's", async () => {
    const [priv, open] = [executing("home"), executing("platform")];
    for (const { session } of [priv, open]) markSession(db, session, "home");
    const refused = await ask(open.session, { workItemId: open.todo });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("private_mark");
    expect(workItems.getWorkItem(open.todo)!.status).toBe("executing");
    expect((await ask(priv.session, { workItemId: priv.todo })).status).toBe(201);
  });

  it("may not ask in its own chat what nobody who answers there can read", async () => {
    const session = newSession("insider");
    markSession(db, session, "home");
    const refused = await ask(session);
    expect([refused.status, refused.body.code]).toEqual([403, "decision_operator_only"]);
    makePrivate(db, "home");
    const id = await asked(session);
    expect((await answer(id, { option: 1, surface: "chat" })).status).toBe(200);
  });

  it("may ask there once an instance owner who is on the board can answer, though the operator alone could not", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const owner = createUser(db, { email: "boss@example.test", displayName: "Boss", passwordHash: null, createdBy: "@operator", instanceRole: "owner" }).id;
    const session = newSession("insider");
    markSession(db, session, "home");
    expect((await ask(session)).body.code).toBe("decision_operator_only");
    upsertGrant(db, { userId: owner, department: "home", role: "viewer", grantedBy: "@operator" });
    expect((await ask(session)).status).toBe(201);
  });

  it("takes its open question out of the operator's sight with its chat", async () => {
    const session = newSession("insider");
    const id = await asked(session);
    expect((await call("GET", `/api/decisions/${id}`)).status).toBe(200);
    markSession(db, session, "home");
    expect((await call("GET", `/api/decisions/${id}`)).status).toBe(404);
    expect((await answer(id)).status).toBe(404);
    expect((await call("POST", `/api/decisions/${id}/withdraw`, {}, asSession(session))).status).toBe(200);
  });
});

describe("an asker that has left the board", () => {
  const leave = (): void => void db.prepare("DELETE FROM board_employee_grants").run();

  it("is not sent the answer or shown it, and cannot withdraw the question", async () => {
    const { todo, session } = executing("home");
    const id = await asked(session, { workItemId: todo });
    leave();
    const [hidden, unknown] = [await call("POST", `/api/decisions/${id}/withdraw`, {}, asSession(session)), await call("POST", `/api/decisions/${NOBODYS}/withdraw`, {}, asSession(session))];
    expect([hidden.status, unknown.status]).toEqual([404, 404]);

    answerAsMember(id, { text: "only below four percent", surface: "todo" });
    expect(stateOf(id)).toBe("answered");
    expect(deliveriesTo(session)).toEqual([]);
    expect(transcript(session)).toContain("Answered.");
    expect(transcript(session)).not.toContain("four percent");
  });

  it("is replaced by the owner's other session while the board is open to it, and by nobody after", async () => {
    service.setDecisionContextProvider(() => context as never);
    for (const gone of [false, true]) {
      grantEmployee(db, "home", "insider");
      const { todo, session } = executing("home");
      const id = await asked(session, { workItemId: todo });
      const second = newSession("insider");
      workItems.linkSession(todo, second, null);
      registry.updateSession(session, { archivedAt: new Date().toISOString() });
      if (gone) leave();
      answerAsMember(id);
      expect([deliveriesTo(session).length, deliveriesTo(second).length]).toEqual([0, gone ? 0 : 1]);
      expect(db.prepare("SELECT delivered_to FROM decisions WHERE id = ?").pluck().get(id)).toBe(gone ? null : second);
    }
    service.setDecisionContextProvider(undefined);
  });
});

describe("an answer that reaches nobody at once", () => {
  it("marks an asker whose chat shows it, when the board closed after the question and nothing is delivered there", async () => {
    clearPrivacy(db);
    const { todo, session } = executing("home");
    const id = await asked(session, { workItemId: todo });
    expect(marksOf(session)).toEqual([]);
    makePrivate(db, "home", { changedBy: `user:${member}` });
    grantEmployee(db, "home", "insider");
    registry.updateSession(session, { archivedAt: new Date().toISOString() });
    db.prepare("DELETE FROM session_private_marks").run();
    answerAsMember(id);
    expect(deliveriesTo(session)).toEqual([]);
    expect(transcript(session)).toContain("Ask for more");
    expect(marksOf(session)).toEqual(["home"]);
  });

  it("is still owed when the owner's session is cut off from the Todo, so it was told nothing", async () => {
    const { todo, session } = executing("home");
    const id = await asked(session, { workItemId: todo });
    registry.updateSession(session, { archivedAt: new Date().toISOString() });
    const row = answerAsMember(id);
    const second = newSession("insider");
    workItems.linkSession(todo, second, null);
    db.prepare("INSERT INTO work_item_session_detachments (id, work_item_id, session_id, role, created_at, created_by) VALUES (?, ?, ?, 'execute', '', 'operator')").run(`cut-${second}`, todo, second);
    expect(service.deliverAnswerToOwner(context as never, row, { kind: "nobody" })).toBeUndefined();
    expect(transcript(second)).not.toContain("Ask for more");
    expect(db.prepare("SELECT delivered_to FROM decisions WHERE id = ?").pluck().get(id)).toBeNull();
  });
});

describe("a decision on a call", () => {
  /** A call the operator has open on a session, through the gateway's own voice wiring; only speech and the socket are stand-ins. */
  async function onCall(session: string) {
    const { createVoiceRuntime } = await import("../../voice/runtime.js");
    const { FakeSocket, FakeStt, FakeTts, FakeVad } = await import("../../voice/__tests__/fakes.js");
    const tts = new FakeTts();
    const voice = createVoiceRuntime({
      getConfig: () => ({ gateway: {}, engines: {}, voice: { enabled: true } }) as never, getContext: () => context, operatorAuthenticated: () => true,
      providers: () => ({ stt: new FakeStt(), tts, createVad: () => new FakeVad() }),
    })!;
    const socket = new FakeSocket();
    voice.hub.attach(socket, { sessionId: session, principal: { kind: "operator", reader: () => OPERATOR } })!
      .onText(JSON.stringify({ type: "hello", protocol: 1, mode: "hands-free", client: "web" }));
    const emit = voice.wrapEmit((() => undefined) as never) as unknown as (event: string, payload: unknown) => void;
    /** The card as the session's chat carries it, as an ask puts it there. */
    const card = (id: string): void => {
      const row = db.prepare("SELECT question, options FROM decisions WHERE id = ?").get(id) as { question: string; options: string };
      const payload = { id, question: row.question, options: JSON.parse(row.options), asker: { sessionId: session, employee: "insider" }, state: "open" };
      emit("session:delta", { sessionId: session, type: "block", block: { op: "put", block: { id, type: "decision", payload } } });
    };
    return { socket, tts, emit, card, end: () => voice.shutdown() };
  }

  /** The member's board, as it is while anyone may read it and once it is theirs alone. */
  const openHome = (): void => clearPrivacy(db);
  const closeHome = (): void => {
    makePrivate(db, "home", { changedBy: `user:${member}` });
    grantEmployee(db, "home", "insider");
  };

  it("is read out during one only while the operator may read it, and a board that closes ends the call", async () => {
    openHome();
    const { todo, session } = executing("home");
    const open = executing("platform");
    const [priv, plain] = [await onCall(session), await onCall(open.session)];
    try {
      plain.card(await asked(open.session, { workItemId: open.todo }));
      await vi.waitFor(() => expect(plain.tts.calls.join(" ")).toContain("Take the mortgage offer?"));
      expect(priv.socket.closed).toBeNull();

      closeHome();
      priv.card(await asked(session, { workItemId: todo }));
      priv.emit("session:delta", { sessionId: session, type: "text", content: "The mortgage is signed." });
      priv.emit("session:completed", { sessionId: session, result: "The mortgage is signed.", error: null });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(priv.tts.calls).toEqual([]);
      expect(priv.socket.ofType("detached")).toEqual([{ type: "detached", reason: "access_lost" }]);
      expect(JSON.stringify(priv.socket.ofType("decision"))).not.toContain("mortgage");
    } finally {
      priv.end();
      plain.end();
    }
  });

  it("is readable on a call only while its Todo's board is open to the operator", async () => {
    openHome();
    const { todo, session } = executing("home");
    const id = await asked(session, { workItemId: todo });
    expect(port.readable(id, OPERATOR)).toBe(true);
    closeHome();
    expect(port.readable(id, OPERATOR)).toBe(false);
    expect(port.readable(NOBODYS, OPERATOR)).toBe(false);
  });

  it("is read out and answered only for someone who may read it", async () => {
    const { todo, session } = executing("home");
    const id = await asked(session, { workItemId: todo });
    for (const reader of [OPERATOR, { kind: "nobody" } as const]) {
      expect(port.openFor(session, reader)).toBeNull();
      expect(port.answer(id, { option: 1 }, reader)).toEqual({ ok: false, code: "not_found", resolved: undefined });
    }
    makePrivate(db, "home");
    expect(port.openFor(session, OPERATOR)?.id).toBe(id);
    expect(port.answer(id, { option: 1 }, OPERATOR)).toEqual({ ok: true });
  });
});
