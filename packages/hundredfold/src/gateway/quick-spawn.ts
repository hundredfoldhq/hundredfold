import { effortLevelsForModel } from "../shared/models.js";
import type { HundredfoldConfig } from "../shared/types.js";
import type { SpawnSessionInput } from "./spawn-session.js";

/**
 * What the quick preset makes of a spawn (research R11): `apps.sessions.quickModel` (the default engine's smallest, which
 * is `haiku` on Claude) at low effort where the model has levels, and no employee. Any other spawn is left as it is.
 */
export function quickSpawnInput(config: HundredfoldConfig, input: SpawnSessionInput): SpawnSessionInput {
  if (!input.quick) return input;
  const engine = config.engines.default;
  const model = config.apps?.sessions?.quickModel ?? (engine === "claude" ? "haiku" : undefined);
  const low = effortLevelsForModel(config, engine, model).includes("low");
  return { ...input, employee: null, model, effortLevel: low ? "low" : undefined };
}
