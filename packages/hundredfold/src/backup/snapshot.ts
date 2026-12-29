import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { markCredentialDir } from "../shared/credential-dir.js";
import { writeArchive } from "./archive.js";
import { resolveArchiveCodec, type ArchiveCodec } from "./codec.js";
import { copyDatabases } from "./databases.js";
import { archiveEntries, type Outcome } from "./entries.js";
import { describeFile, verifyManifest, writeManifest, type BackupManifest } from "./manifest.js";
import { reasonOf } from "./names.js";
import { backupSqliteDatabase } from "./sqlite-backup.js";
import { surveyHome, type Gap } from "./survey.js";
import type { BackupTarget } from "./targets.js";

export const REGISTRY_DB_FILE = "registry.db";

export interface SnapshotOptions {
  /**
   * Leave `secrets/calendar/`, the calendar's OAuth tokens, out. A restore of such a snapshot has no access to
   * Google: each user connects again. Off by default, so a restore works as it did.
   */
  withoutCalendarSecrets?: boolean;
}

/** One target's outcome, and the shape `--json` hands the alerting job. */
export interface SnapshotReport {
  name: string;
  /**
   * `incomplete`: the snapshot was written and restores, without what `couldNotSave` and `maybeDamaged` name. `failed`:
   * there is none, because the configuration, `secrets/` or the registry could not be saved, or the archive is not sound.
   */
  status: "ok" | "incomplete" | "failed";
  bytes: number;
  path: string;
  error?: string;
  /** Names in the home that no rule covers, so the snapshot does not hold them. */
  notSaved?: string[];
  /** Saved entries that are links out of the home, or to nothing: the snapshot holds the link alone. */
  linkedOnly?: string[];
  /** Files that start like a SQLite database but cannot be read as one, saved byte for byte. */
  unreadableDatabases?: string[];
  /** What belongs in the snapshot but could not be read, and why. */
  couldNotSave?: Gap[];
  /** Saved while something kept rewriting them, so what was saved may mix two versions. */
  maybeDamaged?: string[];
}

export function snapshotDateStamp(when: Date): string {
  return when.toISOString().slice(0, 10);
}

/**
 * Added to the date in the name of an incomplete snapshot's directory. Beside the
 * complete one of the same day, it never takes its place.
 */
const INCOMPLETE_SUFFIX = "-incomplete";

const SNAPSHOT_DIR_PATTERN = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})(${INCOMPLETE_SUFFIX})?$`);

/** What a directory's name says of the snapshot in it. A dated name, and nothing else, is a snapshot. */
export function parseSnapshotDir(name: string): { date: string; status: "ok" | "incomplete" } | undefined {
  const match = SNAPSHOT_DIR_PATTERN.exec(name);
  return match ? { date: match[1]!, status: match[2] ? "incomplete" : "ok" } : undefined;
}

interface Written {
  bytes: number;
  report: Omit<SnapshotReport, "name" | "status" | "bytes" | "path" | "error">;
}

/** Copies the registry into the snapshot, and returns the names of what that added: none for a home that has no registry. */
async function copyRegistry(home: string, directory: string): Promise<string[]> {
  const registry = path.join(home, "sessions", REGISTRY_DB_FILE);
  try {
    // One that cannot be looked at is an error, not a home without one.
    if (!fs.lstatSync(registry, { throwIfNoEntry: false })) return [];
    fs.accessSync(registry, fs.constants.R_OK);
    await backupSqliteDatabase(registry, path.join(directory, REGISTRY_DB_FILE));
    return [REGISTRY_DB_FILE];
  } catch (error) {
    throw new Error(`could not save the registry, sessions/${REGISTRY_DB_FILE} (${reasonOf(error)})`, { cause: error });
  }
}

const isEssential = (name: string): boolean => name === "config.yaml" || name === "secrets" || name.startsWith("secrets/");

/** A home does not work without its configuration and credentials, so a snapshot without them is not one. */
function assertEssentials({ gaps, maybeDamaged, gone }: Outcome): void {
  const lost = [
    ...gaps,
    ...maybeDamaged.map((name) => ({ path: name, reason: "it kept changing" })),
    // A file inside `secrets/` may come and go.
    ...gone.filter((name) => !name.includes("/")).map((name) => ({ path: name, reason: "it was removed" })),
  ].filter((gap) => isEssential(gap.path));
  if (lost.length > 0) throw new Error(`could not save ${lost.map(({ path: name, reason }) => `${name} (${reason})`).join(", ")}`);
}

/** The home archive, holding a consistent copy of each database in place of the live file. */
async function archiveHome(directory: string, home: string, codec: ArchiveCodec, options: SnapshotOptions) {
  const survey = surveyHome(home, options.withoutCalendarSecrets ? ["secrets/calendar"] : []);
  if (survey.entries.length === 0) throw new Error(`nothing to archive in ${home}`);
  const staging = path.join(directory, "databases");
  // Copied first, so little time passes between finding a database and reading it.
  const databases = await copyDatabases(home, survey.databases, staging);
  const outcome: Outcome = { gaps: [...survey.gaps, ...databases.gaps], maybeDamaged: [], gone: [] };
  const name = `home.${codec.extension}`;
  const sizes = await writeArchive(path.join(directory, name), codec, archiveEntries(home, survey.entries, outcome));
  fs.rmSync(staging, { recursive: true, force: true });

  assertEssentials(outcome);
  const missing = new Set([...outcome.gone, ...outcome.gaps.map((gap) => gap.path)]);
  return { name, sizes, survey, outcome, unreadable: databases.unreadable, databases: databases.saved.filter((file) => !missing.has(file)) };
}

async function writeSnapshotInto(
  directory: string, target: BackupTarget, createdAt: Date, codec: ArchiveCodec, options: SnapshotOptions,
): Promise<Written> {
  // Before the files it names: one added meanwhile is then only extra, where the other way round it would be missing.
  const names = await copyRegistry(target.home, directory);
  const { name, sizes, survey, outcome, unreadable, databases } = await archiveHome(directory, target.home, codec, options);

  const files = [name, ...names].map((file) => describeFile(directory, file));
  const { gaps: couldNotSave, maybeDamaged } = outcome;
  const manifest: BackupManifest = {
    schemaVersion: databases.length > 0 || couldNotSave.length > 0 ? 2 : 1,
    instance: target.name,
    home: target.home,
    createdAt: createdAt.toISOString(),
    codec: codec.id,
    ...sizes,
    files,
    ...present({ databases, couldNotSave, maybeDamaged }),
  };
  writeManifest(directory, manifest);

  // Verify from disk rather than from what we just held in memory: a snapshot
  // nobody has re-read is a snapshot nobody knows restores.
  const problems = verifyManifest(directory, manifest);
  if (problems.length > 0) throw new Error(`snapshot failed verification - ${problems.join("; ")}`);
  return {
    bytes: files.reduce((total, file) => total + file.bytes, 0),
    report: present({
      notSaved: survey.unlisted, linkedOnly: survey.linkedOnly, unreadableDatabases: unreadable,
      couldNotSave, maybeDamaged,
    }),
  };
}

/** The lists that have something in them. */
function present<T extends Record<string, readonly unknown[]>>(lists: T): Partial<T> {
  return Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > 0)) as Partial<T>;
}

/**
 * Writes one target's snapshot under `<root>/<name>/<date>`, or
 * `<date>-incomplete` when something is missing from it, building it in a
 * sibling temp directory and renaming only once it has verified - so a run that
 * dies halfway leaves no directory that looks like a usable backup.
 */
export async function createSnapshot(
  target: BackupTarget,
  root: string,
  createdAt: Date,
  codec: ArchiveCodec = resolveArchiveCodec(),
  options: SnapshotOptions = {},
): Promise<SnapshotReport> {
  const instanceRoot = path.join(root, target.name);
  const finalPath = path.join(instanceRoot, snapshotDateStamp(createdAt));
  const temporary = path.join(instanceRoot, `.tmp-${process.pid}-${crypto.randomUUID()}`);
  try {
    // Inside the try: creating these can fail on its own - a stale file sitting
    // where an instance directory belongs, a full or read-only disk - and that
    // has to become this target's failed report, not a throw that abandons
    // every target queued behind it.
    fs.mkdirSync(instanceRoot, { recursive: true, mode: 0o700 });
    // A snapshot holds the home's database and credentials, under whatever root it was asked for.
    markCredentialDir(instanceRoot);
    fs.mkdirSync(temporary, { mode: 0o700 });
    const { bytes, report } = await writeSnapshotInto(temporary, target, createdAt, codec, options);
    const status = report.couldNotSave || report.maybeDamaged ? "incomplete" : "ok";
    const written = status === "ok" ? finalPath : finalPath + INCOMPLETE_SUFFIX;
    fs.rmSync(written, { recursive: true, force: true });
    fs.renameSync(temporary, written);
    // A complete one says all that an earlier incomplete one of the day did.
    if (status === "ok") fs.rmSync(finalPath + INCOMPLETE_SUFFIX, { recursive: true, force: true });
    return { name: target.name, status, bytes, path: written, ...report };
  } catch (error) {
    return {
      name: target.name,
      status: "failed",
      bytes: 0,
      path: finalPath,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
