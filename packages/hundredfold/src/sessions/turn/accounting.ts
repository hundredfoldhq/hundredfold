import type { EngineResult } from "../../shared/types.js";
import { recordTurnAccounting, type TurnAccounting } from "../registry.js";

/**
 * Records what a run spent before a usage limit, or another failure the turn moves on from, cut it off. The turn goes on
 * elsewhere and has its receipt there, so this counts no turn. Nothing is recorded of a run that was refused outright.
 */
export function recordCutOffSpend(sessionId: string, result: EngineResult, ran: { engine?: string; model?: string }): void {
  const { cost, unpricedTurns, usage } = result;
  if (!cost && !unpricedTurns && !usage?.length) return;
  recordTurnAccounting(sessionId, { ...accountingOf(result, ran.model), ...(ran.engine ? { engine: ran.engine } : {}) });
}

/** What to record of a result, and the model it ran on. */
export function accountingOf(result: EngineResult, model: string | undefined): TurnAccounting {
  const { cost, numTurns, unpricedTurns, costMark, usage, runMs, login } = result;
  return {
    cost, numTurns, unpricedTurns,
    ...(costMark ? { costMark } : {}),
    ...(usage ? { usage } : {}),
    ...(runMs === undefined ? {} : { durationMs: runMs }),
    ...(login ? { login } : {}),
    ...(model ? { model } : {}),
  };
}
