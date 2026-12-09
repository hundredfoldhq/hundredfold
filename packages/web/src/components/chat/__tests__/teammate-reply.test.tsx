import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from './session-providers'
import { ChatMessages, formatMessage } from '../chat-messages'
import { cleanLikeGateway, parseTeammateReply } from '../teammate-reply'
import { ThreadPeek, type CommsPeekData } from '../thread-peek'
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

function peekFor(message: Message): CommsPeekData {
  const data = parseTeammateReply(message)!
  return {
    kind: data.kind,
    employee: data.employee,
    displayName: data.employeeDisplay,
    sessionId: data.childSessionId,
    messageId: message.id,
    timestamp: message.timestamp,
    preview: data.preview,
    fullMessage: data.fullMessage,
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

describe('report peek panel', () => {
  it('renders meta.fullMessage with ZERO fetches — surviving child-session deletion', () => {
    getSession.mockRejectedValue(new Error('404 session not found'))
    const fullMessage = [
      'Canvas **direction** is ready.',
      '',
      'Second paragraph the 220-char preview clipped away entirely.',
    ].join('\n')
    const message = replyMessage({
      id: 'reply-full',
      meta: {
        kind: 'child-reply',
        employee: 'design-lead',
        employeeDisplay: 'Design Lead',
        childSessionId: 'child-deleted',
        fullMessage,
      },
    })

    render(
      <ThreadPeek peek={peekFor(message)} onClose={vi.fn()} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )

    expect(screen.getByText(/Second paragraph the 220-char preview/)).toBeTruthy()
    expect(screen.getByText('direction').tagName).toBe('STRONG')
    expect(getSession).not.toHaveBeenCalled()
  })

  it("lazy-fetches the child's full final message for legacy callbacks (provenance match)", async () => {
    const fullReply = [
      'Canvas **direction** is ready.',
      '',
      'Full detail: the spatial layout keeps left-in/right-out port discipline and the nodes clamp to fixed line counts.',
    ].join('\n')
    const preview = cleanLikeGateway(fullReply)
    getSession.mockResolvedValue({
      messages: [
        { role: 'user', content: 'go' },
        { role: 'assistant', content: fullReply },
      ],
    })
    const message = replyMessage({ id: 'reply-legacy', content: `📩 design-lead replied\n${preview}` })

    render(
      <ThreadPeek peek={peekFor(message)} onClose={vi.fn()} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )

    await waitFor(() => {
      expect(screen.getByText(/Full detail: the spatial layout/)).toBeTruthy()
    })
    expect(getSession).toHaveBeenCalledWith('child-123', { last: 150 })
  })

  it('keeps the preview when no child message matches the callback provenance', async () => {
    getSession.mockResolvedValue({
      messages: [{ role: 'assistant', content: 'A completely different newer reply.' }],
    })
    const message = replyMessage({ id: 'reply-stale' })

    render(
      <ThreadPeek peek={peekFor(message)} onClose={vi.fn()} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )

    await waitFor(() => expect(getSession).toHaveBeenCalled())
    expect(screen.getByText('direction').tagName).toBe('STRONG')
    expect(screen.queryByText(/completely different newer reply/)).toBeNull()
  })

  it('requests full-chat handoff immediately with no fixed navigation timer or grow phase', () => {
    vi.useFakeTimers()
    const onOpenFullChat = vi.fn()
    const message = replyMessage({
      id: 'reply-commit',
      meta: {
        kind: 'child-reply',
        employee: 'design-lead',
        employeeDisplay: 'Design Lead',
        childSessionId: 'child-123',
        fullMessage: 'Full report.',
      },
    })
    const { container } = render(
      <ThreadPeek peek={peekFor(message)} onClose={vi.fn()} onOpenFullChat={onOpenFullChat} renderContent={formatMessage} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open full chat' }))
    expect(onOpenFullChat).toHaveBeenCalledTimes(1)
    expect(onOpenFullChat).toHaveBeenCalledWith('child-123')
    expect(container.querySelector('[data-peek-phase="commit"]')).toBeNull()
    vi.advanceTimersByTime(1_000)
    expect(onOpenFullChat).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('is read-only and requests an interruptible close immediately via Escape', () => {
    const onClose = vi.fn()
    const message = replyMessage({ id: 'reply-ro' })
    const { container } = render(
      <ThreadPeek peek={peekFor(message)} onClose={onClose} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )

    expect(screen.getByText('Read-only')).toBeTruthy()
    expect(container.querySelector('textarea')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Design Lead report' })).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('traps Tab inside the dialog and restores focus to the invoking control', () => {
    const source = document.createElement('button')
    source.textContent = 'Source row'
    document.body.appendChild(source)
    source.focus()
    const message = replyMessage({ id: 'reply-focus' })
    const { unmount } = render(
      <ThreadPeek peek={peekFor(message)} onClose={vi.fn()} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )

    const close = screen.getByRole('button', { name: 'Close' })
    const open = screen.getByRole('button', { name: 'Open full chat' })
    expect(document.activeElement).toBe(close)
    open.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    close.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(open)

    unmount()
    expect(document.activeElement).toBe(source)
    source.remove()
  })

  it('does not strand an offscreen shell when close interrupts its prepaint enter', () => {
    const onClose = vi.fn()
    const message = replyMessage({ id: 'reply-interrupt' })
    const { rerender } = render(
      <ThreadPeek peek={peekFor(message)} onClose={onClose} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    rerender(
      <ThreadPeek peek={null} onClose={onClose} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )
    expect(screen.queryByTestId('thread-peek')).toBeNull()
  })

  it('closes in the same paint under reduced motion and restores background state', () => {
    const originalMatchMedia = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    })
    const appRoot = document.createElement('div')
    appRoot.id = 'root'
    document.body.appendChild(appRoot)
    const message = replyMessage({ id: 'reply-reduced' })
    const { rerender } = render(
      <ThreadPeek peek={peekFor(message)} onClose={vi.fn()} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )
    expect(appRoot.getAttribute('aria-hidden')).toBe('true')
    expect(document.body.style.overflow).toBe('hidden')

    rerender(
      <ThreadPeek peek={null} onClose={vi.fn()} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )
    expect(screen.queryByTestId('thread-peek')).toBeNull()
    expect(appRoot.getAttribute('aria-hidden')).toBeNull()
    expect(document.body.style.overflow).toBe('')

    appRoot.remove()
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia })
  })

  it('hides "Open full chat" for legacy rows without a session id', () => {
    const message: Message = {
      id: 'legacy',
      role: 'notification',
      content: '📩 Design Lead replied\nLegacy preview',
      timestamp: 1,
    }
    render(
      <ThreadPeek peek={peekFor(message)} onClose={vi.fn()} onOpenFullChat={vi.fn()} renderContent={formatMessage} />,
    )
    expect(screen.queryByRole('button', { name: 'Open full chat' })).toBeNull()
    expect(screen.getByText('Legacy preview')).toBeTruthy()
    expect(getSession).not.toHaveBeenCalled()
  })
})
