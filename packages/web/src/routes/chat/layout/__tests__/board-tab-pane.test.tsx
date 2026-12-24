import { act, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { SplitChatGrid, SplitGridContext } from '../split-chat-grid'
import { emptySplitLayout, openDocTab, paneKeysFromLayout, replaceDocTab, type SplitLayout } from '../split-layout'
import type { SplitLayoutControls } from '../use-split-working-set'

/* A pane with no chat is keyed by the tab it shows. A board's own tab that changes board is the same view moved on,
 * so its pane must not be drawn afresh: what is open in the board stays open. */

vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock('@/hooks/use-sessions', () => ({
  useRenamedTitles: () => ({}),
  useUpdateSession: () => ({ mutateAsync: vi.fn() }), useSessions: () => ({ data: [] }) }))
vi.mock('@/routes/todos/board/board-tab-name', () => ({ useBoardTabNames: () => (item: unknown) => item }))

let mounts = 0
vi.mock('@/routes/todos/board/board-tab-view', async () => {
  const { useState: useMountState } = await import('react')
  return {
    default: function Board({ tabId }: { tabId: string }) {
      const [mount] = useMountState(() => ++mounts)
      return <div data-testid="board">{`${mount} ${tabId}`}</div>
    },
  }
})

let swap: (from: string, to: string) => void
function Grid({ start }: { start: SplitLayout }) {
  const [layout, setLayout] = useState(start)
  swap = (from, to) => setLayout((current) => replaceDocTab(current, from, to))
  const split = { layout, focusPane: vi.fn() } as unknown as SplitLayoutControls
  const keys = paneKeysFromLayout(layout)
  return (
    <SplitGridContext.Provider value={{ split, sessionForKey: (key) => key }}>
      <SplitChatGrid sessionIds={keys} focusedId={keys[0]} width={1440} height={900} onFocus={vi.fn()} renderPane={() => null} />
    </SplitGridContext.Provider>
  )
}

describe('a board tab that changes board in a pane with no chat', () => {
  it('keeps the board that was on screen', async () => {
    render(<Grid start={openDocTab(emptySplitLayout(), null, 'board:platform')} />)
    expect((await screen.findByTestId('board')).textContent).toBe('1 board:platform')
    act(() => swap('board:platform', 'board:everything'))
    expect(screen.getByTestId('board').textContent).toBe('1 board:everything')
  })
})
