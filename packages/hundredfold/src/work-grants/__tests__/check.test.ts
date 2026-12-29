import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkHost, containersItem } from "../check.js";
import type { DockerPaths } from "../containers.js";
import { grantHost } from "../host.js";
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
  const slice = () => path.join(paths.cgroupRoot, "docker.slice", "docker-limited.slice");

  beforeEach(() => {
    paths = { socket: path.join(root, "docker.sock"), daemonConfig: path.join(root, "daemon.json"), cgroupRoot: path.join(root, "cgroup") };
  });

  function limited(builds: boolean) {
    write(paths.socket, "");
    write(paths.daemonConfig, JSON.stringify({ "cgroup-parent": "docker-limited.slice" }));
    write(path.join(slice(), "cpu.max"), "400000 100000\n");
    if (builds) write(path.join(slice(), "docker.service", "cgroup.procs"), "1\n");
  }

  it("has nothing to limit without Docker", () => {
    expect(containersItem(4, paths)).toMatchObject({ ok: true, detail: "no Docker on this host", fix: null });
  });

  it("is not ok while containers have no ceiling", () => {
    write(paths.socket, "");
    expect(containersItem(4, paths)).toMatchObject({ ok: false, detail: "containers are not limited", fix: { admin: true } });
  });

  it("says image builds are not limited while only Docker's own service is outside", () => {
    limited(false);
    expect(containersItem(4, paths)).toMatchObject({
      ok: false, detail: "containers share a CPU ceiling, but image builds are not limited", fix: { admin: true },
    });
  });

  it("is ok with both inside, and names both numbers where the ceiling is not the settings'", () => {
    limited(true);
    expect(containersItem(4, paths)).toMatchObject({ ok: true, detail: "containers share one CPU ceiling", fix: null });
    expect(containersItem(null, paths).detail).toBe("containers share one CPU ceiling");
    expect(containersItem(12, paths)).toMatchObject({
      ok: true, fix: null, detail: "containers share one CPU ceiling (the ceiling is 4 CPUs, containerCpus in Settings is 12)",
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
