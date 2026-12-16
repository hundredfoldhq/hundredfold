import type { SpendLedger } from "../engines/claude-between-turns.js";
import { readCostMark } from "../sessions/cost-marks.js";
import { getSession, recordTurnAccounting } from "../sessions/registry.js";
import { notifyLateTurnCost } from "../sessions/settled-listeners.js";
import { initDb } from "../shared/db.js";
import type { GatewayEmit } from "../shared/gateway-events.js";

/** What Claude sessions spent, kept in the session registry. Recorded as Claude's even when the session has since moved to another engine. */
export function claudeSpendLedger(emit: GatewayEmit): SpendLedger {
  return {
    mark: (sessionId, conversation) => readCostMark(initDb(), sessionId, conversation),
    turnOpen: (sessionId) => getSession(sessionId)?.status === "running",
    record: (sessionId, { account, ...cost }) => {
      if (!getSession(sessionId)) return true; // deleted: there is no cost to add to
      // The login the process was started on, not the one the session runs on by now.
      const recorded = recordTurnAccounting(sessionId, { ...cost, engine: "claude", ...(account ? { login: { engine: "claude", account } } : {}) });
      if (!recorded) return false;
      emit("session:updated", { sessionId });
      notifyLateTurnCost(sessionId);
      return true;
    },
  };
}
