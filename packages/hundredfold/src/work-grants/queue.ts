/**
 * The host's queue: who holds CPUs, who is next, and the rows nothing holds any more. Each step is one
 * `BEGIN IMMEDIATE` transaction, so two askers never get the same CPUs.
 */

import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { admit, PLACE_KEPT_MS, queueOrder, type Holder, type Waiter } from "./admission.js";
import { endGrant, getGrant, insertGrant, pruneGrants, selectGrants, touchUnflushed, updateGrant, type NewGrant } from "./store.js";
import type { GrantRow } from "./types.js";

/** What the queue asks the host about. */
export interface Probe {
  bootId: string | null;
  isAlive(ref: { pid: number; start: string }): boolean;
  /** Names of the grant scopes that have processes in them; empty on a host with none. */
  liveScopes(): ReadonlySet<string>;
  /** Whether a row's scope still has processes; true when that cannot be told. */
  scopeExists(unit: string): boolean;
  /** The CPU limit on a grant scope; null when it has none. */
  scopeCpus(unit: string): number | null;
}

const callerAlive = (row: GrantRow, probe: Probe): boolean =>
  row.bootId === probe.bootId && probe.isAlive({ pid: row.callerPid, start: row.callerStart });

/**
 * Whether a row's CPUs are still taken, whatever its state says: its scope has processes, or it has not
 * ended and its caller is there. Admission writes `running` before the scope exists, and the caller is
 * alive for all of that time.
 */
function isHeld(row: GrantRow, probe: Probe): boolean {
  if (row.startedAt === null || row.bootId !== probe.bootId) return false;
  if (row.unit !== null && probe.scopeExists(row.unit)) return true;
  return row.endedAt === null && callerAlive(row, probe);
}

export function heldRows(database: Database.Database, probe: Probe): GrantRow[] {
  const scopes = probe.liveScopes();
  const unended = selectGrants(database, "WHERE started_at IS NOT NULL AND ended_at IS NULL");
  const scoped = scopes.size
    ? selectGrants(database, `WHERE ended_at IS NOT NULL AND unit IN (${[...scopes].map(() => "?").join(", ")})`, ...scopes)
    : [];
  return [...unended, ...scoped].filter((row) => isHeld(row, probe));
}

/**
 * Settles the rows nothing holds: a waiting one unseen for ten minutes gave up, a running one is lost,
 * and a cancelled or timed-out one whose holder went without recording the end has ended now.
 */
export function sweep(database: Database.Database, probe: Probe, now: number): void {
  database.transaction(() => {
    for (const row of selectGrants(database, "WHERE ended_at IS NULL")) {
      if (row.startedAt === null) {
        if (now - row.seenAt > PLACE_KEPT_MS) endGrant(database, row.id, { state: "gave-up" }, now);
      } else if (!isHeld(row, probe)) {
        const state = row.state === "running" ? "lost" : row.state;
        endGrant(database, row.id, { state }, now);
      }
    }
    pruneGrants(database, now);
  }).immediate();
}

export function requestKey(gateway: string | null, session: string | null, cwd: string, command: string): string {
  return crypto.createHash("sha256").update(JSON.stringify([gateway, session, cwd, command])).digest("hex");
}

/**
 * Puts a request in line. A queued row of the same request whose caller has gone is taken over, place
 * and all; one whose caller is alive is a second request, with a row of its own.
 */
export function enterQueue(database: Database.Database, grant: NewGrant, probe: Probe, now: number): GrantRow {
  return database.transaction(() => {
    sweep(database, probe, now);
    const left = selectGrants(database, "WHERE state = 'queued' AND request_key = ? ORDER BY seq", grant.requestKey)
      .find((row) => !callerAlive(row, probe));
    if (!left) return insertGrant(database, grant);
    const { askedAt: _askedAt, ...takeOver } = grant;
    updateGrant(database, left.id, takeOver);
    return getGrant(database, left.id) as GrantRow;
  }).immediate();
}

/** How the queue counts: CPUs on an enforced host, whole grants for the command backend. */
export interface Budget {
  backend: "enforced" | "command";
  /** Infinity: no limit. */
  size: number;
}

export type Turn =
  | { kind: "start"; row: GrantRow }
  | { kind: "wait"; place: number; running: number; free: number }
  /** The row is no longer waiting: cancelled, or given up. */
  | { kind: "gone"; row: GrantRow | null };

const cost = (backend: Budget["backend"], cpus: number): number => (backend === "command" ? 1 : cpus);

function waiters(database: Database.Database, backend: Budget["backend"], probe: Probe): Waiter[] {
  return selectGrants(database, "WHERE state = 'queued'").map((row) => ({
    id: row.id,
    seq: row.seq,
    session: row.session,
    seenAt: row.seenAt,
    askedAt: row.askedAt,
    asked: cost(backend, row.cpusAsked),
    callerAlive: callerAlive(row, probe),
  }));
}

export interface Look {
  id: string;
  budget: Budget;
  probe: Probe;
  /** What the row also records as it starts. */
  claim: () => Partial<NewGrant>;
  now: number;
}

/**
 * What is taken: every held row, and every live grant scope with no row (the database was made again),
 * which counts for its cap, or for the whole budget without one.
 */
function holders(database: Database.Database, budget: Budget, probe: Probe): Holder[] {
  const rows = heldRows(database, probe)
    .map((held) => ({ session: held.session, cpus: cost(budget.backend, held.cpus ?? held.cpusAsked) }));
  const rowless = [...probe.liveScopes()]
    .filter((unit) => !selectGrants(database, "WHERE unit = ?", unit).length)
    .map((unit) => ({ session: null, cpus: cost(budget.backend, probe.scopeCpus(unit) ?? budget.size) }));
  return [...rows, ...rowless];
}

/** One look at the queue by a waiting caller: it starts if, and only if, admission picks its row. */
export function takeTurn(database: Database.Database, { id, budget, probe, claim, now }: Look): Turn {
  touchUnflushed(database, id, now);
  return database.transaction((): Turn => {
    sweep(database, probe, now);
    const row = getGrant(database, id);
    if (!row || row.state !== "queued") return { kind: "gone", row };
    const holding = holders(database, budget, probe);
    const waiting = waiters(database, budget.backend, probe);
    const chosen = admit(waiting, holding, budget.size, now);
    if (chosen?.id !== id) {
      const place = queueOrder(waiting, holding, now).findIndex((waiter) => waiter.id === id) + 1;
      const free = budget.size - holding.reduce((sum, held) => sum + held.cpus, 0);
      return { kind: "wait", place, running: holding.length, free };
    }
    const cpus = budget.backend === "command" ? null : chosen.cpus;
    updateGrant(database, id, { state: "running", cpus, startedAt: now, ...claim() });
    return { kind: "start", row: getGrant(database, id) as GrantRow };
  }).immediate();
}
