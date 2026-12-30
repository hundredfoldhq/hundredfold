import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Writes for files under `secrets/` that must survive a power cut. The bytes go to
 * a temporary file beside the target and are flushed before the target's name
 * points at them, and the directory is flushed after, so the target is absent, as
 * it was, or whole. Every file written here is readable by the gateway's user alone.
 */

/** Sync a file or a directory where the platform can: Windows cannot open a directory to sync it. */
export function fsyncBestEffort(target: string): void {
  try {
    const fd = fs.openSync(target, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Durability belt only: what it follows has already succeeded.
  }
}

/** Write and flush a temporary file beside `file`, hand it to `place`, and leave nothing behind. */
function withFlushedCopy<T>(file: string, content: string | Buffer, place: (temporary: string) => T): T {
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const handle = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(handle, content);
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    const placed = place(temporary);
    fsyncBestEffort(path.dirname(file));
    return placed;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** Put `content` at `file`, over whatever is there. */
export function replacePrivateFile(file: string, content: string | Buffer): void {
  withFlushedCopy(file, content, (temporary) => fs.renameSync(temporary, file));
}

/** Put `content` at `file` only if nothing is there. False when something already is. */
export function createPrivateFile(file: string, content: string | Buffer): boolean {
  return withFlushedCopy(file, content, (temporary) => {
    try {
      // A link, unlike a rename, refuses to replace.
      fs.linkSync(temporary, file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      // A filesystem without hard links: look first, then rename.
      if (fs.existsSync(file)) return false;
      fs.renameSync(temporary, file);
    }
    return true;
  });
}
