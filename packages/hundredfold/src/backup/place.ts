import fs from "node:fs";
import path from "node:path";

/** `sessions/` and each session's folder are only the way to what is saved, so their own modes are left alone. */
const PASSAGE = /^sessions(\/[^/]+)?$/;

const lstat = (target: string): fs.Stats | undefined => fs.lstatSync(target, { throwIfNoEntry: false });
const isFolder = (target: string): boolean => fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() === true;
const below = (relative: string, name: string): string => (relative ? `${relative}/${name}` : name);

function inTheWay(entry: fs.Dirent, target: string, atTop: boolean): boolean {
  const there = lstat(target);
  if (!there) return false;
  if (!entry.isDirectory()) return there.isDirectory() && fs.readdirSync(target).length > 0;
  // A top folder that was moved elsewhere and linked is written through. A link deeper down is not: what it
  // points at is someone else's, a checkout for instance.
  return atTop ? !isFolder(target) : !there.isDirectory();
}

/**
 * What in the home cannot take what was unpacked into `staged`: a folder with
 * something in it where the snapshot has a file or a link, or anything but a
 * folder where it has a folder. `replaced` names top entries that are removed first.
 */
export function findConflicts(
  staged: string, home: string, replaced: ReadonlySet<string>, relative = "", found: string[] = [],
): string[] {
  for (const entry of fs.readdirSync(path.join(staged, relative), { withFileTypes: true })) {
    const child = below(relative, entry.name);
    if (!relative && replaced.has(entry.name)) continue;
    const target = path.join(home, child);
    if (inTheWay(entry, target, !relative)) found.push(child);
    else if (entry.isDirectory() && lstat(target)) findConflicts(staged, home, replaced, child, found);
  }
  return found;
}

/** Renames, or copies where the destination is on another disk. Replaces a file or link, never through one. */
export function move(source: string, destination: string): void {
  const stats = fs.lstatSync(source);
  if (lstat(destination)?.isDirectory()) fs.rmdirSync(destination);
  // A folder can only be moved while its owner may write to it.
  if (stats.isDirectory()) fs.chmodSync(source, stats.mode | 0o700);
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    fs.rmSync(destination, { force: true });
    fs.cpSync(source, destination, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  }
  if (stats.isDirectory()) fs.chmodSync(destination, stats.mode);
}

/** Moves into a folder the home already has, which ends with the mode the snapshot records. */
function merge(source: string, destination: string, relative: string): void {
  const archived = fs.lstatSync(source).mode;
  const current = fs.statSync(destination).mode;
  fs.chmodSync(source, archived | 0o700);
  fs.chmodSync(destination, current | 0o700);
  place(source, destination, relative);
  fs.chmodSync(destination, PASSAGE.test(relative) ? current : archived);
}

/** Moves everything unpacked in `staged` into the home, leaving what only the home has. */
export function place(staged: string, home: string, relative = ""): void {
  for (const entry of fs.readdirSync(staged, { withFileTypes: true })) {
    const source = path.join(staged, entry.name);
    const destination = path.join(home, entry.name);
    if (entry.isDirectory() && lstat(destination)) merge(source, destination, below(relative, entry.name));
    else move(source, destination);
  }
}
