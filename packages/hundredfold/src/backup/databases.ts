import fs from "node:fs";
import path from "node:path";
import { BULK_NAMES, SAVED, type SavedEntry } from "./coverage.js";
import { backupSqliteDatabase } from "./sqlite-backup.js";

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");
/** What SQLite writes beside a database: meaningless, or harmful, without the exact file it belongs to. */
export const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"] as const;

function isSqliteDatabase(file: string): boolean {
  const head = Buffer.alloc(SQLITE_HEADER.length);
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(file, "r");
    return fs.readSync(descriptor, head, 0, head.length, 0) === head.length && head.equals(SQLITE_HEADER);
  } catch (error) {
    // Gone since it was listed: tar will not find it either.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function list(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function walk(home: string, relative: string, rule: SavedEntry, skipped: ReadonlySet<string>, found: string[]): void {
  for (const entry of list(path.join(home, relative))) {
    const child = `${relative}/${entry.name}`;
    if (skipped.has(child) || (rule.skipsBulk && BULK_NAMES.includes(entry.name))) continue;
    if (entry.isDirectory()) walk(home, child, rule, skipped, found);
    else if (entry.isFile() && isSqliteDatabase(path.join(home, child))) found.push(child);
  }
}

/** The SQLite databases under the entries that can hold one in use. Links are not followed: tar does not either. */
export function findDatabases(home: string, paths: readonly string[], skipped: ReadonlySet<string>): string[] {
  const found: string[] = [];
  for (const entry of paths) {
    const rule = Object.hasOwn(SAVED, entry) ? SAVED[entry] : undefined;
    if (!rule?.liveDatabases || !fs.lstatSync(path.join(home, entry)).isDirectory()) continue;
    const without = (rule.without ?? []).map((name) => `${entry}/${name}`);
    walk(home, entry, rule, new Set([...skipped, ...without]), found);
  }
  return found;
}

/** SQLite's own refusal to read what starts like a database: cut short or damaged, so not one in use. */
const DAMAGED = /^SQLITE_(NOTADB|CORRUPT)/;

export interface CopiedDatabases {
  copied: string[];
  /** Damaged ones, left for tar to take byte for byte. */
  unreadable: string[];
}

/**
 * A consistent copy of each database at the same relative path under `staging`,
 * with the source's mode. One removed since it was listed is passed over.
 */
export async function copyDatabases(home: string, databases: readonly string[], staging: string): Promise<CopiedDatabases> {
  const result: CopiedDatabases = { copied: [], unreadable: [] };
  for (const relative of databases) {
    const source = path.join(home, relative);
    const copy = path.join(staging, relative);
    try {
      await backupSqliteDatabase(source, copy);
    } catch (error) {
      fs.rmSync(copy, { force: true });
      if (!fs.existsSync(source)) continue;
      if (DAMAGED.test((error as { code?: string }).code ?? "")) {
        result.unreadable.push(relative);
        continue;
      }
      throw new Error(`could not copy the database ${relative}: ${error instanceof Error ? error.message : String(error)}`);
    }
    try { fs.chmodSync(copy, fs.statSync(source).mode & 0o777); } catch { /* Windows has no POSIX modes */ }
    result.copied.push(relative);
  }
  return result;
}
