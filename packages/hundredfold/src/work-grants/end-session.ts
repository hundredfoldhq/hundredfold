/**
 * Ends the scopes of a session that was stopped, cleaned up or deleted, on the hosts its starts asked for them
 * (contracts/host.md, "Units"). That ends everything left in them, a server the agent detached included. Closing an
 * idle terminal does not come here.
 */
import { stopRemoteUnits } from "../engines/remote-stage.js";
import { logger } from "../shared/logger.js";
import type { Session } from "../shared/types.js";
import { recordScoped, takeScoped } from "./scoped-sessions.js";
import { stopSessionScopes } from "./session-scope.js";

async function endOn(sessionId: string, host: string, units: string[]): Promise<void> {
  if (host === "local") return stopSessionScopes(units);
  // A host that could not be asked is asked again at the session's next stop.
  if (!(await stopRemoteUnits(host, units))) recordScoped(sessionId, host, ...units);
}

/** Never fails and is not waited for: a stop or a deletion goes ahead whatever a host says. */
export function endSessionAllowance(session: Session): void {
  const scoped = Object.entries(takeScoped(session.id));
  void Promise.all(scoped.map(([host, units]) => endOn(session.id, host, units))).catch((error: unknown) => {
    logger.warn(`Could not end the scope of session ${session.id}: ${error instanceof Error ? error.message : String(error)}`);
  });
}
