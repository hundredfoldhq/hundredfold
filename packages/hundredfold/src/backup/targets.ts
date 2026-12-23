import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadInstances, type DirectoryOptions } from "../instances/directory.js";
import { NAMES } from "../shared/codename.js";
import { isDefaultHome, resolveHomeIdentity } from "../shared/home.js";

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
  always?: readonly string[];
}

/**
 * The snapshot directory of a home no instance names. It follows from the home
 * alone, never from how the run was started, or one home's snapshot would replace
 * another's: the default keeps the default name, and any other adds a mark of its path.
 */
function unregisteredName(home: string, registered: ReadonlySet<string>): string {
  const standard = isDefaultHome(home);
  if (standard && !registered.has(NAMES.codename)) return NAMES.codename;
  const base = standard ? NAMES.codename : path.basename(home).replace(/^\.+/, "") || NAMES.codename;
  return `${base}-${crypto.createHash("sha256").update(resolveHomeIdentity(home)).digest("hex").slice(0, 8)}`;
}

export function resolveBackupTargets(options: TargetOptions = {}): BackupTarget[] {
  const instances = loadInstances(options);
  // Also the ones whose home is not there right now, an unmounted disk say: their snapshots are still under their name.
  const names = new Set(instances.map((instance) => instance.name));
  const targets = instances
    .filter((instance) => isInstanceHome(instance.home))
    .map((instance) => ({ name: instance.name, home: instance.home }));
  const saved = new Set(targets.map((target) => resolveHomeIdentity(target.home)));
  for (const home of options.always ?? []) {
    if (!isInstanceHome(home) || saved.has(resolveHomeIdentity(home))) continue;
    saved.add(resolveHomeIdentity(home));
    targets.push({ name: unregisteredName(home, names), home });
  }
  return targets;
}
