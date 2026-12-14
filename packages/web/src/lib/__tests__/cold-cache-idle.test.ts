import { describe, expect, it } from 'vitest'
import { usageFixture } from '@/components/chat/session-status/__tests__/fixtures'
import { coldIdleMs } from '../cold-cache-idle'

/**
 * The idle notice's rule, pinned from the web's side. The gateway decides the same thing in
 * `coldCacheVerdict` (`sessions/auto-compaction.ts`) from the same inputs; its test
 * (`session-context-usage-api.test.ts`, "the cold trigger's inputs") carries this table too. Change one, change both.
 */
const NOW = Date.parse('2026-09-29T12:00:00Z')
const idleFor = (seconds: number) => new Date(NOW - seconds * 1000).toISOString()
const COLD = { enabled: true, minContextTokens: 100_000, cacheWindowSeconds: 3600 }
const wire = (tokens: number | null, lastActivityAt: string | null, coldTrigger: typeof COLD | null = COLD) =>
  usageFixture({ contextTokens: tokens, autoCompact: { enabled: true, budgetTokens: 400_000, coldTrigger, lastActivityAt } })

describe('coldIdleMs', () => {
  it.each([
    ['a long session idle past the window', 150_000, 2 * 3600, true],
    ['exactly at the context threshold and the window', 100_000, 3600, true],
    ['one token under the context threshold', 99_999, 2 * 3600, false],
    ['one second inside the window', 100_000, 3599, false],
  ])('%s', (_name, tokens, idleSeconds, cold) => {
    const idle = coldIdleMs(wire(tokens, idleFor(idleSeconds)), NOW)
    expect(idle !== null).toBe(cold)
    if (cold) expect(idle).toBe(idleSeconds * 1000)
  })

  it('is silent when nothing records the idle clock, the size is unknown, or the clock does not parse', () => {
    expect(coldIdleMs(wire(150_000, null), NOW)).toBeNull()
    expect(coldIdleMs(wire(null, idleFor(7200)), NOW)).toBeNull()
    expect(coldIdleMs(wire(150_000, 'not a time'), NOW)).toBeNull()
  })

  it('is silent when the trigger is off or the engine has none', () => {
    expect(coldIdleMs(wire(150_000, idleFor(7200), { ...COLD, enabled: false }), NOW)).toBeNull()
    expect(coldIdleMs(wire(150_000, idleFor(7200), null), NOW)).toBeNull()
  })

  it('reads the trigger\'s own window, not a fixed hour', () => {
    const short = { ...COLD, cacheWindowSeconds: 300 }
    expect(coldIdleMs(wire(150_000, idleFor(299), short), NOW)).toBeNull()
    expect(coldIdleMs(wire(150_000, idleFor(300), short), NOW)).toBe(300_000)
  })
})
