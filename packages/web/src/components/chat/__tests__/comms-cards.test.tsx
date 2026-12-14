import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { render } from './session-providers'
import { ChatMessages } from '../chat-messages'
import { parseAgentRelay } from '../agent-relay'
import type { Message } from '@/lib/conversations'

vi.mock('@/lib/api', () => ({
  api: { getSession: vi.fn().mockResolvedValue({ messages: [] }) },
}))

const openCards = () => screen.getAllByRole('button', { name: /Show the exchange with/ }).forEach((toggle) => fireEvent.click(toggle))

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

  it('carries the full meta body and links the sender to its session', () => {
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

    render(<ChatMessages messages={messages} loading={false} onPeek={onPeek} />, { openSession })

    // The hop count is in the card's label, not on it.
    expect(screen.getByRole('group', { name: 'Exchange with Growth Ops, Message, hop 2' })).toBeTruthy()
    expect(screen.queryByText('hop 2')).toBeNull()
    openCards()
    // The whole message is in the transcript.
    expect(screen.getByText('Line one of the relay.')).toBeTruthy()
    expect(screen.getByText('Second paragraph the banner clip dropped.')).toBeTruthy()
    // The sender's name opens its session in the app's tab system, not beside it.
    fireEvent.click(screen.getByRole('link', { name: 'Growth Ops' }))
    expect(openSession).toHaveBeenCalledWith('session-a')
    expect(onPeek).not.toHaveBeenCalled()
  })

  it('draws a legacy banner-only relay with the sender as plain text when no session exists', () => {
    const messages: Message[] = [{
      id: 'relay-legacy',
      role: 'notification',
      content: '📨 From growth-ops [hop 2/12]: A legacy relay with no meta.',
      timestamp: 100,
    }]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('button', { name: /in a tab/ })).toBeNull()
    expect(screen.getByText('Growth Ops')).toBeTruthy()
    expect(screen.getByText('A legacy relay with no meta.')).toBeTruthy()
    expect(container.querySelector('[data-exchange="message"]')).toBeTruthy()
    expect(container.querySelector('.notification-msg-bubble')).toBeNull()
    expect(screen.queryByText(/📨/)).toBeNull()
  })
})

const dispatchBlock = (id: string, target: string, extra: Record<string, unknown> = {}): Message => ({
  id: `m-${id}`,
  role: 'assistant',
  content: 'Followed up',
  timestamp: 101,
  blocks: [{
    id,
    type: 'dispatch',
    version: 1,
    status: 'done',
    payload: { targetSessionId: target, employee: 'hundredfold-dev', employeeDisplay: 'Hundredfold Dev', preview: 'Also check the mobile breakpoint.', sentAt: 101, ...extra },
  }],
})

const call = (id: string, sessionId: string, isError = false): Message => ({
  id, role: 'assistant', content: 'Used send_to_session', timestamp: 100, toolCall: 'send_to_session',
  meta: { tool: { input: { sessionId, message: 'hi' }, ...(isError ? { isError: true } : {}) } },
})

const drawnFrom = (container: HTMLElement) => [...container.querySelectorAll('[data-source-message-id]')].map((card) => card.getAttribute('data-source-message-id'))

describe('sends', () => {
  it('lifts send_to_session tool calls out of the tool group as a card', () => {
    const messages: Message[] = [
      { id: 't1', role: 'assistant', content: 'Used file_read', timestamp: 100, toolCall: 'file_read' },
      { id: 't2', role: 'assistant', content: 'Used send_to_session', timestamp: 101, toolCall: 'mcp__hundredfold__send_to_session' },
      { id: 't3', role: 'assistant', content: 'Used file_edit', timestamp: 102, toolCall: 'file_edit' },
    ]

    const { container } = render(<ChatMessages messages={messages} loading={false} />)

    expect(drawnFrom(container)).toEqual(['t2'])
    expect(container.querySelector('[data-exchange]')!.textContent).toContain('Another session')
    // The surrounding tool calls stay grouped (as two split groups of one).
    expect(screen.getAllByText(/1 tool/).length).toBe(2)
  })

  it('skips raw send_to_session calls when a structured dispatch block exists', () => {
    const onPeek = vi.fn()
    const messages: Message[] = [
      { id: 't1', role: 'assistant', content: 'Used send_to_session', timestamp: 100, toolCall: 'send_to_session' },
      dispatchBlock('dp-1', 'child-9'),
    ]

    const { container } = render(<ChatMessages messages={messages} loading={false} onPeek={onPeek} />)

    expect(drawnFrom(container)).toEqual(['m-dp-1'])
    const card = container.querySelector('[data-exchange="waiting"]')!
    expect(card.textContent).toContain('Hundredfold Dev')
    expect(card.textContent).toContain('Also check the mobile breakpoint.')
    const link = screen.getByRole('link', { name: 'Hundredfold Dev' })
    expect(link.getAttribute('href')).toBe('/?session=child-9')
    fireEvent.click(link)
    expect(onPeek).not.toHaveBeenCalled()
  })

  it('keeps the card of a send into a session no dispatch block covers', () => {
    const messages = [call('t-child', 'child-9'), call('t-other', 'other-4'), dispatchBlock('dp-1', 'child-9')]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    // The child's follow-up shows once (its block), the other send shows once (its call).
    expect(drawnFrom(container)).toEqual(['t-other', 'm-dp-1'])
  })

  it('keeps a failed send\'s own card beside a covering block, since it made none', () => {
    const messages = [call('t-ok', 'child-9'), call('t-failed', 'child-9', true), dispatchBlock('dp-1', 'child-9')]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    expect(drawnFrom(container)).toEqual(['t-failed', 'm-dp-1'])
    expect(container.querySelector('[data-source-message-id="t-failed"]')!.getAttribute('data-exchange')).toBe('failed')
  })

  it('shows a dispatch block\'s whole message, long ones behind Show more', () => {
    const long = `${'Pull the 28-day baseline and compare it with the trailing quarter. '.repeat(10)}\n\nThen report back.`
    const { container } = render(<ChatMessages messages={[dispatchBlock('dp-2', 'child-7', { message: long })]} loading={false} />)
    openCards()
    expect(container.querySelector('[data-relay-body="clipped"]')!.textContent).toContain('Then report back.')
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(container.querySelector('[data-relay-body="full"]')).toBeTruthy()
  })

  it('shows the preview of an older block that carries no message', () => {
    const { container } = render(<ChatMessages messages={[dispatchBlock('dp-b', 'child-7')]} loading={false} />)
    openCards()
    expect(container.querySelector('[data-relay-body="full"]')!.textContent).toBe('Also check the mobile breakpoint.')
  })
})
