import { describe, expect, it } from 'vitest'
import { applySplitDrop } from '../split-drop'
import { pinTab } from '../pinned-tabs'
import { paneTabItems } from '../pane-tab-ops'
import { createSplitLayout, findGroup, groupOfSession, groupsOf, keepTab, mapNodes, placeTab, type SplitLayout } from '../split-layout'
import { todoTabId } from '../core-tab-ids'
import { viewTabId } from '../view-tab'

/**
 * FR-033: drag-to-split, pinning and the italic preview tab keep working for every kind the strip now draws
 * differently (a chat with its state, an app tab as its glyph, a Todo tab heading its run, a view tab).
 */

const KINDS = {
  chat: 'c2',
  app: 'app:cron',
  todo: todoTabId('PLT-214'),
  view: viewTabId({ url: '/api/files/shot-1', name: 'shot.png' }),
} as const

/** One pane holding the chat 'a' and the tab under test, which is shown. */
function paneWith(tabId: string): { layout: SplitLayout; groupId: string } {
  let layout = createSplitLayout(['a'], 'a')
  const groupId = groupsOf(layout)[0].id
  layout = placeTab(layout, groupId, tabId)
  return { layout, groupId }
}

const lookup = (id: string) => (id === 'a' || id === 'c2' ? { title: id, todoId: id === 'c2' ? 'PLT-214' : null } : undefined)

describe.each(Object.entries(KINDS))('a %s tab', (kind, tabId) => {
  it('splits out to a pane of its own when dragged to a pane\'s edge', () => {
    const { layout, groupId } = paneWith(tabId)
    const next = applySplitDrop(layout, tabId, { region: 'right', key: 'a', groupId }, { columns: 1, cap: 4 })
    expect(groupsOf(next)).toHaveLength(2)
    expect(groupOfSession(next, tabId)!.tabs).toEqual([tabId])
    expect(groupOfSession(next, 'a')!.tabs).toEqual(['a'])
  })

  it(kind === 'app' ? 'is not pinnable, as a page tab is not (plan D9)' : 'pins, and the strip draws it pinned and first', () => {
    const { layout, groupId } = paneWith(tabId)
    const pinned = pinTab(layout, tabId)
    if (kind === 'app') {
      expect(pinned).toBe(layout)
      return
    }
    const items = paneTabItems(findGroup(pinned, groupId)!, lookup, pinned.pinned)
    expect(items[0]).toMatchObject({ id: tabId, pinned: true, closable: false })
  })

  it('is drawn as the italic preview tab while it is the pane\'s, and stops being one once kept', () => {
    const { layout, groupId } = paneWith(tabId)
    const previewed: SplitLayout = { ...layout, root: mapNodes(layout.root!, (node) => (node.type === 'group' && node.id === groupId ? { ...node, previewTab: tabId } : node)) }
    expect(paneTabItems(findGroup(previewed, groupId)!, lookup).find((item) => item.id === tabId)?.preview).toBe(true)
    const kept = keepTab(previewed, tabId)
    expect(paneTabItems(findGroup(kept, groupId)!, lookup).find((item) => item.id === tabId)?.preview).toBeFalsy()
  })
})
