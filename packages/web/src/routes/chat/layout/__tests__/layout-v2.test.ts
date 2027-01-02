import { describe, expect, it } from 'vitest'
import { pinTab } from '../pinned-tabs'
import v1Fixture from './fixtures/layout-v1.json'
import { closeSession, createSplitLayout, groupsOf, openDocTab, type SplitLayout } from '../split-layout'
import { restoreSplitLayout, serializeSplitLayout } from '../split-layout-storage'
import { paneTabKind } from '../tab-kind'

const tabsOf = (layout: SplitLayout) => groupsOf(layout).map((group) => group.tabs)
const v1Raw = JSON.stringify(v1Fixture)
const v1Tabs = (v1Fixture.root.children as Array<{ tabs: string[] }>).map((group) => group.tabs)

describe('layout v2 storage', () => {
  it('restores every tab of a v1 layout, a terminal session, a view and a legacy image tab included, and writes it back as v2', () => {
    const restored = restoreSplitLayout(v1Raw)
    expect(tabsOf(restored)).toEqual(v1Tabs)
    expect(restored.pinned).toEqual(['todos:'])
    expect(restored.focusedGroupId).toBe('g2')
    expect(groupsOf(restored)[1].previewTab).toBe(v1Tabs[1][2])

    const written = JSON.parse(serializeSplitLayout(restored)) as Record<string, unknown>
    expect(written.version).toBe(2)
    expect(written.tabState).toEqual({})
    expect(tabsOf(restoreSplitLayout(JSON.stringify(written)))).toEqual(v1Tabs)
  })

  it('round-trips tab state and drops the state of a tab the layout no longer holds', () => {
    const layout = { ...createSplitLayout(['a', 'app:settings'], 'a'), tabState: { 'app:settings': { section: 'engines' }, 'app:cron': { jobId: 'x' } } }
    const restored = restoreSplitLayout(serializeSplitLayout(layout))
    expect(restored.tabState).toEqual({ 'app:settings': { section: 'engines' } })
  })
})

describe('every tab anchors the layout', () => {
  it('keeps a layout that holds only an app tab', () => {
    const layout = createSplitLayout(['app:settings'], 'app:settings')
    expect(tabsOf(layout)).toEqual([['app:settings']])
  })

  it('keeps an app tab beside a chat once the chat closes', () => {
    const layout = openDocTab(createSplitLayout(['a'], 'a'), 'a', 'app:settings')
    expect(tabsOf(layout)).toEqual([['app:settings', 'a']])
    expect(tabsOf(closeSession(layout, 'a'))).toEqual([['app:settings']])
  })

  it('restores a stored layout holding only an app tab', () => {
    const raw = JSON.stringify({ version: 2, root: { type: 'group', id: 'g1', tabs: ['app:org'], activeTab: 'app:org' }, nextId: 2, tabState: {} })
    expect(tabsOf(restoreSplitLayout(raw))).toEqual([['app:org']])
  })
})

describe('an id of a kind no build owns', () => {
  it('is no chat', () => {
    expect(paneTabKind('calendar:x')).not.toBe('chat')
  })

  it('is dropped on restore rather than restored as a chat', () => {
    const raw = JSON.stringify({ ...v1Fixture, root: { type: 'group', id: 'g1', tabs: ['calendar:x', 'a'], activeTab: 'calendar:x' }, focusedGroupId: 'g1', pinned: [], focusHistory: ['calendar:x'] })
    const restored = restoreSplitLayout(raw)
    expect(tabsOf(restored)).toEqual([['a']])
    expect(restored.focusHistory).not.toContain('calendar:x')
  })
})

describe('app tabs in a group', () => {
  it('lead the unpinned tabs, behind the pinned ones, stored order or not, and are not pinnable', () => {
    const raw = JSON.stringify({ version: 2, root: { type: 'group', id: 'g1', tabs: ['a', 'todos:', 'app:cron'], activeTab: 'a' }, pinned: ['todos:'], nextId: 2, tabState: {} })
    const restored = restoreSplitLayout(raw)
    expect(tabsOf(restored)).toEqual([['todos:', 'app:cron', 'a']])
    expect(pinTab(restored, 'app:cron')).toBe(restored)
  })
})
