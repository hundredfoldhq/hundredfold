import "@/test/preload-menus"
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { persistSplitLayout } from '../layout/split-layout-storage'
import { createSplitLayout, groupOfSession, placeTab, showTab, type SplitLayout } from '../layout/split-layout'
import { apiMocks, emit, gateway, listReport, pane, renderRoute, sessionIds, testNavigate } from './multi-pane-page-harness'
// After the harness, whose mock of the api this module must load against.
import { __clearLiveSessionSnapshotCacheForTests } from '@/hooks/use-live-session'

/**
 * Choosing a chat moves the address at once, and the pane commits it once its transcript can paint
 * (selection-commit.ts). A chat that is already a tab of the layout was chosen there: while its
 * transcript loads, the chat before it must not be put back in front of it, in the strip or in the grid.
 */

const shownChats = () => [...document.querySelectorAll<HTMLElement>('[data-chat-pane-session]')].map((node) => node.dataset.chatPaneSession).sort()
const activePane = () => document.querySelector<HTMLElement>('[data-chat-pane-active="true"]')?.dataset.chatPaneSession
const address = () => screen.getByTestId('route-location').textContent
const tabSelected = (id: string) => document.querySelector(`[data-pane-tab-id="${id}"]`)?.getAttribute('aria-selected')
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })

function seed(layout: SplitLayout): void {
  persistSplitLayout(localStorage, layout)
  localStorage.removeItem(WORKING_SET_STORAGE_KEY)
}

/** Holds `getSession` for one chat, as a slow gateway does, until `release`. */
function holdTranscript(id: string) {
  const original = apiMocks.getSession.getMockImplementation()!
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  apiMocks.getSession.mockImplementation(async (sessionId: string) => {
    if (sessionId === id) await gate
    return original(sessionId)
  })
  return {
    release: async () => {
      apiMocks.getSession.mockImplementation(original)
      await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 30)) })
    },
  }
}

/** Chats a and b side by side; c a tab behind a, never opened, so its transcript is not cached. */
function aWithHiddenC(focused: 'a' | 'b'): SplitLayout {
  let layout = createSplitLayout(['a', 'b'], 'b')
  layout = placeTab(layout, groupOfSession(layout, 'a')!.id, 'c', 1)
  layout = showTab(layout, 'a')
  return focused === 'b' ? showTab(layout, 'b') : layout
}

describe('a chat chosen while its transcript is still loading', () => {
  let held: { release: () => Promise<void> } | null = null

  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c')
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    localStorage.clear()
    gateway.listeners.clear()
    // Every chat's transcript cold, as after a reload: a cached one commits without the hold.
    __clearLiveSessionSnapshotCacheForTests()
  })
  afterEach(async () => {
    await held?.release()
    held = null
  })

  it('comes in front at once from its pane\'s strip, and stays there through a list refetch and a send elsewhere', async () => {
    seed(aWithHiddenC('a'))
    renderRoute('/?session=a')
    await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
    held = holdTranscript('c')

    fireEvent.click(document.querySelector('[data-pane-tab-id="c"]')!)
    await waitFor(() => expect(address()).toBe('/?session=c'))
    await settle()

    expect(shownChats()).toEqual(['b', 'c'])
    expect(activePane()).toBe('c')
    expect(tabSelected('c')).toBe('true')

    // The list refetching and a chat starting a turn change nothing in front.
    act(() => listReport.current?.())
    emit('session:started', { sessionId: 'b' })
    emit('session:updated', { sessionId: 'a' })
    await settle()
    expect(shownChats()).toEqual(['b', 'c'])
    expect(activePane()).toBe('c')

    await held.release()
    held = null
    expect(shownChats()).toEqual(['b', 'c'])
    expect(activePane()).toBe('c')
    expect(address()).toBe('/?session=c')
  })

  it('does not pull focus back to the pane of the chat it left', async () => {
    seed(aWithHiddenC('b'))
    renderRoute('/?session=b')
    await waitFor(() => expect(pane('b').textContent).toContain('transcript-b'))
    await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
    held = holdTranscript('c')

    fireEvent.click(document.querySelector('[data-pane-tab-id="c"]')!)
    await waitFor(() => expect(address()).toBe('/?session=c'))
    await settle()

    expect(shownChats()).toEqual(['b', 'c'])
    expect(activePane()).toBe('c')
    expect(tabSelected('c')).toBe('true')
  })

  it('keeps a New chat tab\'s first send in front, with its message, instead of the chat the tab opened over', async () => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b')
    seed(createSplitLayout(['a', 'b'], 'a'))
    renderRoute('/?session=a')
    await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
    fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[0])
    await waitFor(() => expect(pane('new')).toBeDefined())
    held = holdTranscript('e')

    const textarea = pane('new').querySelector<HTMLTextAreaElement>('[data-chat-textarea]')!
    fireEvent.change(textarea, { target: { value: 'sent with enter' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
    await waitFor(() => expect(address()).toBe('/?session=e'))
    await settle()

    expect(shownChats()).toEqual(['b', 'e'])
    expect(activePane()).toBe('e')
    expect(pane('e').textContent).toContain('sent with enter')
  })

  it('still holds the chat it left over one the layout has yet to open, until the new one can paint', async () => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'd')
    seed(createSplitLayout(['a', 'b'], 'a'))
    renderRoute('/?session=a')
    await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
    held = holdTranscript('d')

    act(() => { void testNavigate.current!('/?session=d') })
    await settle()
    expect(shownChats()).toEqual(['a', 'b'])

    // The pane it left is still in front and may still take focus (a pending auto-focus): that is not
    // choosing it again, and must not drag the address back before d can paint.
    fireEvent.focusIn(pane('a').querySelector('[data-chat-textarea]')!)
    await settle()
    expect(address()).toBe('/?session=d')
    expect(shownChats()).toEqual(['a', 'b'])

    await held.release()
    held = null
    await waitFor(() => expect(shownChats()).toEqual(['b', 'd']))
  })
})
