import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { home } from "./todo-route-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle, startCalendar, stopCalendar } from "../../calendar/__tests__/placement-harness.js";
import { clearPrivacy, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * specs/018-todo-projects, T015a: the rows of changes-to-other-specs.md that take no edit, or whose edit keeps a
 * project's name from somewhere it could reach. `vault` is a private board, `diary` the operator's personal one.
 */

const write = (department: string, name: string) => {
  fs.mkdirSync(path.join(home, "org", department), { recursive: true });
  fs.writeFileSync(path.join(home, "org", department, `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
};
write("diary", "aide");

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let context: Harness["context"];
const NAME = "Zebrafish wedding";

const project = async (department: string, name: string) => (await expectStatus(call("POST", `/api/departments/${department}/projects`, { name }), 201));
const version = async (id: string) => (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem.version as number;
const move = async (id: string, body: Record<string, unknown>) => call("PATCH", `/api/work-items/${id}`, { ...body, expectedVersion: await version(id) });
const file = async (id: string, ref: string) => expectStatus(move(id, { department: ref }), 200);

beforeAll(async () => {
  ({ db, registry, context } = await startCalendar());
  const store = await import("../../work-items/store.js");
  for (const slug of ["platform", "vault", "diary", "theirs"]) store.ensureDepartmentRegistered(slug);
  (await import("../org-registry.js")).refreshOrg(context.getConfig());
  const { recordPersonalEmployee, fingerprintOf } = await import("../../calendar/privacy/personal-employees.js");
  recordPersonalEmployee(db, { employee: "aide", department: "diary", person: "@operator", fingerprint: fingerprintOf({ persona: "test", engine: "codex", model: "gpt-5.6-sol" }) });
  await project("vault", NAME);
  await project("vault", "Second");
  await project("diary", "Tax");
  await project("theirs", "Theirs");
  await project("platform", "Website");
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  makePrivate(db, "vault");
  makePrivate(db, "diary", { personalOwner: "@operator" });
  makePrivate(db, "theirs", { personalOwner: "user:someone-else" });
});

const create = async (title: string, department: string) =>
  (await expectStatus(call("POST", "/api/work-items", { title, department }), 201)).workItem.id as string;

describe("the board-change rule", () => {
  it("does not count a move between two projects of one private board, and still holds a move off it", async () => {
    const id = await create("rings", "vault:zebrafish-wedding");
    expect((await move(id, { department: "vault:second" })).status).toBe(200);
    const off = await move(id, { department: "platform:website" });
    expect([off.status, off.body.code]).toEqual([409, "private_board_move"]);
    expect((await move(id, { department: "platform:website", confirm: true })).status).toBe(200);
  });

  it("still lets only its owner move a Todo onto a personal board", async () => {
    const id = await create("errand", "platform");
    const plain = await move(id, { department: "theirs" });
    expect([plain.status, plain.body.code]).toEqual([409, "personal_board"]);
    // By ref it is as unknown as a board that is not there: the operator may not read it.
    expect((await move(id, { department: "theirs:theirs" })).body.code).toBe("project_unknown");
    expect((await move(id, { department: "diary:tax" })).status).toBe(200);
  });
});

describe("a Todo in a project on a personal board", () => {
  it("starts its person's own agents and no others", async () => {
    const id = await create("forms", "diary:tax");
    const { dispatchRefusal } = await import("../../calendar/privacy/dispatch-refusal.js");
    const item = (await import("../../work-items/store.js")).getWorkItem(id)!;
    const operator = { kind: "person" as const, slots: ["@operator"] };
    expect(dispatchRefusal(db, item, "route-worker", operator)).toBeDefined();
    expect(dispatchRefusal(db, item, "aide", operator)).toBeUndefined();
  });
});

describe("what a calendar says to a reader who is not on the board", () => {
  it("names no project on the rows it withholds", async () => {
    const secret = await planned("rings", { estimateMin: 60 }, { department: "vault" });
    await file(secret, "vault:zebrafish-wedding");
    await settle();
    const outsider = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:outsider", employee: "route-worker" } as never).id;
    const identity = await import("../../mcp/identity.js");
    const reply = await expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-17`, undefined, {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: outsider,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(outsider),
    }), 200);
    expect(reply.blocks.length).toBeGreaterThan(0);
    expect(JSON.stringify(reply)).not.toMatch(/[Zz]ebrafish/);
    expect(reply.blocks.every((row: Record<string, unknown>) => !("project" in row))).toBe(true);
  });
});

describe("a calendar hook", () => {
  it("is told no project", async () => {
    const id = await create("menu", "platform:website");
    const { tellHook } = await import("../../calendar/hooks/payload.js");
    const told = tellHook(db, { action: { command: ["true"] } } as never, {
      event: "calendar.changed", eventId: "evt_1", at: at(MONDAY, "08:00"), owner: "@operator", actor: "operator", runId: null,
      entries: [{ entity: "block", todoId: id, reason: null }], summary: () => "1 change",
    } as never)!;
    expect(told.base.changes).toHaveLength(1);
    expect(JSON.stringify(told)).not.toMatch(/project|prj_|Website|:website/i);
  });
});

describe("filing a Todo", () => {
  it("leaves the scheduler's fingerprint as it was", async () => {
    const id = await planned("release", { estimateMin: 60 }, { department: "platform" });
    await settle();
    const { fingerprintOf } = await import("../../calendar/runs/fingerprint.js");
    const fingerprint = () => fingerprintOf(db, "@operator", context.getConfig()).fingerprint;
    const before = fingerprint();
    await file(id, "platform:website");
    await settle();
    expect(fingerprint()).toBe(before);
  });
});

describe("routes that split no ref", () => {
  it("take a project ref for no board: a Google event's Todo rules and a repeat", async () => {
    const { isUsableBoard } = await import("../../calendar/google/routes.js");
    const access = { db, canReadBoard: () => true };
    expect(isUsableBoard(access, "@operator", "platform")).toBe(true);
    expect(isUsableBoard(access, "@operator", "platform:website")).toBe(false);
    const series = await call("POST", "/api/calendar/series", {
      board: "platform:website", kind: "skippable", rrule: "FREQ=WEEKLY;BYDAY=MO", dtstart: "2027-01-04T09:00:00", timeZone: "Europe/London",
      estimateMin: 30, template: { title: "weekly" },
    });
    expect(series.status).toBeGreaterThanOrEqual(400);
    expect(db.prepare("SELECT COUNT(*) FROM calendar_series").pluck().get()).toBe(0);
  });
});

describe("a custom app", () => {
  it("takes no ref for a new Todo, makes nothing, and lists rows that name no project", async () => {
    const id = await create("listed", "platform:website");
    const { todoVerbs } = await import("../../apps/host/todos.js");
    const permissions = await import("../../apps/host/permissions.js");
    vi.spyOn(permissions, "assertVerbAllowed").mockImplementation(() => {});
    const app = todoVerbs({ id: "probe", name: "Probe" } as never);
    const count = () => db.prepare("SELECT (SELECT COUNT(*) FROM work_items) + (SELECT COUNT(*) FROM departments)").pluck().get();
    const before = count();
    expect(() => app.create({ title: "by an app", department: "platform:website" })).toThrow("department platform:website not found");
    expect(count()).toBe(before);
    const rows = app.list();
    expect(rows.map((row) => row.id)).toContain(id);
    expect(JSON.stringify(rows)).not.toMatch(/prj_|:website|"project"/);
    vi.restoreAllMocks();
  });
});

describe("the read inventory", () => {
  it("classifies the project routes, and no longer holds that department rows name nothing private", async () => {
    const { READ_RULES } = await import("../private-read-rules.js");
    expect([READ_RULES["/api/departments"], READ_RULES["/api/departments/:slug"], READ_RULES["/api/projects"]]).toEqual(["projects", "projects", "projects"]);
    for (const route of ["/api/departments/:slug/projects", "/api/projects/:id", "/api/projects/:id/archive", "/api/projects/:id/unarchive"]) {
      expect(READ_RULES[route], route).toBe("write-only");
    }
  });
});
