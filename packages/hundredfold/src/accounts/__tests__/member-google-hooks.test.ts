import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import { FakeGoogle, SECRETS } from "../../calendar/google/__tests__/fake-google.js";
import { FakeCalendar } from "../../calendar/google/__tests__/fake-calendar.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-google-hooks-"));
vi.mock("../../sessions/operator-notification.js", async (original) => ({ ...(await original<object>()), notifyOperatorChannel: () => undefined }));

/** A member starts no agent by way of their Google account either: what they do there, or here about it, fires no hook. */

const WORK = "work@group.example.com";
const EVENT = `/api/calendar/events/${encodeURIComponent(WORK)}`;
const EVENTS = ["calendar.synced", "calendar.busy_changed", "calendar.block_changed", "calendar.at_risk_changed", "calendar.time_off_changed", "todo.created", "todo.scheduling_changed", "todo.commented", "todo.status_changed"];

let h: BoardHarness;
let mia: Member;
let cal: FakeCalendar;
let sync: import("../../calendar/google/sync.js").GoogleSync;
let store: typeof import("../../work-items/store.js");
const stops: Array<() => void> = [];

const owner = () => `user:${mia.userId}`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => { await sync.exclusive(owner(), async () => undefined); await pause(60); };
const soon = (hours: number) => {
  const start = new Date(Math.ceil((Date.now() + hours * 3_600_000) / 900_000) * 900_000);
  return { start: { dateTime: start.toISOString() }, end: { dateTime: new Date(start.getTime() + 3_600_000).toISOString() } };
};
const fired = () => [
  ...h.db.prepare("SELECT event FROM calendar_hook_runs").pluck().all(), ...h.db.prepare("SELECT event FROM board_hook_runs").pluck().all(),
];
const forget = () => h.db.exec("DELETE FROM calendar_hook_runs; DELETE FROM board_hook_runs");
/** The kinds of those the next repair of their calendar is for. */
const waitingFor = () => h.db.prepare("SELECT DISTINCT json_extract(cause, '$.kind') FROM calendar_causes WHERE scope = 'repair' AND owner = ?").pluck().all(owner());
async function syncNow(): Promise<void> {
  expect((await h.as(mia, "POST", "/api/calendar/google/sync", {})).status).toBe(202);
  await settle();
}

beforeAll(async () => {
  const google = { clientId: "client-id-12345", clientSecret: SECRETS.clientSecret };
  h = await (await import("./board-harness.js")).startBoardHarness({ calendar: { enabled: true, timeZone: "Europe/London", google } });
  store = await import("../../work-items/store.js");
  mia = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  const { GoogleAuth } = await import("../../calendar/google/oauth.js");
  const { calendarServices } = await import("../../gateway/api.js");
  const fake = new FakeGoogle();
  cal = new FakeCalendar();
  cal.addCalendar(WORK, "Work");
  fake.handler = (call) => cal.handler(call);
  h.context.googleAuth = new GoogleAuth({ db: () => h.db, home: h.home, config: () => h.context.getConfig(), transport: fake.transport, sleep: async () => {} });
  const { getConfig } = h.context;
  h.context.getConfig = () => ({ ...getConfig(), hooks: [{ name: "all", event: EVENTS, action: { notify: { connector: "chat", channel: "c", text: "{{event}}" } } }] });
  h.context.connectors.set("chat", { capabilities: {}, sendMessage: async () => undefined });
  sync = calendarServices(h.context).googleSync();
  const board = await import("../../board-hooks/dispatcher.js");
  board.installBoardHooks(h.context);
  stops.push((await import("../../calendar/hooks/dispatcher.js")).installCalendarHooks(h.context, sync), board.stopBoardHooks);
  cal.userAdds(WORK, "standup", { summary: "Standup", ...soon(30), organizer: { self: true } });
}, 60_000);
afterAll(async () => {
  for (const stop of stops) stop();
  await h.close();
});
beforeEach(async () => { await settle(); forget(); });

/** Fires for the operator's own, so that silence above means something. */
it("the hooks hear the operator", async () => {
  expect((await h.operator("POST", "/api/work-items", { title: "Anything", department: "ops" })).status).toBe(201);
  await settle();
  expect(fired()).toEqual(["todo.created"]);
});

it("connecting, choosing what is read, and events being there", async () => {
  expect((await h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  const { state } = (await h.as(mia, "POST", "/api/calendar/google/start", {})).body;
  const redirectedUrl = `http://127.0.0.1/api/calendar/google/callback?state=${state}&code=${SECRETS.code}`;
  expect((await h.as(mia, "POST", "/api/calendar/google/finish", { state, redirectedUrl })).status).toBe(200);
  await settle();
  expect((await h.as(mia, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }], hideTitles: true })).status).toBe(200);
  await settle();
  await settle();
  expect(h.db.prepare("SELECT count(*) FROM calendar_external_events WHERE owner = ?").pluck().get(owner())).toBe(1);
  expect(fired()).toEqual([]);
});

it("ignoring an event, and no longer ignoring it", async () => {
  for (const ignored of [true, false]) {
    h.db.exec("DELETE FROM calendar_causes");
    expect((await h.as(mia, "PATCH", `${EVENT}/standup`, { ignored })).status).toBe(200);
    expect(waitingFor()).toEqual(["member"]);
    await settle();
    expect(fired()).toEqual([]);
  }
});

it("moving their work block in Google, and what the repair and the next run are for", async () => {
  const id = (await h.operator("POST", "/api/work-items", { title: "Mia's work", department: "ops" })).body.workItem.id;
  const { version } = (await h.operator("GET", `/api/work-items/${id}/schedule`)).body;
  expect((await h.operator("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, owner: owner(), estimateMin: 60, autoSchedule: true })).status).toBe(200);
  h.context.calendarRepair.run(owner());
  await syncNow();
  const row = h.db.prepare("SELECT calendar_id AS calendar, event_id AS event FROM calendar_google_events WHERE kind = 'block' AND todo_id = ?").get(id) as { calendar: string; event: string };
  forget();
  h.db.exec("DELETE FROM calendar_causes");
  cal.userEdits(row.calendar, row.event, soon(50));
  await syncNow();
  expect(h.db.prepare("SELECT source, pinned FROM calendar_work_blocks WHERE todo_id = ?").get(id)).toEqual({ source: "google", pinned: 1 });
  expect(fired()).toEqual([]);
  const causes = h.db.prepare("SELECT cause FROM calendar_causes WHERE owner = ?").pluck().all(owner()).map((cause) => JSON.parse(cause as string).kind);
  expect(new Set(causes).size <= 1 && causes.every((kind) => kind === "member")).toBe(true);
});

it("turning an event into a Todo, renaming and moving it in Google, and deleting it there", async () => {
  const made = await h.as(mia, "POST", `${EVENT}/standup/todo`, { board: "ops" });
  expect(made.status, made.text).toBe(201);
  const { todoId } = made.body;
  expect(store.getWorkItem(todoId)).toMatchObject({ createdBy: owner(), department: "ops" });
  await settle();
  expect(fired()).toEqual([]);
  cal.userEdits(WORK, "standup", { summary: "Stand-up", ...soon(54) });
  await syncNow();
  expect(store.getWorkItem(todoId)!.title).toBe("Stand-up");
  expect(fired()).toEqual([]);
  cal.userDeletes(WORK, "standup");
  await syncNow();
  expect(h.db.prepare("SELECT author FROM work_item_comments WHERE work_item_id = ?").pluck().all(todoId)).toEqual(["google-calendar"]);
  expect(fired()).toEqual([]);
});

it("a Todo one of their rules makes is theirs", async () => {
  expect((await h.as(mia, "PATCH", "/api/calendar/google", { todoRules: { calendars: [WORK], titleTag: null, board: "ops" } })).status).toBe(200);
  await settle();
  cal.userAdds(WORK, "planning", { summary: "Planning", ...soon(60), organizer: { self: true } });
  await syncNow();
  expect(h.db.prepare("SELECT created_by FROM work_items WHERE title = 'Planning'").pluck().all()).toEqual([owner()]);
  expect(fired()).toEqual([]);
});

it("unlinking the Todo made of an event", async () => {
  cal.userAdds(WORK, "review", { summary: "Review", ...soon(70), organizer: { self: true } });
  expect((await h.as(mia, "PATCH", "/api/calendar/google", { todoRules: { calendars: [], titleTag: null, board: null } })).status).toBe(200);
  await syncNow();
  expect((await h.as(mia, "POST", `${EVENT}/review/todo`, { board: "ops" })).status).toBe(201);
  h.context.calendarRepair.flush(owner());
  expect(waitingFor()).toEqual([]);
  expect((await h.as(mia, "DELETE", `${EVENT}/review/todo`)).body).toMatchObject({ unlinked: true });
  expect(waitingFor()).toEqual(["member"]);
  h.context.calendarRepair.flush(owner());
  await settle();
  expect(fired()).toEqual([]);
});

it("skipping one of their repeating Todos and opening it again, and what its calendar then does", async () => {
  const body = { board: "ops", template: { title: "Water the plants", estimateMin: 15 }, rule: { freq: "daily", interval: 1 }, kind: "must_do", leadMin: 0 };
  const made = await h.as(mia, "POST", "/api/calendar/series", body);
  expect(made.status, made.text).toBe(201);
  const { todoId } = made.body.series.occurrences[0];
  expect((await h.as(mia, "POST", `/api/calendar/occurrences/${todoId}/skip`, {})).status).toBe(200);
  h.context.calendarRepair.flush(owner());
  expect(waitingFor()).toEqual([]);
  expect((await h.as(mia, "POST", `/api/member/todos/${todoId}/status`, { status: "backlog" })).status).toBe(200);
  await settle();
  expect(store.getWorkItem(todoId)!.status).toBe("backlog");
  expect(waitingFor()).toEqual(["member"]);
  h.context.calendarRepair.flush(owner());
  await settle();
  expect(fired()).toEqual([]);
});

it("an instance owner's own calendar is the operator's: making, skipping, opening again and deleting what repeats there fires", async () => {
  const { userId } = await h.join("boss@example.test", "collaborator", "ops", "Boss");
  expect((await h.operator("PATCH", `/api/people/${userId}`, { instanceRole: "owner" })).status).toBe(200);
  // The promotion signed them out.
  const boss = await h.join("boss@example.test", "collaborator");
  const whose = `user:${boss.userId}`;
  // The only owner account is the operator's by itself, and its own-name calendar is then not turned on; this is about
  // one that is, so the choice is cleared first.
  expect((await h.operator("PATCH", "/api/calendar/operator-account", { accountId: null })).status).toBe(200);
  expect((await h.as(boss, "PATCH", "/api/calendar/settings", { owner: whose, enabled: true })).status).toBe(200);
  const told = async () => {
    await settle();
    await pause(60);
    const rows = h.db.prepare("SELECT event, status, json_extract(payload, '$.actor') AS actor FROM board_hook_runs ORDER BY rowid").all() as Array<{ event: string; status: string; actor: string }>;
    forget();
    return rows.map(({ event, status, actor }) => `${event} ${status} ${JSON.parse(actor).kind}`);
  };
  await told();
  const body = { owner: whose, board: "ops", template: { title: "Water the plants", estimateMin: 15 }, rule: { freq: "daily", interval: 1 }, kind: "must_do", leadMin: 0 };
  const made = await h.as(boss, "POST", "/api/calendar/series", body);
  expect(made.status, made.text).toBe(201);
  const { id, occurrences: [{ todoId }] } = made.body.series;
  expect(await told()).toEqual(["todo.created ok operator"]);
  const skip = await h.as(boss, "POST", `/api/calendar/occurrences/${todoId}/skip`, { owner: whose });
  expect(skip.status, skip.text).toBe(200);
  expect(await told()).toEqual(["todo.status_changed ok operator"]);
  (await import("../../work-items/transitions.js")).transition(todoId, "backlog", whose, { human: true });
  expect(await told()).toEqual(["todo.status_changed ok operator"]);
  const gone = await h.as(boss, "DELETE", `/api/calendar/series/${id}`, { owner: whose, closeOpen: true });
  expect(gone.status, gone.text).toBe(200);
  expect(await told()).toEqual(["todo.status_changed ok operator"]);
  // A Todo made under their own name, as one made of their Google event is, whatever its source.
  for (const [source, createdBy, kind] of [["human", whose, "operator"], ["connector", whose, "operator"], ["connector", owner(), null]] as const) {
    store.createWorkItem({ title: "Made", department: "ops", source, sourceRef: `${source}:${createdBy}`, createdBy } as never);
    expect(await told()).toEqual(kind ? [`todo.created ok ${kind}`] : []);
  }
});

it("scheduling a dispatch on a Todo of theirs, which is the operator's to do and heard as the operator's", async () => {
  const made = (await h.operator("POST", "/api/work-items", { title: "Paint the fence", department: "ops", humanAssignee: owner() })).body.workItem;
  const start = `${new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z`;
  await settle();
  forget();
  expect((await h.operator("POST", `/api/work-items/${made.id}/dispatch`, { at: start })).status).toBe(200);
  await settle();
  expect(fired()).toEqual(["todo.scheduling_changed"]);
  forget();
  const expectedVersion = store.getWorkItem(made.id)!.version;
  expect((await h.as(mia, "PATCH", `/api/member/todos/${made.id}/schedule`, { startDateOnly: true, expectedVersion })).status).toBe(403);
  expect((await h.as(mia, "POST", `/api/work-items/${made.id}/dispatch`, { at: start })).status).toBeGreaterThanOrEqual(400);
  await settle();
  expect(fired()).toEqual([]);
});

it("deleting their account, after which nothing is kept of who their calendar was waiting for", async () => {
  const kept = () => h.db.prepare("SELECT scope FROM calendar_causes WHERE owner = ? AND scope NOT LIKE 'run:%' ORDER BY scope").pluck().all(owner());
  expect((await h.as(mia, "PATCH", `${EVENT}/review`, { ignored: true })).status).toBe(200);
  h.context.calendarRuns.request(owner(), "sync", { raw: owner(), kind: "member", member: mia.userId });
  expect(kept()).toEqual(["owed", "repair", expect.stringMatching(/^series:/)]);
  // A write of theirs that is still arriving when the account goes is refused, and leaves nothing either.
  const path = `${EVENT}/review?late`;
  const arriving = h.bodyReadStarted(path);
  let finish!: () => void;
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode("{\"ignored\":"));
    finish = () => { controller.enqueue(new TextEncoder().encode("false}")); controller.close(); };
  } });
  const late = fetch(`${h.baseUrl}${path}`, { method: "PATCH", headers: { cookie: mia.cookie, "content-type": "application/json" }, body, duplex: "half" } as RequestInit);
  await arriving;
  expect((await h.operator("DELETE", `/api/people/${mia.userId}`)).status).toBe(200);
  finish();
  expect((await late).status).toBe(403);
  expect(kept()).toEqual(["repair"]);
  h.context.calendarRepair.flush(owner());
  await settle();
  expect(kept()).toEqual([]);
  expect(fired()).toEqual([]);
});
