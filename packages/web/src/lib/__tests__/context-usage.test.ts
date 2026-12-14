import { describe, it, expect } from 'vitest'
import { fmtDuration, fmtK, formatContextUsage } from '../context-usage'

describe('fmtK', () => {
  it('rounds thousands to a compact k string', () => {
    expect(fmtK(23148)).toBe('23k')
    expect(fmtK(258400)).toBe('258k')
    expect(fmtK(200000)).toBe('200k')
  })
  it('leaves sub-1000 counts as plain numbers', () => {
    expect(fmtK(980)).toBe('980')
    expect(fmtK(0)).toBe('0')
  })
  it('writes a million-token window as M', () => {
    expect(fmtK(1_000_000)).toBe('1M')
    expect(fmtK(1_048_576)).toBe('1M')
    expect(fmtK(1_500_000)).toBe('1.5M')
    expect(fmtK(999_400)).toBe('999k')
    expect(fmtK(999_499)).toBe('999k')
    expect(fmtK(999_500)).toBe('1M')
    expect(fmtK(999_999)).toBe('1M')
  })
})

describe('formatContextUsage', () => {
  it('returns null when the context window is unknown', () => {
    expect(formatContextUsage(50000, undefined)).toBeNull()
    expect(formatContextUsage(50000, 0)).toBeNull()
  })

  it('formats tokens / window with a spaced compact label', () => {
    const u = formatContextUsage(50000, 258400)!
    expect(u.label).toBe('50k / 258k')
    expect(u.over).toBe(false)
    expect(u.color).toBeUndefined()
    expect(u.pct).toBeCloseTo(50000 / 258400, 5)
  })

  it('treats a fresh chat (null / 0 tokens) as empty, not an error', () => {
    const a = formatContextUsage(null, 200000)!
    expect(a.tokens).toBe(0)
    expect(a.pct).toBe(0)
    expect(a.over).toBe(false)
    const b = formatContextUsage(0, 200000)!
    expect(b.tokens).toBe(0)
    expect(b.pct).toBe(0)
  })

  it('flags the orange threshold at >=75% full', () => {
    const u = formatContextUsage(200000, 258400)! // ~77%
    expect(u.color).toBe('var(--system-orange)')
  })

  it('flags the red threshold at >=90% full', () => {
    const u = formatContextUsage(240000, 258400)! // ~93%
    expect(u.color).toBe('var(--system-red)')
  })

  it('caps an over-window context and marks it over', () => {
    const u = formatContextUsage(494290, 258400)!
    expect(u.over).toBe(true)
    expect(u.pct).toBe(1)
    expect(u.label).toBe('>258k / 258k')
    expect(u.color).toBe('var(--system-red)')
  })

  describe('against an auto-compact budget', () => {
    it('measures against the budget, not the window', () => {
      const u = formatContextUsage(312_000, 1_000_000, 400_000)!
      expect(u.label).toBe('312k / 400k')
      expect(u.scale).toBe(400_000)
      expect(u.budgeted).toBe(true)
      expect(u.window).toBe(1_000_000)
      expect(Math.round(u.rawPct * 100)).toBe(78)
      expect(u.color).toBe('var(--system-orange)')
    })

    it('turns amber at 75% and red at 90% of the budget', () => {
      expect(formatContextUsage(299_999, 1_000_000, 400_000)!.color).toBeUndefined()
      expect(formatContextUsage(300_000, 1_000_000, 400_000)!.color).toBe('var(--system-orange)')
      expect(formatContextUsage(359_999, 1_000_000, 400_000)!.color).toBe('var(--system-orange)')
      expect(formatContextUsage(360_000, 1_000_000, 400_000)!.color).toBe('var(--system-red)')
    })

    it('shows the real figure past the budget, red, with the bar full', () => {
      const u = formatContextUsage(412_000, 1_000_000, 400_000)!
      expect(u.label).toBe('412k / 400k')
      expect(Math.round(u.rawPct * 100)).toBe(103)
      expect(u.pct).toBe(1)
      expect(u.over).toBe(true)
      expect(u.color).toBe('var(--system-red)')
    })

    it('still reads when the window is unknown', () => {
      expect(formatContextUsage(100_000, null, 400_000)!.label).toBe('100k / 400k')
    })

    it('measures against the window without a budget', () => {
      expect(formatContextUsage(135_000, 1_000_000, null)!.label).toBe('135k / 1M')
      expect(formatContextUsage(135_000, 1_000_000, 0)!.budgeted).toBe(false)
    })
  })
})

describe('fmtDuration', () => {
  it('writes a span in at most two units', () => {
    expect(fmtDuration(3600)).toBe('1h')
    expect(fmtDuration(4800)).toBe('1h 20m')
    expect(fmtDuration(300)).toBe('5m')
    expect(fmtDuration(90)).toBe('1m 30s')
    expect(fmtDuration(45)).toBe('45s')
    expect(fmtDuration(7200 + 59)).toBe('2h')
  })
})
