import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { extractHomeArchive } from "./archive.js";
import { codecForId } from "./codec.js";
import { SAVED } from "./coverage.js";
import { Changes, dispose } from "./changes.js";
import { held } from "./names.js";
import { linkedEntries, oldLinks, type LinkedEntry, type OldLink } from "./old-links.js";
import { findConflicts, findUnsaved, place } from "./place.js";
import { readManifest, verifyManifest, type BackupManifest } from "./manifest.js";
import { REGISTRY_DB_FILE } from "./snapshot.js";
import { SQLITE_SIDECARS } from "./survey.js";
import { findEarlier, makeWork, UNPACKED_FOLDER } from "./work-folders.js";
import { legacyHomePath } from "../shared/codename.js";

/**
 * The registry and the sidecars SQLite writes beside it.
 *
 * A snapshot carries only the checkpointed database, so a sidecar left
 * by whoever held the home before is read as the tail of whatever database
 * turns up next - and a registry left behind by a snapshot that carries none is
 * the previous occupant's sessions wearing the restored instance's name.
 */
const REGISTRY_FILES = [REGISTRY_DB_FILE, ...SQLITE_SIDECARS.map((suffix) => REGISTRY_DB_FILE + suffix)];

export interface RestoreOptions {
  snapshot: string;
  home: string;
  /** Required to write into a home that already has something in it. */
  force?: boolean;
  /** Called once the restore is going to be tried, with what the snapshot says of itself, before anything is written. */
  onStart?: (manifest: BackupManifest) => void;
}

export interface RestoreResult {
  home: string;
  manifest: BackupManifest;
  restoredRegistry: boolean;
  /** Folders a restore worked in that are still there: this one's could not be deleted, or an earlier one was cut off. They may hold what it replaced. */
  leftBehind: string[];
  /** Credential entries that were links: what they pointed at is still where it was. */
  oldLinks: OldLink[];
}

/** Work folders of the restores this process is running. Another process is known by the number in its work folder. */
const active = new Set<string>();

/** Only looks. Returns the folders earlier restores left: `kept` hold what one that was cut off had replaced, `unpacked` do not. */
function assertHomeIsWritable(home: string, force: boolean): { kept: string[]; unpacked: Buffer[] } {
  if (fs.existsSync(path.join(home, "gateway.json"))) {
    throw new Error(`${home} looks like a running instance - stop it before restoring into it`);
  }
  const { others, holding, unpacked, running } = findEarlier(home, active);
  if (running) {
    throw new Error(`another restore into ${home} is running, as process ${running.pid}. If it is not, move ${running.work} aside and try again`);
  }
  const kept = holding.map((work) => work.toString("utf8"));
  if ((others.length > 0 || kept.length > 0) && !force) {
    const cutOff = kept.length > 0 ? `; an earlier restore was cut off, and what it had replaced is in ${kept.join(", ")}` : "";
    throw new Error(`${home} is not empty - pass --force to restore over it${cutOff}`);
  }
  return { kept, unpacked };
}

const REPLACED = new Set(Object.entries(SAVED).filter(([, rule]) => rule.replacedOnRestore).map(([entry]) => entry));

/**
 * Takes out of the way what must not survive under the files about to be moved in.
 *
 * Moving a file in removes nothing else, so restoring over a populated home would
 * leave files the snapshot does not have and produce a merge of two states. The
 * entries marked `replacedOnRestore` go first, with the registry. Everything else
 * a snapshot holds is written over, so a file only the target has - an attachment
 * added since, an app's later output - stays. A restored database loses the
 * sidecars found beside it, which belong to the file being written over.
 */
function setAsideForRestore(changes: Changes, databases: readonly string[]): void {
  for (const entry of REPLACED) changes.setAside(entry);
  for (const name of REGISTRY_FILES) changes.setAside(`sessions/${name}`);
  for (const database of databases) {
    for (const suffix of SQLITE_SIDECARS) changes.setAside(held(path.posix.normalize(database) + suffix));
  }
}

/** Checked before anything is touched: the manifest is not covered by its own checksums. */
function assertWithin(home: string, database: string): void {
  if (path.resolve(home, database).startsWith(`${path.resolve(home)}${path.sep}`)) return;
  throw new Error(`the snapshot names a database outside the home: ${database}`);
}

/**
 * The registry records each chat upload by its full path. In a home restored
 * somewhere else those still name the old one: the files would not be served, and
 * deleting one would delete the original. A home that was renamed also has rows
 * under its earlier name, which the rename left as they were.
 */
function moveRecordedPaths(registry: string, from: string, to: string): void {
  const earlier = [path.resolve(from), legacyHomePath(path.resolve(from))].filter((home) => home !== path.resolve(to));
  if (earlier.length === 0) return;
  const db = new Database(registry);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'").get()) return;
    const rewrite = db.prepare("UPDATE files SET path = @to || substr(path, length(@from) + 1) WHERE substr(path, 1, length(@from)) = @from");
    for (const home of new Set(earlier)) {
      for (const folder of ["files", "uploads"]) {
        rewrite.run({ from: path.join(home, folder) + path.sep, to: path.join(path.resolve(to), folder) + path.sep });
      }
    }
  } finally {
    db.close();
  }
}

interface Unpacked {
  tree: string;
  registry?: string;
}

/** Everything a restore brings, unpacked and made ready before the home is touched. */
async function unpack(options: RestoreOptions, manifest: BackupManifest, work: string, signal: AbortSignal): Promise<Unpacked> {
  const tree = path.join(work, UNPACKED_FOLDER);
  fs.mkdirSync(tree, { mode: 0o700 });
  const archive = manifest.files.find((file) => file.path.startsWith("home."))?.path;
  if (!archive) throw new Error("snapshot manifest names no home archive");
  await extractHomeArchive(path.join(options.snapshot, archive), tree, codecForId(manifest.codec), signal);
  if (!manifest.files.some((file) => file.path === REGISTRY_DB_FILE)) return { tree };
  const registry = path.join(work, REGISTRY_DB_FILE);
  fs.copyFileSync(path.join(options.snapshot, REGISTRY_DB_FILE), registry);
  fs.chmodSync(registry, 0o600);
  moveRecordedPaths(registry, manifest.home, options.home);
  return { tree, registry };
}

function assertNothingInTheWay(home: string, manifest: BackupManifest, tree: string): void {
  const conflicts = findConflicts(tree, home, REPLACED);
  if (conflicts.length > 0) {
    throw new Error(
      `cannot restore over ${conflicts.join(", ")} in ${home}: the snapshot has a different kind of thing there. ` +
        "Move it aside and run the restore again.",
    );
  }
  const unsaved = findUnsaved(manifest.couldNotSave ?? [], home, REPLACED);
  if (unsaved.length > 0) {
    throw new Error(
      `restoring would delete ${unsaved.join(", ")} in ${home}, which could not be read when the snapshot was taken and is not in it. ` +
        "Move it aside and run the restore again.",
    );
  }
}

function moveIn(
  changes: Changes, { home }: RestoreOptions, manifest: BackupManifest, { tree, registry }: Unpacked, linked: readonly LinkedEntry[],
): void {
  assertNothingInTheWay(home, manifest, tree);
  // Before the move, so that a restore killed partway has not left the old folder readable.
  for (const link of linked) if (REPLACED.has(link.entry.toLowerCase())) changes.keepRefused(link);
  setAsideForRestore(changes, manifest.databases ?? []);
  changes.makeFolder("sessions", 0o700);
  place(changes, tree, home);
  if (registry) changes.bring(Buffer.from(registry), `sessions/${REGISTRY_DB_FILE}`);
}

/**
 * Ctrl-C, or being told to stop, ends the unpacking and is cleaned up after; a second one then is not waited for. Moving
 * files in and deleting what was replaced are each done in one go, so a signal during them waits, and changes nothing.
 */
function untilInterrupted(): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const stop = (): void => controller.abort(new Error("the restore was interrupted"));
  for (const name of signals) process.once(name, stop);
  return { signal: controller.signal, done: () => { for (const name of signals) process.off(name, stop); } };
}

/** Removes the folders `mkdir` made for the home, `first` being the highest, unless something is in them by now. */
function removeMade(home: string, first: string | undefined): void {
  if (!first) return;
  try {
    for (let folder = path.resolve(home); folder.length >= path.resolve(first).length; folder = path.dirname(folder)) fs.rmdirSync(folder);
  } catch { /* in use */ }
}

/** Takes everything back, and says how the home was left beside what went wrong. */
function takenBack(changes: Changes, home: string, made: string | undefined, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const stuck = changes.undoAll();
  if (stuck.length > 0) {
    const works = changes.works.map((work) => work.toString("utf8")).join(", ");
    return new Error(`${message}; ${stuck.join(", ")} could not be put back: what was there is in ${works}`, { cause: error });
  }
  const left = dispose(changes.works);
  removeMade(home, made);
  const unpacked = left.length > 0 ? `, but for an unpacked copy that could not be deleted in ${left.join(", ")}` : "";
  return new Error(`${message}\n${home} is as it was before the restore${unpacked}.`, { cause: error });
}

/**
 * Rebuilds a home from a snapshot, or leaves it as it was.
 *
 * The manifest is verified and everything is unpacked beside the home before
 * anything in it is touched. What the snapshot replaces is then moved aside, not
 * deleted, and put back if any step fails: a restore that finds out halfway that
 * it cannot finish has not destroyed the thing it was asked to replace.
 */
export async function restoreSnapshot(given: RestoreOptions): Promise<RestoreResult> {
  // In full, because the paths of work folders are written down for a later restore.
  const home = path.resolve(given.home);
  const options = { ...given, home };
  const manifest = readManifest(options.snapshot);
  const problems = verifyManifest(options.snapshot, manifest);
  if (problems.length > 0) {
    throw new Error(`refusing to restore a snapshot that failed verification - ${problems.join("; ")}`);
  }
  for (const database of manifest.databases ?? []) assertWithin(home, database);
  const { kept, unpacked: abandoned } = assertHomeIsWritable(home, options.force === true);
  options.onStart?.(manifest);
  const earlier = [...kept, ...dispose(abandoned)];

  const made = fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  // Inside the home, so that moving what was unpacked into place is a rename.
  let work: string;
  try {
    work = makeWork(home);
  } catch (error) {
    removeMade(home, made);
    throw error;
  }
  active.add(work);
  const changes = new Changes(home, work);
  const { signal, done } = untilInterrupted();
  try {
    const linked = linkedEntries(home);
    const unpacked = await unpack(options, manifest, work, signal);
    signal.throwIfAborted();
    moveIn(changes, options, manifest, unpacked, linked);
    const leftBehind = [...earlier, ...dispose(changes.works)];
    return { home: given.home, manifest, restoredRegistry: unpacked.registry !== undefined, leftBehind, oldLinks: oldLinks(linked, home) };
  } catch (error) {
    throw takenBack(changes, home, made, error);
  } finally {
    done();
    active.delete(work);
  }
}
