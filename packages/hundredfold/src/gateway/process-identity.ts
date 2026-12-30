import { execFileSync } from "node:child_process";
import fs from "node:fs";

/**
 * A pid is only a number: after a reboot, or once it wraps, another process or thread has it. This is
 * what tells the process that was recorded from the one that holds its number now. Linux: the boot and
 * the start time within it, neither of which a wrong clock changes. macOS: the start time.
 *
 * Undefined when it cannot be read, which on Windows is always: asking there takes a PowerShell run,
 * too slow for the moment a terminal is recorded.
 */
export function readProcessIdentity(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (platform === "win32") return undefined;
  try {
    return platform === "linux" ? identityFromProc(pid) : identityFromPs(pid, env);
  } catch {
    return undefined;
  }
}

function identityFromProc(pid: number): string {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf-8");
  // The command name is in parentheses and may hold spaces; the start time is the 20th field after it.
  const startTicks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  const bootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();
  return `${bootId}:${startTicks}`;
}

function identityFromPs(pid: number, env: NodeJS.ProcessEnv): string | undefined {
  const started = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 1_000,
    // The same text whatever the locale and time zone of the process that asks.
    env: { ...env, LC_ALL: "C", TZ: "UTC0" },
  }).trim();
  return started || undefined;
}

/**
 * Whether signalling `pid` would signal this process. Linux delivers a signal sent to any of a
 * process's thread ids to the whole process.
 */
export function isOwnPidOrThread(pid: number): boolean {
  return pid === process.pid || fs.existsSync(`/proc/self/task/${pid}`);
}
