import { afterEach, describe, it, expect, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import type { ContextUsageWire } from '@/lib/api-context-usage'
import { usageFixture } from '@/components/chat/session-status/__tests__/fixtures'
import { api, contextBody, renderContext, serve, useContextTestEnvironment } from './context-window-harness'

vi.mock('@/lib/api-context-usage', () => ({
  contextUsageApi: { getContextUsage: vi.fn(), compactSession: vi.fn() },
}))

useContextTestEnvironment()

const NOW = Date.parse('2026-09-29T12:00:00Z')
const COLD = { enabled: true, minContextTokens: 100_000, cacheWindowSeconds: 3600 }
const idleFor = (seconds: number) => new Date(NOW - seconds * 1000).toISOString()
const serveIdle = (idleSeconds: number, over: Partial<ContextUsageWire> = {}) => serve(usageFixture({
  contextTokens: 150_000,
  contextWindow: 1_000_000,
  autoCompact: { enabled: true, budgetTokens: 400_000, coldTrigger: COLD, lastActivityAt: idleFor(idleSeconds) },
  ...over,
}))

afterEach(() => { vi.useRealTimers() })

describe('the idle notice', () => {
  it('says how long the session has been idle and that it compacts before the next message', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    serveIdle(80 * 60)
    renderContext()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await contextBody()
    expect(screen.getByTestId('context-idle-notice').textContent).toBe('Idle 1h 20m · compacts before your next message')
  })

  it('stays out while the cache is warm', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    serveIdle(10 * 60)
    renderContext()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await contextBody()
    expect(screen.queryByTestId('context-idle-notice')).toBeNull()
  })

  it('appears without a reload as time passes, and keeps counting', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    serveIdle(3600 - 40)
    renderContext()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await contextBody()
    expect(screen.queryByTestId('context-idle-notice')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.getByTestId('context-idle-notice').textContent).toBe('Idle 1h · compacts before your next message')
    await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60_000) })
    expect(screen.getByTestId('context-idle-notice').textContent).toContain('Idle 1h 20m')
  })

  it('stays out of the way of a running turn, whose idle clock is about to move', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    serveIdle(80 * 60)
    renderContext({ loading: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await contextBody()
    expect(screen.queryByTestId('context-idle-notice')).toBeNull()
  })

  it('waits, after a turn ends, for an answer whose idle clock has moved', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    serveIdle(80 * 60)
    const view = renderContext({ loading: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await contextBody()
    // The turn ends; the answer in hand is still the one from before it, carrying the old clock.
    view.update({ loading: false })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(screen.queryByTestId('context-idle-notice')).toBeNull()
    // The refetch lands with the clock moved by the turn: warm, so still no notice.
    api.getContextUsage.mockResolvedValue(usageFixture({
      contextTokens: 150_000, contextWindow: 1_000_000,
      autoCompact: { enabled: true, budgetTokens: 400_000, coldTrigger: COLD, lastActivityAt: idleFor(1) },
    }))
    await view.client.invalidateQueries()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(screen.queryByTestId('context-idle-notice')).toBeNull()
  })

  it('stays out when the cold trigger is off or the session is short', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    serveIdle(80 * 60, { autoCompact: { enabled: false, budgetTokens: null, coldTrigger: { ...COLD, enabled: false }, lastActivityAt: idleFor(80 * 60) } })
    const view = renderContext()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await contextBody()
    expect(screen.queryByTestId('context-idle-notice')).toBeNull()
    view.unmount()
    serveIdle(80 * 60, { contextTokens: 99_999 })
    renderContext()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await contextBody()
    expect(screen.queryByTestId('context-idle-notice')).toBeNull()
  })
})
