import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { clearBoardTabState, readBoardTabSearch, writeBoardTabSearch } from '@/routes/todos/board/board-tab-state'
import { createSplitLayout, openDocTab, replaceDocTab, type SplitLayout } from '../split-layout'
import { closeUserTab } from '../pinned-tabs'
import { useForgetClosedBoardTabs } from '../use-forget-closed-board-tabs'

const board = 'board:platform'
const stored = (tabId: string) => localStorage.getItem(`hundredfold-board-tab:${tabId}`)

describe('a board tab\'s stored filters go with the tab', () => {
  beforeEach(() => {
    localStorage.clear()
    clearBoardTabState(board)
  })

  function host(initial: SplitLayout) {
    return renderHook(() => {
      const [layout, setLayout] = useState(initial)
      useForgetClosedBoardTabs(layout)
      return { layout, setLayout }
    })
  }

  it('is cleared when the tab closes, and when the tab changes board', () => {
    const { result } = host(openDocTab(createSplitLayout(['a'], 'a'), null, board))
    writeBoardTabSearch(board, 'label=bug')
    expect(stored(board)).toContain('label=bug')
    act(() => result.current.setLayout((current) => replaceDocTab(current, board, 'board:everything')))
    expect(stored(board)).toBeNull()
    writeBoardTabSearch('board:everything', 'label=bug')
    act(() => result.current.setLayout((current) => closeUserTab(current, 'board:everything')))
    expect(readBoardTabSearch('board:everything')).toBe('')
  })
})
