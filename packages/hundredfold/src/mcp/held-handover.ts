import type { ResolvedMcpConfig } from "../shared/types.js";
import { gatewayRequest, type HundredfoldMcpContext } from "./toolkit.js";

/** Set in the environment of the gateway's server for a session whose message waits for its tools (sessions/held/handover.ts). */
export const ANNOUNCE_TOOLS_ENV = "HUNDREDFOLD_ANNOUNCE_TOOLS";

/**
 * Whether one of these servers will say when it has served its tools. A message waits only for a server that does, so this
 * and not the kind of session decides it: a later turn of the same session can be given the ordinary server.
 */
export function announcesTools(resolved: ResolvedMcpConfig | undefined): boolean {
  return Object.values(resolved?.mcpServers ?? {}).some((spec) => "env" in spec && spec.env?.[ANNOUNCE_TOOLS_ENV] === "1");
}

/** Where the server says it has answered the engine's list of tools. */
export const TOOLS_SERVED_PATH = "/api/internal/held/tools-served";

/** Tells the gateway the engine has its tools. A failure is only logged: the message then waits and is refused. */
export async function announceToolsServed(ctx: HundredfoldMcpContext, log: (message: string) => void): Promise<void> {
  try {
    const { status } = await gatewayRequest(ctx, "POST", TOOLS_SERVED_PATH, {});
    if (status !== 200) log(`the gateway did not take the note that the tools were served (${status})`);
  } catch (err) {
    log(`could not tell the gateway that the tools were served: ${err instanceof Error ? err.message : String(err)}`);
  }
}
