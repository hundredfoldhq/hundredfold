import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// A console tab draws its details above its terminal.

vi.mock('@/components/cli-terminal', () => ({
  CliTerminal: ({ sessionId }: { sessionId: string }) => <div data-testid="terminal" data-session={sessionId} />,
}))
vi.mock('@/components/consoles/console-details', () => ({
  ConsoleDetails: ({ sessionId }: { sessionId: string }) => <dl data-testid="details" data-session={sessionId} />,
}))

import { TerminalPaneBody } from '../terminal-pane-body'

describe('TerminalPaneBody', () => {
  it('shows the console\'s details above its terminal', async () => {
    render(<TerminalPaneBody sessionId="term-1" />)
    const terminal = await screen.findByTestId('terminal')
    const details = screen.getByTestId('details')
    expect(details.getAttribute('data-session')).toBe('term-1')
    expect(terminal.getAttribute('data-session')).toBe('term-1')
    expect(details.compareDocumentPosition(terminal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
