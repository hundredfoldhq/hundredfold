import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NAMES } from "./codename.js";
import { resolveHundredfoldHome } from "./home.js";
import { realpathOrResolved } from "./protected-home-entries.js";

/**
 * Directories that hold sign-in keys or backups, wherever the operator put them: a connector's
 * auth folder, an instance's snapshots. Each carries its own mark, so the file-read policy knows it
 * in any process and on any host that reaches it, without reading what named it.
 */

export const CREDENTIAL_DIR_MARKER = `.${NAMES.codename}-credential-dir`;

/** Keep everything in `dir` out of file reads. Appending nothing creates the mark and leaves one already there.
 *  Returns whether there was none before. */
export function markCredentialDir(dir: string): boolean {
  const marker = path.join(dir, CREDENTIAL_DIR_MARKER);
  const added = !fs.existsSync(marker);
  fs.writeFileSync(marker, "", { flag: "a" });
  return added;
}

export function isInCredentialDir(resolved: string): boolean {
  for (let dir = path.resolve(resolved); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, CREDENTIAL_DIR_MARKER))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

/** Whether marking `dir` would take the user's home or this instance's with it, and every read under them. */
export function holdsAHome(dir: string): boolean {
  const marked = realpathOrResolved(dir);
  return [os.homedir(), resolveHundredfoldHome()].some((home) => {
    const below = path.relative(marked, realpathOrResolved(home));
    return below !== ".." && !below.startsWith(`..${path.sep}`) && !path.isAbsolute(below);
  });
}
