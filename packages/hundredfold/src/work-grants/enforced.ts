/** The enforced backend, seen from the caller: start the supervisor in a scope of its own and wait. */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CODENAME } from "../shared/codename.js";
import { bootId, type GrantHost } from "./host.js";
import type { SuperviseSpec } from "./supervisor.js";
import { cgroupOf, stopUnit, systemdEnv, userCgroupRoot } from "./systemd.js";
import { grantUnitNames, GRANT_EXIT } from "./types.js";
import { exitStatus, onEndSignals } from "./work.js";

/** Throws when this host cannot enforce anything at all; the limits themselves are read back inside each grant. */
export function assertEnforceable(host: GrantHost): void {
  if (process.platform !== "linux" || bootId() === null) throw new Error("the enforced backend needs Linux with systemd");
  if (!fs.existsSync("/sys/fs/cgroup/cgroup.controllers")) throw new Error("the enforced backend needs cgroup v2");
  try {
    userCgroupRoot(host.env);
  } catch {
    throw new Error("there is no systemd user manager to ask");
  }
}

/** The session allowance this process is inside, read from its cgroup, never from the environment. */
export function ownSessionScope(unitPrefix: string): string | null {
  const own = cgroupOf("self") ?? "";
  return own.split(path.sep).find((part) => part.startsWith(`${unitPrefix}-session-`) && part.endsWith(".scope")) ?? null;
}

function scopeArguments(spec: SuperviseSpec): string[] {
  const units = grantUnitNames(spec.unitPrefix);
  const session = ownSessionScope(spec.unitPrefix);
  const properties = [
    `CPUQuota=${spec.cpus * 100}%`,
    // For a supervisor that is dead: one that lives stops the work at the limit itself, and records it.
    `RuntimeMaxSec=${Math.ceil(spec.runMs / 1000) + 60}`,
    "TimeoutStopSec=4s",
    ...(session ? [`BindsTo=${session}`, `After=${session}`] : []),
  ];
  return [
    "--user", "--scope", "--quiet", "--collect",
    // Without one the journal keeps the whole command line as the description.
    `--description=${CODENAME} work grant ${spec.grantId}`,
    `--unit=${units.grantScope(spec.grantId)}`,
    `--slice=${units.grantsSlice}`,
    ...properties.flatMap((property) => ["-p", property]),
    "--", process.execPath, fileURLToPath(new URL("./supervise-main.js", import.meta.url)),
    spec.grantId, Buffer.from(JSON.stringify(spec)).toString("base64"),
  ];
}

export interface ScopeResult {
  /** Whether the supervisor got as far as starting the work. */
  started: boolean;
  status: number;
}

export function runInScope(host: GrantHost, spec: SuperviseSpec): Promise<ScopeResult> {
  return new Promise((resolve) => {
    const child = spawn("systemd-run", scopeArguments(spec), {
      stdio: ["inherit", "inherit", "inherit", "pipe"],
      env: systemdEnv(host.env),
      cwd: host.cwd,
    });
    let started = false;
    child.stdio[3]?.on("data", () => {
      started = true;
    });
    const release = onEndSignals((signal, fromTerminal) => {
      if (!fromTerminal) child.kill(signal);
    });
    const done = (status: number) => {
      release();
      resolve({ started, status });
    };
    child.on("error", () => done(GRANT_EXIT.unavailable));
    // `close`, not `exit`: the word that the work started may still be in the pipe.
    child.on("close", (code, signal) => done(exitStatus(code, signal)));
  });
}

/** Stops the scope of a grant whose supervisor has gone. */
export function stopGrantScope(host: GrantHost, grantId: string): void {
  stopUnit(grantUnitNames(host.unitPrefix).grantScope(grantId), systemdEnv(host.env));
}
