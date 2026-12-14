import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

const getSession = vi.fn()
vi.mock('@/lib/api', () => ({
  api: { getSession: (id: string, options?: unknown) => getSession(id, options) },
}))

import { useCommittedSelection } from '../selection-commit'
import { __clearLiveSessionSnapshotCacheForTests } from '@/hooks/use-live-session'

/** Each chat's transcript answers only when the test says so, as a slow gateway does. */
const pending = new Map<string, () => void>()
function answer(id: string) {
  return act(async () => {
    pending.get(id)?.()
    pending.delete(id)
    await Promise.resolve()
  })
}

function render(initial: string | null) {
  return renderHook(({ selectedId }) => useCommittedSelection(selectedId, false), { initialProps: { selectedId: initial } })
}

describe('the selection a held pane waits for (heldId)', () => {
  beforeEach(() => {
    __clearLiveSessionSnapshotCacheForTests()
    pending.clear()
    getSession.mockReset()
    getSession.mockImplementation((id: string) => new Promise((resolve) => {
      pending.set(id, () => resolve({ id, status: 'idle', messages: [] }))
    }))
  })

  it('is the URL\'s selection while the pane is held on the chat before it, and nothing once it commits', async () => {
    const hook = render('a')
    expect(hook.result.current).toMatchObject({ committedId: 'a', heldId: null })

    hook.rerender({ selectedId: 'b' })
    expect(hook.result.current).toMatchObject({ committedId: 'a', heldId: 'b' })

    await answer('b')
    expect(hook.result.current).toMatchObject({ committedId: 'b', heldId: null })
  })

  it('is nothing while a commit is ahead of the URL, and a later return to the chat it left is held as any other', async () => {
    const hook = render('a')
    act(() => hook.result.current.commitWithoutHold('e'))
    expect(hook.result.current).toMatchObject({ committedId: 'e', heldId: null })

    hook.rerender({ selectedId: 'e' })
    expect(hook.result.current).toMatchObject({ committedId: 'e', heldId: null })

    hook.rerender({ selectedId: 'a' })
    expect(hook.result.current).toMatchObject({ committedId: 'e', heldId: 'a' })
    await answer('a')
    expect(hook.result.current).toMatchObject({ committedId: 'a', heldId: null })
  })

  it('is nothing for the composer, which nothing is held over', () => {
    const hook = render(null)
    hook.rerender({ selectedId: 'a' })
    expect(hook.result.current.heldId).toBeNull()
  })
})
