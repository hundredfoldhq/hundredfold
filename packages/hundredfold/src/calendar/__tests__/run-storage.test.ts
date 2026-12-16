import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { CronJob } from "../../shared/types.js";

/** `calendar_runs` as an additive table, and the `calendar` cron job's seeding (FR-052). */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-runs-"));
process.env.HUNDREDFOLD_HOME = tmp;

let migrate: typeof import("../../work-items/migrate.js");
let schema: typeof import("../runs/schema.js");
let job: typeof import("../runs/job.js");

beforeAll(async () => {
  migrate = await import("../../work-items/migrate.js");
  schema = await import("../runs/schema.js");
  job = await import("../runs/job.js");
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

function freshDatabase(name: string) {
  const file = path.join(tmp, name);
  const db = new Database(file);
  migrate.migrateWorkItemsSchema(db, "absent");
  return { file, db };
}

const storedSql = (db: import("better-sqlite3").Database) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'calendar_runs'").get() as { sql: string } | undefined)?.sql;

const insert = (owner: string, status: string, startedAt = "2027-01-04T08:00:00.000Z") =>
  `INSERT INTO calendar_runs (id, owner, "trigger", status, fingerprint, started_at)
   VALUES ('r${Math.random()}', '${owner}', 'manual', '${status}', '', '${startedAt}')`;

describe("calendar_runs", () => {
  it("is created at its frozen shape and verifies", () => {
    const { db } = freshDatabase("fresh.db");
    expect(shape(storedSql(db))).toBe(shape(schema.CALENDAR_RUNS_TABLE_DDL));
    expect((db.prepare("PRAGMA table_info(calendar_runs)").all() as Array<{ name: string }>).map((column) => column.name)).toEqual([
      "id", "owner", "trigger", "status", "skip_reason", "fail_reason", "deadline_at", "fingerprint", "session_id", "employee",
      "engine", "model", "effort", "cost_usd", "started_at", "ended_at", "summary", "changes", "rejected", "at_risk",
    ]);
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("heals a database that predates it", () => {
    const { file, db } = freshDatabase("heal.db");
    db.exec("DROP TABLE calendar_runs");
    db.close();
    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const healed = new Database(file);
    expect(migrate.migrateWorkItemsSchema(healed, "current").rebuilt).toBe(false);
    expect(storedSql(healed)).toBeTypeOf("string");
    healed.close();
  });

  it("holds one running row for each calendar", () => {
    const { db } = freshDatabase("lock.db");
    db.exec(insert("@operator", "running"));
    db.exec(insert("@operator", "applied"));
    db.exec(insert("user:a", "running"));
    expect(() => db.exec(insert("@operator", "running"))).toThrow(/UNIQUE/);
    db.close();
  });

  it("refuses boot on a row with no real time", () => {
    const { db } = freshDatabase("unsound.db");
    db.exec(insert("@operator", "skipped", "soon"));
    expect(() => migrate.verifyCurrentWorkItemSchema(db)).toThrow();
    db.close();
  });
});

describe("the calendar cron job", () => {
  const home = (jobs?: unknown) => {
    const dir = fs.mkdtempSync(path.join(tmp, "home-"));
    fs.mkdirSync(path.join(dir, "cron"), { recursive: true });
    if (jobs !== undefined) fs.writeFileSync(path.join(dir, "cron", "jobs.json"), typeof jobs === "string" ? jobs : JSON.stringify(jobs));
    return dir;
  };
  const jobsIn = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, "cron", "jobs.json"), "utf-8")) as CronJob[];
  const other: CronJob = { id: "mine", name: "Mine", enabled: true, schedule: "0 9 * * *", prompt: "hi" };
  const operatorSets = (dir: string, jobs: CronJob[]) => fs.writeFileSync(path.join(dir, "cron", "jobs.json"), JSON.stringify(jobs));

  it("is seeded switched off beside what is there, and switched on the first time a calendar is", () => {
    const dir = home([other]);
    expect(job.ensureCalendarJob({ turnedOn: false, home: dir })).toHaveLength(2);
    expect(jobsIn(dir)).toEqual([other, {
      id: "calendar", name: "Calendar scheduler", enabled: false, schedule: "0 * * * *", prompt: "", action: "calendar",
    }]);
    expect(job.ensureCalendarJob({ turnedOn: false, home: dir })).toBeUndefined();
    expect(job.ensureCalendarJob({ turnedOn: true, home: dir })![1]).toMatchObject({ enabled: true });
    expect(jobsIn(dir)[0]).toEqual(other);
  });

  it("stays as the operator left it: switched off, or deleted", () => {
    const dir = home();
    job.ensureCalendarJob({ turnedOn: true, home: dir });
    operatorSets(dir, [{ ...jobsIn(dir)[0]!, enabled: false }]);
    expect(job.ensureCalendarJob({ turnedOn: true, home: dir })).toBeUndefined();
    expect(jobsIn(dir)[0]).toMatchObject({ enabled: false });
    operatorSets(dir, []);
    expect(job.ensureCalendarJob({ turnedOn: true, home: dir })).toBeUndefined();
    expect(jobsIn(dir)).toEqual([]);
  });

  it("never writes over a jobs file it cannot read, or another job of its name", () => {
    const broken = home("[{ not json");
    expect(() => job.ensureCalendarJob({ turnedOn: true, home: broken })).toThrow();
    expect(fs.readFileSync(path.join(broken, "cron", "jobs.json"), "utf-8")).toBe("[{ not json");
    const taken = home([{ ...other, id: "calendar" }]);
    expect(() => job.ensureCalendarJob({ turnedOn: true, home: taken })).toThrow(/already exists/);
    expect(jobsIn(taken)).toEqual([{ ...other, id: "calendar" }]);
  });

  it("runs the tick, hourly on its schedule, and carries its own engine and model", async () => {
    const ticks: string[] = [];
    const handler = job.calendarCronHandler({ tick: async (trigger) => (ticks.push(trigger), "a run started") });
    expect(await handler({} as CronJob, "schedule")).toEqual({ status: "success", summary: "a run started" });
    await handler({} as CronJob, "manual");
    expect(ticks).toEqual(["hourly", "manual"]);
    const cron: CronJob = { ...other, id: "calendar", action: "calendar", engine: "claude", model: "sonnet", effortLevel: "low" };
    expect(job.calendarJobOverrides([cron])).toEqual({ engine: "claude", model: "sonnet", effortLevel: "low" });
    expect(job.calendarJobOverrides([other])).toEqual({ engine: undefined, model: undefined, effortLevel: undefined });
  });
});
