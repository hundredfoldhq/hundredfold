import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createHomeArchive, homeExcludes } from "./archive.js";
import { resolveArchiveCodec, type ArchiveCodec } from "./codec.js";
import { homeContent, type HomeContent } from "./coverage.js";
import { copyDatabases, findDatabases } from "./databases.js";
import { describeFile, verifyManifest, writeManifest, type BackupManifest } from "./manifest.js";
import { backupSqliteDatabase } from "./sqlite-backup.js";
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
  status: "ok" | "failed";
  bytes: number;
  path: string;
  error?: string;
  /** Names in the home that no rule covers, so the snapshot does not hold them. */
  notSaved?: string[];
  /** Saved entries that are links out of the home: the snapshot holds the link alone. */
  linkedOnly?: string[];
  /** Files that start like a SQLite database but cannot be read as one, saved byte for byte. */
  unreadableDatabases?: string[];
}

export function snapshotDateStamp(when: Date): string {
  return when.toISOString().slice(0, 10);
}

/** A dated directory name, and nothing else, is a snapshot. */
export const SNAPSHOT_DIR_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The home archive, and beside it one of consistent copies of the databases tar is told to pass over. */
async function archiveHome(
  directory: string, home: string, content: HomeContent, codec: ArchiveCodec, options: SnapshotOptions,
) {
  const skipped = new Set(options.withoutCalendarSecrets ? ["secrets/calendar"] : []);
  const staging = path.join(directory, "databases");
  // Copied first, so little time passes between finding a database and reading it.
  const { copied, unreadable } = await copyDatabases(home, findDatabases(home, content.paths, skipped), staging);
  const names = [`home.${codec.extension}`];
  const excludes = homeExcludes(content.paths, copied, skipped);
  const sizes = await createHomeArchive(home, path.join(directory, names[0]!), codec, { paths: content.paths, excludes });

  if (copied.length > 0) {
    names.push(`databases.${codec.extension}`);
    const beside = await createHomeArchive(staging, path.join(directory, names[1]!), codec, { paths: copied, excludes: [] });
    sizes.uncompressedBytes += beside.uncompressedBytes;
    sizes.compressedBytes += beside.compressedBytes;
  }
  fs.rmSync(staging, { recursive: true, force: true });
  return { names, databases: copied, unreadable, sizes };
}

async function writeSnapshotInto(
  directory: string,
  target: BackupTarget,
  { content, codec, createdAt, options }: { content: HomeContent; codec: ArchiveCodec; createdAt: Date; options: SnapshotOptions },
): Promise<{ bytes: number; unreadable: string[] }> {
  const { names, databases, unreadable, sizes } = await archiveHome(directory, target.home, content, codec, options);

  const files = names.map((name) => describeFile(directory, name));
  const registrySource = path.join(target.home, "sessions", REGISTRY_DB_FILE);
  if (fs.existsSync(registrySource)) {
    await backupSqliteDatabase(registrySource, path.join(directory, REGISTRY_DB_FILE));
    files.push(describeFile(directory, REGISTRY_DB_FILE));
  }

  const manifest: BackupManifest = {
    schemaVersion: databases.length > 0 ? 2 : 1,
    instance: target.name,
    home: target.home,
    createdAt: createdAt.toISOString(),
    codec: codec.id,
    uncompressedBytes: sizes.uncompressedBytes,
    compressedBytes: sizes.compressedBytes,
    files,
    ...(databases.length > 0 ? { databases } : {}),
  };
  writeManifest(directory, manifest);

  // Verify from disk rather than from what we just held in memory: a snapshot
  // nobody has re-read is a snapshot nobody knows restores.
  const problems = verifyManifest(directory, manifest);
  if (problems.length > 0) throw new Error(`snapshot failed verification - ${problems.join("; ")}`);
  return { bytes: files.reduce((total, file) => total + file.bytes, 0), unreadable };
}

/**
 * Writes one target's snapshot under `<root>/<name>/<date>`, building it in a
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
    fs.mkdirSync(temporary, { mode: 0o700 });
    const content = homeContent(target.home);
    const { bytes, unreadable } = await writeSnapshotInto(temporary, target, { content, codec, createdAt, options });
    fs.rmSync(finalPath, { recursive: true, force: true });
    fs.renameSync(temporary, finalPath);
    const { unlisted: notSaved, linkedOnly } = content;
    return {
      name: target.name, status: "ok", bytes, path: finalPath,
      ...(notSaved.length > 0 ? { notSaved } : {}),
      ...(linkedOnly.length > 0 ? { linkedOnly } : {}),
      ...(unreadable.length > 0 ? { unreadableDatabases: unreadable } : {}),
    };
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
