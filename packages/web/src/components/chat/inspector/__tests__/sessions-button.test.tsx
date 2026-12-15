import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { SessionsButton } from '../sessions-button'
import { InspectorToggle } from '../inspector-toggle'
import { isInspectorOpen, pendingInspectorReveal, resetInspectorStoreForTest, setInspectorOpen } from '../inspector-store'

const principal = vi.hoisted(() => ({ value: null as { kind: string } | null }))
vi.mock('@/hooks/use-principal', () => ({ usePrincipal: () => principal.value }))

const withClient = (node: ReactNode) => <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>

beforeEach(() => {
  localStorage.clear()
  resetInspectorStoreForTest()
  principal.value = { kind: 'operator' }
})

describe('the header Sessions button', () => {
  it('opens a folded inspector at its Sessions section', () => {
    setInspectorOpen('S1', false)
    render(withClient(<SessionsButton chatId="S1" />))
    fireEvent.click(screen.getByRole('button', { name: 'Show the session tree' }))
    expect(isInspectorOpen('S1')).toBe(true)
    expect(pendingInspectorReveal('S1')?.section).toBe('sessions')
  })

  it('asks again each press, so an open inspector brings the section back into view', () => {
    render(withClient(<SessionsButton chatId="S1" />))
    const button = screen.getByRole('button', { name: 'Show the session tree' })
    fireEvent.click(button)
    const first = pendingInspectorReveal('S1')?.seq
    fireEvent.click(button)
    expect(pendingInspectorReveal('S1')?.seq).toBeGreaterThan(first!)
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

describe('the folded inspector strip', () => {
  it('pulses a dot only while the session is working, since the status is folded away with it', () => {
    const { rerender } = render(<InspectorToggle onOpen={() => {}} />)
    expect(document.querySelector('[data-inspector-toggle-working]')).toBeNull()
    rerender(<InspectorToggle onOpen={() => {}} working />)
    expect(screen.getByRole('img', { name: 'Working' })).toBeTruthy()
  })
})
