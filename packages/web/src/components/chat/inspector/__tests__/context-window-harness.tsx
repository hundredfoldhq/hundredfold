import { beforeAll, beforeEach, vi } from 'vitest'
import { render, screen, type RenderResult } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { contextUsageApi, type ContextUsageWire } from '@/lib/api-context-usage'
import { useCompactFlow } from '@/components/chat/session-status/use-compact-flow'
import { ContextReading, ContextWindowBody } from '../context-window'

/**
 * Shared set-up for the context window's component tests: the reading (the phone line's ring) and the body (the
 * inspector's Context window section) over one compact flow, as the inspector composes them. Each test file mocks
 * `@/lib/api-context-usage` itself (a mock must be hoisted in the test file); the helpers reach that mock here.
 */
export const api = vi.mocked(contextUsageApi)

export interface ContextProps {
  sessionId: string
  loading: boolean
  status?: string | null
  lastContextTokens?: number | null
  liveContextTokens?: number | null
}

/** DOM APIs jsdom lacks, and a fresh mock per test. */
export function useContextTestEnvironment() {
  beforeAll(() => {
    const g = globalThis as unknown as { ResizeObserver?: unknown }
    g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
    const proto = Element.prototype as unknown as Record<string, unknown>
    proto.scrollIntoView ??= () => {}
  })
  beforeEach(() => {
    api.getContextUsage.mockReset()
    api.compactSession.mockReset()
  })
}

/** The reading and the body over one flow, with nothing else: what a test of either needs on screen. */
export function ContextProbe(props: ContextProps) {
  const flow = useCompactFlow(props)
  return (
    <div data-testid="context-host">
      <ContextReading flow={flow} />
      <ContextWindowBody flow={flow} loading={props.loading} />
    </div>
  )
}

const BASE: ContextProps = { sessionId: 'sess-1', loading: false }

export interface RenderedContext extends RenderResult {
  update: (props: Partial<ContextProps>) => void
  client: QueryClient
}

export function renderContext(props: Partial<ContextProps> = {}): RenderedContext {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (p: Partial<ContextProps>) => (
    <QueryClientProvider client={client}>
      <ContextProbe {...BASE} {...p} />
    </QueryClientProvider>
  )
  const view = render(tree(props))
  return { ...view, update: (p: Partial<ContextProps>) => view.rerender(tree({ ...props, ...p })), client }
}

export function serve(data: ContextUsageWire) {
  api.getContextUsage.mockResolvedValue(data)
}

/** The Context window body, once the first answer has landed. */
export function contextBody() {
  return screen.findByTestId('inspector-context')
}
