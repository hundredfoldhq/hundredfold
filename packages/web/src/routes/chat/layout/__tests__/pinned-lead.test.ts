import { describe, expect, it } from 'vitest'
import { TAB_KINDS, type TabKindName } from '@/components/shell/tabs/registry'
import { customAppTabId } from '@/apps/app-tabs'
import { phoneStripIds } from '../../phone-strip'
import { pinTab, unpinTab } from '../pinned-tabs'
import { paneTabHandlers, paneTabItems, type PaneTabOps } from '../pane-tab-ops'
import {
  closeSession,
  createSplitLayout,
  findGroup,
  groupOfSession,
  groupsOf,
  openStandaloneTab,
  placeTab,
  splitGroup,
  type SplitLayout,
} from '../split-layout'
import { restoreSplitLayout, serializeSplitLayout } from '../split-layout-storage'
import { openRouteTab } from '../route-tab'
import { CALENDAR_TAB_ID, TODOS_TAB_ID, boardTabIdOf, newChatTabId, todoBoardTabId, todoTabId } from '../core-tab-ids'
import { fileTabId } from '../file-tab'
import { subagentTabId } from '../subagent-tab'
import { viewTabId } from '../view-tab'

/** One tab of every kind the registry knows. A console is a session, as a chat is. */
const EXAMPLES: Record<TabKindName, string> = {
  session: 'chat-2',
  'new-chat': newChatTabId({ serial: 7, employee: null }),
  file: fileTabId({ path: '/tmp/notes.md', sessionId: 'chat-1' }),
  view: viewTabId({ url: '/api/files/shot-1', name: 'shot.png' }),
  todo: todoTabId('PLT-214'),
  'todo-board': todoBoardTabId('PLT-214'),
  board: boardTabIdOf({ board: 'platform', filters: '' }),
  todos: TODOS_TAB_ID,
  calendar: CALENDAR_TAB_ID,
  subagent: subagentTabId({ sessionId: 'chat-1', agentId: 'agent-1', description: 'Explore', agentType: null }),
  app: 'app:settings',
  apps: customAppTabId('ledger'),
}

const lookup = (id: string) => (id.startsWith('chat-') ? { title: id } : undefined)

/** A kind's example, and a pinned tab that is not it. */
const pinnedFor = (tabId: string) => (tabId === TODOS_TAB_ID ? CALENDAR_TAB_ID : TODOS_TAB_ID)

/** One pane holding a chat and the pinned tab. */
function paneWithPin(pinned: string): { layout: SplitLayout; groupId: string } {
  const start = createSplitLayout(['chat-1'], 'chat-1')
  const groupId = groupsOf(start)[0]!.id
  return { layout: pinTab(placeTab(start, groupId, pinned), pinned), groupId }
}

/** Every pane, stored and as drawn, and the phone's strip: no unpinned tab ahead of a pinned one. */
function expectPinnedLead(layout: SplitLayout) {
  const strips = groupsOf(layout).flatMap((group) => [
    group.tabs,
    paneTabItems(group, lookup, layout.pinned, layout.tabState).map((item) => item.id),
  ])
  for (const ids of [...strips, phoneStripIds(layout)]) {
    const held = ids.map((id) => layout.pinned.includes(id))
    expect(held, ids.join(' | ')).toEqual([...held].sort((a, b) => Number(b) - Number(a)))
  }
}

/** A stored layout with one pane listing `tabs` in that order, the last of them pinned. */
function stored(tabs: string[], pinned: string[]): SplitLayout {
  return restoreSplitLayout(JSON.stringify({
    version: 2,
    root: { type: 'group', id: 'g1', tabs, activeTab: tabs[0] },
    focusedGroupId: 'g1',
    pinned,
    nextId: 20,
    tabState: {},
  }))
}

it('has an example for every tab kind', () => {
  expect(Object.keys(EXAMPLES).sort()).toEqual(TAB_KINDS.map((def) => def.kind).sort())
})

it('opens Settings to the right of a pinned Todos tab', () => {
  const { layout } = paneWithPin(TODOS_TAB_ID)
  const opened = openRouteTab(layout, { tabId: 'app:settings' })
  expect(groupsOf(opened)[0]!.tabs).toEqual([TODOS_TAB_ID, 'app:settings', 'chat-1'])
  expect(paneTabItems(groupsOf(opened)[0]!, lookup, opened.pinned).map((item) => item.id)).toEqual([TODOS_TAB_ID, 'app:settings', 'chat-1'])
})

describe.each(Object.entries(EXAMPLES))('an unpinned %s tab beside a pinned one', (_kind, tabId) => {
  const pin = pinnedFor(tabId)

  function withTab() {
    const { layout, groupId } = paneWithPin(pin)
    return { layout: placeTab(layout, groupId, tabId), groupId }
  }

  it('opens behind it', () => {
    const { layout } = paneWithPin(pin)
    const opened = openStandaloneTab(layout, tabId)
    expectPinnedLead(opened)
    const { layout: placed } = withTab()
    expect(groupOfSession(placed, tabId)!.tabs[0]).toBe(pin)
    expectPinnedLead(placed)
  })

  it('stays behind it when dragged to the front of the strip', () => {
    const { layout, groupId } = withTab()
    expectPinnedLead(placeTab(layout, groupId, tabId, 0))

    let dropped = layout
    const ops = { layout, place: (group: string, id: string, index: number) => { dropped = placeTab(dropped, group, id, index) }, select: () => {} } as unknown as PaneTabOps
    const drawn = paneTabItems(findGroup(layout, groupId)!, lookup, layout.pinned)
    paneTabHandlers(groupId, ops, drawn).onReorder(tabId, 0)
    expectPinnedLead(dropped)
    expect(groupOfSession(dropped, tabId)!.tabs[0]).toBe(pin)
  })

  it('stays behind it when split out and dragged back, or the pinned tab follows it', () => {
    const { layout, groupId } = withTab()
    const split = splitGroup(layout, groupId, 'right', tabId)
    expect(groupsOf(split)).toHaveLength(2)
    expectPinnedLead(split)
    expectPinnedLead(placeTab(split, groupId, tabId, 0))
    const other = groupOfSession(split, tabId)!.id
    const followed = placeTab(split, other, pin, 1)
    expect(groupOfSession(followed, tabId)!.tabs[0]).toBe(pin)
    expectPinnedLead(followed)
  })

  it('stays behind it through pinning and unpinning', () => {
    const { layout } = withTab()
    const also = pinTab(layout, 'chat-1')
    expectPinnedLead(also)
    expectPinnedLead(unpinTab(also, 'chat-1'))
    expectPinnedLead(unpinTab(also, pin))
    // A page is not pinnable, so there is nothing to take off again.
    expectPinnedLead(unpinTab(pinTab(layout, tabId), tabId))
  })

  it('stays behind it when closed and opened again, and after a reload', () => {
    const { layout, groupId } = withTab()
    const reopened = placeTab(closeSession(layout, tabId), groupId, tabId, 0)
    expectPinnedLead(reopened)
    expectPinnedLead(restoreSplitLayout(serializeSplitLayout(reopened)))
  })

  it('is moved behind it when a stored layout lists it first', () => {
    const restored = stored([tabId, 'chat-1', pin], [pin])
    expect(groupsOf(restored)[0]!.tabs[0]).toBe(pin)
    expect(groupsOf(restored)[0]!.tabs).toContain(tabId)
    expectPinnedLead(restored)
  })
})
