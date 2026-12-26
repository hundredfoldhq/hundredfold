import { describe, expect, it } from 'vitest'
import { customAppDragId, customAppTabId, parseCustomAppTabId } from '@/apps/app-tabs'
import { tabKindOf, tabPath } from '@/components/shell/tabs/registry'
import { appTabFor, routeAppTab } from '../app-tab-instances'
import { openRouteTab } from '../route-tab'
import { closeSession, createSplitLayout, duplicateAppTab, focusedGroup, groupOfSession, groupsOf, placeTab, showTab, type SplitLayout } from '../split-layout'
import { applySplitDrop } from '../split-drop'
import { restoreSplitLayout, serializeSplitLayout } from '../split-layout-storage'
import { opensFromOutside } from '../tab-kind'
import { menuActions } from '../pane-tab-controls'

const FIRST = 'apps:shopping'
const drag = customAppDragId('shopping')
const appTabs = (layout: SplitLayout) => groupsOf(layout).flatMap((group) => group.tabs).filter((id) => id.startsWith('apps:'))
const paneOf = (layout: SplitLayout, tabId: string) => groupOfSession(layout, tabId)!.id
const front = (layout: SplitLayout) => focusedGroup(layout)!.activeTab
const at = (path: string) => ({ tabId: FIRST, state: { path } })

/** One chat, with the app's tab open at `/lists/one` and a second tab of it at `/lists/two`, the second in front. */
function twoTabs(): { layout: SplitLayout; second: string } {
  const opened = openRouteTab(createSplitLayout(['a'], 'a'), at('/lists/one'))
  const dragged = placeTab(opened, paneOf(opened, FIRST), drag)
  const second = appTabs(dragged).find((id) => id !== FIRST)!
  return { layout: openRouteTab(dragged, { tabId: second, state: { path: '/lists/two' } }), second }
}

describe('several tabs of one app', () => {
  it('reads a further tab\'s id as a tab of the same app', () => {
    expect(customAppTabId('shopping', 7)).toBe('apps:shopping:7')
    expect(parseCustomAppTabId('apps:shopping:7')).toEqual({ appId: 'shopping', serial: 7 })
    expect(tabKindOf('apps:shopping:7')).toBe('apps')
    expect(tabPath('apps:shopping:7', { path: '/lists/two' })).toBe('/apps/shopping/lists/two')
    for (const bad of ['apps:shopping:', 'apps:shopping:0', 'apps:shopping:x', 'apps:shopping:1:2', drag]) expect(tabKindOf(bad)).toBeNull()
  })

  it('opens another tab when the app\'s rail item is dragged in while one is open, leaving the first', () => {
    const { layout, second } = twoTabs()
    expect(appTabs(layout).sort()).toEqual([FIRST, second].sort())
    expect(layout.tabState[FIRST]).toEqual({ path: '/lists/one' })
    expect(layout.tabState[second]).toEqual({ path: '/lists/two' })
  })

  it('opens the app\'s first tab when the rail item is dragged in with none open', () => {
    const layout = createSplitLayout(['a'], 'a')
    expect(opensFromOutside(drag)).toBe(true)
    expect(appTabs(placeTab(layout, paneOf(layout, 'a'), drag))).toEqual([FIRST])
  })

  it('puts the new tab in a pane of its own when the rail item is dropped on an edge', () => {
    const opened = openRouteTab(createSplitLayout(['a'], 'a'), at('/lists/one'))
    const next = applySplitDrop(opened, drag, { key: 'a', groupId: paneOf(opened, FIRST), region: 'right' }, { columns: 2, cap: 6 })
    expect(appTabs(next)).toHaveLength(2)
    expect(groupsOf(next)).toHaveLength(2)
  })

  it('duplicates a tab next to it, at the same path, and in front', () => {
    const { layout, second } = twoTabs()
    const next = duplicateAppTab(layout, FIRST)
    const tabs = focusedGroup(next)!.tabs
    const copy = tabs[tabs.indexOf(FIRST) + 1]!
    expect([FIRST, second]).not.toContain(copy)
    expect(front(next)).toBe(copy)
    expect(next.tabState[copy]).toEqual({ path: '/lists/one' })
    expect(appTabs(next)).toHaveLength(3)
    expect(duplicateAppTab(layout, 'a')).toBe(layout)
  })

  it('switches and closes one without touching the other', () => {
    const { layout, second } = twoTabs()
    const switched = showTab(layout, FIRST)
    expect(appTabs(switched)).toEqual(appTabs(layout))
    expect(switched.tabState).toEqual(layout.tabState)
    for (const [closed, left] of [[FIRST, second], [second, FIRST]] as const) {
      const after = closeSession(layout, closed)
      expect(appTabs(after)).toEqual([left])
      expect(after.tabState[left]).toEqual(layout.tabState[left])
    }
  })

  it('keeps both across a reload', () => {
    const { layout, second } = twoTabs()
    const restored = restoreSplitLayout(serializeSplitLayout(layout))!
    expect(appTabs(restored).sort()).toEqual([FIRST, second].sort())
    expect(restored.tabState[second]).toEqual({ path: '/lists/two' })
  })

  it('offers Duplicate tab on an app\'s tab and no other', () => {
    const actions = (id: string) => menuActions({ id, title: id }, { onPin: () => {}, onUnpin: () => {}, onDuplicate: () => {}, onClose: () => {} })
    expect(actions(FIRST)!.duplicate).toBeDefined()
    expect(actions('apps:shopping:3')!.duplicate).toBeDefined()
    expect(actions('app:settings')!.duplicate).toBeUndefined()
    expect(actions('a')!.duplicate).toBeUndefined()
  })
})

describe('which of an app\'s tabs an address means', () => {
  it('is the app\'s tab in front', () => {
    const { layout, second } = twoTabs()
    expect(routeAppTab(layout, at('/lists/one')).tabId).toBe(second)
  })

  it('is, from elsewhere, the tab already at that address, else the one last in front', () => {
    const { layout, second } = twoTabs()
    const away = showTab(layout, 'a')
    expect(routeAppTab(away, at('/lists/one')).tabId).toBe(FIRST)
    expect(routeAppTab(away, at('/elsewhere')).tabId).toBe(second)
    expect(appTabFor(away, 'shopping')).toBe(second)
  })

  it('is, of two tabs at that address, the one last in front', () => {
    const { layout } = twoTabs()
    const doubled = duplicateAppTab(layout, FIRST)
    const copy = front(doubled)
    expect(routeAppTab(showTab(doubled, 'a'), at('/lists/one')).tabId).toBe(copy)
    expect(routeAppTab(showTab(showTab(doubled, FIRST), 'a'), at('/lists/one')).tabId).toBe(FIRST)
  })

  it('is the one the history entry opened before, closed since or not', () => {
    const { layout, second } = twoTabs()
    expect(routeAppTab(layout, at('/lists/one'), FIRST).tabId).toBe(FIRST)
    expect(routeAppTab(closeSession(layout, FIRST), at('/lists/one'), FIRST).tabId).toBe(FIRST)
    // Another app's tab is no answer.
    expect(routeAppTab(layout, at('/lists/one'), 'apps:meal-prep').tabId).toBe(second)
  })

  it('is the one still open once the first is closed, and the first again with none open', () => {
    const { layout, second } = twoTabs()
    const onlySecond = showTab(closeSession(layout, FIRST), 'a')
    expect(routeAppTab(onlySecond, at('/elsewhere')).tabId).toBe(second)
    expect(routeAppTab(closeSession(onlySecond, second), at('/elsewhere')).tabId).toBe(FIRST)
  })

  it('leaves every other tab as the address names it', () => {
    const { layout } = twoTabs()
    const settings = { tabId: 'app:settings', state: {} }
    expect(routeAppTab(layout, settings)).toBe(settings)
  })
})
