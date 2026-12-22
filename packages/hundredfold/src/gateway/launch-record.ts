import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveInstancesRegistryPath } from "../instances/directory.js";
import { logger } from "../shared/logger.js";

/**
 * How the gateway of one home was last launched, so that a program with no shell environment (the desktop
 * app) can launch it again: which Node ran it, which CLI entry point, and the PATH it was given.
 *
 * Kept beside the instances registry, one file per home, so a reader finds homes it could not guess (a
 * custom HUNDREDFOLD_HOME), and again in the home, which is all a gateway in a container shares with its
 * host. The desktop shell reads both (packages/shell/src-tauri/src/local_gateway).
 */
export interface LaunchRecord {
  version: 1;
  home: string;
  node: string;
  nodeVersion: string;
  entry: string;
  path: string;
  /** Written inside a container, whose paths mean nothing to the host that mounts the home. */
  container: boolean;
  recordedAt: string;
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

/** Best effort: a gateway that cannot write the record still starts. */
export function recordLaunch(
  { home, entry = resolveCliEntry(), registryPath }: RecordLaunchOptions,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!entry) return;
  try {
    const record: LaunchRecord = {
      version: 1,
      home,
      node: process.execPath,
      nodeVersion: process.versions.node,
      entry,
      path: env.PATH ?? env.Path ?? "",
      container: env.HUNDREDFOLD_CONTAINER === "1",
      recordedAt: new Date().toISOString(),
    };
    write(path.join(home, "launch.json"), record);
    write(launchRecordPath(home, registryPath), record);
  } catch (err) {
    logger.warn(`Could not record how this gateway was launched: ${err instanceof Error ? err.message : err}`);
  }
}

function write(file: string, record: LaunchRecord): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}
