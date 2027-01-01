import '@/test/preload-menus'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { usePaneTabsStrip } from '@/components/chat/pane-tabs-context'
import { endLiveCall } from '@/lib/voice/live-call'
import { fakeCall } from '@/test/fake-voice-call'
import { PaneTabsProvider } from '../layout/pane-tabs-provider'
import { createSplitLayout, emptySplitLayout, groupOfSession, placeTab } from '../layout/split-layout'
import type { SplitLayoutControls } from '../layout/use-split-working-set'
import { usePhoneStrip } from '../use-mobile-session-tabs'

const sessions = [
  { id: 'a', title: 'Alpha', employee: 'op', status: 'idle' },
  { id: 'b', title: 'Bravo', employee: 'op', status: 'idle' },
]

vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock('@/hooks/use-sessions', () => ({
  useRenamedTitles: () => ({}),
  useUpdateSession: () => ({ mutateAsync: vi.fn() }),
  useSessions: () => ({ data: sessions }),
}))

function twoChats() {
  const layout = createSplitLayout(['a'], 'a')
  return placeTab(layout, groupOfSession(layout, 'a')!.id, 'b')
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const marked = () => [...document.querySelectorAll('[data-tab-voice-mark]')].map((mark) => mark.closest('[role="tab"]')!.textContent)

function Desktop() {
  const split = { layout: twoChats() ?? emptySplitLayout() } as SplitLayoutControls
  function Strip() {
    return <div>{usePaneTabsStrip('a')}</div>
  }
  return <PaneTabsProvider split={split} onSelect={() => {}}><Strip /></PaneTabsProvider>
}

function Phone() {
  return <>{usePhoneStrip({ enabled: true, layout: twoChats(), frontId: 'a', sessions, subscribe: () => () => {}, onSelect: () => {}, onClose: () => {}, dropChat: () => {} })}</>
}

afterEach(() => { act(() => endLiveCall()) })

describe.each([['desktop', Desktop], ['phone', Phone]])('the %s tabs during a voice call', (_name, Tabs) => {
  it('mark the chat the call is on, and say so, until it ends', () => {
    render(<QueryClientProvider client={queryClient}><Tabs /></QueryClientProvider>)
    expect(marked()).toEqual([])

    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('b') })
    expect(marked()).toHaveLength(1)
    expect(screen.getByRole('tab', { name: /Bravo.*in voice mode/ })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: /Alpha.*in voice mode/ })).toBeNull()

    act(() => call.stop())
    expect(marked()).toEqual([])
  })
})
