import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkHost, containersItem } from "../check.js";
import { containersLimited, type DockerPaths } from "../containers.js";
import { grantHost } from "../host.js";
import { slicePath } from "../systemd.js";
import { removeUnits, whyNoSystemd } from "./systemd-helpers.js";

const skipped = whyNoSystemd();
let root: string;
let prefix: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "grants-check-"));
  prefix = `hfwgtest${process.pid}x${Math.random().toString(36).slice(2, 7)}`;
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  if (!skipped) removeUnits(prefix);
});

/** A host whose `loginctl` answers as this test says. */
function hostWithLinger(answer: string) {
  fs.writeFileSync(path.join(root, "loginctl"), `#!/bin/sh\necho ${answer}\n`, { mode: 0o755 });
  return grantHost({ stateDir: root, unitPrefix: prefix, cpus: 8, env: { ...process.env, PATH: `${root}${path.delimiter}${process.env.PATH}` } });
}

describe.skipIf(skipped !== null)("grant check of an enforced host", { timeout: 30_000 }, () => {
  it("reads a scope's limit back and lists what each item found", () => {
    const report = checkHost(hostWithLinger("yes"), null);
    expect(report).toMatchObject({ backend: "enforced", cpus: 8 });
    expect(report.items.map((found) => found.id)).toEqual(["linux-systemd", "cgroup-v2", "cpu-delegation", "limits-hold", "lingering", "containers-limited"]);
    expect(report.items.find((found) => found.id === "limits-hold")).toMatchObject({ ok: true, fix: null });
  });

  it("is not ok without lingering, and gives the command that turns it on", () => {
    const report = checkHost(hostWithLinger("no"), null);
    expect(report.ok).toBe(false);
    expect(report.items.find((found) => found.id === "lingering")).toMatchObject({
      ok: false, fix: { admin: false, commands: ["loginctl enable-linger"] },
    });
  });

  it("stays ok when only the containers are not limited", () => {
    const report = checkHost(hostWithLinger("yes"), null);
    const others = report.items.filter((found) => found.id !== "containers-limited");
    expect(report.ok).toBe(others.every((found) => found.ok));
  });
});

describe.skipIf(process.platform !== "linux")("grant check of a host's containers", () => {
  let paths: DockerPaths;
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const slice = () => slicePath(paths.cgroupRoot, (JSON.parse(fs.readFileSync(paths.daemonConfig, "utf-8")) as { "cgroup-parent": string })["cgroup-parent"]);
  /** The first of the commands offered. */
  const offered = (containerCpus: number | null, hostCpus = 32) => containersItem(containerCpus, hostCpus, paths).fix?.commands[0];

  beforeEach(() => {
    paths = { socket: path.join(root, "docker.sock"), daemonConfig: path.join(root, "daemon.json"), cgroupRoot: path.join(root, "cgroup") };
  });

  function limited(builds: boolean, name = "hundredfoldcontainers.slice", quota = "400000 100000") {
    write(paths.socket, "");
    write(paths.daemonConfig, JSON.stringify({ "cgroup-parent": name }));
    write(path.join(slice(), "cpu.max"), `${quota}\n`);
    // A running Docker whose own service is not under the ceiling is in the system's slice.
    const service = builds ? slice() : path.join(paths.cgroupRoot, "system.slice");
    write(path.join(service, "docker.service", "cgroup.procs"), "1\n");
  }

  it("has nothing to limit without Docker", () => {
    expect(containersItem(4, 32, paths)).toMatchObject({ ok: true, detail: "no Docker on this host", fix: null });
  });

  it("offers the step while containers have no ceiling, with the number in force or their default share", () => {
    write(paths.socket, "");
    expect(containersItem(4, 32, paths)).toMatchObject({ ok: false, detail: "containers are not limited", fix: { admin: true } });
    expect(offered(10)).toMatch(/^sudo CEILING_CPUS=10 /);
    expect(offered(null)).toMatch(/^sudo CEILING_CPUS=6 /);
    expect(offered(null, 2)).toMatch(/^sudo CEILING_CPUS=1 /);
    for (const given of [32, 40]) {
      expect(containersItem(given, 32, paths).fix).toMatchObject({ commands: [], note: expect.stringContaining("below the 32 CPUs") });
    }
    expect(containersItem(null, 1, paths).fix).toMatchObject({ commands: [], note: expect.stringContaining("one CPU cannot use this step") });
    expect(containersItem(null, 32, paths).fix?.note).toContain("6 is the default share");
    expect(containersItem(10, 32, paths).fix?.note).not.toContain("default share");
  });

  it("cannot tell, rather than saying yes or no, where Docker's settings cannot be read", () => {
    limited(true);
    write(paths.daemonConfig, "{ not json");
    expect(containersLimited(paths)).toBeNull();
    expect(containersItem(4, 32, paths)).toMatchObject({ ok: false, detail: "whether containers are limited cannot be told", fix: { commands: [] } });
  });

  it.each([
    ["the slice has no CPU limit", () => write(path.join(slice(), "cpu.max"), "max 100000\n")],
    ["Docker's own service is not in it", () => fs.rmSync(path.join(slice(), "docker.service"), { recursive: true })],
    ["daemon.json does not name it", () => write(paths.daemonConfig, "{}")],
    ["a container runs outside it", () => write(path.join(paths.cgroupRoot, "system.slice", "docker-abc.scope", "cgroup.procs"), "1\n")],
  ])("is not limited where %s", (_, spoil) => {
    limited(true);
    expect(containersLimited(paths)).toBe(true);
    spoil();
    expect(containersLimited(paths)).toBe(false);
  });

  it.each([
    ["the slice is still up", () => fs.rmSync(path.join(slice(), "docker.service"), { recursive: true })],
    ["the slice is gone too", () => fs.rmSync(paths.cgroupRoot, { recursive: true })],
    ["only a user's own Docker running", () => {
      fs.rmSync(path.join(slice(), "docker.service"), { recursive: true });
      write(path.join(paths.cgroupRoot, "user.slice", "rootless.service", "docker.service", "cgroup.procs"), "1\n");
    }],
  ])("says Docker is not running, and offers no commands, with the step in place and %s", (_, stop) => {
    limited(true);
    stop();
    expect(containersItem(4, 32, paths)).toEqual({
      id: "containers-limited", ok: false, detail: "Docker is not running",
      fix: { admin: true, commands: [], note: "Whether containers are limited can be told only while Docker runs. Start Docker, then check again. If Docker does not start since the ceiling was set, see 'Undo it' in docs/work-grants.md." },
    });
  });

  it("says image builds are not limited while only Docker's own service is outside", () => {
    limited(false);
    expect(containersItem(4, 32, paths)).toMatchObject({ ok: false, detail: "containers share a CPU ceiling, but image builds are not limited" });
    expect(offered(4)).toMatch(/^sudo CEILING_CPUS=4 /);
  });

  it("is ok with both inside, and names both numbers where the ceiling is not the one in force", () => {
    limited(true);
    expect(containersItem(4, 32, paths)).toMatchObject({ ok: true, detail: "containers share one CPU ceiling", fix: null });
    expect(containersItem(null, 32, paths).detail).toBe("containers share one CPU ceiling");
    expect(containersItem(12, 32, paths)).toMatchObject({
      ok: true, fix: null, detail: "containers share one CPU ceiling (the ceiling is 4 CPUs, containerCpus in force is 12)",
    });
  });

  it.each([
    ["kept up over the restart", ["system.slice"]],
    ["that names a parent of its own", ["app.slice", "app-tests.slice"]],
    ["of a Docker that runs under a user's service", ["user.slice", "rootless.service"]],
  ])("is not ok while a container %s is outside", (_, slices) => {
    limited(true);
    write(path.join(slice(), "docker-held.scope", "cgroup.procs"), "1\n");
    expect(containersLimited(paths)).toBe(true);
    write(path.join(paths.cgroupRoot, ...slices, "docker-abc.scope", "cgroup.procs"), "1\n");
    expect(containersLimited(paths)).toBe(false);
    expect(containersItem(4, 32, paths)).toMatchObject({
      ok: false, detail: expect.stringContaining("some running containers are outside it"), fix: { admin: false, commands: [] },
    });
  });

  it.each([
    ["400000 100000", "Its administrator has to move docker.service into it."],
    ["max 100000", "Its administrator has to give that slice a CPU ceiling and move docker.service into it."],
  ])("offers no step where Docker uses another slice (cpu.max %s)", (quota, ask) => {
    limited(false, "docker-limited.slice", quota);
    expect(containersItem(4, 32, paths).fix).toEqual({
      admin: true, commands: [], note: `Docker already puts its containers in docker-limited.slice. ${ask}`,
    });
  });
});

describe("grant check of a command host", () => {
  const check = (command: string[] | null) => checkHost(grantHost({ stateDir: root, unitPrefix: prefix }), { backend: "command", command });

  it("asks only whether the external command can be run", () => {
    expect(check([process.execPath])).toMatchObject({ ok: true, backend: "command", items: [{ id: "command-found", ok: true }] });
    expect(check(["no-such-runner"]).ok).toBe(false);
    expect(check(null).ok).toBe(false);
  });
});
