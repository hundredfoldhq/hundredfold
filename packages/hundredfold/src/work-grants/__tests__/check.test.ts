import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkHost } from "../check.js";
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

describe("grant check of a command host", () => {
  const check = (command: string[] | null) => checkHost(grantHost({ stateDir: root, unitPrefix: prefix }), { backend: "command", command });

  it("asks only whether the external command can be run", () => {
    expect(check([process.execPath])).toMatchObject({ ok: true, backend: "command", items: [{ id: "command-found", ok: true }] });
    expect(check(["no-such-runner"]).ok).toBe(false);
    expect(check(null).ok).toBe(false);
  });
});
