import type { HundredfoldConfig } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { shouldRequireGatewayAuth } from "./auth.js";

type GatewayOnly = Pick<HundredfoldConfig, "gateway">;

/** Say at start whether sign-in protects this gateway, and which setting turned it off when it does not. */
export function logSignInState(config: GatewayOnly, log: Pick<typeof logger, "info" | "warn"> = logger): void {
  if (shouldRequireGatewayAuth(config)) {
    log.info("Gateway auth enabled for privileged API and WebSocket routes");
    return;
  }
  const setting = config.gateway.authDisabled === true ? "gateway.authDisabled: true" : "gateway.authRequired: false";
  log.warn(
    `Sign-in is turned off (${setting}): anyone who can reach this gateway, including through a proxy or tunnel, `
    + "can use it without signing in. Remove that setting to require sign-in.",
  );
}

/** Whether a config reload turned sign-in on. */
export function signInTurnedOn(before: GatewayOnly, after: GatewayOnly): boolean {
  return !shouldRequireGatewayAuth(before) && shouldRequireGatewayAuth(after);
}

/**
 * Cut every open socket: those admitted while sign-in was off showed no credential, and nothing asks them again.
 * A client that holds one reconnects through the upgrade gate. `terminate`, not `close`, so nothing more is read.
 */
export function dropSockets(servers: ReadonlyArray<{ clients: Iterable<{ terminate(): void }> }>): void {
  for (const server of servers) for (const client of server.clients) client.terminate();
}
