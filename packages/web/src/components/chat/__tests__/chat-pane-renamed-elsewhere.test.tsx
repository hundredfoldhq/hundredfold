import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'
import { renderAskHost, stubBrowserDialogs } from '@/test/ask'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import { preloadMenuPopup } from '@/components/ui/menu-root'
import { ChatPane } from '../chat-pane'

// The live session hook is the real one here: what is under test is that the pane's own record follows a rename.
const record = vi.hoisted(() => ({ title: 'Before' }))
vi.mock('@/lib/api', () => ({
  api: {
    getSession: vi.fn(() => Promise.resolve({ id: 's1', status: 'idle', engine: 'claude', model: 'opus', title: record.title, messages: [] })),
    getSessionQueue: vi.fn(() => Promise.resolve([])),
    getScheduledMessages: vi.fn(() => Promise.resolve([])),
  },
}))
vi.mock('@/components/chat/session-detach-panel', () => ({ ParentDetachedNotice: () => null, useSessionChildren: () => ({ detachments: [], parentDetached: null, children: [] }) }))
// Stable references: a fresh object per render would re-trigger the pane's effects.
const orgResult = { data: { employees: [] } }
const featuresResult = { data: { notesEnabled: false }, isPending: false }
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => orgResult }))
vi.mock('@/hooks/use-features', () => ({ useFeatures: () => featuresResult }))
vi.mock('@/components/chat/chat-input', () => ({ ChatInput: () => null }))
vi.mock('@/components/chat/model-selector-row', async (importActual) => ({
  ...(await importActual<typeof import('@/components/chat/model-selector-row')>()),
  ModelSelectorRow: () => null,
}))
vi.mock('@/components/chat/chat-messages', () => ({ ChatMessages: () => null }))
vi.mock('@/components/chat/inspector/chat-inspector', () => ({ ChatInspector: () => null }))

describe('a chat renamed from outside its pane', () => {
  it('labels both of the pane\'s menus with the new name, and prefills Rename with it', async () => {
    await preloadMenuPopup()
    stubBrowserDialogs()
    renderAskHost()
    const listeners = new Set<GatewayEventListener>()
    const subscribe = (listener: GatewayEventListener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
    const actions = { pinnedIds: new Set(), rename: vi.fn() } as unknown as PaneSessionActions
    render(<ChatPane sessionId="s1" isActive multiPane onClose={() => {}} onFocus={() => {}} subscribe={subscribe} sessionActions={actions} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Session menu for Before' })).toBeTruthy())

    record.title = 'After'
    act(() => { for (const listener of listeners) listener({ event: 'session:updated', payload: { sessionId: 's1' } } as GatewayEvent) })

    await waitFor(() => expect(screen.getByRole('button', { name: 'Session menu for After' })).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Actions for After' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Session menu for After' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rename chat' })).value).toBe('After')
  })
})
