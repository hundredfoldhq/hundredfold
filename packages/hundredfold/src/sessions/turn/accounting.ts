import type { EngineResult } from "../../shared/types.js";
import type { TurnAccounting } from "../registry.js";

/** What to record of a result, and the model it ran on. */
export function accountingOf(result: EngineResult, model: string | undefined): TurnAccounting {
  const { cost, numTurns, unpricedTurns, costMark } = result;
  return { cost, numTurns, unpricedTurns, ...(costMark ? { costMark } : {}), ...(model ? { model } : {}) };
}
