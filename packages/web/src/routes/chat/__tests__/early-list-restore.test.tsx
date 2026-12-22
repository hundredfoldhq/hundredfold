import "@/test/preload-menus"
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { RouterProvider, createMemoryRouter, useLocation } from 'react-router-dom'
import { queryKeys } from '@/lib/query-keys'
import { chatPanes, composerPanes, seedLayout, setViewport, settled, storedGroups } from './todos-tab-page-support'

// The sessions list is asked for before the workspace's code has come (client-providers.tsx), so a page can open with the
// list already read. The chat list here is the real one: when it mounts, and so when it reports what it holds, is what
// decides whether the page hears of the newest chat before or after it has restored its own tabs.
const apiMocks = vi.hoisted(() => {
  const sessions = ['newest', 'saved', 'other'].map((id, index) => ({
    id, title: `Title ${id}`, status: 'idle', engine: 'claude', source: 'web', lastActivity: `2026-01-0${9 - index}T10:00:00.000Z`,
  }))
  const known: Record<string, unknown> = {
    getSession: async (id: string) => ({ id, title: `Title ${id}`, status: 'idle', engine: 'claude', messages: [] }),
    getSessionMessages: async () => ({ messages: [], hasOlder: false }),
    getSessions: async () => ({ sessions, counts: {}, perGroup: 50 }),
    getPins: async () => ({ pins: [] }),
    getOrg: async () => ({ employees: [] }),
    getEngines: async () => ({ engines: { claude: { name: 'claude', available: true, defaultModel: 'opus', models: [], supportsPty: true } } }),
    getFeatures: async () => ({ notesEnabled: false, staleChat: { enabled: false, tokenThreshold: 300000, staleAfterMinutes: 60 } }),
  }
  // Whatever else the two ask for is not what this is about: it is never answered.
  return { sessions, api: new Proxy(known, { get: (target, name: string) => target[name] ?? (() => new Promise(() => {})) }) }
})
vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: apiMocks.api }))
vi.mock('@/hooks/use-gateway', () => {
  const gateway = { events: [], connected: true, connectionSeq: 0, skillsVersion: 0, subscribe: () => () => {} }
  return { useGateway: () => gateway }
})
vi.mock('@/components/page-layout', () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
import ChatPageWrapper from '../page'

function RouteLocation() {
  const location = useLocation()
  return <output data-testid="route-location">{location.pathname}{location.search}</output>
}
const routeLocation = () => screen.getAllByTestId('route-location')[0].textContent
const saveTab = (pinned: boolean) => localStorage.setItem('hundredfold-chat-tabs', JSON.stringify({
  tabs: [{ kind: 'session', sessionId: 'saved', label: 'saved', status: 'idle', unread: false, pinned }],
  activeIndex: 0,
}))

function openWithTheListRead() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000, refetchOnMount: false } } })
  client.setQueryData(queryKeys.sessions.all, { sessions: apiMocks.sessions, counts: {}, perGroup: 50 })
  const router = createMemoryRouter([{ path: '*', loader: () => null, element: <><RouteLocation /><ChatPageWrapper /></> }], { initialEntries: ['/'] })
  return render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
}

describe('the chat page opened with the sessions list already read', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  describe.each([['desktop', 1280], ['phone', 390]] as const)('on the %s', (_device, width) => {
    beforeEach(() => setViewport(width, 844))

    it.each([['a preview tab', false], ['a pinned tab', true]])('reopens the chat it had open in %s, not the newest one', async (_kind, pinned) => {
      saveTab(pinned)
      seedLayout([{ tabs: ['saved', 'todos:'] }], { pinned: pinned ? ['saved'] : [] })
      openWithTheListRead()

      await waitFor(() => expect(routeLocation()).toMatch(/session=/))
      await settled()
      expect(routeLocation()).toBe('/?session=saved')
      expect(storedGroups().map((group) => group.tabs)).toEqual([['saved', 'todos:']])
    })

    it('opens the newest chat when it had none open', async () => {
      openWithTheListRead()

      await waitFor(() => expect(routeLocation()).toMatch(/session=/))
      await settled()
      expect(routeLocation()).toBe('/?session=newest')
    })

    // An app's sessions are listed, but it is the app that starts them: the page does not open one unasked.
    describe('beside sessions an app started', () => {
      const startedByAnApp = (...ids: string[]) => {
        for (const session of apiMocks.sessions) session.source = ids.includes(session.id) ? 'app' : 'web'
      }
      afterEach(() => startedByAnApp())

      it('passes over a newer one', async () => {
        startedByAnApp('newest')
        openWithTheListRead()

        await waitFor(() => expect(routeLocation()).toMatch(/session=/))
        await settled()
        expect(routeLocation()).toBe('/?session=saved')
      })

      it('opens the composer, not a blank pane, when there is nothing else', async () => {
        startedByAnApp('newest', 'saved', 'other')
        openWithTheListRead()

        // The phone stays on its list, with the composer mounted behind it.
        await waitFor(() => expect(composerPanes()).toHaveLength(1))
        await settled()
        expect(routeLocation()).toBe('/')
        expect(chatPanes()).toEqual([])
      })
    })
  })
})
