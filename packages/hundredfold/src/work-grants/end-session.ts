/**
 * Ends the scopes of a session that was stopped, cleaned up or deleted, on the hosts its starts asked for them
 * (contracts/host.md, "Units"). That ends everything left in them, a server the agent detached included. Closing an
 * idle terminal does not come here.
 */
import { askRemoteUnits } from "../engines/remote-stage.js";
import { logger } from "../shared/logger.js";
import type { Session } from "../shared/types.js";
import { forgetScopes, scopesOf } from "./scoped-sessions.js";
import { askLocalUnits, type UnitsQuestion } from "./session-scope.js";

/** Which of `units` the host has. Null, or a rejection, when it could not be asked or could not do it. */
const ask = (host: string, question: UnitsQuestion, units: readonly string[]): Promise<string[] | null> =>
  host === "local" ? askLocalUnits(question, units) : askRemoteUnits(host, question, units);

/** Scopes that could not be ended stay noted, for the session's next stop. */
async function endOn(sessionId: string, host: string, units: string[], after: Promise<void> | null): Promise<void> {
  if (after) await after;
  if (await ask(host, "stop", units)) forgetScopes(sessionId, host, units);
}

function warn(sessionId: string, error: unknown): void {
  logger.warn(`Could not end the scope of session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
}

/**
 * Never fails and is not waited for: a stop or a deletion goes ahead whatever a host says. The scopes are the ones asked for
 * by now, also where `after` has their end wait for an engine to finish: a start made meanwhile keeps its own.
 */
export function endSessionAllowance(session: Session, after: Promise<void> | null = null): void {
  for (const [host, units] of Object.entries(scopesOf(session.id))) {
    endOn(session.id, host, units, after).catch((error: unknown) => warn(session.id, error));
  }
}

/** Forgets those of `units` that have ended by themselves. */
export async function forgetEnded(sessionId: string, host: string, units: string[]): Promise<void> {
  const loaded = await ask(host, "list", units);
  if (loaded) forgetScopes(sessionId, host, units.filter((unit) => !loaded.includes(unit)));
}
