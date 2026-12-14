import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// A console tab draws its details above its terminal; on a phone it is the phone console.

vi.mock('@/components/cli-terminal', () => ({
  CliTerminal: ({ sessionId }: { sessionId: string }) => <div data-testid="terminal" data-session={sessionId} />,
}))
vi.mock('@/components/consoles/console-details', () => ({
  ConsoleDetails: ({ sessionId }: { sessionId: string }) => <dl data-testid="details" data-session={sessionId} />,
}))

vi.mock('@/components/consoles/phone-console', () => ({
  PhoneConsole: ({ sessionId }: { sessionId: string }) => <div data-testid="phone-console" data-session={sessionId} />,
}))

import { TerminalPaneBody } from '../terminal-pane-body'

const desktopWidth = window.innerWidth
afterEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth }) })

describe('TerminalPaneBody', () => {
  it('is the phone console at phone width, with no second terminal', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    render(<TerminalPaneBody sessionId="term-1" />)
    expect(screen.getByTestId('phone-console').getAttribute('data-session')).toBe('term-1')
    expect(screen.queryByTestId('terminal')).toBeNull()
    expect(screen.queryByTestId('details')).toBeNull()
  })

  it('shows the console\'s details above its terminal', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    render(<TerminalPaneBody sessionId="term-1" />)
    const terminal = await screen.findByTestId('terminal')
    const details = screen.getByTestId('details')
    expect(details.getAttribute('data-session')).toBe('term-1')
    expect(terminal.getAttribute('data-session')).toBe('term-1')
    expect(details.compareDocumentPosition(terminal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
