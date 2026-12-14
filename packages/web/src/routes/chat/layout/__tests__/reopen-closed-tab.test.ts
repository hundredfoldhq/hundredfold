import { beforeEach, describe, expect, it } from 'vitest'
import {
  closeSession,
  createPreviewLayout,
  findGroup,
  focusedGroup,
  groupOfSession,
  groupsOf,
  keepTab,
  openInFocusedGroup,
  placeTab,
  reopenChatTab,
  type SplitLayout,
} from '../split-layout'
import { CLOSED_TAB_LIMIT, closedTabs, isReopenable, planReopen, rememberClosed } from '../closed-tabs'

/** One pane holding kept tabs a and b, and `p` as its preview tab (the one the next ordinary open replaces). */
function paneWithPreview(): SplitLayout {
  let layout = keepTab(createPreviewLayout('a'), 'a')
  layout = placeTab(layout, groupsOf(layout)[0].id, 'b')
  return openInFocusedGroup(layout, 'p')
}
const pane = (layout: SplitLayout) => focusedGroup(layout)!

describe('reopenChatTab', () => {
  it('puts a closed chat back as a tab of its own and leaves the preview tab where it is', () => {
    const closed = closeSession(paneWithPreview(), 'a')
    expect(pane(closed).tabs).toEqual(['b', 'p'])

    const reopened = reopenChatTab(closed, 'a')

    expect(pane(reopened).tabs).toContain('a')
    expect(pane(reopened).tabs).toContain('p')
    expect(pane(reopened).tabs).toContain('b')
    expect(pane(reopened).previewTab).toBe('p')
    expect(pane(reopened).activeTab).toBe('a')
    expect(findGroup(reopened, pane(reopened).id)?.previewTab).not.toBe('a')
  })

  it('does not make the reopened chat the preview, which the next open would replace', () => {
    const reopened = reopenChatTab(closeSession(paneWithPreview(), 'a'), 'a')
    const next = openInFocusedGroup(reopened, 'q')
    expect(pane(next).tabs).toContain('a')
    expect(pane(next).tabs).not.toContain('p')
    expect(pane(next).tabs).toContain('q')
  })

  it('only shows a chat that is already open', () => {
    const layout = paneWithPreview()
    const shown = reopenChatTab(layout, 'b')
    expect(pane(shown).tabs).toEqual(pane(layout).tabs)
    expect(pane(shown).activeTab).toBe('b')
  })

  it('rebuilds a layout that has nothing left, and refuses what is not a chat', () => {
    const emptied = closeSession(createPreviewLayout('a'), 'a')
    expect(groupOfSession(reopenChatTab(emptied, 'a'), 'a')).not.toBeNull()
    expect(reopenChatTab(paneWithPreview(), 'new:1')).toEqual(paneWithPreview())
    expect(reopenChatTab(paneWithPreview(), '  ')).toEqual(paneWithPreview())
  })
})

describe('the closed-tab history', () => {
  beforeEach(() => closedTabs.clear())

  it('keeps the newest last, and a tab closed again moves up instead of appearing twice', () => {
    expect(rememberClosed(rememberClosed(rememberClosed([], 'a'), 'b'), 'a')).toEqual(['b', 'a'])
  })

  it('is capped, dropping the oldest', () => {
    let history: string[] = []
    for (let i = 0; i < CLOSED_TAB_LIMIT + 5; i += 1) history = rememberClosed(history, `s${i}`)
    expect(history).toHaveLength(CLOSED_TAB_LIMIT)
    expect(history[0]).toBe('s5')
    expect(history.at(-1)).toBe(`s${CLOSED_TAB_LIMIT + 4}`)
  })

  it('does not remember a blank new chat or an id nothing owns, but does remember documents', () => {
    expect(isReopenable('new:1')).toBe(false)
    expect(isReopenable('mystery:thing')).toBe(false)
    expect(isReopenable('sess-1')).toBe(true)
    expect(isReopenable('todo:ACM-1')).toBe(true)
    expect(rememberClosed(['a'], 'new:1')).toEqual(['a'])
  })

  it('plans the newest tab that can come back, dropping what is open or gone on the way', () => {
    const plan = planReopen(['a', 'b', 'c', 'd'], (id) => id !== 'd' && id !== 'c')
    expect(plan).toEqual({ tabId: 'b', rest: ['a'] })
    expect(planReopen(['a'], () => false)).toEqual({ tabId: null, rest: [] })
    expect(planReopen([], () => true)).toEqual({ tabId: null, rest: [] })
  })

  it('takes tabs off the page-wide history newest first, forgets a deleted one, and clears', () => {
    closedTabs.remember('a')
    closedTabs.remember('b')
    closedTabs.remember('c')
    closedTabs.forget('b')
    expect(closedTabs.snapshot()).toEqual(['a', 'c'])
    expect(closedTabs.take(() => true)).toBe('c')
    expect(closedTabs.take(() => true)).toBe('a')
    expect(closedTabs.take(() => true)).toBeNull()
    closedTabs.remember('a')
    closedTabs.clear()
    expect(closedTabs.snapshot()).toEqual([])
  })
})
