import fs from "node:fs";
import path from "node:path";
import { CREDENTIAL_DIR_MARKER, holdsAHome, markCredentialDir } from "../shared/credential-dir.js";
import { assessFileRead } from "../shared/file-read-policy.js";
import { isInsidePath, linkedHomeEntries, realpathOrResolved } from "../shared/protected-home-entries.js";

/**
 * A credential entry of a home can be a link to somewhere else, and file reads refuse what it points at only for as
 * long as the link is there. A restore that replaces the link leaves the old files where they were.
 */
interface Named {
  /** Below the home, with `/`. */
  entry: string;
  /** Where it pointed, with links followed as far as they go. */
  target: string;
  /** `away`: nothing could be reached there. `empty`: a folder with nothing in it, as an unmounted volume leaves behind. */
  state: "there" | "empty" | "away";
}

export interface LinkedEntry extends Named {
  /** Which file or folder it was, to tell it from one the restore put in its place. */
  id?: string;
}

/** What a restore no longer links to. */
export interface OldLink extends Named {
  /** File reads now give out what is there, or will once it is back or mounted. */
  readable: boolean;
  /** It holds the user's home or this instance, so it is not a folder to delete. */
  holdsHome: boolean;
}

/** More than any system follows, so a loop ends. */
const MAX_LINKS = 40;

const SEPARATOR = path.sep === "\\" ? /[\\/]/ : path.sep;

/** What `file` says it links to. A file that is not a link has none, and neither has one that can't be looked at. */
function linkText(file: string): string | undefined {
  try {
    return fs.readlinkSync(file);
  } catch {
    return undefined;
  }
}

/**
 * Where `entry` leads. The system's own answer, when there is one. A target that is away or out of reach still has a path:
 * the same walk by hand, one name at a time because a `..` is taken from where a link led, not from where it was, and with
 * what can't be looked at kept as written. Never throws: a restore must not fail over what an old link points at.
 */
function followed(entry: string): string {
  try {
    return fs.realpathSync.native(entry);
  } catch { /* walked below */ }
  let at = path.parse(entry).root;
  let links = 0;
  const names = entry.slice(at.length).split(SEPARATOR);
  for (let name = names.shift(); name !== undefined; name = names.shift()) {
    const next = path.join(at, name); // `at` is free of links, so `..` and `.` are safe to join.
    const to = links === MAX_LINKS ? undefined : linkText(next);
    if (to === undefined) {
      at = next;
      continue;
    }
    links += 1;
    const { root } = path.parse(to);
    if (root) at = path.resolve(at, root);
    names.unshift(...to.slice(root.length).split(SEPARATOR));
  }
  return at;
}

/** What is at `target`. A folder that can't be listed counts as holding something. */
function look(target: string): Pick<LinkedEntry, "state" | "id"> {
  let id: string;
  try {
    const { dev, ino } = fs.statSync(target, { bigint: true });
    id = `${dev}:${ino}`;
  } catch {
    return { state: "away" };
  }
  try {
    return { state: fs.readdirSync(target).every((name) => name === CREDENTIAL_DIR_MARKER) ? "empty" : "there", id };
  } catch {
    return { state: "there", id };
  }
}

/** The entries the file-read policy refuses that are themselves links elsewhere. Looked up before anything moves. */
export function linkedEntries(home: string): LinkedEntry[] {
  return linkedHomeEntries(home).map((named) => {
    const target = followed(named);
    return { entry: path.relative(home, named).split(path.sep).join("/"), target, ...look(target) };
  });
}

const holdsHome = (target: string, home: string): boolean => holdsAHome(target) || isInsidePath(realpathOrResolved(home), target);

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/**
 * Marks the folder a link points at, so that it stays refused without the link. Not one that holds a home, which would
 * refuse every read below it, not a single file, which has nowhere to carry a mark, and not an empty folder: a volume
 * mounted there would hide the mark. Returns whether this added one.
 */
export function markLinkedFolder({ target, state }: LinkedEntry, home: string): boolean {
  if (state !== "there" || isFile(target) || holdsHome(target, home)) return false;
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

/** Whether the entry is, or is again, a link to what it was one to. */
export const leadsThere = ({ entry, target }: LinkedEntry, home: string): boolean => followed(path.join(home, entry)) === target;

/** Not when the restore deleted it. Only inside the home can it also have put something else there. */
function isLeft({ target, state, id }: LinkedEntry, home: string): boolean {
  if (state === "away") return true;
  const now = look(target);
  return isInsidePath(target, realpathOrResolved(home)) ? now.id === id : now.state !== "away";
}

/** Of the entries that were links, those that no longer lead to what they did, where that is still there. */
export function oldLinks(before: readonly LinkedEntry[], home: string): OldLink[] {
  return before
    .filter((link) => !leadsThere(link, home) && isLeft(link, home))
    .map(({ entry, target, state }) => ({
      entry, target, state, readable: state === "empty" || isReadable(target, home), holdsHome: holdsHome(target, home),
    }));
}
