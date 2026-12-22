import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveInstancesRegistryPath } from "../instances/directory.js";
import { logger } from "../shared/logger.js";

/**
 * How the gateway of one home was last launched on this computer, so that a program with no shell
 * environment (the desktop app) can launch it again: which Node ran it, which CLI entry point, and the PATH
 * it was given.
 *
 * Kept beside the instances registry, one file per home, and never in the home. A home can be shared with a
 * container, and whoever can write there must not be able to choose what the desktop app runs. The desktop
 * shell reads it (packages/shell/src-tauri/src/local_gateway).
 */
export interface LaunchRecord {
  version: 1;
  home: string;
  node: string;
  nodeVersion: string;
  entry: string;
  path: string;
  /** The `mark` this launch left in the home. */
  homeMark: string;
  recordedAt: string;
}

/**
 * What a launch leaves in the home, as `launch.json`: a random mark that every launch replaces, wherever it
 * runs. While it equals the record's `homeMark`, the last launch was the recorded one. A gateway in a
 * container replaces the mark and cannot write the record, so its home no longer matches, and taking the file
 * away does not make it match again. The field is not called `homeMark`: a link from the home to the record
 * must not pass for a mark.
 */
export interface HomeMark {
  version: 1;
  mark: string;
  /** The gateway process, which nothing else names until it is nearly up when it runs in a terminal. */
  pid: number;
  /** Written inside a container. Only decides how the desktop app words its refusal. */
  container: boolean;
}

export function launchRecordPath(home: string, registryPath = resolveInstancesRegistryPath()): string {
  const id = crypto.createHash("sha256").update(home).digest("hex").slice(0, 16);
  return path.join(path.dirname(registryPath), "launches", `${id}.json`);
}

/** The built CLI entry point beside this module, or null when running from source. */
export function resolveCliEntry(moduleUrl: string = import.meta.url): string | null {
  const entry = path.resolve(path.dirname(fileURLToPath(moduleUrl)), "..", "..", "bin", "hundredfold.js");
  return fs.existsSync(entry) ? entry : null;
}

export interface RecordLaunchOptions {
  home: string;
  entry?: string | null;
  registryPath?: string;
}

/**
 * Best effort: a gateway that cannot write the record still starts. Call it before the gateway runs anything
 * for a session: until the mark is replaced, the home still holds the previous launch's.
 */
export function recordLaunch(
  { home, entry = resolveCliEntry(), registryPath }: RecordLaunchOptions,
  env: NodeJS.ProcessEnv = process.env,
): void {
  try {
    const mark: HomeMark = {
      version: 1,
      mark: crypto.randomUUID(),
      pid: process.pid,
      container: env.HUNDREDFOLD_CONTAINER === "1",
    };
    // The mark first, and always: a launch that leaves no record leaves a home that matches none.
    write(path.join(home, "launch.json"), mark);
    if (!entry) return;
    const record: LaunchRecord = {
      version: 1,
      home,
      node: process.execPath,
      nodeVersion: process.versions.node,
      entry,
      path: env.PATH ?? env.Path ?? "",
      homeMark: mark.mark,
      recordedAt: new Date().toISOString(),
    };
    write(launchRecordPath(home, registryPath), record);
  } catch (err) {
    logger.warn(`Could not record how this gateway was launched: ${err instanceof Error ? err.message : err}`);
  }
}

function write(file: string, content: LaunchRecord | HomeMark): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, JSON.stringify(content, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
}

/** How long after its mark a launch may still be starting. Later than this the port says whether it runs. */
const STARTING_MS = 2 * 60_000;

/**
 * Whether another process launched the gateway of `home` moments ago and is still there. Limited to a recent
 * mark, so a process id reused since cannot stand in the way of a start.
 */
export function launchUnderway(home: string, now = Date.now()): boolean {
  const file = path.join(home, "launch.json");
  try {
    if (now - fs.statSync(file).mtimeMs > STARTING_MS) return false;
    const { pid } = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<HomeMark>;
    return Number.isSafeInteger(pid) && pid! > 0 && pid !== process.pid && isAlive(pid!);
  } catch {
    return false;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
