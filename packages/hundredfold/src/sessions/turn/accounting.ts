import { isKnownFreeModel } from "../../shared/known-free-model.js";
import type { EngineResult, TurnTokenUsage } from "../../shared/types.js";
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

/**
 * What a turn on a model known to be free costs, where the engine reported no figure: nothing, and that is known. opencode leaves
 * a turn's cost out when it is 0, which anywhere else is a price nobody could work out, so a free model's turn would count as
 * a turn of unknown cost and hold the member's employees. A cost the engine did report is left as it was.
 */
function costOfFreeModelTurn(result: EngineResult, model: string | undefined): Pick<TurnAccounting, "cost" | "usage"> {
  const { cost, usage } = result;
  if (!isKnownFreeModel(model) || cost) return { cost, ...(usage ? { usage } : {}) };
  const free = (entry: TurnTokenUsage): TurnTokenUsage => (entry.cost === undefined && isKnownFreeModel(entry.model ?? model) ? { ...entry, cost: 0 } : entry);
  return { cost: 0, ...(usage ? { usage: usage.map(free) } : {}) };
}

/** What to record of a result, and the model it ran on. */
export function accountingOf(result: EngineResult, model: string | undefined): TurnAccounting {
  const { numTurns, unpricedTurns, costMark, runMs, login } = result;
  return {
    ...costOfFreeModelTurn(result, model), numTurns, unpricedTurns,
    ...(costMark ? { costMark } : {}),
    ...(runMs === undefined ? {} : { durationMs: runMs }),
    ...(login ? { login } : {}),
    ...(model ? { model } : {}),
  };
}
