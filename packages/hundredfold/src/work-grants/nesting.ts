/** Whether this `grant run` is already inside a grant (contracts/host.md, "Nested"). */

import fs from "node:fs";
import path from "node:path";
import { openGrantsDb } from "./host-state.js";
import type { GrantHost } from "./host.js";
import { ancestorsOf } from "./process-identity.js";
import { selectGrants } from "./store.js";
import { cgroupOf } from "./systemd.js";
import { GRANT_ENV } from "./types.js";

/**
 * Read from this process's cgroup, or from the processes above it being the caller of a running grant.
 * Never from the environment alone, which can be stale.
 */
export function insideGrant(host: GrantHost): boolean {
  const scope = `${path.sep}${host.unitPrefix}-grant-`;
  if (cgroupOf("self")?.includes(scope)) return true;
  if (!fs.existsSync(path.join(host.stateDir, "grants.db"))) return false;
  const database = openGrantsDb(host.stateDir);
  try {
    const running = selectGrants(database, "WHERE state = 'running' AND ended_at IS NULL");
    if (!running.length) return false;
    // Windows has no walk up the process tree here: the id the grant gave its work names the row to check.
    if (process.platform === "win32") return running.some((row) => row.id === host.env[GRANT_ENV.grantId]);
    const above = ancestorsOf(process.pid);
    return running.some((row) => above.some((ref) => ref.pid === row.callerPid && ref.start === row.callerStart));
  } finally {
    database.close();
  }
}
