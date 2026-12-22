import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { extractHomeArchive } from "./archive.js";
import { codecForId, type ArchiveCodec } from "./codec.js";
import { SAVED } from "./coverage.js";
import { SQLITE_SIDECARS } from "./databases.js";
import { findConflicts, move, place } from "./place.js";
import { readManifest, verifyManifest, type BackupManifest } from "./manifest.js";
import { REGISTRY_DB_FILE } from "./snapshot.js";
import { legacyHomePath } from "../shared/codename.js";

/**
 * The registry and the sidecars SQLite writes beside it.
 *
 * A snapshot carries only the checkpointed database, so a `-wal` or `-shm` left
 * by whoever held the home before is read as the tail of whatever database
 * turns up next - and a registry left behind by a snapshot that carries none is
 * the previous occupant's sessions wearing the restored instance's name.
 */
const REGISTRY_FILES = [REGISTRY_DB_FILE, `${REGISTRY_DB_FILE}-wal`, `${REGISTRY_DB_FILE}-shm`];

export interface RestoreOptions {
  snapshot: string;
  home: string;
  /** Required to write into a home that already has something in it. */
  force?: boolean;
}

export interface RestoreResult {
  home: string;
  manifest: BackupManifest;
  restoredRegistry: boolean;
}

function assertHomeIsWritable(home: string, force: boolean): void {
  if (!fs.existsSync(home)) return;
  if (fs.existsSync(path.join(home, "gateway.json"))) {
    throw new Error(`${home} looks like a running instance - stop it before restoring into it`);
  }
  if (fs.readdirSync(home).length > 0 && !force) {
    throw new Error(`${home} is not empty - pass --force to restore over it`);
  }
}

const REPLACED = Object.entries(SAVED).filter(([, rule]) => rule.replacedOnRestore).map(([entry]) => entry);

/**
 * Clears what must not survive under the files about to be moved in.
 *
 * Moving a file in removes nothing else, so restoring over a populated home would
 * leave files the snapshot does not have and produce a merge of two states. The
 * entries marked `replacedOnRestore` are cleared first, with the registry.
 * Everything else a snapshot holds is written over, so a file only the target has
 * - an attachment added since, an app's later output - stays. A restored database
 * loses the sidecars found beside it, which belong to the file being written over.
 */
function clearForRestore(home: string, databases: readonly string[]): void {
  for (const entry of REPLACED) fs.rmSync(path.join(home, entry), { recursive: true, force: true });
  for (const name of REGISTRY_FILES) {
    fs.rmSync(path.join(home, "sessions", name), { force: true });
  }
  for (const database of databases) {
    for (const suffix of SQLITE_SIDECARS) fs.rmSync(path.resolve(home, database) + suffix, { force: true });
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

/** Everything a restore brings, unpacked and made ready before the home is touched. */
async function unpack(snapshot: string, manifest: BackupManifest, codec: ArchiveCodec, work: string, home: string) {
  const tree = path.join(work, "tree");
  fs.mkdirSync(tree, { mode: 0o700 });
  const archive = (prefix: string) => manifest.files.find((file) => file.path.startsWith(prefix))?.path;
  const main = archive("home.");
  if (!main) throw new Error("snapshot manifest names no home archive");
  // The databases first, so the folders around them end with the modes the home archive records.
  for (const name of [archive("databases."), main]) {
    if (name) await extractHomeArchive(path.join(snapshot, name), tree, codec);
  }
  if (!manifest.files.some((file) => file.path === REGISTRY_DB_FILE)) return { tree, registry: undefined };
  const registry = path.join(work, REGISTRY_DB_FILE);
  fs.copyFileSync(path.join(snapshot, REGISTRY_DB_FILE), registry);
  fs.chmodSync(registry, 0o600);
  moveRecordedPaths(registry, manifest.home, home);
  return { tree, registry };
}

/** Refuses before removing anything, then clears and moves in. */
function moveIn(home: string, databases: readonly string[], { tree, registry }: { tree: string; registry?: string }): void {
  const conflicts = findConflicts(tree, home, new Set(REPLACED));
  if (conflicts.length > 0) {
    throw new Error(
      `cannot restore over ${conflicts.join(", ")} in ${home}: the snapshot has a different kind of thing there. ` +
        "Move it aside and run the restore again.",
    );
  }
  clearForRestore(home, databases);
  const sessions = path.join(home, "sessions");
  fs.mkdirSync(sessions, { recursive: true, mode: 0o700 });
  place(tree, home);
  if (registry) move(registry, path.join(sessions, REGISTRY_DB_FILE));
}

/**
 * Rebuilds a home from a snapshot.
 *
 * The manifest is verified and everything is unpacked beside the home before
 * anything in it is removed, so a corrupt archive, a missing compressor or a full
 * disk leaves the target as it was. A restore that discovers the damage halfway
 * through has already destroyed the thing it was asked to replace.
 */
export async function restoreSnapshot(options: RestoreOptions): Promise<RestoreResult> {
  const manifest = readManifest(options.snapshot);
  const problems = verifyManifest(options.snapshot, manifest);
  if (problems.length > 0) {
    throw new Error(`refusing to restore a snapshot that failed verification - ${problems.join("; ")}`);
  }

  assertHomeIsWritable(options.home, options.force === true);
  const databases = manifest.databases ?? [];
  for (const database of databases) assertWithin(options.home, database);
  const codec = codecForId(manifest.codec);

  fs.mkdirSync(options.home, { recursive: true, mode: 0o700 });
  // Inside the home, so that moving what was unpacked into place is a rename.
  const work = fs.mkdtempSync(path.join(options.home, ".restore-"));
  try {
    const unpacked = await unpack(options.snapshot, manifest, codec, work, options.home);
    moveIn(options.home, databases, unpacked);
    return { home: options.home, manifest, restoredRegistry: unpacked.registry !== undefined };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
