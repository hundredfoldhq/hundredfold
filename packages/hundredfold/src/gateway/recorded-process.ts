import fs from "node:fs";
import { processStartTime } from "../work-grants/process-identity.js";

/**
 * What gateway.json keeps beside a pid, to tell the process recorded from whatever holds the
 * number later: its start time, and on Linux the boot that time is counted from.
 *
 * Undefined when it cannot be read, which on Windows is always: `processStartTime` reads none
 * there, only whether the pid exists.
 */
export function readProcessIdentity(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  try {
    const start = processStartTime(pid);
    if (start === null) return undefined;
    if (process.platform !== "linux") return start;
    return `${fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim()}:${start}`;
  } catch {
    return undefined;
  }
}

/**
 * Whether signalling `pid` would signal this process. Linux delivers a signal sent to any of a
 * process's thread ids to the whole process.
 */
export function isOwnPidOrThread(pid: number): boolean {
  return pid === process.pid || fs.existsSync(`/proc/self/task/${pid}`);
}
