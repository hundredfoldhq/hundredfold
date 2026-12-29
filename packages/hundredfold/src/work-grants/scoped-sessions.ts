/**
 * The scopes each session's starts asked for, by host. A stop or a deletion ends exactly these: a start made after
 * it has a name of its own, however late the host hears the stop. They are ended even when work grants were switched
 * off since the start, or the gateway restarted. Nothing is written for a start that asked for no scope.
 */
import fs from "node:fs";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";

/** Host (`local` or a remote destination) to the unit names asked for there. */
export type ScopedUnits = Record<string, string[]>;

const fileFor = (sessionId: string): string | null =>
  /^[\w-]+$/.test(sessionId) ? path.join(HUNDREDFOLD_HOME, "work-grants", "scopes", `${sessionId}.json`) : null;

function read(file: string): ScopedUnits {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as ScopedUnits;
  } catch {
    return {};
  }
}

/** Never fails: a start is not held up by the record of it. */
export function recordScoped(sessionId: string, host: string, ...units: string[]): void {
  const file = fileFor(sessionId);
  if (!file) return;
  try {
    const hosts = read(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...hosts, [host]: [...(hosts[host] ?? []), ...units] }));
  } catch (error) {
    logger.warn(`Could not note the scope of session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The session's scopes, forgetting them: the caller ends them now. */
export function takeScoped(sessionId: string): ScopedUnits {
  const file = fileFor(sessionId);
  if (!file) return {};
  const hosts = read(file);
  fs.rmSync(file, { force: true });
  return hosts;
}
