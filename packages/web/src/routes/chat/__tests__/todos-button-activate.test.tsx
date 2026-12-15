import "@/test/preload-menus"
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router-dom'
import { apiMocks, chatTabsMock, gateway, seededChatTabs, sessionIds } from './multi-pane-page-harness'
import { railLink, seedLayout, setViewport } from './todos-tab-page-support'
import { loadSplitLayout } from '../layout/split-layout-storage'
import { focusedGroup } from '../layout/split-layout'
import ChatPageWrapper from '../page'

vi.mock('@/routes/todos/board/todos-tab-view', () => ({ default: () => <div data-testid="todos-board-stub" /> }))

/* The rail's Todos item while the Todos tab is already open. A link to the board's address taken while the window
 * still draws that address over a chat chosen a moment ago (the chat's own address is a transition that has not
 * rendered yet) is a new entry for the same address: it must still bring the board in front. */

function RouteLocation() {
  const location = useLocation()
  return <output data-testid="route-location">{location.pathname}{location.search}</output>
}

/** The app's routes (main.tsx): one workspace page drawn across both addresses, a chat route with no loader, and
 *  a board address whose loader is asynchronous, as the board's redirect loader is. */
function renderWorkspaceRoute(entry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const router = createMemoryRouter([{
    element: <><RouteLocation /><ChatPageWrapper /><Outlet /></>,
    children: [{ path: '/', element: null }, { path: '/todos', loader: async () => null, element: null }],
  }], { initialEntries: [entry] })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}

const address = () => screen.getByTestId('route-location').textContent
const front = () => focusedGroup(loadSplitLayout(localStorage))?.activeTab ?? null
const paneTab = (id: string) => document.querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)
const chatPane = (id: string) => document.querySelector<HTMLElement>(`[data-chat-pane-session="${id}"]`)
const click = (node: HTMLElement) => node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))

/** Runs `body` as a browser runs input: each click's urgent work commits at once, while a transition (a location
 *  update) waits for a later task, so a second click can land before the first click's address has rendered. */
async function asInBrowser(body: () => Promise<void>) {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = scope.IS_REACT_ACT_ENVIRONMENT
  scope.IS_REACT_ACT_ENVIRONMENT = false
  try {
    await body()
  } finally {
    scope.IS_REACT_ACT_ENVIRONMENT = previous
  }
}

async function settle(done: () => boolean) {
  for (let tries = 0; tries < 30 && !done(); tries++) await new Promise((resolve) => setTimeout(resolve, 100))
  await new Promise((resolve) => setTimeout(resolve, 150))
}

describe('the rail\'s Todos item with the Todos tab open', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    setViewport(1440, 900)
  })

  // In one pane, `a` is a chat the page does not keep, so choosing it navigates (handleSelect), and `b` is the chat
  // the page keeps beside the board, so choosing it only moves focus and the address follows it (useTabToAddress).
  // Split, the chat is in a pane of its own beside the board's.
  const cases = [
    { name: 'chat a in the board\'s pane', chat: 'a', target: paneTab, seed: () => seedLayout([{ tabs: ['a', 'b', 'todos:'], activeTab: 'todos:' }]) },
    { name: 'chat b in the board\'s pane', chat: 'b', target: paneTab, seed: () => seedLayout([{ tabs: ['a', 'b', 'todos:'], activeTab: 'todos:' }]) },
    { name: 'chat a in a pane beside the board', chat: 'a', target: chatPane, seed: () => seedLayout([{ tabs: ['a'] }, { tabs: ['b', 'todos:'], activeTab: 'todos:' }], { focused: 1 }) },
  ]
  for (const { name, chat, target, seed } of cases) {
    it(`brings the board back in front when it is clicked right after choosing ${name}`, async () => {
      seed()
      const router = renderWorkspaceRoute('/todos')
      await waitFor(() => expect(target(chat)).toBeTruthy())
      await waitFor(() => expect(front()).toBe('todos:'))

      await asInBrowser(async () => {
        click(target(chat)!)
        for (let turn = 0; turn < 5; turn++) await Promise.resolve()
        // The moment the bug needs: the router is on the chat, the window still draws the board's address.
        expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(`/?session=${chat}`)
        expect(address()).toBe('/todos')

        click(railLink('Todos'))
        await settle(() => front() === 'todos:' && address() === '/todos')
      })

      expect(front()).toBe('todos:')
      expect(address()).toBe('/todos')
    })
  }
})
