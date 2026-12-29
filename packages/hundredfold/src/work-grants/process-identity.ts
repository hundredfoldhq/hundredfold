/**
 * Who a process is: its pid and when it started, so that a pid handed to another process is not
 * mistaken for it. Written `<pid>:<start time>` in the environment.
 *
 * The start time is opaque and only ever compared for equality, but the session prelude writes it
 * from `sh`, so its form is fixed:
 * - Linux: field 22 of `/proc/<pid>/stat` (clock ticks since boot).
 * - macOS: `TZ=UTC0 LC_ALL=C ps -o lstart= -p <pid>`, without surrounding spaces.
 * - Windows: not read; `0` for any process that exists.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";

export interface ProcessRef {
  pid: number;
  start: string;
}

function linuxStart(pid: number): string | null {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf-8");
  // The command name, field 2, may hold spaces and parentheses: count from the last ")".
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const state = fields[0];
  // A zombie has ended, whether or not its parent has collected it.
  return state === "Z" || state === "X" ? null : (fields[19] ?? null);
}

function psStart(pid: number, env: NodeJS.ProcessEnv = process.env): string | null {
  const line = execFileSync("ps", ["-o", "stat=,lstart=", "-p", String(pid)], {
    encoding: "utf-8",
    env: { ...env, TZ: "UTC0", LC_ALL: "C" },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5_000,
  }).trim();
  const space = line.indexOf(" ");
  if (space < 0 || line.startsWith("Z")) return null;
  return line.slice(space).trim();
}

function existsStart(pid: number): string | null {
  try {
    process.kill(pid, 0);
    return "0";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM" ? "0" : null;
  }
}

/**
 * When `pid` started, or null when there is no such process. Throws when that cannot be told, as with no
 * file descriptor left: a process is never reported gone because it could not be read.
 */
export function processStartTime(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === "win32") return existsStart(pid);
  try {
    return process.platform === "linux" ? linuxStart(pid) : psStart(pid);
  } catch (error) {
    if (saysNoProcess(error)) return null;
    throw error;
  }
}

/** `/proc` has no such entry, or `ps` found nothing and exited 1. */
function saysNoProcess(error: unknown): boolean {
  const { code, status } = error as { code?: string; status?: number };
  return code === "ENOENT" ? process.platform === "linux" : code === "ESRCH" || status === 1;
}

/** True also when it cannot be told: what a live process holds is never given away. */
export function isProcessAlive(ref: ProcessRef): boolean {
  try {
    return processStartTime(ref.pid) === ref.start;
  } catch {
    return true;
  }
}

export function formatProcessRef(ref: ProcessRef): string {
  return `${ref.pid}:${ref.start}`;
}

export function parseProcessRef(text: string | undefined): ProcessRef | null {
  const found = /^([1-9][0-9]*):(.+)$/.exec(text ?? "");
  return found ? { pid: Number(found[1]), start: found[2] } : null;
}
