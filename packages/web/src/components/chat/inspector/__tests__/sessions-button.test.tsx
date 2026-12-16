import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { SessionsButton } from '../sessions-button'
import { InspectorRail } from '../inspector-toggle'
import { inspectorTabOf, isInspectorOpen, pendingInspectorReveal, resetInspectorStoreForTest, setInspectorOpen } from '../inspector-store'

const principal = vi.hoisted(() => ({ value: null as { kind: string } | null }))
vi.mock('@/hooks/use-principal', () => ({ usePrincipal: () => principal.value }))

const sessions = vi.hoisted(() => ({ list: [] as Record<string, unknown>[] }))
vi.mock('@/hooks/use-sessions', () => ({ useSessions: () => ({ data: sessions.list }) }))

const withClient = (node: ReactNode) => <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>

beforeEach(() => {
  localStorage.clear()
  resetInspectorStoreForTest()
  principal.value = { kind: 'operator' }
  sessions.list = []
})

describe('the header Sessions button', () => {
  it('opens a folded inspector on its Sessions tab', () => {
    setInspectorOpen('S1', false)
    render(withClient(<SessionsButton chatId="S1" />))
    fireEvent.click(screen.getByRole('button', { name: 'Show the session tree' }))
    expect(isInspectorOpen('S1')).toBe(true)
    expect(inspectorTabOf('S1')).toBe('sessions')
    expect(pendingInspectorReveal('S1')?.section).toBe('sessions')
  })

  it('asks again each press, so an open inspector is brought back to its Sessions tab', () => {
    render(withClient(<SessionsButton chatId="S1" />))
    const button = screen.getByRole('button', { name: 'Show the session tree' })
    fireEvent.click(button)
    const first = pendingInspectorReveal('S1')?.seq
    fireEvent.click(button)
    expect(pendingInspectorReveal('S1')?.seq).toBeGreaterThan(first!)
  })

  it('is absent on a console, which has no session tree to show', () => {
    sessions.list = [{ id: 'S1', engine: 'terminal', source: 'terminal' }, { id: 'S2', engine: 'claude', source: 'web' }]
    const { container, rerender } = render(withClient(<SessionsButton chatId="S1" />))
    expect(container.querySelector('button')).toBeNull()
    rerender(withClient(<SessionsButton chatId="S2" />))
    expect(screen.getByRole('button', { name: 'Show the session tree' })).toBeTruthy()
  })

  it('is absent for a chat that is not started yet, for a board member, and without a data layer', () => {
    const { container, rerender } = render(withClient(<SessionsButton chatId={null} />))
    expect(container.querySelector('button')).toBeNull()
    principal.value = { kind: 'member' }
    rerender(withClient(<SessionsButton chatId="S1" />))
    expect(container.querySelector('button')).toBeNull()
    principal.value = { kind: 'operator' }
    const bare = render(<SessionsButton chatId="S1" />)
    expect(bare.container.querySelector('button')).toBeNull()
  })
})

describe('the inspector rail', () => {
  it('has an icon for each view, and Sessions only where the chat has that view', () => {
    const onSelect = vi.fn()
    const { rerender } = render(<InspectorRail active={null} onSelect={onSelect} />)
    expect(screen.queryByRole('tab', { name: 'Sessions' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Context' }))
    expect(onSelect).toHaveBeenLastCalledWith('context')
    rerender(<InspectorRail active={null} onSelect={onSelect} sessionsTab />)
    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }))
    expect(onSelect).toHaveBeenLastCalledWith('sessions')
  })

  it('marks the view shown, and only that one', () => {
    const { rerender } = render(<InspectorRail active="sessions" onSelect={() => {}} sessionsTab />)
    expect(screen.getByRole('tab', { name: 'Sessions' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('false')
    rerender(<InspectorRail active={null} onSelect={() => {}} sessionsTab />)
    expect(screen.getByRole('tab', { name: 'Sessions' }).getAttribute('aria-selected')).toBe('false')
  })

  it('pulses a dot only while the session is working', () => {
    const { rerender } = render(<InspectorRail active={null} onSelect={() => {}} />)
    expect(document.querySelector('[data-inspector-rail-working]')).toBeNull()
    rerender(<InspectorRail active={null} onSelect={() => {}} working />)
    expect(screen.getByRole('img', { name: 'Working' })).toBeTruthy()
  })

  it('is one switch: a single Tab stop, with the arrow keys moving between its tabs and showing nothing by themselves', () => {
    const onSelect = vi.fn()
    const { rerender } = render(<InspectorRail active={null} onSelect={onSelect} sessionsTab />)
    const context = screen.getByRole('tab', { name: 'Context' })
    const sessions = screen.getByRole('tab', { name: 'Sessions' })
    expect(screen.getByRole('tablist', { name: 'Inspector views' }).contains(sessions)).toBe(true)
    expect([context.tabIndex, sessions.tabIndex]).toEqual([0, -1])
    context.focus()
    fireEvent.keyDown(context, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(sessions)
    fireEvent.keyDown(sessions, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(context)
    fireEvent.keyDown(context, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(sessions)
    fireEvent.keyDown(sessions, { key: 'Home' })
    expect(document.activeElement).toBe(context)
    fireEvent.keyDown(context, { key: 'End' })
    expect(document.activeElement).toBe(sessions)
    expect(onSelect).not.toHaveBeenCalled()
    rerender(<InspectorRail active="sessions" onSelect={onSelect} sessionsTab />)
    expect([context.tabIndex, sessions.tabIndex]).toEqual([-1, 0])
  })
})
