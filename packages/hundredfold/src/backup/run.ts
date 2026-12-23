import fs from "node:fs";
import path from "node:path";
import { resolveArchiveCodec, type ArchiveCodec, type ArchiveCodecId } from "./codec.js";
import { pruneSnapshots, type PruneResult } from "./retention.js";
import { createSnapshot, type SnapshotReport } from "./snapshot.js";
import { resolveBackupTargets } from "./targets.js";

export const DEFAULT_RETENTION_DAYS = 14;
/** Roughly a fortnight of every home, with room for one that grows. */
export const DEFAULT_MAX_TOTAL_BYTES = 20 * 1024 * 1024 * 1024;

export interface BackupRunOptions {
  root: string;
  now: Date;
  retentionDays?: number;
  maxTotalBytes?: number;
  registryPath?: string;
  /** Homes saved whether or not they are registered (targets.ts). */
  always?: readonly string[];
  /** Overrides codec resolution. Both branches ship, so both must be drivable. */
  codec?: ArchiveCodec;
  /** Leave the calendar's OAuth tokens out of every home's archive (archive.ts). */
  withoutCalendarSecrets?: boolean;
}

export interface BackupRunResult {
  root: string;
  createdAt: string;
  codec: ArchiveCodecId;
  status: SnapshotReport["status"];
  targets: SnapshotReport[];
  retention: PruneResult;
  /** Why nothing was saved, when there was no home to save. */
  error?: string;
}

function nothingToSave(always: readonly string[] = []): string {
  const looked = [...new Set(always)];
  const where = looked.length > 0 ? ` and there is no config.yaml in ${looked.join(" or ")}` : "";
  return `nothing to back up: no registered instance has a home with a config.yaml${where}`;
}

function outcome(targets: SnapshotReport[], { always }: BackupRunOptions): Pick<BackupRunResult, "status" | "error"> {
  if (targets.length === 0) return { status: "failed", error: nothingToSave(always) };
  const worst = (["failed", "incomplete"] as const).find((status) => targets.some((target) => target.status === status));
  return { status: worst ?? "ok" };
}

/** A target that failed before createSnapshot could report on itself. */
function failedTarget(name: string, root: string, error: unknown): SnapshotReport {
  return {
    name,
    status: "failed",
    bytes: 0,
    path: path.join(root, name),
    error: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Snapshots every home, then prunes. A run that finds none has failed.
 *
 * Targets are independent: one failing is recorded and the rest still run, so a
 * single broken home cannot cost the operator every other backup that night.
 * Pruning happens either way - the run that cannot write is exactly the one
 * where an unbounded pile of old snapshots would fill the disk.
 */
export async function runBackupRun(options: BackupRunOptions): Promise<BackupRunResult> {
  fs.mkdirSync(options.root, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(options.root, 0o700); } catch { /* Windows has no POSIX modes */ }

  const codec = options.codec ?? resolveArchiveCodec();
  const targets: SnapshotReport[] = [];
  let unreadableRegistry: unknown;
  try {
    for (const target of resolveBackupTargets({ registryPath: options.registryPath, always: options.always })) {
      // Every target is caught here as well as inside createSnapshot, so target
      // independence holds structurally rather than depending on that function
      // never throwing.
      try {
        const { withoutCalendarSecrets } = options;
        targets.push(await createSnapshot(target, options.root, options.now, codec, { withoutCalendarSecrets }));
      } catch (error) {
        targets.push(failedTarget(target.name, options.root, error));
      }
    }
  } catch (error) {
    unreadableRegistry = error;
  }

  // Pruning runs before that error is rethrown: retention is what bounds the
  // disk, so it has to survive the run it was supposed to accompany.
  const retention = pruneSnapshots({
    root: options.root,
    now: options.now,
    retentionDays: options.retentionDays ?? DEFAULT_RETENTION_DAYS,
    maxTotalBytes: options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
  });
  if (unreadableRegistry) throw unreadableRegistry;

  return { root: options.root, createdAt: options.now.toISOString(), codec: codec.id, ...outcome(targets, options), targets, retention };
}
