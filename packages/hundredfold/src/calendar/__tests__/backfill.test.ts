import { beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-backfill-"));
process.env.HUNDREDFOLD_HOME = tmp;

let dbModule: typeof import("../../shared/db.js");
let store: typeof import("../../work-items/store.js");
let backfill: typeof import("../backfill.js");

beforeAll(async () => {
  dbModule = await import("../../shared/db.js");
  store = await import("../../work-items/store.js");
  backfill = await import("../backfill.js");
});

const flags = () => dbModule.initDb().prepare("SELECT todo_id || ':' || field FROM todo_time_precision ORDER BY 1").pluck().all() as string[];

/** Restart the gateway's database, as a boot does. */
function boot(): void {
  dbModule.__closeDbForTest();
  dbModule.initDb();
}

describe("the date-only backfill", () => {
  it("flags the values written without a time, not times typed in, once", () => {
    const picked = store.createWorkItem({ title: "picked", dueAt: "2026-03-05T12:00:00.000Z", startAt: "2026-03-02T00:00:00.000Z" }).id;
    const typed = store.createWorkItem({ title: "typed", dueAt: "2026-03-05T16:00:00.000Z", startAt: "2026-03-02T09:00:00.000Z" }).id;
    const nearly = store.createWorkItem({ title: "nearly noon", dueAt: "2026-03-05T12:00:00.500Z", startAt: "2026-03-01T00:30:00.000Z" }).id;
    const bare = store.createWorkItem({ title: "bare date", dueAt: "2026-12-22T00:00:00.000Z" }).id;
    // A database from before the feature: rows written, no marker.
    dbModule.initDb().prepare("DELETE FROM meta WHERE key = ?").run(backfill.DATE_ONLY_BACKFILL_MARKER);
    boot();
    expect(flags()).toEqual([`${picked}:due`, `${picked}:start`, `${bare}:due`].sort());
    const before = store.getWorkItem(picked)!;
    expect([before.dueAt, before.startAt]).toEqual(["2026-03-05T12:00:00.000Z", "2026-03-02T00:00:00.000Z"]);
    expect([store.getWorkItem(typed)!.dueAt, store.getWorkItem(nearly)!.dueAt]).toEqual(["2026-03-05T16:00:00.000Z", "2026-03-05T12:00:00.500Z"]);
  });

  it("does nothing on a second boot, so a later write at noon stays a time", () => {
    const later = store.createWorkItem({ title: "later", dueAt: "2026-04-01T12:00:00.000Z" }).id;
    const count = flags().length;
    boot();
    expect(flags()).toHaveLength(count);
    expect(flags()).not.toContain(`${later}:due`);
    expect(backfill.backfillDateOnly(dbModule.initDb())).toBe(0);
  });
});
