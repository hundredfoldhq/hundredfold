import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
  ensureSessionCapability,
} from "../../mcp/identity.js";
import { call, home, startRouteHarness, stopRouteHarness, unavailableEngines, type Registry, type WorkItems } from "./todo-route-harness.js";

fs.writeFileSync(
  path.join(home, "org", "planner.yaml"),
  ["name: planner", "displayName: Planner", "department: platform", "rank: employee", "engine: codex", "model: gpt-5.6-sol", "persona: Plans work", ""].join("\n"),
);

/**
 * Scheduling a dispatch over REST: `POST /api/work-items/:id/dispatch {at}` writes the Todo's start date and an arm in one
 * step, `DELETE .../dispatch-schedule` takes the arm and keeps the date, and pressing Dispatch on an armed Todo starts it now.
 */

let registry: Registry;
let workItems: WorkItems;
let schedule: typeof import("../../work-items/dispatch-schedule.js");
let db: import("better-sqlite3").Database;

const HOUR = 3_600_000;
const inFuture = (ms: number): string => new Date(Date.now() + ms).toISOString();

function callerHeaders(sessionId: string): Record<string, string> {
  return {
    [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    [CALLER_SESSION_HEADER]: sessionId,
    [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(sessionId),
  };
}

function creator(sourceRef: string) {
  return registry.createSession({ engine: "codex", source: "web", sourceRef, connector: "web", employee: "planner", prompt: "scheduled dispatch" });
}

function stranger() {
  return registry.createSession({ engine: "codex", source: "web", sourceRef: `route-worker:${Math.random()}`, connector: "web", employee: "route-worker", prompt: "unrelated" });
}

function todoOf(createdBySession?: string) {
  return workItems.createWorkItem({
    title: "Scheduled dispatch subject",
    source: createdBySession ? "session" : "human",
    ...(createdBySession ? { sourceRef: `session:${createdBySession}:idempotency:${Math.random()}`, createdBy: `session:${createdBySession}`, department: "platform" } : {}),
  });
}

const events = (id: string) => workItems.listWorkItemEvents(id);
const kinds = (id: string) => events(id).map((event) => event.kind);

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  schedule = await import("../../work-items/dispatch-schedule.js");
  db = (await import("../../shared/db.js")).initDb();
});

afterAll(async () => {
  await stopRouteHarness();
});

describe("POST /api/work-items/:id/dispatch with `at` in the future", () => {
  it("writes the start date and the arm, answers {scheduled, workItemId, at} and starts nothing", async () => {
    const item = todoOf();
    const at = inFuture(2 * HOUR);
    const sessionsBefore = registry.countSessions();

    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ scheduled: true, workItemId: item.id, at });
    expect(registry.countSessions()).toBe(sessionsBefore);
    expect(workItems.getWorkItem(item.id)).toMatchObject({ startAt: at, status: "backlog" });
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at, by: "operator" });
    const event = events(item.id).find((entry) => entry.kind === "dispatch_scheduled");
    expect(event?.detail).toMatchObject({ at, by: "operator" });
    expect(event?.actor).toBe("operator");
  });

  it("normalises the instant, so an offset is stored as the UTC time", async () => {
    const item = todoOf();
    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at: new Date(Date.now() + 3 * HOUR).toISOString().replace("Z", "+00:00") });
    expect(response.status).toBe(200);
    expect(response.body.at).toMatch(/Z$/);
  });

  it("carries `scheduledDispatch` on the Todo (detail and list) only while it is armed", async () => {
    const item = todoOf();
    const plain = todoOf();
    const at = inFuture(4 * HOUR);
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at });

    const detail = await call("GET", `/api/work-items/${item.id}`);
    expect(detail.body.scheduledDispatch).toEqual({ at, by: "operator" });
    expect((await call("GET", `/api/work-items/${plain.id}`)).body).not.toHaveProperty("scheduledDispatch");

    const list = await call("GET", "/api/work-items?limit=200");
    const rows = new Map<string, any>(list.body.workItems.map((row: any) => [row.id, row]));
    expect(rows.get(item.id).scheduledDispatch).toEqual({ at, by: "operator" });
    expect(rows.get(plain.id)).not.toHaveProperty("scheduledDispatch");

    await call("DELETE", `/api/work-items/${item.id}/dispatch-schedule`);
    expect((await call("GET", `/api/work-items/${item.id}`)).body).not.toHaveProperty("scheduledDispatch");
  });

  it("a repeat POST reschedules: one arm, the new time, the old one in the event", async () => {
    const item = todoOf();
    const first = inFuture(2 * HOUR);
    const second = inFuture(5 * HOUR);
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at: first });
    const again = await call("POST", `/api/work-items/${item.id}/dispatch`, { at: second });

    expect(again.status).toBe(200);
    expect(db.prepare("SELECT COUNT(*) FROM work_item_dispatch_schedules WHERE work_item_id = ?").pluck().get(item.id)).toBe(1);
    expect(workItems.getWorkItem(item.id)!.startAt).toBe(second);
    expect(events(item.id).filter((entry) => entry.kind === "dispatch_scheduled").at(-1)?.detail).toMatchObject({ at: second, previousAt: first });
  });

  it("refuses a bad time, one without a zone, a past-the-limit one and a non-string, arming nothing", async () => {
    const item = todoOf();
    for (const at of ["next tuesday", "2030-01", "2030-06-01T09:00:00"]) {
      const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at });
      expect(response.status, at).toBe(400);
      expect(response.body.error).toMatch(/ISO 8601/);
    }
    const far = await call("POST", `/api/work-items/${item.id}/dispatch`, { at: inFuture(367 * 24 * HOUR) });
    expect(far.status).toBe(400);
    expect(far.body.error).toMatch(/366 days/);
    const number = await call("POST", `/api/work-items/${item.id}/dispatch`, { at: 1234 });
    expect(number.status).toBe(400);
    expect((await call("POST", `/api/work-items/${item.id}/dispatch`, ["at"])).status).toBe(400);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    expect(workItems.getWorkItem(item.id)!.startAt).toBeNull();
  });

  it("accepts a time 365 days ahead", async () => {
    const item = todoOf();
    expect((await call("POST", `/api/work-items/${item.id}/dispatch`, { at: inFuture(365 * 24 * HOUR) })).status).toBe(200);
  });

  it("refuses a time after the Todo's due date with the date-order text, and arms nothing", async () => {
    const item = workItems.createWorkItem({ title: "due soon", source: "human", dueAt: inFuture(3 * HOUR) });
    const at = inFuture(6 * HOUR);
    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe(`startAt (${at}) must not be after dueAt (${item.dueAt})`);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
  });

  it("is for a backlog Todo only: any other status is 409, a closed one with the usual refusal", async () => {
    const executing = todoOf();
    await call("POST", `/api/work-items/${executing.id}/status`, { status: "executing" });
    const refused = await call("POST", `/api/work-items/${executing.id}/dispatch`, { at: inFuture(2 * HOUR) });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/executing, not backlog/);
    expect(schedule.scheduledDispatchOf(db, executing.id)).toBeUndefined();

    const done = todoOf();
    await call("POST", `/api/work-items/${done.id}/status`, { status: "done" });
    const sticky = await call("POST", `/api/work-items/${done.id}/dispatch`, { at: inFuture(2 * HOUR) });
    expect(sticky.status).toBe(409);
    expect(sticky.body.code).toBe("TODO_NOT_DISPATCHABLE");
  });

  it("answers 404 for an unknown Todo", async () => {
    expect((await call("POST", "/api/work-items/TST-99999/dispatch", { at: inFuture(2 * HOUR) })).status).toBe(404);
  });
});

describe("POST /api/work-items/:id/dispatch with `at` at or before now", () => {
  it("starts the Dispatcher now, within the five-second slack and for a time already gone, arming nothing", async () => {
    for (const at of [new Date(Date.now() + 2000).toISOString(), new Date(Date.now() - HOUR).toISOString()]) {
      const item = todoOf();
      const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at });
      expect(response.status, at).toBe(201);
      expect(registry.getSession(response.body.sessionId)).toMatchObject({ employee: "todo-dispatcher" });
      expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
      expect(workItems.getWorkItem(item.id)!.startAt).toBeNull();
    }
  });

  it("still starts with no body at all, and with an empty object", async () => {
    const bare = todoOf();
    expect((await call("POST", `/api/work-items/${bare.id}/dispatch`)).status).toBe(201);
    const empty = todoOf();
    expect((await call("POST", `/api/work-items/${empty.id}/dispatch`, {})).status).toBe(201);
  });
});

describe("who may schedule", () => {
  it("lets a session with standing arm it, and records the session as the one who armed it", async () => {
    const session = creator("planner:sched-1");
    const item = todoOf(session.id);
    const at = inFuture(2 * HOUR);
    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at }, callerHeaders(session.id));
    expect(response.status).toBe(200);
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at, by: `session:${session.id}` });
    expect(events(item.id).find((entry) => entry.kind === "dispatch_scheduled")?.actor).toBe(`session:${session.id}`);
  });

  it("refuses a session with no standing, naming the employee, and arms nothing", async () => {
    const outsider = stranger();
    const item = todoOf();
    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at: inFuture(2 * HOUR) }, callerHeaders(outsider.id));
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/route-worker/);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    expect(workItems.getWorkItem(item.id)!.startAt).toBeNull();
  });

  it("refuses a session the operator detached from the Todo", async () => {
    const session = creator("planner:sched-2");
    const item = todoOf(session.id);
    workItems.linkSession(item.id, session.id, "operator", "execute");
    const detached = await call("POST", `/api/work-items/${item.id}/sessions/${session.id}/detach`, {});
    expect(detached.status).toBe(200);
    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at: inFuture(2 * HOUR) }, callerHeaders(session.id));
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("SESSION_DETACHED_FROM_TODO");
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
  });

  it("refuses an unidentified tool call (a tool header with no session)", async () => {
    const item = todoOf();
    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, { at: inFuture(2 * HOUR) }, { [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE });
    expect(response.status).toBe(403);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
  });
});

describe("pressing Dispatch on an armed Todo", () => {
  it("starts it now and clears both the arm and the start date", async () => {
    const item = todoOf();
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at: inFuture(6 * HOUR) });

    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, {});

    expect(response.status).toBe(201);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    expect(workItems.getWorkItem(item.id)!.startAt).toBeNull();
    expect(events(item.id).find((entry) => entry.kind === "dispatch_schedule_cancelled")?.detail).toMatchObject({ reason: "dispatched now" });
  });

  it("still refuses an un-armed Todo whose start date is ahead", async () => {
    const item = workItems.createWorkItem({ title: "held", source: "human", startAt: inFuture(6 * HOUR) });
    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, {});
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("TODO_START_DATE_AHEAD");
    expect(workItems.getWorkItem(item.id)!.startAt).toBe(item.startAt);
  });

  it("leaves the schedule as it was when the press is refused", async () => {
    const item = todoOf();
    const at = inFuture(6 * HOUR);
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at });
    const outsider = stranger();
    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, {}, callerHeaders(outsider.id));
    expect(response.status).toBe(403);
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at, by: "operator" });
  });

  it("leaves the schedule as it was when the start itself is refused after the standing check passes", async () => {
    const item = todoOf();
    const at = inFuture(6 * HOUR);
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at });
    unavailableEngines.add("codex");
    let response: Awaited<ReturnType<typeof call>>;
    try {
      response = await call("POST", `/api/work-items/${item.id}/dispatch`, {});
    } finally {
      unavailableEngines.delete("codex");
    }
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.error).toEqual(expect.any(String));
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(0);
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at, by: "operator" });
    expect(workItems.getWorkItem(item.id)!.startAt).toBe(at);
    expect(kinds(item.id)).not.toContain("dispatch_schedule_cancelled");
  });
});

describe("DELETE /api/work-items/:id/dispatch-schedule", () => {
  it("disarms, keeps the start date and records the cancellation once", async () => {
    const item = todoOf();
    const at = inFuture(2 * HOUR);
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at });

    const first = await call("DELETE", `/api/work-items/${item.id}/dispatch-schedule`);
    const second = await call("DELETE", `/api/work-items/${item.id}/dispatch-schedule`);

    expect(first).toMatchObject({ status: 200, body: { scheduled: false } });
    expect(second).toMatchObject({ status: 200, body: { scheduled: false } });
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    expect(workItems.getWorkItem(item.id)!.startAt).toBe(at);
    expect(kinds(item.id).filter((kind) => kind === "dispatch_schedule_cancelled")).toHaveLength(1);
  });

  it("is a success on a Todo that was never armed", async () => {
    const item = todoOf();
    expect((await call("DELETE", `/api/work-items/${item.id}/dispatch-schedule`)).body).toEqual({ scheduled: false });
    expect(kinds(item.id)).not.toContain("dispatch_schedule_cancelled");
  });

  it("answers 404 for an unknown Todo, and 403 for a session with no standing, leaving the arm", async () => {
    expect((await call("DELETE", "/api/work-items/TST-99999/dispatch-schedule")).status).toBe(404);
    const item = todoOf();
    const at = inFuture(2 * HOUR);
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at });
    const outsider = stranger();
    const response = await call("DELETE", `/api/work-items/${item.id}/dispatch-schedule`, undefined, callerHeaders(outsider.id));
    expect(response.status).toBe(403);
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at, by: "operator" });
  });

  it("refuses a session the operator detached from the Todo, leaving the arm", async () => {
    const session = creator("planner:sched-4");
    const item = todoOf(session.id);
    const at = inFuture(2 * HOUR);
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at }, callerHeaders(session.id));
    workItems.linkSession(item.id, session.id, "operator", "execute");
    expect((await call("POST", `/api/work-items/${item.id}/sessions/${session.id}/detach`, {})).status).toBe(200);
    const response = await call("DELETE", `/api/work-items/${item.id}/dispatch-schedule`, undefined, callerHeaders(session.id));
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("SESSION_DETACHED_FROM_TODO");
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at, by: `session:${session.id}` });
    expect(kinds(item.id)).not.toContain("dispatch_schedule_cancelled");
  });

  it("lets the session that armed it cancel it", async () => {
    const session = creator("planner:sched-3");
    const item = todoOf(session.id);
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at: inFuture(2 * HOUR) }, callerHeaders(session.id));
    const response = await call("DELETE", `/api/work-items/${item.id}/dispatch-schedule`, undefined, callerHeaders(session.id));
    expect(response.body).toEqual({ scheduled: false });
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
  });
});

describe("the edit pen", () => {
  it("clearing startAt over PATCH cancels the dispatch, and moving it moves the dispatch", async () => {
    const item = todoOf();
    await call("POST", `/api/work-items/${item.id}/dispatch`, { at: inFuture(2 * HOUR) });
    const moved = inFuture(9 * HOUR);
    const patched = await call("PATCH", `/api/work-items/${item.id}`, { startAt: moved, expectedVersion: workItems.getWorkItem(item.id)!.version });
    expect(patched.status).toBe(200);
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at: moved, by: "operator" });
    // The answer carries the armed dispatch as a read does: the moved time, then nothing once cleared.
    expect(patched.body.scheduledDispatch).toEqual({ at: moved, by: "operator" });

    const cleared = await call("PATCH", `/api/work-items/${item.id}`, { startAt: null, expectedVersion: workItems.getWorkItem(item.id)!.version });
    expect(cleared.status).toBe(200);
    expect(cleared.body).not.toHaveProperty("scheduledDispatch");
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    expect(kinds(item.id)).toContain("dispatch_schedule_cancelled");
  });
});
