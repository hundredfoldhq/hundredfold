import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry, type WorkItems } from "./todo-route-harness.js";

/**
 * Private boards and members' scheduler runs on what is scheduled for later: a message (FR-078, C34, C38) and a
 * dispatch (FR-070). Each is judged when it is scheduled, and again when its time comes.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

const MEMBER = "user:usr_member";
const NO_ROW = "smsg_000000000000";
const NO_SESSION = "11111111-1111-4111-8111-111111111111";

let registry: Registry;
let workItems: WorkItems;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let messages: typeof import("../../sessions/scheduled-messages.js");
let schedule: typeof import("../../work-items/dispatch-schedule.js");
let fire: typeof import("../dispatch-schedule-fire.js");
let principal: typeof import("../remote-mcp/principal.js");
let privateTodo: string;

const soon = (): string => new Date(Date.now() + 3_600_000).toISOString();

const newSession = (employee: string): string => registry.createSession({
  engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee,
} as never).id;

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

const schedules = (from: string, to: string, message = "the quote is in") =>
  call("POST", `/api/sessions/${to}/scheduled-messages`, { message, sendAt: soon() }, asSession(from));

/** A message already waiting, whoever may have been allowed to schedule it. */
const waiting = (from: string | null, to: string, message = "the quote is in"): string => messages.insertScheduledMessage({
  targetSessionId: to, sender: from ? { kind: "session", sessionId: from } : { kind: "operator" }, message, sendAt: soon(),
}).id;

const memberRun = (): string => {
  const id = newSession("insider");
  db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, session_id, started_at, fingerprint) VALUES (?, ?, 'manual', 'applied', ?, ?, 'f')")
    .run(`run_${id}`, MEMBER, id, new Date().toISOString());
  return id;
};

const heard = (id: string, text: string): boolean => registry.getMessages(id).some((message) => message.role !== "notification" && message.content.includes(text));

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  messages = await import("../../sessions/scheduled-messages.js");
  schedule = await import("../../work-items/dispatch-schedule.js");
  fire = await import("../dispatch-schedule-fire.js");
  principal = await import("../remote-mcp/principal.js");
  privateTodo = (await call("POST", "/api/work-items", { title: "roof", department: "home" })).body.workItem.id;
  // A scheduled send goes back through the gateway: the stand-in answers from the same handler.
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const reply = await call(init.method!, new URL(url).pathname, JSON.parse(init.body as string), init.headers as Record<string, string>);
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
}, 60_000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await stopRouteHarness();
});

beforeEach(() => {
  clearPrivacy(db);
  // A member's own board: the operator is not on it, and one employee is.
  makePrivate(db, "home", { personalOwner: MEMBER });
  grantEmployee(db, "home", "insider");
});

describe("a message a marked session schedules", () => {
  it("may go to a member, and to anybody else", async () => {
    const [marked, member, outsider] = [newSession("insider"), newSession("insider"), newSession("route-worker")];
    markSession(db, marked, "home");
    expect((await schedules(marked, member)).status).toBe(201);
    const other = await schedules(marked, outsider);
    expect([other.status, other.body.code]).toEqual([201, undefined]);
  });

  it("may be given new words, or sent now, once its sender is marked and its target is off the board", async () => {
    const [sender, outsider] = [newSession("insider"), newSession("route-worker")];
    const id = (await schedules(sender, outsider, "hello")).body.scheduledMessage.id as string;
    markSession(db, sender, "home");
    // The route reads an encoded id as the same message.
    const changed = await call("PATCH", `/api/scheduled-messages/%73${id.slice(1)}`, { message: "the quote is in" }, asSession(sender));
    expect([changed.status, changed.body.code]).toEqual([200, undefined]);
    expect(messages.getScheduledMessage(id)).toMatchObject({ message: "the quote is in" });
    const sent = await call("POST", `/api/scheduled-messages/${id}/send`, {}, asSession(sender));
    expect([sent.status, sent.body.code]).toEqual([200, undefined]);
    expect(messages.getScheduledMessage(id)).toMatchObject({ status: "sent" });
  });

  it("is sent at its time when the sender was marked since", async () => {
    const [sender, outsider] = [newSession("insider"), newSession("route-worker")];
    const id = (await schedules(sender, outsider, "hello again")).body.scheduledMessage.id as string;
    markSession(db, sender, "home");
    const { fireScheduledMessage } = await import("../../sessions/scheduled-message-fire.js");
    const fired = await fireScheduledMessage(id, { connection: () => ({ baseUrl: "http://gateway", token: "test-token" }) });
    expect([fired?.sent, fired?.status]).toEqual([true, 200]);
    expect(messages.getScheduledMessage(id)).toMatchObject({ status: "sent" });
  });

  // C34: a connector anchor's marks lapse after a window, and that moves no write: it schedules at any time.
  it("is scheduled by a connector anchor whose window is open, to a member and to anybody else", async () => {
    const anchor = principal.ensureRemoteMcpAnchor("person@example.com", "codex").id;
    const member = newSession("insider");
    makePrivate(db, "home");
    const before = (await schedules(anchor, member, "hello")).body.scheduledMessage.id as string;
    expect((await call("GET", `/api/work-items/${privateTodo}`, undefined, asSession(anchor))).status).toBe(200);
    expect((await call("POST", `/api/sessions/${member}/message`, { message: "now" }, asSession(anchor))).body.code).not.toBe("private_mark");
    const reply = await schedules(anchor, member);
    expect([reply.status, reply.body.code]).toEqual([201, undefined]);
    const edited = await call("PATCH", `/api/scheduled-messages/${before}`, { message: "the quote is in" }, asSession(anchor));
    expect([edited.status, edited.body.code]).toEqual([200, undefined]);
    expect(messages.getScheduledMessage(before)?.message).toBe("the quote is in");
  });

  it("hands its board to the session a message is scheduled for, though it goes out after the window", async () => {
    makePrivate(db, "home");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const anchor = principal.ensureRemoteMcpAnchor("later@example.com", "codex").id;
      const [recipient, offBoard] = [newSession("route-worker"), newSession("route-worker")];
      expect((await call("GET", `/api/work-items/${privateTodo}`, undefined, asSession(anchor))).status).toBe(200);
      expect((await call("GET", `/api/work-items/${privateTodo}`, undefined, asSession(offBoard))).status).toBe(404);
      const id = (await schedules(anchor, recipient, "anchor-secret")).body.scheduledMessage.id as string;
      vi.setSystemTime(Date.now() + 2 * 3_600_000);
      const { fireScheduledMessage } = await import("../../sessions/scheduled-message-fire.js");
      const fired = await fireScheduledMessage(id, { connection: () => ({ baseUrl: "http://gateway", token: "test-token" }) });
      expect([fired?.sent, fired?.status]).toEqual([true, 200]);
      expect(db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(recipient)).toEqual(["home"]);
      expect((await call("GET", `/api/sessions/${recipient}`, undefined, asSession(offBoard))).status).toBe(404);
      expect((await call("GET", `/api/sessions/${recipient}/messages`, undefined, asSession(offBoard))).status).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a message waiting in a session the operator may read", () => {
  it("is not shown, changed, sent or cancelled by the operator when its sender's content is not theirs", async () => {
    const [marked, member] = [newSession("insider"), newSession("insider")];
    markSession(db, marked, "home");
    const hidden = waiting(marked, member);
    const own = waiting(null, member, "any news?");
    const listed = await call("GET", `/api/sessions/${member}/scheduled-messages`);
    expect(listed.body.scheduledMessages.map((row: { id: string }) => row.id)).toEqual([own]);
    const inspected = await call("GET", `/api/sessions/${member}/inspector`);
    expect(inspected.body.scheduledSends.map((row: { id: string }) => row.id)).toEqual([own]);
    for (const [method, suffix, body] of [["PATCH", "", { message: "x" }], ["DELETE", "", undefined], ["POST", "/send", {}]] as const) {
      const reply = await call(method, `/api/scheduled-messages/${hidden}${suffix}`, body);
      const unknown = await call(method, `/api/scheduled-messages/${NO_ROW}${suffix}`, body);
      expect([reply.status, reply.body], method).toEqual([unknown.status, unknown.body]);
    }
    expect(messages.getScheduledMessage(hidden)?.status).toBe("pending");
  });

  it("stays hidden once its sender is deleted", async () => {
    const [marked, member] = [newSession("insider"), newSession("insider")];
    markSession(db, marked, "home");
    waiting(marked, member);
    registry.deleteSession(marked);
    expect((await call("GET", `/api/sessions/${member}/scheduled-messages`)).body.scheduledMessages).toEqual([]);
  });

  it("is its sender's to see", async () => {
    const [marked, member] = [newSession("insider"), newSession("insider")];
    markSession(db, marked, "home");
    const id = waiting(marked, member);
    const listed = await call("GET", `/api/sessions/${member}/scheduled-messages`, undefined, asSession(marked));
    expect(listed.body.scheduledMessages.map((row: { id: string }) => row.id)).toEqual([id]);
  });
});

describe("a session that takes no message", () => {
  it("takes none later from a session off its boards, which is told it does not exist", async () => {
    const [marked, outsider] = [newSession("insider"), newSession("route-worker")];
    markSession(db, marked, "home");
    const [hidden, unknown] = [await schedules(outsider, marked), await schedules(outsider, NO_SESSION)];
    expect([hidden.status, hidden.body]).toEqual([unknown.status, unknown.body]);
    expect(messages.listScheduledMessagesFor(marked)).toEqual([]);
  });

  it("takes none later from anyone when it is a member's scheduler run, private boards or none", async () => {
    clearPrivacy(db);
    const [run, employee] = [memberRun(), newSession("insider")];
    const url = (id: string) => `/api/sessions/${id}/scheduled-messages`;
    for (const headers of [{}, asSession(employee)]) {
      for (const [method, body] of [["POST", { message: "hi", sendAt: soon() }], ["GET", undefined]] as const) {
        const [closed, unknown] = [await call(method, url(run), body, headers), await call(method, url(NO_SESSION), body, headers)];
        expect([closed.status, closed.body], method).toEqual([unknown.status, unknown.body]);
      }
    }
    expect(messages.listScheduledMessagesFor(run)).toEqual([]);
  });

  it("is not sent one left waiting for it either", async () => {
    clearPrivacy(db);
    const run = memberRun();
    const id = waiting(null, run, "left waiting");
    const reply = await call("POST", `/api/scheduled-messages/${id}/send`, {});
    expect(reply.status).toBe(404);
    expect(heard(run, "left waiting")).toBe(false);
  });
});

describe("a dispatch scheduled on a private board", () => {
  const arm = (id: string, headers: Record<string, string> = {}) => call("POST", `/api/work-items/${id}/dispatch`, { at: soon() }, headers);
  const todo = (assignee?: string): string =>
    workItems.createWorkItem({ title: "gutter", department: "platform", ...(assignee ? { assignee } : {}) }).id;
  const move = (id: string, department: string) => db.prepare("UPDATE work_items SET department = ? WHERE id = ?").run(department, id);
  const overdue = (id: string, by = "operator") => {
    db.prepare("INSERT OR REPLACE INTO work_item_start_dates (work_item_id, start_at) VALUES (?, ?)").run(id, new Date(Date.now() - 60_000).toISOString());
    schedule.armDispatchSchedule(db, id, by, null);
  };
  /** Fire what is due, and say what became of this Todo's dispatch. */
  const fired = (id: string) => {
    fire.fireDueDispatchSchedules(context);
    const events = workItems.listWorkItemEvents(id).filter((event) => event.kind.startsWith("dispatch_schedule_"));
    return { kind: events.at(-1)?.kind, detail: events.at(-1)?.detail, sessions: registry.listSessionsByWorkItem(id).length };
  };

  it("is refused when it is armed as a press would be: never on a personal board, nor for an assignee off the board", async () => {
    makePrivate(db, "home", { personalOwner: "@operator" });
    expect(await arm(privateTodo)).toMatchObject({ status: 409, body: { code: "personal_board" } });
    makePrivate(db, "home");
    const id = todo("route-worker");
    move(id, "home");
    expect(await arm(id)).toMatchObject({ status: 409, body: { code: "private_board_member" } });
    expect(schedule.scheduledDispatchOf(db, id)).toBeUndefined();
  });

  it.each([
    ["a personal board of the operator's", { personalOwner: "@operator" }, "dispatch_schedule_failed"],
    ["a board the operator is not on", { personalOwner: MEMBER }, "dispatch_schedule_skipped"],
  ])("starts nothing when its Todo has moved to %s", async (_name, board, kind) => {
    const id = todo();
    overdue(id);
    makePrivate(db, "home", board);
    move(id, "home");
    expect(fired(id)).toMatchObject({ kind, sessions: 0 });
  });

  it("starts nothing for a session that may no longer read the Todo", async () => {
    const armer = newSession("route-worker");
    const id = todo("route-worker");
    overdue(id, `session:${armer}`);
    makePrivate(db, "home");
    move(id, "home");
    expect(fired(id)).toMatchObject({ kind: "dispatch_schedule_skipped", sessions: 0 });
  });

  it("starts what an ordinary session armed, though it has read a private board since", async () => {
    const armer = newSession("route-worker");
    const id = todo("route-worker");
    overdue(id, `session:${armer}`);
    grantEmployee(db, "home", "route-worker");
    markSession(db, armer, "home");
    expect(fired(id)).toMatchObject({ kind: "dispatch_schedule_fired", sessions: 1 });
  });

  it("starts nothing for a held session marked since, which could not write to the Todo's board, and names no private board", async () => {
    const armer = newSession("route-worker");
    const id = todo("route-worker");
    overdue(id, `session:${armer}`);
    grantEmployee(db, "home", "route-worker");
    markSession(db, armer, "home");
    (await import("../../sessions/held/held-sessions.js")).recordHold(db, armer, { person: MEMBER, toolset: "held-chat", tools: [] });
    const outcome = fired(id);
    expect(outcome).toMatchObject({ kind: "dispatch_schedule_skipped", sessions: 0 });
    expect(JSON.stringify(outcome.detail)).toContain("may no longer write");
    expect(JSON.stringify(outcome.detail)).not.toContain("home");
  });

  it("starts as scheduled where nothing has changed", async () => {
    const armer = newSession("route-worker");
    const id = todo("route-worker");
    overdue(id, `session:${armer}`);
    expect(fired(id)).toMatchObject({ kind: "dispatch_schedule_fired", sessions: 1 });
  });

  it("is cancelled by nobody off the board, who is told the Todo does not exist", async () => {
    const url = (id: string) => `/api/work-items/${id}/dispatch-schedule`;
    const reply = await call("DELETE", url(privateTodo));
    expect([reply.status, reply.body]).toEqual([404, { error: `Todo ${privateTodo} not found` }]);
  });
});
