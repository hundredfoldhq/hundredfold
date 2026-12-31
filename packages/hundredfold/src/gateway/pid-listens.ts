import { execFileSync } from "node:child_process";
import { parseNetstatListeners, readNetstatTable } from "./netstat.js";
import { procPidListensOn } from "./proc-port-owner.js";

// The home rename loads this before the home is settled: nothing here may load shared/paths.

function lsofPidListensOn(pid: number, port: number): boolean | undefined {
  const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
  try {
    const args = ["-nP", "-a", "-p", String(pid), `-iTCP:${port}`, "-sTCP:LISTEN", "-t"];
    return execFileSync(lsof, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim() !== "";
  } catch (error) {
    // 1 is "nothing found", which is also what it says of a process it may not look into.
    return (error as { status?: number | null }).status === 1 && maySignal(pid) ? false : undefined;
  }
}

function maySignal(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether `pid` listens on `port`, or undefined where the system does not say. */
export function pidListensOn(pid: number, port: number): boolean | undefined {
  try {
    if (process.platform === "win32") return parseNetstatListeners(readNetstatTable(), port)?.some((listener) => listener.pid === pid);
    return process.platform === "linux" ? procPidListensOn(pid, port) : lsofPidListensOn(pid, port);
  } catch {
    return undefined;
  }
}
