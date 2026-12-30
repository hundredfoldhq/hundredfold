/** The host a `grant` command runs on. A test gives it a state folder and unit names of its own. */

import fs from "node:fs";
import path from "node:path";
import { CODENAME } from "../shared/codename.js";
import { grantsStateDir, hostCpus } from "./host-state.js";
import { isProcessAlive } from "./process-identity.js";
import type { Probe } from "./queue.js";
import { cpuLimit, isPopulated, populatedScopes, slicePath, userCgroupRoot } from "./systemd.js";
import { grantUnitNames } from "./types.js";

export interface GrantHost {
  stateDir: string;
  unitPrefix: string;
  cpus: number;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** One message of ours, to standard error. */
  say(message: string): void;
  /** How often a waiting or holding caller looks again. */
  pollMs: number;
  /** How long an external command has to end after `INT`, then after `TERM`. */
  grace: { intMs: number; termMs: number };
}

export function grantHost(overrides: Partial<GrantHost> = {}, env: NodeJS.ProcessEnv = process.env): GrantHost {
  return {
    stateDir: grantsStateDir(),
    unitPrefix: CODENAME,
    cpus: hostCpus(),
    env,
    cwd: process.cwd(),
    say: (message) => process.stderr.write(`${CODENAME} grant: ${message}\n`),
    pollMs: 500,
    grace: { intMs: 30_000, termMs: 5_000 },
    ...overrides,
  };
}

export function bootId(): string | null {
  try {
    return fs.readFileSync(path.join("/proc", "sys", "kernel", "random", "boot_id"), "utf-8").trim();
  } catch {
    return null;
  }
}

/** The folder of the grants slice, or null where there is no user manager. */
export function grantsSliceDir(host: GrantHost): string | null {
  if (process.platform !== "linux") return null;
  try {
    return slicePath(userCgroupRoot(host.env), grantUnitNames(host.unitPrefix).grantsSlice);
  } catch {
    return null;
  }
}

export function hostProbe(host: GrantHost): Probe {
  const slice = grantsSliceDir(host);
  const prefix = `${host.unitPrefix}-grant-`;
  return {
    bootId: bootId(),
    isAlive: isProcessAlive,
    liveScopes: () => new Set(slice ? [...populatedScopes(slice)].filter((unit) => unit.startsWith(prefix)) : []),
    // With no user manager to say where the slice is, it cannot be told, and so the scope counts as there.
    scopeExists: (unit) => (slice ? isPopulated(path.join(slice, unit)) : true),
    scopeCpus: (unit) => (slice ? cpuLimit(path.join(slice, unit)) : null),
  };
}
