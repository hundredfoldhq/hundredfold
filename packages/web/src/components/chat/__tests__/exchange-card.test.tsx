import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { render } from './session-providers'
import { ChatMessages } from '../chat-messages'
import type { Message } from '@/lib/conversations'
import type { ChatBlock } from '@/lib/blocks'

const { getSessions, getSession, getOrg } = vi.hoisted(() => ({
  getSessions: vi.fn(),
  getSession: vi.fn(),
  getOrg: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: { getSessions, getSession, getOrg } }))

const T0 = 1_780_000_000_000

beforeEach(() => {
  getSessions.mockReset().mockResolvedValue({ sessions: [{ id: 'peer', title: 'Tile cache API', employee: 'dev' }], counts: {}, perGroup: 50 })
  getSession.mockReset().mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))
  getOrg.mockReset().mockResolvedValue({ employees: [] })
})

const asked: Message = {
  id: 'asked', role: 'assistant', content: 'Used send_to_session', timestamp: T0, toolCall: 'send_to_session',
  meta: { tool: { input: { sessionId: 'peer', message: 'Is the **endpoint** up?\n\nStaging is fine.' } } },
}
const answered: Message = {
  id: 'answered', role: 'notification', content: '📨 From dev: It is up.', timestamp: T0 + 60_000,
  meta: { kind: 'agent-relay', fromSessionId: 'peer', fromLabel: 'dev', hops: 3, maxHops: 12, fullMessage: 'It is up on staging.\n\nSecond paragraph.' },
}

const card = () => screen.getByRole('group', { name: /^Exchange with/ })
const toggle = () => screen.getByRole('button', { name: /(Show|Hide) the exchange with/ })

describe('the exchange card', () => {
  it('rests collapsed: the other chat, the state, both times, and one line', async () => {
    render(<ChatMessages messages={[asked, answered]} loading={false} />)
    await screen.findByRole('link', { name: 'Tile cache API' })

    expect(screen.getAllByRole('group', { name: /^Exchange with/ })).toHaveLength(1)
    // A hop past the first is in the label only.
    expect(card().getAttribute('aria-label')).toBe('Exchange with Tile cache API, Replied, hop 3')
    expect(card().textContent).not.toContain('hop 3')
    expect(card().textContent).toContain('Replied')
    expect(card().querySelector('[title="Sent"]')).toBeTruthy()
    expect(card().querySelector('[title="Received"]')).toBeTruthy()
    const summary = card().querySelector('[data-exchange-summary]')!
    expect(summary.textContent).toContain('You asked')
    expect(summary.textContent).toContain('It is up on staging.')
    expect(summary.textContent).not.toContain('Second paragraph')
    expect(card().querySelector('[data-exchange-half]')).toBeNull()
  })

  it('opens to both halves in the order they happened, and closes again', () => {
    render(<ChatMessages messages={[asked, answered]} loading={false} />)
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle())

    const rows = card().querySelectorAll('[data-exchange-half]')
    expect([...rows].map((half) => half.getAttribute('data-exchange-half'))).toEqual(['out', 'in'])
    expect(rows[0].textContent).toContain('You asked')
    expect(rows[0].querySelector('strong')!.textContent).toBe('endpoint')
    expect(rows[1].textContent).toContain('Dev replied')
    expect(rows[1].textContent).toContain('Second paragraph.')
    expect(toggle().getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(toggle())
    expect(card().querySelector('[data-exchange-half]')).toBeNull()
  })

  it('reads "<Name> asked", then "You replied", when the other chat asked first', () => {
    const reply: Message = { ...asked, id: 'reply', timestamp: T0 + 120_000 }
    render(<ChatMessages messages={[answered, reply]} loading={false} />)
    expect(card().querySelector('[data-exchange-summary]')!.textContent).toContain('Dev asked')
    fireEvent.click(toggle())
    expect(card().querySelectorAll('[data-exchange-half]')[1].textContent).toContain('You replied')
  })

  it('opens from its one line too', () => {
    render(<ChatMessages messages={[asked]} loading={false} />)
    fireEvent.click(card().querySelector('[data-exchange-summary]')!)
    expect(card().querySelectorAll('[data-exchange-half]')).toHaveLength(1)
  })

  it('draws the request where it was sent until the reply arrives, then where the reply landed', () => {
    const between: Message = { id: 'between', role: 'assistant', content: 'Carrying on.', timestamp: T0 + 30_000 }
    const order = (container: HTMLElement) => [...container.querySelectorAll('[data-message-id]')].map((row) => row.getAttribute('data-message-id'))
    const waiting = render(<ChatMessages messages={[asked, between]} loading={false} />)
    expect(order(waiting.container)).toEqual(['asked', 'between'])
    waiting.unmount()
    const replied = render(<ChatMessages messages={[asked, between, answered]} loading={false} />)
    expect(order(replied.container)).toEqual(['between', 'answered'])
  })

  it('draws a card for each of several callbacks arriving together', () => {
    const reply = (n: number): Message => ({
      id: `c${n}`, role: 'notification', content: '📩 Dev replied\nok', timestamp: T0 + n,
      meta: { kind: 'child-reply', employee: 'dev', employeeDisplay: 'Dev', childSessionId: `kid-${n}`, fullMessage: `Report ${n}.` },
    })
    const { container } = render(<ChatMessages messages={[reply(1), reply(2), reply(3)]} loading={false} />)
    expect(container.querySelectorAll('[data-exchange]')).toHaveLength(3)
    expect(container.textContent).not.toContain('reports')
  })
})

describe('the state pill', () => {
  const failedSend: Message = { ...asked, id: 'failed', meta: { tool: { input: { sessionId: 'peer', message: 'x' }, isError: true } } }
  const childError: Message = {
    id: 'error', role: 'notification', content: "⚠️ Dev couldn't finish\nThe build failed.", timestamp: T0,
    meta: { kind: 'child-error', employee: 'dev', employeeDisplay: 'Dev', childSessionId: 'peer' },
  }

  it.each([
    ['replied', 'Replied', [asked, answered]],
    ['waiting', 'Waiting', [asked]],
    ['message', 'Message', [answered]],
    ['failed', 'Failed', [failedSend]],
    ['failed', 'Failed', [childError]],
  ] as const)('%s reads %s', (state, label, messages) => {
    render(<ChatMessages messages={[...messages]} loading={false} />)
    expect(card().getAttribute('data-exchange')).toBe(state)
    expect(card().querySelector('.chip__label')!.textContent).toBe(label)
  })

  it('marks a failure in red text with an icon, and no side stripe', () => {
    render(<ChatMessages messages={[childError]} loading={false} />)
    const line = card().querySelector('[data-exchange-summary] span:not(.sr-only)')!
    expect(line.className).toContain('text-[var(--system-red)]')
    expect(line.querySelector('svg')).toBeTruthy()
    expect(card().querySelector('[data-exchange-header]')!.className).toContain('var(--danger)')
    expect(card().innerHTML).not.toMatch(/\bborder-l\b|\bborder-l-/)
  })
})

describe('the other chat', () => {
  it('is named by a link that opens it in the app tabs', async () => {
    const openSession = vi.fn()
    render(<ChatMessages messages={[answered]} loading={false} />, { openSession })
    fireEvent.click(await screen.findByRole('link', { name: 'Tile cache API' }))
    expect(openSession).toHaveBeenCalledWith('peer')
  })

  it('has a button that opens it as a tab beside this one', async () => {
    const onPeek = vi.fn()
    render(<ChatMessages messages={[asked, answered]} loading={false} onPeek={onPeek} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open Tile cache API in a tab' }))
    expect(onPeek).toHaveBeenCalledWith(expect.objectContaining({ kind: 'relay', sessionId: 'peer', messageId: 'answered' }))
  })

  it('moves the focus to the chevron when the one line opens it', () => {
    render(<ChatMessages messages={[asked, answered]} loading={false} />)
    const summary = card().querySelector<HTMLButtonElement>('[data-exchange-summary]')!
    summary.focus()
    fireEvent.click(summary)
    expect(document.activeElement).toBe(toggle())
  })

  it('keeps the time divider over a card whose first message moved down to its answer', () => {
    const before: Message = { id: 'before', role: 'user', content: 'Check the endpoint', timestamp: T0 - 30 * 3_600_000 }
    const { rerender } = render(<ChatMessages messages={[before, asked]} loading={false} />)
    const dividers = () => screen.queryAllByText(/\d:\d\d(\s[AP]M)?$/).filter((node) => !node.closest('[data-exchange]')).length
    const waiting = dividers()
    rerender(<ChatMessages messages={[before, asked, answered]} loading={false} />)
    expect(dividers()).toBe(waiting)
  })

  it('keeps the divider when a blank thought follows the message that moved down', () => {
    const hour = 3_600_000
    const messages: Message[] = [
      { id: 'prose', role: 'assistant', content: 'Waiting on them.', timestamp: T0 - 30 * hour },
      { ...answered, id: 'question', timestamp: T0 },
      { id: 'blank', role: 'thinking', content: '', timestamp: T0 + 5_000 },
      { ...asked, id: 'reply', timestamp: T0 + 60_000 },
    ]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    // The card sits thirty hours after the row above it, so its own row opens with a date.
    const row = container.querySelector('[data-exchange]')!.closest('[data-message-id]')!
    expect(row.firstElementChild!.textContent).toMatch(/\d:\d\d(\s[AP]M)?$/)
  })

  it('draws no divider inside a run of calls that steps over a blank thought', () => {
    const tool = (id: string, at: number): Message => ({ id, role: 'assistant', content: 'Used Bash', timestamp: T0 + at, toolCall: 'Bash' })
    const messages: Message[] = [
      tool('a', 0),
      { id: 'blank', role: 'thinking', content: '', timestamp: T0 + 60_000 },
      tool('b', 600_000),
      { id: 'said', role: 'assistant', content: 'Done.', timestamp: T0 + 602_000 },
    ]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    // One over the first row of the transcript, and none above the answer two seconds after the last call.
    expect(container.textContent!.match(/\d:\d\d(\s[AP]M)?/g)).toHaveLength(1)
  })

  it('falls back to opening it directly where there are no tabs to sit beside', async () => {
    const openSession = vi.fn()
    render(<ChatMessages messages={[asked]} loading={false} />, { openSession })
    fireEvent.click(await screen.findByRole('button', { name: 'Open Tile cache API in a tab' }))
    expect(openSession).toHaveBeenCalledWith('peer')
  })

  it('has no link and no open button once it is gone', async () => {
    getSessions.mockResolvedValue({ sessions: [], counts: {}, perGroup: 50 })
    render(<ChatMessages messages={[answered]} loading={false} />)
    await screen.findByTestId('session-link-gone-peer')
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('button', { name: /in a tab/ })).toBeNull()
  })
})

describe('a delegation', () => {
  const block = (status: ChatBlock['status']): ChatBlock => ({
    id: 'dg-1', type: 'delegation', version: 1, status,
    payload: { employee: 'design-lead', employeeDisplay: 'Design Lead', title: 'Redesign the canvas', childSessionId: 'peer', dispatchedAt: T0 },
  })
  const delegated = (status: ChatBlock['status']): Message => ({ id: 'dg', role: 'assistant', content: 'Redesign the canvas', timestamp: T0, blocks: [block(status)] })

  it('is the same card, waiting with its title for a line, and nothing else in its row', () => {
    const { container } = render(<ChatMessages messages={[delegated('running')]} loading={false} />)
    expect(card().getAttribute('data-exchange')).toBe('waiting')
    expect(card().textContent).toContain('Redesign the canvas')
    expect(container.querySelectorAll('[data-message-id]')).toHaveLength(1)
    expect(container.querySelector('.assistant-transcript')).toBeNull()
  })

  it('stays the same card when its call row\'s result lands', () => {
    const call: Message = {
      id: 'call', role: 'assistant', content: 'Used delegate_task', timestamp: T0, toolCall: 'delegate_task',
      meta: { tool: { input: { task: 'The whole brief.' }, output: '{"sessionId":"peer"}' } },
    }
    const { rerender } = render(<ChatMessages messages={[delegated('running')]} loading={false} />)
    const before = card()
    rerender(<ChatMessages messages={[call, delegated('running')]} loading={false} />)
    expect(card()).toBe(before)
    fireEvent.click(toggle())
    expect(card().textContent).toContain('The whole brief.')
  })

  it('arrives once, on its own delay', () => {
    const arrivals = new Map([['dg-1', { nonce: 3, delayMs: 900 }]])
    const { container } = render(<ChatMessages messages={[delegated('running')]} loading={false} blockArrivals={arrivals} />)
    const wrapper = container.querySelector<HTMLElement>('[data-exchange-arrival="3"]')!
    expect(wrapper.style.getPropertyValue('--exchange-arrival-delay')).toBe('180ms')
    expect(wrapper.querySelector('[data-exchange]')).toBeTruthy()
  })

  describe('once it has arrived', () => {
    // The arrival wrapper is a grid whose row grows from 0fr. A grid left standing keeps the row height it resolved
    // at the width the card arrived at in some engines (WebKit, under the Linux desktop app): narrow the pane and the
    // header wraps, but the card stays clipped to the old height. The transcript keeps the arrival for good, so the
    // wrapper has to end the entrance itself, and without remounting the card.
    it('stops being a grid, without remounting the card', () => {
      vi.useFakeTimers()
      try {
        const arrivals = new Map([['dg-1', { nonce: 3, delayMs: 60 }]])
        const { container } = render(<ChatMessages messages={[delegated('running')]} loading={false} blockArrivals={arrivals} />)
        const wrapper = container.querySelector<HTMLElement>('[data-exchange-arrival="3"]')!
        const before = card()
        expect(wrapper.classList.contains('exchange-arrival')).toBe(true)
        expect(wrapper.firstElementChild?.classList.contains('exchange-arrival-inner')).toBe(true)

        act(() => { vi.advanceTimersByTime(60 + 599) })
        expect(wrapper.classList.contains('exchange-arrival')).toBe(true)

        act(() => { vi.advanceTimersByTime(1) })
        expect(container.querySelector('.exchange-arrival, .exchange-arrival-inner')).toBeNull()
        expect(wrapper.style.getPropertyValue('--exchange-arrival-delay')).toBe('')
        expect(container.querySelector('[data-exchange-arrival="3"]')).toBe(wrapper)
        expect(card()).toBe(before)
      } finally {
        vi.useRealTimers()
      }
    })

    // The path that has the bug: a card made of messages (no block id) takes its arrival from the transcript's
    // arrival bookkeeping, which never lets go of it. The block path above is deleted by the live session at
    // delayMs + 420ms, before this timer, so on its own it would pass without the fix.
    it('ends the entrance of a card made of messages, whose arrival is never cleared', () => {
      vi.useFakeTimers()
      try {
        const before: Message = { id: 'before', role: 'user', content: 'Ask the other chat.', timestamp: T0 - 60_000 }
        const { container, rerender } = render(<ChatMessages messages={[before]} loading={false} />)
        act(() => { vi.advanceTimersByTime(50) })
        rerender(<ChatMessages messages={[before, asked]} loading={false} />)
        rerender(<ChatMessages messages={[before, asked, answered]} loading={false} />)
        const arrived = container.querySelector<HTMLElement>('.exchange-arrival')
        expect(arrived).toBeTruthy()
        const before2 = card()

        act(() => { vi.advanceTimersByTime(2000) })
        expect(container.querySelector('.exchange-arrival, .exchange-arrival-inner')).toBeNull()
        expect(card()).toBe(before2)
        expect(arrived!.isConnected).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    })

    it('plays again for a card that arrives afterwards', () => {
      vi.useFakeTimers()
      try {
        const first = new Map([['dg-1', { nonce: 3, delayMs: 0 }]])
        const { container, rerender } = render(<ChatMessages messages={[delegated('running')]} loading={false} blockArrivals={first} />)
        act(() => { vi.advanceTimersByTime(600) })
        expect(container.querySelector('.exchange-arrival')).toBeNull()

        const second = new Map([['dg-1', { nonce: 4, delayMs: 0 }]])
        rerender(<ChatMessages messages={[delegated('running')]} loading={false} blockArrivals={second} />)
        expect(container.querySelector('[data-exchange-arrival="4"]')?.classList.contains('exchange-arrival')).toBe(true)
        act(() => { vi.advanceTimersByTime(600) })
        expect(container.querySelector('.exchange-arrival')).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
