import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endLiveCall } from '@/lib/voice/live-call'
import { fakeCall } from '@/test/fake-voice-call'
import { ChatSidebar } from '../chat-sidebar'

const data = vi.hoisted(() => ({
  sessions: [] as Record<string, unknown>[],
  pins: new Set<string>(),
  pin: vi.fn(),
  getSession: vi.fn(),
}))

vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: data.sessions, isLoading: false }),
  usePinnedSessions: () => ({ data: [] }),
  useSessionCounts: () => ({ data: { counts: {}, perGroup: 8 } }),
  useSessionSearch: () => ({ data: undefined }),
  useUpdateSession: () => ({ mutate: vi.fn() }),
  useDeleteSession: () => ({ mutateAsync: vi.fn() }),
  useStopSession: () => ({ mutate: vi.fn() }),
  useArchiveSession: () => ({ mutateAsync: vi.fn() }),
  useUnarchiveSession: () => ({ mutateAsync: vi.fn() }),
  useBulkDeleteSessions: () => ({ mutateAsync: vi.fn() }),
  useDuplicateSession: () => ({ mutate: vi.fn() }),
}))
vi.mock('@/hooks/use-pins', () => ({ usePins: () => ({ data: data.pins }), useTogglePin: () => ({ mutate: data.pin }) }))
vi.mock('@/lib/api', () => ({ api: { getOrg: () => Promise.resolve({ employees: [] }), getEmployee: () => Promise.resolve({}), getSession: data.getSession } }))
vi.mock('@/routes/settings-provider', () => ({ useSettings: () => ({ settings: { portalName: 'Hundredfold', employeeOverrides: {} } }) }))

const chat = (id: string, title: string, minutesAgo: number) => ({
  id, title, source: 'web', sourceRef: `web:${id}`, employee: null, status: 'idle',
  lastActivity: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
})

function renderSidebar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ChatSidebar selectedId={null} onSelect={() => {}} onNewChat={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The list's text in the order it is drawn: section names and chat titles. */
const order = (...words: string[]) => {
  const text = document.body.textContent ?? ''
  return [...words].sort((a, b) => text.indexOf(a) - text.indexOf(b))
}
const marks = () => screen.queryAllByRole('img', { name: 'In voice mode' })

beforeEach(() => {
  localStorage.clear()
  // The view with no per-agent groups, so a chat is drawn once.
  localStorage.setItem('hundredfold-sidebar-focus-mode', 'focused')
  data.sessions = [chat('s1', 'Alpha chat', 1), chat('s2', 'Bravo chat', 2)]
  data.pins = new Set()
  data.pin.mockClear()
  data.getSession.mockReset()
  data.getSession.mockImplementation(async (id: string) => data.sessions.find((s) => s.id === id))
})
afterEach(() => { act(() => endLiveCall()) })

describe('the chat list during a voice call', () => {
  it('puts the chat in voice mode under Pinned and marks it, then returns it when the call ends, saving no pin', () => {
    renderSidebar()
    expect(screen.queryByText('Pinned')).toBeNull()
    act(() => { fakeCall('s2') })
    expect(order('Today', 'Bravo chat', 'Pinned')).toEqual(['Pinned', 'Bravo chat', 'Today'])
    expect(marks()).toHaveLength(1)
    act(() => endLiveCall())
    expect(screen.queryByText('Pinned')).toBeNull()
    expect(marks()).toHaveLength(0)
    expect(data.pin).not.toHaveBeenCalled()
  })

  it('leaves a chat the reader had pinned where it was, before and after', () => {
    data.pins = new Set(['s2'])
    renderSidebar()
    act(() => { fakeCall('s2') })
    expect(marks()).toHaveLength(1)
    act(() => endLiveCall())
    expect(order('Today', 'Bravo chat', 'Pinned')).toEqual(['Pinned', 'Bravo chat', 'Today'])
    expect(data.pin).not.toHaveBeenCalled()
  })

  it('lists the call first among the pins, so a long pin list cannot fold it away', () => {
    data.sessions = [...'abcdefgh'].map((key, index) => chat(key, `Chat ${key}`, index + 1))
    data.pins = new Set([...'abcdefg'])
    renderSidebar()
    act(() => { fakeCall('h') })
    expect(order('Chat a', 'Chat h')).toEqual(['Chat h', 'Chat a'])
  })

  it("marks the chat inside its agent's group, on the group's row while folded and on its own once open", () => {
    data.sessions = [chat('s1', 'Alpha chat', 1), chat('s2', 'Bravo chat', 2)].map((s) => ({ ...s, employee: 'writer' }))
    localStorage.setItem('hundredfold-sidebar-focus-mode', 'all')
    renderSidebar()
    act(() => { fakeCall('s2') })
    // Under Pinned, and on the folded group.
    expect(marks()).toHaveLength(2)
    fireEvent.click(screen.getByText('2 chats'))
    // Under Pinned, and on the chat's own row in the open group.
    expect(marks()).toHaveLength(2)
    expect(screen.getByText('2 chats').closest('button')!.querySelector('[data-voice-row-mark]')).toBeNull()
  })

  it('fetches the chat when the loaded list does not reach back to it', async () => {
    renderSidebar()
    data.getSession.mockResolvedValue(chat('old', 'Older chat', 9_000))
    act(() => { fakeCall('old') })
    expect(await screen.findByText('Older chat')).toBeTruthy()
    expect(marks()).toHaveLength(1)
  })
})
