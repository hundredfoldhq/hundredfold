import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatInput } from '../chat-input'
import { SEND_DELIVERY_STORAGE_KEY } from '../send-delivery'

vi.mock('@/hooks/use-employees', () => { const data = { employees: [] }; return { useOrg: () => ({ data }) } })
vi.mock('@/hooks/use-skills', () => { const data: never[] = []; const refetch = vi.fn(); return { useSkills: () => ({ data, refetch }) } })

const props = { disabled: false, loading: true, onNewSession: vi.fn(), onStatusRequest: vi.fn() }

beforeEach(() => { sessionStorage.clear(); localStorage.clear() })

function typeAndEnter(text: string, init: KeyboardEventInit = {}) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ...init })
}

describe('composer delivery choice while a turn runs', () => {
  it('queues by default: Enter sends with interrupt off', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)
    expect(screen.getByRole('button', { name: 'Queue' }).getAttribute('aria-pressed')).toBe('true')

    typeAndEnter('wait for it')

    await waitFor(() => expect(onSend).toHaveBeenCalledWith('wait for it', undefined, false))
  })

  it('send-now interrupts, and the choice is remembered', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    const first = render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }))
    expect(localStorage.getItem(SEND_DELIVERY_STORAGE_KEY)).toBe('now')

    typeAndEnter('do this instead')
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('do this instead', undefined, true))
    first.unmount()

    render(<ChatInput {...props} sessionId="s2" onSend={onSend} />)
    expect(screen.getByRole('button', { name: 'Send now' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('Alt+Enter sends with the selected delivery, the same as Enter', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)

    typeAndEnter('just this once', { altKey: true })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('just this once', undefined, false))
    expect(screen.getByRole('button', { name: 'Queue' }).getAttribute('aria-pressed')).toBe('true')

    onSend.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }))
    typeAndEnter('and this', { altKey: true })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('and this', undefined, true))
    expect(screen.getByRole('button', { name: 'Send now' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('does not show an Alt+Enter hint', () => {
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)
    expect(screen.queryByText(/Alt\+Enter/i)).toBeNull()
  })

  it('the placeholder says what Enter will do', () => {
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)
    expect(screen.getByRole('textbox').getAttribute('placeholder')).toMatch(/queue/i)

    fireEvent.click(screen.getByRole('button', { name: 'Send now' }))

    expect(screen.getByRole('textbox').getAttribute('placeholder')).toMatch(/interrupt/i)
    expect(screen.getByRole('textbox').getAttribute('placeholder')).not.toMatch(/queue/i)
  })

  it('shows no delivery choice when no turn is running', () => {
    render(<ChatInput {...props} loading={false} sessionId="s1" onSend={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Queue' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull()
  })
})
