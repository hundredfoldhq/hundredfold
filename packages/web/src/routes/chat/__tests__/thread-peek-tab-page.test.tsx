import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
// The harness first: its mocks (the gateway, the API, the sidebar) must be in place before the page loads.
import { apiMocks, chatTabsMock, gateway, pane, renderDataRoute, renderRoute, seededChatTabs, sessionIds, testNavigate } from './multi-pane-page-harness'
import { SPLIT_LAYOUT_STORAGE_KEY, loadSplitLayout } from '../layout/split-layout-storage'
import { focusedGroup, groupOfSession, groupsOf } from '../layout/split-layout'
import { setViewport } from './todos-tab-page-support'
import { viewTabId } from '../layout/view-tab'

// What a document tab draws is DocView's business; here it is a probe.
vi.mock('@/components/chat/doc-view', () => ({ DocView: () => <div data-testid="doc-view-probe" /> }))

const VIEW_TAB = viewTabId({ url: '/api/files/f1', name: 'shot.png' })

/**
 * A delegation card or a dispatch row opens the chat it names as a preview tab beside the chat it sits in (spec 014,
 * U2): no overlay, a tab replaced by the next preview, the address following it so Back returns to the source chat.
 */

const stored = () => loadSplitLayout(localStorage)
const address = () => screen.getByTestId('route-location').textContent
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 80)))

interface SeedGroup { tabs: string[]; activeTab?: string; previewTab?: string }

function seedLayout(groups: SeedGroup[], focused = 0) {
  const children = groups.map(({ tabs, activeTab, previewTab }, index) => ({
    type: 'group', id: `g${index + 1}`, tabs, activeTab: activeTab ?? tabs[0], ...(previewTab ? { previewTab } : {}),
  }))
  const root = children.length === 1
    ? children[0]
    : { type: 'split', id: 's1', direction: 'row', children, sizes: children.map(() => 1 / children.length) }
  seeded = JSON.stringify({
    version: 1, auto: false, focusedGroupId: `g${focused + 1}`, focusHistory: groups.flatMap((g) => g.tabs), nextId: 9, root, pinned: [],
  })
  localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, seeded)
}

/** The page has restored the seeded layout once it writes it back: a card clicked before then acts on the layout the
 * page starts with, which the restore replaces. */
let seeded = ''
const hydrated = () => waitFor(() => expect(localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY)).not.toBe(seeded))

/** Chat `a` handed work to the reviewer (chat `c`) and to the writer (chat `d`); dispatched a row to `b`. */
function delegationBlock(id: string, employee: string, childSessionId: string) {
  return {
    id, type: 'delegation', version: 1, status: 'running',
    payload: { employee, employeeDisplay: employee[0]!.toUpperCase() + employee.slice(1), title: `Work for ${employee}`, childSessionId, workItemId: `sample-${employee}`, dispatchedAt: Date.now() - 60_000 },
  }
}

function withDelegations() {
  apiMocks.getSession.mockImplementation(async (id: string) => ({
    id,
    title: `Title ${id}`,
    status: 'idle',
    engine: 'claude',
    engineSessionId: `engine-${id}`,
    messages: id === 'a'
      ? [{
        id: 'a-m1', role: 'assistant', content: 'Handed off.', timestamp: 1,
        blocks: [delegationBlock('dg-1', 'reviewer', 'c'), delegationBlock('dg-2', 'writer', 'd')],
      }]
      : [{ id: `${id}-m1`, role: 'assistant', content: `transcript-${id}`, timestamp: 1 }],
  }))
}

async function peek(sourceId: string, name: RegExp) {
  await hydrated()
  const card = await waitFor(() => within(pane(sourceId)).getByRole('button', { name }))
  fireEvent.click(card)
}

function expectNoOverlay() {
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.querySelector('[data-testid="thread-peek"]')).toBeNull()
}

describe('a thread peek opens the chat as a preview tab', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    // The open-chats list the page restores from: its active chat is the source chat every case starts on.
    chatTabsMock.tabs = seededChatTabs()
    withDelegations()
  })

  describe('on the desktop', () => {
    beforeEach(() => setViewport(1440, 900))

    it('(a) opens the child as a preview tab beside the source chat, focused, with no overlay', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }])
      renderRoute('/?session=a')

      await peek('a', /^Reviewer, .*Open preview\.$/)

      await waitFor(() => expect(address()).toBe('/?session=c'))
      await waitFor(() => expect(groupOfSession(stored(), 'c')?.id).toBe(groupOfSession(stored(), 'a')?.id))
      const group = groupOfSession(stored(), 'c')!
      expect(group.tabs).toEqual(['a', 'c'])
      expect(group.activeTab).toBe('c')
      expect(group.previewTab).toBe('c')
      expect(focusedGroup(stored())?.id).toBe(group.id)
      // The child carries its way back: the chat the card is in.
      expect(JSON.parse(screen.getByTestId('route-state').textContent ?? 'null')?.from?.id).toBe('a')
      // The other pane is untouched.
      expect(groupOfSession(stored(), 'b')?.tabs).toEqual(['b'])
      expectNoOverlay()
      // The tab is drawn as a preview: italic.
      const tab = await waitFor(() => {
        const node = document.querySelector<HTMLElement>('[data-pane-tab-id="c"] [data-pane-tab-title].italic')
        if (!node) throw new Error('no italic preview tab for c')
        return node
      })
      expect(tab).toBeTruthy()
    })

    it('keeps a source chat that was itself a preview, so the child opens beside it rather than over it', async () => {
      seedLayout([{ tabs: ['a'], previewTab: 'a' }])
      renderRoute('/?session=a')

      await peek('a', /^Reviewer, .*Open preview\.$/)

      await waitFor(() => expect(groupOfSession(stored(), 'c')?.tabs).toEqual(['a', 'c']))
      expect(groupOfSession(stored(), 'c')!.previewTab).toBe('c')
    })

    it('(b) a second peek replaces the first preview tab rather than adding one', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }])
      renderRoute('/?session=a')

      await peek('a', /^Reviewer, .*Open preview\.$/)
      await waitFor(() => expect(address()).toBe('/?session=c'))
      fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
      await waitFor(() => expect(address()).toBe('/?session=a'))

      await peek('a', /^Writer, .*Open preview\.$/)

      await waitFor(() => expect(address()).toBe('/?session=d'))
      await waitFor(() => expect(groupOfSession(stored(), 'd')?.tabs).toEqual(['a', 'd']))
      expect(groupOfSession(stored(), 'd')!.previewTab).toBe('d')
      expect(groupOfSession(stored(), 'c')).toBeNull()
      expectNoOverlay()
    })

    it('(c) a peek of a chat already kept as a tab focuses it and adds nothing', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b', 'c'], activeTab: 'b' }])
      renderRoute('/?session=a')
      await waitFor(() => expect(pane('a')).toBeTruthy())
      const before = groupsOf(stored()).map((group) => group.tabs)

      await peek('a', /^Reviewer, .*Open preview\.$/)

      await waitFor(() => expect(address()).toBe('/?session=c'))
      await waitFor(() => expect(focusedGroup(stored())?.activeTab).toBe('c'))
      expect(focusedGroup(stored())?.id).toBe('g2')
      expect(groupsOf(stored()).map((group) => group.tabs)).toEqual(before)
      expect(groupOfSession(stored(), 'c')!.previewTab).toBeUndefined()
      expectNoOverlay()
    })

    it('a peek of a kept chat a document covers in its own pane brings the chat to the front', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['c', VIEW_TAB], activeTab: VIEW_TAB }])
      renderRoute('/?session=a')

      await peek('a', /^Reviewer, .*Open preview\.$/)

      await waitFor(() => expect(address()).toBe('/?session=c'))
      await waitFor(() => expect(groupOfSession(stored(), 'c')!.activeTab).toBe('c'))
      expect(focusedGroup(stored())?.id).toBe('g2')
      expect(groupOfSession(stored(), 'c')!.tabs).toEqual(['c', VIEW_TAB])
    })

    it('(d) Back returns to the source chat', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }])
      renderRoute('/?session=a')

      await peek('a', /^Reviewer, .*Open preview\.$/)
      await waitFor(() => expect(address()).toBe('/?session=c'))

      fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))

      await waitFor(() => expect(address()).toBe('/?session=a'))
      await waitFor(() => expect(groupOfSession(stored(), 'a')!.activeTab).toBe('a'))
      expect(focusedGroup(stored())?.id).toBe(groupOfSession(stored(), 'a')!.id)
      await waitFor(() => expect(pane('a')).toBeTruthy())
    })
  })

  describe('from a pane that is not the address, on the app\'s kind of router', () => {
    beforeEach(() => {
      setViewport(1440, 900)
      // The open-chats list's active chat is `b`, the address every case starts on.
      chatTabsMock.tabs = [...seededChatTabs()].sort((x, y) => Number(y.sessionId === 'b') - Number(x.sessionId === 'b'))
      // A desktop-sized grid, so both panes are on screen: jsdom measures 0x0, which folds every pane but the focused one.
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
        { x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, toJSON: () => ({}) } as DOMRect,
      )
    })
    afterEach(() => { vi.restoreAllMocks() })

    it('Back returns to the chat the card is in, though nothing focused its pane first', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], 1)
      renderDataRoute('/?session=b')
      await waitFor(() => expect(address()).toBe('/?session=b'))

      // A click with no focus before it, as Safari and a phone's tap give: the card's pane was never focused.
      await peek('a', /^Reviewer, .*Open preview\.$/)

      await waitFor(() => expect(address()).toBe('/?session=c'))
      await waitFor(() => expect(groupOfSession(stored(), 'c')?.tabs).toEqual(['a', 'c']))
      expect(groupOfSession(stored(), 'c')!.previewTab).toBe('c')
      expectNoOverlay()

      fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
      await waitFor(() => expect(address()).toBe('/?session=a'))
      await waitFor(() => expect(groupOfSession(stored(), 'a')!.activeTab).toBe('a'))

      fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
      await waitFor(() => expect(address()).toBe('/?session=b'))
    })
  })

  describe('a peek overtaken before its source chat lands', () => {
    beforeEach(() => {
      setViewport(1440, 900)
      chatTabsMock.tabs = [...seededChatTabs()].sort((x, y) => Number(y.sessionId === 'b') - Number(x.sessionId === 'b'))
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
        { x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, toJSON: () => ({}) } as DOMRect,
      )
    })
    afterEach(() => { vi.restoreAllMocks() })

    it('is dropped: the card\'s chat reached later does not open the child', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], 1)
      renderDataRoute('/?session=b')
      await waitFor(() => expect(address()).toBe('/?session=b'))
      const card = await waitFor(() => within(pane('a')).getByRole('button', { name: /^Reviewer, .*Open preview\.$/ }))

      // The card's chat is selected first; another navigation in the same tick overtakes it.
      act(() => {
        fireEvent.click(card)
        void testNavigate.current!('/?session=d')
      })
      await waitFor(() => expect(address()).toBe('/?session=d'))

      await act(async () => { await testNavigate.current!('/?session=a') })
      await waitFor(() => expect(address()).toBe('/?session=a'))
      await settled()
      expect(address()).toBe('/?session=a')
      expect(groupOfSession(stored(), 'c')).toBeNull()
    })
  })

  describe('in a split where the card\'s pane is not the first', () => {
    beforeEach(() => {
      setViewport(1440, 900)
      // The open-chats list's active chat is `a`, the address every case starts on.
      chatTabsMock.tabs = seededChatTabs()
      // A desktop-sized grid, so both panes are on screen: jsdom measures 0x0, which folds every pane but the focused one.
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
        { x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, toJSON: () => ({}) } as DOMRect,
      )
      // jsdom has no layout: a transcript reports a height and a longer content only so its scroll position counts.
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(4000)
    })
    afterEach(() => { vi.restoreAllMocks() })

    it('Back lands the source chat where the reader left it, not where the first pane on the page was', async () => {
      seedLayout([{ tabs: ['b'] }, { tabs: ['a'] }], 1)
      renderRoute('/?session=a')
      await hydrated()
      const scroller = (id: string) => pane(id).querySelector<HTMLElement>('.chat-messages-scroll')!
      await waitFor(() => expect(scroller('a')).toBeTruthy())
      await waitFor(() => expect(scroller('b')).toBeTruthy())
      scroller('b').scrollTop = 40
      scroller('a').scrollTop = 320
      // The source is not the first transcript on the page, which is the one a plain selection records.
      expect(document.querySelector('.chat-messages-scroll')).toBe(scroller('b'))

      await peek('a', /^Reviewer, .*Open preview\.$/)
      await waitFor(() => expect(address()).toBe('/?session=c'))
      fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
      await waitFor(() => expect(address()).toBe('/?session=a'))

      await waitFor(() => expect(scroller('a').scrollTop).toBe(320))
    })
  })

  describe('on the phone', () => {
    beforeEach(() => setViewport(390, 844))

    it('(e) opens the tab in the one pane', async () => {
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')

      await peek('a', /^Reviewer, .*Open preview\.$/)

      await waitFor(() => expect(address()).toBe('/?session=c'))
      await waitFor(() => expect(groupOfSession(stored(), 'c')?.tabs).toEqual(['a', 'c']))
      expect(groupOfSession(stored(), 'c')!.previewTab).toBe('c')
      await settled()
      // One pane, drawing the child.
      const panes = [...document.querySelectorAll<HTMLElement>('[data-chat-pane-session]')].map((node) => node.dataset.chatPaneSession)
      expect(panes).toEqual(['c'])
      expect(document.querySelector('[data-mobile-session-tab][aria-selected="true"]')?.getAttribute('data-mobile-session-tab')).toBe('c')
      expectNoOverlay()
    })
  })
})
