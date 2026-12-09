import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { render } from './session-providers'
import { ChatMessages } from '../chat-messages'
import { parseAgentRelay } from '../agent-relay'
import { ChatBlockInline } from '../chat-blocks'
import type { Message } from '@/lib/conversations'

vi.mock('@/lib/api', () => ({
  api: { getSession: vi.fn().mockResolvedValue({ messages: [] }) },
}))

describe('agent relays', () => {
  it('parses the banner form with and without a hop tag', () => {
    expect(parseAgentRelay({
      id: 'r1',
      role: 'notification',
      content: '📨 From market-scout: Found three fresh checkout threads.',
      timestamp: 1,
    })).toEqual({
      fromLabel: 'market-scout',
      fromDisplay: 'Market Scout',
      hops: undefined,
      maxHops: undefined,
      text: 'Found three fresh checkout threads.',
    })

    expect(parseAgentRelay({
      id: 'r2',
      role: 'notification',
      content: '📨 From growth-ops [hop 2/12]: Relaying from scout: cross-reference first.',
      timestamp: 1,
    })).toMatchObject({ fromLabel: 'growth-ops', hops: 2, maxHops: 12, text: 'Relaying from scout: cross-reference first.' })
  })

  it('parses the engine-prompt form and strips the reply instruction', () => {
    const parsed = parseAgentRelay({
      id: 'r3',
      role: 'notification',
      content: '📨 Message from session abc-123 (hundredfold-dev) [hop 3/12]:\n\nTypecheck is green.\n\nTo reply: send_to_session { sessionId: "abc-123" }. If this exchange is going in circles, stop.',
      timestamp: 1,
    })
    expect(parsed).toMatchObject({ fromLabel: 'hundredfold-dev', hops: 3, text: 'Typecheck is green.' })
  })

  it('does not claim ordinary notifications or user messages', () => {
    expect(parseAgentRelay({ id: 'n', role: 'notification', content: 'Usage limit reached.', timestamp: 1 })).toBeNull()
    expect(parseAgentRelay({ id: 'u', role: 'user', content: '📨 From x: hi', timestamp: 1 })).toBeNull()
  })

  it('prefers structured agent-relay meta over the banner text', () => {
    expect(parseAgentRelay({
      id: 'r-meta',
      role: 'notification',
      content: '📨 From growth-ops [hop 2/12]: Truncated banner text…',
      timestamp: 1,
      meta: {
        kind: 'agent-relay',
        fromSessionId: 'session-a',
        fromLabel: 'growth-ops',
        fromEmployee: 'growth-ops',
        hops: 2,
        maxHops: 12,
        fullMessage: 'The complete relayed message.',
      },
    })).toEqual({
      fromLabel: 'growth-ops',
      fromDisplay: 'Growth Ops',
      fromSessionId: 'session-a',
      hops: 2,
      maxHops: 12,
      text: 'The complete relayed message.',
    })
  })

  it('renders the full meta body inline and links the sender to its session', () => {
    const openSession = vi.fn()
    const onPeek = vi.fn()
    const messages: Message[] = [{
      id: 'relay-meta',
      role: 'notification',
      content: '📨 From growth-ops [hop 2/12]: Line one of the relay…',
      timestamp: 100,
      meta: {
        kind: 'agent-relay',
        fromSessionId: 'session-a',
        fromLabel: 'growth-ops',
        hops: 2,
        maxHops: 12,
        fullMessage: 'Line one of the relay.\n\nSecond paragraph the banner clip dropped.',
      },
    }]

    const { container } = render(<ChatMessages messages={messages} loading={false} onPeek={onPeek} />, { openSession })

    expect(screen.getByText('hop 2')).toBeTruthy()
    // The whole message is in the transcript: nothing to click to read it.
    expect(screen.getByText('Line one of the relay.')).toBeTruthy()
    expect(screen.getByText('Second paragraph the banner clip dropped.')).toBeTruthy()
    expect(container.querySelector('[data-comms-state="relay"]')).toBeTruthy()
    // The sender's name opens its session in the app's tab system, not the peek panel.
    fireEvent.click(screen.getByRole('link', { name: 'Growth Ops' }))
    expect(openSession).toHaveBeenCalledWith('session-a')
    expect(onPeek).not.toHaveBeenCalled()
  })

  it('renders legacy banner-only relays inline with the sender as plain text when no session exists', () => {
    const messages: Message[] = [{
      id: 'relay-legacy',
      role: 'notification',
      content: '📨 From growth-ops: A legacy relay with no meta.',
      timestamp: 100,
    }]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Growth Ops')).toBeTruthy()
    expect(screen.getByText('A legacy relay with no meta.')).toBeTruthy()
    expect(container.querySelector('[data-comms-state="relay"]')).toBeTruthy()
  })

  it('renders the relay inline with a hop badge and no meta verb', () => {
    const messages: Message[] = [{
      id: 'relay',
      role: 'notification',
      content: '📨 From growth-ops [hop 2/12]: Cross-reference the drop-off complaints against the flag gaps.',
      timestamp: 100,
    }]

    const { container } = render(<ChatMessages messages={messages} loading={false} />)

    expect(container.querySelector('[data-comms-state="relay"]')).toBeTruthy()
    expect(container.querySelector('.notification-msg-bubble')).toBeNull()
    expect(screen.queryByText('messaged')).toBeNull()
    expect(screen.getByText('hop 2')).toBeTruthy()
    expect(screen.queryByText(/📨/)).toBeNull()
    expect(screen.getByText(/Cross-reference the drop-off complaints/)).toBeTruthy()
  })

  it('hides the hop badge for first-hop sends', () => {
    const messages: Message[] = [{
      id: 'relay',
      role: 'notification',
      content: '📨 From market-scout: Fresh threads found.',
      timestamp: 100,
    }]
    render(<ChatMessages messages={messages} loading={false} />)
    expect(screen.queryByText(/hop/)).toBeNull()
  })
})

describe('dispatch rows', () => {
  it('lifts send_to_session tool calls out of the tool group as a generic dispatch row', () => {
    const messages: Message[] = [
      { id: 't1', role: 'assistant', content: 'Used file_read', timestamp: 100, toolCall: 'file_read' },
      { id: 't2', role: 'assistant', content: 'Used send_to_session', timestamp: 101, toolCall: 'mcp__hundredfold__send_to_session' },
      { id: 't3', role: 'assistant', content: 'Used file_edit', timestamp: 102, toolCall: 'file_edit' },
    ]

    const { container } = render(<ChatMessages messages={messages} loading={false} />)

    const dispatch = container.querySelector('[data-dispatch="generic"]')
    expect(dispatch).toBeTruthy()
    expect(dispatch!.textContent).toContain('Messaged')
    expect(dispatch!.textContent).toContain('another session')
    // The surrounding tool calls stay grouped (as two split groups of one).
    expect(screen.getAllByText(/1 tool/).length).toBe(2)
  })

  it('skips raw send_to_session calls when a structured dispatch block exists', () => {
    const messages: Message[] = [
      { id: 't1', role: 'assistant', content: 'Used send_to_session', timestamp: 100, toolCall: 'send_to_session' },
      {
        id: 'b1',
        role: 'assistant',
        content: 'Followed up',
        timestamp: 101,
        blocks: [{
          id: 'dp-1',
          type: 'dispatch',
          version: 1,
          status: 'done',
          payload: {
            targetSessionId: 'child-9',
            employee: 'hundredfold-dev',
            employeeDisplay: 'Hundredfold Dev',
            preview: 'Also check the mobile breakpoint.',
            sentAt: 101,
          },
        }],
      },
    ]
    const onPeek = vi.fn()

    const { container } = render(
      <ChatMessages messages={messages} loading={false} onPeek={onPeek} />,
    )

    // One row, drawn like a message coming back: the target linked by name, the text below it, no side panel.
    expect(container.querySelector('[data-dispatch="generic"]')).toBeNull()
    expect(container.querySelectorAll('[data-dispatch="session-link"]')).toHaveLength(1)
    expect(container.querySelector('[data-dispatch="linked"]')).toBeNull()
    const row = container.querySelector('[data-dispatch="session-link"]')!
    expect(row.textContent).toContain('Messaged session')
    expect(row.textContent).toContain('Hundredfold Dev')
    expect(row.textContent).toContain('Also check the mobile breakpoint.')
    expect(row.querySelector('button[aria-label^="Followed up"]')).toBeNull()
    const link = screen.getByRole('link', { name: 'Hundredfold Dev' })
    expect(link.getAttribute('href')).toBe('/?session=child-9')
    fireEvent.click(link)
    expect(onPeek).not.toHaveBeenCalled()
  })

  it('keeps the row of a send into a session no dispatch block covers', () => {
    const call = (id: string, sessionId: string): Message => ({
      id, role: 'assistant', content: 'Used send_to_session', timestamp: 100, toolCall: 'send_to_session', meta: { tool: { input: { sessionId, message: 'hi' } } },
    })
    const messages: Message[] = [
      call('t-child', 'child-9'),
      call('t-other', 'other-4'),
      {
        id: 'b1', role: 'assistant', content: 'Followed up', timestamp: 101,
        blocks: [{ id: 'dp-1', type: 'dispatch', version: 1, status: 'done', payload: { targetSessionId: 'child-9', employee: 'dev', employeeDisplay: 'Dev', preview: 'hi', sentAt: 101 } }],
      },
    ]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    // The child's follow-up shows once (its block), the other send shows once (its call).
    expect(container.querySelectorAll('[data-dispatch="session-link"]')).toHaveLength(2)
    expect(container.querySelector('[data-source-message-id="t-child"]')).toBeNull()
    expect(container.querySelector('[data-source-message-id="t-other"]')).toBeTruthy()
  })
})

describe('a failed send beside a covering dispatch block', () => {
  it('keeps the failed call\'s own row, since it made no block', () => {
    const call = (id: string, isError: boolean): Message => ({
      id, role: 'assistant', content: 'Used send_to_session', timestamp: 100, toolCall: 'send_to_session', meta: { tool: { input: { sessionId: 'child-9', message: 'hi' }, ...(isError ? { isError: true } : {}) } },
    })
    const messages: Message[] = [
      call('t-ok', false),
      call('t-failed', true),
      {
        id: 'b1', role: 'assistant', content: 'Followed up', timestamp: 101,
        blocks: [{ id: 'dp-1', type: 'dispatch', version: 1, status: 'done', payload: { targetSessionId: 'child-9', employee: 'dev', employeeDisplay: 'Dev', preview: 'hi', sentAt: 101 } }],
      },
    ]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    expect(container.querySelector('[data-source-message-id="t-ok"]')).toBeNull()
    const failed = container.querySelector('[data-source-message-id="t-failed"]')!
    expect(failed.textContent).toContain('Could not message session')
  })
})

describe('dispatch block inline', () => {
  it('renders a dispatch block as the message itself under a linked name, long ones behind Show more', () => {
    const onPeek = vi.fn()
    const long = `${'Pull the 28-day baseline and compare it with the trailing quarter. '.repeat(10)}\n\nThen report back.`
    const { container } = render(
      <ChatBlockInline
        onPeek={onPeek}
        block={{
          id: 'dp-2',
          type: 'dispatch',
          version: 1,
          status: 'done',
          payload: {
            targetSessionId: 'child-7',
            employee: 'analyst',
            employeeDisplay: 'Analyst',
            preview: 'Pull the 28-day baseline and compare it with the trailing quarter. Pull the…',
            message: long,
            sentAt: 1,
          },
        }}
      />,
    )
    expect(screen.getByRole('link', { name: 'Analyst' }).getAttribute('href')).toBe('/?session=child-7')
    expect(container.querySelector('[data-dispatch="session-link"]')!.textContent).toContain('Messaged session')
    expect(screen.queryByRole('button', { name: /Followed up/ })).toBeNull()
    expect(container.querySelector('[data-relay-body="clipped"]')!.textContent).toContain('Then report back.')
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(container.querySelector('[data-relay-body="full"]')).toBeTruthy()
    expect(onPeek).not.toHaveBeenCalled()
  })

  it('shows a short message whole, and an older block that carries only its preview', () => {
    const block = (id: string, extra: Record<string, unknown>) => ({
      id, type: 'dispatch' as const, version: 1, status: 'done' as const,
      payload: { targetSessionId: 'child-7', employee: 'analyst', employeeDisplay: 'Analyst', preview: 'Pull the baseline.', sentAt: 1, ...extra },
    })
    const { container, rerender } = render(<ChatBlockInline block={block('dp-a', { message: 'Pull the baseline.\nThanks.' })} />)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
    expect(container.querySelector('[data-relay-body="full"]')!.textContent).toContain('Thanks.')
    rerender(<ChatBlockInline block={block('dp-b', {})} />)
    expect(container.querySelector('[data-relay-body="full"]')!.textContent).toBe('Pull the baseline.')
  })

  it('applies a capped one-time live arrival without changing the dispatch identity', () => {
    const { container } = render(
      <ChatBlockInline
        arrival={{ nonce: 7, delayMs: 900 }}
        onPeek={vi.fn()}
        block={{
          id: 'dp-live',
          type: 'dispatch',
          version: 1,
          status: 'done',
          payload: {
            targetSessionId: 'child-live',
            employee: 'analyst',
            employeeDisplay: 'Analyst',
            preview: 'Check the live row.',
            sentAt: 1,
          },
        }}
      />,
    )

    const arrival = container.querySelector('[data-dispatch-arrival="7"]') as HTMLElement
    expect(arrival).toBeTruthy()
    expect(arrival.className).toContain('w-full')
    expect(arrival.className).toContain('max-w-full')
    expect(arrival.className).toContain('min-w-0')
    expect(arrival.querySelector('.dispatch-arrive-inner')?.className).toContain('min-w-0')
    expect(arrival.querySelector('.dispatch-arrive-inner')?.className).toContain('max-w-full')
    expect(arrival.style.getPropertyValue('--arrive-delay')).toBe('120ms')
    expect(arrival.querySelector('[data-dispatch="session-link"]')).toBeTruthy()
    expect(container.querySelector('[data-delegation-arrival]')).toBeNull()
  })
})
