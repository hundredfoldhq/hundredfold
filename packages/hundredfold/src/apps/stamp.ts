import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isContainedIn } from "./contain.js";

/** What tells the build cache that an app changed. */

const SKIPPED_DIRS = new Set(["node_modules", ".git"]);
const MAX_STAMPED_FILES = 20_000;

async function stampEntries(dir: string, current: string, out: string[]): Promise<void> {
  const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length > MAX_STAMPED_FILES) return;
    const full = path.join(current, entry.name);
    const stat = await fs.stat(full).catch(() => null);
    if (!stat) continue;
    out.push(`${path.relative(dir, full)}:${stat.mtimeMs}:${stat.size}`);
    if (stat.isDirectory() && !SKIPPED_DIRS.has(entry.name)) await stampEntries(dir, full, out);
  }
}

/**
 * A stamp over every file of the app. Coarser than the files a build read, on purpose: a file added later can change
 * what an import resolves to, and no list of the files the last build touched would notice it.
 */
export async function folderStamp(dir: string): Promise<string> {
  const lines: string[] = [];
  await stampEntries(dir, dir, lines);
  return createHash("sha1").update(lines.join("\n")).digest("hex");
}

/** Whether `folderStamp` covers a path, so a change to it is noticed without listing it. */
export function isStamped(dir: string, absolute: string): boolean {
  if (absolute === dir) return true;
  return isContainedIn(dir, absolute) && !path.relative(dir, absolute).split(path.sep).some((part) => SKIPPED_DIRS.has(part));
}

async function pathStamp(file: string): Promise<string> {
  return fs.stat(file).then((stat) => `${file}:${stat.mtimeMs}:${stat.size}`, () => `${file}:gone`);
}

/** A stamp over paths the folder stamp does not cover. A folder's own time changes when a file is added to it, and a path
 *  that does not exist yet stamps as gone, so a file that appears later is noticed too. */
export async function pathsStamp(files: string[]): Promise<string> {
  return (await Promise.all(files.map(pathStamp))).join("\n");
}

/** The paths a build read outside the folder stamp, each with its stamp from before the first read. */
export type Reads = Map<string, Promise<string>>;

export async function noteRead(reads: Reads, file: string): Promise<void> {
  let stamp = reads.get(file);
  if (!stamp) {
    stamp = pathStamp(file);
    reads.set(file, stamp);
  }
  await stamp;
}

/** What `pathsStamp` would have said of the same paths, sorted, when each was first read. */
export async function recordedStamp(reads: Reads): Promise<string> {
  return (await Promise.all([...reads.keys()].sort().map((file) => reads.get(file)!))).join("\n");
}
