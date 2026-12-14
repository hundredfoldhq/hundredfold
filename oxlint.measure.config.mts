// The floor with no grandfather list. Only `scripts/lint-baseline.mjs` uses it,
// to measure what the tree violates.
import config, { enforcement } from "./oxlint.config.mts"

export default { ...config, overrides: enforcement }
