import { ensureSessionCapability, HUNDREDFOLD_SESSION_CAPABILITY_ENV, HUNDREDFOLD_SESSION_ID_ENV } from "../mcp/identity.js";
import { isHeldSession } from "./held/held-sessions.js";

/**
 * What a session's own processes are told about who they are: its id and, beside it, the gateway's proof of that id
 * (`mcp/identity.ts`), for a route that asks for more than the bearer token every shell holds. The proof adds no
 * authority: it says which session is asking, and works for that session alone.
 *
 * Every engine takes the two from here, so that neither is set without the other. A held session has no shell and is
 * given the id only; its `hundredfold` server is given its identity on its own spec.
 *
 * For an environment only. On a remote host they go in the 0600 file the launch sources, never on a command line.
 */
export function sessionIdentityEnv(sessionId: string | undefined, opts: { held?: boolean } = {}): Record<string, string> {
  if (!sessionId) return {};
  const id = { [HUNDREDFOLD_SESSION_ID_ENV]: sessionId };
  if (opts.held || isHeldSession(sessionId)) return id;
  return { ...id, [HUNDREDFOLD_SESSION_CAPABILITY_ENV]: ensureSessionCapability(sessionId) };
}
