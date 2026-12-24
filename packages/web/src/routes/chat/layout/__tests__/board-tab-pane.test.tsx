import { act, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useBoardTabs } from '../../use-layout-tab-openers'
import { SplitChatGrid, SplitGridContext } from '../split-chat-grid'
import { emptySplitLayout, openDocTab, paneKeysFromLayout, replaceDocTab, showTab, type SplitLayout } from '../split-layout'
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
let select: (tabId: string) => void
function Grid({ start }: { start: SplitLayout }) {
  const [layout, setLayout] = useState(start)
  const split = { layout, focusPane: vi.fn() } as unknown as SplitLayoutControls
  // The page's own wiring of a board's swap, over this layout.
  const boards = useBoardTabs({
    split,
    openBoardTab: (tabId: string) => setLayout((current) => openDocTab(current, null, tabId)),
    replaceBoardTab: (from: string, to: string) => setLayout((current) => replaceDocTab(current, from, to)),
  } as unknown as Parameters<typeof useBoardTabs>[0], () => {})
  swap = (from, to) => boards.replace(from, to, '')
  select = (tabId) => setLayout((current) => showTab(current, tabId))
  const keys = paneKeysFromLayout(layout)
  return (
    <SplitGridContext.Provider value={{ split, sessionForKey: (key) => key }}>
      <SplitChatGrid sessionIds={keys} focusedId={keys[0]} width={1440} height={900} onFocus={vi.fn()} renderPane={() => null} />
    </SplitGridContext.Provider>
  )
}

const board = () => screen.getByTestId('board').textContent

describe('a board tab that changes board in a pane with no chat', () => {
  it('keeps the board that was on screen', async () => {
    render(<Grid start={openDocTab(emptySplitLayout(), null, 'board:platform')} />)
    await screen.findByTestId('board')
    const [mount] = board()!.split(' ')
    act(() => swap('board:platform', 'board:everything'))
    expect(board()).toBe(`${mount} board:everything`)
  })

  it('draws another board for another tab, never the one the first was drawn on', async () => {
    const start = openDocTab(openDocTab(emptySplitLayout(), null, 'board:attention'), null, 'board:growth')
    render(<Grid start={start} />)
    await screen.findByTestId('board')
    const [growth] = board()!.split(' ')
    act(() => select('board:attention'))
    const [attention] = board()!.split(' ')
    expect(attention).not.toBe(growth)
    // Bringing an open tab forward by a change of board is a selection too.
    act(() => swap('board:attention', 'board:growth'))
    expect(board()).toMatch(/ board:growth$/)
    expect(board()!.split(' ')[0]).not.toBe(attention)
  })
})
