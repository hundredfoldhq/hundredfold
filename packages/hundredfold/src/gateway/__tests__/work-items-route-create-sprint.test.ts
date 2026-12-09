import { beforeAll, describe, expect, it } from "vitest";
import { api, ctx, makeReq, makeRes, operatorHeaders, reg, store, toolHeaders } from "./helpers/work-items-route-harness.js";

// POST /api/work-items and the sprint a new top-level Todo lands in: the active one by default, whatever
// the body names instead, nothing for an explicit null or `none`, and never an opinion on a sub-task.

let sprints: typeof import("../../work-items/sprints.js");

beforeAll(async () => {
  sprints = await import("../../work-items/sprints.js");
});

async function create(body: Record<string, unknown>, headers: Record<string, string> = operatorHeaders) {
  const out = makeRes();
  await api.handleApiRequest(makeReq("POST", "/api/work-items", body, headers), out.res, ctx);
  return out;
}

function startNew(name: string) {
  const active = sprints.listSprints().find((s) => s.status === "active");
  if (active) sprints.completeSprint(active.id, { carryTo: null, startNext: false }, "operator");
  const sprint = sprints.createSprint({ name });
  sprints.startSprint(sprint.id);
  return sprint;
}

const closeActive = () => {
  const active = sprints.listSprints().find((s) => s.status === "active");
  if (active) sprints.completeSprint(active.id, { carryTo: null, startNext: false }, "operator");
};

describe("POST /api/work-items — sprint at creation", () => {
  it("puts a Todo that names no sprint in the active one, and returns the sprint", async () => {
    const running = startNew("Route Default Running");
    const out = await create({ title: "web form default" });
    expect(out.status).toBe(201);
    expect(out.body.sprint).toEqual({ id: running.id, name: running.name, status: "active" });
    expect(sprints.getWorkItemSprint(out.body.workItem.id)).toMatchObject({ id: running.id });
  });

  it("does the same for an agent session, and attributes the placement to it as a move would be", async () => {
    const running = startNew("Route Default Agent");
    const caller = reg.createSession({ engine: "codex", source: "web", sourceRef: "sprint-default-agent", title: "caller", employee: "platform-worker" });
    const out = await create({ title: "agent default" }, toolHeaders(caller.id));
    expect(out.status).toBe(201);
    expect(out.body.sprint).toMatchObject({ id: running.id });
    expect(store.listWorkItemEvents(out.body.workItem.id).find((e) => e.kind === "sprint_changed")).toMatchObject({ actor: `session:${caller.id}`, detail: { reason: "default" } });
  });

  it("creates with no sprint and no error when none is active", async () => {
    closeActive();
    const out = await create({ title: "no active sprint" });
    expect(out.status).toBe(201);
    expect(out.body.sprint).toBeUndefined();
    expect(sprints.getWorkItemSprint(out.body.workItem.id)).toBeNull();
  });

  it("lets a named sprint win: by id, by name and as `active`", async () => {
    const running = startNew("Route Named Running");
    const planned = sprints.createSprint({ name: "Route Named Planned" });
    const other = sprints.createSprint({ name: "Route Named Other" });
    expect((await create({ title: "by id", sprint: planned.id })).body.sprint).toMatchObject({ id: planned.id });
    expect((await create({ title: "by name", sprint: "route named other" })).body.sprint).toMatchObject({ id: other.id });
    expect((await create({ title: "by active", sprint: "active" })).body.sprint).toMatchObject({ id: running.id });
  });

  it.each([[null], ["none"], ["None"]])("opts out with %j: the Todo has no sprint though one is active", async (sprint) => {
    startNew(`Route Opt Out ${Math.random().toString(36).slice(2)}`);
    const out = await create({ title: "opted out", sprint });
    expect(out.status).toBe(201);
    expect(out.body.sprint).toBeUndefined();
    expect(sprints.getWorkItemSprint(out.body.workItem.id)).toBeNull();
    expect(store.listWorkItemEvents(out.body.workItem.id).some((e) => e.kind === "sprint_changed")).toBe(false);
  });

  it("refuses an empty or non-string sprint, and an unknown one, creating nothing", async () => {
    startNew("Route Refusals");
    const before = store.queryWorkItems({ limit: 1 }).total;
    for (const sprint of ["", "  ", 7, true, {}]) expect((await create({ title: "bad", sprint })).status, JSON.stringify(sprint)).toBe(400);
    const ghost = await create({ title: "ghost", sprint: "Ghost" });
    expect(ghost.status).toBe(400);
    expect(ghost.body.error).toMatch(/open sprints/);
    expect(store.queryWorkItems({ limit: 1 }).total).toBe(before);
  });

  it("gives a sub-Todo no default of its own: it reads its root's sprint, and a named one is refused", async () => {
    const running = startNew("Route Sub Running");
    const root = (await create({ title: "root" })).body.workItem;
    const child = await create({ title: "child", parentId: root.id });
    expect(child.status).toBe(201);
    expect(child.body.sprint).toBeUndefined(); // nothing was placed for it
    expect(sprints.getWorkItemSprint(child.body.workItem.id)).toMatchObject({ id: running.id }); // derived
    expect(store.listWorkItemEvents(child.body.workItem.id).some((e) => e.kind === "sprint_changed")).toBe(false);

    const refused = await create({ title: "child 2", parentId: root.id, sprint: "Route Sub Running" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(new RegExp(`sub-tasks follow their top-level Todo, so set the sprint on ${root.id}`));
    // null on a sub-Todo is no opinion at all, not an opt-out of the root's sprint.
    for (const sprint of [null, "none", " None "]) {
      const nulled = await create({ title: "child 3", parentId: root.id, sprint });
      expect(nulled.status, JSON.stringify(sprint)).toBe(201);
      expect(sprints.getWorkItemSprint(nulled.body.workItem.id)).toMatchObject({ id: running.id });
    }
  });

  it("leaves a sub-Todo of an unsprinted root unsprinted though a sprint is active now", async () => {
    closeActive();
    const root = (await create({ title: "old root" })).body.workItem;
    startNew("Route Sub Later");
    const child = await create({ title: "late child", parentId: root.id });
    expect(sprints.getWorkItemSprint(child.body.workItem.id)).toBeNull();
  });

  describe("under an idempotency key", () => {
    it("replays without changing the sprint, even after the Todo moved and another sprint became active", async () => {
      const first = startNew("Route Idem A");
      const sent = { title: "keyed default", idempotencyKey: "route-sprint-default" };
      const made = await create(sent);
      expect(made.status).toBe(201);
      expect(made.body.sprint).toMatchObject({ id: first.id });

      startNew("Route Idem B");
      sprints.setWorkItemSprint(made.body.workItem.id, null, "operator");
      const replay = await create(sent);
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({ replayed: true, workItem: { id: made.body.workItem.id } });
      expect(replay.body.sprint).toBeUndefined();
      expect(sprints.getWorkItemSprint(made.body.workItem.id)).toBeNull();
      expect(store.listWorkItemEvents(made.body.workItem.id).filter((e) => e.kind === "sprint_changed")).toHaveLength(2);
    });

    it("keeps the opt-out distinct from leaving the sprint out, and null the same as `none`", async () => {
      startNew("Route Idem Opt Out");
      const made = await create({ title: "keyed opt-out", sprint: null, idempotencyKey: "route-sprint-optout" });
      expect(made.status).toBe(201);
      expect(sprints.getWorkItemSprint(made.body.workItem.id)).toBeNull();
      expect((await create({ title: "keyed opt-out", sprint: "none", idempotencyKey: "route-sprint-optout" })).status).toBe(200);
      const conflict = await create({ title: "keyed opt-out", idempotencyKey: "route-sprint-optout" });
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe("todo_create_idempotency_conflict");
      expect(sprints.getWorkItemSprint(made.body.workItem.id)).toBeNull();
    });
  });
});
