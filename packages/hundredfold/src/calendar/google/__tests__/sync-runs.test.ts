import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, call, choose, expectStatus, freshGoogle, MONDAY, OWNER, settle, startSync, stopSync, timed, WORK, type SyncHarness,
} from "./sync-harness.js";

/** Google's side of the calendar and the scheduler's runs (FR-054, T076). */

let h: SyncHarness;
let runs: import("../../runs/service.js").CalendarRuns;

beforeAll(async () => {
  h = await startSync();
});
afterAll(async () => {
  runs.stop();
  await stopSync();
});
beforeEach(async () => {
  runs?.stop();
  await freshGoogle();
  const { calendarRunsOf, followGoogle } = await import("../../../gateway/calendar-runs.js");
  const { context } = h.services();
  delete context.calendarRuns;
  runs = calendarRunsOf(context, () => {});
  runs.start();
  followGoogle(runs, h.services().sync);
  await choose({ id: WORK });
});

const url = `/api/calendar/events/${encodeURIComponent(WORK)}/m1/todo`;
const meeting = () => h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));

describe("an event's Todo", () => {
  it("is never work to plan, even once its meeting is gone", async () => {
    // The owner has new personal Todos auto-scheduled, and an event's Todo is new and on that board.
    const file = path.join(process.env.HUNDREDFOLD_HOME!, "calendar", "operator.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "---\nautoScheduleNewPersonalTodos: true\n---\n");
    meeting();
    await h.sync();
    const { todoId } = await expectStatus(call("POST", url, {}), 201);
    await settle();
    const scheduled = () => expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200);
    expect(await scheduled()).toMatchObject({ autoSchedule: false, estimateMin: null, fixedStart: at(MONDAY, "11:00") });
    h.google.userDeletes(WORK, "m1");
    await h.sync();
    await settle();
    expect(await scheduled()).toMatchObject({ autoSchedule: false, fixedStart: null });
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(todoId)).toBe(0);
  });
});

describe("runs and Google", () => {
  it("asks for a run when only Google's events changed", async () => {
    await h.sync();
    const request = vi.spyOn(runs, "request");
    await h.sync();
    expect(request).not.toHaveBeenCalled();
    meeting();
    await h.sync();
    expect(request).toHaveBeenCalledWith(OWNER, "sync", { raw: "google", kind: "system" });
  });

  it("asks for one when an event is made a Todo, as for a meeting a sync brought in", async () => {
    meeting();
    await h.sync();
    await settle();
    const request = vi.spyOn(runs, "request");
    await expectStatus(call("POST", url, {}), 201);
    await settle();
    expect(request.mock.calls.map(([owner, trigger]) => [owner, trigger])).toContainEqual([OWNER, "sync"]);
  });

  it("reads Google before a run is decided", async () => {
    meeting();
    const stored = () => h.db.prepare("SELECT COUNT(*) FROM calendar_external_events").pluck().get();
    expect(stored()).toBe(0);
    await runs.fire(OWNER, "manual");
    expect(stored()).toBe(1);
  });

  it("shows a run its meetings as times alone", async () => {
    meeting();
    h.google.userAdds(WORK, "free", timed(MONDAY, "14:00", "15:00", "Optional", { transparency: "transparent" }));
    await h.sync();
    const { runContext } = await import("../../runs/context.js");
    const session = h.registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` } as never);
    const shown = runContext({ db: h.db, owner: OWNER, runId: "run", sessionId: session.id, config: h.services().config, now: Date.now() });
    expect(shown.external).toEqual([{ start: at(MONDAY, "11:00"), end: at(MONDAY, "12:00"), allDay: false }]);
    expect(JSON.stringify(shown)).not.toContain("Client call");
  });
});
