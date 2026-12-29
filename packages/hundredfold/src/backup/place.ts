import fs from "node:fs";
import type { Changes } from "./changes.js";
import { below, listFolder, onDisk, shown, type HeldPath, type Listed } from "./names.js";
import { heldPathOf, type Gap } from "./survey.js";

/** `sessions/` and each session's folder are only the way to what is saved, so their own modes are left alone. */
const PASSAGE = /^sessions(\/[^/]+)?$/;

const lstat = (target: Buffer): fs.Stats | undefined => fs.lstatSync(target, { throwIfNoEntry: false });
const isFolder = (target: Buffer): boolean => fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() === true;

function inTheWay(entry: Listed, target: Buffer, atTop: boolean): boolean {
  const there = lstat(target);
  if (!there) return false;
  if (!entry.isFolder) return there.isDirectory() && fs.readdirSync(target).length > 0;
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
  staged: string, home: string, replaced: ReadonlySet<string>, relative: HeldPath = "", found: string[] = [],
): string[] {
  for (const entry of listFolder(onDisk(staged, relative))) {
    const child = below(relative, entry.name);
    if (!relative && replaced.has(entry.name)) continue;
    const target = onDisk(home, child);
    if (inTheWay(entry, target, !relative)) found.push(shown(child));
    else if (entry.isFolder && lstat(target)) findConflicts(staged, home, replaced, child, found);
  }
  return found;
}

/** What the snapshot says it could not save, still in the home, below an entry that is replaced: it would be deleted. */
export function findUnsaved(couldNotSave: readonly Gap[], home: string, replaced: ReadonlySet<string>): string[] {
  return couldNotSave.filter((gap) => replaced.has(gap.path.split("/")[0]!) && lstat(onDisk(home, heldPathOf(gap)))).map((gap) => gap.path);
}

/** Moves everything unpacked in `staged` into the home, leaving what only the home has. */
export function place(changes: Changes, staged: string, home: string, relative: HeldPath = ""): void {
  for (const entry of listFolder(onDisk(staged, relative))) {
    const child = below(relative, entry.name);
    if (entry.isFolder && lstat(onDisk(home, child))) merge(changes, staged, home, child);
    else changes.bring(onDisk(staged, child), child);
  }
}

/** Moves into a folder the home already has, which ends with the mode the snapshot records. */
function merge(changes: Changes, staged: string, home: string, relative: HeldPath): void {
  const source = onDisk(staged, relative);
  const archived = fs.lstatSync(source).mode;
  const current = fs.statSync(onDisk(home, relative)).mode;
  fs.chmodSync(source, archived | 0o700);
  changes.setMode(relative, current | 0o700);
  place(changes, staged, home, relative);
  changes.setMode(relative, PASSAGE.test(relative) ? current : archived);
}
