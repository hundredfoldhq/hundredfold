import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AlertTriangle, Bell, Clock, Eye, MessageCircle, Tag } from '@/components/ui/icon'
import { NoticeRow, parseNotice } from '../notice-row'

describe('parseNotice', () => {
  it.each([
    ['🏷️ ABC-1 · Alex\nCould you look?', Tag, 'default', 'ABC-1 · Alex', 'Could you look?'],
    ['💬 ABC-1 · Alex\nFirst.\n\nSecond.', MessageCircle, 'default', 'ABC-1 · Alex', 'First.\n\nSecond.'],
    ['⏰ Check the suite.', Clock, 'default', 'Check the suite.', ''],
    ['⚠️ ABC-1 stalled: quiet after a nudge', AlertTriangle, 'warning', 'ABC-1 stalled: quiet after a nudge', ''],
    ['Session context was compacted.', Bell, 'default', 'Session context was compacted.', ''],
  ])('reads %j', (content, Icon, tone, title, body) => {
    expect(parseNotice(content)).toEqual({ Icon, tone, title, body })
  })

  // The texts as the gateway writes them.
  it.each([
    ['🗜️ Auto-compacted this session before the next message (168k down to 21k)', 'Auto-compacted this session before the next message (168k down to 21k)'],
    ['🔀 Switched from Opus to Sonnet (from the next turn)', 'Switched from Opus to Sonnet (from the next turn)'],
    ['⏳ Claude usage limit reached. This chat resumes at 16:00.', 'Claude usage limit reached. This chat resumes at 16:00.'],
    ['↩️ Back on this session’s own model', 'Back on this session’s own model'],
    ['🔄 Agent "Reviewer" resumed', 'Agent "Reviewer" resumed'],
    ['✅ Claude usage limit has reset', 'Claude usage limit has reset'],
    ['🔌 The build host is offline', 'The build host is offline'],
    ['🔐 Claude authentication failed', 'Claude authentication failed'],
    ['📬 3 updates arrived together', '3 updates arrived together'],
    ['❌ This chat has been stopped', 'This chat has been stopped'],
    ['🛑 The session registry is failing', 'The session registry is failing'],
  ])('draws the mark as an icon and not beside a bell: %j', (content, title) => {
    const notice = parseNotice(content)
    expect(notice.title).toBe(title)
    expect(notice.Icon).not.toBe(Bell)
  })

  it('reads the two lines of a skip-level notice', () => {
    expect(parseNotice('👀 Skip-level visibility · Reviewer\nThe copy reads well.')).toMatchObject({ Icon: Eye, title: 'Skip-level visibility · Reviewer', body: 'The copy reads well.' })
  })

  it('takes only the selector that belongs to the mark', () => {
    expect(parseNotice('💬 A ❤️ from Alex').title).toBe('A ❤️ from Alex')
  })

  it('leaves an emoji it has no kind for in the words', () => {
    expect(parseNotice('🎉 All done').title).toBe('🎉 All done')
  })

  it.each(['```\ncode\n```', '- one\n- two', '# Heading\ntext', '| a |\n| - |\n| 1 |', '1. one\n2. two'])('never heads a card with the first line of a block: %j', (content) => {
    expect(parseNotice(content)).toMatchObject({ title: content, body: '' })
  })
})

describe('NoticeRow', () => {
  const draw = (content: string) => render(<MemoryRouter><NoticeRow content={content} /></MemoryRouter>).container

  it('is a card when there are words under the first line', () => {
    const container = draw('💬 ABC-1 · Alex\nThe copy reads **well**.')
    expect(container.querySelector('[data-notice-card]')).not.toBeNull()
    expect(screen.getByText('well').tagName).toBe('STRONG')
    expect(container.textContent).not.toContain('💬')
  })

  it('is one line when that is all there is', () => {
    const container = draw('⏰ Check the suite.')
    expect(container.querySelector('[data-notice-card]')).toBeNull()
    expect(container.querySelector('[data-notice-line]')?.textContent).toBe('Check the suite.')
  })

  it('keeps every line of a notice that starts with a block', () => {
    const container = draw('- one\n- two')
    expect(container.textContent).toContain('one')
    expect(container.textContent).toContain('two')
  })
})
