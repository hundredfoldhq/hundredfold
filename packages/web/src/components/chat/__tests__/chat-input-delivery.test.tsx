import '@/test/preload-dialogs'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatInput } from '../chat-input'
import { SEND_DELIVERY_STORAGE_KEY } from '../send-delivery'

vi.mock('@/hooks/use-employees', () => { const data = { employees: [] }; return { useOrg: () => ({ data }) } })
vi.mock('@/hooks/use-skills', () => { const data: never[] = []; const refetch = vi.fn(); return { useSkills: () => ({ data, refetch }) } })

const props = { disabled: false, loading: true, onNewSession: vi.fn(), onStatusRequest: vi.fn() }

beforeAll(() => { Element.prototype.scrollIntoView ??= () => {} })
beforeEach(() => { sessionStorage.clear(); localStorage.clear() })

const select = () => screen.getByRole('combobox', { name: 'Delivery for the next message' })

async function choose(label: 'Queue' | 'Send now') {
  await userEvent.click(select())
  await userEvent.click(await screen.findByRole('option', { name: label }))
}

function typeAndEnter(text: string, init: KeyboardEventInit = {}) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ...init })
}

describe('composer delivery choice while a turn runs', () => {
  it('queues by default: Enter sends with interrupt off', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)
    expect(select().textContent).toBe('Queue')

    typeAndEnter('wait for it')

    await waitFor(() => expect(onSend).toHaveBeenCalledWith('wait for it', undefined, false))
  })

  it('send-now interrupts, and the choice is remembered', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    const first = render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)
    await choose('Send now')
    expect(localStorage.getItem(SEND_DELIVERY_STORAGE_KEY)).toBe('now')

    typeAndEnter('do this instead')
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('do this instead', undefined, true))
    first.unmount()

    render(<ChatInput {...props} sessionId="s2" onSend={onSend} />)
    expect(select().textContent).toBe('Send now')
  })

  it('Alt+Enter sends with the selected delivery, the same as Enter', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)

    typeAndEnter('just this once', { altKey: true })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('just this once', undefined, false))
    expect(select().textContent).toBe('Queue')

    onSend.mockClear()
    await choose('Send now')
    typeAndEnter('and this', { altKey: true })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('and this', undefined, true))
    expect(select().textContent).toBe('Send now')
  })

  it('does not show an Alt+Enter hint', () => {
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)
    expect(screen.queryByText(/Alt\+Enter/i)).toBeNull()
  })

  it('the placeholder says what Enter will do', async () => {
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)
    expect(screen.getByRole('textbox').getAttribute('placeholder')).toMatch(/queue/i)

    await choose('Send now')

    expect(screen.getByRole('textbox').getAttribute('placeholder')).toMatch(/interrupt/i)
    expect(screen.getByRole('textbox').getAttribute('placeholder')).not.toMatch(/queue/i)
  })

  it('shows no delivery choice when no turn is running', () => {
    render(<ChatInput {...props} loading={false} sessionId="s1" onSend={vi.fn()} />)
    expect(screen.queryByRole('combobox', { name: 'Delivery for the next message' })).toBeNull()
  })
})

describe('the delivery select', () => {
  it('sits immediately left of the send button, and the old Next message toggle is gone', () => {
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} onInterrupt={vi.fn()} />)

    const wrapper = screen.getByTestId('delivery-select')
    // Attached to Send as its left end, in the same group as the schedule segment, not a separate control before it.
    expect(wrapper.nextElementSibling).toBe(document.querySelector('[data-send-mode]'))
    expect(wrapper.parentElement).toBe(document.querySelector('[data-send-mode]')!.parentElement)
    expect(screen.queryByText('Next message:')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Delivery for the next message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Queue' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull()
    expect(document.querySelectorAll('[aria-label="Delivery for the next message"]')).toHaveLength(1)
  })

  it('opens a list of the two modes, marks the current one, and is operable by keyboard', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)

    select().focus()
    await userEvent.keyboard('{ArrowDown}')
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['Queue', 'Send now'])
    expect(screen.getByRole('option', { name: 'Queue' }).getAttribute('aria-selected')).toBe('true')

    await userEvent.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull())
    expect(select().textContent).toBe('Send now')
    expect(localStorage.getItem(SEND_DELIVERY_STORAGE_KEY)).toBe('now')

    // Escape closes without choosing.
    await userEvent.click(select())
    await screen.findAllByRole('option')
    await userEvent.keyboard('{ArrowUp}{Escape}')
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull())
    expect(select().textContent).toBe('Send now')
  })
})
