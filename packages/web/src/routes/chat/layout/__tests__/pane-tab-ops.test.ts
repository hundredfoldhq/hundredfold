import { describe, expect, it, vi } from 'vitest'
import { paneTabHandlers, paneTabItems, selectTab, tabsOfGroup, type PaneTabOps } from '../pane-tab-ops'
import { fileTabId } from '../file-tab'
import { viewTabId } from '../view-tab'
import { NEW_CHAT_DRAG_TAB_ID, isNewChatTabId, parseNewChatTabId, todoTabId } from '../core-tab-ids'
import { pinTab, unpinTab } from '../pinned-tabs'
import {
  closeSession, createSplitLayout, findGroup, focusSession, groupOfSession, groupsOf, openDocTab, openInFocusedGroup, keepTab, placeTab, showTab, splitGroup, type SplitLayout,
} from '../split-layout'

const lookup = (id: string) => ({ a: { title: 'Alpha', employee: 'op', state: { activity: 'running' as const, queued: 0, unread: 0 } } })[id as 'a']

/** The ops the way the layout hook wires them: each edit runs on the current layout. */
function drive(start: SplitLayout) {
  let layout = start
  const select = vi.fn((id: string) => { layout = focusSession(layout, id) })
  const ops: PaneTabOps = {
    get layout() { return layout },
    place: (groupId, id, index) => { layout = placeTab(layout, groupId, id, index) },
    close: (id) => { layout = closeSession(layout, id) },
    select,
    keep: (id) => { layout = keepTab(layout, id) },
    pin: (id) => { layout = pinTab(layout, id) },
    unpin: (id) => { layout = unpinTab(layout, id) },
  }
  return { get layout() { return layout }, ops, select }
}

function threeTabsInOneGroup() {
  let layout = createSplitLayout(['a'], 'a')
  const groupId = groupsOf(layout)[0].id
  layout = placeTab(placeTab(layout, groupId, 'b'), groupId, 'c')
  return { layout, groupId }
}

describe('paneTabItems', () => {
  it('maps a group to strip items, with a placeholder title for a session not yet in the list', () => {
    const { layout, groupId } = threeTabsInOneGroup()
    const items = paneTabItems(findGroup(layout, groupId)!, lookup)
    expect(items.map((item) => item.id)).toEqual(groupsOf(layout)[0].tabs)
    expect(items.find((item) => item.id === 'a')).toMatchObject({ title: 'Alpha', employee: 'op', state: { activity: 'running', queued: 0, unread: 0 } })
    expect(items.find((item) => item.id === 'b')?.title).toBe('Chat')
  })

  it('marks only the group\'s preview tab', () => {
    const layout = openInFocusedGroup(createSplitLayout(['a'], 'a'), 'x')
    const items = paneTabItems(groupsOf(layout)[0], lookup)
    expect(items.map((item) => Boolean(item.preview))).toEqual([false, true])
  })

  it('is empty for a group that no longer exists', () => {
    expect(tabsOfGroup(createSplitLayout(['a'], 'a'), 'g-missing', lookup)).toEqual([])
  })
})

describe('paneTabHandlers', () => {
  it('re-orders within the group, shows the moved tab and follows it with the route', () => {
    const { layout, groupId } = threeTabsInOneGroup()
    const before = findGroup(layout, groupId)!.tabs
    const run = drive(layout)
    paneTabHandlers(groupId, run.ops).onReorder(before[0], before.length - 1)
    expect(findGroup(run.layout, groupId)!.tabs).toEqual([...before.slice(1), before[0]])
    expect(run.select).toHaveBeenCalledWith(before[0], expect.anything())
  })

  it('moves a tab in from another group, closing the group it leaves when that empties', () => {
    const start = createSplitLayout(['a', 'b'], 'a')
    const [first, second] = groupsOf(start)
    const run = drive(start)
    paneTabHandlers(first.id, run.ops).onMoveIn(second.id, 'b', 0)
    expect(groupsOf(run.layout)).toHaveLength(1)
    expect(findGroup(run.layout, first.id)!.tabs).toEqual(['b', 'a'])
    expect(findGroup(run.layout, first.id)!.activeTab).toBe('b')
  })

  it('adds a sidebar chat at the drop slot and shows it', () => {
    const { layout, groupId } = threeTabsInOneGroup()
    const run = drive(layout)
    paneTabHandlers(groupId, run.ops).onDropSession!('z', 1)
    const group = findGroup(run.layout, groupId)!
    expect(group.tabs[1]).toBe('z')
    expect(group.activeTab).toBe('z')
    expect(run.select).toHaveBeenCalledWith('z', expect.anything())
  })

  it('closes a tab by session id, whether or not it is the shown one', () => {
    const { layout, groupId } = threeTabsInOneGroup()
    const run = drive(layout)
    const handlers = paneTabHandlers(groupId, run.ops)
    handlers.onClose('a')
    expect(findGroup(run.layout, groupId)!.tabs).not.toContain('a')
    handlers.onClose('c')
    expect(findGroup(run.layout, groupId)!.tabs).toEqual(['b'])
  })

  it('activates and keeps by session id', () => {
    const start = openInFocusedGroup(createSplitLayout(['a'], 'a'), 'x')
    const groupId = groupsOf(start)[0].id
    const run = drive(start)
    const handlers = paneTabHandlers(groupId, run.ops)
    handlers.onActivate('a')
    expect(run.select).toHaveBeenCalledWith('a')
    handlers.onKeep!('x')
    expect(findGroup(run.layout, groupId)!.previewTab).toBeUndefined()
  })

  it('drags a tab out to a pane edge as a split, which the model already handles', () => {
    const { layout, groupId } = threeTabsInOneGroup()
    const split = splitGroup(layout, groupId, 'right', 'b')
    expect(groupsOf(split)).toHaveLength(2)
    expect(findGroup(split, groupId)!.tabs).not.toContain('b')
  })
})

describe('paneTabHandlers routing (selectTab, as the provider wires it)', () => {
  /** Edits commit only when the test says so, as React state does: select sees the strip's layout. */
  function wired(start: SplitLayout) {
    let layout = start
    const route = vi.fn()
    const ops: PaneTabOps = {
      layout: start,
      place: (groupId, id, index) => { layout = placeTab(layout, groupId, id, index) },
      close: (id) => { layout = closeSession(layout, id) },
      select: (id, after = start) => selectTab(after, id, (tabId) => { layout = showTab(layout, tabId) }, route),
      keep: (id) => { layout = keepTab(layout, id) },
      pin: (id) => { layout = pinTab(layout, id) },
      unpin: (id) => { layout = unpinTab(layout, id) },
    }
    return { get layout() { return layout }, ops, route }
  }
  const report = fileTabId({ path: 'docs/report.md', sessionId: 'a' })

  it('routes to a sidebar chat dropped into a strip, though it was not in the layout yet', () => {
    const start = openDocTab(createSplitLayout(['a'], 'a'), 'a', report)
    const run = wired(start)
    paneTabHandlers(groupsOf(start)[0].id, run.ops).onDropSession!('n', 3)
    expect(run.route).toHaveBeenCalledWith('n')
    expect(groupOfSession(run.layout, 'n')!.activeTab).toBe('n')
  })

  it('selects, and routes to the pane of, the blank chat a New chat drag becomes when it is dropped on a strip', () => {
    const start = focusSession(createSplitLayout(['a', 'b'], 'a'), 'a')
    const target = groupOfSession(start, 'b')!
    const select = vi.fn()
    const run = wired(start)
    const ops = { ...run.ops, select: (id: string, after?: SplitLayout) => { select(id); run.ops.select(id, after) } }
    paneTabHandlers(target.id, ops).onMoveIn('', NEW_CHAT_DRAG_TAB_ID, 1)
    const opened = findGroup(run.layout, target.id)!.tabs.find(isNewChatTabId)!
    expect(opened).toBeDefined()
    // The id the strip selects is the tab that was placed, never the drag's own, so the route follows to the pane's chat.
    expect(select).toHaveBeenCalledWith(opened)
    // The serial it took is spent, so a later new chat is never numbered the same.
    expect(run.layout.nextId).toBeGreaterThan(start.nextId)
    expect(parseNewChatTabId(opened)?.serial).toBe(start.nextId)
    expect(run.route).toHaveBeenCalledWith('b')
  })

  it('routes a file moved into another strip to the chat of the pane it landed in', () => {
    const start = focusSession(openDocTab(createSplitLayout(['a', 'b'], 'a'), 'a', report), 'b')
    const target = groupOfSession(start, 'b')!
    const run = wired(start)
    paneTabHandlers(target.id, run.ops).onMoveIn(groupOfSession(start, 'a')!.id, report, 1)
    expect(run.route).toHaveBeenCalledWith('b')
    expect(findGroup(run.layout, target.id)).toMatchObject({ tabs: ['b', report], activeTab: report })
  })
})

describe('paneTabItems: Todo groups, app glyphs and chat state (U5)', () => {
  const linked = (id: string) => ({
    p1: { title: 'Export', state: { activity: 'running' as const, queued: 1, unread: 0 }, todoId: 'PLT-214' },
    p2: { title: 'Fixture', todoId: 'PLT-214' },
    q: { title: 'Triage', todoId: null },
  })[id as 'p1']

  /** One pane holding `tabs` in that order. */
  function pane(tabs: string[]) {
    let layout = createSplitLayout([tabs[0]], tabs[0])
    const groupId = groupsOf(layout)[0].id
    tabs.slice(1).forEach((tab, index) => { layout = placeTab(layout, groupId, tab, index + 1) })
    return { layout, group: findGroup(layout, groupId)! }
  }

  it('draws a Todo\'s tabs together, headed by its Todo tab, each marked with the Todo', () => {
    const { group } = pane(['p1', 'q', todoTabId('PLT-214'), 'p2'])
    const items = paneTabItems(group, linked)
    expect(items.map((item) => item.id)).toEqual([todoTabId('PLT-214'), 'p1', 'p2', 'q'])
    expect(items.map((item) => item.group ?? null)).toEqual(['PLT-214', 'PLT-214', 'PLT-214', null])
    expect(items.map((item) => Boolean(item.groupHead))).toEqual([true, false, false, false])
  })

  it('groups a file opened from the Todo, by the tab state the layout keeps', () => {
    const picture = viewTabId({ url: '/api/files/shot-1', name: 'shot.png' })
    const { group } = pane(['p1', 'q', picture])
    const items = paneTabItems(group, linked, [], { [picture]: { openedFrom: 'PLT-214' } })
    expect(items.map((item) => item.id)).toEqual(['p1', picture, 'q'])
    expect(items.find((item) => item.id === picture)?.group).toBe('PLT-214')
  })

  it('carries a chat\'s state, and an app tab as its page', () => {
    const { group } = pane(['p1', 'app:cron'])
    const items = paneTabItems(group, linked)
    expect(items[0]).toMatchObject({ id: 'app:cron', kind: 'app', title: 'Cron' })
    expect(items[1]).toMatchObject({ id: 'p1', state: { activity: 'running', queued: 1, unread: 0 } })
  })

  it('maps a drop on the drawn strip back to the stored order, a run moving as one block', () => {
    const { layout, group } = pane(['p1', 'q', todoTabId('PLT-214'), 'p2'])
    const drawn = paneTabItems(group, linked)
    expect(drawn.map((item) => item.id)).toEqual([todoTabId('PLT-214'), 'p1', 'p2', 'q'])
    const run = drive(layout)
    // q dragged to the front of the drawn strip goes before the whole PLT-214 run.
    paneTabHandlers(group.id, run.ops, drawn).onReorder('q', 0)
    expect(findGroup(run.layout, group.id)!.tabs).toEqual(['q', 'p1', todoTabId('PLT-214'), 'p2'])
    expect(paneTabItems(findGroup(run.layout, group.id)!, linked).map((item) => item.id)).toEqual(['q', todoTabId('PLT-214'), 'p1', 'p2'])
  })
})
