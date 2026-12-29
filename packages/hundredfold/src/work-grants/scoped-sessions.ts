/**
 * The scopes each session's starts asked for, by host. A stop or a deletion ends exactly these: a start made after
 * it has a name of its own, however late the host hears the stop. They are ended even when work grants were switched
 * off since the start, or the gateway restarted. Nothing is written for a start that asked for no scope.
 *
 * A name leaves the record when its host has said that the scope is gone. A long-lived session starts many times, so
 * every so often the older names are asked about ({@link noteScope} says which). Of a host that never answers, the oldest
 * are given up in the end.
 */
import fs from "node:fs";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";

/** Host (`local` or a remote destination) to the unit names asked for there. */
export type ScopedUnits = Record<string, string[]>;

const CHECK_EVERY = 20;
/** The newest are never asked about: a start still under way has no scope yet, and would look ended. */
const TOO_NEW_TO_ASK = 10;
/** Kept of a host that never answers, so that the record, and the command line that stops it, stay small. */
const MOST = 200;

const fileFor = (sessionId: string): string | null =>
  /^[\w-]+$/.test(sessionId) ? path.join(HUNDREDFOLD_HOME, "work-grants", "scopes", `${sessionId}.json`) : null;

/** The session's scopes, by host. */
export function scopesOf(sessionId: string): ScopedUnits {
  const file = fileFor(sessionId);
  if (!file) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as ScopedUnits;
  } catch {
    return {};
  }
}

/** Never fails: neither a start nor a stop is held up by the record of it. */
function save(sessionId: string, hosts: ScopedUnits): void {
  const file = fileFor(sessionId);
  if (!file) return;
  try {
    if (Object.keys(hosts).length === 0) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(hosts));
  } catch (error) {
    logger.warn(`Could not note the scopes of session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Notes the scope a start is about to ask for. Returns the older ones it is time to ask the host about, mostly none. */
export function noteScope(sessionId: string, host: string, unit: string): string[] {
  const hosts = scopesOf(sessionId);
  const all = [...(hosts[host] ?? []), unit];
  const units = all.length > MOST ? all.slice(CHECK_EVERY) : all;
  if (units !== all) logger.warn(`Session ${sessionId} has over ${MOST} starts on ${host} that may still run: its oldest ${CHECK_EVERY} will not be ended with it`);
  save(sessionId, { ...hosts, [host]: units });
  return units.length % CHECK_EVERY === 0 ? units.slice(0, -TOO_NEW_TO_ASK) : [];
}

/** Drops scopes that are gone. One noted since they were asked about stays. */
export function forgetScopes(sessionId: string, host: string, gone: readonly string[]): void {
  const { [host]: units = [], ...others } = scopesOf(sessionId);
  const left = units.filter((unit) => !gone.includes(unit));
  if (left.length < units.length) save(sessionId, left.length > 0 ? { ...others, [host]: left } : others);
}
