import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context, home } from "../../gateway/__tests__/todo-route-harness.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, startCalendar, stopCalendar } from "./placement-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";

/** A repeating Todo that makes its occurrences as sub-Todos of one Todo (G10.2). `home` is a private board; `insider` is on it. */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let identity: typeof import("../../mcp/identity.js");
let store: typeof import("../../work-items/store.js");
let series: typeof import("../series.js");
let transitions: typeof import("../../work-items/transitions.js");
let reparent: typeof import("../../work-items/reparent.js");

const outsider = (): Record<string, string> => {
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
};

beforeAll(async () => {
  ({ db, registry } = await startCalendar());
  identity = await import("../../mcp/identity.js");
  store = await import("../../work-items/store.js");
  series = await import("../series.js");
  transitions = await import("../../work-items/transitions.js");
  reparent = await import("../../work-items/reparent.js");
  for (const department of ["platform", "home", "ops"]) await createTodo({ title: "seed", department });
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
  for (const table of ["calendar_series", "calendar_series_parents", "calendar_occurrences"]) db.prepare(`DELETE FROM ${table}`).run();
});

const daily = (extra: Record<string, unknown> = {}) =>
  ({ template: { title: "Weekly report" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY, leadMin: 0, ...extra });
const make = (extra: Record<string, unknown> = {}) => call("POST", "/api/calendar/series", daily(extra));
const parentOn = (department: string, extra: Record<string, unknown> = {}) => createTodo({ title: "Q1 reporting", department, ...extra });
const view = async (id: string) =>
  ((await expectStatus(call("GET", "/api/calendar/series"), 200)).series as Array<Record<string, any>>).find((row) => row.id === id)!;
const sweep = (now = Date.now()) => series.sweepSeries(db, context.getConfig(), now);
const close = (id: string, to: "done" | "cancelled" = "done") => transitions.transition(id, to, "operator", to === "done" ? { cascade: true, human: true } : {});

describe("a repeat under a Todo", () => {
  it("makes each occurrence as a sub-Todo of it, on its board, and says which Todo", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    expect(made).toMatchObject({ parentId: parent, board: "platform", problem: null });
    const [occurrence] = made.occurrences;
    expect(store.getWorkItem(occurrence.todoId)).toMatchObject({ parentId: parent, rootId: parent, depth: 1, department: "platform" });
    // A later period is made under the same parent.
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    sweep();
    const todos = (await view(made.id)).occurrences.map((row: { todoId: string }) => store.getWorkItem(row.todoId)?.parentId);
    expect(todos).toEqual([parent, parent]);
  });

  it("is the repeat it always was with no parent: its Todos are roots on its board", async () => {
    const { series: made } = await expectStatus(make({ board: "platform" }), 201);
    expect(made.parentId).toBeNull();
    expect(store.getWorkItem(made.occurrences[0].todoId)).toMatchObject({ parentId: null, depth: 0, department: "platform" });
    expect(db.prepare("SELECT COUNT(*) FROM calendar_series_parents").pluck().get()).toBe(0);
  });

  it("takes its board from the parent, and refuses a board that is not the parent's", async () => {
    const parent = await parentOn("ops");
    expect((await expectStatus(make({ parentId: parent, board: "ops" }), 201)).series.board).toBe("ops");
    const refused = await make({ parentId: parent, board: "platform" });
    expect([refused.status, refused.body.code]).toEqual([400, "calendar_invalid"]);
    const alone = await expectStatus(make({ board: "platform" }), 201);
    const moved = await call("PATCH", `/api/calendar/series/${alone.series.id}`, { parentId: parent, board: "platform" });
    expect(moved.status).toBe(400);
    expect((await expectStatus(call("PATCH", `/api/calendar/series/${alone.series.id}`, { parentId: parent }), 200)).series).toMatchObject({ parentId: parent, board: "ops" });
  });

  it("keeps the board it was under when it is given none, and then makes its Todos on the board", async () => {
    const parent = await parentOn("ops");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    const freed = (await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { parentId: null }), 200)).series;
    expect(freed).toMatchObject({ parentId: null, board: "ops" });
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    sweep();
    const newest = (await view(made.id)).occurrences.at(-1);
    expect(store.getWorkItem(newest.todoId)).toMatchObject({ parentId: null, department: "ops" });
  });

  it("lists the repeats under one Todo, and only those", async () => {
    const [one, other] = [await parentOn("platform"), await parentOn("platform")];
    const under = (await expectStatus(make({ parentId: one }), 201)).series.id;
    await expectStatus(make({ parentId: other }), 201);
    await expectStatus(make({ board: "platform" }), 201);
    const listed = await expectStatus(call("GET", `/api/calendar/series?parentId=${one}`), 200);
    expect(listed.series.map((row: { id: string }) => row.id)).toEqual([under]);
  });
});

describe("what saving one refuses", () => {
  const refusal = async (parentId: unknown, headers?: Record<string, string>) => {
    const reply = await call("POST", "/api/calendar/series", daily({ parentId, board: undefined, owner: "@operator" }), headers);
    return [reply.status, reply.body.code];
  };

  it("a Todo that does not exist, and one the caller may not read (answered the same)", async () => {
    expect(await refusal("TSK-999999")).toEqual([404, "calendar_not_found"]);
    expect(await refusal("not an id")).toEqual([404, "calendar_not_found"]);
    const secret = await parentOn("home");
    expect(await refusal(secret, outsider())).toEqual([404, "calendar_not_found"]);
    expect((await call("POST", "/api/calendar/series", daily({ parentId: secret }))).status).toBe(201);
  });

  it("a Todo that is done or cancelled, when made and when a repeat is given it", async () => {
    const parent = await parentOn("platform");
    const alone = (await expectStatus(make({ board: "platform" }), 201)).series.id;
    close(parent);
    expect(await refusal(parent)).toEqual([409, "calendar_parent_closed"]);
    const patched = await call("PATCH", `/api/calendar/series/${alone}`, { parentId: parent });
    expect([patched.status, patched.body.code]).toEqual([409, "calendar_parent_closed"]);
    const cancelled = await parentOn("platform");
    close(cancelled, "cancelled");
    expect(await refusal(cancelled)).toEqual([409, "calendar_parent_closed"]);
    expect(db.prepare("SELECT COUNT(*) FROM calendar_series_parents").pluck().get()).toBe(0);
  });

  it("a Todo too deep for an occurrence to go under it, and one deep enough still", async () => {
    const root = await parentOn("platform");
    const chain = [root];
    for (let depth = 1; depth <= store.MAX_SUBTASK_DEPTH; depth++) {
      chain.push((await expectStatus(call("POST", "/api/work-items", { title: `Level ${depth}`, parentId: chain.at(-1) }), 201)).workItem.id as string);
    }
    expect(await refusal(chain.at(-1))).toEqual([409, "calendar_parent_too_deep"]);
    const shallower = await expectStatus(make({ parentId: chain.at(-2) }), 201);
    expect(store.getWorkItem(shallower.series.occurrences[0].todoId)?.depth).toBe(store.MAX_SUBTASK_DEPTH);
  });

  it("one of the Todos the repeat made, or one under it, which would be made under themselves", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    const own = made.occurrences[0].todoId as string;
    const under = (await expectStatus(call("POST", "/api/work-items", { title: "Under one", parentId: own }), 201)).workItem.id as string;
    for (const todo of [own, under]) {
      const refused = await call("PATCH", `/api/calendar/series/${made.id}`, { parentId: todo });
      expect([refused.status, refused.body.code]).toEqual([409, "calendar_parent_own_todo"]);
    }
    // Another repeat's Todos are a parent like any other.
    expect((await call("POST", "/api/calendar/series", daily({ parentId: own }))).status).toBe(201);
  });

  it("a Todo on an archived board", async () => {
    const parent = await parentOn("ops");
    db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('ops', '2027-01-04T08:00:00.000Z')").run();
    try {
      expect(await refusal(parent)).toEqual([409, "todo_department_archived"]);
    } finally {
      db.prepare("DELETE FROM department_archives WHERE slug = 'ops'").run();
    }
  });
});

describe("when its parent closes or cannot be read", () => {
  it("pauses, says why, makes nothing more, and its open occurrences close with the parent", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    const first = made.occurrences[0].todoId as string;
    expect(store.getWorkItem(first)?.status).not.toBe("done");
    close(parent);
    expect(store.getWorkItem(first)?.status).toBe("done");
    vi.setSystemTime(new Date(at("2027-01-06", "08:00")));
    sweep();
    const after = await view(made.id);
    expect(after.problem).toMatchObject({ code: "parent_closed" });
    expect(after.problem.message).toContain("Paused: its parent Todo is closed");
    expect(after.nextPeriod).not.toBeNull();
    expect(after.occurrences.map((row: { periodStart: string }) => row.periodStart)).toEqual([MONDAY]);
    expect(after.occurrences[0]).toMatchObject({ outcome: "done" });
    expect(db.prepare("SELECT COUNT(*) FROM calendar_occurrences WHERE series_id = ?").pluck().get(made.id)).toBe(1);
  });

  it("pauses for a cancelled parent too", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    await expectStatus(call("POST", `/api/calendar/occurrences/${made.occurrences[0].todoId}/skip`, {}), 200);
    close(parent, "cancelled");
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    sweep();
    expect((await view(made.id)).problem).toMatchObject({ code: "parent_closed" });
    expect(db.prepare("SELECT COUNT(*) FROM calendar_occurrences WHERE series_id = ?").pluck().get(made.id)).toBe(1);
  });

  it("is started again by a new parent, or none, and owes none of the days it was stopped", async () => {
    for (const next of [null, "new"] as const) {
      const parent = await parentOn("platform");
      const { series: made } = await expectStatus(make({ parentId: parent }), 201);
      close(parent);
      vi.setSystemTime(new Date(at("2027-01-08", "08:00")));
      sweep();
      expect((await view(made.id)).problem).toMatchObject({ code: "parent_closed" });
      const parentId = next === null ? null : await parentOn("platform");
      const freed = (await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { parentId }), 200)).series;
      expect(freed).toMatchObject({ parentId, problem: null });
      const periods = freed.occurrences.map((row: { periodStart: string }) => row.periodStart);
      expect(periods).toEqual([MONDAY, "2027-01-08"]);
      expect(store.getWorkItem(freed.occurrences[1].todoId)?.parentId).toBe(parentId);
      vi.setSystemTime(new Date(at(MONDAY, "08:00")));
    }
  });

  it("a repeat whose parent was closed can be saved again without choosing another, as it is", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    close(parent);
    const saved = await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { parentId: parent, template: { title: "Renamed" } }), 200);
    expect(saved.series).toMatchObject({ parentId: parent, template: { title: "Renamed" }, problem: { code: "parent_closed" } });
  });

  it("pauses when its owner can no longer read the parent", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    // The parent is moved to a board that has become somebody else's own.
    db.prepare("UPDATE work_items SET department = 'home' WHERE id = ?").run(parent);
    makePrivate(db, "home", { personalOwner: "user:somebody-else" });
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    sweep();
    const after = db.prepare("SELECT COUNT(*) FROM calendar_occurrences WHERE series_id = ?").pluck().get(made.id);
    expect(after).toBe(1);
    const listed = ((await expectStatus(call("GET", "/api/calendar/series"), 200)).series as Array<Record<string, any>>)[0];
    expect(listed).toMatchObject({ private: true, parentId: null });
    expect(series.seriesView(db, series.readSeries(db, made.id)!, context.getConfig(), Date.now()).problem).toMatchObject({ code: "parent_unreadable" });
  });
});

describe("a repeat that has lost its parent for good", () => {
  it("is put on a board of its own by naming one, whoever cannot see the parent any more", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    db.prepare("UPDATE work_items SET department = 'home' WHERE id = ?").run(parent);
    makePrivate(db, "home", { personalOwner: "user:somebody-else" });
    // What the list gives back of it names no parent, so the editor can only send the board.
    expect(await view(made.id)).toMatchObject({ private: true, parentId: null, problem: { code: "parent_unreadable" } });
    const saved = await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { board: "platform", template: { title: "Weekly report" } }), 200);
    expect(saved.series).toMatchObject({ board: "platform", parentId: null, problem: null });
    expect(db.prepare("SELECT COUNT(*) FROM calendar_series_parents WHERE series_id = ?").pluck().get(made.id)).toBe(0);
  });

  it("keeps its parent through any other change, and through a board named while the parent is still readable", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    const parentOf = () => db.prepare("SELECT parent_id FROM calendar_series_parents WHERE series_id = ?").pluck().get(made.id);
    // A board that is not the parent's is refused while the owner can read the parent, and the repeat stays under it.
    const refused = await call("PATCH", `/api/calendar/series/${made.id}`, { board: "ops" });
    expect([refused.status, refused.body.code]).toEqual([400, "calendar_invalid"]);
    expect(parentOf()).toBe(parent);
    // Once the parent cannot be read, a pause, which names no board, leaves the repeat where it is, still paused for it.
    db.prepare("UPDATE work_items SET department = 'home' WHERE id = ?").run(parent);
    makePrivate(db, "home", { personalOwner: "user:somebody-else" });
    await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { paused: true }), 200);
    expect(parentOf()).toBe(parent);
    expect(await view(made.id)).toMatchObject({ problem: { code: "parent_unreadable" } });
  });

  it("pauses and says so when its parent is moved so deep that it takes no sub-Todos, before it has made any", async () => {
    const level = async (parentId?: string) =>
      (await expectStatus(call("POST", "/api/work-items", parentId ? { title: "Level", parentId } : { title: "Level", department: "platform" }), 201)).workItem.id as string;
    const parent = await level(await level(await level()));
    const lower = await level(await level(await level()));
    expect(store.getWorkItem(parent)?.depth).toBe(2);
    const { series: made } = await expectStatus(make({ parentId: parent, startsOn: "2027-02-01" }), 201);
    expect(made.occurrences).toHaveLength(0);
    // Nothing under the repeat's parent counts the repeat, so the move is allowed; the parent is then at the deepest level.
    reparent.reparentWorkItem(parent, lower);
    expect(store.getWorkItem(parent)?.depth).toBe(store.MAX_SUBTASK_DEPTH);
    vi.setSystemTime(new Date(at("2027-02-01", "08:00")));
    sweep();
    const after = await view(made.id);
    expect(after.occurrences).toHaveLength(0);
    expect(after.problem).toMatchObject({ code: "parent_too_deep" });
    // Another parent, or none, starts it again.
    const fresh = await parentOn("platform");
    await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { parentId: fresh }), 200);
    sweep();
    expect((await view(made.id)).occurrences).toHaveLength(1);
  });
});

describe("a parent moved to another board", () => {
  it("takes where later occurrences are made to its new board, and leaves the ones made with it", async () => {
    const parent = await parentOn("platform");
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    const first = made.occurrences[0].todoId as string;
    db.prepare("UPDATE work_items SET department = 'ops' WHERE id = ?").run(parent);
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    sweep();
    const after = await view(made.id);
    expect(after).toMatchObject({ board: "ops", parentId: parent, problem: null });
    expect(after.occurrences).toHaveLength(2);
    const second = store.getWorkItem(after.occurrences[1].todoId)!;
    // Each is under the parent, and a sub-Todo is on its root's board, so both are on the new one.
    expect([store.getWorkItem(first)?.parentId, second.parentId, second.department]).toEqual([parent, parent, "ops"]);
    expect(db.prepare("SELECT board FROM calendar_series WHERE id = ?").pluck().get(made.id)).toBe("platform");
  });
});

describe("a parent on a private board", () => {
  it("is chosen only by who reads the board, and its occurrences are on that board", async () => {
    const parent = await parentOn("home");
    const refused = await call("POST", "/api/calendar/series", daily({ parentId: parent, owner: "@operator" }), outsider());
    expect(refused.status).toBe(404);
    const { series: made } = await expectStatus(make({ parentId: parent }), 201);
    expect(made.board).toBe("home");
    const todoId = made.occurrences[0].todoId as string;
    expect(store.getWorkItem(todoId)).toMatchObject({ parentId: parent, department: "home" });
    // Not shown to a session that is not on the board, in a list or by the Todo's page.
    const listed = await expectStatus(call("GET", `/api/calendar/series?owner=@operator&parentId=${parent}`, undefined, outsider()), 200);
    expect(listed.series).toEqual([]);
    expect((await call("GET", `/api/work-items/${todoId}/schedule`, undefined, outsider())).body.repeat ?? null).toBeNull();
  });
});

describe("an upgraded home", () => {
  it("keeps the repeats it had, as they were, and gains the table that holds a parent", async () => {
    const { series: made } = await expectStatus(make({ board: "platform", stackLimit: 3 }), 201);
    const before = db.prepare("SELECT * FROM calendar_series WHERE id = ?").get(made.id);
    db.exec("DROP TABLE calendar_series_parents");
    const migrate = await import("../../work-items/migrate.js");
    expect(migrate.migrateWorkItemsSchema(db, "current").rebuilt).toBe(false);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    expect(db.prepare("SELECT * FROM calendar_series WHERE id = ?").get(made.id)).toEqual(before);
    expect(series.readSeries(db, made.id)).toMatchObject({ parentId: null, board: "platform", stackLimit: 3 });
    // It makes what it owes, as before.
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    expect(sweep().made).toBe(1);
    expect((await view(made.id)).occurrences).toHaveLength(2);
    // And a parent can now be given.
    const parent = await parentOn("platform");
    expect((await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { parentId: parent }), 200)).series.parentId).toBe(parent);
  });
});
