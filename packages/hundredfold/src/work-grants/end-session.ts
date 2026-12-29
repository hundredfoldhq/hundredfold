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
import { takeScoped } from "./scoped-sessions.js";
import { sessionGrants, sessionGrantsConnected } from "./session-launch.js";
import { sessionScopePattern } from "./session-prelude.js";
import { stopSessionScopes } from "./session-scope.js";

/** The host a session's engine runs on: `local`, or a remote destination. */
function hostOf(session: Session, config: HundredfoldConfig): string {
  const employee = session.employee ? orgRegistry(config).get(session.employee) : undefined;
  const target = sessionRemoteTarget(employee, remoteScopeFor(config.remote, session), session);
  return isRemoteTarget(target) ? sshDestination(target) : "local";
}

/** Where to end scopes: what was noted at its starts, and what its host has now. */
function scopesOf(session: Session, config: () => HundredfoldConfig): [host: string, gateway: string][] {
  const hosts = takeScoped(session.id);
  if (sessionGrantsConnected()) {
    const host = hostOf(session, config());
    const grants = sessionGrants(host);
    if (grants) hosts[host] = grants.gateway;
  }
  return Object.entries(hosts);
}

async function end(session: Session, config: () => HundredfoldConfig): Promise<void> {
  await Promise.all(scopesOf(session, config).map(([host, gateway]) =>
    host === "local" ? stopSessionScopes(gateway, session.id) : stopRemoteUnits(host, sessionScopePattern(gateway, session.id))));
}

/** Never fails and is not waited for: a stop or a deletion goes ahead whatever the host says. */
export function endSessionAllowance(session: Session, config: () => HundredfoldConfig): void {
  void end(session, config).catch((error: unknown) => {
    logger.warn(`Could not end the scope of session ${session.id}: ${error instanceof Error ? error.message : String(error)}`);
  });
}
