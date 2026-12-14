import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GOOD_PASSWORD } from "./accounts-harness.js";
import { startBoardHarness, type BoardHarness, type Member } from "./board-harness.js";

let h: BoardHarness;
let viewer: Member;
let collab: Member;
let outsider: Member;
let store: typeof import("../../work-items/store.js");
let todo: string;

const version = (id = todo) => store.getWorkItem(id)!.version;
const patch = (member: Member, body: Record<string, unknown>) =>
  h.as(member, "PATCH", `/api/member/todos/${todo}/schedule`, { expectedVersion: version(), ...body });

beforeAll(async () => {
  h = await startBoardHarness({ calendar: { enabled: true, timeZone: "Europe/London" } });
  store = await import("../../work-items/store.js");
  viewer = await h.join("viewer@example.test", "viewer");
  collab = await h.join("collab@example.test", "collaborator", "ops", "Casey Collab");
  outsider = await h.join("outsider@example.test", "collaborator", "design", "Oz Outsider");
  todo = store.createWorkItem({ title: "Operator's Todo", department: "ops", dueAt: "2026-03-05T12:00:00.000Z" }).id;
}, 60_000);
afterAll(async () => { await h.close(); });

describe("a member and a Todo's scheduling fields", () => {
  it("reads them on a board they hold, and not at all on another", async () => {
    const reply = await h.as(viewer, "GET", `/api/member/todos/${todo}/schedule`);
    expect([reply.status, reply.body.todoId, reply.body.owner]).toEqual([200, todo, "@operator"]);
    expect((await h.as(outsider, "GET", `/api/member/todos/${todo}/schedule`)).status).toBe(404);
    expect((await h.as(outsider, "PATCH", `/api/member/todos/${todo}/schedule`, { estimateMin: 1, expectedVersion: version() })).status).toBe(404);
  });

  it("changes them as a collaborator, even on a Todo they may not otherwise edit", async () => {
    expect((await h.as(collab, "PATCH", `/api/member/todos/${todo}`, { title: "mine", expectedVersion: version() })).status).toBe(403);
    const reply = await patch(collab, { estimateMin: 60, autoSchedule: true, fixedStart: "2026-07-01T09:00", fixedDurationMin: 30 });
    expect(reply.status, reply.text).toBe(200);
    // A person's estimate is confirmed; an offset-less time is read in their zone (the instance's, unset).
    expect(reply.body).toMatchObject({ estimateKind: "confirmed", fixedStart: "2026-07-01T08:00:00.000Z" });
    const event = store.listWorkItemEvents(todo).at(-1)!;
    expect([event.kind, event.actor]).toEqual(["metadata_edited", `user:${collab.userId}`]);
    expect(h.broadcasts.at(-1)!.payload).toMatchObject({ entity: "todo", id: todo, action: "metadata-updated" });
  });

  it("is refused as a viewer, and refused what only the operator sets", async () => {
    expect((await patch(viewer, { estimateMin: 5 })).status).toBe(403);
    const dates = await patch(collab, { dueDateOnly: true });
    expect([dates.status, dates.body.error]).toEqual([403, "dueDateOnly can only be set by the operator"]);
    expect((await patch(collab, { startAt: "2026-03-01" })).status).toBe(400);
    expect((await h.as(collab, "PATCH", `/api/member/todos/${todo}`, { dueDateOnly: true, expectedVersion: version() })).body.error)
      .toBe("dueDateOnly can only be set by the operator");
  });

  it("puts a Todo on their own calendar, not on someone else's", async () => {
    const own = await patch(collab, { owner: `user:${collab.userId}` });
    expect([own.status, own.body.owner]).toEqual([200, `user:${collab.userId}`]);
    expect((await patch(collab, { owner: "@operator" })).status).toBe(403);
    expect((await patch(collab, { owner: `user:${viewer.userId}` })).status).toBe(403);
  });

  it("is told no more about another board's person than elsewhere", async () => {
    await h.operator("PATCH", `/api/work-items/${todo}/schedule`, { owner: `user:${outsider.userId}`, expectedVersion: version() });
    expect((await h.as(viewer, "GET", `/api/member/todos/${todo}/schedule`)).body.owner).toBe("member");
    // Another person's calendar is not a collaborator's to take it off, by clearing or by naming their own.
    for (const owner of [null, `user:${collab.userId}`]) expect([owner, (await patch(collab, { owner })).status]).toEqual([owner, 403]);
    expect((await h.operator("GET", `/api/work-items/${todo}/schedule`)).body.owner).toBe(`user:${outsider.userId}`);
  });

  it("needs a current version", async () => {
    const stale = await h.as(collab, "PATCH", `/api/member/todos/${todo}/schedule`, { estimateMin: 5, expectedVersion: version() + 5 });
    expect([stale.status, stale.body.code]).toEqual([409, "todo_version_conflict"]);
  });
});

describe("time zones", () => {
  const zoneOf = (member: Member) => h.as(member, "GET", "/api/member/time-zone");

  it("are each member's own, and default to the instance's", async () => {
    expect((await zoneOf(viewer)).body).toEqual({ owner: `user:${viewer.userId}`, timeZone: "Europe/London", isDefault: true });
    const set = await h.as(viewer, "PATCH", "/api/member/time-zone", { timeZone: "asia/tokyo" });
    expect(set.body).toEqual({ owner: `user:${viewer.userId}`, timeZone: "Asia/Tokyo", isDefault: false });
    expect((await zoneOf(collab)).body.isDefault).toBe(true);
    expect((await h.as(viewer, "PATCH", "/api/member/time-zone", { timeZone: null })).body.isDefault).toBe(true);
    expect((await h.as(viewer, "PATCH", "/api/member/time-zone", { timeZone: "Mars/Olympus" })).status).toBe(400);
    expect((await h.as(viewer, "PATCH", "/api/member/time-zone", { owner: "@operator" })).status).toBe(400);
  });

  it("are the operator's under @operator, apart from any member's", async () => {
    const set = await h.operator("PATCH", "/api/account/time-zone", { timeZone: "America/New_York" });
    expect([set.status, set.body]).toEqual([200, { owner: "@operator", timeZone: "America/New_York", isDefault: false }]);
    expect((await h.operator("GET", "/api/account/time-zone")).body.timeZone).toBe("America/New_York");
    expect((await zoneOf(collab)).body.timeZone).toBe("Europe/London");
    expect((await h.as(collab, "GET", "/api/account/time-zone")).status).toBe(403);
  });
});

describe("an operator signed in as an account", () => {
  it("has the account's calendar and zone as their own, and may still name @operator's", async () => {
    const set = await h.operator("POST", "/api/account/setup", { email: "op@example.test", displayName: "Op", password: GOOD_PASSWORD });
    const login = await h.request("POST", "/api/auth/login", { body: { email: "op@example.test", password: GOOD_PASSWORD } });
    const cookie = login.cookies.map((c) => c.split(";")[0]).join("; ");
    const owner = `user:${set.body.person.id}`;
    const zone = await h.request("GET", "/api/account/time-zone", { cookie });
    expect([zone.status, zone.body.owner]).toEqual([200, owner]);
    expect((await h.request("GET", "/api/calendar/settings", { cookie })).body.owner).toBe(owner);
    expect((await h.request("GET", "/api/calendar/settings?owner=@operator", { cookie })).status).toBe(200);
    expect((await h.operator("GET", "/api/calendar/settings")).body.owner).toBe("@operator");
  });
});
