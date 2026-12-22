import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { assertLocalDatabasePath } from "../shared/local-db-guard.js";

/**
 * Small enough that a source being written to still gets several chances to
 * interleave.
 */
const PAGES_PER_STEP = 10;
/** Steps that may gain nothing before the rest is taken in one. */
const STALLED_STEPS = 50;
/** More pages than a database can have, so one step takes them all. */
const ALL_PAGES = 0x7fffffff;
/** How long to wait for a source found locked before any page is copied, before the copy is given up. */
export const LOCKED_LIMIT_MS = 30_000;

/**
 * SQLite starts the copy over whenever another connection writes, so a source that
 * never pauses is never finished a few pages at a time. After enough steps that
 * gained nothing, the rest is taken in one: writers wait for that step, under
 * their own busy timeout.
 */
function paceCopy(onStep?: () => void) {
  let previous = Number.POSITIVE_INFINITY;
  let stalled = 0;
  return ({ remainingPages }: { remainingPages: number }): number => {
    onStep?.();
    if (remainingPages >= previous) stalled += 1;
    previous = remainingPages;
    return stalled > STALLED_STEPS ? ALL_PAGES : PAGES_PER_STEP;
  };
}

/** Time left to spend waiting for locks, which several copies can share. Copying does not count. */
export interface LockWait {
  leftMs: number;
}

/**
 * A first step that finds the source locked has no page count yet, which
 * better-sqlite3 reads as nothing left: it resolves, and removes the empty copy.
 * So the copy is done only once the file is there.
 */
async function copyWhenUnlocked(db: Database.Database, destination: string, wait: LockWait, onStep?: () => void): Promise<void> {
  fs.rmSync(destination, { force: true });
  for (;;) {
    const started = Date.now();
    await db.backup(destination, { progress: paceCopy(onStep) });
    if (fs.existsSync(destination)) return;
    if (Date.now() - started >= wait.leftMs) throw new Error("the database stayed locked");
    await pause(50);
    wait.leftMs -= Date.now() - started;
  }
}

/**
 * Copies a SQLite database with the online backup API.
 *
 * `copyFileSync` cannot do this job: registry.db runs in WAL mode, so a live
 * database keeps committed rows - and, after a fresh migration, the schema
 * itself - in the -wal sidecar. Copying the main file alone yields a database
 * that opens but is missing everything the WAL still holds.
 *
 * Returns the byte size of the copy.
 */
export async function backupSqliteDatabase(
  source: string,
  destination: string,
  onStep?: () => void,
  wait: LockWait = { leftMs: LOCKED_LIMIT_MS },
): Promise<number> {
  // The source is a live WAL database; opening it across a FUSE/network mount
  // corrupts it (shared/local-db-guard.ts).
  assertLocalDatabasePath(source);
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  // Without this, a source removed a moment ago is created again, empty, where it was.
  const db = new Database(source, { fileMustExist: true });
  try {
    // Short, because waiting here holds up the process: the copy tries again for longer.
    db.pragma("busy_timeout = 1000");
    await copyWhenUnlocked(db, destination, wait, onStep);
  } finally {
    db.close();
  }
  // The archive beside this copy carries secrets/; the copy carries every
  // session the instance has ever held. Both are owner-only.
  try { fs.chmodSync(destination, 0o600); } catch { /* Windows has no POSIX modes */ }
  return fs.statSync(destination).size;
}
