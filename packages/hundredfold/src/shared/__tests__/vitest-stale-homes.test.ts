import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_MARKER,
  UNMARKED_MIN_IDLE_MS,
  pidNamespace,
  processStartToken,
  reapStaleTestHomes,
  writeOwnerMarker,
} from '../../../vitest.stale-homes.js';

let root: string;
const children: ChildProcess[] = [];

function makeRun(name: string, bytes = 1024): string {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'tmp-x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tmp-x', 'payload.bin'), Buffer.alloc(bytes));
  return dir;
}

function setAge(dir: string, ageMs: number): void {
  const when = new Date(Date.now() - ageMs);
  for (const target of [path.join(dir, 'tmp-x', 'payload.bin'), path.join(dir, 'tmp-x'), dir]) {
    fs.utimesSync(target, when, when);
  }
}

/** A process that exits only when told to, standing in for a run that is still going. */
function startLiveOwner(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  children.push(child);
  return new Promise((resolve, reject) => {
    child.once('spawn', () => resolve(child));
    child.once('error', reject);
  });
}

function killAndWait(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGKILL');
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-homes-test-'));
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  fs.rmSync(root, { recursive: true, force: true });
});

describe('reapStaleTestHomes', () => {
  it('removes the home of a run that was killed and keeps the home of a run that is alive', async () => {
    const dead = await startLiveOwner();
    const alive = await startLiveOwner();
    const killedHome = makeRun('hundredfold-vitest-killed');
    const liveHome = makeRun('hundredfold-vitest-live');
    writeOwnerMarker(killedHome, dead.pid);
    writeOwnerMarker(liveHome, alive.pid);
    await killAndWait(dead);

    const result = reapStaleTestHomes({ root });

    expect(result.removed).toEqual([killedHome]);
    expect(fs.existsSync(killedHome)).toBe(false);
    expect(fs.existsSync(path.join(liveHome, 'tmp-x', 'payload.bin'))).toBe(true);
    expect(result.kept).toContain(liveHome);
  });

  it('keeps the calling run\'s own home even when its marker names no live process', () => {
    const own = makeRun('hundredfold-vitest-own');
    fs.writeFileSync(path.join(own, OWNER_MARKER), `${JSON.stringify({ pid: 2 ** 22 - 3, start: null })}\n`);

    const result = reapStaleTestHomes({ root, keep: [own] });

    expect(result.removed).toEqual([]);
    expect(fs.existsSync(own)).toBe(true);
  });

  it('does not take a recycled pid for the owner that started the run', () => {
    const home = makeRun('hundredfold-vitest-recycled');
    // This process is alive, but it did not start at the recorded time.
    fs.writeFileSync(path.join(home, OWNER_MARKER), `${JSON.stringify({ pid: process.pid, start: 'not-this-process' })}\n`);

    const result = reapStaleTestHomes({ root });

    if (processStartToken(process.pid) === null) {
      expect(result.removed).toEqual([]);
    } else {
      expect(result.removed).toEqual([home]);
      expect(fs.existsSync(home)).toBe(false);
    }
  });

  it('keeps a home whose marker is unreadable while it is fresh, since its run may be starting', () => {
    const home = makeRun('hundredfold-vitest-half-written');
    fs.writeFileSync(path.join(home, OWNER_MARKER), '{"pid":');

    reapStaleTestHomes({ root });

    expect(fs.existsSync(home)).toBe(true);
  });

  it('removes a home whose marker stayed unreadable and nothing has touched for an hour', () => {
    const home = makeRun('hundredfold-vitest-truncated');
    fs.writeFileSync(path.join(home, OWNER_MARKER), '');
    setAge(home, UNMARKED_MIN_IDLE_MS + 60_000);
    fs.utimesSync(path.join(home, OWNER_MARKER), new Date(Date.now() - UNMARKED_MIN_IDLE_MS - 60_000), new Date(Date.now() - UNMARKED_MIN_IDLE_MS - 60_000));

    expect(reapStaleTestHomes({ root }).removed).toEqual([home]);
  });

  it('does not judge an owner by a pid from another PID namespace', async () => {
    if (pidNamespace() === null) return;
    const dead = await startLiveOwner();
    const home = makeRun('hundredfold-vitest-foreign-ns');
    writeOwnerMarker(home, dead.pid);
    const marker = JSON.parse(fs.readFileSync(path.join(home, OWNER_MARKER), 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(path.join(home, OWNER_MARKER), JSON.stringify({ ...marker, pidns: 'pid:[1]' }));
    await killAndWait(dead);

    // The pid is dead here, but here is not where it was issued: a fresh home is kept.
    expect(reapStaleTestHomes({ root }).removed).toEqual([]);
    expect(fs.existsSync(home)).toBe(true);

    // Once nothing has touched it for an hour it is reaped like an unmarked one.
    const old = new Date(Date.now() - UNMARKED_MIN_IDLE_MS - 60_000);
    setAge(home, UNMARKED_MIN_IDLE_MS + 60_000);
    fs.utimesSync(path.join(home, OWNER_MARKER), old, old);
    expect(reapStaleTestHomes({ root }).removed).toEqual([home]);
  });

  it('removes an old home that has no marker and nothing holds, and keeps a recent one', () => {
    const old = makeRun('hundredfold-vitest-leftover');
    const recent = makeRun('hundredfold-vitest-just-started');
    setAge(old, UNMARKED_MIN_IDLE_MS + 60_000);

    const result = reapStaleTestHomes({ root });

    expect(result.removed).toEqual([old]);
    expect(fs.existsSync(recent)).toBe(true);
  });

  it('keeps an old unmarked home that a process still has as its working directory', async () => {
    if (process.platform !== 'linux') return;
    const held = makeRun('hundredfold-vitest-held');
    setAge(held, UNMARKED_MIN_IDLE_MS + 60_000);
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: held, stdio: 'ignore' });
    children.push(child);
    await new Promise((resolve) => child.once('spawn', resolve));

    const result = reapStaleTestHomes({ root });

    expect(result.removed).toEqual([]);
    expect(fs.existsSync(held)).toBe(true);
  });

  it('keeps an old unmarked home that a process names in its environment', async () => {
    if (process.platform !== 'linux') return;
    const held = makeRun('hundredfold-vitest-named');
    setAge(held, UNMARKED_MIN_IDLE_MS + 60_000);
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      env: { ...process.env, HUNDREDFOLD_VITEST_RUN_HOME: held },
      stdio: 'ignore',
    });
    children.push(child);
    await new Promise((resolve) => child.once('spawn', resolve));

    reapStaleTestHomes({ root });

    expect(fs.existsSync(held)).toBe(true);
  });

  it('ignores directories that are not a run\'s, and never follows a link out of the root', () => {
    const other = path.join(root, 'someone-elses-dir');
    fs.mkdirSync(other);
    // An old directory with a name no run uses, reachable only through a link that does carry a run's prefix.
    const target = makeRun('real-target');
    const link = path.join(root, 'hundredfold-vitest-link');
    fs.symlinkSync(target, link);
    setAge(target, UNMARKED_MIN_IDLE_MS + 60_000);

    const result = reapStaleTestHomes({ root });

    expect(result.removed).toEqual([]);
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(target, 'tmp-x', 'payload.bin'))).toBe(true);
  });

  it('removes directories that hold read-only subdirectories', async () => {
    const dead = await startLiveOwner();
    const home = makeRun('hundredfold-vitest-readonly');
    fs.mkdirSync(path.join(home, 'tmp-x', 'locked'));
    fs.writeFileSync(path.join(home, 'tmp-x', 'locked', 'f'), 'x');
    fs.chmodSync(path.join(home, 'tmp-x', 'locked'), 0o500);
    writeOwnerMarker(home, dead.pid);
    await killAndWait(dead);

    reapStaleTestHomes({ root });

    expect(fs.existsSync(home)).toBe(false);
  });

  it('plans without removing in a dry run', async () => {
    const dead = await startLiveOwner();
    const home = makeRun('hundredfold-vitest-dry');
    writeOwnerMarker(home, dead.pid);
    await killAndWait(dead);

    const result = reapStaleTestHomes({ root, dryRun: true });

    expect(result.removed).toEqual([home]);
    expect(fs.existsSync(home)).toBe(true);
  });

  it('returns quietly when the root does not exist', () => {
    expect(reapStaleTestHomes({ root: path.join(root, 'missing') })).toEqual({ removed: [], kept: [], failed: [] });
  });
});

describe('writeOwnerMarker', () => {
  it('records the pid and a start token', () => {
    const home = makeRun('hundredfold-vitest-marked');
    writeOwnerMarker(home);

    const marker = JSON.parse(fs.readFileSync(path.join(home, OWNER_MARKER), 'utf8')) as { pid: number; start: string | null; pidns: string | null };
    expect(marker.pid).toBe(process.pid);
    expect(marker.start).toBe(processStartToken(process.pid));
    expect(marker.pidns).toBe(pidNamespace());
  });
});
