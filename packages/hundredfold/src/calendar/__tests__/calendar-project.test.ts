import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asSession, contextOf, emptyRuns, fireRun, home, startRuns, stopRuns, type RunsHarness,
} from "./runs-harness.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, schedule } from "./placement-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";
import { fingerprintOf } from "../runs/fingerprint.js";

/**
 * The project beside the board wherever the calendar names one, and the names a scheduler run is told
 * (specs/018-todo-projects, FR-032 and FR-033). `home` is a private board; `insider` is on it and `route-worker` is not.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let h: RunsHarness;
let membership: typeof import("../../work-items/project-membership.js");
let projects: typeof import("../../work-items/projects.js");
const ids: Record<string, string> = {};

beforeAll(async () => {
  h = await startRuns();
  membership = await import("../../work-items/project-membership.js");
  projects = await import("../../work-items/projects.js");
  for (const department of ["platform", "home"]) await createTodo({ title: "seed", department });
  for (const [department, name] of [["platform", "Website"], ["platform", "Billing"], ["home", "Zebrafish"]] as const) {
    ids[name] = projects.createProject({ department, name, createdBy: "@operator" }).id;
  }
}, 60_000);
afterAll(() => stopRuns(h));

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  makePrivate(h.db, "home");
  grantEmployee(h.db, "home", "insider");
  h.db.prepare("UPDATE projects SET archived_at = NULL").run();
  for (const table of ["calendar_series", "calendar_series_parents", "calendar_occurrences"]) h.db.prepare(`DELETE FROM ${table}`).run();
});

async function session(employee: string): Promise<Record<string, string>> {
  const made = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
  const { recordRequester } = await import("../privacy/requesters.js");
  recordRequester(h.db, made.id, { person: "@operator", source: "started", scopeBoard: null });
  return asSession(made.id);
}

/** `home` made another person's board: the operator is off it, and so is every read of the operator's app. */
async function takeBoard(): Promise<void> {
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const user = createUser(h.db, { email: `${Math.random()}@example.test`, displayName: "Other", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id;
  makePrivate(h.db, "home", { changedBy: `user:${user}` });
  upsertGrant(h.db, { userId: user, department: "home", role: "owner", grantedBy: `user:${user}` });
}

type Row = Record<string, any>;
const readAs = async (headers?: Record<string, string>) =>
  headers ? expectStatus(call("GET", `/api/calendar?from=${MONDAY}&to=2027-01-17`, undefined, headers), 200) : readCalendar();
const LISTS = ["blocks", "deadlines", "overdue", "starts", "unscheduled", "atRisk", "changedSinceSeen", "previews"] as const;
const rowsOf = (reply: Row): Row[] => LISTS.flatMap((list) => (reply[list] as Row[]).map((row): Row => ({ ...row, list })));

const website = { ref: "platform:website", name: "Website" };
const zebrafish = { ref: "home:zebrafish", name: "Zebrafish" };

/** One Todo of each kind of row, in a project of `department`. */
async function everyKind(department: string): Promise<void> {
  await planned("block", { estimateMin: 60 }, { department, dueAt: "2027-01-08" });
  await planned("too big", { estimateMin: 1440 }, { department, dueAt: "2027-01-05" });
  await createTodo({ title: "late", department, dueAt: "2027-01-01" }).then((id) => schedule(id, { deadlineKind: "soft" }));
  await planned("not yet", { estimateMin: 30 }, { department, startAt: "2027-06-01" });
}

const daily = (extra: Row) =>
  ({ template: { title: "Update the plugins" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY, leadMin: 0, ...extra });
const repeat = async (extra: Row) => (await expectStatus(call("POST", "/api/calendar/series", daily(extra)), 201)).series as Row;

describe("the project beside the board on calendar rows", () => {
  it("is on every row that names the board of a Todo or repeat in one, and on none other", async () => {
    await everyKind("platform:website");
    const bare = await planned("in no project", { estimateMin: 30 }, { department: "platform" });
    await repeat({ board: "platform:website" });
    const reply = await readAs();
    const rows = rowsOf(reply);
    for (const list of ["blocks", "deadlines", "overdue", "atRisk", "unscheduled", "previews"]) {
      expect([list, rows.some((row) => row.list === list)]).toEqual([list, true]);
    }
    for (const row of rows.filter((row) => row.board !== undefined)) {
      expect([row.list, row.todoId, row.project]).toEqual([row.list, row.todoId, row.todoId === bare ? undefined : website]);
    }
  });

  it("is on the move of a block somebody else moved", async () => {
    const todo = await planned("moved", { estimateMin: 60 }, { department: "platform:website" });
    const [block] = (await readAs()).blocks as Row[];
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00") }, await session("insider")), 200);
    expect((await readAs()).changedSinceSeen).toContainEqual(expect.objectContaining({ todoId: todo, board: "platform", project: website }));
  });

  it("follows the Todo's root, and names no archived one on a repeat's days to come", async () => {
    const root = await createTodo({ title: "Quarter", department: "platform:website" });
    const under = await planned("under it", { estimateMin: 30 }, { parentId: root });
    const made = await repeat({ parentId: root });
    membership.setWorkItemProject(root, ids.Billing!, "operator");
    const billing = { ref: "platform:billing", name: "Billing" };
    const reply = await readAs();
    expect((reply.blocks as Row[]).find((block) => block.todoId === under)).toMatchObject({ project: billing });
    expect((reply.previews as Row[]).find((preview) => preview.seriesId === made.id)).toMatchObject({ board: "platform", project: billing });
    const own = await repeat({ board: "platform:website", template: { title: "Sweep" } });
    projects.archiveProject(ids.Website!, { confirm: true });
    const after = (await readAs()).previews as Row[];
    expect(after.filter((preview) => preview.seriesId === own.id).map((preview) => preview.project)).toContain(undefined);
    expect(after.some((preview) => preview.seriesId === own.id && preview.project)).toBe(false);
  });

  it("is not told, with the board, to a reader who is not on the board", async () => {
    await everyKind("home:zebrafish");
    await repeat({ board: "home:zebrafish" });
    const inside = rowsOf(await readAs()).filter((row) => row.board === "home");
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.map((row) => row.project)).toEqual(inside.map(() => zebrafish));
    await takeBoard();
    const outside = await readAs();
    expect(JSON.stringify(outside)).not.toMatch(/zebrafish/i);
    expect((outside.blocks as Row[]).length).toBeGreaterThan(0);
    expect(rowsOf(outside).filter((row) => row.board !== undefined || row.project !== undefined)).toEqual([]);
  });

  it("is on the Planned line of the Todo's page, beside its board, for whoever may read it", async () => {
    const todo = await planned("page", { estimateMin: 30 }, { department: "platform:website" });
    const bare = await planned("bare", { estimateMin: 30 }, { department: "platform" });
    const secret = await planned("secret", { estimateMin: 30 }, { department: "home:zebrafish" });
    const line = async (id: string, headers?: Record<string, string>) => call("GET", `/api/work-items/${id}/schedule`, undefined, headers);
    expect((await line(todo)).body).toMatchObject({ board: { slug: "platform" }, project: website });
    expect((await line(bare)).body).not.toHaveProperty("project");
    expect((await line(secret)).body.project).toEqual(zebrafish);
    await takeBoard();
    expect((await line(secret)).status).toBe(404);
  });
});

describe("what a scheduler run is told", () => {
  it("gives board and project by name for each Todo its person may read", async () => {
    const filed = await planned("filed", { estimateMin: 60 }, { department: "platform:website" });
    const bare = await planned("bare", { estimateMin: 60 }, { department: "platform" });
    const run = await fireRun(h);
    const todos = (await contextOf(run.sessionId)).todos as Row[];
    expect(todos.find((todo) => todo.todoId === filed)).toMatchObject({ board: "platform", project: "Website" });
    expect(todos.find((todo) => todo.todoId === bare)).toMatchObject({ board: "platform" });
    expect(todos.find((todo) => todo.todoId === bare)).not.toHaveProperty("project");
  });

  it("has a Todo the person may not read only as busy time", async () => {
    await planned("secret", { estimateMin: 60 }, { department: "home:zebrafish" });
    await takeBoard();
    const run = await fireRun(h);
    const told = await contextOf(run.sessionId);
    expect(JSON.stringify(told)).not.toMatch(/zebrafish|secret/i);
  });

  it("plans the same from a Todo that was only filed: no run is owed for it", async () => {
    const todo = await planned("to file", { estimateMin: 60 }, { department: "platform" });
    const before = fingerprintOf(h.db, "@operator", h.context.getConfig()).fingerprint;
    membership.setWorkItemProject(todo, ids.Website!, "operator");
    expect(fingerprintOf(h.db, "@operator", h.context.getConfig()).fingerprint).toBe(before);
  });
});

describe("a change to a repeat in the changes list", () => {
  const changes = async (headers?: Record<string, string>) =>
    (await expectStatus(call("GET", "/api/calendar/changes?owner=@operator", undefined, headers), 200)).changes as Row[];
  const moveOf = (rows: Row[], id: string) => rows.find((row) => row.entity === "series" && row.entityId === id && row.before && row.after?.template);

  it("names the project it was in and the one it is in, and never an id", async () => {
    const headers = await session("insider");
    const made = await expectStatus(call("POST", "/api/calendar/series", daily({ board: "platform:website", owner: "@operator" }), headers), 201);
    await expectStatus(call("PATCH", `/api/calendar/series/${made.series.id}`, { board: "platform:billing" }, headers), 200);
    const rows = await changes();
    const move = moveOf(rows, made.series.id)!;
    expect(move.before.project).toMatchObject(website);
    expect(move.after.project).toMatchObject({ ref: "platform:billing", name: "Billing" });
    expect(JSON.stringify(rows)).not.toMatch(/projectId|prj_/);
  });

  it("says nothing of a project on a board its reader is not on", async () => {
    const made = await repeat({ board: "home:zebrafish" });
    // Moved off the board by somebody other than the calendar's owner, whose own changes the list leaves out.
    const { commitChangeSet } = await import("../changes.js");
    const { readSeries, writeSeries } = await import("../series.js");
    const stored = readSeries(h.db, made.id)!;
    const { projectId: _left, ...template } = stored.template;
    commitChangeSet(h.db, "@operator", { actor: "employee:insider", source: "tool" }, (set) => writeSeries(h.db, set, { ...stored, board: "platform", template }));
    const own = moveOf(await changes(), made.id)!;
    expect(own.before.project).toMatchObject(zebrafish);
    expect(own.after.project).toBeNull();
    // A session on the board is not handed the old project once the repeat has left it (specs/018, Events).
    expect(JSON.stringify(await changes(await session("insider")))).not.toMatch(/zebrafish|prj_/i);
    await takeBoard();
    expect(JSON.stringify(await changes())).not.toMatch(/zebrafish|prj_/i);
  });
});
