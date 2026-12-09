import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A new top-level Todo that names no sprint joins the active one. Driven against the store, where
// every create path (web, API, MCP, cron, delegation, plugins) converges.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-sprint-default-"));
process.env.HUNDREDFOLD_HOME = home;

const BASE_CONFIG = "engines:\n  default: claude\n  claude: {}\nportal:\n  companyName: Acme\n  companyPrefix: ACM\n";
const writeConfig = (extra = "") => fs.writeFileSync(path.join(home, "config.yaml"), `${BASE_CONFIG}${extra}`, "utf8");

type Store = typeof import("../store.js");
type Sprints = typeof import("../sprints.js");
type Idempotent = typeof import("../create-idempotency.js");
let store: Store;
let sprints: Sprints;
let idempotent: Idempotent;

beforeAll(async () => {
  store = await import("../store.js");
  sprints = await import("../sprints.js");
  idempotent = await import("../create-idempotency.js");
  (await import("../../shared/db.js")).initDb();
});

function closeActive(): void {
  const active = sprints.listSprints().find((s) => s.status === "active");
  if (active) sprints.completeSprint(active.id, { carryTo: null, startNext: false }, "operator");
}

function startNew(name: string) {
  closeActive();
  const sprint = sprints.createSprint({ name });
  sprints.startSprint(sprint.id);
  return sprint;
}

const sprintOf = (id: string) => sprints.getWorkItemSprint(id);
const sprintEvents = (id: string) => store.listWorkItemEvents(id).filter((e) => e.kind === "sprint_changed");

describe("a new top-level Todo with no sprint named", () => {
  it("joins the active sprint, and says so in a sprint_changed event", () => {
    const running = startNew("Default Running");
    const todo = store.createWorkItem({ title: "defaults in", createdBy: "operator" });
    expect(sprintOf(todo.id)).toMatchObject({ id: running.id, status: "active" });
    expect(sprintEvents(todo.id)).toHaveLength(1);
    expect(sprintEvents(todo.id)[0]).toMatchObject({ actor: "operator", detail: { sprint: "Default Running", from: null, reason: "default" } });
    expect(store.listWorkItems({ sprint: "active", rootsOnly: true }).map((i) => i.id)).toContain(todo.id);
  });

  it("is created with no sprint, and no error, when none is active", () => {
    closeActive();
    sprints.createSprint({ name: "Default Only Planned" });
    const todo = store.createWorkItem({ title: "nothing running" });
    expect(sprintOf(todo.id)).toBeNull();
    expect(sprintEvents(todo.id)).toEqual([]);
  });

  it("is placed in the system-created Todos too: cron, delegation and connector sources", () => {
    const running = startNew("Default System");
    for (const source of ["cron", "delegation", "connector", "session"] as const) {
      const todo = store.createWorkItem({ title: `from ${source}`, source, sourceRef: `${source}:default-system`, createdBy: `${source}:maker` });
      expect(sprintOf(todo.id), source).toMatchObject({ id: running.id });
    }
  });

  it("is not touched in a Todo that already exists: no retroactive placement", () => {
    closeActive();
    const before = store.createWorkItem({ title: "predates the sprint" });
    startNew("Default Not Retroactive");
    expect(sprintOf(before.id)).toBeNull();
  });
});

describe("a sprint named on create", () => {
  it("wins over the active one: by id, by name, and as `active`", () => {
    const running = startNew("Named Running");
    const other = sprints.createSprint({ name: "Named Other" });
    const third = sprints.createSprint({ name: "Named Third" });
    expect(sprintOf(store.createWorkItem({ title: "by id", sprint: other.id }).id)).toMatchObject({ id: other.id });
    expect(sprintOf(store.createWorkItem({ title: "by name", sprint: "named third" }).id)).toMatchObject({ id: third.id });
    expect(sprintOf(store.createWorkItem({ title: "by active", sprint: "active" }).id)).toMatchObject({ id: running.id });
  });

  it("is refused as a move would be, and leaves no Todo behind", () => {
    startNew("Named Refusals");
    const before = store.queryWorkItems({ limit: 1 }).total;
    expect(() => store.createWorkItem({ title: "ghost", sprint: "Ghost" })).toThrow(/open sprints/);
    const done = startNew("Named Refusals Done");
    closeActive();
    expect(() => store.createWorkItem({ title: "into the closed", sprint: done.id })).toThrow(/is closed/);
    expect(() => store.createWorkItem({ title: "none running", sprint: "active" })).toThrow(/no sprint is active/);
    expect(store.queryWorkItems({ limit: 1 }).total).toBe(before);
  });
});

describe("an explicit opt-out", () => {
  it.each([[null], ["none"], [" None "]])("creates with no sprint for %j while one is active", (sprint) => {
    startNew(`Opt Out ${Math.random().toString(36).slice(2)}`);
    const todo = store.createWorkItem({ title: "opted out", sprint });
    expect(sprintOf(todo.id)).toBeNull();
    expect(sprintEvents(todo.id)).toEqual([]);
  });
});

describe("a sub-Todo", () => {
  it("gets no default of its own, and follows whatever its root has", () => {
    const running = startNew("Sub Running");
    const root = store.createWorkItem({ title: "root in sprint" });
    const child = store.createWorkItem({ title: "child", parentId: root.id });
    expect(sprintOf(child.id)).toMatchObject({ id: running.id }); // derived from the root
    expect(sprintEvents(child.id)).toEqual([]);
    // No membership of its own: the sprint counts top-level Todos only, so the child adds nothing.
    expect(sprints.listSprints().find((s) => s.id === running.id)!.total).toBe(1);
  });

  it("under a root that is in no sprint stays in none, even with one active", () => {
    closeActive();
    const root = store.createWorkItem({ title: "unsprinted root" });
    startNew("Sub Started Later");
    const child = store.createWorkItem({ title: "late child", parentId: root.id });
    expect(sprintOf(root.id)).toBeNull();
    expect(sprintOf(child.id)).toBeNull();
    expect(sprintEvents(child.id)).toEqual([]);
  });

  it("refuses a named sprint, naming the root, and accepts null as no opinion", () => {
    startNew("Sub Refusal");
    const root = store.createWorkItem({ title: "root" });
    expect(() => store.createWorkItem({ title: "child", parentId: root.id, sprint: "Sub Refusal" }))
      .toThrow(new RegExp(`sub-tasks follow their top-level Todo, so set the sprint on ${root.id}`));
    const child = store.createWorkItem({ title: "child", parentId: root.id, sprint: null });
    expect(sprintOf(child.id)).toMatchObject({ name: "Sub Refusal" });
    // `none` is the same opt-out as null, so it is no opinion on a sub-Todo too.
    const none = store.createWorkItem({ title: "child none", parentId: root.id, sprint: " None " });
    expect(sprintOf(none.id)).toMatchObject({ name: "Sub Refusal" });
  });
});

describe("a replayed create", () => {
  it("by source ref returns the Todo untouched, wherever it has moved since", () => {
    const running = startNew("Replay Ref");
    const first = store.createWorkItem({ title: "mint", source: "cron", sourceRef: "cron:job:replay-ref" });
    expect(sprintOf(first.id)).toMatchObject({ id: running.id });
    sprints.setWorkItemSprint(first.id, null, "operator");
    const again = store.createWorkItem({ title: "mint", source: "cron", sourceRef: "cron:job:replay-ref" });
    expect(again.id).toBe(first.id);
    expect(sprintOf(first.id)).toBeNull();
    expect(sprintEvents(first.id).map((e) => e.detail?.sprint)).toEqual(["Replay Ref", null]);
  });

  it("by idempotency key keeps the first placement, even after the active sprint changed", () => {
    const first = startNew("Replay Key A");
    const input = { title: "keyed", source: "session" as const, sourceRef: "session:abc:idempotency:k1" };
    const made = idempotent.createWorkItemIdempotent(input, "default-key-1");
    expect(made.replayed).toBe(false);
    expect(sprintOf(made.item.id)).toMatchObject({ id: first.id });

    startNew("Replay Key B"); // completing A carries the Todo on; B is now the active one
    sprints.setWorkItemSprint(made.item.id, null, "operator");
    const replay = idempotent.createWorkItemIdempotent(input, "default-key-1");
    expect(replay).toMatchObject({ replayed: true, item: { id: made.item.id } });
    expect(sprintOf(made.item.id)).toBeNull();
    expect(sprintEvents(made.item.id).map((e) => e.detail?.sprint)).toEqual(["Replay Key A", null]);
  });

  it("with the opt-out is a different request than one that left the sprint out", () => {
    startNew("Replay Fingerprint");
    const input = { title: "fp", source: "session" as const, sourceRef: "session:abc:idempotency:fp" };
    const made = idempotent.createWorkItemIdempotent({ ...input, sprint: null }, "default-key-fp");
    expect(sprintOf(made.item.id)).toBeNull();
    // `none` and null are one request, and replay.
    expect(idempotent.createWorkItemIdempotent({ ...input, sprint: "none" }, "default-key-fp").replayed).toBe(true);
    // Leaving it out (the default) or naming one is not what the first call asked for.
    expect(() => idempotent.createWorkItemIdempotent(input, "default-key-fp")).toThrow(idempotent.WorkItemCreateIdempotencyConflictError);
    expect(() => idempotent.createWorkItemIdempotent({ ...input, sprint: "active" }, "default-key-fp")).toThrow(idempotent.WorkItemCreateIdempotencyConflictError);
  });

  it("with no sprint said hashes as it did before sprints could be named on create", () => {
    startNew("Replay Legacy");
    const input = { title: "legacy", source: "session" as const, sourceRef: "session:abc:idempotency:legacy" };
    const made = idempotent.createWorkItemIdempotent(input, "default-key-legacy");
    expect(idempotent.createWorkItemIdempotent(input, "default-key-legacy")).toMatchObject({ replayed: true, item: { id: made.item.id } });
  });
});

describe("gateway.todoDefaultSprint", () => {
  it("false leaves an unnamed Todo in no sprint, while a named sprint still places it", () => {
    const running = startNew("Switch Running");
    writeConfig("gateway:\n  todoDefaultSprint: false\n");
    try {
      expect(sprintOf(store.createWorkItem({ title: "switch off" }).id)).toBeNull();
      expect(sprintOf(store.createWorkItem({ title: "switch off, named", sprint: "active" }).id)).toMatchObject({ id: running.id });
    } finally {
      fs.rmSync(path.join(home, "config.yaml"));
    }
  });

  it("is on when unset or true", () => {
    const running = startNew("Switch On");
    for (const extra of ["", "gateway:\n  todoDefaultSprint: true\n"]) {
      writeConfig(extra);
      try {
        expect(sprintOf(store.createWorkItem({ title: `switch on ${extra.length}` }).id)).toMatchObject({ id: running.id });
      } finally {
        fs.rmSync(path.join(home, "config.yaml"));
      }
    }
  });

  it("refuses a value that is not a boolean", async () => {
    const { validateConfigShape } = await import("../../shared/config.js");
    const base = { engines: { default: "claude", claude: {} } };
    expect(validateConfigShape({ ...base, gateway: { todoDefaultSprint: "no" } }, {}).join("\n")).toMatch(/gateway\.todoDefaultSprint must be a boolean/);
    expect(validateConfigShape({ ...base, gateway: { todoDefaultSprint: false } }, {}).join("\n")).not.toMatch(/todoDefaultSprint/);
  });
});
