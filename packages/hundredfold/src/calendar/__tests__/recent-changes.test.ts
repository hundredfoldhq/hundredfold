import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, makePrivate, markSession } from "./private-boards-fixture.js";
import {
  at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, schedule, settle, spans, startCalendar, stopCalendar,
} from "./placement-harness.js";

/** FR-072: what anyone but a calendar's owner changed on it is listed for them, and can be put back as it was. */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let identity: typeof import("../../mcp/identity.js");
let agent: Record<string, string>;

const TUESDAY = "2027-01-05";

function toolCaller(employee = "route-worker"): Record<string, string> {
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
}

beforeAll(async () => {
  ({ db, registry } = await startCalendar());
  identity = await import("../../mcp/identity.js");
  agent = toolCaller();
}, 60_000);
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
});

interface Change {
  id: string; actor: string; source: string; entity: string; entityId: string; reason: string | null; undoable: boolean;
  todoId?: string; title?: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null;
}

const changes = async (query = "source=tool", who: Record<string, string> = {}): Promise<Change[]> =>
  (await expectStatus(call("GET", `/api/calendar/changes?owner=@operator&${query}`, undefined, who), 200)).changes;
const undo = (id: string, who: Record<string, string> = {}) => call("POST", `/api/calendar/changes/${id}/undo`, {}, who);
const latest = async (entity: string): Promise<Change> => (await changes()).find((change) => change.entity === entity)!;
const asAgent = (method: string, url: string, body: Record<string, unknown>, status = 200) =>
  expectStatus(call(method, url, body, agent), status);
/** An agent that acts for the operator, which is who may write a calendar's settings, schedules among them (call 12). */
async function asOperatorsAgent(method: string, url: string, body: Record<string, unknown>) {
  const headers = toolCaller();
  const { recordRequester, startedRequester } = await import("../privacy/requesters.js");
  recordRequester(db, headers[identity.CALLER_SESSION_HEADER]!, startedRequester(undefined));
  return expectStatus(call(method, url, body, headers), 200);
}
const busyBody = { owner: "@operator", title: "Roofer", start: at(TUESDAY, "09:00"), end: at(TUESDAY, "10:00") };

describe("the list", () => {
  it("holds what others changed, newest first, and not what the owner did", async () => {
    await expectStatus(call("POST", "/api/calendar/busy", { ...busyBody, title: "Mine" }), 201);
    const made = await asAgent("POST", "/api/calendar/busy", { ...busyBody, reason: "you asked for it" }, 201);
    vi.setSystemTime(new Date(at(MONDAY, "08:05")));
    await asAgent("PATCH", `/api/calendar/busy/${made.busy.id}`, { title: "Roofer, again" });
    const listed = await changes("limit=10");
    expect(listed.map((change) => [change.entity, change.entityId, change.before?.title ?? null, change.after?.title ?? null])).toEqual([
      ["busy", made.busy.id, "Roofer", "Roofer, again"], ["busy", made.busy.id, null, "Roofer"],
    ]);
    expect(Object.keys(listed[1]!)).toEqual(["id", "at", "actor", "source", "entity", "entityId", "before", "after", "reason", "undoable"]);
    expect(listed[1]).toMatchObject({ actor: "employee:route-worker", source: "tool", reason: "you asked for it", undoable: false });
    expect(await changes("limit=1")).toHaveLength(1);
    expect(await changes(`since=${at(MONDAY, "08:02")}`)).toHaveLength(1);
  });

  it("holds the placer's moves too, which nobody undoes one by one", async () => {
    const id = await planned("placed", { estimateMin: 60 });
    await blocksOf(id);
    const [move] = await changes("source=placer");
    expect(move).toMatchObject({ actor: "placer", entity: "block", todoId: id, title: "placed", undoable: false });
    const refused = await undo(move!.id);
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_change_not_undoable"]);
  });

  it("refuses a query it cannot read", async () => {
    for (const query of ["limit=0", "limit=201", "limit=x", "since=soon", "source=gossip"]) {
      expect([query, (await call("GET", `/api/calendar/changes?${query}`)).status]).toEqual([query, 400]);
    }
  });

  it("is only for who may use the calendar", async () => {
    expect((await call("GET", "/api/calendar/changes?owner=user:usr_000000000000", undefined, agent)).status).toBe(403);
    expect((await undo("chg_nothing")).status).toBe(404);
  });
});

describe("undo", () => {
  it("puts busy time back through adding, changing and removing it", async () => {
    const titles = () => db.prepare("SELECT title FROM calendar_busy_blocks").pluck().all();
    const { busy } = await asAgent("POST", "/api/calendar/busy", busyBody, 201);
    vi.setSystemTime(new Date(at(MONDAY, "08:01")));
    await asAgent("PATCH", `/api/calendar/busy/${busy.id}`, { title: "Plumber", repeat: { freq: "weekly", days: ["tue"] } });
    vi.setSystemTime(new Date(at(MONDAY, "08:02")));
    await asAgent("DELETE", `/api/calendar/busy/${busy.id}`, {});
    const [removed, changed, added] = await changes();
    expect([removed, changed, added].map((change) => change!.undoable)).toEqual([true, false, false]);
    await expectStatus(undo(removed!.id), 200);
    expect(titles()).toEqual(["Plumber"]);
    expect((await undo(removed!.id)).body.code).toBe("calendar_change_superseded");
    await expectStatus(undo(changed!.id), 200);
    expect(titles()).toEqual(["Roofer"]);
    expect(db.prepare("SELECT repeat FROM calendar_busy_blocks").pluck().get()).toBeNull();
    await expectStatus(undo(added!.id), 200);
    expect(titles()).toEqual([]);
    // Undoing is the owner's own change, so it is not listed as somebody else's.
    expect((await changes("limit=50")).every((change) => change.actor === "employee:route-worker")).toBe(true);
  });

  it("puts a day's hours back", async () => {
    await expectStatus(call("PUT", `/api/calendar/overrides/${TUESDAY}`, { kind: "start_later", ranges: [["11:00", "24:00"]] }), 200);
    await asAgent("PUT", `/api/calendar/overrides/${TUESDAY}`, { owner: "@operator", kind: "off" });
    await expectStatus(undo((await latest("override")).id), 200);
    const { overrides } = await expectStatus(call("GET", `/api/calendar?from=${TUESDAY}&to=${TUESDAY}`), 200);
    expect(overrides).toEqual([expect.objectContaining({ kind: "start_later", ranges: [["11:00", "24:00"]] })]);
  });

  it("puts a moved block, its pin and its done time back, and takes an added one away", async () => {
    const id = await planned("report", { estimateMin: 60 });
    const [placed] = await blocksOf(id);
    await asAgent("PATCH", `/api/calendar/blocks/${placed!.id}`, { start: at(TUESDAY, "14:00"), doneMin: 30 });
    const [moved] = await blocksOf(id);
    expect([spans([moved!]), moved!.pinned]).toEqual([["05 14:00-15:00"], true]);
    const progress = () => db.prepare("SELECT progress_min FROM todo_schedule WHERE todo_id = ?").pluck().get(id);
    expect(progress()).toBe(30);
    await expectStatus(undo((await latest("block")).id), 200);
    const back = db.prepare('SELECT "start", pinned, source, done_min FROM calendar_work_blocks WHERE id = ?').get(placed!.id);
    expect(back).toEqual({ start: placed!.start, pinned: 0, source: "placer", done_min: 0 });
    expect(progress()).toBe(0);

    const { block } = await asAgent("POST", "/api/calendar/blocks", { owner: "@operator", todoId: id, start: at(TUESDAY, "16:00"), end: at(TUESDAY, "17:00") }, 201);
    const added = (await changes()).find((change) => change.entityId === block.id)!;
    await expectStatus(undo(added.id), 200);
    expect(db.prepare("SELECT 1 FROM calendar_work_blocks WHERE id = ?").get(block.id)).toBeUndefined();
  });

  const blockOn = async (id: string, from = "16:00", to = "17:00") =>
    (await expectStatus(call("POST", "/api/calendar/blocks", { todoId: id, start: at(TUESDAY, from), end: at(TUESDAY, to) }), 201)).block;
  const superseded = async (id: string) => {
    expect((await changes()).find((change) => change.id === id)!.undoable).toBe(false);
    const again = await undo(id);
    expect([again.status, again.body.code]).toEqual([409, "calendar_change_superseded"]);
  };

  it("brings a removed block back once, as the block it was, and not again once its owner removes it", async () => {
    const id = await createTodo({ title: "one of it" });
    const block = await blockOn(id);
    await asAgent("DELETE", `/api/calendar/blocks/${block.id}`, {});
    const removed = await latest("block");
    const stored = () => db.prepare('SELECT id, "start", pinned, version FROM calendar_work_blocks WHERE todo_id = ?').all(id);
    await expectStatus(undo(removed.id), 200);
    expect(stored()).toEqual([{ id: block.id, start: block.start, pinned: 1, version: 3 }]);
    await superseded(removed.id);
    await expectStatus(call("DELETE", `/api/calendar/blocks/${block.id}`, {}), 200);
    await superseded(removed.id);
    expect(stored()).toEqual([]);
  });

  it("does not take back a second time what its owner has since done again", async () => {
    const off = { kind: "off" };
    await asAgent("PUT", `/api/calendar/overrides/${TUESDAY}`, { owner: "@operator", ...off });
    const change = await latest("override");
    await expectStatus(undo(change.id), 200);
    await expectStatus(call("PUT", `/api/calendar/overrides/${TUESDAY}`, off), 200);
    await superseded(change.id);
    // The same done again by somebody else is a change of its own.
    await expectStatus(call("DELETE", `/api/calendar/overrides/${TUESDAY}`, {}), 200);
    vi.setSystemTime(new Date(at(MONDAY, "08:05")));
    await asAgent("PUT", `/api/calendar/overrides/${TUESDAY}`, { owner: "@operator", ...off });
    await expectStatus(undo((await latest("override")).id), 200);
  });

  describe("done time marked on a block", () => {
    const state = (id: string) => db.prepare(`SELECT ts.progress_min AS progress, b.done_min AS done FROM todo_schedule ts
      JOIN calendar_work_blocks b ON b.todo_id = ts.todo_id WHERE ts.todo_id = ?`).get(id);
    const fields = {
      "a planned block": { estimateMin: 120, minChunkMin: 120, progressMin: 30 },
      "a fixed block": { progressMin: 30, fixedStart: at(TUESDAY, "09:00"), fixedDurationMin: 60 },
    };

    it.each([
      ["a planned block", "block", "todo_schedule"], ["a planned block", "todo_schedule", "block"],
      ["a fixed block", "block", "todo_schedule"], ["a fixed block", "todo_schedule", "block"],
    ] as const)("goes back with the Todo's progress, once: %s, by its %s change", async (kind, first, second) => {
      const id = kind === "a planned block" ? await planned("marked", fields[kind]) : await createTodo({ title: "marked" });
      if (kind === "a fixed block") await schedule(id, fields[kind]);
      const [block] = await blocksOf(id);
      await asAgent("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 15 });
      expect(state(id)).toEqual({ progress: 45, done: 15 });
      const rows = await changes();
      const named = (entity: string) => rows.find((change) => change.entity === entity)!;
      expect([named(first).undoable, named(second).undoable]).toEqual([true, true]);
      await expectStatus(undo(named(first).id), 200);
      expect(state(id)).toEqual({ progress: 30, done: 0 });
      await superseded(named(second).id);
      await superseded(named(first).id);
      expect(state(id)).toEqual({ progress: 30, done: 0 });
    });

    it("takes off only what it added, when the Todo has gained progress since or had less to lose", async () => {
      const id = await planned("both", fields["a planned block"]);
      const [block] = await blocksOf(id);
      await asAgent("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 15 });
      const marked = await latest("block");
      await schedule(id, { progressMin: 60 });
      await expectStatus(undo(marked.id), 200);
      expect(state(id)).toEqual({ progress: 45, done: 0 });

      await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 40 }), 200);
      await schedule(id, { progressMin: 10 });
      vi.setSystemTime(new Date(at(MONDAY, "08:05")));
      await asAgent("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 0 });
      expect(state(id)).toEqual({ progress: 0, done: 0 });
      await expectStatus(undo((await latest("block")).id), 200);
      expect(state(id)).toEqual({ progress: 10, done: 40 });
    });

    it("is not mistaken for progress set on the Todo itself", async () => {
      const id = await planned("apart", fields["a planned block"]);
      const [block] = await blocksOf(id);
      await asAgent("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: true });
      const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
      await asAgent("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, progressMin: 50 });
      await expectStatus(undo((await latest("todo_schedule")).id), 200);
      expect(state(id)).toEqual({ progress: 30, done: 0 });
      expect(db.prepare("SELECT pinned FROM calendar_work_blocks WHERE id = ?").pluck().get(block!.id)).toBe(1);
    });

    it("is not mistaken for progress set just after it, when it had none to take with it", async () => {
      const id = await createTodo({ title: "by hand" });
      const block = await blockOn(id);
      await expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { doneMin: 20 }), 200);
      await schedule(id, { progressMin: 0 });
      await asAgent("PATCH", `/api/calendar/blocks/${block.id}`, { doneMin: 0 });
      vi.setSystemTime(new Date(at(MONDAY, "08:05")));
      const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
      await asAgent("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, progressMin: 50 });
      await expectStatus(undo((await latest("todo_schedule")).id), 200);
      expect(state(id)).toEqual({ progress: 0, done: 0 });
    });
  });

  it("does not bring a block back for a Todo that has left the calendar", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const { id: userId } = createUser(db, { email: "pat@example.test", displayName: "pat", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    upsertGrant(db, { userId, department: "platform", role: "collaborator", grantedBy: "@operator" });
    const id = await createTodo({ title: "leaving", department: "platform" });
    await asAgent("DELETE", `/api/calendar/blocks/${(await blockOn(id)).id}`, {});
    const removed = await latest("block");
    expect(removed.undoable).toBe(true);
    const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: `user:${userId}`, expectedVersion: version }), 200);
    await superseded(removed.id);
    expect(db.prepare("SELECT COUNT(*) FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(id)).toBe(0);

    // Nor is a Todo's schedule put back by a session its new calendar is closed to (plan call C36).
    const sized = await createTodo({ title: "sized, leaving", department: "platform" });
    const before = await expectStatus(call("GET", `/api/work-items/${sized}/schedule`), 200);
    await asAgent("PATCH", `/api/work-items/${sized}/schedule`, { expectedVersion: before.version, estimateMin: 60 });
    const change = (await changes()).find((row) => row.entityId === sized)!;
    const now = await expectStatus(call("GET", `/api/work-items/${sized}/schedule`), 200);
    await expectStatus(call("PATCH", `/api/work-items/${sized}`, { humanAssignee: `user:${userId}`, expectedVersion: now.version }), 200);
    const refused = await undo(change.id, agent);
    expect([refused.status, refused.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    expect(db.prepare("SELECT estimate_min FROM todo_schedule WHERE todo_id = ?").pluck().get(sized)).toBe(60);
    await expectStatus(undo(change.id), 200);
  });

  it("does not bring a block back for a Todo that is closed", async () => {
    const id = await createTodo({ title: "closing" });
    const { block } = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: id, start: at(TUESDAY, "16:00"), end: at(TUESDAY, "17:00") }), 201);
    await asAgent("DELETE", `/api/calendar/blocks/${block.id}`, {});
    const removed = await latest("block");
    expect(removed.undoable).toBe(true);
    db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(id);
    expect((await latest("block")).undoable).toBe(false);
    expect((await undo(removed.id)).status).toBe(409);
  });

  it("puts a Todo's scheduling fields back with the mark its estimate had, as a new version", async () => {
    const id = await createTodo({ title: "sized" });
    await schedule(id, { estimateMin: 60, fixedStart: at(TUESDAY, "09:00"), fixedDurationMin: 60 });
    const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
    await asAgent("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, estimateMin: 120, fixedStart: null });
    const change = await latest("todo_schedule");
    expect(change).toMatchObject({ todoId: id, title: "sized", undoable: true });
    await expectStatus(undo(change.id), 200);
    expect(await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).toMatchObject({
      estimateMin: 60, estimateKind: "confirmed", fixedStart: at(TUESDAY, "09:00"), fixedDurationMin: 60, version: version + 2,
    });
  });

  it("puts a schedule back, and not over another of its name", async () => {
    const { schedule: mornings } = await asOperatorsAgent("PUT", "/api/calendar/schedules/mornings", { owner: "@operator", name: "Mornings", weekly: { mon: [["08:00", "10:00"]] } });
    expect(mornings.id).toBe("mornings");
    await asOperatorsAgent("DELETE", "/api/calendar/schedules/mornings", {});
    const removed = await latest("schedule");
    await expectStatus(call("PUT", "/api/calendar/schedules/other", { name: "Mornings", weekly: { tue: [["08:00", "10:00"]] } }), 200);
    expect((await undo(removed.id)).body.code).toBe("calendar_schedule_name_taken");
    await expectStatus(call("DELETE", "/api/calendar/schedules/other", {}), 200);
    await expectStatus(undo(removed.id), 200);
    expect(db.prepare("SELECT name FROM calendar_schedules WHERE id = 'mornings'").pluck().get()).toBe("Mornings");
    await expectStatus(call("DELETE", "/api/calendar/schedules/mornings", {}), 200);
  });

  it("is not for a session detached from the Todo it is about", async () => {
    const { linkSession } = await import("../../work-items/store.js");
    const { detachSessionFromTodo } = await import("../../work-items/todo-detachments.js");
    const id = await createTodo({ title: "taken off it" });
    const block = await blockOn(id);
    await asAgent("DELETE", `/api/calendar/blocks/${block.id}`, {});
    const worker = toolCaller();
    const sessionId = worker[identity.CALLER_SESSION_HEADER]!;
    linkSession(id, sessionId, "operator");
    detachSessionFromTodo({ todoId: id, sessionId, by: "operator" });
    const removed = await latest("block");
    const refused = await undo(removed.id, worker);
    expect([refused.status, refused.body.code]).toEqual([403, "SESSION_DETACHED_FROM_TODO"]);
    expect(await blocksOf(id)).toEqual([]);
    await expectStatus(undo(removed.id, agent), 200);
  });

  it("does not take away a schedule that open Todos use", async () => {
    await asOperatorsAgent("PUT", "/api/calendar/schedules/late", { owner: "@operator", name: "Late", weekly: { mon: [["18:00", "20:00"]] } });
    const made = await latest("schedule");
    const id = await createTodo({ title: "in the evening" });
    await schedule(id, { scheduleId: "late" });
    const refused = await undo(made.id);
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_schedule_in_use"]);
    expect(db.prepare("SELECT name FROM calendar_schedules WHERE id = 'late'").pluck().get()).toBe("Late");
    await schedule(id, { scheduleId: null });
    await expectStatus(undo(made.id), 200);
    expect(db.prepare("SELECT 1 FROM calendar_schedules WHERE id = 'late'").get()).toBeUndefined();
  });

  it("leaves what has changed since alone", async () => {
    const { busy } = await asAgent("POST", "/api/calendar/busy", busyBody, 201);
    await asAgent("PATCH", `/api/calendar/busy/${busy.id}`, { title: "Plumber" });
    const change = (await changes()).find((row) => row.before !== null)!;
    await expectStatus(call("PATCH", `/api/calendar/busy/${busy.id}`, { title: "Electrician" }), 200);
    expect((await undo(change.id)).body.code).toBe("calendar_change_superseded");
    expect(db.prepare("SELECT title FROM calendar_busy_blocks").pluck().get()).toBe("Electrician");
  });

  it("is what the repair service hears of, so the plan follows", async () => {
    const id = await planned("around", { estimateMin: 60 });
    await asAgent("PUT", `/api/calendar/overrides/${MONDAY}`, { owner: "@operator", kind: "off" });
    expect(spans(await blocksOf(id))).toEqual(["05 09:00-10:00"]);
    await expectStatus(undo((await latest("override")).id), 200);
    await settle();
    expect(db.prepare("SELECT COUNT(*) FROM calendar_day_overrides").pluck().get()).toBe(0);
  });
});

describe("a change about a private board's Todo", () => {
  async function privateChange() {
    makePrivate(db, "home");
    const id = await createTodo({ title: "zebrafish deed", department: "home" });
    const insider = toolCaller();
    const { recordRequester } = await import("../privacy/requesters.js");
    recordRequester(db, insider[identity.CALLER_SESSION_HEADER]!, { person: "@operator", source: "started", scopeBoard: null });
    const { block } = await expectStatus(call("POST", "/api/calendar/blocks",
      { owner: "@operator", todoId: id, start: at(TUESDAY, "16:00"), end: at(TUESDAY, "17:00") }, insider), 201);
    const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
    await expectStatus(call("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, estimateMin: 45 }, insider), 200);
    return { id, block, insider };
  }

  it("is neither listed for, nor undone by, someone off the board", async () => {
    const { id } = await privateChange();
    const all = await changes();
    expect(all.map((change) => change.todoId)).toEqual([id, id]);
    const outside = await call("GET", "/api/calendar/changes?owner=@operator", undefined, agent);
    expect([outside.status, outside.body.changes]).toEqual([200, []]);
    expect(JSON.stringify(outside.body)).not.toMatch(/zebrafish|privateNotice/);
    for (const change of all) expect((await undo(change.id, agent)).status).toBe(404);
  });

  it("marks the session given it, and opens the answer with the notice", async () => {
    const { id } = await privateChange();
    const reader = toolCaller();
    const { recordRequester } = await import("../privacy/requesters.js");
    recordRequester(db, reader[identity.CALLER_SESSION_HEADER]!, { person: "@operator", source: "started", scopeBoard: null });
    const reply = await expectStatus(call("GET", "/api/calendar/changes?owner=@operator", undefined, reader), 200);
    expect(Object.keys(reply)[0]).toBe("privateNotice");
    expect(reply.changes[0].todoId).toBe(id);
    expect(db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(reader[identity.CALLER_SESSION_HEADER])).toEqual(["home"]);
  });

  it("gives a run's words only to who is on every private board its session carries", async () => {
    makePrivate(db, "home");
    const session = registry.createSession({ engine: "codex", source: "cron", sourceRef: "cron:run" } as never).id;
    markSession(db, session, "home");
    const todo = await createTodo({ title: "open" });
    db.prepare(`INSERT INTO calendar_runs (id, owner, "trigger", status, session_id, started_at, fingerprint) VALUES ('run_x', '@operator', 'manual', 'applied', ?, ?, 'f')`)
      .run(session, at(MONDAY, "08:00"));
    (await import("../runs/store.js")).recordRunTodos(db, "run_x", [todo]);
    const { commitChangeSet } = await import("../changes.js");
    const image = { todoId: todo, start: at(TUESDAY, "09:00"), end: at(TUESDAY, "10:00"), reason: "zebrafish first" };
    commitChangeSet(db, "@operator", { actor: "run:run_x", source: "run" }, (set) => set.record("block", "blk_x", null, image, "zebrafish first"));
    const [own] = await changes("source=run");
    expect([own!.reason, own!.undoable, own!.after]).toEqual(["zebrafish first", false, expect.not.objectContaining({ reason: expect.anything() })]);
    const [outside] = await changes("source=run", agent);
    expect([outside!.todoId, outside!.reason]).toEqual([todo, null]);
  });
});

describe("a change to a repeating Todo", () => {
  const TITLE = "zebrafish ledger";
  const series = (extra: Record<string, unknown> = {}) => ({
    owner: "@operator", board: "home", template: { title: TITLE }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY, leadMin: 0, ...extra,
  });
  /** Acting for the operator, so on the boards the operator is on. */
  async function insider() {
    const who = toolCaller();
    const { recordRequester } = await import("../privacy/requesters.js");
    recordRequester(db, who[identity.CALLER_SESSION_HEADER]!, { person: "@operator", source: "started", scopeBoard: null });
    return who;
  }
  const marksOf = (who: Record<string, string>) =>
    db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(who[identity.CALLER_SESSION_HEADER]);
  const make = async (body: Record<string, unknown>, who: Record<string, string>) =>
    (await expectStatus(call("POST", "/api/calendar/series", body, who), 201)).series;

  beforeEach(() => {
    for (const table of ["calendar_series", "calendar_occurrences"]) db.prepare(`DELETE FROM ${table}`).run();
    makePrivate(db, "home");
  });

  it("marks the session a private one's title reaches, and opens the answer with the notice", async () => {
    // It starts next week, so it has made no Todo that could give it away.
    await make(series({ startsOn: "2027-01-11" }), await insider());
    const reader = await insider();
    const reply = await expectStatus(call("GET", "/api/calendar/changes?owner=@operator&source=tool", undefined, reader), 200);
    expect(reply.changes.map((change: Change) => [change.entity, (change.after?.template as { title: string }).title])).toEqual([["series", TITLE]]);
    expect(reply.changes[0].todoId).toBeUndefined();
    expect([Object.keys(reply)[0], reply.privateNotice]).toEqual(["privateNotice", expect.stringContaining('"home"')]);
    expect(marksOf(reader)).toEqual(["home"]);
  });

  it("does so for the board it was on before, as for the one it is on", async () => {
    const made = await make(series({ startsOn: "2027-01-11" }), await insider());
    await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { board: "platform", confirm: true }), 200);
    const { commitChangeSet } = await import("../changes.js");
    db.prepare("DELETE FROM calendar_changes").run();
    commitChangeSet(db, "@operator", { actor: "employee:route-worker", source: "tool" }, (set) =>
      set.record("series", made.id, { board: "home", template: { title: TITLE } }, { board: "platform", template: { title: "open" } }));
    const reader = await insider();
    expect((await expectStatus(call("GET", "/api/calendar/changes?owner=@operator", undefined, reader), 200)).privateNotice).toContain('"home"');
    expect(marksOf(reader)).toEqual(["home"]);
    expect(await changes("limit=50", agent)).toEqual([]);
  });

  it("does so for the series themselves, before they have made any Todo", async () => {
    await make(series({ startsOn: "2027-01-11" }), await insider());
    const reader = await insider();
    const reply = await expectStatus(call("GET", "/api/calendar/series?owner=@operator&board=home", undefined, reader), 200);
    expect([Object.keys(reply)[0], reply.series[0].template.title]).toEqual(["privateNotice", TITLE]);
    expect(marksOf(reader)).toEqual(["home"]);
  });

  it("is not shown to a session off its board, and an open one marks nobody", async () => {
    await make(series({ startsOn: "2027-01-11" }), await insider());
    await make(series({ board: "platform", template: { title: "open" }, startsOn: "2027-01-11" }), agent);
    const outside = await expectStatus(call("GET", "/api/calendar/changes?owner=@operator&source=tool", undefined, agent), 200);
    expect(outside.changes.map((change: Change) => (change.after?.template as { title: string }).title)).toEqual(["open"]);
    expect(outside.privateNotice).toBeUndefined();
    expect(marksOf(agent)).toEqual([]);
  });

  it("lists a skipped occurrence as its Todo's, to who may read that Todo, and is put back by nobody", async () => {
    const who = await insider();
    const todoId = (await make(series(), who)).occurrences[0].todoId as string;
    await expectStatus(call("POST", `/api/calendar/occurrences/${todoId}/skip`, { reason: "zebrafish are away" }, { ...who, "content-length": "1" }), 200);
    const skipped = (await changes()).find((change) => change.after?.skipped === todoId)!;
    expect(skipped).toMatchObject({ entity: "series", todoId, title: TITLE, reason: "zebrafish are away", undoable: false });
    const refused = await undo(skipped.id);
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_change_not_undoable"]);
    expect(await changes("limit=50", agent)).toEqual([]);
    const reader = await insider();
    expect((await expectStatus(call("GET", "/api/calendar/changes?owner=@operator", undefined, reader), 200)).privateNotice).toContain('"home"');
  });

  it("gives no reason for a skip by hand that came without one", async () => {
    const who = await insider();
    const todoId = (await make(series(), who)).occurrences[0].todoId as string;
    await expectStatus(call("POST", `/api/calendar/occurrences/${todoId}/skip`, {}, { ...who, "content-length": "1" }), 200);
    expect((await changes()).find((change) => change.after?.skipped === todoId)).toMatchObject({ reason: null });
  });

  it("does not name the private board a skipped Todo was on to a reader of the open one it is on now", async () => {
    const who = await insider();
    const todoId = (await make(series(), who)).occurrences[0].todoId as string;
    await expectStatus(call("POST", `/api/calendar/occurrences/${todoId}/skip`, {}, who), 200);
    db.prepare("UPDATE work_items SET department = 'platform' WHERE id = ?").run(todoId);
    const reply = await expectStatus(call("GET", "/api/calendar/changes?owner=@operator&source=tool", undefined, agent), 200);
    expect(reply.changes).toEqual([expect.objectContaining({ todoId, after: expect.objectContaining({ skipped: todoId }) })]);
    expect(JSON.stringify(reply)).not.toContain('"home"');
  });

  it("lists a Todo it made once, as that Todo's, and not again as the series'", async () => {
    const made = await make(series({ board: "platform", template: { title: "open" } }), agent);
    const todoId = made.occurrences[0].todoId as string;
    const listed = (await changes("source=api")).filter((change) => change.todoId === todoId);
    expect(listed.map((change) => [change.entity, change.actor, change.title, change.undoable])).toEqual([["todo_schedule", "calendar", "open", false]]);
  });

  it("says what to do instead of undoing it, for an edit, a skip and a deletion (plan call C40)", async () => {
    const made = await make(series({ board: "platform", template: { title: "open" } }), agent);
    const url = `/api/calendar/series/${made.id}`;
    await expectStatus(call("PATCH", url, { template: { title: "opened" } }, agent), 200);
    await expectStatus(call("POST", `/api/calendar/occurrences/${made.occurrences[0].todoId}/skip`, {}, agent), 200);
    await expectStatus(call("DELETE", url, {}, agent), 200);
    const why = async (kind: (change: Change) => unknown) => {
      const refused = await undo((await changes()).find((change) => change.entity === "series" && kind(change))!.id);
      return [refused.status, refused.body.code, /: (.*)/.exec(refused.body.error)![1]];
    };
    const refusal = (instead: string) => [409, "calendar_change_not_undoable", instead];
    expect(await why(({ before, after }) => before && !after!.ended)).toEqual(refusal("edit the repeating Todo instead"));
    expect(await why(({ after }) => after!.skipped)).toEqual(refusal("open the skipped Todo again instead, and the repeating Todo leaves it open"));
    expect(await why(({ after }) => after!.ended)).toEqual(refusal("make it again instead"));
  });

  it("tells a Todo closed with its repeating one from a skip, on the Todo's record and in the list", async () => {
    const made = await make(series({ board: "platform", template: { title: "open" } }), agent);
    const todoId = made.occurrences[0].todoId as string;
    expect(await expectStatus(call("DELETE", `/api/calendar/series/${made.id}?closeOpen=true`, undefined, agent), 200)).toMatchObject({ closed: 1 });
    const detail = db.prepare("SELECT detail FROM work_item_events WHERE work_item_id = ? AND to_status = 'cancelled'").pluck().get(todoId) as string;
    expect(JSON.parse(detail)).toMatchObject({ closedWithSeries: true });
    expect(JSON.parse(detail)).not.toHaveProperty("skipped");
    const closed = (await changes()).find((change) => change.todoId === todoId && change.entity === "series")!;
    expect(closed).toMatchObject({ title: "open", undoable: false, after: { closedWithSeries: todoId, outcome: "skipped_by_person" } });
    expect(closed.after).not.toHaveProperty("skipped");
    const refused = await undo(closed.id);
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_change_not_undoable"]);
    expect(refused.body.error).toContain("make the repeating Todo again instead");
  });

  describe("the way back from a skip: its owner opens the Todo again (plan call C40)", () => {
    const occurrences = (seriesId: string) =>
      db.prepare("SELECT o.period_start, w.status, o.outcome FROM calendar_occurrences o JOIN work_items w ON w.id = o.todo_id WHERE o.series_id = ? ORDER BY 1").raw().all(seriesId);
    /** The gateway's sweep, at each of these times, as the hourly job and a restart ask for it. */
    async function sweepAt(...times: string[]) {
      const { sweepSeries } = await import("../series.js");
      const { context } = await import("../../gateway/__tests__/todo-route-harness.js");
      for (const time of times) {
        vi.setSystemTime(new Date(time));
        sweepSeries(db, context.getConfig(), Date.parse(time));
      }
    }

    it.each(["must_do", "skippable"])("keeps it open, and makes no second one for its day, for a %s series", async (kind) => {
      const { settle } = await import("./placement-harness.js");
      const made = await make(series({ board: "platform", template: { title: "open" }, kind }), agent);
      const todoId = made.occurrences[0].todoId as string;
      await expectStatus(call("POST", `/api/calendar/occurrences/${todoId}/skip`, {}, agent), 200);
      const status = (who = {}) => call("PUT", `/api/work-items/${todoId}/status`, { status: "backlog" }, who);
      expect((await status(agent)).status).toBe(403);
      await expectStatus(status(), 200);
      await settle();
      expect(occurrences(made.id)).toEqual([[MONDAY, "backlog", null]]);
      await sweepAt(at(MONDAY, "09:20"), at(MONDAY, "23:20"), at(TUESDAY, "09:20"), at(TUESDAY, "10:20"));
      await settle();
      expect(occurrences(made.id)).toEqual([[MONDAY, "backlog", null], [TUESDAY, "backlog", null]]);
    });
  });
});
