import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { HISTORY_RANGES } from "../api.js";
import { hostSeries, loadOf, startOrder } from "../series.js";
import {
  findGrant, KEPT_MS, loadBetween, migrateWorkGrantsSchema, pruneWorkGrants, saveGrants, saveLoad, type LoadSample, type StoredGrant,
} from "../gateway-store.js";
import type { GrantRow } from "../types.js";

const DAY = 86_400_000;
const NOW = 100 * DAY;

function fresh(): Database.Database {
  const db = new Database(":memory:");
  migrateWorkGrantsSchema(db);
  return db;
}

const load = (at: number, grants = 30_000, waiting: number | null = 10) => ({
  at, cpus: 8, intervalMs: 30_000, waiting, usedMs: { grants, sessions: 0, containers: null, other: 0 },
});

const grant = (id: string, askedAt: number, endedAt: number) => ({
  id, seq: 1, gateway: null, session: null, employee: null, todo: null, cwd: "/", command: "x", cpusAsked: 1, cpus: 1,
  backend: "enforced", state: "finished", askedAt, startedAt: askedAt, endedAt, exitCode: 0, cpuMs: null, reason: null,
}) as GrantRow;

describe("the record of hosts", () => {
  it("takes no sample that has nothing to take a difference from", () => {
    const db = fresh();
    saveLoad(db, "local", { ...load(NOW), intervalMs: 0 });
    expect(loadBetween(db, "local", 0, NOW + 1)).toEqual([]);
  });

  it("keeps a day of samples whole, older ones by the minute, and nothing past 30 days", () => {
    const db = fresh();
    const old = NOW - 2 * DAY;
    saveLoad(db, "local", load(NOW - KEPT_MS - DAY));
    saveLoad(db, "local", load(old, 30_000, 10));
    saveLoad(db, "local", load(old + 30_000, 90_000, 30));
    saveLoad(db, "local", load(NOW - 60_000));
    saveLoad(db, "local", load(NOW - 30_000));
    pruneWorkGrants(db, NOW);
    const samples = loadBetween(db, "local", 0, NOW);
    expect(samples.map((sample) => sample.atMs)).toEqual([old + 30_000, NOW - 60_000, NOW - 30_000]);
    expect(samples[0]).toMatchObject({ grantsMs: 120_000, intervalMs: 60_000, waiting: 20, containersMs: null });
    expect(loadOf([samples[0]!]).grants).toBe(2);
  });

  it("compacts whole minutes only, so a sample later than a day ago in the same minute is not lost", () => {
    const db = fresh();
    const minute = NOW - DAY - 60_000;
    for (const at of [minute + 10_000, minute + 30_000, minute + 50_000]) saveLoad(db, "local", load(at));
    pruneWorkGrants(db, minute + 45_000 + DAY);
    const samples = loadBetween(db, "local", 0, NOW);
    expect(samples.reduce((sum, sample) => sum + sample.grantsMs, 0)).toBe(90_000);
  });

  it("prunes at most once an hour, and drops grants after 30 days", () => {
    const db = fresh();
    saveGrants(db, "local", [grant("a", NOW - KEPT_MS - DAY, NOW - KEPT_MS - 1), grant("b", NOW - DAY, NOW)]);
    pruneWorkGrants(db, NOW);
    expect([findGrant(db, "local", "a"), findGrant(db, "local", "b")?.id]).toEqual([undefined, "b"]);
    saveGrants(db, "local", [grant("a", 0, 1)]);
    pruneWorkGrants(db, NOW + 60_000);
    expect(findGrant(db, "local", "a")).toBeDefined();
  });

  it("draws no gap in the last hour for samples a few seconds out, and one for a minute that was missed", () => {
    const { spanMs, stepMs } = HISTORY_RANGES["1h"];
    const from = NOW - spanMs;
    const samples = Array.from({ length: spanMs / 30_000 }, (_, index) => {
      const at = from + index * 30_000 + [2000, -3000, 3000][index % 3]!;
      return { host: "local", atMs: at, cpus: 8, grantsMs: 30_000, sessionsMs: 0, containersMs: null, otherMs: 0, intervalMs: 30_000, waiting: 0 };
    });
    const stepsDrawn = (taken: typeof samples) => hostSeries(
      { samples: taken, grants: [], seenUntil: NOW, measured: true }, { from, to: NOW, stepMs },
    ).load.map((point) => (point.at - from) / stepMs);
    const every = Array.from({ length: spanMs / stepMs }, (_, step) => step);
    expect(stepsDrawn(samples)).toEqual(every);
    expect(stepsDrawn(samples.filter((_, index) => index < 20 || index > 22))).toEqual(every.filter((step) => step !== 10));
  });

  it("keeps no point for a sample that covers far more than the time between calls", () => {
    const db = fresh();
    saveLoad(db, "local", { ...load(NOW - 60_000, 8 * 3_600_000), intervalMs: 8 * 3_600_000 });
    saveLoad(db, "local", { ...load(NOW - 30_000), intervalMs: 60_000 });
    saveLoad(db, "local", load(NOW));
    expect(loadBetween(db, "local", 0, NOW + 1).map((sample) => sample.atMs)).toEqual([NOW - 30_000, NOW]);
  });

  it("keeps a compacted minute however much it covers", () => {
    const db = fresh();
    const old = NOW - 2 * DAY;
    for (const at of [old, old + 30_000]) saveLoad(db, "local", { ...load(at), intervalMs: 60_000 });
    pruneWorkGrants(db, NOW);
    expect(loadBetween(db, "local", 0, NOW).map((sample) => sample.intervalMs)).toEqual([120_000]);
  });

  it("counts running and waiting grants by step as looking at every moment would", () => {
    let seed = 1;
    const random = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
    for (let round = 0; round < 200; round++) {
      const grants = Array.from({ length: random(12) }, () => {
        const askedAt = random(100);
        const startedAt = random(4) === 0 ? null : askedAt + random(20);
        const endedAt = random(4) === 0 ? null : (startedAt ?? askedAt) + random(30);
        return { askedAt, startedAt, endedAt } as StoredGrant;
      });
      const samples = Array.from({ length: 1 + random(8) }, () => ({ atMs: random(140), intervalMs: 1 }) as LoadSample);
      const stepMs = 1 + random(25);
      const seenUntil = random(120);
      const end = (grant: StoredGrant) => grant.endedAt ?? seenUntil + 1;
      const most = (at: number, open: (grant: StoredGrant, moment: number) => boolean) => Math.max(
        ...Array.from({ length: stepMs }, (_, offset) => grants.filter((grant) => open(grant, at + offset)).length),
      );
      const { counts } = hostSeries({ samples, grants, seenUntil, measured: true }, { from: 0, to: 140, stepMs });
      expect(counts).toEqual([...new Set(samples.map((sample) => Math.floor(sample.atMs / stepMs) * stepMs))].sort((a, b) => a - b).map((at) => ({
        at,
        running: most(at, (grant, moment) => grant.startedAt !== null && grant.startedAt <= moment && moment < end(grant)),
        waiting: most(at, (grant, moment) => grant.askedAt <= moment && moment < (grant.startedAt ?? end(grant))),
      })));
    }
  });

  it("orders the queue as the host admits: waited long, then those holding nothing, then the rest", () => {
    const open = (id: string, seq: number, over: Partial<StoredGrant>) => ({ id, seq, state: "queued", session: id, askedAt: NOW, ...over }) as StoredGrant;
    const order = startOrder([
      open("running", 1, { state: "running", session: "busy" }),
      open("second-of-busy", 2, { session: "busy" }),
      open("person", 3, { session: null }),
      open("fresh", 4, {}),
      open("aged-of-busy", 5, { session: "busy", askedAt: NOW - 600_000 }),
    ], NOW);
    expect([...order]).toEqual([["aged-of-busy", 1], ["person", 2], ["fresh", 3], ["second-of-busy", 4]]);
  });
});
