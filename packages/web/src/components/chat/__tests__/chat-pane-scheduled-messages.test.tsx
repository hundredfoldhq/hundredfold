import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ChatPane } from '../chat-pane'
import { INITIAL_VOICE_STATE } from '@/lib/voice/state'

/* A board member is refused the scheduled-messages list on every chat and the composer offers them nothing to schedule: the pane
 * does not ask. The operator's pane does. */

const apiMocks = vi.hoisted(() => ({
  listScheduledMessages: vi.fn(() => Promise.resolve({ scheduledMessages: [] })),
  createSession: vi.fn(),
  deleteSession: vi.fn(() => Promise.resolve({})),
  updateSession: vi.fn(() => Promise.resolve({})),
  sendMessage: vi.fn(() => Promise.resolve({})),
}))
vi.mock('@/components/chat/session-detach-panel', () => ({ ParentDetachedNotice: () => null, ChildSessionsList: () => null, useSessionChildren: () => ({ detachments: [], parentDetached: null, byId: new Map(), hasChildren: false }) }))
vi.mock('@/lib/api', () => ({ api: apiMocks }))
vi.mock('@/components/chat/use-voice', () => ({
  useVoice: () => ({
    enabled: false, unavailable: null, installing: null, mode: 'hands-free', state: INITIAL_VOICE_STATE, phase: 'off',
    controller: null, chip: null, note: null, showNote: () => {}, onTap: () => {},
  }),
}))

const principal = vi.hoisted(() => ({ value: null as unknown }))
vi.mock('@/hooks/use-principal', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/hooks/use-principal')>()), usePrincipal: () => principal.value }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock('@/hooks/use-features', () => ({
  useFeatures: () => ({ data: { notesEnabled: false, staleChat: { enabled: false, tokenThreshold: 300_000, staleAfterMinutes: 60 } }, isPending: false }),
}))
const liveSession = vi.hoisted(() => ({
  messages: [], streamingText: '', loading: false, hydrating: false, session: null, error: null, liveContextTokens: null,
  backgroundActivity: null, reload: () => {}, beginSend: () => {}, failSend: () => {}, appendLocal: () => {}, reset: () => {},
}))
vi.mock('@/hooks/use-live-session', () => ({ useLiveSession: () => liveSession }))
vi.mock('@/components/chat/chat-input', () => ({ ChatInput: () => <div data-testid="chat-input" /> }))
vi.mock('@/components/chat/model-selector-row', () => ({ ModelSelectorRow: () => null }))
vi.mock('@/components/chat/chat-messages', () => ({ ChatMessages: () => <div data-testid="messages" /> }))
vi.mock('@/components/chat/chat-employee-picker', () => ({ ChatEmployeePicker: () => null }))
vi.mock('@/components/chat/background-activity-status', () => ({ BackgroundActivityStatus: () => null }))
vi.mock('@/components/chat/cli-keybar', () => ({ CliKeybar: () => null }))

function renderPane(props: Partial<React.ComponentProps<typeof ChatPane>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} {...props} /></QueryClientProvider>)
}

beforeEach(() => {
  apiMocks.listScheduledMessages.mockClear()
  localStorage.clear()
})

describe('ChatPane and the scheduled-messages list', () => {
  it('asks for it for the operator', async () => {
    principal.value = { kind: 'operator' }
    renderPane()
    await vi.waitFor(() => expect(apiMocks.listScheduledMessages).toHaveBeenCalledWith('s1'))
  })

  it('does not ask for a board member, who would be refused on every chat', async () => {
    principal.value = { kind: 'member', user: { id: 'u1' }, boards: [] }
    renderPane()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(apiMocks.listScheduledMessages).not.toHaveBeenCalled()
  })
})
