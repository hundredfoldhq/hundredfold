import { describe, expect, it } from 'vitest'
import { ChatMessages, groupMessages, partitionForFold } from '../chat-messages'
import type { Message } from '@/lib/conversations'
import { answered, decision, renderWithClient } from '../../decisions/__tests__/fixtures'

const T0 = 1_780_000_000_000

function card(wire: ReturnType<typeof decision>, at: number): Message {
  return {
    id: 'card',
    role: 'assistant',
    content: wire.question,
    timestamp: at,
    blocks: [{ id: wire.id, type: 'decision', version: 1, status: wire.state === 'open' ? 'waiting' : 'done', payload: wire as never }],
  } as Message
}

const commentary = (id: string, at: number): Message => ({ id, role: 'assistant', content: 'Looking into it.', timestamp: at, meta: { assistantPhase: 'commentary' } })
const final = (id: string, content: string, at: number): Message => ({ id, role: 'assistant', content, timestamp: at, meta: { assistantPhase: 'final' } })
const folded = (messages: Message[]) =>
  partitionForFold(groupMessages(messages), messages, new Set(), null, new Set()).flatMap((group) => (group.kind === 'fold' ? group.items : []))

describe('a decision card in the thread', () => {
  it('is not folded behind the turn it was asked in, open or answered', () => {
    for (const wire of [decision(), answered()]) {
      const messages: Message[] = [
        { id: 'ask', role: 'user', content: 'Plan the export.', timestamp: T0 },
        commentary('think', T0 + 1),
        card(wire, T0 + 2),
        final('answer', 'I have asked you; I will carry on once you answer.', T0 + 3),
      ]
      expect(folded(messages).some((item) => item.kind === 'message' && item.msg.id === 'card')).toBe(false)
    }
  })

  it('stays out of the fold when the asker takes another turn, and after the answer wakes it', () => {
    const wire = answered()
    const messages: Message[] = [
      { id: 'ask', role: 'user', content: 'Plan the export.', timestamp: T0 },
      commentary('think', T0 + 1),
      card(wire, T0 + 2),
      final('first', 'Asked.', T0 + 3),
      { id: 'nudge', role: 'user', content: 'Anything yet?', timestamp: T0 + 10 },
      commentary('think-2', T0 + 11),
      final('second', 'Still waiting on the answer.', T0 + 12),
      { id: 'wake', role: 'user', content: 'The operator answered: Affected tenants first.', timestamp: T0 + 20 },
      commentary('think-3', T0 + 21),
      final('third', 'Rolling out to the affected tenants first.', T0 + 22),
    ]
    const items = folded(messages)
    expect(items.some((item) => item.kind === 'message' && item.msg.id === 'card')).toBe(false)
    // The turns' own work still folds: only the card is exempt.
    expect(items.some((item) => item.kind === 'message' && item.msg.id === 'think-2')).toBe(true)
  })

  it('renders outside every fold region in the transcript', () => {
    const messages: Message[] = [
      { id: 'ask', role: 'user', content: 'Plan the export.', timestamp: T0 },
      commentary('think', T0 + 1),
      card(decision(), T0 + 2),
      final('answer', 'Asked.', T0 + 3),
    ]
    const { container } = renderWithClient(<ChatMessages messages={messages} loading={false} />)
    const option = container.querySelector('[data-testid="decision-option-1"]')
    expect(option).toBeTruthy()
    expect(option!.closest('[data-fold-region]')).toBeNull()
  })
})
