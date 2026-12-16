import type { EngineResult } from "../../shared/types.js";
import { CHAT_STOPPED, closeHeldChat, TRY_LATER } from "./failure.js";

/**
 * Runs a held session's turn once, and once more when the only fault was that the gateway's tools had not arrived (an
 * engine that is slow, not one that is loose), on a fresh process. A loose finding closes the chat. After a second
 * missing one the person is told to try later, and the chat stays open.
 */
export async function runHeldTurn(sessionId: string, run: () => Promise<EngineResult>): Promise<EngineResult> {
  let result = await run();
  if (result.held?.kind === "missing") result = await run();
  const violation = result.held;
  if (!violation) return result;
  const { held: _held, ...rest } = result;
  if (violation.kind === "loose") {
    closeHeldChat(sessionId, violation);
    return { ...rest, result: "", error: CHAT_STOPPED };
  }
  return { ...rest, result: "", error: TRY_LATER };
}
