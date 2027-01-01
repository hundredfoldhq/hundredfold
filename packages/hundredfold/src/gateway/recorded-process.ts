import fs from "node:fs";
import { processStartTime } from "../work-grants/process-identity.js";
import type { GatewayInfo } from "./gateway-info.js";

// shared/paths.ts loads this through instances/current-port.ts: nothing here may load child_process.

/**
 * What gateway.json keeps beside a pid, to tell the process recorded from whatever holds the
 * number later: its start time, and on Linux the boot that time is counted from.
 *
 * Undefined when it cannot be read, which on Windows is always: `processStartTime` reads none
 * there, only whether the pid exists.
 */
export function readProcessIdentity(pid: number): string | undefined {
  try {
    return identityNow(pid);
  } catch {
    return undefined;
  }
}

/** `readProcessIdentity`, but throwing when a live process cannot be read: undefined is then only a process that has ended. */
function identityNow(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  const start = processStartTime(pid);
  if (start === null) return undefined;
  if (process.platform !== "linux") return start;
  return `${fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim()}:${start}`;
}

/**
 * Whether signalling `pid` would signal this process. Linux delivers a signal sent to any of a
 * process's thread ids to the whole process.
 */
export function isOwnPidOrThread(pid: number): boolean {
  return pid === process.pid || fs.existsSync(`/proc/self/task/${pid}`);
}

/** Whether the process that holds `pid` now is the one `info` recorded under it. */
export function isRecordedProcess(info: Partial<GatewayInfo> | null | undefined, pid: number): boolean {
  const recorded = info?.identities?.[pid];
  return recorded !== undefined && readProcessIdentity(pid) === recorded;
}

function isPid(pid: unknown): pid is number {
  return Number.isSafeInteger(pid) && (pid as number) > 0;
}

/** Another user's process (EPERM) has a reused pid, unless the caller asks about any process at all. */
function isLive(pid: number, { anyUser = false } = {}): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return anyUser && (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether `pid` is held by the process with identity `recorded`, answering `ifUnreadable` for a live one that cannot be read. */
function hasIdentity(pid: number, recorded: string, ifUnreadable: boolean): boolean {
  try {
    return identityNow(pid) === recorded;
  } catch {
    return ifUnreadable && isLive(pid, { anyUser: true });
  }
}

/**
 * Whether `pid`, as a home's gateway.json or PID file names it, is that home's gateway and running.
 * Both files outlive a crash, and after a reboot the number belongs to whatever started since.
 *
 * With no identity to compare, any live process of this user's is taken for it: a record from an
 * older build or from Windows holds none, and a PID file may name a gateway that has not written
 * its record yet.
 *
 * `ifUnreadable` answers for a live process whose identity cannot be read just now (no file
 * descriptor left, no answer from ps), and counts another user's process as live. A caller about to
 * change the gateway's files passes true.
 */
export function isRecordedGatewayRunning(
  info: Partial<GatewayInfo> | null | undefined,
  pid: unknown,
  { ifUnreadable = false } = {},
): boolean {
  if (!isPid(pid)) return false;
  const identities = info?.identities ?? {};
  if (identities[pid] !== undefined) return hasIdentity(pid, identities[pid], ifUnreadable);
  // The record keeps identities and has none for its own pid: its holder is not shown to be it.
  if (info?.pid === pid && Object.keys(identities).length > 0) return false;
  return isLive(pid, { anyUser: ifUnreadable });
}
