/**
 * A message waiting for the running turn renders below everything that turn has
 * written so far, its answer still streaming included, and as its queue card.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Message } from '@/lib/conversations'
import type { QueueItem } from '@/lib/api'
import { ChatMessages } from '../chat-messages'
import { SessionQueueContext, type SessionQueue } from '../use-session-queue'

const thread: Message[] = [
  { id: 'u1', role: 'user', content: 'Audit the repository.', timestamp: 1_700_000_000_000 },
  { id: 't1', role: 'assistant', content: 'Reading files', toolCall: 'Read', timestamp: 1_700_000_001_000 },
]
const parked: Message[] = [
  { id: 'q2', role: 'user', content: 'Then fix what you find.', timestamp: 1_700_000_002_000 },
  { id: 'q3', role: 'user', content: 'And open a pull request.', timestamp: 1_700_000_003_000, behindTurn: true },
]

const queue: SessionQueue = {
  byMessageId: new Map([['q2', { item: { id: 'item-2', prompt: 'Then fix what you find.', status: 'pending' } as QueueItem, position: 1 }]]),
  pendingCount: 1,
  withdrawn: new Set(),
  cancel: async () => {}, edit: async () => {}, sendNow: async () => {}, sendAllNow: async () => {}, adopt: () => {},
}

describe('ChatMessages parked messages', () => {
  it('renders waiting messages after the streaming answer, in the order given', () => {
    const { container } = render(
      <SessionQueueContext.Provider value={queue}>
        <ChatMessages messages={thread} parkedMessages={parked} loading streamingText="Found two issues so far" />
      </SessionQueueContext.Provider>,
    )
    const text = container.textContent ?? ''
    const at = (needle: string) => text.indexOf(needle)
    expect(at('Audit the repository.')).toBeGreaterThanOrEqual(0)
    expect(at('Found two issues so far')).toBeGreaterThan(at('Audit the repository.'))
    expect(at('Then fix what you find.')).toBeGreaterThan(at('Found two issues so far'))
    expect(at('And open a pull request.')).toBeGreaterThan(at('Then fix what you find.'))
    // Both sit in the parked block below the thread.
    const block = screen.getByTestId('parked-messages')
    expect(block.querySelectorAll('[data-message-id]')).toHaveLength(2)
  })

  it('renders no parked block when nothing waits', () => {
    render(<ChatMessages messages={thread} loading={false} />)
    expect(screen.queryByTestId('parked-messages')).toBeNull()
  })
})
