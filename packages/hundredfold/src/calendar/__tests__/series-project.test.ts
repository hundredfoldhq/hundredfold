import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context } from "../../gateway/__tests__/todo-route-harness.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, startCalendar, stopCalendar } from "./placement-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

/**
 * A repeating Todo's project (specs/018-todo-projects, FR-015; contracts/http.md, "Repeating Todos"): the series keeps it,
 * the routes take it as a ref in `board`, and each Todo it makes is filed in it. `home` is a private board.
 */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let identity: typeof import("../../mcp/identity.js");
let series: typeof import("../series.js");
let projects: typeof import("../../work-items/projects.js");
let membership: typeof import("../../work-items/project-membership.js");

const session = (): Record<string, string> => {
  const made = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: made.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(made.id),
  };
};

const ids: Record<string, string> = {};

beforeAll(async () => {
  ({ db, registry } = await startCalendar());
  identity = await import("../../mcp/identity.js");
  series = await import("../series.js");
  projects = await import("../../work-items/projects.js");
  membership = await import("../../work-items/project-membership.js");
  for (const department of ["platform", "home", "ops"]) await createTodo({ title: "seed", department });
  for (const [department, name] of [["platform", "Website"], ["platform", "Billing"], ["ops", "Intake"], ["home", "Zebrafish"]] as const) {
    ids[`${department}:${name.toLowerCase()}`] = projects.createProject({ department, name, createdBy: "@operator" }).id;
  }
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  makePrivate(db, "home");
  db.prepare("UPDATE projects SET archived_at = NULL").run();
  for (const table of ["calendar_series", "calendar_series_parents", "calendar_occurrences"]) db.prepare(`DELETE FROM ${table}`).run();
});

const daily = (extra: Record<string, unknown> = {}) =>
  ({ template: { title: "Update the plugins" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY, leadMin: 0, ...extra });
const create = (extra: Record<string, unknown> = {}) => call("POST", "/api/calendar/series", daily(extra));
const make = async (extra: Record<string, unknown> = {}) => (await expectStatus(create(extra), 201)).series as Record<string, any>;
const change = (id: string, body: Record<string, unknown>) => call("PATCH", `/api/calendar/series/${id}`, body);
const changed = async (id: string, body: Record<string, unknown>) => (await expectStatus(change(id, body), 200)).series as Record<string, any>;
const list = async (query = "", headers?: Record<string, string>) =>
  (await expectStatus(call("GET", `/api/calendar/series${query}`, undefined, headers), 200)).series as Array<Record<string, any>>;
const stored = (id: string) => JSON.parse(db.prepare("SELECT template FROM calendar_series WHERE id = ?").pluck().get(id) as string) as Record<string, unknown>;
/** The Todo of the next day, made by the sweep. */
const nextDay = (day: string, id: string): string => {
  vi.setSystemTime(new Date(at(day, "08:00")));
  series.sweepSeries(db, context.getConfig(), Date.now());
  return db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start DESC LIMIT 1").pluck().get(id) as string;
};
const projectOf = (todoId: string) => membership.projectOfTodo(todoId)?.ref ?? null;
const lastProjectEvent = (todoId: string) => {
  const detail = db.prepare("SELECT detail FROM work_item_events WHERE work_item_id = ? AND kind = 'project_changed' ORDER BY rowid DESC LIMIT 1")
    .pluck().get(todoId) as string | undefined;
  return detail && JSON.parse(detail) as Record<string, unknown>;
};

const website = { ref: "platform:website", name: "Website", archived: false };

describe("a repeat with a project", () => {
  it("is made with a ref in board, keeps the id in its template and answers it beside the template", async () => {
    const made = await make({ board: "platform:website" });
    expect(made).toMatchObject({ board: "platform", problem: null, project: { id: ids["platform:website"], ...website } });
    expect(made.template).toEqual({ title: "Update the plugins" });
    expect(stored(made.id).projectId).toBe(ids["platform:website"]);
    expect((await list())[0]!.template).not.toHaveProperty("projectId");
  });

  it("files the Todo it makes now and every later one", async () => {
    const made = await make({ board: "platform:website" });
    expect(projectOf(made.occurrences[0].todoId)).toBe("platform:website");
    expect(projectOf(nextDay("2027-01-05", made.id))).toBe("platform:website");
  });

  it("answers null for a repeat in none, whose Todos are in none", async () => {
    const made = await make({ board: "platform" });
    expect(made.project).toBeNull();
    expect(stored(made.id)).not.toHaveProperty("projectId");
    expect(projectOf(made.occurrences[0].todoId)).toBeNull();
    expect((await make({ board: "platform:-" })).project).toBeNull();
  });

  it("keeps it when the title changes, with the template it was answered sent back", async () => {
    const made = await make({ board: "platform:website" });
    const next = await changed(made.id, { board: made.board, template: { ...made.template, title: "Update every plugin" } });
    expect(next).toMatchObject({ template: { title: "Update every plugin" }, project: website });
    expect(projectOf(nextDay("2027-01-05", made.id))).toBe("platform:website");
  });

  it("is refused a projectId of the client's, on a new series and on a change", async () => {
    const template = { title: "Update the plugins", projectId: ids["platform:billing"] };
    expect((await create({ board: "platform", template })).status).toBe(400);
    const made = await make({ board: "platform:website" });
    expect((await change(made.id, { template })).status).toBe(400);
    expect(stored(made.id).projectId).toBe(ids["platform:website"]);
  });

  it("is moved by another ref, cleared by the board with a dash and left by its plain board", async () => {
    const made = await make({ board: "platform:website" });
    expect((await changed(made.id, { board: "platform:billing" })).project).toMatchObject({ ref: "platform:billing" });
    expect((await changed(made.id, { board: "platform" })).project).toMatchObject({ ref: "platform:billing" });
    expect((await changed(made.id, { board: "platform:-" })).project).toBeNull();
    expect(stored(made.id)).not.toHaveProperty("projectId");
  });

  it("loses it when its board changes, unless the ref names one of the new board", async () => {
    const made = await make({ board: "platform:website" });
    expect((await changed(made.id, { board: "ops" })).project).toBeNull();
    expect(stored(made.id)).not.toHaveProperty("projectId");
    expect((await changed(made.id, { board: "platform:website" })).project).toMatchObject(website);
    expect((await changed(made.id, { board: "ops:intake" })).project).toMatchObject({ ref: "ops:intake" });
    expect(projectOf(nextDay("2027-01-05", made.id))).toBe("ops:intake");
  });

  it("is refused a project that is not there, or on a board the caller may not read, in one answer", async () => {
    for (const board of ["platform:nowhere", "nowhere:website", "platform:Website"]) {
      expect([board, (await create({ board })).body.code]).toEqual([board, "project_unknown"]);
    }
    const made = await make({ board: "platform" });
    expect((await change(made.id, { board: "platform:nowhere" })).body.code).toBe("project_unknown");
    const headers = session();
    const secret = await call("POST", "/api/calendar/series", daily({ owner: "@operator", board: "home:zebrafish" }), headers);
    expect([secret.status, secret.body.code]).toEqual([400, "project_unknown"]);
    expect(secret.body).not.toHaveProperty("projects");
    expect((await call("GET", "/api/calendar/series?owner=@operator&board=home:zebrafish", undefined, headers)).body.code).toBe("project_unknown");
  });

  it("is refused an archived project, save the one it already has", async () => {
    const made = await make({ board: "platform:website" });
    projects.archiveProject(ids["platform:website"]!, { confirm: true });
    const refused = await create({ board: "platform:website" });
    expect([refused.status, refused.body.code]).toEqual([409, "project_archived"]);
    expect((await changed(made.id, { board: "platform:website", template: { title: "Still" } })).project).toMatchObject({ archived: true });
    const other = await make({ board: "platform" });
    expect((await change(other.id, { board: "platform:website" })).body.code).toBe("project_archived");
  });

  it("is refused a project of an archived board as a new Todo there would be", async () => {
    const made = await make({ board: "ops" });
    db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('ops', '2027-01-04T08:00:00.000Z')").run();
    try {
      const refused = await change(made.id, { board: "ops:intake" });
      expect([refused.status, refused.body.code]).toEqual([409, "todo_department_archived"]);
    } finally {
      db.prepare("DELETE FROM department_archives WHERE slug = 'ops'").run();
    }
  });

  it("shows a problem once its project is archived, and goes on making Todos in none", async () => {
    const made = await make({ board: "platform:website" });
    projects.archiveProject(ids["platform:website"]!, { confirm: true });
    const [seen] = await list();
    expect(seen).toMatchObject({ problem: { code: "project_archived" }, project: { archived: true } });
    expect(seen!.problem.message).toContain("no project");
    const todo = nextDay("2027-01-05", made.id);
    expect(todo).not.toBe(made.occurrences[0].todoId);
    expect(projectOf(todo)).toBeNull();
    expect(lastProjectEvent(todo)).toMatchObject({ project: null, from: ids["platform:website"], reason: "series_project_unavailable" });
  });

  it("is listed by its ref, and the ones in no project by the dash", async () => {
    const [first, second, third] = [await make({ board: "platform:website" }), await make({ board: "platform:billing" }), await make({ board: "platform" })];
    const of = async (board: string) => (await list(`?board=${encodeURIComponent(board)}`)).map((row) => row.id).sort();
    expect(await of("platform:website")).toEqual([first.id]);
    expect(await of("platform:-")).toEqual([third.id]);
    expect(await of("platform")).toEqual([first.id, second.id, third.id].sort());
  });
});

describe("a repeat under a Todo", () => {
  const parentIn = (board: string) => createTodo({ title: "Quarter's upkeep", department: board });

  it("holds no project, answers its root's and follows it when the Todo moves", async () => {
    const parent = await parentIn("platform:website");
    const made = await make({ parentId: parent });
    expect(made).toMatchObject({ project: website });
    expect(stored(made.id)).not.toHaveProperty("projectId");
    membership.setWorkItemProject(parent, ids["platform:billing"]!, "operator");
    expect((await list())[0]!.project).toMatchObject({ ref: "platform:billing" });
    expect(projectOf(nextDay("2027-01-05", made.id))).toBe("platform:billing");
  });

  it("is refused a project ref beside its parent, naming the root", async () => {
    const root = await parentIn("platform:website");
    const parent = await createTodo({ title: "Under it", parentId: root });
    for (const board of ["platform:billing", "platform:-"]) {
      const refused = await create({ parentId: parent, board });
      expect([board, refused.status, refused.body.code]).toEqual([board, 400, "project_on_subtask"]);
      expect(refused.body.error).toContain(root);
    }
    const made = await make({ parentId: parent });
    expect((await change(made.id, { board: "platform:billing" })).body.code).toBe("project_on_subtask");
  });

  it("clears the series' own project when it is given one, and leaves none when it is taken off", async () => {
    const parent = await parentIn("platform:billing");
    const made = await make({ board: "platform:website" });
    expect((await changed(made.id, { parentId: parent })).project).toMatchObject({ ref: "platform:billing" });
    expect(stored(made.id)).not.toHaveProperty("projectId");
    expect((await changed(made.id, { parentId: null })).project).toBeNull();
    expect((await changed(made.id, { parentId: parent })).parentId).toBe(parent);
    expect((await changed(made.id, { parentId: null, board: "platform:website" })).project).toMatchObject(website);
  });
});
