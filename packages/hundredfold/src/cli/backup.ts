import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gapLines, listed } from "../backup/gap-text.js";
import { readManifest, verifyManifest } from "../backup/manifest.js";
import { restoreSnapshot, type RestoreResult } from "../backup/restore.js";
import { runBackupRun, DEFAULT_MAX_TOTAL_BYTES, DEFAULT_RETENTION_DAYS } from "../backup/run.js";
import { parseSnapshotDir, type SnapshotReport } from "../backup/snapshot.js";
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

function reportGaps(target: SnapshotReport): void {
  for (const line of gapLines(target)) console.log(`    ${line}`);
  if (target.notSaved) console.log(`    not in the snapshot: ${listed(target.notSaved)}`);
  if (target.linkedOnly) console.log(`    saved as a link only, without what it points at: ${listed(target.linkedOnly)}`);
  if (target.unreadableDatabases) console.log(`    damaged databases, saved as plain files: ${listed(target.unreadableDatabases)}`);
}

/** A script can tell a snapshot with gaps, which is there and restores, from none. */
const EXIT_CODES = { ok: 0, failed: 1, incomplete: 3 } as const;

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
  if (overCap) console.log("retention: still above the size cap - every remaining snapshot is the newest, or the newest complete one, of its home");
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
    if (result.status !== "ok") process.exitCode = EXIT_CODES[result.status];
  } catch (error) {
    fail(error);
  }
}

interface SnapshotListing {
  instance: string;
  date: string;
  status: "ok" | "incomplete";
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
      const parsed = parseSnapshotDir(entry.name);
      if (!parsed || !entry.isDirectory() || entry.isSymbolicLink()) continue;
      const directory = path.join(instanceRoot, entry.name);
      try {
        const manifest = readManifest(directory);
        listings.push({
          instance: instance.name,
          ...parsed,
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
    console.log(`${snapshot.instance}  ${snapshot.date}  ${megabytes(snapshot.bytes)}  ${snapshot.codec}${snapshot.status === "ok" ? "" : "  incomplete"}`);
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

function restoreSummary({ home, manifest, restoredRegistry, leftBehind, oldLinks }: RestoreResult): Record<string, unknown> {
  const { instance, couldNotSave, maybeDamaged } = manifest;
  const extra = { ...(leftBehind.length > 0 ? { leftBehind } : {}), ...(oldLinks.length > 0 ? { oldLinks } : {}) };
  return { home, instance, restoredRegistry, couldNotSave, maybeDamaged, ...extra };
}

/** Before anything is unpacked, and on stderr so that `--json` stays one document. */
function warnOfGaps(manifest: RestoreResult["manifest"]): void {
  const lines = gapLines(manifest);
  if (lines.length > 0) console.error(`This snapshot is incomplete:\n${lines.map((line) => `    ${line}`).join("\n")}`);
}

function oldLinkAdvice({ readable, holdsHome }: RestoreResult["oldLinks"][number]): string {
  if (holdsHome) return `It holds your home or the instance folder, so do not delete it${readable ? ": move the old key files out" : ""}.`;
  return readable ? "Delete it if nothing else uses it, or move it somewhere safe." : "Delete it once nothing else uses it.";
}

function oldLinkLine(link: RestoreResult["oldLinks"][number]): string {
  const { entry, target, readable, state } = link;
  const replaced = `${entry} was a link, which the restore replaced. ${target}`;
  if (state === "empty") {
    return `${replaced} is empty now. If a disk belongs there, file reads will not refuse what is on it once it is mounted. Delete the old keys then, or move them somewhere safe.`;
  }
  const away = state === "away";
  const where = away ? "cannot be reached now" : "is still there";
  let reads = "File reads still refuse it.";
  if (readable) reads = away ? "Once it is back, file reads will not refuse it." : "It may hold keys, and file reads no longer refuse it.";
  return `${replaced} ${where}. ${reads} ${oldLinkAdvice(link)}`;
}

function reportRestore({ home, manifest, leftBehind, oldLinks }: RestoreResult): void {
  console.log(`Restored ${manifest.instance} (${manifest.createdAt}) into ${home}`);
  for (const link of oldLinks) console.log(oldLinkLine(link));
  if (leftBehind.length > 0) console.log(`Still there, and may hold files that were replaced: ${leftBehind.join(", ")}. Delete once you do not need them.`);
}

export async function runBackupRestore(
  snapshot: string,
  options: { home?: string; force?: boolean } & JsonOptions = {},
): Promise<void> {
  try {
    if (!options.home) throw new Error("--home is required: name the directory to rebuild");
    const result = await restoreSnapshot({ snapshot, home: options.home, force: options.force, onStart: warnOfGaps });
    if (options.json) printJson(restoreSummary(result));
    else reportRestore(result);
  } catch (error) {
    fail(error);
  }
}
