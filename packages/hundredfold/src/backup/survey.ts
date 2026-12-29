import fs from "node:fs";
import path from "node:path";
import { BULK_NAMES, isSkipped, savedRule, SESSION_FILES, SESSION_SAVED, type SavedEntry } from "./coverage.js";
import { below, held, isGone, listFolder, onDisk, reasonOf, shown, type HeldPath, type Listed } from "./names.js";

/** Something a snapshot should hold and does not. */
export interface Gap {
  path: string;
  reason: string;
  /** The path in base64, when it is not UTF-8 and `path` only comes close. */
  bytes?: string;
}

export function gapAt(relative: HeldPath, reason: string): Gap {
  const path = shown(relative);
  return { path, reason, ...(held(path) === relative ? {} : { bytes: Buffer.from(relative, "latin1").toString("base64") }) };
}

export const heldPathOf = ({ path, bytes }: Gap): HeldPath => (bytes ? Buffer.from(bytes, "base64").toString("latin1") : held(path));

/** One file, folder or link to archive. */
export interface Entry {
  path: HeldPath;
  /** Read from here instead: a consistent copy of the database at `path`. */
  copy?: string;
  leftOut?: boolean;
}

/** What starts like a SQLite database, and what SQLite keeps beside it. */
export interface FoundDatabase {
  entry: Entry;
  sidecars: Entry[];
}

export interface Survey {
  /** Folders before what is in them, and nothing of a folder after something outside it: tar sets a folder's mode as it leaves it. */
  entries: Entry[];
  databases: FoundDatabase[];
  /** Names no rule covers, so they are not in the snapshot. */
  unlisted: string[];
  /** Saved entries that are links out of the home, or to nothing: only the link is in the snapshot. */
  linkedOnly: string[];
  gaps: Gap[];
}

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");
/** What SQLite writes beside a database: meaningless, or harmful, without the exact file it belongs to. */
export const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"] as const;

/** Whether it is a database, or undefined when it cannot be read to tell. */
function isSqliteDatabase(file: Buffer): boolean | undefined {
  const head = Buffer.alloc(SQLITE_HEADER.length);
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(file, "r");
    return fs.readSync(descriptor, head, 0, head.length, 0) === head.length && head.equals(SQLITE_HEADER);
  } catch {
    return undefined; // Reported, if it is still there, when it comes to be archived.
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

class Surveyor {
  readonly found: Survey = { entries: [], databases: [], unlisted: [], linkedOnly: [], gaps: [] };
  readonly #home: string;
  readonly #skipped: ReadonlySet<HeldPath>;

  constructor(home: string, skipped: ReadonlySet<HeldPath>) {
    this.#home = home;
    this.#skipped = skipped;
  }

  /** A folder that cannot be listed is a gap, and one that is gone holds nothing. */
  list(folder: HeldPath): Listed[] | undefined {
    try {
      return listFolder(onDisk(this.#home, folder));
    } catch (error) {
      if (!isGone(error)) this.found.gaps.push(gapAt(folder, reasonOf(error)));
      return undefined;
    }
  }

  add(relative: HeldPath, isFolder: boolean, rule: SavedEntry): void {
    if (!isFolder) {
      this.found.entries.push({ path: relative });
      return;
    }
    const children = this.list(relative);
    if (!children) return;
    this.found.entries.push({ path: relative });
    const kept = children.filter(({ name }) => !this.#skipped.has(below(relative, name)) && !(rule.skipsBulk && BULK_NAMES.includes(name)));
    const databases = rule.liveDatabases ? this.#databasesIn(relative, kept) : new Map<string, Entry[]>();
    const sidecars = new Set([...databases.values()].flat().map((entry) => entry.path));
    for (const child of kept) {
      if (sidecars.has(below(relative, child.name))) continue;
      this.add(below(relative, child.name), child.isFolder, rule);
      const beside = databases.get(child.name);
      if (!beside) continue;
      this.found.databases.push({ entry: this.found.entries.at(-1)!, sidecars: beside });
      this.found.entries.push(...beside);
    }
  }

  #databasesIn(relative: HeldPath, children: Listed[]): Map<string, Entry[]> {
    const names = new Set(children.filter((child) => child.isFile).map((child) => child.name));
    const beside = (name: string): Entry[] =>
      SQLITE_SIDECARS.filter((suffix) => names.has(name + suffix)).map((suffix) => ({ path: below(relative, name + suffix) }));
    const databases = children.filter(({ name, isFile }) => {
      if (!isFile) return false;
      // What cannot be read, but has a database's files beside it, is taken for one: they are no use without it.
      return isSqliteDatabase(onDisk(this.#home, below(relative, name))) ?? beside(name).length > 0;
    });
    return new Map(databases.map(({ name }) => [name, beside(name)]));
  }
}

function isOnlyLink(home: string, target: string): boolean {
  if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  try {
    return !fs.realpathSync(target).startsWith(`${fs.realpathSync(home)}${path.sep}`);
  } catch {
    return true;
  }
}

function addSessions(surveyor: Surveyor): void {
  for (const session of surveyor.list("sessions") ?? []) {
    if (SESSION_FILES.test(session.name)) continue;
    const folder = below("sessions", session.name);
    if (session.error) {
      surveyor.found.gaps.push(gapAt(folder, reasonOf(session.error)));
      continue;
    }
    if (!session.isFolder) {
      surveyor.found.unlisted.push(shown(folder));
      continue;
    }
    for (const child of surveyor.list(folder) ?? []) {
      if (child.name === SESSION_SAVED) surveyor.add(below(folder, child.name), child.isFolder, {});
      else surveyor.found.unlisted.push(shown(below(folder, child.name)));
    }
  }
}

/** Everything in a home that a snapshot takes, and what it does not. `skipped` names paths left out of this one. */
export function surveyHome(home: string, skipped: readonly string[] = []): Survey {
  const top = listFolder(onDisk(home)).sort((a, b) => (a.name < b.name ? -1 : 1));
  const without = top.flatMap(({ name }) => (savedRule(name)?.without ?? []).map((child) => below(name, child)));
  const surveyor = new Surveyor(home, new Set([...skipped, ...without].map(held)));
  const { found } = surveyor;
  for (const entry of top) {
    const { name } = entry;
    const rule = savedRule(name);
    if (name === "sessions") addSessions(surveyor);
    else if (rule) {
      surveyor.add(name, entry.isFolder, rule);
      if (isOnlyLink(home, path.join(home, name))) found.linkedOnly.push(name);
    } else if (!isSkipped(name)) found.unlisted.push(shown(name));
  }
  return found;
}
