import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

/* A hold for a chat the page has since moved off. The warm-up of the chat it was moving to settles just as the
 * selection moves on (a board opened over the chat a moment after it was chosen), in the same batch: that chat is
 * no longer the selection, so the pane must not commit to it, not even for one render. Something following the
 * committed chat (the layout, which focuses it) would otherwise put it in front of whatever the reader went to. */

const live = vi.hoisted(() => ({
  pending: new Map<string, () => void>(),
  warm: new Set<string>(),
}))
vi.mock('@/hooks/use-live-session', () => ({
  prefetchLiveSessionSnapshot: vi.fn((id: string) => new Promise<void>((resolve) => { live.pending.set(id, () => { live.warm.add(id); resolve() }) })),
  readPrefetchedLiveSessionSnapshot: vi.fn((id: string) => (live.warm.has(id) ? { id } : null)),
}))

import { useCommittedSelection } from '../selection-commit'

describe('the pane\'s committed chat', () => {
  it('never commits a chat whose warm-up settles after the selection has moved off it', async () => {
    live.pending.clear()
    live.warm.clear()
    live.warm.add('b')
    const seen: Array<string | null> = []
    const heldIds: Array<string | null> = []
    const { result, rerender } = renderHook(({ selected }: { selected: string }) => {
      const selection = useCommittedSelection(selected, false)
      seen.push(selection.committedId)
      heldIds.push(selection.heldId)
      return selection
    }, { initialProps: { selected: 'b' } })
    expect(result.current.committedId).toBe('b')

    // A cold chat is chosen: the pane holds b while a warms.
    rerender({ selected: 'a' })
    expect(result.current.committedId).toBe('b')
    expect(result.current.heldId).toBe('a')
    expect(live.pending.has('a')).toBe(true)
    heldIds.length = 0

    // Its warm-up settles in the same batch as the selection moving back to b.
    await act(async () => {
      live.pending.get('a')!()
      await Promise.resolve()
      rerender({ selected: 'b' })
    })

    expect(result.current.committedId).toBe('b')
    expect(seen).not.toContain('a')
    // Nothing is held: the pane shows the selection, whatever the stale commit names.
    expect(heldIds.filter((id) => id !== null)).toEqual([])
  })

  it('still commits a held chat once it can paint while it is the selection', async () => {
    live.pending.clear()
    live.warm.clear()
    live.warm.add('b')
    const { result, rerender } = renderHook(({ selected }: { selected: string }) => useCommittedSelection(selected, false), { initialProps: { selected: 'b' } })
    rerender({ selected: 'a' })
    expect(result.current.committedId).toBe('b')
    await act(async () => {
      live.pending.get('a')!()
      await Promise.resolve()
    })
    expect(result.current.committedId).toBe('a')
  })

  it('holds the chat it showed, not the one before it, while the next cold chat warms', async () => {
    live.pending.clear()
    live.warm.clear()
    live.warm.add('b')
    const seen: Array<string | null> = []
    const { result, rerender } = renderHook(({ selected }: { selected: string }) => {
      const selection = useCommittedSelection(selected, false)
      seen.push(selection.committedId)
      return selection
    }, { initialProps: { selected: 'b' } })
    rerender({ selected: 'a' })
    await act(async () => {
      live.pending.get('a')!()
      await Promise.resolve()
    })
    expect(result.current.committedId).toBe('a')
    seen.length = 0

    rerender({ selected: 'c' })
    expect(live.pending.has('c')).toBe(true)
    expect(result.current.committedId).toBe('a')
    expect(seen).not.toContain('b')
  })
})
