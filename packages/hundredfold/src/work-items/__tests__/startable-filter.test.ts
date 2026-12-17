import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/** `startable`: the list leaves out Todos whose start date is still ahead, and its totals follow. */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-startable-filter-"));

let store: typeof import("../store.js");
let precision: typeof import("../../calendar/precision.js");
let query: typeof import("../../gateway/work-item-query.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

beforeAll(async () => {
  store = await import("../store.js");
  precision = await import("../../calendar/precision.js");
  query = await import("../../gateway/work-item-query.js");
  db = (await import("../../shared/db.js")).initDb();
});

const NOW = "2026-12-17T12:00:00.000Z";
const TODAY = "2026-12-17";

function titlesWith(startable: { instant: string; day: string } | undefined): string[] {
  return store.queryWorkItems({ startable, limit: 100 }).workItems.map((item) => item.title).sort();
}

describe("startable list filter", () => {
  it("hides a future timed start and a future whole day, and keeps none, past and today", () => {
    const make = (title: string, startAt?: string, dateOnly = false) => {
      const item = store.createWorkItem({ title, ...(startAt ? { startAt } : {}) });
      if (dateOnly) precision.writeDateOnly(db, item.id, "start", true);
      return item;
    };
    make("none");
    make("past timed", "2026-12-17T11:59:59.999Z");
    make("just now", NOW);
    make("future timed", "2026-12-17T12:00:00.001Z");
    make("past day", "2026-12-16T00:00:00.000Z", true);
    make("today day", "2026-12-17T00:00:00.000Z", true);
    make("tomorrow day", "2026-12-18T00:00:00.000Z", true);

    const everything = titlesWith(undefined);
    expect(everything).toHaveLength(7);
    expect(titlesWith({ instant: NOW, day: TODAY })).toEqual(["just now", "none", "past day", "past timed", "today day"]);
    // A zone already into the next day has begun tomorrow's whole day, but not a later instant.
    expect(titlesWith({ instant: NOW, day: "2026-12-18" })).toEqual(["just now", "none", "past day", "past timed", "today day", "tomorrow day"]);
    // A later instant brings the future timed start in.
    expect(titlesWith({ instant: "2026-12-17T12:00:00.001Z", day: TODAY })).toContain("future timed");
  });

  it("counts totals and statuses from the same filtered set", () => {
    const page = store.queryWorkItems({ startable: { instant: NOW, day: TODAY }, limit: 1 });
    expect(page.total).toBe(5);
    expect(page.totals.backlog).toBe(5);
    expect(store.queryWorkItems({ limit: 1 }).total).toBe(7);
  });
});

describe("startable and status", () => {
  it("hides only backlog Todos: one already under way or closed stays, whatever its start date", () => {
    const future = "2027-06-01T09:00:00.000Z";
    const running = store.createWorkItem({ title: "running, future start", startAt: future });
    const closed = store.createWorkItem({ title: "done, future start", startAt: future });
    const waiting = store.createWorkItem({ title: "waiting, future start", startAt: future });
    // The filter reads the stored status; the transition rules are not what is under test.
    db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run("executing", running.id);
    db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run("done", closed.id);
    const startable = { instant: NOW, day: TODAY };
    const titles = titlesWith(startable);
    expect(titles).toContain("running, future start");
    expect(titles).toContain("done, future start");
    expect(titles).not.toContain("waiting, future start");
    const page = store.queryWorkItems({ startable, limit: 1 });
    expect(page.totals.executing).toBe(1);
    expect(page.totals.done).toBe(1);
    // The five startable backlog Todos of the first test; every backlog Todo with a start ahead is out, this one too.
    expect(page.totals.backlog).toBe(5);
    expect(store.queryWorkItems({ limit: 1 }).totals.backlog).toBe(8);
    expect(waiting.status).toBe("backlog");
  });
});

describe("startable query param", () => {
  const read = (qs: string) => query.readWorkItemQueryParams(new URL(`http://x/api/work-items?${qs}`));

  it("is a filter only when true, read at the request's own time in the given zone", () => {
    const before = Date.now();
    const on = read("startable=true&zone=Pacific/Auckland");
    expect(on.ok && on.value.filter.startable).toBeTruthy();
    if (on.ok && on.value.filter.startable) {
      expect(Date.parse(on.value.filter.startable.instant)).toBeGreaterThanOrEqual(before);
      expect(on.value.filter.startable.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    for (const qs of ["", "startable=false", "startable=1"]) {
      const off = read(qs);
      expect(off.ok && off.value.filter.startable).toBeUndefined();
    }
  });

  it("refuses a zone that is not an IANA name", () => {
    expect(read("startable=true&zone=Mars/Olympus")).toEqual({ ok: false, error: "zone must be an IANA time zone name" });
    expect(read("startable=true&zone=%2B01:00").ok).toBe(false);
  });
});
