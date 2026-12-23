import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ChatMessages } from '../chat-messages'
import type { Message } from '@/lib/conversations'

/** A banner that arrived with files, such as a brief delegated into a live session, shows them. */

function renderChat(message: Partial<Message>) {
  return render(
    <MemoryRouter>
      <ChatMessages messages={[{ id: 'brief', role: 'notification', content: 'Delegated to you', timestamp: 100, ...message }]} loading={false} />
    </MemoryRouter>,
  )
}

describe('ChatMessages notification files', () => {
  it('lists the files a notification carries', () => {
    renderChat({ media: [{ type: 'file', url: '/api/files/f1', name: 'figures.csv', mimeType: 'text/csv', size: 7 }] })

    expect(screen.getByText('Delegated to you')).toBeTruthy()
    expect(screen.getByText('figures.csv')).toBeTruthy()
  })

  it('does not turn a link in a notification into a file', () => {
    renderChat({ content: 'See /api/files/figures.csv' })

    expect(screen.queryByText('figures.csv')).toBeNull()
  })
})
