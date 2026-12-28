import fs from "node:fs";
import path from "node:path";
import { holdsAHome, markCredentialDir } from "../shared/credential-dir.js";
import { assessFileRead } from "../shared/file-read-policy.js";
import { isInsidePath, linkedHomeEntries, realpathOrResolved } from "../shared/protected-home-entries.js";

/**
 * A credential entry of a home can be a link to somewhere else, and file reads refuse what it points at only for as
 * long as the link is there. A restore that replaces the link leaves the old files where they were.
 */
export interface LinkedEntry {
  /** Below the home, with `/`. */
  entry: string;
  /** Where it pointed, with links followed as far as they go. */
  target: string;
  /** Nothing could be reached there: a volume that is not mounted, say. */
  missing: boolean;
}

/** What a restore no longer links to. */
export interface OldLink extends LinkedEntry {
  /** File reads now give out what is there, or will once it is back. */
  readable: boolean;
  /** It holds the user's home or this instance, so it is not a folder to delete. */
  holdsHome: boolean;
}

/** More than any system follows, so a loop ends. */
const MAX_LINKS = 40;

const isLink = (file: string): boolean => fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** A target that is away still has a path: what there is of it is resolved, and the rest is kept as written. */
function followed(entry: string): string {
  let at = entry;
  for (let links = 0; links < MAX_LINKS && fs.existsSync(path.dirname(at)) && isLink(at); links += 1) {
    at = path.resolve(path.dirname(at), fs.readlinkSync(at));
  }
  const rest: string[] = [];
  for (; !fs.existsSync(at) && path.dirname(at) !== at; at = path.dirname(at)) rest.unshift(path.basename(at));
  return path.join(realpathOrResolved(at), ...rest);
}

/** The entries the file-read policy refuses that are themselves links elsewhere. Looked up before anything moves. */
export function linkedEntries(home: string): LinkedEntry[] {
  return linkedHomeEntries(home).map((named) => {
    const target = followed(named);
    return { entry: path.relative(home, named).split(path.sep).join("/"), target, missing: !fs.existsSync(target) };
  });
}

const holdsHome = (target: string, home: string): boolean => holdsAHome(target) || isInsidePath(realpathOrResolved(home), target);

const isFile = (target: string): boolean => fs.existsSync(target) && fs.statSync(target).isFile();

/**
 * Marks the folder a link points at, so that it stays refused without the link. Not one that holds a home, which would
 * refuse every read below it, and not a single file, which has nowhere to carry a mark. Returns whether this added one.
 */
export function markLinkedFolder({ target, missing }: LinkedEntry, home: string): boolean {
  if (missing || isFile(target) || holdsHome(target, home)) return false;
  try {
    return markCredentialDir(target);
  } catch {
    return false; // Not ours to write in: the restore says the folder can be read.
  }
}

/** A folder is judged by a file in it: a rule for its own name would not cover what it holds. */
function isReadable(target: string, home: string): boolean {
  return assessFileRead(isFile(target) ? target : path.join(target, "file"), { hundredfoldHome: home }).allowed;
}

/** Of the entries that were links, those that no longer lead to what they did, unless the restore deleted that. */
export function oldLinks(before: readonly LinkedEntry[], home: string): OldLink[] {
  return before
    .filter(({ entry, target, missing }) => followed(path.join(home, entry)) !== target && (missing || fs.existsSync(target)))
    .map((link) => ({ ...link, readable: isReadable(link.target, home), holdsHome: holdsHome(link.target, home) }));
}
