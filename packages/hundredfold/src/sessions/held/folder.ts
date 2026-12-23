import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NAMES } from "../../shared/codename.js";
import { logger } from "../../shared/logger.js";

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

/**
 * Why `dir` may not hold held sessions' folders, or undefined when it may. It sits in the shared temporary folder at a name
 * anyone can predict, so a folder another user made there first (or a link to one) would let them place files a held
 * session reads as its own. It must be a real folder, ours, and closed to everyone else; Windows has no owner or mode to read.
 */
function rootProblem(dir: string): string | undefined {
  const info = fs.lstatSync(dir);
  if (!info.isDirectory()) return "it is not a plain folder";
  if (typeof process.getuid !== "function") return undefined;
  if (info.uid !== process.getuid()) return "it belongs to another user";
  if ((info.mode & 0o077) !== 0) return "it is open to other users (its mode must be 0700)";
  return undefined;
}

/** Makes the folder every held session's folders live under, or refuses it, and returns it by its realpath. */
function ensureRoot(): string {
  const dir = root();
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  const problem = rootProblem(dir);
  if (problem) {
    // The path goes to the log only: the error is shown in the chat, which is a member's.
    logger.warn(`Held sessions' folder ${dir} refused: ${problem}`);
    throw new Error(`held sessions cannot use their folder: ${problem}`);
  }
  return fs.realpathSync(dir);
}

/** Whether the root is there and ours, without making it. */
function rootUsable(): boolean {
  const dir = root();
  let problem: string | undefined;
  try {
    problem = rootProblem(dir);
  } catch {
    return false;
  }
  if (problem) logger.warn(`Held sessions' folder ${dir} refused, so nothing under it is removed: ${problem}`);
  return problem === undefined;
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
  // Deleting any session comes through here: what is under a root that is refused is not the gateway's to delete.
  if (!rootUsable()) return;
  for (const dir of [heldFolderPath(sessionId), `${heldFolderPath(sessionId)}.opencode`]) fs.rmSync(dir, { recursive: true, force: true });
}

/** Makes the folder (empty, private) and returns it. */
export function ensureHeldFolder(sessionId: string): string {
  const dir = path.join(ensureRoot(), safe(sessionId));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** An empty home, configuration and state folder of its own for a held opencode server, beside the session's folder. */
export function ensureHeldOpencodeDirs(sessionId: string): { home: string; config: string; state: string } {
  const base = path.join(ensureRoot(), `${safe(sessionId)}.opencode`);
  const dirs = { home: path.join(base, "home"), config: path.join(base, "config"), state: path.join(base, "state") };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dirs;
}
