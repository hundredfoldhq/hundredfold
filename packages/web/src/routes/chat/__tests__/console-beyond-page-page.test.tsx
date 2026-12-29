import "@/test/preload-menus"
import "@/test/preload-dialogs"
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within, render } from '@testing-library/react'
// The harness first: its mocks (the gateway, the API, the sidebar) must be in place before the page loads.
import { apiMocks, chatTabsMock, gateway, listReport, renderRoute, sessionIds } from './multi-pane-page-harness'
import { resetCommandPressMemory } from '@/lib/commands/dispatcher'
import { seedLayout, setViewport } from './todos-tab-page-support'
import { AskHost } from '@/components/ask-host'
import { answerAsk, stubBrowserDialogs } from '@/test/ask'

/**
 * A console on no loaded page of the sessions list (pinned or searched, beyond the newest of its group): the page
 * knows it is a console only from the record its pane loads. Chats a, b, c are the list, a the newest.
 */
vi.mock('@/components/cli-terminal', async () => {
  const { forwardRef } = await import('react')
  return { CliTerminal: forwardRef(function CliTerminal() { return <div data-testid="terminal" /> }) }
})

const route = () => screen.getByTestId('route-location').textContent
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 80)))
const chatRecord = apiMocks.getSession.getMockImplementation()!

/** Opens `tabs` in one group with `far`, the console, in front, and waits for its pane to have loaded it. */
async function openConsole(tabs: string[]) {
  seedLayout([{ tabs, activeTab: 'far' }])
  // The open-chats list agrees with the address, or the page would take the address back to a bare one.
  chatTabsMock.tabs = [{ kind: 'session', sessionId: 'far', label: 'far', status: 'idle', unread: false }]
  renderRoute('/?session=far')
  await screen.findByTestId('terminal')
  await settled()
  expect(route()).toBe('/?session=far')
}

describe('a console on no loaded page of the sessions list', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c')
    localStorage.clear()
    gateway.listeners.clear()
    resetCommandPressMemory()
    apiMocks.deleteSession.mockClear()
    apiMocks.getSession.mockImplementation(async (id: string) => (id === 'far'
      ? { ...(await chatRecord(id)), engine: 'terminal', source: 'terminal', messages: [] }
      : chatRecord(id)))
    stubBrowserDialogs()
    render(<AskHost />)
    setViewport(1440, 900)
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  const deletions = {
    'the delete shortcut': async () => { fireEvent.keyDown(window, { key: 'Backspace' }); await answerAsk('Delete') },
    "the header's More menu": async () => {
      const actions = screen.getAllByRole('button', { name: 'New chat' })[0].parentElement!
      fireEvent.pointerDown(within(actions).getByRole('button', { name: 'More options' }), { button: 0, ctrlKey: false })
      fireEvent.click((await screen.findAllByRole('menuitem', { name: /Delete Session/ }))[0])
      await answerAsk('Delete')
    },
  }

  describe.each(Object.entries(deletions))('deleted from %s', (_name, remove) => {
    it('hands its place to the tab beside it, not to the newest session', async () => {
      await openConsole(['b', 'far'])
      await remove()
      await waitFor(() => expect(apiMocks.deleteSession).toHaveBeenCalledWith('far'))
      await waitFor(() => expect(route()).toBe('/?session=b'))
    })

    it('goes home when its tab was the only one, and stays there when the chat list reports again', async () => {
      await openConsole(['far'])
      await remove()
      await waitFor(() => expect(apiMocks.deleteSession).toHaveBeenCalledWith('far'))
      await settled()
      // The list reports its sessions again after a delete, and a report on a bare address opens the newest chat.
      await act(async () => { listReport.current!() })
      await settled()
      expect(route()).toBe('/')
    })
  })

  it('reads Back to Consoles on a phone', async () => {
    setViewport(390, 844)
    await openConsole(['far'])
    expect((await screen.findAllByRole('button', { name: 'Back to Consoles' })).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Back to chats' })).toBeNull()
  })
})
