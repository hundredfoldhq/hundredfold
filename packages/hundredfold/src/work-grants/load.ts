/** The CPU a host has used since a gateway last asked, split by who used it. */

import fs from "node:fs";
import os from "node:os";
import type Database from "better-sqlite3";
import { containerUsageMs } from "./containers.js";
import type { GrantHost } from "./host.js";
import { cpuUsageUs, slicePath, userCgroupRoot } from "./systemd.js";
import { grantUnitNames, type HostLoad } from "./types.js";

/** Running totals, in CPU milliseconds. */
export interface Sample {
  at: number;
  total: number;
  grants: number;
  sessions: number;
  containers: Record<string, number> | null;
  /** Time in which some work was held up for want of a CPU, in microseconds; null where not reported. */
  stalledUs: number | null;
}

/** Linux counts `/proc/stat` in hundredths of a second. */
const MS_PER_TICK = 10;

/** `user nice system idle iowait irq softirq steal`: everything but idle and waiting. */
export function busyMsFromStat(stat: string): number {
  const ticks = stat.split("\n")[0].trim().split(/\s+/).slice(1).map(Number);
  return [0, 1, 2, 5, 6, 7].reduce((sum, index) => sum + (ticks[index] ?? 0), 0) * MS_PER_TICK;
}

export function stalledUsFromPressure(pressure: string): number | null {
  const found = /^some .*total=(\d+)/m.exec(pressure);
  return found ? Number(found[1]) : null;
}

function stalledUs(): number | null {
  try {
    return stalledUsFromPressure(fs.readFileSync("/proc/pressure/cpu", "utf-8"));
  } catch {
    return null;
  }
}

function totalBusyMs(): number {
  if (process.platform === "linux") return busyMsFromStat(fs.readFileSync("/proc/stat", "utf-8"));
  return os.cpus().reduce((sum, { times }) => sum + times.user + times.nice + times.sys + times.irq, 0);
}

function sliceUsageMs(host: GrantHost): { grants: number; sessions: number } {
  try {
    const units = grantUnitNames(host.unitPrefix);
    const root = userCgroupRoot(host.env);
    const used = (slice: string) => (cpuUsageUs(slicePath(root, slice)) ?? 0) / 1000;
    return { grants: used(units.grantsSlice), sessions: used(units.sessionsSlice) };
  } catch {
    return { grants: 0, sessions: 0 };
  }
}

export function takeSample(host: GrantHost, now: number): Sample {
  return { at: now, total: totalBusyMs(), ...sliceUsageMs(host), containers: containerUsageMs(), stalledUs: stalledUs() };
}

/** A counter that went down was made again, so all of it is new. */
const since = (current: number, previous: number): number => (current >= previous ? current - previous : current);

function containersSince(current: Sample, previous: Sample | null): number | null {
  if (current.containers === null) return null;
  if (!previous) return 0;
  return Object.entries(current.containers).reduce((sum, [group, used]) => sum + since(used, previous.containers?.[group] ?? 0), 0);
}

/** The percentage of the interval in which some work waited for a CPU. */
function waitingBetween(previous: Sample | null, current: Sample): number | null {
  if (!previous || current.stalledUs === null || previous.stalledUs === null) return null;
  const intervalMs = current.at - previous.at;
  if (intervalMs <= 0) return null;
  const percent = (since(current.stalledUs, previous.stalledUs) / 1000 / intervalMs) * 100;
  return Math.round(Math.min(100, percent) * 10) / 10;
}

export function loadBetween(previous: Sample | null, current: Sample, cpus: number): HostLoad {
  const grants = previous ? since(current.grants, previous.grants) : 0;
  const sessions = previous ? since(current.sessions, previous.sessions) : 0;
  const containers = containersSince(current, previous);
  const total = previous ? since(current.total, previous.total) : 0;
  return {
    at: current.at,
    cpus,
    usedMs: {
      grants: Math.round(grants),
      sessions: Math.round(sessions),
      containers: containers === null ? null : Math.round(containers),
      other: Math.max(0, Math.round(total - grants - sessions - (containers ?? 0))),
    },
    intervalMs: previous ? Math.max(0, current.at - previous.at) : 0,
    waiting: waitingBetween(previous, current),
  };
}

/** Samples the host and keeps the sample for this gateway's next call, so one call never sleeps. */
export function sampleLoad(host: GrantHost, database: Database.Database, gateway: string, now: number): HostLoad {
  const key = `sample:${gateway}`;
  const current = takeSample(host, now);
  const stored = database.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  database.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .run(key, JSON.stringify(current));
  return loadBetween(stored ? (JSON.parse(stored.value) as Sample) : null, current, host.cpus);
}
