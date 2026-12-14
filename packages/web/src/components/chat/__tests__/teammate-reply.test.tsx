import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { render } from './session-providers'
import { ChatMessages } from '../chat-messages'
import { parseTeammateReply } from '../teammate-reply'
import { api } from '@/lib/api'
import { invalidateLiveSessionSnapshot } from '@/hooks/use-live-session'
import type { Message } from '@/lib/conversations'

vi.mock('@/lib/api', () => ({
  api: { getSession: vi.fn() },
}))

const getSession = vi.mocked(api.getSession)

function replyMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: `reply-${Math.random().toString(36).slice(2)}`,
    role: 'notification',
    content: '📩 design-lead replied\nCanvas **direction** is ready.',
    timestamp: 1_780_000_000_000,
    meta: {
      kind: 'child-reply',
      employee: 'design-lead',
      employeeDisplay: 'Design Lead',
      childSessionId: 'child-123',
    },
    ...overrides,
  }
}

beforeEach(() => {
  getSession.mockReset()
  getSession.mockResolvedValue({ messages: [] })
  invalidateLiveSessionSnapshot('child-123')
})

describe('teammate replies', () => {
  it('prefers structured callback metadata and preserves its thread target', () => {
    expect(parseTeammateReply(replyMessage({ id: 'reply' }))).toEqual({
      kind: 'reply',
      employee: 'design-lead',
      employeeDisplay: 'Design Lead',
      childSessionId: 'child-123',
      preview: 'Canvas **direction** is ready.',
    })
  })

  it('parses only anchored historical callback shapes', () => {
    expect(parseTeammateReply({
      id: 'legacy',
      role: 'notification',
      content: '📩 Design Lead replied\nLegacy preview',
      timestamp: 1,
    })).toMatchObject({ kind: 'reply', employeeDisplay: 'Design Lead', preview: 'Legacy preview' })

    expect(parseTeammateReply({
      id: 'error',
      role: 'notification',
      content: "⚠️ Platform Engineer couldn't finish\nBuild failed.",
      timestamp: 1,
    })).toMatchObject({ kind: 'error', employeeDisplay: 'Platform Engineer', preview: 'Build failed.' })

    expect(parseTeammateReply({
      id: 'other',
      role: 'notification',
      content: 'Notice: 📩 Design Lead replied\nNot anchored',
      timestamp: 1,
    })).toBeNull()
  })

  it('parses meta.fullMessage onto the callback data', () => {
    expect(parseTeammateReply(replyMessage({
      id: 'reply-full',
      meta: {
        kind: 'child-reply',
        employee: 'design-lead',
        employeeDisplay: 'Design Lead',
        childSessionId: 'child-123',
        fullMessage: 'The whole reply.',
      },
    }))).toMatchObject({ kind: 'reply', childSessionId: 'child-123', fullMessage: 'The whole reply.' })
  })

  it('renders the reply inline: the child\'s name as a link, then what it said', () => {
    const openSession = vi.fn()
    const { container } = render(<ChatMessages messages={[replyMessage()]} loading={false} onPeek={vi.fn()} />, { openSession })

    // The message is in the thread; nothing to click to read it.
    expect(container.textContent).toContain('Canvas direction is ready.')
    expect(screen.queryByText(/📩/)).toBeNull()
    expect(container.querySelector('.notification-msg-bubble')).toBeNull()
    expect(screen.queryByRole('button', { name: /Open report/ })).toBeNull()
    expect(container.querySelector('[data-comms-state="reply"]')?.closest('.assistant-msg-row')).toBeTruthy()
    expect(screen.getByRole('group', { name: /Design Lead replied/ })).toBeTruthy()

    // The name opens the child's session in the app's tab system, not the report panel.
    fireEvent.click(screen.getByRole('link', { name: 'Design Lead' }))
    expect(openSession).toHaveBeenCalledWith('child-123')
  })

  it('shows the child\'s full message when the gateway persisted it, clipped behind Show more when long', () => {
    const long = Array.from({ length: 9 }, (_, i) => `Finding ${i}.`).join('\n\n')
    const { container } = render(<ChatMessages messages={[replyMessage({ meta: { kind: 'child-reply', employee: 'design-lead', employeeDisplay: 'Design Lead', childSessionId: 'child-123', fullMessage: long } })]} loading={false} />)
    expect(screen.getByText('Finding 0.')).toBeTruthy()
    expect(container.querySelector('[data-relay-body="clipped"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(container.querySelector('[data-relay-body="full"]')).toBeTruthy()
    expect(screen.getByText('Finding 8.')).toBeTruthy()
  })

  it('renders a legacy callback without a child id inline, with the name as plain text', () => {
    const message: Message = {
      id: 'legacy-no-target',
      role: 'notification',
      content: '📩 Design Lead replied\nLegacy preview',
      timestamp: 1,
    }
    render(<ChatMessages messages={[message]} loading={false} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('Design Lead')).toBeTruthy()
    expect(screen.getByText('Legacy preview')).toBeTruthy()
  })

  it('renders errors inline, tinted, while ordinary notifications keep the banner', () => {
    const messages: Message[] = [
      {
        id: 'error',
        role: 'notification',
        content: "⚠️ platform-engineer couldn't finish\nThe build failed.",
        timestamp: 100,
        meta: {
          kind: 'child-error',
          employee: 'platform-engineer',
          employeeDisplay: 'Platform Engineer',
          childSessionId: 'child-456',
        },
      },
      {
        id: 'rate-limit',
        role: 'notification',
        content: 'Usage limit reached; retrying later.',
        timestamp: 101,
      },
    ]

    const { container } = render(<ChatMessages messages={messages} loading={false} onPeek={vi.fn()} />)

    expect(container.querySelector('[data-comms-state="error"]')).toBeTruthy()
    // The failure reads as one: the sender's name is tinted.
    expect(screen.getByRole('link', { name: 'Platform Engineer' }).className).toContain('text-[var(--system-red)]')
    expect(screen.getByText('The build failed.')).toBeTruthy()
    expect(getSession).not.toHaveBeenCalled()
    expect(screen.getByText('Usage limit reached; retrying later.').closest('.notification-msg-bubble')).toBeTruthy()
  })
})
