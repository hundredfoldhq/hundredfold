import { describe, expect, it, vi } from 'vitest'
import { CONSOLES_LIST_STATE } from '@/components/consoles/use-phone-consoles'
import { closeUserTab, pinTab } from '../layout/pinned-tabs'
import { createSplitLayout, keepTab, openInFocusedGroup, type SplitLayout } from '../layout/split-layout'
import { closeTabFromOutside, type OutsideTabCloseArgs } from '../use-outside-tab-close'

// Closing a tab from the consoles list's menu, which can name any tab: the one the page shows or another, alone or not.

function setup(layout: SplitLayout, { mobile = false, selected = null as string | null, frontId = null as string | null } = {}) {
  const state = { layout }
  const calls: string[] = []
  const args: OutsideTabCloseArgs = {
    mobile,
    workingSet: {
      split: {
        get layout() { return state.layout },
        close: vi.fn((tabId: string) => { calls.push(`close ${tabId}`); state.layout = closeUserTab(state.layout, tabId) }),
      },
      releaseCommitted: vi.fn((tabId: string) => { calls.push(`release ${tabId}`) }),
    },
    selectedIdRef: { current: selected },
    frontId,
    closeDesktopTab: vi.fn((tabId: string) => { calls.push(`strip close ${tabId}`) }),
    leaveRoute: vi.fn((to) => { calls.push(`leave ${JSON.stringify(to ?? null)}`) }),
  }
  return { args, calls, state }
}

const alone = () => createSplitLayout(['term-a'], 'term-a')
const beside = () => keepTab(openInFocusedGroup(createSplitLayout(['chat-1'], 'chat-1'), 'term-a'), 'term-a')

describe('closing a tab from the consoles list on the desktop', () => {
  it('takes a strip\'s own close when other tabs are left', () => {
    const { args, calls } = setup(beside(), { selected: 'term-a' })
    closeTabFromOutside(args, 'term-a')
    expect(calls).toEqual(['strip close term-a'])
  })

  it('empties the page when it closes the last tab, letting go of the page\'s chat first', () => {
    const { args, calls, state } = setup(alone(), { selected: 'term-a' })
    closeTabFromOutside(args, 'term-a')
    expect(calls).toEqual(['release term-a', 'close term-a', 'leave null'])
    expect(state.layout.root).toBeNull()
  })

  it('does nothing to a pinned tab, which cannot be closed', () => {
    const { args, calls } = setup(pinTab(beside(), 'term-a'), { selected: 'term-a' })
    closeTabFromOutside(args, 'term-a')
    expect(calls).toEqual([])
  })
})

describe('closing a tab from the consoles list on the phone', () => {
  it('keeps the consoles list in front when it closes the tab in front, replacing the address', () => {
    const { args, calls } = setup(beside(), { mobile: true, selected: 'term-a', frontId: 'term-a' })
    closeTabFromOutside(args, 'term-a')
    expect(calls).toEqual(['release term-a', 'close term-a', `leave ${JSON.stringify({ state: CONSOLES_LIST_STATE, replace: true })}`])
  })

  it('does the same for the last tab', () => {
    const { args, calls } = setup(alone(), { mobile: true, selected: 'term-a', frontId: 'term-a' })
    closeTabFromOutside(args, 'term-a')
    expect(calls).toEqual(['release term-a', 'close term-a', `leave ${JSON.stringify({ state: CONSOLES_LIST_STATE, replace: true })}`])
  })

  it('only takes a tab out of the layout when the page does not show it', () => {
    const { args, calls, state } = setup(beside(), { mobile: true, selected: 'chat-1', frontId: 'chat-1' })
    closeTabFromOutside(args, 'term-a')
    expect(calls).toEqual(['close term-a'])
    expect(JSON.stringify(state.layout.root)).not.toContain('term-a')
    expect(args.leaveRoute).not.toHaveBeenCalled()
    expect(args.closeDesktopTab).not.toHaveBeenCalled()
  })
})
