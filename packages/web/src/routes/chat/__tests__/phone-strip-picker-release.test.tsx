import "@/test/preload-menus"
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
// The harness first: its mocks (the gateway, the API, the sidebar) must be in place before the page loads.
import { apiMocks, chatTabsMock, gateway, renderRoute, seededChatTabs, sessionIds, testNavigate } from './multi-pane-page-harness'
import { newChatTabId, todoTabId } from '../layout/core-tab-ids'
import { seedLayout, setViewport } from './todos-tab-page-support'

// What a tab draws is DocView's business; only which tab the one pane draws matters here.
vi.mock('@/components/chat/doc-view', () => ({ DocView: () => <div data-testid="doc-view-probe" /> }))

const TODO = todoTabId('ABC-1')
const NEW_CHAT = newChatTabId({ serial: 1, employee: null })
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 80)))
const picker = () => screen.queryByRole('combobox', { name: 'Search chats' })
const stripTab = (id: string) => document.querySelector<HTMLElement>(`[data-mobile-session-tab="${id}"]`)!
const pane = (id: string) => document.querySelector(`[data-chat-pane-session="${id}"]`)

/** Opens the picker over chat `a`, with `tabs` beside it in the strip. */
async function openPickerOver(tabs: string[]) {
  seedLayout([{ tabs: ['a', ...tabs], activeTab: 'a' }])
  renderRoute('/?session=a')
  await screen.findByText('transcript-a')
  await settle()
  fireEvent.pointerDown(screen.getAllByRole('button', { name: 'More options' })[0], { button: 0, ctrlKey: false })
  fireEvent.click((await screen.findAllByRole('menuitem', { name: 'Open beside' }))[0])
  await waitFor(() => expect(picker()).not.toBeNull())
  // The chat under the picker is still the page's chat, so a press on its tab is a press on the one selected.
  expect(screen.getByTestId('route-location').textContent).toBe('/?session=a')
}

async function tap(element: HTMLElement) {
  fireEvent.click(element)
  await settle()
}

describe('a phone strip tap closes the Open beside picker', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b')
    localStorage.clear()
    gateway.listeners.clear()
    chatTabsMock.tabs = seededChatTabs()
    apiMocks.getFeatures.mockImplementation(async () => ({ notesEnabled: true }))
    setViewport(390, 844)
  })

  it('on a tab that is no chat, and the chat tapped next is drawn', async () => {
    await openPickerOver([TODO])

    await tap(stripTab(TODO))
    expect(screen.getByTestId('doc-view-probe')).toBeTruthy()

    await tap(stripTab('a'))
    expect(picker()).toBeNull()
    expect(pane('a')).not.toBeNull()
  })

  it('on the chat already selected', async () => {
    await openPickerOver(['b'])

    await tap(stripTab('a'))

    expect(picker()).toBeNull()
    expect(pane('a')).not.toBeNull()
  })

  it('on a new chat tab', async () => {
    await openPickerOver([NEW_CHAT])

    await tap(stripTab(NEW_CHAT))

    expect(picker()).toBeNull()
    expect(pane('new')).not.toBeNull()
  })

  // Reached by address afterwards: another strip tap would release the picker itself.
  it('on the front tab\'s close control, with a Todo beside it', async () => {
    await openPickerOver([TODO, 'b'])

    await tap(document.querySelector<HTMLElement>('[data-mobile-session-tab-close="a"]')!)
    await act(async () => { void testNavigate.current!('/?session=b') })
    await settle()

    expect(picker()).toBeNull()
    expect(pane('b')).not.toBeNull()
  })

  // A guard: a chat coming forward released the picker before strip actions did.
  it('on the front tab\'s close control, with a chat beside it', async () => {
    await openPickerOver(['b', TODO])

    await tap(document.querySelector<HTMLElement>('[data-mobile-session-tab-close="a"]')!)

    expect(picker()).toBeNull()
    expect(pane('b')).not.toBeNull()
  })
})
