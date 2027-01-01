import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useTempHome } from "./db-fixtures.js";
import { clearPrivacy, grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";
import type { WorkItemEvent } from "../../work-items/store.js";

/** `todo.scheduling_changed`: a Todo's scheduling fields, dates or date flags edited, through the same dispatcher as every Todo event. */

useTempHome("hundredfold-board-hooks-scheduling-");

const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: (...args: unknown[]) => spawnMock(...args) }));

let store: typeof import("../../work-items/store.js");
let runs: typeof import("../run-store.js");
let events: typeof import("../events.js");
let hooks: typeof import("../index.js");
let schedule: typeof import("../../calendar/schedule-patch.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;
const sent: string[] = [];
let config: { hooks?: unknown[] } = {};
const context = {
  getConfig: () => config,
  emit: () => {},
  connectors: new Map([["chat", { capabilities: {}, sendMessage: async (_t: unknown, text: string) => { sent.push(text); } }]]),
} as never;

const hook = (name: string, action: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ name, event: "todo.scheduling_changed", action, ...extra });
const spawn = (name: string, employee: string) => hook(name, { spawn: { employee, prompt: "{{event}} {{todo.id}}" } });
const notify = hook("tell", { notify: { connector: "chat", channel: "c", text: "{{event}} {{todo.title}}" } });
/** A date edit as the API writes it: the pen's conditional update, which records the edited fields. */
const edit = (id: string, input: Record<string, unknown>) =>
  store.updateWorkItemConditional(id, input, { expectedVersion: store.getWorkItem(id)!.version, actor: "operator" });
const flush = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
const row = (over: Partial<WorkItemEvent>): WorkItemEvent => ({
  id: "wie_x", workItemId: "T-1", kind: "metadata_edited", fromStatus: null, toStatus: null, actor: null, detail: null, createdAt: "2026-01-01T00:00:00.000Z", ...over,
});

beforeAll(async () => {
  store = await import("../../work-items/store.js");
  runs = await import("../run-store.js");
  events = await import("../events.js");
  hooks = await import("../index.js");
  schedule = await import("../../calendar/schedule-patch.js");
  db = (await import("../../shared/db.js")).initDb();
});
beforeEach(() => {
  clearPrivacy(db);
  db.prepare("DELETE FROM board_hook_runs").run();
  sent.length = 0;
  spawnMock.mockReset();
  spawnMock.mockResolvedValue({ ok: true, dispatched: true, session: { id: "spawned-1" } });
  config = { hooks: [spawn("watch", "worker"), notify] };
  hooks.installBoardHooks(context);
});
afterEach(() => hooks.stopBoardHooks());
afterAll(() => hooks.stopBoardHooks());

const ran = () => runs.listRuns({ limit: 50 }).runs.map((run) => [run.hook, run.event]).sort();

describe("which edits are a scheduling change", () => {
  it.each([
    [["estimateMin"], true], [["autoSchedule", "estimateKind"], true], [["fixedStart"], true], [["dailyCapMin"], true], [["progressMin"], true],
    [["dueAt"], true], [["startAt"], true], [["dueDateOnly"], true], [["title"], false], [["status"], false], [[], false],
  ])("%j: %s", (fields, expected) => {
    expect(events.boardEventNames(row({ detail: { updatedFields: fields } })).includes("todo.scheduling_changed")).toBe(expected);
  });

  it("is both events for one edit that assigns and reschedules a Todo, and neither for an audit row of another kind", () => {
    expect(events.boardEventNames(row({ detail: { updatedFields: ["assignee", "dueAt"] } }))).toEqual(["todo.assigned", "todo.scheduling_changed"]);
    expect(events.boardEventNames(row({ kind: "comment_added", detail: { updatedFields: ["dueAt"] } }))).toEqual(["todo.commented"]);
    expect(events.boardEventNames(row({ kind: "label_changed", detail: { updatedFields: ["dueAt"] } }))).toEqual([]);
  });
});

describe("a Todo's scheduling edited", () => {
  it("fires its hooks after a date edit and after a scheduling write, and not after a title edit", async () => {
    const item = store.createWorkItem({ title: "Plan the offsite" });
    edit(item.id, { dueAt: "2027-02-01T12:00:00.000Z" });
    await flush();
    expect(ran()).toEqual([["tell", "todo.scheduling_changed"], ["watch", "todo.scheduling_changed"]]);
    db.prepare("DELETE FROM board_hook_runs").run();
    edit(item.id, { title: "Plan the offsite, again" });
    await flush();
    expect(ran()).toEqual([]);
    const current = store.getWorkItem(item.id)!;
    const written = schedule.writeSchedule(db, item.id, { estimateMin: 90 }, {
      expectedVersion: current.version, actor: "operator", person: true, zone: () => "UTC", mayChooseOwner: () => true, self: "@operator", readsEnd: () => false,
    });
    expect(written.ok).toBe(true);
    await flush();
    expect(ran()).toEqual([["tell", "todo.scheduling_changed"], ["watch", "todo.scheduling_changed"]]);
    expect(sent).toHaveLength(2);
    expect(sent).toEqual(["todo.scheduling_changed Plan the offsite", "todo.scheduling_changed Plan the offsite, again"]);
  });

  it("is a private board's own: only a session for an agent on the board runs, and nothing leaves", async () => {
    makePrivate(db, "household");
    grantEmployee(db, "household", "worker");
    config = { hooks: [spawn("insider", "worker"), spawn("outsider", "stranger"), notify] };
    const item = store.createWorkItem({ title: "walrus", department: "household" });
    edit(item.id, { dueAt: "2027-02-01T12:00:00.000Z" });
    await flush();
    expect(ran()).toEqual([["insider", "todo.scheduling_changed"]]);
    expect(sent).toEqual([]);
  });
});
