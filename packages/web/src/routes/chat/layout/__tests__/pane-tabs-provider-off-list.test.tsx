import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { usePaneTabsStrip } from '@/components/chat/pane-tabs-context'
import { PaneTabsProvider } from '../pane-tabs-provider'
import { createSplitLayout, openInFocusedGroup } from '../split-layout'
import type { SplitLayoutControls } from '../use-split-working-set'

const getSession = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, getSession } }
})

vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [{ name: 'op', displayName: 'Operator' }] } }) }))

// The loaded sessions page carries `a` only: the other tabs' sessions are past the newest 50 of their group.
const listed = [{ id: 'a', title: 'Alpha', employee: 'op', status: 'idle' }]
vi.mock('@/hooks/use-sessions', () => ({
  useUpdateSession: () => ({ mutateAsync: vi.fn().mockResolvedValue(undefined) }),
  useSessions: () => ({ data: listed }),
}))

function Strip({ paneId }: { paneId: string }) {
  return <div>{usePaneTabsStrip(paneId)}</div>
}

function renderStrip(ids: string[]) {
  const layout = ids.slice(1).reduce((current, id) => openInFocusedGroup(current, id), createSplitLayout([ids[0]], ids[0]))
  const split = { layout } as unknown as SplitLayoutControls
  return render(
    <PaneTabsProvider split={split} onSelect={vi.fn()}>
      <Strip paneId={ids[0]} />
    </PaneTabsProvider>,
  )
}

const tab = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)

describe('the desktop pane strip and sessions beyond the loaded sessions page', () => {
  beforeEach(() => {
    getSession.mockReset()
  })

  it('titles a chat tab from a lookup, not "Chat"', async () => {
    getSession.mockResolvedValue({ id: 'far-chat', title: 'Older chat', employee: 'op' })
    const { container } = renderStrip(['a', 'far-chat'])

    await waitFor(() => expect(tab(container, 'far-chat')?.textContent).toContain('Older chat'))
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(getSession).toHaveBeenCalledWith('far-chat', { messages: false })
  })

  it('draws a pinned console beyond the page with its title and the console glyph', async () => {
    getSession.mockResolvedValue({ id: 'far-console', title: 'Build host', employee: null, engine: 'terminal', source: 'terminal' })
    const { container } = renderStrip(['a', 'far-console'])

    await waitFor(() => expect(tab(container, 'far-console')?.textContent).toContain('Build host'))
    expect(tab(container, 'far-console')?.textContent).toContain('\u{1F5A5}️')
    expect(tab(container, 'a')?.textContent).not.toContain('\u{1F5A5}️')
  })

  it('calls an untitled console beyond the page a console, and a listed one the same', async () => {
    getSession.mockResolvedValue({ id: 'far-console', title: '', employee: null, engine: 'terminal', source: 'terminal' })
    const { container } = renderStrip(['a', 'far-console'])

    await waitFor(() => expect(tab(container, 'far-console')?.textContent).toContain('Console'))
    expect(screen.queryByText('Chat')).toBeNull()
  })

  it('keeps the tab and says "Chat" while the lookup is pending or fails, and asks once', async () => {
    getSession.mockRejectedValue(new Error('offline'))
    const { container } = renderStrip(['a', 'far-chat'])

    await waitFor(() => expect(getSession).toHaveBeenCalled())
    expect(tab(container, 'far-chat')?.textContent).toContain('Chat')
  })
})
