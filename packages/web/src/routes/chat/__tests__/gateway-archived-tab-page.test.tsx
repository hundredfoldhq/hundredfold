/**
 * A chat the gateway archived on its own (its Todo finished) leaves the chat
 * page exactly as one the person archived does: its tab closes, and when it was
 * the open one the selection moves to the fallback. The real route and the real
 * tab model, with the transport, the sidebar and the gateway socket stubbed so
 * the test can send the `session:archived` frame itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const LISTED = ['a', 'b']

const apiMocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getSessionMessages: vi.fn(async () => ({ messages: [], hasOlder: false })),
  getSessions: vi.fn(),
  getPins: vi.fn(async () => ({ pins: [] })),
  getOrg: vi.fn(async () => ({ employees: [] })),
  getEngines: vi.fn(async () => ({
    engines: { claude: { name: 'claude', available: true, defaultModel: 'opus', models: [], supportsPty: true } },
  })),
  getFeatures: vi.fn(async () => ({ notesEnabled: false, staleChat: { enabled: false, tokenThreshold: 300000, staleAfterMinutes: 60 } })),
  getSkills: vi.fn(async () => []),
  getSessionQueue: vi.fn(async () => []),
  sendMessage: vi.fn(async () => ({})),
  updateSession: vi.fn(async () => ({})),
  archiveSession: vi.fn(async () => ({})),
  unarchiveSession: vi.fn(async () => ({})),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: apiMocks }
})

type Listener = (frame: { event: string; payload: Record<string, unknown> }) => void
const gateway = vi.hoisted(() => {
  const listeners = new Set<(frame: { event: string; payload: Record<string, unknown> }) => void>()
  return {
    listeners,
    value: {
      events: [], connected: true, connectionSeq: 0, skillsVersion: 0,
      subscribe: (listener: (frame: { event: string; payload: Record<string, unknown> }) => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
  }
})
vi.mock('@/hooks/use-gateway', () => ({ useGateway: () => gateway.value }))

vi.mock('@/components/page-layout', () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

vi.mock('@/components/chat/chat-sidebar', () => ({
  ChatSidebar: ({ onSelect, onOrderComputed }: {
    onSelect: (id: string) => void
    onOrderComputed?: (order: { sessionIds: string[]; employeeNames: string[]; employeeSessionMap: Record<string, string[]> }) => void
  }) => (
    <div data-testid="chat-sidebar">
      <button type="button" data-testid="open-a" onClick={() => onSelect('a')} />
      <button type="button" data-testid="open-b" onClick={() => onSelect('b')} />
      <button type="button" data-testid="order-a-b" onClick={() => onOrderComputed?.({ sessionIds: ['a', 'b'], employeeNames: [], employeeSessionMap: {} })} />
    </div>
  ),
  pickDeleteFallbackId: () => null,
}))

import ChatPageWrapper from '../page'

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="route-location">{location.pathname}{location.search}</output>
}

function renderRoute(entry = '/?session=a') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes><Route path="/" element={<ChatPageWrapper />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const location = () => screen.getByTestId('route-location').textContent
const storedTabIds = () => (JSON.parse(localStorage.getItem('hundredfold-chat-tabs') ?? '{"tabs":[]}') as { tabs: Array<{ sessionId?: string }> }).tabs.map((tab) => tab.sessionId)
const send = (event: string, payload: Record<string, unknown>) => act(async () => { for (const listener of [...gateway.listeners]) (listener as Listener)({ event, payload }) })
const archivedFrame = (sessionId: string) => send('session:archived', { sessionId, reason: 'todo-done' })

beforeEach(() => {
  localStorage.clear()
  gateway.listeners.clear()
  apiMocks.getSessions.mockImplementation(async () => ({
    sessions: LISTED.map((id) => ({ id, title: `Title ${id}`, status: 'idle', lastActivity: id })),
    counts: {},
    perGroup: {},
  }))
  apiMocks.getSession.mockImplementation(async (id: string) => ({ id, title: `Title ${id}`, status: 'idle', engine: 'claude', messages: [] }))
})

afterEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

/** Two pinned chats open (a pinned tab is never replaced by the next one opened), `a` the selected one. */
async function openBoth() {
  const tab = (sessionId: string) => ({ kind: 'session', sessionId, label: sessionId, status: 'idle', unread: false, pinned: true })
  localStorage.setItem('hundredfold-chat-tabs', JSON.stringify({ tabs: [tab('a'), tab('b')], activeIndex: 0 }))
  renderRoute('/?session=a')
  await waitFor(() => expect(location()).toBe('/?session=a'))
  fireEvent.click(screen.getAllByTestId('order-a-b')[0])
  await waitFor(() => expect(storedTabIds().sort()).toEqual(['a', 'b']))
}

describe('session:archived', () => {
  it('closes the tab of a chat that is not the open one and leaves the open one alone', async () => {
    await openBoth()
    await archivedFrame('b')
    await waitFor(() => expect(storedTabIds()).toEqual(['a']))
    expect(location()).toBe('/?session=a')
  })

  it('moves off the open chat to the fallback, closing its tab', async () => {
    await openBoth()
    await archivedFrame('a')
    await waitFor(() => expect(location()).toBe('/?session=b'))
    expect(storedTabIds()).toEqual(['b'])
  })

  it('ignores a frame for a chat that has no tab', async () => {
    await openBoth()
    await archivedFrame('nothing-open')
    expect(storedTabIds().sort()).toEqual(['a', 'b'])
    expect(location()).toBe('/?session=a')
  })
})
