import { priceFor } from "./model-pricing.js";
import { opencodeModelCost } from "./opencode-catalogue.js";

/**
 * Whether a model is known to cost nothing: the gateway's own table says so (`ollama/*`), or opencode's catalogue states a price of 0 for it.
 * A model whose price is not known is not free, and neither is one that is merely missing from the catalogue now.
 */
export function isKnownFreeModel(model: string | undefined): boolean {
  if (!model) return false;
  const price = priceFor(model) ?? opencodeModelCost(model);
  return price !== undefined && price.input === 0 && price.output === 0;
}
