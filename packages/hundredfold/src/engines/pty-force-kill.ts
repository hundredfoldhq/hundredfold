import { execFile } from "node:child_process";
import { logger } from "../shared/logger.js";
import type { PtyHandle } from "./pty-lifecycle.js";

const PS_TIMEOUT_MS = 5_000;

/** pid and ppid of every process, or nothing where `ps` cannot say. */
function processTable(): Promise<Array<{ pid: number; ppid: number }>> {
  return new Promise((resolve) => {
    execFile("ps", ["-A", "-o", "pid=,ppid="], { timeout: PS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      resolve(stdout.split("\n").flatMap((line) => {
        const [pid, ppid] = line.trim().split(/\s+/).map(Number);
        return pid && ppid !== undefined ? [{ pid, ppid }] : [];
      }));
    });
  });
}

/** Everything below `root`, provided `root` is this process's own child: a pid that is not may have been recycled, and
 *  what is below it is then somebody else's. */
export function descendantsOfOwnChild(root: number, table: ReadonlyArray<{ pid: number; ppid: number }>, self = process.pid): number[] {
  if (!table.some((row) => row.pid === root && row.ppid === self)) return [];
  const found = [root];
  for (const parent of found) for (const row of table) if (row.ppid === parent && !found.includes(row.pid)) found.push(row.pid);
  return found.slice(1);
}

/**
 * SIGKILL a process that ignored its SIGTERM, and what it started. Claude Code runs each background command in a
 * session of its own and ends them as it exits; killed outright it cannot, and they would run on with nothing tracking
 * them. The table is read first, while they still name it as their parent.
 */
export async function forceKillTree(handle: PtyHandle): Promise<void> {
  const descendants = process.platform === "win32" ? [] : descendantsOfOwnChild(handle.pid, await processTable());
  // It exited while the table was read, so it ended its own.
  if (handle.killed) return;
  handle.kill("SIGKILL");
  for (const pid of descendants) {
    try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  }
  if (descendants.length > 0) logger.warn(`PTY process ${handle.pid} ignored SIGTERM; killed it and ${descendants.length} process(es) it had started`);
}
