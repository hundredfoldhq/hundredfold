import { describe, expect, it } from 'vitest'
import { isChatTabId, isDocTabId, paneTabKind, parseDocTabId } from '../tab-kind'
import { canCloseTab, isPinned, pinTab } from '../pinned-tabs'
import { paneTabItems } from '../pane-tab-ops'
import { closeSession, createSplitLayout, emptySplitLayout, groupsOf, openDocTab, replaceDocTab } from '../split-layout'
import { restoreSplitLayout, serializeSplitLayout } from '../split-layout-storage'

const board = 'board:everything?project=growth:launch&project=platform:website'
const tabsOf = (layout: Parameters<typeof groupsOf>[0]) => groupsOf(layout).map((group) => group.tabs)
const open = (layout: ReturnType<typeof emptySplitLayout>, id: string) => openDocTab(layout, null, id)

describe('a board tab in a layout', () => {
  it('is a document of its own kind', () => {
    expect(isDocTabId(board)).toBe(true)
    expect(isChatTabId(board)).toBe(false)
    expect(paneTabKind(board)).toBe('board')
    expect(parseDocTabId(board)).toEqual({ kind: 'board', tabId: board })
    expect(paneTabKind('board:')).toBe('unknown')
    const [item] = paneTabItems(groupsOf(open(emptySplitLayout(), board))[0]!, () => undefined)
    expect(item).toMatchObject({ kind: 'board', title: 'Board' })
  })

  it('is one tab per key, however often it is asked for', () => {
    const layout = open(createSplitLayout(['a'], 'a'), board)
    expect(tabsOf(layout)).toEqual([['a', board]])
    expect(tabsOf(open(layout, board))).toEqual([['a', board]])
    expect(tabsOf(open(layout, 'board:platform'))).toEqual([['a', board, 'board:platform']])
  })

  it('opens in a pane of its own with none on screen, and belongs to no chat', () => {
    expect(tabsOf(open(emptySplitLayout(), board))).toEqual([[board]])
    expect(tabsOf(closeSession(open(createSplitLayout(['a'], 'a'), board), 'a'))).toEqual([[board]])
  })

  it('survives a reload, with the chat beside it', () => {
    const layout = open(createSplitLayout(['a'], 'a'), board)
    const restored = restoreSplitLayout(serializeSplitLayout(layout))
    expect(tabsOf(restored)).toEqual([['a', board]])
    expect(groupsOf(restored)[0]!.activeTab).toBe(board)
  })

  it('is dropped by a build that does not know its prefix, and the rest of the layout stays', () => {
    // Stored as an id no kind owns: what `board:` is to a build from before these tabs.
    const stored = serializeSplitLayout(open(open(createSplitLayout(['a', 'b'], 'b'), board), 'board:platform'))
    const restored = restoreSplitLayout(stored.replaceAll('"board:', '"later-kind:'))
    expect(tabsOf(restored)).toEqual([['a'], ['b']])
  })
})

describe('a board tab that changes board', () => {
  it('is swapped where it stands, keeping its pin and inner state', () => {
    let layout = pinTab(open(createSplitLayout(['a'], 'a'), board), board)
    layout = { ...layout, tabState: { [board]: { planner: true } } }
    const next = replaceDocTab(layout, board, 'board:platform')
    expect(tabsOf(next)).toEqual(tabsOf(layout).map((tabs) => tabs.map((id) => (id === board ? 'board:platform' : id))))
    expect(groupsOf(next)[0]!.activeTab).toBe('board:platform')
    expect(isPinned(next, 'board:platform')).toBe(true)
    expect(canCloseTab(next, 'board:platform')).toBe(false)
    expect(next.pinned).not.toContain(board)
    expect(next.tabState).toEqual({ 'board:platform': { planner: true } })
  })

  it('brings the other forward when that one is open already, and stays as it was', () => {
    const layout = open(open(createSplitLayout(['a'], 'a'), 'board:platform'), board)
    const next = replaceDocTab(layout, board, 'board:platform')
    expect(tabsOf(next)).toEqual([['a', 'board:platform', board]])
    expect(groupsOf(next)[0]!.activeTab).toBe('board:platform')
  })
})
