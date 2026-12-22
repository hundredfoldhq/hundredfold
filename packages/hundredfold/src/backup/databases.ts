import fs from "node:fs";
import path from "node:path";
import { errorCode, held, isGone, onDisk, reasonOf, shown, type HeldPath } from "./names.js";
import { backupSqliteDatabase, LOCKED_LIMIT_MS } from "./sqlite-backup.js";
import { gapAt, type Entry, type FoundDatabase, type Gap } from "./survey.js";

/** SQLite's own refusal to read what starts like a database: cut short or damaged, so not one in use. */
const DAMAGED = /^SQLITE_(NOTADB|CORRUPT)/;
/** It cannot open one in WAL mode in a folder where it may not create the files that go beside it. */
const CANNOT_OPEN = /^SQLITE_(CANTOPEN|READONLY)/;

export interface CopiedDatabases {
  /** Every database the snapshot holds. */
  saved: string[];
  /** Damaged ones, saved byte for byte. */
  unreadable: string[];
  gaps: Gap[];
}

const sizeOf = (home: string, { path: relative }: Entry): number => fs.lstatSync(onDisk(home, relative), { throwIfNoEntry: false })?.size ?? 0;

const leaveOut = (entries: Entry[]): void => { for (const entry of entries) entry.leftOut = true; };

function textPath(home: string, relative: HeldPath): string {
  if (held(shown(relative)) !== relative) throw new Error("SQLite cannot open a name that is not UTF-8");
  return path.join(home, shown(relative));
}

/** Where a copy failed: whether the file itself can be taken as it stands, with or without what is beside it. */
function asPlainFile(home: string, { entry, sidecars }: FoundDatabase, error: unknown): "damaged" | "at rest" | undefined {
  if (unreadable(home, entry)) return undefined;
  if (DAMAGED.test(errorCode(error))) return "damaged";
  // Nothing beside it is waiting to be written into it, so the file is all of the database.
  if (CANNOT_OPEN.test(errorCode(error)) && sidecars.every((entry) => entry.path.endsWith("-shm") || sizeOf(home, entry) === 0)) return "at rest";
  return undefined;
}

/**
 * Makes a consistent copy of each database under `staging` and has it archived in place of the file. A live file and its
 * write-ahead log are never archived as they stand: a database that cannot be copied is left out and named.
 */
export async function copyDatabases(
  home: string, databases: readonly FoundDatabase[], staging: string, lockedLimitMs: number = LOCKED_LIMIT_MS,
): Promise<CopiedDatabases> {
  // One wait for all of them: a browser profile alone can hold a dozen locked for good.
  const wait = { leftMs: lockedLimitMs };
  const result: CopiedDatabases = { saved: [], unreadable: [], gaps: [] };
  for (const [index, database] of databases.entries()) {
    const { entry, sidecars } = database;
    const name = shown(entry.path);
    const copy = path.join(staging, String(index));
    let taken: "copied" | "damaged" | "at rest" | undefined = "copied";
    try {
      await backupSqliteDatabase(textPath(home, entry.path), copy, undefined, wait);
      entry.copy = copy;
    } catch (error) {
      fs.rmSync(copy, { force: true });
      taken = asPlainFile(home, database, error);
      if (!taken && !removed(home, entry)) result.gaps.push(...gapsOf(home, database, error));
    }
    // What is beside a damaged one may be what repairs it.
    if (taken !== "damaged") leaveOut(sidecars);
    else result.unreadable.push(name);
    if (taken) result.saved.push(name);
    else entry.leftOut = true;
  }
  return result;
}

/** The database, and each file beside it that has something in it: these go unsaved too, and may not even be SQLite's. */
function gapsOf(home: string, { entry, sidecars }: FoundDatabase, error: unknown): Gap[] {
  const reason = `it goes with ${shown(entry.path)}, which could not be saved`;
  return [
    gapAt(entry.path, reasonOf(unreadable(home, entry) ?? error)),
    ...sidecars.filter((sidecar) => sizeOf(home, sidecar) > 0).map((sidecar) => gapAt(sidecar.path, reason)),
  ];
}

/** Why the file itself cannot be read, which says more than SQLite does. */
function unreadable(home: string, entry: Entry): unknown {
  try {
    fs.accessSync(onDisk(home, entry.path), fs.constants.R_OK);
    return undefined;
  } catch (error) {
    return error;
  }
}

function removed(home: string, entry: Entry): boolean {
  try {
    fs.lstatSync(onDisk(home, entry.path));
    return false;
  } catch (error) {
    return isGone(error);
  }
}
