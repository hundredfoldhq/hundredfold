import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Message } from '@/lib/conversations'
import { ChatMessages } from '../chat-messages'

const SWITCH_WORDS = 'Switched from Claude · own login · Opus to Claude · work · Sonnet (requested by this session; carried over by compaction summary)'

/** The gateway leads the words with a mark, which the row draws as an icon. */
const switchNotice = (words = SWITCH_WORDS): Message => ({
  id: 'sw1',
  role: 'notification',
  content: `🔀 ${words}`,
  timestamp: 1_700_000_000_000,
  meta: { sessionSwitch: { by: 'session', carryOver: 'compaction-summary', from: { engine: 'claude', profile: null, model: 'opus' }, to: { engine: 'claude', profile: 'work', model: 'sonnet' } } },
})

function expectRow(words: string) {
  const rows = document.querySelectorAll('.notification-msg-bubble')
  expect(rows).toHaveLength(1)
  expect(rows[0]!.textContent).toBe(words)
  expect(rows[0]!.querySelector('svg')).not.toBeNull()
}

describe('a session switch notice', () => {
  it('renders through the ordinary notification row, with its words and an icon for the mark', () => {
    render(<ChatMessages messages={[switchNotice()]} loading={false} />)
    expectRow(SWITCH_WORDS)
  })

  it('renders a notice for a switch that did not happen the same way', () => {
    const words = 'Switch to OpenCode · x did not happen: the engine is no longer installed. Still on Claude · own login · Opus.'
    render(<ChatMessages messages={[switchNotice(words)]} loading={false} />)
    expectRow(words)
  })
})
