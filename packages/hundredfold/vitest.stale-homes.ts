import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Reaping of temp directories that an earlier Vitest run left behind.
 *
 * Global teardown removes a run's temp home, but a run that is killed, times out
 * or is stopped never reaches it, and a home grows to over a gigabyte. Each run
 * therefore stamps what it creates with an owner marker (its pid and the process
 * start time), and the next run's global setup removes every marked directory
 * whose owner is gone. Liveness is decided by that evidence, never by age alone:
 * a concurrent run on the same machine keeps its directories.
 *
 * Directories from before the marker existed carry no owner, and so do those whose
 * marker cannot be read or names a process in another PID namespace (a pid says
 * nothing outside the namespace that issued it). They are removed only when nothing
 * holds them: no process has one as its working directory or names it in its
 * environment, and nothing inside has changed for a while.
 */

export const OWNER_MARKER = '.vitest-owner.json';

/** Prefixes of the directories a run creates directly in the system temp root. */
export const REAPABLE_PREFIXES = ['hundredfold-vitest-', 'hundredfold-engine-shims-'] as const;

/** A directory with no judgeable owner, younger than this (by its newest entry) is left alone. */
export const UNMARKED_MIN_IDLE_MS = 60 * 60 * 1000;

type OwnerMarker = { pid: number; start: string | null; pidns: string | null };

/** Identity of the calling process's PID namespace (Linux), or null where there is none to read. */
export function pidNamespace(): string | null {
  try {
    return fs.readlinkSync('/proc/self/ns/pid');
  } catch {
    return null;
  }
}

/** An opaque token for when `pid` started, so a recycled pid is not mistaken for its previous owner. */
export function processStartToken(pid: number): string | null {
  try {
    if (process.platform === 'linux') {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      // The command name is parenthesised and may hold spaces; field 22 counts from after the last ')'.
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return fields[19] ?? null;
    }
    if (process.platform === 'win32') return null;
    const out = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const token = out.status === 0 ? out.stdout.trim() : '';
    return token === '' ? null : token;
  } catch {
    return null;
  }
}

function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Record the calling process as the owner of `dir`. Best effort: a missing marker only makes the directory reapable by the unmarked rule. */
export function writeOwnerMarker(dir: string, pid: number = process.pid): void {
  const marker: OwnerMarker = { pid, start: processStartToken(pid), pidns: pidNamespace() };
  try {
    fs.writeFileSync(path.join(dir, OWNER_MARKER), `${JSON.stringify(marker)}\n`);
  } catch {
    // The directory is still cleaned by the run's own teardown.
  }
}

function readOwnerMarker(dir: string): OwnerMarker | 'unmarked' | 'unreadable' {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dir, OWNER_MARKER), 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'unmarked' : 'unreadable';
  }
  try {
    const parsed = JSON.parse(raw) as Partial<OwnerMarker>;
    if (Number.isInteger(parsed.pid) && (parsed.pid as number) > 0) {
      return {
        pid: parsed.pid as number,
        start: typeof parsed.start === 'string' ? parsed.start : null,
        pidns: typeof parsed.pidns === 'string' ? parsed.pidns : null,
      };
    }
  } catch {
    // A half-written marker belongs to a run that is only just starting.
  }
  return 'unreadable';
}

/** A pid is only meaningful inside the namespace that issued it: a run in another one cannot be judged from here. */
function ownerIsForeign(marker: OwnerMarker): boolean {
  const own = pidNamespace();
  return marker.pidns !== null && own !== null && marker.pidns !== own;
}

function ownerIsAlive(marker: OwnerMarker): boolean {
  if (!pidIsAlive(marker.pid)) return false;
  if (marker.start === null) return true;
  const current = processStartToken(marker.pid);
  return current === null || current === marker.start;
}

/** Newest modification time among `dir` and its direct children. */
function newestMtimeMs(dir: string): number {
  let newest = fs.lstatSync(dir).mtimeMs;
  for (const entry of fs.readdirSync(dir)) {
    try {
      newest = Math.max(newest, fs.lstatSync(path.join(dir, entry)).mtimeMs);
    } catch {
      // Vanished while scanning.
    }
  }
  return newest;
}

/** Linux: does any process have a directory beneath `dirs` as its cwd, or name one in its environment? */
function heldByProcess(dirs: string[]): Set<string> {
  const held = new Set<string>();
  if (process.platform !== 'linux' || dirs.length === 0) return held;
  let pids: string[];
  try {
    pids = fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name));
  } catch {
    return held;
  }
  for (const pid of pids) {
    const evidence: string[] = [];
    try {
      evidence.push(fs.readlinkSync(`/proc/${pid}/cwd`));
    } catch {
      // Another user's process, or gone.
    }
    try {
      evidence.push(fs.readFileSync(`/proc/${pid}/environ`, 'latin1'));
    } catch {
      // Another user's process, or gone.
    }
    for (const text of evidence) {
      for (const dir of dirs) {
        if (!held.has(dir) && text.includes(dir)) held.add(dir);
      }
    }
  }
  return held;
}

function makeRemovable(root: string): void {
  try {
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    fs.chmodSync(root, 0o700);
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) makeRemovable(path.join(root, entry.name));
    }
  } catch {
    // Removal below reports what it cannot do.
  }
}

export type ReapResult = { removed: string[]; kept: string[]; failed: string[] };

export type ReapOptions = {
  /** The directory that holds the runs' temp directories. Defaults to the OS temp root. */
  root?: string;
  /** Directories never touched: the calling run's own. */
  keep?: string[];
  now?: number;
  unmarkedMinIdleMs?: number;
  /** Plan only. */
  dryRun?: boolean;
};

/**
 * Remove temp directories left by Vitest runs that no longer exist. Never throws:
 * a directory that cannot be judged or removed is kept and reported.
 */
export function reapStaleTestHomes(options: ReapOptions = {}): ReapResult {
  const root = options.root ?? os.tmpdir();
  const now = options.now ?? Date.now();
  const minIdle = options.unmarkedMinIdleMs ?? UNMARKED_MIN_IDLE_MS;
  const keep = new Set((options.keep ?? []).map((dir) => path.resolve(dir)));
  const result: ReapResult = { removed: [], kept: [], failed: [] };

  let names: string[];
  try {
    names = fs.readdirSync(root).filter((name) => REAPABLE_PREFIXES.some((prefix) => name.startsWith(prefix)));
  } catch {
    return result;
  }

  const unmarked: string[] = [];
  const doomed: string[] = [];
  for (const name of names) {
    const dir = path.join(root, name);
    try {
      const stat = fs.lstatSync(dir);
      // Only a real directory made by this process's user: never follow a link out of the root.
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) continue;
      if (keep.has(path.resolve(dir))) {
        result.kept.push(dir);
        continue;
      }
      const marker = readOwnerMarker(dir);
      if (marker === 'unreadable' || marker === 'unmarked' || ownerIsForeign(marker)) unmarked.push(dir);
      else if (ownerIsAlive(marker)) result.kept.push(dir);
      else doomed.push(dir);
    } catch {
      result.kept.push(dir);
    }
  }

  const idle = unmarked.filter((dir) => {
    try {
      return now - newestMtimeMs(dir) >= minIdle;
    } catch {
      return false;
    }
  });
  const held = heldByProcess(idle);
  for (const dir of unmarked) {
    if (idle.includes(dir) && !held.has(dir)) doomed.push(dir);
    else result.kept.push(dir);
  }

  for (const dir of doomed) {
    if (options.dryRun) {
      result.removed.push(dir);
      continue;
    }
    try {
      makeRemovable(dir);
      fs.rmSync(dir, { recursive: true, force: true });
      result.removed.push(dir);
    } catch {
      result.failed.push(dir);
    }
  }
  return result;
}
