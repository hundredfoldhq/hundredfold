import { beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { clearSubBoardTabState, readSubBoardTabState, writeSubBoardTabState } from '@/routes/todos/board/sub-board-tab-state'
import { closeSession, createSplitLayout, groupsOf, openDocTab, placeTab, type SplitLayout } from '../split-layout'
import { closeUserTab } from '../pinned-tabs'
import { openTodoBoardTab } from '../todos-tab'
import { todoBoardTabId, todoTabId } from '../tab-kind'
import { groupStripTabs, todoOfTab } from '../tab-groups'
import { useForgetClosedBoardTabs } from '../use-forget-closed-board-tabs'
import { useTodoBoardTabOpener } from '../use-todo-board-tab-opener'

const board = todoBoardTabId('ACM-7')
const tabsOf = (layout: SplitLayout) => groupsOf(layout).flatMap((group) => group.tabs)

describe('a sub-board tab\'s stored state goes with the tab', () => {
  beforeEach(() => {
    localStorage.clear()
    clearSubBoardTabState('ACM-7')
  })

  function host(initial: SplitLayout) {
    return renderHook(() => {
      const [layout, setLayout] = useState(initial)
      useForgetClosedBoardTabs(layout)
      return { layout, setLayout }
    })
  }

  it('clears it when the tab closes, whichever way the layout lost it', () => {
    const open = openTodoBoardTab(createSplitLayout(['a'], 'a'), 'ACM-7')
    const { result } = host(open)
    writeSubBoardTabState('ACM-7', { depth: 'all', search: 'status=open' })

    act(() => result.current.setLayout((current) => closeUserTab(current, board)))

    expect(tabsOf(result.current.layout)).not.toContain(board)
    expect(readSubBoardTabState('ACM-7')).toEqual({ depth: 'children', search: '' })
    expect(localStorage.getItem('hundredfold-sub-board-tab:ACM-7')).toBeNull()
  })

  it('keeps it when the chat beside the board closes: the board belongs to no chat', () => {
    const open = openTodoBoardTab(createSplitLayout(['a'], 'a'), 'ACM-7')
    const { result } = host(open)
    writeSubBoardTabState('ACM-7', { depth: 'all', search: '' })
    act(() => result.current.setLayout((current) => closeSession(current, 'a')))
    expect(tabsOf(result.current.layout)).toEqual([board])
    expect(readSubBoardTabState('ACM-7').depth).toBe('all')
  })

  it('keeps it while the tab moves between panes', () => {
    const two = openTodoBoardTab(createSplitLayout(['a', 'b'], 'b'), 'ACM-7')
    const { result } = host(two)
    writeSubBoardTabState('ACM-7', { depth: 'all', search: 'x=1' })
    const target = groupsOf(two).find((group) => !group.tabs.includes(board))!
    act(() => result.current.setLayout((current) => placeTab(current, target.id, board)))
    expect(tabsOf(result.current.layout)).toContain(board)
    expect(readSubBoardTabState('ACM-7')).toEqual({ depth: 'all', search: 'x=1' })
  })

  it('does not clear what the first layout it sees already holds (a reload restoring the tab)', () => {
    writeSubBoardTabState('ACM-7', { depth: 'all', search: '' })
    host(openTodoBoardTab(createSplitLayout(['a'], 'a'), 'ACM-7'))
    expect(readSubBoardTabState('ACM-7').depth).toBe('all')
  })
})

describe('the page\'s opener for a sub-board tab', () => {
  function opener(hydrated: boolean) {
    return renderHook(({ ready }) => {
      const [layout, setLayout] = useState(createSplitLayout(['a'], 'a'))
      const open = useTodoBoardTabOpener(ready, (current) => current, setLayout)
      return { layout, open }
    }, { initialProps: { ready: hydrated } })
  }

  it('opens the tab unpinned, so it can join its Todo\'s run (plan D14)', () => {
    const { result } = opener(true)
    act(() => result.current.open('ACM-7'))
    expect(tabsOf(result.current.layout)).toContain(board)
    expect(result.current.layout.pinned).toEqual([])
  })

  it('puts the sub-board in its Todo\'s run when the Todo\'s tab is open (View as board, plan D14)', () => {
    const { result } = renderHook(() => {
      const [layout, setLayout] = useState(openDocTab(createSplitLayout(['a'], 'a'), null, todoTabId('ACM-7')))
      const open = useTodoBoardTabOpener(true, (current) => current, setLayout)
      return { layout, open }
    })
    act(() => result.current.open('ACM-7'))
    const [group] = groupsOf(result.current.layout)
    const entries = groupStripTabs(group.tabs, result.current.layout.pinned, (id) => todoOfTab(id, { sessionTodo: () => null, tabState: {} }))
    expect(entries).toContainEqual({ type: 'group', todoId: 'ACM-7', head: todoTabId('ACM-7'), members: [board] })
  })

  it('holds a request made before the stored layout has loaded, and applies it once it has', () => {
    const { result, rerender } = opener(false)
    act(() => result.current.open('ACM-7'))
    expect(tabsOf(result.current.layout)).not.toContain(board)
    rerender({ ready: true })
    expect(tabsOf(result.current.layout)).toContain(board)
    expect(result.current.layout.pinned).toEqual([])
  })

  it('shows the tab already open and does not open a second', () => {
    const { result } = opener(true)
    act(() => result.current.open('ACM-7'))
    act(() => result.current.open('ACM-7'))
    expect(tabsOf(result.current.layout).filter((id) => id === board)).toHaveLength(1)
  })
})
