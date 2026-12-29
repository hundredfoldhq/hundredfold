import fs from "node:fs";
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

  it("is in the snapshot, with a line saying what it is, while work grants are on", async () => {
    const snapshot = await buildCapacitySnapshot(deps(true, { hosts: () => walkHosts([host({})], NOW) }));
    expect(snapshot.hosts).toHaveLength(1);
    expect(snapshot.hostsNote).toBe("`hosts` is each machine's CPU load and work-grant queue.");
  });

  it("leaves the snapshot and the rules file's text as they were while off", async () => {
    const read = () => walkHosts([host({})], NOW);
    const never = deps(false, { config: { engines: { default: "claude" } } as unknown as HundredfoldConfig });
    const off = await buildCapacitySnapshot(deps(false, { hosts: read }));
    expect(JSON.stringify(off)).toBe(JSON.stringify(await buildCapacitySnapshot(never)));
    expect(Object.keys(off).filter((key) => key.startsWith("hosts"))).toEqual([]);
    const rules = fs.readFileSync(new URL("../../../template/board-walk.md", import.meta.url), "utf8");
    expect(rules).not.toMatch(/work.?grants?|grant queue|`hosts`/i);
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
