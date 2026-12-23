import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-notices-"));

/** A member's calendar notices stop with their account and go on when it is enabled again, through the operator's own route. */

const MINUTE = 60_000;
const NINE = Date.parse("2027-01-04T09:00:00.000Z");

let h: BoardHarness;
let mia: Member;
let owner: string;
let notices: import("../../calendar/notices.js").CalendarNotices;
let fresh: () => void;
let store: typeof import("../../work-items/store.js");

let clock = NINE;
let armed: { run: () => void; at: number } | undefined;
const told: string[] = [];

/** Time passes, and the timers that fall due in it run: nothing else asks the notices for anything. */
function until(minute: number): void {
  const end = NINE + minute * MINUTE;
  while (armed && armed.at <= end) {
    clock = Math.max(clock, armed.at);
    armed.run();
  }
  clock = end;
}

let seq = 0;
function place(title: string, minute: number): void {
  const at = (offset: number) => new Date(NINE + (minute + offset) * MINUTE).toISOString();
  h.db.prepare(
    `INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, reason, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'placer', 0, 0, '', 1, ?, ?)`,
  ).run(`blk_${++seq}`, store.createWorkItem({ title, department: "ops" }).id, owner, at(0), at(15), at(0), at(0));
}

const setStatus = async (status: "active" | "disabled") => {
  expect((await h.operator("PATCH", `/api/people/${mia.userId}`, { status })).status).toBe(200);
};

const notify = (blockStart: boolean, dailyPlan: boolean) => {
  fs.mkdirSync(path.join(h.home, "calendar"), { recursive: true });
  fs.writeFileSync(path.join(h.home, "calendar", `user-${mia.userId}.md`),
    `---\nnotify:\n  blockStart: ${blockStart}\n  leadMin: 5\n  dailyPlan: ${dailyPlan}\n---\n`);
};

beforeAll(async () => {
  h = await (await import("./board-harness.js")).startBoardHarness({ calendar: { enabled: true, timeZone: "UTC" } });
  store = await import("../../work-items/store.js");
  const { updateOwnerSettings } = await import("../../calendar/store.js");
  const { CalendarNotices } = await import("../../calendar/notices.js");
  mia = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  owner = `user:${mia.userId}`;
  updateOwnerSettings(h.db, owner, { enabled: true, timeZone: "UTC" }, h.context.getConfig());
  fresh = () => {
    notices = new CalendarNotices({
      config: () => h.context.getConfig(),
      emit: ({ notice }) => void told.push(notice.title),
      now: () => clock,
      home: h.home,
      setTimer: (run, ms) => (armed = { run, at: clock + ms }),
      clearTimer: (timer) => { if (armed === timer) armed = undefined; },
    });
    h.context.calendarNotices = notices;
  };
}, 60_000);

afterAll(async () => { await h.close(); });

beforeEach(async () => {
  armed = undefined;
  fresh();
  h.db.exec("DELETE FROM calendar_work_blocks; DELETE FROM calendar_notices");
  clock = NINE;
  await setStatus("active");
  told.length = 0;
});

it("block starts resume when the account is enabled again, and those that fell due meanwhile are not sent", async () => {
  notify(true, false);
  for (const [title, minute] of [["Before", 10], ["Started meanwhile", 25], ["Due meanwhile, not started", 43], ["After", 60]] as const) place(title, minute);
  notices.plan();
  until(15);
  expect(told).toEqual(["Starting at 09:10: Before"]);
  await setStatus("disabled");
  until(40);
  expect(told).toHaveLength(1);
  // Neither a calendar change, a sweep nor a restart: enabling the account is all that happens.
  await setStatus("active");
  until(54);
  expect(told).toHaveLength(1);
  until(55);
  expect(told).toEqual(["Starting at 09:10: Before", "Starting at 10:00: After"]);
});

it("the daily plan that fell due meanwhile is not sent, and the next day's is", async () => {
  notify(false, true);
  clock = NINE - 30 * MINUTE;
  notices.plan();
  await setStatus("disabled");
  until(20);
  await setStatus("active");
  until(59);
  expect(told).toEqual([]);
  until(24 * 60);
  expect(told).toEqual(["Today's plan: nothing planned"]);
});

it("a change that does not enable the account lets nothing go", async () => {
  notify(true, false);
  place("Just placed", 3);
  expect((await h.operator("PATCH", `/api/people/${mia.userId}`, { displayName: "Mia B", status: "active" })).status).toBe(200);
  notices.plan();
  until(1);
  expect(told).toEqual(["Starting at 09:03: Just placed"]);
});
