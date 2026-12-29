import { describe, expect, it } from "vitest";
import { buildCapacitySnapshot, type SnapshotDeps } from "../../board-walk/snapshot.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { setWalkHostsReader, walkHosts } from "../walk-hosts.js";
import type { WorkGrant, WorkGrantHost } from "../wire.js";

const NOW = Date.parse("2030-01-01T12:00:00.000Z");
const waiting = (minutesAgo: number) => ({ askedAt: NOW - minutesAgo * 60_000 }) as WorkGrant;

const host = (over: Partial<WorkGrantHost>): WorkGrantHost => ({
  host: "local", label: "This machine", backend: "enforced", state: "ready", reason: null, cpus: 64, configured: {} as never, effective: null,
  gateways: 1, containersLimited: null, uncovered: 0, sampledAt: null, now: null, running: [], waiting: [], ...over,
});

const deps = (enabled: boolean, over: Partial<SnapshotDeps> = {}): SnapshotDeps => ({
  config: { engines: { default: "claude" }, workGrants: { enabled } } as unknown as HundredfoldConfig,
  timezone: "UTC", now: NOW, sessions: [], holdingCapacity: () => [],
  collect: async () => ({ engines: {} }) as never, usageHistory: () => [], statuslineMtime: () => undefined, exhausted: () => false,
  ...over,
});

describe("the board walk's view of hosts", () => {
  it("counts busy CPUs and the queue, leaving out hosts that are off", () => {
    const hosts = walkHosts([
      host({ now: { at: NOW, grants: 16, sessions: 3.25, containers: null, other: 1, waiting: 4 }, sampledAt: NOW, running: [waiting(1)], waiting: [waiting(3), waiting(12)] }),
      host({ host: "box", state: "unreachable", cpus: null }),
      host({ host: "spare", state: "off" }),
    ], NOW);
    expect(hosts).toEqual([
      { host: "local", cpus: 64, cpusBusy: 20.3, grantsRunning: 1, grantsWaiting: 2, oldestWaitMinutes: 12, sampledAt: "2030-01-01T12:00:00.000Z" },
      { host: "box", cpus: null, cpusBusy: null, grantsRunning: 0, grantsWaiting: 0, oldestWaitMinutes: null, sampledAt: null },
    ]);
  });

  it("is in the snapshot only while work grants are on", async () => {
    const read = () => walkHosts([host({})], NOW);
    expect((await buildCapacitySnapshot(deps(true, { hosts: read }))).hosts).toHaveLength(1);
    expect(await buildCapacitySnapshot(deps(false, { hosts: read }))).not.toHaveProperty("hosts");
  });

  it("is read from the gateway when the walk brings no reader of its own", async () => {
    setWalkHostsReader((now) => walkHosts([host({})], now));
    try {
      expect((await buildCapacitySnapshot(deps(true))).hosts?.map((each) => each.host)).toEqual(["local"]);
    } finally {
      setWalkHostsReader(() => []);
    }
  });
});
