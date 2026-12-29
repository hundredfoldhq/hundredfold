/** Real user units for the enforced backend's tests, all under a test's own prefix, and their removal. */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { processStartTime } from "../process-identity.js";
import { slicePath, userCgroupRoot } from "../systemd.js";
import { grantUnitNames } from "../types.js";
import type { TestHost } from "./grant-helpers.js";

const systemctl = (args: string[]) => execFileSync("systemctl", ["--user", ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });

/** Why the tests that need real units are skipped here, or null when they run. */
export function whyNoSystemd(): string | null {
  if (process.platform !== "linux") return "not Linux";
  const probe = `hfwgprobe${process.pid}x${Math.random().toString(36).slice(2, 7)}`;
  try {
    const found = execFileSync("systemd-run", [
      "--user", "--scope", "--quiet", "--collect", `--slice=${probe}.slice`, `--unit=${probe}.scope`, "-p", "CPUQuota=100%",
      "--", "sh", "-c", 'cat "/sys/fs/cgroup$(sed -n "s/^0:://p" /proc/self/cgroup)/cpu.max"',
    ], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });
    return found.startsWith("100000 ") ? null : "a user scope's CPU limit does not hold";
  } catch {
    return "no systemd user manager that can start a limited scope";
  } finally {
    try {
      systemctl(["stop", `${probe}.slice`]);
    } catch {
      // Never started.
    }
  }
}

export const sliceDir = (prefix: string, which: "grantsSlice" | "sessionsSlice"): string =>
  slicePath(userCgroupRoot(process.env), grantUnitNames(prefix)[which]);

export const scopeDir = (prefix: string, grantId: string): string =>
  path.join(sliceDir(prefix, "grantsSlice"), grantUnitNames(prefix).grantScope(grantId));

export const pidsIn = (dir: string): number[] => {
  try {
    return fs.readFileSync(path.join(dir, "cgroup.procs"), "utf-8").split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
};

export function commandLine(pid: number): string {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8").replaceAll("\0", " ");
  } catch {
    return "";
  }
}

/** A process to stand for a session's engine, and the value that names it. */
export function engine(): { env: NodeJS.ProcessEnv; kill(): void } {
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  const pid = child.pid as number;
  return { env: { HUNDREDFOLD_ENGINE_PID: `${pid}:${processStartTime(pid)}` }, kill: () => void child.kill("SIGKILL") };
}

/** The words that start what follows inside a session scope of this test's gateway. */
export function inSession(host: TestHost, gateway = host.gateway): { unit: string; before: string[] } {
  const names = grantUnitNames(host.unitPrefix);
  const unit = names.sessionScope(gateway, "sess0001", Math.random().toString(36).slice(2, 8));
  return {
    unit,
    before: ["systemd-run", "--user", "--scope", "--quiet", "--collect", `--slice=${names.sessionsSlice}`, `--unit=${unit}`, "-p", "CPUQuota=100%", "-p", "TimeoutStopSec=4s", "--"],
  };
}

export const stopNamed = (unit: string): void => void systemctl(["stop", unit]);

/** Stops every unit of a test's prefix and takes its settings off the user manager. */
export function removeUnits(prefix: string): void {
  // Listed by `<prefix>*`: with an empty or a real prefix that would be every unit there is, or the live ones.
  if (!/^hfwg[a-z0-9]{4,}$/.test(prefix)) throw new Error(`refusing to remove units for the prefix "${prefix}"`);
  const listed = systemctl(["list-units", "--all", "--plain", "--no-legend", `${prefix}*`]);
  const overrides = `/run/user/${process.getuid?.()}/systemd/user.control`;
  const set = fs.existsSync(overrides) ? fs.readdirSync(overrides).filter((name) => name.startsWith(prefix)).map((name) => name.slice(0, -2)) : [];
  const units = new Set([...listed.split("\n").map((line) => line.trim().split(/\s+/)[0]).filter(Boolean), ...set]);
  // Scopes first, then the slices they are in, the deepest first.
  for (const unit of [...units].sort((a, b) => Number(a.endsWith(".slice")) - Number(b.endsWith(".slice")) || b.length - a.length)) {
    for (const action of [["revert", unit], ["stop", unit]]) {
      try {
        systemctl(action);
      } catch {
        // Nothing to revert, or already gone.
      }
    }
  }
}
