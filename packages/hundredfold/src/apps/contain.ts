import fs from "node:fs/promises";
import path from "node:path";

/** Is `target` inside `root`? Separator-aware: a string-prefix test accepts a sibling folder whose name merely extends
 *  the root's (`apps/safe-extra` passes a prefix test against `apps/safe`). */
export function isContainedIn(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== ""
    && relative !== ".."
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

/** Resolve both paths before testing containment, so a symlink cannot turn a lexically contained file into one that
 *  reaches outside the app. Null when either is missing or the target escapes. */
export async function resolveContainedPath(root: string, target: string): Promise<string | null> {
  try {
    const [resolvedRoot, resolvedTarget] = await Promise.all([fs.realpath(root), fs.realpath(target)]);
    return isContainedIn(resolvedRoot, resolvedTarget) ? resolvedTarget : null;
  } catch {
    return null;
  }
}
