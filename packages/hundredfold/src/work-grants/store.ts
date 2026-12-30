/** Rows of the host's queue: read as {@link GrantRow}, and every change a reader should see numbered. */

import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { GRANT_COLUMNS, GRANT_SELECT, nextNumber } from "./host-state.js";
import type { GrantRow, GrantState } from "./types.js";

/** The recorded reason of a grant, waiting or running, that ended with the engine of its session. */
export const ENGINE_ENDED = "its session's engine ended";

/** Ended rows are dropped after this; the gateway keeps its own. */
export const ROWS_KEPT_MS = 7 * 24 * 60 * 60_000;

export type NewGrant = Omit<GrantRow, "id" | "seq" | "revision">;

export function selectGrants(database: Database.Database, clause: string, ...values: unknown[]): GrantRow[] {
  return database.prepare(`SELECT ${GRANT_SELECT} FROM grants ${clause}`).all(...values) as GrantRow[];
}

export function getGrant(database: Database.Database, id: string): GrantRow | null {
  return selectGrants(database, "WHERE id = ?", id)[0] ?? null;
}

export function insertGrant(database: Database.Database, grant: NewGrant): GrantRow {
  return database.transaction(() => {
    const row: GrantRow = {
      ...grant,
      id: crypto.randomBytes(8).toString("hex"),
      seq: nextNumber(database, "seq"),
      revision: nextNumber(database, "revision"),
    };
    const fields = Object.keys(GRANT_COLUMNS) as (keyof GrantRow)[];
    database
      .prepare(`INSERT INTO grants (${fields.map((field) => GRANT_COLUMNS[field]).join(", ")}) VALUES (${fields.map((field) => `@${field}`).join(", ")})`)
      .run(row);
    return row;
  }).immediate();
}

/** Changes a row and gives it a new revision, so `sync` sends it again. */
export function updateGrant(database: Database.Database, id: string, changes: Partial<NewGrant>): void {
  const fields = Object.keys(changes) as (keyof NewGrant)[];
  if (!fields.length) return;
  database.transaction(() => {
    const assignments = [...fields.map((field) => `${GRANT_COLUMNS[field]} = @${field}`), "revision = @revision"];
    database
      .prepare(`UPDATE grants SET ${assignments.join(", ")} WHERE id = @id`)
      .run({ ...changes, id, revision: nextNumber(database, "revision") });
  }).immediate();
}

/** A waiting caller showing it is still there. Not a change a reader needs. */
export function touchGrant(database: Database.Database, id: string, now: number): void {
  database.prepare("UPDATE grants SET seen_at = ? WHERE id = ?").run(now, id);
}

/** The same at each look at the queue, twice a second for every waiter: not worth a flush to disk each. Not inside a transaction. */
export function touchUnflushed(database: Database.Database, id: string, now: number): void {
  database.pragma("synchronous = NORMAL");
  try {
    touchGrant(database, id, now);
  } finally {
    database.pragma("synchronous = FULL");
  }
}

export function endGrant(
  database: Database.Database,
  id: string,
  ending: { state: GrantState; reason?: string | null; exitCode?: number | null; cpuMs?: number | null },
  now: number,
): void {
  updateGrant(database, id, { ...ending, endedAt: now });
}

export function pruneGrants(database: Database.Database, now: number): void {
  database.prepare("DELETE FROM grants WHERE ended_at IS NOT NULL AND ended_at < ?").run(now - ROWS_KEPT_MS);
}
