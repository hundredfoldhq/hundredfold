import { describe, expect, it } from 'vitest'
import {
  isChatTabId,
  isDocTabId,
  isMalformedTodoBoardTabId,
  isTodoBoardTabId,
  paneTabKind,
  parseDocTabId,
  parseTodoBoardTabId,
  parseTodoTabId,
  todoBoardTabId,
  todoTabId,
} from '../tab-kind'
import { canCloseTab, closeAllUnpinned, closeUserTab, isPinned, pinTab, unpinTab } from '../pinned-tabs'
import { openTodoBoardTab } from '../todos-tab'
import { groupStripTabs, todoOfTab } from '../tab-groups'
import { paneTabItems } from '../pane-tab-ops'
import { createPreviewLayout, createSplitLayout, emptySplitLayout, groupsOf, openDocTab, openInFocusedGroup, closeSession } from '../split-layout'
import { restoreSplitLayout, serializeSplitLayout } from '../split-layout-storage'

const board = todoBoardTabId('ACM-7')
const tabsOf = (layout: Parameters<typeof groupsOf>[0]) => groupsOf(layout).map((group) => group.tabs)

describe('a Todo board tab id', () => {
  it('reads back as the Todo it shows, in its own namespace', () => {
    expect(board).toBe('todo-board:ACM-7')
    expect(isTodoBoardTabId(board)).toBe(true)
    expect(isDocTabId(board)).toBe(true)
    expect(isChatTabId(board)).toBe(false)
    expect(paneTabKind(board)).toBe('todo-board')
    expect(parseTodoBoardTabId(board)).toBe('ACM-7')
    expect(parseDocTabId(board)).toEqual({ kind: 'todo-board', todoId: 'ACM-7' })
  })

  it('is not the Todo\'s own tab, and neither reads as the other', () => {
    expect(parseTodoTabId(board)).toBeNull()
    expect(paneTabKind(todoTabId('ACM-7'))).toBe('todo')
    expect(parseTodoBoardTabId(todoTabId('ACM-7'))).toBeNull()
  })

  it('names no board when the id after the prefix is not a Todo id', () => {
    expect(parseTodoBoardTabId('todo-board:')).toBeNull()
    expect(parseTodoBoardTabId('todo-board:not-an-id')).toBeNull()
    expect(parseDocTabId('todo-board:nope')).toBeNull()
  })

  it('is not one, by the predicate either, when the id after the prefix is not a Todo id', () => {
    for (const id of ['todo-board:', 'todo-board:foo', 'todo-board:not-an-id']) {
      expect(isTodoBoardTabId(id)).toBe(false)
      expect(isDocTabId(id)).toBe(false)
      expect(isMalformedTodoBoardTabId(id)).toBe(true)
    }
    expect(isMalformedTodoBoardTabId(board)).toBe(false)
    expect(isMalformedTodoBoardTabId('todo:foo')).toBe(false)
    expect(isMalformedTodoBoardTabId('a')).toBe(false)
  })
})

describe('a Todo board tab in a layout', () => {
  it('opens beside the focused chat, unpinned, once however often it is asked for (plan D14)', () => {
    const layout = createSplitLayout(['a', 'b'], 'b')
    const once = openTodoBoardTab(layout, 'ACM-7')
    expect(tabsOf(once)).toEqual([['a'], ['b', board]])
    expect(isPinned(once, board)).toBe(false)
    expect(openTodoBoardTab(once, 'ACM-7')).toEqual(once)
  })

  it('opens in a pane of its own on a layout with none, as the Todos board does', () => {
    expect(tabsOf(openTodoBoardTab(emptySplitLayout(), 'ACM-7'))).toEqual([[board]])
  })

  it('joins its Todo\'s run beside the Todo\'s own tab, which a pinned tab never does (plan D14)', () => {
    const layout = openTodoBoardTab(openDocTab(createSplitLayout(['a'], 'a'), null, todoTabId('ACM-7')), 'ACM-7')
    const [group] = groupsOf(layout)
    const todoOf = (id: string) => todoOfTab(id, { sessionTodo: () => null, tabState: {} })
    expect(groupStripTabs(group.tabs, layout.pinned, todoOf)).toContainEqual({ type: 'group', todoId: 'ACM-7', head: todoTabId('ACM-7'), members: [board] })
  })

  it('belongs to no chat: it stays when the chat it sits beside closes, as the Todos board does', () => {
    const layout = openTodoBoardTab(createSplitLayout(['a'], 'a'), 'ACM-7')
    expect(tabsOf(closeSession(layout, 'a')).flat()).toEqual([board])
  })

  it('is not a preview tab: the next ordinary open of a chat adds beside it rather than replacing it', () => {
    const layout = openTodoBoardTab(createPreviewLayout('a'), 'ACM-7')
    expect(groupsOf(layout)[0].previewTab).not.toBe(board)
    const next = openInFocusedGroup(layout, 'b')
    expect(tabsOf(next).flat()).toContain(board)
  })

  it('persists: a stored layout reads back with the tab open and still unpinned', () => {
    const layout = openTodoBoardTab(createSplitLayout(['a'], 'a'), 'ACM-7')
    const restored = restoreSplitLayout(serializeSplitLayout(layout))
    expect(tabsOf(restored)).toEqual(tabsOf(layout))
    expect(isPinned(restored, board)).toBe(false)
  })

  it('closes like any unpinned tab: by the user, and with Close all; a user can still pin it', () => {
    const layout = openTodoBoardTab(createSplitLayout(['a'], 'a'), 'ACM-7')
    expect(tabsOf(closeUserTab(layout, board)).flat()).toEqual(['a'])
    expect(tabsOf(closeAllUnpinned(layout)).flat()).toEqual([])
    const pinned = pinTab(layout, board)
    expect(isPinned(pinned, board)).toBe(true)
    expect(closeUserTab(pinned, board)).toBe(pinned)
    expect(tabsOf(unpinTab(pinned, board)).flat()).toContain(board)
  })

  it('shows in the strip as a board tab for its Todo, closable', () => {
    const layout = openTodoBoardTab(createSplitLayout(['a'], 'a'), 'ACM-7')
    const [group] = groupsOf(layout)
    expect(paneTabItems(group, () => undefined, layout.pinned)).toContainEqual({ id: board, kind: 'todo-board', title: 'ACM-7' })
    expect(canCloseTab(layout, board)).toBe(true)
  })
})

describe('a Todo board tab in a stored layout', () => {
  it('drops one naming no valid Todo when the layout is read, and keeps every other tab', () => {
    const layout = openDocTab(openDocTab(createSplitLayout(['a'], 'a'), 'a', board), 'a', todoTabId('ACM-9'))
    const stored = JSON.parse(serializeSplitLayout(layout)) as { root: { tabs: string[]; activeTab: string } }
    expect(stored.root.tabs).toContain(board)
    stored.root.tabs.splice(1, 0, 'todo-board:foo')
    stored.root.activeTab = 'todo-board:foo'
    const restored = restoreSplitLayout(JSON.stringify(stored))
    expect(tabsOf(restored)).toEqual(tabsOf(layout))
    expect(tabsOf(restored).flat()).not.toContain('todo-board:foo')
    expect(groupsOf(restored)[0].activeTab).not.toBe('todo-board:foo')
  })
})
