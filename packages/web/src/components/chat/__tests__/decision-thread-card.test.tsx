import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render as renderBare, screen, within } from '@testing-library/react'
import { render } from './session-providers'
import { ChatMessages } from '../chat-messages'
import { ThreadCardBand, threadCardClass } from '../thread-card-frame'
import type { Message } from '@/lib/conversations'
import { answered, decision } from '../../decisions/__tests__/fixtures'

/* A decision put to the operator is drawn on the exchange card's frame: the same surface, header band and column,
 * with no chevron, since a decision never collapses (specs/016-threads-conversations, specs/012 FR-016a). */

const { getSessions, getSession, getOrg } = vi.hoisted(() => ({ getSessions: vi.fn(), getSession: vi.fn(), getOrg: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { getSessions, getSession, getOrg } }))

const T0 = 1_780_000_000_000

beforeEach(() => {
  getSessions.mockReset().mockResolvedValue({ sessions: [{ id: 'peer', title: 'Tile cache API', employee: 'dev' }], counts: {}, perGroup: 50 })
  getSession.mockReset().mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))
  getOrg.mockReset().mockResolvedValue({ employees: [{ name: 'scout', displayName: 'Scout' }] })
})

const asked: Message = {
  id: 'asked', role: 'assistant', content: 'Used send_to_session', timestamp: T0, toolCall: 'send_to_session',
  meta: { tool: { input: { sessionId: 'peer', message: 'Is the endpoint up?' } } },
}
const reply: Message = {
  id: 'reply', role: 'notification', content: '📨 From dev: It is up.', timestamp: T0 + 60_000,
  meta: { kind: 'agent-relay', fromSessionId: 'peer', fromLabel: 'dev', hops: 1, maxHops: 12, fullMessage: 'It is up on staging.' },
}
const cardRow = (wire = decision(), at = T0 + 90_000): Message => ({
  id: 'card', role: 'assistant', content: wire.question, timestamp: at,
  blocks: [{ id: wire.id, type: 'decision', version: 1, status: wire.state === 'open' ? 'waiting' : 'done', payload: wire as never }],
})
/** The answer as the gateway delivers it to the asking chat: a plain banner row, no relay or reply metadata. */
const answerRow: Message = { id: 'answer', role: 'notification', content: 'Decision answered: 2 · Affected tenants first', timestamp: T0 + 120_000 }

const decisionCard = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-testid^="decision-card-"]')!
const exchangeCard = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-exchange]')!
const tokens = (classes: string) => classes.split(/\s+/).filter(Boolean)

describe('the decision card in a chat', () => {
  it('wears the exchange card\'s frame and header band, so the two sit in one transcript alike', () => {
    const { container } = render(<ChatMessages messages={[asked, reply, cardRow()]} loading={false} />)
    for (const token of tokens(threadCardClass())) {
      expect(exchangeCard(container).classList.contains(token), `exchange card lacks ${token}`).toBe(true)
      expect(decisionCard(container).classList.contains(token), `decision card lacks ${token}`).toBe(true)
    }
    const band = renderBare(<ThreadCardBand />).container.firstElementChild!
    for (const token of tokens(band.className)) {
      expect(container.querySelector('[data-exchange-header]')!.classList.contains(token), `exchange band lacks ${token}`).toBe(true)
      expect(container.querySelector('[data-decision-band]')!.classList.contains(token), `decision band lacks ${token}`).toBe(true)
    }
  })

  it('puts the asker, the state and the time in the band, and no chevron anywhere', () => {
    const { container } = render(<ChatMessages messages={[cardRow()]} loading={false} />)
    const band = container.querySelector<HTMLElement>('[data-decision-band]')!
    expect(band.textContent).toMatch(/scout/i)
    expect(band.textContent).toContain('asked')
    expect(band.textContent).toContain('Waiting for you')
    expect(band.querySelector('time')).toBeTruthy()
    expect(decisionCard(container).querySelector('[aria-expanded], [aria-controls]')).toBeNull()
    // The question is under the band, not in it.
    expect(band.textContent).not.toContain('How should the export roll out?')
    expect(within(decisionCard(container)).getByRole('heading', { name: 'How should the export roll out?' })).toBeTruthy()
  })

  it('fills the transcript column, as an exchange card does, rather than the width of its content', () => {
    const { container } = render(<ChatMessages messages={[asked, reply, cardRow()]} loading={false} />)
    const bubble = decisionCard(container).closest('.assistant-msg-bubble')!
    expect(bubble.classList.contains('flex-1')).toBe(true)
    // No second, narrower cap on the block.
    expect(decisionCard(container).closest('[data-block-type="decision"]')!.className).not.toMatch(/\bw-\[min\(/)
    expect(exchangeCard(container).closest('.assistant-msg-row')).toBeTruthy()
    expect(decisionCard(container).closest('.assistant-msg-row')).toBeTruthy()
  })

  it('keeps its frame once answered, and for a withdrawn one', () => {
    for (const wire of [answered(), decision({ state: 'withdrawn', withdrawn: { reason: 'asker', at: '2026-12-14T12:09:00.000Z' } })]) {
      const { container, unmount } = render(<ChatMessages messages={[cardRow(wire)]} loading={false} />)
      for (const token of tokens(threadCardClass())) expect(decisionCard(container).classList.contains(token)).toBe(true)
      expect(container.querySelector('[data-decision-band]')).toBeTruthy()
      unmount()
    }
  })
})

describe('the answer arriving in the asking chat', () => {
  it('is a plain banner: no exchange card of its own, and it takes no half from one that is open', () => {
    const { container } = render(<ChatMessages messages={[asked, cardRow(answered()), answerRow, reply]} loading={false} />)
    const exchanges = container.querySelectorAll('[data-exchange]')
    // One exchange: the question this chat sent and the answer to it. The decision's answer is not part of it.
    expect(exchanges).toHaveLength(1)
    expect(exchanges[0].getAttribute('data-exchange')).toBe('replied')
    expect(exchanges[0].textContent).toContain('It is up on staging.')
    expect(exchanges[0].textContent).not.toContain('Decision answered')
    const banner = screen.getByText(/Decision answered: 2/)
    expect(banner.closest('[data-exchange]')).toBeNull()
    expect(banner.closest('.notification-msg-bubble')).toBeTruthy()
  })
})
