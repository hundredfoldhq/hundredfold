import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NAMES } from "../../shared/codename.js";

/**
 * The folder a held session runs in: empty, of its own, outside the instance home and the work folder, so that nothing
 * of the company's is loaded from it or from above it. The path is returned by its realpath, as the engine sees its cwd.
 */

function root(): string {
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
  return path.join(os.tmpdir(), `${NAMES.codename}-held-${uid}`);
}

function safe(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_.-]/g, "_");
}

/** Where a held session's folder is, whether or not it has been made. */
export function heldFolderPath(sessionId: string): string {
  const dir = path.join(root(), safe(sessionId));
  try {
    return path.join(fs.realpathSync(root()), safe(sessionId));
  } catch {
    return dir;
  }
}

/** Takes a session's folders away, once the session is deleted. */
export function removeHeldFolders(sessionId: string): void {
  for (const dir of [heldFolderPath(sessionId), `${heldFolderPath(sessionId)}.opencode`]) fs.rmSync(dir, { recursive: true, force: true });
}

/** Makes the folder (empty, private) and returns it. */
export function ensureHeldFolder(sessionId: string): string {
  fs.mkdirSync(root(), { recursive: true, mode: 0o700 });
  const dir = path.join(fs.realpathSync(root()), safe(sessionId));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** An empty home, configuration and state folder of its own for a held opencode server, beside the session's folder. */
export function ensureHeldOpencodeDirs(sessionId: string): { home: string; config: string; state: string } {
  fs.mkdirSync(root(), { recursive: true, mode: 0o700 });
  const base = path.join(fs.realpathSync(root()), `${safe(sessionId)}.opencode`);
  const dirs = { home: path.join(base, "home"), config: path.join(base, "config"), state: path.join(base, "state") };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dirs;
}
