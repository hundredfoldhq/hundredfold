import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSplitLayout, openDocTab } from '../layout/split-layout'

const gateway = vi.hoisted(() => ({ answer: null as null | (() => Response) }))
vi.mock('@/lib/auth', () => ({
  authFetch: vi.fn(async () => {
    if (!gateway.answer) throw new Error('unreachable')
    return gateway.answer()
  }),
}))
vi.mock('@/contrib/use-contributions', () => ({ useContributions: () => [] }))

const { authFetch } = await import('@/lib/auth')
const { useDropGonePluginTabs } = await import('../use-gone-plugin-tabs')

function inventory(rows: Array<{ id: string; status: string }>): () => Response {
  return () => new Response(JSON.stringify({ plugins: [], inventory: rows }), { status: 200 })
}

function render(layout: ReturnType<typeof createSplitLayout>, close: (tabId: string) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useDropGonePluginTabs(layout, close), { wrapper })
}

describe('a plugin page whose plugin is gone', () => {
  afterEach(() => {
    gateway.answer = null
    vi.mocked(authFetch).mockClear()
  })

  const withPluginTab = () => openDocTab(createSplitLayout(['a'], 'a'), 'a', 'app:contrib:gone:page')

  it('drops its tab once the gateway lists the plugins without it', async () => {
    gateway.answer = inventory([{ id: 'other', status: 'loaded' }])
    const close = vi.fn()
    render(withPluginTab(), close)
    await waitFor(() => expect(close).toHaveBeenCalledWith('app:contrib:gone:page'))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('keeps its tab while the plugin list cannot be read', async () => {
    const close = vi.fn()
    render(withPluginTab(), close)
    await waitFor(() => expect(authFetch).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(close).not.toHaveBeenCalled()
  })

  it('keeps the tab of a plugin still installed, though its page is not contributed right now', async () => {
    gateway.answer = inventory([{ id: 'gone', status: 'loaded' }])
    const close = vi.fn()
    render(withPluginTab(), close)
    await waitFor(() => expect(authFetch).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(close).not.toHaveBeenCalled()
  })

  it('asks the gateway nothing while the layout holds no plugin page', async () => {
    gateway.answer = inventory([])
    const close = vi.fn()
    render(createSplitLayout(['a'], 'a'), close)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(authFetch).not.toHaveBeenCalled()
  })
})
