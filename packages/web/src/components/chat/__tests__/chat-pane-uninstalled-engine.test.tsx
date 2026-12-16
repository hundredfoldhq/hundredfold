import '@/test/preload-menus'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import type React from 'react'
import type { EnginesResponse } from '@/lib/api'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ChatPane } from '../chat-pane'

/** A new chat never starts on a remembered engine that is not installed, even when the engine list is cached at mount. */

const apiMocks = vi.hoisted(() => ({
  updateSession: vi.fn(),
  createSession: vi.fn(),
  getFallbackPreview: vi.fn(),
  sendMessage: vi.fn(() => Promise.resolve({})),
}))
vi.mock('@/lib/api', () => ({ api: apiMocks }))

const orgResult = vi.hoisted(() => ({ data: { employees: [] } }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => orgResult }))
const featuresResult = vi.hoisted(() => ({ data: { notesEnabled: false, staleChat: { enabled: false, tokenThreshold: 1, staleAfterMinutes: 1 } }, isPending: false }))
vi.mock('@/hooks/use-features', () => ({ useFeatures: () => featuresResult }))
const chainsResult = vi.hoisted(() => ({ data: { profiles: [], subjects: [] } }))
vi.mock('@/hooks/use-fallback-chains', () => ({ useFallbackChains: () => chainsResult }))

let liveSessionState: Record<string, unknown>
let composerOnSend: ((message: string) => Promise<boolean>) | null = null
vi.mock('@/hooks/use-live-session', () => ({ useLiveSession: () => liveSessionState }))

// The list is available on the very first render, as when another view already fetched it.
const REG: EnginesResponse = {
  default: 'claude',
  engines: {
    claude: {
      name: 'claude', available: true, defaultModel: 'opus', effortMechanism: 'none',
      models: [{ id: 'opus', label: 'Opus', supportsEffort: false, effortLevels: [] }],
    },
    opencode: {
      name: 'opencode', available: true, defaultModel: 'x', effortMechanism: 'none',
      models: [{ id: 'x', label: 'X', supportsEffort: false, effortLevels: [] }],
    },
  },
}
const registryResult = { data: REG, isLoading: false }
vi.mock('@/hooks/use-model-registry', async (importActual) => {
  const actual = await importActual<typeof import('@/hooks/use-model-registry')>()
  return { ...actual, useModelRegistry: () => registryResult }
})
vi.mock('@/components/chat/chat-input', () => ({
  ChatInput: ({ selectorSlot, onSend }: { selectorSlot?: React.ReactNode; onSend: (message: string) => Promise<boolean> }) => {
    composerOnSend = onSend
    return <div data-testid="chat-input">{selectorSlot}</div>
  },
}))
vi.mock('@/components/chat/chat-messages', () => ({
  ChatMessages: ({ emptyState }: { emptyState?: React.ReactNode }) => <div data-testid="messages">{emptyState}</div>,
}))
vi.mock('@/components/chat/chat-employee-picker', () => ({ ChatEmployeePicker: () => null }))
vi.mock('@/components/chat/background-activity-status', () => ({ BackgroundActivityStatus: () => null }))
vi.mock('@/components/chat/cli-keybar', () => ({ CliKeybar: () => null }))

beforeAll(() => {
  const g = globalThis as unknown as { ResizeObserver?: unknown }
  if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const proto = Element.prototype as unknown as Record<string, unknown>
  if (!proto.scrollIntoView) proto.scrollIntoView = () => {}
  if (!window.matchMedia) {
    window.matchMedia = (query: string) => ({ matches: true, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }) as MediaQueryList
  }
})

const SELECTOR_KEY = 'hundredfold-chat-new-session-selector'

beforeEach(() => {
  localStorage.clear()
  composerOnSend = null
  Object.values(apiMocks).forEach((m) => m.mockReset())
  apiMocks.getFallbackPreview.mockResolvedValue({ fallback: null })
  apiMocks.createSession.mockResolvedValue({ id: 'new-session' })
  liveSessionState = {
    messages: [], streamingText: '', loading: false, hydrating: false, session: null, error: null,
    liveContextTokens: null, backgroundActivity: null, reload: vi.fn(), beginSend: vi.fn(), failSend: vi.fn(),
    appendLocal: vi.fn(), reset: vi.fn(),
  }
})

function renderPane() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ChatPane sessionId={null} isActive onFocus={() => {}} subscribe={() => () => {}} />
    </QueryClientProvider>,
  )
}
const send = () => act(async () => { await composerOnSend?.('hello') })

describe('the new-chat pane with a remembered engine that is not installed', () => {
  it('creates the chat on an installed engine and its default model when the engine list is already cached', async () => {
    localStorage.setItem(SELECTOR_KEY, JSON.stringify({ engine: 'gone-engine', model: 'm' }))
    renderPane()
    await waitFor(() => expect(JSON.parse(localStorage.getItem(SELECTOR_KEY) ?? '{}')).toMatchObject({ engine: 'claude' }))
    await send()
    expect(apiMocks.createSession).toHaveBeenCalledTimes(1)
    expect(apiMocks.createSession.mock.calls[0][0]).toMatchObject({ engine: 'claude', model: 'opus' })
  })
})
