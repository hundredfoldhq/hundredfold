import { NAMED_SESSION_HEADER } from "../mcp/identity.js";
import { getSession } from "../sessions/registry.js";
import { hasGatewayBearerAuth } from "./auth.js";
import { headerString, type CallerIdentity } from "./session-comm-guards.js";

type Headers = Record<string, string | string[] | undefined>;

/**
 * The session a call with the gateway's token says it comes from, where it does not prove it. Such a call stays the
 * operator's in everything it may do and read: a name nobody checked must open nothing. What it does is close: the
 * private marks of the session it names go with what the call hands on, and it takes the marks of what it is given.
 *
 * Only beside the token, which is what a session's shell holds. A signed-in person who sends the header names nobody.
 */
export function namedSessionOf(headers: Headers, gatewayAuthToken: string | undefined): string | undefined {
  const named = headerString(headers[NAMED_SESSION_HEADER]);
  return named && hasGatewayBearerAuth(headers, gatewayAuthToken) && getSession(named) ? named : undefined;
}

/** The caller, with the session it names where it is the operator's token that does. */
export function withNamedSession(caller: CallerIdentity, headers: Headers, gatewayAuthToken: string | undefined): CallerIdentity {
  if (caller.kind !== "operator") return caller;
  const namedSession = namedSessionOf(headers, gatewayAuthToken);
  return namedSession ? { ...caller, namedSession } : caller;
}

/** Whose private marks a call carries: the session that proved itself, or the one the operator's token came with. */
export function marksSessionOf(caller: CallerIdentity): string | undefined {
  if (caller.kind === "session") return caller.callerId;
  return caller.kind === "operator" ? caller.namedSession : undefined;
}
