/** The systemd user manager and the cgroup files under it (contracts/host.md, "Units"). */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CGROUP_ROOT = "/sys/fs/cgroup";

/** A session given an environment of its own may lack the variable `systemctl --user` finds the manager by. */
export function systemdEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (env.XDG_RUNTIME_DIR || !process.getuid) return env;
  return { ...env, XDG_RUNTIME_DIR: `/run/user/${process.getuid()}` };
}

export function systemctl(args: string[], env: NodeJS.ProcessEnv): string {
  return execFileSync("systemctl", ["--user", ...args], {
    encoding: "utf-8",
    env: systemdEnv(env),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
  }).trim();
}

/** The folder of the user manager's own cgroup. Throws where there is no user manager. */
export function userCgroupRoot(env: NodeJS.ProcessEnv): string {
  const group = systemctl(["show", "-p", "ControlGroup", "--value", "--", "-.slice"], env);
  if (!group.startsWith("/")) throw new Error("the systemd user manager names no control group");
  return path.join(CGROUP_ROOT, group);
}

/** Where a slice's cgroup is: each dash in its name is a level. */
export function slicePath(root: string, slice: string): string {
  const parts = slice.replace(/\.slice$/, "").split("-");
  return path.join(root, ...parts.map((_part, index) => `${parts.slice(0, index + 1).join("-")}.slice`));
}

/** The cgroup folder a process is in, or null off Linux. */
export function cgroupOf(pid: number | "self"): string | null {
  try {
    const line = fs.readFileSync(`/proc/${pid}/cgroup`, "utf-8").split("\n").find((entry) => entry.startsWith("0::"));
    return line ? path.join(CGROUP_ROOT, line.slice(3)) : null;
  } catch {
    return null;
  }
}

function readCgroupFile(dir: string, name: string): string | null {
  try {
    return fs.readFileSync(path.join(dir, name), "utf-8");
  } catch {
    return null;
  }
}

/** The CPU limit in force on a cgroup, in CPUs; null when it has none or cannot be read. */
export function cpuLimit(dir: string): number | null {
  const [quota, period] = (readCgroupFile(dir, "cpu.max") ?? "max").trim().split(" ");
  return quota === "max" ? null : Number(quota) / Number(period);
}

/** CPU time a cgroup and everything in it has used, in microseconds; null when there is no such cgroup. */
export function cpuUsageUs(dir: string): number | null {
  const found = /^usage_usec (\d+)$/m.exec(readCgroupFile(dir, "cpu.stat") ?? "");
  return found ? Number(found[1]) : null;
}

/** Whether a cgroup has processes in it: not when it is not there, and yes when that cannot be read. */
export function isPopulated(dir: string): boolean {
  try {
    return /^populated 1$/m.test(fs.readFileSync(path.join(dir, "cgroup.events"), "utf-8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export function processesIn(dir: string): number[] {
  return (readCgroupFile(dir, "cgroup.procs") ?? "").split("\n").filter(Boolean).map(Number);
}

/** The scopes of a slice that have processes in them. */
export function populatedScopes(sliceDir: string): Set<string> {
  try {
    return new Set(fs.readdirSync(sliceDir).filter((name) => name.endsWith(".scope") && isPopulated(path.join(sliceDir, name))));
  } catch {
    return new Set();
  }
}

/** Sets a unit's CPU limit until the host restarts; null lifts it. Works on a slice with nothing in it. */
export function setCpuLimit(unit: string, cpus: number | null, env: NodeJS.ProcessEnv): void {
  systemctl(["set-property", "--runtime", unit, `CPUQuota=${cpus === null ? "" : `${cpus * 100}%`}`], env);
}

/** Asks systemd to stop a unit, without waiting for it. A unit already gone is no failure. */
export function stopUnit(unit: string, env: NodeJS.ProcessEnv): void {
  try {
    systemctl(["stop", "--no-block", unit], env);
  } catch {
    // Already gone.
  }
}
