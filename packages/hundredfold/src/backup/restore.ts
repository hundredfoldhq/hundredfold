import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { extractHomeArchive } from "./archive.js";
import { codecForId } from "./codec.js";
import { SAVED } from "./coverage.js";
import { SQLITE_SIDECARS } from "./databases.js";
import { readManifest, verifyManifest, type BackupManifest } from "./manifest.js";
import { REGISTRY_DB_FILE } from "./snapshot.js";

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

/**
 * Clears what must not survive under the files about to be unpacked.
 *
 * tar overwrites what it carries but removes nothing, so restoring over a
 * populated home would leave files the snapshot does not have and produce a
 * merge of two states. The entries marked `replacedOnRestore` are cleared first,
 * with the registry this command writes by hand afterwards. Everything else a
 * snapshot holds is written over, so a file only the target has - an attachment
 * added since, an app's later output - stays. A restored database loses the
 * sidecars found beside it, which belong to the file being written over.
 */
function clearForRestore(home: string, databases: readonly string[]): void {
  const targets = databases.map((database) => databaseWithin(home, database));
  for (const [entry, rule] of Object.entries(SAVED)) {
    if (rule.replacedOnRestore) fs.rmSync(path.join(home, entry), { recursive: true, force: true });
  }
  for (const name of REGISTRY_FILES) {
    fs.rmSync(path.join(home, "sessions", name), { force: true });
  }
  for (const target of targets) {
    for (const suffix of SQLITE_SIDECARS) fs.rmSync(target + suffix, { force: true });
  }
}

/** Checked before anything is removed: the manifest is not covered by its own checksums. */
function databaseWithin(home: string, database: string): string {
  const target = path.resolve(home, database);
  if (!target.startsWith(`${path.resolve(home)}${path.sep}`)) throw new Error(`the snapshot names a database outside the home: ${database}`);
  return target;
}

/**
 * The registry records each chat upload by its full path. In a home restored
 * somewhere else those still name the old one: the files would not be served, and
 * deleting one would delete the original.
 */
function moveRecordedPaths(registry: string, from: string, to: string): void {
  if (path.resolve(from) === path.resolve(to)) return;
  const db = new Database(registry);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'").get()) return;
    const move = db.prepare("UPDATE files SET path = @to || substr(path, length(@from) + 1) WHERE substr(path, 1, length(@from)) = @from");
    for (const folder of ["files", "uploads"]) {
      move.run({ from: path.join(path.resolve(from), folder) + path.sep, to: path.join(path.resolve(to), folder) + path.sep });
    }
  } finally {
    db.close();
  }
}

function restoreRegistry(snapshot: string, manifest: BackupManifest, home: string): boolean {
  const registry = manifest.files.find((file) => file.path === REGISTRY_DB_FILE);
  if (!registry) return false;
  const destination = path.join(home, "sessions", REGISTRY_DB_FILE);
  fs.copyFileSync(path.join(snapshot, registry.path), destination);
  fs.chmodSync(destination, 0o600);
  moveRecordedPaths(destination, manifest.home, home);
  return true;
}

/**
 * Rebuilds a home from a snapshot.
 *
 * The manifest is verified before anything is extracted, so a corrupt or
 * truncated archive is refused while the target home is still untouched. A
 * restore that discovers the damage halfway through has already destroyed the
 * thing it was asked to replace.
 */
export async function restoreSnapshot(options: RestoreOptions): Promise<RestoreResult> {
  const manifest = readManifest(options.snapshot);
  const problems = verifyManifest(options.snapshot, manifest);
  if (problems.length > 0) {
    throw new Error(`refusing to restore a snapshot that failed verification - ${problems.join("; ")}`);
  }

  assertHomeIsWritable(options.home, options.force === true);
  fs.mkdirSync(options.home, { recursive: true, mode: 0o700 });

  const archiveName = manifest.files.find((file) => file.path.startsWith("home."))?.path;
  if (!archiveName) throw new Error("snapshot manifest names no home archive");

  clearForRestore(options.home, manifest.databases ?? []);
  // Made first, so it is owner-only whatever the archive creates inside it.
  fs.mkdirSync(path.join(options.home, "sessions"), { recursive: true, mode: 0o700 });
  const codec = codecForId(manifest.codec);
  await extractHomeArchive(path.join(options.snapshot, archiveName), options.home, codec);
  const databases = manifest.files.find((file) => file.path.startsWith("databases."));
  if (databases) await extractHomeArchive(path.join(options.snapshot, databases.path), options.home, codec);

  const restoredRegistry = restoreRegistry(options.snapshot, manifest, options.home);
  return { home: options.home, manifest, restoredRegistry };
}
