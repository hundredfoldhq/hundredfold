/** `grant list` and `grant cancel`. */

import type Database from "better-sqlite3";
import { openGrantsDb } from "./host-state.js";
import { hostProbe, type GrantHost } from "./host.js";
import { sweep } from "./queue.js";
import { endGrant, getGrant, selectGrants, updateGrant } from "./store.js";
import { stopStrayScopes } from "./strays.js";
import type { GrantRow } from "./types.js";

export const CANCELLED_BY_OPERATOR = "cancelled by the operator";

function withQueue<T>(host: GrantHost, use: (database: Database.Database) => T): T {
  const database = openGrantsDb(host.stateDir);
  try {
    sweep(database, hostProbe(host), Date.now());
    stopStrayScopes(host, database, Date.now());
    return use(database);
  } finally {
    database.close();
  }
}

/** Running and waiting on this host, in the order they asked. */
export function listGrants(host: GrantHost): GrantRow[] {
  return withQueue(host, (database) => selectGrants(database, "WHERE ended_at IS NULL ORDER BY started_at IS NULL, seq"));
}

/** Ends a waiting or running grant. A running one is ended by whoever holds it, within a second or so. */
export function cancelGrant(host: GrantHost, id: string): boolean {
  return withQueue(host, (database) => database.transaction(() => {
    const row = getGrant(database, id);
    if (!row || row.endedAt !== null || (row.state !== "queued" && row.state !== "running")) return false;
    const ending = { state: "cancelled" as const, reason: CANCELLED_BY_OPERATOR };
    if (row.state === "queued") endGrant(database, id, ending, Date.now());
    else updateGrant(database, id, ending);
    return true;
  }).immediate());
}

export function age(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)}m`;
}

/** The plain form of `grant list`. */
export function describeGrants(rows: readonly GrantRow[], now: number): string {
  if (!rows.length) return "nothing running or waiting";
  return rows.map((row) => {
    const size = row.cpus === null ? (row.startedAt === null ? `asks ${row.cpusAsked}` : "-") : `${row.cpus} CPUs`;
    const since = age(now - (row.startedAt ?? row.askedAt));
    return `${row.id}  ${row.state.padEnd(9)}  ${size.padEnd(8)}  ${since.padStart(4)}  ${row.command.replaceAll(/\s+/g, " ").slice(0, 80)}`;
  }).join("\n");
}
