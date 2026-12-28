import fs from "node:fs";
import path from "node:path";
import { NAMES } from "./codename.js";

/**
 * Directories a connector keeps sign-in keys in, wherever the operator put them. The directory
 * carries its own mark, so the file-read policy knows it in any process and on any host that
 * reaches it, without reading the config that named it.
 */

export const CREDENTIAL_DIR_MARKER = `.${NAMES.codename}-credential-dir`;

/** Keep everything in `dir` out of file reads. Appending nothing creates the mark and leaves one already there. */
export function markCredentialDir(dir: string): void {
  fs.writeFileSync(path.join(dir, CREDENTIAL_DIR_MARKER), "", { flag: "a" });
}

export function isInCredentialDir(resolved: string): boolean {
  for (let dir = path.resolve(resolved); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, CREDENTIAL_DIR_MARKER))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}
