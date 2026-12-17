import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, encodedId, grantEmployee, makePrivate, markSession } from "../../__tests__/private-boards-fixture.js";
import { mcpClient, type McpClient } from "../../__tests__/mcp-client.js";
import { at, call, choose, createTodo, expectStatus, freshGoogle, MONDAY, startSync, stopSync, timed, WORK, type SyncHarness } from "./sync-harness.js";

/**
 * Plan call C44: a session that has read private content, a calendar's event titles included, keeps busy time like any other.
 * Words go on a calendar as written, on the operator's and on a member's: no write keeps new private words (see
 * private-words.test.ts for who is shown the ones kept before). What a session reads of a member's calendar still marks it
 * with their board, so that what it hands on stays readable by those who may read it.
 */

const TUESDAY = "2027-01-05";
const SPAN = { start: at(TUESDAY, "09:00"), end: at(TUESDAY, "10:00") };
let h: SyncHarness;
let bob: string;
let eve: string;
let boss: string;

interface Agent extends McpClient { id: string; headers: Record<string, string> }

async function session({ employee = "route-worker", actsFor, mark }: { employee?: string | null; actsFor?: string; mark?: string } = {}): Promise<Agent> {
  const { id } = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, ...(employee ? { employee } : {}) } as never);
  const { recordRequester } = await import("../../privacy/requesters.js");
  if (actsFor) recordRequester(h.db, id, { person: actsFor, source: "started", scopeBoard: null });
  if (mark) markSession(h.db, id, mark);
  const identity = await import("../../../mcp/identity.js");
  return {
    ...(await mcpClient(id)), id,
    headers: {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    },
  };
}

beforeAll(async () => {
  h = await startSync();
  const { createUser } = await import("../../../accounts/users.js");
  const user = (name: string, instanceRole: "member" | "owner") =>
    `user:${createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id}`;
  [bob, eve, boss] = [user("bob", "member"), user("eve", "member"), user("boss", "owner")];
}, 60_000);
afterAll(stopSync);

beforeEach(async () => {
  await freshGoogle();
  clearPrivacy(h.db);
  for (const table of ["calendar_busy_blocks", "calendar_day_overrides", "calendar_schedules", "calendar_changes"]) h.db.exec(`DELETE FROM ${table} WHERE owner <> '@operator'`);
  h.db.exec("DELETE FROM calendar_busy_blocks; DELETE FROM calendar_work_blocks; DELETE FROM calendar_private_words");
  h.db.exec("DELETE FROM calendar_owners WHERE owner <> '@operator'");
  const { updateOwnerSettings } = await import("../../store.js");
  // A session writes only on a calendar that is turned on.
  for (const owner of [bob, eve, boss]) updateOwnerSettings(h.db, owner, { enabled: true }, { calendar: {} });
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  // Nobody's is called `personal` here: which board is whose is the table's to say.
  makePrivate(h.db, "den", { personalOwner: "@operator" });
  makePrivate(h.db, "attic", { personalOwner: bob });
  makePrivate(h.db, "vault");
});

const read = (agent: McpClient, owner: string) => agent.calendar({ op: "read", owner, from: MONDAY, to: "2027-01-10" });
const busy = (agent: McpClient, owner: string | undefined, args: Record<string, unknown> = {}) =>
  agent.calendar({ op: "busy", ...(owner ? { owner } : {}), args: { ...SPAN, ...args } });
const titles = (owner: string) => h.db.prepare("SELECT title FROM calendar_busy_blocks WHERE owner = ? ORDER BY rowid").pluck().all(owner);
const marks = (agent: Agent) => h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY department").pluck().all(agent.id);
const send = (agent: Agent, method: string, url: string, body: Record<string, unknown> = {}) =>
  call(method, url, body, { ...agent.headers, "content-length": String(JSON.stringify(body).length) });
/** Whether the mark held the write back: it no longer holds any, so this is for the tests to say so. */
const refusal = async (pending: ReturnType<typeof call>): Promise<string | undefined> => {
  const { body } = await pending;
  return body?.code === "private_mark" ? body.error as string : undefined;
};

describe("busy time with no title", () => {
  it("is stored with none and reads as Busy, until somebody names it", async () => {
    const agent = await session();
    const added = await busy(agent, "@operator");
    const id = /busy_\w+/.exec(added)![0];
    expect(added).toBe(`Added Unavailable ${id}: Busy, ${SPAN.start} to ${SPAN.end}.`);
    expect(titles("@operator")).toEqual([null]);
    expect(await read(agent, "@operator")).toContain(`Tue ${TUESDAY} 09:00–10:00 Busy [busy ${id}]`);
    const listed = (await expectStatus(call("GET", "/api/calendar/changes?owner=@operator"), 200)).changes[0];
    expect(listed).toMatchObject({ entity: "busy", before: null, after: { title: null }, undoable: true });

    await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { title: "Dentist" }), 200);
    expect(titles("@operator")).toEqual(["Dentist"]);
    for (const title of [null, "  "]) {
      await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { title: "Dentist" }), 200);
      expect((await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { title }), 200)).busy.title).toBeNull();
    }
    expect((await call("PATCH", `/api/calendar/busy/${id}`, { title: 7 })).status).toBe(400);
  });

  it("comes back with none when its removal is undone", async () => {
    const { busy: { id } } = await expectStatus(call("POST", "/api/calendar/busy", SPAN), 201);
    const agent = await session();
    await agent.calendar({ op: "busy", args: { id, remove: true } });
    const [removed] = (await expectStatus(call("GET", "/api/calendar/changes?owner=@operator"), 200)).changes;
    await expectStatus(call("POST", `/api/calendar/changes/${removed.id}/undo`, {}), 200);
    expect(titles("@operator")).toEqual([null]);
  });

  it("is Busy to the scheduler and in a quick fix", async () => {
    await expectStatus(call("POST", "/api/calendar/busy", SPAN), 201);
    const { runContext } = await import("../../runs/context.js");
    const sessionId = (await session()).id;
    const context = runContext({ db: h.db, owner: "@operator", runId: "run_1", sessionId, config: {}, now: Date.now() });
    expect(context.busy).toEqual([{ title: "Busy", ...SPAN, kind: "unavailable", allDay: false }]);
    const { fixText } = await import("../../fixes.js");
    expect(fixText({ kind: "free_block", busyId: "busy_1", state: "on_track", shortfallMin: 0 }, "UTC")).toBe("free “Busy”");
  });
});

describe("the operator's calendar, once its events are read", () => {
  it("takes busy time with a title as written, and says what a schedule needs", async () => {
    grantEmployee(h.db, "den", "route-worker");
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));
    await choose({ id: WORK });
    const agent = await session();
    expect(await read(agent, "@operator")).toContain("Client call");
    expect(marks(agent)).toEqual(["den"]);

    // Its words go on the row as it wrote them, and nothing is kept apart.
    expect(await busy(agent, "@operator", { title: "After the client call" })).toContain("After the client call");
    expect(titles("@operator")).toEqual(["After the client call"]);
    expect(await busy(agent, "@operator")).toMatch(/^(?:.*\n)*Added Unavailable busy_\w+: Busy/);
    expect(titles("@operator")).toEqual(["After the client call", null]);
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_private_words").pluck().get()).toBe(0);
  });

  it("leaves a schedule's name to the route's own rule about who writes it", async () => {
    const agent = await session({ mark: "den" });
    const { schedules: [schedule] } = await expectStatus(call("GET", `/api/calendar?from=${MONDAY}&to=2027-01-10`), 200);
    const reply = await send(agent, "PUT", `/api/calendar/schedules/${schedule.id}`, { name: "Client hours", weekly: schedule.weekly });
    // The route's own rule about who writes a calendar's schedules is all that answers: the mark has no say.
    expect(reply.body?.code).not.toBe("private_mark");
  });
});

describe("a session that has read a private board and a Google event", () => {
  it("then changes a shared Todo's title, notes and priority, comments, makes a Todo, and gives calendar titles that others read as written", async () => {
    grantEmployee(h.db, "den", "route-worker");
    grantEmployee(h.db, "vault", "route-worker");
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));
    await choose({ id: WORK });
    const agent = await session({ mark: "vault" });
    expect(await read(agent, "@operator")).toContain("Client call");
    expect(marks(agent)).toEqual(["den", "vault"]);

    const todoId = await createTodo({ title: "Release", department: "platform" });
    const version = (await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)).workItem.version as number;
    const edited = await send(agent, "PATCH", `/api/work-items/${todoId}`, { title: "Release after the client call", body: "Moved for the call", priority: 2, expectedVersion: version });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect((await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)).workItem)
      .toMatchObject({ title: "Release after the client call", body: "Moved for the call", priority: 2 });
    expect((await send(agent, "POST", `/api/work-items/${todoId}/comments`, { body: "Client call at eleven" })).status).toBe(201);
    expect((await send(agent, "POST", "/api/work-items", { title: "Prepare for the client call", department: "platform" })).status).toBe(201);

    // Its calendar titles and reasons are the row's own: anyone who reads the calendar reads them as written.
    expect(await busy(agent, "@operator", { title: "After the client call" })).toContain("After the client call");
    expect(titles("@operator")).toEqual(["After the client call"]);
    const bystander = await session();
    expect(await read(bystander, "@operator")).toContain("After the client call");
  });
});

/** Plan call C49: the tool's most natural use is to read the calendar, then say how long a Todo takes. */
describe("when a Todo on an open board is worked on, once the calendar is read", () => {
  let todoId: string;
  let agent: Agent;
  const schedule = async () => expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200);
  const version = async () => (await schedule()).version as number;
  const patch = async (fields: Record<string, unknown>, url = `/api/work-items/${todoId}/schedule`) =>
    send(agent, "PATCH", url, { expectedVersion: await version(), ...fields });
  const setTodo = (args: Record<string, unknown>, reason?: string) => agent.calendar({ op: "set_todo", todoId, args, ...(reason ? { reason } : {}) });

  beforeEach(async () => {
    grantEmployee(h.db, "den", "route-worker");
    h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));
    await choose({ id: WORK });
    todoId = await createTodo({ title: "Release", department: "platform" });
    await expectStatus(call("PATCH", `/api/work-items/${todoId}/schedule`, { owner: "@operator", expectedVersion: 1 }), 200);
    agent = await session();
    expect(await read(agent, "@operator")).toContain("Client call");
    expect(marks(agent)).toEqual(["den"]);
  });

  it("is changed with a reason or without one", async () => {
    expect(await setTodo({ estimateMin: 90, deadlineKind: "hard" })).toContain("estimate 1h 30m");
    expect(await schedule()).toMatchObject({ estimateMin: 90, deadlineKind: "hard" });

    expect(await setTodo({ estimateMin: 120 }, "after the client call")).toContain("estimate 2h");
    expect(await refusal(patch({ estimateMin: 150, reason: "after the client call" }))).toBeUndefined();
    // However the path writes the id.
    expect((await patch({ estimateMin: 60, reason: "after the client call" }, `/api/work-items/${encodedId(todoId)}/schedule`)).status).toBe(200);
    expect(await schedule()).toMatchObject({ estimateMin: 60 });
  });

  it("is not all that opens: its comments, edits and new Todos go through as well", async () => {
    expect(await agent.tool("comment_work_item", { id: todoId, body: "Client call at eleven" })).not.toContain("may not write");
    for (const [method, url, body] of [
      ["POST", `/api/work-items/${todoId}/comments`, async () => ({ body: "Client call" })],
      ["PATCH", `/api/work-items/${todoId}`, async () => ({ title: "Client call", expectedVersion: (await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)).workItem.version })],
      ["POST", "/api/work-items", async () => ({ title: "Client call", department: "platform" })],
    ] as const) {
      const sent = await send(agent, method, url, await body());
      expect(sent.status, `${method} ${url} ${JSON.stringify(sent.body)}`).toBeLessThan(300);
      expect(sent.body?.code).not.toBe("private_mark");
    }
  });

  it("is not changed on a calendar the session may not use, nor put on one", async () => {
    const on = async (owner: string) => expectStatus(call("PATCH", `/api/work-items/${todoId}/schedule`, { owner, expectedVersion: await version() }), 200);
    expect((await patch({ owner: bob })).body.code).toBe("calendar_owner_forbidden");
    await on(bob);
    expect(await setTodo({ estimateMin: 45 })).toContain("on a calendar you may not use");
    expect((await patch({ estimateMin: 45 })).body.code).toBe("calendar_owner_forbidden");
    expect((await schedule()).estimateMin).toBeNull();
  });

  it("carries no words in any other field, and leaves what it refuses nowhere", async () => {
    const { SCHEDULE_PATCH_FIELDS } = await import("../../schedule-patch.js");
    const { logger } = await import("../../../shared/logger.js");
    const logged = (["debug", "info", "warn", "error"] as const).map((level) => vi.spyOn(logger, level));
    const before = await version();
    const words = "surgery";
    const bodies: Array<Record<string, unknown>> = [
      ...[...SCHEDULE_PATCH_FIELDS].filter((field) => field !== "reason").map((field) => ({ [field]: words })),
      { [words]: 1 }, { estimateMin: 30, expectedVersion: words },
      { owner: `user:${words}` }, { owner: `${bob} ${words}` }, { owner: `@operator ${words}` },
      { fixedStart: `${at(TUESDAY, "09:00")} ${words}`, fixedDurationMin: 60 }, { fixedStart: `${TUESDAY}T09:00 (${words})`, fixedDurationMin: 60 },
    ];
    for (const body of bodies) expect((await patch(body)).status, JSON.stringify(body)).toBe(400);
    expect(await version()).toBe(before);
    const kept = ["work_item_events", "calendar_changes", "todo_schedule", "messages"].map((table) => h.db.prepare(`SELECT * FROM ${table}`).all());
    expect(JSON.stringify([kept, logged.map((spy) => spy.mock.calls)])).not.toContain(words);
    for (const spy of logged) spy.mockRestore();
  });

  it("names only a schedule that calendar has, and keeps a fixed time as the instant it is", async () => {
    h.db.prepare("INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES ('sch_theirs', ?, 'Recovery', NULL, '{}', '', '')").run(bob);
    expect((await patch({ scheduleId: "sch_theirs" })).status).toBe(400);
    const own = h.db.prepare("SELECT id FROM calendar_schedules WHERE owner = '@operator' ORDER BY rowid DESC").pluck().get();
    expect((await patch({ scheduleId: own })).status).toBe(200);
    expect((await patch({ fixedStart: ` ${TUESDAY}T10:00:00+01:00 `, fixedDurationMin: 60 })).status).toBe(200);
    expect(await schedule()).toMatchObject({ scheduleId: own, fixedStart: `${TUESDAY}T09:00:00.000Z` });
  });
});

describe("a repeating Todo made on an open board by a session that has read a private board", () => {
  it("is made as one by a session that has read nothing is", async () => {
    const body = { board: "platform", template: { title: "Surgery check" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: TUESDAY };
    const made = await send(await session({ actsFor: "@operator", mark: "den" }), "POST", "/api/calendar/series", body);
    expect([made.status, made.body?.code]).toEqual([201, undefined]);
  });
});

describe("a member's calendar", () => {
  const kinds: Array<[string, () => Promise<Agent>]> = [
    ["their own session", () => session({ employee: null, actsFor: bob })],
    ["an employee they granted", async () => { grantEmployee(h.db, "attic", "route-worker"); return session(); }],
  ];

  it.each(kinds)("takes titles and reasons from %s after it has read the calendar", async (_who, open) => {
    await expectStatus(call("GET", `/api/calendar?from=${MONDAY}&to=2027-01-10`), 200);
    const agent = await open();
    expect(await busy(agent, bob, { title: "Surgery" })).toContain("Surgery");
    expect(await read(agent, bob)).toContain("Surgery");
    expect(marks(agent)).toEqual(["attic"]);

    const added = await agent.calendar({ op: "busy", owner: bob, reason: "to recover", args: { ...SPAN, title: "Rest" } });
    const id = /busy_\w+/.exec(added)![0];
    await busy(agent, bob);
    expect(titles(bob)).toEqual(["Surgery", "Rest", null]);
    expect(await agent.calendar({ op: "busy", args: { id, title: "Rest at home" } })).toContain("Rest at home");
    expect(await agent.calendar({ op: "override", owner: bob, reason: "surgery", args: { day: TUESDAY, kind: "off" } })).toContain("is a day off");
    expect(await agent.calendar({ op: "override", owner: bob, reason: "moved", args: { day: TUESDAY, kind: "reset" } })).toContain("usual hours");
    expect(await agent.calendar({ op: "busy", reason: "moved", args: { id, remove: true } })).toContain("Removed");
  });

  it("asks on any board once its words are read, and none that nobody could answer (C47)", async () => {
    const { createWorkItem, linkSession } = await import("../../../work-items/store.js");
    grantEmployee(h.db, "attic", "route-worker");
    const ask = async (agent: Agent, department?: string) => {
      const workItemId = department && createWorkItem({ title: "Plan the week", department, assignee: "route-worker", status: "executing" }).id;
      if (workItemId) linkSession(workItemId, agent.id, null);
      const { status, body } = await send(agent, "POST", "/api/decisions", { question: "Work through the surgery?", options: [{ label: "Yes" }, { label: "No" }], ...(workItemId && { workItemId }) });
      return [status, body.code];
    };
    const [before, after] = [await session(), await session()];
    for (const agent of [before, after]) await busy(agent, bob);
    expect(await ask(before, "platform")).toEqual([201, undefined]);

    h.db.prepare("UPDATE calendar_busy_blocks SET title = 'Surgery' WHERE owner = ?").run(bob);
    expect(await read(after, bob)).toContain("Surgery");
    expect(marks(after)).toEqual(["attic"]);
    expect(await ask(after, "platform")).toEqual([201, undefined]);
    expect(await ask(after)).toEqual([403, "decision_operator_only"]);
    expect(await ask(after, "attic")).toEqual([201, undefined]);
  });

  it("puts the words of a session that carries another private board on the row as written", async () => {
    grantEmployee(h.db, "attic", "route-worker");
    grantEmployee(h.db, "vault", "route-worker");
    const agent = await session({ mark: "vault" });
    expect(await busy(agent, bob, { title: "The will" })).toContain("The will");
    expect(titles(bob)).toEqual(["The will"]);
    // The member reads what it wrote, as they read anyone's.
    const mine = await session({ employee: null, actsFor: bob });
    expect(await read(mine, bob)).toContain("The will");
    expect(await busy(agent, bob)).toContain(": Busy,");
    expect(titles(bob)).toEqual(["The will", null]);
  });

  it("names and changes a schedule, whatever it has read", async () => {
    const agent = await session({ employee: null, actsFor: bob, mark: "attic" });
    const weekly = { mon: [["09:00", "12:00"]] };
    h.db.prepare("INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES ('sch_bob', ?, 'Mornings', NULL, ?, '', '')").run(bob, JSON.stringify(weekly));
    await expectStatus(send(agent, "PUT", "/api/calendar/schedules/sch_bob", { name: "Recovery", weekly }), 200);
    // A schedule made under an id of its own is written as any other.
    expect(await refusal(send(agent, "PUT", "/api/calendar/schedules/surgery-week", { owner: bob, name: "Recovery 2", weekly }))).toBeUndefined();
  });

  it("does not lend its board to a write on another calendar: busy time goes on the calendar its row is on", async () => {
    const agent = await session({ actsFor: bob, mark: "attic" });
    const { busy: { id } } = await expectStatus(call("POST", "/api/calendar/busy", { ...SPAN, title: "Standup" }), 201);
    // The calendar judged is the row's, not the one named beside it: the operator's, which any employee reads.
    await expectStatus(send(agent, "DELETE", `/api/calendar/busy/${id}`, { owner: bob, reason: "surgery" }), 200);
    expect(await refusal(send(agent, "POST", `/api/calendar/busy?owner=${bob}`, { owner: "@operator", ...SPAN, title: "Surgery" }))).toBeUndefined();
    expect(titles("@operator")).toEqual(["Surgery"]);
    expect(titles(bob)).toEqual([]);
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_private_words").pluck().get()).toBe(0);
    expect((await send(agent, "PATCH", `/api/calendar/busy/${id}`, { owner: bob, title: "Surgery" })).status).toBe(404);
    // A route that reads only the body is not judged by the query: this one is about the operator's calendar.
    const operators = await session({ actsFor: "@operator", mark: "attic" });
    await expectStatus(send(operators, "POST", `/api/calendar/busy?owner=${bob}`, { ...SPAN, title: "Surgery" }), 201);
    expect(titles(bob)).toEqual([]);
  });

  it("is the one its row is on however the path writes the id, as the route reads it", async () => {
    const weekly = { mon: [["09:00", "12:00"]] };
    const todoId = await createTodo({ title: "Release", department: "platform" });
    const setUp = async (owner: string) => {
      await expectStatus(call("PATCH", `/api/work-items/${todoId}/schedule`, { owner, expectedVersion: (await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)).workItem.version }), 200);
      const who = owner === bob ? (await session({ employee: null, actsFor: bob })).headers : {};
      const { busy: { id } } = await expectStatus(call("POST", "/api/calendar/busy", { owner, ...SPAN }, who), 201);
      const { block } = await expectStatus(call("POST", "/api/calendar/blocks", { owner, todoId, ...SPAN }, who), 201);
      const schedule = owner === bob ? "sch_enc_bob" : "sch_enc_open";
      h.db.prepare("INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES (?, ?, 'Spare hours', NULL, ?, '', '')").run(schedule, owner, JSON.stringify(weekly));
      return [
        ["PATCH", `/api/calendar/busy/${encodedId(id)}`, { title: "Surgery" }],
        ["DELETE", `/api/calendar/busy/${encodedId(id)}`, { reason: "surgery" }],
        ["PATCH", `/api/calendar/blocks/${encodedId(block.id)}`, { pinned: false, reason: "surgery" }],
        ["DELETE", `/api/calendar/blocks/${encodedId(block.id)}`, { reason: "surgery" }],
        ["PUT", `/api/calendar/schedules/${encodedId(schedule)}`, { name: "Recovery", weekly }],
        ["PUT", `/api/calendar/overrides/${encodedId(TUESDAY)}`, { owner, kind: "off", reason: "surgery" }],
        ["DELETE", `/api/calendar/overrides/${encodedId(TUESDAY)}`, { owner, reason: "surgery" }],
      ] as Array<[string, string, Record<string, unknown>]>;
    };
    const agent = await session({ employee: null, actsFor: bob, mark: "attic" });
    try {
      // Naming their own calendar beside it does not move the operator's row onto it, whichever way the id is written.
      for (const [method, url, body] of await setUp("@operator")) {
        const own = url.includes("/busy/") || url.includes("/overrides/");
        const sent = await send(agent, method, url, { owner: bob, ...body });
        if (!own) {
          expect(sent.body?.code, `${method} ${url}`).not.toBe("private_mark");
        } else {
          // The calendar judged is the row's, and this session acts for no employee, so it may not use the operator's.
          expect(sent.status, `${method} ${url}`).toBe(403);
          expect(sent.body?.code, `${method} ${url}`).toBe("calendar_owner_forbidden");
        }
      }
      for (const [method, url, body] of await setUp(bob)) expect((await send(agent, method, url, body)).status, `${method} ${url}`).toBe(200);
    } finally {
      h.db.exec("DELETE FROM calendar_schedules WHERE id LIKE 'sch_enc_%'");
    }
  });

  it("lets a block's reason through for the Todo it is on, whichever way its id is written", async () => {
    const todoId = await createTodo({ title: "Book the hall", department: "den" });
    const { block } = await expectStatus(call("POST", "/api/calendar/blocks", { todoId, ...SPAN }), 201);
    grantEmployee(h.db, "den", "route-worker");
    const agent = await session({ mark: "den" });
    for (const id of [block.id, encodedId(block.id)]) {
      expect(await refusal(send(agent, "PATCH", `/api/calendar/blocks/${id}`, { pinned: false, reason: "the hall is free" })), id).toBeUndefined();
    }
  });

  it("is not an instance owner's own, which hooks are told of as the operator's, so its words go on the row as written", async () => {
    makePrivate(h.db, "study", { personalOwner: boss });
    const agent = await session({ employee: null, actsFor: boss, mark: "study" });
    expect(await busy(agent, boss, { title: "Merger" })).toContain("Merger");
    expect(titles(boss)).toEqual(["Merger"]);
  });

  it("is not one whose account was turned off either, as hooks are still told of it", async () => {
    makePrivate(h.db, "study", { personalOwner: boss });
    grantEmployee(h.db, "study", "route-worker");
    const agent = await session({ mark: "study" });
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(boss.slice("user:".length));
    try {
      // Words are the row's own, whatever has become of the board's account.
      await expectStatus(send(agent, "POST", "/api/calendar/busy", { owner: boss, ...SPAN, title: "Merger" }), 201);
      expect(titles(boss)).toEqual(["Merger"]);
    } finally {
      h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(boss.slice("user:".length));
    }
  });

  it("keeps a block's reason where its own readers are, though its Todo is on an open board", async () => {
    const todoId = await createTodo({ title: "Release", department: "platform" });
    await expectStatus(call("PATCH", `/api/work-items/${todoId}/schedule`, { owner: bob, expectedVersion: 1 }), 200);
    const agent = await session({ employee: null, actsFor: bob, mark: "attic" });
    const block = await expectStatus(send(agent, "POST", "/api/calendar/blocks", { owner: bob, todoId, ...SPAN, reason: "before surgery" }), 201);
    expect(JSON.stringify((await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)))).not.toContain("surgery");
    const outsider = await session({ actsFor: eve });
    expect((await send(outsider, "PATCH", `/api/calendar/blocks/${block.block.id}`, { pinned: false })).status).toBe(403);
  });
});

describe("reading the words on a member's calendar", () => {
  const marksAfter = async (url: string): Promise<unknown[]> => {
    const agent = await session({ employee: null, actsFor: bob });
    const reply = await expectStatus(call("GET", url, undefined, agent.headers), 200);
    expect(JSON.stringify(reply).includes("private board"), url).toBe(marks(agent).length > 0);
    return marks(agent);
  };
  const views = () => [`/api/calendar?owner=${bob}&from=${MONDAY}&to=2027-01-10`, `/api/calendar/changes?owner=${bob}`];

  it("marks a session, so that what it hands on stays with the board's readers", async () => {
    const writer = await session({ employee: null, actsFor: bob, mark: "attic" });
    await busy(writer, bob, { title: "Surgery" });
    for (const url of views()) expect(await marksAfter(url), url).toEqual(["attic"]);
    const reader = await session({ employee: null, actsFor: bob });
    await read(reader, bob);
    expect(await refusal(send(reader, "POST", "/api/work-items", { title: "Surgery", department: "platform" }))).toBeUndefined();
  });

  it("marks none when there are no words but the calendar's own, nor for the operator's", async () => {
    const writer = await session({ employee: null, actsFor: bob });
    await busy(writer, bob);
    await writer.calendar({ op: "time_off", owner: bob, from: TUESDAY, to: TUESDAY });
    for (const url of views()) expect(await marksAfter(url), url).toEqual([]);
    await expectStatus(call("POST", "/api/calendar/busy", { ...SPAN, title: "Standup" }), 201);
    grantEmployee(h.db, "den", "route-worker");
    const worker = await session();
    expect(await read(worker, "@operator")).toContain("Standup");
    expect(marks(worker)).toEqual([]);
  });

  const sql = (text: string, ...args: unknown[]) => h.db.prepare(text).run(...args);
  const change = (actor: string, reason: string | null, parts: { entity?: string; before?: object | null; after?: object | null } = {}) => {
    const { entity = "busy", before = null, after = { title: null } } = parts;
    sql(`INSERT INTO calendar_changes (id, owner, at, actor, source, entity, entity_id, before, after, reason) VALUES (?, ?, ?, ?, 'tool', ?, 'x', ?, ?, ?)`,
      `chg_${Math.random()}`, bob, new Date().toISOString(), actor, entity, JSON.stringify(before), JSON.stringify(after), reason);
  };
  /** A block of a Todo on an open board, so the Todo marks nobody. */
  const blockOf = async (reason: string): Promise<string> => {
    const todoId = await createTodo({ title: "Release", department: "platform" });
    await expectStatus(call("PATCH", `/api/work-items/${todoId}/schedule`, { owner: bob, expectedVersion: 1 }), 200);
    sql(`INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, run_id, reason, version, created_at, updated_at)
      VALUES ('blk_words', ?, ?, ?, ?, 'placer', 0, 0, NULL, ?, 1, '', '')`, todoId, bob, SPAN.start, SPAN.end, reason);
    return todoId;
  };
  const schedule = (name: string) => sql("INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES ('sch_words', ?, ?, NULL, '{}', '', '')", bob, name);
  const PLACED = "Earliest free time in Work hours, due Fri 8 Jan";
  const moved = { todoId: "", ...SPAN };

  it("marks one told a title by the answer to its own write", async () => {
    grantEmployee(h.db, "attic", "route-worker");
    const agent = await session();
    const id = /busy_\w+/.exec(await busy(agent, bob))![0];
    expect(marks(agent)).toEqual([]);
    // Bob names it, and the agent moves it.
    sql("UPDATE calendar_busy_blocks SET title = 'Biopsy results' WHERE id = ?", id);
    const told = await agent.calendar({ op: "busy", args: { id, start: at(TUESDAY, "11:00"), end: at(TUESDAY, "12:00") } });
    expect(told).toContain("Biopsy results");
    expect(told).toContain('PRIVATE BOARD "attic"');
    expect(marks(agent)).toEqual(["attic"]);
    expect(await refusal(send(agent, "POST", "/api/work-items", { title: "Biopsy results", department: "platform" }))).toBeUndefined();
  });

  it("marks one told a reason that way, or a schedule's name by a block's", async () => {
    grantEmployee(h.db, "attic", "route-worker");
    const agent = await session();
    const id = /busy_\w+/.exec(await busy(agent, bob))![0];
    sql("UPDATE calendar_busy_blocks SET reason = 'after the biopsy' WHERE id = ?", id);
    await expectStatus(send(agent, "PATCH", `/api/calendar/busy/${id}`, { bufferAfterMin: 10 }), 200);
    expect(marks(agent)).toEqual(["attic"]);

    await blockOf("Earliest free time in Chemo weeks");
    const plain = await session();
    await expectStatus(send(plain, "PATCH", "/api/calendar/blocks/blk_words", { pinned: true }), 200);
    expect(marks(plain)).toEqual([]);
    schedule("Chemo weeks");
    const other = await session();
    await expectStatus(send(other, "PATCH", "/api/calendar/blocks/blk_words", { pinned: false }), 200);
    expect(marks(other)).toEqual(["attic"]);
  });

  it("marks one offered to free busy time by its title", async () => {
    const { updateOwnerSettings } = await import("../../store.js");
    updateOwnerSettings(h.db, bob, { enabled: true }, h.services().config);
    try {
      const todoId = await createTodo({ title: "Report", department: "platform", dueAt: at(TUESDAY, "12:00") });
      await expectStatus(call("PATCH", `/api/work-items/${todoId}/schedule`, { owner: bob, estimateMin: 60, autoSchedule: true, expectedVersion: 1 }), 200);
      sql(`INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, created_by, created_at, updated_at)
        VALUES ('busy_all', ?, NULL, ?, ?, 0, 'x', '', '')`, bob, at(MONDAY, "08:00"), at(TUESDAY, "12:00"));
      const url = `/api/work-items/${todoId}/deadline-fixes`;
      const offered = (await expectStatus(call("GET", url, undefined, (await session({ employee: null, actsFor: bob })).headers), 200)).fixes;
      expect(offered).toContainEqual(expect.objectContaining({ kind: "free_block", busyId: "busy_all" }));
      expect(await marksAfter(url)).toEqual([]);
      sql("UPDATE calendar_busy_blocks SET title = 'Surgery' WHERE id = 'busy_all'");
      expect(await marksAfter(url)).toEqual(["attic"]);
    } finally {
      sql("DELETE FROM calendar_owners WHERE owner = ?", bob);
    }
  });

  it.each<[string, () => unknown, number]>([
    ["why a day is closed", () => sql("INSERT INTO calendar_day_overrides (owner, date, kind, ranges, reason, created_by, created_at) VALUES (?, ?, 'off', '[]', 'surgery', 'x', '')", bob, TUESDAY), 0],
    ["a schedule's name", () => schedule("Chemo weeks"), 0],
    ["why somebody moved a block", () => blockOf(PLACED).then((todoId) => change("employee:route-worker", "before surgery", { entity: "block", after: { ...moved, todoId } })), 0],
    ["a schedule the placer names, though it is called something else since", () => {
      change("employee:route-worker", null, { entity: "schedule", before: { name: "Chemo weeks" }, after: { name: "Work hours" } });
      return blockOf("Re-planned; earliest free time in Chemo weeks");
    }, 0],
    ["a name a schedule had", () => change("employee:route-worker", null, { entity: "schedule", before: { name: "Chemo weeks" }, after: { name: "Work hours" } }), 1],
    ["why somebody changed something", () => change("employee:route-worker", "surgery"), 1],
    ["a title busy time had", () => change("employee:route-worker", null, { before: { title: "Surgery" }, after: null }), 1],
  ])("marks one told %s", async (_what, arrange, view) => {
    await arrange();
    expect(await marksAfter(views()[view]!)).toEqual(["attic"]);
  });

  it("marks none for what the calendar says of itself: where the placer put a block, or that it was moved by hand", async () => {
    const todoId = await blockOf(PLACED);
    change("placer", PLACED, { entity: "block", after: { ...moved, todoId } });
    for (const url of views()) expect(await marksAfter(url), url).toEqual([]);
    for (const reason of ["Placed by hand", "Moved by hand", "Undone", "Re-planned from now", "Skipped 2027-01-04"]) change("employee:route-worker", reason, { entity: "block", after: { ...moved, todoId } });
    for (const url of views()) expect(await marksAfter(url), url).toEqual([]);
    // The same row naming a schedule somebody named does.
    change("employee:route-worker", null, { entity: "schedule", before: { name: "Chemo weeks" }, after: null });
    h.db.exec("UPDATE calendar_changes SET at = '2020' WHERE entity = 'schedule'");
    change("placer", "Overlapped days off; earliest free time in Chemo weeks", { entity: "block", after: { ...moved, todoId } });
    expect(await marksAfter(`${views()[1]!}&limit=1`)).toEqual(["attic"]);
  });

  it("marks the scheduler's run, and so whoever it tells", async () => {
    await busy(await session({ employee: null, actsFor: bob }), bob, { title: "Surgery" });
    const { runContext } = await import("../../runs/context.js");
    const run = await session({ employee: null });
    runContext({ db: h.db, owner: bob, runId: "run_1", sessionId: run.id, config: {}, now: Date.now() });
    expect(marks(run)).toEqual(["attic"]);
  });
});
