import type { ContextUsageWire } from './api-context-usage'

/**
 * Whether the next message will compact the session first because its prompt cache has gone cold. This is the
 * gateway's cold trigger (`coldCacheVerdict` in `sessions/auto-compaction.ts`), applied to what its
 * `context-usage` answer carries: the last turn's context is at least `minContextTokens`, and the engine has
 * been idle at least `cacheWindowSeconds`, measured from `autoCompact.lastActivityAt`, the clock the trigger
 * reads. Change the rule there and here together; both tests carry the same table.
 *
 * Returns how long the engine has been idle, or null when the next message will not compact it for that reason.
 */
export function coldIdleMs(data: ContextUsageWire, now: number): number | null {
  const cold = data.autoCompact.coldTrigger
  if (!cold?.enabled) return null
  const tokens = data.contextTokens
  if (tokens == null || tokens < cold.minContextTokens) return null
  if (!data.autoCompact.lastActivityAt) return null
  const last = new Date(data.autoCompact.lastActivityAt).getTime()
  if (!Number.isFinite(last)) return null
  const idleMs = now - last
  return idleMs >= cold.cacheWindowSeconds * 1000 ? idleMs : null
}
