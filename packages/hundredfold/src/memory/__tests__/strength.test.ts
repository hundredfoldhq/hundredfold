import { beforeEach, describe, expect, it, vi } from "vitest";
import { ARCHIVE_FLOOR, STRENGTH_SQL, strengthAt } from "../strength.js";
import { startMemorySweep, sweepFaded } from "../sweep.js";
import { at, DAY, setup, stores, person, type Harness } from "./harness.js";

let h: Harness;

beforeEach(async () => {
  h = await setup();
});

const START = at(0);

const entry = (kind: "fact" | "log", base: number, recalls: number) =>
  ({ kind, strength_base: base, strength_at: START.toISOString(), recall_count: recalls });

describe("strength", () => {
  it("halves over its half-life: 60 days for a fact, 14 for a log, longer for each recall up to eight times", () => {
    expect(strengthAt(entry("fact", 1, 0), at(60 * DAY))).toBeCloseTo(0.5, 10);
    expect(strengthAt(entry("log", 1, 0), at(14 * DAY))).toBeCloseTo(0.5, 10);
    expect(strengthAt(entry("fact", 1, 1), at(120 * DAY))).toBeCloseTo(0.5, 10);
    expect(strengthAt(entry("fact", 1, 7), at(480 * DAY))).toBeCloseTo(0.5, 10);
    expect(strengthAt(entry("fact", 1, 100), at(480 * DAY))).toBeCloseTo(0.5, 10);
    expect(strengthAt(entry("fact", 0.4, 0), at(60 * DAY))).toBeCloseTo(0.2, 10);
  });

  it("is never more than its base when the clock has jumped back", () => {
    expect(strengthAt(entry("fact", 0.6, 0), at(-500 * DAY))).toBe(0.6);
  });

  it("reads the same in SQL as in code, over a grid", () => {
    const query = h.db.prepare(
      `SELECT ${STRENGTH_SQL} FROM (SELECT @kind AS kind, @strength_base AS strength_base, @strength_at AS strength_at, @recall_count AS recall_count)`,
    ).pluck();
    const rows = (["fact", "log"] as const).flatMap((kind) =>
      [0, 0.05, 0.4, 1].flatMap((base) => [0, 1, 6, 7, 40].map((recalls) => entry(kind, base, recalls))));
    for (const row of rows) {
      for (const days of [-30, 0, 0.5, 14, 59.9, 260, 4000]) {
        const sql = query.get({ ...row, now: at(days * DAY).toISOString() }) as number;
        expect(sql).toBeCloseTo(strengthAt(row, at(days * DAY)), 6);
      }
    }
  });
});

describe("the daily sweep", () => {
  const write = (text: string, kind: "fact" | "log" = "fact") =>
    h.service.write({ stores, store: "company", text, kind, by: person });

  const reason = (id: string) => h.db.prepare("SELECT archived_reason FROM memory_entries WHERE id = ?").pluck().get(id);

  it("archives what has fallen under the floor, as faded, with its history and the removal of its copy", async () => {
    const fact = write("the office closes at six");
    const log = write("ran the backup", "log");
    await h.index();
    h.clock.advance(61 * DAY);
    expect(sweepFaded(h.db, h.clock.now())).toBe(1);
    expect([reason(log.id), reason(fact.id)]).toEqual(["faded", null]);
    expect(h.jobs().filter((job) => job.entry_id === log.id)).toMatchObject([{ op: "delete", ref: expect.any(String), namespace: h.namespace("company") }]);
    expect(h.activity(log.id).at(-1)).toMatchObject({ action: "archive", actor_kind: "gateway", rule: "faded" });

    h.clock.advance(200 * DAY);
    expect(sweepFaded(h.db, h.clock.now())).toBe(1);
    expect(reason(fact.id)).toBe("faded");
  });

  it("leaves an entry at the floor, a pinned one and an archived one", () => {
    const pinned = write("never forget this", "log");
    const gone = write("already archived", "log");
    h.db.prepare("UPDATE memory_entries SET pinned_at = 'then', pinned_by = 'person' WHERE id = ?").run(pinned.id);
    h.service.archive({ stores, id: gone.id, version: 1, by: person });
    const atFloor = write("only just strong enough");
    h.db.prepare("UPDATE memory_entries SET strength_base = ? WHERE id = ?").run(ARCHIVE_FLOOR, atFloor.id);
    expect(sweepFaded(h.db, h.clock.now())).toBe(0);
    h.clock.advance(1000 * DAY);
    expect(sweepFaded(h.db, h.clock.now())).toBe(1);
    expect([reason(pinned.id), reason(gone.id), reason(atFloor.id)]).toEqual([null, "person", "faded"]);
  });

  it("archives nothing when the clock has jumped back", () => {
    write("written today", "log");
    h.clock.advance(-1000 * DAY);
    expect(sweepFaded(h.db, h.clock.now())).toBe(0);
  });
});

describe("the sweep's timer", () => {
  const archived = () => h.db.prepare("SELECT count(*) FROM memory_entries WHERE archived_at IS NOT NULL").pluck().get();

  it("does nothing while memory is off, and sweeps at start and daily while it is on", () => {
    vi.useFakeTimers();
    try {
      h.service.write({ stores, store: "company", text: "ran the backup", kind: "log", by: person });
      h.clock.advance(100 * DAY);
      let on = false;
      const stop = startMemorySweep(() => on, h.clock.now);
      expect(archived()).toBe(0);
      on = true;
      vi.advanceTimersByTime(DAY);
      expect(archived()).toBe(1);
      stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
