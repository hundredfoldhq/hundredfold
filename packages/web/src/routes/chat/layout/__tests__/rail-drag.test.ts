import { afterEach, describe, expect, it } from 'vitest'
import { CHAT_SESSION_DND_MIME, clearChatSessionDrag } from '../../chat-session-dnd'
import { CALENDAR_TAB_ID, NEW_CHAT_DRAG_TAB_ID, TODOS_TAB_ID, isNewChatTabId, parseNewChatTabId, todoTabId } from '../core-tab-ids'
import { fileTabId } from '../file-tab'
import { PANE_TAB_DND_MIME, clearPaneTabDrag, openTabDragProps, readPaneTabDrop, tabOnlyDragId } from '../pane-tab-dnd'
import {
  createSplitLayout,
  groupOfSession,
  groupsOf,
  materializeLayout,
  openNewChatTab,
  placeTab,
  resolveDragTab,
  type SplitLayout,
} from '../split-layout'
import { applySplitDrop, previewSplitDrop } from '../split-drop'
import { opensFromOutside } from '../tab-kind'
import { restoreSplitLayout, serializeSplitLayout } from '../split-layout-storage'

/**
 * What a rail item, the sidebar's New chat button and the calendar's View all drag (openTabDragProps): a tab that is in
 * no layout yet, opened by the drop, through the same drop path as the drag of a tab already in a strip.
 */

const context = { columns: 2, cap: 6 }
const RAIL_PAGES = ['app:org', 'app:cron', 'app:limits', 'app:statistics', 'app:notes', 'app:auto-dispatch', 'app:hooks', 'app:logs', 'app:skills', 'app:settings']
const OPENED_FROM_OUTSIDE = [TODOS_TAB_ID, CALENDAR_TAB_ID, ...RAIL_PAGES, NEW_CHAT_DRAG_TAB_ID]

const arranged = () => materializeLayout(createSplitLayout(['a', 'b'], 'b'), 2)
const tabsOf = (layout: SplitLayout) => groupsOf(layout).map((group) => group.tabs)
const groupId = (layout: SplitLayout, tabId: string) => groupOfSession(layout, tabId)!.id
const newChatsOf = (layout: SplitLayout) => groupsOf(layout).flatMap((group) => group.tabs).filter(isNewChatTabId)

function fakeDataTransfer() {
  const store: Record<string, string> = {}
  return {
    get types() { return Object.keys(store) },
    setData: (type: string, value: string) => { store[type] = value },
    getData: (type: string) => store[type] ?? '',
    clearData: () => { for (const type of Object.keys(store)) delete store[type] },
    effectAllowed: 'uninitialized',
  }
}

afterEach(() => { clearPaneTabDrag(); clearChatSessionDrag() })

describe('the drag of a control that opens a tab', () => {
  it.each(OPENED_FROM_OUTSIDE)('writes %s as a tab drag from no strip, and no chat-session drag', (tabId) => {
    const props = openTabDragProps(tabId)
    expect(props.draggable).toBe(true)
    const dataTransfer = fakeDataTransfer()
    // What a link puts on its own drag: its address, which a composer it is let go over would take as text.
    dataTransfer.setData('text/uri-list', 'http://localhost/limits')
    dataTransfer.setData('text/plain', 'http://localhost/limits')
    props.onDragStart({ dataTransfer } as never)
    expect(dataTransfer.types).toEqual([PANE_TAB_DND_MIME])
    expect(dataTransfer.types).not.toContain(CHAT_SESSION_DND_MIME)
    expect(readPaneTabDrop(dataTransfer as unknown as DataTransfer)).toEqual({ groupId: '', tabId })
    expect(tabOnlyDragId(dataTransfer as unknown as DataTransfer)).toBe(tabId)
    props.onDragEnd()
    expect(tabOnlyDragId(dataTransfer as unknown as DataTransfer)).toBeNull()
  })

  it('is what a drop may open from outside the layout: pages, apps, the Todos board, the calendar, a new chat, and no other tab', () => {
    for (const tabId of [...OPENED_FROM_OUTSIDE, 'apps:meal-prep:new']) expect(opensFromOutside(tabId)).toBe(true)
    for (const tabId of [fileTabId({ path: 'docs/a.md', sessionId: 'a' }), todoTabId('ACM-7'), 'todo-board:ACM-7', 'a', 'app:nonsense', 'mystery:1']) expect(opensFromOutside(tabId)).toBe(false)
  })
})

describe.each([...RAIL_PAGES, TODOS_TAB_ID, CALENDAR_TAB_ID])('dropping %s from the rail on the grid', (page) => {
  it('splits it out to a pane of its own on every edge of a pane, leaving the chats where they were', () => {
    const layout = arranged()
    const target = groupId(layout, 'b')
    for (const region of ['left', 'right', 'top', 'bottom'] as const) {
      const next = applySplitDrop(layout, page, { region, key: 'b', groupId: target }, context)
      expect(groupOfSession(next, page)!.tabs).toEqual([page])
      expect(groupOfSession(next, 'a')!.tabs).toEqual(['a'])
      expect(groupOfSession(next, 'b')!.tabs).toEqual(['b'])
      expect(next.focusedGroupId).toBe(groupId(next, page))
    }
  })

  it('joins the pane under the pointer on a centre drop, and takes a pane of its own at the empty end', () => {
    const layout = arranged()
    const inside = applySplitDrop(layout, page, { region: 'center', key: 'b', groupId: groupId(layout, 'b') }, context)
    expect(groupOfSession(inside, page)!.tabs).toContain('b')
    expect(groupsOf(inside)).toHaveLength(2)
    const out = applySplitDrop(layout, page, { region: 'end', key: null, groupId: null }, context)
    expect(groupOfSession(out, page)!.tabs).toEqual([page])
    expect(groupsOf(out)).toHaveLength(3)
  })

  it('lands in a strip at the slot dropped on, and survives a reload', () => {
    const layout = arranged()
    const placed = placeTab(layout, groupId(layout, 'b'), page, 0)
    expect(groupOfSession(placed, page)!.tabs).toContain('b')
    const restored = restoreSplitLayout(serializeSplitLayout(applySplitDrop(layout, page, { region: 'right', key: 'b', groupId: groupId(layout, 'b') }, context)))
    expect(groupOfSession(restored, page)!.tabs).toEqual([page])
  })

  it('moves the tab it already opened, rather than opening a second', () => {
    const layout = applySplitDrop(arranged(), page, { region: 'center', key: 'b', groupId: groupId(arranged(), 'b') }, context)
    const again = applySplitDrop(layout, page, { region: 'left', key: 'a', groupId: groupId(layout, 'a') }, context)
    expect(groupsOf(again).flatMap((group) => group.tabs).filter((id) => id === page)).toHaveLength(1)
    expect(groupOfSession(again, page)!.tabs).toEqual([page])
  })

  it('opens on an empty layout as its only pane', () => {
    const next = applySplitDrop(createSplitLayout([], null), page, { region: 'end', key: null, groupId: null }, context)
    expect(tabsOf(next)).toEqual([[page]])
  })
})

describe('the drag of New chat (the rail\'s Chats item, the sidebar\'s button)', () => {
  it('is no tab of the layout, and resolves to a blank chat of its own, with the next serial taken', () => {
    const layout = arranged()
    const resolved = resolveDragTab(layout, NEW_CHAT_DRAG_TAB_ID)
    expect(isNewChatTabId(resolved.tabId)).toBe(true)
    expect(parseNewChatTabId(resolved.tabId)).toEqual({ serial: layout.nextId, employee: null })
    expect(resolved.layout.nextId).toBe(layout.nextId + 1)
    expect(resolveDragTab(layout, 'a')).toEqual({ layout, tabId: 'a' })
  })

  it('splits a blank chat out on every edge, and opens one in a pane on a centre drop', () => {
    const layout = arranged()
    const target = groupId(layout, 'b')
    for (const region of ['left', 'right', 'top', 'bottom'] as const) {
      const next = applySplitDrop(layout, NEW_CHAT_DRAG_TAB_ID, { region, key: 'b', groupId: target }, context)
      const [chat] = newChatsOf(next)
      expect(newChatsOf(next)).toHaveLength(1)
      expect(groupOfSession(next, chat!)!.tabs).toEqual([chat])
      expect(groupOfSession(next, 'b')!.tabs).toEqual(['b'])
    }
    const inside = applySplitDrop(layout, NEW_CHAT_DRAG_TAB_ID, { region: 'center', key: 'b', groupId: target }, context)
    expect(groupOfSession(inside, newChatsOf(inside)[0]!)!.tabs).toContain('b')
    const out = applySplitDrop(layout, NEW_CHAT_DRAG_TAB_ID, { region: 'end', key: null, groupId: null }, context)
    expect(groupOfSession(out, newChatsOf(out)[0]!)!.tabs).toHaveLength(1)
  })

  it('lands in a strip at the slot dropped on', () => {
    const layout = arranged()
    const next = placeTab(layout, groupId(layout, 'b'), NEW_CHAT_DRAG_TAB_ID, 0)
    expect(newChatsOf(next)).toHaveLength(1)
    expect(groupOfSession(next, newChatsOf(next)[0]!)!.tabs).toContain('b')
  })

  it('moves the blank chat the layout already holds, so two drags never stack composers', () => {
    const open = openNewChatTab(arranged())
    const [existing] = newChatsOf(open)
    expect(existing).toBeDefined()
    const moved = applySplitDrop(open, NEW_CHAT_DRAG_TAB_ID, { region: 'right', key: 'b', groupId: groupId(open, 'b') }, context)
    expect(newChatsOf(moved)).toEqual([existing])
    expect(groupOfSession(moved, existing!)!.tabs).toEqual([existing])
  })

  it('previews the pane the release will make, as a tab of any other kind does', () => {
    const layout = arranged()
    const viewport = { width: 1440, height: 900 }
    const preview = previewSplitDrop({
      layout,
      sessionId: NEW_CHAT_DRAG_TAB_ID,
      hit: { region: 'right', key: 'b', groupId: groupId(layout, 'b') },
      context,
      gridRect: { left: 100, top: 50, width: 1200, height: 800 },
      viewport,
      metrics: { gap: 8 },
      pickerPaneKey: null,
    })
    expect(preview).not.toBeNull()
    expect(preview!.rect.width).toBeGreaterThan(0)
    // The same blank chat the drop opens (the layout the drop edits is the one previewed from).
    const dropped = applySplitDrop(layout, NEW_CHAT_DRAG_TAB_ID, { region: 'right', key: 'b', groupId: groupId(layout, 'b') }, context)
    expect(tabsOf(preview!.layout)).toEqual(tabsOf(dropped))
  })
})

describe('a stale drop', () => {
  it('opens nothing for a tab that is no chat and cannot be opened from outside', () => {
    const layout = arranged()
    const hit = { region: 'center' as const, key: 'b', groupId: groupId(layout, 'b') }
    for (const tabId of [fileTabId({ path: 'docs/a.md', sessionId: 'a' }), todoTabId('ACM-7'), 'mystery:1']) {
      expect(applySplitDrop(layout, tabId, hit, context)).toBe(layout)
    }
  })
})
