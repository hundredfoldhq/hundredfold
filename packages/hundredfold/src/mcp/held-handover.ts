import { gatewayRequest, type HundredfoldMcpContext } from "./toolkit.js";

/** Set in the environment of the gateway's server for a session whose message waits for its tools (sessions/held/handover.ts). */
export const ANNOUNCE_TOOLS_ENV = "HUNDREDFOLD_ANNOUNCE_TOOLS";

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
