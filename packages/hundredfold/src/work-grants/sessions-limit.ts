/** The ceiling all sessions share: set, then read back, because systemd accepts limits it then ignores. */

import type { GrantHost } from "./host.js";
import path from "node:path";
import { cpuLimit, isPopulated, setCpuLimit, slicePath, userCgroupRoot } from "./systemd.js";
import { grantUnitNames } from "./types.js";

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Sets the ceiling, or lifts it with null. Returns why it does not hold, when there is a slice to read. */
export function holdSessionsLimit(host: GrantHost, cpus: number | null): string | null {
  const unit = grantUnitNames(host.unitPrefix).sessionsSlice;
  setCpuLimit(unit, cpus, host.env);
  if (cpus === null) return null;
  const slice = slicePath(userCgroupRoot(host.env), unit);
  // A slice with nothing in it has no cgroup yet: it takes the limit when it is made.
  const held = () => !isPopulated(slice) || (cpuLimit(slice) ?? Infinity) <= cpus;
  for (let tries = 0; tries < 10 && !held(); tries++) pause(100);
  return held() ? null : "the sessions' CPU limit does not hold";
}

/**
 * Which of these scopes of the slice at `slice` are running with no CPU limit of their own, one that cannot be read
 * included. It reads files alone, so a user manager that is slow to answer cannot fail it.
 */
export function unlimitedScopes(slice: string, units: readonly string[]): string[] {
  return units.filter((unit) => isPopulated(path.join(slice, unit)) && cpuLimit(path.join(slice, unit)) === null);
}

/** Gives each of these session scopes that has no limit one of `cpus`: they all lose theirs while the feature is off. */
export function restoreSessionLimits(host: GrantHost, slice: string, units: readonly string[], cpus: number): void {
  const lost = unlimitedScopes(slice, units);
  for (const unit of lost) {
    try {
      setCpuLimit(unit, cpus, host.env);
    } catch {
      // Ended since it was listed, or refused: it is counted as not covered.
    }
  }
  // systemd can answer before the limit is written, and what is counted next should see it.
  for (let tries = 0; tries < 10 && unlimitedScopes(slice, lost).length; tries++) pause(100);
}
