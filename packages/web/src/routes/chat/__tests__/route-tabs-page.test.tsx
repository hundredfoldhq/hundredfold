import "@/test/preload-menus"
import { tabButton } from '../layout/__tests__/pane-tab-cell'
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { loadSplitLayout, persistSplitLayout } from '../layout/split-layout-storage'
import { createSplitLayout, focusedGroup, groupOfSession, groupsOf, type SplitLayout } from '../layout/split-layout'
import { gateway, renderRoute, sessionIds, testNavigate } from './multi-pane-page-harness'
import { railLink } from './todos-tab-page-support'

// What a document tab draws is DocView's own business; here it says which tab it is drawing, and the
// state the workspace hands that tab (what a page tab draws its section, job or filters from).
vi.mock('@/components/chat/doc-view', async () => {
  const { useTabState } = await import('@/components/shell/tabs/tab-state')
  return {
    DocView: function DocViewProbe({ doc }: { doc: { kind: string; tabId?: string } }) {
      const state = useTabState(doc.tabId ?? '')
      return <div data-testid="doc-view-probe" data-doc-tab={doc.tabId ?? doc.kind} data-tab-state={JSON.stringify(state ?? null)} />
    },
  }
})

const stored = () => loadSplitLayout(localStorage)
const tabsOf = (layout: SplitLayout) => groupsOf(layout).map((group) => group.tabs)
const address = () => screen.getByTestId('route-location').textContent
const chatPanes = () => [...document.querySelectorAll<HTMLElement>('[data-chat-pane-session]')].map((node) => node.dataset.chatPaneSession).sort()
const go = (to: string) => act(() => { void testNavigate.current!(to) })
const back = () => fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))

function seed(layout: SplitLayout): void {
  persistSplitLayout(localStorage, layout)
  localStorage.removeItem(WORKING_SET_STORAGE_KEY)
}

describe('addresses and tabs in the workspace', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c')
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    localStorage.clear()
    gateway.listeners.clear()
    // Chats a and b side by side, b focused.
    seed(createSplitLayout(['a', 'b'], 'b'))
  })

  it('opens a page\'s address as its tab in the focused pane, over that pane\'s chat, and moves nothing else', async () => {
    renderRoute('/settings/engines')

    await waitFor(() => expect(tabsOf(stored())).toEqual([['a'], ['app:settings', 'b']]))
    expect(focusedGroup(stored())!.activeTab).toBe('app:settings')
    expect(stored().tabState).toEqual({ 'app:settings': { section: 'engines' } })
    expect(address()).toBe('/settings/engines')
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('app:settings'))
    expect(screen.getByTestId('doc-view-probe').dataset.tabState).toBe(JSON.stringify({ section: 'engines' }))
    // Both chats stay mounted: the page is drawn over b, which is still there under it.
    expect(chatPanes()).toEqual(['a', 'b'])
  })

  it('keeps every open tab through a walk across the sections, each page opening once in the focused pane', async () => {
    renderRoute('/?session=b')
    await waitFor(() => expect(chatPanes()).toEqual(['a', 'b']))
    await new Promise((resolve) => setTimeout(resolve, 80))
    const before = stored()
    const startGroup = focusedGroup(before)!
    const pages = ['/settings', '/cron', '/org', '/limits', '/hooks', '/logs', '/skills', '/auto-dispatch', '/todos', '/settings']

    for (const to of pages) {
      go(to)
      await waitFor(() => expect(address()).toBe(to))
      await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe(to === '/todos' ? 'todos:' : `app:${to.slice(1)}`))
    }

    // Every other pane is as it was; the pages joined the focused pane once each, pages first, beside what it held.
    const after = stored()
    for (const group of groupsOf(before).filter((candidate) => candidate.id !== startGroup.id)) {
      expect(groupsOf(after).find((candidate) => candidate.id === group.id)?.tabs).toEqual(group.tabs)
    }
    const apps = ['app:settings', 'app:cron', 'app:org', 'app:limits', 'app:hooks', 'app:logs', 'app:skills', 'app:auto-dispatch']
    const grown = focusedGroup(after)!
    expect(grown.id).toBe(startGroup.id)
    expect(grown.tabs.slice(0, apps.length)).toEqual(apps)
    expect([...grown.tabs.slice(apps.length)].sort()).toEqual([...startGroup.tabs, 'todos:'].sort())
    expect(chatPanes()).toEqual(['a', 'b'])
  })

  it('moves the address with focus: a chat chosen from a page tab pushes its own, and Back brings the page back', async () => {
    renderRoute(['/?session=b', '/cron/nightly'])
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:cron'))

    fireEvent.click(document.querySelector('[data-pane-tab-id="b"]')!)
    await waitFor(() => expect(address()).toBe('/?session=b'))
    expect(focusedGroup(stored())!.activeTab).toBe('b')

    back()
    await waitFor(() => expect(address()).toBe('/cron/nightly'))
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:cron'))
    expect(stored().tabState['app:cron']).toEqual({ jobId: 'nightly' })
  })

  it('puts the address of the tab left in front in place of a closed one\'s, and Back goes to the tab before it', async () => {
    renderRoute(['/?session=b', '/org'])
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:org'))
    go('/limits')
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:limits'))

    fireEvent.click(tabButton(/Close tab Engines/))
    await waitFor(() => expect(groupOfSession(stored(), 'app:limits')).toBeNull())
    await waitFor(() => expect(address()).not.toBe('/limits'))
    const left = focusedGroup(stored())!.activeTab
    expect(address()).toBe(left === 'b' ? '/?session=b' : '/org')

    back()
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:org'))
    expect(address()).toBe('/org')
  })

  it('re-opens a tab focused before the one in front, closed since, when Back names it again', async () => {
    renderRoute(['/?session=b', '/org'])
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:org'))
    go('/limits')
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:limits'))

    fireEvent.click(tabButton(/Close tab Org/))
    await waitFor(() => expect(groupOfSession(stored(), 'app:org')).toBeNull())
    expect(address()).toBe('/limits')

    back()
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:org'))
    expect(address()).toBe('/org')
  })

  it('keeps a page tab\'s own state while another address is in front', async () => {
    renderRoute('/cron/nightly')
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:cron'))

    fireEvent.click(document.querySelector('[data-pane-tab-id="a"]') ?? document.querySelector('[data-chat-pane-session="a"]')!)
    await waitFor(() => expect(address()).toBe('/?session=a'))
    go('/settings/voice')
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:settings'))

    expect(stored().tabState).toEqual({ 'app:cron': { jobId: 'nightly' }, 'app:settings': { section: 'voice' } })
  })

  it('opens a page in a pane of its own on an empty layout, with no chat or composer beside it', async () => {
    localStorage.clear()
    renderRoute('/org')

    await waitFor(() => expect(tabsOf(stored())).toEqual([['app:org']]))
    expect(address()).toBe('/org')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(chatPanes()).toEqual([])
  })

  it('leaves a page\'s query alone: it is the page\'s, not a link to the chat route', async () => {
    renderRoute('/org?employee=c')
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:org'))
    await new Promise((resolve) => setTimeout(resolve, 80))

    expect(address()).toBe('/org?employee=c')
    expect(stored().tabState['app:org']).toEqual({ search: '?employee=c' })
    expect(groupsOf(stored()).flatMap((group) => group.tabs).some((id) => id.startsWith('new:'))).toBe(false)
  })

  // A page in the rail is no section (plan D10): it opens its tab, the chat list and the current item stay, and its
  // item goes to the page's tab as it was left.
  it('keeps the chat list and Chats current when a page opens, and returns to a page tab where it was left', async () => {
    renderRoute('/?session=b')
    await waitFor(() => expect(chatPanes()).toEqual(['a', 'b']))
    const chatList = () => document.querySelector<HTMLElement>('[data-chat-list-column]')!.dataset.chatListColumn
    expect(railLink('Chat').getAttribute('aria-current')).toBe('page')
    expect(chatList()).toBe('open')

    fireEvent.click(railLink('Settings'))
    await waitFor(() => expect(address()).toBe('/settings'))
    expect(railLink('Settings').getAttribute('aria-current')).toBeNull()
    expect(railLink('Chat').getAttribute('aria-current')).toBe('page')
    expect(chatList()).toBe('open')

    go('/settings/voice')
    await waitFor(() => expect(stored().tabState['app:settings']).toEqual({ section: 'voice' }))
    const other = groupOfSession(stored(), 'app:settings')!.tabs.includes('a') ? 'b' : 'a'
    fireEvent.click(document.querySelector(`[data-chat-pane-session="${other}"]`)!)
    await waitFor(() => expect(address()).toBe(`/?session=${other}`))
    expect(railLink('Settings').getAttribute('href')).toBe('/settings/voice')
    expect(chatList()).toBe('open')

    // Chats is a section, not an address: pressing it moves no tab. It folds the list that shows, and shows it again.
    fireEvent.click(railLink('Chat'))
    await waitFor(() => expect(chatList()).toBe('closed'))
    expect(railLink('Chat').getAttribute('aria-current')).toBe('page')
    expect(address()).toBe(`/?session=${other}`)
    fireEvent.click(railLink('Chat'))
    await waitFor(() => expect(chatList()).toBe('open'))
    expect(address()).toBe(`/?session=${other}`)
  })
})
