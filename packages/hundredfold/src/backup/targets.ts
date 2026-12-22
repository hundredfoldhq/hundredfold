import fs from "node:fs";
import path from "node:path";
import { loadInstances, type DirectoryOptions } from "../instances/directory.js";
import { resolveHomeIdentity } from "../shared/home.js";

/** One instance home the backup run will snapshot. */
export interface BackupTarget {
  name: string;
  home: string;
}

/**
 * `kind` does not discriminate sandboxes — every entry normalizes to
 * "workspace" — so selection is the literal rule: registered, the directory is
 * still there, and it holds a config.yaml. The last check is what separates a
 * home from a directory that merely survived the instance being removed.
 */
function isInstanceHome(home: string): boolean {
  try {
    return fs.statSync(path.join(home, "config.yaml")).isFile();
  } catch {
    return false;
  }
}

export interface TargetOptions extends DirectoryOptions {
  /**
   * Homes to save whether or not they are registered: the one the command is pointed at and the default
   * instance's. The list is only written by `hundredfold list`, so a new machine's is empty.
   */
  always?: readonly BackupTarget[];
}

export function resolveBackupTargets(options: TargetOptions = {}): BackupTarget[] {
  const targets = loadInstances(options)
    .filter((instance) => isInstanceHome(instance.home))
    .map((instance) => ({ name: instance.name, home: instance.home }));
  const saved = new Set(targets.map((target) => resolveHomeIdentity(target.home)));
  for (const { name, home } of options.always ?? []) {
    if (!isInstanceHome(home) || saved.has(resolveHomeIdentity(home))) continue;
    saved.add(resolveHomeIdentity(home));
    // Two homes must not share a snapshot directory, where the second would replace the first.
    const taken = targets.some((target) => target.name === name);
    targets.push({ name: taken ? `${name}-unregistered` : name, home });
  }
  return targets;
}
