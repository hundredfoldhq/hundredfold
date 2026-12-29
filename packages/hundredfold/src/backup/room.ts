import fs from "node:fs";
import path from "node:path";
import { onDisk } from "./names.js";
import { surveyHome } from "./survey.js";

/** Left free beside the snapshot, for the gateway and everything else on that disk. */
const SPARE_BYTES = 1024 ** 3;

const gigabytes = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

function sizeOf(file: string | Buffer): number {
  try {
    return fs.lstatSync(file).size;
  } catch {
    return 0; // Gone, or unreadable: the snapshot itself says so.
  }
}

/** The most a snapshot of `home` can take while it is written: as if nothing compressed, and each database twice, for its copy. */
function mostNeeded(home: string): number {
  const { entries, databases } = surveyHome(home);
  const registry = ["", "-wal"].map((suffix) => path.join(home, "sessions", `registry.db${suffix}`));
  const files = [...entries, ...databases.flatMap(({ entry, sidecars }) => [entry, ...sidecars])].map((entry) => onDisk(home, entry.path));
  return [...registry, ...files].reduce((total, file) => total + sizeOf(file), 0);
}

function freeBytesAt(directory: string): number | undefined {
  try {
    const { bavail, bsize } = fs.statfsSync(directory);
    return bavail * bsize;
  } catch {
    const parent = path.dirname(directory);
    return parent === directory ? undefined : freeBytesAt(parent);
  }
}

/** Throws when a snapshot of `home` might fill the disk `root` is on. A disk that does not say what is free is let through. */
export function assertRoomForSnapshot(home: string, root: string, freeBytes: (directory: string) => number | undefined = freeBytesAt): void {
  const free = freeBytes(root);
  const needed = mostNeeded(home) + SPARE_BYTES;
  if (free === undefined || free >= needed) return;
  throw new Error(`it may need up to ${gigabytes(needed)} free on the disk that holds ${root}, and ${gigabytes(free)} is free`);
}
