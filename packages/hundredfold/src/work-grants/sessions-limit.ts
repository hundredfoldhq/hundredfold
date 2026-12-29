/** The ceiling all sessions share: set, then read back, because systemd accepts limits it then ignores. */

import type { GrantHost } from "./host.js";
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
