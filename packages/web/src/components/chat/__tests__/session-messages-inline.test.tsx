import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from './session-providers'
import { ChatMessages, groupMessages, partitionForFold } from '../chat-messages'
import { dispatchTargetOf } from '../dispatch-row'
import type { Message } from '@/lib/conversations'

const { getSessions, getSession, getOrg } = vi.hoisted(() => ({
  getSessions: vi.fn(),
  getSession: vi.fn(),
  getOrg: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: { getSessions, getSession, getOrg } }))

const T0 = 1_780_000_000_000

function sendCall(input: Record<string, unknown> | undefined, extra: Partial<Message> = {}): Message {
  return {
    id: 'send',
    role: 'assistant',
    content: 'Used send_to_session',
    timestamp: T0,
    toolCall: 'mcp__hundredfold__send_to_session',
    ...(input ? { meta: { tool: { input } } } : {}),
    ...extra,
  }
}

beforeEach(() => {
  getSessions.mockReset().mockResolvedValue({
    sessions: [
      { id: 'sess-titled', title: 'Fix the checkout flow', employee: 'dev-one' },
      { id: 'sess-untitled', title: '', employee: 'dev-two' },
    ],
    counts: {},
    perGroup: 50,
  })
  getSession.mockReset().mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))
  getOrg.mockReset().mockResolvedValue({
    employees: [{ name: 'dev-two', displayName: 'Developer Two' }],
  })
})

describe('outgoing session messages', () => {
  it('reads the target and text from the call input', () => {
    expect(dispatchTargetOf({ meta: { tool: { input: { sessionId: ' s-1 ', message: 'hello' } } } })).toEqual({ sessionId: 's-1', message: 'hello', failed: false })
    expect(dispatchTargetOf({ meta: { tool: { input: { message: 'no target' } } } })).toBeNull()
    expect(dispatchTargetOf({})).toBeNull()
  })

  it('reads "Messaged session" with the target\'s title as a link that opens it in the app tabs', async () => {
    const openSession = vi.fn()
    const { container } = render(
      <ChatMessages messages={[sendCall({ sessionId: 'sess-titled', message: 'Please rebase.' })]} loading={false} />,
      { openSession },
    )
    const row = container.querySelector('[data-dispatch="session-link"]')!
    expect(row.textContent).toContain('Messaged session')
    expect(container.querySelector('[data-dispatch="generic"]')).toBeNull()

    const link = await screen.findByRole('link', { name: 'Fix the checkout flow' })
    expect(link.getAttribute('href')).toBe('/?session=sess-titled')
    fireEvent.click(link)
    expect(openSession).toHaveBeenCalledWith('sess-titled')
    expect(row.textContent).toContain('Please rebase.')
  })

  it('lets a modified click keep the browser\'s own new-tab behaviour', async () => {
    const openSession = vi.fn()
    // jsdom cannot navigate; the browser would open the address in its own tab.
    const browserDefault = vi.fn((event: Event) => event.preventDefault())
    document.addEventListener('click', browserDefault)
    render(<ChatMessages messages={[sendCall({ sessionId: 'sess-titled', message: 'hi' })]} loading={false} />, { openSession })
    fireEvent.click(await screen.findByRole('link', { name: 'Fix the checkout flow' }), { ctrlKey: true })
    document.removeEventListener('click', browserDefault)
    expect(openSession).not.toHaveBeenCalled()
  })

  it('keeps a long title to the header line so it cannot run over the message below', async () => {
    const title = 'Review the changelog wording against the style notes and the release checklist before the candidate ships to everyone'
    getSessions.mockResolvedValue({ sessions: [{ id: 'sess-long', title, employee: 'dev-one' }], counts: {}, perGroup: 50 })
    const { container } = render(<ChatMessages messages={[sendCall({ sessionId: 'sess-long', message: 'Please check.' })]} loading={false} />)
    const link = await screen.findByRole('link', { name: title })
    // jsdom cannot lay out; pin the class contract that does: the link truncates as a flex item beside the fixed verb and time.
    expect(link.className).toContain('truncate')
    expect(link.className).toContain('min-w-0')
    expect(link.title).toBe(title)
    expect(link.parentElement!.className).toMatch(/\bflex\b/)
    // The message is its own block under the header, not squeezed in beside it.
    expect(container.querySelector('[data-relay-body]')!.contains(link)).toBe(false)
    expect(screen.getByText('Please check.')).toBeTruthy()
  })

  it('shows a short message in full, with no control', async () => {
    const { container } = render(<ChatMessages messages={[sendCall({ sessionId: 'sess-titled', message: 'Please rebase.' })]} loading={false} />)
    await screen.findByRole('link', { name: 'Fix the checkout flow' })
    expect(screen.getByText('Please rebase.')).toBeTruthy()
    expect(container.querySelector('[data-relay-body="full"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Show/ })).toBeNull()
  })

  it('clips a long message behind Show more and opens it in place, as incoming ones do', async () => {
    const long = `${'A long request line. '.repeat(30)}END`
    const { container } = render(<ChatMessages messages={[sendCall({ sessionId: 'sess-titled', message: long })]} loading={false} />)
    await screen.findByRole('link', { name: 'Fix the checkout flow' })
    expect(container.querySelector('[data-relay-body="clipped"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(container.querySelector('[data-relay-body="full"]')).toBeTruthy()
    expect(container.querySelector('[data-comms-state="sent"]')!.textContent).toContain('END')
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(container.querySelector('[data-relay-body="clipped"]')).toBeTruthy()
  })

  it('draws a call with no message text as the header alone', async () => {
    const { container } = render(<ChatMessages messages={[sendCall({ sessionId: 'sess-titled' })]} loading={false} />)
    await screen.findByRole('link', { name: 'Fix the checkout flow' })
    expect(container.querySelector('[data-dispatch="session-link"]')!.textContent).toContain('Messaged session')
    expect(container.querySelector('[data-relay-body]')).toBeNull()
  })

  it('names an untitled session by its employee', async () => {
    render(<ChatMessages messages={[sendCall({ sessionId: 'sess-untitled', message: 'hi' })]} loading={false} />)
    expect(await screen.findByRole('link', { name: 'Developer Two' })).toBeTruthy()
  })

  it('looks a session outside the loaded list up by id', async () => {
    getSession.mockResolvedValue({ id: 'old-one', title: 'An older chat' })
    render(<ChatMessages messages={[sendCall({ sessionId: 'old-one', message: 'hi' })]} loading={false} />)
    expect(await screen.findByRole('link', { name: 'An older chat' })).toBeTruthy()
    expect(getSession).toHaveBeenCalledWith('old-one', { messages: false })
  })

  it('degrades a deleted session to plain text without a link', async () => {
    render(<ChatMessages messages={[sendCall({ sessionId: 'deadbeef-0000', message: 'hi' })]} loading={false} />)
    const gone = await screen.findByTestId('session-link-gone-deadbeef-0000')
    expect(gone.tagName).toBe('SPAN')
    expect(gone.textContent).toBe('Session deadbeef')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('keeps the generic line when the call carries no target (an older row)', () => {
    const { container } = render(<ChatMessages messages={[sendCall(undefined)]} loading={false} />)
    const generic = container.querySelector('[data-dispatch="generic"]')!
    expect(generic.textContent).toContain('another session')
  })

  it('says so when the send failed', () => {
    const { container } = render(
      <ChatMessages messages={[sendCall({ sessionId: 'sess-titled', message: 'x' }, { meta: { tool: { input: { sessionId: 'sess-titled', message: 'x' }, output: 'refused', isError: true } } })]} loading={false} />,
    )
    expect(container.querySelector('[data-dispatch="session-link"]')!.textContent).toContain('Could not message session')
  })
})

function relay(text: string, over: Record<string, unknown> = {}): Message {
  return {
    id: 'relay',
    role: 'notification',
    content: `📨 From dev-one: ${text.slice(0, 40)}…`,
    timestamp: T0 + 1,
    meta: { kind: 'agent-relay', fromSessionId: 'sess-titled', fromLabel: 'dev-one', hops: 1, maxHops: 12, fullMessage: text, ...over },
  }
}

describe('incoming session messages', () => {
  it('shows the sender\'s title as a link and a short body expanded, with no control', async () => {
    const openSession = vi.fn()
    const { container } = render(<ChatMessages messages={[relay('All green.')]} loading={false} />, { openSession })
    expect(screen.getByText('All green.')).toBeTruthy()
    expect(container.querySelector('[data-relay-body="full"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Show/ })).toBeNull()
    const link = await screen.findByRole('link', { name: 'Fix the checkout flow' })
    fireEvent.click(link)
    expect(openSession).toHaveBeenCalledWith('sess-titled')
  })

  it('is left-aligned in the assistant column and does not open a panel', () => {
    const onPeek = vi.fn()
    const { container } = render(<ChatMessages messages={[relay('All green.')]} loading={false} onPeek={onPeek} />)
    const row = container.querySelector('[data-comms-state="relay"]')!
    expect(row.closest('.assistant-msg-row')).toBeTruthy()
    fireEvent.click(screen.getByText('All green.'))
    expect(onPeek).not.toHaveBeenCalled()
  })

  it('clips at exactly 480 characters: 480 stays whole, 481 collapses', () => {
    const { unmount } = render(<ChatMessages messages={[relay('x'.repeat(480))]} loading={false} />)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
    unmount()
    render(<ChatMessages messages={[relay('x'.repeat(481))]} loading={false} />)
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy()
  })

  it('collapses a long body behind Show more and expands it in place', () => {
    const long = `${'A long status report line. '.repeat(30)}END`
    const { container } = render(<ChatMessages messages={[relay(long)]} loading={false} />)
    expect(container.querySelector('[data-relay-body="clipped"]')).toBeTruthy()
    const toggle = screen.getByRole('button', { name: 'Show more' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(container.querySelector('[data-relay-body="full"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(container.querySelector('[data-relay-body="clipped"]')).toBeTruthy()
  })

  it('collapses on line count too', () => {
    const lines = Array.from({ length: 9 }, (_, i) => `line ${i}`).join('\n')
    render(<ChatMessages messages={[relay(lines)]} loading={false} />)
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy()
  })

  it('falls back to the sender\'s own label for a session that is gone, without a link', async () => {
    render(<ChatMessages messages={[relay('Still here?', { fromSessionId: 'gone-session', fromLabel: 'dev-one' })]} loading={false} />)
    expect(await screen.findByTestId('session-link-gone-gone-session')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('Still here?')).toBeTruthy()
  })

  it('does not collapse a relay delivered by an operator with no sender session', () => {
    render(<ChatMessages messages={[relay('From the operator.', { fromSessionId: undefined, viaOperator: true })]} loading={false} />)
    expect(screen.getByText('Dev One')).toBeTruthy()
    expect(screen.getByText('From the operator.')).toBeTruthy()
  })
})

describe('session messages stay in the thread', () => {
  const messages: Message[] = [
    { id: 'ask', role: 'user', content: 'Coordinate the fix.', timestamp: T0 - 10 },
    { id: 'think', role: 'assistant', content: 'Checking.', timestamp: T0 - 5, meta: { assistantPhase: 'commentary' } },
    sendCall({ sessionId: 'sess-titled', message: 'Please rebase.' }),
    relay('Rebased and green.'),
    { id: 'answer', role: 'assistant', content: 'Done.', timestamp: T0 + 5, meta: { assistantPhase: 'final' } },
  ]

  it('is never filed away behind the turn\'s fold', () => {
    const groups = partitionForFold(groupMessages(messages), messages, new Set(), null, new Set())
    const folded = groups.flatMap((group) => group.kind === 'fold' ? group.items : [])
    expect(folded.some((item) => item.kind === 'dispatch-call')).toBe(false)
    expect(folded.some((item) => item.kind === 'message' && item.msg.id === 'relay')).toBe(false)
  })

  it('keeps a follow-up the gateway drew as a dispatch block outside the fold too', () => {
    const withBlock: Message[] = [
      messages[0],
      messages[1],
      { id: 'dp', role: 'assistant', content: 'Followed up: Please rebase.', timestamp: T0 + 1, blocks: [{ id: 'dp-1', type: 'dispatch', version: 1, status: 'done', payload: { targetSessionId: 'sess-titled', employee: 'dev-one', employeeDisplay: 'Dev One', preview: 'Please rebase.', message: 'Please rebase.', sentAt: T0 + 1 } }] },
      messages[4],
    ]
    const groups = partitionForFold(groupMessages(withBlock), withBlock, new Set(), null, new Set())
    const folded = groups.flatMap((group) => group.kind === 'fold' ? group.items : [])
    expect(folded.some((item) => item.kind === 'message' && item.msg.id === 'dp')).toBe(false)
  })

  it('reads both rows in the rendered transcript', async () => {
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    expect(container.querySelector('[data-dispatch="session-link"]')).toBeTruthy()
    expect(container.querySelector('[data-comms-state="relay"]')).toBeTruthy()
    expect(container.querySelector('[data-comms-state="relay"]')!.closest('[data-fold-region]')).toBeNull()
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Fix the checkout flow' }).length).toBe(2))
  })
})

describe('callbacks from child sessions', () => {
  const reply = (id: string, ts: number): Message => ({
    id,
    role: 'notification',
    content: '📩 Dev One replied\nDone.',
    timestamp: ts,
    meta: { kind: 'child-reply', employee: 'dev-one', employeeDisplay: 'Dev One', childSessionId: 'sess-titled', fullMessage: 'Done, all green.' },
  })

  it('stays in the thread, outside the fold, when a turn closes', () => {
    const messages: Message[] = [
      { id: 'u', role: 'user', content: 'Go.', timestamp: T0 },
      { id: 't', role: 'assistant', content: 'Used file_read', timestamp: T0 + 1_000, toolCall: 'file_read' },
      reply('c', T0 + 2_000),
      { id: 'a', role: 'assistant', content: 'All done.', timestamp: T0 + 3_000 },
    ]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    const card = container.querySelector('[data-comms-state="reply"]')!
    expect(card.closest('[data-fold-region]')).toBeNull()
    expect(screen.getByText('Done, all green.')).toBeTruthy()
  })

  it('does not fold a callback burst either', () => {
    const messages: Message[] = [
      { id: 'u', role: 'user', content: 'Go.', timestamp: T0 },
      reply('c1', T0 + 1_000),
      reply('c2', T0 + 2_000),
      { id: 'a', role: 'assistant', content: 'All done.', timestamp: T0 + 3_000 },
    ]
    const { container } = render(<ChatMessages messages={messages} loading={false} />)
    expect(container.querySelector('[data-comms-burst="2"]')!.closest('[data-fold-region]')).toBeNull()
  })
})
