import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, config, context, startRouteHarness, stopRouteHarness } from "../../gateway/__tests__/todo-route-harness.js";

// Loaded as the file is imported, not in a hook with a time limit: compiling it is nearly all the setup takes.
await import("../../gateway/api.js");

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let store: Awaited<ReturnType<typeof startRouteHarness>>["workItems"];
let db: import("better-sqlite3").Database;

const calendar = { enabled: true, timeZone: "Europe/London" };

/** Run `fn` with the calendar switched as given; it is on by default in this file. */
function useCalendar(block: typeof calendar | { enabled?: boolean; timeZone?: string } | undefined) {
  (context as { getConfig: typeof config }).getConfig = () => ({ ...config(), ...(block ? { calendar: block } : {}) });
}

beforeAll(async () => {
  ({ registry, workItems: store } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  useCalendar(calendar);
});
afterAll(async () => {
  useCalendar(undefined);
  await stopRouteHarness();
});

const create = async (body: Record<string, unknown>) => {
  const reply = await call("POST", "/api/work-items", body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.workItem as { id: string; version: number; dueAt: string | null; startAt: string | null };
};
const patch = (id: string, body: Record<string, unknown>) =>
  call("PATCH", `/api/work-items/${id}`, { expectedVersion: store.getWorkItem(id)!.version, ...body });
const schedule = async (id: string) => (await call("GET", `/api/work-items/${id}/schedule`)).body;
const patchSchedule = (id: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  call("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: store.getWorkItem(id)!.version, ...body }, headers);
const flags = (id: string) => db.prepare("SELECT field FROM todo_time_precision WHERE todo_id = ? ORDER BY field").pluck().all(id);

/** Headers of a tool call from a new session, of the harness's employee unless `employee` is null. */
async function toolCaller(employee: string | null = "route-worker") {
  const identity = await import("../../mcp/identity.js");
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, ...(employee ? { employee } : {}) } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
}

describe("with the calendar off", () => {
  it("answers 404 calendar_disabled on every calendar route", async () => {
    useCalendar({ enabled: false });
    const { id } = await create({ title: "off" });
    const routes: Array<[string, string]> = [
      ["GET", "/api/calendar?from=2026-03-01&to=2026-03-07"], ["GET", "/api/calendar/settings"], ["PATCH", "/api/calendar/settings"],
      ["GET", `/api/work-items/${id}/schedule`], ["PATCH", `/api/work-items/${id}/schedule`], ["POST", "/api/calendar/busy"],
    ];
    for (const [method, url] of routes) {
      const reply = await call(method, url, method === "GET" ? undefined : {});
      expect([url, reply.status, reply.body.code]).toEqual([url, 404, "calendar_disabled"]);
    }
    useCalendar(calendar);
  });

  it("is on where config says nothing of it, with each person's own still to be turned on", async () => {
    for (const block of [undefined, {}]) {
      useCalendar(block);
      expect(await call("GET", "/api/calendar/settings")).toMatchObject({ status: 200, body: { owner: "@operator", enabled: false } });
    }
    useCalendar(calendar);
  });

  it("takes and stores the dates the Todo routes took before, unchanged", async () => {
    useCalendar({ enabled: false });
    const item = await create({ title: "dated", dueAt: "2026-03-05", startAt: "2026-03-02T09:30:00+01:00" });
    expect([item.dueAt, item.startAt]).toEqual(["2026-03-05T00:00:00.000Z", "2026-03-02T08:30:00.000Z"]);
    // A day no calendar has rolls over, as `new Date` reads it.
    const impossible = await create({ title: "rolls over", dueAt: "2026-02-30" });
    expect(impossible.dueAt).toBe("2026-03-02T00:00:00.000Z");
    expect((await patch(impossible.id, { dueAt: "2026-04-31", startAt: "2026-02-29" })).body.workItem)
      .toMatchObject({ dueAt: "2026-05-01T00:00:00.000Z", startAt: "2026-03-01T00:00:00.000Z" });
    const picked = await patch(item.id, { dueAt: "2026-03-06T12:00:00.000Z", startAt: "2026-03-03T00:00:00.000Z" });
    expect(picked.status).toBe(200);
    expect([picked.body.workItem.dueAt, picked.body.workItem.startAt]).toEqual(["2026-03-06T12:00:00.000Z", "2026-03-03T00:00:00.000Z"]);
    const cleared = await patch(item.id, { dueAt: null, startAt: null });
    expect([cleared.body.workItem.dueAt, cleared.body.workItem.startAt]).toEqual([null, null]);
    for (const [body, error] of [
      [{ dueAt: "soon" }, "dueAt must be an ISO 8601 timestamp or null"],
      [{ dueAt: "" }, "dueAt must be an ISO 8601 timestamp or null"],
      [{ startAt: "2026-13-01" }, "startAt must be an ISO 8601 timestamp or null"],
      [{ startAt: "2026-03-07", dueAt: "2026-03-06" }, "startAt (2026-03-07T00:00:00.000Z) must not be after dueAt (2026-03-06T00:00:00.000Z)"],
    ] as const) {
      const refused = await patch(item.id, body);
      expect([refused.status, refused.body.error]).toEqual([400, error]);
    }
    expect((await call("POST", "/api/work-items", { title: "bad", dueAt: "soon" })).body.error).toBe("dueAt must be an ISO 8601 timestamp");
    expect((await call("POST", "/api/work-items", { title: "blank", dueAt: " ", startAt: "" })).status).toBe(201);
    expect((await call("GET", "/api/work-items?since=2026-03-01T09:00")).status).toBe(400);
    useCalendar(calendar);
  });
});

describe("dates without an offset", () => {
  it("are read in the operator's zone, on create and on edit", async () => {
    const item = await create({ title: "local", dueAt: "2026-07-01T16:00", startAt: "2026-01-05T09:00" });
    expect([item.dueAt, item.startAt]).toEqual(["2026-07-01T15:00:00.000Z", "2026-01-05T09:00:00.000Z"]);
    expect(flags(item.id)).toEqual([]);
    await call("PATCH", "/api/calendar/settings", { timeZone: "Asia/Tokyo" });
    const moved = await patch(item.id, { dueAt: "2026-07-02T16:00" });
    expect(moved.body.workItem.dueAt).toBe("2026-07-02T07:00:00.000Z");
    await call("PATCH", "/api/calendar/settings", { timeZone: null });
  });

  it("are read in the calendar owner's zone for a tool call", async () => {
    await call("PATCH", "/api/calendar/settings", { timeZone: "America/New_York" });
    const { id } = await create({ title: "tool" });
    const reply = await call("PATCH", `/api/work-items/${id}`, { expectedVersion: 1, dueAt: "2026-07-01T09:00" }, await toolCaller());
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body.workItem.dueAt).toBe("2026-07-01T13:00:00.000Z");
    await call("PATCH", "/api/calendar/settings", { timeZone: null });
  });
});

describe("date-only flags", () => {
  it("mark a value with no time, and clear when a time is written", async () => {
    const item = await create({ title: "flags", dueAt: "2026-03-05", startAt: "2026-03-01" });
    expect(flags(item.id)).toEqual(["due", "start"]);
    await patch(item.id, { dueAt: "2026-03-05T17:00" });
    expect(flags(item.id)).toEqual(["start"]);
    await patch(item.id, { dueAt: "2026-03-05" });
    expect(flags(item.id)).toEqual(["due", "start"]);
    await patch(item.id, { dueAt: null, startAt: null });
    expect(flags(item.id)).toEqual([]);
  });

  it("can be said outright, keeping the day as written", async () => {
    const { id } = await create({ title: "said" });
    const whole = await patch(id, { dueAt: "2026-03-05T12:00:00.000Z", dueDateOnly: true });
    expect([whole.body.workItem.dueAt, flags(id)]).toEqual(["2026-03-05T12:00:00.000Z", ["due"]]);
    const east = await patch(id, { dueAt: "2026-03-05T23:30:00-05:00", dueDateOnly: true });
    expect(east.body.workItem.dueAt).toBe("2026-03-05T00:00:00.000Z");
    const timed = await patch(id, { dueAt: "2026-03-05T00:00:00.000Z", dueDateOnly: false });
    expect([timed.body.workItem.dueAt, flags(id)]).toEqual(["2026-03-05T00:00:00.000Z", []]);
  });

  it("change, and advance the version, when only the flag does", async () => {
    const item = await create({ title: "same instant", dueAt: "2026-03-05T00:00:00.000Z" });
    const reply = await patch(item.id, { dueAt: "2026-03-05" });
    expect([reply.body.workItem.version, flags(item.id)]).toEqual([item.version + 1, ["due"]]);
  });

  it("turned on through /schedule, keep the day the caller sees", async () => {
    await call("PATCH", "/api/calendar/settings", { timeZone: "Asia/Tokyo" });
    const item = await create({ title: "morning", dueAt: "2026-01-10T08:00:00+09:00", startAt: "2026-01-09T07:00:00+09:00" });
    expect(item.dueAt).toBe("2026-01-09T23:00:00.000Z");
    const reply = await patchSchedule(item.id, { dueDateOnly: true, startDateOnly: true });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    const stored = store.getWorkItem(item.id)!;
    expect([stored.dueAt, stored.startAt]).toEqual(["2026-01-10T00:00:00.000Z", "2026-01-09T00:00:00.000Z"]);
    expect(store.listWorkItemEvents(item.id).at(-1)!.detail?.updatedFields).toEqual(["dueDateOnly", "startDateOnly", "dueAt", "startAt"]);
    const listed = async (day: string) => ((await call("GET", `/api/calendar?from=${day}&to=${day}`)).body.deadlines as Array<{ todoId: string }>)
      .some((deadline) => deadline.todoId === item.id);
    expect([await listed("2026-01-09"), await listed("2026-01-10")]).toEqual([false, true]);
    // 08:00 and 09:00 on the 10th in Tokyo: a whole-day start on that day is not after the deadline.
    const tight = await create({ title: "tight", dueAt: "2026-01-09T23:30:00.000Z", startAt: "2026-01-09T23:00:00.000Z" });
    expect((await patchSchedule(tight.id, { startDateOnly: true })).status).toBe(200);
    expect([store.getWorkItem(tight.id)!.startAt, flags(tight.id)]).toEqual(["2026-01-10T00:00:00.000Z", ["start"]]);
    // Written from London, the 23:00 start is on the 9th beside an all-day deadline that day; Tokyo reads it a day later.
    await call("PATCH", "/api/calendar/settings", { timeZone: null });
    const moved = await create({ title: "moved", dueAt: "2026-01-09", startAt: "2026-01-09T23:00:00.000Z" });
    await call("PATCH", "/api/calendar/settings", { timeZone: "Asia/Tokyo" });
    expect((await patchSchedule(moved.id, { startDateOnly: true })).status).toBe(400);
    expect([store.getWorkItem(moved.id)!.startAt, flags(moved.id)]).toEqual(["2026-01-09T23:00:00.000Z", ["due"]]);
    await call("PATCH", "/api/calendar/settings", { timeZone: null });
  });

  it("need their date in the same request", async () => {
    const { id } = await create({ title: "alone" });
    expect((await patch(id, { dueDateOnly: true, title: "x" })).body.error).toBe("dueDateOnly needs dueAt in the same request");
    expect((await patch(id, { startAt: "2026-03-05", startDateOnly: "yes" })).body.error).toBe("startDateOnly must be a boolean");
  });
});

describe("/api/work-items/:id/schedule", () => {
  const KEYS = ["todoId", "owner", "estimateMin", "estimateKind", "progressMin", "remainingMin", "autoSchedule", "minChunkMin", "noChunks",
    "dailyCapMin", "scheduleId", "deadlineKind", "fixedStart", "fixedDurationMin", "preferredTime", "preferredFlexMin", "seriesId", "dueDateOnly", "startDateOnly",
    "deadlineState", "riskReason", "dueFromRepeat", "version", "planned", "repeat", "orders", "board"];

  it("reads a Todo that has no scheduling fields", async () => {
    const item = await create({ title: "plain", dueAt: "2026-03-05" });
    const body = await schedule(item.id);
    expect(Object.keys(body)).toEqual(KEYS);
    expect(body).toMatchObject({ todoId: item.id, owner: "@operator", estimateMin: null, remainingMin: null, progressMin: 0, autoSchedule: false,
      noChunks: false, deadlineKind: "soft", dueDateOnly: true, startDateOnly: false, dueFromRepeat: false, version: item.version });
  });

  it("round-trips every field and records the edit on the Todo", async () => {
    const { id, version } = await create({ title: "round trip", dueAt: "2026-03-05" });
    const reply = await patchSchedule(id, {
      estimateMin: 90, progressMin: 30, autoSchedule: true, minChunkMin: 15, noChunks: true, dailyCapMin: 60, deadlineKind: "hard",
      fixedStart: "2026-07-01T09:00", fixedDurationMin: 45, startDateOnly: undefined, reason: "planning",
    });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({
      estimateMin: 90, estimateKind: "confirmed", progressMin: 30, remainingMin: 60, autoSchedule: true, minChunkMin: 15, noChunks: true,
      dailyCapMin: 60, deadlineKind: "hard", fixedStart: "2026-07-01T08:00:00.000Z", fixedDurationMin: 45, version: version + 1,
    });
    const { changeId, ...written } = reply.body;
    expect(changeId).toMatch(/^chg_/);
    expect(await schedule(id)).toEqual(written);
    const event = store.listWorkItemEvents(id).at(-1)!;
    expect([event.kind, event.actor, event.detail?.reason]).toEqual(["metadata_edited", "operator", "planning"]);
    expect(event.detail?.updatedFields).toEqual(expect.arrayContaining(["estimateMin", "fixedStart", "deadlineKind"]));
  });

  it("writes nothing and keeps the version when nothing differs", async () => {
    const { id } = await create({ title: "same" });
    await patchSchedule(id, { estimateMin: 30 });
    const before = store.getWorkItem(id)!.version;
    const again = await patchSchedule(id, { estimateMin: 30, autoSchedule: false });
    expect([again.status, again.body.version]).toEqual([200, before]);
  });

  it("needs a current version", async () => {
    const { id, version } = await create({ title: "versions" });
    expect((await call("PATCH", `/api/work-items/${id}/schedule`, { estimateMin: 5 })).status).toBe(428);
    await patch(id, { title: "moved on" });
    const stale = await call("PATCH", `/api/work-items/${id}/schedule`, { estimateMin: 5, expectedVersion: version });
    expect([stale.status, stale.body.code, stale.body.currentVersion]).toEqual([409, "todo_version_conflict", version + 1]);
  });

  it("refuses what is not a scheduling field or not a value of one", async () => {
    const { id } = await create({ title: "bad" });
    for (const body of [
      {}, { reason: "nothing" }, { seriesId: "s" }, { remainingMin: 4 }, { estimateMin: 0 }, { estimateMin: 1.5 }, { progressMin: -1 },
      { minChunkMin: 4 }, { dailyCapMin: 0 }, { autoSchedule: "yes" }, { deadlineKind: "firm" }, { estimateKind: "guess" },
      { estimateKind: "confirmed" }, { scheduleId: "sch_nope" }, { dueDateOnly: true }, { fixedStart: "2026-07-01T09:00" },
      { fixedDurationMin: 30 }, { fixedStart: "2026-07-01", fixedDurationMin: 30 }, { fixedStart: "2026-07-01T09:02", fixedDurationMin: 30 },
      { fixedStart: "2026-07-01T09:00", fixedDurationMin: 31 }, { owner: "someone" }, { owner: "user:nobody" },
    ]) {
      const reply = await patchSchedule(id, body);
      expect([body, reply.status]).toEqual([body, 400]);
    }
    expect((await call("PATCH", "/api/work-items/ZZZ-999/schedule", { estimateMin: 1, expectedVersion: 1 })).status).toBe(404);
  });

  it("marks who the estimate came from", async () => {
    const { id } = await create({ title: "estimates" });
    const agent = await toolCaller();
    expect((await patchSchedule(id, { estimateMin: 45 }, agent)).body.estimateKind).toBe("suggested");
    expect((await patchSchedule(id, { estimateKind: "confirmed" }, agent)).body.estimateKind).toBe("confirmed");
    expect((await patchSchedule(id, { estimateMin: 45 }, agent)).body.estimateKind).toBe("confirmed");
    expect((await patchSchedule(id, { estimateMin: 50 }, agent)).body.estimateKind).toBe("suggested");
    expect((await patchSchedule(id, { estimateMin: 30, estimateKind: "default" })).body.estimateKind).toBe("default");
    const cleared = await patchSchedule(id, { estimateMin: null });
    expect([cleared.body.estimateMin, cleared.body.estimateKind, cleared.body.remainingMin]).toEqual([null, null, null]);
  });

  const estimateOf = ({ body }: { body: any }) => [body.estimateMin, body.estimateKind];

  it("gives an auto-scheduled Todo with no estimate the default, in the same write", async () => {
    const { id, version } = await create({ title: "add to calendar" });
    const added = await patchSchedule(id, { autoSchedule: true });
    expect([...estimateOf(added), added.body.remainingMin, added.body.version]).toEqual([30, "default", 30, version + 1]);
    expect(store.listWorkItemEvents(id).at(-1)!.detail?.updatedFields).toEqual(expect.arrayContaining(["autoSchedule", "estimateMin", "estimateKind"]));
    const manual = await create({ title: "by hand" });
    expect(estimateOf(await patchSchedule(manual.id, { progressMin: 5 }))).toEqual([null, null]);
  });

  it("keeps the estimate the caller sets over the default", async () => {
    const together = await create({ title: "sized as added" });
    expect(estimateOf(await patchSchedule(together.id, { autoSchedule: true, estimateMin: 90 }))).toEqual([90, "confirmed"]);
    const later = await create({ title: "sized later" });
    await patchSchedule(later.id, { autoSchedule: true });
    expect(estimateOf(await patchSchedule(later.id, { estimateMin: 45 }, await toolCaller()))).toEqual([45, "suggested"]);
  });

  it("falls back to the default when an auto-scheduled Todo's estimate is cleared", async () => {
    const { id } = await create({ title: "cleared" });
    await patchSchedule(id, { autoSchedule: true, estimateMin: 90 });
    expect(estimateOf(await patchSchedule(id, { estimateMin: null }))).toEqual([30, "default"]);
    expect((await patchSchedule(id, { estimateMin: null, estimateKind: "confirmed" })).status).toBe(400);
    expect(estimateOf(await patchSchedule(id, { estimateMin: null, autoSchedule: false }))).toEqual([null, null]);
  });

  it("clears the duration with the fixed time", async () => {
    const { id } = await create({ title: "fixed" });
    await patchSchedule(id, { fixedStart: "2026-07-01T09:00Z", fixedDurationMin: 30 });
    const cleared = await patchSchedule(id, { fixedStart: null });
    expect([cleared.body.fixedStart, cleared.body.fixedDurationMin]).toEqual([null, null]);
  });

  it("lets a session put a Todo only on the operator's calendar", async () => {
    const { id } = await create({ title: "owners" });
    const agent = await toolCaller();
    const person = await patchSchedule(id, { owner: "@operator" }, agent);
    expect([person.status, person.body.owner]).toEqual([200, "@operator"]);
    const { createUser } = await import("../../accounts/users.js");
    const user = createUser(db, { email: "u@example.test", displayName: "U", passwordHash: "x", instanceRole: null as never, createdBy: "operator", now: Date.now() });
    const refused = await patchSchedule(id, { owner: `user:${user.id}` }, agent);
    expect([refused.status, refused.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    const operator = await patchSchedule(id, { owner: `user:${user.id}` });
    expect([operator.status, operator.body.owner]).toEqual([200, `user:${user.id}`]);
    for (const owner of [null, "@operator"]) expect([owner, (await patchSchedule(id, { owner }, agent)).status]).toEqual([owner, 403]);
    expect((await patchSchedule(id, { owner: null })).body.owner).toBe("@operator");
  });

  it("follows the Todo's person until a calendar is chosen", async () => {
    const { id } = await create({ title: "follows" });
    const { createUser } = await import("../../accounts/users.js");
    const user = createUser(db, { email: "f@example.test", displayName: "F", passwordHash: "x", instanceRole: "owner", createdBy: "operator", now: Date.now() });
    await patchSchedule(id, { estimateMin: 10 });
    await patch(id, { humanAssignee: `user:${user.id}` });
    expect((await schedule(id)).owner).toBe(`user:${user.id}`);
  });
});

describe("/api/calendar/settings", () => {
  it("turns a calendar on with its two schedules and its zone, once", async () => {
    const off = (await call("GET", "/api/calendar/settings")).body;
    expect(off).toMatchObject({ owner: "@operator", enabled: false, timeZone: "Europe/London", defaultScheduleId: null, configPath: "calendar/operator.md", configProblems: [] });
    const on = await call("PATCH", "/api/calendar/settings", { enabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.enabled).toBe(true);
    await call("PATCH", "/api/calendar/settings", { enabled: false });
    await call("PATCH", "/api/calendar/settings", { enabled: true });
    const view = (await call("GET", "/api/calendar?from=2026-03-02&to=2026-03-08")).body;
    expect(view.schedules.map((s: any) => s.name)).toEqual(["Work hours", "Any time"]);
    expect(view.schedules[0]).toMatchObject({ id: on.body.defaultScheduleId, timeZone: null, weekly: { mon: [["09:00", "17:30"]] } });
    expect(view.schedules[0].weekly.sat).toBeUndefined();
    expect(view.schedules[1].weekly.sun).toEqual([["07:00", "22:00"]]);
    expect(db.prepare("SELECT time_zone FROM calendar_owners WHERE owner = '@operator'").pluck().get()).toBe("Europe/London");
  });

  it("keeps a Todo's own schedule to the calendar it is on", async () => {
    const { id } = await create({ title: "scheduled" });
    const anyTime = (await call("GET", "/api/calendar?from=2026-03-02&to=2026-03-08")).body.schedules[1].id;
    expect((await patchSchedule(id, { scheduleId: anyTime })).body.scheduleId).toBe(anyTime);
    const chosen = await call("PATCH", "/api/calendar/settings", { defaultScheduleId: anyTime });
    expect(chosen.body.defaultScheduleId).toBe(anyTime);
  });

  it("refuses what it cannot store", async () => {
    for (const body of [{}, { timeZone: "Mars/Olympus" }, { enabled: "yes" }, { defaultScheduleId: "sch_nope" }, { colour: "red" }]) {
      expect([body, (await call("PATCH", "/api/calendar/settings", body)).status]).toEqual([body, 400]);
    }
  });

  it("holds each caller to the calendars it may use", async () => {
    const agent = await toolCaller();
    const unnamed = await call("GET", "/api/calendar/settings", undefined, agent);
    expect([unnamed.status, unnamed.body.code]).toEqual([400, "calendar_owner_required"]);
    expect((await call("GET", "/api/calendar/settings?owner=@operator", undefined, agent)).status).toBe(200);
    const other = await call("GET", "/api/calendar/settings?owner=user:abc", undefined, agent);
    expect([other.status, other.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    expect((await call("GET", "/api/calendar/settings?owner=user:abc")).status).toBe(403);
    expect((await call("GET", "/api/calendar/settings?owner=nobody")).body.code).toBe("calendar_invalid_owner");
    const bare = await toolCaller(null);
    expect((await call("GET", "/api/calendar/settings?owner=@operator", undefined, bare)).status).toBe(403);
  });
});

describe("GET /api/calendar", () => {
  const read = async (from: string, to: string) => (await call("GET", `/api/calendar?from=${from}&to=${to}`)).body;

  it("has every key of the contract", async () => {
    expect(Object.keys(await read("2026-03-02", "2026-03-08"))).toEqual(["owner", "timeZone", "from", "to", "schedules", "overrides",
      "busy", "external", "blocks", "deadlines", "overdue", "previews", "starts", "unscheduled", "atRisk", "days", "lastRun", "sync", "changedSinceSeen", "boards", "enabled", "nextRunAt"]);
  });

  it("takes whole days in the owner's zone, across both clock changes", async () => {
    expect([(await read("2026-03-29", "2026-03-29")).from, (await read("2026-03-29", "2026-03-29")).to]).toEqual(["2026-03-29T00:00:00.000Z", "2026-03-29T23:00:00.000Z"]);
    expect([(await read("2026-10-25", "2026-10-25")).from, (await read("2026-10-25", "2026-10-25")).to]).toEqual(["2026-10-24T23:00:00.000Z", "2026-10-26T00:00:00.000Z"]);
    expect((await call("GET", "/api/calendar?from=2026-10-01&to=2026-11-11")).status).toBe(200);
  });

  it("refuses a range it cannot read or that is too long", async () => {
    for (const query of ["", "?from=2026-03-01", "?from=2026-03-02&to=2026-03-01", "?from=x&to=y", "?from=2026-03-01&to=2026-04-12"]) {
      expect([query, (await call("GET", `/api/calendar${query}`)).status]).toEqual([query, 400]);
    }
  });

  it("lists the open Todos' deadlines that fall in the range, by day for a date-only one", async () => {
    await call("PATCH", "/api/calendar/settings", { timeZone: "Pacific/Auckland" });
    // Noon UTC on the 10th is already the 11th in Auckland; as a date it is still the 10th.
    const dated = await create({ title: "date only", dueAt: "2030-01-10" });
    await patch(dated.id, { dueAt: "2030-01-10T12:00:00.000Z", dueDateOnly: true });
    const timed = await create({ title: "timed", dueAt: "2030-01-10T09:00:00+13:00" });
    await patchSchedule(timed.id, { deadlineKind: "hard" });
    const outside = await create({ title: "outside", dueAt: "2030-01-11T00:00:00+13:00" });
    const closed = await create({ title: "closed", dueAt: "2030-01-10" });
    await call("PUT", `/api/work-items/${closed.id}/status`, { status: "cancelled", note: "no" });
    const day = await read("2030-01-10", "2030-01-10");
    expect(day.deadlines.map((d: any) => [d.todoId, d.dateOnly, d.kind, d.state])).toEqual([
      [timed.id, false, "hard", null], [dated.id, true, "soft", null],
    ]);
    expect(day.deadlines.map((d: any) => d.todoId)).not.toContain(outside.id);
    await call("PATCH", "/api/calendar/settings", { timeZone: null });
  });

  it("lists auto-scheduled Todos with work left, on the calendar they are on", async () => {
    const waiting = await create({ title: "waiting" });
    await patchSchedule(waiting.id, { autoSchedule: true, estimateMin: 60, progressMin: 15 });
    const unsized = await create({ title: "unsized" });
    await patchSchedule(unsized.id, { autoSchedule: true });
    const done = await create({ title: "no work left" });
    await patchSchedule(done.id, { autoSchedule: true, estimateMin: 30, progressMin: 30 });
    const manual = await create({ title: "not auto" });
    await patchSchedule(manual.id, { estimateMin: 30 });
    const fixed = await create({ title: "fixed" });
    await patchSchedule(fixed.id, { autoSchedule: true, fixedStart: "2026-07-01T09:00Z", fixedDurationMin: 30 });
    // With the calendar off for its owner nothing is placed, so each still has no block.
    await call("PATCH", "/api/calendar/settings", { enabled: false });
    const listed = (await read("2026-03-02", "2026-03-08")).unscheduled;
    const ids = listed.map((row: any) => row.todoId);
    expect(ids).toEqual(expect.arrayContaining([waiting.id, unsized.id]));
    for (const absent of [done, manual, fixed]) expect(ids).not.toContain(absent.id);
    expect(listed.find((row: any) => row.todoId === waiting.id)).toMatchObject({ remainingMin: 45, estimateKind: "confirmed", reason: null });
    // Turned on, the placer gives each a block and it leaves the list.
    await call("PATCH", "/api/calendar/settings", { enabled: true });
    const placed = (await read("2026-03-02", "2026-03-08")).unscheduled.map((row: any) => row.todoId);
    for (const id of [waiting.id, unsized.id]) expect(placed).not.toContain(id);
  });
});

describe("start and due dates on one day, where either is a whole day (FR-010)", () => {
  /** What the date picker sends: a bare date, or a time without an offset, read in the writer's zone. */
  const refusal = expect.stringContaining("must not be after dueAt");

  it.each([
    ["an all-day deadline, then a start at a time", { dueAt: "2026-12-22" }, { startAt: "2026-12-22T09:00" }],
    ["a start at a time, then an all-day deadline", { startAt: "2026-12-22T09:00" }, { dueAt: "2026-12-22" }],
    ["an all-day start, then a deadline at a time", { startAt: "2026-12-22" }, { dueAt: "2026-12-22T08:00" }],
  ])("takes %s", async (_name, first, second) => {
    useCalendar({ enabled: false });
    const { id } = await create({ title: "one day", ...first });
    const reply = await patch(id, second);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect((await call("POST", "/api/work-items", { title: "one day at once", ...first, ...second })).status).toBe(201);
    useCalendar(calendar);
  });

  it("reads a time's day in the writer's zone", async () => {
    useCalendar({ enabled: false, timeZone: "Asia/Tokyo" });
    // 08:00 on the 22nd in Tokyo is still the 21st in UTC.
    const { id } = await create({ title: "tokyo", startAt: "2026-12-22" });
    expect((await patch(id, { dueAt: "2026-12-22T08:00" })).status).toBe(200);
    useCalendar(calendar);
  });

  it("still refuses a start on a later day", async () => {
    useCalendar({ enabled: false });
    const { id } = await create({ title: "backwards", dueAt: "2026-12-22" });
    expect((await patch(id, { startAt: "2026-12-23" })).body.error).toEqual(refusal);
    expect((await patch(id, { startAt: "2026-12-23T00:30" })).body.error).toEqual(refusal);
    expect((await call("POST", "/api/work-items", { title: "no", startAt: "2026-12-23", dueAt: "2026-12-22T23:00" })).status).toBe(400);
    useCalendar(calendar);
  });

  it("turns a deadline into a whole day beside a start at a time that day", async () => {
    const { id } = await create({ title: "all day later", startAt: "2026-12-22T09:00", dueAt: "2026-12-22T17:00" });
    const reply = await patchSchedule(id, { dueDateOnly: true });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(flags(id)).toEqual(["due"]);
  });

  it("does not turn a whole-day deadline into a time that falls before the start", async () => {
    // The bare date is stored at 00:00, so read as a time it comes before the 09:00 start.
    const { id } = await create({ title: "back to a time", startAt: "2026-12-22T09:00", dueAt: "2026-12-22" });
    expect((await patchSchedule(id, { dueDateOnly: false })).status).toBe(400);
    expect(flags(id)).toEqual(["due"]);
  });
});
