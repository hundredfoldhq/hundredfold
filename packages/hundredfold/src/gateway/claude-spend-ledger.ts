import type { SpendLedger } from "../engines/claude-between-turns.js";
import { readCostMark } from "../sessions/cost-marks.js";
import { getSession, recordTurnAccounting } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import type { GatewayEmit } from "../shared/gateway-events.js";

/** What Claude sessions spent, kept in the session registry. Recorded as Claude's even when the session has since moved to another engine. */
export function claudeSpendLedger(emit: GatewayEmit): SpendLedger {
  return {
    mark: (sessionId) => readCostMark(initDb(), sessionId),
    turnOpen: (sessionId) => getSession(sessionId)?.status === "running",
    record: (sessionId, cost) => {
      recordTurnAccounting(sessionId, { ...cost, engine: "claude" });
      emit("session:updated", { sessionId });
    },
  };
}
