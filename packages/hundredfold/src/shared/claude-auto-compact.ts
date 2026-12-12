/**
 * The `CLAUDE_CODE_AUTO_COMPACT_WINDOW` every Claude Code launch asks for: the gateway's own value, else 1M.
 *
 * The auto-compact trigger is a SEPARATE budget from the model's context window: it resolves from env > settings >
 * server client-data > per-model default, and that default sits well below the window on models whose window is 1M.
 * Left alone, long sessions compact far more often than the model requires, and a fork of one can be compacted on its
 * first turn. claude clamps this to the model's own max (`min(modelWindow, value)`) and only accepts
 * 100_000..1_000_000, so asking for 1M is safe for every model: a haiku-4-5 turn clamps back to its real 200K window.
 *
 * Launches that scrub or filter the inherited environment drop the gateway's `CLAUDE_CODE_*` variables, so each one
 * sets this explicitly rather than relying on inheritance.
 */
export function claudeAutoCompactWindow(gatewayEnv: NodeJS.ProcessEnv = process.env): string {
  return gatewayEnv.CLAUDE_CODE_AUTO_COMPACT_WINDOW || "1000000";
}
