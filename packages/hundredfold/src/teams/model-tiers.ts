import type { EngineRegistryEntry } from "../shared/types.js";

/** How strong a model a starter agent wants. A shipped team cannot name a model: it does not know what the home offers. */
export type ModelTier = "strong" | "standard" | "light";

/** Claude's model families, strongest first, and what to try for each tier: its own family, then stronger, then lighter. */
const CLAUDE_FAMILIES: Record<ModelTier, readonly string[]> = {
  strong: ["opus", "sonnet", "haiku"],
  standard: ["sonnet", "opus", "haiku"],
  light: ["haiku", "sonnet", "opus"],
};

/**
 * The Claude model for a tier, out of the ones this home's registry offers. Within a family the plain alias (`opus`) wins over a
 * dated id, because it follows new releases. A home that offers none of the families gets its own default.
 */
export function resolveTier(tier: ModelTier, claude: Pick<EngineRegistryEntry, "models" | "defaultModel"> | undefined): string | undefined {
  const ids = (claude?.models ?? []).map((model) => model.id);
  for (const family of CLAUDE_FAMILIES[tier]) {
    const match = ids.find((id) => id === family) ?? ids.find((id) => id.includes(family));
    if (match) return match;
  }
  return claude?.defaultModel || undefined;
}
