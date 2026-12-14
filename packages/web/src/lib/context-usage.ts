/**
 * The one rule for turning "tokens used / window" into a label, a fill and a
 * threshold colour. The model picker's context footer and the composer's context
 * meter both read it, so they agree on the thresholds for "nearly full". They
 * can still show different figures: the meter's window and auto-compact budget
 * come from the gateway (which resolves `[1m]` models), while the footer reads
 * the registry's window and has no budget.
 */

/** Round a token count to a compact string (23148 → "23k", 980 → "980", 1_048_576 → "1M"). */
export function fmtK(n: number): string {
  // Pick the unit from the rounded figure, so 999_999 reads "1M", never "1000k".
  if (Math.round(n / 1000) >= 1000) return `${String(Math.round(n / 100_000) / 10)}M`
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
}

/** Fraction of the scale (the auto-compact budget, else the window) at which the meter turns amber / red. */
export const CONTEXT_WARN_PCT = 0.75
export const CONTEXT_DANGER_PCT = 0.9

export interface ContextUsage {
  /** Tokens used on the most recent turn (0 for a fresh chat). */
  tokens: number
  /** The model's context window in tokens (0 when unknown and the scale is a budget). */
  window: number
  /** What the meter measures against: the enabled auto-compact budget when there is one, else the window. */
  scale: number
  /** True when `scale` is the auto-compact budget, i.e. the meter reads "how far to compacting". */
  budgeted: boolean
  /** Fraction of the scale used, clamped to [0,1] for the bar. */
  pct: number
  /** Raw (un-clamped) fraction, for the percentage: a long turn can pass its budget. */
  rawPct: number
  /** True when the turn exceeded the scale. */
  over: boolean
  /** Threshold colour (orange ≥75% of the scale, red ≥90%/over), else undefined. */
  color?: string
  /** Compact "23k / 200k" label. Over a window it reads ">200k / 200k"; over a budget it keeps the real figure ("412k / 400k"). */
  label: string
}

function thresholdColor(rawPct: number): string | undefined {
  if (rawPct >= CONTEXT_DANGER_PCT) return 'var(--system-red)'
  return rawPct >= CONTEXT_WARN_PCT ? 'var(--system-orange)' : undefined
}

/**
 * Pure formatting for the context meters. With an enabled auto-compact `budget` the scale is the budget, so the
 * figures say how close the session is to compacting; without one it is the model window. Returns null only when
 * there is no scale; a null/0 token count is a valid fresh-chat state (tokens 0).
 */
export function formatContextUsage(
  contextTokens: number | null | undefined,
  window: number | null | undefined,
  budget?: number | null,
): ContextUsage | null {
  const budgeted = !!budget && budget > 0
  const scale = budgeted ? budget : window
  if (!scale || scale <= 0) return null
  const tokens = contextTokens && contextTokens > 0 ? contextTokens : 0
  const rawPct = tokens / scale
  const over = tokens > scale
  return {
    tokens, window: window && window > 0 ? window : 0, scale, budgeted, over, rawPct,
    pct: Math.min(rawPct, 1),
    color: thresholdColor(rawPct),
    label: usageLabel(tokens, scale, over && !budgeted),
  }
}

/** Over a window the figure is capped (">200k / 200k"); over a budget it stays real, since a turn can pass it. */
function usageLabel(tokens: number, scale: number, capped: boolean): string {
  return capped ? `>${fmtK(scale)} / ${fmtK(scale)}` : `${fmtK(tokens)} / ${fmtK(scale)}`
}

/** "1h", "20m", "1h 20m", "45s": a span of seconds in at most two units. */
export function fmtDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  if (seconds < 60) return `${seconds}s`
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours === 0) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`
}
