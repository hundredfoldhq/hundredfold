import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { containersLimited, containerUsageMs, type DockerPaths } from "../containers.js";
import { busyMsFromStat, loadBetween, stalledUsFromPressure, type Sample } from "../load.js";

const sample = (changes: Partial<Sample> = {}): Sample => ({ at: 1000, total: 5000, grants: 100, sessions: 200, containers: null, stalledUs: null, ...changes });

describe("host load", () => {
  it("counts busy time, not idle or waiting", () => {
    expect(busyMsFromStat("cpu  1 2 3 1000 500 4 5 6 9 9\ncpu0 1 1 1 1 1 1 1 1 1 1\n")).toBe((1 + 2 + 3 + 4 + 5 + 6) * 10);
  });

  it("has nothing to say on the first sample", () => {
    expect(loadBetween(null, sample({ stalledUs: 5 }), 8)).toEqual({
      at: 1000, cpus: 8, usedMs: { grants: 0, sessions: 0, containers: null, other: 0 }, intervalMs: 0, waiting: null,
    });
  });

  it("says what percentage of the interval some work waited for a CPU, or nothing", () => {
    const pressure = "some avg10=0.00 avg60=0.00 avg300=0.00 total=1500000\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=9\n";
    expect(stalledUsFromPressure(pressure)).toBe(1_500_000);
    expect(stalledUsFromPressure("")).toBeNull();
    const before = sample({ stalledUs: 1_000_000 });
    expect(loadBetween(before, sample({ at: 3000, stalledUs: 1_500_000 }), 8).waiting).toBe(25);
    expect(loadBetween(before, sample({ at: 3000, stalledUs: 9_000_000 }), 8).waiting).toBe(100);
    expect(loadBetween(before, sample({ at: 3000 }), 8).waiting).toBeNull();
    expect(loadBetween(sample(), sample({ at: 3000, stalledUs: 1 }), 8).waiting).toBeNull();
  });

  it("splits what was used since the last one, the rest being everything else", () => {
    const next = sample({ at: 3000, total: 9000, grants: 1100, sessions: 700, containers: { "a.slice": 900 } });
    const before = sample({ containers: { "a.slice": 400 } });
    expect(loadBetween(before, next, 8)).toMatchObject({
      intervalMs: 2000, usedMs: { grants: 1000, sessions: 500, containers: 500, other: 2000 },
    });
  });

  it("takes a counter that went down as made again, counts new containers whole and never goes below zero", () => {
    const next = sample({ total: 5100, grants: 40, sessions: 800, containers: { "docker-b.scope": 30 } });
    expect(loadBetween(sample({ containers: { "docker-a.scope": 500 } }), next, 8).usedMs)
      .toEqual({ grants: 40, sessions: 600, containers: 30, other: 0 });
  });
});

describe.skipIf(process.platform !== "linux")("containers", () => {
  let root: string;
  let paths: DockerPaths;
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "grants-docker-"));
    paths = { socket: path.join(root, "docker.sock"), daemonConfig: path.join(root, "daemon.json"), cgroupRoot: path.join(root, "cgroup") };
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("cannot be told without Docker", () => {
    expect(containersLimited(paths)).toBeNull();
    expect(containerUsageMs(paths)).toBeNull();
  });

  it("are not limited unless Docker's parent slice has a ceiling", () => {
    write(paths.socket, "");
    expect(containersLimited(paths)).toBe(false);
    write(paths.daemonConfig, JSON.stringify({ "cgroup-parent": "docker-limited.slice" }));
    const slice = path.join(paths.cgroupRoot, "docker.slice", "docker-limited.slice");
    write(path.join(slice, "cpu.max"), "max 100000\n");
    expect(containersLimited(paths)).toBe(false);
    write(path.join(slice, "cpu.max"), "1200000 100000\n");
    // An image build runs in Docker's own service, which is still outside.
    expect(containersLimited(paths)).toBe(false);
    write(path.join(slice, "docker.service", "cgroup.procs"), "1\n");
    expect(containersLimited(paths)).toBe(true);
    write(path.join(slice, "cpu.stat"), "usage_usec 2500000\nuser_usec 1\n");
    expect(containerUsageMs(paths)).toEqual({ "docker-limited.slice": 2500 });
  });

  it("are counted by their own scopes where there is no parent slice", () => {
    write(paths.socket, "");
    write(path.join(paths.cgroupRoot, "system.slice", "docker-abc.scope", "cpu.stat"), "usage_usec 7000\n");
    write(path.join(paths.cgroupRoot, "system.slice", "cron.service", "cpu.stat"), "usage_usec 9000\n");
    expect(containerUsageMs(paths)).toEqual({ "docker-abc.scope": 7 });
  });
});
