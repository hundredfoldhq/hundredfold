import fs from "node:fs";
import path from "node:path";
import { holdsAHome, markCredentialDir } from "../shared/credential-dir.js";
import { assessFileRead } from "../shared/file-read-policy.js";
import { homeGuard, isInsidePath, realpathOrResolved } from "../shared/protected-home-entries.js";

/**
 * A credential entry of a home can be a link to somewhere else, and file reads refuse what it points at only for as
 * long as the link is there. A restore that replaces the link leaves the old files where they were.
 */
export interface LinkedEntry {
  /** Below the home, with `/`. */
  entry: string;
  /** Where it pointed, with every link followed. */
  target: string;
}

/** What a restore no longer links to. `readable` says whether file reads now give it out. */
export interface OldLink extends LinkedEntry {
  readable: boolean;
}

const isLink = (file: string): boolean => fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** The entries the file-read policy refuses that are themselves links elsewhere. Looked up before anything moves. */
export function linkedEntries(home: string): LinkedEntry[] {
  return homeGuard(home).aliases
    .filter(({ named }) => isLink(named))
    .map(({ named, real }) => ({ entry: path.relative(home, named).split(path.sep).join("/"), target: real }));
}

/**
 * Marks the folder a link points at, so that it stays refused without the link. Not one that holds a home, which would
 * refuse every read below it, and not a single file, which has nowhere to carry a mark. Returns whether this added one.
 */
export function markLinkedFolder({ target }: LinkedEntry, home: string): boolean {
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) return false;
  if (holdsAHome(target) || isInsidePath(realpathOrResolved(home), target)) return false;
  try {
    return markCredentialDir(target);
  } catch {
    return false; // Not ours to write in: the restore says the folder can be read.
  }
}

/** Of the entries that were links, those that no longer lead to what they did, where that is still there. */
export function oldLinks(before: readonly LinkedEntry[], home: string): OldLink[] {
  return before
    .filter(({ entry, target }) => realpathOrResolved(path.join(home, entry)) !== target && fs.existsSync(target))
    .map((link) => ({ ...link, readable: assessFileRead(link.target, { hundredfoldHome: home }).allowed }));
}
