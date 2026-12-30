/** A grant scope nobody is watching still counts as held, until the next request or `sync` stops it here. */

import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { grantsSliceDir, hostProbe, type GrantHost } from "./host.js";
import { getGrant } from "./store.js";
import { populatedScopes, processesIn, stopUnit, systemdEnv } from "./systemd.js";
import type { GrantRow } from "./types.js";

/** An ended row's supervisor is given this long to leave its scope by itself, with the work's status. */
const LEAVING_MS = 10_000;

function supervised(scope: string, grantId: string): boolean {
  return processesIn(scope).some((pid) => {
    try {
      const words = fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0");
      return words.includes(grantId) && words.some((word) => word.endsWith("supervise-main.js"));
    } catch {
      return false;
    }
  });
}

function abandoned(row: GrantRow, scope: string, callerAlive: boolean, now: number): boolean {
  if (row.endedAt !== null) return now - row.endedAt > LEAVING_MS;
  return !callerAlive && !supervised(scope, row.id);
}

/** Stops each grant scope whose row has ended, or whose caller and supervisor are both dead. */
export function stopStrayScopes(host: GrantHost, database: Database.Database, now: number): void {
  const slice = grantsSliceDir(host);
  if (!slice) return;
  const probe = hostProbe(host);
  const prefix = `${host.unitPrefix}-grant-`;
  for (const unit of populatedScopes(slice)) {
    const row = unit.startsWith(prefix) ? getGrant(database, unit.slice(prefix.length, -".scope".length)) : null;
    if (!row) continue;
    const callerAlive = row.bootId === probe.bootId && probe.isAlive({ pid: row.callerPid, start: row.callerStart });
    if (abandoned(row, path.join(slice, unit), callerAlive, now)) stopUnit(unit, systemdEnv(host.env));
  }
}
