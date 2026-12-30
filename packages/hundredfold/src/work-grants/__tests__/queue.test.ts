import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLACE_KEPT_MS } from "../admission.js";
import { openGrantsDb } from "../host-state.js";
import { enterQueue, heldRows, requestKey, sweep, takeTurn, type Budget, type Probe } from "../queue.js";
import { endGrant, getGrant, ROWS_KEPT_MS, updateGrant, type NewGrant } from "../store.js";

const NOW = 1_000_000_000;
const ENFORCED: Budget = { backend: "enforced", size: 8 };

let dir: string;
let database: Database.Database;
let alive: Set<number>;
let scopes: Set<string>;
let caps: Map<string, number>;
const probe: Probe = {
  bootId: "boot-1",
  isAlive: (ref) => alive.has(ref.pid),
  liveScopes: () => scopes,
  scopeExists: (unit) => scopes.has(unit),
  scopeCpus: (unit) => caps.get(unit) ?? null,
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "grants-queue-"));
  database = openGrantsDb(dir);
  alive = new Set();
  scopes = new Set();
  caps = new Map();
});

afterEach(() => {
  database.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

let nextPid = 100;

function request(changes: Partial<NewGrant> = {}, now = NOW): NewGrant {
  const pid = changes.callerPid ?? ++nextPid;
  alive.add(pid);
  const command = changes.command ?? `test ${pid}`;
  const session = changes.session === undefined ? `session-${pid}` : changes.session;
  return {
    gateway: "0a0a0a0a", session, employee: null, todo: null, cwd: "/work", command,
    requestKey: requestKey("0a0a0a0a", session, "/work", command), cpusAsked: 4, cpus: null, backend: "enforced",
    state: "queued", askedAt: now, seenAt: now, startedAt: null, endedAt: null, exitCode: null, cpuMs: null,
    reason: null, callerPid: pid, callerStart: "1", unit: null, bootId: "boot-1", ...changes,
  };
}

const enter = (changes: Partial<NewGrant> = {}, now = NOW) => enterQueue(database, request(changes, now), probe, now);
const turn = (id: string, budget = ENFORCED, now = NOW) =>
  takeTurn(database, { id, budget, probe, claim: () => ({ unit: `grant-${id}.scope` }), now });
const stateOf = (id: string) => getGrant(database, id)?.state;

describe("admission against the queue", () => {
  it("starts in turn and reports the place of one that must wait", () => {
    const [first, second, third] = [enter({ cpusAsked: 8 }), enter(), enter()];
    expect(turn(second.id)).toMatchObject({ kind: "wait", place: 2 });
    expect(turn(first.id)).toMatchObject({ kind: "start", row: { cpus: 8, state: "running" } });
    expect(turn(second.id)).toEqual({ kind: "wait", place: 1, running: 1, free: 0 });
    expect(turn(third.id)).toMatchObject({ kind: "wait", place: 2 });
  });

  it("flushes everything but a waiting caller's sign of life, so a power cut loses no grant", () => {
    const written: [string, number][] = [];
    const prepare = database.prepare.bind(database);
    vi.spyOn(database, "prepare").mockImplementation((sql: string) => {
      if (/^(INSERT|UPDATE)/.test(sql)) written.push([sql.split(" SET ")[1] ?? "insert", database.pragma("synchronous", { simple: true }) as number]);
      return prepare(sql);
    });
    const [first, second] = [enter({ cpusAsked: 8 }), enter()];
    turn(second.id);
    turn(first.id);
    const unflushed = written.filter(([, synchronous]) => synchronous !== 2).map(([what]) => what);
    expect(unflushed).toEqual(["seen_at = ? WHERE id = ?", "seen_at = ? WHERE id = ?"]);
    expect(written.length).toBeGreaterThan(unflushed.length + 2);
  });

  it("never gives out a row's CPUs again between admission and its scope existing", () => {
    const first = enter({ cpusAsked: 8 });
    turn(first.id);
    const second = enter();
    // No scope yet: the live caller holds them.
    expect(turn(second.id)).toMatchObject({ kind: "wait", free: 0 });
    // A sync in the same moment sweeps: the row is not lost.
    sweep(database, probe, NOW + 1);
    expect(stateOf(first.id)).toBe("running");
    expect(turn(second.id)).toMatchObject({ kind: "wait", free: 0 });
  });

  it("holds CPUs while the scope has processes, whatever the row says, and frees them when both have gone", () => {
    const first = enter({ cpusAsked: 8 });
    turn(first.id);
    scopes.add(`grant-${first.id}.scope`);
    updateGrant(database, first.id, { state: "cancelled" });
    alive.delete(first.callerPid);
    expect(heldRows(database, probe).map((row) => row.id)).toEqual([first.id]);
    endGrant(database, first.id, { state: "cancelled" }, NOW);
    expect(heldRows(database, probe)).toHaveLength(1);
    scopes.clear();
    expect(heldRows(database, probe)).toEqual([]);
    expect(turn(enter().id)).toMatchObject({ kind: "start" });
  });

  it("counts a live scope with no row for its cap, or the whole budget without one", () => {
    scopes.add("grant-unknown.scope");
    const next = enter();
    expect(turn(next.id)).toMatchObject({ kind: "wait", free: 0 });
    caps.set("grant-unknown.scope", 6);
    expect(turn(next.id)).toMatchObject({ kind: "start", row: { cpus: 2 } });
  });

  it("holds a row whose scope cannot be read", () => {
    const first = enter({ cpusAsked: 8 });
    turn(first.id);
    alive.delete(first.callerPid);
    const unreadable: Probe = { ...probe, scopeExists: () => true };
    sweep(database, unreadable, NOW);
    expect(stateOf(first.id)).toBe("running");
    expect(heldRows(database, unreadable)).toHaveLength(1);
  });

  it("marks a running row lost once neither its caller nor its scope is there", () => {
    const first = enter();
    turn(first.id);
    alive.delete(first.callerPid);
    sweep(database, probe, NOW + 5);
    expect(getGrant(database, first.id)).toMatchObject({ state: "lost", endedAt: NOW + 5 });
  });

  it("marks a row of an earlier boot lost, however its pid now looks", () => {
    const first = enter();
    turn(first.id);
    sweep(database, { ...probe, bootId: "boot-2" }, NOW);
    expect(stateOf(first.id)).toBe("lost");
  });

  it("counts whole grants for the command backend, not CPUs", () => {
    const budget: Budget = { backend: "command", size: 2 };
    const rows = [enter({ cpusAsked: 32 }), enter({ cpusAsked: 32 }), enter({ cpusAsked: 1 })];
    expect(turn(rows[0].id, budget)).toMatchObject({ kind: "start", row: { cpus: null } });
    expect(turn(rows[1].id, budget)).toMatchObject({ kind: "start" });
    expect(turn(rows[2].id, budget)).toMatchObject({ kind: "wait", running: 2, free: 0 });
  });
});

describe("a place in line", () => {
  it("is kept for a caller that went, and taken over by the same request", () => {
    const first = enter({ command: "make test", session: "s" });
    const behind = enter();
    alive.delete(first.callerPid);
    const later = NOW + 60_000;
    updateGrant(database, behind.id, { seenAt: later });
    const again = enter({ command: "make test", session: "s" }, later);
    expect(again).toMatchObject({ id: first.id, seq: first.seq, askedAt: NOW, seenAt: later });
    expect(turn(again.id, ENFORCED, later)).toMatchObject({ kind: "start" });
  });

  it("is never taken from a caller that is still there: a second request gets its own", () => {
    const first = enter({ command: "make test", session: "s" });
    const second = enter({ command: "make test", session: "s" }, NOW + 60_000);
    expect(second.id).not.toBe(first.id);
    expect(second.seq).toBeGreaterThan(first.seq);
  });

  it("is given up after ten minutes unseen", () => {
    const first = enter();
    alive.delete(first.callerPid);
    sweep(database, probe, NOW + PLACE_KEPT_MS);
    expect(stateOf(first.id)).toBe("queued");
    sweep(database, probe, NOW + PLACE_KEPT_MS + 1);
    expect(stateOf(first.id)).toBe("gave-up");
    expect(turn(first.id, ENFORCED, NOW + PLACE_KEPT_MS + 1)).toMatchObject({ kind: "gone" });
  });

  it("does not hold up the queue while nobody is waiting in it", () => {
    const first = enter({ cpusAsked: 8 });
    const second = enter();
    alive.delete(first.callerPid);
    expect(turn(second.id)).toMatchObject({ kind: "start" });
  });
});

describe("old rows", () => {
  it("drops ended ones after seven days", () => {
    const first = enter();
    endGrant(database, first.id, { state: "finished" }, NOW);
    sweep(database, probe, NOW + ROWS_KEPT_MS);
    expect(getGrant(database, first.id)).not.toBeNull();
    sweep(database, probe, NOW + ROWS_KEPT_MS + 1);
    expect(getGrant(database, first.id)).toBeNull();
  });
});
