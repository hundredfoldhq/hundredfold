import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readManifest, verifyManifest } from "../backup/manifest.js";
import { restoreSnapshot, type RestoreResult } from "../backup/restore.js";
import { runBackupRun, DEFAULT_MAX_TOTAL_BYTES, DEFAULT_RETENTION_DAYS } from "../backup/run.js";
import { SNAPSHOT_DIR_PATTERN, type SnapshotReport } from "../backup/snapshot.js";
import { backupRootFor, legacyBackupRootFor } from "../instances/backup-rename.js";
import { resolveDefaultHundredfoldHome, resolveHundredfoldHome } from "../shared/home.js";

type JsonOptions = { json?: boolean };

/** Outside every instance home by design: a backup inside the thing it backs up
 *  is lost with it. */
export function defaultBackupRoot(homeDir: string = os.homedir()): string {
  return backupRootFor(homeDir);
}

const GIB = 1024 * 1024 * 1024;

function positiveInteger(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${label} must be a positive whole number`);
  return parsed;
}

const printJson = (result: unknown): void => console.log(JSON.stringify(result, null, 2));

function fail(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

const megabytes = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** The home this command is pointed at, and the default instance's. */
const alwaysSaved = (): string[] => [resolveHundredfoldHome(), resolveDefaultHundredfoldHome()];

const MOST_NAMED = 20;

/** Enough names to act on. `--json` has them all. */
function listed(names: readonly string[]): string {
  const more = names.length > MOST_NAMED ? `, and ${names.length - MOST_NAMED} more` : "";
  return names.slice(0, MOST_NAMED).join(", ") + more;
}

function reportGaps(target: SnapshotReport): void {
  if (target.couldNotSave) console.log(`    could not be saved: ${listed(target.couldNotSave.map(({ path: name, reason }) => `${name} (${reason})`))}`);
  if (target.maybeDamaged) console.log(`    kept changing while being saved, so may be damaged in the snapshot: ${listed(target.maybeDamaged)}`);
  if (target.notSaved) console.log(`    not in the snapshot: ${listed(target.notSaved)}`);
  if (target.linkedOnly) console.log(`    saved as a link only, without what it points at: ${listed(target.linkedOnly)}`);
  if (target.unreadableDatabases) console.log(`    damaged databases, saved as plain files: ${listed(target.unreadableDatabases)}`);
}

const RESULT_WORDS = { ok: "ok", incomplete: "INCOMPLETE", failed: "FAILED" } as const;

function reportRun(result: Awaited<ReturnType<typeof runBackupRun>>): void {
  for (const target of result.targets) {
    const detail = target.status === "failed" ? target.error ?? "failed" : megabytes(target.bytes);
    console.log(`${RESULT_WORDS[target.status]}  ${target.name}  ${detail}`);
    reportGaps(target);
  }
  if (result.error) console.error(result.error);
  const { removed, keptBytes, overCap } = result.retention;
  console.log(`retention: removed ${removed.length}, keeping ${megabytes(keptBytes)} in ${result.root}`);
  if (overCap) console.log("retention: still above the size cap - every remaining snapshot is the newest of its home");
}

export async function runBackup(
  options: { root?: string; retentionDays?: string; maxTotalGb?: string; withoutCalendarSecrets?: boolean } & JsonOptions = {},
): Promise<void> {
  try {
    const result = await runBackupRun({
      root: options.root ?? defaultBackupRoot(),
      now: new Date(),
      always: alwaysSaved(),
      retentionDays: positiveInteger(options.retentionDays, DEFAULT_RETENTION_DAYS, "--retention-days"),
      maxTotalBytes: positiveInteger(options.maxTotalGb, DEFAULT_MAX_TOTAL_BYTES / GIB, "--max-total-gb") * GIB,
      withoutCalendarSecrets: options.withoutCalendarSecrets === true,
    });
    if (options.json) printJson(result);
    else reportRun(result);
    if (result.status !== "ok") process.exitCode = 1;
  } catch (error) {
    fail(error);
  }
}

interface SnapshotListing {
  instance: string;
  date: string;
  path: string;
  bytes: number;
  codec: string;
}

function listSnapshots(root: string): SnapshotListing[] {
  if (!fs.existsSync(root)) return [];
  const listings: SnapshotListing[] = [];
  for (const instance of fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const instanceRoot = path.join(root, instance.name);
    for (const entry of fs.readdirSync(instanceRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !SNAPSHOT_DIR_PATTERN.test(entry.name)) continue;
      const directory = path.join(instanceRoot, entry.name);
      try {
        const manifest = readManifest(directory);
        listings.push({
          instance: instance.name,
          date: entry.name,
          path: directory,
          bytes: manifest.files.reduce((total, file) => total + file.bytes, 0),
          codec: manifest.codec,
        });
      } catch { /* a directory without a readable manifest is not a snapshot */ }
    }
  }
  return listings.sort((a, b) => a.instance.localeCompare(b.instance) || a.date.localeCompare(b.date));
}

export function runBackupList(options: { root?: string } & JsonOptions = {}): void {
  // Without an explicit root, the snapshots an earlier codename wrote (an instance not yet moved still has them there) are listed too.
  const roots = options.root ? [options.root] : [...new Set([defaultBackupRoot(), legacyBackupRootFor(os.homedir())])];
  const snapshots = roots.flatMap(listSnapshots);
  if (options.json) return printJson(snapshots);
  if (snapshots.length === 0) return console.log("No snapshots yet.");
  for (const snapshot of snapshots) {
    console.log(`${snapshot.instance}  ${snapshot.date}  ${megabytes(snapshot.bytes)}  ${snapshot.codec}`);
  }
}

export function runBackupVerify(snapshot: string, options: JsonOptions = {}): void {
  try {
    const manifest = readManifest(snapshot);
    const problems = verifyManifest(snapshot, manifest);
    if (options.json) printJson({ snapshot, ok: problems.length === 0, problems });
    else console.log(problems.length === 0 ? `ok  ${snapshot}` : `FAILED  ${snapshot}\n  ${problems.join("\n  ")}`);
    if (problems.length > 0) process.exitCode = 1;
  } catch (error) {
    fail(error);
  }
}

function restoreSummary({ home, manifest, restoredRegistry, leftBehind }: RestoreResult): Record<string, unknown> {
  const { instance, couldNotSave, maybeDamaged } = manifest;
  return { home, instance, restoredRegistry, couldNotSave, maybeDamaged, ...(leftBehind.length > 0 ? { leftBehind } : {}) };
}

function reportRestore({ home, manifest, leftBehind }: RestoreResult): void {
  console.log(`Restored ${manifest.instance} (${manifest.createdAt}) into ${home}`);
  if (manifest.couldNotSave) console.log(`The snapshot does not hold: ${listed(manifest.couldNotSave)}`);
  if (manifest.maybeDamaged) console.log(`These kept changing while they were saved, so check them: ${listed(manifest.maybeDamaged)}`);
  if (leftBehind.length > 0) console.log(`Files that were replaced are still in ${leftBehind.join(", ")}: delete it once you do not need them.`);
}

export async function runBackupRestore(
  snapshot: string,
  options: { home?: string; force?: boolean } & JsonOptions = {},
): Promise<void> {
  try {
    if (!options.home) throw new Error("--home is required: name the directory to rebuild");
    const result = await restoreSnapshot({ snapshot, home: options.home, force: options.force });
    if (options.json) printJson(restoreSummary(result));
    else reportRestore(result);
  } catch (error) {
    fail(error);
  }
}
