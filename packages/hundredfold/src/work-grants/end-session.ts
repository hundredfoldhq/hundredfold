/**
 * Ends the scopes of a session that was stopped, cleaned up or deleted, on the host it runs on
 * (contracts/host.md, "Units"). That ends everything left in them, a server the agent detached
 * included. Closing an idle terminal does not come here.
 */
import { stopRemoteUnits } from "../engines/remote-stage.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { sessionRemoteTarget } from "../sessions/session-account.js";
import { remoteScopeFor } from "../sessions/session-cwd.js";
import { logger } from "../shared/logger.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import type { HundredfoldConfig, Session } from "../shared/types.js";
import { sessionGrants, sessionGrantsConnected } from "./session-launch.js";
import { sessionScopePattern } from "./session-prelude.js";
import { stopSessionScopes } from "./session-scope.js";

/** The destination a session's engine runs on, or undefined for the gateway's own machine. */
function remoteDestination(session: Session, config: HundredfoldConfig): string | undefined {
  const employee = session.employee ? orgRegistry(config).get(session.employee) : undefined;
  const target = sessionRemoteTarget(employee, remoteScopeFor(config.remote, session), session);
  return isRemoteTarget(target) ? sshDestination(target) : undefined;
}

async function end(session: Session, config: () => HundredfoldConfig): Promise<void> {
  const destination = remoteDestination(session, config());
  const grants = sessionGrants(destination);
  if (!grants) return;
  if (destination === undefined) await stopSessionScopes(grants.gateway, session.id);
  else await stopRemoteUnits(destination, sessionScopePattern(grants.gateway, session.id));
}

/** Never fails and is not waited for: a stop or a deletion goes ahead whatever the host says. */
export function endSessionAllowance(session: Session, config: () => HundredfoldConfig): void {
  if (!sessionGrantsConnected()) return;
  void end(session, config).catch((error: unknown) => {
    logger.warn(`Could not end the scope of session ${session.id}: ${error instanceof Error ? error.message : String(error)}`);
  });
}
