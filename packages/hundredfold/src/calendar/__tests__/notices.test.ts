import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useTempHome } from "../../board-hooks/__tests__/db-fixtures.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

/** Block-start notifications and the daily plan (FR-037): off by default, owner-only, once each, at the owner's local time. */

const home = useTempHome("hundredfold-calendar-notices-");

type Db = ReturnType<typeof import("../../shared/db.js").initDb>;
let db: Db;
let notices: typeof import("../notices.js");
let owners: typeof import("../store.js");
let store: typeof import("../../work-items/store.js");

beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  notices = await import("../notices.js");
  owners = await import("../store.js");
  store = await import("../../work-items/store.js");
});

const MONDAY = "2027-01-04";
const at = (clock: string, date = MONDAY) => Date.parse(`${date}T${clock}:00.000Z`);

let clock = at("09:00");
let calendarOn = true;
const timers: Array<{ run: () => void; ms: number; live: boolean }> = [];
const told: Array<{ owner: string; kind: string; title: string; body: string; key: string }> = [];
const operatorLines: string[] = [];
/** What the log may call each message. */
const logged: string[] = [];
/** Whether the operator's connector takes a message, and who has the app open. */
let connected = true;
let open: (owner: string) => boolean = () => true;
/** Whether the connector has a channel to send to, and the answers it has yet to give when it is slow. */
let channel = true;
let slow: Array<(sent: boolean) => void> | undefined;

const make = () => new notices.CalendarNotices({
  config: () => ({ calendar: { enabled: calendarOn } }),
  emit: ({ owner, notice }) => void told.push({ owner, ...notice }),
  notify: (message, onResult, _event, about) => {
    operatorLines.push(message);
    logged.push(about ?? "");
    if (slow) slow.push(onResult!);
    else onResult?.(connected);
  },
  hasChannel: () => channel,
  reaches: (owner) => open(owner),
  now: () => clock,
  setTimer: (run, ms) => { const timer = { run, ms, live: true }; timers.push(timer); return timer; },
  clearTimer: (timer) => { (timer as { live: boolean }).live = false; },
});
const armed = () => timers.filter((timer) => timer.live);

/** The calendar of `owner`, turned on with its two seeded schedules in `timeZone`, and its notify settings. */
function calendarOf(owner: string, timeZone: string, notify: string) {
  owners.updateOwnerSettings(db, owner, { enabled: true, timeZone }, { calendar: { enabled: true } });
  const file = owner === "@operator" ? "operator" : `user-${owner.slice("user:".length)}`;
  fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
  fs.writeFileSync(path.join(home, "calendar", `${file}.md`), `---\n${notify}\n---\n`);
}
const ON = "notify:\n  blockStart: true\n  leadMin: 5\n  dailyPlan: false";
const PLAN = "notify:\n  blockStart: false\n  leadMin: 5\n  dailyPlan: true";

let blockSeq = 0;
function place(owner: string, todoId: string, start: string, end: string) {
  const id = `blk_${++blockSeq}`;
  db.prepare(
    `INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, reason, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'placer', 0, 0, '', 1, ?, ?)`,
  ).run(id, todoId, owner, start, end, start, start);
  return id;
}
const todo = (title: string, department?: string) => store.createWorkItem({ title, ...(department ? { department } : {}) });

beforeEach(() => {
  clock = at("09:00");
  calendarOn = true;
  connected = true;
  open = () => true;
  channel = true;
  slow = undefined;
  timers.length = 0;
  told.length = 0;
  operatorLines.length = 0;
  logged.length = 0;
  clearPrivacy(db);
  db.exec("DELETE FROM calendar_work_blocks; DELETE FROM calendar_notices; DELETE FROM calendar_owners; DELETE FROM calendar_schedules; DELETE FROM calendar_day_overrides");
  fs.rmSync(path.join(home, "calendar"), { recursive: true, force: true });
});
afterEach(() => vi.restoreAllMocks());

describe("notifications that are off", () => {
  it("are off by default: a calendar that asked for none arms no timer and sends nothing", () => {
    calendarOf("@operator", "UTC", "runs:\n  hourly: true");
    place("@operator", todo("Write the report").id, "2027-01-04T09:10:00.000Z", "2027-01-04T10:00:00.000Z");
    const notice = make();
    notice.plan();
    notice.tick();
    expect(timers).toEqual([]);
    expect(told).toEqual([]);
    expect(operatorLines).toEqual([]);
  });

  it("stay off with the calendar off, whatever the owners asked for: no timer work and no message", () => {
    calendarOf("@operator", "UTC", `${ON.replace("dailyPlan: false", "dailyPlan: true")}`);
    place("@operator", todo("Write the report").id, "2027-01-04T09:10:00.000Z", "2027-01-04T10:00:00.000Z");
    calendarOn = false;
    const notice = make();
    notice.start();
    notice.tick();
    notice.stop();
    expect(timers).toEqual([]);
    expect(told).toEqual([]);
    expect(operatorLines).toEqual([]);
  });

  it("go quiet when the calendar is turned off after a timer was set", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Write the report").id, "2027-01-04T09:30:00.000Z", "2027-01-04T10:00:00.000Z");
    const notice = make();
    notice.plan();
    expect(armed()).toHaveLength(1);
    calendarOn = false;
    clock = at("09:25");
    notice.tick();
    expect(told).toEqual([]);
    expect(armed()).toEqual([]);
  });
});

describe("a block start", () => {
  it("is told at the lead time, to the owner, in the app and through the operator's connector, and once", () => {
    calendarOf("@operator", "UTC", ON);
    const report = todo("Write the report");
    place("@operator", report.id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    const notice = make();
    notice.plan();
    expect(armed().map((timer) => timer.ms)).toEqual([55 * 60_000]);
    clock = at("09:55");
    notice.tick();
    expect(told).toEqual([expect.objectContaining({ owner: "@operator", kind: "block_start", title: "Starting at 10:00: Write the report", body: `${report.id} · until 11:00` })]);
    expect(operatorLines).toEqual([`Starting at 10:00: Write the report\n${report.id} · until 11:00`]);
    notice.tick();
    expect(told).toHaveLength(1);
    expect(armed()).toEqual([]);
  });

  it("is told once across a restart, and once for a block placed again at the time it was told for", () => {
    calendarOf("@operator", "UTC", ON);
    const id = todo("Write the report").id;
    const first = place("@operator", id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    clock = at("09:55");
    make().tick();
    expect(told).toHaveLength(1);
    // The gateway restarts: a new planner reads what was told from the database.
    const restarted = make();
    restarted.start();
    restarted.tick();
    // The placer deletes the block and puts it back at the same time, under a new id.
    db.prepare("DELETE FROM calendar_work_blocks WHERE id = ?").run(first);
    clock = at("09:57");
    place("@operator", id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    restarted.tick();
    expect(told).toHaveLength(1);
    expect(armed().filter((timer) => timer.live)).toEqual([]);
  });

  it("is told for its new start when it is moved just before, and not again if it comes back to the one already told", () => {
    calendarOf("@operator", "UTC", ON);
    const id = todo("Write the report").id;
    const blockId = place("@operator", id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    clock = at("09:55");
    const notice = make();
    notice.tick();
    expect(told.map((entry) => entry.title)).toEqual(["Starting at 10:00: Write the report"]);
    clock = at("09:57");
    db.prepare(`UPDATE calendar_work_blocks SET "start" = '2027-01-04T10:30:00.000Z', "end" = '2027-01-04T11:30:00.000Z' WHERE id = ?`).run(blockId);
    notice.plan();
    expect(armed().map((timer) => timer.ms)).toEqual([28 * 60_000]);
    clock = at("10:25");
    notice.tick();
    expect(told.map((entry) => entry.title)).toEqual(["Starting at 10:00: Write the report", "Starting at 10:30: Write the report"]);
    db.prepare(`UPDATE calendar_work_blocks SET "start" = '2027-01-04T10:00:00.000Z', "end" = '2027-01-04T11:00:00.000Z' WHERE id = ?`).run(blockId);
    clock = at("09:58");
    notice.tick();
    expect(told).toHaveLength(2);
  });

  it("is told at once, if still ahead, when the block was placed inside the lead time", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Quick one").id, "2027-01-04T09:03:00.000Z", "2027-01-04T09:30:00.000Z");
    const notice = make();
    notice.plan();
    expect(armed().map((timer) => timer.ms)).toEqual([0]);
    notice.tick();
    expect(told.map((entry) => entry.title)).toEqual(["Starting at 09:03: Quick one"]);
  });

  it("is never told for a block that has started, is done, or is of a Todo that has closed", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Started").id, "2027-01-04T08:30:00.000Z", "2027-01-04T09:30:00.000Z");
    const finished = place("@operator", todo("Part done").id, "2027-01-04T09:10:00.000Z", "2027-01-04T09:40:00.000Z");
    db.prepare("UPDATE calendar_work_blocks SET done_min = 10 WHERE id = ?").run(finished);
    const closed = todo("Closed");
    place("@operator", closed.id, "2027-01-04T09:20:00.000Z", "2027-01-04T09:40:00.000Z");
    db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(closed.id);
    const notice = make();
    notice.plan();
    notice.tick();
    expect(told).toEqual([]);
  });

  it("is told of the next block however many of Todos done early come before it", () => {
    calendarOf("@operator", "UTC", ON);
    for (let index = 0; index < 45; index++) {
      const done = todo(`Done ${index}`);
      place("@operator", done.id, "2027-01-04T09:01:00.000Z", "2027-01-04T09:02:00.000Z");
      db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(done.id);
    }
    place("@operator", todo("Next").id, "2027-01-04T09:03:00.000Z", "2027-01-04T09:33:00.000Z");
    const notice = make();
    notice.plan();
    notice.tick();
    expect(told.map((entry) => entry.title)).toEqual(["Starting at 09:03: Next"]);
  });

  it("goes to a member's own sockets and never through the operator's connector", () => {
    calendarOf("user:ada", "UTC", ON);
    db.prepare("INSERT OR IGNORE INTO users (id, email, display_name, instance_role, status, created_at, created_by, updated_at) VALUES ('ada', 'ada@example.com', 'Ada', 'member', 'active', ?, '@operator', ?)").run("2027-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
    place("user:ada", todo("Ada's report").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    clock = at("09:55");
    const notice = make();
    notice.tick();
    expect(told.map((entry) => [entry.owner, entry.title])).toEqual([["user:ada", "Starting at 10:00: Ada's report"]]);
    expect(operatorLines).toEqual([]);
  });

  it("names a Todo its owner may not read as busy time", () => {
    calendarOf("@operator", "UTC", ON);
    makePrivate(db, "diary", { personalOwner: "user:ada" });
    const secret = todo("walrus diary", "diary");
    place("@operator", secret.id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    clock = at("09:55");
    make().tick();
    expect(told).toEqual([expect.objectContaining({ title: "Starting at 10:00: Busy", body: "until 11:00" })]);
    expect(JSON.stringify([told, operatorLines])).not.toMatch(/walrus|diary/);
    expect(JSON.stringify([told, operatorLines])).not.toContain(secret.id);
  });

  it("is told at the start itself with no lead time, even when the timer runs a moment late", () => {
    calendarOf("@operator", "UTC", ON.replace("leadMin: 5", "leadMin: 0"));
    place("@operator", todo("On the dot").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    const notice = make();
    notice.plan();
    expect(armed().map((timer) => timer.ms)).toEqual([60 * 60_000]);
    clock = at("10:00") + 40;
    notice.tick();
    notice.tick();
    expect(told.map((entry) => entry.title)).toEqual(["Starting at 10:00: On the dot"]);
  });

  it("is told at the clock of the owner's zone", () => {
    calendarOf("@operator", "Asia/Tokyo", ON);
    place("@operator", todo("Late shift").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    clock = at("09:55");
    make().tick();
    expect(told.map((entry) => entry.title)).toEqual(["Starting at 19:00: Late shift"]);
  });
});

describe("the daily plan", () => {
  it("goes out when the owner's working day starts there, not when it starts elsewhere", () => {
    // Work hours start at 09:00 wherever the owner is: 09:00 in Tokyo is midnight UTC, 09:00 in New York is 14:00 UTC.
    calendarOf("@operator", "Asia/Tokyo", PLAN);
    clock = at("00:00") - 60_000;
    const tokyo = make();
    tokyo.plan();
    expect(armed().map((timer) => timer.ms)).toEqual([60_000]);
    tokyo.stop();
    timers.length = 0;
    owners.updateOwnerSettings(db, "@operator", { timeZone: "America/New_York" }, { calendar: { enabled: true } });
    clock = at("09:00");
    const newYork = make();
    newYork.plan();
    expect(armed().map((timer) => timer.ms)).toEqual([5 * 3_600_000]);
  });

  it("lists the owner's local day, not the UTC one, and says so when nothing is planned", () => {
    calendarOf("@operator", "Asia/Tokyo", PLAN);
    // 20:00 UTC on Sunday is 05:00 Monday in Tokyo; 16:00 UTC on Monday is 01:00 Tuesday there.
    place("@operator", todo("Early start").id, "2027-01-03T20:00:00.000Z", "2027-01-03T21:00:00.000Z");
    place("@operator", todo("Midday").id, "2027-01-04T03:00:00.000Z", "2027-01-04T04:00:00.000Z");
    place("@operator", todo("After midnight").id, "2027-01-04T16:00:00.000Z", "2027-01-04T17:00:00.000Z");
    clock = at("00:00");
    make().tick();
    expect(told).toEqual([expect.objectContaining({ kind: "daily_plan", title: "Today's plan: 2 blocks", body: "05:00–06:00 Early start\n12:00–13:00 Midday" })]);
    expect(operatorLines).toHaveLength(1);
    db.exec("DELETE FROM calendar_work_blocks; DELETE FROM calendar_notices");
    told.length = 0;
    make().tick();
    expect(told.map((entry) => entry.title)).toEqual(["Today's plan: nothing planned"]);
  });

  it("leaves out work already marked done, whose time is free", () => {
    calendarOf("@operator", "UTC", PLAN);
    const early = place("@operator", todo("Done early").id, "2027-01-04T14:00:00.000Z", "2027-01-04T15:00:00.000Z");
    db.prepare("UPDATE calendar_work_blocks SET done_min = 60 WHERE id = ?").run(early);
    place("@operator", todo("Still to do").id, "2027-01-04T15:00:00.000Z", "2027-01-04T16:00:00.000Z");
    make().tick();
    expect(told).toEqual([expect.objectContaining({ title: "Today's plan: 1 block", body: "15:00–16:00 Still to do" })]);
  });

  it("goes out once a day, late by up to an hour after a restart and not after that, and not on a day with no hours", () => {
    calendarOf("@operator", "UTC", PLAN);
    clock = at("09:20");
    make().tick();
    make().tick();
    expect(told).toHaveLength(1);
    told.length = 0;
    db.exec("DELETE FROM calendar_notices");
    clock = at("10:01");
    make().tick();
    expect(told).toEqual([]);
    // Saturday has no hours in the work schedule; an override that closes a day takes its plan with it.
    clock = Date.parse("2027-01-09T09:00:00.000Z");
    make().tick();
    expect(told).toEqual([]);
    db.prepare("INSERT INTO calendar_day_overrides (owner, date, kind, ranges, reason, created_by, created_at) VALUES ('@operator', '2027-01-05', 'off', '[]', NULL, '@operator', '2027-01-01T00:00:00.000Z')").run();
    clock = at("09:00", "2027-01-05");
    make().tick();
    expect(told).toEqual([]);
  });

  it("starts where the day's hours do once an override has taken some, and not on a day off", () => {
    calendarOf("@operator", "UTC", PLAN);
    const wait = () => {
      timers.length = 0;
      const notice = make();
      notice.plan();
      return armed().map((timer) => timer.ms / 60_000);
    };
    const override = (kind: string, ranges: string[][]) => {
      db.exec("DELETE FROM calendar_day_overrides");
      db.prepare("INSERT INTO calendar_day_overrides (owner, date, kind, ranges, reason, created_by, created_at) VALUES ('@operator', ?, ?, ?, NULL, '@operator', '2027-01-01T00:00:00.000Z')").run(MONDAY, kind, JSON.stringify(ranges));
    };
    clock = at("00:00");
    expect(wait()).toEqual([9 * 60]);
    // What an override stores is the hours it leaves open, midnight included: it adds none.
    override("stop_early", [["00:00", "15:00"]]);
    expect(wait()).toEqual([9 * 60]);
    override("block", [["00:00", "08:00"], ["10:30", "24:00"]]);
    expect(wait()).toEqual([10.5 * 60]);
    override("start_later", [["11:00", "24:00"]]);
    expect(wait()).toEqual([11 * 60]);
    db.exec("DELETE FROM calendar_day_overrides");
    db.prepare(`INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, created_by, created_at, updated_at)
      VALUES ('bz_off', '@operator', 'Away', '2027-01-04T00:00:00.000Z', '2027-01-05T00:00:00.000Z', 1, '@operator', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`).run();
    // Monday is off, so the next plan is Tuesday's.
    expect(wait()).toEqual([33 * 60]);
    db.exec("DELETE FROM calendar_busy_blocks");
  });

  it("goes to a member only in the app", () => {
    calendarOf("user:ada", "UTC", PLAN);
    db.prepare("INSERT OR IGNORE INTO users (id, email, display_name, instance_role, status, created_at, created_by, updated_at) VALUES ('ada', 'ada@example.com', 'Ada', 'member', 'active', ?, '@operator', ?)").run("2027-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
    make().tick();
    expect(told.map((entry) => entry.owner)).toEqual(["user:ada"]);
    expect(operatorLines).toEqual([]);
  });
});

describe("told means it got there", () => {
  const member = () => {
    db.prepare("INSERT OR IGNORE INTO users (id, email, display_name, instance_role, status, created_at, created_by, updated_at) VALUES ('ada', 'ada@example.com', 'Ada', 'member', 'active', ?, '@operator', ?)").run("2027-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
    return "user:ada";
  };
  const rows = () => db.prepare("SELECT count(*) FROM calendar_notices").pluck().get();

  it("a member with the app shut is told when it opens, once, and waiting arms no timer", () => {
    calendarOf(member(), "UTC", PLAN);
    open = () => false;
    const notice = make();
    notice.plan();
    notice.tick();
    expect([told.length, rows(), armed().length]).toEqual([0, 0, 1]); // the timer is tomorrow's plan
    expect(armed()[0]!.ms).toBe(24 * 60 * 60_000);
    clock = at("09:40");
    open = (owner) => owner === "user:ada";
    notice.plan();
    expect(armed()[0]!.ms).toBe(0);
    notice.tick();
    notice.tick();
    expect(told.map((entry) => entry.owner)).toEqual(["user:ada"]);
    expect(operatorLines).toEqual([]);
  });

  it("a member who opens it too late is not told of what is over", () => {
    calendarOf(member(), "UTC", ON);
    place("user:ada", todo("Ada's report").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    open = () => false;
    clock = at("09:55");
    const notice = make();
    notice.tick();
    clock = at("10:02");
    open = () => true;
    notice.tick();
    expect(told).toEqual([]);
  });

  it("what the connector did not take is sent again a while later, and shown in the app once", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Write the report").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    connected = false;
    clock = at("09:55");
    const notice = make();
    notice.tick();
    expect(armed().map((timer) => timer.ms)).toEqual([15_000]);
    // Seen, so it stays recorded: a restart does not show it again.
    expect(rows()).toBe(1);
    clock += 15_000;
    notice.tick();
    expect(armed().map((timer) => timer.ms)).toEqual([30_000]);
    connected = true;
    clock += 30_000;
    notice.tick();
    notice.tick();
    expect(operatorLines).toHaveLength(3);
    expect(told).toHaveLength(1);
    expect(armed()).toEqual([]);
  });

  /** Run the timers up to `end` as they fall due, and say what the app showed and when. */
  function play(notice: ReturnType<typeof make>, end: number) {
    const shown: string[] = [];
    notice.plan();
    for (let turns = 0; turns < 500; turns += 1) {
      const next = armed()[0];
      if (!next || clock + next.ms > end) return shown;
      clock += next.ms;
      next.live = false;
      const before = told.length;
      next.run();
      shown.push(...told.slice(before).map((entry) => `${new Date(clock).toISOString().slice(11, 19)} ${entry.title}`));
    }
    throw new Error("the notices never came to rest");
  }
  const BOTH = ON.replace("dailyPlan: false", "dailyPlan: true");
  const IN_TIME = ["09:00:00 Today's plan: 3 blocks", "09:02:00 Starting at 09:07: first", "09:13:00 Starting at 09:18: second", "09:28:00 Starting at 09:33: third"];
  const morning = () => {
    calendarOf("@operator", "UTC", BOTH);
    for (const [title, start] of [["first", "07"], ["second", "18"], ["third", "33"]]) place("@operator", todo(title!).id, `2027-01-04T09:${start}:00.000Z`, `2027-01-04T09:${String(Number(start) + 2).padStart(2, "0")}:00.000Z`);
    clock = at("08:59");
  };

  it("in an open app each notice shows when it falls due and once, whatever became of the ones before it at the connector", () => {
    morning();
    connected = false;
    expect(play(make(), at("09:50"))).toEqual(IN_TIME);
    // Each was sent when it fell due too, and again by itself.
    expect(operatorLines.filter((line) => line.startsWith("Starting at 09:18")).length).toBeGreaterThan(1);
  });

  it("with no channel set up the operator has the app alone: in time, with nothing sent or tried again", () => {
    morning();
    channel = false;
    expect(play(make(), at("09:50"))).toEqual(IN_TIME);
    expect(operatorLines).toEqual([]);
    // Shut, it waits for the app to open, as a member's does.
    db.exec("DELETE FROM calendar_notices");
    told.length = 0;
    open = () => false;
    clock = at("09:30");
    const notice = make();
    notice.tick();
    expect([told.length, rows()]).toEqual([0, 0]);
    open = () => true;
    notice.tick();
    expect(told.map((entry) => entry.title)).toEqual(["Starting at 09:33: third", "Today's plan: 3 blocks"]);
  });

  it("one that neither got there is shown as the app opens, without waiting for the connector, and is still owed after a restart", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Write the report").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    connected = false;
    open = () => false;
    clock = at("09:55");
    const notice = make();
    notice.tick();
    expect([told.length, operatorLines.length, rows()]).toEqual([0, 1, 0]);
    clock += 1_000;
    open = () => true;
    notice.plan();
    expect(armed()[0]!.ms).toBe(0);
    notice.tick();
    expect([told.length, operatorLines.length, rows()]).toEqual([1, 1, 1]);
    expect(armed().map((timer) => timer.ms)).toEqual([14_000]);
    // Seen, so a new process does not show it again.
    make().tick();
    expect(told).toHaveLength(1);
  });

  it("is named to the log by its id or its date, never by a title", async () => {
    calendarOf("@operator", "UTC", BOTH);
    const item = todo("walrus surgery");
    place("@operator", item.id, "2027-01-04T09:05:00.000Z", "2027-01-04T10:00:00.000Z");
    const warn = vi.spyOn((await import("../../shared/logger.js")).logger, "warn");
    connected = false;
    make().tick();
    expect(logged).toEqual([`block start of ${item.id}`, "daily plan of 2027-01-04"]);
    expect(operatorLines.join()).toContain("walrus");
    expect(warn.mock.calls.join()).not.toContain("walrus");
  });

  it("one still on its way to the connector is not sent a second time", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Write the report").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    slow = [];
    clock = at("09:55");
    const notice = make();
    notice.tick();
    notice.tick();
    expect([told.length, operatorLines.length]).toEqual([1, 1]);
    slow[0]!(false);
    clock += 15_000;
    notice.tick();
    notice.tick();
    slow[1]!(true);
    notice.tick();
    expect([told.length, operatorLines.length, armed().length]).toEqual([1, 2, 0]);
  });

  it("one the connector did not take is let go when it is no longer wanted", () => {
    calendarOf("@operator", "UTC", ON);
    const id = place("@operator", todo("Write the report").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    connected = false;
    clock = at("09:55");
    const notice = make();
    notice.tick();
    db.prepare("DELETE FROM calendar_work_blocks WHERE id = ?").run(id);
    clock += 15_000;
    notice.tick();
    expect(operatorLines).toHaveLength(1);
    expect(armed()).toEqual([]);
  });

  it("is tried again even when its record could not be taken back, and the callback never throws", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Write the report").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    open = () => false;
    slow = [];
    clock = at("09:55");
    const notice = make();
    notice.tick();
    db.exec("CREATE TEMP TRIGGER no_release BEFORE DELETE ON calendar_notices BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect(() => slow![0]!(false)).not.toThrow();
    expect(armed().map((timer) => timer.ms)).toEqual([15_000]);
    db.exec("DROP TRIGGER no_release");
    clock += 15_000;
    notice.tick();
    slow[1]!(true);
    expect(operatorLines).toHaveLength(2);
    expect(armed()).toEqual([]);
  });

  it("one that cannot be recorded is not told, does not spin, and does not hold up another calendar's", () => {
    calendarOf("@operator", "UTC", ON);
    calendarOf(member(), "UTC", ON);
    for (const owner of ["@operator", "user:ada"]) place(owner, todo(`For ${owner}`).id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    db.exec("CREATE TEMP TRIGGER no_claim BEFORE INSERT ON calendar_notices WHEN NEW.owner = '@operator' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    clock = at("09:55");
    const notice = make();
    notice.tick();
    expect(told.map((entry) => entry.owner)).toEqual(["user:ada"]);
    expect(armed().map((timer) => timer.ms)).toEqual([15_000]);
    notice.tick();
    expect(armed().map((timer) => timer.ms)).toEqual([15_000]);
    db.exec("DROP TRIGGER no_claim");
    clock += 15_000;
    notice.tick();
    expect(told.map((entry) => entry.owner)).toEqual(["user:ada", "@operator"]);
  });

  it("the key says nothing of the Todo, even to who knows the rest and tries every id", () => {
    calendarOf("@operator", "UTC", ON);
    const item = todo("Write the report");
    place("@operator", item.id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    clock = at("09:55");
    make().tick();
    const hashed = ["", "@operator", "block_start"].map((part) => createHash("sha256").update(`${part}${item.id}|2027-01-04T10:00:00.000Z`).digest("hex").slice(0, 16));
    expect(told[0]!.key).toMatch(/^[0-9a-f]{16}$/);
    expect(hashed).not.toContain(told[0]!.key);
  });

  it("the key is made with a secret of this process, so another cannot work it out", async () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Write the report").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    clock = at("09:55");
    const here = notices;
    const keys = [];
    for (const load of [async () => here, async () => here, async () => { vi.resetModules(); return import("../notices.js"); }]) {
      db.exec("DELETE FROM calendar_notices");
      notices = await load();
      make().tick();
      keys.push(told.at(-1)!.key);
    }
    notices = here;
    expect(told).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe("what the phone is to hold ahead (upcoming)", () => {
  it("lists the notices the owner will be told, worded as the in-app ones and due at the lead time, in time order", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Second").id, "2027-01-04T14:00:00.000Z", "2027-01-04T15:00:00.000Z");
    const first = todo("First");
    place("@operator", first.id, "2027-01-04T10:00:00.000Z", "2027-01-04T10:30:00.000Z");
    const notice = make();
    const upcoming = notice.upcoming("@operator");
    expect(upcoming.map((entry) => [entry.title, entry.body, entry.dueAt])).toEqual([
      ["Starting at 10:00: First", `${first.id} · until 10:30`, "2027-01-04T09:55:00.000Z"],
      ["Starting at 14:00: Second", expect.stringContaining("until 15:00"), "2027-01-04T13:55:00.000Z"],
    ]);
    // The key is the one the in-app notice carries, so the phone's and the app's are one notice.
    notice.tick();
    clock = at("09:56");
    notice.tick();
    expect(told.map((entry) => entry.key)).toContain(upcoming[0].key);
  });

  it("holds nothing for an owner who asked for none, for another's, or with the calendar off", () => {
    calendarOf("@operator", "UTC", "runs:\n  hourly: true");
    calendarOf("user:u1", "UTC", ON);
    place("@operator", todo("Mine").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    const notice = make();
    expect(notice.asksForNotices("@operator")).toBe(false);
    expect(notice.upcoming("@operator")).toEqual([]);
    expect(notice.upcoming("user:u1")).toEqual([]);
    calendarOn = false;
    expect(notice.asksForNotices("user:u1")).toBe(false);
    expect(notice.upcoming("user:u1")).toEqual([]);
  });

  it("leaves out what is over, what is past two days, and a block that has begun or is done", () => {
    calendarOf("@operator", "UTC", ON);
    place("@operator", todo("Over").id, "2027-01-04T08:00:00.000Z", "2027-01-04T08:30:00.000Z");
    place("@operator", todo("Soon").id, "2027-01-04T11:00:00.000Z", "2027-01-04T11:30:00.000Z");
    place("@operator", todo("Far").id, "2027-01-07T11:00:00.000Z", "2027-01-07T11:30:00.000Z");
    expect(make().upcoming("@operator").map((entry) => entry.title)).toEqual(["Starting at 11:00: Soon"]);
  });

  it("names a Todo its owner may not read as busy time, as the in-app notice does, and never keys on a Todo", () => {
    calendarOf("@operator", "UTC", ON);
    makePrivate(db, "diary", { personalOwner: "user:ada" });
    const secret = todo("Private dentist", "diary");
    place("@operator", secret.id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    const [entry] = make().upcoming("@operator");
    expect(entry.title).toBe("Starting at 10:00: Busy");
    expect(JSON.stringify(entry)).not.toContain("Private dentist");
    expect(JSON.stringify(entry)).not.toContain(secret.id);
  });

  it("offers the plan of a day that has yet to start, with its lines", () => {
    calendarOf("@operator", "UTC", PLAN);
    clock = at("06:00");
    place("@operator", todo("Plan me").id, "2027-01-04T10:00:00.000Z", "2027-01-04T11:00:00.000Z");
    const plans = make().upcoming("@operator").filter((entry) => entry.kind === "daily_plan");
    expect(plans.length).toBeGreaterThan(0);
    expect(plans[0].title).toBe("Today's plan: 1 block");
    expect(plans[0].body).toContain("Plan me");
  });
});
