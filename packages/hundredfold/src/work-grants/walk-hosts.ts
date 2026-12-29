/**
 * What the board walk is shown of each machine while work grants are on: how busy it is and how long its queue. It is
 * for the walk's reasons and the operator's rules; nothing in code holds a start back because of it.
 */
import type { WorkGrantHost, WorkGrantLoad } from "./wire.js";

export interface WalkHost {
  host: string;
  cpus: number | null;
  /** CPUs in use at `sampledAt`, by anything. */
  cpusBusy: number | null;
  grantsRunning: number;
  grantsWaiting: number;
  oldestWaitMinutes: number | null;
  sampledAt: string | null;
}

const busy = (load: WorkGrantLoad): number =>
  Math.round((load.grants + load.sessions + (load.containers ?? 0) + load.other) * 10) / 10;

function oldestWait(host: WorkGrantHost, now: number): number | null {
  if (host.waiting.length === 0) return null;
  const oldest = Math.min(...host.waiting.map((grant) => grant.askedAt));
  return Math.max(0, Math.round((now - oldest) / 60_000));
}

/** Every host with a backend. */
export const walkHosts = (hosts: readonly WorkGrantHost[], now: number): WalkHost[] =>
  hosts.filter((host) => host.state !== "off").map((host) => ({
    host: host.host,
    cpus: host.cpus,
    cpusBusy: host.now ? busy(host.now) : null,
    grantsRunning: host.running.length,
    grantsWaiting: host.waiting.length,
    oldestWaitMinutes: oldestWait(host, now),
    sampledAt: host.sampledAt === null ? null : new Date(host.sampledAt).toISOString(),
  }));

let reader = (_now: number): WalkHost[] => [];

/** The gateway says here where the walk reads its hosts from. */
export function setWalkHostsReader(read: (now: number) => WalkHost[]): void {
  reader = read;
}

export const readWalkHosts = (now: number): WalkHost[] => reader(now);
