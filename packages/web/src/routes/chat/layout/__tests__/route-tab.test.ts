import { describe, expect, it } from 'vitest'
import { closeUserTab } from '../pinned-tabs'
import { createSplitLayout, emptySplitLayout, focusedGroup, groupsOf, openDocTab, showTab, type SplitLayout } from '../split-layout'
import { focusedTab, openRouteTab, routeChatForTab, sameRouteTab, withTabState } from '../route-tab'

const tabsOf = (layout: SplitLayout) => groupsOf(layout).map((group) => group.tabs)

describe('openRouteTab', () => {
  it('opens an app page in the focused pane, over its chat, and focuses it', () => {
    const layout = openRouteTab(createSplitLayout(['a', 'b'], 'b'), { tabId: 'app:settings' })
    expect(tabsOf(layout)).toEqual([['a'], ['app:settings', 'b']])
    expect(focusedTab(layout)).toEqual({ tabId: 'app:settings', state: undefined })
  })

  it('focuses a page already open where it is, with the state the URL gives it', () => {
    const opened = openRouteTab(createSplitLayout(['a', 'b'], 'b'), { tabId: 'app:cron' })
    const elsewhere = showTab(opened, 'a')
    const layout = openRouteTab(elsewhere, { tabId: 'app:cron', state: { jobId: 'nightly' } })
    expect(tabsOf(layout)).toEqual(tabsOf(opened))
    expect(focusedTab(layout)).toEqual({ tabId: 'app:cron', state: { jobId: 'nightly' } })
  })

  it('opens a page, a Todo or a file viewer in a pane of its own on an empty layout', () => {
    for (const tabId of ['app:org', 'todo:ENG-12', 'view:url=%2Fapi%2Ffiles%2Fa&name=a.png', 'todos:']) {
      const layout = openRouteTab(emptySplitLayout(), { tabId })
      expect(tabsOf(layout), tabId).toEqual([[tabId]])
      expect(focusedTab(layout)?.tabId, tabId).toBe(tabId)
    }
  })

  it('drops the state when the URL gives none, and keeps the layout when nothing changes', () => {
    const withSection = openRouteTab(createSplitLayout(['a'], 'a'), { tabId: 'app:settings', state: { section: 'engines' } })
    expect(withSection.tabState).toEqual({ 'app:settings': { section: 'engines' } })
    const bare = openRouteTab(withSection, { tabId: 'app:settings', state: {} })
    expect(bare.tabState).toEqual({})
    expect(openRouteTab(bare, { tabId: 'app:settings' })).toBe(bare)
  })

  it('keeps the state an open tab holds beyond its address when the address names it as it already is (a reload)', () => {
    const open = withTabState(openRouteTab(createSplitLayout(['a'], 'a'), { tabId: 'todos:', state: { board: 'eng' } }), 'todos:', { board: 'eng', planner: {} })
    const reloaded = openRouteTab(open, { tabId: 'todos:', state: { board: 'eng' } })
    expect(reloaded.tabState['todos:']).toEqual({ board: 'eng', planner: {} })
    // An address that says something else replaces it, inner state and all.
    const moved = openRouteTab(open, { tabId: 'todos:', state: {} })
    expect(moved.tabState['todos:']).toBeUndefined()
  })

  it('leaves the other panes alone', () => {
    const before = openDocTab(createSplitLayout(['a', 'b'], 'a'), 'a', 'todo:ENG-1')
    const after = openRouteTab(before, { tabId: 'app:limits' })
    expect(tabsOf(after)).toEqual([['app:limits', 'a', 'todo:ENG-1'], ['b']])
  })
})

describe('withTabState', () => {
  it('returns the same layout for the same state', () => {
    const layout = withTabState(createSplitLayout(['a', 'app:cron'], 'a'), 'app:cron', { jobId: 'x' })
    expect(withTabState(layout, 'app:cron', { jobId: 'x' })).toBe(layout)
  })
})

describe('focusedTab and sameRouteTab', () => {
  it('reads the focused pane\'s shown tab, and null for an empty layout', () => {
    expect(focusedTab(emptySplitLayout())).toBeNull()
    expect(focusedTab(createSplitLayout(['a'], 'a'))).toEqual({ tabId: 'a', state: undefined })
  })

  it('compares tabs by id and state', () => {
    expect(sameRouteTab({ tabId: 'app:cron', state: { jobId: 'x' } }, { tabId: 'app:cron', state: { jobId: 'x' } })).toBe(true)
    expect(sameRouteTab({ tabId: 'app:cron', state: {} }, { tabId: 'app:cron' })).toBe(true)
    expect(sameRouteTab({ tabId: 'app:cron', state: { jobId: 'x' } }, { tabId: 'app:cron' })).toBe(false)
    expect(sameRouteTab(null, null)).toBe(true)
    expect(sameRouteTab(null, { tabId: 'a' })).toBe(false)
  })
})

describe('routeChatForTab', () => {
  it('is the chat the tab covers', () => {
    const layout = openRouteTab(createSplitLayout(['a', 'b'], 'b'), { tabId: 'app:settings' })
    expect(routeChatForTab(layout, 'app:settings', 'a')).toBe('b')
  })

  it('keeps the route on its chat when the tab sits in a pane with none', () => {
    const layout = openRouteTab(createSplitLayout(['todos:', 'a'], 'todos:'), { tabId: 'app:org' })
    expect(focusedGroup(layout)?.tabs).toEqual(['app:org', 'todos:'])
    expect(routeChatForTab(layout, 'app:org', 'a')).toBe('a')
  })

  it('names some chat of the layout when the route has none, and none for a layout without chats', () => {
    const layout = openRouteTab(createSplitLayout(['todos:', 'a'], 'todos:'), { tabId: 'app:org' })
    expect(routeChatForTab(layout, 'app:org', null)).toBe('a')
    expect(routeChatForTab(openRouteTab(emptySplitLayout(), { tabId: 'app:org' }), 'app:org', null)).toBeNull()
  })

  it('does not keep a route chat the layout no longer holds', () => {
    const layout = closeUserTab(openRouteTab(createSplitLayout(['a', 'b'], 'a'), { tabId: 'app:org' }), 'b')
    expect(routeChatForTab(layout, 'app:org', 'b')).toBe('a')
  })
})
