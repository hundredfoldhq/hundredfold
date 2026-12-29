/**
 * Which sessions were started inside a scope, and on which hosts. A stop or a deletion reads it, so that the scope
 * is ended even when work grants were switched off since the start, or the gateway restarted. Nothing is written
 * for a start that asked for no scope.
 */
import fs from "node:fs";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";

/** Host (`local` or a remote destination) to the gateway id its scopes there are named with. */
type Hosts = Record<string, string>;

const fileFor = (sessionId: string): string | null =>
  /^[\w-]+$/.test(sessionId) ? path.join(HUNDREDFOLD_HOME, "work-grants", "scopes", `${sessionId}.json`) : null;

function read(file: string): Hosts {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as Hosts;
  } catch {
    return {};
  }
}

/** Never fails: a start is not held up by the record of it. */
export function recordScoped(sessionId: string, host: string, gateway: string): void {
  const file = fileFor(sessionId);
  if (!file) return;
  try {
    const hosts = read(file);
    if (hosts[host] === gateway) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...hosts, [host]: gateway }));
  } catch (error) {
    logger.warn(`Could not note the scope of session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Where the session has scopes, forgetting it: the caller ends them now. */
export function takeScoped(sessionId: string): Hosts {
  const file = fileFor(sessionId);
  if (!file) return {};
  const hosts = read(file);
  fs.rmSync(file, { force: true });
  return hosts;
}
