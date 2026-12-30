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

/** Loaded on use: shared/paths.ts reaches this module, and must not load child_process. */
function run(file: string, args: string[], env?: NodeJS.ProcessEnv): string {
  const { execFileSync } = process.getBuiltinModule("node:child_process");
  return execFileSync(file, args, { encoding: "utf-8", env, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 });
}

function ps(columns: string, pid: number, env: NodeJS.ProcessEnv = process.env): string {
  return run("ps", ["-o", columns, "-p", String(pid)], { ...env, TZ: "UTC0", LC_ALL: "C" }).trim();
}

function psStart(pid: number): string | null {
  const line = ps("stat=,lstart=", pid);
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

function parentOf(pid: number): number {
  if (process.platform === "linux") {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf-8");
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  }
  return Number(ps("ppid=", pid));
}

/**
 * Whether this process is in its terminal's foreground group, which a Ctrl-C reaches as a whole. Standard
 * input does not tell: it may be a file or a pipe while the terminal is still there.
 */
export function inForeground(): boolean {
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync("/proc/self/stat", "utf-8");
      const [, , group, , terminal, foreground] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return terminal !== "0" && group === foreground;
    }
    if (process.platform !== "win32") return ps("stat=", process.pid).includes("+");
  } catch {
    // Cannot be read: go by the streams.
  }
  return [process.stdin, process.stdout, process.stderr].some((stream) => stream.isTTY);
}

/** Every process as `[pid, parent]`. None on Windows. */
function processParents(): [number, number][] {
  if (process.platform === "win32") return [];
  if (process.platform !== "linux") {
    const lines = run("ps", ["-A", "-o", "pid=,ppid="]);
    return lines.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number) as [number, number]);
  }
  return fs.readdirSync("/proc").filter((name) => /^[0-9]+$/.test(name)).flatMap((name): [number, number][] => {
    try {
      return [[Number(name), parentOf(Number(name))]];
    } catch {
      // Ended since it was listed.
      return [];
    }
  });
}

/** The processes below `pid`, a parent always before its children. None when they cannot be listed. */
function descendantsOf(pid: number): number[] {
  const found = [pid];
  try {
    const all = processParents();
    for (const next of found) found.push(...all.filter(([, parent]) => parent === next).map(([child]) => child));
  } catch {
    // Only `pid` itself is told.
  }
  return found.slice(1);
}

/**
 * Sends `signal` to `pid` and everything below it, as a Ctrl-C in a terminal would. Parents first: a shell whose
 * command ends before the shell is told goes on to its next one. Looks before and after `pid` is told, since that
 * may end it and leave what it started without a parent; never later, when it may be starting its cleanup.
 */
export function signalTree(pid: number, signal: NodeJS.Signals): void {
  const send = (to: number) => {
    try {
      process.kill(to, signal);
    } catch {
      // Ended since it was listed.
    }
  };
  const before = descendantsOf(pid);
  send(pid);
  new Set([...before, ...descendantsOf(pid)]).forEach(send);
}

/** The processes above `pid`, nearest first. Only the direct parent on Windows. */
export function ancestorsOf(pid: number): ProcessRef[] {
  const found: ProcessRef[] = [];
  try {
    let next = pid === process.pid ? process.ppid : parentOf(pid);
    while (next > 1 && found.length < 64) {
      const start = processStartTime(next);
      if (start === null) break;
      found.push({ pid: next, start });
      if (process.platform === "win32") break;
      next = parentOf(next);
    }
  } catch {
    // A process above ended while we walked: what was read stands.
  }
  return found;
}

export function formatProcessRef(ref: ProcessRef): string {
  return `${ref.pid}:${ref.start}`;
}

export function parseProcessRef(text: string | undefined): ProcessRef | null {
  const found = /^([1-9][0-9]*):(.+)$/.exec(text ?? "");
  return found ? { pid: Number(found[1]), start: found[2] } : null;
}
